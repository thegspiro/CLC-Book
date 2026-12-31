#!/bin/sh
# Starts the whole stack from nothing and checks it from outside.
#
# Uses its own Compose project and temporary folders, and removes only those, so it can run on a
# machine that has a real install. Needs Docker with Compose, curl and openssl.
# To add a Compose file of your own (for a build proxy, say), set COMPOSE_FILE to
# "<repository>/compose.yaml:<your file>".
set -eu
test_name=stack
# shellcheck source=ops/test/common.sh
. "$(dirname -- "$0")/common.sh"

mkdir "$tmp/hold"
chmod 755 "$tmp/hold"

header() {
    grep -i "^$2:" "$tmp/$1.head" | sed 's/^[^:]*: *//' | tr -d '\r'
}

# Every response carries each of these, once.
check_headers() {
    for name in content-security-policy x-content-type-options referrer-policy x-robots-tag \
        permissions-policy cache-control strict-transport-security; do
        count=$(grep -ci "^$name:" "$tmp/$1.head" || true)
        [ "$count" = 1 ] || fail "$1: $count $name headers"
    done
    [ "$(header "$1" x-content-type-options)" = nosniff ] || fail "$1: nosniff"
    [ "$(header "$1" x-robots-tag)" = "noindex, nofollow" ] || fail "$1: X-Robots-Tag"
    [ "$(header "$1" strict-transport-security)" = "max-age=31536000" ] ||
        fail "$1: Strict-Transport-Security"
    case $(header "$1" content-security-policy) in
    "default-src 'none'; "*"frame-ancestors 'none'"*) ;;
    *) fail "$1: Content-Security-Policy" ;;
    esac
    case $(header "$1" permissions-policy) in
    *"publickey-credentials-get=(self)"*) ;;
    *) fail "$1: Permissions-Policy" ;;
    esac
    if grep -qi '^server:.*[0-9]' "$tmp/$1.head"; then fail "$1: the server's version shows"; fi
}

# Lets the test hold MySQL back: while the flag file is there, the server starts a minute late.
cat >"$tmp/test.yaml" <<END
services:
  db:
    entrypoint:
      - sh
      - -c
      - 'if [ -f /hold/flag ]; then sleep 60; fi; exec docker-entrypoint.sh "\$\$@"'
      - db
    volumes:
      - $tmp/hold:/hold:ro
END

# 1
for name in $required; do
    grep -v "^$name=" "$tmp/env" >"$tmp/env.missing"
    if docker compose --env-file "$tmp/env.missing" -p "$project" config >"$tmp/config.out" 2>&1; then
        fail "config passes without $name"
    fi
    grep -q "variable $name " "$tmp/config.out" || fail "the message does not name $name"
done
dc config --quiet || fail "config with every setting"
ok "each required setting that is missing is named"

# 2, as a first install does it: nothing built yet
dc up -d --wait --wait-timeout 600 || fail "up from empty folders"
dc logs --no-color migrate | grep -q "Ran migration 0001" || fail "migrate does not say what ran"
ok "up from empty folders"

# 3
[ "$(request page "$origin/")" = 200 ] || fail "/ is not 200"
grep -q '<div id="root">' "$tmp/page.body" || fail "/ is not the app"
health_is_ok || fail "/api/health"
ok "the app and its health answer through WEB_PORT"

# 4
published=$(dc port db 3306 2>/dev/null || true)
case $published in
'' | *:0) ;;
*) fail "the database is published at $published" ;;
esac
ok "the database has no published port"

# 5
for service in api web worker backup; do
    # shellcheck disable=SC2016
    users=$(dc exec -T "$service" sh -c \
        'for p in /proc/[0-9]*; do awk "/^Uid:/ { print \$2 }" "$p/status" 2>/dev/null; done; true')
    [ -n "$users" ] || fail "no processes seen in $service"
    if echo "$users" | grep -qx 0; then fail "a $service process runs as root"; fi
done
[ "$(dc exec -T api id -u)" = "$app_uid" ] || fail "api does not run as APP_UID"
id=$(dc ps -q worker)
docker inspect -f '{{.HostConfig.ReadonlyRootfs}} {{.HostConfig.CapDrop}} {{.Config.User}}
{{range $name, $_ := .NetworkSettings.Networks}}{{$name}} {{end}}
{{range .Mounts}}{{.Destination}}={{.RW}} {{end}}' "$id" >"$tmp/worker"
printf 'true [ALL] %s\n%s_db \n/data=true \n' "$app_uid:$app_gid" "$project" |
    diff - "$tmp/worker" >&2 || fail "the worker is not closed down"
ok "api, web, worker and backup do not run as root, and the worker reaches only what it needs"

# 6
check_headers page
policy=$(header page content-security-policy)
hash=$(awk 'BEGIN { RS = "\001" } {
    s = substr($0, index($0, "<script>") + 8); printf "%s", substr(s, 1, index(s, "</script>") - 1)
}' "$tmp/page.body" | openssl dgst -sha256 -binary | openssl base64)
# Every directive with exactly these sources, and no other directive.
allowed="base-uri 'none'
connect-src 'self'
default-src 'none'
font-src 'self'
form-action 'self'
frame-ancestors 'none'
img-src 'self'
manifest-src 'self'
media-src 'self'
script-src 'self' 'sha256-$hash'
style-src 'self'"
# One directive to a line, its sources in order, and the lines in order.
directives=$(printf '%s\n' "$policy" | tr ';' '\n' | LC_ALL=C awk 'NF {
    for (i = 3; i <= NF; i++)
        for (j = i; j > 2 && $j < $(j - 1); j--) { t = $j; $j = $(j - 1); $(j - 1) = t }
    $1 = $1
    print
}' | LC_ALL=C sort)
[ "$directives" = "$allowed" ] || fail "the policy is not exactly what is allowed: $policy"
ok "only the site itself and the scheme script are allowed"

