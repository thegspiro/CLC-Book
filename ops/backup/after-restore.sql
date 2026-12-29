-- Gives every text a new number after a restore, ends all editing, and renews the
-- days in the trash. Run by restore.sh. The tests read it too, up to each semicolon, so there are
-- none in these comments.
--
-- A page saves with the number of the text that it began with (server/clcbook/writing/texts.py).
-- The backup goes back to earlier numbers, which would be given out a second time, for other
-- texts. A page or a draft from before the restore would then pass for a newer one, and write
-- over words that it has never seen. The seconds since 2025 are above any number given out
-- until now, as nothing is saved every second, unless the clock went back between two restores.
-- So they are new after each one, also after a second one of the same backup. They fit the column
-- until 2093.
SET @fresh = CAST(UNIX_TIMESTAMP() AS SIGNED) - 1735689600;
SET @highest = (SELECT COALESCE(MAX(revision), 0) FROM pieces);
-- Only if the clock is wrong. By chance, so that a second restore does not get the same number.
SET @fresh = IF(@fresh > @highest, @fresh, @highest + 1 + FLOOR(RAND() * 1000000));
UPDATE pieces SET revision = @fresh, editor_hash = NULL, editor_id = NULL, editor_device = NULL,
    editor_saved = 0;
-- What was in the trash is there for 30 days from now on, or the first look at the outline would
-- remove for good what an older backup brought back. The order in the trash stays.
UPDATE pieces JOIN (SELECT id, ROW_NUMBER() OVER (ORDER BY trashed_at DESC, id DESC) AS nth
    FROM pieces WHERE trashed_at IS NOT NULL) AS trash USING (id)
    SET pieces.trashed_at = UTC_TIMESTAMP(6) - INTERVAL trash.nth MICROSECOND;
SELECT CAST(@fresh AS SIGNED);
