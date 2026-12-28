#!/bin/sh
# Makes a backup every night at BACKUP_HOUR in TZ, for as long as it runs.
#
# Twice a minute it asks one question: has there been a good backup since the last time one was
# due? So it does not matter that the machine was off, that the clock was changed, or that an
# hour came twice or not at all. After a failure it tries again in an hour.
set -eu
# shellcheck source=ops/backup/common.sh
. /usr/local/lib/clcbook/common.sh
# shellcheck source=ops/backup/schedule.sh
. /usr/local/lib/clcbook/schedule.sh

# Touched while this loop is alive; the health check looks at its age.
ALIVE=/tmp/alive
RETRY_SECONDS=3600
# For when there was nothing to do yet, or something else was busy.
SOON_SECONDS=600

case ${BACKUP_HOUR:-} in
[0-9] | [01][0-9] | 2[0-3])
    hour=${BACKUP_HOUR#0}
    hour=${hour:-0}
    ;;
*)
    complain "BACKUP_HOUR must be a whole hour from 0 to 23. Set it in .env, then run: docker compose up -d"
    exit 1
    ;;
esac
require_settings

# In seconds, or nothing.
last_success() {
    noted=$(noted_success)
    [ -z "$noted" ] || date -d "$noted" +%s 2>/dev/null || true
}

# Also after one that somebody made by hand: the site says that it is tried again.
last_failed() {
    grep -q '^  "ok": false,$' "$BACKUPS/status.json" 2>/dev/null
}

# Seconds that no change of the clock moves.
steady() {
    cut -d . -f 1 /proc/uptime
}

child=
stop() {
    trap '' INT TERM HUP
    # A backup that is running gets this too, and cleans up after itself.
    kill -TERM 0
    [ -z "$child" ] || wait "$child" || true
    echo "Stopped."
    exit 0
}
trap stop INT TERM HUP

echo "A backup is made every night at $hour:00, $TZ time."
starting=yes
try_after=0
while :; do
    touch "$ALIVE"
    if [ "$(steady)" -ge "$try_after" ] &&
        { last_failed || wanted "$(now)" "$(last_success)" "$starting"; }; then
        backup-now --wait 300 &
        child=$!
        while kill -0 "$child" 2>/dev/null; do
            touch "$ALIVE"
            sleep 1 &
            wait $! || true
        done
        code=0
        wait "$child" || code=$?
        child=
        case $code in
        0) starting=no pause=60 ;;
        3 | 75) pause=$SOON_SECONDS ;;
        *) pause=$RETRY_SECONDS ;;
        esac
        try_after=$(($(steady) + pause))
    fi
    sleep 30 &
    wait $! || true
done
