# CLC Book writing platform: design for approval

Approved by Gabriel on 2026-12-27. This is the repository copy of the design document. Sharing with guests and the public was added afterward at Gabriel's request, and its details are still proposals. On 2026-12-28 these were added at his request, again with proposed details: loose pieces, research pages, parts of the book, one layout that drives every export, book looks, Word export, what his Word file holds, and source texts and recordings. On 2026-12-30 he moved suggested changes from a Word file up from a later stage.

This is a private website, running on your own server, where you write the church history from first draft to print-ready PDF. It keeps your footnotes, bibliography, index, and photo list correct while you write. Nothing gets built until you approve this design.

You set the requirements. How to meet them is mostly my proposal, and the choices you are most likely to want to change are marked (my call). Comment on anything here, or tell me in the thread.

## Decisions that are yours

If you agree with a proposal, you don’t need to do anything except approve the design.

| Decision | What I propose | Why it matters |
| --- | --- | --- |
| 1. How contributors work | They edit chapters directly. One person edits a chapter at a time, and you can undo anything they change. | Two people typing in the same paragraph at once, as in Google Docs, is a much larger build. |
| 2. What guests see | Only the chapters or sections you share, and only the version you publish. Later edits stay hidden until you publish again. | The alternative is that guests see your edits live, including half-finished sentences. |
| 3. How other people sign in | Contributors and reviewers use a passkey, set up from an invitation link you send. Guests use a shared password that you can cancel. | A shared password is easy for guests on any device, but it can be passed around. You see how often each one is used. |
| 4. Book size, and color or black-and-white photos | 6 × 9 inches, black-and-white inside. Both are settings you can change later. | The printer’s rules and price depend on these. I need the real answer before the print layout is finished, not before we start. |
| 5. Where the photos are now | Copy them into a folder on the server and the platform takes them in from there. | If you already have captions in a spreadsheet or inside the photo files, I would bring those in too. |

Your Word file has arrived. What I found in it is under “Bringing in your Word file.”

## Purpose and limits

The tools you tried were built for novels, which have no sources or index, or for scientific papers, which are not laid out like books. A church history needs a comfortable place to write, a scholar’s citations and index, and a printed book at the end.

Goals

- Write and revise the whole book in one place, from a computer, tablet, or phone.
- Cite a source in a few clicks, and have Chicago footnotes and the bibliography follow automatically.
- Tag people, places, and things under any name you use for them, and get one correct index.
- Place captioned photos in the text, and get a photo index with page numbers.
- Produce three PDFs, and Word copies, from the same manuscript whenever you want them.
- Let other people read and respond without giving them control of the book.

Not included

- Cover design. Printers take the cover as a separate file.
- An e-book.
- Several people typing in the same chapter at the same moment.
- Writing with no internet connection. A dropped connection will not lose your work, but starting offline is not supported. This is also so for the book as an app on a phone, tablet, or computer, which is the same site in a window of its own.
- A drawn family tree chart, or storage for scanned documents.

What would make this a failure, even if everything works

- You lose writing, or stop trusting that it is saved.
- A footnote or index entry is wrong and nothing warned you.
- The book is trapped inside the platform. You can download everything at any time as a Word file, your photos, and a source list that Zotero can read (my call).
- Tagging and citing interrupt your writing so much that you stop doing them.
- Someone sees a chapter you had not shared.

## Approaches considered

You chose the first of these three.

| Approach | Strength | Weakness |
| --- | --- | --- |
| A custom web app for this book (chosen) | Does everything you listed in one place, on every device | The most work to build |
| Adapt an existing open-source writing tool | Less to build at first | The index, photo index, and guest comments would be bolted onto a tool made for novels or papers |
| Text files and a PDF script | Simple and sturdy | You would type codes, it is awkward on a phone, and there are no accounts or comments |

## The main screens

Six areas sit in a menu that is the same everywhere: Write, Sources, People and places, Photos, Comments, and Export. You also have a Settings area for viewing, accounts, backups, and book details.

The screen mockups show these areas in light, dark, and high contrast. The names, text, and photos in them are made up.

### Write

The chapter list is on the left, the page is in the middle, and details of the one thing you are working on are on the right. The page looks like a Word document. Three buttons do the history work: Cite, Tag, and Photo.

