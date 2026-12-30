# Stage 3: Photos Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Gabriel brings in his couple thousand photos, describes them once, places them in the text, and gets them with captions and a photo list in the PDF and the Word file.

**Architecture:** A photo is a row in `photos`, built like a source or a person: a key made by the browser, revisions, earlier versions. Its original is a file of the upload storage and is never altered; smaller copies are made by the worker and can be made again. In a text a photo is a block of its own that names the row's number. Where a photo is used, listed, or counted is read from the texts and never stored twice.

**Tech Stack:** That of stages 1 and 2. New on the server: Pillow 13.0.0 (reading, turning, and shrinking pictures; nothing that is there can do it) and pillow-heif 1.9.0 (photos of an iPhone are HEIC, which Pillow alone cannot read). Nothing new in the browser.

**Spec:** `docs/superpowers/specs/2026-12-27-clc-book-platform-design.md`: "Photos", "Photos and the photo index", "The three PDF layouts", "Parts of the book", "Word files", "Accounts and permissions".

## Global Constraints

- The Global Constraints of stage 1 (parts 1, 2, 3b, 3c) and of stage 2 hold: tests first, widths 390, 820 and 1280, 44-pixel targets, three schemes, nothing by color alone, no style attributes, errors as `{"error": code}` with plain words in `web/src/messages.ts`, request bodies that forbid unknown keys, no text of the book in logs or errors.
- The repository is public. Every photo, name, and caption in code and tests is made up: test pictures are drawn by the test itself.
- The original file is never altered, renamed in what it holds, or deleted. Removing a photo hides it, and can be undone.
- Pictures are decoded only in the worker, in a process that can be ended, with a limit of 200 million pixels. The API never decodes one.
- Where a photo was taken by its GPS is not read, stored, or shown, and no copy that is made carries any of the data inside the original.
- The library, unused photos, notes, and permission notes are for admins and contributors. A reviewer gets a photo only through a text that shows it.
- Files under `DATA_DIR/made/` may vanish at any time: whoever needs one asks for it to be made.
- Words on screen: "Photos" (the area), "Caption", "Credit", "Date", "Place", "People in this photo", "Permission", "Notes to yourself", "In the book", "Photo list". Never "asset", "media", "image", "metadata", "thumbnail".

## Review Focus

1. **A photo that is not what its name says**: turned by its EXIF, CMYK, 16-bit, grayscale, with transparency, an animated GIF, a 1 GB TIFF, a damaged JPEG, a PNG named .jpg. It is shown upright and in true colors, or refused in plain words; the worker never dies of it. (Tasks 1 and 7)
2. **The same photo is sent twice**, by two people, or again after its details were written. There is one photo, and nothing written is overwritten. (Tasks 1 and 3)
3. **A photo is removed while a chapter shows it**, or a chapter with photos is moved, split, combined, copied, pasted, restored, or compared. No save is refused for it, and the text says that the photo was removed. (Tasks 5 and 6)
4. **Two thousand photos**: the library opens within a second on a phone, sends no list of 2 MB, and scrolls. (Tasks 2 and 4)
5. **A large photo at the end of a page, two in a row, a very tall one, one before a heading, one with a caption of ten lines.** Nothing runs off the page, no caption is parted from its photo, no heading is left alone. (Task 7)

## What everyone can rely on

A photo in a text is a block at the top level, never in a quote, list, or footnote:

```json
{"type": "photo", "attrs": {"id": "a1b2c3d4e5f6", "photo_id": 12, "size": "text", "caption": null}}
```

- `id`: 12 characters from a to z and 0 to 9, once in a text. The same photo may stand in many places.
- `size`: `text` (as wide as the text), `half` (half as wide, in the middle; words do not run beside it), `page` (a page of its own).
- `caption`: null for the one of the library as it is at the time, or the words for this place: a list of text nodes with bold and italic only, at most 2,000 characters; an empty list for none.
- Whether there is such a photo is not asked when a text is saved, so that no save is refused for it.
- Its words are not counted, not tagged, and not searched by Find and replace. They are compared, printed, and looked through for real names.
- The credit always comes from the library, after the caption.

A photo as the API gives it: `PhotoOut {id, revision, caption, credit, taken, place_id, people: number[], permission, note, file_name, width, height, state: "waits"|"ready"|"faulty", removed, updated_at}`. `caption` is a list of text nodes as above. `taken` has the shape of a source's date. `width` and `height` are in pixels, upright.

## Tasks 1 to 4: the library (one pull request)

### Task 1: Photos on the server

**Files:** Create `server/clcbook/photos/{__init__,store,routes,reading,making}.py`, `server/migrations/versions/<next>_photos.py`. Modify `models.py`, `app.py`, `startup.py`, `exports/worker.py`, `pyproject.toml`, `uv.lock`, `ops/backup/`, `ops/test/restore.sh`, the lists of tables. Test: unit, integration, migration.

