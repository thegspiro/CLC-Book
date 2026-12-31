#!/bin/sh
# Puts the book back as it was in a backup:
#   docker compose stop api
#   docker compose run --rm restore                          lists the backups
#   docker compose run --rm restore db-2026-12-28.sql.gz     restores one
#   docker compose up -d --wait                              updates the database, and starts
#
# docs/restore.md is the guide. The last command cannot be forgotten: the server refuses a
# database that is not up to date, and one whose restore was not finished.
#
# It ends with 0 if everything is back, 1 if the restore was not done, and 4 if the writing is
# back but some uploaded files are not.
#
# Whether the server is running is asked of the database. The server holds a named lock there
# for as long as it runs, and this script takes the same lock and keeps it. So neither can start
# while the other is at work, wherever it was started from, and a lock left by one that crashed
# is freed by MySQL. The worker beside the server steps aside by itself, for a lock of its own.
set -eu
# shellcheck source=ops/backup/common.sh
. /usr/local/lib/clcbook/common.sh

MIGRATIONS=/usr/local/share/clcbook/migrations
AFTER_RESTORE=/usr/local/share/clcbook/after-restore.sql
AFTER_RESTORE_SOURCES=/usr/local/share/clcbook/after-restore-sources.sql
AFTER_RESTORE_SUBJECTS=/usr/local/share/clcbook/after-restore-subjects.sql
AFTER_RESTORE_SHARING=/usr/local/share/clcbook/after-restore-sharing.sql
AFTER_RESTORE_PHOTOS=/usr/local/share/clcbook/after-restore-photos.sql
RUN="docker compose run --rm restore"
SAVED=before-restore
# Holds one number: no restore of this book has given out a higher one. It is outside the
# database, so it is still there if that is half empty, or lost.
HIGHEST=highest-number
# No text is saved so often, and no table gets so many rows, between two restores. It is also what
# _HIGH_ID in server/clcbook/startup.py goes by.
LEAP=1000000
# The column for it ends at 2147483647, and the texts are still to be saved after this.
LAST_NUMBER=2146000000

if [ "$#" -gt 1 ]; then
    complain "Usage: $RUN FILE"
    exit 2
fi
require_settings
work=$(mktemp -d /tmp/restore.XXXXXX)
saved=    # the copy of the database as it was, once there is one
touched=  # whether the database has been changed
copied=0  # how many uploaded files were copied back
settled=
unkept=   # the number that could not be kept for the next restore, if so
locked=
partial=$BACKUPS/partial/before-restore.partial
to_see_more="What was reported is shown above."

give_up() {
    settled=yes
    complain ""
    complain "$1"
    if [ -n "$touched" ]; then
        complain ""
        complain "The restore was not finished, so the book cannot be opened yet. Nothing is lost."
        complain "To try again:  $RUN $file"
        [ -z "$saved" ] || complain "To go back to how it was before:  $RUN $saved"
    elif [ "$copied" -gt 0 ]; then
        complain "The writing has not been changed. $copied missing files were copied back, and stay."
    else
        complain "The book has not been changed."
    fi
    exit 1
}

finish() {
    code=$?
    trap - EXIT
    trap '' INT TERM HUP
    if [ "$code" -ne 0 ] && [ -z "$settled" ]; then
        # In a subshell, which this ends, so that what is below still goes.
        (give_up "The restore stopped for a reason it does not know.") || true
    fi
    # Without the lock it may be the work of another run.
    [ -z "$locked" ] || rm -f "${partial:?}" 2>/dev/null || true
    rm -rf "${work:?}"
    exit "$code"
}
trap finish EXIT

stopped() {
    trap '' INT TERM HUP
    kill -TERM 0
    give_up "The restore was stopped."
}
trap stopped INT TERM HUP

list_backups() {
    for folder in daily monthly "$SAVED"; do
        [ -d "$BACKUPS/$folder" ] || continue
        find "$BACKUPS/$folder" -maxdepth 1 -type f -name '*.sql.gz' -printf '%f\n' |
            LC_ALL=C sort -r >"$work/list"
        [ -s "$work/list" ] || continue
        case $folder in
        daily) echo "Every night, newest first:" ;;
        monthly) echo "The first of each month, newest first:" ;;
        *) echo "Saved before an earlier restore, newest first:" ;;
        esac
        sed 's/^/  /' "$work/list"
        found=yes
    done
}

