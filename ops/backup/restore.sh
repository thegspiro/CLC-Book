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
# Whether the server is running is asked of the database. The server holds a named lock there
# for as long as it runs, and this script takes the same lock and keeps it. So neither can start
# while the other is at work, wherever it was started from, and a lock left by one that crashed
# is freed by MySQL.
set -eu
# shellcheck source=ops/backup/common.sh
. /usr/local/lib/clcbook/common.sh

MIGRATIONS=/usr/local/share/clcbook/migrations
RUN="docker compose run --rm restore"
SAVED=before-restore

if [ "$#" -gt 1 ]; then
    complain "Usage: $RUN FILE"
    exit 2
fi
require_settings
work=$(mktemp -d /tmp/restore.XXXXXX)
saved=    # the copy of the database as it was, once there is one
touched=  # whether the database has been changed
settled=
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
    rm -f "${partial:?}" 2>/dev/null || true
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
[ -f "$BACKUPS/$file" ] ||
    give_up "There is no backup named $file in $BACKUP_PATH. To see the names, run: $RUN"
echo "Testing $file ..."
inspect "$BACKUPS/$file" || give_up "This backup cannot be used. Choose another one. $why"
sed -n "s/^revision = [\"']\([^\"']*\)[\"'].*/\1/p" "$MIGRATIONS"/*.py >"$work/known"
has_line "$revision" "$work/known" ||
    give_up "This backup was made by a newer version of the platform than the one installed here. Update the platform first (git pull, then docker compose build), then restore again."
cp "$work/dump.tables" "$work/wanted.tables"
made=$completed

# --- Nothing else may be using the database, from here to the end ---

wait_for_database 120 || give_up "$why"
open_session || give_up "$why"
lock "$SERVER_LOCK" 5 ||
    give_up "${why:-The book is still running, and must be stopped first. Run: docker compose stop api}"
if ! lock "$BACKUP_LOCK" 0; then
    [ -z "$why" ] || give_up "$why"
    echo "A backup is being made. Waiting for it to finish ..."
    lock "$BACKUP_LOCK" 3600 || give_up "${why:-The backup did not finish within an hour.}"
fi
lock "$DATABASE_LOCK" 60 ||
    give_up "${why:-An update is changing the database. Wait until it has finished.}"

# A second look, for anything that does not know of the lock: every connection is this script's.
nobody_else() {
    tries=0
    while :; do
        kill -0 "$session" 2>/dev/null || {
            why="The connection to the database was lost."
            return 1
        }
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

# --- The files first: that only adds, so if it fails the book is as it was ---

echo "Comparing the uploaded files with their copies, and copying back what is missing ..."
rm -f "${DATA:?}/$COPYING"
mkdir -p "$BACKUPS/files" 2>"$work/folder.err" || {
    explain "$work/folder.err"
    give_up "$why"
}
compare_files "$BACKUPS/files" "$DATA" /dev/null || give_up "$why"
copied=0
differ=0
while IFS= read -r line; do
    path=${line#*"$tab"}
    kind=${line%%"$tab"*}
    # Each is read whole: one that is damaged can still be as long as it was.
    if [ "$kind" = check ] && ! same_content "$BACKUPS/files/$path" "$DATA/$path"; then
        kind=differs
    fi
    case $kind in
    copy)
        copy_file "$BACKUPS/files" "$DATA" "$path" "$DATA/$COPYING" || give_up "$why"
        copied=$((copied + 1))
        ;;
    differs)
        differ=$((differ + 1))
        complain "Not touched, but not the same as its backup copy: $DATA_PATH/$path"
        ;;
    esac
done <"$work/kinds"
echo "Files copied back: $copied."

# --- The database ---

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
ask "DROP TABLE $UNFINISHED" || give_up "$why"

echo
echo "The backup is restored."
[ "$differ" = 0 ] ||
    echo "Files that are not the same as their backup copy, listed above: $differ. They were not touched. If one is damaged, copy it back from $BACKUP_PATH/files."
echo
echo "ONE STEP IS LEFT. The book stays closed until you run:"
echo "  docker compose up -d --wait"
