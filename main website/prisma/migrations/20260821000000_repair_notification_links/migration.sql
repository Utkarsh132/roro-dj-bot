-- Repair notification links written before the paths were centralised.
--
-- These URLs were authored as inline template strings at each call site and
-- had drifted out of step with the router, so clicking the notification landed
-- on a not-found page. src/lib/notification-links.ts is now the single source
-- for them, guarded by a test that checks every builder against the routes
-- present in src/app.
--
-- This repairs rows already written. It is data-only -- no schema change -- and
-- is safe to re-run: every statement is anchored with ^ so an already-corrected
-- row does not match a second time.

-- /@handle -> /u/handle
UPDATE "Notification"
SET "linkUrl" = '/u/' || substring("linkUrl" from 3)
WHERE "linkUrl" ~ '^/@[^/]+$';

-- Section moves under /app.
UPDATE "Notification" SET "linkUrl" = '/app' || "linkUrl"
WHERE "linkUrl" ~ '^/(messages|projects|orders)/[^/]+$';

UPDATE "Notification" SET "linkUrl" = '/app/connections'
WHERE "linkUrl" = '/network/requests';

UPDATE "Notification" SET "linkUrl" = '/app/dashboard/sales'
WHERE "linkUrl" = '/dashboard/sales';

-- Posts are served by the feed route.
UPDATE "Notification" SET "linkUrl" = '/feed/' || split_part("linkUrl", '/', 3)
WHERE "linkUrl" ~ '^/posts/[^/]+$';

-- A project review is left on the project page; there is no /review sub-route.
UPDATE "Notification"
SET "linkUrl" = '/app/projects/' || split_part("linkUrl", '/', 3)
WHERE "linkUrl" ~ '^/projects/[^/]+/review$';

-- No recipient-facing page exists for these: the only detail views are
-- staff-only under /admin, and the recipients are reporters, producers and
-- disputing parties. Clearing the link leaves the title and body, which is
-- honest, rather than a link that renders not-found.
UPDATE "Notification" SET "linkUrl" = NULL
WHERE "linkUrl" ~ '^/(copyright|disputes|reviews|tracks)/[^/]+$';