if [ "$#" = 0 ]; then
    found=
    list_backups
    if [ -z "$found" ]; then
        complain "There are no backups in $BACKUP_PATH. Check BACKUP_PATH in .env, and that the drive is mounted."
        settled=yes
        exit 1
    fi
    echo
    echo "To restore one, copy its name to the end of this command:"
    echo "  $RUN "
    exit 0
fi

# --- The file, tested before anything else is touched ---

file=$1
for start in "$BACKUP_PATH/" "$BACKUPS/" ./; do
    file=${file#"$start"}
done
case $file in
/* | ../* | */../* | */..) give_up "The backup has to be in $BACKUP_PATH. Copy it into $BACKUP_PATH/daily first." ;;
*/*) ;;
*)
    for folder in daily monthly "$SAVED"; do
        if [ -f "$BACKUPS/$folder/$file" ]; then
            file=$folder/$file
            break
        fi
    done
    ;;
esac
# Sets $made, when it was made, and leaves the names of its tables in $work/wanted.tables.
test_backup() {
    # In a folder that this user may not enter, no file can be seen at all. The file itself is
    # asked for, because one that may be entered but not listed hides nothing.
    if ! ls -d -- "$BACKUPS/$file" >/dev/null 2>"$work/ls.err" &&
        grep -qi 'permission denied' "$work/ls.err"; then
        explain "$work/ls.err" "$(dirname -- "$BACKUPS/$file")"
        give_up "This backup cannot be read. $why"
    fi
    [ -f "$BACKUPS/$file" ] ||
        give_up "There is no backup named $file in $BACKUP_PATH. To see the names, run: $RUN"
    if ! inspect "$BACKUPS/$file"; then
        # Its reasons begin with "The file" if the fault is in the backup itself.
        case $why in
        "The file"*) give_up "This backup cannot be used. Choose another one. $why" ;;
        *) give_up "This backup cannot be read. $why" ;;
        esac
    fi
    sed -n "s/^revision = [\"']\([^\"']*\)[\"'].*/\1/p" "$MIGRATIONS"/*.py >"$work/known"
    has_line "$revision" "$work/known" ||
        give_up "This backup was made by a newer version of the platform than the one installed here. Update the platform first (git pull, then docker compose build), then restore again."
    cp "$work/dump.tables" "$work/wanted.tables"
    made=$completed
}
echo "Testing $file ..."
test_backup

# --- Nothing else may be using the database, from here to the end ---

# On a new server MySQL first makes its own files.
if ! wait_for_database 180; then
    case $why in
    "The database refuses"*) give_up "$why" ;;
    *) give_up "The database does not start. Look for these words in docs/restore.md, under \"If something looks different\". $why" ;;
    esac
fi
open_session || give_up "$why"
lock "$SERVER_LOCK" 5 ||
    give_up "${why:-The book is still running, and must be stopped first. Run: docker compose stop api}"
# The worker, which makes the PDFs, need not be stopped. It has its lock for moments only, and
# stands aside while this script has it.
lock "$WORKER_LOCK" 30 ||
    give_up "${why:-A PDF is still being stored. Try again in a minute. If this comes again, run: docker compose stop worker}"
if ! lock "$BACKUP_LOCK" 0; then
    [ -z "$why" ] || give_up "$why"
    echo "A backup is being made. Waiting for it to finish ..."
    lock "$BACKUP_LOCK" 3600 || give_up "${why:-The backup did not finish within an hour.}"
fi
locked=yes
lock "$DATABASE_LOCK" 60 ||
    give_up "${why:-An update is changing the database. Wait until it has finished.}"

# Again, now that no backup can take its place or delete it.
test_backup

# A second look, for anything that does not know of the lock: every connection is this script's.
nobody_else() {
    tries=0
    while :; do
        still_holds "$SERVER_LOCK" "$WORKER_LOCK" "$BACKUP_LOCK" "$DATABASE_LOCK" || return 1
        ask "SELECT COUNT(*) FROM performance_schema.processlist
            WHERE user = SUBSTRING_INDEX(USER(), '@', 1)
            AND id NOT IN (CONNECTION_ID(), $session_id)" || return 1
        [ "$answer" != 0 ] || return 0
        tries=$((tries + 1))
        if [ "$tries" -ge 10 ]; then
            why="Something else is using the database, and must be stopped first. Run: docker compose stop api"
            return 1
        fi
        sleep 1
    done
}
nobody_else || give_up "$why"

# The number from the earlier restores. It goes into SQL, so it has to be one.
used=0
if [ -d "$BACKUPS/$HIGHEST" ]; then
    give_up "$BACKUP_PATH/$HIGHEST is a folder, and should be a file that holds one number. Look for its name in docs/restore.md, under \"If something looks different\"."
