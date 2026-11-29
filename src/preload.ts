/**
 * What the body page may ask the desktop, and nothing else: take the mouse or let clicks through (the pointer
 * is on her or not), and move her window while she is dragged.
 */
import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('nimbiDesktop', {
  setInteractive: (on: boolean) => ipcRenderer.send('nimbi:interactive', !!on),
});

// dragging her: the desktop follows the pointer from mouse down to mouse up (the page goes on getting mouse moves)
window.addEventListener('mousedown', (e) => {
  if (e.button === 0) ipcRenderer.send('nimbi:drag', true);
});
window.addEventListener('mouseup', () => ipcRenderer.send('nimbi:drag', false));
