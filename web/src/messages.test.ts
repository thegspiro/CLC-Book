import { expect, test } from "vitest";
import { folderMessage, messages, messageFor, photoMessage, uploadMessage } from "./messages";

// Every code in the API reference, and those the app makes itself.
const codes = [
  "wrong_origin",
  "too_large",
  "not_found",
  "method_not_allowed",
  "server_error",
  "unavailable",
  "busy",
  "bad_request",
  "invalid_request",
  "not_signed_in",
  "not_allowed",
  "bad_setup_link",
  "account_disabled",
  "challenge_used_or_expired",
  "not_verified",
  "passkey_exists",
  "invalid_label",
  "unknown_passkey",
  "bad_recovery_code",
  "last_passkey",
  "not_possible",
  "changed_since",
  "bad_title",
  "open_elsewhere",
  "still_writing",
  "moved_elsewhere",
  "in_trash",
  "bad_text",
  "bad_name",
  "bad_source",
  "source_changed",
  "source_removed",
  "bad_subject",
  "subject_changed",
  "subject_removed",
  "cannot_merge",
  "note_too_long",
  "too_many_exports",
  "file_gone",
  "not_zotero",
  "locked_pdf",
  "damaged_pdf",
  "no_words",
  "too_long",
  "not_transcript",
  "reading_failed",
  "scan_failed",
  "words_changed",
  "note_changed",
  "passage_removed",
  "has_transcript",
  "file_removed",
  "recording_removed",
  "cannot_be_drawn",
  "nothing_in_file",
  "gave_up",
  "took_too_long",
  "typesetting_failed",
  "no_room",
  "no_bibliography",
  "citations_failed",
  "pieces_gone",
  "import_exists",
  "wrong_place",
  "other_file",
  "file_changed",
  "not_word",
  "old_or_locked",
  "damaged",
  "too_big",
  "not_ready",
  "brought_in",
  "not_brought_in",
  "put_back",
  "bad_answer",
  "too_late",
  "cannot_be_shown",
  "empty_file",
  "wrong_kind",
  "in_use",
  "bad_photo",
  "photo_changed",
  "photo_removed",
  "file_in_book",
  "file_in_trash",
  "file_there",
  "file_not_seen",
  "file_is_photo",
  "file_elsewhere",
  "photo_damaged",
  "photo_too_large",
  "photo_raw",
  "photo_unreadable",
  "guest_password",
  "bad_guest_password",
  "name_missing",
  "comment_missing",
  "words_gone",
  "key_used",
  "guests_only",
  "too_many_comments",
  "names_left",
  "nothing_written",
  "password_too_short",
  "password_taken",
  "too_many_passwords",
  "too_many_requests",
  "slow_down",
  "offline",
  "passkey_unsupported",
  "passkey_wrong_address",
  "passkey_failed",
];

test.each(codes)("%s has a message of its own", (code) => {
  expect(Object.hasOwn(messages, code)).toBe(true);
  expect(messageFor(code)).toMatch(/^[A-Z].*\.$/);
});

test("messages are plain", () => {
  for (const message of Object.values(messages)) expect(message).not.toMatch(/[!\u2013\u2014_]/);
  for (const code of ["busy", "unavailable"]) expect(messageFor(code)).toContain("Try again");
});

test("an unknown code still says what to do", () => {
  for (const code of ["something_new", "constructor"])
    expect(messageFor(code)).toBe(messages.server_error);
});

test("a large file has words of its own, that do not speak of Word or of a list", () => {
  for (const code of ["too_big", "no_room", "not_found", "not_ready", "other_file", "wrong_kind"]) {
    expect(uploadMessage(code)).toMatch(/^[A-Z][^!_\u2013\u2014]*\.$/);
    expect(uploadMessage(code)).not.toMatch(/Word|this list|100 MB/);
  }
  expect(uploadMessage("offline")).toBe(messageFor("offline"));
});

test("the library of photos has words of its own", () => {
  for (const code of ["not_ready", "file_gone", "not_found", "no_room"]) {
    expect(photoMessage(code)).toMatch(/^[A-Z][^!_\u2013\u2014]*\.$/);
    expect(photoMessage(code)).not.toBe(messageFor(code));
  }
  expect(photoMessage("photo_raw")).toBe(messageFor("photo_raw"));
});

test("so has the folder on the server", () => {
  const stops = ["no_room", "folder_gone", "gave_up", "server_error"];
  const files = ["still_copied", "not_allowed_to_read", "empty_file", "too_big", "wrong_kind"];
  for (const code of [...stops, ...files, "photo_not_read", "no_room_for_it", "ends_early"]) {
    expect(folderMessage(code)).toMatch(/^[A-Z][^!_\u2013\u2014]*\.$/);
    expect(folderMessage(code)).not.toBe(messageFor(code));
  }
});
