import { createHash } from 'node:crypto'
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { diffCatalog, fetchPricingPage, nextUpdatedAt, parseModelName, parsePricingPage, serializeCatalog } from './pricing-watch.mjs'

const REPOSITORY = 'thivanao-jp/claude-usage-hud'
const CATALOG = 'src/main/modelPricing.json'
const MAIN = 'main'
const FIELDS = ['in', 'out', 'cw5m', 'cw1h', 'cr']
const FAMILIES = ['opus', 'sonnet', 'haiku', 'fable', 'mythos']
// These six rows were already absent in the 2026-12-24 official table. The HUD
// still needs their historical prices. Any return to the table requires review.
const LEGACY_MODELS = new Set(['claude-3-opus', 'claude-3-7-sonnet', 'claude-3-5-sonnet',
  'claude-3-sonnet', 'claude-3-5-haiku', 'claude-3-haiku'])
const title = 'chore: Claude API の標準単価を更新'

function requireCondition(condition, message) {
  if (!condition) throw new Error(message)
}

const equal = (a, b) => Math.abs(a - b) < 1e-9
const encode = value => Buffer.from(value).toString('base64')
const decode = value => Buffer.from(value, 'base64').toString('utf8')
const hash = value => createHash('sha256').update(value).digest('hex')

// Reviewed prose in the model pricing section. New prose may qualify the table.
const REVIEWED_PRICING_PROSE = new Set([
  '0ee030b1a26c1cb5896f4e8431effe4334daa5f214d45733c65de486603f8073', // MTok
  '944e245c14349bea35f9270f07c7110bf7945b8c775c4626b90098e97d3c0a32', // 5m cache writes
  '85d09e6ffb0a7c4bcf51b2dd3e71ba8ee80d620896fb8dc780b114fee1db3983', // 1h cache writes
  '158ba69f57ed5e71d8e3756e3bd8c9c9b4752fd5aeb86ac44c5d0864db2548c5', // cache hits and refreshes
  '15665a502b76750d960733340dafbc667b500b7820321e3acba179211fc68c23', // limited access
  'b66a1e17d21ea1a63b4686e0d7d1a9157c754436abddd5aacc336a7a045cd4b4', // retired models
  'c154acbf5f866bf812625d7cd9c8deb23c04c745a74269e860288f1c3a8fcd93', // tokenizer
])

