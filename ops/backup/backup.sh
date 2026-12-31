#!/bin/sh
# Makes one backup: docker compose run --rm backup backup-now
#
# In the backup folder:
#   daily/db-YYYY-MM-DD.sql.gz   the 14 newest
#   monthly/db-YYYY-MM.sql.gz    the first good one of each month, the 12 newest
#   files/                       every uploaded file, and every PDF and Word file that was made, but
#                                not the zip files with everything, nor what is in made/, which can be
#                                made again, nor the photos in incoming/ that are not taken in yet;
#                                nothing is ever deleted from it
#   files-checked                which files are known to be equal in both places
#   before-restore/              what restore.sh saves first; never deleted
#   highest-number               the highest number a restore gave to a text; see restore.sh
#   partial/                     work in progress, never a backup
#   status.json                  how the last backup went; the site reads it
#
# It ends with 0 if everything is saved, 1 if not, 3 if there is no book to back up yet, and 75
# if another backup or a restore is running.
set -eu
# shellcheck source=ops/backup/common.sh
. /usr/local/lib/clcbook/common.sh

DAILY_KEPT=14
MONTHLY_KEPT=12

wait_seconds=10
if [ "$#" = 2 ] && [ "$1" = --wait ]; then
    wait_seconds=$2
elif [ "$#" -gt 0 ]; then
    complain "Usage: docker compose run --rm backup backup-now"
    exit 2
fi
require_settings
work=$(mktemp -d /tmp/backup.XXXXXX)
partial=$BACKUPS/partial
to_see_more="To see what, on the server run: docker compose logs --tail 50 backup"
last_success=$(noted_success)
database_file=
copied=0
settled= # whether this run's result has been said

# As a JSON string. A file's name in a message may hold anything.
json() {
    if [ -z "$1" ]; then
        printf null
    else
        printf '"%s"' "$(printf '%s' "$1" | iconv -c -f UTF-8 -t UTF-8 | tr -d '\000-\037\177' |
            sed 's/[\\"]/\\&/g')"
    fi
}

# write_status true|false MESSAGE. The file is replaced whole or not at all.
write_status() {
    settled=yes
    finished=$(date -u -d "@$(now)" +%Y-%m-%dT%H:%M:%SZ)
    [ "$1" = false ] || last_success=$finished
    {
        echo '{'
        echo "  \"finished_at\": \"$finished\","
        echo "  \"ok\": $1,"
        echo "  \"message\": $(json "$2"),"
        echo "  \"last_success\": $(json "$last_success"),"
        echo "  \"database_file\": $(json "$database_file"),"
        echo "  \"files_copied\": $copied"
        echo '}'
    } >"$work/status.json"
    if ! cp "$work/status.json" "$BACKUPS/status.json.partial" ||
        ! sync "$BACKUPS/status.json.partial" ||
        ! mv -fT "$BACKUPS/status.json.partial" "$BACKUPS/status.json"; then
        rm -f "$BACKUPS/status.json.partial" || true
        complain "status.json could not be written. The site will soon say that the backup is late."
        return 1
    fi
}

# What a run that was cut off left behind. This one holds the lock, so nobody is using it.
clear_partial() {
    [ ! -d "$partial" ] || find "$partial" -mindepth 1 -delete
}

fail() {
    # First, to make room for the status if the drive is full.
    [ -z "$locked" ] || clear_partial 2>/dev/null || true
    complain "The backup failed. $1"
    write_status false "$1" || true
    exit 1
}

finish() {
    code=$?
    trap - EXIT
    trap '' INT TERM HUP
    if [ "$code" -ne 0 ] && [ -z "$settled" ]; then
        # In a subshell, which this ends, so that the folder below still goes.
        (fail "The backup stopped for a reason it does not know. $to_see_more") || true
    fi
    rm -rf "${work:?}"
    exit "$code"
}
trap finish EXIT

