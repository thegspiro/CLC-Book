# Getting the book back

Your writing is very likely safe. Every night the server saves a copy of everything, and this guide puts one of those copies back. Take your time: nothing here deletes a backup, and before anything is replaced, the book as it is now is saved too.

You type a few commands on the server. Copy each one exactly, paste it, press Enter, and compare what you see with what is written below it. If something looks different, stop there and read [If something looks different](#if-something-looks-different).

- The server works, but the book is damaged, empty, or missing something: start at [Part 1](#part-1-on-the-same-server).
- The server is broken or gone, and you have a new one: start at [Part 2](#part-2-on-a-new-server).

## Part 1: on the same server

**1. Open a terminal on the server, and go to the platform's folder.** It is the folder that holds the file `compose.yaml`. Put its real name in place of `/path/to/clc-book`:

```sh
cd /path/to/clc-book
unset COMPOSE_FILE COMPOSE_PROJECT_NAME COMPOSE_PROFILES COMPOSE_ENV_FILES
```

The second line clears settings for `docker compose` that another program may have left in this terminal. If there are none, it does nothing. **Type both lines each time you open a terminal for the book.**

You should see: nothing, or the folder's name at the start of the line. To be sure you are in the right place, type `ls compose.yaml`. It should answer `compose.yaml`.

**2. Close the book.**

```sh
docker compose stop api
```

You should see: a line with `api` and `Stopped`. The site now says that it cannot be reached. That is right. The other parts of the book may go on running. The `worker`, which makes the PDFs, steps aside by itself.

**3. Look at the backups you have.**

```sh
docker compose run --rm restore
```

You should see: a list like this one, with your own dates.

```text
Every night, newest first:
  db-2026-12-28.sql.gz
  db-2026-12-27.sql.gz
The first of each month, newest first:
  db-2026-12.sql.gz
```

Choose the newest one from before the trouble began. If the book was still fine yesterday, that is most likely yesterday's. If you are not sure, choose the newest. You can do all of this again with another one.

**4. Put it back.** Type the name you chose in place of the one here:

```sh
docker compose run --rm restore db-2026-12-28.sql.gz
```

You should see: that the backup is tested, that a copy of the database as it is now is saved, and then a question:

```text
To go on, type the word restore and press Enter:
```

**5. Type `restore` and press Enter.** Do not close the window until it has finished.

You should see: `The backup is restored.` and `ONE STEP IS LEFT.`

**6. Open the book again.** This is the step that is left. It also brings an older backup up to date, so the book stays closed until you do it.

```sh
docker compose up -d --wait
```

You should see: lines that end in `Healthy` or `Started`, and one for `migrate` that ends in `Exited`. That one has done its work.

**7. Open the book in your browser and sign in.** Everyone was signed out, so you have to sign in again. Look at a few of your last pages.

**If a chapter is still open on the device that you wrote on last,** do not close or reload that page yet. It may hold words that are newer than the backup. Type a letter there, and sign in when it asks. The whole text of that page is then kept with the **Earlier versions** of the chapter. You can do this before or after you write on another device: a page from before the restore never writes over what is newer. If the page says that the chapter is no longer there, because it was made after the backup, press **Make a loose piece** there, so that its words are in the book again.

Passkeys and the recovery code are now those from the day of the backup. If you made a new recovery code after that day, the printed code from before is the one that works. A passkey that you removed after that day, for a lost device perhaps, is back too: remove it again in **Settings**, **Passkeys**. If you cannot sign in at all, see [If you cannot sign in](#if-you-cannot-sign-in).

**Nothing is shared any more.** After a restore every chapter and section is **Private**, every guest password is canceled, and no guest stays in. This is on purpose: the backup may be from before you took a part down or canceled a password, and neither may open again by itself. Links to shared parts show nothing for now. The comments of your guests are back with the rest. When you are ready, open **Sharing**, look at each part and publish it again. If you share with guests, make a new guest password there and send it to the people who should have it.

## Part 2: on a new server

You need two things from the old one:

- the **backup folder**, which holds the folders `daily`, `monthly` and `files`. Take all that is in it
- the **settings file**, which is named `.env`

**1. Install Docker and get the platform**, as in steps 1 and 2 of [the install guide](install.md), but stop there. Do not start it, and do not make a new setup link. Then go to the platform's folder, as in step 1 of Part 1.

**2. Put the settings file back.** Copy your old `.env` into this folder. Open it and check the three folders named in it, `DB_PATH`, `DATA_PATH` and `BACKUP_PATH`. If this server uses other places, change them. Leave `PUBLIC_ORIGIN` exactly as it was, or your passkeys will not work.

If the old `.env` is lost, make a new one from `.env.example`. The passwords in it may be new ones, but `PUBLIC_ORIGIN` must be the book's old address.

**3. Make the folders,** as in [step 4 of the install guide](install.md#4-make-the-three-folders), but only its first part. It checks that each drive is there before it makes a folder on it.

**4. Copy the old backup folder to its new place.** Put the place where your copy is now in place of `/path/to/old-backups`. Keep the `/.` at the end of it:

```sh
D=$(sh ops/setting.sh BACKUP_PATH) && sudo cp -a /path/to/old-backups/. "$D/"
```

You should see: nothing. With many pictures it can take a long time.

**5. Give two of the folders to the user that the platform runs as.** Look up the numbers after `APP_UID=` and `APP_GID=` in `.env`, and type them in place of `99:100`:

```sh
D=$(sh ops/setting.sh DATA_PATH) && sudo chown -R 99:100 "$D" && sudo chmod -R u=rwX,g=rX,o= "$D"
D=$(sh ops/setting.sh BACKUP_PATH) && sudo chown -R 99:100 "$D" && sudo chmod -R u=rwX,g=rX,o= "$D"
```

You should see: nothing.

**6. Get the platform ready, without starting it.** This takes a few minutes.

```sh
docker compose build
```

You should see: many lines, and at the end `Built` three times, for `clcbook-server`, `clcbook-web` and `clcbook-backup`.

**7. Now do steps 3 to 7 of [Part 1](#part-1-on-the-same-server).** On a new server the database is empty, so instead of saving a copy it says that there is nothing to save first. The first command also starts the database, which can take a minute or two.

**8. Point your address at the new server.** If you use a Cloudflare tunnel, set it up here as on the old one. Then turn the old server off for good, so that there are never two books. On Unraid, also let the book start by itself, as in the last part of [step 5 of the install guide](install.md#5-start-it).

## If something looks different

**`compose file ... set by COMPOSE_FILE environment variable is invalid`, `no configuration file provided`, or `couldn't find env file`.** This terminal has settings of another program, or you are not in the platform's folder. Do step 1 of Part 1 again, both lines, and then repeat the command that failed. The failed command changed nothing.

**`The book is still running, and must be stopped first.`** Do step 2 of Part 1 again, then go on where you were.

**`A PDF is still being stored.`** Nothing was changed. Wait a minute, and do the same step again. If it says so again, run `docker compose stop worker`, and then go on where you were. Step 6 starts it again.

**`This backup cannot be used.`** That one file is damaged. Nothing was changed. Choose another one from the list.

**`This backup cannot be read.`** The file is there, and may be quite well, but the platform is not allowed to open it, or its drive does not answer. Nothing was changed. If the message holds a command that begins with `sudo chown`, copy it, run it, and do the restore again. This happens when somebody copied the file by hand as another user.

**`This backup was made by a newer version`.** The platform here is older than the backup. Update it, then do the restore again:

```sh
git switch main && git pull
docker compose build
```

While the repository is public, GitHub asks nothing. If it asks for a `Username`, the repository is private, and you need a key, as in [step 2 of the install guide](install.md#2-get-the-program).

**`The file ... highest-number is damaged`.** That file in the backup folder holds one number, which keeps pages from before a restore from writing over newer words. Nothing was changed. Delete the file, and do the restore again. This one time, reload every page of the book that is still open, on every device, before you write anything new.

**`... highest-number is a folder`.** The same file, but something made a folder in its place. Nothing was changed. Move that folder out of the backup folder, and go on as for a damaged file, above.

**`The number ... could not be kept`.** The restore goes on, and your book comes back. But the platform could not write that same file, because the backup folder is full or closed to it. The line says which. Before you write anything new, reload every page of the book that is still open, on every device. If a page holds words that are not in the backup, copy them out of it first. Then make room, or do what the line says, so that the next nightly backup can be saved.

**`The next number for the texts would be ..., which is too high`.** Most likely the server's clock is wrong. Type `date` to see what it says, set it right, and do the restore again. If the clock is right, the number in the file `highest-number` in the backup folder is too high, for example because somebody changed it. Delete that file, do the restore again, and reload every page of the book that is still open, on every device, before you write anything new.

**`There are no backups in ...`** The backup folder is empty, or its drive is not connected. Check `BACKUP_PATH` in `.env`, and look into that folder: it should hold a folder named `daily`.

**`bind source path does not exist`.** A folder named in `.env` is not there. Most often its drive is not connected.

**`There is no room left on the drive`.** Make room on the drive it names, then do the same step again.

**`The writing is restored. These files are not:`** Your writing is back. Some pictures or other uploaded files could not be copied, and each is named with the reason. Their copies are still in the backup folder. Do step 6 of Part 1 to open the book. To get the files too, do what the reasons say, and then do Part 1 again with the same backup, before you write anything new.

**`The restore was not finished`.** Nothing is lost. Below that line are two commands: one tries again, and one puts the book back as it was before you began. Copy either one. Then do step 6 of Part 1.

**`The database does not start`, `dependency failed to start`, `is unhealthy`, or `The database as it is now could not be saved first`.** The database cannot be used as it is. On a new server, first wait five minutes and do the same step again: the first start can be slow. Otherwise go to [If the database does not start](#if-the-database-does-not-start).

**Step 6 ends with another error.** Read why, and do what it says:

```sh
docker compose logs --tail 20 migrate
```

**You chose the wrong backup.** Do Part 1 again with another one. What the book was like before each restore is at the end of the list, under `Saved before an earlier restore`.

## If the database does not start

Your backups are not touched by any of this. If you open a new terminal, begin with step 1 of [Part 1](#part-1-on-the-same-server). First make sure that the drive is not the reason, because then the database itself may be fine.

**1. Is the drive there, and is there room on it?**

```sh
D=$(sh ops/setting.sh DB_PATH) && df -h "$D" && sudo ls "$D"
```

You should see: a line with the drive's size and, under `Use%`, how full it is. Below that, a list of names, one of which is `ibdata1`.

- If `Use%` is 100% or close to it, the drive is full. Make room on it, then do step 6 of Part 1. Most likely the book opens, and you need no backup at all.
- If the folder is empty, or it says `No such file or directory`, the drive is not connected. Connect it, restart the server, and do step 6 of Part 1. (On a new server it may be empty. Then go on.)

**2. Set the damaged database aside, and make an empty folder in its place.** This does not delete it. It gets the date and time at the end of its name, in case somebody can still use it.

```sh
docker compose down
D=$(sh ops/setting.sh DB_PATH) && sudo mv "$D" "$D-damaged-$(date +%Y%m%d-%H%M%S)" && sudo mkdir "$D"
```

You should see: a few lines that end in `Removed`, and nothing after them.

**3. Do steps 3 to 7 of [Part 1](#part-1-on-the-same-server).** It will say that the database is empty, so there is nothing to save first. That is right.

## If you cannot sign in

Open a terminal as in step 1 of [Part 1](#part-1-on-the-same-server), and make a new setup link. It lets you add a passkey to the account that is already there. Your writing and your other passkeys stay as they are. Using it signs you out in every other browser, and gives you a new recovery code in place of the old one.

```sh
docker compose exec api clcbook setup-link --name "Me"
```

You should see: `An admin already exists`, which is right, and then a web address. Open it within an hour, on the device you want to use.

## Good to know

- A backup holds your texts, their earlier versions, and the trash. Words that a device has not sent yet are not in it: see [what to know when you write](install.md#what-to-know-when-you-write).
- After a restore, everything that was in the trash on the day of the backup stays there for 30 more days.
- The PDFs that you made are in the backup too, up to that day. One that you made later is no longer listed after a restore. Make it again. Its file stays in the folder `exports` of `DATA_PATH`, and does no harm there. If you go back to the copy in `before-restore`, the PDF is listed again.
- The files of everything, which end in `.zip`, are not in the backup, because all that is in them is there already. After a restore, one can be listed whose file is gone. **Download** then says that the file is no longer on the server. Delete it from the list and make a new one.
- A restore also brings back the files of PDFs that you had deleted in the book. They are not listed there, and do no harm.
- A Word file that you brought in, its pictures, and what you decided about it are in the backup too.
- So are the texts, recordings and transcripts of your sources, with what you corrected in them, and the passages of recordings that you kept, with your notes.
- Photos, scans and recordings are in the backup, but not one that was still being sent. Send that one again. The folder `made` in `DATA_PATH` is not in it either: the book makes again what was there. [Where the large files are](install.md#where-the-large-files-are) says more.
- To make a backup right now, at any time: open a terminal as in step 1 of [Part 1](#part-1-on-the-same-server), and run `docker compose run --rm backup backup-now`
- A backup on the same server does not protect against fire or theft. Now and then, copy the whole backup folder and the file `.env` to a drive that you keep somewhere else. Keep that drive safe: those two are the whole book.
- A restore brings back uploaded files that are missing, but never replaces one that is there. If one is not the same as its copy, it is named, and you can copy the right one yourself from the folder `files` in the backup folder.
- Uploaded files are never deleted from the backup folder, so a picture you deleted by mistake is still in its folder `files`.
- The copies in the folder `before-restore` are never deleted by themselves. Once you are sure all is well, you may delete old ones.
