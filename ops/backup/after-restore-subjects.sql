-- Gives every record of a person, a place or a thing the new number @fresh after a restore, as
-- after-restore-sources.sql does for the sources, and for the same reasons
-- (server/clcbook/subjects/store.py). It is a file of its own, as an older backup has no records.
UPDATE subjects SET revision = @fresh;
