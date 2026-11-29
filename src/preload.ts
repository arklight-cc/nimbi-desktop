/**
 * What the body page may ask the desktop (nimbi-body's StageHost), and nothing else: where she stands, keep
 * where she stands, let clicks through or not, and hear when the tray resizes her.
 */
import { contextBridge, ipcRenderer } from 'electron';

type Placement = { x: number; y: number; height: number };

contextBridge.exposeInMainWorld('nimbiDesktop', {
  placement: (): Promise<Placement | null> => ipcRenderer.invoke('nimbi:placement'),
  savePlacement: (p: Placement) => ipcRenderer.send('nimbi:save-placement', { x: p.x, y: p.y, height: p.height }),
  setInteractive: (on: boolean) => ipcRenderer.send('nimbi:interactive', !!on),
  onPlacement: (f: (p: Placement) => void) => void ipcRenderer.on('nimbi:placement', (_e, p: Placement) => f(p)),
});
