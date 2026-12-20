import type { BinaryFileData, BinaryFiles } from "@excalidraw/excalidraw/types";
import * as Y from "yjs";
import { ClientMessage, CloseCode, IMAGE_ID, LIMITS, PING, ROOM_ID, ServerMessage } from "../../server/src/protocol";
import { cleanName } from "../shared/profile";
import type { Anchor, Cursor, RoomStatus } from "../shared/protocol";
import { SERVER } from "../shared/shareLink";

// Compact once a room replays this many updates, so joining stays quick.
const COMPACT_AT = 64;
// A socket that hears nothing, not even a pong, for three pings is dead, as
// after the computer sleeps. Background tabs run timers once a minute.
const PING_MS = 30_000;
const MAX_DELAY_MS = 30_000;

// Excalidraw's image types (IMAGE_MIME_TYPES). Editors upload and accept
// only these, since anyone in a room can upload anything, and an editor
// that receives another stops.
const IMAGE_DATA_URL = /^data:image\/(png|jpeg|gif|webp|svg\+xml|bmp|x-icon|avif|jfif);base64,[A-Za-z0-9+/]*={0,2}$/;

// Close codes after which reconnecting can't help, and why sharing stopped.
const STOPS: Record<number, RoomStatus> = {
  [CloseCode.Unsupported]: "broken",
  [CloseCode.TooBig]: "tooBig",
  [CloseCode.NotFound]: "gone",
  [CloseCode.Outdated]: "outdated",
};

/** What each editor in a room tells the others about its user. */
export interface Presence {
  // The same in each of the user's tabs.
  id: string;
  name: string;
  cursor: Cursor | null;
}