- The chapter list opens to show sections and topics. Click one to jump to it, or drag it into a new order. Title page, preface, and appendices have their own places.
- The right panel follows your cursor and shows one thing at a time: the tagged name, footnote, photo, or comment you are on. It never lists everyone mentioned on the page. On plain text it shows the current section.
- Each side panel has a Hide button. When a panel is hidden, a button above the page brings it back. A hidden panel stays hidden until you bring it back, and each device remembers your choice.
- Your work saves by itself every few seconds, and the screen always shows whether it is saved. If the connection drops, your typing stays on that device and is sent when it returns.
- Earlier versions of each chapter are kept. You can compare them, restore one, or give one a name such as “before the March review.”
- If a chapter is open on your computer and you pick up the tablet, the tablet offers Continue here. An old window can never overwrite newer work.
- On a phone, the side panels become pop-up sheets. The phone is meant for reading, small edits, comments, and adding photos. Long writing sessions suit a computer or tablet better (my call).

### Writing, Editing, and Focus

The writing screen has three views, and you switch between them with one click.

- Writing is the usual view, with the toolbar and side panels.
- Focus hides the menu, the toolbar, and both panels, and leaves only the page. Comment marks are hidden too. Press Escape or Leave focus to go back.
- Editing shows your own marks beside the text, so you can go through a chapter and judge what is there. You can still change the words in this view.

You have three marks for the writing itself. Claims that need a source have their own mark, described under Footnotes. All of these are separate from comments, and from the status that says a section is ready for review.

| Mark | What it means | Where you see it |
| --- | --- | --- |
| Come back | You stopped here and it is not finished | In every view, and in a list under the chapters |
| Re-edit | It is written, but needs another pass | In the Editing view |
| I like this | Keep it as it is | In the Editing view |

The rest of these are my calls:

- Stop here adds a Come back mark at your cursor, even in Focus, with room for a short note on what is left to do.
- Each mark can cover a few words, a paragraph, or a whole section. Click a mark in a list to jump to it, and remove it when you are finished.
- The outline shows how many places in each section you need to come back to.
- Only people who can edit the chapter see the marks. Reviewers and guests do not.
- These three marks never print. The list of checks before you make a PDF says how many places are still marked Come back or Re-edit.

### Outline

The outline shows the whole book on one screen, and it opens from the top of the chapter list. The book is made of parts, chapters, sections, and topics, where a topic is a smaller heading inside a section. Parts and topics are optional.

- Move anything. Drag a topic to another section, or a section to another chapter. On a phone or tablet you can also use a Move to menu. Its text, footnotes, photos, tags, and comments all go with it, and the footnotes renumber.
- Reshape as you go. You can add, rename, split, or combine pieces, or turn a topic into a section or a section into a chapter.
- See where things stand. Chapters and sections carry a status: not started, drafting, ready for review, or done. Each piece also shows its word count and can hold a private planning note that never prints (my call).
- Set aside holds pieces you have cut but may want later. They stay out of every PDF (my call).
- Mistakes are easy to reverse. Every move can be undone, and deleted pieces stay in a trash folder for 30 days.

A contributor can rearrange the pieces inside a chapter. Only you can move, add, or delete whole chapters and parts, or move pieces between chapters (my call).

A subject that runs through several chapters, such as “missions,” is handled by tagging instead. Its record lists every passage about it, wherever it appears in the book.

### Loose pieces

You asked for a way to write an article or a section before you know where it belongs. Loose pieces is a list below the chapters for exactly that. The details are my proposal.

- A loose piece is a full page of writing. It can have footnotes, tags, photos, and your marks, just like a chapter.
- When you know where it goes, drag it into a chapter as a section, or make it a chapter of its own. Everything in it goes along, and the footnotes renumber.
- Loose pieces stay out of the book until you place them. You can export one by itself at any time.
- Set aside is different: it holds writing you have taken out of the book.

### Finding words

Gabriel chose this on 2026-12-29, with replacing. The details are my proposal.

