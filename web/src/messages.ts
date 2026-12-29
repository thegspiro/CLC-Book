/** What the person reads when something is refused or fails. Each says what to do next. */

const again = "Reload the page and try again.";

export const messages = {
  // The server's codes.
  wrong_origin: "This page was opened at another address. Open the book at its usual address.",
  too_large: "That is too much to send at once. Make it shorter and try again.",
  not_found: `That is no longer there. ${again}`,
  method_not_allowed: `This page is out of date. ${again}`,
  bad_request: `This page is out of date. ${again}`,
  invalid_request: `The server could not read what was sent. ${again}`,
  server_error: "Something went wrong on the server. Try again in a few minutes.",
  unavailable: "The server is not ready. Try again in a minute.",
  busy: "The server is busy. Try again in a moment.",
  other_person: "Someone else has signed in in this browser.",
  not_signed_in: "You were signed out. Sign in again to carry on.",
  not_allowed: "Your account cannot do this. Ask the person who runs the book.",
  bad_setup_link: "This setup link has been used or has expired. Ask for a new one.",
  account_disabled: "This account is turned off. Ask the person who runs the book.",
  challenge_used_or_expired: "That took too long. Try again.",
  not_verified: "Your passkey could not be checked. Try again.",
  passkey_exists: "This device already has a passkey for the book. You can use that one.",
  invalid_label: "Give the passkey a name of 1 to 80 characters, with no tabs or line breaks.",
  unknown_passkey:
    "This passkey no longer works here. Try another passkey, or use your recovery code.",
  bad_recovery_code: "That code is not right, or it has been used. Check each group and try again.",
  last_passkey: "This is your only passkey, so it cannot be removed. Add another one first.",
  not_possible: "That cannot be done here, so nothing was changed. Try another place.",
  changed_since:
    "This was changed since, so nothing was done now. Look at how it is now. Earlier versions has what was there before.",
  bad_title: "Give it a title of 1 to 300 characters, with no tabs or line breaks.",
  open_elsewhere: "This is open for writing in another place. Choose Continue here to write in it.",
  still_writing: "Someone else is writing in this. Try again when they have paused for 15 minutes.",
  being_restored:
    "Another one is being restored in this text just now. Try again when that is done.",
  moved_elsewhere:
    "This is no longer open for writing in this window. Choose Continue here to go on.",
  in_trash: "This is in the trash. Put it back to write in it.",
  bad_text:
    "The server could not accept something in this text, so it was not saved. Undo the last thing you added, then try again.",
  bad_name: "Give it a name of 1 to 120 characters, with no tabs or line breaks.",
  bad_source:
    "This is not enough to find it by. Fill in a title or a name first, or a web address if it has one.",
  source_changed:
    "This was changed in another place, so it was not saved. Press Save again to choose which is right.",
  source_removed:
    "This source was removed, so it was not saved. What you typed is still here. Put the source back first.",
  too_many_exports:
    "Ten files are not finished yet. Wait until one of them is done, or delete one.",
  file_gone: "This file is no longer on the server. Make it again.",
  // Why a PDF or a Word file was not made.
  gave_up:
    "The server stopped each of the three times it tried. Make one with only some chapters, to find the chapter it stops at.",
  took_too_long:
    "It took too long. Make it in two or more parts, with some of the chapters in each.",
  typesetting_failed:
    "Its pages could not be laid out. Make one chapter at a time to find where it stops, and look there for something unusual.",
  no_room:
    "There is no room left on the server’s drive. Delete PDFs and Word files you no longer need, or make room on the drive, then make it again.",
  no_bibliography:
    "There is no bibliography yet. It lists the sources that footnotes cite, and those marked to be listed always.",
  citations_failed:
    "The footnotes could not be put into words. Try again. If it happens again, look for a source with something unusual in it.",
  pieces_gone:
    "A chapter was deleted, or became part of another, before this was made. Look over your choice and make it again.",
  // Made by the web server in front of it.
  slow_down: "There were too many tries. Wait a minute, then try again.",
  // Made in the browser, or by something between it and the server.
  too_many_requests: "There were too many tries. Wait a minute, then try again.",
  offline: "The server cannot be reached. Check your internet connection and try again.",
  passkey_unsupported:
    "This device cannot hold a passkey. Set up a screen lock on it, or use another device.",
  passkey_wrong_address: "Passkeys do not work at this address. Open the book at its usual one.",
  passkey_failed: "Your device could not finish that. Try again, or use another device.",
} as const;

export function messageFor(code: string): string {
  return Object.hasOwn(messages, code)
    ? messages[code as keyof typeof messages]
    : messages.server_error;
}

/** The same for the outline, which is shown anew after anything that fails. */
export function outlineMessage(code: string): string {
  if (code === "not_found") return "It is no longer there. This is the outline as it is now.";
  if (code === "changed_since") return "The outline has changed since. This is how it is now.";
  return messageFor(code);
}

/** The same for the screen that makes PDFs and Word files, where a chapter that was chosen may be gone. */
export function exportMessage(code: string): string {
  if (code === "not_found")
    return "Something you chose is no longer in the book. Look over your choice and try again.";
  if (code === "bad_title") return "Make the title, the subtitle, and the author shorter.";
  return messageFor(code);
}

/** Why something in the list was not made. It does not try again by itself. */
export function failureMessage(
  code: string,
  only: "bibliography" | null = null,
  kind: "draft" | "word" = "draft",
): string {
  // It cannot be made in parts.
  if (code === "took_too_long" && only !== null)
    return kind === "word"
      ? "It took too long. Make it again when the server has less to do."
      : "It took too long. The whole book is laid out first, to find the page numbers. Make it again when the server has less to do.";
  const isKnown = Object.hasOwn(messages, code) && code !== "server_error";
  return isKnown
    ? messageFor(code)
    : "Something went wrong on the server. Make it again in a few minutes.";
}
