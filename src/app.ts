/**
 * The desktop, the Electron side, shared by the editions (src/main.ts here, the Integrated edition; the Live2D
 * edition in nimbi-desktop-live2d): starts the core (or attaches to one already running), and shows her body
 * floating on the desktop: a body page (any engine's, built) in a transparent, frameless window that stays on
 * top; dragged to move, its place kept. A tray icon shows, hides and quits. With --gui, the GUI page opens from the
 * tray or a right click on her, and she can sit inside it (docs/DESIGN.md §10).
 *
 * The desktop knows no model format: the body page carries its own engine (VRM, 2D avatars, ...).
 */
import { execFile } from 'node:child_process';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, normalize, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, BrowserWindow, ipcMain, Menu, nativeImage, net, protocol, screen, shell, Tray } from 'electron';
import { CoreProcess, findKernel, listening, makeTokens } from './core.ts';
import { askCore } from './ask.ts';
import { applyEnv, parseEnv } from './envfile.ts';
import { newArgs, OptionError, type DesktopOptions } from './options.ts';
import { between, onScreen, rescale, type Rect } from './place.ts';
import { desktopWords } from './words.ts';
import { showDialog } from './dialog.ts';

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
  // started from a shortcut there is no terminal to read it in: the kit's dialog once the app is ready, then out
  const message = e.message;
  void app
    .whenReady()
    .then(() => {
      const w = desktopWords(app.getLocale());
      return showDialog({ eyebrow: 'ERROR', title: w.cannotRun, detail: message, buttons: [{ label: w.close, kind: 'primary' }], defaultId: 0, cancelId: 0 });
    })
    .finally(() => app.exit(2));
  return;
}

if (!app.requestSingleInstanceLock()) {
  debug('another one is running');
  app.quit();
}

let core: CoreProcess | null = null;
let bodyWin: BrowserWindow | null = null;
let tray: Tray | null = null;
let quitting = false;
/** The kernel's bin/nimbi.mjs, for the character list (none when only attached to a core). */
let kernelPath = '';
let guiWin: BrowserWindow | null = null;
/** The character's icon once known (for windows opened later). */
let iconImage: Electron.NativeImage | null = null;
/** nimbi's own icon, the whole design (assets/icon.ico): the windows' and so the taskbar's, always (2026-12-09, the owner). */
const APP_ICON = join(__dirname, '..', 'assets', 'icon.ico');
const appIcon = () => nativeImage.createFromPath(APP_ICON);
/** The notification area's: the character's icon, or nimbi's small one (the face alone) when it has none. */
const TRAY_ICON = join(__dirname, '..', 'assets', 'tray.ico');
/** The core's window and the token the GUI uses (the desktop's own; the body's when attached). */
let guiAccess: { url: string; token: string } | null = null;
/** While she sits inside the GUI (drawn by the GUI page; her window hidden): where she was on the desktop. */
let docked: { outside: Rect; onTop: boolean } | null = null;
/** Her body page with its token, for the GUI to draw her inside it. */
let bodyPage = '';
/** Bumped on each core change: a page address that differs in more than its # loads the page anew (else only the # changes and the page keeps its old token). */
let loads = 0;
/** While she sinks out of one place and rises into the other. */
let moving = false;
/** The body settings the page is served (the running character's). */
let bodySettings = '';
/** After switching characters: the one before, to go back to if the new one cannot start. */
let previous: { run: string; settings: string } | null = null;
/** While the core is being changed (switching, or started again to take edits): no second change at once. */
let changing = false;

/** Where the body window was (kept between runs). */
const placeFile = () => join(app.getPath('userData'), 'body-window.json');

