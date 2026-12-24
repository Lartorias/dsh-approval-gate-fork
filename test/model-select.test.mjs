// Regression tests for the judge-model setting:
// model catalog endpoint, saving/validating judgeModel in allowlist.json, actually using the selected
// model for approval requests, resetting to follow the global default, and client dropdown assertions.
import { mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Readable } from 'node:stream'
import assert from 'node:assert/strict'

const HERE = fileURLToPath(new URL('.', import.meta.url))
const ROOT = fileURLToPath(new URL('../', import.meta.url))
const TEST_HOME = join(HERE, 'test-home-model-select')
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
const readAllow = () => JSON.parse(readFileSync(allowPath, 'utf8'))
const audit = () => existsSync(join(DATA, 'audit.log')) ? readFileSync(join(DATA, 'audit.log'), 'utf8') : ''
{
  const cfg = readAllow()
  cfg.allowRules = []
  cfg.learning = { enabled: false }
  writeFileSync(allowPath, JSON.stringify(cfg, null, 2) + '\n', 'utf8')
}
assert.equal(readAllow().judgeModel, null, 'default config must follow the global default model')

let currentPreset = 'auto-approve'
let nextOutcome = 'unavailable'
let nextCalls = 0
let llmScript = null
const llmRequests = []
const routes = new Map()
let approvalHandler = null
let modelControllerCatalog = null

const textScript = (text) => () => (async function* () {
  yield { type: 'text-delta', text }
  yield { type: 'finish', reason: { kind: 'stop' } }
})()
llmScript = textScript('SAFE')

const ctx = {
  permissionPresets: { current() { return currentPreset } },
  llm: {
    stream(options) { llmRequests.push(options); return llmScript(options) },
    listProviders() {
      return [
        { id: 'workbuddy', name: 'WorkBuddy' },
        { id: 'deepseek-official', name: 'DeepSeek Official' },
        { id: 'broken', name: 'Broken Provider' },
      ]
    },
    async listModels(provider) {
      if (provider === 'workbuddy') return [
        { provider: 'workbuddy', id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash' },
        { provider: 'workbuddy', id: 'glm-5', name: 'GLM-5', description: '快速模型' },
      ]
      if (provider === 'deepseek-official') return [
        { provider: 'deepseek-official', id: 'deepseek-v4-flash', name: 'DeepSeek V4 Flash' },
      ]
      throw new Error('catalog endpoint offline')
    },
  },
  get(name) {
    if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'workbuddy', model: 'deepseek-v4.1-flash' }) }
    if (name === 'modelController' && modelControllerCatalog) return { catalog: async () => modelControllerCatalog }
    return undefined
  },
  timeout(ms) { return new Promise((resolve) => { const t = setTimeout(() => resolve('timeout'), ms); t.unref?.() }) },
  webServer: { register(route) { routes.set(route.path, route); return () => {} } },
  effect(fn) { return fn() },
  on(name, fn) {
    if (name === 'approval/request') approvalHandler = fn
    return () => {}
  },
}
plugin.apply(ctx)
assert.equal(typeof approvalHandler, 'function')

const session = { id: 'model-test-session', header: { cwd: TEST_HOME } }
const req = (toolName, mode, justification) => ({ agent: { session }, toolName, reason: `escalate sandbox to ${mode}: ${justification}` })
const next = async () => { nextCalls++; return nextOutcome }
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
async function judgeOnceWithScript(script) {
  llmScript = script
  nextOutcome = 'unavailable'; nextCalls = 0
  llmRequests.length = 0
  return approvalHandler(req('write_file', 'danger-full-access', 'write a scratch note in the project folder'), next)
}
const modelKey = (p, m) => JSON.stringify([p, m])

