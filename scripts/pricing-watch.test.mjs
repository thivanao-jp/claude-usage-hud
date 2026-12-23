import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { diffCatalog, parseModelName, parsePerToken, parsePricingPage, serializeCatalog } from './pricing-watch.mjs'

const HEADER = [
  '## Model pricing',
  '',
  '| Model | Base input tokens | 5m cache writes | 1h cache writes | Cache hits and refreshes | Output tokens |',
  '| :-- | :-- | :-- | :-- | :-- | :-- |',
]
const page = rows => [...HEADER, ...rows, '', '## Cloud platform pricing', '| Claude Opus 9 | $1 / MTok | $1 / MTok | $1 / MTok | $1 / MTok | $1 / MTok |'].join('\n')
const BASE_ROWS = [
  '| Claude Fable 5.2 | $8 / MTok | $10 / MTok | $16 / MTok | $0.20 / MTok<sup>1</sup> | $40 / MTok |',
  '| Claude Mythos 5.2 ([limited availability](https://example.com/a)) | $8 / MTok | $10 / MTok | $16 / MTok | $0.20 / MTok | $40 / MTok |',
  '| Claude Opus 4.1 ([retired, except on Claude Models on Google Cloud (Google managed) and Bedrock](https://example.com/b)) | $15 / MTok | $18.75 / MTok | $30 / MTok | $1.50 / MTok | $75 / MTok |',
  '| Claude Haiku 5.5 (for prompts up to 100,000 tokens) | $0.10 / MTok | $0.125 / MTok | $0.20 / MTok | $0.01 / MTok | $0.50 / MTok |',
  '| Claude Haiku 5.5 (for prompts over 100,000 tokens) | $0.50 / MTok | $0.625 / MTok | $1 / MTok | $0.05 / MTok | $2.50 / MTok |',
]

// 固定の開始状態。配信表にテスト対象の新モデルが入った後も追加を再現する。
function fixtureCatalog() {
  const empty = { _meta: { updatedAt: '2026-11-10' }, models: {}, familyFallbacks: {} }
  return diffCatalog(empty, parsePricingPage(page(BASE_ROWS)), empty._meta.updatedAt).next
}

