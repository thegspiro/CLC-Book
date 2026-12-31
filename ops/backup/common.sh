# shellcheck shell=sh
# What backup.sh and restore.sh share. It runs in the backup image only.
#
# A function that can fail returns 1 and leaves the reason, in words for a person, in $why.
# Each checks every step itself, because `set -e` is off inside a function whose result is
# looked at. The script sets $work, a folder in memory, and $to_see_more, where what the
# programs themselves said can be read.
# shellcheck disable=SC2154  # for those two

# shellcheck disable=SC2034  # some of these are used only by the scripts
{
    BACKUPS=/backups
    DATA=/data
    OPTIONS=/tmp/clcbook.cnf
    # Named locks on the database, as in server/clcbook/locks.py. MySQL frees a lock when the
    # connection holding it ends, however it ends, so a script that was killed blocks nobody.
    BACKUP_LOCK=clcbook_backup
    DATABASE_LOCK=clcbook_database
    SERVER_LOCK=clcbook_server
    WORKER_LOCK=clcbook_worker
    # A table that is there from before the database is emptied until a restore is complete. The
    # server, the migrations and the backups all refuse a database that has it.
    UNFINISHED=restore_unfinished
    # In a folder that files are copied to, the one being copied.
    COPYING=.clcbook-partial
}
why=
tab=$(printf '\t')
newline='
'
# The group may read the backups, so that they can be copied elsewhere. Nobody else may.
umask 027

complain() {
    printf '%s\n' "$1" >&2
}

now() {
    date +%s
}

# When the last good backup was made, as status.json has it. Nothing if that is not known.
noted_success() {
    sed -n 's/^  "last_success": "\([-0-9T:Z]*\)",*$/\1/p' "$BACKUPS/status.json" 2>/dev/null ||
        true
}