- Find in the book is above the chapter list and on the outline. It looks through every chapter, title, and footnote, and what is loose or set aside, but not the trash, earlier versions, or private notes.
- Part of a word is enough. Capitals, accents, and the style of quotation marks make no difference, unless Match capitals or Whole words only is ticked.
- Each place is shown with the words around it, in the order of the book. Pressing one opens the chapter there with the words highlighted, and Back returns to the same place in the list.
- Only an administrator can replace. Every place shows what it will say before anything is changed, and can be left out. New words keep the capitals and the bold or italic of the old ones.
- Replacing is one step, however many chapters it touches: all of it is done or none, and one Undo takes it all back. If a chapter was changed after the search, nothing is replaced. If one was written in after the replacing, Undo is refused, and earlier versions still have the old text.
- The texts are read at each search. Nothing is stored for it, so the database stays as it is.

### Sources

This is a searchable list of every book, article, newspaper, letter, sermon, interview, church record, archive item, and website you use. Each one has a form with the right fields for its type, a preview of its footnote and bibliography entry, and a list of every place you cite it. Sources can also be brought in from Zotero.

### Photos

The photo library shows a wall of thumbnails that you can search and filter, including “not used yet” and “missing a caption.” You can select many photos and fill in a date, place, or credit for all of them at once.

### Comments

Every comment from every chapter is in one list, newest first, and each links to its passage. You can reply, or mark it as dealt with.

### Export

Pick a layout, pick the whole book or certain chapters, and press Make PDF. Past PDFs stay listed with their dates. Before a print export, a checklist warns you about problems such as uncertain citations, photos too small to print well, or missing captions.

You choose one book layout for the whole project, and everything you export follows it, including the page numbers in the contents, index, and photo list. You can change the layout at any time, and the numbers update the next time you export. You can also pick a different layout for a single export.

Each export can be a PDF or a Word file, and can hold the whole book, certain chapters, or one element such as the index alone.

### Look and feel

The screens should be calm and quiet, so that your words and photos are what you notice. This draws on the three design guides you shared, and how I use each is my call.

| Guide | How I use it |
| --- | --- |
| Struq | The main guide for every screen. Its app section is written for working tools with lists, side panels, and documents. |
| Singularity UI | The guide for the manuscript page, forms, and small details, and a source of checks for readable contrast and phone layouts. |
| MotionSites | Not used for the platform. It makes cinematic marketing pages with video and scrolling effects, which would get in the way of writing. It could suit a public page promoting the finished book. |

These are the rules I took from them:

- The page reads like a book. The manuscript is set in a book typeface at a comfortable line length of about 65 characters. Menus and panels use a plain, smaller typeface.
- Color means something. One accent color marks only what needs you, such as a new comment or an unconfirmed footnote. Nothing is shown by color alone.
- One main button per screen, always in the same place. Delete is kept well away from Save.
- Nothing jumps. Text and buttons stay put while things load or save, and there is no decorative animation.
- Undo comes first. Everyday actions happen at once and can be undone. Only permanent ones ask you to confirm.
- Light, dark, and high contrast versions, with large touch targets on the tablet and phone. Every screen is checked at phone, tablet, and computer sizes before you see it.

I depart from Struq in one place. It shows a save message only when saving fails, but here the screen always tells you that your work is saved.

### Viewing settings

You choose how the app looks under Settings, Viewing. There are three color schemes, and each one covers every screen:

- Light: dark text on white, for a bright room.
- Dark: pale text on near-black, for the evening.
- High contrast: black on white with heavy outlines, no gray text, and a yellow highlight on whatever is selected.

The rest of these are my calls:

- Each person picks their own scheme, and each device remembers its own choice. Your tablet can be dark while your computer stays light.
- An optional switch lets the app change between light and dark when the device does.
- The text size while writing can be made smaller or larger on the same page.
- None of this changes the PDFs, which always print in their own colors.

## How the history tools behave

### Footnotes and bibliography

Press Cite, type a few letters of the author or title, choose the source, and add a page number. The footnote appears, correctly numbered and formatted.

The Cite button offers three choices:

| Choice | Use it for | How it appears |
| --- | --- | --- |
| Cite a source | Something you can back up | A numbered footnote, plus the bibliography |
| Source needed | Something you believe but cannot cite yet | A question mark in the text, with no number |
| Explanatory note | Describing or explaining something in your own words | A numbered footnote |

