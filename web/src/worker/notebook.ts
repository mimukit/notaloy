import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env";

/** Holds all notes of a deployment. There is only one. The Worker has checked the login of every request before. */
export class Notebook extends DurableObject<Env> {
  override async fetch(): Promise<Response> {
    const { 0: client, 1: server } = new WebSocketPair();
    // Not `server.accept()`: this way the object can leave memory while pages stay connected.
    this.ctx.acceptWebSocket(server);
    server.send(JSON.stringify({ type: "hello" }));
    return new Response(null, { status: 101, webSocket: client });
  }

  // The page only listens.
  override webSocketMessage(): void {}
}
