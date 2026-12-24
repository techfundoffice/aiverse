// Weekly sync: the 100 most-starred AI agent repos on GitHub -> Supabase "tools" table.
// Reads from GitHub only. It never changes the repos it lists.
// Runs from the Worker's weekly cron (see [triggers] in wrangler.toml).

export interface SyncEnv {
  SUPABASE_URL: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
  GITHUB_TOKEN?: string;
}

const TOPICS = ['ai-agents', 'ai-agent', 'agents', 'llm-agent', 'agentic-ai'];
const LIMIT = 100;
const SOURCE = 'github_top_ai_agents';
const CATEGORY = 'AI Agents';
const MIN_FORK_RATIO = 0.03; // star-padded repos get stars but few forks
const MAX_DAYS_SINCE_PUSH = 90;
// Repos to keep off the list (owner/name, lower case).
const BLOCKLIST = new Set<string>([]);

interface Repo {
  name: string;
  full_name: string;
  description: string | null;
  html_url: string;
  homepage: string | null;
  stargazers_count: number;
  forks_count: number;
  pushed_at: string;
  fork: boolean;
  archived: boolean;
  owner?: { avatar_url?: string };
}

async function searchTopic(topic: string, env: SyncEnv): Promise<Repo[]> {
  const q = encodeURIComponent(`topic:${topic} archived:false fork:false`);
  const res = await fetch(
    `https://api.github.com/search/repositories?q=${q}&sort=stars&order=desc&per_page=100`,
    {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'aiverse-top-ai-agents-sync',
        ...(env.GITHUB_TOKEN ? { Authorization: `Bearer ${env.GITHUB_TOKEN}` } : {}),
      },
    },
  );
  if (!res.ok) throw new Error(`GitHub search ${topic}: ${res.status} ${await res.text()}`);
  const body = (await res.json()) as { items?: Repo[] };
  return body.items || [];
}

function score(stars: number, maxStars: number): number {
  // 5.0 to 10.0 on a log scale, so the site's sort by popularity works.
  const s = Math.log10(Math.max(stars, 1)) / Math.log10(Math.max(maxStars, 10));
  return Math.round((5 + 5 * s) * 10) / 10;
}

export async function topAgentRepos(env: SyncEnv): Promise<Repo[]> {
  const byName = new Map<string, Repo>();
  for (const t of TOPICS) for (const r of await searchTopic(t, env)) byName.set(r.full_name, r);
  const cutoff = Date.now() - MAX_DAYS_SINCE_PUSH * 864e5;
  return [...byName.values()]
    .filter((r) => !r.fork && !r.archived)
    .filter((r) => (r.description || '').trim().length > 0)
    .filter((r) => r.forks_count / Math.max(1, r.stargazers_count) >= MIN_FORK_RATIO)
    .filter((r) => new Date(r.pushed_at).getTime() >= cutoff)
    .filter((r) => !BLOCKLIST.has(r.full_name.toLowerCase()))
    .sort((a, b) => b.stargazers_count - a.stargazers_count)
    .slice(0, LIMIT);
}

export async function syncTopAgents(env: SyncEnv): Promise<string> {
  if (!env.SUPABASE_SERVICE_ROLE_KEY) {
    return 'Skipped: SUPABASE_SERVICE_ROLE_KEY is not set on the Worker.';
  }
  const repos = await topAgentRepos(env);
  const maxStars = repos[0]?.stargazers_count || 1;
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  const h = { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };
  const api = `${env.SUPABASE_URL.replace(/\/$/, '')}/rest/v1/tools`;

  const existingRes = await fetch(`${api}?select=id,link&source=eq.${SOURCE}`, { headers: h });
  if (!existingRes.ok) throw new Error(`Supabase read: ${existingRes.status} ${await existingRes.text()}`);
  const existing = (await existingRes.json()) as { id: number; link: string }[];
  const byLink = new Map(existing.map((r) => [r.link, r]));
  const now = new Date().toISOString();
  const keep = new Set<string>();
  let added = 0, updated = 0, dropped = 0;

  for (const r of repos) {
    const link = r.homepage && /^https?:\/\//.test(r.homepage) ? r.homepage : r.html_url;
    const row = {
      name: r.name,
      description: `${(r.description || '').trim()} (${r.stargazers_count.toLocaleString('en-US')} GitHub stars)`,
      link,
      category: CATEGORY,
      logo_url: r.owner?.avatar_url || null,
      screenshot_url: `https://opengraph.githubassets.com/1/${r.full_name}`,
      featured: true,
      popularity_score: score(r.stargazers_count, maxStars),
      source: SOURCE,
      updated_at: now,
    };
    keep.add(link);
    const hit = byLink.get(link);
    const res = hit
      ? await fetch(`${api}?id=eq.${hit.id}`, { method: 'PATCH', headers: h, body: JSON.stringify(row) })
      : await fetch(api, { method: 'POST', headers: { ...h, Prefer: 'return=minimal' }, body: JSON.stringify(row) });
    if (!res.ok) throw new Error(`Supabase write ${r.full_name}: ${res.status} ${await res.text()}`);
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
  return `Top ${repos.length} AI agent repos: ${added} added, ${updated} updated, ${dropped} no longer in the top ${LIMIT}.`;
}