A Source needed mark holds the place until you find the source. The details here are my calls:

- It can hold a note on what you suspect and where to look. Choosing a source turns it into a proper footnote in the same spot.
- The Sources area lists every claim that still needs a source, so you can work through them together. The Editing view counts them with your other marks.
- The mark prints as “[source needed]” in the editing draft. It is left out of the reading copy and the print-ready book, and you are warned before you make either one.
- A footnote can hold several sources, your own remarks, or both.
- Numbers start again at 1 in each chapter, and update when you add, move, or delete text.
- The first citation in each chapter is given in full, and later ones in the short form (my call). Chicago prefers the short form to “ibid.,” so “ibid.” is not used.
- The bibliography lists every source you cite, plus any you mark as “include even if not cited.”
- Correcting a source once corrects it in every footnote.
- The format follows the current 18th edition of the Chicago Manual (my call). The 18th edition made small changes, such as no longer requiring the place of publication for books. If you or a publisher need the 17th, it is a setting.

### Source texts and recordings

You agreed to attach the full text of a source to its entry, and asked to hear the part of a recording that you cite. The details are my proposal.

- Texts. Attach a PDF, a Word file, or plain text to a source, such as an issue of Family News. If the printed page numbers differ from the file’s own, you set the difference once.
- Scans. The scanned page sits beside its text, so you can check a quote. If a scan has no text, the platform can read it for you and you correct the result (my call).
- Recordings. Attach the audio and a transcript you made elsewhere, as an SRT or VTT file. These are the two common formats that carry time codes. Click any line to hear it.
- Search. One search covers every attached text and transcript.
- Cite from a passage. Select the words and press Cite. The page number, or the start and end time in the recording, is filled in for you.
- Hear a footnote. A footnote that cites a recording has a Play button on the writing screen. It starts a few seconds before the cited time and stops at its end.
- Passages. You asked for this on 2026-12-31. What is said between the two times is kept with the citation, as a copy that stays when the transcript is corrected, beside your own notes about it. The notes are never printed. You can also mark a passage while you listen and save it for later. For a time that is typed into a footnote, one button keeps its words.
- Fixing a transcript. You can correct its wording here, and the times stay attached. The file you uploaded is kept as it was.
- These files are only for you and contributors, and are part of the nightly backup. Recordings can be large, so the backup folder needs room for them. They never appear on guest or public pages.

This arrives with the photos in stage 3, because both need the same handling of large files. Citing a time in a recording already works in stage 1.

### People, places, and things

Each person, place, or thing has one record: the name as it should appear in the index, any other names you use, and private notes. “Things” covers organizations, events, ministries, publications, and subjects.

- To tag, select the words and press Tag. The platform suggests matching records, or you create one on the spot.
- The C.J. Mahaney record can list “Mahaney” and “C.J.” as aliases. Tagging any of the three leads to one index entry, and your text keeps the wording you wrote.
- Find mentions searches the book for a record’s names and shows each untagged one for a yes or no. It never tags by itself, because “C.J.” or a shared surname could be someone else.
- Duplicate records can be merged, and every tag follows.

### Research pages

You asked to keep more about each person, place, and thing than the book will use, to link families, and to see the photos a person is tagged in. Each record therefore has a research page. Which facts it holds is my proposal.

| Page for | What it can hold |
| --- | --- |
| A person | Birth and death, roles with their years, family, a biography, notes |
| A place | Address, dates in use, what it was used for, history, notes |
| A thing | What kind it is, dates, description, where it is now, notes |

- Family links go both ways. If you link a parent to a child, both pages show it, and each name opens that person’s page. A relative who is not in the book can have a page too.
- A person’s page shows every photo they are tagged in, and every passage that mentions them.
- Any fact can point to the source it came from. Dates can be approximate.
- Every field is optional.
- Research pages never print, and reviewers, guests, and the public never see them. To use something in the book, you write it into a chapter.

### The index

The index is built from your tags each time you export, with the page numbers of that layout.

- A passing mention can be tagged but left out of the index.
- A longer discussion can be marked as a passage, which prints as a range such as 45–47.
- A tag can carry a subheading, such as “early ministry,” so an important person does not end up with a long string of bare page numbers.
- An alias can also print as a pointer, such as “see Mahaney, C.J.”
- Tags inside footnotes are indexed with the note number, such as 45n3.

