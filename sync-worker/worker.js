// aiverse-top-agents-sync: the AIverse data API on Cloudflare D1.
//  - GET /api/tools[?category=Name]  all tools, most popular first
//  - GET /api/categories             all categories
//  - GET /migrate                    one-time copy of the old Supabase data into D1
//                                    (only adds rows that aren't there yet)
//  - Monthly cron (1st, 9:17 UTC): refresh the top 100 AI agent repos from GitHub
//    (read-only) into the tools table.
// Needs a D1 binding named DB.

const EXPORT_URL =
  'https://raw.githubusercontent.com/techfundoffice/aiverse/main/data/supabase-export.json';
const TOPICS = ['ai-agents', 'ai-agent', 'agents', 'llm-agent', 'agentic-ai'];
const LIMIT = 100;
const SOURCE = 'github_top_ai_agents';
const CATEGORY = 'AI Agents';
const MIN_FORK_RATIO = 0.03; // star-padded repos get stars but few forks
const MAX_DAYS_SINCE_PUSH = 90;
const BLOCKLIST = new Set([]); // owner/name, lower case
const COLS = ['name', 'description', 'link', 'category', 'logo_url', 'screenshot_url', 'featured', 'popularity_score', 'source', 'tags', 'created_at', 'updated_at'];

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS tools (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, description TEXT, link TEXT, category TEXT, logo_url TEXT, screenshot_url TEXT, featured INTEGER DEFAULT 0, popularity_score REAL DEFAULT 0, source TEXT, tags TEXT, created_at TEXT, updated_at TEXT)`,
  `CREATE INDEX IF NOT EXISTS tools_source ON tools(source)`,
  `CREATE INDEX IF NOT EXISTS tools_link ON tools(link)`,
  `CREATE TABLE IF NOT EXISTS categories (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, slug TEXT UNIQUE, description TEXT, icon TEXT, tools_count INTEGER DEFAULT 0, created_at TEXT)`,
];

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};
const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

async function ensureSchema(db) {
  await db.batch(SCHEMA.map((s) => db.prepare(s)));
}

const toRow = (r) => ({ ...r, featured: !!r.featured, tags: r.tags ? JSON.parse(r.tags) : null });

async function migrate(db) {
  await ensureSchema(db);
  const res = await fetch(EXPORT_URL);
  if (!res.ok) throw new Error(`Export download: ${res.status}`);
  const { tools, categories } = await res.json();
  const tStmt = db.prepare(
    `INSERT OR IGNORE INTO tools (id, ${COLS.join(', ')}) VALUES (?${', ?'.repeat(COLS.length)})`,
  );
  const cStmt = db.prepare(
    `INSERT OR IGNORE INTO categories (id, name, slug, description, icon, tools_count, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  let added = 0;
  for (let i = 0; i < tools.length; i += 100) {
    const out = await db.batch(
      tools.slice(i, i + 100).map((t) =>
        tStmt.bind(t.id, ...COLS.map((c) =>
          c === 'featured' ? (t.featured ? 1 : 0) : c === 'tags' ? (t.tags ? JSON.stringify(t.tags) : null) : t[c] ?? null)),
      ),
    );
    added += out.reduce((n, r) => n + (r.meta?.changes || 0), 0);
  }
  const cOut = await db.batch(
    categories.map((c) => cStmt.bind(c.id, c.name, c.slug, c.description ?? null, c.icon ?? null, c.tools_count ?? 0, c.created_at ?? null)),
  );
  const cAdded = cOut.reduce((n, r) => n + (r.meta?.changes || 0), 0);
  const counts = await db.batch([
    db.prepare('SELECT COUNT(*) n FROM tools'),
    db.prepare('SELECT COUNT(*) n FROM categories'),
  ]);
  return {
    tools_added: added,
    categories_added: cAdded,
    tools_total: counts[0].results[0].n,
    categories_total: counts[1].results[0].n,
  };
}

async function searchTopic(topic, env) {
  const q = encodeURIComponent(`topic:${topic} archived:false fork:false`);
  const res = await fetch(`https://api.github.com/search/repositories?q=${q}&sort=stars&order=desc&per_page=100`, {
    headers: {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'aiverse-top-ai-agents-sync',
      ...(env.GITHUB_TOKEN ? { Authorization: `Bearer ${env.GITHUB_TOKEN}` } : {}),
    },
  });
  if (!res.ok) throw new Error(`GitHub search ${topic}: ${res.status} ${await res.text()}`);
  return (await res.json()).items || [];
}

function score(stars, maxStars) {
  const s = Math.log10(Math.max(stars, 1)) / Math.log10(Math.max(maxStars, 10));
  return Math.round((5 + 5 * s) * 10) / 10;
}

