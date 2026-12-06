/**
 * The desktop, the Electron side, shared by the editions (src/main.ts here, the Integrated edition; the Live2D
 * edition in nimbi-desktop-live2d): starts the core (or attaches to one already running), and shows her body
 * floating on the desktop: a body page (any engine's, built) in a transparent, frameless window that stays on
 * top; dragged to move, its place kept. A tray icon shows, hides and quits. With --gui, the GUI page opens from the
 * tray or a right click on her, and she can sit inside it (docs/DESIGN.md §10).
 *
 * The desktop knows no model format: the body page carries its own engine (VRM, 2D avatars, ...).
 */
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, normalize, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, net, protocol, screen, shell, Tray } from 'electron';
import { CoreProcess, findKernel, listening, makeTokens } from './core.ts';
import { askCore } from './ask.ts';
import { trayIcon } from './icon.ts';
import { OptionError, type DesktopOptions } from './options.ts';
import { between, cutOut, onScreen, rescale, shownIn, type Rect } from './place.ts';

/** What an edition decides: its command line, and what has to be there before her body is shown. */
export interface Edition {
  /** The options from the words after the program. Throws OptionError for a word it does not take. */
  options(argv: readonly string[], cwd: string): DesktopOptions;
  /**
   * Before her body is shown (after the app is ready): more folders the page's files are served from, after the
   * page folder (e.g. files fetched at first start). null: do not show her (the app quits).
   */
  prepare?(): Promise<{ roots: string[] } | null>;
}