### Photos and the photo index

Each photo has a caption, credit, date (approximate dates such as “about 1978” are fine), place, people shown, and a permission note. Your original file is never altered.

- Press Photo to place one at the width of the text, at half width, or on a full page. You can change its caption for that spot without changing the library.
- The photo index lists every photo used in the book in page order, with its caption and page number (my call). It goes near the front, after the table of contents.
- If you say who is in a photo, that page also counts in the main index, shown in italics (my call).
- The platform warns you if a photo is too small to print well at the size you chose. It uses 300 dots per inch, which is what IngramSpark recommends.

## The three PDF layouts

All three come from the same manuscript, so you never keep separate copies.

|  | Print-ready book | Editing draft | Reading copy |
| --- | --- | --- | --- |
| Page | Final book size, 6 × 9 inches until you decide | Letter | Letter |
| Spacing | Single, set like a book | Double, with wide margins | Single |
| Photos | Yes, at print quality | A labeled box with the caption, to save ink | Yes |
| Pages | Left and right pages with wider inside margins, chapters starting on the right | One-sided | One-sided |
| Contents, footnotes, bibliography, photo index, index | All | All | All |
| Extras | Printer’s extra edge (“bleed”) if a photo runs off the page | Line numbers, draft date on every page | Title page |

You choose the look of the book in the platform. There will be a few to pick from, each with its own fonts, chapter openings, and page headings, and the sample chapter you liked is one of them. You see your own pages in each look before you pick.

Before you pay for a print run, order a single proof copy. Printers’ file rules differ, so I will check the print file against your printer’s rules once you have chosen one.

### Parts of the book

You asked for the standard parts of a printed book. Each one can be switched on or off for each export, and each can be exported by itself. A part exported by itself keeps the page numbers it has in the whole book.

| Front of the book | Back of the book |
| --- | --- |
| Title page | Appendices |
| Copyright page | Timeline |
| Dedication | Glossary and abbreviations |
| Table of contents | Bibliography |
| Photo list | Index |
| Foreword | About the author |
| Preface |  |
| Acknowledgments |  |

- The contents, photo list, bibliography, and index build themselves. You write the others as ordinary pages.
- The timeline starts from dated entries that you write. It is a printed page, not a research tool (my call).
- The order follows the usual one for books, and you can change it. The photo list can go at the back instead (my call).
- Your Word file also has a discography and a key people list. Those come in as appendices.

### Word files

You asked for Word export as well as PDF. How it behaves is my proposal.

- Footnotes are real Word footnotes. Headings, photos, captions, and the bibliography come along, and the contents and index are ones that Word can update.
- The Word file follows your book layout’s page size, margins, and fonts as closely as Word allows. Word breaks lines and pages in its own way, so its page numbers can differ from the PDF. Send a printer the PDF.
- A Word file is a copy. Changes made in it do not come back into the chapters that are there. A file with tracked changes can be brought in as new chapters, with the changes as suggestions.

## Bringing in your Word file

The import carries over chapters, headings, formatting, footnotes, bibliography, and any photos in the file. Then it asks you to check what it was not sure of.

- Read the bibliography. Each entry becomes a source record, split into author, title, date, and so on.
- Match each footnote. Full citations, short ones such as “Smith, History, 45,” and “ibid.” are linked to the right source.
- Show you the results in three groups: matched, probably matched, and not matched. You confirm or correct them, a screen at a time.
- Lose nothing. Until you confirm a footnote, it keeps your original wording exactly, and it still prints.

This is what I found in your file:

- 321 real Word footnotes, all typed by hand. Each keeps its place, and you confirm the source it is matched to. Notes that say “see page” become links that stay correct.
- A bibliography of about 20 sources, followed by about 50 picture credits. The credits move to the pictures they describe. Many sources in the footnotes seem to be missing from the bibliography, and the import offers to add them.
- 111 places marked “##”, your own sign for something to revisit. Each becomes a Come back mark and the signs are removed, as you asked. Words between the signs, such as “Add Picture,” move into the mark. Where “##” stands in for a missing date or number, a visible blank stays.
- Notes that say only “Verify,” with no “##”, become Source needed marks (my call).
- 171 index marks for about 30 names and subjects. They become tags when tagging arrives in the second stage. Until then the import keeps them safely.
- Nearly every picture has a caption, which comes along. Only a few pictures are sharp enough to print at their present size, so keep the original photos.

