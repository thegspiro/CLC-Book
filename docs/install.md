# Installing the book

This guide takes you from nothing to a book you can sign in to, on your own server. You need no knowledge of programming. You type some commands on the server: copy each one exactly, paste it, press Enter, and compare what you see with what is written below it. If something looks different, stop there and read [If something looks different](#if-something-looks-different).

Words in capitals, such as `SERVER-IP`, stand for something of your own. Put your own in their place.

**What you need**

- A server that is always on: your Unraid server, another Linux machine, or a virtual machine at AWS. It needs an ordinary 64-bit Intel or AMD processor. Others have not been tried.
- About 10 GB of free room for the program, and more for your pictures. On Unraid the program goes into Docker's own storage, which has a fixed size. [Step 1a](#1a-unraid) says how to look at it.
- Memory: see [How much memory it takes](#how-much-memory-it-takes).
- Your domain at Cloudflare, and a Cloudflare tunnel.
- Only while the book's repository on GitHub is private: the account that can see it.
- A printer, or another safe way to keep one line of text.

**The way through**

1. Prepare the server. Do only one of these: [Unraid](#1a-unraid), [another Linux machine](#1b-another-linux-machine), or [AWS](#1c-a-virtual-machine-at-aws).
2. [Get the program](#2-get-the-program)
3. [Write the settings](#3-write-the-settings)
4. [Make the three folders](#4-make-the-three-folders)
5. [Start it](#5-start-it)
6. [Connect the Cloudflare tunnel](#6-connect-the-cloudflare-tunnel)
7. [Sign in for the first time](#7-sign-in-for-the-first-time)
8. [Check the first backup, and keep a copy elsewhere](#8-check-the-first-backup-and-keep-a-copy-elsewhere)

Afterwards: [putting the book on your home screen](#put-the-book-on-your-home-screen), [updating](#updating), [what to know when you write](#what-to-know-when-you-write), [what sharing opens to the internet](#what-sharing-opens-to-the-internet), [going back to the previous version](#going-back-to-the-previous-version), [changing the address](#if-the-address-must-change), and [what is good to know](#good-to-know).

**If this server takes the place of an old one that had the book on it,** do steps 1 and 2 here, then follow [Part 2 of the restore guide](restore.md#part-2-on-a-new-server) instead of the rest.

## 1a. Unraid

You need Unraid 7.0 or later.

**1. Install the Compose Manager Plus plugin.** It adds the command `docker compose`, which Unraid does not have by itself. In Unraid's web page open the **Apps** tab (Community Applications), search for `Compose Manager Plus`, and install it. ([The plugin's own page](https://github.com/mstrhakr/compose_plugin).) If you already have the older "Docker Compose Manager", read [how to move to the new one](https://github.com/mstrhakr/compose_plugin#migrating-from-the-original-docker-compose-manager) first. Your other stacks are kept.

**2. Look at where the share `appdata` is stored.** On the **Shares** tab, click `appdata`. **Primary storage** should be a pool, most often named `cache`, and **Secondary storage** should be `None`. Note the pool's name.

The database has to be on a pool, and is named by the pool's own path, `/mnt/cache/...`, not `/mnt/user/...`. Paths that begin with `/mnt/user` pass through an extra layer that joins your drives together ([Unraid's page on shares](https://docs.unraid.net/unraid-os/using-unraid-to/manage-storage/shares/)). That is fine for pictures and backups, but slower for a database, and it lets files move from one drive to another. If Secondary storage is not `None`, the database could be moved to the array while it is in use. In Unraid's file lists you will find the same folder under both names. Always use the one that is written here, and never copy files from one name to the other.

- If your pool has another name, write that in place of `cache` everywhere below.
- If you have no pool, use one drive of the array, such as `/mnt/disk1/appdata/...`. That works, but slowly. Then make sure that the share for the backups, in the next part, is on another drive: under **Included disk(s)**, choose one.

**3. Make a share for the backups.** On the **Shares** tab, click **Add Share**. Name it `clc-book-backups`. Set **Primary storage** to `Array`, so that the backups are not on the same drive as the database. Click **Add Share**.

**4. Open a terminal.** Click the symbol `>_` at the top right of Unraid's page. ([Unraid's page about it](https://docs.unraid.net/unraid-os/system-administration/advanced-tools/command-line-interface).) Then check the plugin:

```sh
docker compose version
```

You should see: `Docker Compose version` and a number.

**5. Look at how much room Docker has.** Unraid most often keeps everything of Docker's in one file of a fixed size, the vDisk. It is 20 GB unless somebody changed it, and all your containers share it. If it fills up, the others can stop working too.

```sh
df -h /var/lib/docker
```

You should see: one line. The number under `Avail` should be `10G` or more. If it is less, enlarge the vDisk before you go on:

- Go to **Settings**, **Docker**. Set **Enable Docker** to **No**, and click **Apply**. This stops all your containers for the moment.
- Now the page shows **Docker vDisk size (GB)**. Write a larger number, such as 10 more than it has. It can be made larger, but never smaller again. The file lies on one of your drives, so that drive must have the room.
- Set **Enable Docker** to **Yes**, and click **Apply**. Then run the command again.

If **Docker data-root** on that page is `directory`, there is no vDisk. Then `Avail` is the room on the drive itself, and that is where to make some.

**6. Make a place for the book, and go there.** The first word checks that the pool is really there. Without a pool, the same folder would be made in the server's memory. Everything would seem to work, and at the next restart the book would be gone.

```sh
mountpoint /mnt/cache && mkdir -p /mnt/cache/appdata/clc-book && cd /mnt/cache/appdata/clc-book
```

You should see: `/mnt/cache is a mountpoint`, and `clc-book` at the start of the next line. If it says `is not a mountpoint` or `No such file or directory`, nothing was made. Then the array is not started, or the pool has another name: look at the **Main** tab. Now go on with [step 2](#2-get-the-program).

## 1b. Another Linux machine

**1. Install Docker.** Follow Docker's own page for your system, such as [Ubuntu](https://docs.docker.com/engine/install/ubuntu/) or [Debian](https://docs.docker.com/engine/install/debian/), and take the way that uses the `apt` repository. It brings `docker compose` with it. Then let yourself use Docker without `sudo`:

```sh
sudo usermod -aG docker "$USER"
```

You should see: nothing, or a question for your password. Log out, log in again, and check:

```sh
docker compose version && docker ps
```

You should see: `Docker Compose version` and a number, and below it a line that begins with `CONTAINER ID`. (Whoever may use Docker can do anything on this machine. So let only yourself do so.)

**2. Make a place for the book, and go there.**

```sh
sudo mkdir -p /srv/clc-book && sudo chown "$(id -u):$(id -g)" /srv/clc-book && cd /srv/clc-book
```

You should see: nothing, or the folder's name at the start of the line. Now go on with [step 2](#2-get-the-program).

**If this machine can be reached from the internet directly,** as a rented server can, know that Docker opens its ports past the firewall `ufw` ([Docker's page on this](https://docs.docker.com/engine/install/ubuntu/)). In step 3 there is a setting that keeps the book's port closed to the outside, `127.0.0.1:1972`. Use it. It needs cloudflared installed on the machine itself, as [Cloudflare's page](https://developers.cloudflare.com/tunnel/setup/) describes for Linux, and not in a container: from inside an ordinary container, that port cannot be reached.

## 1c. A virtual machine at AWS

This is an ordinary virtual machine (EC2) that runs the same program in the same way.

**1. Make the machine.** Choose Ubuntu, for 64-bit x86. For its size, look at [how much memory it takes](#how-much-memory-it-takes).

**2. Close it to the outside.** In its security group, make no inbound rule for port 1972, and none for 80 or 443. The tunnel goes out from the machine, so nothing has to come in. The outbound rule that AWS makes, which allows everything, can stay. To reach the terminal, use one of these:

- [Session Manager](https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager.html), which needs no inbound rule at all. It signs you in as a user of its own. So first type `sudo su - ubuntu`, each time, and go on as the user `ubuntu`.
- SSH, with one inbound rule for port 22 that allows only your own address.

**3. Add two EBS volumes,** one for the book and one for the backups. Give each a file system and attach it as [Amazon's page](https://docs.aws.amazon.com/ebs/latest/userguide/ebs-using-volumes.html) says, the first at `/srv/clc-book` and the second at `/mnt/backup`. Where that page has you write a line in `/etc/fstab`, write `defaults,nofail,x-systemd.before=docker.service` in place of `defaults,nofail`. It makes Docker wait for the drives when the machine starts. Then check:

```sh
mountpoint /srv/clc-book && mountpoint /mnt/backup && df -h /srv/clc-book /mnt/backup
```

You should see: `is a mountpoint` twice, and then two lines with two different names under `Filesystem`, each with the size you chose. If it says `is not a mountpoint`, that drive is not attached. Settle that before you go on.

Now restart the machine once, with `sudo reboot`. Sign in again after a minute or two, and run the same command again. You should see the same. A mistake in `/etc/fstab` shows only after a restart, and it is better to find it now than when the book is in there.

**4. Do both steps of [1b](#1b-another-linux-machine),** then go on with [step 2](#2-get-the-program).

## 2. Get the program

**1. Make a key, but only if the repository is private.** For now it is public, so you need no key: go on with part 2. If GitHub asks for a `Username` there, the repository is private again. Then press Ctrl+C, and make the key first.

The key can only read this one repository, and it soon stops working. You type it once, and it is stored nowhere on the server. On GitHub, open your **Settings**, then **Developer settings**, then under **Personal access tokens** choose **Fine-grained tokens**, and click **Generate new token**. ([GitHub's page about it](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens).)

- Token name: `book server`
- Expiration: the shortest that is offered, such as 7 days
- Resource owner: `thegspiro`
- Repository access: only selected repositories, and then `CLC-Book`
- Permissions: for the repository, **Contents**, read-only. Nothing else.

Click **Generate token**, and leave that page open. It shows the key only once.

**2. Fetch the program.**

```sh
git clone https://github.com/thegspiro/CLC-Book.git program
```

If it asks for `Username`, type `thegspiro`. Then it asks for `Password`: paste the key, and press Enter. Nothing shows while you paste. That is normal.

You should see: `Cloning into 'program'...`, and at the end `done.`

**3. Go into the new folder.** Every command from here on is typed in this folder.

```sh
cd program && ls compose.yaml
```

You should see: `compose.yaml`.

<a id="each-time"></a>**4. Clear what another program may have left in this terminal.** Some servers have settings for `docker compose` that belong to other programs. With them, the commands of this guide would look for the wrong file. This line removes them, for this terminal only. Your other programs keep theirs. If there are none, it does nothing.

```sh
unset COMPOSE_FILE COMPOSE_PROJECT_NAME COMPOSE_PROFILES COMPOSE_ENV_FILES
```

You should see: nothing.

**Each time you open a terminal for the book,** also when you come back another day, begin with these two lines. On Unraid:

```sh
cd /mnt/cache/appdata/clc-book/program
unset COMPOSE_FILE COMPOSE_PROJECT_NAME COMPOSE_PROFILES COMPOSE_ENV_FILES
```

Elsewhere:

```sh
cd /srv/clc-book/program
unset COMPOSE_FILE COMPOSE_PROJECT_NAME COMPOSE_PROFILES COMPOSE_ENV_FILES
```

## 3. Write the settings

**1. Make the settings file,** readable by you alone:

```sh
cp .env.example .env && chmod 600 .env
```

You should see: nothing.

**2. Make two passwords.** Run this twice, and copy the two lines somewhere for the next few minutes:

```sh
openssl rand -hex 24
```

You should see: 48 letters and digits each time. (If you would rather make up your own, use only letters, digits, and the signs `-`, `_` and `.`, because others have a meaning in this file. You never have to type these passwords again.)

**3. Open the file.**

```sh
nano .env
```

Move with the arrow keys. Write each value directly after its `=`, with no space. Leave the lines that begin with `#` as they are. This is what goes where, from top to bottom:

| Setting | What to write |
| --- | --- |
| `PUBLIC_ORIGIN` | `https://clcbook.gabrieljspiro.com` exactly so: small letters, and no `/` at the end. Passkeys only work at this address. |
| `WEB_PORT` | `1972`, or better one of the narrower forms [below this table](#the-narrower-port). |
| `DB_NAME` | `clcbook` |
| `DB_USER` | `clcbook` |
| `DB_PASSWORD` | the first of your two passwords |
| `DB_ROOT_PASSWORD` | the second one |
| `DB_PATH` | Unraid: `/mnt/cache/appdata/clc-book/database`<br>Elsewhere: `/srv/clc-book/database` |
| `DATA_PATH` | Unraid: `/mnt/cache/appdata/clc-book/uploads`<br>Elsewhere: `/srv/clc-book/uploads` |
| `BACKUP_PATH` | Unraid: `/mnt/user/clc-book-backups/book`<br>Elsewhere: a folder on a second drive, such as `/mnt/backup/clc-book` |
| `APP_UID` | Unraid: `99`<br>Elsewhere: the number that `id -u` prints |
| `APP_GID` | Unraid: `100`<br>Elsewhere: the number that `id -g` prints |
| `TZ` | your time zone, by its name in [this list](https://en.wikipedia.org/wiki/List_of_tz_database_time_zones), such as `America/New_York` |
| `BACKUP_HOUR` | `3`, for three in the morning, or another hour from 0 to 23 |

<a id="the-narrower-port"></a>**The port.** With `1972` alone, the book answers on every network that the server is part of. It is better to open only what the tunnel's program, cloudflared, needs. If cloudflared is installed on this machine without a container, as at AWS or on a rented server, or runs in a container whose network is `host`, write `127.0.0.1:1972`. Then nothing outside the machine can reach the port. If it runs in another container, as it usually does on Unraid, write the server's own address in front, such as `192.168.1.20:1972`. Do that only if the server always keeps this address: with an address that it no longer has, the book does not start. If you are not sure, leave `1972`.

99 and 100 are the user `nobody` and the group `users`, to whom files on Unraid usually belong. The number for `APP_UID` must not be 0. If `id -u` prints 0, you are signed in as the user `root`: then write `10001` for both.

To save, press Ctrl+O and then Enter. To leave, press Ctrl+X.

**4. Check it.**

```sh
docker compose config --quiet && echo good
```

You should see: `good`. Otherwise the message names the setting that is missing.

The two database passwords count from the first start. So do `DB_NAME` and `DB_USER`. Changing any of the four in this file later does not change them in the database, and the book then cannot open it. If you notice a mistake on the first day, before there is any writing, see [starting the setup over](#starting-the-setup-over).

## 4. Make the three folders

The book never makes these folders for itself. If a drive is missing one day, the book then refuses to start, instead of starting again as an empty book. That only works if each folder is **inside** a folder of the drive, as those above are, and is not the drive's own top folder: the top folder is there, and empty, even when the drive is not.

**1. Make them.** These commands read the names from your settings. Each first checks that the drive is there, and makes nothing if it is not.

On Unraid:

```sh
mountpoint /mnt/cache && D=$(sh ops/setting.sh DB_PATH) && mkdir -p "$D" && df -h "$D"
mountpoint /mnt/cache && D=$(sh ops/setting.sh DATA_PATH) && mkdir -p "$D" && df -h "$D"
mountpoint /mnt/user && ls -d /mnt/user/clc-book-backups && D=$(sh ops/setting.sh BACKUP_PATH) && mkdir -p "$D" && df -h "$D"
```

You should see: `is a mountpoint` three times, and once the name of the share, `/mnt/user/clc-book-backups`. (A share is a folder inside `/mnt/user`, so it is not a mountpoint itself.) After each there is a line about the drive. Its last word, under `Mounted on`, should begin with `/mnt/cache` for the first two, and be `/mnt/user` for the third.

On another machine, with your second drive's own top folder in place of `/mnt/backup`:

```sh
D=$(sh ops/setting.sh DB_PATH) && sudo mkdir -p "$D" && df -h "$D"
D=$(sh ops/setting.sh DATA_PATH) && sudo mkdir -p "$D" && df -h "$D"
mountpoint /mnt/backup && D=$(sh ops/setting.sh BACKUP_PATH) && sudo mkdir -p "$D" && df -h "$D"
```

You should see: `/mnt/backup is a mountpoint`, and three times a line about the drive that the folder is on. The last one should end in `/mnt/backup`. If this machine has only one drive, connect a second one first: a backup on the same drive is lost together with the book.

If you see `is not a mountpoint` or `No such file or directory`, that drive or share is not there. Connect it, and do this step again. If a line ends in only `/` where a drive's name should be, the folder is not on that drive: compare the name in `.env` with the one here, letter by letter. On Unraid, `/` is the server's memory, and what is there is lost at the next restart.

**2. Give the last two to the user that the book runs as,** and close them to everyone else. On Unraid that is `99:100`. Elsewhere, type your own two numbers from `APP_UID` and `APP_GID` in its place.

```sh
D=$(sh ops/setting.sh DATA_PATH) && sudo chown -R 99:100 "$D" && sudo chmod 750 "$D"
D=$(sh ops/setting.sh BACKUP_PATH) && sudo chown -R 99:100 "$D" && sudo chmod 750 "$D"
```

You should see: nothing.

Leave the owner of the database folder alone. MySQL gives it to its own user when it first starts. On Unraid, never use the tool **New Permissions** on the share `appdata`: it would take the database away from MySQL.

## 5. Start it

**1. Build it and start it.** The first time takes several minutes.

```sh
docker compose up -d --build --wait
```

You should see: many lines, and at the end a list like this, in some order:

```text
 ✔ Container clcbook-db-1       Healthy
 ✔ Container clcbook-migrate-1  Exited
 ✔ Container clcbook-api-1      Healthy
 ✔ Container clcbook-worker-1   Healthy
 ✔ Container clcbook-web-1      Healthy
 ✔ Container clcbook-backup-1   Healthy
```

`Healthy` means that this part is running and answers. `Exited` is right for `migrate`: it prepares the database and is then done. `worker` makes the PDFs, the Word files and the file of everything, and reads the Word files that you bring in and the texts that you attach to sources.

**2. Ask the site itself.**

```sh
curl http://127.0.0.1:1972/api/health
```

You should see: `{"status":"ok"}`. (If you wrote the server's address in front of the port, use that address here too, in place of `127.0.0.1`.)

**3. On Unraid only: let it start by itself after a restart.** When Unraid shuts down it stops every container, and Docker does not start those again. The plugin does, once it knows the book:

- Open the **Docker** tab, and there **Compose**. Click **Add New Stack**.
- Stack Name: `clcbook`, exactly so. With another name the plugin would start a second copy.
- Compose Source: choose **External folder**, and write `/mnt/cache/appdata/clc-book/program`.
- Leave everything else as it is, and click **Create**. If an editor opens, close it without changing anything.
- In the list of stacks, turn on **Autostart** in the row `clcbook`.

You should see: the stack `clcbook` as running. The next time you restart the server, look whether the book is there again by itself after a few minutes. Use this page to look at the book, to stop it or to start it. Do not use it to update: that is done [as described below](#updating).

On other machines there is nothing to do. The book starts with Docker.

## 6. Connect the Cloudflare tunnel

**1. Find the address that the tunnel should go to.**

- **cloudflared runs in a container,** as it usually does on Unraid: `http://SERVER-IP:1972`. SERVER-IP is the address of your server in your home network, such as `192.168.1.20`. Do not write `localhost`: inside a container that means the container itself. The server should always keep this address, so set it as a fixed one in your router or in Unraid.
- **cloudflared is installed on the same machine without a container,** or its container has the network `host`: `http://127.0.0.1:1972`. On a rented server and at AWS, do it this way.

If `WEB_PORT` in your settings begins with `127.0.0.1`, only the second way works.

On Unraid, a container that has an address of its own in your network (its network is then named `br0` or similar) cannot reach the server itself, unless **Host access to custom networks** is enabled under Settings, Docker. The simpler way is to give the cloudflared container the network `bridge`.

**2. Add the book to your tunnel.** In [Cloudflare's dashboard](https://dash.cloudflare.com/) go to **Networking**, then **Tunnels**, and select your tunnel. Under **Routes** choose **Add route**, then **Published application**. ([Cloudflare's page about it](https://developers.cloudflare.com/tunnel/setup/), which also says how to make a new tunnel, as you need at AWS.)

- Subdomain `clcbook`, domain `gabrieljspiro.com`, and no path.
- Service URL: the address from above. It begins with `http`, not `https`. Between Cloudflare and your visitors it is still `https`.

If your tunnel is set up with a file on the server instead, [this page](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/local-management/configuration-file/) says what to add to it.

**3. Keep Cloudflare from changing the book's pages.** Two of its features can change a page on its way: Rocket Loader, if it is turned on, and Email Obfuscation, where it finds an e-mail address. Both add scripts, which the book does not allow, and the first can leave you with an empty page. Turn both off for this address only: in the dashboard, open your domain and go to **Rules**, **Overview**. Select **Create rule**, **Configuration Rule**. ([Cloudflare's page](https://developers.cloudflare.com/rules/configuration-rules/create-dashboard/).)

- Match requests whose **Hostname** equals `clcbook.gabrieljspiro.com`.
- Add the setting **Rocket Loader**, off.
- Add the setting **Email Obfuscation**, off. This one is on from the day you sign up.
- Select **Deploy**.

Older guides also name Auto Minify. Cloudflare [gave that up in 2024](https://developers.cloudflare.com/fundamentals/api/reference/deprecations/), so there is nothing to turn off. If you use Cloudflare's Web Analytics, it tries to add a script too. The book blocks it, which does no harm.

**4. Leave Cloudflare Access off for this address.** It is a second sign-in, in front of the book's own. The book does not need it. If you do put it there, choose a long session: once that session has ended, the open page cannot save or load anything until you reload it. It also shuts out everybody who reads what you share, unless you [leave their pages open](#cloudflare-access-and-your-readers).

**5. Look at it.** Open `https://clcbook.gabrieljspiro.com`.

You should see: a page with the title **Sign in**. You cannot sign in yet.

**Never open port 1972 in your router,** and at AWS not in the security group. The tunnel does not need it. The book limits how often one visitor may try to sign in, and it knows visitors by the address that Cloudflare names. Whoever reaches the port directly can name any address they like, a new one each time, and so escape the limit.

## 7. Sign in for the first time

**The first setup link makes the owner of the book.** It is for you alone. It works once, and for one hour. Do not send it to anyone.

**1. Make the link.** Put your own name between the quotes. The book will call you by it.

```sh
docker compose exec api clcbook setup-link --name "YOUR NAME"
```

You should see: an address that begins with `https://clcbook.gabrieljspiro.com/setup#`, and `This link works once, and for one hour.`

**2. Open that address** on the computer or tablet that you write on. You should see: **Welcome**, with your name. Press **Create passkey**, and confirm with your fingerprint, your face, or your screen lock. A passkey takes the place of a password.

**3. Print your recovery code.** It is shown only now. If you ever lose all your devices, it is what lets you in. Print it, put it with your important papers, tick **I have saved or printed this code**, and press **Continue**.

You should see: the book's first page, with your name at the top.

**4. Make a second passkey on another device,** so that losing one does not matter. Go to **Settings**, **Passkeys**. Under **Add another**, give it the name of the other device, such as `Phone`, and press **Add a passkey**. Your browser can show a code that you scan with the phone or tablet.

You should see: two passkeys in the list. Then open the book on that other device, and sign in there once.

## 8. Check the first backup, and keep a copy elsewhere

The book saves everything each night, and the first time within about ten minutes of your making your first passkey. Before that there is nothing to save.

**1. Look at it.** Go to **Settings**, **Backups**.

You should see: **Your backups are working.** and the time of the last one. If it says **No backup has been made yet**, wait a few minutes and check again, or make one now:

```sh
docker compose run --rm backup backup-now
```

You should see: `The backup is complete.`

Look here again tomorrow. If a backup ever fails, every page of the book will say so.

**2. Copy two things to another place,** such as a drive that you keep in another house. A backup in the same server does not help against fire or theft.

- the whole **backup folder**, `BACKUP_PATH` in your settings
- the settings file **`.env`**, from the folder `program`

Those two are the whole book. With them, [the restore guide](restore.md) brings it back on any server. So keep that drive safe, as the `.env` has your passwords in it. Its name begins with a dot, and some programs do not show such files.

**How to reach the other drive.** On Unraid, install the plugin **Unassigned Devices** from the **Apps** tab ([its page](https://forums.unraid.net/topic/92462-unassigned-devices/)). For a drive in the format exFAT, install **Unassigned Devices Plus** too. Plug the drive in. On the **Main** tab, under **Unassigned Devices**, click **Mount** beside it. It is then at `/mnt/disks/` and its name. The same plugin can connect a shared folder of another computer in your network, which is then at `/mnt/remotes/` and its name. On another Linux machine, the drive is where you mounted it.

Write that place after `TO=`, in place of `/mnt/disks/NAME`. Then copy both:

```sh
TO=/mnt/disks/NAME
mountpoint "$TO" && D=$(sh ops/setting.sh BACKUP_PATH) && sudo mkdir -p "$TO/clc-book" &&
sudo cp -r --preserve=timestamps "$D/." "$TO/clc-book/" &&
sudo cp .env "$TO/clc-book/settings.env" && sync && echo copied
```

You should see: `is a mountpoint`, and at the end `copied`. If it says `is not a mountpoint`, the drive is not connected there, and nothing was copied. Before you unplug the drive, click **Unmount** beside it, or elsewhere use `sudo umount` and its place.

This works on a drive from a Windows computer too. The copy does not keep the files' owners, which such a drive cannot hold. The restore guide sets them again.

Do this again now and then, and always after changing `.env`. If you ever need `settings.env`, copy it back under the name `.env`.

That is all. The rest of this page is for later.

## Updating

Do this when a new version is ready. Open a terminal, and begin with [the two lines for each time](#each-time).

**Begin only with a book that works.** Open it in your browser first. If it does not open because you were [going back](#going-back-to-the-previous-version) and stopped halfway, do not start here. Use [the way out](#the-way-out).

**1. Make a backup, and set it aside under the name of the version you have now.**

```sh
docker compose run --rm backup backup-now
```

You should see: `The backup is complete.` If not, do not update. Settle that first.

```sh
D=$(sh ops/setting.sh BACKUP_PATH) && mkdir -p "$D/before-update"
NEW="$D/before-update/$(git rev-parse --short HEAD).sql.gz"
if [ -e "$NEW" ]; then echo "STOP. This one is there already: $NEW"
else cp -p "$D/daily/$(ls "$D/daily" | tail -n 1)" "$NEW" && ls -l "$NEW"; fi
```

You should see: one line that ends in a name such as `3f9c2ab.sql.gz`. `3f9c2ab` is the version you have now. **Write it down.**

If it says `STOP`, nothing was copied. You have already set a copy aside for this version, on an earlier try or before you went back to it. If the book works, give the older copy another name, and then run the four lines above again:

```sh
mv -n "$NEW" "${NEW%.sql.gz}-until-$(date +%Y%m%d-%H%M%S).sql.gz"
```

You should see: nothing. If the book does not work, leave the copy as it is: it may be the only one that fits this version.

**2. Fetch the new version.** While the repository is public, GitHub asks nothing. If it asks for a `Username`, the repository is private, and you need your name and a key as in [step 2](#2-get-the-program). If the key has run out, make a new one in the same way.

```sh
git switch main && git pull
```

You should see: a list of changed files, or `Already up to date.`

**3. Build it and start it.** Never leave out `--build`: without it the old version goes on running.

```sh
docker compose up -d --build --wait
```

You should see: the same list as [at the first start](#5-start-it). The book is away for a minute or so. Then reload the page in your browser. A page that is still open somewhere else says after a while that a newer version of the site is ready, with a button to reload it.

**4. Now and then, clear away what old versions left behind.** This removes only parts that nothing uses, and not your book:

```sh
docker image prune -f && docker builder prune -f
```

You should see: `Total reclaimed space`, or `Total`, and a number.

**Some updates change how the database is built,** such as the first that lets you write, the first that keeps your sources, and the first that makes PDFs. Step 3 does that by itself, and there is no new setting. So do not skip the backup in step 1: with it you can go back, and without it you cannot. To see that it was done:

```sh
docker compose logs migrate
```

You should see: one line for each change that your version did not have yet. They end in `Writing`, `Hidden pieces`, `Sources`, `Exports`, `Word exports`, `Imports`, `Full downloads`, `People and places`, `Find mentions`, `Family`, `Published names`, `Large files`, `Texts and recordings`, `Sharing`, `Comments`, `Photos`, `The reading copy`, `Other files of photos` and `Passages of recordings`, in this order. After the last one, step 3 also shows a new line, `worker`: that is the part that makes the PDFs, the Word files and the file of everything, and reads the Word files that you bring in. At the end of the whole book is the bibliography. It lists the sources that your footnotes cite, and those that you marked to be listed always. After it comes the index, as soon as something in the text is tagged. In a Word file, [Word makes it](#the-index-in-word). Then read [what to know when you write](#what-to-know-when-you-write).

If you want to stop after step 2, that is no harm: the book goes on running as it was. Do step 3 when you are ready.

If a new version has new settings, step 3 names the one that is missing. Look it up in `.env.example`, add it to `.env`, and do step 3 again.

## Going back to the previous version

If a new version does not work for you, you can go back to the one before. `3f9c2ab` stands for the version you wrote down. It is also the name of the file in the folder `before-update`. If you open a new terminal for this, begin with [the two lines for each time](#each-time).

**Decide before you begin.** Some new versions change how the database is built. The old program cannot read such a database. If yours is one of these, going back means putting the database back as it was before the update, and **what you wrote after the update will not be in the book.** You find out which it is in step 1, and from then until you have finished, the book is closed.

- If you wrote little or nothing since the update, go on.
- If you wrote much, copy those texts out of the book first, while it is still open, or wait for a repaired version instead.

**If you have tagged people, places, or things in a chapter,** the version before tags cannot save that chapter. **If a chapter has suggested changes,** which come in with a Word file, the version before suggested changes cannot save it either. Both are so even if the list from the first start says `Healthy`. **If someone has a published name,** the version before published names knows nothing of it: every file that it makes has the real names, and saving a record there loses its stand-ins. Going back to such a version then needs the backup from before the update too: do step 2 as well. Tabs of the book that were open during an update or a way back still have the other version in them. Reload each of them before you write there.

<a id="the-way-out"></a>**The way out.** If you have begun and would rather not go on, this brings back the newer version, with everything you wrote:

```sh
git switch main && docker compose up -d --build --wait
```

You should see: the list from [the first start](#5-start-it), with `Healthy`. You can do this at any time until you type `restore` in step 2. Once you have typed it, let it finish. If it is interrupted all the same, it says how to go on.

**1. Go back to the old program.**

```sh
git checkout 3f9c2ab
docker compose up -d --build --wait --remove-orphans
```

The first command prints a long note about a `detached HEAD`. That is right: it means that you are looking at an older version. `--remove-orphans` at the end of the second one removes parts that the older version does not have, such as `worker`, so that none of them is left running beside your book. Your book and your PDFs stay in their folders.

Then you should see one of two things:

- **The list from the first start, with `Healthy`.** Then the new version had not changed how the database is built. You are done, and nothing you wrote is lost.
- **An error with `service "migrate" didn't complete successfully`.** Look at the reason:

```sh
docker compose logs --tail 5 migrate
```

The last line is the one that counts. If it says `The database was last changed by another version of the server`, the database has the form of the newer version, which the older one cannot read. The book is closed now. Nothing is lost. Go on with step 2, or take [the way out](#the-way-out).

**2. Put the database back as it was before the update.** What you wrote after the update will then not be in the book. A copy of it is saved first, and the restore prints its name. You can restore that copy in the same way once you have updated again.

```sh
docker compose stop api
docker compose run --rm restore before-update/3f9c2ab.sql.gz
```

Type `restore` when it asks.

You should see: `The backup is restored.` and `ONE STEP IS LEFT.` That step is:

```sh
docker compose up -d --wait
```

You should see: the list from the first start. Sign in again.

A restore by an older version can lack the protection against pages that were open before it. So first reload every page of the book that is still open, on every device, and only then write.

A backup that was made **after** the update cannot be restored here. The restore refuses it with `This backup was made by a newer version`, and changes nothing. It can be used again once you have updated.

To go forward again later, when the book is open and works, follow [Updating](#updating) from the beginning. It will say `STOP` once, because the copy from the first time is still there, and what to do then.

## If the address must change

Passkeys belong to one address. At another one, none of them works. That cannot be helped, so change the address only if you must. Your writing is not touched by it.

1. In the tunnel, add the new address as in [step 6](#6-connect-the-cloudflare-tunnel), with its own rule.
2. Open a terminal, and begin with [the two lines for each time](#each-time). In `.env`, write the new address after `PUBLIC_ORIGIN=`. Then run `docker compose up -d --wait`.
3. Make a setup link with the command from [step 7](#7-sign-in-for-the-first-time). It says `An admin already exists`, which is right. Open the link. Give the passkey a name that tells it from the old one, such as `Laptop, new address`, and print the new recovery code.
4. In **Settings**, **Passkeys**, remove the old ones and add your other devices again.
5. Remove the old address from the tunnel, and copy the new `.env` to your other place.

## If something looks different

**`compose file ... set by COMPOSE_FILE environment variable is invalid`, `no configuration file provided`, or `couldn't find env file`.** This terminal has settings of another program, or you are not in the folder `program`. Begin again with [the two lines for each time](#each-time), and then repeat the command that failed. The failed command changed nothing.

**`docker compose` ends with an error that names `migrate`.** The reason is one line here:

```sh
docker compose logs --tail 20 migrate
```

It says what is wrong and what to do. If you have to ask somebody for help, `docker compose run --rm -e CLCBOOK_DEBUG=1 migrate` prints much more. **Do not post that output in public:** it can hold parts of your book. Send it only to someone you trust.

**`bind source path does not exist`, and the name of a folder.** That folder is not there. On the first day, do [step 4](#4-make-the-three-folders) again. Later it means that a drive is missing. Connect the drive. Do not make the folder.

**`cannot be written by user`.** The folder belongs to somebody else. The message holds the command that repairs it.

**`required variable ... is missing a value`.** The setting it names is empty in `.env`, or not there.

**`It refuses DB_NAME, DB_USER or DB_PASSWORD`.** The start gives up after five minutes, and the reason for `migrate` ends so. These settings in `.env` are not the ones that the database was first started with. Write the old ones there again. Only on the first day, with nothing written yet, see [starting the setup over](#starting-the-setup-over).

**`cannot assign requested address`.** The address in front of the port in `WEB_PORT` is not one that this server has now. Correct it there and in the tunnel.

**`port is already allocated` or `address already in use`.** Another program has the port. Choose another number for `WEB_PORT`, and put it in the tunnel too.

**`dependency failed to start`, with the name `db`.** MySQL does not start. `docker compose logs --tail 30 db` says why. If the words `x86-64-v2` are in it, this machine's processor is too old for it.

**The page says "This is not the book's address".** You opened the book by the server's number or another name. Use the address it shows.

**Cloudflare shows an error page, or the page stays empty.** Try `curl http://127.0.0.1:1972/api/health` on the server. If you wrote an address in front of `1972` in `.env`, use that address in place of `127.0.0.1`. If that answers `{"status":"ok"}`, the book is well, and the trouble is in [step 6](#6-connect-the-cloudflare-tunnel): the address in the tunnel, or a feature that rewrites pages.

**`git pull` or `git clone` says `Authentication failed`, or `not found`.** The repository is private, and the key has run out or was not made for this repository. Make a new one, as in [step 2](#2-get-the-program). While the repository is public, no key is needed.

**The book does not come back after the server restarts.** Open a terminal, begin with [the two lines for each time](#each-time), and run `docker compose up -d --wait`. On Unraid, check that Autostart is on for the stack.

**You cannot sign in, or something is missing from the book.** See [the restore guide](restore.md).

## Starting the setup over

**This is only for a book that nobody has ever signed in to.** It gives you an empty book. If you have done [step 7](#7-sign-in-for-the-first-time), even once, this is not for you: go to [the restore guide](restore.md).

It is for the first day, when a name or a password of the database was wrong at the first start. Correct `.env` first. If you open a new terminal, begin with [the two lines for each time](#each-time). Then:

```sh
B=$(sh ops/setting.sh BACKUP_PATH) && D=$(sh ops/setting.sh DB_PATH) && sudo ls -d "$B" "$D" &&
if sudo find "$B" -name '*.sql.gz' | grep .; then echo "STOP. This book has backups, so it has been used. Nothing was changed."
else docker compose down && sudo mv "$D" "$D-set-aside-$(date +%Y%m%d-%H%M%S)" && sudo mkdir "$D" && echo "ready to start"; fi
```

You should see: the names of the two folders, some lines that end in `Removed`, and `ready to start`. Then go on with [step 5](#5-start-it). If it says `STOP`, do as it says. The old database folder is not deleted. It has the date at the end of its name. Once your book has run well for a while, you may delete it.

## Put the book on your home screen

The book can have an icon of its own on a phone, tablet, or computer. It then opens in its own window, without the browser around it. It is the same book, and it updates itself with the server. Like the website, it needs a connection to open.

Before you do this on a device where you have been writing, wait until the open page says `All changes saved`. On an iPhone or iPad the app cannot see words that are still waiting in Safari.

- **iPhone or iPad:** open the book in Safari. Press the Share button, then **Add to Home Screen**. If there is a switch **Open as Web App**, leave it on. Press **Add**.
- **Android:** open the book in Chrome. Press the menu with three dots, then **Add to Home screen** or **Install app**.
- **Computer, in Chrome or Edge:** open the book. In Chrome, open the menu with three dots, then **Cast, save, and share**, then **Install page as app**. In Edge, open the menu, then **Apps**, then **Install this site as an app**.
- **Mac, in Safari:** open the book. In the menu bar, choose **File**, then **Add to Dock**.

You should see: a blue icon with an open book, called `CLC Book`. If the app asks you to sign in the first time, use the passkey you already have.

In the app on an iPhone or iPad, **Download** beside a PDF opens the system's own sheet. Choose **Save to Files** there, or send or print the PDF. If the page says `Ready. Press Download again.`, do that: the PDF took a moment to arrive.

To take the app away, remove it like any other. Your book is on the server and stays as it is.

## What to know when you write

**The book saves by itself,** about two seconds after you stop typing. At the top of the page it then says `All changes saved`.

**If it says `Not saved yet: no connection`, or `the server is not ready`,** go on writing. (A phone says `Offline, kept here` or `Not sent, kept here`.) Your words are kept on this device, and they are sent as soon as the server is there again. If you closed the page before that, open the book again and sign in, **on the same device and in the same browser**. No other device can see these words until then, and they are not in the backups.

A browser does not keep them for ever:

- Safari may delete them once you have not opened the book for seven days.
- A private window loses them when you close it. So does any browser whose data you clear.
- If the computer crashes, the last second of typing can be missing.
- Only the text is kept this way. The title and the note of a whole chapter, and what you change in the outline, are not. For those, wait until the connection is back before you close the page.

If the page says `Keep this window open`, this browser cannot keep your words at all. Then do not close it until it says `All changes saved`.

**If it says `This is open on` and the name of a device,** the chapter is still open there. You can only write in it in one place at a time. Press **Continue here** to go on where you are. If you then type on the other device, it says so, and shows **Continue here** too. What you typed there too late is not lost: it is kept with the **Earlier versions** of that chapter, which you find under **Details** beside the text.

**Your photos** are on the page **Photos**. Press **Add photos** and choose as many as you like at once, or drag them onto the page, also a whole folder. Keep the page open until all of them are sent. If they are on the server already, an admin can take them in with **From the server**: see [many photos at once](#photos-from-a-folder).

- **Which photos:** those of an iPhone (HEIC) and of any other phone, and JPEG, PNG, TIFF, WebP, AVIF, GIF and BMP. Raw files from a camera are not taken: save them as JPEG or TIFF first. One photo can have up to 500 MB.
- **The originals are kept exactly as you sent them.** What you see in the book are smaller copies. On the page of each photo you can download the original.
- **Captions:** **Write captions** shows the photos that have none, one after another, with the cursor in the field. What you write is saved while you go on with the next.
- **The same for many:** press **Select**, choose the photos, press **Fill in**, and write once what they have in common, such as the year or whom the photo is from.
- **Remove** only hides a photo. It is kept with all you wrote about it: choose **Removed** under **Show**, open it, and press **Put back**.

## What sharing opens to the internet

Until you share something, a visitor without an account finds the page **Sign in**, and a page for readers with nothing on it. Once you publish a chapter or a section on the page **Sharing**, or add a guest password there, this is what others can reach, and nothing else of the book:

- **The pages for readers,** whose addresses begin with `https://clcbook.gabrieljspiro.com/read`. The first one lists what is public, and takes a guest password.
- **What these pages ask the server for,** under `/api/read`. That is the title and the author of the book, and the copies you published. Your own text, your notes and the records of people are never sent there. Your photos are not sent there yet either: a chapter with photos is published without them, and the page **Sharing** says so before. Guests can also send comments there on what they read. Each guest gets only their own comments, and your replies to them.

Know this before you publish:

- **Anybody who has the link can read a public part,** and can pass the link on. What is for guests opens for anybody who has a password that you have not canceled.
- **Search engines are asked not to list these pages.** The large ones keep to that, but nothing forces them to.
- **You can take a part down at any time,** and it closes at once. But somebody may have saved it before.
- **What is kept of a guest:** the name they type, their comments, the password they came in with, and when. To know a guest's device again, the book puts two small cookies on it, one for the password and one for their comments. **Leave** takes both away, so on a computer that others use too, guests should press it.
- **Only published names are hidden.** Look at what [the page says about names](#published-names), and read the part yourself before you publish it.

**The book knows visitors by the address that Cloudflare names,** in a line called `CF-Connecting-IP` that it adds to each request. You have nothing to set for that. By this address the book slows down whoever tries many guest passwords, as it does for signing in. So let nothing on the way take that line out: all visitors would then count as one, and one who guesses would make everybody wait. It is also one more reason to [never open port 1972](#6-connect-the-cloudflare-tunnel).

### Cloudflare Access and your readers

If you have not turned on Cloudflare Access for the book's address, there is nothing to do here. If you have, your readers see Cloudflare's sign-in in place of the page, also with the right link or password. Either turn Access off for this address, or leave open only what readers need:

1. In Cloudflare's dashboard, where your Access applications are, add another application for the same address, `clcbook.gabrieljspiro.com`. Leave the one you have as it is.
2. Give the new one these paths, each as an address of its own. If it takes no more of them, make one more application in the same way for the rest.

   | Path | What it is |
   | --- | --- |
   | `read` | the pages for readers |
   | `api/read` | what they are filled with |
   | `api/site` | the first thing every page asks: at which address the book is |
   | `assets` | the program of the pages, and their letters |
   | `favicon.svg`, `apple-touch-icon.png`, `manifest.json` | the small pictures, and the name of the site for a home screen |

3. Give it one policy: the action **Bypass**, and under **Include**, **Everyone**.

Cloudflare takes the rule with the more exact path, so everything else stays behind Access. ([Its page about paths](https://developers.cloudflare.com/cloudflare-one/access-controls/policies/app-paths/), and [the one about Bypass](https://developers.cloudflare.com/cloudflare-one/access-controls/policies/).) Never give a Bypass to `api` alone or to the whole address: that would take Access away from all of the book. Nothing that you wrote is in the files under `assets`.

Then look at it in a private window, where you are not signed in. Open `https://clcbook.gabrieljspiro.com/read`.

You should see: the page for readers, not Cloudflare's. Then open `https://clcbook.gabrieljspiro.com` in the same window. There you should see Cloudflare's sign-in.

## Good to know

- **The PDFs, Word files and files of everything that you make are in the folder `exports`,** inside the folder for uploaded files, `DATA_PATH` in your settings. Their names there are long rows of letters and numbers, so it is easier to download them in the book. The nightly backup saves them too, but for the files of everything, which end in `.zip`: what is in those is in the backup already. After a restore, a file of everything can be in your list although it is gone. If you then press **Download**, it says that the file is no longer on the server. Delete that one and make a new one. A small text file, `about-this-folder.txt`, comes with the first of them. Leave it there: with it, a backup can tell an empty folder from a drive that is missing.
- **A Word file that you bring in is kept as you sent it,** in the folder `imports` beside `exports`. The pictures out of it are in the folder `pictures`, in the size they have in the Word file. The nightly backup saves both. Under **Photos**, **Pictures from Word** makes a photo of each picture and puts it where it stood, also in a book that you brought in before there were photos. The page says which are too small to print well. The book deletes neither, also when you send another file or take the chapters out again.
- **Large files,** such as photos, scans and recordings, have folders of their own: see [where the large files are](#where-the-large-files-are).
- **The file of everything is no backup.** On the **Export** page, **Make one file of everything** gives you one zip file. In it are the book as a Word file, a second Word file with the loose pieces and those set aside, if there are any, your sources for Zotero, your people, places, and things with what you know of them in the text `People and places.txt`, the texts and recordings that you attached to your sources, each as you sent it, with a second text beside it where words were read from a scan or corrected, the passages of recordings that you kept, with your notes, in the text `Passages of recordings.txt`, your photos, each as you sent it and named by its caption, the table `Photos.csv` with all that you wrote about them, and every Word file that you brought in, with its pictures. The text `Read me.txt` in it says what each one is, and what is missing or damaged if something is. It is there so that you can always take your work to other programs. But the book cannot be put back from it: your notes in the outline, the status of each piece, marks, tags, comments, the places where you said no under Find mentions, earlier versions and the trash are not in it. For that you need [the nightly backups](#8-check-the-first-backup-and-keep-a-copy-elsewhere). Your private notes about the sources, the recordings, the people and the photos are in it, so look before you give it to someone else. It can be very large, so download it on a computer. The page says about how large it will be. Most of that are often the photos: 2,000 photos of 10 MB are 20 GB, and the drive needs that much room for each such file until you delete it. While a very large one is made, PDFs and new photos wait until it is done. Choose **Without the photos** to leave out their originals. The table is in it all the same, and so are the photos that stand in your text, in the Word file.
- <a id="the-index-in-word"></a>**In a Word file, Word makes the index.** The file from the book has the names and the places, and Word finds the pages. When you open the file, Word may ask whether to update the fields in it. Choose **Yes**. Until then, the contents and the index have no page numbers. If you change something in Word later, or if the numbers are still missing, press **Ctrl+A** and then **F9** (on a Mac, **Cmd+A** and then **Fn+F9**), and Word makes both again. Some things are not as in the PDF. For a name in a footnote, Word gives the page, but not the number of the footnote. It puts the names in order by its own rules, so a few can stand in another place. Two people with exactly the same name become one entry. Other programs that open Word files, such as LibreOffice, do not make all of the index: its ranges of pages and its pointers with "see" can be missing. For an index that is ready to print, make the PDF.
- <a id="reading-copy"></a>**A reading copy has your photos in it.** On the **Export** page, choose **Reading copy (PDF)**: letter paper, single-spaced, for someone who is to read the book. The editing draft has only a box with the caption where a photo stands. With **With a photo list**, a list of all photos with their pages follows the contents. **Before you print** names photos that are too small to print well at their size, that have no caption, or that cannot be read, and real names in a caption or credit when the file is to have the published names. It does not look at what you wrote about permission, so check that yourself under **Photos**. A photo that cannot be read prints as a box, and a damaged one can hold up the file for two minutes.
- <a id="photos-in-word"></a>**A Word file has the photos of your text,** each with its caption, and with who it is from in a line of its own. They are made smaller for it, sharp enough for a screen and for most printers. Even so, a file with 300 photos takes about 80 MB, which is too much for most mail. For the printer, keep the originals. A photo with a page of its own begins a new page, so the page before it can end early. With **With a photo list**, Word makes a list of all captions as it makes the contents, and also when you have changed a caption there. It is filled when Word updates its fields, as above. On a computer that is set to put `;` between the things in a list, as in much of Europe, it can come out empty: for that list, make the PDF. A photo without a caption is not in it. In the index, the page of a photo with someone in it is in italics.
- <a id="published-names"></a>**A person can have another name in print.** Write with the real name. On the person's page under **People and places**, fill in **Published name**, and a **Stand-in** for each other name that you use. From then on, **Export** asks which names a file is to have: **Published names**, which is chosen at first, or **Real names**. Published names stand wherever the person is tagged: in the text, in quotations, in footnotes and in the index. Your own text never changes. A name without a tag prints as it is, and so does one in a title or in the title of a source. **Before you print** lists every such place that it finds, but it knows only the names on the person's page, so read the file yourself before you give it to anyone. It cannot see what else could tell who somebody is, such as a job or an address. A page at the front says that some names were changed. An admin can write that note anew, or take it out, under **Change the look**. The file of everything always has the real names, and so have the PDFs and Word files that you made before.
- **Your sources can come in from Zotero.** First make a file of them there: in Zotero on your computer, choose **File**, then **Export Library**. As the format, choose `CSL JSON`, press **OK**, and save the file where you find it again. Then open **Sources** in the book, choose **Bring in sources from Zotero**, press **Choose the file**, and choose that file. You are shown what is in it, and nothing comes in until you say so. To take only some of them, select those in Zotero, press the right mouse button, and choose **Export Items** in place of **Export Library**. The other way round, choose **Download them for Zotero** near the end of the page **Sources**. Then, in Zotero, choose **File**, then **Import**, and choose the file you have just downloaded. The file of everything has such a file in it too, under the name `Sources for Zotero.json`.
- <a id="texts-and-recordings"></a>**A source can hold its own text and its recordings.** Open a source under **Sources** and choose **Add a text** (a PDF, a Word file, or plain text, up to 200 MB), **Add a recording** (MP3, M4A, WAV, FLAC or OGG, up to 2 GB), or **Add a transcript**. The book makes no transcripts: make one with another program, and save it there as SRT or VTT, which have the times. Keep the page open, and stay signed in, until a file has arrived. If the connection breaks meanwhile, it goes on by itself. Reading a text takes some minutes. Pages that are only pictures are read by machine, in English, at a few seconds for each page, and other work comes in between. Such words have mistakes: choose **Correct the words** under them. What was first read is kept, and the file itself never changes. If the first page of a PDF is not page 1 of the original, choose **Set the page numbers** once. **Find in the texts and recordings** on the page **Sources** looks through all of them at once.
- **To cite what you read or hear,** select the words and choose **Cite**, which stands there with the page, or with the time at which they begin and the time at which they end. Then open the chapter, and choose **Cite** there: the source is offered first, with its page or its time filled in. In the notes beside the chapter, a footnote with a time has a button to play the recording from a few seconds before it. If the time has an end, as in 12:34–13:10, it stops there. Some recordings do not play in every browser. An MP3 or M4A plays everywhere.
- **What is said in a passage that you cite is kept with it,** and you can write notes about it. While you listen, choose **Start here** and **End here** to mark a passage, also in a recording without a transcript. **Save the passage** keeps it without citing it. You find the words and your notes in the footnote, and under the recording on its own page. Your notes are never printed, and only you and the contributors see them. The words are a copy: if somebody corrects the transcript later, the copy stays as it was until you choose **Update the copy**. For a footnote from before, type the end of the passage after its time, then choose **Keep the words and add notes**.
- **Only you and the contributors can open these texts and recordings.** Reviewers do not see them. The nightly backup saves them: see [where the large files are](#where-the-large-files-are). A long recording makes the first backup after it slower, and takes the same room again there.
- **If you lose a device, remove its passkey.** Go to **Settings**, **Passkeys**, on another device. That shuts the lost one out: its passkey no longer works, and every browser but the one you are using is signed out. Your other passkeys still work, so you can sign in there again.
- **Making a new recovery code signs nobody out.** It only makes the old printed code useless. Using a recovery code or a setup link does sign out every other browser, but it removes no passkey.
- **Using a setup link always makes a new recovery code,** and the printed one from before stops working.
- **Attempts to sign in that were refused are kept for 90 days,** with the address they came from. Then they are deleted.
- You stay signed in for 30 days after you last used the book.
- **On a computer that others use, sign out when you are done.** That also has the browser forget the photos that it kept for itself. An old browser may not do so, and neither does any browser if you were signed out in another way, as after those 30 days. On such a computer, open the book in a private window, which keeps nothing once it is closed.

### Where the large files are

The book gets its places for photos, scans and recordings one after another, with later versions. All of them keep their files in the same way, inside the folder for uploaded files, `DATA_PATH` in your settings:

- **`kept` has every file as it was sent.** Each name there is a long row of letters and numbers, made from what is in the file. So the same photo sent twice takes up its room once. The book never changes or deletes one of these files, and you should not either. The nightly backup saves them all.
- **A file that is still being sent is in `kept` too,** in the hidden folder `.clcbook-partial`. It is not in the backup. If the connection breaks, sending goes on from there. What nobody has gone on with for seven days is deleted by itself.
- **`made` has what the book can make again** from the files in `kept`, such as smaller copies of photos. It is not in the backup, and a restore does not bring it back.
- **`incoming` is for you to put photos into,** if you have many: see [below](#photos-from-a-folder). It is not in the backup either. The photos are, once the book has taken them in.

**If a page says that there is no room left on the server's drive,** nothing is lost: what is in the book stays, and no half file is left among the kept ones. A new file is not even begun if less than 100 MB would then be left on the drive. See how full it is:

```sh
df -h "$(sh ops/setting.sh DATA_PATH)" "$(sh ops/setting.sh BACKUP_PATH)"
```

You should see: a line for each drive. The number under `Avail` is the room that is left. The backup needs as much room again for each new file, so look at both. Then make room, in this order:

1. In the book, on the **Export** page, delete the files of everything and the PDFs that you no longer need. A file of everything can be as large as all the others together.
2. Clear away what old versions of the program left behind, with the command in part 4 of [Updating](#updating), if Docker is on the same drive.
3. Move something that does not belong to the book to another place, or put in a larger drive.

Do not delete anything in `kept`, `imports` or `pictures` to make room. After that, send the file again, or press the button to try again if the page still shows it.

<a id="photos-from-a-folder"></a>

### Many photos at once, from a folder on the server

You can add photos on the page **Photos** in your browser, also a whole folder of them. If you have thousands, or if they are on the server already, this way is faster, and no window has to stay open.

The folder is `incoming`, inside the folder for uploaded files. On Unraid that is `/mnt/cache/appdata/clc-book/uploads/incoming`, unless you chose another place. The book makes it when it starts.

**1. Copy your photos into it.** Folders inside it are fine: the name of the folder is kept with the name of each photo, and you can find photos by it. Copy them, and do not move the only ones you have. In a terminal on the server, begin with [the two lines for each time](#each-time). Write the folder with your photos after `FROM=`, in place of `/mnt/user/pictures/family`:

```sh
FROM=/mnt/user/pictures/family
D=$(sh ops/setting.sh DATA_PATH) && sudo cp -r --preserve=timestamps "$FROM/." "$D/incoming/" &&
sudo chown -R --reference="$D" "$D/incoming" && echo copied
```

You should see: `copied`, after some minutes if there are many. The second part of the command gives the copies to the user that the book runs as, or it could not read them.

If your photos are on another computer, copy them into any shared folder of the server first, and use the name of that folder after `FROM=`. On Unraid, a share with the name `pictures` is at `/mnt/user/pictures`. A program that shows the server's files, with buttons to copy them, works as well. If the book then says that it may not read some, run the command above from `D=` on, without the part with `cp`:

```sh
D=$(sh ops/setting.sh DATA_PATH) && sudo chown -R --reference="$D" "$D/incoming" && echo done
```

**2. Take them in.** In the book, as an admin, open **Photos** and choose **From the server**. It says how many photos stand in the folder, how much room they need, and whether that is there. Press **Take them in**. You can close the page. It goes on by itself, also after the server was started anew. PDFs and other files that somebody asks for come first.

**3. Look at the end what it says.** It names each file that could not be taken in, and why. A file that was still being copied is taken in the next time. A file that was written less than a minute ago is waited for. If a file ends too early, as when a copy was broken off, it is taken in and named. Copy the whole file into the folder under the same name and press the button again, and the list has a button to remove the damaged photo. Press the button again whenever you have put more into the folder: only what is new is read.

**4. Then you can empty the folder.** The book has its own copies in `kept`, and never changes what is in `incoming`. Until you empty it, the photos take up their room twice. Look at some of them in the book first.

```sh
D=$(sh ops/setting.sh DATA_PATH) && sudo find "$D/incoming" -mindepth 1 -delete && echo empty
```

What is passed over: files that are no photos, links to other places, and files and folders whose name begins with a dot. A photo that is in the library already is not added twice, even if its file has another name.

**About the room.** The photos need their own size on the drive of `DATA_PATH`, and about a twentieth more for the smaller copies. The next backup needs the same size again on the other drive. So 2,000 photos of 10 MB take 20 GB on each. The book leaves 100 MB free, and room for the smaller copies of all that it took in, because its database may be on the same drive. A photo that is too large for what is left is passed over and named. If next to nothing is left, the book stops there and says so. What was taken in by then is safe. Make room, and press the button again. Smaller copies that could not be made for want of room are made by themselves, some minutes after there is room.

### How much memory it takes

We measured it on a test machine with an almost empty book. Running and at rest, the whole book took about 650 MB, of which the database took 460 MB. While a new version was being built beside the running book, the whole machine, with its own system and the test programs, stayed just under 2 GB. Making a PDF takes more for a moment: for a book of 150,000 words, on 500 pages, about 750 MB on top, for some seconds. With 1,000 tags for people, places, and things in such a book, it was up to about 950 MB, for about ten seconds. A reading copy with 300 photos took about 1 GB. A single, very long chapter can take several GB for a moment.

So a machine with 1 GB is too small. One with 2 GB would be tight, above all during an update or while a long PDF is made. With 4 GB there is room to spare. On Unraid, that is what it adds to everything else you run. Many pictures and long recordings need room on the drive, not more memory. Reading a scanned page takes a few hundred MB for some seconds, but never at the same time as a PDF is made. Showing the pages of a PDF beside their words takes about as much, for at most two pages at once. A single, very large photo can take up to 1.3 GB for a moment, while its smaller copies are made. Photos are done one after another, so many of them take no more than one. While a reading copy or a Word file is made, its photos are there a second time, and go when it is done.