// Cross-check the table against the cache footnotes before using actual dollar values.
function verifyPricingTerms(section, page) {
  const lines = section.split('\n').map(line => line.trim())
  const notes = new Map()
  const discounted = new Map()
  for (const line of lines.filter(line => line && !line.startsWith('|') && !line.startsWith('*<sup>'))) {
    requireCondition(line === '## Model pricing' || line === 'The following table shows pricing for all Claude models:'
      || REVIEWED_PRICING_PROSE.has(hash(line)), 'unreviewed explanatory text in the model pricing section')
  }
  for (const line of lines.filter(line => line.startsWith('*<sup>'))) {
    if (line === '*<sup>All other models use the standard 0.1x multiplier.</sup>*') {
      requireCondition(!notes.has('standard'), 'duplicate standard cache multiplier')
      notes.set('standard', 0.1)
      continue
    }
    if (/^\*<sup>3 The \$2\/\$10 per million input\/output token pricing for Claude Sonnet 5, announced at launch as introductory pricing through August 31, 2026, is now the standard price\. The previously scheduled increase to \$3\/\$15 per million input\/output tokens on September 1, 2026 will not occur\.<\/sup>\*$/.test(line)) {
      requireCondition(!notes.has('3'), 'duplicate Sonnet 5 footnote')
      notes.set('3', 'claude-sonnet-5')
      continue
    }
    const footnote = line.match(/^\*<sup>(\d+) Cache hits and refreshes on (.+) are priced at (0\.025|0\.05)x the base input price\.<\/sup>\*$/)
    requireCondition(footnote && !notes.has(footnote[1]), 'unsupported or duplicate pricing footnote')
    const [, number, names, multiplier] = footnote
    notes.set(number, Number(multiplier))
    for (const name of names.replace(/,? and /g, ', ').split(', ')) {
      const { id } = parseModelName(name)
      requireCondition(Object.hasOwn(page, id) && !discounted.has(id), 'missing or duplicate model in cache footnotes')
      discounted.set(id, { number, name, multiplier: Number(multiplier) })
    }
  }
  requireCondition(notes.has('standard'), 'missing standard cache multiplier')
  const usedNotes = new Set(['standard'])
  for (const line of lines.filter(line => line.startsWith('|')).slice(2)) {
    const [, name, input, write5, write60, read, output] = line.split('|')
    const { id, tier, version } = parseModelName(name)
    requireCondition(/^[1-9]\d?(?:\.[1-9]\d?)?$/.test(version), `ambiguous model version for ${id}`)
    const labels = [...name.matchAll(/\(\[([^\]]+)\]\(([^)]+)\)\)/g)]
    requireCondition(labels.length === 0 || (labels.length === 1
      && /^(?:limited availability|retired, except on .+)$/.test(labels[0][1]) && /^https:\/\//.test(labels[0][2])),
      `unknown pricing qualification for ${id}`)
    const discount = discounted.get(id)
    const exact = cell => cell.trim().match(/<sup>(\d+)<\/sup>$/)?.[1]
    requireCondition(exact(read) === discount?.number, `unexpected cache footnote for ${id}`)
    const standardSonnet = notes.get('3') === id
    const expectedNote = standardSonnet ? '3' : undefined
    requireCondition(exact(input) === expectedNote && exact(output) === expectedNote && !exact(write5) && !exact(write60),
      `unsupported price footnote for ${id}`)
    if (discount) usedNotes.add(discount.number)
    if (standardSonnet) usedNotes.add('3')
    const rate = tier?.kind === 'over' ? page[id].longContext : page[id].price
    const dollars = Object.fromEntries(FIELDS.map(field => [field, rate[field] * 1_000_000]))
    requireCondition(Object.values(dollars).every(value => value >= 0.001 && value <= 500)
      && dollars.out >= dollars.in && dollars.out <= 20 * dollars.in
      && equal(dollars.cw5m, dollars.in * 1.25) && equal(dollars.cw1h, dollars.in * 2)
      && equal(dollars.cr, dollars.in * (discount?.multiplier ?? 0.1)), `unusual pricing for ${id}`)
  }
  requireCondition(usedNotes.size === notes.size, 'unused or unsupported pricing footnote')
  return discounted
}

