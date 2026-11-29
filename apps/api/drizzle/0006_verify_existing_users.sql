-- Every account made so far is marked as having a confirmed email. They signed
-- up before verification existed, so none was ever asked to confirm, and the
-- hosted site, which now refuses to log in an unconfirmed address, must not
-- lock them out.
UPDATE "user" SET "email_verified" = true WHERE "email_verified" = false;
