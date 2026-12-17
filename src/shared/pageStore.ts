import type { BinaryFileData } from "@excalidraw/excalidraw/types";
import type { Anchor } from "./protocol";

// The editor iframe and the service worker run on the extension origin, so
// they share this database and pages can't open it.
const DB_NAME = "excalidraw-annotate-pages";
const PAGES = "pages";
// Images live apart from the scene, so an autosave writes only new ones.
const FILES = "files";

export interface PageRecord {
  url: string;
  // The scene without its images.
  sceneJson: string;
  anchors: Record<string, Anchor | null>;
  // Number of annotations, so the worker can tell whether to open the overlay.
  count: number;
  updated: number;
}

/**
 * One scene per page: origin, path and query, without the fragment or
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
    const request = indexedDB.open(DB_NAME, 2);
    request.onupgradeneeded = () => {
      const db = request.result;
      // Version 1 kept images inside the scene; start over.
      for (const name of [...db.objectStoreNames]) db.deleteObjectStore(name);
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
): Promise<{ record: PageRecord; files: BinaryFileData[] } | null> {
  const db = await openDb();
  const tx = db.transaction([PAGES, FILES]);
  const page = tx.objectStore(PAGES).get(url);
  const files = tx.objectStore(FILES).getAll(filesOf(url));
  await done(tx);
  const record = page.result as PageRecord | undefined;
  if (!record) return null;
  return {
    record,
    files: (files.result as { file: BinaryFileData }[]).map((entry) => entry.file),
  };
}

/** Saves the scene, writes newFiles, and deletes the removed images. */
export async function savePage(
  record: PageRecord,
  newFiles: BinaryFileData[],
  removedFileIds: string[],
): Promise<void> {
  const db = await openDb();
  const tx = db.transaction([PAGES, FILES], "readwrite");
  tx.objectStore(PAGES).put(record);
  const files = tx.objectStore(FILES);
  for (const file of newFiles) files.put({ url: record.url, id: file.id, file });
  for (const id of removedFileIds) files.delete([record.url, id]);
  // Commit now rather than when the event loop idles: the tab may be closing.
  tx.commit();
  await done(tx);
}
