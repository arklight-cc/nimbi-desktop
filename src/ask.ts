/**
 * Runs one command in the core through its window (nimbi-kernel docs/PROTOCOL.md) and returns its output lines.
 * Used for what the desktop needs from the core, such as the character's icon. Waits for the core to come up.
 */

/** The little of a WebSocket used here (the global one in Electron's Node, or a stand-in in tests). */
export interface Socket {
  onopen: (() => void) | null;
  onmessage: ((e: { data: unknown }) => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
  send(data: string): void;
  close(): void;
}

export type AskOptions = {
  url: string;
  token: string;
  line: string;
  /** How long to keep trying while the core is starting. */
  waitMs?: number;
  connect?: (url: string) => Socket;
  sleep?: (ms: number) => Promise<void>;
};

export class CommandFailed extends Error {}

/** One try: connects, says hello, runs the line. Rejects with 'unreachable' when it cannot connect. */
function once(o: AskOptions): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const ws = (o.connect ?? ((u) => new WebSocket(u) as unknown as Socket))(o.url);
    const lines: string[] = [];
    let opened = false;
    let done = false;
    const finish = (f: () => void) => {
      if (done) return;
      done = true;
      ws.close();
      f();
    };
    ws.onopen = () => {
      opened = true;
      ws.send(JSON.stringify({ type: 'hello', version: 1, token: o.token }));
    };
    ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data)) as { type: string; line?: string; code?: number; message?: string };
      if (m.type === 'welcome') ws.send(JSON.stringify({ type: 'command', id: '1', line: o.line }));
      else if (m.type === 'output' && typeof m.line === 'string') lines.push(m.line);
      else if (m.type === 'result') finish(() => (m.code === 0 ? resolve(lines) : reject(new CommandFailed(lines.join('\n') || `exit ${m.code}`))));
      else if (m.type === 'error') finish(() => reject(new CommandFailed(m.message ?? 'refused')));
    };
    const lost = () => finish(() => reject(opened ? new CommandFailed('the core closed the connection') : new Error('unreachable')));
    ws.onclose = lost;
    ws.onerror = lost;
  });
}

/** Runs the line, trying again each second while the core cannot be reached yet. */
export async function askCore(o: AskOptions): Promise<string[]> {
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const until = Date.now() + (o.waitMs ?? 120_000);
  for (;;) {
    try {
      return await once(o);
    } catch (e) {
      if (e instanceof CommandFailed || Date.now() >= until) throw e;
      await sleep(1000);
    }
  }
}
