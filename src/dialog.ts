/**
 * The desktop's own dialog (the owner's UI kit, 2026-12-09): errors and questions in the kit's dialog card, never
 * Windows' message box. Its own small window (frameless, transparent, in the middle of the screen, on top), so it
 * shows with no GUI open. Resolves with the button pressed; Esc, the x and closing the window are cancelId.
 */
import { join } from 'node:path';
import { BrowserWindow, ipcMain, nativeTheme, type NativeImage } from 'electron';

export type DialogButton = { label: string; kind?: 'primary' | 'ghost' | 'danger' };
export type DialogWhat = {
  eyebrow?: string;
  title: string;
  text?: string;
  /** Lines shown as they are (an error's last words), in a box of their own. */
  detail?: string;
  buttons: DialogButton[];
  /** Enter. */
  defaultId?: number;
  /** Esc and the x. */
  cancelId?: number;
};

export function showDialog(what: DialogWhat, icon?: NativeImage): Promise<number> {
  const cancel = what.cancelId ?? what.buttons.length - 1;
  const win = new BrowserWindow({
    width: 480,
    height: 260,
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    maximizable: false,
    minimizable: false,
    alwaysOnTop: true,
    skipTaskbar: false,
    backgroundColor: '#00000000',
    title: 'nimbi',
    ...(icon ? { icon } : {}),
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, preload: join(__dirname, 'preload-dialog.cjs') },
  });
  const id = win.webContents.id;
  const mine = (e: Electron.IpcMainEvent) => e.sender.id === id;
  const onWhat = (e: Electron.IpcMainEvent) => {
    if (mine(e)) e.returnValue = { ...what, cancelId: cancel, dark: nativeTheme.shouldUseDarkColors };
  };
  const onSize = (e: Electron.IpcMainEvent, h: unknown) => {
    if (!mine(e) || typeof h !== 'number' || win.isDestroyed()) return;
    // the card and its shadow's room around it
    win.setContentSize(480, Math.min(720, Math.ceil(h) + 48));
    win.center();
    if (!win.isVisible()) win.show();
  };
  return new Promise((done) => {
    let picked = cancel;
    const onPick = (e: Electron.IpcMainEvent, i: unknown) => {
      if (!mine(e)) return;
      if (typeof i === 'number' && i >= 0 && i < what.buttons.length) picked = i;
      if (!win.isDestroyed()) win.close();
    };
    ipcMain.on('nimbi-dialog:what', onWhat);
    ipcMain.on('nimbi-dialog:size', onSize);
    ipcMain.on('nimbi-dialog:pick', onPick);
    win.on('closed', () => {
      ipcMain.off('nimbi-dialog:what', onWhat);
      ipcMain.off('nimbi-dialog:size', onSize);
      ipcMain.off('nimbi-dialog:pick', onPick);
      done(picked);
    });
    void win.loadFile(join(__dirname, '..', 'assets', 'dialog.html'));
  });
}
