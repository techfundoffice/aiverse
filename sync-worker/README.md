# aiverse-top-agents-sync (Cloudflare Worker)

Copy of the Worker that runs in Cloudflare, outside GitHub.
On the 1st of every month at 9:17 UTC (1:17 AM Pacific), it reads the 100 most-starred
AI agent repos from GitHub (read-only) and updates the site's Supabase `tools` table.

Set up in the Cloudflare dashboard (Workers & Pages > aiverse-top-agents-sync):
- Cron trigger: `17 9 1 * *`
- Variable `SUPABASE_URL`
- Secret `SUPABASE_SERVICE_ROLE_KEY` (needed to write to the database)

The code is built from `api/src/topAgents.ts`.
