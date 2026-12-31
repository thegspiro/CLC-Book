/** What the person reads when something is refused or fails. Each says what to do next. */

import type { Only, Pdf } from "./exports/types";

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
  nothing_left:
    "Nothing was replaced, because a title or a footnote would have no words left. Take the tick away from that place, or change it by hand.",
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
  bad_subject:
    "The server could not accept something in this. Look over its names, facts, and notes, then try again.",
  subject_changed:
    "This was changed in another place, so it was not saved. Press Save again to choose which is right.",
  subject_removed:
    "This was removed or merged into another, so it was not saved. What you typed is still here. Put it back or take it apart again first.",
  cannot_merge:
    "These two cannot be merged as they are now. One of them may have been removed or merged in another place, or together they would have more than 50 other names. Look at both of them again.",
  cannot_link:
    "A family link is between two different people. One of these two may have been changed, removed, or merged in another place. Look at both of them again.",
  link_exists:
    "These two have a link with other words already. Take that one off first, then add this one.",
  parent_circle:
    "Someone would then be a parent of their own parent, directly or through others, so nothing was changed. Take off the parent or child link that is wrong on one of their pages, then try again.",
  note_too_long:
    "Together, their private notes are longer than there is room for. Shorten the notes of one of them first.",
  facts_too_long:
    "Together, these two have more facts than there is room for, or their longer texts are too long. There is room for 200 facts. Shorten what one of them has first.",
  too_many_exports:
    "Ten files are not finished yet. Wait until one of them is done, or delete one.",
  file_gone: "This file is no longer on the server. Make it again.",
  // Why a PDF, a Word file, or the file of everything was not made.
  gave_up:
    "The server stopped each of the three times it tried. Make one with only some chapters, to find the chapter it stops at.",
  took_too_long:
    "It took too long. Make it in two or more parts, with some of the chapters in each.",
  typesetting_failed:
    "Its pages could not be laid out. Make one chapter at a time to find where it stops, and look there for something unusual.",
  no_room:
    "There is not enough room on the server’s drive. Delete files you no longer need from this list, or make room on the drive, then make it again.",
  no_bibliography:
    "There is no bibliography yet. It lists the sources that footnotes cite, and those marked to be listed always.",
  no_index:
    "There is no index yet. It lists the people, places, and things that are tagged in the book, but not those that are only a passing mention.",
  no_photos: "There is no photo in the book yet, so there is nothing to list.",
  citations_failed:
    "The footnotes could not be put into words. Try again. If it happens again, look for a source with something unusual in it.",
  pieces_gone:
    "A chapter was deleted, or became part of another, before this was made. Look over your choice and make it again.",
  // Bringing in a Word file.
  import_exists:
    "Another Word file is being brought in already. This is how far it is. To send yours, choose Send another file.",
  wrong_place: "The file did not arrive in order. Try again, and it goes on from where it was.",
  other_file:
    "This is not the file that was begun. Choose the same one again, or send this one from its beginning.",
  file_changed:
    "The file could not be read from your device any more. It may have been moved, or saved again. Choose it once more.",
  not_word:
    "This is not a Word file. A Word file has a name that ends in .docx. Choose that one, and send it.",
  old_or_locked:
    "This file is in the format that Word used before 2007, or it opens only with a password. Open it in Word, take off the password if it has one, choose Save As, and pick Word Document (.docx). Then send the new file.",
  damaged:
    "Something in this file is broken, so it cannot be read. Open it in Word, save it under a new name, and send the new file.",
  too_big:
    "This file is too big. It can have up to 100 MB. In Word, choose Compress Pictures and save it under a new name, then send that one. Keep your original.",
  not_ready: "The file is not read yet. Wait a moment. If this stays, reload the page.",
  brought_in: "The book was brought in meanwhile, so nothing here can be changed any more.",
  not_brought_in: "This is not in the outline, so there is nothing to take out.",
  put_back:
    "Some of these chapters were put back from the trash, so the book would be there twice. Take it out again first, then bring it in.",
  bad_answer:
    "The server could not accept one of your answers, so that one is not kept. The others are. Look at it again, and choose anew.",
  // Made here, when the answers of this window have no file any more.
  too_late:
    "The book was brought in, or another file was sent, from another window. What you decided last in this window was not kept.",
  cannot_be_shown: "A browser cannot show this kind of picture. It is kept all the same.",
  // Texts and recordings that belong to a source. More of these are in attachedMessage.
  locked_pdf:
    "This PDF opens only with a password. Open it on your computer, save or print it as a new PDF without one, and send that.",
  damaged_pdf:
    "Something in this PDF is broken, so it cannot be read. Open it on your computer, save or print it as a new PDF, and send that.",
  no_words: "There are no words in this file.",
  too_long: "There are too many words in this file. Divide it into two or more, and send each.",
  not_transcript:
    "This is not a transcript with times. In the program that made it, save it as an SRT or VTT file, and send that.",
  reading_failed: "The server could not read it.",
  scan_failed:
    "The program on the server that reads scans does not work. The person who runs the server can see why in its log.",
  words_changed: "Somebody corrected this meanwhile. Reload the page to see what it says now.",
  note_changed: "Somebody changed these notes meanwhile. Reload the page to see what they say now.",
  passage_removed: "This passage was removed meanwhile, so nothing in it can be changed.",
  has_transcript: "This recording has a transcript already. Remove that one first.",
  recording_removed:
    "The recording that this belongs to was removed meanwhile. Press Close, then add the transcript again.",
  file_removed: "This file was removed meanwhile, so nothing in it can be changed.",
  cannot_be_drawn: "This page cannot be shown.",
  // Sending a large file: a photo, a scan, or a recording.
  empty_file: "There is nothing in this file. Look at it on your device, then choose another one.",
  wrong_kind: "This is not a kind of file that can be used here. Choose another one.",
  in_use: "This file is used in the book already, so it stays.",
  bad_photo:
    "The server could not accept something in this. Look over the date, the people, and the place, and whether one of the texts is very long, then try again.",
  photo_changed:
    "This photo was changed in another place, so it was not saved. Press Save again to choose which is right.",
  photo_removed:
    "This photo was removed, so it was not saved. What you typed is still here. Put the photo back first.",
  // Another file for a photo.
  file_in_book:
    "This file is another photo of the library, and that one is in the book itself. So it keeps its file, and nothing was done. To have it here, take this photo out of the text and put that one in.",
  file_in_trash:
    "This file is another photo of the library, and that one stands in a chapter that is in the trash. The chapter would come back without it, so nothing was done. Delete the chapter for good first, or put it back and take that photo out of it.",
  file_is_photo: "This file is another photo of the library, so nothing was done. Try again.",
  file_there: "Your photo has this file already, so there is nothing to change.",
  file_not_seen: "The server has not looked at this file yet, so nothing was done. Try again.",
  file_elsewhere:
    "Another photo was given this file, or the one that would be put back, meanwhile. So nothing was done.",
  // Why a photo is in the library and cannot be shown.
  photo_damaged:
    "This photo cannot be shown, because its file is damaged. If you have another copy of it, add that one.",
  photo_too_large:
    "This photo is too large to be shown here. Its original is kept. Perhaps the server only had too much else to do: then try again. If that does not help, make a smaller copy of it, and add that one.",
  photo_raw:
    "This is a raw file from a camera, which cannot be shown. Save it as a JPEG or a TIFF on your computer, and add that one.",
  photo_unreadable:
    "The server cannot read the original of this photo on its drive just now. It is tried again by itself. If it stays like this, see whether the drive is there, or add the same file again.",
  // Made here, of a file that was to be one from Zotero.
  not_zotero:
    "Sources cannot be read from this kind of file. In Zotero, open the File menu, choose Export Library, and under Format choose CSL JSON. Then choose the new file here.",
  nothing_in_file:
    "There is nothing in this file. In Zotero, see whether your library has sources in it, then export it again and choose the new file here.",
  // For readers without an account.
  guest_password: "Type the password you were given to read it.",
  bad_guest_password:
    "That password does not open anything here. Check each word and try again, or ask the person who gave it to you.",
  // What guests write about it.
  name_missing: "Type your name first.",
  comment_missing: "Type your comment first.",
  words_gone: "This page was published again just now. Press Send once more.",
  key_used: "This was not sent, as another comment got in its way. Press Send again.",
  guests_only: "Comments can no longer be sent for this page. What you typed is still here.",
  too_many_comments:
    "No more comments can be sent for now. What you typed is still here. Try again tomorrow.",
  // Publishing parts of the book, and the passwords for guests.
  names_left:
    "Something that could give a real name away is left. Fix each place, or tick “This is fine” beside it.",
  nothing_written: "Nothing is written here yet, so there is nothing to publish.",
  password_too_short: "Make it longer: at least 12 characters, not counting extra spaces.",
  password_taken: "You have this password already. Choose another one.",
  too_many_passwords:
    "You have 20 passwords that work, which is the most. Cancel one of them first.",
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