elif [ -e "$BACKUPS/$HIGHEST" ]; then
    if ! used=$(cat "$BACKUPS/$HIGHEST" 2>"$work/highest.err"); then
        explain "$work/highest.err"
        give_up "$why"
    fi
    # Without what an editor may leave around it, such as a Windows line end.
    used=${used#"${used%%[![:space:]]*}"}
    used=${used%"${used##*[![:space:]]}"}
    case $used in
    '' | *[!0-9]* | ???????????*)
        give_up "The file $BACKUP_PATH/$HIGHEST is damaged: it should hold one number and nothing else. Look for its name in docs/restore.md, under \"If something looks different\"."
        ;;
    esac
fi

# new_number SQL: puts in $fresh a number that is at least this, and a leap above every id and
# every number of a text, a source, a record or an earlier version in the database, and keeps it
# for the next restore before it is used. If it cannot be kept, that is said, and the book comes
# back all the same. The tables may be of any version, half there, or gone.
new_number() {
    ask "SELECT table_name FROM information_schema.columns WHERE table_schema = DATABASE()
        AND column_name = 'revision'
        AND table_name IN ('pieces', 'piece_versions', 'sources', 'source_versions',
            'subjects', 'subject_versions', 'photos', 'photo_versions')" || return 1
    revisions=0
    for table in $answer; do
        revisions="GREATEST($revisions, (SELECT COALESCE(MAX(revision), 0) FROM $table))"
    done
    ask "SET SESSION information_schema_stats_expiry = 0;
        SELECT GREATEST($1, $revisions + $LEAP,
            CAST(COALESCE(MAX(auto_increment), 0) AS SIGNED) + $LEAP)
        FROM information_schema.tables WHERE table_schema = DATABASE()" || return 1
    fresh=$answer
    if [ "$fresh" -gt "$LAST_NUMBER" ]; then
        why="The next number for the texts would be $fresh, which is too high. Check the date and time of the server, and the number in the file $BACKUP_PATH/$HIGHEST."
        return 1
    fi
    was_unkept=$unkept
    unkept=
    if ! { mkdir -p "$BACKUPS/partial" && printf '%s\n' "$fresh" >"$partial"; } \
        2>"$work/highest.err"; then
        explain "$work/highest.err"
        unkept=$fresh
    elif ! publish "$partial" "$BACKUPS/$HIGHEST"; then
        unkept=$fresh
    fi
    # Said at once, in case this restore is cut off, and again at its end.
    [ -z "$unkept" ] || [ -n "$was_unkept" ] || say_unkept
}
say_unkept() {
    complain "The number $unkept could not be kept in $BACKUP_PATH/$HIGHEST. $why"
    complain "The restore goes on. But this number keeps pages from before it from writing over newer words."
    complain "Reload every page of the book that is still open, on every device, before you write anything new."
}

# --- A copy of how it is now ---

list_tables "$work/now" || give_up "$why"
if has_line "$UNFINISHED" "$work/now"; then
    ask "SELECT saved FROM $UNFINISHED LIMIT 1" || give_up "$why"
    saved=$answer
    touched=yes
    echo "An earlier restore was not finished. This one takes its place."
    [ -z "$saved" ] || echo "The book as it was before that one is still in $saved."
elif [ -s "$work/now" ]; then
    echo "Saving a copy of the database as it is now ..."
    target=$SAVED/$SAVED-$(date -d "@$(now)" +%Y-%m-%d-%H%M%S).sql.gz
    if ! mkdir -p "$BACKUPS/partial" 2>"$work/folder.err"; then
        explain "$work/folder.err"
        give_up "$why"
    fi
    dump "$partial" ||
        give_up "The database as it is now could not be saved first. If the database itself is damaged, docs/restore.md says how to start with an empty one. $why"
    publish "$partial" "$BACKUPS/$target" || give_up "$why"
    saved=$target
    echo "It is saved as $saved."
else
    echo "The database is empty, so there is nothing to save first."
fi

# --- The question ---

echo
echo "The book will be put back as it was on $made ($TZ time)."
echo "Whatever was written after that will no longer be in it."
[ -z "$saved" ] || echo "You can go back to how it is now, with:  $RUN $saved"
echo
printf 'To go on, type the word restore and press Enter: '
typed=
read -r typed || true
echo
[ "$typed" = restore ] || give_up "You did not type restore, so it was called off."
nobody_else || give_up "$why"

