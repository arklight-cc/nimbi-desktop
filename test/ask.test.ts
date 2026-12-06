import { describe, expect, it } from 'vitest';
import { askCore, CommandFailed, type Socket } from '../src/ask.ts';

/** A stand-in core: refuses the first `down` tries, then answers hello and runs the command with `answer`. */
function fakeCore(down: number, answer: (line: string) => { lines: string[]; code: number }) {
  const sent: unknown[] = [];
  let tries = 0;
  const connect = (): Socket => {
    const s: Socket = {
      onopen: null, onmessage: null, onclose: null, onerror: null,
      send(data) {
        const m = JSON.parse(data) as { type: string; line?: string };
        sent.push(m);
        const reply = (x: unknown) => queueMicrotask(() => s.onmessage?.({ data: JSON.stringify(x) }));
        if (m.type === 'hello') reply({ type: 'welcome', version: 1 });
        if (m.type === 'command') {
          const r = answer(m.line!);
          for (const line of r.lines) reply({ type: 'output', id: '1', stream: 'out', line });
          reply({ type: 'result', id: '1', code: r.code });
        }
      },
      close() {},
    };
    const up = ++tries > down;
    queueMicrotask(() => (up ? s.onopen?.() : s.onerror?.()));
    return s;
  };
  return { connect, sent, tries: () => tries };
}

describe('asking the core', () => {
  it('waits for the core, says hello with the token, and returns the output', async () => {
    const core = fakeCore(2, (line) => ({ lines: [line === 'icon' ? 'C:/p/icon.png' : '?'], code: 0 }));
    const out = await askCore({ url: 'ws://x', token: 't', line: 'icon', connect: core.connect, sleep: async () => {} });
    expect(out).toEqual(['C:/p/icon.png']);
    expect(core.tries()).toBe(3);
    expect(core.sent[0]).toEqual({ type: 'hello', version: 1, token: 't' });
  });

  it('does not try again when the command fails', async () => {
    const core = fakeCore(0, () => ({ lines: ['no icon'], code: 1 }));
    await expect(askCore({ url: 'ws://x', token: 't', line: 'icon', connect: core.connect, sleep: async () => {} })).rejects.toBeInstanceOf(CommandFailed);
    expect(core.tries()).toBe(1);
  });

  it('gives up when the core never comes up', async () => {
    const core = fakeCore(Infinity, () => ({ lines: [], code: 0 }));
    await expect(askCore({ url: 'ws://x', token: 't', line: 'icon', waitMs: 0, connect: core.connect, sleep: async () => {} })).rejects.toThrow('unreachable');
  });
});