require_settings() {
    for name in DB_HOST DB_PORT DB_NAME DB_USER TZ BACKUP_PATH DATA_PATH; do
        value=
        eval "value=\${$name:-}"
        if [ -z "$value" ]; then
            complain "The setting $name is missing."
            exit 1
        fi
    done
    # An unknown time zone would be taken for UTC without a word.
    case $TZ in
    /* | *..*) zone= ;;
    *) zone=/usr/share/zoneinfo/$TZ ;;
    esac
    if [ ! -f "$zone" ]; then
        complain "TZ is not a time zone this system knows: $TZ. Use a name such as America/Chicago."
        exit 1
    fi
    # The password goes into a file in memory that only this user can read, and out of the
    # environment, so that no program started from here has it in its arguments or environment.
    if [ -n "${DB_PASSWORD:-}" ]; then
        (
            umask 077
            {
                printf '[client]\nhost=%s\nport=%s\nuser=%s\npassword="' \
                    "$DB_HOST" "$DB_PORT" "$DB_USER"
                printf '%s' "$DB_PASSWORD" | sed 's/[\\"]/\\&/g'
                printf '"\n'
            } >"$OPTIONS.new"
            mv -f "$OPTIONS.new" "$OPTIONS"
        )
    elif [ ! -f "$OPTIONS" ]; then
        complain "The setting DB_PASSWORD is missing."
        exit 1
    fi
    unset DB_PASSWORD
}

# host_path PATH: what a path in here is called on the server itself
host_path() {
    case $1 in
    "$BACKUPS"*) printf '%s' "$BACKUP_PATH${1#"$BACKUPS"}" ;;
    "$DATA"*) printf '%s' "$DATA_PATH${1#"$DATA"}" ;;
    *) printf '%s' "$1" ;;
    esac
}

# explain FILE [FOLDER]: what the messages of a program that failed come down to. The messages
# themselves go to the log.
explain() {
    cat "$1" >&2
    where=$(host_path "${2:-$BACKUPS}")
    if grep -qi -e 'no space left' -e 'quota exceeded' "$1"; then
        why="There is no room left on the drive that holds $where. Make room on it."
    elif grep -qi -e 'permission denied' -e 'read-only file system' \
        -e 'operation not permitted' "$1"; then
        why="$where cannot be used by user $(id -u):$(id -g), which the backups run as. Check that its drive is mounted. If it is, on the server run: sudo chown -R $(id -u):$(id -g) \"$where\""
    elif grep -qi -e 'not a directory' -e 'file exists' "$1"; then
        why="Something else in $where is in the way. Move it away first. $to_see_more"
    elif grep -q -e '\<104[459]\>' "$1"; then
        why="The database refuses DB_NAME, DB_USER or DB_PASSWORD. Check them in the settings file, .env."
    elif grep -q -e '\<200[2356]\>' -e '\<2013\>' "$1"; then
        why="The database did not answer. To see why, on the server run: docker compose logs --tail 50 db"
    else
        why="Something unexpected went wrong. $to_see_more"
    fi
}

# --- The database ---

# query SQL: one row to a line, with tabs between the columns
query() {
    if ! mysql --defaults-file="$OPTIONS" --default-character-set=utf8mb4 --batch --raw \
        --skip-column-names --connect-timeout=10 -e "$1" "$DB_NAME" 2>"$work/query.err"; then
        return 1
    fi
}

# ask SQL: the same, with the reason if it fails
ask() {
    query "$1" >"$work/answer" || {
        explain "$work/query.err"
        return 1
    }
    answer=$(cat "$work/answer")
}

# wait_for_database SECONDS
wait_for_database() {
    waited=0
    until query 'SELECT 1' >/dev/null; do
        if [ "$waited" -ge "$1" ]; then
            explain "$work/query.err"
            return 1
        fi
        [ $((waited % 20)) -ne 0 ] || complain "Waiting for the database, $waited seconds so far."
        sleep 2 &
        wait $!
        waited=$((waited + 2))
    done
}

# Opens the connection that holds the locks. It lasts as long as this script and what it
# started, because it reads from a pipe that only they hold open.
open_session() {
    mkfifo "$work/session.in" || return 1
    : >"$work/session.out"
    mysql --defaults-file="$OPTIONS" --batch --skip-column-names --unbuffered \
        --skip-reconnect --connect-timeout=10 \
        <"$work/session.in" >"$work/session.out" 2>"$work/session.err" &
    session=$!
    exec 8>"$work/session.in"
    answers=0
    # Nobody has to hurry at the question that a restore asks.
    session_says 'SET SESSION wait_timeout = 31536000; SELECT CONNECTION_ID();' || return 1
    session_id=$answer
}

# session_says SQL: runs it on that connection, and puts the one value it gives in $answer
session_says() {
    answers=$((answers + 1))
    # In a subshell: if the connection is gone, this write would end the script.
    (printf '%s\n' "$1" >&8) 2>/dev/null || true
    while :; do
        answer=$(sed -n "${answers}p" "$work/session.out")
        [ -z "$answer" ] || return 0
        if ! kill -0 "$session" 2>/dev/null; then
            explain "$work/session.err"
            return 1
        fi
        sleep 0.2 &
        wait $!
    done
}

# lock NAME SECONDS: fails if something else has it for that long
lock() {
    why=
    session_says "SELECT IFNULL(GET_LOCK('$1', $2), 0);" && [ "$answer" = 1 ]
}

unlock() {
    session_says "SELECT IFNULL(RELEASE_LOCK('$1'), 0);"
}

# still_holds NAME...: whether that connection is still there and has these locks. MySQL is asked,
# because the program at this end can be alive with its connection gone.
still_holds() {
    for held in "$@"; do
        if ! session_says "SELECT IFNULL(IS_USED_LOCK('$held') = CONNECTION_ID(), 0);" ||
            [ "$answer" != 1 ]; then
            why="The connection to the database was lost."
            return 1
        fi
    done
}

# list_tables FILE: writes the names of the database's tables there, in order
list_tables() {
    ask "SELECT table_name FROM information_schema.tables
        WHERE table_schema = DATABASE() AND table_type = 'BASE TABLE'" || return 1
    LC_ALL=C sort "$work/answer" >"$1"
}

has_line() {
    grep -Fqx -e "$1" "$2"
}

# The image has no cmp.
same_content() {
    first=$(sha256sum <"$1") && second=$(sha256sum <"$2") && [ "$first" = "$second" ]
}

# dump FILE: writes a whole, tested copy of the database there. That is never the place where a
# backup is looked for.
# --single-transaction reads everything as it was at one moment. --hex-blob keeps the file plain
# text. The masking policies are a feature of MySQL that only its root user may read.
dump() {
    list_tables "$work/tables" || return 1
    echo 1 >"$work/dump.code"
    {
        code=0
        mysqldump --defaults-file="$OPTIONS" --single-transaction --no-tablespaces \
            --set-gtid-purged=OFF --skip-masking-policies --hex-blob --tz-utc --routines \
            --events --triggers --default-character-set=utf8mb4 "$DB_NAME" \
            2>"$work/dump.err" || code=$?
        echo "$code" >"$work/dump.code"
    } | gzip >"$1" 2>"$work/gzip.err" &
    # Waited for, so that being told to stop is noticed at once.
    if ! wait $! || ! sync "$1" 2>>"$work/gzip.err"; then
        explain "$work/gzip.err"
        return 1
    fi
    # mysqldump can report an error and still end well, so what it says counts too.
    if [ "$(cat "$work/dump.code")" != 0 ] || grep -qv '\[Warning\]' "$work/dump.err"; then
        explain "$work/dump.err"
        return 1
    fi
    inspect "$1" || return 1
    if ! same_content "$work/tables" "$work/dump.tables"; then
        why="The copy of the database does not hold every table."
        return 1
    fi
}

# inspect FILE: tests a dump from end to end. Its tables are left in $work/dump.tables, and what
# else there is to know in $revision, $completed (when it was made) and $has_users.
inspect() {
    if ! gzip -t "$1" 2>"$work/gzip.err"; then
        if grep -qi -e 'permission denied' "$work/gzip.err"; then
            explain "$work/gzip.err" "$(dirname -- "$1")"
        elif grep -qi -e 'input/output error' "$work/gzip.err"; then
            why="$(host_path "$1") cannot be read from its drive, which may be failing."
        else
            why="The file is damaged or cut short: it does not unpack."
        fi
        return 1
    fi
    # Line breaks in the data are written as \n, so nothing that somebody typed can be taken for
    # the beginning of one of these lines.
    if ! gzip -dc "$1" | LC_ALL=C awk '
        /^CREATE TABLE `/ {
            name = $0
            sub(/^CREATE TABLE `/, "", name)
            sub(/` \($/, "", name)
            print "table " name
        }
        /^INSERT INTO `alembic_version` VALUES \(/ { split($0, part, "\047"); version = part[2] }
        /^INSERT INTO `users` / { users = "yes" }
        NF { last = $0 }
        END {
            print "revision " version
            print "users " users
            if (sub(/^-- Dump completed( on )?/, "", last)) print "completed " last
        }' >"$work/facts"; then
        why="The file could not be read to its end."
        return 1
    fi
    sed -n 's/^table //p' "$work/facts" | LC_ALL=C sort >"$work/dump.tables"
    revision=$(sed -n 's/^revision //p' "$work/facts")
    # shellcheck disable=SC2034  # used by the scripts
    has_users=$(sed -n 's/^users //p' "$work/facts")
    # shellcheck disable=SC2034
    completed=$(sed -n 's/^completed //p' "$work/facts")
    if ! grep -q '^completed ' "$work/facts"; then
        why="The file is cut short: the line that ends every complete copy is missing."
        return 1
    fi
    if ! has_line alembic_version "$work/dump.tables" || [ -z "$revision" ]; then
        why="The file is not a copy of the book's database."
        return 1
    fi
}

# publish PARTIAL FINAL: gives a finished file its real name, in one step, and sees that it lasts
publish() {
    if ! {
        mkdir -p -- "$(dirname -- "$2")" && sync "$1" && mv -fT -- "$1" "$2" &&
            sync "$(dirname -- "$2")"
    } 2>"$work/publish.err"; then
        explain "$work/publish.err"
        return 1
    fi
}

# --- Uploaded files ---

# list_files FOLDER FILE: writes "size<tab>time<tab>path" there for each ordinary file in it. Not
# for the zip files with everything in them, which server/clcbook/exports/everything.py makes: all
# that is in one is saved already, and each could be as large as all the rest. So they are neither
# saved nor brought back, and nobody misses them. Nor for the folder made/, which holds what can be
# made again from the other files, such as smaller copies of the photos. Nor for incoming/, where
# photos stand until they are taken in: whoever put them there has them elsewhere, or deletes them.
list_files() {
    if ! find "$1" -mindepth 1 \( -name "$COPYING" -o -path "$1/made" -o -path "$1/incoming" \) -prune -o \
        -type f ! -path "*$newline*" ! -path "$1/exports/*.zip" -printf '%s\t%T@\t%P\n' >"$2" 2>"$work/find.err"; then
        # One that was deleted meanwhile is no loss.
        grep -qv 'No such file or directory' "$work/find.err" || [ ! -d "$1" ] ||
            [ ! -s "$work/find.err" ] || return 0
        explain "$work/find.err" "$1"
        return 1
    fi
}

# compare_files FROM TO RECORD: writes "kind<tab>path" to $work/kinds for each file in FROM:
#   copy     it is not in TO
#   differs  TO has one of another size
#   same     nothing about it has changed since both were found to be equal, says RECORD
#   check    the sizes are equal, and only reading both can tell more
# If part of a folder cannot be read it fails, but what could be read is in $work/kinds.
compare_files() {
    unread=
    list_files "$1" "$work/from" || unread=$why
    list_files "$2" "$work/to" || unread=${unread:-$why}
    LC_ALL=C awk -F '\t' -v record="$3" -v to="$work/to" '
        function path(skip,  line) {
            line = $0
            while (skip-- > 0) sub(/^[^\t]*\t/, "", line)
            return line
        }
        FILENAME == record { known[path(3)] = $1 "\t" $2 "\t" $3; next }
        FILENAME == to { size[path(2)] = $1; time[path(2)] = $2; next }
        {
            name = path(2)
            if (!(name in size)) kind = "copy"
            else if (size[name] != $1) kind = "differs"
            else if (known[name] == $1 "\t" $2 "\t" time[name]) kind = "same"
            else kind = "check"
            print kind "\t" name
        }' "$3" "$work/to" "$work/from" >"$work/kinds" 2>"$work/awk.err" || {
        explain "$work/awk.err"
        return 1
    }
    why=$unread
    [ -z "$unread" ]
}

# read_sum FILE: puts its checksum in $sum. 2 if it is no longer there.
read_sum() {
    { sum=$(sha256sum <"$1"); } 2>"$work/read.err" && return 0
    if grep -qi 'no such file' "$work/read.err"; then return 2; fi
    cat "$work/read.err" >&2
    why="The file $(host_path "$1") cannot be read."
    if grep -qi 'permission denied' "$work/read.err"; then
        why="$why On the server run: sudo chown $(id -u):$(id -g) \"$(host_path "$1")\""
    else
        why="$why Its drive may be failing."
    fi
    return 1
}

# copy_file FROM TO PATH PARTIAL: 2 if FROM no longer has it, which is no failure
copy_file() {
    # Read by itself first, so that what fails after this is known to be the writing.
    read_sum "$1/$3" || return $?
    wanted=$sum
    # Never over something that is there.
    if [ -e "$2/$3" ] || [ -L "$2/$3" ]; then
        why="Something else is in the place of $(host_path "$2/$3"). Move it away first."
        return 1
    fi
    if ! cp --preserve=timestamps -- "$1/$3" "$4" 2>"$work/copy.err"; then
        rm -f -- "${4:?}" 2>/dev/null || true
        explain "$work/copy.err" "$2"
        return 1
    fi
    if ! read_sum "$4" || [ "$sum" != "$wanted" ]; then
        rm -f -- "${4:?}" || true
        why="The file $3 changed while it was being copied."
        return 1
    fi
    if ! { mkdir -p -- "$(dirname -- "$2/$3")" && sync "$4" && mv -nT -- "$4" "$2/$3"; } \
        2>"$work/copy.err"; then
        rm -f -- "${4:?}" || true
        explain "$work/copy.err" "$2"
        return 1
    fi
}
