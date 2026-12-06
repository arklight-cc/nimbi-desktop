/**
 * What the GUI page may ask the desktop (docs/DESIGN.md §10.2, §10.3): where her place in it is, put her inside
 * or back on the desktop (she is also dragged in and out), and the window's own buttons. Everything else the GUI
 * does goes through the core's window.
 */
import { contextBridge, ipcRenderer } from 'electron';

type Rect = { x: number; y: number; width: number; height: number };

contextBridge.exposeInMainWorld('nimbiDesktop', {
  language: String(ipcRenderer.sendSync('nimbi-gui:language') ?? ''),
  stage: (r: Rect) => ipcRenderer.send('nimbi-gui:stage', { x: +r.x, y: +r.y, width: +r.width, height: +r.height }),
  dock: () => ipcRenderer.send('nimbi-gui:dock'),
  undock: () => ipcRenderer.send('nimbi-gui:undock'),
  onDocked: (cb: (inside: boolean) => void) => {
    ipcRenderer.on('nimbi-gui:docked', (_e, inside: boolean) => cb(!!inside));
    ipcRenderer.send('nimbi-gui:docked?');
  },
  /** She is being dragged over the GUI (it would take her if dropped). */
  onOver: (cb: (over: boolean) => void) => ipcRenderer.on('nimbi-gui:over', (_e, over: boolean) => cb(!!over)),
  onMaximized: (cb: (max: boolean) => void) => ipcRenderer.on('nimbi-gui:maximized', (_e, max: boolean) => cb(!!max)),
  minimize: () => ipcRenderer.send('nimbi-gui:minimize'),
  maximize: () => ipcRenderer.send('nimbi-gui:maximize'),
  close: () => ipcRenderer.send('nimbi-gui:close'),
});
