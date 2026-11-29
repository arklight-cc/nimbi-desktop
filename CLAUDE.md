# Working in this repository

- This is nimbi's desktop: it starts the core and shows her body (and later the GUI). The project-wide handoff
  and design live in the kernel repository: read `../nimbi-kernel/docs/HANDOFF.md` first, then
  `../nimbi-kernel/docs/DESIGN.md`.
- When a commit changes the state of the project, update that HANDOFF in the same change.
- The desktop knows no model format: a body is a built page (any engine's) it shows in a window. It depends on
  no engine's code; an edition chooses which built pages it ships.
- Tokens are made for each run and passed in the environment; never written, logged or put on a command line.
- Never commit or display secrets or the owner's private information. Never use `--no-verify`.
- English for code, comments and docs.