export function runDesktop(edition: Edition): void {
// NIMBI_DESKTOP_DATA=<folder>: the app's own folder (logs, her window's place, ...) somewhere else, for trying
if (process.env.NIMBI_DESKTOP_DATA) app.setPath('userData', process.env.NIMBI_DESKTOP_DATA);

// NIMBI_DESKTOP_DEBUG=<file>: what happens at start, for finding why it stopped (no tokens in it)
const debug = (m: string) => {
  const f = process.env.NIMBI_DESKTOP_DEBUG;
  if (f) appendFileSync(f, `${new Date().toISOString()} ${m}\n`);
};
process.on('uncaughtException', (e) => debug(`uncaught: ${e.stack ?? e}`));
debug(`start, ${process.argv.length} words`);

protocol.registerSchemesAsPrivileged([
  { scheme: 'nimbi-body', privileges: { standard: true, secure: true, supportFetchAPI: true } },
  { scheme: 'nimbi-gui', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

let opts: DesktopOptions;
try {
  opts = edition.options(process.argv.slice(app.isPackaged ? 1 : 2), process.cwd());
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
let guiWin: BrowserWindow | null = null;
/** The character's icon once known (for windows opened later). */
let iconImage: Electron.NativeImage | null = null;
/** The core's window and the token the GUI uses (the desktop's own; the body's when attached). */
let guiAccess: { url: string; token: string } | null = null;
/** While she sits inside the GUI: the part of it she fills, and where she was on the desktop. */
let docked: { outside: Rect; onTop: boolean } | null = null;
/** Her place in the GUI (CSS pixels from its content's corner), as the GUI page last said. */
let guiStage: Rect | null = null;
/** The frame of her place in the GUI (window content coordinates): she shows only inside it. */
let guiView: Rect | null = null;
/** The GUI's boxes over her (window content coordinates): cut out of her, so they look in front of her. */
let guiOver: Rect[] = [];
/** While she sinks out of one place and rises into the other. */
let moving = false;

/** Where the body window was (kept between runs). */
const placeFile = () => join(app.getPath('userData'), 'body-window.json');
/** screen: the bounds of the display she was on, so she keeps her size and place on a screen of another size. */
type Place = Rect & { onTop: boolean; screen?: Rect; display?: number };
const sameRect = (a: Rect, b: Rect) => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
function loadPlace(): Place {
  try {
    const kept = JSON.parse(readFileSync(placeFile(), 'utf8')) as Place;
    // she starts at the bottom right every time (2026-12-04, the owner), as big for the screen as she was left
    const share = kept.screen && kept.screen.height > 0 ? kept.height / kept.screen.height : SIZES[1]!.share;
    return { ...placeFor(share >= 0.5 && share <= 2 ? share : SIZES[1]!.share), onTop: kept.onTop };
  } catch {
    // first time: medium
    return { ...placeFor(SIZES[1]!.share), onTop: true };
  }
}

/**
 * Her window's height as a share of the screen's (width 0.6 of it). She is all there, feet too, but the window
 * reaches below the screen so it shows her down to the bottom of her cardigan, skirt and legs below the edge (WAIST: the share
 * of the height above the screen's bottom edge; 0.53, a little lower than the hem at 0.59, 2026-12-04, the owner).
 * In front of the taskbar, not under it (2026-11-29, the owner).
 */
const SIZES = [
  { label: 'Small', share: 0.8 },
  { label: 'Medium', share: 1.1 },
  { label: 'Large', share: 1.5 },
] as const;
const WAIST = 0.53;
/** At the bottom right: her cardigan's bottom on the screen's bottom edge (the taskbar's too). */
function placeFor(share: number, right?: number) {
  const area = screen.getPrimaryDisplay().bounds;
  const height = Math.round(area.height * share);
  const width = Math.round(height * 0.6);
  const x = (right ?? area.x + area.width - 20) - width;
  return { x, y: Math.round(area.y + area.height - height * WAIST), width, height };
}

/** Above every window, the taskbar too (the plain "always on top" is under the taskbar). */
const onTopLevel = 'screen-saver' as const;

/** Resizes her window keeping its right edge, her cardigan's bottom on the screen's bottom edge. */
function resizeBody(share: number) {
  if (!bodyWin) return;
  const b = bodyWin.getBounds();
  bodyWin.setBounds(placeFor(share, b.x + b.width));
  savePlace();
}
/** The display she is on and its bounds when last placed: a change of its size rescales her. */
let shownOn: { id: number; bounds: Rect } | null = null;
function savePlace() {
  // inside the GUI (or on the way in or out) her desktop place is kept as it was
  if (!bodyWin || docked || moving) return;
  try {
    const b = bodyWin.getBounds();
    const d = screen.getDisplayMatching(b);
    shownOn = { id: d.id, bounds: d.bounds };
    writeFileSync(placeFile(), JSON.stringify({ ...b, onTop: bodyWin.isAlwaysOnTop(), screen: d.bounds, display: d.id } satisfies Place));
  } catch {
    // only the place is lost
  }
}

/** The body page's files (from the first of the folders that has each), and body.json as the settings file (nothing outside the folders). */
function serveBody(dirs: string[], settings: string) {
  const roots = dirs.map((d) => normalize(d));
  protocol.handle('nimbi-body', (req) => {
    const path = decodeURIComponent(new URL(req.url).pathname).replace(/^\/+/, '') || 'index.html';
    if (path === 'body.json') return net.fetch(pathToFileURL(settings).href);
    for (const root of roots) {
      const file = normalize(join(root, path));
      if (!file.startsWith(root + sep)) return new Response('not found', { status: 404 });
      if (existsSync(file)) return net.fetch(pathToFileURL(file).href);
    }
    return new Response('not found', { status: 404 });
  });
}

function showBody(token: string) {
  const p = loadPlace();
  const win = new BrowserWindow({
    ...p,
    transparent: true,
    frame: false,
    hasShadow: false,
    resizable: true,
    skipTaskbar: true,
    alwaysOnTop: p.onTop,
    backgroundColor: '#00000000',
    title: 'nimbi',
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, preload: join(__dirname, 'preload.cjs') },
  });
  // clicks go through the empty parts: the page says when the pointer is on her (the mouse still moves over us)
  win.setIgnoreMouseEvents(true, { forward: true });
  if (p.onTop) win.setAlwaysOnTop(true, onTopLevel);
  // the Windows key or a click on the taskbar brings the taskbar above every window; she comes back on top
  // at once (checked every 0.1 s; no full screen needed)
  const raise = setInterval(() => {
    if (!win.isDestroyed() && win.isVisible() && win.isAlwaysOnTop()) win.moveTop();
  }, 100);
  win.on('closed', () => clearInterval(raise));
  // a right click on her opens the GUI
  win.webContents.on('context-menu', () => {
    if (!opts.gui || !guiAccess) return;
    const open = !!guiWin && !guiWin.isDestroyed();
    Menu.buildFromTemplate([
      { label: 'Open nimbi', click: openGui },
      ...(open ? [docked ? { label: 'Put her outside', click: () => void putOut() } : { label: 'Bring her into nimbi', click: () => void bringIn() }] : []),
    ]).popup({ window: win });
  });
  win.on('moved', savePlace);
  win.on('resized', savePlace);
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
  savePlace();
  // the screens changed: her display's size changed (a remote desktop connected): as big for it as before;
  // off every screen (a monitor gone): back at the bottom right
  const keepOnScreen = () => {
    if (win.isDestroyed()) return;
    const was = shownOn;
    const now = was && screen.getAllDisplays().find((d) => d.id === was.id);
    if (was && now && !sameRect(was.bounds, now.bounds)) win.setBounds(rescale(win.getBounds(), was.bounds, now.bounds));
    if (!onScreen(win.getBounds(), screen.getAllDisplays().map((d) => d.bounds), 1 - WAIST)) win.setBounds(placeFor(SIZES[1]!.share));
    savePlace();
  };
  screen.on('display-metrics-changed', keepOnScreen);
  screen.on('display-added', keepOnScreen);
  screen.on('display-removed', keepOnScreen);
}

ipcMain.on('nimbi:interactive', (_e, on: boolean) => bodyWin?.setIgnoreMouseEvents(!on, { forward: true }));

// dragging her on the desktop: the window follows the pointer from mouse down (on her) to mouse up. Inside the GUI
// she stays in her place (a button puts her out)
let dragging: ReturnType<typeof setInterval> | null = null;
ipcMain.on('nimbi:drag', (_e, start: boolean) => {
  if (dragging) clearInterval(dragging);
  dragging = null;
  if (!bodyWin || docked || moving) return;
  if (!start) return savePlace();
  const win = bodyWin;
  const from = screen.getCursorScreenPoint();
  const at = win.getBounds();
  dragging = setInterval(() => {
    if (win.isDestroyed()) return;
    const now = screen.getCursorScreenPoint();
    win.setBounds({ ...at, x: at.x + now.x - from.x, y: at.y + now.y - from.y });
  }, 16);
});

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
                savePlace();
              },
            },
            { label: 'Size', submenu: SIZES.map((s) => ({ label: s.label, click: () => resizeBody(s.share) })) },
            { type: 'separator' as const },
          ]
        : []),
      ...(opts.gui && guiAccess ? [{ label: 'Open nimbi', click: openGui }, { type: 'separator' as const }] : []),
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
  let desktopToken = '';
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
    core = new CoreProcess({ kernel: findKernel(opts.kernel, opts.run, __dirname), runDir: opts.run, logFile: join(app.getPath('userData'), 'logs', 'core.log'), tokens: [tokens.desktop, tokens.body],
      // the core's body module works out her pose from the same settings the page is shown with
      ...(opts.settings ? { env: { NIMBI_BODY_SETTINGS: opts.settings } } : {}),
    });
    core.onExit = (code) => {
      core = null;
      if (!quitting) {
        dialog.showErrorBox('nimbi', `The core stopped (${code}). The log is in ${join(app.getPath('userData'), 'logs')}.`);
        app.quit();
      }
    };
    core.start();
    bodyToken = tokens.body.token;
    desktopToken = tokens.desktop.token;
  }
  // the character's icon (icon.png in its persona) for the tray, once the core is up; the drawn mark until then
  void useCharacterIcon(opts.attach ?? settingsWindowUrl(opts.settings), bodyToken);
  if (opts.gui) {
    serveGui(opts.gui);
    guiAccess = { url: opts.attach ?? settingsWindowUrl(opts.settings), token: desktopToken || bodyToken };
  }
  if (opts.body) {
    const more = edition.prepare ? await edition.prepare() : { roots: [] };
    if (!more) {
      quitting = true;
      return app.quit();
    }
    serveBody([opts.body, ...more.roots], opts.settings);
    showBody(bodyToken);
  }
  updateTray();
  if (opts.openGui) openGui();
}