**Interfaces, consumes:** `uploads.register(Purpose("photo", 500 MB, extension_of))`, `uploads.store.take`, `uploads.files.path_of`, `subjects.store.ends`.
**Produces:**
- Tables `photos` (`id`, `made_key` unique, `sha256` unique, `extension`, `bytes`, `file_name`, `width`, `height`, `state`, `caption` JSON, `credit` 300, `taken` JSON, `place_id` null, `permission` 1,000, `note` 20,000, `revision`, `created_at`, `created_by`, `updated_at`, `updated_by`, `removed_at`), `photo_people` (`photo_id`, `subject_id`, `position`), `photo_versions` as `source_versions`.
- `POST /api/photos {key, upload_id}` gives `{photo, was_there}`. `GET /api/photos` gives every photo in short: `id, revision, words` (plain text of the caption, at most 200), `credit, year, place_id, people, state, removed, width, height`. `GET /api/photos/{id}` gives `PhotoOut`; `PUT /api/photos/{id}` with `revision`; `GET /{id}/versions`; `POST /{id}/remove` and `/put-back` (Writer, as nothing is lost).
- `GET /api/photos/{id}/file/{small|large|original}`: `small` 400 and `large` 1,600 pixels on the longer side, JPEG, `Cache-Control: private, immutable`, with the sha256 as its tag. Not made yet: 202 `{"error": "not_ready"}`, and the work is asked for again if it was lost. `original` is a download under its own name.
- `making.make(source: Path, target: Path, longest: int) -> tuple[int, int]` upright, sRGB or gray, without any data of the original, written in full or not at all; `making.printable(source, target, longest) -> Path` for Task 7.
- `reading.read(path) -> Found(width, height, caption, credit, taken)`: from XMP, then IPTC, then EXIF. What it finds goes only into fields that are empty, and only while the photo has its first revision.
- The worker's job `photos`: takes those that wait, in small batches, and lets an export go first.

- [ ] Tests first: Review Focus 1 and 2 with drawn pictures; roles; a version for each change; an answer that was lost; people and places that were merged are followed when read; a job cut off half way; `made/` emptied while running. Migration as for 0011.
- [ ] Implement; ruff, mypy, all unit tests, these integration tests, `stack.sh`, `restore.sh`. Commit.

### Task 2: The library on screen

**Files:** Create `web/src/photos/{server,types,search,PhotosProvider,Wall,Sending,sample}.ts(x)`, `web/src/screens/Photos.tsx`. Modify `App.tsx`, `ui/Layout.tsx`, `ui/Icon.tsx`, `messages.ts`, `styles.css`. Test: beside each, `web/e2e/photos.spec.ts`.

`/photos`: the wall, newest first, with search (caption, credit, year, people, place, file name; accents aside), the filters "Missing a caption", "Not used yet", "Being prepared", "Removed", and "Add photos" with a chooser, and by dropping files. What is being sent shows in one line that opens to a list, and goes on while other pages are open. Only what is near the screen is loaded (`loading="lazy"` with the size known). A photo that cannot be shown says why.

- [ ] Tests first, Review Focus 4 with 2,000 made-up rows; keyboard: the arrows move over the wall. Browser at three widths with axe; screenshots looked at in three schemes. Commit.

### Task 3: One photo, and many at once

**Files:** Create `web/src/screens/Photo.tsx`, `web/src/photos/{PhotoForm,ManyForm,PeoplePick,drafts,Versions}.ts(x)`; `server/clcbook/photos/many.py`. Test: beside each, integration, e2e.

**Produces:** `POST /api/photos/change {photos: [{id, revision}], set: {credit?, taken?, place_id?, permission?}, add_people?, remove_people?}`, at most 500: all or none; answers with the old values, and `POST /api/photos/change/undo` with those puts back what nobody changed since.

`/photos/:id`: the photo large, with previous and next; the form built on `web/src/forms/` as sources and people are; people and place chosen with the finder of the Tag dialog, which can also make a new record; where it stands in the book; earlier versions; "Download the original"; "Remove". On the wall "Select" chooses many, a range with Shift, and "Fill in" opens the form for all of them: only the fields that are touched are changed, and it says beforehand how many have something there already.

- [ ] Tests first, with two people on the same photo, and undo after somebody changed one of them. Commit.

### Task 4: Photos from a folder on the server

**Files:** Create `server/clcbook/photos/folder.py`, `web/src/photos/FromFolder.tsx`. Modify `ops/backup/`, `docs/install.md`. Test: integration, `ops/test`.

`DATA_DIR/incoming/` is made at the start if it is missing; backups leave it out. An admin sees how many photos stand in it, with folders inside folders, and "Take them in" starts a job that copies each into the storage and says at the end how many were new, were there already, or could not be read, and which. The files in the folder are left as they are, and the page says that they may be deleted. Links and what is no photo are passed over. A second run takes in only what is new. The name of the folder is kept with the file name, for whoever uses folders to sort.

- [ ] Tests first: a file that is still being copied (its size changes), one without the right to read, a name that is not UTF-8, 3,000 files, stopped half way. Guide for Unraid: where the folder is, and how to get files into it. Commit.

## Tasks 5 and 6: photos in the text (one pull request)

### Task 5: The block on the server

**Files:** Modify `server/clcbook/writing/{document,compare,texts,view,routes,pieces,hidden,outline,put...}.py` as needed, `shared/writing/*`. Test: unit, integration.

