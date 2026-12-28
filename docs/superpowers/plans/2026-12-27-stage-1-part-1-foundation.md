# Stage 1, Part 1: Foundation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Prove that Typst can typeset this book, then put a private, backed-up website on Gabriel's server that only Gabriel can sign in to.

**Architecture:** A React app is served by nginx, which also passes `/api` to a FastAPI server that alone talks to MySQL. A one-shot container applies migrations before the server starts, and a separate container makes the nightly backup. The Typst trial is independent of all of this and runs first.

**Tech Stack:** Python 3.14, FastAPI, SQLAlchemy, Alembic, PyMySQL, py_webauthn; TypeScript, React, Vite, SimpleWebAuthn; MySQL 9.7 LTS; Typst; Docker Compose; pytest, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-27-clc-book-platform-design.md`. Roadmap: `docs/superpowers/plans/2026-12-27-stage-1-roadmap.md`.

## Global Constraints

- Python packages, pinned exactly: fastapi 0.169.1, uvicorn 0.58.0, sqlalchemy 2.1.10, alembic 1.20.1, pymysql 1.2.4 (with `cryptography` 51.0.1, which MySQL's default sign-in needs), pydantic-settings 2.16.4, webauthn 3.1.0, typst 0.15.2. Tests: pytest 9.2.0, httpx 0.29.0, pillow 13.0.0, cbor2 6.3.0, testcontainers 4.16.0, pypdf 7.4.2. Checks: ruff 0.17.8, mypy 2.5.0 (strict).
- npm packages, pinned exactly: react and react-dom 19.3.1, react-router 8.5.5, vite 8.4.6, @vitejs/plugin-react 6.4.0, @simplewebauthn/browser 14.2.0, vitest 5.1.2, @testing-library/react 16.3.3, @playwright/test 1.66.1, eslint 10.17.0, typescript-eslint 8.77.0, prettier 3.10.3, jsdom 31.3.0, @axe-core/playwright 4.14.1. Fonts: @fontsource-variable/literata 6.0.1, @fontsource-variable/atkinson-hyperlegible-next 6.0.0. **TypeScript is 6.0.3, not 7**, because typescript-eslint 8.77.0 accepts only versions below 6.1.
- Base images: `python:3.14-slim`, `node:26-slim` (build only), `mysql:9.7`, `nginxinc/nginx-unprivileged` (pin the current stable tag when the file is written).
- No other front-end framework or component library.
- No default for any port, password, path, address, or time zone. A missing setting stops startup with a message naming it. Secrets come only from environment variables and are never logged.
- The database has no published port. The web container's port is the only one published.
- Shell scripts are POSIX `sh`, start with `set -eu`, and pass `shellcheck`.
- No Unraid-only paths in code or Compose files. Unraid specifics live in the install guide.
- Times are stored in UTC. Tables are InnoDB, `utf8mb4`.
- Interface font: Atkinson Hyperlegible Next. Manuscript font: Literata. Both are served by the site, never by an outside host.
- Every screen works at 390, 820, and 1280 pixels wide. Touch targets are at least 44 pixels on phone and tablet. No decorative animation. Nothing is shown by color alone. One main button per screen.
- Color schemes, exact values from the approved mockups:

| Token | light | dark | contrast |
| --- | --- | --- | --- |
| bg | #F4F4F2 | #202226 | #FFFFFF |
| page | #FFFFFF | #17181B | #FFFFFF |
| ink | #1C1D21 | #E8E8EA | #000000 |
| mut (quiet text) | #5A5C63 | #A9ABB3 | #000000 |
| line | #D9D9D5 | #3A3D44 | #000000 |
| ctl (control outline) | #85868C | #7F828B | #000000 |
| pri (main button) | #27407A | #B3C6F5 | #00209F |
| on (text on pri) | #FFFFFF | #14203F | #FFFFFF |
| sel (selected) | #E4E9F5 | #2C3654 | #FFE94D |
| acc (needs you) | #A8410A | #F2A566 | #8F1A00 |
| aon (text on acc) | #FFFFFF | #2B1503 | #FFFFFF |
| bw (outline width) | 1px | 1px | 2px |

## Review Focus

1. **Setup is interrupted** after the passkey is made but before the recovery code is saved. Next sign-in must ask again for a recovery code, not leave Gabriel without one. (Tasks 4 and 6)
2. **The site is opened at another address**, such as the server's local IP. Passkeys cannot work there, so the page must say which address to use instead of showing a browser error. (Task 6)
3. **A backup dies halfway**, for example because the disk is full. Older backups must survive, the partial file must never look like a backup, and the warning must appear. (Task 8)
4. **An older backup is restored under a newer version of the platform.** The restore must bring the old data up to the current structure before the server starts. (Task 8)
5. **The server reboots and MySQL starts slowly.** The other containers must wait and recover with no one touching them. (Task 7)

## File structure

```
typeset/                 Typst templates, fonts, and the trial
  trial/                 trial chapter, its index, its tests
