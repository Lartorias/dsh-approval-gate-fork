// Regression tests for “本轮对话全部批准” (turn-wide temporary approval grant):
// only armed while this plugin has a pending human approval, only active after that request is allowed,
// auto-approves later requests in the same turn without model/human calls, records metadata,
// expires on turn/end, and supports manual revoke.
// Also contains source-level assertions for the client takeover card and persistent indicator.
import { mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Readable } from 'node:stream'
import assert from 'node:assert/strict'

const HERE = fileURLToPath(new URL('.', import.meta.url))
const ROOT = fileURLToPath(new URL('../', import.meta.url))
const TEST_HOME = join(HERE, 'test-home-turn-grant')
rmSync(TEST_HOME, { recursive: true, force: true })
mkdirSync(TEST_HOME, { recursive: true })
const WORK_DIR = join(TEST_HOME, 'work')
mkdirSync(WORK_DIR, { recursive: true })
process.env.DSH_HOME = TEST_HOME
process.env.DSH_PROFILE = 'desktop'
process.env.DSH_PROFILE_DIR = join(TEST_HOME, 'profiles', 'desktop')
mkdirSync(process.env.DSH_PROFILE_DIR, { recursive: true })
writeFileSync(join(process.env.DSH_PROFILE_DIR, 'cordis.patch.yml'), '[]\n', 'utf8')

const plugin = (await import(new URL('../src/index.mjs', import.meta.url).href)).default
const DATA = join(TEST_HOME, 'auto-approve')
const allowPath = join(DATA, 'allowlist.json')
const events = () => existsSync(join(DATA, 'events.jsonl')) ? readFileSync(join(DATA, 'events.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : []
const audit = () => existsSync(join(DATA, 'audit.log')) ? readFileSync(join(DATA, 'audit.log'), 'utf8') : ''

function patchConfig(mut) {
  const cfg = JSON.parse(readFileSync(allowPath, 'utf8'))
  mut(cfg)
  writeFileSync(allowPath, JSON.stringify(cfg, null, 2) + '\n', 'utf8')
}
patchConfig((cfg) => { cfg.allowRules = []; cfg.learning = { enabled: false }; cfg.riskyThreshold = 3 })

let currentPreset = 'auto-approve'
let nextOutcome = 'unavailable'
let nextCalls = 0
let pendingResolver = null
let llmScript = null
const llmRequests = []
const routes = new Map()
const sessionEvents = []
let approvalHandler = null
const delivered = []

const textScript = (text) => () => (async function* () {
  yield { type: 'text-delta', text }
  yield { type: 'finish', reason: { kind: 'stop' } }
})()
llmScript = textScript('RISKY:credential')

const ctx = {
  permissionPresets: { current() { return currentPreset } },
  llm: { stream(options) { llmRequests.push(options); return llmScript(options) } },
  get(name) {
    if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'workbuddy', model: 'deepseek-v4.1-flash' }) }
    if (name === 'agents') return { get(sessionId) { return { followup(msg) { delivered.push({ sessionId, msg }) } } } }
    return undefined
  },
  timeout(ms) { return new Promise((resolve) => { const t = setTimeout(() => resolve('timeout'), ms); t.unref?.() }) },
  webServer: { register(route) { routes.set(route.path, route); return () => {} } },
  effect(fn) { return fn() },
  on(name, fn) {
    if (name === 'approval/request') approvalHandler = fn
    else if (name === 'session/event') sessionEvents.push(fn)
    return () => {}
  },
}
plugin.apply(ctx)
assert.equal(typeof approvalHandler, 'function')
assert.equal(sessionEvents.length, 1, 'session/event listener for turn/end must be registered')