**Produces:** `document.check` takes the block; `document.photos(doc) -> list[Placed(id, photo_id, size, caption, section_id)]`; `GET /api/pieces/{id}/photos` gives `[{photo_id, caption, credit, width, height, state, removed}]` for whoever may read that text; `GET /api/pieces/{id}/photos/{photo_id}/{small|large}` gives the file if that text shows it, else 404; `GET /api/photos/used` gives `{photo_id: [{piece_id, block_id, section_id}]}`.

- [ ] Tests first: Review Focus 3; a comparison names a photo that was added, removed, or has another caption or size; word counts as before; a reviewer gets no note, permission, or photo of a chapter that is hidden; suggested edits on both sides of a photo. Commit.

### Task 6: Placing one in the editor

**Files:** Create `web/src/writing/photos/{node,Photo,PhotoDialog,PhotoPanel,commands}.ts(x)`. Modify `schema.ts`, `Toolbar.tsx`, `SidePanel.tsx`, `put.ts`, `repair.ts`, `paste.ts`, `keys.ts`, `Changes.tsx`, `styles.css`. Test: beside each, `web/e2e/photo-in-text.spec.ts`.

The button **Photo** opens the library as a dialog, with search and "Add photos" in it, and puts the chosen one below the paragraph of the cursor. In the text it shows the photo with its caption and credit. Selected, the panel at the right has the size, "Caption for this place", "Use the caption of the library", "Open the photo", and "Take out of the text"; it says when the photo is too small to print well at this size. It is moved with drag, with "Move up" and "Move down", and by cut and paste. Photos of a page outside are not pasted, and it says so.

- [ ] Tests first: keyboard alone; Backspace after a photo selects it first; undo; paste into another chapter; a phone; screen reader words. Loading a chapter with 60 photos moves nothing on the page. Commit.

## Tasks 7 to 9: photos in what is printed (one pull request)

### Task 7: The PDF, with the reading copy

**Files:** Create `typeset/book/{reading,photos}.typ`, `server/clcbook/exports/photos.py`. Modify `exports/{book,typesetting,draft,routes,index}.py`, `typeset/book/{text,draft,index}.typ`, a migration for the new kind of export, the Export page. Test: unit, integration.

- A new kind "Reading copy": letter size, single-spaced, one-sided, a title page, photos printed. The editing draft has a labeled box with the caption instead.
- Before the PDF is made, each photo is written once for the largest place that it has, at 300 dots per inch, or as sharp as it is. A photo that cannot be read becomes the box, and the export says so.
- Photo list: "Photo list" can be switched on for the whole book and made by itself; after the contents; each with its caption and page. A person in a photo gets that page in the index in italics, by the published name if those are printed.
- Before the export: photos without a caption, too small for their size, removed, or whose caption has the real name of someone with a published name.

- [ ] Tests first: Review Focus 5 in each look, the pages looked at as pictures; 300 photos in one book within the memory that the guide names. Commit.

### Task 8: The Word file

**Files:** Modify `server/clcbook/word/{writer,model}.py`, `exports/word_file.py`. Test: unit; what is written is read back by the own reader.

A photo with its size, words for those who cannot see it (its caption), a caption in Word's own style that stays with it, and a photo list that Word can update. Files at 220 dots per inch, so that the document can be sent.

- [ ] Tests first. Commit.

### Task 9: The file of everything

**Files:** Modify `exports/everything.py`, the Export page, `docs/`. Test: integration.

"Photos.csv" with every detail, and the originals under names that say what they are. As these can be many gigabytes, the page says how large it will be and has "Without the photos".

- [ ] Tests first, among them no room on the drive. Commit.

## Tasks 10 and 11: what is there already (one pull request)

### Task 10: The pictures of a Word file

**Files:** Modify `server/clcbook/transfer/{bring_in,routes,view}.py`; create `transfer/photos.py`, `web/src/transfer/ToPhotos.tsx`. Test: unit, integration, e2e.

For an import that is in the book already: a page lists its pictures with caption, credit, and whether each is sharp. "Put them in the library and in the text" makes a photo of each and puts it where it stood, found by the words around it as the index marks of a Word file are; one whose place cannot be found goes to the library only, and is named. Nothing that is written is changed. It can be undone in one step. For a new import this is part of bringing it in. "Use another file for this photo" on a photo's page gives a sharper original later, everywhere at once, and keeps the former.

- [ ] Tests first, with text that was changed since the import. Commit.

### Task 11: Photos of a person or place

**Files:** Modify `web/src/screens/Person.tsx`, `subjects/`; `subjects/in_words.py`. Test: beside each, e2e.

The page of a person, place, or thing shows its photos, with "Add photos of this person". A record that is merged brings its photos along.

- [ ] Tests first. Commit.

## At the end

- [ ] A review of all of it together by a reviewer who built none of it; `stack.sh` and `restore.sh`; all browser tests; Safari's engine for the photo pages and the editor.
- [ ] The guide: the new lines after an update, room on the drive for 2,000 photos with their copies and the backup, memory. Going back to the version before needs the backup once a chapter has a photo.