server/
  pyproject.toml  alembic.ini
  migrations/versions/   one file per database change
  clcbook/
    config.py            settings from environment variables
    app.py               create_app(), headers, origin check
    db.py                engine and session
    models.py            tables
    cli.py               server commands
    auth/                tokens.py, passkeys.py, sessions.py, routes.py, guard.py
    backups.py           reads backup status
    audit.py             log of sign-ins and important actions
  tests/                 unit/ and integration/ (real MySQL)
web/
  src/api.ts             the only place that calls the server
  src/viewing/           scheme tokens, storage, provider
  src/screens/           Setup, SignIn, Settings, Home, WrongAddress
  src/ui/                shared buttons, fields, layout
  e2e/                   Playwright
ops/
  backup/                Dockerfile, backup.sh, run-nightly.sh, restore.sh
  nginx/                 site configuration
  test/                  stack.sh, restore.sh
compose.yaml  .env.example  .github/workflows/ci.yml
docs/install.md  docs/restore.md  docs/decisions/0001-typesetting.md
```

---

### Task 1: Typst trial chapter

**Files:**
- Create: `typeset/trial/book.typ`, `typeset/trial/index.typ`, `typeset/trial/build.py`, `typeset/fonts/` (Literata and its license), `docs/decisions/0001-typesetting.md`
- Test: `typeset/trial/test_trial.py`

**Interfaces:**
- Produces: `build(layout: Literal["draft", "print"], out: Path) -> None` in `build.py`. In `index.typ`: `#idx(name, sub: none, italic: false)`, `#idx-start(id, name, sub: none)`, `#idx-end(id)`, `#idx-see(name, target)`, `#print-index()`. Nothing in Tasks 2 to 9 uses these. Part 3 and stage 2 do.

The index is written here instead of using the `in-dexter` package, whose page does not document note locators such as 45n3, italic page numbers, or "see" entries. All names, text, and photos in the trial are invented, and the text says so on its first page.

The trial has two chapters. It includes a footnote of at least 400 words that must break across pages, three photos with captions (one running off the page edge), and the index cases tested below.

- [ ] **Step 1: Write the failing tests.** Each reads the finished PDF with pypdf, so page numbers are checked against the pages where the words really are.

```python
def test_print_pages_are_6_by_9_with_bleed(print_pdf):
    page = print_pdf.pages[0]
    assert (page.trimbox.width, page.trimbox.height) == (432, 648)
    assert (page.bleedbox.width, page.bleedbox.height) == (450, 666)  # 0.125 in each side

def test_draft_is_letter_with_line_numbers_and_date(draft_pdf):
    assert (draft_pdf.pages[0].mediabox.width, draft_pdf.pages[0].mediabox.height) == (612, 792)
    assert all("Draft of 2026-12-27" in p.extract_text() for p in draft_pdf.pages)
    assert line_numbers(draft_pdf.pages[2])[:3] == [1, 2, 3]

def test_long_footnote_continues_and_loses_nothing(print_pdf):
    first, last = page_of(print_pdf, "LONGNOTESTART"), page_of(print_pdf, "LONGNOTEEND")
    assert last == first + 1

def test_footnotes_restart_in_each_chapter(print_pdf):
    assert note_numbers(print_pdf, chapter=1) == [1, 2, 3, 4]
    assert note_numbers(print_pdf, chapter=2) == [1, 2, 3]

def test_index_locators_match_the_pages(print_pdf):
    entry = index_entries(print_pdf)
    assert entry["Hall, Edith"] == [printed_page(print_pdf, "EDITHMARK")]
    start, end = printed_page(print_pdf, "RANGESTART"), printed_page(print_pdf, "RANGEEND")
    assert entry["missions, early years"] == [f"{start}–{end}"]
    assert entry["Pruitt, Amos"] == [f"{printed_page(print_pdf, 'NOTEMARK')}n3"]
    assert entry["Pruitt, A."] == ["see Pruitt, Amos"]

def test_same_entry_twice_on_a_page_prints_once(print_pdf):
    assert len(index_entries(print_pdf)["piano"]) == 1

def test_photo_page_is_italic_in_the_index(print_pdf):
    assert index_font(print_pdf, "Hall, Edith, photo").endswith("Italic")

def test_chapters_open_on_right_hand_pages(print_pdf):
    assert all(printed_page(print_pdf, m) % 2 == 1 for m in ("CHAPTERONE", "CHAPTERTWO"))
```

- [ ] **Step 2:** Run `pytest typeset/trial -v`. Expected: FAIL, `build` not found.
- [ ] **Step 3:** Write the templates and `build`. Use Typst's own `page(bleed:)`, `par.line(numbering:)`, and `footnote`. Gather index marks with `metadata` and `query`, then group by name and subheading, merge repeats, and sort ignoring case. The draft shows each photo as a labeled box with its caption.
- [ ] **Step 4:** Run `pytest typeset/trial -v`. Expected: PASS, and the build prints no "layout did not converge" warning.
- [ ] **Step 5:** Turn every page into an image and look at each one. Record in `docs/decisions/0001-typesetting.md` what passed, what needed a workaround, the build time, and the decision.
- [ ] **Step 6:** Commit: `add Typst trial chapter and typesetting decision`.
- [ ] **Step 7: Gate.** Send Gabriel both PDFs. If a test cannot pass in Typst, stop and rebuild this task in LaTeX before part 3 is planned. Tasks 2 to 9 do not depend on the result and may continue.

