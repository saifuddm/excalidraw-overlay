import { CloseCode, IMAGE_ID, LIMITS, ROOM_ID } from "./protocol";
import { refuse } from "./room";
import { sharePage } from "./share";

export { Room } from "./room";

const REPOSITORY = "https://github.com/saifuddm/doodlepin";

// Editors call the API from an extension page, and nothing in it uses
// cookies, so any origin may.
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, PUT, POST",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Max-Age": "86400",
};

export default {
  async fetch(request, env): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === "/") return Response.redirect(REPOSITORY, 302);

    const share = pathname.match(/^\/r\/([^/]+)$/);
    if (share && ROOM_ID.test(share[1]) && request.method === "GET") {
      return sharePage(await env.ROOMS.getByName(share[1]).exists());
    }

    const socket = pathname.match(/^\/api\/rooms\/([^/]+)\/ws$/);
    if (socket) {
      // A WebSocket response can't take headers, and needs no CORS.
      if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
        return new Response("Expected a WebSocket upgrade", { status: 426 });
      }
      if (!ROOM_ID.test(socket[1])) return refuse(CloseCode.NotFound, "Room not found");
      return env.ROOMS.getByName(socket[1]).fetch(request);
    }

    const image = pathname.match(/^\/api\/rooms\/([^/]+)\/images\/([^/]+)$/);
    let response: Response;
    if (!pathname.startsWith("/api/")) {
      return new Response("Not found", { status: 404 });
    } else if (request.method === "OPTIONS") {
      response = new Response(null, { status: 204 });
    } else if (pathname === "/api/rooms") {
      response = request.method === "POST" ? await createRoom(request, env) : notAllowed("POST");
    } else if (image && ROOM_ID.test(image[1]) && IMAGE_ID.test(image[2])) {
      const [, room, id] = image;
      const key = `rooms/${room}/images/${id}`;
      if (request.method === "PUT") response = await putImage(request, env, room, key);
      else if (request.method === "GET") response = await getImage(env, key);
      else response = notAllowed("GET, PUT");
    } else {
      response = new Response("Not found", { status: 404 });
    }
    for (const [name, value] of Object.entries(CORS)) response.headers.set(name, value);
    return response;
  },
} satisfies ExportedHandler<Env>;

async function createRoom(request: Request, env: Env): Promise<Response> {
  if (!(await allowWrite(request, env))) return tooMany();
  const room = randomId();
  await env.ROOMS.getByName(room).create();
  return Response.json({ room }, { status: 201 });
}

/**
 * Stores an image's bytes, which phase 5 encrypts, once. Its ID names its
 * contents, so a second upload of the same ID changes nothing.
 */
async function putImage(request: Request, env: Env, room: string, key: string): Promise<Response> {
  const length = Number(request.headers.get("Content-Length"));
  if (!request.body || !Number.isInteger(length) || length <= 0) {
    return new Response("Content-Length required", { status: 411 });
  }
  if (length > LIMITS.imageBytes) return new Response("Image too big", { status: 413 });
  if (!(await allowWrite(request, env))) return tooMany();
  if (!(await env.ROOMS.getByName(room).exists())) return new Response("Room not found", { status: 404 });
  const stored = await env.IMAGES.put(key, request.body, {
    onlyIf: new Headers({ "If-None-Match": "*" }),
  });
  return new Response(null, { status: stored ? 201 : 200 });
}

async function getImage(env: Env, key: string): Promise<Response> {
  const object = await env.IMAGES.get(key);
  if (!object) return new Response("Image not found", { status: 404 });
  return new Response(object.body, {
    headers: {
      // Anyone in a room can upload any bytes, so never let a browser render
      // them as a page on this origin.
      "Content-Type": "application/octet-stream",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "Cache-Control": "private, max-age=31536000, immutable",
      ETag: object.httpEtag,
    },
  });
}

async function allowWrite(request: Request, env: Env): Promise<boolean> {
  const key = request.headers.get("CF-Connecting-IP") ?? "unknown";
  return (await env.WRITE_LIMITER.limit({ key })).success;
}

function tooMany(): Response {
  return new Response("Too many requests", { status: 429, headers: { "Retry-After": "60" } });
}

function notAllowed(allow: string): Response {
  return new Response("Method not allowed", { status: 405, headers: { Allow: allow } });
}

/** 128 random bits, as an unguessable room ID that matches ROOM_ID. */
function randomId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
