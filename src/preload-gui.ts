/**
 * What the GUI page may ask the desktop (docs/DESIGN.md §10.2, §10.3): her body page to draw her in it, put her inside
 * or back on the desktop (she sinks out of one and rises into the other), and the window's own buttons. Everything else the GUI
 * does goes through the core's window.
 */
import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('nimbiDesktop', {
  language: String(ipcRenderer.sendSync('nimbi-gui:language') ?? ''),
  // her body page (with its token): the GUI draws her inside it while she is in ('' with no body)
  bodyPage: String(ipcRenderer.sendSync('nimbi-gui:body') ?? ''),
  // another core took the place of the running one (a switch, or started again to take edits)
  onMoved: (cb: (to: { url: string; token: string; bodyPage: string }) => void) =>
    ipcRenderer.on('nimbi-gui:moved', (_e, to: { url: string; token: string; bodyPage: string }) => cb(to)),
  // the running core is about to stop (a switch): the loading screen first, then it stops
  onLeaving: (cb: () => void) => ipcRenderer.on('nimbi-gui:leaving', () => cb()),
  // how far the core's start is (modules started of all), for the loading screen: now, and as it goes
  onProgress: (cb: (p: { done: number; total: number }) => void) => {
    ipcRenderer.on('nimbi-gui:progress', (_e, p: { done: number; total: number }) => cb(p));
    void ipcRenderer.invoke('nimbi-gui:progress?').then((p: { done: number; total: number } | null) => p && cb(p));
  },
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
  bodySize: () => ipcRenderer.invoke('nimbi-gui:body-size?'),
  setBodySize: (share: number) => ipcRenderer.send('nimbi-gui:body-size', share),
  // the characters in the nimbi home, and starting again with another one ('' when it goes ahead, else why not)
  characters: () => ipcRenderer.invoke('nimbi-gui:characters'),
  characterCards: () => ipcRenderer.invoke('nimbi-gui:character-cards'),
  startWith: (name: string) => ipcRenderer.invoke('nimbi-gui:start', name),
  pickAtStart: () => ipcRenderer.invoke('nimbi-gui:pick-at-start?'),
  setPickAtStart: (on: boolean) => ipcRenderer.send('nimbi-gui:pick-at-start', on),
  switchTo: (name: string) => ipcRenderer.invoke('nimbi-gui:switch', name),
  // making one: the languages and personas to choose from, then make it ('' when made, else why not); its folder opened
  newChoices: () => ipcRenderer.invoke('nimbi-gui:new-choices'),
  newCharacter: (o: { name: string; lang?: string; persona?: string; from?: string; withMemory?: boolean }) => ipcRenderer.invoke('nimbi-gui:new', o),
  openFolder: (name: string) => ipcRenderer.invoke('nimbi-gui:open-folder', name),
  // the running character started again (to take edits)
  reload: () => ipcRenderer.invoke('nimbi-gui:reload'),
  // a character's persona.json and .env, read and written ('' when written, else why not)
  readPersona: (name: string) => ipcRenderer.invoke('nimbi-gui:persona-read', name),
  writePersona: (name: string, text: string) => ipcRenderer.invoke('nimbi-gui:persona-write', name, text),
  modelsHave: () => ipcRenderer.invoke('nimbi-gui:models-have'),
  testLlm: (o: { url: string; key: string }) => ipcRenderer.invoke('nimbi-gui:llm-test', o),
  discordCheck: (token: string) => ipcRenderer.invoke('nimbi-gui:discord-check', token),
  discordInvite: (id: string) => ipcRenderer.invoke('nimbi-gui:discord-invite', id),
  readConfig: (name: string) => ipcRenderer.invoke('nimbi-gui:config-read', name),
  writeConfig: (name: string, local: Record<string, unknown>) => ipcRenderer.invoke('nimbi-gui:config-write', name, local),
  readEnv: (name: string) => ipcRenderer.invoke('nimbi-gui:env-read', name),
  writeEnv: (name: string, entries: { key: string; value: string }[]) => ipcRenderer.invoke('nimbi-gui:env-write', name, entries),
});
