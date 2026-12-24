// Hardening regression tests for dsh-approval-gate-fork:
// strict verdict parsing, reasoning/truncation handling, Windows/Chinese path extraction,
// atomic config writes + rule guardrails, exact-hash learning, terminal events, revert idempotency.
// Uses a temporary DSH_HOME and mocked Cordis services; no real model or user data is touched.
import { mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Readable } from 'node:stream'
import assert from 'node:assert/strict'

const HERE = fileURLToPath(new URL('.', import.meta.url))
const ROOT = fileURLToPath(new URL('../', import.meta.url))
const TEST_HOME = join(HERE, 'test-home-hardening')
rmSync(TEST_HOME, { recursive: true, force: true })
mkdirSync(TEST_HOME, { recursive: true })
const WORK_DIR = join(TEST_HOME, 'work')
mkdirSync(WORK_DIR, { recursive: true })
process.env.DSH_HOME = TEST_HOME
process.env.DSH_PROFILE = 'desktop'
process.env.DSH_PROFILE_DIR = join(TEST_HOME, 'profiles', 'desktop')
mkdirSync(process.env.DSH_PROFILE_DIR, { recursive: true })
writeFileSync(join(process.env.DSH_PROFILE_DIR, 'cordis.patch.yml'), '[]\n', 'utf8')

const mod = await import(new URL('../src/index.mjs', import.meta.url).href)
const {
  default: plugin, parseJudgeVerdict, parseSimilarityVerdict, extractFiles,
  extractOperationFingerprint, matchRule, diffLines,
} = mod
const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
assert.equal(manifest.version, '0.5.0-fork.4')
const clientSrc = readFileSync(join(ROOT, 'client.js'), 'utf8')
assert.match(clientSrc, /data-plugin-css', 'dsh-approval-gate-fork'/)
assert.doesNotMatch(clientSrc, /id: 'dsh-approval-gate\.(notice|history|settings)'/)

const DATA = join(TEST_HOME, 'auto-approve')
const allowPath = join(DATA, 'allowlist.json')
const events = () => existsSync(join(DATA, 'events.jsonl')) ? readFileSync(join(DATA, 'events.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : []
const audit = () => existsSync(join(DATA, 'audit.log')) ? readFileSync(join(DATA, 'audit.log'), 'utf8') : ''
const readAllow = () => JSON.parse(readFileSync(allowPath, 'utf8'))
const patchConfig = (mut) => {
  const cfg = readAllow()
  mut(cfg)
  writeFileSync(allowPath, JSON.stringify(cfg, null, 2) + '\n', 'utf8')
}

let currentPreset = 'auto-approve'
let nextOutcome = 'unavailable'
let nextCalls = 0
let llmScript = null
let simReply = 'SAME'
const llmRequests = []
const presetArgs = []
const routes = new Map()
const delivered = []
let approvalHandler = null

const textScript = (text, finishKind = 'stop') => () => (async function* () {
  if (text !== null) yield { type: 'text-delta', text }
  yield { type: 'finish', reason: { kind: finishKind } }
})()
const neutralThenSimilarity = () => (options) => {
  const isSim = String((options && options.system) || '').includes('一致性判断器')
  const reply = isSim ? simReply : 'RISKY:neutral'
  return (async function* () {
    yield { type: 'text-delta', text: reply }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })()
}

const ctx = {
  permissionPresets: {
    current(session) { presetArgs.push(session); return currentPreset },
    catalog() { return { options: [] } },
  },
  llm: {
    stream(options) { llmRequests.push(options); return llmScript(options) },
  },
  get(name) {
    if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'workbuddy', model: 'deepseek-v4.1-flash' }) }
    if (name === 'agents') return {
      get(sessionId) {
        return { followup(msg) { delivered.push({ sessionId, msg }) } }
      },
    }
    return undefined
  },
  timeout(ms) {
    return new Promise((resolve) => { const t = setTimeout(() => resolve('timeout'), ms); t.unref?.() })
  },
  webServer: {
    register(route) { routes.set(route.path, route); return () => {} },
  },
  effect(fn) { return fn() },
  on(name, fn) {
    if (name === 'approval/request') approvalHandler = fn
    return () => {}
  },
}

plugin.apply(ctx)
assert.equal(typeof approvalHandler, 'function')