export function preparePricing(base, markdown, today) {
  const catalog = JSON.parse(base)
  const headings = [...markdown.matchAll(/^## Model pricing\s*$/gm)]
  requireCondition(headings.length === 1, 'expected one Model pricing section')
  const section = markdown.slice(headings[0].index).split(/\n(?=## )/)[0]
  const page = parsePricingPage(section)
  const discounts = verifyPricingTerms(section, page)
  for (const id of Object.keys(catalog.models)) {
    requireCondition(LEGACY_MODELS.has(id) || Object.hasOwn(page, id), `official table is missing existing model ${id}`)
  }
  for (const [id, entry] of Object.entries(page)) {
    requireCondition(!LEGACY_MODELS.has(id), `historical model returned to the table: ${id}`)
    requireCondition(FAMILIES.includes(entry.family), `unknown model family for ${id}`)
    const previous = catalog.models[id]
    requireCondition(entry.longContext?.overPromptTokens === previous?.longContext?.overPromptTokens,
      `new or changed long-context tariff for ${id}`)
    if (!previous) continue
    for (const field of FIELDS) {
      for (const [oldRate, newRate] of [[previous, entry.price], [previous.longContext, entry.longContext]]) {
        requireCondition(!oldRate || (newRate[field] >= 0.5 * oldRate[field] && newRate[field] <= 2 * oldRate[field]),
          `price change exceeds 2x or drops below half for ${id} (${field})`)
      }
    }
  }
  const result = diffCatalog(catalog, page, today)
  if (!result.hasChanges) return null
  const note = result.next._meta.note
  const discountClause = /(?:[A-Za-z]+ \d+(?:\.\d+)?(?: \/ [A-Za-z]+ \d+(?:\.\d+)?)* はキャッシュ読み込みが標準倍率\(0\.1x\)ではなく0\.025x、)(?:[A-Za-z]+ \d+(?:\.\d+)?(?: \/ [A-Za-z]+ \d+(?:\.\d+)?)* は0\.05xの専用倍率。)/
  const names = multiplier => [...discounts.values()].filter(entry => entry.multiplier === multiplier)
    .map(entry => entry.name.replace(/^Claude /, '')).join(' / ')
  const lower = names(0.025)
  const higher = names(0.05)
  requireCondition(typeof note === 'string' && discountClause.test(note) && lower && higher,
    'catalog cache note requires manual review')
  result.next._meta.note = note.replace(discountClause,
    `${lower} はキャッシュ読み込みが標準倍率(0.1x)ではなく0.025x、${higher} は0.05xの専用倍率。`)
  return serializeCatalog(result.next)
}

class GitHubError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

async function github(path, method = 'GET', body) {
  const base = path === '/graphql' ? '' : `/repos/${REPOSITORY}`
  const response = await fetch(`https://api.github.com${base}${path}`, {
    method,
    redirect: 'error',
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${process.env.GH_TOKEN}`,
      'content-type': 'application/json',
      'x-github-api-version': '2022-11-28',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  })
  const result = await response.json()
  if (!response.ok || result.errors?.length) {
    throw new GitHubError(response.status, result.errors?.[0]?.message ?? result.message ?? `HTTP ${response.status}`)
  }
  return result
}

async function readRef(api, branch) {
  try {
    return (await api(`/git/ref/heads/${branch}`)).object.sha
  } catch (error) {
    if (error.status === 404) return null
    throw error
  }
}

const isPriceFile = files => files.length === 1 && files[0].filename === CATALOG && files[0].status === 'modified'

export async function publishPricing(api, { base, previous, candidate }) {
  requireCondition(/^[0-9a-f]{40}$/.test(base) && candidate && candidate !== previous, 'invalid publication input')
  const value = JSON.parse(candidate)
  const date = value._meta.updatedAt
  value._meta.updatedAt = JSON.parse(previous)._meta.updatedAt
  const earliest = value._meta.updatedAt
  const branch = `bot/pricing-${base.slice(0, 12)}-${hash(serializeCatalog(value)).slice(0, 20)}`
  const compareUrl = `https://github.com/${REPOSITORY}/compare/main...${branch}?expand=1`
  const expectMain = async () => {
    requireCondition(await readRef(api, MAIN) === base, 'main changed after validation; retry from the new main')
  }
  const currentMain = await readRef(api, MAIN)
  if (currentMain !== base && currentMain) {
    const live = decode((await api(`/contents/${CATALOG}?ref=${currentMain}`)).content)
    const liveCatalog = JSON.parse(live)
    liveCatalog._meta.updatedAt = earliest
    if (serializeCatalog(liveCatalog) === serializeCatalog(value)) return 'Validated pricing is already on main'
  }
  await expectMain()
  let head = await readRef(api, branch)
  const reused = !!head && head !== base
  if (!head) {
    await expectMain()
    const created = await api('/git/refs', 'POST', { ref: `refs/heads/${branch}`, sha: base })
    head = created.object.sha
    requireCondition(head === base, 'proposal branch started from the wrong commit')
  }
  if (head === base) {
    await expectMain()
    const result = await api('/graphql', 'POST', {
      query: `mutation($input: CreateCommitOnBranchInput!) {
        createCommitOnBranch(input: $input) { commit { oid } }
      }`,
      variables: { input: {
        branch: { repositoryNameWithOwner: REPOSITORY, branchName: branch },
        expectedHeadOid: base,
        message: { headline: title },
        fileChanges: { additions: [{ path: CATALOG, contents: encode(candidate) }] },
      } },
    })
    head = result.data.createCommitOnBranch.commit.oid
  }
  requireCondition(/^[0-9a-f]{40}$/.test(head) && head !== base, 'missing proposal commit')
  const compare = await api(`/compare/${base}...${head}`)
  requireCondition(compare.ahead_by === 1 && compare.behind_by === 0 && isPriceFile(compare.files), 'proposal has extra commits or files')
  const commit = await api(`/commits/${head}`)
  requireCondition(commit.parents.length === 1 && commit.parents[0].sha === base, 'proposal has the wrong commit parent')
  const tree = await api(`/git/trees/${commit.commit.tree.sha}?recursive=1`)
  requireCondition(!tree.truncated && tree.tree.some(file => file.path === CATALOG && file.type === 'blob' && file.mode === '100644'),
    'proposal catalog is not a regular file')
  if (reused) {
    requireCondition(commit.author?.login === 'github-actions[bot]' && commit.commit.verification.verified,
      'existing proposal commit is not signed by GitHub Actions')
  }
  const stored = decode((await api(`/contents/${CATALOG}?ref=${head}`)).content)
  if (stored !== candidate) {
    // A previous scheduled attempt can have used an earlier JST date. Recompute
    // the exact bytes for that date and require a GitHub-signed Actions commit.
    const savedDate = JSON.parse(stored)._meta.updatedAt
    value._meta.updatedAt = savedDate
    requireCondition(/^\d{4}-\d\d-\d\d$/.test(savedDate) && savedDate >= earliest && savedDate < date
      && reused && serializeCatalog(value) === stored, 'proposal bytes differ from validated pricing')
  }
  const existing = await api(`/pulls?state=all&head=thivanao-jp:${branch}&base=main&per_page=2`)
  requireCondition(existing.length <= 1, 'multiple pull requests for the proposal')
  let pr = existing[0]
  if (!pr) {
    await expectMain()
    requireCondition(await readRef(api, branch) === head, 'proposal changed before opening its pull request')
    try {
      pr = await api('/pulls', 'POST', {
        title, head: branch, base: MAIN,
        body: `公式標準単価を検証済みです。対象: \`${CATALOG}\`。検証済み head: \`${head}\`、基準: \`${base}\`。\n\nhttps://platform.claude.com/docs/en/about-claude/pricing`,
      })
    } catch (error) {
      if (/not permitted to create or approve pull requests/i.test(error.message)) {
        throw new Error(`GitHub Actions に PR 作成権限がありません。検証済みの単価表: ${compareUrl}`)
      }
      throw error
    }
  }
  requireCondition(Number.isSafeInteger(pr.number) && pr.number > 0, 'invalid pull request number')
  const path = `/pulls/${pr.number}`
  const status = await api(`/commits/${head}/status`)
  const checks = await api(`/commits/${head}/check-runs?filter=latest&per_page=100`)
  requireCondition(status.total_count === 0 || status.state === 'success', 'a commit status is pending or failed')
  requireCondition(checks.total_count === checks.check_runs.length
    && checks.check_runs.every(check => check.status === 'completed' && check.conclusion === 'success'),
  'a PR check is pending, failed, or cannot be verified')
  requireCondition(isPriceFile(await api(`${path}/files?per_page=2`)), 'pull request contains files outside the pricing catalog')
  pr = await api(path)
  requireCondition(pr.state === 'open' && !pr.draft && pr.mergeable !== false
    && pr.base.ref === MAIN && pr.base.repo.full_name === REPOSITORY && pr.base.sha === base
    && pr.head.ref === branch && pr.head.repo.full_name === REPOSITORY && pr.head.sha === head,
  'pull request no longer matches the validated base and head')
  requireCondition(await readRef(api, branch) === head, 'proposal changed before merge')
  await expectMain()
  const merged = await api(`${path}/merge`, 'PUT', { sha: head, merge_method: 'merge' })
  requireCondition(merged.merged, 'GitHub did not merge the pricing pull request')
  const published = decode((await api(`/contents/${CATALOG}?ref=${merged.sha}`)).content)
  requireCondition(published === stored, 'merged pricing bytes differ; inspect main immediately')
  return pr.html_url
}

async function main() {
  const [mode, source] = process.argv.slice(2)
  requireCondition(mode === 'prepare' || mode === 'publish', 'expected prepare or publish')
  if (mode === 'publish') {
    requireCondition(!source && process.env.GITHUB_EVENT_NAME === 'schedule'
      && process.env.GITHUB_REPOSITORY === REPOSITORY && process.env.GITHUB_REF === 'refs/heads/main',
    'publication requires the scheduled main workflow of the official repository')
  }
  const previous = readFileSync(CATALOG, 'utf8')
  const today = nextUpdatedAt(JSON.parse(previous)._meta.updatedAt)
  const candidate = preparePricing(previous, source ? readFileSync(source, 'utf8') : await fetchPricingPage(), today)
  if (mode === 'prepare') {
    if (!candidate) {
      console.log('No pricing changes')
      return
    }
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `candidate=${encode(candidate)}\n`)
    writeFileSync(CATALOG, candidate)
  } else {
    requireCondition(candidate && encode(candidate) === process.env.VALIDATED_CANDIDATE,
      'official pricing changed after validation or validated bytes were altered')
    console.log(await publishPricing(github, { base: process.env.GITHUB_SHA, previous, candidate }))
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch(error => {
    const message = String(error.message).replace(/\s+/g, ' ').slice(0, 600)
    console.error(`Pricing Watch: ${message}`)
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `reason=${message}\n`)
    process.exitCode = 1
  })
}
