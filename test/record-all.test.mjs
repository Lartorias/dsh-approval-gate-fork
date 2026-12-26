// Regression tests for recording all approval requests (including presets other than auto-approve)
// and for the DSH 0.4.0-alpha.2 `timer` → `std:timer` service-key migration.
//
// For non-auto-approve presets the plugin is a pure observer around next(): it must not call the
// model, must not consume a turn-grant, must not count the request as managed for "approve all
// this turn", must return the downstream ApprovalOutcome unchanged, and must persist
// pending → approved/rejected/closed events for the history page.
import { mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Readable } from 'node:stream'
import assert from 'node:assert/strict'

const HERE = fileURLToPath(new URL('.', import.meta.url))
const ROOT = fileURLToPath(new URL('../', import.meta.url))
const TEST_HOME = join(HERE, 'test-home-record-all')
rmSync(TEST_HOME, { recursive: true, force: true })
mkdirSync(TEST_HOME, { recursive: true })
process.env.DSH_HOME = TEST_HOME
process.env.DSH_PROFILE = 'desktop'
process.env.DSH_PROFILE_DIR = join(TEST_HOME, 'profiles', 'desktop')
mkdirSync(process.env.DSH_PROFILE_DIR, { recursive: true })
writeFileSync(join(process.env.DSH_PROFILE_DIR, 'cordis.patch.yml'), '[]\n', 'utf8')