// the start's character picker: on (unless turned off in the GUI), and whether it is showing (nothing started yet)
let picking = false;
const startFile = () => join(app.getPath('userData'), 'start.json');
function pickAtStart(): boolean {
  try {
    return (JSON.parse(readFileSync(startFile(), 'utf8')) as { pick?: unknown }).pick !== false;
  } catch {
    return true;
  }
}
function setPickAtStart(on: boolean) {
  writeFileSync(startFile(), JSON.stringify({ pick: on }));
}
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
  { label: 'small', share: 0.8 },
  { label: 'medium', share: 1.1 },
  { label: 'large', share: 1.5 },
] as const;
const WAIST = 0.53;
/** The desktop's words, by the system's language (known once the app is ready). */
const words = () => desktopWords(app.getLocale());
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
/** Her size as a share of the screen's height (inside the GUI: the size she has on the desktop). */
function bodyShare(): number {
  const r = docked?.outside ?? bodyWin?.getBounds();
  const h = screen.getPrimaryDisplay().bounds.height;
  return r && h > 0 ? r.height / h : SIZES[1]!.share;
}
/** Her size from the GUI's settings (0.5 to 2 of the screen's height); inside the GUI it is used when she goes out. */
function setBodyShare(share: number) {
  const s = Math.min(2, Math.max(0.5, share));
  if (docked) docked.outside = placeFor(s, docked.outside.x + docked.outside.width);
  else if (!moving) resizeBody(s);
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
function serveBody(dirs: string[]) {
  const roots = dirs.map((d) => normalize(d));
  protocol.handle('nimbi-body', (req) => {
    const path = decodeURIComponent(new URL(req.url).pathname).replace(/^\/+/, '') || 'index.html';
    // the running character's settings (they change with the character)
    if (path === 'body.json') return net.fetch(pathToFileURL(bodySettings).href);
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
    icon: appIcon(),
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
      { label: words().openNimbi, click: openGui },
      ...(open ? [docked ? { label: words().putOut, click: () => void putOut() } : { label: words().bringIn, click: () => void bringIn() }] : []),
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
  bodyPage = `nimbi-body://page/index.html#token=${encodeURIComponent(token)}`;
  void win.loadURL(bodyPage);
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
            // inside the GUI she is shown there: showing her puts her out
            { label: shown || docked ? words().hide : words().show, click: () => (docked ? void putOut() : shown ? bodyWin!.hide() : bodyWin!.show(), updateTray()) },
            {
              label: words().onTop,
              type: 'checkbox' as const,
              checked: bodyWin.isAlwaysOnTop(),
              click: (item: Electron.MenuItem) => {
                bodyWin!.setAlwaysOnTop(item.checked, onTopLevel);
                savePlace();
              },
            },
            { label: words().size, submenu: SIZES.map((s) => ({ label: words()[s.label], click: () => resizeBody(s.share) })) },
            { type: 'separator' as const },
          ]
        : []),
      ...(opts.gui && guiAccess ? [{ label: words().openNimbi, click: openGui }, { type: 'separator' as const }] : []),
      ...(core ? [{ label: words().logFolder, click: () => void shell.openPath(join(app.getPath('userData'), 'logs')) }] : []),
      { label: words().quit, click: () => app.quit() },
    ]),
  );
}

async function main() {
  await app.whenReady();
  tray = new Tray(TRAY_ICON);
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
    kernelPath = findKernel(opts.kernel, opts.run, __dirname);
    // (the owner, 2026-12-10) two or more characters and the picker on: nothing starts until one is chosen in
    // the GUI (no second wait for a core that is then stopped, no avatar of a character not chosen)
    picking = !!opts.gui && opts.openGui && !opts.openSetup && pickAtStart() && (await characters().catch(() => [])).filter((c) => c.exists).length >= 2;
    if (!picking) {
      const t = startCore();
      bodyToken = t.body;
      desktopToken = t.desktop;
    }
  }
  bodySettings = opts.settings;
  // the character's icon (icon.png in its persona) for the tray, once the core is up; the drawn mark until then
  if (!picking) void useCharacterIcon(opts.attach ?? settingsWindowUrl(opts.settings), bodyToken);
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
    serveBody([opts.body, ...more.roots]);
    // while picking, her body comes with the chosen character
    if (!picking) showBody(bodyToken);
  }
  updateTray();
  if (opts.openGui) openGui();
}

/** Starts the core in opts.run with new launch tokens; the tokens for the body and the desktop (the GUI). */
function startCore(): { body: string; desktop: string } {
  const tokens = makeTokens();
  const c = new CoreProcess({ kernel: kernelPath, runDir: opts.run, logFile: join(app.getPath('userData'), 'logs', 'core.log'), tokens: [tokens.desktop, tokens.body],
    // the core's body module works out her pose from the same settings the page is shown with
    ...(opts.settings ? { env: { NIMBI_BODY_SETTINGS: opts.settings } } : {}),
  });
  c.onExit = (code) => onCoreExit(c, code);
  // how far its start is, for the GUI's loading screen
  c.onProgress = (p) => tellGui('nimbi-gui:progress', p);
  c.start();
  core = c;
  return { body: tokens.body.token, desktop: tokens.desktop.token };
}

/** The core stopped by itself: why, and (after a switch) back to the one before; else nimbi ends. */
function onCoreExit(c: CoreProcess, code: number | null) {
  if (core !== c) return; // one stopped on purpose (switching, taking edits)
  core = null;
  if (quitting) return;
  const stopped = words().coreStopped(String(code), join(app.getPath('userData'), 'logs'));
  cannotStart([...c.errLines.slice(-3), '', stopped].join('\n').trim());
}