### Task 2: Server skeleton and checks

**Files:**
- Create: `server/pyproject.toml`, `server/clcbook/config.py`, `server/clcbook/app.py`, `.github/workflows/ci.yml`, `.gitignore`, `.editorconfig`
- Test: `server/tests/unit/test_config.py`, `server/tests/unit/test_app.py`

**Interfaces:**
- Produces: `class Settings(BaseSettings)` with `public_origin: str`, `db_host: str`, `db_port: int`, `db_name: str`, `db_user: str`, `db_password: SecretStr`, `data_dir: Path`, `backup_dir: Path`, and property `rp_id: str`. `create_app(settings: Settings) -> FastAPI`.

- [ ] **Step 1: Write the failing tests.**

```python
def test_missing_setting_is_named(monkeypatch):
    monkeypatch.delenv("DB_PASSWORD", raising=False)
    with pytest.raises(ValidationError, match="db_password"):
        Settings()

def test_rp_id_is_the_host_name():
    assert make_settings(public_origin="https://book.example.org").rp_id == "book.example.org"

@pytest.mark.parametrize("bad", ["book.example.org", "http://book.example.org", "https://book.example.org/x"])
def test_origin_must_be_https_with_no_path(bad):
    with pytest.raises(ValidationError):
        make_settings(public_origin=bad)

def test_password_is_not_in_repr():
    assert "hunter2" not in repr(make_settings(db_password="hunter2"))

def test_writes_from_another_site_are_refused(client):
    assert client.post("/api/auth/sign-out", headers={"Origin": "https://evil.example"}).status_code == 403
    assert client.post("/api/auth/sign-out").status_code == 403  # no Origin at all

def test_security_headers(client):
    h = client.get("/api/health").headers
    assert h["x-content-type-options"] == "nosniff"
    assert h["cache-control"] == "no-store"
    assert h["referrer-policy"] == "same-origin"
    assert h["x-robots-tag"] == "noindex, nofollow"
```

- [ ] **Step 2:** Run `pytest server/tests/unit -v`. Expected: FAIL, no module `clcbook`.
- [ ] **Step 3:** Implement `Settings` and `create_app`. `http://localhost` with any port is the one exception to the HTTPS rule, for development. `GET /api/health` returns `{"status": "ok"}`. Any request other than GET or HEAD needs an `Origin` equal to `public_origin`. JSON bodies over 1 MB get a 413.
- [ ] **Step 4:** Run the tests, `ruff check`, `ruff format --check`, and `mypy`. Expected: all pass.
- [ ] **Step 5:** Write the CI workflow. It runs the server checks and `typeset/trial` on every pull request. Tasks 3, 6, 7, and 8 add their own jobs. Commit: `add server skeleton and checks`.

### Task 3: Database and first migration

**Files:**
- Create: `server/clcbook/db.py`, `server/clcbook/models.py`, `server/clcbook/audit.py`, `server/alembic.ini`, `server/migrations/env.py`, `server/migrations/versions/0001_accounts.py`
- Test: `server/tests/integration/conftest.py`, `server/tests/integration/test_migrations.py`, `server/tests/integration/test_audit.py`

**Interfaces:**
- Consumes: `Settings`.
- Produces: `make_engine(settings: Settings) -> Engine`; `get_db() -> Iterator[Session]` (FastAPI dependency, one transaction per request); `record(db: Session, action: str, user_id: int | None, ip: str | None, detail: dict[str, str] | None = None) -> None`; models `User`, `Passkey`, `Challenge`, `LoginSession`, `RecoveryCode`, `SetupLink`, `AuditEntry`.

Guests are not in `users`: the design gives them shared passwords, which stage 4 adds as their own table.

| Table | Columns |
| --- | --- |
| users | id bigint key; handle binary(64) unique; display_name varchar(120); role enum admin, contributor, reviewer; created_at; disabled_at null |
| passkeys | id bigint key; user_id; credential_id varbinary(1023) unique; public_key blob; sign_count bigint unsigned; label varchar(80); transports json; created_at; last_used_at null |
| challenges | id binary(32) key; user_id null; purpose enum register, sign_in; challenge binary(32); expires_at |
| login_sessions | token_hash binary(32) key; user_id; created_at; last_seen_at; expires_at; user_agent varchar(255) |
| recovery_codes | user_id key; code_hash binary(32) unique; created_at; confirmed_at null |
| setup_links | token_hash binary(32) key; user_id; created_at; expires_at; used_at null |
| audit_log | id bigint key; at; user_id null; action varchar(64); ip varchar(45) null; detail json null |

