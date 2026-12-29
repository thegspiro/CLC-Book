# Stage 1, Part 3a: The Source Library Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Gabriel can keep a list of his sources, fill in a form that fits each kind, find any of them in a moment, and see exactly how each will look in a footnote and in the bibliography.

**Architecture:** A source is one row with a kind and a JSON object of named fields, whose names are those of CSL, the format Zotero uses. One package, `citations/`, turns sources and footnotes into runs of text with `citeproc` and the Chicago style files. The browser imports it, and the server runs the same files with Node, so the screen and the PDF cannot disagree. The browser holds the whole list and searches it by itself.

**Tech Stack:** That of parts 1 and 2, plus `citeproc` 2.5.0 (AGPL-1.0 or CPAL-1.0) and the Chicago 18 and 17 notes-and-bibliography styles with the en-US locale (CC BY-SA 3.0). Node 26 joins the server image. No other new dependency.

**Spec:** `docs/superpowers/specs/2026-12-27-clc-book-platform-design.md`: "Sources", "Footnotes and bibliography", "Accounts and permissions", "Look and feel".

## Global Constraints

- The Global Constraints of parts 1 and 2 hold: tests first, quality tools and versions, widths 390, 820 and 1280, 44-pixel targets, three schemes, nothing by color alone, one main button per screen, no style attributes, the CSP unchanged, errors as `{"error": code}` with plain words in `web/src/messages.ts`, `strict` request bodies that forbid unknown keys, times in UTC.
- The repository is public. Every person, church, place, and title in code, tests, and pictures is made up. Never look at or mention the manuscript.
- Do not touch `server/clcbook/writing/`, `web/src/writing/`, `shared/writing/`, `web/src/screens/Write.tsx` or `Outline.tsx`. In `App.tsx`, `Layout.tsx`, `Icon.tsx`, `messages.ts`, `models.py`, `app.py`, `styles.css` only add lines, in `styles.css` at the end under a heading of its own.
- Words on screen: "source", "footnote", "bibliography", "Remove", "Put back". Never "CSL", "citeproc", "item", "record", "sync", or "conflict".
- What someone typed is never lost: a refused or failed save leaves the form as it was.
- Comments say why, in the short plain sentences of the code that is there.

## Review Focus

1. **A source with almost nothing filled in**, such as a newsletter with a name and a month, or a bare web address: the list, the preview, a first and a later citation must all read sensibly, never an error text or an empty line. (Task 1)
2. **Characters that mean something to the formatter**, such as `<`, `&`, `"`, `<i>` in a title, Greek or Hebrew: they come out as typed. (Task 1)
3. **The same source saved from two windows.** The second is told, keeps its typing, and can look at what is there now. (Tasks 2 and 3)
4. **The connection drops as a new source is saved,** and Save is pressed again: there is one source, not two. (Tasks 2 and 3)
5. **A removed source that footnotes still cite.** The footnotes stay right, because removing only hides it from the list. (Tasks 1 and 2)

## Decisions

- **Kinds**, stored as words, and the CSL type of each: `book` book, `chapter` chapter, `journal` article-journal, `magazine` (magazine or newsletter) article-magazine, `newspaper` article-newspaper, `letter` personal_communication, `sermon` (sermon or talk) speech, `interview` interview, `church_record` document, `archive` manuscript, `website` webpage, `other` document. When `genre` is empty, `letter` gets "letter" and `sermon` gets "sermon".
- **Fields** are CSL variables, all of them kept whatever the kind, so changing the kind loses nothing:
  - text: `title`, `container-title`, `collection-title`, `publisher`, `publisher-place`, `edition`, `volume`, `issue`, `page`, `number`, `number-of-volumes`, `genre`, `medium`, `event-title`, `event-place`, `archive`, `archive_collection`, `archive_location`, `archive-place`, `DOI`, `ISBN`, `URL`
  - names: `author`, `editor`, `translator`, `recipient`, `interviewer`; a name is `{family, given, suffix, "non-dropping-particle", "dropping-particle"}` with at least `family` or `given`, or `{literal}` for a group
  - dates: `issued`, `accessed`; a date is `{"date-parts": [[1987, 6, 14]]}` with one or two entries, optional `season` 1 to 4 (spring first) and `circa: true`, or `{literal}`
- **What the bibliography leaves out.** Chicago leaves out what readers cannot look up: interviews, letters, sermons, and papers with none of an archive, a publisher, a larger work, a number, or an address. That rule is kept, and the preview says so. "List it even if it is not cited" (`always_listed`) puts it in regardless.
- **Short form.** The first citation in each chapter is full and later ones short. "Ibid." is not used. In the 17th edition two in a row to the same source give the author and page alone, as that edition does.
- **Edition** is one setting for the book, "18" unless an admin changes it, kept in `citation_settings` and shown at the foot of the Sources screen.
- **Removing** hides a source and can be put back at any time. Nothing deletes one for good. Only admins remove and put back. Contributors add and change. Reviewers read, without the private note.
- **Earlier versions** of a source are kept at every change; putting one back is an ordinary save of what it held.
- **A new source carries a key** made by the browser. The same key again answers with the source that is there.