# Told to stop. Nothing failed, and the next start makes up for it.
stopped() {
    trap '' INT TERM HUP
    settled=yes
    kill -TERM 0
    [ -z "$locked" ] || clear_partial 2>/dev/null || true
    complain "The backup was stopped before it was complete."
    exit 143
}
trap stopped INT TERM HUP

# keep NUMBER FOLDER PATTERN: deletes all but the newest, by the date in their names
keep() {
    find "$BACKUPS/$2" -maxdepth 1 -type f -name "$3" -printf '%f\n' | LC_ALL=C sort -r |
        tail -n "+$(($1 + 1))" | while IFS= read -r old; do
        # If the clock is wrong, today's may look like the oldest. It is never the one to go.
        [ "$2/$old" = "$database_file" ] || rm -f -- "${BACKUPS:?}/${2:?}/${old:?}"
    done
}

# --- One at a time, while nobody is changing how the database is built ---

locked=
wait_for_database "$wait_seconds" || fail "$why"
open_session || fail "$why"
if ! lock "$BACKUP_LOCK" 0; then
    [ -z "$why" ] || fail "$why"
    settled=yes
    complain "Another backup, or a restore, is running. Try again when it has finished."
    exit 75
fi
locked=yes
lock "$DATABASE_LOCK" 300 ||
    fail "${why:-An update was changing the database for more than five minutes. If none is running, on the server run: docker compose restart db}"

if ! {
    mkdir -p "$BACKUPS/daily" "$BACKUPS/monthly" "$BACKUPS/files" "$partial" &&
        clear_partial && touch "$partial/writable"
} 2>"$work/folders.err"; then
    explain "$work/folders.err"
    fail "$why"
fi

# --- Is this the book? ---

list_tables "$work/tables" || fail "$why"
if has_line "$UNFINISHED" "$work/tables"; then
    fail "A restore was not finished, so the database holds only part of the book. Finish it first, as docs/restore.md says."
fi
# Nobody can sign in to a copy of a book in which no account has a passkey, as between
# setup-link and the first passkey. That is not the book yet.
accounts=0
passkeys=0
if has_line alembic_version "$work/tables" && has_line users "$work/tables"; then
    ask 'SELECT EXISTS (SELECT 1 FROM users)' || fail "$why"
    accounts=$answer
    if has_line passkeys "$work/tables"; then
        ask 'SELECT EXISTS (SELECT 1 FROM passkeys JOIN users ON users.id = passkeys.user_id)' ||
            fail "$why"
        passkeys=$answer
    fi
fi
if [ "$passkeys" != 1 ]; then
    earlier=$(find "$BACKUPS/daily" "$BACKUPS/monthly" -name 'db-*.sql.gz' -print -quit)
    if [ -z "$last_success$earlier" ]; then
        settled=yes
        clear_partial
        complain "There is no book to back up yet: no account in the database has a passkey."
        exit 3
    fi
    missing="The database has no account in it"
    [ "$accounts" != 1 ] || missing="No account in the database has a passkey"
    fail "$missing, so it is not the book. Nothing was saved, and the earlier backups are untouched. If the book has disappeared, follow docs/restore.md."
fi

# --- The writing ---

today=$(date -d "@$(now)" +%Y-%m-%d)
name=db-$today.sql.gz
dump "$partial/$name.partial" || fail "$why"
[ "$has_users" = yes ] || fail "The copy of the database has no account in it."
still_holds "$BACKUP_LOCK" "$DATABASE_LOCK" || fail "$why"
publish "$partial/$name.partial" "$BACKUPS/daily/$name" || fail "$why"
database_file=daily/$name
echo "The writing is saved in $BACKUP_PATH/$database_file."
unlock "$DATABASE_LOCK" || true
but="The writing is saved, but the rest of the backup is not."

month=db-${today%-*}.sql.gz
if [ ! -e "$BACKUPS/monthly/$month" ]; then
    if ! cp "$BACKUPS/daily/$name" "$partial/$month.partial" 2>"$work/month.err"; then
        explain "$work/month.err"
        fail "$but $why"
    fi
    same_content "$BACKUPS/daily/$name" "$partial/$month.partial" ||
        fail "$but The month's own copy did not come out right."
    publish "$partial/$month.partial" "$BACKUPS/monthly/$month" || fail "$but $why"