- [ ] **Step 1: Write the failing tests** against a real `mysql:9.7` started by testcontainers.

```python
def test_upgrade_downgrade_upgrade(alembic, engine):
    alembic.upgrade("head"); assert "users" in tables(engine)
    alembic.downgrade("base"); assert tables(engine) <= {"alembic_version"}
    alembic.upgrade("head"); assert "users" in tables(engine)

def test_upgrade_finishes_after_stopping_halfway(alembic, engine):
    create_only_users_table(engine)           # MySQL cannot undo a half-applied change
    alembic.upgrade("head")
    assert EXPECTED_TABLES <= tables(engine)

def test_models_match_the_migration(alembic, engine):
    alembic.upgrade("head"); assert schema_differences(engine) == []

def test_downgrade_refuses_to_discard_accounts(alembic, engine_with_one_user):
    with pytest.raises(RuntimeError, match="ALLOW_DATA_LOSS"):
        alembic.downgrade("base")

def test_audit_entry_keeps_action_and_user(db, admin):
    record(db, "sign_in", admin.id, "203.0.113.9")
    assert last_entry(db).action == "sign_in" and last_entry(db).user_id == admin.id
```

- [ ] **Step 2:** Run `pytest server/tests/integration -v`. Expected: FAIL.
- [ ] **Step 3:** Implement the models, migration, and `record`. The migration checks for each table before creating it. The downgrade raises if `users` has rows, unless `ALLOW_DATA_LOSS=yes`.
- [ ] **Step 4:** Run the tests. Expected: PASS. Add the integration job to CI.
- [ ] **Step 5:** Commit: `add accounts tables and migration`.

### Task 4: Passkeys, sessions, and recovery

**Files:**
- Create: `server/clcbook/auth/tokens.py`, `server/clcbook/auth/passkeys.py`, `server/clcbook/auth/sessions.py`, `server/clcbook/cli.py`
- Test: `server/tests/soft_passkey.py`, `server/tests/integration/test_passkeys.py`, `server/tests/integration/test_sessions.py`, `server/tests/integration/test_cli.py`

**Interfaces:**
- Consumes: Task 3 models, `get_db`, `record`.
- Produces:
  - `new_token() -> tuple[str, bytes]` (URL-safe text from 32 random bytes, and its SHA-256); `hash_token(text: str) -> bytes`
  - `create_setup_link(db, user: User, now: datetime) -> str` (the token); `use_setup_link(db, token: str, now: datetime) -> User`
  - `begin_registration(db, user, settings, now) -> Ceremony`; `finish_registration(db, user, challenge_id: str, credential: dict, label: str, settings, now, *, setup_token=None, session_token=None, commit=True) -> Passkey`
  - `begin_sign_in(db, settings, now) -> Ceremony`; `finish_sign_in(db, challenge_id: str, credential: dict, settings, now, *, commit=True) -> User`
  - `Ceremony(challenge_id: str, options: dict)`; `AuthError(code: str)`
  - `start_session(db, user, user_agent: str, now) -> str`; `find_session(db, token: str, now, *, on_renewed=None) -> User | None`; `end_session(db, token: str) -> None`
  - `sweep_sessions(db, now) -> None`; `add_session(db, user, user_agent: str, now) -> str`; `replace_session(db, user, old_token: str | None, user_agent: str, now) -> tuple[str, int | None]` (the token, and the id of another user whose session it ended); `log_session_ended(db, user_id, ip) -> None`
  - `issue_recovery_code(db, user, now, *, session_token=None) -> str`; `confirm_recovery_code(db, user, code: str, now, *, session_token=None) -> None`; `use_recovery_code(db, code: str, now, *, commit=True) -> User`; `needs_recovery_code(db, user) -> bool` (true unless a confirmed code exists)
  - `delete_passkey(db, user, passkey_id: int, session_token: str, now) -> None`
  - Command: `clcbook setup-link --name "Display Name"`

Transactions: a setup link, recovery code or sign-in counter is used in the same transaction that saves the new session; only the challenge is consumed first. Lock order: the user's row, then anything else of theirs. A signed-in change rechecks, under that lock, that the session asking still exists (401 `not_signed_in`). `setup-link` and the migrations hold one named database lock (`clcbook.locks`).

Rules: challenges last 5 minutes and work once. Setup links last 1 hour and work once. Sessions last 30 days from last use. Only hashes of tokens and codes are stored. A recovery code is 26 characters of Crockford base32 (130 random bits) shown in groups, and is read ignoring case, spaces, and hyphens. That is too long to guess, so there is no lockout that a stranger could trigger. Passkeys require user verification and a discoverable credential, so no user name is typed.

`setup-link` creates the admin on first use. If an admin exists it makes a link for that same account, which is the last-resort way back in. It prints `{PUBLIC_ORIGIN}/setup#{token}`. The part after `#` never reaches a server log.

- [ ] **Step 1:** Write `SoftPasskey(rp_id: str, origin: str)` with `create(options: dict) -> dict` and `get(options: dict) -> dict`. It signs with a real P-256 key, so the tests exercise the real checks.
- [ ] **Step 2: Write the failing tests.**

