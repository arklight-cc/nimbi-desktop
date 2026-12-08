import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { listening, makeTokens } from '../src/core.ts';
import { trayIcon } from '../src/icon.ts';
import { newArgs, OptionError, parseOptions, switchArgs } from '../src/options.ts';
import { desktopWords } from '../src/words.ts';

// an absolute folder on any system (join('C:', 'run') is not absolute on Linux)
const cwd = resolve('run');

describe('the command line', () => {
  it('starts the core in the folder and shows the body page given', () => {
    const o = parseOptions(['.', '--body', 'page'], cwd);
    expect(o).toMatchObject({ run: cwd, body: join(cwd, 'page'), settings: join(cwd, 'body.json'), attach: null });
  });

  it('attaches to a running core, the token from an .env file, never on the command line', () => {
    const o = parseOptions(['--attach', '127.0.0.1:7461', '--token-from', '.env', 'NIMBI_WINDOW_BODY', '--body', 'page'], cwd);
    expect(o.attach).toBe('ws://127.0.0.1:7461');
    expect(o.tokenFrom).toEqual({ file: join(cwd, '.env'), variable: 'NIMBI_WINDOW_BODY' });
    expect(() => parseOptions(['--attach', '127.0.0.1:7461', '--body', 'page'], cwd)).toThrow(/token-from/);
    expect(() => parseOptions(['--attach', 'ws://127.0.0.1:7461', '--body', 'p'], cwd)).toThrow(/host:port/); // see options.ts
  });

  it('a GUI page, opened at start only when asked', () => {
    expect(parseOptions(['--body', 'p'], cwd)).toMatchObject({ gui: null, openGui: false });
    expect(parseOptions(['--body', 'p', '--gui', 'gui/dist', '--open-gui'], cwd)).toMatchObject({ gui: join(cwd, 'gui', 'dist'), openGui: true });
    expect(() => parseOptions(['--body', 'p', '--open-gui'], cwd)).toThrow(/needs --gui/);
  });

  it('no body, or a body named; unknown options are errors', () => {
    expect(parseOptions(['--no-body'], cwd).body).toBeNull();
    expect(() => parseOptions([], cwd)).toThrow(/which body/);
    expect(() => parseOptions(['--body'], cwd)).toThrow(OptionError);
    expect(() => parseOptions(['--bogus', '--body', 'p'], cwd)).toThrow(/unknown option/);
  });
});

describe('another character', () => {
  it('starts again with its folder, its body settings when it has them, and the GUI open', () => {
    const argv = ['.', '--run', 'A', '--settings', 'a.json', '--gui', 'g', '--open-gui'];
    expect(switchArgs(argv, 'B', 'B/body.json')).toEqual(['.', '--gui', 'g', '--run', 'B', '--settings', 'B/body.json', '--open-gui']);
    expect(switchArgs(argv, 'B', null)).toEqual(['.', '--settings', 'a.json', '--gui', 'g', '--run', 'B', '--open-gui']);
    // remembering the one before, to go back if this one cannot start; going back forgets it
    const next = switchArgs(argv, 'B', 'B/body.json', { run: 'A', settings: 'a.json' });
    expect(next).toEqual(['.', '--gui', 'g', '--run', 'B', '--settings', 'B/body.json', '--back', 'A', '--back-settings', 'a.json', '--open-gui']);
    expect(parseOptions([...next, '--no-body'], 'C:/x').back).toEqual({ run: resolve('C:/x', 'A'), settings: resolve('C:/x', 'a.json') });
    expect(switchArgs(next, 'A', 'a.json')).toEqual(['.', '--gui', 'g', '--run', 'A', '--settings', 'a.json', '--open-gui']);
  });
  it('makes a new one from a language and persona, or a copy of another', () => {
    expect(newArgs({ name: 'aoi', lang: 'ja', persona: 'nimbi-persona-nimbi' }, 'T')).toEqual(['new', 'aoi', '--lang', 'ja', '--persona', 'nimbi-persona-nimbi', '--template', 'T']);
    expect(newArgs({ name: 'aoi', lang: 'ja' }, 'T')).toEqual(['new', 'aoi', '--lang', 'ja', '--template', 'T']);
    expect(newArgs({ name: 'b', from: 'nimbi', withMemory: true }, 'T')).toEqual(['new', 'b', '--from', 'nimbi', '--with-memory']);
    expect(newArgs({ name: '../x', lang: 'ja' }, 'T')).toBeTypeOf('string');
    expect(newArgs({ name: 'a', lang: 'ja; rm' }, 'T')).toBeTypeOf('string');
    expect(newArgs({ name: 'a', lang: 'ja', persona: '--from' }, 'T')).toBeTypeOf('string');
  });
  it('the tray speaks Japanese on a Japanese system', () => {
    expect(desktopWords('ja').quit).toBe('終了');
    expect(desktopWords('en-US').quit).toBe('Quit');
  });
});

