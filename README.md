# CLC Book

A private, self-hosted platform for writing a church history. Design and build plans are in `docs/superpowers`.

## Working on the screens

In `web`, with Node 22.22 or later:

- `npm ci`, then `npm test`, `npm run lint`, `npm run format:check`, and `npm run typecheck`.
- `npm run build` writes the site to `web/dist`.
- `API_ORIGIN=http://127.0.0.1:<port> npm run dev` shows the app and passes `/api` to a running server, whose `PUBLIC_ORIGIN` must be the address that Vite prints.
- `E2E_PYTHON=<python with the server's packages> npm run e2e` runs the browser tests on the built site. It needs Docker, for a throwaway MySQL. Run `npx playwright install chromium` first, or point `CHROMIUM_PATH` at a Chromium. With `SHOTS_DIR=<folder>` it also saves a picture of every screen.

## The containers

`.env.example` lists the settings that `compose.yaml` needs; the folders it names must exist before the first start. If a migration fails, `docker compose logs migrate` says why in one line, and `docker compose run --rm -e CLCBOOK_DEBUG=1 migrate` shows the whole error. `sh ops/test/stack.sh` builds the stack, starts it from empty folders in its own throwaway project, and checks it from outside. It needs Docker with Compose, curl, and openssl, and takes a few minutes. `sh ops/test/restore.sh` does the same for backups: it loses a book in many ways and gets it back.

## Backups

The `backup` service saves everything each night; `ops/backup/backup.sh` says what is kept where. `docker compose run --rm backup backup-now` makes a backup at once. **To get the book back, follow [docs/restore.md](docs/restore.md).**
