/**
 * What the GUI page may ask the desktop (docs/DESIGN.md §10.2, §10.3): where her place in it is, put her inside
 * or back on the desktop (she sinks out of one and rises into the other), and the window's own buttons. Everything else the GUI
 * does goes through the core's window.
 */
import { contextBridge, ipcRenderer } from 'electron';

type Rect = { x: number; y: number; width: number; height: number };

contextBridge.exposeInMainWorld('nimbiDesktop', {
  language: String(ipcRenderer.sendSync('nimbi-gui:language') ?? ''),
  // her window's place, and the frame she shows inside (she may be larger than it, cut at its edges)
  stage: (r: Rect, view?: Rect) =>
    ipcRenderer.send('nimbi-gui:stage', { x: +r.x, y: +r.y, width: +r.width, height: +r.height }, view ? { x: +view.x, y: +view.y, width: +view.width, height: +view.height } : null),
  dock: () => ipcRenderer.send('nimbi-gui:dock'),
  undock: () => ipcRenderer.send('nimbi-gui:undock'),
  onDocked: (cb: (inside: boolean) => void) => {
    ipcRenderer.on('nimbi-gui:docked', (_e, inside: boolean) => cb(!!inside));
    ipcRenderer.send('nimbi-gui:docked?');
  },
  onMaximized: (cb: (max: boolean) => void) => ipcRenderer.on('nimbi-gui:maximized', (_e, max: boolean) => cb(!!max)),
  minimize: () => ipcRenderer.send('nimbi-gui:minimize'),
  maximize: () => ipcRenderer.send('nimbi-gui:maximize'),
  close: () => ipcRenderer.send('nimbi-gui:close'),
});
