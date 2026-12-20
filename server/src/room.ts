import { DurableObject } from "cloudflare:workers";
import { ClientMessage, CloseCode, LIMITS, PING, ServerMessage } from "./protocol";

interface Attachment {
  peer: number;
}

/**
 * One shared page's drawings: the Yjs updates its editors sent, in order, and
 * the editors connected now. It never reads an update or a presence message.
 * Everything it knows lives in storage or on the sockets, so it can hibernate
 * between messages.
 */
export class Room extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING, "pong"));
  }

  /**
   * The only place that writes a room's schema, so looking up a room nobody
   * created stores nothing.
   */
  create(): void {
    this.ctx.storage.sql.exec("CREATE TABLE updates (seq INTEGER PRIMARY KEY, data BLOB NOT NULL)");
    this.ctx.storage.kv.put("created", Date.now());
  }

  exists(): boolean {
    return this.ctx.storage.kv.get("created") !== undefined;
  }

  /** Connects an editor. The Worker only forwards WebSocket upgrades here. */
  async fetch(): Promise<Response> {
    if (!this.exists()) return refuse(CloseCode.NotFound, "Room not found");
    const sockets = this.ctx.getWebSockets();
    if (sockets.length >= LIMITS.peers) return refuse(CloseCode.RoomFull, "Room is full");

    const [client, server] = Object.values(new WebSocketPair());
    const taken = new Set(sockets.map(peerOf));
    let peer: number;
    do peer = crypto.getRandomValues(new Uint32Array(1))[0];
    while (taken.has(peer));
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ peer } satisfies Attachment);

    const stored = this.ctx.storage.sql.exec<{ seq: number; data: ArrayBuffer }>(
      "SELECT seq, data FROM updates ORDER BY seq",
    );
    for (const { seq, data } of stored) server.send(frame(ServerMessage.Update, seq, data));
    server.send(frame(ServerMessage.Synced));
    this.broadcast(server, frame(ServerMessage.Join, peer));
    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): void {
    if (typeof message === "string") return ws.close(CloseCode.Unsupported, "Expected a binary frame");
    const type = new Uint8Array(message)[0];

    if (type === ClientMessage.Presence) {
      if (message.byteLength - 1 > LIMITS.presenceBytes) return ws.close(CloseCode.TooBig, "Presence too big");
      this.broadcast(ws, frame(ServerMessage.Presence, peerOf(ws), message.slice(1)));
    } else if (type === ClientMessage.Update) {
      const update = message.slice(1);
      if (update.byteLength > LIMITS.updateBytes) return ws.close(CloseCode.TooBig, "Update too big");
      if (update.byteLength === 0) return ws.close(CloseCode.Unsupported, "Empty update");
      const { seq } = this.ctx.storage.sql
        .exec<{ seq: number }>("INSERT INTO updates (data) VALUES (?) RETURNING seq", update)
        .one();
      this.broadcast(ws, frame(ServerMessage.Update, seq, update));
    } else if (type === ClientMessage.Compact && message.byteLength > 5) {
      const upTo = new DataView(message).getUint32(1);
      const update = message.slice(5);
      if (update.byteLength > LIMITS.updateBytes) return ws.close(CloseCode.TooBig, "Update too big");
      const { first, last } = this.ctx.storage.sql
        .exec<{ first: number | null; last: number | null }>(
          "SELECT min(seq) AS first, max(seq) AS last FROM updates",
        )
        .one();
      if (upTo < 1 || last === null || upTo > last) return ws.close(CloseCode.Unsupported, "No such update");
      // Another editor already folded everything this merge holds into a
      // later seq, as happens when two compact at once.
      if (upTo < first!) return;
      // The merged update keeps the last seq it replaces, so it still sorts
      // before the updates it doesn't hold.
      this.ctx.storage.transactionSync(() => {
        this.ctx.storage.sql.exec("DELETE FROM updates WHERE seq <= ?", upTo);
        this.ctx.storage.sql.exec("INSERT INTO updates (seq, data) VALUES (?, ?)", upTo, update);
      });
    } else {
      ws.close(CloseCode.Unsupported, "Unknown message");
    }
  }

  webSocketClose(ws: WebSocket, code: number, reason: string): void {
    this.leave(ws);
    // Complete the closing handshake, echoing a code we're allowed to send.
    if (code >= 1000 && code < 5000 && ![1004, 1005, 1006, 1015].includes(code)) ws.close(code, reason);
    else ws.close();
  }

  webSocketError(ws: WebSocket): void {
    this.leave(ws);
  }

  private leave(ws: WebSocket) {
    this.broadcast(ws, frame(ServerMessage.Leave, peerOf(ws)));
  }

  private broadcast(from: WebSocket, data: ArrayBuffer) {
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === from || ws.readyState !== WebSocket.OPEN) continue;
      try {
        ws.send(data);
      } catch {
        // An editor that missed an update could later compact it away, so
        // make it reconnect and get the stored updates again.
        try {
          ws.close(1011, "Send failed");
        } catch {
          // It closed meanwhile; its close event tells the others.
        }
      }
    }
  }
}

/**
 * Turns a WebSocket upgrade away with a close code, which a browser can see,
 * unlike an HTTP status.
 */
export function refuse(code: number, reason: string): Response {
  const [client, server] = Object.values(new WebSocketPair());
  server.accept();
  server.close(code, reason);
  return new Response(null, { status: 101, webSocket: client });
}

function peerOf(ws: WebSocket): number {
  return (ws.deserializeAttachment() as Attachment).peer;
}

/** A server frame: its type, then an optional number, then the payload. */
function frame(type: number, number?: number, payload?: ArrayBuffer): ArrayBuffer {
  const head = number === undefined ? 1 : 5;
  const bytes = new Uint8Array(head + (payload?.byteLength ?? 0));
  bytes[0] = type;
  if (number !== undefined) new DataView(bytes.buffer).setUint32(1, number);
  if (payload) bytes.set(new Uint8Array(payload), head);
  return bytes.buffer;
}
