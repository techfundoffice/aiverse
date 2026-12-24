# aiverse-top-agents-sync (Cloudflare Worker + D1)

The AIverse data API, running in Cloudflare with the data in a D1 database (no Supabase).

- `GET /api/tools` (optional `?category=Name`) and `GET /api/categories`
- `GET /migrate`: one-time copy of the old Supabase data (`data/supabase-export.json`) into D1.
  It only adds rows that are missing, so running it again is safe.
- Cron `17 9 1 * *` (1st of each month, 1:17 AM Pacific): refreshes the top 100 AI agent repos
  from GitHub (read-only) into the `tools` table, category "AI Agents".

Set up in the Cloudflare dashboard (Workers & Pages > aiverse-top-agents-sync):
- D1 binding named `DB`
- Cron trigger `17 9 1 * *`