# 7
touch "$tmp/hold/flag"
started=$(date +%s)
dc restart db api web >/dev/null 2>&1 || fail "restart"
sleep 20
[ "$(request down "$origin/api/health")" = 503 ] || fail "no 503 while the database is away"
[ "$(cat "$tmp/down.body")" = '{"error":"unavailable"}' ] || fail "what 503 says"
check_headers down
wait_for 240 health_is_ok || fail "health does not come back by itself"
[ $(($(date +%s) - started)) -ge 60 ] || fail "MySQL was not held back"
dc logs --no-color api | grep -q "Waiting for the database" || fail "api did not say it waited"
rm "$tmp/hold/flag"
ok "everything recovers by itself after MySQL starts 60 seconds late"

# 8
dc run --rm -T api clcbook setup-link --name "Stack Test" >"$tmp/link" 2>"$tmp/link.err" ||
    fail "setup-link with run"
grep -q "^$origin/setup#" "$tmp/link" || fail "no setup link was printed"
# Every container is removed, so what is read next can only come from the folder.
dc down --timeout 60 || fail "down"
dc up -d --wait --wait-timeout 300 || fail "up again"
dc exec -T api clcbook setup-link --name "Someone Else" >"$tmp/link" 2>"$tmp/link.err" ||
    fail "setup-link with exec"
grep -q "An admin already exists" "$tmp/link.err" || fail "the account is gone"
[ "$(sql 'SELECT display_name FROM users')" = "Stack Test" ] || fail "the account changed"
dc logs --no-color migrate | grep -q "The database is up to date" ||
    fail "migrate does not say that it is up to date"
ok "down and up keep the account; setup-link works with run and exec"

# 9
asset=$(sed -n 's/.*src="\(\/assets\/[^"]*\.js\)".*/\1/p' "$tmp/page.body")
[ -n "$asset" ] || fail "no script in the page"
[ "$(request asset "$origin$asset")" = 200 ] || fail "the script"
check_headers asset
[ "$(header asset cache-control)" = "public, max-age=31536000, immutable" ] || fail "asset caching"
[ "$(header page cache-control)" = no-cache ] || fail "page caching"
[ "$(request build "$origin/build.json")" = 200 ] || fail "the id of the build"
check_headers build
[ "$(header build cache-control)" = no-store ] || fail "the id of the build is kept"
build=$(sed -n 's/^{"build":"\([0-9a-f]\{16\}\)"}$/\1/p' "$tmp/build.body")
[ -n "$build" ] || fail "what the id of the build is"
grep -q "<meta name=\"build\" content=\"$build\"" "$tmp/page.body" || fail "the page has another id"
[ "$(request manifest "$origin/manifest.json")" = 200 ] || fail "the manifest of the app"
check_headers manifest
[ "$(header manifest content-type)" = application/json ] || fail "the manifest is not sent as JSON"
[ "$(header manifest cache-control)" = no-cache ] || fail "an old manifest is kept"
[ "$(request missing "$origin/assets/nothing.js")" = 404 ] || fail "a missing asset is not 404"
check_headers missing
[ "$(header missing cache-control)" = no-cache ] || fail "a missing asset is kept"
[ "$(request folder "$origin/assets/")" = 404 ] || fail "the assets folder"
[ "$(request deep "$origin/settings/passkeys")" = 200 ] || fail "an unknown path"
grep -q '<div id="root">' "$tmp/deep.body" || fail "an unknown path is not the app"
check_headers deep
[ "$(request health "$origin/api/health")" = 200 ] || fail "health"
check_headers health
[ "$(header health cache-control)" = no-store ] || fail "api answers are kept"
[ "$(request unknown "$origin/api/nothing")" = 404 ] || fail "an unknown api path"
[ "$(cat "$tmp/unknown.body")" = '{"error":"not_found"}' ] || fail "an unknown api path's answer"
check_headers unknown
ok "headers are on the page, an asset, a 404 and the api, each once; caching is right"

# 10
visit() {
    request limit -X POST -H "Origin: $origin" -H "CF-Connecting-IP: $1" \
        -H 'Content-Type: application/json' -d '{}' "$origin$2"
}
accepted=0
count=0
while [ "$count" -lt 30 ]; do
    status=$(visit 203.0.113.7 /api/auth/options)
    [ "$status" = 429 ] && break
    [ "$status" = 200 ] || fail "sign-in options answered $status"
    accepted=$((accepted + 1))
    count=$((count + 1))