fi

# --- The files. One that fails does not stop the others, unless the drive is full. ---

problem=
problems=0
note() {
    problems=$((problems + 1))
    [ -n "$problem" ] || problem=$1
    complain "$1"
}

record=$BACKUPS/files-checked
[ -f "$record" ] || record=/dev/null
compare_files "$DATA" "$BACKUPS/files" "$record" || note "$why"
# An empty folder is what a drive that is not mounted looks like. That is a failure, not a remark
# beside "all is well": only a failure is shown on every page, and while the drive is away nothing
# new is being backed up.
if [ "$problems" = 0 ] && [ ! -s "$work/from" ] && [ -s "$work/to" ]; then
    note "The folder $DATA_PATH is empty, but $(wc -l <"$work/to") files were saved from it before. Check that its drive is mounted. To bring the files back, follow docs/restore.md. If you deleted them all on purpose, rename the folder $BACKUP_PATH/files."
fi
: >"$work/good"
while IFS= read -r line; do
    kind=${line%%"$tab"*}
    path=${line#*"$tab"}
    case $kind in
    copy)
        code=0
        copy_file "$DATA" "$BACKUPS/files" "$path" "$partial/file" || code=$?
        case $code in
        0) copied=$((copied + 1)) ;;
        2) continue ;; # deleted meanwhile
        *)
            note "$why"
            case $why in "There is no room"*) break ;; esac
            continue
            ;;
        esac
        ;;
    check)
        code=0
        read_sum "$DATA/$path" || code=$?
        source=$sum
        [ "$code" != 0 ] || read_sum "$BACKUPS/files/$path" || code=$?
        case $code in
        0) [ "$sum" = "$source" ] || kind=differs ;;
        2) continue ;; # deleted meanwhile
        *)
            note "$why"
            continue
            ;;
        esac
        ;;
    esac
    if [ "$kind" = differs ]; then
        note "The file $path is not the same as its backup copy, and neither was touched. Compare $DATA_PATH/$path with $BACKUP_PATH/files/$path. If the first one is right, rename the second. If the second one is right, copy it over the first."
    else
        printf '%s\n' "$path" >>"$work/good"
    fi
done <"$work/kinds"
odd=$(find "$DATA" -mindepth 1 \( ! -type f ! -type d -o -path "*$newline*" \) -printf x -quit 2>/dev/null || true)
[ -z "$odd" ] ||
    note "The folder $DATA_PATH holds a link, or a name with a line break in it. Neither can be backed up."

# The files now known to be equal, with the size and both times that say nothing has changed.
if ! list_files "$BACKUPS/files" "$work/to"; then
    note "$why"
elif ! LC_ALL=C awk -F '\t' -v good="$work/good" -v to="$work/to" '
    FILENAME == good { wanted[$0] = 1; next }
    { name = $0; sub(/^[^\t]*\t[^\t]*\t/, "", name) }
    FILENAME == to { time[name] = $2; next }
    name in wanted && name in time { print $1 "\t" $2 "\t" time[name] "\t" name }
' "$work/good" "$work/to" "$work/from" >"$partial/files-checked" 2>"$work/record.err"; then
    explain "$work/record.err"
    note "$why"
else
    publish "$partial/files-checked" "$BACKUPS/files-checked" || note "$why"
fi
if [ "$problems" -gt 1 ]; then
    problem="There are $problems problems, which can all be seen with \"docker compose logs --tail 200 backup\". The first one: $problem"
fi
[ "$problems" = 0 ] || fail "$but $problem"

# --- Only now that everything is saved may the oldest ones go ---

keep "$DAILY_KEPT" daily 'db-[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9].sql.gz'
keep "$MONTHLY_KEPT" monthly 'db-[0-9][0-9][0-9][0-9]-[0-9][0-9].sql.gz'
clear_partial
write_status true "" || exit 1
echo "The backup is complete. New files copied: $copied."