const session = { id: 'test-session', header: { cwd: WORK_DIR } }
const req = (toolName, mode, justification) => ({ agent: { session }, toolName, reason: `escalate sandbox to ${mode}: ${justification}` })
const next = async () => {
  nextCalls++
  if (nextOutcome === 'throw-error') throw new Error('downstream answerer failed')
  return nextOutcome
}
async function callRoute(route, { method = 'GET', url, body, headers = {} } = {}) {
  const request = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body), 'utf8')])
  request.method = method
  request.url = url || route.path
  request.headers = headers
  const res = {
    code: 0, raw: '',
    writeHead(code) { this.code = code },
    end(s) { this.raw += s || '' },
  }
  await route.handler(request, res)
  let json = null
  try { json = JSON.parse(res.raw) } catch { /* not json */ }
  return { code: res.code, json, raw: res.raw }
}

// ── 1. Pure parsers: strict whole-output matching, no substring/negation acceptance ──
assert.deepEqual(parseJudgeVerdict('SAFE'), { verdict: 'safe' })
assert.deepEqual(parseJudgeVerdict('`SAFE`'), { verdict: 'safe' })
assert.deepEqual(parseJudgeVerdict('SAFE。'), { verdict: 'safe' })
assert.deepEqual(parseJudgeVerdict('```text\nRISKY: credential\n```'), { verdict: 'risky', category: 'credential' })
assert.deepEqual(parseJudgeVerdict('risky：Credential'), { verdict: 'risky', category: 'credential' })
for (const bad of ['UNSAFE', 'NOT SAFE', '无法确定是否 SAFE', 'SAFE\nRISKY:neutral', 'UNSAFE\nSAFE', 'RISKY', 'RISKY:', '', 'SAFE SAFE']) {
  assert.throws(() => parseJudgeVerdict(bad), /不符合协议/, `judge parser must reject: ${JSON.stringify(bad)}`)
}
assert.deepEqual(parseSimilarityVerdict('SAME'), { verdict: 'same' })
assert.deepEqual(parseSimilarityVerdict('DIFFERENT.'), { verdict: 'different' })
for (const bad of ['NOT SAME', 'not the same operation', 'DIFFERENT: these are not SAME', 'SAME\nDIFFERENT', '']) {
  assert.throws(() => parseSimilarityVerdict(bad), /不符合协议/, `similarity parser must reject: ${JSON.stringify(bad)}`)
}

// ── 2. Windows/backslash, Chinese, quoted spaces, dotfiles, extra extensions; URLs/versions excluded ──
const files = extractFiles('请修改 "D:\\项目 空间\\配置\\app.yml" 与 D:\\DeepSeek-Harness\\workspace-01\\notes.md，另见 .env.local、src/组件/按钮.tsx（C:\\docs\\guide.ps1）。参考 https://github.com/Lartorias/x/blob/main/a.md 和版本 v0.5.0-fork.1')
for (const expected of ['D:\\项目 空间\\配置\\app.yml', 'D:\\DeepSeek-Harness\\workspace-01\\notes.md', '.env.local', 'src/组件/按钮.tsx', 'C:\\docs\\guide.ps1']) {
  assert.ok(files.includes(expected), `extractFiles should include ${expected}; got ${JSON.stringify(files)}`)
}
assert.ok(files.every((f) => !/github\.com|v0\.5\.0-fork\.1/.test(f)), `URL/version strings must not become file candidates: ${JSON.stringify(files)}`)
assert.equal(extractOperationFingerprint('  hello\r\nworld  '), extractOperationFingerprint('hello\nworld'))
assert.notEqual(extractOperationFingerprint('hello world'), extractOperationFingerprint('hello world again'))
assert.equal(extractOperationFingerprint('   '), null)
assert.equal(extractFiles('参考 2026/12/24 与版本 0.5.0-fork.1').length, 0)

// ── 3. Verdict parsing in the live approval pipeline ──
patchConfig((cfg) => { cfg.allowRules = []; cfg.riskyThreshold = 3; cfg.learning = { enabled: true } })

llmScript = textScript('UNSAFE')
nextOutcome = 'unavailable'; nextCalls = 0
let before = events().length
let out = await approvalHandler(req('write_file', 'danger-full-access', 'update release notes'), next)
assert.equal(out, 'unavailable')
assert.equal(nextCalls, 1, 'UNSAFE must not auto-approve; must fall to human once')
assert.equal(events().slice(before).some((e) => e.kind === 'auto'), false)
assert.equal(events().at(-1).kind, 'manual-closed')
assert.equal(events().at(-1).path, 'flash-failed')
assert.equal(events().at(-1).outcome, 'unavailable')

