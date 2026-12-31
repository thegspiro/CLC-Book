-- Closes all that is shared after a restore. The backup may be from before a part was taken down
-- or a password was canceled, and neither may open again by itself. So every part is private and
-- has no copy, every password that still works is canceled, and no device stays in. The author
-- publishes anew, with a new password. What guests wrote stays as it was. It is a file of its own,
-- as an older backup has none of these tables. restore.sh runs each statement only if its table is
-- there, and finds it by how its line begins, so each is on one line. The tests read it too, up to
-- each semicolon, so there are none in these comments.
UPDATE shares SET audience = 'private', body = NULL;
UPDATE guest_passwords SET canceled_at = UTC_TIMESTAMP(6) WHERE canceled_at IS NULL;
DELETE FROM guest_devices;
