import { ROOM_ID } from "../../server/src/protocol";

/** The room server, from build configuration. Tests build against a local one. */
export const SERVER: string = import.meta.env.VITE_DOODLEPIN_SERVER || "https://doodlepin.1001058991.ca";
const SERVER_ORIGIN = new URL(SERVER).origin;

/**
 * A share link is the room's page on the server, with what a joiner needs
 * and the server must never see in its #fragment, which browsers don't
 * send: `v=1&k=<key>&u=<site>`. v is the format's version, k the room's key
 * (32 random bytes, base64url), which phase 5 encrypts with, and u the
 * shared page's URL. A newer Doodlepin can change everything after v.
 */
const VERSION = "1";
const KEY = /^[A-Za-z0-9_-]{43}$/;

export interface ShareLink {
  room: string;
  key: string;
  site: string;
}

export type ParsedLink =
  | { ok: true; link: ShareLink }
  // outdated: a newer Doodlepin made it. invalid: it's cut short or garbled.
  | { ok: false; reason: "outdated" | "invalid" };

export function shareLink({ room, key, site }: ShareLink) {
  return `${SERVER_ORIGIN}/r/${room}#${new URLSearchParams({ v: VERSION, k: key, u: site })}`;
}

/**
 * Whether a URL is a room's page on the configured server, the only place
 * Doodlepin accepts share links from.
 */
export function isSharePage(href: string) {
  try {
    const url = new URL(href);
    const match = url.pathname.match(/^\/r\/([^/]+)$/);
    return url.origin === SERVER_ORIGIN && !!match && ROOM_ID.test(match[1]);
  } catch {
    return false;
  }
}

/** Reads a share link, or returns null for any other URL. */
export function parseShareLink(href: string): ParsedLink | null {
  if (!isSharePage(href)) return null;
  const url = new URL(href);
  const params = new URLSearchParams(url.hash.slice(1));
  const version = params.get("v");
  if (version !== VERSION) {
    // A later version reads as a number; anything else is a broken link.
    return { ok: false, reason: version && /^\d+$/.test(version) && +version > +VERSION ? "outdated" : "invalid" };
  }
  const key = params.get("k") ?? "";
  const site = params.get("u") ?? "";
  let siteUrl: URL;
  try {
    siteUrl = new URL(site);
  } catch {
    return { ok: false, reason: "invalid" };
  }
  if (!KEY.test(key) || !/^https?:$/.test(siteUrl.protocol) || siteUrl.origin === SERVER_ORIGIN) {
    return { ok: false, reason: "invalid" };
  }
  return { ok: true, link: { room: url.pathname.slice(3), key, site: siteUrl.href } };
}

/** A new room key: 256 random bits in unpadded base64url. */
export function randomKey() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
