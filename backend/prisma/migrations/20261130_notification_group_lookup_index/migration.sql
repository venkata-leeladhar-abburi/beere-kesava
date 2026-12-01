-- The admin feed groups a counter bill's sarees into one notification, and
-- finding that notification filtered only on role, then matched every ADMIN
-- notification ever written on its JSON groupKey — once per saree billed. It
-- grew slower with every month of history. NotificationsService now searches
-- only the last week of one type, and this index serves exactly that.
--
-- Purely additive: no data changes. IF NOT EXISTS so it can be run by hand in
-- the Supabase SQL editor first, and `migrate deploy` later still succeeds.
CREATE INDEX IF NOT EXISTS "Notification_role_type_createdAt_idx" ON "Notification"("role", "type", "createdAt");