done
[ "$status" = 429 ] || fail "no rate limit"
[ "$accepted" -ge 21 ] || fail "limited after only $accepted tries"
[ "$(cat "$tmp/limit.body")" = '{"error":"slow_down"}' ] || fail "what 429 says"
check_headers limit
[ "$(visit 203.0.113.7 /api/setup/options)" = 429 ] || fail "setup is not limited"
[ "$(visit 203.0.113.7 /api/read/enter)" = 429 ] || fail "the guest password is not limited"
[ "$(visit 203.0.113.8 /api/auth/options)" = 200 ] || fail "another visitor is limited too"
[ "$(visit 203.0.113.8 /api/read/enter)" = 422 ] || fail "another guest is limited too"
[ "$(request other -H 'CF-Connecting-IP: 203.0.113.7' "$origin/api/read")" = 200 ] ||
    fail "the limit reaches what readers get"
# One IPv6 visitor has all addresses that begin with the same four groups, however they are written.
count=0
while [ "$count" -lt 30 ] && [ "$(visit "2001:db8:7::$count" /api/auth/options)" = 200 ]; do
    count=$((count + 1))
done
[ "$count" -ge 21 ] && [ "$count" -lt 30 ] || fail "$count tries from the addresses of one IPv6 visitor"
[ "$(visit 2001:db8:7:0:1:2:3:4 /api/auth/options)" = 429 ] || fail "a long address is another visitor"
[ "$(visit 2001:db8:7:1::1 /api/auth/options)" = 200 ] || fail "another IPv6 visitor is limited too"
[ "$(request other -H 'CF-Connecting-IP: 203.0.113.7' "$origin/api/health")" = 200 ] ||
    fail "the limit reaches beyond sign-in, setup and the guest password"
# What guests write is counted apart, and reading it is not.
comments=/api/read/aaaaaaaaaaaaaaaaaaaaaa/comments
count=0
while [ "$count" -lt 30 ] && [ "$(visit 203.0.113.9 "$comments")" = 422 ]; do
    count=$((count + 1))
done
[ "$count" -ge 11 ] && [ "$count" -lt 30 ] || fail "$count comments from one visitor"
[ "$(visit 203.0.113.9 "$comments")" = 429 ] || fail "comments are not limited"
[ "$(cat "$tmp/limit.body")" = '{"error":"slow_down"}' ] || fail "what 429 says to a guest"
[ "$(visit 203.0.113.10 "$comments")" = 422 ] || fail "another guest cannot comment"
[ "$(visit 203.0.113.9 /api/read/enter)" = 422 ] || fail "comments count as guest passwords"
[ "$(request other -H 'CF-Connecting-IP: 203.0.113.9' "$origin$comments")" = 404 ] ||
    fail "the limit reaches who reads comments"
ok "sign-in, setup, the guest password and comments are limited to each visitor, answering 429 slow_down"

# 11
dd if=/dev/zero of="$tmp/big" bs=1024 count=1100 2>/dev/null
[ "$(request big -X POST -H "Origin: $origin" --data-binary "@$tmp/big" \
    "$origin/api/auth/options")" = 413 ] || fail "a large body is accepted"
[ "$(cat "$tmp/big.body")" = '{"error":"too_large"}' ] || fail "what 413 says"
check_headers big
ok "a body over 1 MB is refused with too_large"

# 12
# Someone signed in, and a chapter. The token is made up, and good for this database only.
session=stack-test-session
sql "INSERT INTO login_sessions (token_hash, user_id, created_at, last_seen_at, expires_at, user_agent)
    SELECT UNHEX(SHA2('$session', 256)), id, UTC_TIMESTAMP(6), UTC_TIMESTAMP(6),
        UTC_TIMESTAMP(6) + INTERVAL 1 DAY, 'test' FROM users;
    INSERT INTO pieces (id, kind, place, position, title, note, text, updated_at)
    VALUES (1, 'chapter', 'body', 0, 'Large', '', '{\"type\":\"doc\",\"content\":[{\"type\":\"paragraph\"}]}',
        UTC_TIMESTAMP(6))" || fail "add a session and a chapter"
send() {
    name=$1
    method=$2
    path=$3
    shift 3
    request "$name" -X "$method" -H "Origin: $origin" -H "Cookie: __Host-clc_session=$session" \
        -H 'Content-Type: application/json' "$@" "$origin/api$path"
}
# a_text MEGABYTES: a text of that size, in paragraphs of about 1 KB.
a_text() {
    awk -v count="$(($1 * 1024))" 'BEGIN {
        word = "stone river "
        while (length(words) < 957) words = words word
        words = substr(words, 1, 957)
        printf "{\"type\":\"doc\",\"content\":["
        for (i = 1; i <= count; i++)
            printf "%s{\"type\":\"paragraph\",\"content\":[{\"type\":\"text\",\"text\":\"%s\"}]}", (i > 1 ? "," : ""), words
        printf "]}"
    }'
}
[ "$(send opened POST /pieces/1/editing -d '{"device":"Stack","take":false}')" = 200 ] ||
    fail "opening a chapter"
token=$(sed 's/^{"token":"\([^"]*\)".*/\1/' "$tmp/opened.body")
for size in 7 9; do
    { printf '{"token":"%s","revision":0,"text":' "$token" && a_text "$size" && printf '}'; } \
        >"$tmp/save.$size"
    { printf '{"reason":"unsent","text":' && a_text "$size" && printf '}'; } >"$tmp/unsent.$size"
done
[ "$(wc -c <"$tmp/save.7")" -gt 7000000 ] || fail "the large text is not large"
[ "$(send saved PUT /pieces/1/text --data-binary "@$tmp/save.7")" = 200 ] ||
    fail "a text of 7 MB is not saved: $(cat "$tmp/saved.body")"
