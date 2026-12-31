// The few parts of the library ws that are used here.
declare module 'ws' {
  import type { EventEmitter } from 'node:events'; import type { IncomingMessage } from 'node:http'; import type { Duplex } from 'node:stream';
  export class WebSocket extends EventEmitter { constructor(url: string, o?: { headers?: Record<string, string>; handshakeTimeout?: number; maxPayload?: number }); static OPEN: number; readyState: number; bufferedAmount: number; send(d: string | Buffer): void; close(code?: number, why?: string): void; terminate(): void }
  export class WebSocketServer extends EventEmitter { constructor(o: { noServer?: boolean; port?: number; host?: string; maxPayload?: number; server?: any }); handleUpgrade(r: IncomingMessage, s: Duplex, head: Buffer, f: (w: WebSocket) => void): void; close(f?: () => void): void; clients: Set<WebSocket> }
}
