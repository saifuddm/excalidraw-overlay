import type { BinaryFileData } from "@excalidraw/excalidraw/types";

// The editor iframe and the service worker run on the extension origin, so
// they share this database and pages can't open it.
const DB_NAME = "doodlepin-v1";
const PAGES = "pages";
// Images live apart from the annotations, so an autosave writes only new ones.
const FILES = "files";

export interface PageRecord {
  url: string;
  // The page's Yjs document, encoded with Y.encodeStateAsUpdate.
  state: Uint8Array;
  // Number of annotations, so the worker can tell whether to open the overlay
  // without loading Yjs.
  count: number;
  updated: number;
}

/**
 * One document per page: origin, path and query, without the fragment or
 * tracking parameters.
 */
export function pageKey(href: string): string {
  const url = new URL(href);
  url.hash = "";
  for (const name of [...url.searchParams.keys()]) {
    if (/^(utm_|fbclid$|gclid$)/.test(name)) url.searchParams.delete(name);
  }
  return url.href;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore(PAGES, { keyPath: "url" });
      db.createObjectStore(FILES, { keyPath: ["url", "id"] });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return dbPromise;
}

// Every [url, id] key sorts between [url] and [url, []].
const filesOf = (url: string) => IDBKeyRange.bound([url], [url, []]);

function done(tx: IDBTransaction) {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

/** Whether a page has annotations, without reading its images. */
export async function countAnnotations(url: string): Promise<number> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const request = db.transaction(PAGES).objectStore(PAGES).get(url);
    request.onsuccess = () => resolve((request.result as PageRecord | undefined)?.count ?? 0);
    request.onerror = () => reject(request.error);
  });
}

export async function loadPage(
  url: string,
): Promise<{ state: Uint8Array | null; files: BinaryFileData[] }> {
  const db = await openDb();
  const tx = db.transaction([PAGES, FILES]);
  const page = tx.objectStore(PAGES).get(url);
  const files = tx.objectStore(FILES).getAll(filesOf(url));
  await done(tx);
  return {
    state: (page.result as PageRecord | undefined)?.state ?? null,
    files: (files.result as { file: BinaryFileData }[]).map((entry) => entry.file),
  };
}

/**
 * Saves a page's document, writes newFiles, and deletes the removed images.
 * merge gets the stored state inside the transaction and returns the record
 * to store, so another tab's save can't land between the read and the write.
 */
export async function savePage(
  url: string,
  merge: (stored: Uint8Array | null) => Omit<PageRecord, "url">,
  newFiles: BinaryFileData[],
  removedFileIds: string[],
): Promise<void> {
  const db = await openDb();
  const tx = db.transaction([PAGES, FILES], "readwrite");
  const pages = tx.objectStore(PAGES);
  const stored = pages.get(url);
  stored.onsuccess = () => {
    const record = stored.result as PageRecord | undefined;
    pages.put({ url, ...merge(record?.state ?? null) });
    // Commit now rather than when the event loop idles: the tab may be closing.
    tx.commit();
  };
  const files = tx.objectStore(FILES);
  for (const file of newFiles) files.put({ url, id: file.id, file });
  for (const id of removedFileIds) files.delete([url, id]);
  await done(tx);
}