/** The core could not start or stopped: after a switch, back to the one before if wanted; else nimbi ends. */
function cannotStart(detail: string) {
  const back = previous;
  if (!back || samePath(back.run, opts.run)) {
    void showDialog({ eyebrow: 'ERROR', title: words().stoppedTitle, detail, buttons: [{ label: words().quit2, kind: 'primary' }], defaultId: 0, cancelId: 0 }, appIcon()).then(() => app.quit());
    return;
  }
  // a character just switched to that cannot start (its .env not filled in, ...): back to the one before
  void (async () => {
    const pick = await showDialog(
      { eyebrow: 'ERROR', title: words().cannotStart, detail, buttons: [{ label: words().goBack, kind: 'primary' }, { label: words().quit2, kind: 'ghost' }], defaultId: 0, cancelId: 1 },
      appIcon(),
    );
    if (pick !== 0) return app.quit();
    const before = (await characters().catch(() => [])).find((x) => samePath(x.path, back.run));
    if (before) await kernelCli(['use', before.name]);
    previous = null;
    await changeCore(back.run, back.settings);
  })();
}

/**
 * Stops the core and starts one in this folder with these body settings, without starting the app again: her
 * body page and the GUI are loaded again with the new tokens once its window answers (switching characters, or
 * the same one again to take edits to its persona or .env). One change at a time: a second waits for the first.
 * '' when it went ahead, else why not.
 */
let changes: Promise<unknown> = Promise.resolve();
function changeCore(run: string, settings: string): Promise<string> {
  const next = changes.then(() => changeNow(run, settings));
  changes = next.catch(() => {});
  return next;
}
async function changeNow(run: string, settings: string): Promise<string> {
  if (!kernelPath) return 'attached to a core: nothing to start';
  changing = true;
  picking = false; // a character is starting (chosen, or made from the picker's 新しく作る)
  // (the owner, 2026-12-09) first the GUI's loading screen comes over it and her body on the desktop fades away,
  // both while she still moves; only then the old core stops. The new one's body fades in once it is loaded.
  let seen = false;
  let swapped = false;
  try {
    seen = !!bodyWin && !bodyWin.isDestroyed() && bodyWin.isVisible();
    tellGui('nimbi-gui:leaving', true);
    await Promise.all([wait(900), seen ? fadeBody(bodyWin!, 1, 0, 900) : null]);
    const old = core;
    core = null;
    await old?.stop();
    opts.run = run;
    opts.settings = settings;
    bodySettings = settings;
    const url = settingsWindowUrl(settings);
    const t = startCore();
    const c = core as CoreProcess | null;
    if (opts.gui) guiAccess = { url, token: t.desktop };
    // its window answers once its modules are up (two minutes at most: a first start loads its models)
    let up = false;
    for (let i = 0; i < 240 && core === c && !(up = await listening(url)); i++) await new Promise((r) => setTimeout(r, 500));
    if (core !== c) return 'it stopped while starting';
    if (!up) {
      // started but never answered: stopped, as one that could not start
      core = null;
      await c!.stop();
      setTimeout(() => cannotStart([...c!.errLines.slice(-3), '', `${url}: no answer`].join('\n').trim()), 0);
      return 'it did not answer';
    }
    void useCharacterIcon(url, t.body);
    loads++;
    bodyPage = `nimbi-body://page/index.html?n=${loads}#token=${encodeURIComponent(t.body)}`;
    // the GUI stays open as it is: only its connection and her body in it move to the new core (it raises her there)
    // no body yet (the start's picker): made first, so the GUI can take her in when it hears of it
    const fresh = !(bodyWin && !bodyWin.isDestroyed()) && !!opts.body && !opts.attach;
    if (fresh) showBody(t.body);
    if (guiWin && !guiWin.isDestroyed()) guiWin.webContents.send('nimbi-gui:moved', { url, token: t.desktop, bodyPage });
    if (!fresh && bodyWin && !bodyWin.isDestroyed()) void swapBody(bodyWin, bodyPage, seen);
    swapped = true;
    updateTray();
    return '';
  } finally {
    // it did not start: her body (still the old page) is not left invisible
    if (seen && !swapped && bodyWin && !bodyWin.isDestroyed()) bodyWin.setOpacity(1);
    changing = false;
  }
}

/** Her body window's opacity from one value to another over ms. */
function fadeBody(win: BrowserWindow, from: number, to: number, ms: number): Promise<void> {
  return new Promise<void>((done) => {
    const t0 = Date.now();
    const step = () => {
      if (win.isDestroyed()) return done();
      const t = Math.min(1, (Date.now() - t0) / ms);
      win.setOpacity(from + (to - from) * t);
      if (t >= 1) return done();
      setTimeout(step, 16);
    };
    step();
  });
}

