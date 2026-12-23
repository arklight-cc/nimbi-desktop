# nimbi-desktop

nimbi on the desktop: starts the core (`nimbi run` in its run folder) and shows her body floating
on the desktop, a transparent, frameless window that stays on top (drag to move; it starts at the bottom right, her legs below the screen's edge, as big as it was left). A tray
icon shows or hides her and quits (stopping the core).

The desktop knows no model format: the body is a **built body page** of any engine (`nimbi-vrm`,
or someone else's), shown as it is. An edition chooses which pages it ships.

Tokens are made fresh for each run and passed to the core in its environment (`NIMBI_LAUNCH_TOKENS`, see the
kernel's `docs/PROTOCOL.md`): nothing to put in `.env`. The body gets one that can only observe.

```
pnpm install
pnpm build
electron . --run <the core's run folder> --body <a built body page folder> [--settings <body.json>]
```

- `--settings` defaults to `body.json` in the run folder.
- It never starts a second core: if one is already listening at the settings' window address, it says so.
- `--attach <host:port> --token-from <.env file> <variable>`: her body only, for a core already running (the
  token is read from the file, never given on the command line). Write the address as host:port: Electron
  stops before starting when a `ws://` word is followed by other options.
- `--no-body`: the core only, in the tray.
- The core's output goes to `logs/core.log` in the app's data folder (the tray opens it).
- `NIMBI_DESKTOP_DEBUG=<file>` writes what happens at start, for finding why it stopped.

## Repositories it works with

- [nimbi-kernel](https://github.com/arklight-cc/nimbi-kernel): the core it starts. The [list of all nimbi repositories](https://github.com/arklight-cc/nimbi-kernel#repositories) is there.
- [nimbi-gui](https://github.com/arklight-cc/nimbi-gui): the settings window, given as a built page with `--gui`.
- A body page: [nimbi-vrm](https://github.com/arklight-cc/nimbi-vrm), or any other engine built on [nimbi-body](https://github.com/arklight-cc/nimbi-body).

They are not package dependencies: it is given their built folders when it starts.

## License

nimbi-desktop is free software: you can redistribute it and/or modify it under the terms of the GNU Affero General
Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option)
any later version. It is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the
implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See [LICENSE](LICENSE).

If you run a changed version for others to use over a network (a bot, a service), you must offer them its source
(the license's section 13).