describe('the core', () => {
  it('fresh tokens each run: the desktop has everything, the body observe only', () => {
    const a = makeTokens();
    const b = makeTokens();
    expect(a.body.token).not.toBe(b.body.token);
    expect(a.body.token.length).toBeGreaterThanOrEqual(24);
    expect(a.body.permissions).toEqual(['observe']);
    expect(a.desktop.permissions).toContain('admin');
  });

  it('sees a core already listening (no second one)', async () => {
    const server = createServer().listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    const port = (server.address() as { port: number }).port;
    expect(await listening(`ws://127.0.0.1:${port}`)).toBe(true);
    server.close();
    await new Promise((r) => server.once('close', r));
    expect(await listening(`ws://127.0.0.1:${port}`)).toBe(false);
  });
});

describe('the tray icon', () => {
  it('is a PNG with a round mark: solid in the middle, clear in the corner', () => {
    const png = trayIcon(16);
    expect(png.subarray(1, 4).toString()).toBe('PNG');
    const idat = png.indexOf('IDAT');
    const len = png.readUInt32BE(idat - 4);
    const raw = inflateSync(png.subarray(idat + 4, idat + 4 + len));
    const alpha = (x: number, y: number) => raw[y * (1 + 16 * 4) + 1 + x * 4 + 3];
    expect(alpha(8, 8)).toBe(255);
    expect(alpha(0, 0)).toBe(0);
  });
});

import { between, onScreen, rescale } from '../src/place.ts';

describe('her window on a screen', () => {
  const big = { x: 0, y: 0, width: 1920, height: 1080 };
  const small = { x: 0, y: 0, width: 1280, height: 800 };
  const kept = { x: 1331, y: 671, width: 713, height: 1032 };
  it('a place kept from a larger screen is off a remote desktop\'s smaller one', () => {
    expect(onScreen(kept, [small], 0.48)).toBe(false);
  });
  it('on screen when most of her upper body is on one, her legs below the edge as they should be', () => {
    expect(onScreen({ x: 1180, y: 600, width: 713, height: 1032 }, [big], 0.48)).toBe(true);
    expect(onScreen({ x: 1800, y: 600, width: 713, height: 1032 }, [big], 0.48)).toBe(false);
    expect(onScreen({ x: 2000, y: 100, width: 600, height: 900 }, [big, { x: 1920, y: 0, width: 1920, height: 1080 }], 0.48)).toBe(true);
  });
});

describe('her window on a screen of another size', () => {
  const small = { x: 0, y: 0, width: 1280, height: 800 };
  const big = { x: 0, y: 0, width: 1920, height: 1080 };
  it('as big for the new screen as she was, her right edge and top at the same shares', () => {
    const r = rescale({ x: 700, y: 400, width: 480, height: 800 }, small, big);
    expect(r).toEqual({ x: 1122, y: 540, width: 648, height: 1080 });
    expect(rescale(r, big, small)).toEqual({ x: 700, y: 400, width: 480, height: 800 });
  });
  it('on a display to the right', () => {
    const second = { x: 1920, y: 0, width: 1280, height: 800 };
    expect(rescale({ x: 700, y: 400, width: 480, height: 800 }, small, second)).toEqual({ x: 2620, y: 400, width: 480, height: 800 });
  });
});

describe('moving her in and out of the GUI', () => {
  it('goes from one place to the other', () => {
    const a = { x: 0, y: 0, width: 100, height: 200 };
    const b = { x: 0, y: 400, width: 100, height: 200 };
    expect(between(a, b, 0, 'in')).toEqual(a);
    expect(between(a, b, 1, 'out')).toEqual(b);
    // sinking starts slowly, rising ends slowly
    expect(between(a, b, 0.5, 'in').y).toBeLessThan(200);
    expect(between(a, b, 0.5, 'out').y).toBeGreaterThan(200);
  });
});