/**
 * The new character's body on the desktop (faded out before the old core stopped): its page loads, its model has a
 * moment, it fades in. Hidden (inside the GUI, or put away) it is only loaded.
 */
async function swapBody(win: BrowserWindow, page: string, seen: boolean) {
  await win.loadURL(page).catch(() => {});
  if (win.isDestroyed()) return;
  if (!seen) return win.setOpacity(1);
  await wait(1000); // her model loads
  await fadeBody(win, 0, 1, 900);
}

/** The GUI page with the core's window and its token (after #: never sent anywhere). */
// the first load after the app started says so (start=1: the GUI may ask which character first), and opens the setup
// for --open-setup / --open-new
let firstLoad = true;
function guiUrl(): string {
  // (pick=1 on every load while nothing is chosen yet: the GUI closed and opened again from the tray still asks)
  const start = (firstLoad ? `&start=1${opts.openSetup ? `&setup=${opts.openSetup === 'new' ? 'new' : '1'}` : ''}` : '') + (picking ? '&pick=1' : '');
  firstLoad = false;
  return `nimbi-gui://page/index.html?n=${loads}#url=${encodeURIComponent(guiAccess!.url)}&token=${encodeURIComponent(guiAccess!.token)}${start}`;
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
    icon: appIcon(),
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
  // closing the GUI with her inside puts her back on the desktop: she never vanishes
  win.on('close', () => undockNow());
  win.on('closed', () => {
    guiWin = null;
  });
  win.on('maximize', () => tellGui('nimbi-gui:maximized', true));
  win.on('unmaximize', () => tellGui('nimbi-gui:maximized', false));
  // with NIMBI_DESKTOP_DEBUG, the GUI page's errors go into that file too
  win.webContents.on('console-message', (e) => {
    if (e.level === 'error' || e.level === 'warning') debug(`gui ${e.level}: ${e.message} (${e.sourceId}:${e.lineNumber})`);
  });
  win.once('ready-to-show', () => win.show());
  void win.loadURL(guiUrl());
  guiWin = win;
}

/*
 * In and out of the GUI (docs/DESIGN.md §10.2): she sinks below the bottom of where she is and rises from the
 * bottom of where she goes. Inside the GUI the GUI page draws her (her body page in it, under its boxes) and her
 * window is hidden: one of her is shown at a time. The GUI does her sinking and rising inside it.
 */
const SINK_MS = 450;
const RISE_MS = 650;

/** Below the bottom of the screen she is on. */
function belowScreen(r: Rect): Rect {
  const d = screen.getDisplayMatching(r).bounds;
  return { ...r, y: d.y + d.height };
}