grep -q '^{"revision":1,' "$tmp/saved.body" || fail "what saving says"
check_headers saved
[ "$(send kept POST /pieces/1/versions --data-binary "@$tmp/unsent.7")" = 200 ] ||
    fail "unsent words of 7 MB are not kept"
[ "$(send read GET /pieces/1)" = 200 ] || fail "a text of 7 MB cannot be read"
[ "$(wc -c <"$tmp/read.body")" -gt 7000000 ] || fail "the text comes back short"
too_large() {
    [ "$(send large "$@")" = 413 ] || fail "$1 $2 is not refused"
    [ "$(cat "$tmp/large.body")" = '{"error":"too_large"}' ] || fail "what 413 says for $1 $2"
    check_headers large
}
too_large PUT /pieces/1/text --data-binary "@$tmp/save.9"
too_large POST /pieces/1/versions --data-binary "@$tmp/unsent.9"
dd if=/dev/zero of="$tmp/big" bs=1024 count=1500 2>/dev/null
for request in "PATCH /pieces/1/text" "PUT /pieces/1/versions" "POST /pieces/1/restore" \
    "POST /pieces/1/editing" "PUT /pieces/1/text/x" "PATCH /versions/1" "POST /outline/pieces"; do
    too_large "${request% *}" "${request#* }" --data-binary "@$tmp/big"
done
# A piece of a large file has a limit of its own, which nginx and the server have to agree on. No
# such upload has been begun, so what gets through is not found.
dd if=/dev/zero of="$tmp/piece" bs=1048576 count=4 2>/dev/null
[ "$(send piece PUT "/uploads/1/file?at=0" --data-binary "@$tmp/piece")" = 404 ] ||
    fail "a piece of 4 MB does not get through: $(cat "$tmp/piece.body")"
[ "$(cat "$tmp/piece.body")" = '{"error":"not_found"}' ] || fail "what 404 says for a piece"
check_headers piece
for size in 4500 6000; do # more than the server takes, and more than nginx does
    dd if=/dev/zero of="$tmp/big" bs=1024 count="$size" 2>/dev/null
    too_large PUT "/uploads/1/file?at=0" --data-binary "@$tmp/big"
done
dd if=/dev/zero of="$tmp/big" bs=1024 count=1500 2>/dev/null
too_large POST /uploads --data-binary "@$tmp/big"
too_large PUT /uploads/1/file/x --data-binary "@$tmp/big"
ok "a text of 7 MB is saved, one of 9 MB is not, a piece of a file has 4 MB, and all else stays at 1 MB"

# 13, as the server does it: from Python, without rights, on a read-only filesystem
dc exec -T api python - >"$tmp/formatted" <<'END' || fail "the formatter does not run"
from clcbook.sources.formatter import format_book

cite = {"type": "source", "source_id": 1, "locator": {"type": "page", "value": "6-7"}}
note = {"id": "a1b2c3d4e5f6", "unsure": False, "parts": [cite | {"prefix": "", "suffix": ""}]}
fields = {"title": "Stone River", "author": [{"given": "Ann", "family": "Doe"}]}
source = {"id": 1, "kind": "book", "fields": fields, "always_listed": False}
book = format_book("18", [source], [[note]])
print(ascii("".join(run["text"] for run in book.chapters[0][0]["runs"])))
END
[ "$(cat "$tmp/formatted")" = "'Ann Doe, Stone River (n.d.), 6\\u20137.'" ] ||
    fail "what the formatter says: $(cat "$tmp/formatted")"
ok "the formatter runs in the server image"

# 13a, the same for what reads scans
dc exec -T worker python - >"$tmp/scanned" <<'END' || fail "scans cannot be read"
import pathlib, tempfile
from PIL import Image, ImageDraw, ImageFont
from clcbook.attached import outside

page = Image.new("L", (1240, 600), 255)
ImageDraw.Draw(page).text((80, 200), "Stone River Hall", 0, ImageFont.load_default(90))
with tempfile.TemporaryDirectory() as folder:
    path = pathlib.Path(folder) / "scan.pdf"
    page.save(path, resolution=150)
    print(outside.scanned(path, 0, lambda process, seconds: process.wait(seconds)))
END
grep -q "Stone River Hall" "$tmp/scanned" || fail "what a scan says: $(cat "$tmp/scanned")"
ok "scans are read in the server image"

# 14
db_address=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' \
    "$(dc ps -q db)")
[ -n "$db_address" ] || fail "the database has no address to probe"
dc exec -T web nc -z -w 3 api 8000 || fail "the probe cannot even reach api"
dc exec -T api python -c 'import socket; socket.create_connection(("db", 3306), 3)' ||
    fail "api cannot reach db"
if dc exec -T web nc -z -w 3 db 3306 2>/dev/null; then fail "web reaches db by name"; fi
if dc exec -T web nc -z -w 3 "$db_address" 3306 2>/dev/null; then
    fail "web reaches db by address"
fi
ok "web cannot reach the database"

