-- Gives every source a new number after a restore, for the reasons given in after-restore.sql: a
-- page saves with the number of the source that it shows (server/clcbook/sources/store.py). It is
-- a file of its own, as a backup from before the sources has only the texts. The same rules hold
-- for its comments.
SET @fresh = CAST(UNIX_TIMESTAMP() AS SIGNED) - 1735689600;
-- The earlier versions keep their numbers. Each has to stay below that of its source, or the next
-- save could not be kept beside them.
SET @highest = (SELECT GREATEST((SELECT COALESCE(MAX(revision), 0) FROM sources),
    (SELECT COALESCE(MAX(revision), 0) FROM source_versions)));
SET @fresh = IF(@fresh > @highest, @fresh, @highest + 1 + FLOOR(RAND() * 1000000));
UPDATE sources SET revision = @fresh;
SELECT CAST(@fresh AS SIGNED);
