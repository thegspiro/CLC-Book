# CLC Book

A private, self-hosted platform for writing a church history. Design and build plans are in `docs/superpowers`.

## Setting it up

**[docs/install.md](docs/install.md) is the guide,** for Unraid, any other Linux machine, and a virtual machine at AWS. It also covers updating and going back to an earlier version. In short, with Docker and Compose on the machine:

1. `cp .env.example .env`, and fill in every line. Nothing has a default.
2. Make the three folders named in it. They are never made for you.
3. `docker compose up -d --build --wait`
4. Point your Cloudflare tunnel at `WEB_PORT`. Do not open that port to the internet.
5. `docker compose exec api clcbook setup-link --name "Your Name"`, and open the link it prints.

If a start fails, `docker compose logs migrate` says why in one line. `docker compose run --rm -e CLCBOOK_DEBUG=1 migrate` shows the whole error, which can quote the database, so do not post it in public.

The `worker` service makes the PDFs, the Word files, the zip files with everything, and the smaller copies of the photos. It runs the same image as `api`, and need not be stopped for a restore. They are in the folder `exports` of `DATA_PATH`, beside a small text file that stays when they are deleted, so that a backup does not take the empty folder for a drive that is not mounted. Backups leave the zip files out, as everything in them is in the backup already. After a restore, one can be listed whose file is gone, and then says so.

Photos, scans and recordings arrive in pieces through `server/clcbook/uploads`, which any part of the server can use, and stand in the folder `kept`. The folder `made` is for what can be made again from them, and backups leave it out.

The `backup` service saves everything each night; `ops/backup/backup.sh` says what is kept where. **To get the book back, follow [docs/restore.md](docs/restore.md).**

## Development

You need Docker with Compose, [uv](https://docs.astral.sh/uv/) 0.11.32, Node 22.22 or later, curl, openssl and shellcheck. Each block starts from the repository's root. `.github/workflows/ci.yml` runs the same.

The server, with a throwaway MySQL in Docker for the integration tests:

```sh
cd server
uv sync --locked --extra dev
uv run --no-sync ruff check
uv run --no-sync ruff format --check
uv run --no-sync mypy
uv run --no-sync pytest tests/unit
uv run --no-sync pytest tests/integration
```

The footnotes and the bibliography, which the server's tests and the screens both need installed. `citations/README.md` says more:

```sh
cd citations
npm ci
npm run lint
npm run format:check
npm run typecheck
npm test
```

The screens:

```sh
cd web
npm ci
npm run lint
npm run format:check
npm run typecheck
npm test
npm run build
```

The browser tests, on the site that was just built and the server's packages from above. With `SHOTS_DIR=<folder>` they also save a picture of every screen. `CHROMIUM_PATH` names a Chromium of your own, in place of the second line.

```sh
cd web
npx playwright install chromium
E2E_PYTHON="$(cd ../server && pwd)/.venv/bin/python" npm run e2e
```

`npm run e2e:webkit` runs those about writing and saving in WebKit, the engine of Safari, as a computer, an iPad, and an iPhone (`npx playwright install webkit` first). With `E2E_ENGINE=chromium` it has the same screens and touch in Chromium. `web/e2e/screen.ts` says which tests are left out there, and why.

The containers. Each builds the stack, starts it from empty folders in its own throwaway project, and checks it from outside. `stack.sh` takes a few minutes. `restore.sh` loses a book in many ways and gets it back, which takes about fifteen. `book.sh` writes a book in a real browser, loses it, restores it, and looks for every word, in about two. It needs `npm ci` in `web` and a Chromium, as the browser tests do; its story is `web/e2e/book.spec.ts`.

```sh
shellcheck -x ops/*.sh ops/test/*.sh ops/backup/*.sh
sh ops/test/stack.sh
sh ops/test/book.sh
sh ops/test/restore.sh
```

The trial of the typesetting, in a Python environment of its own:

```sh
uv venv --python 3.14 typeset/trial/.venv
uv pip install --python typeset/trial/.venv -r typeset/trial/requirements.txt
typeset/trial/.venv/bin/python -m pytest typeset/trial -W error
```

To see the app while you change it, run `API_ORIGIN=http://127.0.0.1:<port> npm run dev` in `web`. It passes `/api` to a running server, whose `PUBLIC_ORIGIN` must be the address that Vite prints.