describe('pricing-watch', () => {
  it('parses names, notes with nested parentheses, and price tiers', () => {
    expect(parseModelName('Claude Opus 4.1 ([retired, except (x) y](https://e.com))').id).toBe('claude-opus-4-1')
    expect(parseModelName('Claude Opus 30').id).toBe('claude-opus-30')
    expect(parseModelName('Claude Haiku 3.5').id).toBe('claude-3-5-haiku')
    expect(parseModelName('Claude Haiku 5.5 (for prompts over 100,000 tokens)').tier).toEqual({ kind: 'over', tokens: 100000 })
    expect(parsePerToken(' $0.20 / MTok<sup>1</sup> ')).toBe(2e-7)
  })

  it('reads only the model pricing table and folds the long-context row into its model', () => {
    const models = parsePricingPage(page(BASE_ROWS))
    expect(Object.keys(models).sort()).toEqual(['claude-fable-5-2', 'claude-haiku-5-5', 'claude-mythos-5-2', 'claude-opus-4-1'])
    expect(models['claude-haiku-5-5'].price.cr).toBe(1e-8)
    expect(models['claude-haiku-5-5'].longContext).toEqual({ overPromptTokens: 100000, in: 5e-7, out: 2.5e-6, cw5m: 6.25e-7, cw1h: 1e-6, cr: 5e-8 })
  })

  it('fails loudly when the table layout changes instead of reading wrong columns', () => {
    const swapped = page(BASE_ROWS).replace('| Model | Base input tokens | 5m cache writes', '| Model | Output tokens | 5m cache writes')
    expect(() => parsePricingPage(swapped)).toThrow(/unexpected table header/)
    expect(() => parsePricingPage('# nothing here')).toThrow(/Model pricing/)
  })

  it.each([
    ['$0 / MTok', 'zero'],
    ['$2 / MTok or $3 / MTok', 'multiple prices'],
    ['$2 / MTok-hour', 'different units'],
    ['-$2 / MTok', 'negative'],
  ])('rejects %s (%s)', (cell) => {
    expect(() => parsePerToken(cell)).toThrow(/price cell/)
  })

  it('rejects unsupported rows even when enough other models are readable', () => {
    const extra = BASE_ROWS[0].replace('Fable 5.2', 'Sonnet 6')
    for (const row of [
      extra.replace('Claude Sonnet', 'New Sonnet'),
      extra.slice(1),
      extra.replace('Sonnet 6', 'Sonnet 6 (for prompts between 100 and 200 tokens)'),
      extra + ' $1 / MTok |',
      BASE_ROWS[0],
      BASE_ROWS[4],
    ]) {
      expect(() => parsePricingPage(page([...BASE_ROWS, row]))).toThrow()
    }
    expect(() => parsePricingPage(page(BASE_ROWS).replace('over 100,000', 'over 200,000'))).toThrow(/tiers/)
    expect(() => parsePricingPage(page([...BASE_ROWS.slice(0, 4), extra]))).toThrow(/tiers/)
  })

  it('advances both 5.5 families, preserves discounted reads and stays stable on rerun', () => {
    const rows = [
      '| Claude Opus 5.5 | $4 / MTok | $5 / MTok | $8 / MTok | $0.20 / MTok<sup>2</sup> | $20 / MTok |',
      '| Claude Sonnet 5.5 | $2 / MTok | $2.50 / MTok | $4 / MTok | $0.10 / MTok<sup>2</sup> | $10 / MTok |',
    ]
    const before = diffCatalog(fixtureCatalog(), parsePricingPage(page([...BASE_ROWS, ...rows])), '2026-11-10').next
    const update = parsePricingPage(page([...BASE_ROWS, ...rows.map(r => r.replace('5.5', '5.6')), ...rows]))
    const { next, added, changed } = diffCatalog(before, update, '2026-12-22')
    expect(added.map(a => a.id)).toEqual(['claude-opus-5-6', 'claude-sonnet-5-6'])
    expect(changed).toEqual([])
    expect(next.familyFallbacks).toMatchObject({ opus: 'claude-opus-5-6', sonnet: 'claude-sonnet-5-6' })
    expect(next.models['claude-opus-5-6']).toEqual({ in: 4e-6, out: 20e-6, cw5m: 5e-6, cw1h: 8e-6, cr: 2e-7 })
    expect(next.models['claude-sonnet-5-6']).toEqual({ in: 2e-6, out: 10e-6, cw5m: 2.5e-6, cw1h: 4e-6, cr: 1e-7 })

    const saved = serializeCatalog(next)
    const again = diffCatalog(JSON.parse(saved), update, '2026-12-23')
    expect(again.hasChanges).toBe(false)
    expect(serializeCatalog(again.next)).toBe(saved)
  })

  it('orders new versions numerically and never rolls back on an older page', () => {
    const rows = ['5.10', '5.9'].map(v => BASE_ROWS[0].replace('5.2', v))
    const { next } = diffCatalog(fixtureCatalog(), parsePricingPage(page([...rows, ...BASE_ROWS])), '2099-01-01')
    expect(next.familyFallbacks.fable).toBe('claude-fable-5-10')
    expect(diffCatalog(next, parsePricingPage(page(BASE_ROWS)), '2099-01-02').hasChanges).toBe(false)
  })

  it('reports no changes against the shipped catalog for a page with the same prices', () => {
    const catalog = JSON.parse(readFileSync(new URL('../src/main/modelPricing.json', import.meta.url), 'utf8'))
    const result = diffCatalog(catalog, parsePricingPage(page(BASE_ROWS)), '2099-01-01')
    expect(result.hasChanges).toBe(false)
  })

  it('adds a new model, records a price change, and moves the family fallback forward', () => {
    const catalog = fixtureCatalog()
    const rows = [
      '| Claude Fable 5.3 | $6 / MTok | $7.50 / MTok | $12 / MTok | $0.15 / MTok | $30 / MTok |',
      ...BASE_ROWS.map(r => r.startsWith('| Claude Fable 5.2') ? r.replace('$40 / MTok |', '$36 / MTok |') : r),
    ]
    const result = diffCatalog(catalog, parsePricingPage(page(rows)), '2099-01-01')
    expect(result.added.map(a => a.id)).toEqual(['claude-fable-5-3'])
    expect(result.changed).toEqual([{ id: 'claude-fable-5-2', diffs: ['out: $40 → $36'] }])
    expect(result.next.familyFallbacks.fable).toBe('claude-fable-5-3')
    expect(result.next._meta.updatedAt).toBe('2099-01-01')
    // 新モデルは同系列の旧モデルの直前に並ぶ
    const keys = Object.keys(result.next.models)
    expect(keys.indexOf('claude-fable-5-3')).toBe(keys.indexOf('claude-fable-5-2') - 1)
    // 既存の書き方を保ったまま書き出せる
    expect(serializeCatalog(result.next)).toContain('"cr": 1.5e-07')
  })
})
