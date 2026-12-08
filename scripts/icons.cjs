// Draws the app icon from assets/icon.svg with Electron's own renderer, so nothing more is installed: icon.ico, the
// whole design at every size (the windows and the taskbar: the owner's choice), and tray.ico for the notification
// area's 16 to 32 px, from icon-small.svg (the face alone), when the character has no icon of its own. Run: npx --no-install electron scripts/icons.cjs
const { app, BrowserWindow } = require('electron');
const { writeFileSync, readFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.disableHardwareAcceleration();

const assets = join(__dirname, '..', 'assets');
const SMALL = [16, 20, 24, 32];
const LARGE = [48, 64, 128, 256, 512];
const ICO = [16, 20, 24, 32, 48, 64, 128, 256];

let win = null;
async function draw(svgFile, size) {
  const svg = readFileSync(join(assets, svgFile), 'utf8');
  const html = `<!doctype html><html><body style="margin:0;background:transparent"><img style="display:block;width:${size}px;height:${size}px" src="data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}"></body></html>`;
  const page = join(tmpdir(), `nimbi-icon-${process.pid}.html`);
  writeFileSync(page, html);
  win ??= new BrowserWindow({ width: 512, height: 512, show: false, frame: false, transparent: true, useContentSize: true, webPreferences: { offscreen: true } });
  win.setContentSize(size, size);
  await win.loadFile(page);
  await new Promise((r) => setTimeout(r, 200));
  const img = await win.webContents.capturePage({ x: 0, y: 0, width: size, height: size });
  rmSync(page, { force: true });
  return img.resize({ width: size, height: size, quality: 'best' }).toPNG();
}

/** An .ico holding PNG images (Windows Vista and later read PNG inside .ico). */
function ico(images) {
  const head = Buffer.alloc(6);
  head.writeUInt16LE(0, 0);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(images.length, 4);
  const dir = Buffer.alloc(16 * images.length);
  let offset = 6 + dir.length;
  images.forEach(({ size, png }, i) => {
    const o = i * 16;
    dir.writeUInt8(size >= 256 ? 0 : size, o);
    dir.writeUInt8(size >= 256 ? 0 : size, o + 1);
    dir.writeUInt8(0, o + 2);
    dir.writeUInt8(0, o + 3);
    dir.writeUInt16LE(1, o + 4);
    dir.writeUInt16LE(32, o + 6);
    dir.writeUInt32LE(png.length, o + 8);
    dir.writeUInt32LE(offset, o + 12);
    offset += png.length;
  });
  return Buffer.concat([head, dir, ...images.map((x) => x.png)]);
}

app.whenReady().then(async () => {
  const drawn = new Map();
  for (const size of [...SMALL, ...LARGE]) {
    const png = await draw(SMALL.includes(size) ? 'icon-small.svg' : 'icon.svg', size);
    drawn.set(size, png);
    writeFileSync(join(assets, `icon-${size}.png`), png);
  }
  const whole = [];
  for (const size of ICO) whole.push({ size, png: SMALL.includes(size) ? await draw('icon.svg', size) : drawn.get(size) });
  writeFileSync(join(assets, 'icon.ico'), ico(whole));
  writeFileSync(join(assets, 'tray.ico'), ico(SMALL.map((size) => ({ size, png: drawn.get(size) }))));
  console.log(`drew ${drawn.size} PNGs and icon.ico into assets/`);
  win?.destroy();
  app.quit();
});