# 15
sql "UPDATE alembic_version SET version_num = '9999'" || fail "change the version"
dc restart api >/dev/null 2>&1 || fail "restart api"
said() {
    dc logs --no-color api | grep -q "another version of the server"
}
wait_for 60 said || fail "api does not say why it stops"
[ "$(request wrong "$origin/api/health")" = 503 ] || fail "api serves a wrong database"
if dc run --rm -T migrate >"$tmp/migrate.out" 2>&1; then fail "migrate accepts it"; fi
grep -q "another version of the server" "$tmp/migrate.out" || fail "what migrate says"
if grep -q Traceback "$tmp/migrate.out"; then fail "migrate shows a traceback"; fi
sql "UPDATE alembic_version SET version_num = '$head'" || fail "put the version back"
dc up -d --wait --wait-timeout 300 || fail "recovery"
ok "a database at the wrong migration stops the server with a plain message"

# 16, after the worker had to stand aside
pdf_is() {
    [ "$(send pdfs GET /exports)" = 200 ] || fail "the PDFs are not listed"
    grep -q "\"state\":\"$1\"" "$tmp/pdfs.body"
}
pdf_ends() { ! pdf_is waiting && ! pdf_is running; }
# has_pdf ID: it comes down, and is the file in the data folder
has_pdf() {
    [ "$(send pdf GET "/exports/$1/file")" = 200 ] || fail "the PDF does not come down"
    [ "$(header pdf content-type)" = application/pdf ] || fail "it is not sent as a PDF"
    check_headers pdf
    [ "$(head -c 5 "$tmp/pdf.body")" = %PDF- ] || fail "it is not a PDF"
    [ -e "$tmp/data/exports/$(sha256sum <"$tmp/pdf.body" | cut -d ' ' -f 1).pdf" ] ||
        fail "its file is not in the data folder"
}
sql "INSERT INTO pieces (id, kind, place, position, title, note, text, updated_at)
    VALUES (2, 'chapter', 'body', 1, 'Small', '', '{\"type\":\"doc\",\"content\":[{\"type\":\"paragraph\"}]}',
        UTC_TIMESTAMP(6)),
    (3, 'chapter', 'body', 2, 'Long', '', CONCAT('{\"type\":\"doc\",\"content\":[{\"type\":\"paragraph\"}',
        REPEAT(CONCAT(',{\"type\":\"paragraph\",\"content\":[{\"type\":\"text\",\"text\":\"',
            REPEAT('stone river ', 80), '\"}]}'), 2000), ']}'), UTC_TIMESTAMP(6))" || fail "add chapters"
[ "$(send asked POST /exports -d '{"layout":"draft","piece_ids":[2]}')" = 201 ] ||
    fail "a PDF cannot be asked for: $(cat "$tmp/asked.body")"
wait_for 60 pdf_ends || fail "no PDF within a minute: $(cat "$tmp/pdfs.body")"
pdf_is "done" || fail "the PDF failed: $(cat "$tmp/pdfs.body")"
has_pdf 1
# Killed from inside, which Docker takes for a crash, in the middle of the long one, which takes seconds.
[ "$(send asked POST /exports -d '{"layout":"draft","piece_ids":[3]}')" = 201 ] ||
    fail "a second PDF cannot be asked for"
wait_for 60 pdf_is running || fail "the long PDF is not begun"
dc exec -T worker python -c 'import os; os.kill(-1, 9)' >/dev/null 2>&1 || true
pdf_is running || fail "the worker was not in the middle of it"
restarted() { [ "$(docker inspect -f '{{.RestartCount}}' "$(dc ps -q worker)")" -ge 1 ]; }
wait_for 30 restarted || fail "the worker does not come back"
# It is free again after two minutes. The test does not wait for them.
sql "UPDATE jobs SET seen_at = seen_at - INTERVAL 3 MINUTE WHERE state = 'running'"
wait_for 180 pdf_ends || fail "the PDF is not made after the restart: $(cat "$tmp/pdfs.body")"
if pdf_is failed; then fail "the PDF failed after the restart: $(cat "$tmp/pdfs.body")"; fi
has_pdf 2
[ "$(sql 'SELECT tries FROM jobs WHERE id = 2')" = 2 ] || fail "it was not begun twice"
ok "a PDF is made, comes down and is kept, also if the worker is killed in the middle of it"

# 17
[ "$(send source POST /sources -d '{"key":"a1b2c3d4e5f6","kind":"book","note":"","always_listed":true,
    "fields":{"title":"Stone River","author":[{"given":"Ann","family":"Doe"}]}}')" = 200 ] ||
    fail "a source is not added: $(cat "$tmp/source.body")"
# The whole book is typeset to learn the page, and the large chapters would only take time.
sql "UPDATE pieces SET text = '{\"type\":\"doc\",\"content\":[{\"type\":\"paragraph\"}]}'" ||
    fail "empty the chapters"
[ "$(send asked POST /exports -d '{"layout":"draft","piece_ids":null,"only":"bibliography"}')" = 201 ] ||
    fail "the bibliography cannot be asked for: $(cat "$tmp/asked.body")"
wait_for 60 pdf_ends || fail "no bibliography within a minute: $(cat "$tmp/pdfs.body")"
if pdf_is failed; then fail "the bibliography failed: $(cat "$tmp/pdfs.body")"; fi
has_pdf 3
ok "the bibliography is made alone, by the formatter in the worker, comes down and is kept"

# 17b, as from an iPhone, since the image has to have what reads that. Only the image itself can draw
# one here.
dc exec -T worker python - >"$tmp/photo" <<'END' || fail "no photo can be drawn"
import sys

import pillow_heif
from PIL import Image