export interface RoomHooks {
  /** The images the editor has. */
  files(): BinaryFiles;
  /**
   * Applies an update from the room, with the images it uses that the
   * editor lacked. Updates arrive in the room's order.
   */
  receive(update: Uint8Array, files: BinaryFileData[]): void;
  /**
   * Another editor's presence, or null once it left or the connection
   * dropped. joined is true for the first presence of an editor that
   * connected after this one.
   */
  presence(peer: number, presence: Presence | null, joined: boolean): void;
  /** The room's status changed. The stopping ones are final. */
  status(status: RoomStatus): void;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The images used by the elements an update sets. */
function imagesIn(update: Uint8Array): string[] {
  const ids = new Set<string>();
  for (const struct of Y.decodeUpdate(update).structs) {
    if (!(struct instanceof Y.Item)) continue;
    for (const value of struct.content.getContent()) {
      if (typeof value?.fileId === "string") ids.add(value.fileId);
    }
  }
  return [...ids];
}

/** Whether applying an update changes a document. */
function changes(doc: Y.Doc, update: Uint8Array) {
  let changed = false;
  const onUpdate = () => (changed = true);
  doc.on("update", onUpdate);
  try {
    Y.applyUpdate(doc, update);
  } finally {
    doc.off("update", onUpdate);
  }
  return changed;
}

/** Creates a room on the server and returns its ID. */
export async function createRoom(): Promise<string> {
  const response = await fetch(`${SERVER}/api/rooms`, { method: "POST" });
  if (!response.ok) throw new Error(`Couldn't create a room: ${response.status}`);
  const { room } = (await response.json()) as { room?: unknown };
  if (typeof room !== "string" || !ROOM_ID.test(room)) throw new Error("The server sent no room");
  return room;
}

/** Whether a room exists, from its share page's status. Throws when the server can't say. */
export async function roomExists(room: string): Promise<boolean> {
  const response = await fetch(`${SERVER}/r/${room}`, { cache: "no-store" });
  if (response.status === 404) return false;
  if (!response.ok) throw new Error(`Couldn't check the room: ${response.status}`);
  return true;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const isText = (value: unknown, limit: number): value is string => typeof value === "string" && value.length <= limit;
const isCoordinate = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && Math.abs(value) < 1e7;

/** An anchor another editor sent, checked field by field; undefined if malformed. */
function readAnchor(value: unknown): Anchor | null | undefined {
  if (value === null) return null;
  const anchor = value as Partial<Anchor> | undefined;
  if (
    !isText(anchor?.tag, 64) ||
    !isText(anchor.exact, 64) ||
    !isText(anchor.prefix, 64) ||
    !isText(anchor.suffix, 64) ||
    !isCoordinate(anchor.dx) ||
    !isCoordinate(anchor.dy) ||
    (anchor.offset !== undefined && !(Number.isInteger(anchor.offset) && anchor.offset >= 0))
  ) {
    return undefined;
  }
  const { tag, exact, prefix, suffix, offset, dx, dy } = anchor;
  return { tag, exact, prefix, suffix, ...(offset === undefined ? {} : { offset }), dx, dy };
}

/** Another editor's presence, or null if it's malformed. Anyone in a room can send anything. */
function readPresence(bytes: Uint8Array): Presence | null {
  let value: Partial<Record<keyof Presence, unknown>>;
  try {
    value = JSON.parse(decoder.decode(bytes));
  } catch {
    return null;
  }
  if (!value || !isText(value.id, 64) || !value.id) return null;
  const name = typeof value.name === "string" ? cleanName(value.name) : "";
  let cursor: Cursor | null = null;
  if (value.cursor) {
    const { x, y, anchor } = value.cursor as Partial<Cursor>;
    const read = readAnchor(anchor ?? null);
    if (!isCoordinate(x) || !isCoordinate(y) || read === undefined) return null;
    cursor = { x, y, anchor: read };
  }
  return { id: value.id, name: name || "Someone", cursor };
}

/**
 * Syncs a page's document with its room until closed, reconnecting after
 * drops. Only the editor talks to the room. Update payloads and image bodies
 * pass through here alone, so phase 5 can encrypt them here.
 */
export function joinRoom(room: string, doc: Y.Doc, hooks: RoomHooks) {
  let closed = false;
  let socket: WebSocket | null = null;
  let attempts = 0;
  let retryTimer = 0;
  let pingTimer = 0;
  // The updates the room replayed on connecting, merged. Compacting sends
  // only these, so a merge holds nothing the room didn't store as an Update.
  let received = new Y.Doc();
  // The last replayed seq that applied, with every one before it, so a
  // merge never replaces an update this editor couldn't read.
  let lastSeq = 0;
  let broken = false;
  let synced = false;
  let backlog: Uint8Array[] = [];
  // Uploads and sends, in order, so each update follows its images.
  let outgoing = Promise.resolve();
  // Updates from the room, in order, each once its images are here.
  let incoming = Promise.resolve();
  // Images the room has.
  const uploaded = new Set<string>();
  const downloads = new Map<string, Promise<BinaryFileData | null>>();
  const base = `${SERVER}/api/rooms/${room}`;
  let status: RoomStatus | null = null;
  // This editor's presence, encoded, sent after each Synced and Join.
  let presence: Uint8Array | null = null;
  // Other editors this connection heard from, and those that connected
  // after it and haven't sent their presence yet.
  const peers = new Set<number>();
  const fresh = new Set<number>();

  function setStatus(next: RoomStatus) {
    if (next === status) return;
    status = next;
    hooks.status(next);
  }

  function sendPresence() {
    if (presence && synced && socket?.readyState === WebSocket.OPEN) socket.send(frame(ClientMessage.Presence, presence));
  }

  /** Retries a request until it settles, or until live() is false. */
  async function retry<T>(request: () => Promise<T>, live = () => !closed): Promise<T | null> {
    for (let delay = 1000; live(); delay = Math.min(delay * 2, MAX_DELAY_MS)) {
      try {
        return await request();
      } catch (error) {
        console.warn("Doodlepin: room request failed, retrying", error);
        await sleep(delay);
      }
    }
    return null;
  }

  /** Uploads an image. False if the room won't take it, as when it's too big. */
  async function upload(file: BinaryFileData) {
    const response = await fetch(`${base}/images/${file.id}`, { method: "PUT", body: file.dataURL });
    if (response.status === 404 || response.status === 413) return false;
    if (!response.ok) throw new Error(`Image upload failed: ${response.status}`);
    return true;
  }

  /** An image from the room, or null if it has none or it isn't an image. */
  async function download(id: string): Promise<BinaryFileData | null> {
    const response = await fetch(`${base}/images/${id}`);
    // Uploaders send no update before its images, so the room lost it.
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`Image download failed: ${response.status}`);
    const dataURL = await response.text();
    const type = dataURL.match(IMAGE_DATA_URL)?.[1];
    if (!type) return null;
    return {
      id: id as BinaryFileData["id"],
      dataURL: dataURL as BinaryFileData["dataURL"],
      mimeType: `image/${type}` as BinaryFileData["mimeType"],
      created: Date.now(),
    };
  }

  /** Stops syncing for good, and says why. Nothing queued is sent. */
  function stop(reason: RoomStatus) {
    if (closed) return;
    console.error("Doodlepin: stopped syncing with the room:", reason);
    close();
    for (const peer of peers) hooks.presence(peer, null, false);
    peers.clear();
    setStatus(reason);
  }

  function close() {
    closed = true;
    window.clearTimeout(retryTimer);
    window.clearInterval(pingTimer);
    socket?.close(1000);
    socket = null;
  }

  /**
   * Hands the editor an update from the room once it has the update's
   * images. Without one, it stops rather than store a drawing without it.
   */
  function deliver(update: Uint8Array, fileIds = imagesIn(update)) {
    const have = hooks.files();
    for (const id of fileIds) uploaded.add(id);
    const images = Promise.all(
      fileIds
        .filter((id) => !have[id])
        .map((id) => {
          let image = downloads.get(id);
          if (!image) {
            image = retry(() => download(id));
            downloads.set(id, image);
          }
          return image;
        }),
    );
    incoming = incoming.then(async () => {
      const downloaded = await images;
      if (closed) return;
      const files = downloaded.filter((file) => file !== null);
      if (files.length < downloaded.length) return stop("imageMissing");
      try {
        hooks.receive(update, files);
      } catch (error) {
        console.error("Doodlepin: couldn't apply a change from the room", error);
      }
      for (const id of fileIds) downloads.delete(id);
    });
  }

  /**
   * Sends an update after uploading the images it uses. With no synced
   * socket it drops it: the next connection's catch-up sends everything the
   * room lacks.
   */
  function send(update: Uint8Array) {
    // Bound to this socket now: an update queued for an earlier one must not
    // reach the next before its catch-up, which holds it anyway.
    const ws = socket;
    if (!ws || !synced) return;
    const current = () => socket === ws && !closed;
    outgoing = outgoing.then(async () => {
      if (!current()) return;
      // Later updates build on this one, so skipping it would strand them.
      // The whole document, on a first sync, can be too big too.
      if (update.byteLength > LIMITS.updateBytes) return stop("tooBig");
      const files = hooks.files();
      const missing = imagesIn(update).filter((id) => !uploaded.has(id));
      // Never publish an image others would reject.
      const shareable = (id: string) =>
        files[id] && IMAGE_ID.test(id) && files[id].dataURL.length <= LIMITS.imageBytes && IMAGE_DATA_URL.test(files[id].dataURL);
      if (!missing.every(shareable)) return stop("imageNotShared");
      const stored = await Promise.all(missing.map((id) => retry(() => upload(files[id]), current)));
      if (!current()) return;
      if (stored.includes(false)) return stop("imageNotShared");
      for (const id of missing) uploaded.add(id);
      if (ws.readyState === WebSocket.OPEN) ws.send(frame(ClientMessage.Update, update));
    });
  }

  function onFrame(ws: WebSocket, bytes: Uint8Array) {
    if (bytes[0] === ServerMessage.Update && bytes.length > 5) {
      const update = bytes.slice(5);
      if (synced) return deliver(update);
      try {
        Y.applyUpdate(received, update);
      } catch (error) {
        // Unreadable, perhaps from a newer or broken editor: skip it, and
        // never compact it away.
        console.error("Doodlepin: unreadable change from the room", error);
        broken = true;
        return;
      }
      if (!broken) lastSeq = new DataView(bytes.buffer, bytes.byteOffset).getUint32(1);
      backlog.push(update);
    } else if (bytes[0] === ServerMessage.Presence && bytes.length > 5) {
      const peer = new DataView(bytes.buffer, bytes.byteOffset).getUint32(1);
      const value = readPresence(bytes.subarray(5));
      if (!value) return;
      peers.add(peer);
      hooks.presence(peer, value, fresh.delete(peer));
    } else if (bytes[0] === ServerMessage.Join && bytes.length === 5) {
      fresh.add(new DataView(bytes.buffer, bytes.byteOffset).getUint32(1));
      sendPresence();
    } else if (bytes[0] === ServerMessage.Leave && bytes.length === 5) {
      const peer = new DataView(bytes.buffer, bytes.byteOffset).getUint32(1);
      fresh.delete(peer);
      if (peers.delete(peer)) hooks.presence(peer, null, false);
    } else if (bytes[0] === ServerMessage.Synced && !synced) {
      synced = true;
      attempts = 0;
      setStatus("live");
      sendPresence();
      // Compact only the replay, before sending anything. Once this editor
      // sends, the room stores its updates between the ones it relays, under
      // seqs this editor never learns, and a merge through a later seq
      // would delete them.
      if (backlog.length >= COMPACT_AT && lastSeq > 0) {
        const merged = Y.encodeStateAsUpdate(received);
        if (merged.byteLength <= LIMITS.updateBytes) ws.send(frame(ClientMessage.Compact, merged, lastSeq));
      }
      // The replay's history names images that only earlier versions used,
      // which nobody needs, so fetch only the live elements' images.
      const live = [...received.getMap<{ fileId?: unknown }>("elements").values()].flatMap((element) =>
        typeof element.fileId === "string" ? [element.fileId] : [],
      );
      if (backlog.length > 0) deliver(Y.mergeUpdates(backlog), [...new Set(live)]);
      backlog = [];
      // Everything this editor has that the room doesn't, such as drawings
      // from before the page was shared or made offline.
      const missing = Y.encodeStateAsUpdate(doc, Y.encodeStateVector(received));
      const probe = new Y.Doc();
      Y.applyUpdate(probe, Y.encodeStateAsUpdate(received));
      if (changes(probe, missing)) send(missing);
      // Live updates aren't kept: compacting uses only the replay.
      received = new Y.Doc();
    }
    // Others are for later versions.
  }

  function connect() {
    if (closed) return;
    const url = new URL(`${base}/ws`);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(url);
    ws.binaryType = "arraybuffer";
    socket = ws;
    outgoing = Promise.resolve();
    // A full room stays full until it lets this editor in.
    if (status !== "full") setStatus("connecting");
    received = new Y.Doc();
    lastSeq = 0;
    broken = false;
    synced = false;
    backlog = [];
    let heard = Date.now();
    ws.onmessage = ({ data }: MessageEvent<ArrayBuffer | string>) => {
      heard = Date.now();
      if (typeof data !== "string") onFrame(ws, new Uint8Array(data));
    };
    const drop = (code?: number) => {
      if (socket !== ws) return;
      socket = null;
      ws.onclose = ws.onmessage = null;
      ws.close();
      window.clearInterval(pingTimer);
      for (const peer of peers) hooks.presence(peer, null, false);
      peers.clear();
      fresh.clear();
      if (closed) return;
      const reason = code === undefined ? undefined : STOPS[code];
      if (reason) return stop(reason);
      if (code === CloseCode.RoomFull) setStatus("full");
      // Back off, with jitter so a room's editors don't all return at once.
      // A full room waits longest.
      const delay = code === CloseCode.RoomFull ? MAX_DELAY_MS : Math.min(MAX_DELAY_MS, 1000 * 2 ** attempts++);
      retryTimer = window.setTimeout(connect, delay * (0.5 + Math.random() / 2));
    };
    ws.onclose = ({ code }) => drop(code);
    pingTimer = window.setInterval(() => {
      if (Date.now() - heard > 3 * PING_MS) drop();
      else if (ws.readyState === WebSocket.OPEN) ws.send(PING);
    }, PING_MS);
  }

  connect();

  return {
    /** Shares a change this editor made. */
    send,
    /** Tells the room about this editor's user, now and to each editor that connects. */
    setPresence(value: Presence) {
      const bytes = encoder.encode(JSON.stringify(value));
      if (bytes.byteLength > LIMITS.presenceBytes) return;
      presence = bytes;
      // Alone, a moving cursor would only wake the room; the next Join gets
      // the latest presence.
      if (peers.size > 0 || fresh.size > 0) sendPresence();
    },
    close,
  };
}

export type Room = ReturnType<typeof joinRoom>;

/** A client frame: its type, then an optional seq, then the payload. */
function frame(type: number, payload: Uint8Array, seq?: number) {
  const head = seq === undefined ? 1 : 5;
  const bytes = new Uint8Array(head + payload.byteLength);
  bytes[0] = type;
  if (seq !== undefined) new DataView(bytes.buffer).setUint32(1, seq);
  bytes.set(payload, head);
  return bytes;
}
