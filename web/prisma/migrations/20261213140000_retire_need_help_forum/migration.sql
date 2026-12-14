-- Retire the Need help forum (§4.19): help requests are a flag on any thread
-- (forum_threads."isHelpRequest"), and "Ask the community" now posts to General
-- with the flag ticked. Move the forum's threads to General, still flagged, and
-- deactivate it, like the earlier retired forums. Old /forums/need-help links
-- redirect in the app. Does nothing if there's no General forum to move to.

UPDATE "forum_threads" AS t
SET "forumId" = g."id", "isHelpRequest" = true
FROM "forums" AS nh, "forums" AS g
WHERE t."forumId" = nh."id"
  AND nh."slug" = 'need-help'
  AND g."slug" = 'general';

UPDATE "forums"
SET "active" = false
WHERE "slug" = 'need-help'
  AND EXISTS (SELECT 1 FROM "forums" WHERE "slug" = 'general');
