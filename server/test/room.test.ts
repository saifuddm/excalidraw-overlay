import { runInDurableObject } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { ClientMessage, CloseCode, LIMITS, ServerMessage } from "../src/protocol";

const BASE = "https://doodlepin.test";

async function createRoom(): Promise<string> {
  const response = await exports.default.fetch(`${BASE}/api/rooms`, { method: "POST" });
  expect(response.status).toBe(201);
  return ((await response.json()) as { room: string }).room;
}

interface Frame {
  type: number;
  /** The seq of an update, or the peer of presence, Join and Leave. */
  number?: number;
  payload: number[];
}

/** An editor's socket, with the frames it got in order. */
async function connect(room: string) {
  const response = await exports.default.fetch(`${BASE}/api/rooms/${room}/ws`, {
    headers: { Upgrade: "websocket" },
  });
  const ws = response.webSocket!;
  ws.binaryType = "arraybuffer";
  ws.accept();
  const frames: Frame[] = [];
  const waiting: ((frame: Frame) => void)[] = [];
  ws.addEventListener("message", ({ data }) => {
    const bytes = new Uint8Array(data as ArrayBuffer);
    const head = bytes[0] === ServerMessage.Synced ? 1 : 5;
    const frame: Frame = { type: bytes[0], payload: [...bytes.subarray(head)] };
    if (head === 5) frame.number = new DataView(bytes.buffer).getUint32(1);
    const resolve = waiting.shift();
    if (resolve) resolve(frame);
    else frames.push(frame);
  });
  const closed = new Promise<CloseEvent>((resolve) => ws.addEventListener("close", resolve));
  const client = {
    ws,
    closed,
    next: () => {
      const frame = frames.shift();
      return frame ? Promise.resolve(frame) : new Promise<Frame>((resolve) => waiting.push(resolve));
    },
    send: (type: number, payload: number[] | Uint8Array, seq?: number) => {
      const head = seq === undefined ? 1 : 5;
      const bytes = new Uint8Array(head + payload.length);
      bytes[0] = type;
      if (seq !== undefined) new DataView(bytes.buffer).setUint32(1, seq);
      bytes.set(payload, head);
      ws.send(bytes);
    },
    /** The stored updates it got on connecting, up to Synced. */
    backlog: async () => {
      const updates: Frame[] = [];
      for (let frame = await client.next(); frame.type !== ServerMessage.Synced; frame = await client.next()) {
        updates.push(frame);
      }
      return updates;
    },
  };
  return client;
}

