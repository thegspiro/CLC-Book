-- Gives every text the new number @fresh after a restore, ends all editing, and renews the
-- days in the trash. Run by restore.sh, which sets @fresh. The tests read it too, up to each
-- semicolon, so there are none in these comments.
--
-- A page saves with the number of the text that it began with (server/clcbook/writing/texts.py).
-- The backup goes back to earlier numbers, which would be given out a second time, for other
-- texts. A page or a draft from before the restore would then pass for a newer one, and write
-- over words that it has never seen. So @fresh is above every number that was ever given out:
-- see new_number in restore.sh. By the clock, the numbers fit the column until 2093.
UPDATE pieces SET revision = @fresh, editor_hash = NULL, editor_id = NULL, editor_device = NULL,
    editor_saved = 0;
-- What was in the trash is there for 30 days from now on, or the first look at the outline would
-- remove for good what an older backup brought back. The order in the trash stays.
UPDATE pieces JOIN (SELECT id, ROW_NUMBER() OVER (ORDER BY trashed_at DESC, id DESC) AS nth
    FROM pieces WHERE trashed_at IS NOT NULL) AS trash USING (id)
    SET pieces.trashed_at = UTC_TIMESTAMP(6) - INTERVAL trash.nth MICROSECOND;
