#!/bin/sh
# Prints one of the folders named in .env, for the commands in the guides:
#   sh ops/setting.sh BACKUP_PATH
# It only reads the file. A shell must never run it: a password in it may hold any sign.
# Without a full path it prints nothing and fails, so that no command goes on without one.
set -eu

name=${1:?name a setting}
file=$(dirname -- "$0")/../.env
if [ ! -r "$file" ]; then
    echo "The settings file .env is not in the platform's folder, or cannot be read." >&2
    exit 1
fi
# As Compose reads it: the last one counts, with or without quotes, and what follows " #" is not
# part of it.
value=$(tr -d '\r' <"$file" | sed -n "s/^[[:space:]]*\(export[[:space:]]\{1,\}\)\{0,1\}${name}[[:space:]]*=[[:space:]]*//p" |
    sed -n '$p' | sed -e '/^"/{s/^"\([^"]*\)".*/\1/;b' -e '}' -e "/^'/{s/^'\([^']*\)'.*/\1/;b" -e '}' \
    -e 's/[[:space:]]\{1,\}#.*//' -e 's/[[:space:]]*$//')
while [ "${value%/}" != "$value" ]; do
    value=${value%/}
done
case $value in
*\$*)
    echo "$name in .env has a \$ in it. Write the folder's whole name there." >&2
    exit 1
    ;;
/*) printf '%s\n' "$value" ;;
*)
    echo "$name in .env is not a folder's full name, such as /mnt/backups/book." >&2
    exit 1
    ;;
esac