---

### Task 1: The formatter

**Files:** Create `citations/` (`package.json`, `package-lock.json`, `tsconfig.json`, `eslint.config.js`, `.prettierrc.json` as in `web/`, `README.md`), `citations/src/{index,types,item,runs,notes,cli}.ts`, `citations/src/*.test.ts`, `citations/src/citeproc.d.ts`, `citations/styles/*.csl`, `citations/styles/locales-en-US.xml`, `citations/styles/*.json`, `citations/styles/build.ts`, `server/clcbook/sources/__init__.py`, `server/clcbook/sources/formatter.py`, `server/tests/unit/test_formatter.py`. Modify `server/Dockerfile`, `.dockerignore`, `web/Dockerfile`, `web/vite.config.ts` (only what importing the folder beside it needs), `.github/workflows/ci.yml`, `ops/test/stack.sh` (one check that the formatter runs in the server image).

**Interfaces produced** (`citations/src/index.ts`; the web imports it by its path, as `../../../citations/src/index.ts`):

```ts
type Edition = "18" | "17";
type Kind = "book" | "chapter" | "journal" | "magazine" | "newspaper" | "letter" | "sermon"
  | "interview" | "church_record" | "archive" | "website" | "other";
interface Source { id: number; kind: Kind; fields: Fields; always_listed: boolean }  // extra keys are ignored
interface Run { text: string; italic?: true; bold?: true; small_caps?: true; superscript?: true; subscript?: true }
interface Footnote { id: string; unsure: boolean; parts: Part[] }   // as in parallel-build.md
interface FormattedNote { id: string; runs: Run[]; missing: number[] }
interface Preview { full: Run[]; later: Run[]; entry: Run[]; left_out: boolean }  // entry is given even when left_out
interface Formatter {
  preview(source: Source): Preview;                                  // of this source alone
  chapter(notes: Footnote[], sources: Source[]): FormattedNote[];
  bibliography(cited: Iterable<number>, sources: Source[]): { id: number; runs: Run[] }[];
}
function loadFormatter(edition: Edition): Promise<Formatter>;        // one per edition, kept
function plain(runs: Run[]): string;
function parseDate(words: string): CslDate | null;                   // null when empty
function dateWords(date: CslDate): string;
```

```python
class FormatterError(Exception): ...
@dataclass(frozen=True)
class FormattedBook: chapters: list[list[Json]]; bibliography: list[Json]
def format_book(edition: str, sources: list[Json], chapters: list[list[Json]]) -> FormattedBook
```

How it works, tried out beforehand:

- `CSL.parseXml` of `citeproc` turns a style into JSON that Node and the browser read alike. `build.ts` writes the `.json` files from the originals; a test makes them again and compares. Import them with `import(..., { with: { type: "json" } })`, so that the browser fetches only the edition it needs. Never let `citeproc` see XML: it would use the browser's own parser.
- Give the engine an output format of our own, made from `html` with only plain tags (`<i>`, `<b>`, `<sc>`, `<sup>`, `<sub>`, and their "off" forms) and escaped text, and read those tags into runs. No HTML leaves the package. Italics inside italics turn off, as Chicago has it.
- `rebuildProcessorState(citations, mode, allSourceIds)` does a whole chapter in one call: 100 notes take 200 ms, an engine 45 ms. Keep the engine.
- Clear the `suffix="."` of the citation layout and end the note here. Parts are joined so: sources that follow each other are one citation, which the style joins with "; ". Words stand exactly as typed, with one space put between words and a source where neither has one, but none before `, . ; : ! ? ) ’ ”`. Words after a source that begin with a capital letter get ". " before them. The note ends with a full stop unless it already ends in `. ! ? …`, also inside a closing quotation mark or bracket. A note of only words is returned exactly as typed, with nothing added.
- Locators: `page` page, `time` timestamp, `chapter` chapter, `section` section, `number` number, `volume` volume. Hyphens between numbers become en dashes in pages.
- A source that is not in the list prints as "[source missing]" and is named in `missing`.
- For the bibliography the layout's choice of what to leave out is taken out of the style and made here instead, so that `always_listed` can overrule it. A test holds our rule against the untouched styles for every kind, with and without each of the fields that count.
- A website with nothing but its address gets the name of its host as title.
- `citeproc` reads `<i>` and such in a title as markup. Escape so that what was typed is what prints.
- `cli.ts` reads `{"edition", "sources", "chapters"}` as JSON from stdin and writes `{"chapters", "bibliography"}`. `format_book` runs `node <CITATIONS_DIR>/src/cli.ts`, where the folder is `/app/citations` in the image and `citations/` of the repository otherwise, with a time limit of 120 s, no shell, and an environment of only `PATH`. Its errors never carry what was in the sources.
- The server image takes `node` from `node:26-slim` of the same Debian release, and `citations/` with `npm ci --omit=dev`. Node strips types only outside `node_modules`.