// ── client source-level checks for the dropdown UI ──
{
  const client = readFileSync(join(ROOT, 'client.js'), 'utf8')
  assert.match(client, /'判定模型'/, 'settings card title missing')
  assert.match(client, /\/api\/auto-approve\/models/, 'client must fetch the model catalog endpoint')
  assert.match(client, /React\.createElement\('select',\s*\{[^}]*aria-label': '判定模型'/s, 'model <select> control missing')
  assert.match(client, /跟随全局默认模型/, 'follow-global option copy missing')
  assert.match(client, /保存模型/, 'save-model button missing')
  assert.match(client, /刷新模型目录/, 'refresh-catalog button missing')
  assert.match(client, /React\.createElement\('optgroup'/, 'models should be grouped by provider')
  assert.match(client, /op: 'set', kind: 'judgeSelection'/, 'client must save model + reasoning effort via judgeSelection config op')
}

// ── 1. Model catalog endpoint returns providers grouped models, default and current selection ──
const modelsRoute = routes.get('/api/auto-approve/models')
assert.ok(modelsRoute, 'models route must be registered')
let r = await callRoute(modelsRoute)
assert.equal(r.code, 200); assert.equal(r.json.ok, true)
assert.deepEqual(r.json.defaultModel, { provider: 'workbuddy', model: 'deepseek-v4.1-flash' })
assert.equal(r.json.current, null)
const wb = r.json.providers.find((p) => p.id === 'workbuddy')
const ds = r.json.providers.find((p) => p.id === 'deepseek-official')
const broken = r.json.providers.find((p) => p.id === 'broken')
assert.equal(wb.name, 'WorkBuddy')
assert.deepEqual(wb.models.map((m) => m.id), ['deepseek-v4.1-flash', 'glm-5'])
assert.equal(wb.models[1].description, '快速模型')
assert.deepEqual(ds.models.map((m) => m.id), ['deepseek-v4-flash'])
assert.equal(broken.error, 'catalog endpoint offline', 'one failing provider should not fail the whole catalog')
assert.deepEqual(broken.models, [])
r = await callRoute(modelsRoute, { method: 'POST', body: {} })
assert.equal(r.code, 405)
// rules snapshot exposes null judgeModel by default
const rules = routes.get('/api/auto-approve/rules')
r = await callRoute(rules)
assert.equal(r.json.config.judgeModel, null)

// ── 2. No selection → judge follows global default model ──
let out = await judgeOnceWithScript(textScript('SAFE'))
assert.equal(out, 'allowed-once'); assert.equal(nextCalls, 0)
assert.equal(llmRequests.length, 1)
assert.equal(llmRequests[0].provider, 'workbuddy')
assert.equal(llmRequests[0].model, 'deepseek-v4.1-flash')

// ── 3. Save a catalog model → persisted and used for actual judge request ──
r = await callRoute(rules, { method: 'POST', body: { op: 'set', kind: 'judgeModel', value: { provider: 'deepseek-official', model: 'deepseek-v4-flash' } } })
assert.equal(r.code, 200); assert.equal(r.json.ok, true)
assert.deepEqual(r.json.value, { provider: 'deepseek-official', model: 'deepseek-v4-flash' })
assert.deepEqual(readAllow().judgeModel, { provider: 'deepseek-official', model: 'deepseek-v4-flash' })
assert.ok(existsSync(allowPath + '.bak'), 'config write must keep a backup')
assert.match(audit(), /CONFIG\s+judgeModel → deepseek-official\/deepseek-v4-flash/)
r = await callRoute(rules)
assert.deepEqual(r.json.config.judgeModel, { provider: 'deepseek-official', model: 'deepseek-v4-flash' })
r = await callRoute(modelsRoute)
assert.deepEqual(r.json.current, { provider: 'deepseek-official', model: 'deepseek-v4-flash' })

out = await judgeOnceWithScript(textScript('SAFE'))
assert.equal(out, 'allowed-once')
assert.equal(llmRequests.length, 1)
assert.equal(llmRequests[0].provider, 'deepseek-official')
assert.equal(llmRequests[0].model, 'deepseek-v4-flash')

// a second allowed model in another provider (same provider group, custom id)
r = await callRoute(rules, { method: 'POST', body: { op: 'set', kind: 'judgeModel', value: { provider: 'workbuddy', model: 'glm-5' } } })
assert.equal(r.code, 200)
out = await judgeOnceWithScript(textScript('RISKY:credential'))
assert.equal(out, 'unavailable'); assert.equal(nextCalls, 1, 'hard-risk handling still applies with custom judge model')
assert.equal(llmRequests[0].provider, 'workbuddy'); assert.equal(llmRequests[0].model, 'glm-5')

// ── 4. Validation: unknown model/provider, malformed shapes, wrong origin, wrong op ──
r = await callRoute(rules, { method: 'POST', body: { op: 'set', kind: 'judgeModel', value: { provider: 'workbuddy', model: 'not-a-real-model' } } })
assert.equal(r.code, 400); assert.match(r.json.error, /不在当前可用模型目录/)
assert.deepEqual(readAllow().judgeModel, { provider: 'workbuddy', model: 'glm-5' }, 'failed validation must not change config')
r = await callRoute(rules, { method: 'POST', body: { op: 'set', kind: 'judgeModel', value: { provider: 'unknown-provider', model: 'x' } } })
assert.equal(r.code, 400); assert.match(r.json.error, /未知的模型提供方/)
r = await callRoute(rules, { method: 'POST', body: { op: 'set', kind: 'judgeModel', value: { provider: 'broken', model: 'x' } } })
assert.equal(r.code, 400); assert.match(r.json.error, /不在当前可用模型目录/)
r = await callRoute(rules, { method: 'POST', body: { op: 'set', kind: 'judgeModel', value: 'workbuddy/glm-5' } })
assert.equal(r.code, 400); assert.match(r.json.error, /judgeModel 必须是/)
r = await callRoute(rules, { method: 'POST', body: { op: 'remove', kind: 'judgeModel', value: null } })
assert.equal(r.code, 400); assert.match(r.json.error, /使用 set 操作/)
r = await callRoute(rules, { method: 'POST', headers: { origin: 'https://evil.example', host: '127.0.0.1:6180' }, body: { op: 'set', kind: 'judgeModel', value: null } })
assert.equal(r.code, 403)
assert.deepEqual(readAllow().judgeModel, { provider: 'workbuddy', model: 'glm-5' }, 'rejected requests must not change config')

// ── 5. Reset to null → follows global default again ──
r = await callRoute(rules, { method: 'POST', body: { op: 'set', kind: 'judgeModel', value: null } })
assert.equal(r.code, 200); assert.equal(r.json.ok, true); assert.equal(r.json.value, null)
assert.equal(readAllow().judgeModel, null)
assert.match(audit(), /CONFIG\s+judgeModel → 跟随全局默认模型/)
out = await judgeOnceWithScript(textScript('SAFE'))
assert.equal(out, 'allowed-once')
assert.equal(llmRequests[0].provider, 'workbuddy')
assert.equal(llmRequests[0].model, 'deepseek-v4.1-flash')
// empty string / "global" are accepted as reset aliases
r = await callRoute(rules, { method: 'POST', body: { op: 'set', kind: 'judgeModel', value: { provider: 'workbuddy', model: 'glm-5' } } })
assert.equal(r.code, 200)
r = await callRoute(rules, { method: 'POST', body: { op: 'set', kind: 'judgeModel', value: 'global' } })
assert.equal(r.code, 200); assert.equal(r.json.value, null)

// ── 6. Config file with judgeModel survives reloads/restarts and other rule operations keep it ──
{
  const cfg = readAllow()
  cfg.judgeModel = { provider: 'workbuddy', model: 'glm-5' }
  writeFileSync(allowPath, JSON.stringify(cfg, null, 2) + '\n', 'utf8')
}
r = await callRoute(rules, { method: 'POST', body: { op: 'add', kind: 'denyKeywords', value: 'model-select-extra-keyword' } })
assert.equal(r.code, 200)
assert.deepEqual(readAllow().judgeModel, { provider: 'workbuddy', model: 'glm-5' }, 'unrelated rule writes must preserve judgeModel')
out = await judgeOnceWithScript(textScript('SAFE'))
assert.equal(out, 'allowed-once')
assert.equal(llmRequests[0].provider, 'workbuddy'); assert.equal(llmRequests[0].model, 'glm-5')
r = await callRoute(modelsRoute)
assert.deepEqual(r.json.current, { provider: 'workbuddy', model: 'glm-5' })

// ── 7. Primary source is the host's modelController.catalog() (same catalog as the DSH model selector) ──
modelControllerCatalog = {
  groups: [
    { id: 'mc-primary', name: '模型菜单提供方', models: [{ id: 'm1', name: 'Model One', description: '来自 modelController' }] },
    { id: 'empty-group', name: 'Empty Group', models: [] },
  ],
  failures: [{ id: 'bad-provider', name: '坏提供方', message: 'catalog timeout' }],
  default: { provider: 'mc-primary', model: 'm1' },
}
r = await callRoute(modelsRoute)
assert.equal(r.code, 200); assert.equal(r.json.ok, true)
assert.equal(r.json.source, 'modelController.catalog', 'must prefer the same catalog projection as the DSH model selector')
assert.deepEqual(r.json.defaultModel, { provider: 'mc-primary', model: 'm1' })
assert.equal(r.json.providers.some((p) => p.id === 'empty-group'), false, 'empty groups are filtered like the native selector')
assert.deepEqual(r.json.providers.find((p) => p.id === 'mc-primary').models, [
  { provider: 'mc-primary', id: 'm1', name: 'Model One', description: '来自 modelController' },
])
assert.equal(r.json.providers.find((p) => p.id === 'bad-provider').error, 'catalog timeout')
// selection validation and resolution also use the primary catalog
r = await callRoute(rules, { method: 'POST', body: { op: 'set', kind: 'judgeModel', value: { provider: 'mc-primary', model: 'm1' } } })
assert.equal(r.code, 200); assert.equal(r.json.ok, true)
assert.deepEqual(readAllow().judgeModel, { provider: 'mc-primary', model: 'm1' })
out = await judgeOnceWithScript(textScript('SAFE'))
assert.equal(out, 'allowed-once')
assert.equal(llmRequests[0].provider, 'mc-primary'); assert.equal(llmRequests[0].model, 'm1')
r = await callRoute(rules, { method: 'POST', body: { op: 'set', kind: 'judgeModel', value: { provider: 'workbuddy', model: 'glm-5' } } })
assert.equal(r.code, 400, 'models outside the primary modelController catalog must be rejected even if the raw llm mock lists them')

console.log('PASS: model-select suite — catalog endpoint, provider groups, modelController primary source, save/validate, actual judge request switching, reset to global default, unrelated writes preserve selection')
rmSync(TEST_HOME, { recursive: true, force: true })
