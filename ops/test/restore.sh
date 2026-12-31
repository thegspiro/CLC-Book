#!/bin/sh
# Backs up a book, loses it in many ways, and gets it back each time.
#
# Like stack.sh it uses its own Compose project and temporary folders, and removes only those.
# Needs Docker with Compose, and curl. For a Compose file of your own, see stack.sh.
set -eu
test_name=restore
# shellcheck source=ops/test/common.sh
. "$(dirname -- "$0")/common.sh"

# Stand-ins that the backup containers find before the real programs: a clock that can be set,
# and a mysqldump that writes down how it was started and can be held up half-way.
mkdir "$tmp/bin" "$tmp/say" "$tmp/state" "$tmp/tests" "$tmp/next"
chmod 755 "$tmp" "$tmp/bin" "$tmp/tests" "$tmp/next"
chmod 777 "$tmp/say" "$tmp/state"
cat >"$tmp/bin/date" <<'END'
#!/bin/sh
if [ "$*" = +%s ] && [ -s /say/now ]; then exec cat /say/now; fi
exec /usr/bin/date "$@"
END
cat >"$tmp/bin/mysqldump" <<'END'
#!/bin/sh
tr '\0' '\n' <"/proc/$$/environ" >/say/dump.environment
printf '%s\n' "$@" >/say/dump.arguments
if [ -e /say/hold ]; then
    /usr/bin/mysqldump "$@" | head -c 3000
    touch /say/held
    while [ -e /say/hold ]; do sleep 0.2; done
    exit 1
fi
exec /usr/bin/mysqldump "$@"
END
# The same for the program that loads a backup. MySQL's clock can be set too, but only for what
# the restore asks: every connection that it opens then begins with that time.
cat >"$tmp/bin/mysql" <<'END'
#!/bin/sh
[ ! -s /say/mysql-now ] || set -- "$@" --init-command="SET TIMESTAMP = $(cat /say/mysql-now)"
case " $* " in
*" --binary-mode "*)
    if [ -e /say/hold ]; then
        head -c 3000 | /usr/bin/mysql "$@"
        touch /say/held
        exec sleep 300
    fi
    ;;
esac
exec /usr/bin/mysql "$@"
END
# And for the one that copies a file back.
cat >"$tmp/bin/cp" <<'END'
#!/bin/sh
if [ -e /say/hold-copy ] && [ "$1" = --preserve=timestamps ]; then
    touch /say/copying
    while [ -e /say/hold-copy ]; do sleep 0.2; done
fi
exec /usr/bin/cp "$@"
END
chmod 755 "$tmp/bin/"*
cp "$root/server/tests/__init__.py" "$root/server/tests/soft_passkey.py" "$tmp/tests/"
cp "$root/ops/test/passkey.py" "$tmp/tests/"
chmod 644 "$tmp/tests/"*
cat >"$tmp/test.yaml" <<END
services:
  backup:
    volumes:
      - $tmp/bin/date:/usr/local/bin/date:ro
      - $tmp/bin/mysqldump:/usr/local/bin/mysqldump:ro
      - $tmp/say:/say
  restore:
    volumes:
      - $tmp/bin/mysql:/usr/local/bin/mysql:ro
      - $tmp/bin/cp:/usr/local/bin/cp:ro
      - $tmp/say:/say
END

backups=$tmp/backup
data=$tmp/data

person() {
    docker run --rm --network "${project}_app" --user "$app_uid:$app_gid" \
        -v "$tmp/tests:/t/tests:ro" -v "$tmp/state:/state" -e PYTHONPATH=/t \
        "$project-server" python /t/tests/passkey.py web:8080 "$origin" "$@"
}

backup_now() {
    dc run --rm -T backup backup-now >"$tmp/backup.out" 2>&1
}
backup_fails() {
    code=0
    backup_now || code=$?
    [ "$code" = "${1:-1}" ] || fail "backup-now ended with $code: $(cat "$tmp/backup.out")"
}
must_back_up() {
    backup_now || fail "backup-now: $(cat "$tmp/backup.out")"
}

# restore NAME [WHAT-IS-TYPED]
restore() {
    printf '%s\n' "${2:-restore}" | dc run --rm -T restore "$1" >"$tmp/restore.out" 2>&1
}
must_restore() {
    restore "$1" || fail "restore $1: $(cat "$tmp/restore.out")"
}
# Restores the writing, but says that some files are not.
restore_without_files() {
    code=0
    restore "$1" || code=$?
    [ "$code" = 4 ] || fail "restore ended with $code: $(cat "$tmp/restore.out")"
    contents | diff "$tmp/book" - >&2 || fail "the writing is not back"
    for words in "The writing is restored. These files are not:" "docker compose up -d --wait"; do
        grep -q "$words" "$tmp/restore.out" || fail "'$words' is not said: $(cat "$tmp/restore.out")"
    done
}
restore_says() {
    grep -Fq -- "$1" "$tmp/restore.out" || fail "'$1' is not said: $(cat "$tmp/restore.out")"
}
# Starts a restore that can be typed to through descriptor 7, and waits for some words of it.
begin_restore() { # NAME WORDS
    rm -f "$tmp/typing"
    mkfifo "$tmp/typing"
    waited_for=$2
    : >"$tmp/restore.out"
    dc run --rm -T --name "$project-typed" restore "$1" <"$tmp/typing" >"$tmp/restore.out" 2>&1 &
    restoring=$!
    exec 7>"$tmp/typing"
    said_so() { grep -q "$waited_for" "$tmp/restore.out"; }
    wait_for 60 said_so || fail "restore does not say '$waited_for': $(cat "$tmp/restore.out")"
}
end_restore() { # sets $code
    exec 7>&-
    code=0
    wait "$restoring" || code=$?
}
# refused NAME WORDS: and the database is exactly as it was
refused() {
    { contents && numbers; } >"$tmp/before"
    if restore "$1"; then fail "restore accepts $1"; fi
    grep -q "$2" "$tmp/restore.out" || fail "restore $1 does not say '$2': $(cat "$tmp/restore.out")"
    { contents && numbers; } >"$tmp/after"
    diff "$tmp/before" "$tmp/after" >&2 || fail "restore $1 was refused, but the database changed"
}
up() {
    dc up -d --wait --wait-timeout 300 "$@" || fail "up"
}

# Every table with its number of rows and a checksum of them all, but for what a restore ends or
# gives anew: see numbers and sharing_is_closed.
contents() {
    for table in $(sql "SELECT table_name FROM information_schema.tables
        WHERE table_schema = DATABASE() ORDER BY 1"); do
        case $table in login_sessions | challenges | setup_links | guest_devices) continue ;; esac
        sum=$(sql "CHECKSUM TABLE $table")
        if [ "$table" = pieces ] || [ "$table" = sources ] || [ "$table" = subjects ] ||
            [ "$table" = photos ]; then
            columns=$(sql "SET SESSION group_concat_max_len = 10000;
                SELECT GROUP_CONCAT('QUOTE(\`', column_name, '\`)' ORDER BY ordinal_position)
                FROM information_schema.columns WHERE table_schema = DATABASE()
                AND table_name = '$table' AND column_name <> 'revision'
                AND column_name NOT LIKE 'editor%'")
            sum=$(sql "SELECT BIT_XOR(CRC32(CONCAT_WS(',', $columns))) FROM $table")
        fi
        # What a restore takes away from these: see sharing_is_closed.
        case $table in
        shares) sum=$(sql "SELECT BIT_XOR(CRC32(CONCAT_WS(',', QUOTE(id), QUOTE(slug),
            QUOTE(piece_id), QUOTE(heading_id), QUOTE(title), QUOTE(fine), QUOTE(text_digest),
            QUOTE(names_digest), QUOTE(published_at), QUOTE(published_by)))) FROM shares") ;;
        guest_passwords) sum=$(sql "SELECT BIT_XOR(CRC32(CONCAT_WS(',', QUOTE(id), QUOTE(label),
            QUOTE(salt), QUOTE(hash), QUOTE(created_at), QUOTE(created_by), QUOTE(entered),
            QUOTE(devices), QUOTE(last_used_at)))) FROM guest_passwords") ;;
        esac
        echo "$table $(sql "SELECT COUNT(*) FROM $table") $sum"
    done
}
# What a page that is open could still save with.
numbers() {
    sql "SELECT id, revision, HEX(editor_hash), editor_id, editor_device, editor_saved
        FROM pieces ORDER BY id"
    sql "SELECT id, revision FROM sources ORDER BY id"
    sql "SELECT id, revision FROM subjects ORDER BY id"
}
# After a restore no part is shared, no guest password works, and no device stays in.
sharing_is_closed() {
    [ "$(sql "SELECT audience, body IS NULL FROM shares")" = "private	1" ] ||
        fail "a part is still shared"
    [ "$(sql "SELECT COUNT(*) FROM guest_passwords WHERE canceled_at IS NULL")" = 0 ] ||
        fail "a guest password still works"
    [ "$(sql "SELECT COUNT(*) FROM guest_devices")" = 0 ] || fail "a guest's device stays in"
}
next_id() {
    sql "SHOW CREATE TABLE $1" | sed -n 's/.* AUTO_INCREMENT=\([0-9]*\) .*/\1/p'
}
# After a restore nobody has a piece open, and every number and id is new. Sets $number.
no_page_goes_on() {
    [ "$(sql "SELECT COUNT(*) FROM pieces WHERE editor_hash IS NOT NULL
        OR editor_id IS NOT NULL OR editor_saved")" = 0 ] || fail "a piece is still open"
    number=$(sql "SELECT DISTINCT revision FROM pieces")
    [ "$number" -gt "$1" ] || fail "the numbers: $number, after $1"
    for table in sources subjects photos; do
        saves_with=$(sql "SELECT DISTINCT revision FROM $table")
        [ "$saves_with" = "$number" ] ||
            fail "the numbers of the $table: $saves_with, and not $number"
    done
    for table in pieces piece_versions outline_steps sources source_versions subjects \
        subject_versions subject_links uploads source_files source_passages photos photo_versions \
        photo_files shares guest_passwords comments comment_replies users; do
        [ "$(next_id "$table")" -ge "$number" ] || fail "the next id in $table: $(next_id "$table")"
    done
}
# In tables that the update made after a restore, nothing gets an id that a page may still know.
ids_go_on() { # TABLE...
    for table in "$@"; do
        [ "$(next_id "$table")" -gt "$number" ] || fail "the next id in $table: $(next_id "$table")"
    done
}
# The bytes of every text in the book, as MySQL gives them out.
texts() {
    for column in pieces.text piece_versions.text outline_steps.undo \
        sources.fields source_versions.fields subjects.others subject_versions.others \
        subject_links.words source_passages.words source_passages.note source_files.sought \
        uploads.file_name photos.caption photos.note photo_versions.caption photo_files.file_name shares.title \
        guest_passwords.label comments.part_title comments.name comments.words comments.before \
        comments.after comments.said comment_replies.said; do
        echo "$column"
        sql "SELECT id, HEX(CAST(\`${column#*.}\` AS CHAR CHARACTER SET utf8mb4))
            FROM ${column%.*} ORDER BY id"
    done
    sql "SELECT file_id, n, HEX(CAST(words AS CHAR CHARACTER SET utf8mb4)),
        HEX(CAST(was AS CHAR CHARACTER SET utf8mb4)) FROM source_parts ORDER BY file_id, n"
}
# The names and contents of every file in a folder.
files() {
    (cd "$1" && find . -type f -exec sha256sum {} + | LC_ALL=C sort)
}
count() {
    find "$1" -type f -name "$2" 2>/dev/null | wc -l
}
status_is() {
    grep -q "\"ok\": $1," "$backups/status.json" || fail "status.json: $(cat "$backups/status.json")"
    grep -q "\"message\": .*$2" "$backups/status.json" ||
        fail "status.json does not say '$2': $(cat "$backups/status.json")"
}
# state_in FOLDER HOURS-FROM-NOW: what the server makes of the status there
state_of() {
    # shellcheck disable=SC2016
    docker run --rm -v "$1:/b:ro" "$project-server" python -c '
import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path
from clcbook.backups import read_backup_status
print(read_backup_status(Path("/b"), datetime.now(UTC) + timedelta(hours=int(sys.argv[1]))).state)
' "$2"
}
clock() {
    date -u -d "$1" +%s >"$tmp/say/now"
}
real_clock() {
    rm -f "$tmp/say/now"
}

