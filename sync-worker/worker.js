// ../aiverse/api/src/topAgents.ts
var TOPICS = ["ai-agents", "ai-agent", "agents", "llm-agent", "agentic-ai"];
var LIMIT = 100;
var SOURCE = "github_top_ai_agents";
var CATEGORY = "AI Agents";
var MIN_FORK_RATIO = 0.03;
var MAX_DAYS_SINCE_PUSH = 90;
var BLOCKLIST = /* @__PURE__ */ new Set([]);
async function searchTopic(topic, env) {
  const q = encodeURIComponent(`topic:${topic} archived:false fork:false`);
  const res = await fetch(
    `https://api.github.com/search/repositories?q=${q}&sort=stars&order=desc&per_page=100`,
    {
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": "aiverse-top-ai-agents-sync",
        ...env.GITHUB_TOKEN ? { Authorization: `Bearer ${env.GITHUB_TOKEN}` } : {}
      }
    }
  );
  if (!res.ok)
    throw new Error(`GitHub search ${topic}: ${res.status} ${await res.text()}`);
  const body = await res.json();
  return body.items || [];
}
function score(stars, maxStars) {
  const s = Math.log10(Math.max(stars, 1)) / Math.log10(Math.max(maxStars, 10));
  return Math.round((5 + 5 * s) * 10) / 10;
}
async function topAgentRepos(env) {
  const byName = /* @__PURE__ */ new Map();
  for (const t of TOPICS)
    for (const r of await searchTopic(t, env))
      byName.set(r.full_name, r);
  const cutoff = Date.now() - MAX_DAYS_SINCE_PUSH * 864e5;
  return [...byName.values()].filter((r) => !r.fork && !r.archived).filter((r) => (r.description || "").trim().length > 0).filter((r) => r.forks_count / Math.max(1, r.stargazers_count) >= MIN_FORK_RATIO).filter((r) => new Date(r.pushed_at).getTime() >= cutoff).filter((r) => !BLOCKLIST.has(r.full_name.toLowerCase())).sort((a, b) => b.stargazers_count - a.stargazers_count).slice(0, LIMIT);
}
async function syncTopAgents(env) {
  if (!env.SUPABASE_SERVICE_ROLE_KEY) {
    return "Skipped: SUPABASE_SERVICE_ROLE_KEY is not set on the Worker.";
  }
  const repos = await topAgentRepos(env);
  const maxStars = repos[0]?.stargazers_count || 1;
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  const h = { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" };
  const api = `${env.SUPABASE_URL.replace(/\/$/, "")}/rest/v1/tools`;
  const existingRes = await fetch(`${api}?select=id,link&source=eq.${SOURCE}`, { headers: h });
  if (!existingRes.ok)
    throw new Error(`Supabase read: ${existingRes.status} ${await existingRes.text()}`);
  const existing = await existingRes.json();
  const byLink = new Map(existing.map((r) => [r.link, r]));
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const keep = /* @__PURE__ */ new Set();
  let added = 0, updated = 0, dropped = 0;
  for (const r of repos) {
    const link = r.homepage && /^https?:\/\//.test(r.homepage) ? r.homepage : r.html_url;
    const row = {
      name: r.name,
      description: `${(r.description || "").trim()} (${r.stargazers_count.toLocaleString("en-US")} GitHub stars)`,
      link,
      category: CATEGORY,
      logo_url: r.owner?.avatar_url || null,
      screenshot_url: `https://opengraph.githubassets.com/1/${r.full_name}`,
      featured: true,
      popularity_score: score(r.stargazers_count, maxStars),
      source: SOURCE,
      updated_at: now
    };
    keep.add(link);
    const hit = byLink.get(link);
    const res = hit ? await fetch(`${api}?id=eq.${hit.id}`, { method: "PATCH", headers: h, body: JSON.stringify(row) }) : await fetch(api, { method: "POST", headers: { ...h, Prefer: "return=minimal" }, body: JSON.stringify(row) });
    if (!res.ok)
      throw new Error(`Supabase write ${r.full_name}: ${res.status} ${await res.text()}`);
    hit ? updated++ : added++;
  }
  for (const r of existing) {
    if (keep.has(r.link))
      continue;
    const res = await fetch(`${api}?id=eq.${r.id}`, {
      method: "PATCH",
      headers: h,
      body: JSON.stringify({ featured: false, updated_at: now })
    });
    if (!res.ok)
      throw new Error(`Supabase unfeature ${r.link}: ${res.status} ${await res.text()}`);
    dropped++;
  }
  return `Top ${repos.length} AI agent repos: ${added} added, ${updated} updated, ${dropped} no longer in the top ${LIMIT}.`;
}

// entry.ts
var entry_default = {
  async scheduled(_e, env, ctx) {
    ctx.waitUntil(syncTopAgents(env).then((m) => console.log(m)).catch((e) => console.error("Sync failed:", e)));
  },
  async fetch() {
    return new Response("AIverse weekly sync of the top 100 AI agent repos. Runs on the 1st of each month, 9:17 UTC.");
  }
};
export {
  entry_default as default
};