```python
def test_register_then_sign_in(db, admin, settings, soft_passkey):
    c = begin_registration(db, admin, settings, NOW)
    finish_registration(db, admin, c.challenge_id, soft_passkey.create(c.options), "Laptop", settings, NOW)
    s = begin_sign_in(db, settings, NOW)
    assert finish_sign_in(db, s.challenge_id, soft_passkey.get(s.options), settings, NOW).id == admin.id

@pytest.mark.parametrize("change, code", [
    (use_challenge_twice, "challenge_used_or_expired"),
    (wait_six_minutes, "challenge_used_or_expired"),
    (sign_with_other_origin, "not_verified"),
    (sign_with_unknown_key, "unknown_passkey"),
    (disable_user, "account_disabled"),
])
def test_sign_in_refusals(change, code, signed_up):
    with pytest.raises(AuthError) as e:
        change(signed_up)
    assert e.value.code == code

def test_setup_link_works_once_for_one_hour(db, admin):
    token = create_setup_link(db, admin, NOW)
    assert use_setup_link(db, token, NOW + timedelta(minutes=59)).id == admin.id
    with pytest.raises(AuthError):
        use_setup_link(db, token, NOW + timedelta(minutes=59))

def test_session_slides_and_expires(db, admin):
    token = start_session(db, admin, "test", NOW)
    assert find_session(db, token, NOW + timedelta(days=29)) is not None
    assert find_session(db, token, NOW + timedelta(days=58)) is not None
    assert find_session(db, token, NOW + timedelta(days=89)) is None

def test_recovery_code_is_forgiving_to_type_and_works_once(db, admin):
    code = issue_recovery_code(db, admin, NOW)
    assert use_recovery_code(db, code.lower().replace("-", " "), NOW).id == admin.id
    assert needs_recovery_code(db, admin)
    with pytest.raises(AuthError):
        use_recovery_code(db, code, NOW)

def test_new_recovery_code_replaces_the_old_one(db, admin):
    old = issue_recovery_code(db, admin, NOW); issue_recovery_code(db, admin, NOW)
    with pytest.raises(AuthError):
        use_recovery_code(db, old, NOW)

def test_admin_without_saved_code_still_needs_one(db, signed_up_admin):   # Review Focus 1
    code = issue_recovery_code(db, signed_up_admin, NOW)
    assert needs_recovery_code(db, signed_up_admin)       # shown is not the same as saved
    confirm_recovery_code(db, signed_up_admin, code, NOW)
    assert not needs_recovery_code(db, signed_up_admin)

def test_setup_link_command_never_makes_a_second_admin(run_cli, db):
    run_cli("setup-link", "--name", "Test Admin"); run_cli("setup-link", "--name", "Other")
    assert count_admins(db) == 1
```

- [ ] **Step 3:** Run them. Expected: FAIL.
- [ ] **Step 4:** Implement the functions above with py_webauthn's four core calls. Delete the challenge row in the same statement that checks it, so two requests cannot both use it. Every success and refusal calls `record`.
- [ ] **Step 5:** Run them. Expected: PASS.
- [ ] **Step 6:** Commit: `add passkeys, sessions, and recovery codes`.

### Task 5: Sign-in routes and the permission guard

**Files:**
- Create: `server/clcbook/auth/routes.py`, `server/clcbook/auth/guard.py`
- Modify: `server/clcbook/app.py`
- Test: `server/tests/integration/test_auth_routes.py`, `server/tests/unit/test_guard.py`

**Interfaces:**
- Consumes: all of Task 4.
- Produces: `require(*roles: Role)` and `public()`, FastAPI dependencies that every route must carry. Errors are `{"error": code}`.

| Route | Who | Request → response |
| --- | --- | --- |
| GET `/api/health` | public | → `{status}` |
| GET `/api/site` | public | → `{public_origin}` |
| POST `/api/setup/options` | public | `{token}` → `{challenge_id, options, display_name}` |
| POST `/api/setup/verify` | public | `{token, challenge_id, credential, label}` → `Me`, sets cookie, uses up the link |
| POST `/api/auth/options` | public | → `{challenge_id, options}` |
| POST `/api/auth/verify` | public | `{challenge_id, credential}` → `Me`, sets cookie |
| POST `/api/auth/recover` | public | `{code}` → `Me`, sets cookie |
| POST `/api/auth/sign-out` | public | → 204 |
| GET `/api/me` | any role | → `Me = {user_key, display_name, role, passkey_count, needs_recovery_code}` |
| GET `/api/passkeys` | any role | → `[{id, label, created_at, last_used_at}]` |
| POST `/api/passkeys/options`, `/api/passkeys/verify` | any role | as setup, without the token |
| DELETE `/api/passkeys/{id}` | any role | → 204. Own passkeys only, otherwise 404. The last one gives 409 `last_passkey`. Ends the user's other sessions |
| POST `/api/recovery-code` | any role | → `{code}`, replacing any earlier code |
| POST `/api/recovery-code/confirm` | any role | `{code}` → 204. A wrong or outdated code gives 400 `bad_recovery_code` |