# 1, with nothing in the book yet
up
for wrong in "BACKUP_HOUR=24" "BACKUP_HOUR=3am" "TZ=Mars/Base"; do
    sed "s|^${wrong%%=*}=.*|$wrong|" "$tmp/env" >"$tmp/env.wrong"
    if docker compose --progress quiet --env-file "$tmp/env.wrong" -p "$project" run --rm -T \
        --no-deps backup >"$tmp/wrong.out" 2>&1; then fail "$wrong is accepted"; fi
    grep -q "${wrong%%=*}" "$tmp/wrong.out" || fail "$wrong: $(cat "$tmp/wrong.out")"
done
backup_fails 3
grep -q "no book to back up yet" "$tmp/backup.out" || fail "$(cat "$tmp/backup.out")"
[ ! -e "$backups/status.json" ] || fail "an empty book has a backup status"
[ "$(count "$backups" '*.gz')" = 0 ] || fail "an empty database was backed up"
id=$(dc ps -q backup)
docker inspect -f '{{.HostConfig.ReadonlyRootfs}} {{.HostConfig.CapDrop}} {{.HostConfig.SecurityOpt}} {{.Config.User}}' \
    "$id" | grep -qx "true \[ALL\] \[no-new-privileges:true\] $app_uid:$app_gid" ||
    fail "the backup service is not closed down"
docker inspect -f '{{range .Mounts}}{{.Destination}}={{.RW}} {{end}}' "$id" >"$tmp/mounts"
grep -q '/data=false' "$tmp/mounts" || fail "the backup service can write the uploaded files"
if grep -q '/var/lib/mysql' "$tmp/mounts"; then fail "the backup service has a volume of its own"; fi
[ "$(docker inspect -f '{{len .NetworkSettings.Networks}}' "$id")" = 1 ] || fail "its networks"
ok "settings are checked, the service is closed down, and an empty book is not a backup"

# 2, the first backup comes by itself when the service starts
link=$(dc run --rm -T api clcbook setup-link --name 'Ἀθηνᾶ 😀 שָׁלוֹם' 2>/dev/null | head -n 1)
# The account is there, but a copy of it would be a book that nobody can sign in to.
backup_fails 3
grep -q "no book to back up yet" "$tmp/backup.out" || fail "$(cat "$tmp/backup.out")"
[ ! -e "$backups/status.json" ] || fail "a book without a passkey has a backup status"
[ "$(count "$backups" '*.gz')" = 0 ] || fail "a book that nobody can sign in to was backed up"
# A link made days ago, and used only now, starts no clock for the warning.
sql "UPDATE users SET created_at = created_at - INTERVAL 3 DAY"
person setup "$link" || fail "setting up"
person backups | grep -q '"state": "never".*"needs_attention": false' || fail "the state before"
mkdir -p "$data/photos/1910 – façade" "$data/.odd"
printf 'a picture' >"$data/photos/1910 – façade/שלום 😀.jpg"
printf 'a scan' >"$data/-r it's \"odd\" \\ \$(name)$(printf '\t')x .pdf"
printf '' >"$data/.odd/empty"
photo=$(printf 'a large photo' | sha256sum | cut -d ' ' -f 1)
mkdir "$data/kept"
printf 'a large photo' >"$data/kept/$photo.jpg"
as_root "chown -R $app_uid:$app_gid /t/data"
dc restart backup >/dev/null 2>&1
backed_up() { [ -e "$backups/status.json" ]; }
wait_for 60 backed_up || fail "no backup when the service starts: $(dc logs backup)"
status_is true null
person backups | grep -q '"state": "ok"' || fail "the state after"
[ "$(files "$data")" = "$(files "$backups/files")" ] || fail "the files are not all copied"
[ "$(count "$backups/partial" '*')" = 0 ] || fail "work is left behind"
if grep -q -e "$db_password" -e DB_PASSWORD "$tmp/say/dump.environment" "$tmp/say/dump.arguments"
then fail "mysqldump was given the password in the open"; fi
if as_root 'cat /t/backup/status.json; gzip -dc /t/backup/daily/*.gz' | grep -q "$db_password"
then fail "the password is in the backup"; fi
ok "the first backup is made at the start, with the files, and without showing the password"

# 3, words that a wrong character set or time zone would spoil, in every kind of column
sql "SET NAMES utf8mb4; INSERT INTO audit_log (at, user_id, action, ip, detail) VALUES
    ('2026-03-29 01:30:00.123456', 1, 'note', NULL,
     JSON_OBJECT('text', 'Ἐν ἀρχῇ ἦν ὁ λόγος 😀 בְּרֵאשִׁית', 'line', 'one\ntwo\r\n\\\\ \' \" end')),
    ('2026-10-25 01:30:00', NULL, 'INSERT INTO \`alembic_version\` VALUES (\'9\'', NULL, NULL)"
sql "CREATE TABLE later_kinds (id INT PRIMARY KEY, at TIMESTAMP(6), words MEDIUMTEXT, bytes BLOB)"
sql "SET NAMES utf8mb4; SET time_zone = '+00:00'; INSERT INTO later_kinds VALUES
    (1, '2026-10-25 01:30:00.5', CONCAT('😀 שלום λόγος', CHAR(10), '-- Dump completed'), 0x00FF0A0D275C),
    (2, '2026-10-25 00:30:00.5', REPEAT('λόγος 😀 ', 200000), RANDOM_BYTES(1024))"