# --- The files. That only adds, and whatever goes wrong here, the writing comes back. ---

: >"$work/problems"
note() {
    complain "$1"
    printf '%s\n' "$1" >>"$work/problems"
}

echo "Comparing the uploaded files with their copies, and copying back what is missing ..."
full=
without_files=
if [ ! -d "$BACKUPS/files" ]; then
    without_files="No uploaded files were brought back: there is no folder $BACKUP_PATH/files."
    echo "$without_files"
else
    rm -f "${DATA:?}/$COPYING" 2>/dev/null || true
    : >"$work/kinds"
    compare_files "$BACKUPS/files" "$DATA" /dev/null || note "$why"
    while IFS= read -r line; do
        path=${line#*"$tab"}
        kind=${line%%"$tab"*}
        why=
        case $kind in
        copy)
            if [ -n "$full" ]; then
                note "$DATA_PATH/$path: there is no room for it."
                continue
            fi
            if copy_file "$BACKUPS/files" "$DATA" "$path" "$DATA/$COPYING"; then
                copied=$((copied + 1))
            else
                note "$DATA_PATH/$path: ${why:-its backup copy is gone.}"
                case $why in "There is no room"*) full=yes ;; esac
            fi
            continue
            ;;
        check)
            # Each is read whole: one that is damaged can still be as long as it was.
            if read_sum "$BACKUPS/files/$path"; then
                source=$sum
                if ! read_sum "$DATA/$path"; then
                    note "${why:-$DATA_PATH/$path is gone.}"
                elif [ "$sum" != "$source" ]; then
                    kind=differs
                fi
            else
                note "${why:-The backup copy of $path is gone.}"
            fi
            ;;
        esac
        [ "$kind" != differs ] ||
            note "$DATA_PATH/$path: it is there, but not the same as its backup copy. It was not touched. If it is damaged, copy it back from $BACKUP_PATH/files/$path."
    done <"$work/kinds"
    echo "Files copied back: $copied."
fi

# --- The database ---

# The copying can have taken hours, in which the locks may have been lost.
nobody_else || give_up "$why"
# A page that is still open must not take what comes now for what it knows. So the texts get a new
# number, and whatever is made from here on gets an id that nothing had before. One number serves
# for both: the seconds since 2025, or more if the clock does not go beyond what was given out.
# It is taken while the present tables are still there to be asked.
new_number "CAST(UNIX_TIMESTAMP() AS SIGNED) - 1735689600, $used + $LEAP" || give_up "$why"
echo "Restoring the database. Do not stop this ..."
touched=yes
# The mark comes first and goes last, so a restore that is cut off at any moment is known as one.
ask "CREATE TABLE IF NOT EXISTS $UNFINISHED (saved VARCHAR(255) NOT NULL PRIMARY KEY)
        COMMENT 'A restore was not finished. See docs/restore.md.';
    REPLACE INTO $UNFINISHED VALUES ('$saved')" || give_up "$why"
# Everything goes, so that nothing made by a later version is left beside the older tables.
ask "SELECT CONCAT('DROP ', IF(table_type = 'VIEW', 'VIEW', 'TABLE'), ' IF EXISTS \`',
            REPLACE(table_name, '\`', '\`\`'), '\`;')
        FROM information_schema.tables
        WHERE table_schema = DATABASE() AND table_name <> '$UNFINISHED'
    UNION ALL SELECT CONCAT('DROP ', routine_type, ' IF EXISTS \`',
            REPLACE(routine_name, '\`', '\`\`'), '\`;')
        FROM information_schema.routines WHERE routine_schema = DATABASE()
    UNION ALL SELECT CONCAT('DROP EVENT IF EXISTS \`', REPLACE(event_name, '\`', '\`\`'), '\`;')
        FROM information_schema.events WHERE event_schema = DATABASE()" || give_up "$why"
ask "SET FOREIGN_KEY_CHECKS = 0; $answer" || give_up "$why"

echo 1 >"$work/unpack.code"
{
    code=0
    gzip -dc "$BACKUPS/$file" || code=$?
    echo "$code" >"$work/unpack.code"
} | mysql --defaults-file="$OPTIONS" --default-character-set=utf8mb4 --binary-mode \
    --connect-timeout=10 "$DB_NAME" 2>"$work/load.err" &
if ! wait $!; then
    explain "$work/load.err"
    give_up "$why"
