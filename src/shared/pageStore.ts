import type { BinaryFileData } from "@excalidraw/excalidraw/types";

// The editor iframe and the service worker run on the extension origin, so
// they share this database and pages can't open it.
const DB_NAME = "doodlepin-v1";
const PAGES = "pages";
// Each save appends its changes to the page's Yjs document here. Loading a
// page folds them into one.
const UPDATES = "updates";
// Images live apart from the annotations, so an autosave writes only new ones.
const FILES = "files";
// The room each shared page syncs with, by page key. It lives here, not in
// chrome.storage.local, because content scripts can read that, and a room ID
// is all it takes to join.
const ROOMS = "rooms";

// Number of annotations, so the worker can tell whether to open the overlay
// without loading Yjs, and when they last changed. A save counts only what
// its tab knows of, so its 0 can miss another tab's; folded marks a count
// taken from every saved update.
interface PageRecord {
  url: string;
  count: number;
  folded: boolean;
  updated: number;
}

/**
 * One document per page: origin, path and query, without the fragment or
 * tracking parameters.
 */
export function pageKey(href: string): string {
  const url = new URL(href);
  url.hash = "";
  // Firefox content scripts can't iterate searchParams.keys() ("is not
  // iterable"), so collect the names with forEach.
  const tracking: string[] = [];
  url.searchParams.forEach((_, name) => {
    if (/^(utm_|fbclid$|gclid$)/.test(name)) tracking.push(name);
  });
  for (const name of tracking) url.searchParams.delete(name);
  return url.href;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 2);
    request.onupgradeneeded = () => {
      const db = request.result;
      const create = (name: string, keyPath: string | string[]) => {
        if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath });
      };
      create(PAGES, "url");
      create(UPDATES, ["url", "id"]);
      create(FILES, ["url", "id"]);
      create(ROOMS, "url");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return dbPromise;
}

// Every [url, id] key sorts between [url] and [url, []].
const keysOf = (url: string) => IDBKeyRange.bound([url], [url, []]);

function done(tx: IDBTransaction) {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

/**
 * Whether a page may have annotations, without loading them. A save's 0
 * isn't sure, so it says yes, and the editor that opens folds to find out.
 */
export async function mayHaveAnnotations(url: string): Promise<boolean> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const request = db.transaction(PAGES).objectStore(PAGES).get(url);
    request.onsuccess = () => {
      const record = request.result as PageRecord | undefined;
      resolve(!!record && (record.count > 0 || !record.folded));
    };
    request.onerror = () => reject(request.error);
  });
}

/**
 * A shared page's room and the key from its link, which phase 5 encrypts
 * with. Records carry no version: phase 5 must read one without a version
 * as a plaintext version 1 room.
 */
export interface RoomRecord {
  room: string;
  key: string;
}

const readRoom = (value: unknown): RoomRecord | null => {
  const record = value as Partial<RoomRecord> | undefined;
  return typeof record?.room === "string" && typeof record.key === "string"
    ? { room: record.room, key: record.key }
    : null;
};

/** The room a page is shared in, if any. */
export async function roomOf(url: string): Promise<RoomRecord | null> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const request = db.transaction(ROOMS).objectStore(ROOMS).get(url);
    request.onsuccess = () => resolve(readRoom(request.result));
    request.onerror = () => reject(request.error);
  });
}

/**
 * Puts a page in a room if it's still in the one expected, or in none when
 * expected is null, in one transaction. Returns the room the page is in
 * afterwards: record when it was put, else the one another tab put first.
 */
export async function setRoomIf(url: string, expected: string | null, record: RoomRecord): Promise<RoomRecord | null> {
  const db = await openDb();
  const tx = db.transaction(ROOMS, "readwrite");
  const store = tx.objectStore(ROOMS);
  const request = store.get(url);
  let result: RoomRecord | null = null;
  request.onsuccess = () => {
    result = readRoom(request.result);
    if ((result?.room ?? null) !== expected) return;
    store.put({ url, room: record.room, key: record.key });
    result = record;
  };
  await done(tx);
  return result;
}

/** Takes a page out of a room, unless another tab has since moved it to another. */
export async function leaveRoom(url: string, room: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(ROOMS, "readwrite");
  const store = tx.objectStore(ROOMS);
  const request = store.get(url);
  request.onsuccess = () => {
    if ((request.result as RoomRecord | undefined)?.room === room) store.delete(url);
  };
  await done(tx);
}

/** A page's stored updates, unfolded, to read without changing anything. */
export async function storedUpdates(url: string): Promise<Uint8Array[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const request = db.transaction(UPDATES).objectStore(UPDATES).getAll(keysOf(url));
    request.onsuccess = () => resolve((request.result as { update: Uint8Array }[]).map((entry) => entry.update));
    request.onerror = () => reject(request.error);
  });
}

/**
 * Folds a page's stored updates into one and returns the images its
 * document uses, deleting the others. fold gets the updates inside the
 * transaction and returns the merged document, its annotation count and the
 * images it uses. Only here, with every saved change in view, is it safe to
 * delete an image: another tab may have started using it again.
 */
export async function foldPage(
  url: string,
  fold: (updates: Uint8Array[]) => { state: Uint8Array; count: number; fileIds: Set<string> },
): Promise<BinaryFileData[]> {
  const db = await openDb();
  const tx = db.transaction([PAGES, UPDATES, FILES], "readwrite");
  const pages = tx.objectStore(PAGES);
  const updates = tx.objectStore(UPDATES);
  const files = tx.objectStore(FILES);
  const page = pages.get(url);
  const stored = updates.getAll(keysOf(url));
  const images = files.getAll(keysOf(url));
  const kept: BinaryFileData[] = [];
  // Requests finish in order, so the others are done by now.
  images.onsuccess = () => {
    const record = page.result as PageRecord | undefined;
    const entries = stored.result as { update: Uint8Array }[];
    const { state, count, fileIds } = fold(entries.map((entry) => entry.update));
    if (entries.length > 1) {
      updates.delete(keysOf(url));
      updates.put({ url, id: crypto.randomUUID(), update: state });
    }
    for (const { file } of images.result as { file: BinaryFileData }[]) {
      if (fileIds.has(file.id)) kept.push(file);
      else files.delete([url, file.id]);
    }
    if (record && (record.count !== count || !record.folded)) pages.put({ ...record, count, folded: true });
  };
  await done(tx);
  return kept;
}

/**
 * Appends a change, if any, to a page's document and writes its new images.
 * It makes no request it has to wait on, so it commits even from a closing tab.
 */
export async function savePage(
  url: string,
  update: Uint8Array | null,
  count: number,
  newFiles: BinaryFileData[],
): Promise<void> {
  const db = await openDb();
  const tx = db.transaction([PAGES, UPDATES, FILES], "readwrite");
  if (update) tx.objectStore(UPDATES).put({ url, id: crypto.randomUUID(), update });
  tx.objectStore(PAGES).put({ url, count, folded: false, updated: Date.now() } satisfies PageRecord);
  const files = tx.objectStore(FILES);
  for (const file of newFiles) files.put({ url, id: file.id, file });
  // Commit now rather than when the event loop idles: the tab may be closing.
  tx.commit();
  await done(tx);
}
