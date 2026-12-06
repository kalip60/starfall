// Peer-to-peer transport for co-op (WebRTC data channels via PeerJS), so the game needs no server of its own and
// runs from static hosting such as GitHub Pages. PeerJS's free public broker only introduces the browsers; game
// traffic then flows directly between them.
//
// A Link behaves like the old relay socket, with the same text messages:
//   host  receives "<peer>|<payload>" from a guest, and "@ok", "@join:<peer>", "@leave:<peer>", "@error:<reason>"
//   host  sends    "<peer>|<payload>" to one guest, or "*|<payload>" to every guest
//   guest receives "<payload>" from the host, and "@you:<peer>", "@closed", "@error:<reason>"
import Peer, { DataConnection } from 'peerjs';

const MAX_GUESTS = 7;
const MAX_FRAME = 64 * 1024; // guests only send inputs and button presses
/** Data channels cap message size, so long messages go out in pieces: "+" more follows, "." last piece. */
const CHUNK = 16 * 1024;
/** Skip a send to a guest whose channel is this far behind (they catch up on the next snapshot). */
const BACKLOG = 4 * 1024 * 1024;
const idFor = (code: string) => `starfall-coop-${code.toLowerCase()}`;

export const OPEN = 1;

export class Link {
  readyState = 0;
  onmessage: (e: { data: string }) => void = () => {};
  onclose: () => void = () => {};
  private peer: Peer;
  private guests = new Map<number, DataConnection>();
  private hostConn: DataConnection | null = null;
  private closed = false;

  constructor(code: string, private role: 'host' | 'guest') {
    this.peer = role === 'host' ? new Peer(idFor(code)) : new Peer();
    this.peer.on('error', err => {
      const type = (err as { type?: string }).type;
      if (type === 'unavailable-id') this.emit('@error:Room code already in use');
      else if (type === 'peer-unavailable') this.emit('@error:No session with that code');
      else if (type === 'network' || type === 'server-error' || type === 'socket-error' || type === 'socket-closed')
        this.emit('@error:Could not reach the co-op matchmaking server');
      else this.emit('@error:' + (err.message || 'Connection error'));
      if (role === 'guest' || this.readyState !== OPEN || type === 'unavailable-id') this.close();
    });
    if (role === 'host') {
      this.peer.on('open', () => { this.readyState = OPEN; this.emit('@ok'); });
      let next = 1;
      this.peer.on('connection', conn => {
        conn.on('open', () => {
          if (this.guests.size >= MAX_GUESTS) { this.write(conn, '@error:Session is full'); setTimeout(() => conn.close(), 500); return; }
          const peer = next++;
          this.guests.set(peer, conn);
          this.write(conn, '@you:' + peer);
          this.emit('@join:' + peer);
          this.receive(conn, data => { if (data.length <= MAX_FRAME) this.emit(peer + '|' + data); });
          const gone = () => { if (this.guests.delete(peer)) this.emit('@leave:' + peer); };
          conn.on('close', gone);
          conn.on('error', gone);
        });
      });
    } else {
      this.peer.on('open', () => {
        const conn = this.hostConn = this.peer.connect(idFor(code), { reliable: true, serialization: 'raw' });
        conn.on('open', () => { this.readyState = OPEN; });
        this.receive(conn, data => this.emit(data));
        conn.on('close', () => { if (this.readyState === OPEN) this.emit('@closed'); this.close(); });
        conn.on('error', () => this.close());
      });
    }
  }

  send(msg: string) {
    if (this.readyState !== OPEN) return;
    if (this.role === 'guest') { if (this.hostConn) this.write(this.hostConn, msg); return; }
    const bar = msg.indexOf('|'); if (bar < 0) return;
    const to = msg.slice(0, bar), payload = msg.slice(bar + 1);
    if (to === '*') for (const c of this.guests.values()) this.write(c, payload);
    else { const c = this.guests.get(+to); if (c) this.write(c, payload); }
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.readyState = 3;
    for (const c of this.guests.values()) { try { this.write(c, '@closed'); } catch { /* gone */ } }
    setTimeout(() => this.peer.destroy(), 100);
    this.onclose();
  }

  private emit(data: string) { if (!this.closed) this.onmessage({ data }); }

  private write(conn: DataConnection, msg: string) {
    if (!conn.open) return;
    const dc = conn.dataChannel;
    if (dc && dc.bufferedAmount > BACKLOG && !msg.startsWith('@')) return;
    for (let i = 0; i < msg.length; i += CHUNK) {
      const last = i + CHUNK >= msg.length;
      conn.send((last ? '.' : '+') + msg.slice(i, i + CHUNK));
    }
    if (!msg.length) conn.send('.');
  }

  private receive(conn: DataConnection, on: (data: string) => void) {
    let buf = '';
    conn.on('data', d => {
      if (typeof d !== 'string' || !d) return;
      buf += d.slice(1);
      if (buf.length > 64 * 1024 * 1024) { buf = ''; return; }
      if (d[0] === '.') { const m = buf; buf = ''; on(m); }
    });
  }
}