/** The server may have heard it all the same. "unavailable" is said by what stands before it. */
export const isUnanswered = (code: string) => code === "offline" || code === "unavailable";

/** What is said when a file was asked for, such as "PDF", and there is none in the list for it. */
export function notBegunMessage(name: string, code: string): string {
  if (isUnanswered(code))
    return `No answer came, so it is not known whether the ${name} was begun. Look under Your files first. If it is not there, make it again.`;
  return `The ${name} was not begun. ${exportMessage(code)}`;
}

/** Why something in the list was not made. It does not try again by itself. */
export function failureMessage(
  code: string,
  only: Only | null = null,
  kind: Pdf["layout"] = "draft",
): string {
  // The two Word files in it are of all there is, so the way to the place is a smaller one.
  if (code === "gave_up" && kind === "everything")
    return "The server stopped each of the three times it tried. Make a Word file with only some chapters or loose pieces, to find the one it stops at. It can be one that was set aside too.";
  if (code === "typesetting_failed" && kind === "everything")
    return "One of the Word files in it could not be made. Make a Word file of one chapter or loose piece at a time to find where it stops, and look there for something unusual. It can be one that was set aside too.";
  // It cannot be made in parts.
  if (code === "took_too_long" && (only !== null || kind === "everything"))
    return kind === "word" || kind === "everything"
      ? "It took too long. Make it again when the server has less to do."
      : "It took too long. The whole book is laid out first, to find the page numbers. Make it again when the server has less to do.";
  const isKnown = Object.hasOwn(messages, code) && code !== "server_error";
  return isKnown
    ? messageFor(code)
    : "Something went wrong on the server. Make it again in a few minutes.";
}

