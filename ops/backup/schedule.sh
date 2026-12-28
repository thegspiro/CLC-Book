# shellcheck shell=sh
# When the nightly backup is due. The hour is in $hour, from 0 to 23, and the zone in TZ.
# shellcheck disable=SC2154  # for $hour

DAY_SECONDS=86400

# due_on DAY: that day's moment, in seconds. In spring one hour does not exist, and the next one
# takes its place. When an hour comes twice, date chooses one of the two.
due_on() {
    at=$hour
    while [ "$at" -le 23 ]; do
        date -d "$1 $at:00" +%s 2>/dev/null && return
        at=$((at + 1))
    done
    # The last hour of a day does not exist, so it is the first moment of the next one.
    date -d "@$(($(date -d "$1 12:00" +%s) + 43200))" +%s
}

# last_due NOW: the latest moment, up to now, when a backup was due
last_due() {
    day=$(date -d "@$1" +%Y-%m-%d)
    due=$(due_on "$day")
    if [ "$due" -gt "$1" ]; then
        # From noon, because a day can have 23 or 25 hours.
        noon=$(date -d "$day 12:00" +%s)
        due=$(due_on "$(date -d "@$((noon - DAY_SECONDS))" +%Y-%m-%d)")
    fi
    echo "$due"
}

# wanted NOW LAST STARTING: whether to make a backup now. LAST is when the last good one was
# made, or empty. STARTING is "yes" until there has been one since this program started.
wanted() {
    [ -n "$2" ] || return 0
    # A time still to come was noted while the clock was wrong, and says nothing.
    [ "$2" -le $(($1 + 300)) ] || return 0
    [ "$2" -ge "$(last_due "$1")" ] || return 0
    [ "$3" = yes ] && [ $(($1 - $2)) -gt "$DAY_SECONDS" ]
}