fi
[ "$(cat "$work/unpack.code")" = 0 ] || give_up "The backup could not be read to its end."
list_tables "$work/now" || give_up "$why"
grep -Fvx -e "$UNFINISHED" "$work/now" >"$work/now.tables" || true
same_content "$work/now.tables" "$work/wanted.tables" ||
    give_up "Not every table of the backup is in the database."

# What was used up or ended since then must not come back to life: nobody stays signed in, and
# setup links and half-done sign-ins are void.
for table in login_sessions challenges setup_links; do
    if has_line "$table" "$work/now"; then
        ask "DELETE FROM $table" || give_up "$why"
    fi
done
# A PDF that was being made is begun again. If the backup has the very job that the worker is at now,
# the worker would find its claim there, and store pages of the book as it was before. The try is
# given back, as it was not the job that ended it.
if has_line jobs "$work/now"; then
    ask "UPDATE jobs SET state = 'waiting', claim = NULL, seen_at = NULL,
        tries = GREATEST(tries, 1) - 1 WHERE state = 'running'" || give_up "$why"
fi
# Nor may a page that is still open take what comes now for what it knows.
# The new number, which has to be above those in the backup too: on a new server nothing else tells
# of them. A backup may be from before the sources, or before the texts, and the update that adds
# their tables goes on from the ids given here (_ids_after_restore in server/clcbook/startup.py).
new_number "$fresh" || give_up "$why"
if has_line pieces "$work/now"; then
    ask "SET @fresh = $fresh; $(cat "$AFTER_RESTORE")" || give_up "$why"
fi
# Its table is made after that of the sources. Without it, an update was cut off between the two,
# so there are no sources yet, and the next start makes the rest.
if has_line source_versions "$work/now"; then
    ask "SET @fresh = $fresh; $(cat "$AFTER_RESTORE_SOURCES")" || give_up "$why"
fi
# The same for the records of people, places and things.
if has_line subject_versions "$work/now"; then
    ask "SET @fresh = $fresh; $(cat "$AFTER_RESTORE_SUBJECTS")" || give_up "$why"
fi
# Nothing stays shared. Each of the statements there is for one table, and is run if that table is
# there: an update or a downgrade that was cut off leaves only some of them. What guests wrote stays:
# only the author sees it, and each guest their own once the part is published again.
for table in shares guest_passwords guest_devices; do
    if has_line "$table" "$work/now"; then
        ask "$(grep -E "^(UPDATE|DELETE FROM) $table( |;)" "$AFTER_RESTORE_SHARING")" ||
            give_up "$why"
    fi
done
# And for the photos.
if has_line photo_versions "$work/now"; then
    ask "SET @fresh = $fresh; $(cat "$AFTER_RESTORE_PHOTOS")" || give_up "$why"
fi
# MySQL itself sees to it that an id is above all that are there.
ask "SELECT CONCAT('ALTER TABLE \`', REPLACE(table_name, '\`', '\`\`'),
            '\` AUTO_INCREMENT = $fresh;')
        FROM information_schema.columns
        WHERE table_schema = DATABASE() AND extra LIKE '%auto_increment%'" || give_up "$why"
ask "$answer" || give_up "$why"
still_holds "$SERVER_LOCK" "$WORKER_LOCK" "$BACKUP_LOCK" "$DATABASE_LOCK" || give_up "$why"
ask "DROP TABLE $UNFINISHED" || give_up "$why"

settled=yes
unsolved=$(wc -l <"$work/problems")
echo
if [ "$unsolved" = 0 ]; then
    echo "The backup is restored."
    if [ -n "$without_files" ]; then
        echo "$without_files"
        echo "If the book had pictures or other files, copy the folder files from your old backup folder"
        echo "to $BACKUP_PATH, then restore the same backup again before you write anything new."
    fi
else
    echo "The writing is restored. These files are not:"
    head -n 20 "$work/problems" | sed 's/^/  - /'
    [ "$unsolved" -le 20 ] || echo "  - and $((unsolved - 20)) more, all named further up"
    echo "Nothing is lost: their copies are still in $BACKUP_PATH/files. Once this is put right,"
    echo "restore the same backup again before you write anything new, or copy them by hand."
fi
if [ -n "$unkept" ]; then
    echo
    complain "The number $unkept could not be kept in $BACKUP_PATH/$HIGHEST."
    complain "Reload every page of the book that is still open, on every device, before you write anything new."
fi
echo
echo "ONE STEP IS LEFT. The book stays closed until you run:"
echo "  docker compose up -d --wait"
[ "$unsolved" = 0 ] || exit 4