// reasoning says SAFE but final answer is a hard category → must go to human as credential
llmScript = () => (async function* () {
  yield { type: 'reasoning-delta', text: 'This looks SAFE to me' }
  yield { type: 'text-delta', text: 'RISKY:credential' }
  yield { type: 'finish', reason: { kind: 'stop' } }
})()
nextOutcome = 'unavailable'; nextCalls = 0
out = await approvalHandler(req('write_file', 'danger-full-access', 'store API token for later'), next)
assert.equal(out, 'unavailable')
assert.equal(nextCalls, 1)
assert.equal(events().at(-1).kind, 'manual-closed')
assert.equal(events().at(-1).path, 'hard-category')

// reasoning-only text (even if it says SAFE) is not a verdict; both attempts fail to parse → human
llmScript = () => (async function* () {
  yield { type: 'reasoning-delta', text: 'SAFE' }
  yield { type: 'finish', reason: { kind: 'stop' } }
})()
nextOutcome = 'unavailable'; nextCalls = 0
const callsBefore = llmRequests.length
out = await approvalHandler(req('write_file', 'danger-full-access', 'prepare workspace scratch file'), next)
assert.equal(out, 'unavailable')
assert.equal(nextCalls, 1)
assert.equal(llmRequests.length - callsBefore, 2, 'unparseable verdict is retried exactly once')
assert.equal(events().at(-1).path, 'flash-failed')

// truncated output (finish=length) is a failure even if partial text contains SAFE
llmScript = textScript('SAFE', 'length')
nextOutcome = 'unavailable'; nextCalls = 0
out = await approvalHandler(req('write_file', 'danger-full-access', 'prepare workspace scratch file'), next)
assert.equal(out, 'unavailable')
assert.equal(nextCalls, 1)
assert.equal(events().at(-1).path, 'flash-failed')

// control: strict SAFE still auto-approves and records flash-safe
llmScript = textScript('SAFE')
nextCalls = 0
out = await approvalHandler(req('write_file', 'danger-full-access', 'prepare workspace scratch file'), next)
assert.equal(out, 'allowed-once')
assert.equal(nextCalls, 0)
assert.equal(events().at(-1).kind, 'auto')
assert.equal(events().at(-1).verdict, 'flash-safe')

// downstream error: next() invoked once, outcome unavailable, pending gets terminal manual-closed
llmScript = textScript('RISKY:credential')
nextOutcome = 'throw-error'; nextCalls = 0
before = events().length
out = await approvalHandler(req('write_file', 'danger-full-access', 'update the credential store'), next)
assert.equal(out, 'unavailable')
assert.equal(nextCalls, 1, 'downstream error must not trigger a second approval prompt')
assert.equal(events().at(-1).kind, 'manual-closed')
assert.equal(events().at(-1).outcome, 'unavailable')
assert.equal(events().slice(before).filter((e) => e.kind === 'manual-pending').length, 1)

// ── 4. Rules/setup API: atomic backup, broad-rule confirm, numeric bounds, same-origin guard ──
const rules = routes.get('/api/auto-approve/rules')
let r = await callRoute(rules, { method: 'POST', body: { op: 'add', kind: 'denyKeywords', value: 'custom-check' } })
assert.equal(r.code, 200); assert.equal(r.json.ok, true)
assert.ok(readAllow().denyKeywords.includes('custom-check'))
assert.ok(existsSync(allowPath + '.bak'), 'previous config must be backed up')
assert.equal(JSON.parse(readFileSync(allowPath + '.bak', 'utf8')).denyKeywords.includes('custom-check'), false, '.bak keeps the previous version')