The cookie is `__Host-clc_session`: Secure, HttpOnly, SameSite=Lax, Path=/. It is sent again whenever a signed-in request renews the session, on successful answers only. The visitor's address for the log comes from `CF-Connecting-IP`, is used only for the log, and is never trusted for access.

- [ ] **Step 1: Write the failing tests.**

```python
def test_every_route_declares_who_may_use_it(app):
    assert [r.path for r in api_routes(app) if not has_guard(r)] == []

def test_only_these_routes_are_public(app):
    assert public_paths(app) == {"/api/health", "/api/site", "/api/setup/options", "/api/setup/verify",
        "/api/auth/options", "/api/auth/verify", "/api/auth/recover", "/api/auth/sign-out"}

def test_full_setup_then_sign_in_elsewhere(client, other_client, setup_token, soft_passkey):
    me = complete_setup(client, setup_token, soft_passkey)
    assert me.pop("user_key")          # the random handle, used only to keep viewing choices apart
    assert me == {"display_name": "Test Admin", "role": "admin", "passkey_count": 1, "needs_recovery_code": True}
    assert sign_in(other_client, soft_passkey).status_code == 200

def test_cookie_flags(client, setup_token, soft_passkey):
    cookie = complete_setup_response(client, setup_token, soft_passkey).headers["set-cookie"]
    assert cookie.startswith("__Host-clc_session=")
    assert all(flag in cookie for flag in ("Secure", "HttpOnly", "SameSite=lax", "Path=/"))

def test_signed_out_cookie_stops_working(signed_in):
    old = signed_in.cookies.copy(); signed_in.post("/api/auth/sign-out")
    assert get_me(old).status_code == 401

def test_cannot_remove_last_or_someone_elses_passkey(signed_in, own_id, other_users_id):
    assert signed_in.delete(f"/api/passkeys/{own_id}").json() == {"error": "last_passkey"}
    assert signed_in.delete(f"/api/passkeys/{other_users_id}").status_code == 404

def test_secrets_never_reach_the_logs(caplog, client, setup_token, soft_passkey):
    complete_setup(client, setup_token, soft_passkey)
    code = client.post("/api/recovery-code").json()["code"]
    assert setup_token not in caplog.text and code not in caplog.text
```

- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3:** Implement the guard and routes. API documentation pages are switched off.
- [ ] **Step 4:** Run the whole server suite. Expected: PASS.
- [ ] **Step 5:** Commit: `add sign-in routes and permission guard`.

### Task 6: Screens: setup, sign-in, settings, and viewing

**Files:**
- Create: `web/package.json`, `web/vite.config.ts`, `web/tsconfig.json`, `web/eslint.config.js`, `web/index.html`, `web/src/main.tsx`, `web/src/api.ts`, `web/src/viewing/{schemes.ts,viewing.tsx,schemes.css}`, `web/src/ui/{Button,Field,Layout,Notice}.tsx`, `web/src/screens/{Setup,SignIn,RecoveryCode,Home,Settings,WrongAddress}.tsx`
- Test: beside each file as `*.test.tsx`; `web/e2e/sign-in.spec.ts`, `web/e2e/viewing.spec.ts`

**Interfaces:**
- Consumes: Task 5 routes.
- Produces: `api.get<T>(path)`, `api.post<T>(path, body?)`, `api.delete(path)`, which throw `ApiError { status: number; code: string }`. `type Scheme = "light" | "dark" | "contrast"`. `useViewing(): { scheme: Scheme; followDevice: boolean; setScheme(s: Scheme): void; setFollowDevice(on: boolean): void }`. Components `Button`, `Field`, `Layout`, `Notice`.

Before writing the screens, read the design's Look and feel section and `skills/struq-ui` in `struqapp/struq-design`. Borrow its rules only. Do not install its kit.

The choice is kept in this browser under `clc.viewing.<user_key>`, so it is per person and per device. The last one used here also applies to the sign-in screen. Follow device switches only between light and dark. A short script in `index.html` sets the scheme before the first paint, so the page never flashes white.

- [ ] **Step 1: Write the failing unit tests.**

