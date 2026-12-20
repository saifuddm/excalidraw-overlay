import type { BinaryFileData, BinaryFiles } from "@excalidraw/excalidraw/types";
import * as Y from "yjs";
import { ClientMessage, CloseCode, IMAGE_ID, LIMITS, PING, ServerMessage } from "../../server/src/protocol";

/** The room server, from build configuration. Tests build against a local one. */
const SERVER: string = import.meta.env.VITE_DOODLEPIN_SERVER || "https://doodlepin.1001058991.ca";

// Compact once the room sent this many updates, so joining stays quick.
const COMPACT_AT = 64;
// A socket that hears nothing, not even a pong, for three pings is dead, as
// after the computer sleeps. Background tabs run timers once a minute.
const PING_MS = 30_000;
const MAX_DELAY_MS = 30_000;

// Images Excalidraw draws. Anyone in a room can upload anything.
const IMAGE_DATA_URL = /^data:image\/(png|jpeg|gif|webp|svg\+xml|bmp|avif);base64,[A-Za-z0-9+/]*={0,2}$/;

// Close codes after which reconnecting can't help, and what to tell the user.
const STOPS: Record<number, string> = {
  [CloseCode.Unsupported]: "Doodlepin stopped sharing this page after an error. Reload to try again.",
  [CloseCode.TooBig]: "This page's drawings are too big to share. Changes here stay on this computer.",
  [CloseCode.NotFound]: "This page's shared room is gone. Changes here stay on this computer.",
  [CloseCode.Outdated]: "Update Doodlepin to keep sharing this page.",
};

export interface RoomHooks {
  /** The images the editor has. */
  files(): BinaryFiles;
  /**
   * Applies an update from the room, with the images it uses that the
   * editor lacked. Updates arrive in the room's order.
   */
  receive(update: Uint8Array, files: BinaryFileData[]): void;
  /** The room stopped syncing for good. */
  stopped(message: string): void;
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
  // The updates this connection got from the room, merged. Compacting sends
  // only these, so a merge holds nothing the room didn't store as an Update.
  let received = new Y.Doc();
  // The last seq that applied, with every one before it, so a merge never
  // replaces an update this editor couldn't read; and how many the room sent.
  let lastSeq = 0;
  let broken = false;
  let rows = 0;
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

  /** Retries a request until it settles or the room closes. */
  async function retry<T>(request: () => Promise<T>): Promise<T | null> {
    for (let delay = 1000; !closed; delay = Math.min(delay * 2, MAX_DELAY_MS)) {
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
    // Its uploader couldn't store it, so no one has it.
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

  /** Hands the editor an update from the room once it has the update's images. */
  function deliver(update: Uint8Array) {
    const fileIds = imagesIn(update);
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
      const files = (await images).filter((file) => file !== null);
      if (closed) return;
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
   * socket it waits: the next connection sends everything the room lacks.
   */
  function send(update: Uint8Array) {
    outgoing = outgoing.then(async () => {
      const ws = socket;
      if (!ws || !synced) return;
      // The whole document, on a first sync, can be too big too.
      if (update.byteLength > LIMITS.updateBytes) {
        console.error("Doodlepin: too big to share", update.byteLength);
        return;
      }
      const files = hooks.files();
      await Promise.all(
        imagesIn(update).map(async (id) => {
          if (uploaded.has(id) || !files[id] || !IMAGE_ID.test(id)) return;
          if (await retry(() => upload(files[id]))) uploaded.add(id);
        }),
      );
      if (socket === ws && ws.readyState === WebSocket.OPEN) ws.send(frame(ClientMessage.Update, update));
    });
  }

  /** Replaces the updates the room sent with their merge, once there are many. */
  function compactIfDue() {
    if (rows < COMPACT_AT || lastSeq < 1) return;
    const ws = socket!;
    const merged = Y.encodeStateAsUpdate(received);
    if (merged.byteLength > LIMITS.updateBytes) return;
    outgoing = outgoing.then(() => {
      if (socket === ws && ws.readyState === WebSocket.OPEN) ws.send(frame(ClientMessage.Compact, merged, lastSeq));
    });
    rows = 1;
  }

  function onFrame(bytes: Uint8Array) {
    if (bytes[0] === ServerMessage.Update && bytes.length > 5) {
      const seq = new DataView(bytes.buffer, bytes.byteOffset).getUint32(1);
      const update = bytes.slice(5);
      try {
        Y.applyUpdate(received, update);
      } catch (error) {
        // Unreadable, perhaps from a newer or broken editor: skip it, and
        // never compact it away.
        console.error("Doodlepin: unreadable change from the room", error);
        broken = true;
        return;
      }
      if (!broken) lastSeq = seq;
      rows++;
      if (!synced) {
        backlog.push(update);
        return;
      }
      deliver(update);
      compactIfDue();
    } else if (bytes[0] === ServerMessage.Synced && !synced) {
      synced = true;
      attempts = 0;
      if (backlog.length > 0) deliver(Y.mergeUpdates(backlog));
      backlog = [];
      // Everything this editor has that the room doesn't, such as drawings
      // from before the page was shared or made offline.
      const missing = Y.encodeStateAsUpdate(doc, Y.encodeStateVector(received));
      const probe = new Y.Doc();
      Y.applyUpdate(probe, Y.encodeStateAsUpdate(received));
      if (changes(probe, missing)) send(missing);
      compactIfDue();
    }
    // Others, such as presence, are for later versions.
  }

  function connect() {
    if (closed) return;
    const url = new URL(`${base}/ws`);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(url);
    ws.binaryType = "arraybuffer";
    socket = ws;
    received = new Y.Doc();
    lastSeq = 0;
    broken = false;
    rows = 0;
    synced = false;
    backlog = [];
    let heard = Date.now();
    ws.onmessage = ({ data }: MessageEvent<ArrayBuffer | string>) => {
      heard = Date.now();
      if (typeof data !== "string") onFrame(new Uint8Array(data));
    };
    const drop = (code?: number) => {
      if (socket !== ws) return;
      socket = null;
      ws.onclose = ws.onmessage = null;
      ws.close();
      window.clearInterval(pingTimer);
      if (closed) return;
      const stop = code === undefined ? undefined : STOPS[code];
      if (stop) {
        console.error("Doodlepin: room closed", code);
        hooks.stopped(stop);
        return;
      }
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
    close() {
      closed = true;
      window.clearTimeout(retryTimer);
      window.clearInterval(pingTimer);
      socket?.close(1000);
      socket = null;
    },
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