# A part with two chapters in it. One has words of several scripts, a line separator, and what
# SQL and JSON have to escape; the other is over 5 MB, with an earlier version and an undo step.
sql "SET NAMES utf8mb4;
    INSERT INTO pieces (id, kind, place, position, title, note, updated_at, updated_by)
        VALUES (1, 'part', 'body', 0, 'Μέρος α 😀', '', NOW(6), 1);
    INSERT INTO pieces (id, kind, place, part_id, position, title, note, text, updated_at)
        VALUES (2, 'chapter', 'body', 1, 0, 'Ἐν ἀρχῇ 😀', 'a note',
            JSON_OBJECT('type', 'doc', 'content', JSON_ARRAY(
                JSON_OBJECT('type', 'paragraph', 'content', JSON_ARRAY(JSON_OBJECT('type', 'text',
                    'text', CONCAT('Ἐν ἀρχῇ ἦν ὁ λόγος 😀 בְּרֵאשִׁית ',
                        CONVERT(X'E280A8' USING utf8mb4), ' \\\\ \' \" ', CHAR(9, 13, 10), ' end')))),
                JSON_OBJECT('type', 'sceneBreak'))), NOW(6)),
        (3, 'chapter', 'body', 1, 1, 'A long one', '',
            JSON_OBJECT('type', 'doc', 'content', JSON_ARRAY(
                JSON_OBJECT('type', 'paragraph', 'content', JSON_ARRAY(JSON_OBJECT('type', 'text',
                    'text', REPEAT('λόγος 😀 שלום ', 220000)))))), NOW(6));
    INSERT INTO piece_versions (piece_id, revision, title, text, words, created_at, reason)
        SELECT id, revision, title, text, words, NOW(6), 'writing' FROM pieces WHERE text IS NOT NULL;
    INSERT INTO outline_steps (at, user_id, label, \`undo\`)
        SELECT NOW(6), 1, 'Moved a chapter', JSON_OBJECT('text', text) FROM pieces WHERE id = 2;
    UPDATE pieces SET revision = 7, editor_hash = RANDOM_BYTES(32), editor_id = 1,
        editor_device = 'Laptop', editor_seen_at = NOW(6), editor_saved = 1 WHERE id = 2"
# A source with an earlier version, and the edition.
sql "SET NAMES utf8mb4;
    INSERT INTO sources (id, made_key, kind, fields, note, always_listed, revision, created_at,
        updated_at, updated_by) VALUES (1, 'aaaaaaaaaaaa', 'book',
        JSON_OBJECT('title', 'Ἐν ἀρχῇ 😀 <i>בְּרֵאשִׁית</i> \\\\ \' \" &',
            'issued', JSON_OBJECT('date-parts', JSON_ARRAY(JSON_ARRAY(1987, 6)))),
        CONCAT('a note 😀', CHAR(13, 10), 'λόγος'), 1, 2, NOW(6), NOW(6), 1);
    INSERT INTO source_versions (source_id, revision, kind, fields, note, always_listed, created_at,
        created_by) SELECT id, 1, 'other', fields, note, 0, created_at, 1 FROM sources;
    INSERT INTO citation_settings VALUES (1, '17', NOW(6), 1)"
# Two records, one of them merged into the other, which has an earlier version, and a link.
sql "SET NAMES utf8mb4;
    INSERT INTO subjects (id, made_key, kind, name, others, note, facts, revision, created_at,
        updated_at, updated_by) VALUES (2, 'aaaaaaaaaaaa', 'person', 'Ἀθηνᾶ 😀',
        JSON_ARRAY(JSON_OBJECT('name', 'שָׁלוֹם', 'points', TRUE)),
        CONCAT('a note 😀', CHAR(13, 10), 'λόγος'), '{}', 2, NOW(6), NOW(6), 1);
    INSERT INTO subjects (id, made_key, kind, name, others, note, facts, revision, created_at,
        updated_at, merged_into) VALUES (1, 'bbbbbbbbbbbb', 'person', 'Tom', '[]', '', '{}', 1,
        NOW(6), NOW(6), 2);
    INSERT INTO subject_versions (subject_id, revision, kind, name, others, note, facts, created_at,
        created_by) SELECT id, 1, kind, 'Avery', others, note, facts, created_at, 1 FROM subjects
        WHERE id = 2;
    INSERT INTO subject_links (from_id, to_id, kind, words) VALUES (2, 1, 'other', 'νονά 😀');
    INSERT INTO mention_refusals VALUES (1, REPEAT('a', 64), NOW(6), 1)"
# A transcript, before the recording it belongs to, with a line that was corrected, and a passage of
# them with notes.
sql "SET NAMES utf8mb4;
    INSERT INTO source_files (id, made_key, source_id, kind, file_name, extension, sha256, bytes,
        first_page, has_pages, created_at, created_by) SELECT 2, 'cccccccccccc', MIN(id),
        'recording', 'Ἀθηνᾶ.mp3', 'mp3', REPEAT('b', 32), 9, 1, 0, NOW(6), 1 FROM sources;
    INSERT INTO source_files (id, made_key, source_id, recording_id, kind, file_name, extension,
        sha256, bytes, first_page, has_pages, read_at, sought, created_at, created_by)
        SELECT 1, 'dddddddddddd', MIN(id), 2, 'transcript', 'Ἀθηνᾶ.srt', 'srt', REPEAT('c', 32), 9,
        1, 0, NOW(6), 'λογος 😀', NOW(6), 1 FROM sources;
    INSERT INTO source_parts (file_id, n, begins, starts_ms, ends_ms, words, was, updated_at,
        updated_by) VALUES (1, 0, 0, 1000, 2000, 'λόγος 😀', 'שָׁלוֹם 😀', NOW(6), 1);
    INSERT INTO source_passages (made_key, file_id, starts, ends, words, words_at, note, created_at,
        created_by, updated_at, updated_by) VALUES ('eeeeeeeeeeee', 2, 1, 2, 'λόγος 😀', NOW(6),
        CONCAT('a note 😀', CHAR(13, 10), 'λόγος'), NOW(6), 1, NOW(6), 1)"
# A large file that something uses.
sql "SET NAMES utf8mb4;
    INSERT INTO uploads (\`key\`, purpose, file_name, bytes, sha256, extension, created_at,
        created_by, done_at, taken_at) VALUES ('aaaaaaaaaaaa', 'photo', 'façade 😀.jpg', 13,
        UNHEX('$photo'), 'jpg', NOW(6), 1, NOW(6), NOW(6))"
# The photo that uses it, which has an earlier version, and in which one of the records is.
sql "SET NAMES utf8mb4;
    INSERT INTO photos (id, made_key, sha256, extension, bytes, file_name, width, height, state,
        revision, caption, credit, permission, note, created_at, updated_at, updated_by) VALUES
        (1, 'aaaaaaaaaaaa', UNHEX('$photo'), 'jpg', 13, 'façade 😀.jpg', 40, 30, 'ready', 2,
        JSON_ARRAY(JSON_OBJECT('type', 'text', 'text', 'Ἡ πρόσοψις 😀 \\ \' \" &')), 'Ann Doe', '',
        CONCAT('a note 😀', CHAR(13, 10), 'λόγος'), NOW(6), NOW(6), 1);
    INSERT INTO photo_people VALUES (1, 2, 0);
    INSERT INTO photo_versions (photo_id, revision, caption, credit, permission, note, people,
        created_at) SELECT id, 1, caption, '', '', '', JSON_ARRAY(2), created_at FROM photos;
    INSERT INTO photo_files (photo_id, sha256, extension, bytes, file_name, replaced_at)
        VALUES (1, UNHEX(REPEAT('ab', 32)), 'png', 9, 'before it, façade 😀.png', NOW(6))"
# A published part, and a guest password that a device stays in with.
sql "SET NAMES utf8mb4;
    INSERT INTO shares (id, slug, piece_id, audience, title, body, fine, text_digest,
        names_digest, published_at, published_by) VALUES (1, REPEAT('a', 22), 2, 'public',
        'Ἐν ἀρχῇ 😀', JSON_OBJECT('blocks', JSON_ARRAY('λόγος')), '[]', RANDOM_BYTES(32),
        RANDOM_BYTES(32), NOW(6), 1);
    INSERT INTO guest_passwords (id, label, salt, hash, created_at, created_by) VALUES
        (1, 'Φίλοι 😀', RANDOM_BYTES(16), RANDOM_BYTES(32), NOW(6), 1);
    INSERT INTO guest_devices (token_hash, password_id, created_at, last_seen_at, expires_at)
        VALUES (RANDOM_BYTES(32), 1, NOW(6), NOW(6), NOW(6) + INTERVAL 30 DAY)"
# What a guest wrote about it, with an answer, and a comment on a part that is no longer there.
sql "SET NAMES utf8mb4;
    INSERT INTO comments (id, share_id, password_id, part_title, writer_hash, \`key\`, name, words,
        \`before\`, after, place, said, written_at) VALUES
        (1, 1, 1, 'Ἐν ἀρχῇ 😀', RANDOM_BYTES(32), UUID(), 'Ἀθηνᾶ 😀', 'λόγος', 'ὁ ', ' ἦν 😀', 3,
            CONCAT('שָׁלוֹם 😀', CHAR(10), '<b>'), NOW(6)),
        (2, NULL, NULL, 'Ἐν ἀρχῇ 😀', RANDOM_BYTES(32), UUID(), 'Tom', '', '', '', NULL, 'νονά', NOW(6));
    INSERT INTO comment_replies (id, comment_id, \`key\`, said, written_by, written_at) VALUES
        (1, 1, UUID(), 'εὐχαριστῶ 😀', 1, NOW(6))"
person pdf 2 || fail "no PDF is made"
person pdfs >"$tmp/pdfs"
must_back_up
good=$(find "$backups/daily" -name '*.gz' -printf '%f\n')
contents >"$tmp/book"
texts >"$tmp/texts"
[ "$(wc -c <"$tmp/texts")" -gt 20000000 ] || fail "the long texts were not written"
files "$data" >"$tmp/files"
[ "$(person me)" = 'Ἀθηνᾶ 😀 שָׁלוֹם' ] || fail "nobody is signed in before the loss"

# As on a new machine: no database, no files, only the backups and the settings.
new_machine() {
    dc down --timeout 60 >/dev/null 2>&1 || fail "down"
    as_root "rm -rf /t/db && mkdir /t/db && find /t/data -mindepth 1 -delete"
}
new_machine
dc run --rm -T restore >"$tmp/list" 2>&1 || fail "listing: $(cat "$tmp/list")"
grep -q "$good" "$tmp/list" || fail "the backup is not listed: $(cat "$tmp/list")"
must_restore "$good"
grep -q "docker compose up -d --wait" "$tmp/restore.out" || fail "the last step is not given"
grep -q "nothing to save first" "$tmp/restore.out" || fail "$(cat "$tmp/restore.out")"
up
contents | diff "$tmp/book" - >&2 || fail "the database is not the same"
no_page_goes_on 10000000
texts | cmp "$tmp/texts" - >&2 || fail "the texts are not the same, byte for byte"
[ "$(sql "SELECT fields->>'\$.issued.\"date-parts\"[0][0]' FROM sources")" = 1987 ] ||
    fail "the source is not back"
files "$data" | diff "$tmp/files" - >&2 || fail "the files are not the same"
if person me 2>"$tmp/me"; then fail "a session came back to life"; fi
grep -q '^401' "$tmp/me" || fail "$(cat "$tmp/me")"
[ "$(person sign-in)" = 'Ἀθηνᾶ 😀 שָׁלוֹם' ] || fail "the passkey does not sign in"
ok "on a new machine everything is back: rows, texts, files, passkey, and no old sessions or pages"

dc stop backup >/dev/null 2>&1 # from here on, only when asked

# 4, while a PDF is being made: only the server is stopped for a restore
worker_since() { docker inspect -f '{{.State.StartedAt}} {{.State.Running}}' "$(dc ps -q worker)"; }
worker_since >"$tmp/worker"
person pdf 2 || fail "no PDF is made after a restore"
[ "$(person pdfs | wc -l)" = 2 ] || fail "the second PDF is not listed"
as_root "find /t/data/exports -name '*.pdf' -delete"
person ask 3 || fail "the PDF of the long chapter cannot be asked for"
last_job_runs() { [ "$(sql 'SELECT state FROM jobs ORDER BY id DESC LIMIT 1')" = running ]; }
wait_for 60 last_job_runs || fail "the PDF of the long chapter is not begun"
dc stop api >/dev/null 2>&1
begin_restore "$good" "press Enter"
# From here on the worker is kept out, so this cannot change before the book is replaced.
last_job_runs || fail "the PDF was finished before the restore"
echo restore >&7
end_restore
[ "$code" = 0 ] || fail "restore: $(cat "$tmp/restore.out")"
# What the worker had begun is dropped, and only then can nothing come late.
# shellcheck disable=SC2016  # the shell in the container fills it in
dropped() { dc exec -T worker sh -c '[ -z "$(find /tmp -maxdepth 1 -name "clcbook-*")" ]'; }
wait_for 120 dropped || fail "the worker goes on with a PDF that is gone"
contents | diff "$tmp/book" - >&2 || fail "the database is not the same"
sharing_is_closed
up api web
person sign-in >/dev/null || fail "the passkey does not sign in"
person pdfs | diff "$tmp/pdfs" - >&2 || fail "not the PDFs of the day of the backup"
worker_since | diff "$tmp/worker" - >&2 || fail "the worker was stopped"
grep -q ' true$' "$tmp/worker" || fail "the worker does not run"
files "$data" | diff "$tmp/files" - >&2 || fail "the files are not the same"
ok "a restore while a PDF is being made keeps nothing of it, and brings back the PDFs of that day, with their files"

# 5
refused "$good" "docker compose stop api"
dc stop api >/dev/null 2>&1
zcat "$backups/daily/$good" >"$tmp/dump.sql"
damaged() { gzip -c >"$tmp/made" && as_root "cp /t/made /t/backup/daily/$1 && chmod 644 /t/backup/daily/$1"; }
head -c 3000 "$backups/daily/$good" >"$tmp/made"
as_root 'cp /t/made /t/backup/daily/cut.sql.gz && chmod 644 /t/backup/daily/cut.sql.gz'
refused cut.sql.gz "damaged or cut short"
head -n 60 "$tmp/dump.sql" | damaged short.sql.gz
refused short.sql.gz "the line that ends every complete copy is missing"
printf 'hello\n-- Dump completed on 2026-01-01\n' | damaged other.sql.gz
refused other.sql.gz "not a copy of the book"
sed "s/^INSERT INTO \`alembic_version\` VALUES ('$head')/INSERT INTO \`alembic_version\` VALUES ('9999')/" \
    "$tmp/dump.sql" | damaged newer.sql.gz
refused newer.sql.gz "made by a newer version"
# As when root copies one with plain cp. It must not pass for a damaged file.
as_root "mkdir /t/backup/by-root && cp /t/backup/daily/$good /t/backup/by-root/book.sql.gz &&
    chown 0:0 /t/backup/by-root/book.sql.gz && chmod 640 /t/backup/by-root/book.sql.gz"
for mode in 755 700; do
    as_root "chmod $mode /t/backup/by-root"
    refused by-root/book.sql.gz "This backup cannot be read"
    restore_says "sudo chown -R $app_uid:$app_gid \"$backups/by-root\""
    if grep -q -e damaged -e "Choose another" "$tmp/restore.out"; then
        fail "an unreadable backup is called damaged: $(cat "$tmp/restore.out")"
    fi
done
as_root 'rm -r /t/backup/by-root'
refused ../data/x.sql.gz "has to be in"
refused nothing.sql.gz "There is no backup named"
[ "$(count "$backups/before-restore" '*')" = 1 ] || fail "something was saved for nothing" # that of 4
as_root 'rm /t/backup/daily/cut.sql.gz /t/backup/daily/short.sql.gz /t/backup/daily/other.sql.gz /t/backup/daily/newer.sql.gz'
contents >"$tmp/before"
if restore "$good" no; then fail "restores without being told to"; fi
grep -q "called off" "$tmp/restore.out" || fail "$(cat "$tmp/restore.out")"
contents | diff "$tmp/before" - >&2 || fail "called off, but the database changed"
# A folder that can be entered but not listed hides nothing whose name is known.
as_root "mkdir /t/backup/by-root && cp /t/backup/daily/$good /t/backup/by-root/book.sql.gz &&
    chown -R 0:0 /t/backup/by-root && chmod 711 /t/backup/by-root && chmod 644 /t/backup/by-root/book.sql.gz"
if restore by-root/book.sql.gz no; then fail "restores without being told to"; fi
restore_says "called off"
as_root 'rm -r /t/backup/by-root'
ok "refused while the server runs, or if the file is damaged, cut, unreadable, foreign or newer; can be called off"

# 6, a restore that fails half-way
sql "UPDATE users SET display_name = 'Newer Name'"
sql "CREATE TABLE only_in_newer (id INT PRIMARY KEY)"
contents >"$tmp/newer"
rm "$data/.odd/empty"
awk '/^CREATE TABLE `login_sessions`/ { print "INSERT INTO nowhere VALUES (1);" } { print }' \
    "$tmp/dump.sql" | damaged broken.sql.gz
if restore broken.sql.gz; then fail "a broken restore passes"; fi
back=$(sed -n 's/^To go back to how it was before:  docker compose run --rm restore //p' "$tmp/restore.out")
[ -n "$back" ] || fail "it does not say how to go back: $(cat "$tmp/restore.out")"
if dc run --rm -T migrate >"$tmp/migrate.out" 2>&1; then fail "migrate accepts half a book"; fi
grep -q "restore $back" "$tmp/migrate.out" || fail "migrate: $(cat "$tmp/migrate.out")"
if timeout 60 docker compose --progress quiet --env-file "$tmp/env" -p "$project" run --rm -T \
    --no-deps api >"$tmp/serve.out" 2>&1; then fail "the server accepts half a book"; fi
grep -q "A restore was not finished" "$tmp/serve.out" || fail "$(cat "$tmp/serve.out")"
files "$backups/daily" >"$tmp/daily"
backup_fails
status_is false "A restore was not finished"
files "$backups/daily" | diff "$tmp/daily" - >&2 || fail "half a book was backed up"
must_restore "$back"
up api web
contents | diff "$tmp/newer" - >&2 || fail "going back did not bring everything back"
[ -e "$data/.odd/empty" ] || fail "a missing file was not copied back"
as_root 'rm /t/backup/daily/broken.sql.gz'
dc stop api >/dev/null 2>&1
printf 'a pictur?' >"$data/photos/1910 – façade/שלום 😀.jpg" # damaged, and as long as before
restore_without_files "daily/$good"
restore_says "שלום 😀.jpg: it is there, but not the same as its backup copy"
printf 'a picture' >"$data/photos/1910 – façade/שלום 😀.jpg"
[ -z "$(sql "SHOW TABLES LIKE 'only_in_newer'")" ] || fail "a newer table is left behind"
up api web
contents | diff "$tmp/book" - >&2 || fail "the database is not the same"
no_page_goes_on "$number" # a second restore of the same backup
ok "a restore that fails half-way is known as such everywhere, and its way back works as printed"

# 7, no file may stand in the way of the writing
dc stop api >/dev/null 2>&1
as_root 'chown 0:0 "/t/backup/files/.odd/empty" && chmod 600 "/t/backup/files/.odd/empty"'
rm "$data/.odd/empty" "$data/photos/1910 – façade/שלום 😀.jpg"
mkdir "$data/photos/1910 – façade/שלום 😀.jpg"
restore_without_files "$good"
restore_says "$data/.odd/empty"
restore_says "$data/photos/1910 – façade/שלום 😀.jpg"
restore_says "$backups/files/.odd/empty cannot be read"
rmdir "$data/photos/1910 – façade/שלום 😀.jpg"
as_root "chmod 000 '/t/backup/files/photos' && chown -R 0:0 '/t/backup/files/photos'"
restore_without_files "$good" # a whole folder
restore_says "$backups/files"
as_root "chmod 750 '/t/backup/files/photos' && chown -R $app_uid:$app_gid /t/backup/files"
# A drive for the files that is too small for one of them.
as_root "dd if=/dev/zero of=/t/backup/files/large bs=1M count=2 2>/dev/null && chown $app_uid:$app_gid /t/backup/files/large"
cat >"$tmp/tiny.yaml" <<END
services:
  restore:
    volumes:
      - tiny:/data
volumes:
  tiny:
    driver_opts: { type: tmpfs, device: tmpfs, o: "size=1m,uid=$app_uid,gid=$app_gid,mode=750" }
END
whole=$COMPOSE_FILE
COMPOSE_FILE=$COMPOSE_FILE:$tmp/tiny.yaml
restore_without_files "$good"
restore_says "$data/large"
restore_says "no room left on the drive that holds $data"
COMPOSE_FILE=$whole
as_root 'rm /t/backup/files/large'
must_restore "$good"
files "$data" | diff "$tmp/files" - >&2 || fail "the files are not the same"
as_root 'mv /t/backup/files /t/files-away' # only part of the backup folder was copied here
must_restore "$good"
restore_says "The backup is restored."
restore_says "No uploaded files were brought back"
as_root 'mv /t/files-away /t/backup/files'
must_restore "$good"
if grep -q "No uploaded files" "$tmp/restore.out"; then fail "says so with the files there"; fi
# A zip file with everything, from when backups still had them. It stays there, and is not brought
# back. One that is on the server is left alone, and not compared with it.
zip=exports/$(printf '%064d' 7).zip
printf 'PK an old one' >"$backups/files/$zip"
must_restore "$good"
[ ! -e "$data/$zip" ] || fail "a zip file with everything was brought back"
files "$data" | diff "$tmp/files" - >&2 || fail "the files are not the same"
printf 'PK a new one!' >"$data/$zip"
must_restore "$good"
[ "$(cat "$data/$zip")" = 'PK a new one!' ] || fail "a zip file with everything was changed"
[ -e "$backups/files/$zip" ] || fail "a file was deleted from the backups"
rm "$data/$zip" "$backups/files/$zip"
# The same for what can be made again.
mkdir "$backups/files/made" "$data/made"
printf 'a small copy' >"$backups/files/made/one.jpg"
printf 'a small copy' >"$backups/files/made/two.jpg"
printf 'a new copy' >"$data/made/two.jpg"
must_restore "$good"
[ ! -e "$data/made/one.jpg" ] || fail "what can be made again was brought back"
[ "$(cat "$data/made/two.jpg")" = 'a new copy' ] || fail "what can be made again was changed"
rm -r "$data/made" "$backups/files/made"
# And for the photos that somebody put into the folder for them, which may be gone by then.
mkdir -p "$backups/files/incoming" "$data/incoming/1987"
printf 'an old one' >"$backups/files/incoming/one.jpg"
printf 'a new one' >"$data/incoming/1987/two.jpg"
must_restore "$good"
[ ! -e "$data/incoming/one.jpg" ] || fail "a photo that was not taken in was brought back"
[ "$(cat "$data/incoming/1987/two.jpg")" = 'a new one' ] || fail "a photo that was not taken in was changed"
rm -r "$data/incoming/1987" "$backups/files/incoming"
ok "files that cannot be copied back are named, and the writing is restored all the same; zip files, made/ and incoming/ stay out"

# 8, cut off while it loads: by Ctrl-C, which sends INT, and by a crash
load_held() { [ -e "$tmp/say/held" ]; }
for signal in INT KILL; do
    rm -f "$tmp/say/held"
    touch "$tmp/say/hold"
    begin_restore "$good" "press Enter"
    echo restore >&7
    wait_for 60 load_held || fail "the load was not held up: $(cat "$tmp/restore.out")"
    docker kill -s "$signal" "$project-typed" >/dev/null
    end_restore
    rm "$tmp/say/hold"
    [ "$code" != 0 ] || fail "a restore that was cut off ends well"
    if [ "$signal" = INT ]; then
        back=$(sed -n 's/^To go back to how it was before:  docker compose run --rm restore //p' \
            "$tmp/restore.out")
        [ -n "$back" ] || fail "it does not say how to go back: $(cat "$tmp/restore.out")"
    fi
    [ "$signal" = INT ] ||
        back=$(find "$backups/before-restore" -name '*.gz' -printf 'before-restore/%f\n' | sort | tail -n 1)
    if dc run --rm -T migrate >"$tmp/migrate.out" 2>&1; then fail "migrate accepts half a book"; fi
    grep -q "restore $back" "$tmp/migrate.out" || fail "migrate: $(cat "$tmp/migrate.out")"
    if [ "$signal" = INT ]; then must_restore "$back"; else must_restore "$good"; fi
    contents | diff "$tmp/book" - >&2 || fail "the database is not the same after $signal"
done
ok "a restore that is cut off while it loads, by Ctrl-C or a crash, can be repeated or undone"

# 9, the locks, and what another run is busy with
begin_restore "$good" "press Enter"
[ "$(sql "SELECT IS_USED_LOCK('clcbook_worker') = IS_USED_LOCK('clcbook_server')")" = 1 ] ||
    fail "the worker is not kept out"
sql "KILL $(sql "SELECT IS_USED_LOCK('clcbook_server')")"
echo restore >&7
end_restore
[ "$code" = 1 ] || fail "restore goes on without its locks: $(cat "$tmp/restore.out")"
restore_says "connection to the database was lost"
restore_says "The book has not been changed."
contents | diff "$tmp/book" - >&2 || fail "the database changed"
# The same while the files are copied back, which can take hours.
rm "$data/.odd/empty"
touch "$tmp/say/hold-copy"
begin_restore "$good" "press Enter"
echo restore >&7
copying() { [ -e "$tmp/say/copying" ]; }
wait_for 60 copying || fail "the copying was not held up: $(cat "$tmp/restore.out")"
sql "KILL $(sql "SELECT IS_USED_LOCK('clcbook_server')")"
rm "$tmp/say/hold-copy"
end_restore
[ "$code" = 1 ] || fail "restore goes on without its locks: $(cat "$tmp/restore.out")"
restore_says "connection to the database was lost"
restore_says "The writing has not been changed."
contents | diff "$tmp/book" - >&2 || fail "the database changed"
[ -e "$data/.odd/empty" ] || fail "the file was not copied back"
as_root "touch /t/backup/partial/before-restore.partial && chown $app_uid:$app_gid /t/backup/partial/*"
dc run --rm -T restore >"$tmp/list" 2>&1 || fail "listing: $(cat "$tmp/list")"
[ -e "$backups/partial/before-restore.partial" ] || fail "a listing deletes the work of another run"
cp "$backups/daily/$good" "$tmp/made"
rm -f "$tmp/say/held"
touch "$tmp/say/hold"
holding=$(dc run -d -T backup backup-now)
wait_for 60 load_held || fail "the backup was not held up"
begin_restore "$good" "Waiting for it to finish"
as_root "head -c 3000 /t/made >'/t/backup/daily/$good'"
rm "$tmp/say/hold"
echo restore >&7
end_restore
docker rm -f "$holding" >/dev/null
[ "$code" = 1 ] || fail "restores a file that changed while it waited: $(cat "$tmp/restore.out")"
restore_says "damaged or cut short"
restore_says "The book has not been changed."
contents | diff "$tmp/book" - >&2 || fail "the database changed"
as_root "cat /t/made >'/t/backup/daily/$good'"
ok "a lost lock is noticed, and a backup that is running can neither be harmed nor do harm"

# 10, MySQL itself cannot start
mkdir -p "$tmp/site/ops"
cp "$root/ops/setting.sh" "$tmp/site/ops/"
cp "$tmp/env" "$tmp/site/.env"
folder=$(cd "$tmp" && sh site/ops/setting.sh DB_PATH) || fail "setting.sh"
[ "$folder" = "$tmp/db" ] || fail "setting.sh says $folder"
# shellcheck disable=SC2016  # as a person might write it
printf 'export DATA_PATH = "/srv/our book/" # here\r\nBACKUP_PATH=$HOME/x\nDB_PATH=\n' >>"$tmp/site/.env"
[ "$(sh "$tmp/site/ops/setting.sh" DATA_PATH)" = "/srv/our book" ] || fail "quotes in .env"
for name in BACKUP_PATH DB_PATH NOTHING; do
    if sh "$tmp/site/ops/setting.sh" "$name" >"$tmp/setting" 2>/dev/null; then fail "$name passes"; fi
    [ ! -s "$tmp/setting" ] || fail "$name prints something"
done
dc down --timeout 60 >/dev/null 2>&1 || fail "down"
as_root 'head -c 100000 /dev/urandom >/t/db/ibdata1'
dc run --rm -T restore >"$tmp/list" 2>&1 || fail "no listing without MySQL: $(cat "$tmp/list")"
grep -q "$good" "$tmp/list" || fail "$(cat "$tmp/list")"
if restore "$good"; then fail "restores without a database"; fi
restore_says "The database does not start"
restore_says "docs/restore.md"
dc down --timeout 60 >/dev/null 2>&1 || fail "down"
as_root 'mv /t/db /t/db-damaged && mkdir /t/db' # as the guide says
must_restore "$good"
up api web
contents | diff "$tmp/book" - >&2 || fail "the database is not the same"
[ "$(person sign-in)" = 'Ἀθηνᾶ 😀 שָׁלוֹם' ] || fail "the passkey does not sign in"
ok "when MySQL cannot start, the backups can still be listed, and an empty one takes its place"

# 11, a backup from before migration 0003, as the version of that time left it: the draft of a
# piece that is hidden in a hidden one, and a step that does not say what went where. It has none of
# the tables made since.
[ "$(sql 'SELECT version_num FROM alembic_version')" = "$head" ] || fail "the version"
sql "SET @text = '{\"type\": \"doc\", \"content\": [{\"type\": \"paragraph\"}]}';
    INSERT INTO pieces (id, kind, place, position, title, note, text, came_from, updated_at) VALUES
        (11, 'chapter', 'body', 1, 'One', '', JSON_ARRAY_APPEND(@text, '\$.content', JSON_OBJECT(
            'type', 'heading', 'attrs', JSON_OBJECT('id', 'aaaaaaaaaaaa', 'level', 1, 'note', '',
            'status', 'drafting', 'marks', JSON_ARRAY()))), NULL, NOW(6)),
        (12, 'chapter', 'trash', 0, 'Two', '', @text,
            '{\"joined\": 11, \"heading\": \"aaaaaaaaaaaa\"}', NOW(6)),
        (13, 'chapter', 'trash', 0, 'Three', '', @text,
            '{\"joined\": 12, \"heading\": null}', NOW(6));
    INSERT INTO piece_versions (id, piece_id, revision, title, text, words, created_at, reason)
        VALUES (99, 13, 0, 'Three', @text, 0, NOW(6), 'unsent');
    INSERT INTO outline_steps (id, at, label, \`undo\`) VALUES (99, NOW(6), 'rename', '{
        \"pieces\": {\"11\": {\"before\": {\"title\": \"I\"}, \"after\": {\"title\": \"One\"}}},
        \"moved\": [], \"order\": [], \"texts\": {}, \"made\": {}, \"head\": null, \"by_ids\": null,
        \"where\": {\"11\": [\"body\", null, null]}}');
    DROP TABLE photo_looks, photo_files, comment_replies, comments,
        photo_folder_files, photo_folder_runs,
        photo_versions, photo_people, photos,
        guest_devices, guest_passwords, shares, source_passages, source_parts, source_files, uploads,
        mention_refusals, subject_links, subject_versions,
        subjects, import_answers, imports, exports, jobs,
        book_layout, citation_settings, source_versions, sources;
    UPDATE alembic_version SET version_num = '0002'"
# A day long past here and in 12: on the day of $good, this backup would take its place.
clock "2001-02-03 12:00"
must_back_up
dc stop api >/dev/null 2>&1
must_restore db-2001-02-03.sql.gz
[ "$(sql 'SELECT version_num FROM alembic_version')" = 0002 ] || fail "the old version"
up api web
dc logs --no-color migrate | grep -q "Ran migration 0003" || fail "the migration did not run"
[ "$(sql 'SELECT version_num FROM alembic_version')" = "$head" ] || fail "the version after"
[ "$(sql 'SELECT COUNT(*) FROM sources')" = 0 ] || fail "the tables made since"
ids_go_on sources source_versions jobs exports imports subjects subject_versions \
    subject_links uploads source_files source_passages photos photo_versions photo_files \
    shares guest_passwords comments comment_replies
[ "$(sql "SELECT came_from->>'\$.joined', came_from->>'\$.heading' FROM pieces WHERE id = 13")" = \
    "11	aaaaaaaaaaaa" ] || fail "the draft is not listed with the chapter"
[ "$(sql "SELECT \`undo\`->'\$.went' FROM outline_steps WHERE id = 99")" = "[]" ] || fail "the step"
[ "$(sql 'SELECT COUNT(*) FROM piece_versions WHERE id = 99')" = 1 ] || fail "the draft is gone"
dc stop api >/dev/null 2>&1
must_restore "$good"
up api web
contents | diff "$tmp/book" - >&2 || fail "the database is not the same"
as_root 'rm /t/backup/daily/db-2001-02-03.sql.gz'
# From before there were any texts. A page of those that were written since is still open.
sql "DROP TABLE photo_looks, photo_files, comment_replies, comments,
        photo_folder_files, photo_folder_runs,
        photo_versions, photo_people, photos,
        guest_devices, guest_passwords, shares, source_passages, source_parts, source_files, uploads,
        mention_refusals, subject_links, subject_versions,
        subjects, import_answers, imports, exports, jobs,
        book_layout, citation_settings, source_versions, sources, outline_steps, piece_versions,
        pieces;
    UPDATE alembic_version SET version_num = '0001'"
must_back_up
dc stop api >/dev/null 2>&1
must_restore db-2001-02-03.sql.gz
up api web
[ "$(sql 'SELECT version_num FROM alembic_version')" = "$head" ] || fail "the version after 0001"
ids_go_on pieces piece_versions outline_steps sources source_versions jobs exports imports \
    subjects subject_versions subject_links uploads source_files source_passages photos photo_versions \
    photo_files shares guest_passwords comments comment_replies
dc stop api >/dev/null 2>&1
must_restore "$good"
up api web
as_root 'rm /t/backup/daily/db-2001-02-03.sql.gz'
# From an update that was cut off after the first table of migration 0004.
sql "DELETE FROM source_passages; UPDATE source_files SET recording_id = NULL;
    DELETE FROM source_files;
    DELETE FROM source_versions; DELETE FROM sources;
    DROP TABLE photo_looks, photo_files, comment_replies, comments,
        photo_folder_files, photo_folder_runs,
        photo_versions, photo_people, photos,
        guest_devices, guest_passwords, shares, source_passages, source_parts, source_files, uploads,
        mention_refusals, subject_links, subject_versions,
        subjects, import_answers, imports, exports, jobs,
        book_layout, citation_settings, source_versions;
    UPDATE alembic_version SET version_num = '0003'"
must_back_up
dc stop api >/dev/null 2>&1
must_restore db-2001-02-03.sql.gz
up api web
[ "$(sql 'SELECT version_num FROM alembic_version')" = "$head" ] || fail "the version after 0003"
ids_go_on sources source_versions jobs exports imports subjects subject_versions \
    subject_links uploads source_files source_passages photos photo_versions photo_files \
    shares guest_passwords comments comment_replies
dc stop api >/dev/null 2>&1
must_restore "$good"
up api web
contents | diff "$tmp/book" - >&2 || fail "the database is not the same after 0003"
as_root 'rm /t/backup/daily/db-2001-02-03.sql.gz'
ok "backups from before migrations 0002 to 0004, or from amid one, are restored and updated"

# A backup made while a PDF is being made. The worker may still be at it when that is restored, so
# it must not find its claim again.
person sign-in >/dev/null || fail "the passkey does not sign in"
dc stop worker >/dev/null 2>&1
person ask 2 || fail "a PDF cannot be asked for"
last_job() { sql "SELECT state, claim IS NULL, seen_at IS NULL, tries FROM jobs ORDER BY id DESC LIMIT 1"; }
sql "UPDATE jobs SET state = 'running', claim = RANDOM_BYTES(16), seen_at = NOW(6), tries = 1
    WHERE state = 'waiting'"
[ "$(last_job)" = "running	0	0	1" ] || fail "the PDF is not begun: $(last_job)"
must_back_up
dc stop api >/dev/null 2>&1
must_restore db-2001-02-03.sql.gz
[ "$(last_job)" = "waiting	1	1	0" ] || fail "the PDF is not begun again: $(last_job)"
up api web worker
last_job_is_done() { [ "$(sql 'SELECT state FROM jobs ORDER BY id DESC LIMIT 1')" = "done" ]; }
wait_for 60 last_job_is_done || fail "the PDF is not made after the restore: $(last_job)"
dc stop api >/dev/null 2>&1
must_restore "$good"
up api web
contents | diff "$tmp/book" - >&2 || fail "the database is not the same after that"
as_root 'rm /t/backup/daily/db-2001-02-03.sql.gz'
ok "a PDF that was being made when the backup was taken is begun again after a restore"

# 12, an older backup under a newer version, which here is this one with one more migration
cat >"$tmp/next/test_only.py" <<END
"""Test only: one more."""

import sqlalchemy as sa
from alembic import op

revision = "test_only"
down_revision = "$head"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table("chapters_test", sa.Column("id", sa.Integer, primary_key=True))
    op.add_column("users", sa.Column("motto", sa.String(20), server_default="new"))


def downgrade() -> None: ...
END
# shellcheck disable=SC2016  # Docker fills them in
printf 'ARG BASE\nFROM $BASE\nARG TO\nCOPY --chmod=644 test_only.py $TO\n' >"$tmp/next/Dockerfile"
newer() { docker build -q -t "$1-next" --build-arg "BASE=$1" --build-arg "TO=$2" "$tmp/next" >/dev/null; }
newer "$project-server" /app/migrations/versions/
newer "$project-backup" /usr/local/share/clcbook/migrations/
cat >"$tmp/next.yaml" <<END
services:
  migrate: { image: $project-server-next }
  api: { image: $project-server-next }
  backup: { image: $project-backup-next }
  restore: { image: $project-backup-next }
END
this_version=$COMPOSE_FILE
COMPOSE_FILE=$COMPOSE_FILE:$tmp/next.yaml
up api web
sql "INSERT INTO chapters_test VALUES (7)"
clock "2001-02-04 12:00"
must_back_up
dc stop api >/dev/null 2>&1
must_restore "$good"
if timeout 60 docker compose --progress quiet --env-file "$tmp/env" -p "$project" run --rm -T \
    --no-deps api >"$tmp/serve.out" 2>&1; then fail "the server accepts an old database"; fi
grep -q "not up to date" "$tmp/serve.out" || fail "$(cat "$tmp/serve.out")"
up api web
dc logs --no-color migrate | grep -q "Ran migration test_only" || fail "the migration did not run"
[ "$(sql 'SELECT version_num FROM alembic_version')" = test_only ] || fail "the version"
[ "$(sql 'SELECT COUNT(*) FROM chapters_test')" = 0 ] || fail "newer rows are left behind"
[ "$(sql 'SELECT motto FROM users')" = new ] || fail "the new column"
[ "$(person sign-in)" = 'Ἀθηνᾶ 😀 שָׁלוֹם' ] || fail "the passkey does not sign in"
COMPOSE_FILE=$this_version
dc stop api >/dev/null 2>&1
refused db-2001-02-04.sql.gz "made by a newer version"
must_restore "$good"
up api web
as_root 'rm /t/backup/daily/db-2001-02-04.sql.gz'
ok "an older backup is brought up to date under a newer version, and a newer one is refused"

# 13
as_root "find /t/backup -mindepth 1 -delete"
night=0
while [ "$night" -lt 20 ]; do # 20 January to 8 February
    clock "2026-01-20 03:00 UTC + $night days"
    must_back_up
    [ "$night" != 12 ] || files "$backups/monthly" >"$tmp/february"
    night=$((night + 1))
done
[ "$(count "$backups/daily" 'db-*.sql.gz')" = 14 ] || fail "$(ls "$backups/daily")"
{ [ -e "$backups/daily/db-2026-01-26.sql.gz" ] && [ -e "$backups/daily/db-2026-02-08.sql.gz" ]; } ||
    fail "not the newest: $(ls "$backups/daily")"
[ "$(cd "$backups/monthly" && echo *)" = "db-2026-01.sql.gz db-2026-02.sql.gz" ] ||
    fail "$(ls "$backups/monthly")"
[ "$(stat -c %h "$backups/monthly/db-2026-02.sql.gz")" = 1 ] || fail "the monthly file is a link"
# A second one on the same day takes the place of that day's, and leaves the month's alone.
before=$(sha256sum <"$backups/daily/db-2026-02-08.sql.gz")
sql "UPDATE users SET display_name = 'Changed'"
clock "2026-02-08 20:00 UTC"
must_back_up
[ "$(sha256sum <"$backups/daily/db-2026-02-08.sql.gz")" != "$before" ] || fail "same-day backup"
[ "$(count "$backups/daily" 'db-*.sql.gz')" = 14 ] || fail "a second one the same day counts twice"
files "$backups/monthly" | diff "$tmp/february" - >&2 || fail "the monthly file changed"
# Off for a month: files are counted, not days.
clock "2026-03-20 03:00 UTC"
must_back_up
{ [ "$(count "$backups/daily" 'db-*.sql.gz')" = 14 ] && [ "$(count "$backups/monthly" '*')" = 3 ]; } ||
    fail "a month without backups cost some: $(ls "$backups/daily")"
# The clock at its beginning, as with a dead battery: what is there stays.
clock "1970-01-03 03:00 UTC"
must_back_up
{ [ -e "$backups/daily/db-1970-01-03.sql.gz" ] && [ -e "$backups/daily/db-2026-03-20.sql.gz" ]; } ||
    fail "a wrong clock: $(ls "$backups/daily")"
as_root 'rm /t/backup/daily/db-1970-01-03.sql.gz /t/backup/monthly/db-1970-01.sql.gz'
ok "14 nights and each month are kept, by number and not by age"

# 14, what must not count as a backup
clock "2026-03-21 03:00 UTC"
must_back_up
files "$backups/daily" >"$tmp/daily"
clock "2026-03-22 03:00 UTC"
not_saved() {
    backup_fails
    status_is false "$1"
    grep -q '"last_success": "2026-03-21T03:00:00Z"' "$backups/status.json" ||
        fail "the last success is lost: $(cat "$backups/status.json")"
    files "$backups/daily" | diff "$tmp/daily" - >&2 || fail "the daily backups changed"
}
sql "RENAME TABLE alembic_version TO away"
not_saved "no account in it"
sql "RENAME TABLE away TO alembic_version"
sql "CREATE TABLE kept AS SELECT * FROM users; SET FOREIGN_KEY_CHECKS = 0; DELETE FROM users"
not_saved "no account in it"
sql "SET FOREIGN_KEY_CHECKS = 0; INSERT INTO users SELECT * FROM kept; DROP TABLE kept"
sql "CREATE TABLE kept AS SELECT * FROM passkeys; DELETE FROM passkeys"
not_saved "No account in the database has a passkey"
sql "INSERT INTO passkeys SELECT * FROM kept; DROP TABLE kept"
dc stop db >/dev/null 2>&1
code=0
dc run --rm -T --no-deps backup backup-now >"$tmp/backup.out" 2>&1 || code=$?
[ "$code" = 1 ] || fail "a backup without a database"
status_is false "The database did not answer"
up db
as_root 'chown 0:0 /t/backup/daily /t/backup/partial && chmod 755 /t/backup/daily /t/backup/partial'
not_saved "cannot be used by user"
as_root "chown -R $app_uid:$app_gid /t/backup"
must_back_up
ok "an empty or unmigrated database, a stopped one, and a closed folder are failures that cost nothing"

# 15
printf 'a picturE' >"$data/photos/1910 – façade/שלום 😀.jpg"
backup_fails
status_is false "is not the same as its backup copy"
status_is false "The writing is saved"
[ "$(cat "$backups/files/photos/1910 – façade/שלום 😀.jpg")" = 'a picture' ] || fail "overwritten"
[ "$(cat "$data/photos/1910 – façade/שלום 😀.jpg")" = 'a picturE' ] || fail "overwritten"
printf 'a picture' >"$data/photos/1910 – façade/שלום 😀.jpg"
printf 'longer than it was' >"$data/.odd/empty"
backup_fails
status_is false "is not the same as its backup copy"
rm "$data/.odd/empty" # deleted on purpose: its copy stays
printf 'new' >"$data/new.txt"
must_back_up
grep -q '"files_copied": 1' "$backups/status.json" || fail "$(cat "$backups/status.json")"
[ -e "$backups/files/.odd/empty" ] || fail "a file was deleted from the backups"
rm "$backups/files-checked" # then everything is read again
rm "$backups/files/new.txt" && printf 'NEW' >"$backups/files/new.txt" # the same size
backup_fails
status_is false "new.txt is not the same"
rm "$backups/files/new.txt"
must_back_up
ln -s /etc/hostname "$data/link"
backup_fails
status_is false "holds a link"
rm "$data/link"
must_back_up
as_root 'chown 0:0 /t/data/new.txt && chmod 600 /t/data/new.txt && touch -d 2001-01-01 /t/data/new.txt'
backup_fails
status_is false "$data/new.txt cannot be read"
as_root "chown $app_uid:$app_gid /t/data/new.txt"
as_root 'mv /t/data /t/away && mkdir /t/data && chmod 755 /t/data' # its drive is not mounted
backup_fails
status_is false "The folder $data is empty"
status_is false "The writing is saved"
as_root 'rmdir /t/data && mv /t/away /t/data'
must_back_up
ok "a file that differs from its copy is reported, and neither is touched; nothing is deleted"

# 16, the only file is a PDF, and it is deleted in the book
up worker web
person sign-in >/dev/null || fail "the passkey does not sign in"
person delete-pdfs || fail "the PDFs of before cannot be deleted"
# Not the folder itself: the server and the worker have it open.
as_root 'mkdir /t/away && find /t/data -mindepth 1 -maxdepth 1 -exec mv -t /t/away {} +'
person pdf 2 || fail "no PDF is made"
note=exports/about-this-folder.txt
pdf=$(cd "$data" && find . -type f -name '*.pdf')
[ "$(files "$data" | wc -l)" = 2 ] || fail "not a PDF and its note: $(files "$data")"
must_back_up
cmp "$data/$pdf" "$backups/files/$pdf" || fail "the PDF is not backed up"
cmp "$data/$note" "$backups/files/$note" || fail "the note is not backed up"
# A zip file with everything is not saved, though one of the same name may be there from before. Any
# other zip file is.
dc stop worker >/dev/null 2>&1 # it removes one that no export has
zip=exports/$(printf '%064d' 7).zip
printf 'PK a new one' >"$data/$zip"
printf 'PK' >"$data/other.zip"
must_back_up
[ ! -e "$backups/files/$zip" ] || fail "a zip file with everything was saved"
cmp "$data/other.zip" "$backups/files/other.zip" || fail "another zip file is not backed up"
if grep -q "$zip" "$backups/files-checked"; then fail "it is among the files that were checked"; fi
printf 'PK an old and longer one' >"$backups/files/$zip"
must_back_up
rm "$data/$zip" # deleted in the book, and nobody misses it
must_back_up
status_is true null
[ -e "$backups/files/$zip" ] || fail "a file was deleted from the backups"
rm "$data/other.zip"
# Nor is what can be made again, or a large file of which only a part is here. A folder of the same
# name that is elsewhere is.
mkdir -p "$data/incoming/1987" "$data/made/small" "$data/kept/.clcbook-partial" "$data/photos/made"
printf 'a small copy' >"$data/made/small/one.jpg"
printf 'not taken in' >"$data/incoming/1987/one.jpg"
printf 'half a phot' >"$data/kept/.clcbook-partial/7"
printf 'a photo' >"$data/photos/made/one.jpg"
printf 'a large photo' >"$data/kept/$photo.jpg"
must_back_up
status_is true null
[ ! -e "$backups/files/made" ] || fail "what can be made again was saved"
[ ! -e "$backups/files/incoming" ] || fail "a photo that was not taken in yet was saved"
[ ! -e "$backups/files/kept/.clcbook-partial" ] || fail "a part of a file was saved"
cmp "$data/kept/$photo.jpg" "$backups/files/kept/$photo.jpg" || fail "a large file is not backed up"
cmp "$data/photos/made/one.jpg" "$backups/files/photos/made/one.jpg" || fail "a photo is not backed up"
rm -r "$data/made" "$data/incoming/1987" "$data/kept" "$data/photos"
up worker
person delete-pdfs || fail "the PDF cannot be deleted"
[ "$(cd "$data" && find . -type f)" = "./$note" ] || fail "not only the note: $(files "$data")"
must_back_up
status_is true null
[ -e "$backups/files/$pdf" ] || fail "a file was deleted from the backups"
# Folders alone, as a start makes them, are still a drive that is not mounted.
rm "$data/$note"
[ -d "$data/exports" ] || fail "the folder of the PDFs is gone"
backup_fails
status_is false "The folder $data is empty"
as_root 'find /t/data -mindepth 1 -delete && find /t/away -mindepth 1 -maxdepth 1 -exec mv -t /t/data {} + &&
    rmdir /t/away'
must_back_up
ok "deleting the last PDF is no failure, and a folder without any file still is one"

# 17
held() { [ -e "$tmp/say/held" ]; }
begin_and_hold() {
    rm -f "$tmp/say/held"
    touch "$tmp/say/hold"
    holding=$(dc run -d -T backup backup-now)
    wait_for 60 held || fail "the backup was not held up"
}
files "$backups/daily" >"$tmp/daily"
clock "2026-03-23 03:00 UTC"
begin_and_hold
[ "$(count "$backups/partial" 'db-2026-03-23.sql.gz.partial')" = 1 ] || fail "no partial file"
backup_fails 75
grep -q "Another backup" "$tmp/backup.out" || fail "$(cat "$tmp/backup.out")"
docker kill "$holding" >/dev/null
docker rm "$holding" >/dev/null
files "$backups/daily" | diff "$tmp/daily" - >&2 || fail "a killed backup changed the others"
[ "$(count "$backups/partial" '*.partial')" = 1 ] || fail "the test did not leave a partial file"
begin_and_hold # at once: the one that was killed does not block it
started=$(date +%s)
docker stop "$holding" >/dev/null
[ $(($(date +%s) - started)) -lt 8 ] || fail "it does not stop promptly"
docker rm "$holding" >/dev/null
rm "$tmp/say/hold"
[ "$(count "$backups/partial" '*')" = 0 ] || fail "a stopped backup leaves work behind"
files "$backups/daily" | diff "$tmp/daily" - >&2 || fail "a stopped backup changed the others"
must_back_up
[ -e "$backups/daily/db-2026-03-23.sql.gz" ] || fail "no backup after that"
ok "one at a time; a killed or stopped backup leaves nothing that looks real, and blocks nobody"

# 18, on a real file system of 1 MB
sql "CREATE TABLE bulk (id INT PRIMARY KEY AUTO_INCREMENT, bytes BLOB)"
sql "INSERT INTO bulk (bytes) VALUES $(printf '(RANDOM_BYTES(1024)),%.0s' $(seq 1 1999))(RANDOM_BYTES(1024))"
cat >"$tmp/small.yaml" <<END
services:
  backup:
    volumes:
      - small:/backups
volumes:
  small:
    driver_opts: { type: tmpfs, device: tmpfs, o: "size=1m,uid=$app_uid,gid=$app_gid,mode=750" }
END
COMPOSE_FILE=$COMPOSE_FILE:$tmp/small.yaml
# This one keeps it mounted.
small=$(dc run -d -T backup sleep 3600)
in_small() { docker exec -i "$small" sh -c "$1"; }
in_small 'mkdir /backups/daily && cat >/backups/daily/db-2026-03-23.sql.gz' <"$backups/daily/db-2026-03-23.sql.gz"
in_small 'cat >/backups/status.json' <"$backups/status.json"
clock "2026-03-24 03:00 UTC"
backup_fails
small_folder() {
    mkdir -p "$tmp/copy" && find "$tmp/copy" -mindepth 1 -delete
    docker exec "$small" tar -C /backups -cf - . | tar -C "$tmp/copy" -xf -
    chmod 755 "$tmp/copy"
    find "$tmp/copy" -exec chmod o+rX {} +
}
small_folder
[ "$(cd "$tmp/copy/daily" && echo *)" = db-2026-03-23.sql.gz ] || fail "$(ls "$tmp/copy/daily")"
[ "$(sha256sum <"$tmp/copy/daily/db-2026-03-23.sql.gz")" = \
    "$(sha256sum <"$backups/daily/db-2026-03-23.sql.gz")" ] || fail "yesterday's file changed"
[ "$(count "$tmp/copy/partial" '*')" = 0 ] || fail "a partial file is left"
grep -q '"message": "There is no room left' "$tmp/copy/status.json" || fail "$(cat "$tmp/copy/status.json")"
grep -q '"last_success": "2026-03-23T' "$tmp/copy/status.json" || fail "$(cat "$tmp/copy/status.json")"
[ "$(state_of "$tmp/copy" 0)" = failed ] || fail "a full drive is not a failure"
ok "with the drive full, yesterday's backup survives, nothing looks like a backup, and it is said"

# 19, so full that not even that can be written
in_small 'cat >/backups/status.json' <<END
{
  "finished_at": "$(date -u +%Y-%m-%dT%H:%M:%SZ)",
  "ok": true,
  "message": null,
  "last_success": "$(date -u +%Y-%m-%dT%H:%M:%SZ)",
  "database_file": "daily/db-2026-03-23.sql.gz",
  "files_copied": 0
}
END
in_small 'cat /dev/zero >/backups/full 2>/dev/null; true'
real_clock
backup_fails
grep -q "status.json could not be written" "$tmp/backup.out" || fail "$(cat "$tmp/backup.out")"
small_folder
[ "$(state_of "$tmp/copy" 25)" = ok ] || fail "the old status is damaged"
[ "$(state_of "$tmp/copy" 27)" = late ] || fail "nobody is told"
docker rm -f "$small" >/dev/null
COMPOSE_FILE=$this_version
sql "DROP TABLE bulk"
ok "when even the status cannot be written, it turns late"

# 20, the nightly service and the clock
night() {
    # shellcheck disable=SC2016
    dc run --rm -T --no-deps -e TZ="$1" backup sh -c '
        . /usr/local/lib/clcbook/schedule.sh
        hour=$1; shift
        moment() { /usr/bin/date -d "$1" +%s; }
        last=$(moment "$2")
        if wanted "$(moment "$1")" "$last" "$3"; then echo yes; else echo no; fi' \
        night "$2" "$3" "$4" "$5"
}
expect() {
    found=$(night "$2" "$3" "$4" "$5" "$6")
    [ "$found" = "$1" ] || fail "at $4, last $5, hour $3 in $2: $found"
}
expect no America/Chicago 3 "2026-06-02 02:59 CDT" "2026-06-01 03:00 CDT" no
expect yes America/Chicago 3 "2026-06-02 03:00 CDT" "2026-06-01 03:00 CDT" no
expect no America/Chicago 3 "2026-06-02 03:01 CDT" "2026-06-02 03:00 CDT" no
expect yes America/Chicago 3 "2026-06-02 03:00 CDT" "2026-06-02 00:30 CDT" no
expect yes America/Chicago 0 "2026-06-02 00:00 CDT" "2026-06-01 00:01 CDT" no
expect no America/Chicago 23 "2026-06-02 22:59 CDT" "2026-06-01 23:00 CDT" no
# 2:00 does not exist on 8 March, and 1:00 comes twice on 1 November.
expect no America/Chicago 2 "2026-03-08 01:59 CST" "2026-03-07 02:00 CST" no
expect yes America/Chicago 2 "2026-03-08 03:00 CDT" "2026-03-07 02:00 CST" no
expect no America/Chicago 2 "2026-03-08 03:01 CDT" "2026-03-08 03:00 CDT" no
expect yes America/Chicago 1 "2026-11-01 01:00 CST" "2026-10-31 01:00 CDT" no
expect no America/Chicago 1 "2026-11-01 01:30 CST" "2026-11-01 01:00 CST" no
expect no America/Chicago 1 "2026-11-02 00:59 CST" "2026-11-01 01:00 CST" no
expect yes America/Chicago 1 "2026-11-02 01:00 CST" "2026-11-01 01:00 CST" no
# At a start, one is due when the last is more than a day old. A clock set back starts afresh.
expect yes America/Chicago 3 "2026-11-02 02:50 CST" "2026-11-01 02:49 CST" yes
expect yes America/Chicago 3 "2026-06-02 12:00 CDT" "2027-06-02 12:00 CDT" no

clock "2026-04-10 01:59:50 UTC" # 2:59:50 in London
must_back_up
as_root 'rm /t/backup/daily/db-2026-04-10.sql.gz'
dc up -d --wait backup || fail "up backup"
sleep 5
[ ! -e "$backups/daily/db-2026-04-10.sql.gz" ] || fail "a backup before its time"
sql "RENAME TABLE users TO users_away" # so that it fails, once, and not again and again
clock "2026-04-10 02:00:05 UTC"
tried() { dc logs --no-color backup | grep -q "The backup failed"; }
wait_for 60 tried || fail "no backup at its time"
sleep 65
[ "$(dc logs --no-color backup | grep -c "The backup failed")" = 1 ] || fail "it tries over and over"
sql "RENAME TABLE users_away TO users"
[ "$(docker inspect -f '{{.State.Health.Status}}' "$(dc ps -q backup)")" = healthy ] ||
    fail "a failed backup makes the service unhealthy"
dc restart backup >/dev/null 2>&1
done_again() { [ -e "$backups/daily/db-2026-04-10.sql.gz" ]; }
wait_for 60 done_again || fail "a start does not make up for a failure"
# One that somebody made by hand and that failed is made up for as well.
sed 's/"ok": true/"ok": false/' "$backups/status.json" >"$tmp/made"
as_root 'cat /t/made >/t/backup/status.json'
mended() { grep -q '"ok": true' "$backups/status.json"; }
wait_for 120 mended || fail "a failed backup by hand is left as it is"
started=$(date +%s)
dc stop backup >/dev/null 2>&1
[ $(($(date +%s) - started)) -lt 8 ] || fail "the service does not stop promptly"
ok "it runs at its hour, once, whatever the clock does, and does not try over and over"

# 21, a page from before a restore, when the server's clock is not to be trusted
dc stop api >/dev/null 2>&1
clock "2026-04-11 12:00 UTC"
must_back_up
good=db-2026-04-11.sql.gz
contents >"$tmp/book"
# MySQL's clock stands at so many seconds since 2025.
stand_at() {
    echo $((1735689600 + $1)) >"$tmp/say/mysql-now"
}
# Saves every text, source and record a few times and makes a new text. Sets $used, the highest
# number given out, which is that of a record.
go_on_writing() {
    sql "UPDATE pieces SET revision = revision + 3;
        UPDATE sources SET revision = revision + 5;
        UPDATE subjects SET revision = revision + 7;
        INSERT INTO pieces (kind, place, position, title, note, updated_at)
            VALUES ('chapter', 'loose', 9, 'New', '', NOW(6))"
    used=$(sql "SELECT GREATEST(MAX(revision), MAX(id), (SELECT MAX(revision) FROM subjects))
        FROM pieces")
}
restored_anew() {
    must_restore "$good"
    no_page_goes_on "$used"
    contents | diff "$tmp/book" - >&2 || fail "the database is not the same"
}
used=$(next_id users)
moment=$((used + 5000000))
stand_at "$moment"
restored_anew
[ "$number" = "$moment" ] || fail "the number is $number, and not the time, $moment"
go_on_writing
restored_anew # at the same second
go_on_writing
stand_at $((moment - 3600))
restored_anew
stand_at "$moment"
go_on_writing
rm "$backups/highest-number" # as after a restore by an older version
restored_anew
go_on_writing
sql "DELETE FROM pieces"
restored_anew
go_on_writing
sql "DROP TABLE comment_replies, comments, shares, outline_steps, piece_versions, pieces"
restored_anew
go_on_writing
sql "DROP TABLE source_passages, source_parts, source_files, source_versions, sources"
restored_anew
go_on_writing
sql "DROP TABLE photo_looks, photo_files, photo_folder_files, photo_folder_runs,
        photo_versions, photo_people, photos,
    mention_refusals, subject_links,
    subject_versions, subjects"
restored_anew
ok "a second restore gives new numbers and ids, also if the clock stands still or goes back"

# 22, the same when the tables that were written in can no longer be asked
go_on_writing
for time in first second; do
    rm -f "$tmp/say/held"
    touch "$tmp/say/hold"
    begin_restore "$good" "press Enter"
    echo restore >&7
    wait_for 60 load_held || fail "the load was not held up: $(cat "$tmp/restore.out")"
    docker kill "$project-typed" >/dev/null
    end_restore
    rm "$tmp/say/hold"
    [ -z "$(sql "SHOW TABLES LIKE 'pieces'")" ] || fail "the $time was not cut off in time"
done
restored_anew
go_on_writing
new_machine # with the backup folder of the old one
restored_anew
# The number cannot be kept: the book comes back all the same, and what to do then is said.
number_not_kept() {
    restore_says "The number $number could not be kept in $backups/highest-number"
    restore_says "Reload every page of the book that is still open, on every device, before you write"
}
go_on_writing
cat >"$tmp/read-only.yaml" <<END
services:
  restore:
    volumes:
      - $backups:/backups:ro
END
new_machine
cp "$backups/highest-number" "$tmp/made"
COMPOSE_FILE=$COMPOSE_FILE:$tmp/read-only.yaml
restored_anew
number_not_kept
COMPOSE_FILE=$this_version
cmp "$tmp/made" "$backups/highest-number" >&2 || fail "the number was changed"
# A restore that was not finished, and by now the drive for the backups is full.
go_on_writing
rm -f "$tmp/say/held"
touch "$tmp/say/hold"
begin_restore "$good" "press Enter"
echo restore >&7
wait_for 60 load_held || fail "the load was not held up: $(cat "$tmp/restore.out")"
docker kill "$project-typed" >/dev/null
end_restore
rm "$tmp/say/hold"
cat >"$tmp/full.yaml" <<END
services:
  restore:
    volumes:
      - full:/backups
volumes:
  full:
    driver_opts: { type: tmpfs, device: tmpfs, o: "size=2m,uid=$app_uid,gid=$app_gid,mode=750" }
END
COMPOSE_FILE=$COMPOSE_FILE:$tmp/full.yaml
# This one keeps it mounted.
full=$(dc run -d -T --entrypoint sleep restore 3600)
docker exec -i "$full" sh -c "mkdir /backups/daily && cat >/backups/daily/$good" <"$backups/daily/$good"
docker exec -i "$full" sh -c 'cat >/backups/highest-number' <"$backups/highest-number"
docker exec "$full" sh -c 'cat /dev/zero >/backups/full 2>/dev/null; true'
restored_anew
number_not_kept
restore_says "no room left on the drive that holds $backups"
docker rm -f "$full" >/dev/null
COMPOSE_FILE=$this_version
go_on_writing
restored_anew # with the number from before the drive was full
if grep -q "could not be kept" "$tmp/restore.out"; then fail "says so of a number that was kept"; fi
# As an editor may leave it, on Windows too.
go_on_writing
printf ' \t%s \r\n\r\n' "$(cat "$backups/highest-number")" >"$tmp/made"
as_root 'cat /t/made >/t/backup/highest-number'
new_machine
restored_anew
# What the file holds goes into SQL, so it has to be a number.
for wrong in "" "1; DROP TABLE users" "-5" "12
34" 12345678901; do
    printf '%s\n' "$wrong" >"$backups/highest-number"
    refused "$good" "highest-number is damaged"
    restore_says "The book has not been changed."
done
echo 9999999999 >"$backups/highest-number"
refused "$good" "which is too high"
as_root 'rm /t/backup/highest-number && mkdir /t/backup/highest-number'
refused "$good" "highest-number is a folder"
as_root 'rmdir /t/backup/highest-number'
# A backup from before there were any texts, on a new server whose clock is at its beginning.
# Nothing there tells of a high number, but the update has to see that this was a restore.
sql "DROP TABLE photo_looks, photo_files, comment_replies, comments,
        photo_folder_files, photo_folder_runs,
        photo_versions, photo_people, photos,
        guest_devices, guest_passwords, shares, source_passages, source_parts, source_files, uploads,
        mention_refusals, subject_links, subject_versions,
        subjects, import_answers, imports, exports, jobs,
        book_layout, citation_settings, source_versions, sources, outline_steps, piece_versions,
        pieces;
    UPDATE alembic_version SET version_num = '0001'"
clock "2026-04-12 12:00 UTC"
must_back_up
zcat "$backups/daily/db-2026-04-12.sql.gz" | sed 's/ AUTO_INCREMENT=[0-9]* / AUTO_INCREMENT=5 /' \
    >"$tmp/dump.sql"
gzip -c "$tmp/dump.sql" >"$tmp/made"
as_root 'cat /t/made >/t/backup/daily/db-2026-04-12.sql.gz; rm -f /t/backup/highest-number'
new_machine
stand_at -1735689500
must_restore db-2026-04-12.sql.gz
number=$(next_id users)
[ "$number" -ge 1000000 ] || fail "the next user: $number"
dc run --rm -T migrate >"$tmp/migrate.out" 2>&1 || fail "migrate: $(cat "$tmp/migrate.out")"
for table in pieces piece_versions outline_steps sources source_versions jobs exports imports \
    subjects subject_versions subject_links uploads source_files source_passages photos photo_versions \
    photo_files shares guest_passwords comments comment_replies; do
    [ "$(next_id "$table")" -ge "$number" ] || fail "the next id in $table: $(next_id "$table")"
done
rm "$tmp/say/mysql-now"
real_clock
ok "nor is a number given twice after a cut-off restore or on a new server, and one that cannot be kept stops nobody"

dc logs --no-color >"$tmp/logs"
if grep -q -e "$db_password" -e "$root_password" "$tmp/logs"; then fail "a password is logged"; fi
echo "All $passed checks passed."