The import shows you every “##” and every footnote before anything is final.

The import can be thrown away and run again until you are happy with it. After that, the platform holds the real manuscript, and changes made in the old Word file will not carry over.

## Accounts and permissions

|  | Admin (you) | Contributor | Reviewer | Guest |
| --- | --- | --- | --- | --- |
| Read chapters | All | All | All | Only versions you publish |
| Edit text, sources, tags, photos | Yes | Yes | No | No |
| Comment on a passage | Yes | Yes | Yes | Yes |
| Suggest replacement wording | Yes | Yes | Yes | No |
| See comments | All | All | All except guests’ | Their own, and replies to them |
| Make PDFs | Yes | Yes | No | No |
| Delete chapters, restore versions, manage accounts, change settings | Yes | No | No | No |

You specified the roles, and that guests view and may comment where you can see it. The finer lines in this table are my call.

- Suggested wording appears beside the passage, and one click accepts it. This is simpler than Word’s tracked changes. What is there now: tracked changes in a Word file come in as suggestions, and in the Editing view you accept or reject them one by one, or all in a chapter. Until you do, your own words stay the text, also in a PDF. Writing suggestions in the platform itself comes with the other people.
- Comments stay with their passage as the text around them moves. If the passage is deleted, the comment is kept with the words it referred to.
- Inviting someone means creating a link in Settings and sending it to them yourself. It works once and expires after seven days. You can end anyone’s access immediately.
- If you lose your device, you can sign in with a second passkey or a printed recovery code. You set up both on the first day. A command on the server is the last resort.
- Choose the web address carefully. Passkeys are tied to the site’s address, so changing it later means everyone has to set up a new one.
- Guests see chapters and nothing else. Reviewers can also look at the source list. The photo library, unused photos, permission notes, and research pages are only for you and contributors.
- Undo covers more than chapters. Earlier versions are also kept for sources, for people, places, and things, and for photo details. Only you can merge or delete records.
- A chapter left open cannot lock you out. You can take over any chapter at any time. A contributor can take one over after 15 idle minutes. Whatever the other person had typed is saved first.

### Sharing with guests and the public

On 2026-12-30 [a design of its own](2026-12-30-sharing-design.md) took the place of this section, and Gabriel approved it. Where the two differ, that one counts: above all, nothing is published until every place where a real name could still show is fixed or ticked as fine, which replaces the list of people below, and public pages are reachable by link only, which settles the question about searches. Photos in shared parts are left for later.

You asked for portions of the book that anyone can view, and for guest viewing behind a shared password that you can cancel, with a count of how often it is used. The rest of this section is my proposal.

| Setting | Who can read it | Comments |
| --- | --- | --- |
| Private | You, contributors, and reviewers | From those people |
| Guests | Anyone with a guest password | Yes, after entering a name |
| Public | Anyone with the link, with no sign-in | No, which avoids spam |

- Each chapter or section has its own setting, and everything starts as Private.
- Publishing takes a copy. Guests and the public see that copy until you publish again, and you can take it down at any time. Someone may already have saved it.
- You can make several passwords, such as one for the family and one for the elders. Canceling one closes it at once for everyone using it, and leaves the others working.
- For each password you see how many times it has been entered, on about how many devices, and when it was last used. It does not tell you who used it.
- Repeated wrong guesses are slowed down, so a password cannot be found by trying many.
- A guest sees their own comments and your replies on the device they wrote them from.
- Before a section goes public, you see a list of the people it names and the photos it shows, with each photo’s permission note. The list of people appears once names are tagged.
- Your private marks, notes, and other people’s comments are never in a published copy. Neither are Source needed marks, and you are warned if any are there.
- Public pages ask search engines not to list them. Whether they should appear in searches is your decision.

## How it runs

### Technical choices

These are all my call. Each part runs in its own Docker container, so the same setup works on Unraid, any Linux server, or a cloud host such as AWS.

