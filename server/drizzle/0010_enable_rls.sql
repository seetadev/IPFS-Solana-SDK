-- On Supabase every table in "public" is served by the Data API, and the anon and
-- authenticated roles hold full grants on it, so anyone with the project's
-- publishable key could read and change these rows. RLS with no policies denies
-- those roles. The server connects as the table owner, which RLS does not apply to.
ALTER TABLE IF EXISTS "config" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE IF EXISTS "uploads" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE IF EXISTS "transaction" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE IF EXISTS "usage" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE IF EXISTS "usage_comparison" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE IF EXISTS "usage_alerts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE IF EXISTS "__drizzle_migrations" ENABLE ROW LEVEL SECURITY;
