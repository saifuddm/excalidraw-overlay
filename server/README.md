# Doodlepin room server

When someone shares a page's drawings, everyone with the link joins a room on this server, a Cloudflare Worker at `doodlepin.1001058991.ca`. A room stores the page's Yjs updates and relays them to everyone in it, along with cursors and names. It also stores the drawings' images and serves the page a share link opens.

The server never reads what it stores or relays. A share link looks like `https://doodlepin.1001058991.ca/r/<room>#<key>`, and browsers never send the `#fragment`, so the server doesn't learn the key or the shared site. That lets phase 5 encrypt updates, presence and images with the key without changing the server. Merging and compacting updates happens in the editors for the same reason.

## Run it locally

```bash
cd server
npm ci
npm run dev        # wrangler dev on http://localhost:8787, with local storage in .wrangler/
npm test           # Vitest in the Workers runtime
npm run typecheck  # writes worker-configuration.d.ts from wrangler.jsonc, then runs tsc
```

`npm run dev` needs no Cloudflare account: the Durable Objects, R2 bucket and rate limiter all run locally. Try it with `curl -X POST localhost:8787/api/rooms`, then open `localhost:8787/r/<room>`.

## HTTP API

| Request | Response |
| --- | --- |
| `POST /api/rooms` | `201 {"room": "<id>"}`. A room ID is 16 random bytes in base64url (22 characters); knowing it is enough to join |
| `GET /api/rooms/<room>/ws` | A WebSocket into the room. If nobody created it, the socket closes at once with `4404` |
| `PUT /api/rooms/<room>/images/<id>` | Stores the body (up to 8 MiB) as the room's image `<id>`: `201` if new, `200` if the room already had it, which keeps the first upload |
| `GET /api/rooms/<room>/images/<id>` | The image's bytes, as `application/octet-stream`, cached for a year |
| `GET /r/<room>` | The share page: it says the room exists and that opening it needs the extension, or `404` |
| `GET /` | Redirects to the GitHub repository |

`/api/` answers any origin (CORS `*`), since editors call it from an extension page and nothing uses cookies. Room creation and image uploads share a limit of 60 per minute per IP address.

## Wire protocol

Every WebSocket message is a binary frame whose first byte is its type; numbers are big-endian unsigned 32-bit. Editors ignore frame types they don't know, so the room can add some later. [`src/protocol.ts`](src/protocol.ts) defines the types and limits and has no Workers types, so the extension can import it. Set the socket's `binaryType` to `"arraybuffer"`: browsers and workerd default to Blobs.

An editor sends:

| Type | Frame | Meaning |
| --- | --- | --- |
| Update | `[0][update]` | Store this update and relay it to the room |
| Presence | `[1][presence]` | Relay this to the room, without storing it |
| Compact | `[2][seq][update]` | Replace every stored update up to and including `seq` with this one |

The room sends:

| Type | Frame | Meaning |
| --- | --- | --- |
| Update | `[0][seq][update]` | A stored update, numbered in the order the room stored it |
| Presence | `[1][peer][presence]` | Another editor's presence |
| Synced | `[2]` | Every update stored before you connected has been sent |
| Join | `[3][peer]` | Another editor connected; send it your presence |
| Leave | `[4][peer]` | That editor left; drop its presence. It can arrive twice |

On connecting, an editor gets every stored update in order, then Synced, then live traffic. It never gets its own updates or presence back. The server can't compute what an editor is missing, so after Synced the editor sends whatever it has that the stored updates don't, as one Update. A `peer` is a random number the room gives each connection; it isn't stored and changes on reconnect.

Every edit reaches the room as an Update. Compact only shrinks what's stored: after merging the updates it has seen up to `seq`, an editor sends the merge, and the room swaps it in atomically under that `seq`. The merge may also hold updates after `seq`, since applying a Yjs update twice changes nothing, but only ones already sent as Updates. Another editor's merge through the same `seq` can replace it, and anything only that Compact held would be lost.

An editor can only name a `seq` the room sent it, and it never learns its own updates' numbers, so it compacts the updates it got, best right after Synced. Someone drawing alone can't compact their own session; the next editor to join can.

Two editors can compact at once. The room ignores a Compact whose `seq` is below its oldest stored update, since a merge through a later `seq` already holds it, and the editor stays connected. Any editor can compact for now; phase 5 adds view-only links.

The text frame `ping` gets `pong` back without waking the room, for editors that want to check their connection.

An update is at most 4 MiB. A first sync and a Compact each send a whole document, so that's the largest document a room can hold, and an editor checks the size before sending one. Durable Object SQLite stores values up to 8 MB.

The room refuses a socket by accepting it and closing it at once, since a browser can't see the HTTP status of a failed upgrade. Each close code says whether to reconnect:

| Code | When | Reconnect |
| --- | --- | --- |
| `1003` | A text frame, an unknown type, an empty update, or a Compact for a `seq` the room doesn't have | Never: the same frame fails again |
| `1009` | An update over 4 MiB or presence over 16 KiB | Never to resend it |
| `1011` | The room couldn't send this editor a frame | With backoff, and the editor gets every stored update again |
| `1013` | 50 editors are already connected | Later |
| `4404` | Nobody created the room, or it's gone | Never |
| `4426` | Reserved: the room needs a newer Doodlepin | Never; ask the user to update |
| Anything else, such as `1006` when offline | | With backoff |

## How it's built

- [`src/index.ts`](src/index.ts) routes requests, creates rooms, and stores images in R2 under `rooms/<room>/images/<id>`.
- [`src/room.ts`](src/room.ts) is the `Room` Durable Object, one per room. It keeps updates in its SQLite storage and accepts sockets with the [Hibernation API](https://developers.cloudflare.com/durable-objects/best-practices/websockets/), so an idle room leaves memory while its sockets stay open. It holds nothing in memory: each socket's peer number lives in its attachment.
- [`src/share.ts`](src/share.ts) is the share page. It loads no scripts or other resources.
- [`test/room.test.ts`](test/room.test.ts) runs the Worker in the local Workers runtime with [`@cloudflare/vitest-plugin`](https://developers.cloudflare.com/workers/testing/vitest-integration/), and CI runs it in the `server` job.

## Deploying

Nothing here is deployed yet. Deploying changes the shared Cloudflare account, so Murtaza approves each step:

1. **Create the R2 bucket:** `npx wrangler r2 bucket create doodlepin-images`.
2. **Deploy:** `npx wrangler deploy` from `server/`. It uploads the Worker, creates the `Room` Durable Object class (migration `v1`), and creates rate limiting namespace `7001`, which must not be used by another Worker in the account. It also attaches the custom domain `doodlepin.1001058991.ca`, which creates that hostname's DNS record and certificate; the `1001058991.ca` zone has to be on the same account.

Request URLs hold room IDs, which let anyone join, so Workers Logs keeps no invocation logs or traces, only what the code logs. `wrangler tail` still shows requests live.

The Worker needs no secrets or variables. Its bindings, all in [`wrangler.jsonc`](wrangler.jsonc):

| Binding | Kind | Resource |
| --- | --- | --- |
| `ROOMS` | Durable Object namespace | The `Room` class, SQLite-backed |
| `IMAGES` | R2 bucket | `doodlepin-images` |
| `WRITE_LIMITER` | Rate limit | Namespace `7001`, 60 per 60 seconds |

Phase 4 is a private beta: rooms and images are never deleted, and the only caps are the ones above. Phase 5 encrypts everything with the link's key, adds view-only links and revocation, and caps each room's size and update rate.
