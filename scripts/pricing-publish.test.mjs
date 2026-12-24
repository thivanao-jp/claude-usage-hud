import { describe, expect, it } from 'vitest'
import { preparePricing, publishPricing } from './pricing-publish.mjs'

const PATH = 'src/main/modelPricing.json'
const REPO = 'thivanao-jp/claude-usage-hud'
const base = 'a'.repeat(40)
const head = 'b'.repeat(40)
const merged = 'c'.repeat(40)
const today = '2026-12-24'
const files = [{ filename: PATH, status: 'modified' }]

const rows = [
  '| Claude Fable 5.2 | $8 / MTok | $10 / MTok | $16 / MTok | $0.2 / MTok<sup>1</sup> | $40 / MTok |',
  '| Claude Opus 5.5 | $4 / MTok | $5 / MTok | $8 / MTok | $0.2 / MTok<sup>2</sup> | $20 / MTok |',
  '| Claude Sonnet 5.5 | $2 / MTok | $2.5 / MTok | $4 / MTok | $0.1 / MTok<sup>2</sup> | $10 / MTok |',
  '| Claude Haiku 5.5 (for prompts up to 100,000 tokens) | $0.1 / MTok | $0.125 / MTok | $0.2 / MTok | $0.01 / MTok | $0.5 / MTok |',
  '| Claude Haiku 5.5 (for prompts over 100,000 tokens) | $0.5 / MTok | $0.625 / MTok | $1 / MTok | $0.05 / MTok | $2.5 / MTok |',
]
const page = [
  '## Model pricing',
  '| Model | Base input tokens | 5m cache writes | 1h cache writes | Cache hits and refreshes | Output tokens |',
  '| --- | --- | --- | --- | --- | --- |',
  ...rows,
  '*<sup>1 Cache hits and refreshes on Claude Fable 5.2 are priced at 0.025x the base input price.</sup>*',
  '*<sup>2 Cache hits and refreshes on Claude Opus 5.5 and Claude Sonnet 5.5 are priced at 0.05x the base input price.</sup>*',
  '*<sup>All other models use the standard 0.1x multiplier.</sup>*',
].join('\n')
const previous = JSON.stringify({
  _meta: { updatedAt: '2026-12-23', note: 'Fable 5.2 はキャッシュ読み込みが標準倍率(0.1x)ではなく0.025x、Opus 5.5 / Sonnet 5.5 は0.05xの専用倍率。' },
  familyFallbacks: { opus: 'claude-opus-5-5', sonnet: 'claude-sonnet-5-5', fable: 'claude-fable-5-2', haiku: 'claude-haiku-5-5' },
  models: {
    'claude-opus-5-5': { in: 4e-6, out: 20e-6, cw5m: 5e-6, cw1h: 8e-6, cr: 2e-7 },
    'claude-sonnet-5-5': { in: 2e-6, out: 10e-6, cw5m: 2.5e-6, cw1h: 4e-6, cr: 1e-7 },
    'claude-fable-5-2': { in: 8e-6, out: 40e-6, cw5m: 10e-6, cw1h: 16e-6, cr: 2e-7 },
    'claude-haiku-5-5': {
      in: 1e-7, out: 5e-7, cw5m: 1.25e-7, cw1h: 2e-7, cr: 1e-8,
      longContext: { overPromptTokens: 100000, in: 5e-7, out: 2.5e-6, cw5m: 6.25e-7, cw1h: 1e-6, cr: 5e-8 },
    },
  },
})
const newPage = page.replace(rows[1], [rows[1], rows[1].replace('5.5', '5.6')].join('\n'))
  .replace('on Claude Opus 5.5 and', 'on Claude Opus 5.6, Claude Opus 5.5, and')
  .replace('$10 / MTok |\n', '$9 / MTok |\n')
const candidate = preparePricing(previous, newPage, today)

describe('validate automatic pricing updates', () => {
  it('keeps the catalog byte-identical on no change and after successful updates', () => {
    expect(preparePricing(previous, page, today)).toBeNull()
    const next = JSON.parse(candidate)
    expect(next.models['claude-opus-5-6']).toEqual({ in: 4e-6, out: 20e-6, cw5m: 5e-6, cw1h: 8e-6, cr: 2e-7 })
    expect(next.models['claude-sonnet-5-5'].out).toBe(9e-6)
    expect(next.familyFallbacks.opus).toBe('claude-opus-5-6')
    expect(next._meta.note).toContain('Opus 5.6 / Opus 5.5 / Sonnet 5.5 は0.05x')
    expect(preparePricing(candidate, newPage, '2026-12-25')).toBeNull()
  })

  it.each([
    ['missing active model', newPage.replace(rows[1], ''), /missing existing model|unknown model|cache footnote/],
    ['duplicate', newPage.replace(rows[0], rows[0] + '\n' + rows[0]), /duplicate/],
    ['partial tier', newPage.replace(rows[4], ''), /too few|tiers/],
    ['outlier price', newPage.replace('$9 / MTok', '$999 / MTok'), /unusual pricing/],
    ['otherwise plausible price shock', newPage.replace('$9 / MTok', '$30 / MTok'), /exceeds 2x/],
    ['unknown cache scheme', newPage.replace('0.05x', '0.005x'), /unsupported/],
    ['incorrect discount', newPage.replace('$0.1 / MTok<sup>2', '$0.2 / MTok<sup>2'), /unusual pricing/],
    ['unknown pricing condition', newPage + '\nNew rates apply only to special tenants.', /unreviewed/],
    ['unknown linked pricing condition', newPage.replace('Claude Opus 5.6 |', 'Claude Opus 5.6 ([special tenants](https://example.com)) |'), /unknown pricing qualification/],
    ['missing price', newPage.replace('$9 / MTok', ''), /price cell/],
  ])('rejects %s', (_, source, expected) => {
    expect(() => preparePricing(previous, source, today)).toThrow(expected)
  })
})

