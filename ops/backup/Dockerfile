# Nightly backups, and restoring from one. Build from the repository's root.
# The same image as the database, so that the dump tool always matches it.
FROM mysql:9.7
# Both are in the image today. If a later one drops them, they are put back here by name.
RUN rpm -q gzip findutils >/dev/null || microdnf install -y gzip findutils
# Made first: COPY would give a folder it makes the mode of the files.
RUN mkdir -p /usr/local/lib/clcbook /usr/local/share/clcbook/migrations
COPY --chmod=644 ops/backup/common.sh ops/backup/schedule.sh /usr/local/lib/clcbook/
COPY --chmod=755 ops/backup/backup.sh /usr/local/bin/backup-now
COPY --chmod=755 ops/backup/restore.sh /usr/local/bin/restore
COPY --chmod=755 ops/backup/run-nightly.sh /usr/local/bin/run-nightly
COPY --chmod=644 ops/backup/after-restore.sql ops/backup/after-restore-sources.sql \
    ops/backup/after-restore-subjects.sql /usr/local/share/clcbook/
COPY --chmod=644 ops/backup/after-restore-sharing.sql /usr/local/share/clcbook/
# Only their revisions are read: a backup made by a version that is not among them is refused.
COPY --chmod=644 server/migrations/versions/*.py /usr/local/share/clcbook/migrations/
# Compose runs it as APP_UID:APP_GID instead.
USER 10001:10001
ENTRYPOINT []
CMD ["run-nightly"]