const plugin = (await import(new URL('../src/index.mjs', import.meta.url).href)).default
const DATA = join(TEST_HOME, 'auto-approve')
const allowPath = join(DATA, 'allowlist.json')
const events = () => existsSync(join(DATA, 'events.jsonl'))
  ? readFileSync(join(DATA, 'events.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse)
  : []

{
  const cfg = JSON.parse(readFileSync(allowPath, 'utf8'))
  cfg.allowRules = []
  cfg.learning = { enabled: false }
  cfg.riskyThreshold = 3
  writeFileSync(allowPath, JSON.stringify(cfg, null, 2) + '\n', 'utf8')
}

// ── 0. DSH alpha.2 service-key migration on both halves ──
{
  assert.ok(plugin.inject.includes('std:timer'), 'host plugin must inject std:timer')
  assert.ok(!plugin.inject.includes('timer'), 'host plugin must not inject the removed timer key')
  const client = readFileSync(join(ROOT, 'client.js'), 'utf8')
  assert.match(client, /inject:\s*\['std:timer'\]/, 'client plugin must inject std:timer')
  assert.doesNotMatch(client, /inject:\s*\['timer'\]/, 'client plugin must not inject the removed timer key')
}

let currentPreset = 'workspace-write'
let presetThrows = false
let nextOutcome = 'allowed-once'
let nextThrows = false
let nextCalls = 0
let llmCalls = 0
let llmText = 'SAFE'
const routes = new Map()
const listeners = new Map()

const ctx = {
  permissionPresets: {
    current() {
      if (presetThrows) throw new Error('simulated preset lookup failure')
      return currentPreset
    },
  },
  llm: {
    stream() {
      llmCalls += 1
      return (async function* () {
        yield { type: 'text-delta', text: llmText }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  },
  get(name) {
    if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'workbuddy', model: 'deepseek-v4.1-flash' }) }
    return undefined
  },
  timeout(ms) {
    return new Promise((resolve) => { const t = setTimeout(() => resolve('timeout'), ms); t.unref?.() })
  },
  webServer: { register(route) { routes.set(route.path, route); return () => {} } },
  effect(fn) { return fn() },
  on(name, fn) { listeners.set(name, fn); return () => {} },
}
plugin.apply(ctx)
const approvalHandler = listeners.get('approval/request')
assert.equal(typeof approvalHandler, 'function', 'approval/request waterfall listener must be registered')

const session = { id: 'record-all-session', header: { cwd: TEST_HOME } }
const next = async () => {
  nextCalls += 1
  if (nextThrows) throw new Error('simulated downstream approval failure')
  return nextOutcome
}
const escalateReq = (toolName, mode, justification) => ({
  agent: { session },
  toolName,
  reason: `escalate sandbox to ${mode}: ${justification}`,
})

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

const eventsRoute = routes.get('/api/auto-approve/events')
assert.ok(eventsRoute, 'events route registered')
const turnGrantRoute = routes.get('/api/auto-approve/turn-grant')
assert.ok(turnGrantRoute, 'turn-grant route registered')
const listEventsForSession = async (sid = session.id) => {
  const r = await callRoute(eventsRoute, { url: '/api/auto-approve/events?sessionId=' + encodeURIComponent(sid) + '&since=0' })
  assert.equal(r.code, 200)
  return r.json
}
const getGrant = async (sid = session.id) => (await callRoute(turnGrantRoute, { url: '/api/auto-approve/turn-grant?sessionId=' + encodeURIComponent(sid) })).json
const postGrant = (body) => callRoute(turnGrantRoute, { method: 'POST', body })

function reset(nextOut = 'allowed-once') {
  nextOutcome = nextOut
  nextThrows = false
  nextCalls = 0
  llmCalls = 0
  presetThrows = false
}
function newEvents(before) {
  const added = events().slice(before)
  assert.equal(added.length, 2, 'observer must append exactly pending + terminal events')
  assert.equal(added[0].kind, 'manual-pending')
  return added
}

// ── 1. allowed-once under another preset: returns outcome, no model, no managed grant ──
{
  currentPreset = 'workspace-write'
  reset('allowed-once')
  const before = events().length
  const beforeLlm = llmCalls
  const out = await approvalHandler(escalateReq('write_file', 'danger-full-access', 'update config under native preset'), next)
  assert.equal(out, 'allowed-once', 'downstream outcome must be returned unchanged')
  assert.equal(nextCalls, 1)
  assert.equal(llmCalls, beforeLlm, 'observer branch must not call the flash judge')
  const added = newEvents(before)
  const ev = added[1]
  assert.equal(ev.kind, 'manual-approved')
  assert.equal(ev.verdict, 'manual-approved')
  assert.equal(ev.sessionId, session.id)
  assert.equal(ev.tool, 'write_file')
  assert.equal(ev.mode, 'danger-full-access')
  assert.equal(ev.justification, 'update config under native preset')
  assert.equal(ev.reason, 'escalate sandbox to danger-full-access: update config under native preset')
  assert.equal(ev.path, 'preset:workspace-write')
  assert.equal(ev.preset, 'workspace-write')
  assert.equal(ev.learningCount, undefined, 'observer approvals must not fabricate learning progress')
  assert.equal(ev.turnGrant, undefined, 'observer approvals must not claim turn-grant metadata')
  // Not managed for "approve all this turn".
  const g = await getGrant()
  assert.equal(g.managed, false)
  assert.equal(g.pending, 0)
  const r = await postGrant({ sessionId: session.id })
  assert.equal(r.code, 409, 'turn-wide grant must stay unavailable outside auto-approve')
}

// ── 2. rejected under another preset ──
{
  currentPreset = 'default'
  reset('rejected')
  const before = events().length
  const out = await approvalHandler(escalateReq('run_command', 'danger-full-access', 'remove generated folder'), next)
  assert.equal(out, 'rejected')
  assert.equal(nextCalls, 1)
  assert.equal(llmCalls, 0)
  const added = newEvents(before)
  assert.equal(added[1].kind, 'manual-rejected')
  assert.equal(added[1].verdict, 'manual-rejected')
  assert.equal(added[1].path, 'preset:default')
  assert.equal(added[1].preset, 'default')
  assert.equal((await getGrant()).managed, false)
}

// ── 3. cancelled / unavailable → manual-closed with the real outcome ──
for (const outcome of ['cancelled', 'unavailable']) {
  currentPreset = 'workspace-write'
  reset(outcome)
  const before = events().length
  const out = await approvalHandler(escalateReq('pwsh', 'danger-full-access', 'cancel path ' + outcome), next)
  assert.equal(out, outcome)
  assert.equal(nextCalls, 1)
  const added = newEvents(before)
  assert.equal(added[1].kind, 'manual-closed')
  assert.equal(added[1].verdict, 'manual-closed')
  assert.equal(added[1].outcome, outcome)
  assert.equal(added[1].path, 'preset:workspace-write')
}

// ── 4. downstream throws: pending gets a terminal manual-closed(unavailable), safe outcome ──
{
  currentPreset = 'workspace-write'
  reset('allowed-once')
  nextThrows = true
  const before = events().length
  const out = await approvalHandler(escalateReq('pwsh', 'danger-full-access', 'downstream failure'), next)
  assert.equal(out, 'unavailable', 'downstream exception must fail safe')
  assert.equal(nextCalls, 1, 'downstream must be called exactly once')
  const added = newEvents(before)
  assert.equal(added[1].kind, 'manual-closed')
  assert.equal(added[1].outcome, 'unavailable')
}

// ── 5. non-escalation approvals with only displayReason still get a readable record ──
{
  currentPreset = 'workspace-write'
  reset('allowed-once')
  const before = events().length
  const out = await approvalHandler({
    agent: { session },
    toolName: 'run_command',
    displayReason: { en: 'Confirm command execution', 'zh-CN': '确认执行这条命令' },
  }, next)
  assert.equal(out, 'allowed-once')
  const added = newEvents(before)
  const ev = added[1]
  assert.equal(ev.tool, 'run_command')
  assert.equal(ev.mode, '')
  assert.equal(ev.reason, '确认执行这条命令')
  assert.equal(ev.justification, '确认执行这条命令')
  assert.equal(ev.kind, 'manual-approved')
}

// ── 6. preset lookup failure must not drop the approval record or block native approval ──
{
  currentPreset = 'default'
  reset('allowed-once')
  presetThrows = true
  const before = events().length
  const out = await approvalHandler(escalateReq('write_file', 'workspace-write', 'preset lookup failure'), next)
  assert.equal(out, 'allowed-once', 'preset lookup failure must still delegate to native approval')
  assert.equal(nextCalls, 1)
  const added = newEvents(before)
  assert.equal(added[0].path, 'preset:unknown')
  assert.equal(added[1].path, 'preset:unknown')
  assert.equal(added[1].preset, 'unknown')
}

// ── 7. already-aborted request: delegate directly, no phantom pending record ──
{
  currentPreset = 'workspace-write'
  reset('cancelled')
  const before = events().length
  const out = await approvalHandler({ ...escalateReq('pwsh', 'danger-full-access', 'already aborted'), signal: { aborted: true } }, next)
  assert.equal(out, 'cancelled')
  assert.equal(nextCalls, 1)
  assert.equal(events().length, before, 'pre-aborted request must not record pending/terminal events')
}

// ── 8. auto-approve preset still uses the flash judge and is not marked as an observer event ──
{
  currentPreset = 'auto-approve'
  reset('rejected') // next() must not be used when flash returns SAFE
  llmText = 'SAFE'
  const before = events().length
  const beforeLlm = llmCalls
  const out = await approvalHandler(escalateReq('write_file', 'danger-full-access', 'apply safe refactor'), next)
  assert.equal(out, 'allowed-once')
  assert.equal(nextCalls, 0, 'flash-safe auto approval must not ask the human')
  assert.ok(llmCalls > beforeLlm, 'auto-approve path must still call the judge')
  const added = events().slice(before)
  assert.equal(added.length, 1)
  assert.equal(added[0].kind, 'auto')
  assert.equal(added[0].verdict, 'flash-safe')
  assert.equal(added[0].preset, undefined, 'auto-approve events must not be marked as observer events')
}

// ── 9. Events API returns observer events for the session (what the history page polls) ──
{
  const json = await listEventsForSession()
  assert.equal(typeof json.total, 'number')
  assert.equal(json.events.length, json.total)
  assert.equal(json.truncated, false)
  const expected = events().filter((ev) => ev.sessionId === session.id).length
  assert.equal(json.total, expected)
  for (const kind of ['manual-pending', 'manual-approved', 'manual-rejected', 'manual-closed', 'auto']) {
    assert.ok(json.events.some((ev) => ev.kind === kind), 'events API must include kind ' + kind)
  }
  const observerApproved = json.events.find((ev) => ev.kind === 'manual-approved' && ev.preset === 'workspace-write')
  assert.ok(observerApproved, 'observer approval must be visible through the history API')
  assert.equal(observerApproved.path, 'preset:workspace-write')
  // Incremental polling with since must work as well.
  const since = observerApproved.id
  const later = await callRoute(eventsRoute, { url: '/api/auto-approve/events?sessionId=' + encodeURIComponent(session.id) + '&since=' + since })
  assert.equal(later.code, 200)
  assert.ok(later.json.events.every((ev) => ev.id > since))
  assert.ok(later.json.total < json.total)
}

console.log('PASS: record-all suite — std:timer migration, non-auto approval recording (allowed/rejected/cancelled/unavailable/throw/displayReason/preset lookup failure/aborted), auto-approve regression, events API visibility')
rmSync(TEST_HOME, { recursive: true, force: true })