- [ ] **Step 1:** Write the failing tests, with these exact results for the 18th edition: book "Ann Doe, *A History of Rivers* (Example Press, 1987), 5." then "Doe, *A History of Rivers*, 6–7."; newsletter with no title "*River News*, September 1977."; sermon with a time "Poe, “On Hope,” at 25:00."; interview "Eve Moe, interview by Ann Doe, May 6, 2020."; letter in an archive; website with only an address; missing source; words before, between, and after sources; two sources in one note; a new chapter starts full again; two people named Doe; titles with `<i>`, `&`, quotation marks, Hebrew; every kind with nothing but a title, and with nothing but a name; the 17th edition with its place. For dates, both ways: "1987", "June 1987", "June 14, 1987", "6/14/1987", "1987-06-14", "14 June 1987", "about 1987", "c. 1987", "Spring 1987", "1998–2001", "May–June 1998", "May/June 1998", "sometime in the war" (literal), and "February 30, 1987" (literal).
- [ ] **Step 2:** Run them (`node --test`, or `vitest` of the same version as `web/`; choose one). Expected: fail.
- [ ] **Step 3:** Implement, with lint, format, types, and a CI job `citations`. Every CI job that builds or tests `web` runs `npm ci` in `citations` first.
- [ ] **Step 4:** Python side: tests for a book of two chapters, bad JSON from Node, a time-out, and Node missing. Then build the server and web images.
- [ ] **Step 5:** All pass. Commit: `add the citation formatter`.

### Task 2: Keeping sources

**Files:** Create `server/clcbook/sources/{fields,store,routes}.py`, `server/migrations/versions/sources.py` (revision id `sources`, after `0003`; it gets its number before the pull request), `server/tests/unit/test_source_fields.py`, `server/tests/integration/test_sources.py`, `server/tests/integration/test_migrating_sources.py`. Modify `models.py`, `app.py`, `server/tests/integration/test_migrations.py` (the expected tables), `ops/test/restore.sh` (a source is still there after a restore, and the numbers it names).

Tables, made as in `0002` so that a run cut off half way can go on:

| Table | Columns |
| --- | --- |
| `sources` | `id`; `made_key` 12 letters, unique; `kind` varchar 20; `fields` JSON; `note` text; `always_listed` bool; `revision` int from 1; `created_at`; `updated_at`; `updated_by` user or null; `removed_at` null |
| `source_versions` | `id`; `source_id`, goes with its source; `revision`; `kind`; `fields`; `note`; `always_listed`; `created_at` and `created_by`: when and by whom that state was written; unique on `source_id`, `revision` |
| `citation_settings` | `id` always 1; `edition` varchar 4; `updated_at`; `updated_by` |

The downgrade refuses while `sources` or `source_versions` has a row, unless `ALLOW_DATA_LOSS=yes`.

**Routes.** `SourceOut` is `{id, kind, fields, note, always_listed, revision, updated_at, removed}`; `note` is null for a reviewer.

| Route | Who | Does |
| --- | --- | --- |
| `GET /api/sources` | all three roles | `{edition, sources}`, the removed ones too, by id |
| `POST /api/sources` `{key, kind, fields, note, always_listed}` | admin, contributor | makes it, or answers with the one that has this key |
| `PUT /api/sources/{id}` `{revision, kind, fields, note, always_listed}` | admin, contributor | saves it and keeps the state before; the same content again changes nothing. 409 `source_changed` for another revision, unless what is there is already the same; 409 `source_removed` |
| `GET /api/sources/{id}/versions` | admin, contributor | `[{revision, kind, fields, note, always_listed, created_at, by}]`, newest first; `by` is a display name or null |
| `POST /api/sources/{id}/remove`, `/put-back` | admin | both may be repeated; written to the audit log |
| `PUT /api/sources/edition` `{edition}` | admin | "18" or "17" |

**Interfaces produced:** `fields.clean(kind: str, fields: object) -> dict[str, Any]` (raises `FieldsError`), `store.for_formatter(db: Session) -> tuple[str, list[Json]]` (edition, and every source as `{id, kind, fields, always_listed}`, removed ones included with `always_listed` false).