/** The GUI page's files (nothing outside its folder), and the character's icon. */
function serveGui(dir: string) {
  const root = normalize(dir);
  protocol.handle('nimbi-gui', (req) => {
    const path = decodeURIComponent(new URL(req.url).pathname).replace(/^\/+/, '') || 'index.html';
    // the character's icon, from the persona (the GUI shows it by her name)
    if (path === 'character-icon.png') return iconImage ? new Response(new Uint8Array(iconImage.toPNG()), { headers: { 'content-type': 'image/png' } }) : new Response('none', { status: 404 });
    const file = normalize(join(root, path));
    if (!file.startsWith(root + sep) || !existsSync(file)) return new Response('not found', { status: 404 });
    return net.fetch(pathToFileURL(file).href);
  });
}

/** Opens the GUI (or brings it to the front): one window on Windows 11's Mica (docs/DESIGN.md §10.1). */
function openGui() {
  if (!guiAccess) return;
  if (guiWin && !guiWin.isDestroyed()) {
    if (guiWin.isMinimized()) guiWin.restore();
    return guiWin.focus();
  }
  const win = new BrowserWindow({
    width: 900,
    height: 600,
    minWidth: 640,
    minHeight: 440,
    resizable: true,
    maximizable: true,
    frame: false,
    backgroundMaterial: 'mica',
    backgroundColor: '#00000000',
    title: 'nimbi',
    show: false,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, preload: join(__dirname, 'preload-gui.cjs') },
  });
  if (iconImage) win.setIcon(iconImage);
  const follow = () => placeDocked();
  win.on('move', follow);
  win.on('resize', follow);
  // closing the GUI with her inside puts her back on the desktop: she never vanishes
  win.on('close', () => undockNow());
  win.on('closed', () => {
    guiWin = null;
    guiStage = null;
    guiView = null;
    guiOver = [];
  });
  win.on('maximize', () => tellGui('nimbi-gui:maximized', true));
  win.on('unmaximize', () => tellGui('nimbi-gui:maximized', false));
  win.once('ready-to-show', () => win.show());
  // the token after #: never sent anywhere
  void win.loadURL(`nimbi-gui://page/index.html#url=${encodeURIComponent(guiAccess.url)}&token=${encodeURIComponent(guiAccess.token)}`);
  guiWin = win;
}