```ts
test.each(["light", "dark", "contrast"] as const)("%s text is readable", (s) => {
  const c = schemes[s];
  for (const bg of [c.bg, c.page, c.sel]) expect(contrast(c.ink, bg)).toBeGreaterThanOrEqual(s === "contrast" ? 7 : 4.5);
  for (const bg of [c.bg, c.page]) expect(contrast(c.mut, bg)).toBeGreaterThanOrEqual(4.5);
  expect(contrast(c.on, c.pri)).toBeGreaterThanOrEqual(4.5);
  expect(contrast(c.aon, c.acc)).toBeGreaterThanOrEqual(4.5);
  expect(contrast(c.ctl, c.page)).toBeGreaterThanOrEqual(3);
});
test("choosing a scheme turns off follow device", () => {
  act(() => { result.current.setFollowDevice(true); result.current.setScheme("contrast"); });
  expect(result.current).toMatchObject({ scheme: "contrast", followDevice: false }); });
test("two people on one browser keep their own schemes", () => {
  expect([schemeFor("a"), schemeFor("b")]).toEqual(["dark", "light"]); });
test("blocked storage falls back to light", () => { expect(readViewing(brokenStorage, "a").scheme).toBe("light"); });
test("another address names the right one", () => {                       // Review Focus 2
  render(<App origin="http://192.0.2.10" site={{ public_origin: "https://book.example.org" }} />);
  expect(screen.getByRole("link", { name: "https://book.example.org" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull(); });
```

- [ ] **Step 2: Write the failing browser tests,** using Chromium's virtual authenticator against the real server and MySQL.

```ts
test("setup, recovery code, sign out, sign in", async ({ page }) => {
  await page.goto(setupUrl);
  await page.getByRole("button", { name: "Create passkey" }).click();
  await expect(page.getByRole("heading", { name: "Print your recovery code" })).toBeVisible();
  await page.reload();                                                   // Review Focus 1
  await expect(page.getByRole("heading", { name: "Print your recovery code" })).toBeVisible();
  await page.getByLabel("I have saved or printed this code").check();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByText("Test Admin")).toBeVisible();
});
test("recovery code signs in and asks for a new code", async ({ page }) => {
  const code = await setUpAndSignOut(page);
  await page.getByRole("link", { name: "Use my recovery code" }).click();
  await page.getByLabel("Recovery code").fill(code);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Print your recovery code" })).toBeVisible();
});
for (const width of [390, 820, 1280]) test(`no sideways scrolling at ${width}`, async ({ page }) => {
  for (const path of ["/", "/settings"]) { await openAt(page, path, width); expect(await overflow(page)).toBe(0); expect(await axeViolations(page)).toEqual([]); } });
```

- [ ] **Step 3:** Run `npm test` and `npx playwright test`. Expected: FAIL.
- [ ] **Step 4:** Build the screens. Recovery code: shown with a Print button and a plain print layout. Opening this screen makes a new code, and Continue calls the confirm route. Until then every sign-in returns to this screen. Settings has Viewing (three choices with a sample, and the follow-device switch), Passkeys (list, add, remove), Recovery code (make a new one), and room for Backups in Task 8. Home says writing arrives in the next part, and nudges for a second passkey while `passkey_count` is 1.
- [ ] **Step 5:** Run both, plus ESLint, Prettier, and `tsc`. Expected: PASS.
- [ ] **Step 6:** Take a screenshot of each screen in each scheme at each width and look at every one. Fix what is wrong.
- [ ] **Step 7:** Add the web jobs to CI. Commit: `add setup, sign-in, settings, and viewing schemes`.

### Task 7: Containers

**Files:**
- Create: `server/Dockerfile`, `web/Dockerfile`, `ops/nginx/site.conf`, `compose.yaml`, `.env.example`, `.dockerignore`
- Test: `ops/test/stack.sh`

**Interfaces:**
- Produces: Compose services `db`, `migrate`, `api`, `web`. Required settings, listed in `.env.example` with an explanation and no value: `PUBLIC_ORIGIN`, `WEB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`, `DB_ROOT_PASSWORD`, `DB_PATH`, `DATA_PATH`, `BACKUP_PATH`, `APP_UID`, `APP_GID`, `TZ`, `BACKUP_HOUR`. Compose sets `DB_HOST=db` and `DB_PORT=3306` itself.

- [ ] **Step 1: Write the failing test,** `ops/test/stack.sh`. It uses its own Compose project name and temporary folders, always cleans up only those, and checks in order:
  1. With any one required setting missing, `docker compose config` fails and names it.
  2. `up -d --wait` succeeds from empty folders.
  3. `/` returns the app and `/api/health` returns `{"status":"ok"}`, both through `WEB_PORT`.
  4. `docker compose port db 3306` finds nothing published.
  5. The `api` and `web` processes do not run as root.
  6. The `/` response has a `Content-Security-Policy` that allows only `'self'`, plus a hash for the scheme script, and `X-Robots-Tag: noindex, nofollow`.
  7. After `restart` with MySQL held back 60 seconds, health returns with no further commands. (Review Focus 5)
  8. A second `up` leaves an existing account in place.
- [ ] **Step 2:** Run `sh ops/test/stack.sh`. Expected: FAIL, no `compose.yaml`.
- [ ] **Step 3:** Write the files. `api` waits for `db` to be healthy and `migrate` to finish. Because Compose does not repeat that order after a reboot, `api` also retries its first database connection for up to 5 minutes. Every long-running service has `restart: unless-stopped`, a health check, and limited log size.
- [ ] **Step 4:** Run it again. Expected: every numbered check prints `ok`.
- [ ] **Step 5:** Add the job to CI. Commit: `add containers and stack test`.

