/**
 * The desktop's command line. With nothing given it starts the core in the current folder and shows her body
 * floating on the desktop; no GUI yet (it comes as a part that can be left out).
 *
 *   nimbi-desktop [--run <folder>] [--kernel <nimbi.mjs>] [--body <page folder>] [--settings <body.json>] [--gui <page folder> [--open-gui]]
 *   nimbi-desktop --attach <host:port> --token-from <.env file> <variable> [--body ...] [--settings ...]
 *   nimbi-desktop --no-body
 */
import { isAbsolute, join, resolve } from 'node:path';

export interface DesktopOptions {
  /** The core's run folder (its config/, .env and data/). */
  run: string;
  /** The kernel's bin/nimbi.mjs (default: found from the run folder). */
  kernel: string | null;
  /** A built body page (index.html and what it needs), or null for none. */
  body: string | null;
  /** The body's settings (body.json). */
  settings: string;
  /** Show her body only, for a core already running at this window address (no core started). */
  attach: string | null;
  /** A built GUI page (nimbi-gui's dist, or any other), or null for none (docs/DESIGN.md §10.3). */
  gui: string | null;
  /** Open the GUI at start (otherwise from the tray or a right click on her). */
  openGui: boolean;
  /** With attach: the body's token, from this .env file and variable (never on the command line). */
  tokenFrom: { file: string; variable: string } | null;
}

export class OptionError extends Error {}

/** The options from the words after the program (Electron's own switches are left out). */
export function parseOptions(argv: readonly string[], cwd: string): DesktopOptions {
  const o: DesktopOptions = { run: cwd, kernel: null, body: null, settings: '', attach: null, tokenFrom: null, gui: null, openGui: false };
  let noBody = false;
  const path = (p: string) => (isAbsolute(p) ? p : resolve(cwd, p));
  const words = argv.filter((w) => !w.startsWith('--inspect') && !w.startsWith('--remote-debugging'));
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    const value = () => {
      const v = words[++i];
      if (v === undefined || v.startsWith('--')) throw new OptionError(`${w} needs a value`);
      return v;
    };
    switch (w) {
      case '--run':
        o.run = path(value());
        break;
      case '--kernel':
        o.kernel = path(value());
        break;
      case '--body':
        o.body = path(value());
        break;
      case '--gui':
        o.gui = path(value());
        break;
      case '--open-gui':
        o.openGui = true;
        break;
      case '--settings':
        o.settings = path(value());
        break;
      case '--attach': {
        // host:port (Electron stops before starting when a ws:// word is followed by other options: it takes it for a link)
        const v = value();
        if (!/^[A-Za-z0-9.\-\[\]:]+:\d+$/.test(v)) throw new OptionError('--attach wants the window of the core as host:port, like 127.0.0.1:7461');
        o.attach = `ws://${v}`;
        break;
      }
      case '--token-from': {
        const file = path(value());
        o.tokenFrom = { file, variable: value() };
        break;
      }
      case '--no-body':
        noBody = true;
        break;
      default:
        // Electron passes the app folder (".") and may pass its own switches
        if (w === '.' || w.startsWith('--') === false) continue;
        throw new OptionError(`unknown option ${w}`);
    }
  }
  if (o.openGui && !o.gui) throw new OptionError('--open-gui needs --gui <a built GUI page folder>');
  if (noBody) o.body = null;
  else if (!o.body) throw new OptionError('which body? --body <a built body page folder> (or --no-body)');
  if (o.body && !o.settings) o.settings = join(o.run, 'body.json');
  if (o.attach && !o.tokenFrom) throw new OptionError('--attach needs --token-from <.env file> <variable> (the token is never on the command line)');
  if (o.attach && !o.body) throw new OptionError('--attach shows her body only; --no-body leaves nothing to do');
  return o;
}

/**
 * The words to start the desktop again with another character (docs/DESIGN.md §4.3): its folder as --run, its own
 * body.json as --settings when it has one (else the one given), and the GUI open. The rest stays as it was.
 */
export function switchArgs(argv: readonly string[], folder: string, bodySettings: string | null): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const w = argv[i]!;
    if (w === '--run' || (w === '--settings' && bodySettings)) {
      i++;
      continue;
    }
    if (w === '--open-gui') continue;
    out.push(w);
  }
  out.push('--run', folder);
  if (bodySettings) out.push('--settings', bodySettings);
  out.push('--open-gui');
  return out;
}