/*
 * In and out of the GUI (docs/DESIGN.md §10.2): she sinks below the bottom of where she is and rises from the
 * bottom of where she goes. Inside the GUI the part of her window below her place is cut away (the window's
 * shape), so she goes down into the GUI and comes up out of it; on the desktop the screen's bottom edge does it.
 */
const SINK_MS = 450;
const RISE_MS = 650;
const WHOLE = [{ x: 0, y: 0, width: 100000, height: 100000 }];

/** Her place in the GUI on the screen. */
function dockedPlace(): Rect | null {
  if (!guiWin || guiWin.isDestroyed() || !guiStage) return null;
  const c = guiWin.getContentBounds();
  return { x: c.x + guiStage.x, y: c.y + guiStage.y, width: guiStage.width, height: guiStage.height };
}
/** The frame of her place in the GUI on the screen: outside it she is cut away (her stage when no frame is given). */
function dockedView(): Rect | null {
  if (!guiWin || guiWin.isDestroyed() || !guiStage) return null;
  const c = guiWin.getContentBounds();
  const v = guiView ?? guiStage;
  return { x: c.x + v.x, y: c.y + v.y, width: v.width, height: v.height };
}
/** Cut her window to what is inside the frame, less the GUI's boxes over her (a 1 px speck when nothing is left: an empty shape would show all). */
function clipTo(win: BrowserWindow, b: Rect, view: Rect | null) {
  if (!view) return win.setShape(WHOLE);
  const inside = shownIn(b, view);
  const c = guiWin && !guiWin.isDestroyed() ? guiWin.getContentBounds() : { x: 0, y: 0 };
  const holes = guiOver.map((h) => ({ x: c.x + h.x - b.x, y: c.y + h.y - b.y, width: h.width, height: h.height }));
  const parts = inside ? cutOut(inside, holes) : [];
  win.setShape(parts.length ? parts : [{ x: 0, y: 0, width: 1, height: 1 }]);
}
/** Below the bottom of the screen she is on. */
function belowScreen(r: Rect): Rect {
  const d = screen.getDisplayMatching(r).bounds;
  return { ...r, y: d.y + d.height };
}

function slide(win: BrowserWindow, from: Rect, to: Rect, ms: number, ease: 'in' | 'out', view?: () => Rect | null): Promise<void> {
  return new Promise((done) => {
    const t0 = Date.now();
    const step = () => {
      if (win.isDestroyed()) return done();
      const t = (Date.now() - t0) / ms;
      const b = between(from, to, t, ease);
      win.setBounds(b);
      if (view) clipTo(win, b, view());
      if (t >= 1) return done();
      setTimeout(step, 16);
    };
    step();
  });
}

/** From the desktop into her place in the GUI, on top of it and moving with it. */
async function bringIn() {
  const win = bodyWin;
  if (moving || docked || !win || !dockedPlace()) return;
  moving = true;
  try {
    const outside = win.getBounds();
    if (win.isVisible()) await slide(win, outside, belowScreen(outside), SINK_MS, 'in');
    const place = dockedPlace();
    if (!place) return;
    docked = { outside, onTop: win.isAlwaysOnTop() };
    win.setAlwaysOnTop(false);
    win.setParentWindow(guiWin);
    // she rises from below the frame's bottom
    const v = dockedView() ?? place;
    const start = { ...place, y: Math.max(place.y, v.y + v.height) };
    win.setBounds(start);
    win.setShape([{ x: 0, y: 0, width: 1, height: 1 }]);
    if (!win.isVisible()) win.showInactive();
    tellDocked();
    await slide(win, start, place, RISE_MS, 'out', dockedView);
  } finally {
    moving = false;
    placeDocked();
  }
}