pillow_heif.register_heif_opener()
Image.linear_gradient("L").resize((2000, 1500)).convert("RGB").save(sys.stdout.buffer, "HEIF")
END
size=$(wc -c <"$tmp/photo")
[ "$(send begun POST /uploads -d "{\"purpose\":\"photo\",\"file_name\":\"Pier.HEIC\",\"bytes\":$size,
    \"key\":\"a1b2c3d4e5f6\"}")" = 200 ] || fail "a photo cannot be sent: $(cat "$tmp/begun.body")"
[ "$(send piece PUT "/uploads/1/file?at=0" --data-binary "@$tmp/photo")" = 200 ] ||
    fail "a photo does not arrive: $(cat "$tmp/piece.body")"
[ "$(send photo POST /photos -d '{"key":"a1b2c3d4e5f6","upload_id":1}')" = 200 ] ||
    fail "a photo is not added: $(cat "$tmp/photo.body")"
sum=$(sha256sum <"$tmp/photo" | cut -d ' ' -f 1)
# The address names the file, as a photo can be given another one.
large="/photos/1/file/large?file=$(printf %.12s "$sum")"
photo_is_made() { [ "$(send large GET "$large")" != 202 ]; }
wait_for 60 photo_is_made || fail "the photo is not prepared within a minute"
[ "$(header large content-type)" = image/jpeg ] || fail "it cannot be shown: $(cat "$tmp/large.body")"
[ "$(header large cache-control)" = "private, max-age=31536000, immutable" ] ||
    fail "how long a browser keeps it: $(header large cache-control)"
[ "$(header large etag)" = "\"$sum\"" ] || fail "its tag"
[ "$(send unnamed GET /photos/1/file/large)" = 200 ] || fail "a copy without the name of its file"
[ "$(header unnamed cache-control)" = "private, no-cache" ] ||
    fail "a browser keeps what can change: $(header unnamed cache-control)"
[ "$(send original GET /photos/1/file/original)" = 200 ] || fail "the original does not come down"
check_headers original
cmp "$tmp/photo" "$tmp/original.body" || fail "the original is not as it was sent"
# many PATH [OTHER]: how often each status comes when a visitor asks for it 120 times at once, as over
# HTTP/2, and for the other 40 times
many() {
    awk -v url="$origin$1" -v other="${2:+$origin$2}" -v out="$tmp/many" 'BEGIN {
        for (i = 0; i < (other == "" ? 120 : 160); i++)
            printf "url = \"%s\"\noutput = \"%s\"\n", (i < 120 ? url : other), out
    }' >"$tmp/many.urls"
    curl -sS --noproxy localhost,127.0.0.1 --max-time 60 --parallel --parallel-immediate \
        --parallel-max 160 -H 'CF-Connecting-IP: 203.0.113.20' -H "Cookie: __Host-clc_session=$session" \
        -w '%{http_code}\n' -K "$tmp/many.urls" | sort | uniq -c | awk '{ printf "%s:%s ", $2, $1 }'
}
for size in small large; do
    answers=$(many "/api/photos/1/file/$size" /api/photos)
    [ "$answers" = "200:160 " ] || fail "a wall of $size photos: $answers"
done
case $(many /api/photos/1/file/original) in
*429:*) ;;
*) fail "one visitor may take more than 50 connections" ;;
esac
ok "a photo of an iPhone is sent, prepared by the worker on its read-only filesystem, and shown, also 120 at once"

# 17c, more than there are threads and connections together, as each visitor may have 50
slug=stacktestlink_22signs0
sql "INSERT INTO shares (slug, piece_id, audience, title, body, fine, published_at)
    VALUES ('$slug', 2, 'public', 'Small', '{\"book\":{\"title\":\"\",\"author\":\"\"},\"blocks\":[]}', '[]',
        UTC_TIMESTAMP(6))" || fail "publish a chapter"
[ "$(send opened POST /pieces/1/editing -d '{"device":"Stack","take":true}')" = 200 ] ||
    fail "opening the chapter again"
