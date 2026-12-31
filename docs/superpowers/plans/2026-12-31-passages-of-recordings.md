# Passages of Recordings Implementation Plan

**Goal:** A citation of a recording says from when to when, keeps what is said there, and has private notes about it.

**Architecture:** A passage is a row of its own (`source_passages`, migration `0020`), which belongs to a recording, or to a transcript that stands alone. The footnote is not told of it: it cites the times as before, now as `12:34–13:10`, and the passage of a footnote is the one with its source and its times. So the shape of a text does not change, and an older release can still open and save every chapter.

## Decisions

- **Whole seconds.** A passage begins with the second in which its first line begins, and ends with the one in which its last line ends. The lines in it are those whose middle is in it.
- **The words are a copy.** It stays when the transcript is corrected. The screen says that they differ, and copies them again when asked. They are never replaced with nothing.
- **Notes are private.** Admins and contributors see them. No reviewer, guest, or reader is told of them, and no PDF or Word file has them. They are in the file of everything, in a text of their own.
- **Notes are compared with what was seen**, as corrections are, so two windows cannot lose each other's words. What is typed and not saved is kept in the browser.
- **Another time in a footnote** offers to keep that passage as well, with a copy of the notes of the one it overlaps most. Nothing is moved, as another footnote may cite the first.
- **The same times are kept once.** Citing them again leads to the same passage. A recording and its transcript count as one.
- **Removing:** an admin, or whoever made it. It can be put back, also later: whoever can remove it finds it below the others.

## Tasks

- [x] The table, its migration both ways, the routes, and the file of everything.
- [x] The page of a recording: cite a range, mark one while listening, play it to its end, the list.
- [x] The footnote: Play stops at the end, the words and notes, and keeping them for one from before.
- [x] The guides, the restore test, every suite, and a review.