function fakeGitHub({
  extraFile = false, tampered = false, pending = false, blockedCreate = false, blockedMerge = false,
  raceBeforeMerge = false, changedHead = false, reuse = null, signed = true,
} = {}) {
  let branch
  let ref = reuse ? head : undefined
  let main = base
  let committed = reuse
  let pull = false
  const writes = []
  const pr = () => ({
    number: 51, state: 'open', mergeable: true,
    html_url: `https://github.com/${REPO}/pull/51`,
    base: { ref: 'main', sha: base, repo: { full_name: REPO } },
    head: { ref: branch, sha: head, repo: { full_name: REPO } },
  })
  const encode = value => Buffer.from(value).toString('base64')
  async function api(path, method = 'GET', body) {
    if (method !== 'GET') writes.push(path)
    if (path === '/git/ref/heads/main') return { object: { sha: main } }
    if (path.startsWith('/git/ref/heads/bot/')) {
      branch ??= path.slice('/git/ref/heads/'.length)
      if (!ref) throw Object.assign(new Error('Not Found'), { status: 404 })
      return { object: { sha: ref } }
    }
    if (path === '/git/refs') {
      expect(body).toEqual({ ref: `refs/heads/${branch}`, sha: base })
      ref = base
      return { object: { sha: ref } }
    }
    if (path === '/graphql') {
      expect(body.variables.input.expectedHeadOid).toBe(base)
      expect(body.variables.input.fileChanges.additions).toEqual([{ path: PATH, contents: encode(candidate) }])
      committed = Buffer.from(body.variables.input.fileChanges.additions[0].contents, 'base64').toString('utf8')
      ref = head
      return { data: { createCommitOnBranch: { commit: { oid: head } } } }
    }
    if (path === `/compare/${base}...${head}`) return { ahead_by: 1, behind_by: 0, files: extraFile ? [...files, { filename: 'package.json' }] : files }
    if (path === `/commits/${head}`) return { parents: [{ sha: base }], author: { login: 'github-actions[bot]' }, commit: { tree: { sha: 'tree' }, verification: { verified: signed } } }
    if (path === '/git/trees/tree?recursive=1') return { truncated: false, tree: [{ path: PATH, type: 'blob', mode: '100644' }] }
    if (path === `/contents/${PATH}?ref=${head}`) return { content: encode(tampered ? committed.replace('2e-07', '3e-07') : committed) }
    if (path === `/contents/${PATH}?ref=${merged}`) return { content: encode(committed ?? candidate) }
    if (path.startsWith('/pulls?')) return pull ? [pr()] : []
    if (path === '/pulls') {
      expect(body).toMatchObject({ head: branch, base: 'main' })
      if (blockedCreate) throw new Error('GitHub Actions is not permitted to create or approve pull requests')
      pull = true
      return pr()
    }
    if (path === `/commits/${head}/status`) return { total_count: 0 }
    if (path.startsWith(`/commits/${head}/check-runs`)) {
      return pending ? { total_count: 1, check_runs: [{ status: 'in_progress' }] } : { total_count: 0, check_runs: [] }
    }
    if (path.startsWith('/pulls/51/files')) return files
    if (path === '/pulls/51') {
      if (raceBeforeMerge) main = merged
      if (changedHead) ref = merged
      return pr()
    }
    if (path === '/pulls/51/merge') {
      expect(body).toEqual({ sha: head, merge_method: 'merge' })
      if (blockedMerge) throw new Error('Required check has not succeeded')
      main = merged
      return { merged: true, sha: merged }
    }
    throw new Error(`unexpected API call: ${method} ${path}`)
  }
  return { api, writes }
}

describe('publish the fixed, tested pricing instead of trusting branch contents', () => {
  it('writes exactly one catalog, opens and normally merges a PR, and keeps a rerun read-only', async () => {
    const { api, writes } = fakeGitHub()
    const input = { base, previous, candidate }
    await expect(publishPricing(api, input)).resolves.toMatch(/\/pull\/51$/)
    await expect(publishPricing(api, input)).resolves.toMatch(/already on main/)
    expect(writes).toEqual(['/git/refs', '/graphql', '/pulls', '/pulls/51/merge'])
  })

  it('resumes a signed exact prior-day candidate without writing another commit', async () => {
    const reuse = preparePricing(previous, newPage, '2026-12-23')
    const { api, writes } = fakeGitHub({ reuse })
    await expect(publishPricing(api, { base, previous, candidate })).resolves.toMatch(/\/pull\/51$/)
    expect(writes).toEqual(['/pulls', '/pulls/51/merge'])
  })

  it.each([
    [{ extraFile: true }, /extra commits or files/],
    [{ tampered: true }, /bytes differ/],
    [{ reuse: candidate, signed: false }, /not signed/],
    [{ raceBeforeMerge: true }, /main changed/],
    [{ changedHead: true }, /proposal changed/],
    [{ pending: true }, /pending/],
    [{ blockedCreate: true }, /PR 作成権限.*compare/],
  ])('does not attempt to merge with %j', async (options, expected) => {
    const { api, writes } = fakeGitHub(options)
    await expect(publishPricing(api, { base, previous, candidate })).rejects.toThrow(expected)
    expect(writes).not.toContain('/pulls/51/merge')
  })

  it('surfaces GitHub rule rejection without an alternative write to main', async () => {
    const { api, writes } = fakeGitHub({ blockedMerge: true })
    await expect(publishPricing(api, { base, previous, candidate })).rejects.toThrow(/Required check/)
    expect(writes).toEqual(['/git/refs', '/graphql', '/pulls', '/pulls/51/merge'])
  })
})