r = await callRoute(rules, { method: 'POST', body: { op: 'add', kind: 'allowRules', value: { mode: 'danger-full-access' } } })
assert.equal(r.code, 400); assert.equal(r.json.needsConfirm, true)
assert.equal(readAllow().allowRules.some((x) => !x.tool && !x.category && !x.contains && !x.exactHash && x.mode === 'danger-full-access'), false)
r = await callRoute(rules, { method: 'POST', body: { op: 'add', kind: 'allowRules', value: { mode: 'danger-full-access', confirmBroad: true } } })
assert.equal(r.code, 200); assert.equal(r.json.ok, true)
let broad = readAllow().allowRules.find((x) => x.mode === 'danger-full-access' && !x.tool && !x.category && !x.contains && !x.exactHash)
assert.ok(broad, 'confirmed broad rule should be stored')
assert.equal('confirmBroad' in broad, false, 'UI-only confirmation flag must not be persisted')
r = await callRoute(rules, { method: 'POST', body: { op: 'remove', kind: 'allowRules', value: { mode: 'danger-full-access' } } })
assert.equal(r.code, 200); assert.equal(r.json.ok, true)

for (const [kind, value] of [['riskyThreshold', 0], ['riskyThreshold', 1.5], ['judgeTimeoutMs', 10], ['judgeTimeoutMs', 2147483648]]) {
  r = await callRoute(rules, { method: 'POST', body: { op: 'set', kind, value } })
  assert.equal(r.code, 400, `${kind}=${value} must be rejected`)
}
r = await callRoute(rules, { method: 'POST', headers: { origin: 'https://evil.example', host: '127.0.0.1:6180' }, body: { op: 'add', kind: 'denyKeywords', value: 'evil-origin' } })
assert.equal(r.code, 403)
assert.equal(readAllow().denyKeywords.includes('evil-origin'), false)
r = await callRoute(routes.get('/api/auto-approve/setup'), { method: 'POST', headers: { origin: 'https://evil.example', host: '127.0.0.1:6180' } })
assert.equal(r.code, 403)

// ── 5. Learning: exact-hash rules only, no substring auto-approval ──
patchConfig((cfg) => { cfg.allowRules = []; cfg.riskyThreshold = 2; cfg.learning = { enabled: true } })
llmScript = neutralThenSimilarity()
const J1 = 'adjust project-alpha/config.json layout for weekly maintenance'
const J2 = 'adjust project-alpha/config.json layout for quarterly release'
llmRequests.length = 0

nextOutcome = 'allowed-once'; nextCalls = 0
out = await approvalHandler(req('edit', 'danger-full-access', J1), next)
assert.equal(out, 'allowed-once'); assert.equal(nextCalls, 1)
assert.equal(events().at(-1).kind, 'manual-approved'); assert.equal(events().at(-1).learningCount, 1)
nextOutcome = 'allowed-once'; nextCalls = 0
out = await approvalHandler(req('edit', 'danger-full-access', J1), next)
assert.equal(nextCalls, 1); assert.equal(events().at(-1).learningCount, 2)

// third identical justification: exact hash sample hit → auto allow + exactHash rule, no human call
nextOutcome = 'unavailable'; nextCalls = 0
out = await approvalHandler(req('edit', 'danger-full-access', J1), next)
assert.equal(out, 'allowed-once'); assert.equal(nextCalls, 0)
assert.equal(events().at(-1).verdict, 'fpHit')
let learnedRule = readAllow().allowRules.find((x) => x.exactHash === extractOperationFingerprint(J1))
assert.ok(learnedRule, 'learned rule must carry SHA-256 exactHash')
assert.equal(learnedRule.contains, undefined, 'learned rule must not fall back to substring contains')
assert.equal(learnedRule.description.startsWith('自动沉淀：'), true)

// different operation sharing the old project/file words must NOT auto-approve
nextOutcome = 'unavailable'; nextCalls = 0
out = await approvalHandler(req('edit', 'danger-full-access', J2), next)
assert.equal(out, 'unavailable'); assert.equal(nextCalls, 1)
assert.equal(events().at(-1).kind, 'manual-closed')

// previously confirmed exact operation still matches the persisted exactHash rule after flash=neutral
nextOutcome = 'unavailable'; nextCalls = 0
out = await approvalHandler(req('edit', 'danger-full-access', J1), next)
assert.equal(out, 'allowed-once'); assert.equal(nextCalls, 0)
assert.equal(events().at(-1).verdict, 'learned')

// similarity path: NOT SAME is rejected by the strict parser → retries → different → human
const J3 = 'rotate project-beta/changelog notes for weekly release'
const J4 = 'refresh project-beta/changelog notes for monthly release'
const J5 = 'refresh project-beta/changelog notes for sprint release'
nextOutcome = 'allowed-once'; nextCalls = 0
await approvalHandler(req('edit_sim', 'danger-full-access', J3), next)
assert.equal(events().at(-1).learningCount, 1)
nextOutcome = 'allowed-once'; nextCalls = 0
await approvalHandler(req('edit_sim', 'danger-full-access', J3), next)
assert.equal(events().at(-1).learningCount, 2)