| Part | Choice | Why |
| --- | --- | --- |
| Screens | TypeScript with React | A well-supported way to build an app with this many panels. Approving this design approves React. |
| Editor | Tiptap | Free and open source, and it allows custom buttons. Its own footnote and comment features are paid add-ons, so I would build ours. |
| Server | Python with FastAPI | Good tools for documents, images, and passkeys |
| Background worker | Python | Makes PDFs, imports, and photo sizes while you keep writing |
| Database | MySQL | Holds all text and records. Every change to its structure can be reversed. |
| Citations | The Chicago style files Zotero uses | They are kept up to date by that community. The same formatter runs on screen and in the PDF, so the two always agree. |
| PDF typesetting | Typst | A real typesetting program that is small and fast. The alternative, LaTeX, has a longer record with books but is far larger and harder to maintain. |
| Word files | Our own reader and writer, in Python | A general converter such as Pandoc drops index marks, picture credits, and where “see page” leads, and does not say what it left out |

### What it keeps

- In the database: chapters and their earlier versions, sources, citations, people, places and things with their aliases and tags, photo details, comments, accounts, and a log of sign-ins and important actions.
- In a folder on your server: original photos, smaller copies for the screen, the imported Word file, and finished PDFs.

### Access and safety

- Your Cloudflare tunnel is the only way in from the internet. The database is never exposed. The address is clcbook.gabrieljspiro.com, and the tunnel points at port 1972 on your server.
- The server checks permission on every request, so a hidden chapter or photo is never sent to a guest at all.
- Passwords and keys for the system itself live in your server’s settings, never in the code.
- Cloudflare limits each upload to 100 MB on its free plan and cuts off a request after about two minutes. Large files are therefore sent in pieces, and PDFs are made in the background.

### Backups

- Every night the platform saves a full copy of the database and any new photos to a backup folder you choose.
- It keeps 14 daily and 12 monthly copies.
- Settings shows when the last backup succeeded, and you see a warning in the app if one fails.
- A restore is tested before you start writing in earnest, and the steps are written down for you.
- A backup on the same server does not protect you from fire or theft. Please have Unraid copy that folder somewhere else as well.

## Building it in stages

Each stage ends with something you can use, and you try it before the next one begins.

- Writing and sources. The editor with its three views and your marks, the outline, Word import, sources, footnotes, bibliography, loose pieces, versions, backups, and the viewing settings, with the editing draft PDF and the choice of book looks. Photos already in your Word file stay in place with their captions, and changes tracked in Word come in as suggestions to accept or reject. The full download is here too, including a Word copy with real footnotes and the bibliography. Your own passkey sign-in is here too, because the site is on the internet from the first day. You can start writing in the platform at the end of this stage.
- People, places, things, and the index. Records, aliases, tagging, Find mentions, research pages with family links, and the finished index in the PDF.
- Photos, source texts, and recordings. The library, bringing in your couple thousand photos, captions, the photos on each person’s page, the photo index, and the reading copy PDF. Also full texts, scans, and recordings with transcripts on their sources.
- Other people. Contributor and reviewer accounts, guest passwords, public sections, comments, and writing suggested wording in the platform.
- Print-ready book. The remaining front and back parts, the final layout at your chosen size, the pre-print checklist, and a check against your printer’s rules.

Tests are written with every stage. They cover footnote formatting, index page numbers, permissions, import, and restoring a backup.

### Risks

- Typesetting. Typst is newer than LaTeX, and its published release notes do not mention PDF/X, a print format some printers ask for. The first task in stage 1 is a trial chapter with long footnotes, photos, and an index. If it falls short, I switch to LaTeX before anything depends on it. If your printer needs PDF/X, a conversion step is added.
- Footnotes typed by hand. Matching may be rougher than hoped. The original wording is always kept, so the cost is your checking time and not lost notes.
- Editing on phones and tablets. Selecting text and using on-screen keyboards behave differently on each. Stage 1 is tested on your actual devices.

### Left to the builder

Exact colors, icons, and spacing on screen, within the look and feel above, the detailed database layout, how matching works inside the import, and the supporting code libraries. Anything that changes what you see, what others can see, or what gets printed comes back to you first.