/** The same for the screen that brings in a Word file. */
export function importMessage(code: string): string {
  if (code === "no_room")
    return "There is no room left on the server’s drive. Make room there, or ask the person who runs the server, then try again. Nothing was lost.";
  if (code === "gave_up")
    return "The server stopped each of the three times it tried to read this file. Open it in Word, save it under a new name, and send the new file.";
  if (code === "server_error")
    return "Something went wrong on the server. Try again in a few minutes. If it happens again, open the file in Word, save it under a new name, and send that one.";
  if (code === "bad_text")
    return "One of the chapters has something in it that the book cannot hold, so nothing was brought in. Look under Also found whether a footnote is too long. If not, ask the person who runs the server.";
  if (code === "not_found")
    return "This was changed in another window. Reload the page to see it as it is now.";
  return messageFor(code);
}

/** The same for the texts and recordings that belong to a source. */
export function attachedMessage(
  code: string,
  kind: "text" | "recording" | "transcript" | null = null,
): string {
  switch (code) {
    case "file_gone":
      return "The file is no longer on the server. It may still be in the backups.";
    case "no_room":
      return "There is no room left on the server’s drive. Make room there, or ask the person who runs the server, then try again.";
    case "gave_up":
    case "took_too_long":
      return "The server took too long with it. Divide it into two or more files, and send each.";
    case "too_large":
      return "That is too much for one page. Make it shorter.";
    case "wrong_kind":
    case "too_big":
      return kind === null ? messageFor(code) : isNoSuch[code][kind];
    default:
      // With a kind, it is one that is being sent.
      return kind === null ? messageFor(code) : uploadMessage(code);
  }
}

const isNoSuch = {
  wrong_kind: {
    text: "A text can be a PDF, a Word file (.docx), or plain text (.txt). Save it as one of these, and send that.",
    recording:
      "A recording can be an MP3, M4A, WAV, FLAC, or OGG file. Save it as one of these, and send that.",
    transcript:
      "This is not a transcript with times. In the program that made it, save it as an SRT or VTT file, and send that.",
  },
  too_big: {
    text: "This file is too big. A text can have up to 200 MB. Divide it into two or more, and send each.",
    recording:
      "This file is too big. A recording can have up to 2 GB. Save it as an MP3 or M4A file, which is much smaller, and send that.",
    transcript: "This file is too big for a transcript. One can have up to 5 MB.",
  },
};