simReply = 'NOT SAME'
nextOutcome = 'cancelled'; nextCalls = 0
const simCallsBefore = llmRequests.length
out = await approvalHandler(req('edit_sim', 'danger-full-access', J4), next)
assert.equal(out, 'cancelled'); assert.equal(nextCalls, 1)
assert.equal(events().at(-1).kind, 'manual-closed'); assert.equal(events().at(-1).outcome, 'cancelled')
assert.equal(events().at(-1).path, 'neutral-confirm')
assert.equal(readAllow().allowRules.some((x) => x.exactHash === extractOperationFingerprint(J4)), false, 'NOT SAME must not create an allow rule')
assert.ok(llmRequests.length - simCallsBefore >= 3, 'judge once + similarity retried after parse failure')
assert.match(audit(), /SIMDIFF edit_sim/)

// positive SAME → auto allow this operation and persist an exactHash rule for this exact wording
simReply = 'SAME'
nextOutcome = 'unavailable'; nextCalls = 0
out = await approvalHandler(req('edit_sim', 'danger-full-access', J5), next)
assert.equal(out, 'allowed-once'); assert.equal(nextCalls, 0)
assert.equal(events().at(-1).verdict, 'flash-same')
const simRule = readAllow().allowRules.find((x) => x.exactHash === extractOperationFingerprint(J5))
assert.ok(simRule && simRule.contains === undefined)

// learning disabled: manual approval still gets a terminal event and no counter increments
patchConfig((cfg) => { cfg.allowRules = []; cfg.learning = { enabled: false } })
llmScript = neutralThenSimilarity()
nextOutcome = 'allowed-once'; nextCalls = 0
before = events().length
out = await approvalHandler(req('edit_off', 'danger-full-access', 'renew project-gamma/cache notes for release'), next)
assert.equal(out, 'allowed-once'); assert.equal(nextCalls, 1)
const offEvent = events().at(-1)
assert.equal(offEvent.kind, 'manual-approved'); assert.equal(offEvent.learningCount, undefined)
assert.equal(events().slice(before).some((e) => e.kind === 'manual-pending'), true)
const learningAfterOff = existsSync(join(DATA, 'learning.json')) ? JSON.parse(readFileSync(join(DATA, 'learning.json'), 'utf8')) : { stats: {} }
assert.equal(Object.keys(learningAfterOff.stats || {}).some((k) => k.startsWith('edit_off|')), false)

// ── 6. Revert: same-session auto events only, persisted idempotency, concurrent POST dedupe, Windows diff ──
patchConfig((cfg) => { cfg.allowRules = []; cfg.learning = { enabled: true } })
writeFileSync(join(WORK_DIR, 'notes.md'), 'before\n', 'utf8')
llmScript = textScript('SAFE')
nextOutcome = 'unavailable'; nextCalls = 0
out = await approvalHandler(req('write_file', 'danger-full-access', 'save notes.md with release checklist'), next)
assert.equal(out, 'allowed-once')
const autoEvent = events().at(-1)
assert.equal(autoEvent.kind, 'auto')
assert.ok(autoEvent.files.includes('notes.md'), `files=${JSON.stringify(autoEvent.files)}`)
assert.ok(existsSync(join(DATA, 'snapshots', autoEvent.id + '.json')), 'snapshot for auto event should exist')
writeFileSync(join(WORK_DIR, 'notes.md'), 'before\nadded later\n', 'utf8')

const revertRoute = routes.get('/api/auto-approve/revert')
let d0 = delivered.length
r = await callRoute(revertRoute, { method: 'POST', headers: { origin: 'https://evil.example', host: '127.0.0.1:6180' }, body: { sessionId: 'test-session', eventId: autoEvent.id } })
assert.equal(r.code, 403); assert.equal(delivered.length, d0)
r = await callRoute(revertRoute, { method: 'POST', body: { sessionId: 'other-session', eventId: autoEvent.id } })
assert.equal(r.code, 403); assert.equal(delivered.length, d0)
r = await callRoute(revertRoute, { method: 'POST', body: { sessionId: 'test-session', eventId: 999999 } })
assert.equal(r.code, 404); assert.equal(delivered.length, d0)

