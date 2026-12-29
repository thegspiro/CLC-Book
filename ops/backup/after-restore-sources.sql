-- Gives every source the new number @fresh after a restore, for the reasons given in
-- after-restore.sql: a page saves with the number of the source that it shows
-- (server/clcbook/sources/store.py). It is a file of its own, as a backup from before the sources
-- has only the texts. The same rules hold for its comments, and restore.sh sets @fresh here too.
--
-- The earlier versions keep their numbers. Each has to stay below that of its source, or the next
-- save could not be kept beside them. @fresh is above theirs as well.
UPDATE sources SET revision = @fresh;