`clean` trims, drops what is empty, and refuses with 422 `bad_source`: an unknown field; text over 2,000 characters, or with control characters or half a character; over 100 names; a date that does not exist, or whose second part is before its first; an address that does not begin with `http://` or `https://`; and a source with no title, larger work, name, or address, as nothing could find it. The note is at most 20,000 characters. Years are 1 to 9999.

- [ ] **Step 1:** Write failing tests: each rule above; each route for each role and signed out; two saves at once; the same key twice, also at once; versions after three changes; for_formatter; the downgrade, and both ways stopped at each table; an upgrade from `0003` with writing in it leaves the writing as it was; the largest allowed source fits.
- [ ] **Step 2:** Run. Expected: fail.
- [ ] **Step 3:** Implement. Lock the row before comparing revisions.
- [ ] **Step 4:** Run the new tests, `test_migrations.py`, unit tests, lint, types. Expected: pass. Commit: `keep sources on the server`.

### Task 3: The Sources screen

**Files:** Create `web/src/sources/` (`types.ts`, `server.ts`, `SourcesProvider.tsx` with `useSources()`, `kinds.ts`, `search.ts`, `formatter.ts`, `Runs.tsx`, `Preview.tsx`, `SourceForm.tsx`, `NamesField.tsx`, `drafts.ts`, `Versions.tsx`), `web/src/screens/Sources.tsx`, `web/src/screens/Source.tsx`, tests beside them, `web/e2e/sources.spec.ts`. Modify `App.tsx` (`/sources`, `/sources/new`, `/sources/:sourceId`), `Layout.tsx` (one link, Sources, after Write), `messages.ts`, `styles.css`, `web/e2e/fixtures.ts` (its list of tables), `web/e2e/shots.spec.ts`, `docs/install.md` if it lists the screens.

**Interfaces produced**, for the Cite button: `useSources(): { sources: Source[] | null; edition; error; reload; ... }`, `searchSources(sources: Source[], words: string): Source[]`, `lineFor(source: Source): { who: string; what: string; when: string }`, `<Runs runs={...} />`, `<NewSource onMade={(source) => ...} />` reusable in a dialog.

- **The list.** A search field, a choice of kind, a count, and rows with the author, title, kind, and year, by author and then title. Typing narrows it at once; every word has to be found somewhere in the title, names, larger work, publisher, archive, year, address, or note; case, accents, and the kind of apostrophe or dash do not matter. Those where all words are in the title or a name come first. "Add a source" is the main button. With none yet, it says in two sentences what the list is for. Removed sources are in a fold at the end, for admins, with Put back.
- **The form.** Kind first, then only the fields of that kind, in the order of a citation, then "More" with the rest of them that fit, open if any is filled in. Fields filled in that this kind does not use are listed below as "Also kept". Names have first and last names, or one field for a group; add, remove, and move up. Dates are typed as words, and read back under the field as they were understood. An address typed as `www.` gets `https://`. Labels are plain: "Name of the magazine or newsletter", "Where it is kept", "Box and folder".
- **The preview** stands beside the form at 1280 and under it on smaller screens, and follows the typing: first footnote, later footnotes, and bibliography, each on a line of its own under its name, in the book typeface. If Chicago leaves it out of the bibliography it says why, and what to fill in, or tick, to change that. If the formatter cannot be loaded, the form still works.
- **Saving** is a button. What is typed and not saved is kept in this browser for that person and source, is there again after a reload, and can be thrown away with "Discard changes". Signing out with such changes asks first. When another window has saved meanwhile, both are offered: "Keep mine" saves over it, "Take the other" shows it. Removing asks nothing and offers Undo.
- **Notes to yourself** on a source, never printed, and earlier versions with "Put back".
- **Edition** at the foot of the list, for admins: 18th (current) or 17th, with one sentence on the difference.
- A reviewer sees the list and each source with its preview, and nothing to change.

- [ ] **Step 1:** Write failing unit tests for the search, `lineFor`, the form of each kind, dates, drafts, both ways out of a changed source, a repeated save with one key, and the preview.
- [ ] **Step 2:** Run. Expected: fail.
- [ ] **Step 3:** Implement. The formatter and its styles load only when a preview is first shown.
- [ ] **Step 4:** End to end: add a book with two authors, find it by a word of its title typed without its accent, see its footnote and entry, change the kind and back with nothing lost, reload with unsaved changes, remove and undo, change the edition; at three widths with no sideways scrolling and no `axe` violations, in all three schemes; nothing refused by the CSP.
- [ ] **Step 5:** Look at the pictures of every state, in every scheme and width, and mend what is wrong. Commit: `add the Sources screen`.

### Task 4: The whole branch

- [ ] Take in what the branch before it has become, give the migration its number, run everything once, review the whole of it with fresh eyes, and open the pull request.
