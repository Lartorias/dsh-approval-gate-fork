// Regression test for the dsh-approval-auto host module.
// Runs entirely against a temporary DSH_HOME and a mock Cordis context.
import { mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'

const HERE = fileURLToPath(new URL('.', import.meta.url))
const TEST_HOME = join(HERE, 'test-home')
rmSync(TEST_HOME, { recursive: true, force: true })
mkdirSync(TEST_HOME, { recursive: true })
process.env.DSH_HOME = TEST_HOME
process.env.DSH_PROFILE = 'desktop'
process.env.DSH_PROFILE_DIR = join(TEST_HOME, 'profiles', 'desktop')
mkdirSync(process.env.DSH_PROFILE_DIR, { recursive: true })
writeFileSync(join(process.env.DSH_PROFILE_DIR, 'cordis.patch.yml'), '[]\n', 'utf8')

const ROOT = fileURLToPath(new URL('../', import.meta.url))
const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
assert.equal(manifest.name, 'dsh-approval-auto')
assert.equal(manifest.version, '1.0.3')
assert.equal(manifest.engines && manifest.engines.dsh, '^0.4.0-alpha.2', 'engines.dsh must declare the supported DSH range')
assert.equal(manifest.dsh.bundle.patch, './cordis.patch.yml')
const patch = readFileSync(join(ROOT, 'cordis.patch.yml'), 'utf8')
assert.match(patch, /id:\s*dsh-approval-auto/)
assert.match(patch, /name:\s*['"]dsh-approval-auto['"]/)
const client = readFileSync(join(ROOT, 'client.js'), 'utf8')
assert.match(client, /id:\s*['"]dsh-approval-auto['"]/, 'client factory id must equal the package name')

const plugin = (await import(new URL('../src/index.mjs', import.meta.url).href)).default
const DATA = join(TEST_HOME, 'auto-approve')

let currentPreset = 'auto-approve'
let catalogHasAuto = true
let nextOutcome = 'unavailable'
let nextCalls = 0
let llmMode = 'safe'
const llmRequests = []
const presetArgs = []
const routes = new Map()
let approvalHandler = null

const ctx = {
  permissionPresets: {
    current(session) {
      presetArgs.push(session)
      return currentPreset
    },
    catalog() {
      return { options: [{ value: 'read-only' }, { value: 'workspace-write' }, { value: 'danger-full-access' }, ...(catalogHasAuto ? [{ value: 'auto-approve' }] : [])] }
    },
  },
  llm: {
    stream(options) {
      llmRequests.push(options)
      return (async function* () {
        if (llmMode === 'throw') throw new Error('mock model unavailable')
        yield { type: 'text-delta', text: llmMode === 'safe' ? 'SAFE' : 'RISKY:neutral' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  },
  get(name) {
    if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'workbuddy', model: 'deepseek-v4.1-flash' }) }
    return undefined
  },
  timeout(ms) {
    return new Promise((resolve) => {
      const t = setTimeout(() => resolve('timeout'), ms)
      t.unref?.()
    })
  },
  webServer: {
    register(route) {
      routes.set(route.path, route)
      return () => {}
    },
  },
  effect(fn) {
    return fn()
  },
  on(name, fn) {
    if (name === 'approval/request') approvalHandler = fn
    return () => {}
  },
}

plugin.apply(ctx)
assert.equal(typeof approvalHandler, 'function', 'approval/request listener registered')
assert.deepEqual([...routes.keys()].sort(), [
  '/api/auto-approve/diff', '/api/auto-approve/events', '/api/auto-approve/revert',
  '/api/auto-approve/rules', '/api/auto-approve/setup', '/api/auto-approve/snapshots-clear',
  '/api/auto-approve/snapshots-stats', '/api/auto-approve/turn-grant', '/api/auto-approve/models',
].sort(), 'plugin API routes registered')

const session = { id: 'test-session', header: { cwd: TEST_HOME } }
const req = (toolName, mode, justification) => ({ agent: { session }, toolName, reason: `escalate sandbox to ${mode}: ${justification}` })
const next = async () => { nextCalls++; return nextOutcome }
const events = () => existsSync(join(DATA, 'events.jsonl')) ? readFileSync(join(DATA, 'events.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : []
const audit = () => existsSync(join(DATA, 'audit.log')) ? readFileSync(join(DATA, 'audit.log'), 'utf8') : ''

// 1. auto-approve + normal workspace-write escalation: deterministic allow by default rule, no human prompt.
currentPreset = 'auto-approve'
nextOutcome = 'unavailable'
nextCalls = 0
let out = await approvalHandler(req('write_file', 'workspace-write', 'write notes.md inside the workspace'), next)
assert.equal(out, 'allowed-once')
assert.equal(nextCalls, 0)
assert.equal(presetArgs.at(-1), session, 'session object is passed to permissionPresets.current')
assert.equal(events().at(-1).kind, 'auto')
assert.equal(events().at(-1).verdict, 'rule')
assert.match(audit(), /ALLOW\s+write_file mode=workspace-write \(rule:/)

// 2. auto-approve + risky danger-full-access request: mocked Flash says SAFE, allowed and recorded.
const allowPath = join(DATA, 'allowlist.json')
const base = JSON.parse(readFileSync(allowPath, 'utf8'))
writeFileSync(allowPath, JSON.stringify({ ...base, allowRules: [] }, null, 2), 'utf8')
nextCalls = 0
out = await approvalHandler(req('write_file', 'danger-full-access', 'write a scratch file under the project build folder'), next)
assert.equal(out, 'allowed-once')
assert.equal(nextCalls, 0)
assert.equal(llmRequests.at(-1).provider, 'workbuddy')
assert.equal(llmRequests.at(-1).model, 'deepseek-v4.1-flash')
assert.equal('reasoningEffort' in llmRequests.at(-1), false, 'must not force a reasoning tier unsupported by the selected model')
assert.equal(events().at(-1).verdict, 'flash-safe')

// 3. Flash failure must fail closed to the human answerer and be recorded.
llmMode = 'throw'
nextOutcome = 'unavailable'
nextCalls = 0
out = await approvalHandler(req('write_file', 'danger-full-access', 'write outside workspace'), next)
assert.equal(out, 'unavailable')
assert.equal(nextCalls, 1)
assert.equal(events().at(-1).kind, 'manual-closed')
assert.equal(events().at(-1).outcome, 'unavailable')
assert.equal(events().at(-1).path, 'flash-failed')
assert.match(audit(), /FAILED\s+write_file/)

// 4. Dangerous keyword must never be auto-approved.
llmMode = 'safe'
nextOutcome = 'rejected'
nextCalls = 0
const llmCallsBeforeDeny = llmRequests.length
out = await approvalHandler(req('run_command', 'danger-full-access', 'rm -rf build-old'), next)
assert.equal(out, 'rejected')
assert.equal(nextCalls, 1)
assert.equal(llmRequests.length, llmCallsBeforeDeny, 'deny layer must run before any model call')
assert.equal(events().at(-1).kind, 'manual-rejected')
assert.match(audit(), /DENY\s+run_command/)

// 5. Other permission presets are left to the native approval path (no flash/auto decision),
//    but their manual approval outcome is still recorded for the history page.
currentPreset = 'workspace-write'
nextOutcome = 'allowed-once'
nextCalls = 0
const before = events().length
const llmBeforeOther = llmRequests.length
out = await approvalHandler(req('write_file', 'workspace-write', 'ordinary request under native workspace-write'), next)
assert.equal(out, 'allowed-once')
assert.equal(nextCalls, 1)
assert.equal(llmRequests.length, llmBeforeOther, 'other presets must not invoke the flash judge')
assert.equal(events().length, before + 2)
assert.equal(events().at(-2).kind, 'manual-pending')
assert.equal(events().at(-1).kind, 'manual-approved')
assert.equal(events().at(-1).path, 'preset:workspace-write')
assert.equal(events().at(-1).preset, 'workspace-write')

// 6. Setup state reads the live permission catalog; the setup API never writes the profile file anymore.
const setupRoute = routes.get('/api/auto-approve/setup')
let responseBody = ''
await setupRoute.handler({ method: 'GET' }, { writeHead() {}, end(s) { responseBody += s || '' } })
const setup = JSON.parse(responseBody)
assert.equal(setup.configured, true)
assert.equal(setup.source, 'permission-catalog')
assert.equal(setup.patchPath, join(process.env.DSH_PROFILE_DIR, 'cordis.patch.yml'))
catalogHasAuto = false
responseBody = ''
await setupRoute.handler({ method: 'GET' }, { writeHead() {}, end(s) { responseBody += s || '' } })
assert.equal(JSON.parse(responseBody).configured, false)
const patchFile = join(process.env.DSH_PROFILE_DIR, 'cordis.patch.yml')
const patchBefore = readFileSync(patchFile, 'utf8')
responseBody = ''
await setupRoute.handler({ method: 'POST', headers: {} }, { writeHead() {}, end(s) { responseBody += s || '' } })
const legacyAction = JSON.parse(responseBody)
assert.equal(legacyAction.ok, true)
assert.equal(legacyAction.configured, false)
assert.equal(readFileSync(patchFile, 'utf8'), patchBefore, 'setup API must not modify profile cordis.patch.yml')
catalogHasAuto = true
responseBody = ''
await setupRoute.handler({ method: 'GET' }, { writeHead() {}, end(s) { responseBody += s || '' } })
assert.equal(JSON.parse(responseBody).configured, true)

console.log('PASS: 6 regression scenarios; temp home =', TEST_HOME)
console.log('events recorded =', events().length, '; audit lines =', audit().trim().split('\n').length)
