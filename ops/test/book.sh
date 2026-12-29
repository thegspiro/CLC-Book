#!/bin/sh
# Writes a book in a real browser on the whole stack, loses it, and gets it back: the story is in
# web/e2e/book.spec.ts.
#
# Like stack.sh it uses its own Compose project and temporary folders, and removes only those.
# Needs Docker with Compose, curl, and Node with web's packages and a Chromium: see README.md.
# For a Compose file of your own, see stack.sh.
set -eu
test_name=book
# shellcheck source=ops/test/common.sh
. "$(dirname -- "$0")/common.sh"

[ -x "$root/web/node_modules/.bin/playwright" ] || fail "run npm ci in web first"
echo "services: {}" >"$tmp/test.yaml"

# What the story types on the server, for this project and with these settings.
cat >"$tmp/compose" <<END
#!/bin/sh
exec docker compose --progress quiet --env-file "$tmp/env" -p "$project" "\$@" 2>&1
END
chmod 755 "$tmp/compose"

dc up -d --build --wait --wait-timeout 600 || fail "up"
ok "the stack is up"

link=$(dc exec -T api clcbook setup-link --name "Test Admin" 2>/dev/null | head -n 1)
case $link in
"$origin/setup#"*) ;;
*) fail "no setup link was printed" ;;
esac
(cd "$root/web" && BOOK_COMPOSE="$tmp/compose" BOOK_LINK="$link" BOOK_ORIGIN="$origin" \
    BOOK_DB_PATH="$tmp/db" npx playwright test) || fail "the story"
ok "a book is written, lost, and restored, and every word is there"

echo "All $passed checks passed."
