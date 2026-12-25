import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// Stub import.meta.env before importing the module under test.
// vitest doesn't set VITE_* env vars, so API_URL falls back to the
// production default.  Override it to a sentinel so the tests can assert
// they never hit a real server.
const TEST_API = 'https://test-d1-api.example.com'

// We dynamically import the module after patching `fetch` / env, so we
// need to reset the module registry between tests.
let fetchTools: typeof import('../../lib/supabase').fetchTools
let fetchCategories: typeof import('../../lib/supabase').fetchCategories

// ── fixtures ───────────────────────────────────────────────────────────
const toolFixture = {
  id: 1,
  name: 'ToolOne',
  description: 'A test tool',
  link: 'https://example.com',
  category: 'Agents',
  featured: false,
  popularity_score: 42,
  tags: ['ai'],
}

const categoryFixture = {
  id: 10,
  name: 'Agents',
  slug: 'agents',
  description: 'Agent frameworks',
  icon: '🤖',
  tools_count: 5,
}

// ── helpers ────────────────────────────────────────────────────────────
function okJson(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

function errorResponse(status: number): Response {
  return new Response('error', { status })
}

// ── tests ──────────────────────────────────────────────────────────────
describe('D1 API client – fetchTools / fetchCategories', () => {
  const originalFetch = globalThis.fetch

  beforeEach(async () => {
    // Reset module cache so each test gets a fresh import with its own
    // `fetch` spy already in place.
    vi.resetModules()

    // Set env variable before the module reads it.
    vi.stubEnv('VITE_API_URL', TEST_API)
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
    vi.unstubAllEnvs()
  })

  async function loadModule() {
    const mod = await import('../../lib/supabase')
    fetchTools = mod.fetchTools
    fetchCategories = mod.fetchCategories
  }

  // ── fetchTools ─────────────────────────────────────────────────────

  it('fetches tools from /api/tools and returns parsed JSON', async () => {
    const spy = vi.fn().mockResolvedValue(okJson([toolFixture]))
    globalThis.fetch = spy
    await loadModule()

    const tools = await fetchTools()

    expect(spy).toHaveBeenCalledOnce()
    const url: string = spy.mock.calls[0][0]
    expect(url).toBe(`${TEST_API}/api/tools`)
    expect(tools).toEqual([toolFixture])
  })

  it('returns an empty array when the API responds with []', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(okJson([]))
    await loadModule()

    const tools = await fetchTools()
    expect(tools).toEqual([])
  })

  it('throws on a non-OK response (e.g. 500)', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(errorResponse(500))
    await loadModule()

    await expect(fetchTools()).rejects.toThrow('Loading tools failed: 500')
  })

  it('throws on a 404 response', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(errorResponse(404))
    await loadModule()

    await expect(fetchTools()).rejects.toThrow('Loading tools failed: 404')
  })

  it('propagates a network error', async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    await loadModule()

    await expect(fetchTools()).rejects.toThrow('Failed to fetch')
  })

  it('handles multiple tools with varied shapes', async () => {
    const tools = [
      toolFixture,
      { ...toolFixture, id: 2, name: 'ToolTwo', tags: undefined },
    ]
    globalThis.fetch = vi.fn().mockResolvedValue(okJson(tools))
    await loadModule()

    const result = await fetchTools()
    expect(result).toHaveLength(2)
    expect(result[0].name).toBe('ToolOne')
    expect(result[1].name).toBe('ToolTwo')
  })

  // ── fetchCategories ────────────────────────────────────────────────

  it('fetches categories from /api/categories and returns parsed JSON', async () => {
    const spy = vi.fn().mockResolvedValue(okJson([categoryFixture]))
    globalThis.fetch = spy
    await loadModule()

    const categories = await fetchCategories()

    expect(spy).toHaveBeenCalledOnce()
    const url: string = spy.mock.calls[0][0]
    expect(url).toBe(`${TEST_API}/api/categories`)
    expect(categories).toEqual([categoryFixture])
  })

  it('returns an empty array when categories is []', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(okJson([]))
    await loadModule()

    const categories = await fetchCategories()
    expect(categories).toEqual([])
  })

  it('throws on a non-OK categories response (e.g. 503)', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(errorResponse(503))
    await loadModule()

    await expect(fetchCategories()).rejects.toThrow('Loading categories failed: 503')
  })

  it('propagates a network error on categories', async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(new TypeError('Network down'))
    await loadModule()

    await expect(fetchCategories()).rejects.toThrow('Network down')
  })
})
