-- Gives every photo the new number @fresh after a restore, as after-restore-sources.sql does for
-- the sources, and for the same reasons (server/clcbook/photos/store.py). It is a file of its own,
-- as an older backup has no photos.
--
-- Their smaller copies are in no backup. The server notices that they are gone when one is asked
-- for, and has them made again.
UPDATE photos SET revision = @fresh;