/** The same for the screen that brings in sources from Zotero. */
export function zoteroMessage(code: string): string {
  if (code === "too_big")
    return "This file is too big. It can have up to 100 MB. In Zotero, export one collection at a time, and bring in each file by itself.";
  if (code === "bad_source")
    return "The server could not accept something in these sources. Choose the file again and bring in only a few at a time, to find the one it stops at.";
  return messageFor(code);
}

/** The same for a photo, a scan, or a recording that is being sent. */
export function uploadMessage(code: string): string {
  if (code === "too_big")
    return "This file is bigger than can be taken here. Make a smaller copy of it and send that one. Keep your original.";
  if (code === "no_room")
    return "There is no room left on the server’s drive. Make room there, or ask the person who runs the server, then try again. What is in the book already is safe.";
  if (code === "not_ready")
    return "This file has not arrived yet. Wait until it has, then try again.";
  if (code === "not_found")
    return "The server does not have this file any more. Choose it on your device again, and send it once more.";
  if (code === "other_file") return "This file was changed while it was being sent. Send it again.";
  if (code === "server_error")
    return "Something went wrong on the server with this file. The others are sent all the same. Try this one again in a few minutes.";
  return messageFor(code);
}

/** The same for the library of photos. */
export function photoMessage(code: string): string {
  if (code === "not_ready") return "This photo is still being prepared. Wait a moment.";
  if (code === "file_gone")
    return "The original of this photo is not on the server’s drive. Add the same file again, and it is back.";
  if (code === "not_found")
    return "This photo is not in the library. Reload the page to see what is there now.";
  if (code === "no_room")
    return "There is no room left on the server’s drive, so photos cannot be prepared. Make room there, or ask the person who runs the server. Then it goes on by itself. The originals are safe.";
  return messageFor(code);
}

/** Of photos that stand in the folder on the server: why it stopped, or why one was left out. */
export function folderMessage(code: string): string {
  switch (code) {
    case "no_room":
      return "There is no room left on the server’s drive, so it stopped. What was taken in is safe. Make room there, then try again.";
    case "no_room_for_it":
      return "It is larger than the room that is left on the server’s drive. The others go on without it. Make room there, then take it in.";
    case "folder_gone":
      return "The folder for photos is not there any more, or it is empty, so it stopped. What was taken in is safe. If it is on another drive, see whether that is there, then try again.";
    case "ends_early":
      return "It was taken in, but it ends too early, as when a copy was broken off. If you have the whole file, copy it into the folder again under the same name.";
    case "still_copied":
      return "It was still being copied, or it is gone. If it is there, it is taken in the next time.";
    case "not_allowed_to_read":
      return "The book may not read it. The installation guide has a command that changes this.";
    case "empty_file":
      return "There is nothing in this file.";
    case "too_big":
      return "It is larger than 500 MB.";
    case "wrong_kind":
      return "It is no photo, or of a kind that cannot be used here.";
    case "photo_not_read":
      return "The server’s drive could not read it.";
    case "gave_up":
    case "server_error":
      return "Something went wrong on the server, so it stopped. What was taken in is safe. Try again.";
    default:
      return messageFor(code);
  }
}

/** The same for a guest who comments. */
export function commentMessage(code: string): string {
  if (code === "not_found")
    return "This page was taken down, so your comment was not sent. What you typed is still here, and you can copy it.";
  if (isUnanswered(code))
    return "No answer came, so it is not known whether your comment arrived. What you typed is still here. Press Send again in a moment. It does not arrive twice.";
  if (code === "invalid_request" || code === "bad_request" || code === "method_not_allowed")
    return "The server could not accept this comment. What you typed is still here. Copy it, then reload the page and try again.";
  return messageFor(code);
}

/** The same for the screen on which parts of the book are published. */
export function sharingMessage(code: string): string {
  if (code === "not_found")
    return "This is no longer in the book, or it is in the trash. Look at the Sharing screen for what is there now.";
  if (code === "invalid_label")
    return "Say who it is for in 1 to 80 characters, with no tabs or line breaks.";
  return messageFor(code);
}