### Task 8: Backups, restore, and the warning

**Files:**
- Create: `ops/backup/{Dockerfile,backup.sh,run-nightly.sh,restore.sh}`, `server/clcbook/backups.py`, `web/src/screens/BackupStatus.tsx`, `docs/restore.md`
- Modify: `compose.yaml` (add `backup`), `server/clcbook/app.py`, `web/src/screens/Settings.tsx`, `web/src/ui/Layout.tsx`
- Test: `ops/test/restore.sh`, `server/tests/unit/test_backups.py`, `web/src/screens/BackupStatus.test.tsx`

**Interfaces:**
- Consumes: Task 7 settings; `require` from Task 5.
- Produces: `read_backup_status(backup_dir: Path, now: datetime) -> BackupStatus` with `state: Literal["ok", "failed", "late", "never"]`, `last_success: datetime | None`, `message: str | None`. Route GET `/api/backups/status`, admin only.

Layout of the backup folder: `daily/db-YYYY-MM-DD.sql.gz` (14 newest kept), `monthly/db-YYYY-MM.sql.gz` (the first good backup of each month, 12 newest kept), `files/` (a mirror of `DATA_PATH`, where a missing file is copied and nothing is ever deleted), `status.json`.

The image is built from `mysql:9.7`, so the dump tool always matches the database, with `gzip` and `findutils` installed by name.

- [ ] **Step 1: Write the failing tests.**

```python
@pytest.mark.parametrize("status, hours_old, expected", [
    ({"ok": True}, 20, "ok"), ({"ok": True}, 27, "late"), ({"ok": False, "message": "disk full"}, 1, "failed"),
    (None, 0, "never"), ("not json", 0, "failed"),
])
def test_backup_state(tmp_path, status, hours_old, expected):
    assert read_backup_status(write_status(tmp_path, status, hours_old), NOW).state == expected
```

`ops/test/restore.sh`, on its own Compose project, checks:
  1. A backup taken with one account and one file in `DATA_PATH`, restored into a brand-new empty stack, gives back the same account, passkey, and file, and that passkey signs in.
  2. Twenty backups on twenty made-up dates across two months leave 14 daily and 2 monthly files.
  3. With the backup folder on a 1 MB filesystem and more data than fits, the script exits with an error, yesterday's file is unchanged, no new `.sql.gz` exists, and the status is `failed`. (Review Focus 3)
  4. A backup from migration `0001` is restored under an image holding one extra test-only migration. The server starts and the extra migration has run. (Review Focus 4)
  5. A damaged `.sql.gz` is refused before the live database is touched.
- [ ] **Step 2:** Run all three. Expected: FAIL.
- [ ] **Step 3:** Write the scripts. `backup.sh` dumps with `--single-transaction --no-tablespaces` to a `.partial` file, tests it with `gzip -t`, checks for mysqldump's closing "Dump completed" line, then renames it. It passes the password in a private options file, never on the command line. `run-nightly.sh` runs it at `BACKUP_HOUR` in `TZ`, and at startup if the last success is over 24 hours old. `restore.sh FILE` checks the file, saves the current database as `before-restore-<time>.sql.gz`, asks the person to type `restore`, loads the file, copies back missing files, and runs the migrations. The `api` service must be stopped first, and the script refuses if it is not.
- [ ] **Step 4:** Add the Backups section in Settings (last success in local time, and what is wrong in plain words). Add a notice at the top of every screen for the admin when the state is `failed`, `late`, or `never` for more than 24 hours after setup.
- [ ] **Step 5:** Write `docs/restore.md`, then follow it word for word on a fresh stack. Fix any step that needed something it did not say.
- [ ] **Step 6:** Run all three again. Expected: PASS. Add the job to CI. Commit: `add nightly backups, tested restore, and warnings`.

### Task 9: Install guide and first real sign-in

**Files:**
- Create: `docs/install.md`
- Modify: `README.md` (add setup and development sections)
- Test: a clean run of the guide

**Interfaces:**
- Consumes: everything above.

- [ ] **Step 1:** Write the guide for three cases: Unraid (with the Compose Manager plugin, suggested share paths, and Unraid's usual owner for `APP_UID` and `APP_GID`), any Linux host, and an AWS virtual machine. Cover making passwords, pointing the existing Cloudflare tunnel at `WEB_PORT`, turning off Cloudflare features that rewrite pages, the first `setup-link`, updating, going back to the previous version, and copying the backup folder off the server.
- [ ] **Step 2:** Follow it from an empty folder on a clean Linux machine. Expected: a working sign-in using only what the guide says.
- [ ] **Step 3:** Run every suite once from a clean checkout. Expected: all pass.
- [ ] **Step 4:** Commit: `add install guide`.
- [ ] **Step 5: Gate, with Gabriel.** Gabriel confirms the permanent web address, installs it, makes a passkey on two devices, prints the recovery code, and tries the three schemes on computer, tablet, and phone. The next morning Settings shows a good backup. Part 2 starts after this.
