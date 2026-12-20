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
   */
  Compact: 2,
} as const;

/** Frames the room sends. */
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

/** Close codes the room uses, besides the standard ones. */
export const CloseCode = {
  /** A text frame, an unknown type, or a malformed frame. */
  Unsupported: 1003,
  /** A frame over the limits below. */
  TooBig: 1009,
  /** The room has LIMITS.peers editors connected. */
  RoomFull: 1013,
} as const;

export const LIMITS = {
  /**
   * Bytes in one update, after the type (and seq) bytes. Durable Object
   * SQLite stores values up to 2 MB.
   */
  updateBytes: 1024 * 1024,
  /** Bytes in one presence message, after the type byte. */
  presenceBytes: 16 * 1024,
  /** Editors connected to one room at once. */
  peers: 50,
  /** Bytes in one stored image. */
  imageBytes: 8 * 1024 * 1024,
} as const;

/** Room IDs are 16 random bytes in unpadded base64url. */
export const ROOM_ID = /^[A-Za-z0-9_-]{22}$/;

/** Image IDs are the editor's file IDs. */
export const IMAGE_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * A text frame the room answers with "pong" without waking, for editors that
 * want to check their connection.
 */
export const PING = "ping";