[ "$(send read GET /pieces/1)" = 200 ] || fail "the chapter cannot be read"
revision=$(sed -n 's/.*"revision":\([0-9]*\).*/\1/p' "$tmp/read.body")
printf '{"token":"%s","revision":%s,"text":{"type":"doc","content":[{"type":"paragraph"}]}}' \
    "$(sed 's/^{"token":"\([^"]*\)".*/\1/' "$tmp/opened.body")" "$revision" >"$tmp/save.again"
awk -v api="$origin/api" -v origin="$origin" -v session="$session" -v slug="$slug" -v tmp="$tmp" '
    function ask(path, visitor, more) {
        printf "%surl = \"%s%s\"\noutput = \"%s/many\"\nmax-time = 60\n", (n++ ? "next\n" : ""), api, path, tmp
        printf "write-out = \"%%{http_code}\\n\"\nheader = \"CF-Connecting-IP: %s\"\n%s", visitor, more
    }
    BEGIN {
        known = "header = \"Cookie: __Host-clc_session=" session "\"\n"
        split("/me /outline /pieces/2 /photos /sources /subjects /exports", own, " ")
        for (i = 0; i < 49; i++) {
            ask(own[i % 7 + 1], "203.0.113.21", known)
            ask(i % 2 ? "/read" : "/read/" slug, "203.0.113.22", "")
        }
        ask("/read", "203.0.113.22", "")
        ask("/pieces/1/text", "203.0.113.21", known "request = PUT\nheader = \"Origin: " origin "\"\n" \
            "header = \"Content-Type: application/json\"\ndata-binary = \"@" tmp "/save.again\"\n")
    }' >"$tmp/mixed"
for _ in 1 2 3; do
    began=$(date +%s)
    answers=$(curl -sS --noproxy localhost,127.0.0.1 --parallel --parallel-immediate --parallel-max 100 \
        -K "$tmp/mixed" | sort | uniq -c | awk '{ printf "%s:%s ", $2, $1 }')
    # The first save counts up the revision. The same one sent again is answered as saved.
    [ "$answers" = "200:100 " ] || fail "a hundred requests at once: $answers"
    [ $(($(date +%s) - began)) -lt 15 ] || fail "a hundred requests at once took too long"
done
ok "a hundred requests at once from two visitors, a save among them, all get an answer"

# 18, the list of records is long, as each brings its biography
long=$(awk 'BEGIN { for (i = 0; i < 1500; i++) printf "She kept the mill by the stone river. " }')
[ "$(send record POST /subjects -d "{\"key\":\"a1b2c3d4e5f8\",\"kind\":\"person\",\"thing\":null,
    \"name\":\"Doe, Ann\",\"others\":[],\"note\":\"\",\"facts\":{\"story\":\"$long\",\"rows\":[]}}")" = 200 ] ||
    fail "a record is not added: $(cat "$tmp/record.body")"
# packed NAME: whether it came packed. Curl does not unpack it by itself.
packed() { [ "$(header "$1" content-encoding)" = gzip ]; }
[ "$(send plain GET /subjects)" = 200 ] || fail "the records are not listed"
if packed plain; then fail "it is packed for who did not ask for that"; fi
header plain vary | grep -qi accept-encoding || fail "Vary, on an answer that is not packed"
[ "$(send small GET /subjects -H 'Accept-Encoding: gzip')" = 200 ] || fail "the packed records"
packed small || fail "a long answer is not packed"
header small vary | grep -qi accept-encoding || fail "Vary, on a packed answer"
check_headers small
[ "$(wc -c <"$tmp/small.body")" -lt $(($(wc -c <"$tmp/plain.body") / 5)) ] || fail "it is hardly smaller"
gzip -dc <"$tmp/small.body" | cmp -s - "$tmp/plain.body" || fail "unpacked it is not the same"
[ "$(send short GET /health -H 'Accept-Encoding: gzip')" = 200 ] || fail "health"
if packed short; then fail "a short answer is packed"; fi
[ "$(send whole GET /exports/1/file -H 'Accept-Encoding: gzip')" = 200 ] || fail "the PDF"
if packed whole; then fail "a PDF is packed again"; fi
[ -n "$(header whole content-length)" ] || fail "the length of the PDF is not said"
ok "long answers of the API come packed to who can unpack them, and short ones and files do not"

# 19, with the Word file that the book makes, so that the file needs no maker of its own
sql "UPDATE pieces SET title = 'The dam', text = '{\"type\":\"doc\",\"content\":[{\"type\":\"paragraph\",\"content\":[
    {\"type\":\"text\",\"text\":\"The dam held.\"},{\"type\":\"footnote\",\"attrs\":{\"id\":\"a1b2c3d4e5f7\",
    \"unsure\":false,\"parts\":[{\"type\":\"words\",\"content\":[
    {\"type\":\"text\",\"text\":\"Ann Doe, Stone River (Dunmere: Mill Press, 1950), 45.\"}]}]}}]}]}'
    WHERE id = 2" || fail "write a chapter with a footnote"
[ "$(send asked POST /exports -d '{"layout":"word","piece_ids":[2]}')" = 201 ] ||
    fail "a Word file cannot be asked for: $(cat "$tmp/asked.body")"
wait_for 60 pdf_ends || fail "no Word file within a minute: $(cat "$tmp/pdfs.body")"
if pdf_is failed; then fail "the Word file failed: $(cat "$tmp/pdfs.body")"; fi
[ "$(send word GET /exports/4/file)" = 200 ] || fail "the Word file does not come down"
check_headers word
size=$(($(wc -c <"$tmp/word.body")))
[ "$(send begun POST /imports -d "{\"file_name\":\"dam.docx\",\"bytes\":$size}")" = 201 ] ||
    fail "a Word file cannot be announced: $(cat "$tmp/begun.body")"
# In two pieces. The first is as large as a piece may be, if the file is.
send_piece() {
    [ "$(request sent -X PUT -H "Origin: $origin" -H "Cookie: __Host-clc_session=$session" \
        -H 'Content-Type: application/octet-stream' --data-binary "@$1" \
        "$origin/api/imports/1/file?at=$2")" = 200 ] || fail "a piece is refused: $(cat "$tmp/sent.body")"
}
half=$((size / 2))
head -c "$half" "$tmp/word.body" >"$tmp/piece.1"
tail -c "+$((half + 1))" "$tmp/word.body" >"$tmp/piece.2"
send_piece "$tmp/piece.1" 0
send_piece "$tmp/piece.2" "$half"
import_is() {
    [ "$(send now GET /imports/current)" = 200 ] || fail "the import is not shown"
    grep -q "\"state\":\"$1\"" "$tmp/now.body"
}
wait_for 60 import_is ready || fail "the Word file is not read: $(cat "$tmp/now.body")"
[ -e "$tmp/data/imports/$(sha256sum <"$tmp/word.body" | cut -d ' ' -f 1).docx" ] ||
    fail "the Word file is not kept in the data folder"
[ "$(send found GET /imports/1/found)" = 200 ] || fail "what was found is not shown"
grep -q '"title":"Stone River"' "$tmp/found.body" || fail "the footnote's source is not recognized"
[ "$(send brought POST /imports/1/bring-in)" = 200 ] ||
    fail "it is not brought in: $(cat "$tmp/brought.body")"
[ "$(sql "SELECT COUNT(*) FROM pieces WHERE id > 3 AND title = 'The dam'
    AND text LIKE '%The dam held.%' AND text LIKE '%Mill Press, 1950%'")" = 1 ] ||
    fail "the chapter and its footnote are not in the book"
ok "a chapter goes out as a Word file, and the same file comes back in with its footnote"

# 20, to a visitor who takes in 1 MB a second. nginx would hurry to fetch all of the file, and keep it
# in its /tmp, which is memory. The file is empty and takes no room.
sha256=$(printf '%064d' 7)
sql "INSERT INTO jobs (id, kind, state, created_at, finished_at)
        VALUES (100, 'everything', 'done', UTC_TIMESTAMP(6), UTC_TIMESTAMP(6));
    INSERT INTO exports (id, job_id, layout, scope, title, created_at, sha256)
        VALUES (100, 100, 'everything', '{\"pieces\":null}', 'Large', UTC_TIMESTAMP(6), UNHEX('$sha256'))" ||
    fail "add a file of everything"
as_root "mkdir -p /t/data/exports && truncate -s 200M /t/data/exports/$sha256.zip &&
    chown $app_uid:$app_gid /t/data/exports /t/data/exports/$sha256.zip" || fail "make its file"
send slow GET /exports/100/file --limit-rate 1M --max-time 6 >"$tmp/slow.status" 2>/dev/null &
slow=$!
sleep 4
kept=$(dc exec -T web df -k /tmp | awk 'NR == 2 { print $3 }')
if wait "$slow"; then fail "the slow download is over too soon"; fi
[ "$(cat "$tmp/slow.status")" = 200 ] || fail "the file of everything does not come down"
[ "$(wc -c <"$tmp/slow.body")" -gt 2000000 ] || fail "the slow download does not get on"
[ "$kept" -lt 5000 ] || fail "nginx keeps $kept KB of a slow download in memory"
ok "a large download to a slow visitor does not fill the memory"

# 21
mkdir "$tmp/locked"
chmod 555 "$tmp/locked"
sed "s|^DATA_PATH=.*|DATA_PATH=$tmp/locked|" "$tmp/env" >"$tmp/env.folder"
if docker compose --env-file "$tmp/env.folder" -p "$project" run --rm -T migrate \
    >"$tmp/folder.out" 2>&1; then
    fail "a folder that cannot be written is accepted"
fi
grep -q "chown -R $app_uid:$app_gid $tmp/locked" "$tmp/folder.out" || fail "no fix is given"
grep -q "DATA_PATH" "$tmp/folder.out" || fail "the setting is not named"
if grep -q Traceback "$tmp/folder.out"; then fail "a traceback is shown"; fi
ok "a folder with the wrong owner is named, with the fix"

# 22
dc logs --no-color >"$tmp/logs"
if grep -q -e "$db_password" -e "$root_password" "$tmp/logs"; then fail "a password is logged"; fi
for service in db api web worker backup; do
    id=$(dc ps -q "$service")
    if docker inspect -f '{{.State.Health}}' "$id" | grep -q -e "$db_password" -e "$root_password"
    then fail "a password is in $service's health output"; fi
    [ "$(docker inspect -f '{{.HostConfig.RestartPolicy.Name}}' "$id")" = unless-stopped ] ||
        fail "$service does not restart"
    [ "$(docker inspect -f '{{index .HostConfig.LogConfig.Config "max-size"}}' "$id")" = 10m ] ||
        fail "$service keeps unlimited logs"
    case $(docker inspect -f '{{.HostConfig.SecurityOpt}}' "$id") in
    *no-new-privileges*) ;;
    *) fail "$service may gain privileges" ;;
    esac
done
for service in db api web worker; do
    expected=0
    [ "$service" != worker ] || expected=500
    [ "$(dc exec -T "$service" cat /proc/1/oom_score_adj)" = "$expected" ] ||
        fail "$service: what goes first when memory runs out"
done
ok "no password in logs or health output; the worker goes first if memory runs out; restarts, log limits and no new privileges are set"

# 23, last: it takes the stack down
for setting in DB_PATH DATA_PATH BACKUP_PATH; do
    dc down --timeout 60 || fail "down before a missing $setting"
    sed "s|^$setting=.*|$setting=$tmp/unmounted|" "$tmp/env" >"$tmp/env.folder"
    if docker compose --progress quiet --env-file "$tmp/env.folder" -p "$project" \
        up -d --wait --wait-timeout 300 >"$tmp/unmounted.out" 2>&1; then
        fail "starts although $setting is not there"
    fi
    grep -q "bind source path does not exist: $tmp/unmounted" "$tmp/unmounted.out" ||
        fail "a missing $setting is not named: $(cat "$tmp/unmounted.out")"
    [ ! -e "$tmp/unmounted" ] || fail "a missing $setting was made"
done
ok "a folder that is not there stops the start, and is not made"

echo "All $passed checks passed."
