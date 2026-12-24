// Monthly sync: the 100 most-starred AI agent repos on GitHub.
// Reads from GitHub only. It never changes the repos it lists.
//
// 1. Writes public/top-ai-agents.json (committed by the monthly GitHub Action).
// 2. If SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are set, also updates the
//    site's "tools" table so the live site shows them.
//
// Run locally: GITHUB_TOKEN=... node scripts/sync-top-ai-agents.mjs

import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const TOPICS = ['ai-agents', 'ai-agent', 'agents', 'llm-agent', 'agentic-ai'];
const LIMIT = 100;
const SOURCE = 'github_top_ai_agents';
const CATEGORY = 'AI Agents';
const MIN_FORK_RATIO = 0.03; // star-padded repos get stars but few forks
const MAX_DAYS_SINCE_PUSH = 90;
const OUT_FILE = new URL('../public/top-ai-agents.json', import.meta.url);
const BLOCKLIST_FILE = new URL('./top-ai-agents-blocklist.txt', import.meta.url);

const gh = {
  Accept: 'application/vnd.github+json',
  'User-Agent': 'aiverse-top-ai-agents-sync',
  ...(process.env.GITHUB_TOKEN ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {}),
};

function blocklist() {
  if (!existsSync(BLOCKLIST_FILE)) return new Set();
  return new Set(
    readFileSync(BLOCKLIST_FILE, 'utf8')
      .split('\n')
      .map((l) => l.trim().toLowerCase())
      .filter((l) => l && !l.startsWith('#')),
  );
}

async function searchTopic(topic) {
  const q = encodeURIComponent(`topic:${topic} archived:false fork:false`);
  const res = await fetch(
    `https://api.github.com/search/repositories?q=${q}&sort=stars&order=desc&per_page=100`,
    { headers: gh },
  );
  if (!res.ok) throw new Error(`GitHub search ${topic}: ${res.status} ${await res.text()}`);
  return (await res.json()).items || [];
}

function score(stars, maxStars) {
  // 5.0 to 10.0, on a log scale, so the site's sort by popularity works.
  const s = Math.log10(Math.max(stars, 1)) / Math.log10(Math.max(maxStars, 10));
  return Math.round((5 + 5 * s) * 10) / 10;
}

async function main() {
  const blocked = blocklist();
  const byName = new Map();
  for (const t of TOPICS) for (const r of await searchTopic(t)) byName.set(r.full_name, r);

  const cutoff = Date.now() - MAX_DAYS_SINCE_PUSH * 864e5;
  const ranked = [...byName.values()]
    .filter((r) => !r.fork && !r.archived)
    .filter((r) => (r.description || '').trim().length > 0)
    .filter((r) => r.forks_count / Math.max(1, r.stargazers_count) >= MIN_FORK_RATIO)
    .filter((r) => new Date(r.pushed_at).getTime() >= cutoff)
    .filter((r) => !blocked.has(r.full_name.toLowerCase()))
    .sort((a, b) => b.stargazers_count - a.stargazers_count)
    .slice(0, LIMIT);

  const maxStars = ranked[0]?.stargazers_count || 1;
  const tools = ranked.map((r, i) => ({
    rank: i + 1,
    name: r.name,
    full_name: r.full_name,
    description: r.description.trim(),
    link: r.homepage && /^https?:\/\//.test(r.homepage) ? r.homepage : r.html_url,
    github_url: r.html_url,
    stars: r.stargazers_count,
    forks: r.forks_count,
    language: r.language,
    topics: r.topics || [],
    last_pushed: r.pushed_at,
    logo_url: r.owner?.avatar_url || null,
    popularity_score: score(r.stargazers_count, maxStars),
  }));

  // Write the file only when the list itself changed, so there's no commit every day for nothing.
  const prev = existsSync(OUT_FILE) ? JSON.parse(readFileSync(OUT_FILE, 'utf8')) : null;
  const sameList =
    prev && JSON.stringify(prev.tools?.map((t) => [t.full_name, t.stars])) ===
      JSON.stringify(tools.map((t) => [t.full_name, t.stars]));
  if (!sameList) {
    writeFileSync(
      OUT_FILE,
      JSON.stringify(
        { metadata: { source: SOURCE, topics: TOPICS, synced_at: new Date().toISOString(), count: tools.length }, tools },
        null,
        2,
      ) + '\n',
    );
  }
  console.log(`Top ${tools.length} AI agent repos (${sameList ? 'no change' : 'file updated'}).`);

  await syncSupabase(tools);
}

async function syncSupabase(tools) {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    console.log('Supabase key not set: skipped database update (repo file still updated).');
    return;
  }
  const h = { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };
  const api = `${url.replace(/\/$/, '')}/rest/v1/tools`;

  const existingRes = await fetch(`${api}?select=id,link,description&source=eq.${SOURCE}`, { headers: h });
  if (!existingRes.ok) throw new Error(`Supabase read: ${existingRes.status} ${await existingRes.text()}`);
  const existing = await existingRes.json();
  // Each synced repo is matched to its row by its link.
  const byLink = new Map(existing.map((r) => [r.link, r]));
  const now = new Date().toISOString();
  const keep = new Set();
  let added = 0, updated = 0, dropped = 0;

  for (const t of tools) {
    const row = {
      name: t.name,
      description: `${t.description} (${t.stars.toLocaleString('en-US')} GitHub stars)`,
      link: t.link,
      category: CATEGORY,
      logo_url: t.logo_url,
      screenshot_url: `https://opengraph.githubassets.com/1/${t.full_name}`,
      featured: true,
      popularity_score: t.popularity_score,
      source: SOURCE,
      updated_at: now,
    };
    keep.add(t.link);
    const hit = byLink.get(t.link);
    const res = hit
      ? await fetch(`${api}?id=eq.${hit.id}`, { method: 'PATCH', headers: h, body: JSON.stringify(row) })
      : await fetch(api, { method: 'POST', headers: { ...h, Prefer: 'return=minimal' }, body: JSON.stringify(row) });
    if (!res.ok) throw new Error(`Supabase write ${t.full_name}: ${res.status} ${await res.text()}`);
    hit ? updated++ : added++;
  }

  // Repos that fell out of the top 100 stay listed, just no longer featured.
  for (const r of existing) {
    if (keep.has(r.link)) continue;
    const res = await fetch(`${api}?id=eq.${r.id}`, {
      method: 'PATCH',
      headers: h,
      body: JSON.stringify({ featured: false, updated_at: now }),
    });
    if (!res.ok) throw new Error(`Supabase unfeature ${r.link}: ${res.status} ${await res.text()}`);
    dropped++;
  }
  console.log(`Supabase: ${added} added, ${updated} updated, ${dropped} no longer in the top ${LIMIT}.`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