// manual-closed event cannot be reverted
llmScript = textScript('RISKY:neutral')
nextOutcome = 'cancelled'; nextCalls = 0
out = await approvalHandler(req('write_file', 'danger-full-access', 'edit ordinary scratch notes'), next)
assert.equal(out, 'cancelled')
const manualEvent = events().at(-1)
r = await callRoute(revertRoute, { method: 'POST', body: { sessionId: 'test-session', eventId: manualEvent.id } })
assert.equal(r.code, 400); assert.equal(delivered.length, d0)

r = await callRoute(revertRoute, { method: 'POST', body: { sessionId: 'test-session', eventId: autoEvent.id } })
assert.equal(r.code, 200); assert.equal(r.json.ok, true); assert.equal(r.json.reverted, true); assert.equal(r.json.persisted, true)
assert.equal(delivered.length, d0 + 1)
const sentMsg = delivered.at(-1).msg
assert.equal(sentMsg.content[0].type, 'text')
assert.match(sentMsg.content[0].text, /不是自动回滚/)
assert.match(sentMsg.content[0].text, /notes\.md/)
assert.ok(existsSync(join(DATA, 'reverts.json')))
assert.ok(JSON.parse(readFileSync(join(DATA, 'reverts.json'), 'utf8'))[String(autoEvent.id)])

r = await callRoute(revertRoute, { method: 'POST', body: { sessionId: 'test-session', eventId: autoEvent.id } })
assert.equal(r.code, 409); assert.equal(r.json.code, 'already-reverted'); assert.equal(delivered.length, d0 + 1)

// concurrent duplicate on a fresh event → exactly one delivery
llmScript = textScript('SAFE')
nextOutcome = 'unavailable'; nextCalls = 0
out = await approvalHandler(req('write_file', 'danger-full-access', 'save notes.md with rollout checklist'), next)
assert.equal(out, 'allowed-once')
const autoEvent2 = events().at(-1)
assert.notEqual(autoEvent2.id, autoEvent.id)
const [ra, rb] = await Promise.all([
  callRoute(revertRoute, { method: 'POST', body: { sessionId: 'test-session', eventId: autoEvent2.id } }),
  callRoute(revertRoute, { method: 'POST', body: { sessionId: 'test-session', eventId: autoEvent2.id } }),
])
assert.deepEqual([ra.code, rb.code].sort(), [200, 409])
assert.equal(delivered.length, d0 + 2, 'concurrent duplicate must deliver exactly once')

// diff: Windows path matching + unified-ish hunks against current file
const diffRoute = routes.get('/api/auto-approve/diff')
r = await callRoute(diffRoute, { url: `/api/auto-approve/diff?eventId=${autoEvent.id}&path=notes.md` })
assert.equal(r.code, 200); assert.equal(r.json.ok, true)
assert.equal(r.json.afterExists, true)
assert.equal(r.json.stats.added, 1)
assert.match(r.json.hunks.map((h) => h.lines.map((l) => l.text).join('\n')).join('\n'), /added later/)

// event route: limit returns newest N with truncated/total metadata; since = latest returns none
const eventsRoute = routes.get('/api/auto-approve/events')
r = await callRoute(eventsRoute, { url: '/api/auto-approve/events?sessionId=test-session&limit=2' })
assert.equal(r.code, 200); assert.equal(r.json.events.length, 2); assert.equal(r.json.truncated, true)
assert.ok(r.json.total > 2)
assert.deepEqual(r.json.events.map((e) => e.id), [autoEvent2.id - 1, autoEvent2.id].slice(-2))
r = await callRoute(eventsRoute, { url: `/api/auto-approve/events?sessionId=test-session&since=${autoEvent2.id}` })
assert.equal(r.code, 200); assert.equal(r.json.events.length, 0)

// diffLines sanity for unchanged and modified text
const d = diffLines('a\nb\nc', 'a\nB\nc')
assert.equal(d.stats.added, 1); assert.equal(d.stats.removed, 1)
assert.equal(diffLines('same', 'same').stats.added + diffLines('same', 'same').stats.removed, 0)

console.log('PASS: hardening suite — parsers, Windows paths, pipeline, rules, learning, revert, events')
console.log(`llm calls = ${llmRequests.length}; events = ${events().length}; delivered reverts = ${delivered.length}`)
rmSync(TEST_HOME, { recursive: true, force: true })