const session = { id: 'test-session', header: { cwd: WORK_DIR } }
const req = (toolName, mode, justification) => ({ agent: { session }, toolName, reason: `escalate sandbox to ${mode}: ${justification}` })
const next = async () => {
  nextCalls++
  if (nextOutcome === 'defer') return await new Promise((resolve) => { pendingResolver = resolve })
  if (nextOutcome === 'throw-error') throw new Error('downstream failed')
  return nextOutcome
}
async function callRoute(route, { method = 'GET', url, body, headers = {} } = {}) {
  const request = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body), 'utf8')])
  request.method = method
  request.url = url || route.path
  request.headers = headers
  const res = { code: 0, raw: '', writeHead(code) { this.code = code }, end(s) { this.raw += s || '' } }
  await route.handler(request, res)
  let json = null
  try { json = JSON.parse(res.raw) } catch { /* not json */ }
  return { code: res.code, json, raw: res.raw }
}
async function waitFor(fn, label, timeoutMs = 2000) {
  const started = Date.now()
  while (!fn()) {
    if (Date.now() - started > timeoutMs) throw new Error('timeout waiting for ' + label)
    await new Promise((r) => setTimeout(r, 5))
  }
}
const grantRoute = routes.get('/api/auto-approve/turn-grant')
assert.ok(grantRoute, 'turn-grant route registered')
const getGrant = async (sid = session.id) => (await callRoute(grantRoute, { url: '/api/auto-approve/turn-grant?sessionId=' + encodeURIComponent(sid) })).json
const postGrant = (body, headers = {}) => callRoute(grantRoute, { method: 'POST', body, headers })
const endTurn = () => { for (const fn of sessionEvents) fn(session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'stop' } } }) }
async function startDeferred(toolName, mode, justification) {
  pendingResolver = null
  nextOutcome = 'defer'
  nextCalls = 0
  const promise = approvalHandler(req(toolName, mode, justification), next)
  await waitFor(() => pendingResolver !== null, 'pending human approval')
  return { promise }
}

// ── 0. Client source-level guarantees for UI takeover and persistent indicator ──
{
  const client = readFileSync(join(ROOT, 'client.js'), 'utf8')
  assert.match(client, /本轮对话全部批准/, 'third option label must exist in client')
  assert.match(client, /本轮对话：后续审批全部自动放行中/, 'persistent active indicator copy missing')
  assert.match(client, /恢复逐次审批/, 'manual revoke control copy missing')
  assert.match(client, /name: 'conversation\.composer',\s*\n\s*priority: 0\.5/, 'must take over composer chain before native approval panel priority 1')
  assert.match(client, /pending\.kind !== 'approval'/, 'selector must only match approval interactions')
  assert.match(client, /\/api\/auto-approve\/turn-grant/, 'client must call host turn-grant endpoint')
  assert.match(client, /grantAction === 'approve-turn'/, 'history/notice must show that the turn-wide option was chosen')
  assert.match(client, /'turn-grant': '本轮全批准'/, 'subsequent auto approvals need a visible verdict label')
  assert.doesNotMatch(client, /localStorage|sessionStorage/, 'turn grant must not be stored in browser storage')
}

// ── 1. Before any pending approval: inactive and cannot be enabled ──
let g = await getGrant()
assert.equal(g.ok, true); assert.equal(g.active, false); assert.equal(g.state, 'none'); assert.equal(g.managed, false)
// no pending request for this session
let r = await postGrant({ sessionId: 'other-session' })
assert.equal(r.code, 409)

// ── 2. Start a pending human approval (hard category) and inspect preconditions ──
let { promise: p } = await startDeferred('write_file', 'danger-full-access', 'update the credential vault file')
g = await getGrant()
assert.equal(g.managed, true, 'pending approval must mark session managed')
assert.equal(g.pending, 1)
assert.equal(g.state, 'none'); assert.equal(g.active, false)
assert.equal(events().at(-1).kind, 'manual-pending')

// cross-origin POST is rejected and leaves state unchanged
r = await postGrant({ sessionId: session.id }, { origin: 'https://evil.example', host: '127.0.0.1:6180' })
assert.equal(r.code, 403)
assert.equal((await getGrant()).state, 'none')
// unrelated session cannot be enabled even if it has no pending approval
r = await postGrant({ sessionId: 'other-session' })
assert.equal(r.code, 409)