async function topAgentRepos(env) {
  const byName = new Map();
  for (const t of TOPICS) for (const r of await searchTopic(t, env)) byName.set(r.full_name, r);
  const cutoff = Date.now() - MAX_DAYS_SINCE_PUSH * 864e5;
  return [...byName.values()]
    .filter((r) => !r.fork && !r.archived && (r.description || '').trim())
    .filter((r) => r.forks_count / Math.max(1, r.stargazers_count) >= MIN_FORK_RATIO)
    .filter((r) => new Date(r.pushed_at).getTime() >= cutoff && !BLOCKLIST.has(r.full_name.toLowerCase()))
    .sort((a, b) => b.stargazers_count - a.stargazers_count)
    .slice(0, LIMIT);
}

async function syncTopAgents(env) {
  const db = env.DB;
  await ensureSchema(db);
  const repos = await topAgentRepos(env);
  const maxStars = repos[0]?.stargazers_count || 1;
  const now = new Date().toISOString();
  const { results: existing } = await db.prepare('SELECT id, link FROM tools WHERE source = ?').bind(SOURCE).all();
  const byLink = new Map(existing.map((r) => [r.link, r.id]));
  const keep = new Set();
  const stmts = [
    db.prepare(`INSERT OR IGNORE INTO categories (name, slug, description, created_at) VALUES (?, 'ai-agents', 'Top 100 AI agent projects on GitHub, refreshed monthly', ?)`).bind(CATEGORY, now),
  ];
  let added = 0, updated = 0;
  for (const r of repos) {
    const link = r.homepage && /^https?:\/\//.test(r.homepage) ? r.homepage : r.html_url;
    const v = [
      r.name,
      `${r.description.trim()} (${r.stargazers_count.toLocaleString('en-US')} GitHub stars)`,
      link, CATEGORY, r.owner?.avatar_url || null, `https://opengraph.githubassets.com/1/${r.full_name}`,
      1, score(r.stargazers_count, maxStars), SOURCE, null, now, now,
    ];
    keep.add(link);
    const id = byLink.get(link);
    if (id) {
      stmts.push(db.prepare(`UPDATE tools SET name=?, description=?, link=?, category=?, logo_url=?, screenshot_url=?, featured=?, popularity_score=?, source=?, tags=?, updated_at=? WHERE id=?`).bind(...v.slice(0, 10), now, id));
      updated++;
    } else {
      stmts.push(db.prepare(`INSERT INTO tools (${COLS.join(', ')}) VALUES (?${', ?'.repeat(COLS.length - 1)})`).bind(...v));
      added++;
    }
  }
  // Repos that fell out of the top 100 stay listed, just no longer featured.
  const dropped = existing.filter((r) => !keep.has(r.link));
  for (const r of dropped) stmts.push(db.prepare('UPDATE tools SET featured=0, updated_at=? WHERE id=?').bind(now, r.id));
  stmts.push(db.prepare(`UPDATE categories SET tools_count=(SELECT COUNT(*) FROM tools WHERE category=?) WHERE name=?`).bind(CATEGORY, CATEGORY));
  await db.batch(stmts);
  return `Top ${repos.length} AI agent repos: ${added} added, ${updated} updated, ${dropped.length} no longer in the top ${LIMIT}.`;
}

export default {
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(syncTopAgents(env).then((m) => console.log(m)).catch((e) => console.error('Sync failed:', e)));
  },

  async fetch(request, env) {
    if (request.method === 'OPTIONS') return new Response(null, { headers: cors });
    const url = new URL(request.url);
    try {
      if (url.pathname === '/api/tools') {
        await ensureSchema(env.DB);
        const cat = url.searchParams.get('category');
        const stmt = cat
          ? env.DB.prepare('SELECT * FROM tools WHERE category = ? ORDER BY popularity_score DESC, id').bind(cat)
          : env.DB.prepare('SELECT * FROM tools ORDER BY popularity_score DESC, id');
        return json((await stmt.all()).results.map(toRow));
      }
      if (url.pathname === '/api/categories') {
        await ensureSchema(env.DB);
        return json((await env.DB.prepare('SELECT * FROM categories ORDER BY name').all()).results);
      }
      if (url.pathname === '/migrate') return json(await migrate(env.DB));
      return json({ status: 'ok', message: 'AIverse API on Cloudflare D1. Top 100 AI agent repos sync on the 1st of each month, 9:17 UTC.' });
    } catch (e) {
      console.error(e);
      return json({ error: e instanceof Error ? e.message : String(e) }, 500);
    }
  },
};
