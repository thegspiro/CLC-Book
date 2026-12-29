# shellcheck shell=sh
# What stack.sh, restore.sh and book.sh share: a throwaway Compose project with its own folders and
# settings. The script sets $test_name first, and writes $tmp/test.yaml before it uses dc.
# shellcheck disable=SC2154  # for $test_name

root=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd)
project="clc-$test_name-$$"
tmp=$(mktemp -d)

# Settings come from the test's own file only, never from this shell or a .env file.
required="PUBLIC_ORIGIN WEB_PORT DB_NAME DB_USER DB_PASSWORD DB_ROOT_PASSWORD DB_PATH DATA_PATH
BACKUP_PATH APP_UID APP_GID TZ BACKUP_HOUR"
for name in $required; do
    unset "$name"
done
unset COMPOSE_PROJECT_NAME COMPOSE_PROFILES COMPOSE_ENV_FILES
# A shell may have a COMPOSE_FILE that belongs to another program. One that is meant for this test
# names this repository's own file first.
case ${COMPOSE_FILE:-} in
"$root/compose.yaml" | "$root/compose.yaml:"*) ;;
*)
    [ -z "${COMPOSE_FILE:-}" ] ||
        echo "COMPOSE_FILE is not used: it does not begin with $root/compose.yaml" >&2
    COMPOSE_FILE=$root/compose.yaml
    ;;
esac
COMPOSE_FILE=$COMPOSE_FILE:$tmp/test.yaml
export COMPOSE_FILE

dc() {
    docker compose --progress quiet --env-file "$tmp/env" -p "$project" "$@"
}

# Runs a command as root on the temporary folders, which the containers give other owners.
as_root() {
    docker run --rm -v "$tmp:/t" --entrypoint sh mysql:9.7 -c "$1"
}

cleanup() {
    status=$?
    trap - EXIT INT TERM
    if [ "$status" -ne 0 ] && [ -f "$tmp/env" ]; then
        echo "--- the stack's last log lines ---" >&2
        dc logs --no-color --tail 30 >&2 || true
    fi
    if [ -f "$tmp/env" ]; then
        dc down --volumes --remove-orphans --timeout 60 >/dev/null 2>&1 || true
    fi
    docker image rm "$project-server" "$project-web" "$project-backup" "$project-server-next" \
        "$project-backup-next" >/dev/null 2>&1 || true
    docker volume rm "${project}_small" "${project}_tiny" "${project}_full" >/dev/null 2>&1 || true
    as_root 'find /t -mindepth 1 -delete' >/dev/null 2>&1 || true
    rm -rf "$tmp"
    exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

# The newest migration, by the name of its file.
for file in "$root"/server/migrations/versions/[0-9]*.py; do
    head=${file##*/}
done
# shellcheck disable=SC2034  # used by the scripts
head=${head%%_*}

passed=0
ok() {
    passed=$((passed + 1))
    echo "ok $passed - $1"
}
fail() {
    echo "not ok $((passed + 1)) - $1" >&2
    exit 1
}

# request NAME CURL-ARGUMENTS...: the status is printed, the answer is kept in $tmp/NAME.*
request() {
    answer=$1
    shift
    curl -sS --noproxy localhost,127.0.0.1 --max-time 20 \
        -D "$tmp/$answer.head" -o "$tmp/$answer.body" -w '%{http_code}' "$@"
}

health_is_ok() {
    [ "$(request health "$origin/api/health" 2>/dev/null)" = 200 ] &&
        [ "$(cat "$tmp/health.body")" = '{"status":"ok"}' ]
}

# wait_for SECONDS COMMAND...
wait_for() {
    end=$(($(date +%s) + $1))
    shift
    until "$@"; do
        [ "$(date +%s)" -lt "$end" ] || return 1
        sleep 2
    done
}

sql() {
    # shellcheck disable=SC2016  # the variables are the container's
    dc exec -T db sh -c \
        'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysql -uroot -N -e "$1" "$MYSQL_DATABASE"' sql "$1"
}

free_port() {
    tried=0
    while [ "$tried" -lt 50 ]; do
        candidate=$(awk -v seed="$$$tried" 'BEGIN { srand(seed); print 20000 + int(rand() * 20000) }')
        code=0
        curl -s -o /dev/null --noproxy 127.0.0.1 --max-time 2 "http://127.0.0.1:$candidate/" ||
            code=$?
        if [ "$code" = 7 ]; then # nothing listens there
            echo "$candidate"
            return
        fi
        tried=$((tried + 1))
    done
    fail "no free port found"
}

app_uid=$(id -u)
app_gid=$(id -g)
if [ "$app_uid" = 0 ]; then
    app_uid=10001
    app_gid=10001
fi
mkdir "$tmp/db" "$tmp/data" "$tmp/backup"
if [ "$(id -u)" = 0 ]; then
    chown "$app_uid:$app_gid" "$tmp/data" "$tmp/backup"
fi
port=$(free_port)
origin="http://localhost:$port"
# With signs that mean something to a shell, but not to Compose.
db_password="test-app-$$-ab(cd9&touch;x"
root_password="test-root-$$-password"
cat >"$tmp/env" <<END
PUBLIC_ORIGIN=$origin
WEB_PORT=$port
DB_NAME=clc_book
DB_USER=clcbook
DB_PASSWORD=$db_password
DB_ROOT_PASSWORD=$root_password
DB_PATH=$tmp/db
DATA_PATH=$tmp/data
BACKUP_PATH=$tmp/backup
APP_UID=$app_uid
APP_GID=$app_gid
TZ=Europe/London
BACKUP_HOUR=3
END