// enable (arming only; must not yet be active before current request is allowed)
r = await postGrant({ sessionId: session.id })
assert.equal(r.code, 200); assert.equal(r.json.ok, true); assert.equal(r.json.state, 'arming'); assert.equal(r.json.active, false)
g = await getGrant()
assert.equal(g.state, 'arming'); assert.equal(g.active, false)
assert.match(audit(), /GRANT\s+session=test-session 用户选择「本轮对话全部批准」/)

// before current request settles, a new approval must NOT be auto-approved by an unarmed grant
{
  const beforeCalls = nextCalls
  const beforeEvents = events().length
  nextOutcome = 'unavailable'; nextCalls = 0
  llmScript = textScript('RISKY:credential')
  const outArmed = await approvalHandler(req('run_command', 'danger-full-access', 'rotation check while arming'), next)
  assert.equal(outArmed, 'unavailable', 'arming grant must not auto-approve new requests')
  assert.equal(nextCalls, 1)
  assert.equal(events()[beforeEvents].kind, 'manual-pending')
  nextCalls = beforeCalls
  // that separate request resolved unavailable → arming grant must have been cancelled
  assert.equal((await getGrant()).state, 'none', 'arming grant cancelled when another request resolves without allowed-once')
}

// Re-arm for the original pending promise and answer it with allowed-once
r = await postGrant({ sessionId: session.id })
assert.equal(r.code, 200); assert.equal(r.json.state, 'arming')
pendingResolver('allowed-once')
let out = await p
assert.equal(out, 'allowed-once')
assert.equal(nextCalls, 1)
let approved = events().at(-1)
assert.equal(approved.kind, 'manual-approved')
assert.equal(approved.turnGrant, true, 'current approval must be recorded as covered by turn grant')
assert.equal(approved.grantAction, 'approve-turn', 'current approval must record that user chose the turn-wide option')
assert.equal(approved.path, 'hard-category')
assert.match(audit(), /GRANT\s+session=test-session 已启用：本轮后续审批全部自动放行/)
g = await getGrant()
assert.equal(g.active, true); assert.equal(g.state, 'active'); assert.equal(g.managed, false); assert.equal(g.pending, 0)

// ── 3. Subsequent approvals in the same turn are auto-approved without deny/flash/human ──
llmScript = () => { throw new Error('model must not be called while turn grant is active') }
let callsBefore = nextCalls
let llmBefore = llmRequests.length
out = await approvalHandler(req('run_command', 'danger-full-access', 'rm -rf build-old'), next)
assert.equal(out, 'allowed-once', 'turn grant auto-approves even requests that would hit the deny keyword list')
assert.equal(nextCalls, callsBefore)
assert.equal(llmRequests.length, llmBefore)
let autoEv = events().at(-1)
assert.equal(autoEv.kind, 'auto'); assert.equal(autoEv.verdict, 'turn-grant'); assert.equal(autoEv.turnGrant, true)
assert.match(audit(), /ALLOW\s+run_command mode=danger-full-access \(turn-grant\)/)
out = await approvalHandler(req('write_file', 'danger-full-access', 'store API tokens for deployment'), next)
assert.equal(out, 'allowed-once')
assert.equal(nextCalls, callsBefore)
assert.equal(events().at(-1).verdict, 'turn-grant')

// non-auto-approve preset must never use the grant: plugin delegates and only records the manual outcome
currentPreset = 'workspace-write'
nextOutcome = 'rejected'; nextCalls = 0
const eventsBefore = events().length
out = await approvalHandler(req('write_file', 'danger-full-access', 'outside native preset'), next)
assert.equal(out, 'rejected'); assert.equal(nextCalls, 1); assert.equal(events().length, eventsBefore + 2)
assert.equal(events().at(-2).kind, 'manual-pending')
assert.equal(events().at(-1).kind, 'manual-rejected')
assert.equal(events().at(-1).path, 'preset:workspace-write')
assert.notEqual(events().at(-1).verdict, 'turn-grant')
currentPreset = 'auto-approve'