function slide(win: BrowserWindow, from: Rect, to: Rect, ms: number, ease: 'in' | 'out'): Promise<void> {
  return new Promise((done) => {
    const t0 = Date.now();
    const step = () => {
      if (win.isDestroyed()) return done();
      const t = (Date.now() - t0) / ms;
      win.setBounds(between(from, to, t, ease));
      if (t >= 1) return done();
      setTimeout(step, 16);
    };
    step();
  });
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** From the desktop into the GUI: she sinks off the screen, her window is hidden, and the GUI shows her rising. */
async function bringIn() {
  const win = bodyWin;
  if (moving || docked || !win || !guiWin || guiWin.isDestroyed()) return;
  moving = true;
  try {
    const outside = win.getBounds();
    if (win.isVisible()) await slide(win, outside, belowScreen(outside), SINK_MS, 'in');
    docked = { outside, onTop: win.isAlwaysOnTop() };
    win.hide();
    win.setBounds(outside);
    tellDocked();
  } finally {
    moving = false;
    updateTray();
  }
}

/** From the GUI back to where she was on the desktop: the GUI shows her sinking, then she rises from the screen's bottom. */
async function putOut() {
  const win = bodyWin;
  const was = docked;
  if (moving || !win || !was) return;
  moving = true;
  try {
    docked = null;
    tellDocked();
    await wait(SINK_MS);
    const start = belowScreen(was.outside);
    win.setBounds(start);
    if (was.onTop) win.setAlwaysOnTop(true, onTopLevel);
    win.showInactive();
    await slide(win, start, was.outside, RISE_MS, 'out');
  } finally {
    moving = false;
    savePlace();
    updateTray();
  }
}

/** At once back where she was on the desktop: the GUI is closing (it keeps her place for next time, so it is not told). */
function undockNow() {
  if (!docked || !bodyWin) return;
  const was = docked;
  docked = null;
  bodyWin.setBounds(was.outside);
  if (was.onTop) bodyWin.setAlwaysOnTop(true, onTopLevel);
  bodyWin.showInactive();
  savePlace();
  updateTray();
}

function tellGui(channel: string, value: unknown) {
  if (guiWin && !guiWin.isDestroyed()) guiWin.webContents.send(channel, value);
}
const tellDocked = () => tellGui('nimbi-gui:docked', !!docked);

const fromGui = (e: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) => !!guiWin && !guiWin.isDestroyed() && e.sender === guiWin.webContents;
ipcMain.on('nimbi-gui:language', (e) => {
  // the GUI's own display language: '' follows the system (a setting of its own comes later)
  e.returnValue = '';
});
// her body page (with its token) for the GUI to draw her in; '' with no body
ipcMain.on('nimbi-gui:body', (e) => {
  e.returnValue = fromGui(e) ? bodyPage : '';
});
// the characters in the nimbi home (docs/DESIGN.md §4.3), asked of the kernel's command line; the one running marked
type Character = { name: string; path: string; last: boolean; exists: boolean; current: boolean };
const samePath = (a: string, b: string) => (process.platform === 'win32' ? normalize(a).toLowerCase() === normalize(b).toLowerCase() : normalize(a) === normalize(b));
function kernelCli(args: string[]): Promise<{ code: number; out: string; err: string }> {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  return new Promise((done) => {
    execFile('node', [kernelPath, ...args], { env, windowsHide: true, timeout: 30_000 }, (e, out, err) =>
      done({ code: e ? (typeof e.code === 'number' ? e.code : 1) : 0, out: String(out), err: String(err) }),
    );
  });
}
/** The last line the kernel's command line printed, as JSON (lines before it may be warnings). */
const lastJson = (out: string, none: string): unknown => JSON.parse(out.trim().split('\n').map((l) => l.trim()).filter(Boolean).at(-1) || none);
async function characters(): Promise<Character[]> {
  if (!kernelPath) return [];
  const r = await kernelCli(['list', '--json']);
  if (r.code !== 0) throw new Error(r.err.trim() || `list failed (${r.code})`);
  const all = lastJson(r.out, '[]') as Omit<Character, 'current'>[];
  return all.map((c) => ({ ...c, current: samePath(c.path, opts.run) }));
}
ipcMain.handle('nimbi-gui:characters', async (e) => (fromGui(e) ? characters() : []));
// the start's picker: the chosen character marked as used last and its core started (only while nothing runs yet)
ipcMain.handle('nimbi-gui:start', async (e, name: unknown) => {
  if (!fromGui(e) || typeof name !== 'string') return 'not allowed';
  if (core || changing) return 'already started';
  const c = await characterNamed(name);
  if (typeof c === 'string') return c;
  const r = await kernelCli(['use', name]);
  if (r.code !== 0) return r.err.trim() || `use failed (${r.code})`;
  picking = false;
  const body = join(c.path, 'body.json');
  return changeCore(c.path, existsSync(body) ? body : opts.settings);
});
// whether the picker shows at the start (on unless turned off), kept with the app
ipcMain.handle('nimbi-gui:pick-at-start?', (e) => (fromGui(e) ? pickAtStart() : true));
ipcMain.on('nimbi-gui:pick-at-start', (e, on: unknown) => {
  if (fromGui(e) && typeof on === 'boolean') setPickAtStart(on);
});
// the start's character picker: each character with its language and persona (from its [persona] dir, which is
// <persona repository>/<language>) and its icon (icon.png there or beside it, as the brain finds it) as a data URL
ipcMain.handle('nimbi-gui:character-cards', async (e) => {
  if (!fromGui(e)) return [];
  return Promise.all(
    (await characters()).map(async (c) => {
      const card = { ...c, lang: '', persona: '', icon: null as string | null };
      if (!c.exists) return card;
      const r = await kernelCli(['config', c.name]);
      try {
        const cfg = lastJson(r.out, '{}') as { default?: { persona?: { dir?: unknown } }; local?: { persona?: { dir?: unknown } } };
        const dir = cfg.local?.persona?.dir ?? cfg.default?.persona?.dir;
        if (typeof dir !== 'string' || !dir) return card;
        const at = resolve(c.path, dir);
        card.lang = basename(at);
        card.persona = basename(dirname(at)).replace(/^nimbi-persona-/, '');
        const icon = [join(at, 'icon.png'), join(dirname(at), 'icon.png')].find((f) => existsSync(f));
        if (icon) card.icon = `data:image/png;base64,${readFileSync(icon).toString('base64')}`;
      } catch {
        // its config could not be read: the name only
      }
      return card;
    }),
  );
});
// another character: marked as the one used last, then its core started in its folder (and its own body.json when it
// has one) in place of this one; the app keeps running
ipcMain.handle('nimbi-gui:switch', async (e, name: unknown) => {
  if (!fromGui(e) || typeof name !== 'string') return 'not allowed';
  const c = await characterNamed(name);
  if (typeof c === 'string') return c;
  if (c.current) return '';
  if (changing) return 'busy';
  const r = await kernelCli(['use', name]);
  if (r.code !== 0) return r.err.trim() || `use failed (${r.code})`;
  const body = join(c.path, 'body.json');
  previous = { run: opts.run, settings: opts.settings };
  return changeCore(c.path, existsSync(body) ? body : opts.settings);
});
// the running character again, to take edits to its persona or .env
ipcMain.handle('nimbi-gui:reload', async (e) => (fromGui(e) ? changeCore(opts.run, opts.settings) : 'not allowed'));

async function characterNamed(name: string): Promise<Character | string> {
  const c = (await characters()).find((x) => x.name === name);
  return c && c.exists ? c : `no character "${name}"`;
}
/** A listed character's files (its .env, its persona folder), from its config by the kernel's command line. */
async function filesOf(name: string): Promise<{ env: string; persona: string } | string> {
  const c = await characterNamed(name);
  if (typeof c === 'string') return c;
  const r = await kernelCli(['where', name, '--json']);
  if (r.code !== 0) return r.err.trim() || `where failed (${r.code})`;
  const w = lastJson(r.out, '{}') as { env?: string; persona?: string };
  return w.env && w.persona ? { env: w.env, persona: w.persona } : 'its files are not known';
}
const say = (e: unknown) => (e instanceof Error ? e.message : String(e));

// the persona editor (docs/DESIGN.md §10): a character's persona.json, read and written whole (a copy of the one
// before kept in the app's folder); the core takes it when started again
ipcMain.handle('nimbi-gui:persona-read', async (e, name: unknown) => {
  if (!fromGui(e) || typeof name !== 'string') return { error: 'not allowed' };
  const f = await filesOf(name);
  if (typeof f === 'string') return { error: f };
  try {
    return { dir: f.persona, text: readFileSync(join(f.persona, 'persona.json'), 'utf8') };
  } catch (x) {
    return { error: say(x) };
  }
});
ipcMain.handle('nimbi-gui:persona-write', async (e, name: unknown, text: unknown) => {
  if (!fromGui(e) || typeof name !== 'string' || typeof text !== 'string') return 'not allowed';
  const f = await filesOf(name);
  if (typeof f === 'string') return f;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (x) {
    return `not JSON: ${say(x)}`;
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 'a persona is one JSON object';
  try {
    const file = join(f.persona, 'persona.json');
    const kept = join(app.getPath('userData'), 'persona-backups');
    mkdirSync(kept, { recursive: true });
    if (existsSync(file)) copyFileSync(file, join(kept, `${name}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`));
    writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
    return '';
  } catch (x) {
    return say(x);
  }
});

// the .env editor: a character's keys and values (the GUI shows values hidden until asked), written back with only the
// changed lines touched
ipcMain.handle('nimbi-gui:env-read', async (e, name: unknown) => {
  if (!fromGui(e) || typeof name !== 'string') return { error: 'not allowed' };
  const f = await filesOf(name);
  if (typeof f === 'string') return { error: f };
  try {
    return { entries: parseEnv(existsSync(f.env) ? readFileSync(f.env, 'utf8') : '') };
  } catch (x) {
    return { error: say(x) };
  }
});
ipcMain.handle('nimbi-gui:env-write', async (e, name: unknown, entries: unknown) => {
  if (!fromGui(e) || typeof name !== 'string' || !Array.isArray(entries)) return 'not allowed';
  const f = await filesOf(name);
  if (typeof f === 'string') return f;
  try {
    const list = entries.map((x) => ({ key: String((x as { key?: unknown }).key ?? ''), value: String((x as { value?: unknown }).value ?? '') }));
    writeFileSync(f.env, applyEnv(existsSync(f.env) ? readFileSync(f.env, 'utf8') : '', list));
    return '';
  } catch (x) {
    return say(x);
  }
});
// the models already in the shared models folder (the nimbi home's models/, as nimbi run sets it): the new
// character screen lists only what its first start still fetches
ipcMain.handle('nimbi-gui:models-have', (e) => {
  if (!fromGui(e)) return [];
  const home = process.env.NIMBI_HOME ? resolve(process.env.NIMBI_HOME) : join(homedir(), '.nimbi');
  try {
    const root = join(home, 'models');
    return readdirSync(root, { withFileTypes: true })
      .filter((d) => d.isDirectory() && readdirSync(join(root, d.name)).length > 0)
      .map((d) => d.name);
  } catch {
    return [];
  }
});
// the first setup's connection test: whether an OpenAI-compatible endpoint answers, and its models (GET /models,
// the key sent only to the address the person typed). Nothing is saved here
ipcMain.handle('nimbi-gui:llm-test', async (e, o: unknown) => {
  if (!fromGui(e) || !o || typeof o !== 'object') return { ok: false, error: 'not allowed' };
  const { url, key } = o as { url?: unknown; key?: unknown };
  if (typeof url !== 'string' || !/^https?:\/\/[^\s]+$/.test(url.trim())) return { ok: false, error: 'not an http(s) address' };
  try {
    const r = await fetch(`${url.trim().replace(/\/+$/, '')}/models`, {
      headers: typeof key === 'string' && key ? { Authorization: `Bearer ${key}` } : {},
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) return { ok: false, error: `HTTP ${r.status}` };
    const body = (await r.json().catch(() => ({}))) as { data?: { id?: unknown }[] };
    const models = Array.isArray(body.data) ? body.data.map((m) => String(m.id ?? '')).filter(Boolean) : [];
    return { ok: true, models };
  } catch (x) {
    return { ok: false, error: say(x) };
  }
});
// the first setup's Discord step: with the bot token alone, who the bot is, whether the message content intent is
// on, and the servers it is in with their owners (the token goes to discord.com only and is not kept or logged)
const DISCORD_API = 'https://discord.com/api/v10';
/** What the bot needs: view channels, send messages, read message history, connect, speak, use voice activity. */
const DISCORD_PERMISSIONS = String(1024 + 2048 + 65536 + 1048576 + 2097152 + 33554432);
ipcMain.handle('nimbi-gui:discord-check', async (e, token: unknown) => {
  if (!fromGui(e) || typeof token !== 'string' || !token.trim() || /\s/.test(token.trim())) return { ok: false, error: 'no token' };
  const get = async (path: string): Promise<unknown> => {
    const r = await fetch(`${DISCORD_API}${path}`, { headers: { Authorization: `Bot ${token.trim()}` }, signal: AbortSignal.timeout(8000) });
    if (r.status === 401) throw new Error('token');
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json();
  };
  try {
    const appInfo = (await get('/applications/@me')) as { id?: string; name?: string; flags?: number };
    const flags = appInfo.flags ?? 0;
    // GATEWAY_MESSAGE_CONTENT or its limited form (bots in under 100 servers)
    const intent = (flags & ((1 << 18) | (1 << 19))) !== 0;
    const list = (await get('/users/@me/guilds')) as { id?: string; name?: string }[];
    const guilds: { id: string; name: string; owner: string }[] = [];
    for (const g of Array.isArray(list) ? list.slice(0, 20) : []) {
      if (!g.id) continue;
      const full = (await get(`/guilds/${g.id}`).catch(() => ({}))) as { owner_id?: string };
      guilds.push({ id: g.id, name: g.name ?? g.id, owner: full.owner_id ?? '' });
    }
    return { ok: true, id: appInfo.id ?? '', name: appInfo.name ?? '', intent, guilds };
  } catch (x) {
    return { ok: false, error: say(x) };
  }
});
// opens Discord's page that adds the bot to a server with what it needs (the slash commands as well)
ipcMain.handle('nimbi-gui:discord-invite', async (e, id: unknown) => {
  if (!fromGui(e) || typeof id !== 'string' || !/^\d{5,25}$/.test(id)) return 'not allowed';
  const q = new URLSearchParams({ client_id: id, scope: 'bot applications.commands', permissions: DISCORD_PERMISSIONS });
  await shell.openExternal(`https://discord.com/oauth2/authorize?${q.toString()}`);
  return '';
});
// the config editor: a character's config/default.toml and local.toml apart, by the kernel's command line (it reads
// and writes TOML); the GUI shows them merged and saves what differs from default.toml as local.toml
ipcMain.handle('nimbi-gui:config-read', async (e, name: unknown) => {
  if (!fromGui(e) || typeof name !== 'string') return { error: 'not allowed' };
  const c = await characterNamed(name);
  if (typeof c === 'string') return { error: c };
  const r = await kernelCli(['config', name]);
  if (r.code !== 0) return { error: r.err.trim() || `config failed (${r.code})` };
  try {
    return lastJson(r.out, '{}');
  } catch (x) {
    return { error: say(x) };
  }
});
ipcMain.handle('nimbi-gui:config-write', async (e, name: unknown, local: unknown) => {
  if (!fromGui(e) || typeof name !== 'string' || !local || typeof local !== 'object' || Array.isArray(local)) return 'not allowed';
  const c = await characterNamed(name);
  if (typeof c === 'string') return c;
  const r = await kernelCli(['config', name, '--set-local', JSON.stringify(local)]);
  return r.code === 0 ? '' : r.err.trim().replace(/\s*\(nimbi help shows the usage\)$/, '') || `config failed (${r.code})`;
});
// making a character (docs/DESIGN.md §4.3): what it can be made in, then the kernel's nimbi new with the template
// this desktop ships (its default config and a .env.example with names only); its keys go in by hand, in its folder
ipcMain.handle('nimbi-gui:new-choices', async (e) => {
  if (!fromGui(e) || !kernelPath) return { langs: [], personas: [] };
  const r = await kernelCli(['langs', '--json']);
  if (r.code !== 0) throw new Error(r.err.trim() || `langs failed (${r.code})`);
  return lastJson(r.out, '{}');
});
ipcMain.handle('nimbi-gui:new', async (e, o: unknown) => {
  if (!fromGui(e) || !kernelPath) return 'not allowed';
  const n = newArgs(o, join(__dirname, '..', 'template'));
  if (typeof n === 'string') return n;
  const r = await kernelCli(n);
  return r.code === 0 ? '' : r.err.trim().replace(/\s*\(nimbi help shows the usage\)$/, '') || `new failed (${r.code})`;
});
// a character's folder in the file manager (to fill in its .env); never its contents through the GUI
ipcMain.handle('nimbi-gui:open-folder', async (e, name: unknown) => {
  if (!fromGui(e) || typeof name !== 'string') return 'not allowed';
  const c = (await characters()).find((x) => x.name === name);
  if (!c || !c.exists) return `no character "${name}"`;
  return shell.openPath(c.path);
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
ipcMain.handle('nimbi-gui:progress?', (e) => (fromGui(e) ? (core?.progress ?? null) : null));
ipcMain.on('nimbi-gui:docked?', (e) => {
  if (fromGui(e)) tellDocked();
});
// the GUI's own close button (its title bar, the loading screen) quits the app (the owner, 2026-12-09); the core
// stops first (before-quit). Closing the window any other way still only closes the GUI
// her size, from the GUI's settings (the tray's small / medium / large are the same sizes)
ipcMain.handle('nimbi-gui:body-size?', (e) => (fromGui(e) ? { share: bodyShare(), sizes: SIZES.map((x) => x.share), medium: SIZES[1]!.share } : null));
ipcMain.on('nimbi-gui:body-size', (e, share: unknown) => {
  if (fromGui(e) && typeof share === 'number' && Number.isFinite(share)) setBodyShare(share);
});
ipcMain.on('nimbi-gui:close', (e) => {
  if (fromGui(e)) app.quit();
});

/** Asks the core where the character's icon is and shows it in the notification area; nimbi's own when it has none. */
async function useCharacterIcon(url: string, token: string) {
  const own = () => {
    iconImage = null;
    tray?.setImage(TRAY_ICON);
  };
  try {
    const [file] = await askCore({ url, token, line: 'icon' });
    const img = file ? nativeImage.createFromPath(file) : null;
    if (!img || img.isEmpty()) {
      own();
      return debug(`icon: ${file ? 'not an image' : 'none'}`);
    }
    tray?.setImage(img.resize({ width: 16, height: 16, quality: 'best' }));
    iconImage = img;
    debug('icon: from the persona');
  } catch (e) {
    own();
    debug(`icon: nimbi's own (${e instanceof Error ? e.message : String(e)})`);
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
  // stop the core first, then quit; the windows go at once (the core may take seconds to stop, and the GUI would
  // show its loading screen meanwhile)
  quitting = true;
  e.preventDefault();
  savePlace();
  for (const w of BrowserWindow.getAllWindows()) w.hide();
  tray?.destroy();
  tray = null;
  void core.stop().finally(() => app.quit());
});
app.on('window-all-closed', () => {
  // stays in the tray
});

main().catch((e: unknown) => {
  debug(`failed: ${e instanceof Error ? e.stack : String(e)}`);
  quitting = true;
  void app
    .whenReady()
    .then(() => showDialog({ eyebrow: 'ERROR', title: words().cannotRun, detail: e instanceof Error ? e.message : String(e), buttons: [{ label: words().quit2, kind: 'primary' }], defaultId: 0, cancelId: 0 }, appIcon()))
    .finally(() => app.quit());
});
}
