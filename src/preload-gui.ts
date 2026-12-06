/**
 * What the GUI page may ask the desktop (docs/DESIGN.md §10.2, §10.3): put her avatar inside the GUI or back
 * on the desktop, and close the GUI. Everything else the GUI does goes through the core's window.
 */
import { contextBridge, ipcRenderer } from 'electron';

type Rect = { x: number; y: number; width: number; height: number };

contextBridge.exposeInMainWorld('nimbiDesktop', {
  language: String(ipcRenderer.sendSync('nimbi-gui:language') ?? ''),
  dock: (r: Rect) => ipcRenderer.send('nimbi-gui:dock', { x: +r.x, y: +r.y, width: +r.width, height: +r.height }),
  undock: () => ipcRenderer.send('nimbi-gui:undock'),
  onDocked: (cb: (inside: boolean) => void) => {
    ipcRenderer.on('nimbi-gui:docked', (_e, inside: boolean) => cb(!!inside));
    ipcRenderer.send('nimbi-gui:docked?');
  },
  close: () => ipcRenderer.send('nimbi-gui:close'),
});