describe("room", () => {
  it("relays updates and presence between editors, and says who joins and leaves", async () => {
    const room = await createRoom();
    const alice = await connect(room);
    expect(await alice.backlog()).toEqual([]);
    const bob = await connect(room);
    expect(await bob.backlog()).toEqual([]);
    const join = await alice.next();
    expect(join.type).toBe(ServerMessage.Join);

    alice.send(ClientMessage.Update, [1, 2, 3]);
    expect(await bob.next()).toEqual({ type: ServerMessage.Update, number: 1, payload: [1, 2, 3] });
    bob.send(ClientMessage.Presence, [9, 8]);
    // Alice gets Bob's presence next: her own update doesn't come back.
    expect(await alice.next()).toEqual({ type: ServerMessage.Presence, number: join.number, payload: [9, 8] });
    alice.send(ClientMessage.Presence, [7]);
    expect((await bob.next()).payload).toEqual([7]);

    bob.ws.close(1000);
    expect(await alice.next()).toEqual({ type: ServerMessage.Leave, number: join.number, payload: [] });
  });

  it("sends an editor that joins late every stored update in order, but no presence", async () => {
    const room = await createRoom();
    const alice = await connect(room);
    const witness = await connect(room);
    await alice.backlog();
    await witness.backlog();
    await alice.next(); // Join

    // Each waits for the other's update before sending, so the room gets
    // them in this order.
    alice.send(ClientMessage.Presence, [42]);
    alice.send(ClientMessage.Update, [1]);
    alice.send(ClientMessage.Update, [2, 2]);
    while ((await witness.next()).payload[0] !== 2);
    witness.send(ClientMessage.Update, [3]);
    expect((await alice.next()).payload).toEqual([3]);
    alice.send(ClientMessage.Update, [4]);
    while ((await witness.next()).payload[0] !== 4);
    alice.ws.close(1000);

    const late = await connect(room);
    expect(await late.backlog()).toEqual([
      { type: ServerMessage.Update, number: 1, payload: [1] },
      { type: ServerMessage.Update, number: 2, payload: [2, 2] },
      { type: ServerMessage.Update, number: 3, payload: [3] },
      { type: ServerMessage.Update, number: 4, payload: [4] },
    ]);
  });

  it("keeps rooms apart", async () => {
    const [first, second] = [await createRoom(), await createRoom()];
    const alice = await connect(first);
    const bob = await connect(second);
    const carol = await connect(second);
    await Promise.all([alice.backlog(), bob.backlog(), carol.backlog()]);
    await bob.next(); // Carol's Join

    alice.send(ClientMessage.Update, [1]);
    alice.send(ClientMessage.Presence, [1]);
    carol.send(ClientMessage.Update, [2]);
    // Bob's first frame since Carol joined is hers, not anything of Alice's.
    expect(await bob.next()).toEqual({ type: ServerMessage.Update, number: 1, payload: [2] });

    const late = await connect(second);
    expect(await late.backlog()).toEqual([{ type: ServerMessage.Update, number: 1, payload: [2] }]);
  });

  it("closes an editor that sends an oversized message, without storing or relaying it", async () => {
    const room = await createRoom();
    const alice = await connect(room);
    const bob = await connect(room);
    await Promise.all([alice.backlog(), bob.backlog()]);
    await alice.next(); // Join

    alice.send(ClientMessage.Update, new Uint8Array(LIMITS.updateBytes).fill(1));
    expect((await bob.next()).payload).toHaveLength(LIMITS.updateBytes);
    alice.send(ClientMessage.Update, new Uint8Array(LIMITS.updateBytes + 1));
    expect((await alice.closed).code).toBe(CloseCode.TooBig);

    bob.send(ClientMessage.Presence, new Uint8Array(LIMITS.presenceBytes + 1));
    expect((await bob.closed).code).toBe(CloseCode.TooBig);

    const late = await connect(room);
    const backlog = await late.backlog();
    expect(backlog.map((frame) => frame.payload.length)).toEqual([LIMITS.updateBytes]);
  });

  it("replaces stored updates with a client's merge up to its seq, keeping later ones", async () => {
    const room = await createRoom();
    const alice = await connect(room);
    const witness = await connect(room);
    await Promise.all([alice.backlog(), witness.backlog()]);
    await alice.next(); // Join

    for (const update of [[1], [2], [3]]) alice.send(ClientMessage.Update, update);
    alice.send(ClientMessage.Compact, [1, 2], 2);
    alice.send(ClientMessage.Update, [4]);
    while ((await witness.next()).payload[0] !== 4);

    const late = await connect(room);
    expect(await late.backlog()).toEqual([
      { type: ServerMessage.Update, number: 2, payload: [1, 2] },
      { type: ServerMessage.Update, number: 3, payload: [3] },
      { type: ServerMessage.Update, number: 4, payload: [4] },
    ]);

    // A slower editor's merge of updates another already folded changes
    // nothing, and it stays connected.
    witness.send(ClientMessage.Compact, [1], 1);
    witness.send(ClientMessage.Update, [5]);
    while ((await alice.next()).payload[0] !== 5);
    const later = await connect(room);
    expect((await later.backlog()).map((frame) => frame.number)).toEqual([2, 3, 4, 5]);

    // An update the room doesn't have yet can't be compacted.
    alice.send(ClientMessage.Compact, [9], 6);
    expect((await alice.closed).code).toBe(CloseCode.Unsupported);
  });

  it("refuses sockets for rooms nobody created", async () => {
    const response = await exports.default.fetch(`${BASE}/api/rooms/${"A".repeat(22)}/ws`, {
      headers: { Upgrade: "websocket" },
    });
    expect(response.status).toBe(404);
    expect(response.webSocket).toBeNull();
  });
});

describe("images", () => {
  const image = (room: string, id: string) => `${BASE}/api/rooms/${room}/images/${id}`;

  it("stores each image once, for its room only", async () => {
    const [room, other] = [await createRoom(), await createRoom()];
    const put = (url: string, bytes: number[]) =>
      exports.default.fetch(url, { method: "PUT", body: new Uint8Array(bytes) });

    expect((await put(image(room, "abc"), [1, 2, 3])).status).toBe(201);
    expect((await put(image(room, "abc"), [6, 6])).status).toBe(200);

    const response = await exports.default.fetch(image(room, "abc"));
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("application/octet-stream");
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect([...new Uint8Array(await response.arrayBuffer())]).toEqual([1, 2, 3]);

    expect((await exports.default.fetch(image(other, "abc"))).status).toBe(404);
    expect((await put(image("A".repeat(22), "abc"), [1])).status).toBe(404);
  });

  it("rejects images over the size limit", async () => {
    const room = await createRoom();
    const response = await exports.default.fetch(image(room, "big"), {
      method: "PUT",
      body: new Uint8Array(LIMITS.imageBytes + 1),
    });
    expect(response.status).toBe(413);
    await response.body?.cancel();
    expect((await exports.default.fetch(image(room, "big"))).status).toBe(404);
  });
});

describe("share page", () => {
  it("says a room exists and that opening it needs the extension", async () => {
    const room = await createRoom();
    const response = await exports.default.fetch(`${BASE}/r/${room}`);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("Install Doodlepin");
  });

  it("is not found for rooms nobody created, and stores nothing for them", async () => {
    const room = "B".repeat(22);
    const response = await exports.default.fetch(`${BASE}/r/${room}`);
    expect(response.status).toBe(404);
    expect(await response.text()).toContain("doesn't lead anywhere");

    await runInDurableObject(env.ROOMS.getByName(room), (_, state) => {
      const tables = state.storage.sql.exec("SELECT name FROM sqlite_master WHERE name = 'updates'").toArray();
      expect(tables).toEqual([]);
    });
  });
});