/** From the GUI back to where she was on the desktop. */
async function putOut() {
  const win = bodyWin;
  const was = docked;
  if (moving || !win || !was) return;
  moving = true;
  try {
    const from = win.getBounds();
    const v = dockedView();
    await slide(win, from, { ...from, y: Math.max(from.y + from.height, v ? v.y + v.height : 0) }, SINK_MS, 'in', dockedView);
    docked = null;
    win.setParentWindow(null);
    win.setShape(WHOLE);
    const start = belowScreen(was.outside);
    win.setBounds(start);
    if (was.onTop) win.setAlwaysOnTop(true, onTopLevel);
    tellDocked();
    await slide(win, start, was.outside, RISE_MS, 'out');
  } finally {
    if (!win.isDestroyed()) win.setShape(WHOLE);
    moving = false;
    savePlace();
  }
}

function placeDocked() {
  const p = dockedPlace();
  if (!docked || moving || !bodyWin || !p) return;
  bodyWin.setBounds(p);
  clipTo(bodyWin, p, dockedView());
}

/** At once back where she was on the desktop: the GUI is closing (it keeps her place for next time, so it is not told). */
function undockNow() {
  if (!docked || !bodyWin) return;
  const was = docked;
  docked = null;
  bodyWin.setParentWindow(null);
  bodyWin.setShape(WHOLE);
  bodyWin.setBounds(was.outside);
  if (was.onTop) bodyWin.setAlwaysOnTop(true, onTopLevel);
  savePlace();
}

function tellGui(channel: string, value: unknown) {
  if (guiWin && !guiWin.isDestroyed()) guiWin.webContents.send(channel, value);
}
const tellDocked = () => tellGui('nimbi-gui:docked', !!docked);

const isRect = (r: unknown): r is Rect =>
  !!r && typeof r === 'object' && ['x', 'y', 'width', 'height'].every((k) => Number.isFinite((r as Record<string, unknown>)[k]));
const fromGui = (e: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) => !!guiWin && !guiWin.isDestroyed() && e.sender === guiWin.webContents;
ipcMain.on('nimbi-gui:language', (e) => {
  // the GUI's own display language: '' follows the system (a setting of its own comes later)
  e.returnValue = '';
});
const round = (r: Rect): Rect => ({ x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) });
ipcMain.on('nimbi-gui:stage', (e, r: unknown, view: unknown, over: unknown) => {
  if (!fromGui(e) || !isRect(r) || r.width < 40 || r.height < 40) return;
  guiStage = round(r);
  guiView = isRect(view) && view.width > 0 && view.height > 0 ? round(view) : null;
  guiOver = Array.isArray(over) ? over.filter(isRect).slice(0, 400).map(round) : [];
  placeDocked();
});
ipcMain.on('nimbi-gui:dock', (e) => {
  if (fromGui(e)) void bringIn();
});
ipcMain.on('nimbi-gui:undock', (e) => {
  if (fromGui(e)) void putOut();
});
ipcMain.on('nimbi-gui:minimize', (e) => {
  if (fromGui(e)) guiWin?.minimize();
});
ipcMain.on('nimbi-gui:maximize', (e) => {
  if (fromGui(e) && guiWin) guiWin.isMaximized() ? guiWin.unmaximize() : guiWin.maximize();
});
ipcMain.on('nimbi-gui:docked?', (e) => {
  if (fromGui(e)) tellDocked();
});
ipcMain.on('nimbi-gui:close', (e) => {
  if (fromGui(e)) guiWin?.close();
});

/** Asks the core where the character's icon is and shows it in the tray. Keeps the drawn mark when there is none. */
async function useCharacterIcon(url: string, token: string) {
  try {
    const [file] = await askCore({ url, token, line: 'icon' });
    const img = file ? nativeImage.createFromPath(file) : null;
    if (!img || img.isEmpty()) return debug(`icon: ${file ? 'not an image' : 'none'}`);
    tray?.setImage(img.resize({ width: 16, height: 16, quality: 'best' }));
    bodyWin?.setIcon(img);
    guiWin?.setIcon(img);
    iconImage = img;
    debug('icon: from the persona');
  } catch (e) {
    debug(`icon: kept the drawn mark (${e instanceof Error ? e.message : String(e)})`);
  }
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
  savePlace();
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
}
