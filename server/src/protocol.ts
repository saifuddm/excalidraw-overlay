// The wire protocol between Doodlepin editors and a room, over one WebSocket
// per editor. Every message is a binary frame whose first byte is its type.
// Updates and presence are opaque bytes to the server, so clients can encrypt
// them without the server changing. Numbers are big-endian unsigned 32-bit.
// This file has no Workers types, so the extension can import it.

/** Frames an editor sends. */
export const ClientMessage = {
  /**
   * [0][update]: store this update and relay it to the room. Every edit
   * reaches the room this way, never only inside a Compact.
   */
  Update: 0,
  /** [1][presence]: relay this to the room without storing it. */
  Presence: 1,
  /**
   * [2][seq][update]: replace every stored update up to and including seq
   * with this one, which must hold all of them (merged) and nothing that
   * wasn't already sent as an Update: another editor's merge can replace it.
   * Later updates stay. The room ignores a seq below its oldest stored one,
   * which another editor's merge already covers.
   *
   * seq must be one the room sent this editor. An editor never learns its
   * own updates' seqs, so it compacts what it got, best right after Synced.
   */
  Compact: 2,
} as const;

/** Frames the room sends. Editors ignore types they don't know. */
export const ServerMessage = {
  /**
   * [0][seq][update]: a stored update. On connecting, an editor gets every
   * stored update in seq order, then Synced; after that, others' new ones.
   * An editor never gets its own updates back.
   */
  Update: 0,
  /** [1][peer][presence]: another editor's presence. */
  Presence: 1,
  /** [2]: every update stored before this editor connected has been sent. */
  Synced: 2,
  /** [3][peer]: another editor connected; send it your presence. */
  Join: 3,
  /** [4][peer]: that editor left; drop its presence. May repeat. */
  Leave: 4,
} as const;

/**
 * Close codes the room uses, besides the standard ones, and what each means
 * for reconnecting. The room refuses a socket by accepting it and closing it
 * at once, because a browser can't see the status of a failed upgrade.
 * Reconnect with backoff after any other code, such as 1006 when offline.
 */
export const CloseCode = {
  /**
   * A text frame, an unknown type, or a malformed frame. Don't reconnect:
   * the same frame fails again.
   */
  Unsupported: 1003,
  /** A frame over LIMITS. Don't reconnect to resend it. */
  TooBig: 1009,
  /** The room has LIMITS.peers editors connected. Reconnect later. */
  RoomFull: 1013,
  /** Nobody created this room, or it's gone. Don't reconnect. */
  NotFound: 4404,
  /**
   * Reserved: this room needs a newer Doodlepin. Don't reconnect; ask the
   * user to update.
   */
  Outdated: 4426,
} as const;

export const LIMITS = {
  /**
   * Bytes in one update, after the type (and seq) bytes. A first sync and a
   * Compact each send a whole document, so this is the largest document a
   * room can hold: check the size before sending one. Durable Object SQLite
   * stores values up to 8 MB.
   */
  updateBytes: 4 * 1024 * 1024,
  /** Bytes in one presence message, after the type byte. */
  presenceBytes: 16 * 1024,
  /** Editors connected to one room at once. */
  peers: 50,
  /** Bytes in one stored image. */
  imageBytes: 8 * 1024 * 1024,
} as const;

/** Room IDs are 16 random bytes in unpadded base64url. */
export const ROOM_ID = /^[A-Za-z0-9_-]{22}$/;

/**
 * An image's ID in its room. The server treats it as an opaque name; once
 * images are encrypted, it must not be a plain hash of the image.
 */
export const IMAGE_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * A text frame the room answers with "pong" without waking, for editors that
 * want to check their connection.
 */
export const PING = "ping";
