/**
 * nimbi-desktop, the Electron side: starts the core (or attaches to one already running), and shows her body
 * on the desktop: a body page (any engine's, built) on a transparent stage over the whole screen, above every
 * window; clicks go through but on her; dragged to move, wheeled to resize, her place kept. A tray icon shows,
 * hides, sizes her and quits. No GUI yet.
 *
 * The desktop knows no model format: the body page carries its own engine (VRM, 2D avatars, ...).
 */
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join, normalize, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, net, protocol, screen, shell, Tray } from 'electron';
import { CoreProcess, findKernel, listening, makeTokens } from './core.ts';
import { trayIcon } from './icon.ts';
import { OptionError, parseOptions, type DesktopOptions } from './options.ts';

// NIMBI_DESKTOP_DEBUG=<file>: what happens at start, for finding why it stopped (no tokens in it)
const debug = (m: string) => {
  const f = process.env.NIMBI_DESKTOP_DEBUG;
  if (f) appendFileSync(f, `${new Date().toISOString()} ${m}\n`);
};
process.on('uncaughtException', (e) => debug(`uncaught: ${e.stack ?? e}`));
debug(`start, ${process.argv.length} words`);

protocol.registerSchemesAsPrivileged([{ scheme: 'nimbi-body', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

let opts: DesktopOptions;
try {
  opts = parseOptions(process.argv.slice(app.isPackaged ? 1 : 2), process.cwd());
} catch (e) {
  if (!(e instanceof OptionError)) throw e;
  console.error(`nimbi-desktop: ${e.message}`);
  debug(`options: ${e.message}`);
  // started from a shortcut there is no terminal to read it in
  dialog.showErrorBox('nimbi', e.message);
  app.exit(2);
  throw e;
}

if (!app.requestSingleInstanceLock()) {
  debug('another one is running');
  app.quit();
}

let core: CoreProcess | null = null;
let bodyWin: BrowserWindow | null = null;
let tray: Tray | null = null;
let quitting = false;

/**
 * Her stage: a transparent window over the whole screen, above every window and the taskbar (2026-11-29, the
 * owner: a window of her own size went under the taskbar after the Windows key). Clicks go through everywhere
 * but on her (the page tells which: setInteractive); she is dragged and wheeled inside it, and where she stands
 * is kept here (placement.json).
 */
const stateFile = () => join(app.getPath('userData'), 'stage.json');
type Placement = { x: number; y: number; height: number };
type StageState = { placement: Placement | null; onTop: boolean };
function loadState(): StageState {
  try {
    return { placement: null, onTop: true, ...(JSON.parse(readFileSync(stateFile(), 'utf8')) as Partial<StageState>) };
  } catch {
    return { placement: null, onTop: true };
  }
}
let state: StageState = { placement: null, onTop: true };
function saveState() {
  try {
    writeFileSync(stateFile(), JSON.stringify(state));
  } catch {
    // only the place is lost
  }
}

/** Her height as a share of the screen's; her waist on the screen's bottom edge, at the bottom right. */
const SIZES = [
  { label: 'Small', share: 0.8 },
  { label: 'Medium', share: 1.1 },
  { label: 'Large', share: 1.5 },
] as const;
const WAIST = 0.48;
function placementFor(share: number, keepX?: number): Placement {
  const { width, height } = screen.getPrimaryDisplay().bounds;
  const h = height * share;
  return { x: keepX ?? width - h * 0.3 - 20, y: height - h * WAIST, height: h };
}

/** Above every window, the taskbar too (the plain "always on top" is under the taskbar). */
const onTopLevel = 'screen-saver' as const;

/** The body page's files, and body.json as the settings file (nothing outside the page folder). */
function serveBody(pageDir: string, settings: string) {
  const root = normalize(pageDir);
  protocol.handle('nimbi-body', (req) => {
    const path = decodeURIComponent(new URL(req.url).pathname).replace(/^\/+/, '') || 'index.html';
    if (path === 'body.json') return net.fetch(pathToFileURL(settings).href);
    const file = normalize(join(root, path));
    if (!file.startsWith(root + sep)) return new Response('not found', { status: 404 });
    return net.fetch(pathToFileURL(file).href);
  });
}

function showBody(token: string) {
  state = loadState();
  const display = screen.getPrimaryDisplay().bounds;
  const win = new BrowserWindow({
    ...display,
    transparent: true,
    frame: false,
    hasShadow: false,
    resizable: false,
    movable: false,
    skipTaskbar: true,
    // clicking her does not take the keyboard away from what you are using
    focusable: false,
    alwaysOnTop: state.onTop,
    backgroundColor: '#00000000',
    title: 'nimbi',
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, preload: join(__dirname, 'preload.cjs') },
  });
  // clicks go through until the page says the pointer is on her (the mouse still moves over us)
  win.setIgnoreMouseEvents(true, { forward: true });
  if (state.onTop) win.setAlwaysOnTop(true, onTopLevel);
  // the Windows key or a click on the taskbar brings the taskbar above every window; she comes back on top
  const raise = setInterval(() => {
    if (!win.isDestroyed() && win.isVisible() && win.isAlwaysOnTop()) win.moveTop();
  }, 100);
  win.on('closed', () => clearInterval(raise));
  win.on('close', (e) => {
    // closing only hides her; quit from the tray
    if (quitting) return;
    e.preventDefault();
    win.hide();
    updateTray();
  });
  // the token after #: never sent anywhere
  void win.loadURL(`nimbi-body://page/index.html#token=${encodeURIComponent(token)}`);
  bodyWin = win;
}

ipcMain.handle('nimbi:placement', () => state.placement ?? placementFor(SIZES[1]!.share));
ipcMain.on('nimbi:save-placement', (_e, p: Placement) => {
  if (p && typeof p.x === 'number' && typeof p.y === 'number' && typeof p.height === 'number') {
    state.placement = p;
    saveState();
  }
});
ipcMain.on('nimbi:interactive', (_e, on: boolean) => bodyWin?.setIgnoreMouseEvents(!on, { forward: true }));

/** The tray's sizes: her height changed, her middle kept, her waist on the screen's edge. */
function resizeBody(share: number) {
  if (!bodyWin) return;
  state.placement = placementFor(share, state.placement?.x);
  saveState();
  bodyWin.webContents.send('nimbi:placement', state.placement);
}

function updateTray() {
  if (!tray) return;
  const shown = !!bodyWin?.isVisible();
  tray.setContextMenu(
    Menu.buildFromTemplate([
      ...(bodyWin
        ? [
            { label: shown ? 'Hide her' : 'Show her', click: () => (shown ? bodyWin!.hide() : bodyWin!.show(), updateTray()) },
            {
              label: 'Always on top',
              type: 'checkbox' as const,
              checked: bodyWin.isAlwaysOnTop(),
              click: (item: Electron.MenuItem) => {
                bodyWin!.setAlwaysOnTop(item.checked, onTopLevel);
                state.onTop = item.checked;
                saveState();
              },
            },
            { label: 'Size', submenu: SIZES.map((s) => ({ label: s.label, click: () => resizeBody(s.share) })) },
            { type: 'separator' as const },
          ]
        : []),
      ...(core ? [{ label: 'Open the log folder', click: () => void shell.openPath(join(app.getPath('userData'), 'logs')) }] : []),
      { label: 'Quit', click: () => app.quit() },
    ]),
  );
}

async function main() {
  await app.whenReady();
  tray = new Tray(nativeImage.createFromBuffer(trayIcon(32)).resize({ width: 16, height: 16 }));
  tray.setToolTip('nimbi');
  let bodyToken = '';
  if (opts.attach) {
    // her body only, for a core already running
    const env = readFileSync(opts.tokenFrom!.file, 'utf8');
    const line = env.split(/\r?\n/).find((l) => l.startsWith(`${opts.tokenFrom!.variable}=`));
    bodyToken = line ? line.slice(opts.tokenFrom!.variable.length + 1).trim().replace(/^["']|["']$/g, '') : '';
    if (!bodyToken) throw new Error(`${opts.tokenFrom!.variable} is not in ${opts.tokenFrom!.file}`);
  } else {
    // never a second core (two bots on one token, two windows on one port)
    const url = settingsWindowUrl(opts.settings);
    if (await listening(url)) throw new Error(`a core is already running at ${url}; stop it, or show her body for it with --attach ${url.replace(/^wss?:\/\//, '')} --token-from <.env> <variable>`);
    const tokens = makeTokens();
    core = new CoreProcess({ kernel: findKernel(opts.kernel, opts.run, __dirname), runDir: opts.run, logFile: join(app.getPath('userData'), 'logs', 'core.log'), tokens: [tokens.desktop, tokens.body] });
    core.onExit = (code) => {
      core = null;
      if (!quitting) {
        dialog.showErrorBox('nimbi', `The core stopped (${code}). The log is in ${join(app.getPath('userData'), 'logs')}.`);
        app.quit();
      }
    };
    core.start();
    bodyToken = tokens.body.token;
  }
  if (opts.body) {
    serveBody(opts.body, opts.settings);
    showBody(bodyToken);
  }
  updateTray();
}

/** The window address the body's settings name (default ws://127.0.0.1:7461). */
function settingsWindowUrl(settings: string): string {
  try {
    const s = JSON.parse(readFileSync(settings, 'utf8')) as { window?: { url?: string } };
    return s.window?.url ?? 'ws://127.0.0.1:7461';
  } catch {
    return 'ws://127.0.0.1:7461';
  }
}

app.on('before-quit', (e) => {
  if (!core || quitting) {
    quitting = true;
    return;
  }
  // stop the core first, then quit
  quitting = true;
  e.preventDefault();
  void core.stop().finally(() => app.quit());
});
app.on('window-all-closed', () => {
  // stays in the tray
});

main().catch((e: unknown) => {
  debug(`failed: ${e instanceof Error ? e.stack : String(e)}`);
  dialog.showErrorBox('nimbi', e instanceof Error ? e.message : String(e));
  quitting = true;
  app.quit();
});
