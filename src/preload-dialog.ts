/**
 * The desktop's own dialog page (assets/dialog.html): what to show, and which button was pressed. Nothing else.
 */
import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('nimbiDialog', {
  what: ipcRenderer.sendSync('nimbi-dialog:what') as unknown,
  /** How tall the card is, so the window fits it. */
  size: (h: number) => ipcRenderer.send('nimbi-dialog:size', h),
  pick: (i: number) => ipcRenderer.send('nimbi-dialog:pick', i),
});