// ── 4. Manual revoke restores per-request approval ──
r = await postGrant({ sessionId: session.id, action: 'revoke' })
assert.equal(r.code, 200); assert.equal(r.json.active, false)
assert.match(audit(), /session=test-session 用户手动恢复逐次审批/)
g = await getGrant(); assert.equal(g.active, false); assert.equal(g.state, 'none')
llmScript = textScript('RISKY:credential')
nextOutcome = 'unavailable'; nextCalls = 0
out = await approvalHandler(req('write_file', 'danger-full-access', 'update the credential vault file'), next)
assert.equal(out, 'unavailable'); assert.equal(nextCalls, 1, 'after revoke approvals go back to human path')
assert.equal(events().at(-1).path, 'hard-category'); assert.notEqual(events().at(-1).verdict, 'turn-grant')

// no pending request now → cannot enable again
r = await postGrant({ sessionId: session.id })
assert.equal(r.code, 409)

// ── 5. Choosing the option then rejecting the current request must not activate the grant ──
;({ promise: p } = await startDeferred('write_file', 'danger-full-access', 'update the credential vault file'))
r = await postGrant({ sessionId: session.id }); assert.equal(r.code, 200); assert.equal(r.json.state, 'arming')
pendingResolver('rejected')
out = await p
assert.equal(out, 'rejected')
g = await getGrant(); assert.equal(g.active, false); assert.equal(g.state, 'none')
assert.match(audit(), /session=test-session 未启用（当前审批结果=rejected）/)
assert.equal(events().at(-1).kind, 'manual-rejected')
assert.equal(events().at(-1).turnGrant, undefined)
nextOutcome = 'unavailable'; nextCalls = 0; llmScript = textScript('RISKY:credential')
out = await approvalHandler(req('write_file', 'danger-full-access', 'update the credential vault file'), next)
assert.equal(nextCalls, 1)
assert.notEqual(events().at(-1).verdict, 'turn-grant')

// ── 6. turn/end automatically clears active grant; next turn requires fresh per-request approval ──
;({ promise: p } = await startDeferred('write_file', 'danger-full-access', 'update the credential vault file'))
r = await postGrant({ sessionId: session.id }); assert.equal(r.code, 200)
pendingResolver('allowed-once')
out = await p
assert.equal(out, 'allowed-once')
assert.equal((await getGrant()).active, true)
endTurn()
g = await getGrant(); assert.equal(g.active, false); assert.equal(g.state, 'none')
assert.match(audit(), /session=test-session 本轮全批准失效（本轮结束）/)
nextOutcome = 'unavailable'; nextCalls = 0; llmScript = textScript('RISKY:credential')
out = await approvalHandler(req('write_file', 'danger-full-access', 'update the credential vault file'), next)
assert.equal(out, 'unavailable'); assert.equal(nextCalls, 1)
assert.notEqual(events().at(-1).verdict, 'turn-grant')

// ── 7. turn/end during arming also clears the grant (no leak into the next turn) ──
;({ promise: p } = await startDeferred('write_file', 'danger-full-access', 'update the credential vault file'))
r = await postGrant({ sessionId: session.id }); assert.equal(r.code, 200); assert.equal(r.json.state, 'arming')
endTurn()
g = await getGrant(); assert.equal(g.state, 'none'); assert.equal(g.active, false)
pendingResolver('allowed-once')
out = await p
assert.equal(out, 'allowed-once')
assert.equal((await getGrant()).active, false, 'answering after turn/end must not re-activate a cleared grant')
assert.equal(events().at(-1).kind, 'manual-approved')
assert.equal(events().at(-1).turnGrant, undefined)
assert.notEqual(events().at(-1).grantAction, 'approve-turn')
// session id key is stable; no grant was persisted to disk
assert.equal(existsSync(join(DATA, 'turn-grants.json')), false)
assert.equal(JSON.parse(readFileSync(allowPath, 'utf8')).allowRules.some((x) => x.verdict === 'turn-grant'), false)

console.log('PASS: turn-grant suite — pending guard, arming/activation, auto approvals, revoke, reject cancel, turn/end expiry, client takeover')

rmSync(TEST_HOME, { recursive: true, force: true })
