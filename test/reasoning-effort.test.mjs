// Regression tests for judge reasoning-effort selection:
// - catalog carries each model's advertised reasoning efforts and default effort;
// - judgeSelection saves model + effort atomically and validates effort against the target model;
// - judge requests pass explicit reasoningEffort, omit maxTokens for non-off thinking tiers, keep 256 otherwise;
// - switching models via judgeModel resets unsupported explicit effort.
import { mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Readable } from 'node:stream'
import assert from 'node:assert/strict'

const HERE = fileURLToPath(new URL('.', import.meta.url))
const ROOT = fileURLToPath(new URL('../', import.meta.url))
const TEST_HOME = join(HERE, 'test-home-reasoning')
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
assert.equal(readAllow().judgeReasoningEffort, null, 'default config must follow the model default effort')

let nextOutcome = 'unavailable'
let nextCalls = 0
const llmRequests = []
const routes = new Map()
const delivered = []
let approvalHandler = null

const catalogFixture = {
  groups: [
    {
      id: 'workbuddy', name: 'WorkBuddy', models: [
        {
          id: 'reason-flash', name: 'Reason Flash',
          reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'medium', name: 'Medium' }, { id: 'high', name: 'High' }], defaultEffort: 'high' },
        },
        { id: 'plain', name: 'Plain Model' },
      ],
    },
    {
      id: 'openrouter', name: 'OpenRouter', models: [
        {
          id: 'pi-model', name: 'Pi Model', description: '可调推理档位',
          reasoning: { efforts: [{ id: 'off', name: 'Off' }, { id: 'low', name: 'Low' }, { id: 'high', name: 'High' }], defaultEffort: 'off' },
        },
      ],
    },
  ],
  failures: [],
  default: { provider: 'workbuddy', model: 'reason-flash' },
}

const ctx = {
  permissionPresets: { current() { return 'auto-approve' } },
  llm: {
    stream(options) {
      llmRequests.push(options)
      return (async function* () {
        yield { type: 'text-delta', text: 'SAFE' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
    listProviders() { return [] },
    async listModels() { return [] },
  },
  get(name) {
    if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'workbuddy', model: 'reason-flash' }) }
    if (name === 'modelController') return { catalog: async () => catalogFixture }
    if (name === 'agents') return { get(sessionId) { return { followup(msg) { delivered.push({ sessionId, msg }) } } } }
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

const session = { id: 'reasoning-test-session', header: { cwd: TEST_HOME } }
const req = () => ({ agent: { session }, toolName: 'write_file', reason: 'escalate sandbox to danger-full-access: write a scratch note in the project folder' })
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
async function runJudge() {
  llmRequests.length = 0
  nextOutcome = 'unavailable'; nextCalls = 0
  const out = await approvalHandler(req(), next)
  assert.equal(out, 'allowed-once')
  assert.equal(nextCalls, 0)
  assert.equal(llmRequests.length, 1)
  return llmRequests[0]
}
const modelsRoute = routes.get('/api/auto-approve/models')
const rules = routes.get('/api/auto-approve/rules')

// ── client source-level checks for the reasoning dropdown ──
{
  const client = readFileSync(join(ROOT, 'client.js'), 'utf8')
  assert.match(client, /'推理档位'/, 'reasoning effort control copy missing')
  assert.match(client, /ag-set-reasoning-select/, 'reasoning effort select class missing')
  assert.match(client, /跟随模型默认档位/, 'follow-model-default option copy missing')
  assert.match(client, /judgeReasoningEffort/, 'client must read/write judgeReasoningEffort')
  assert.match(client, /kind: 'judgeSelection'/, 'client must save model and effort together')
  assert.match(client, /setEffortChoice\('__default__'\)/, 'changing model must reset effort selection to model default')
  assert.match(client, /当前所选模型未公布可选推理档位/, 'models without reasoning metadata need an explanatory note')
}

// ── 1. Catalog exposes reasoning efforts/default from modelController.catalog() ──
let r = await callRoute(modelsRoute)
assert.equal(r.code, 200); assert.equal(r.json.ok, true)
assert.equal(r.json.reasoningEffort, null)
const wb = r.json.providers.find((p) => p.id === 'workbuddy')
const or = r.json.providers.find((p) => p.id === 'openrouter')
const reasonFlash = wb.models.find((m) => m.id === 'reason-flash')
const plain = wb.models.find((m) => m.id === 'plain')
const piModel = or.models.find((m) => m.id === 'pi-model')
assert.deepEqual(reasonFlash.reasoning.efforts.map((e) => e.id), ['low', 'medium', 'high'])
assert.equal(reasonFlash.reasoning.defaultEffort, 'high')
assert.equal('reasoning' in plain, false, 'models without reasoning metadata must not advertise efforts')
assert.deepEqual(piModel.reasoning.efforts.map((e) => e.id), ['off', 'low', 'high'])
assert.equal(piModel.reasoning.defaultEffort, 'off')
r = await callRoute(rules)
assert.equal(r.json.config.judgeReasoningEffort, null)

// ── 2. Follow global default model + explicit effort ──
r = await callRoute(rules, { method: 'POST', body: { op: 'set', kind: 'judgeSelection', value: { model: null, reasoningEffort: 'high' } } })
assert.equal(r.code, 200); assert.equal(r.json.ok, true)
assert.deepEqual(r.json.value, { model: null, reasoningEffort: 'high' })
assert.equal(readAllow().judgeModel, null); assert.equal(readAllow().judgeReasoningEffort, 'high')
let sent = await runJudge()
assert.equal(sent.provider, 'workbuddy'); assert.equal(sent.model, 'reason-flash')
assert.equal(sent.reasoningEffort, 'high')
assert.equal('maxTokens' in sent, false, 'non-off thinking effort should not be capped at 256 output tokens')
assert.match(audit(), /CONFIG\s+judgeSelection → 跟随全局默认模型 · 推理档位=high/)

// unsupported tier for global default model is rejected atomically
const savedBefore = readFileSync(allowPath, 'utf8')
r = await callRoute(rules, { method: 'POST', body: { op: 'set', kind: 'judgeSelection', value: { model: null, reasoningEffort: 'max' } } })
assert.equal(r.code, 400); assert.match(r.json.error, /不被当前模型支持/)
assert.equal(readFileSync(allowPath, 'utf8'), savedBefore, 'rejected effort must not change config')

// ── 3. Explicit model + supported tier across providers ──
r = await callRoute(rules, { method: 'POST', body: { op: 'set', kind: 'judgeSelection', value: { model: { provider: 'openrouter', model: 'pi-model' }, reasoningEffort: 'medium' } } })
assert.equal(r.code, 400, 'medium is not advertised for pi-model')
r = await callRoute(rules, { method: 'POST', body: { op: 'set', kind: 'judgeSelection', value: { model: { provider: 'openrouter', model: 'pi-model' }, reasoningEffort: 'low' } } })
assert.equal(r.code, 200); assert.equal(r.json.ok, true)
assert.deepEqual(readAllow().judgeModel, { provider: 'openrouter', model: 'pi-model' })
assert.equal(readAllow().judgeReasoningEffort, 'low')
sent = await runJudge()
assert.equal(sent.provider, 'openrouter'); assert.equal(sent.model, 'pi-model')
assert.equal(sent.reasoningEffort, 'low')
assert.equal('maxTokens' in sent, false)
r = await callRoute(modelsRoute)
assert.deepEqual(r.json.current, { provider: 'openrouter', model: 'pi-model' })
assert.equal(r.json.reasoningEffort, 'low')

// ── 4. Explicit off keeps the 256 token cap and is passed through ──
r = await callRoute(rules, { method: 'POST', body: { op: 'set', kind: 'judgeSelection', value: { model: { provider: 'openrouter', model: 'pi-model' }, reasoningEffort: 'off' } } })
assert.equal(r.code, 200)
sent = await runJudge()
assert.equal(sent.reasoningEffort, 'off')
assert.equal(sent.maxTokens, 256)

// ── 5. Follow model default → plugin sends no reasoningEffort field (DSH decides model default) ──
r = await callRoute(rules, { method: 'POST', body: { op: 'set', kind: 'judgeSelection', value: { model: { provider: 'openrouter', model: 'pi-model' }, reasoningEffort: null } } })
assert.equal(r.code, 200); assert.equal(readAllow().judgeReasoningEffort, null)
sent = await runJudge()
assert.equal('reasoningEffort' in sent, false, 'null effort must let DSH/adapter apply the model default')
assert.equal(sent.maxTokens, 256)
// 'default' alias also means follow model default
r = await callRoute(rules, { method: 'POST', body: { op: 'set', kind: 'judgeSelection', value: { model: { provider: 'openrouter', model: 'pi-model' }, reasoningEffort: 'default' } } })
assert.equal(r.code, 200); assert.equal(r.json.value.reasoningEffort, null)

// ── 6. Validation: malformed effort, effort on non-reasoning model, wrong op/origin, invalid model ──
r = await callRoute(rules, { method: 'POST', body: { op: 'set', kind: 'judgeSelection', value: { model: { provider: 'workbuddy', model: 'reason-flash' }, reasoningEffort: 123 } } })
assert.equal(r.code, 400); assert.match(r.json.error, /judgeReasoningEffort 必须是字符串/)
r = await callRoute(rules, { method: 'POST', body: { op: 'set', kind: 'judgeSelection', value: { model: { provider: 'workbuddy', model: 'plain' }, reasoningEffort: 'high' } } })
assert.equal(r.code, 400); assert.match(r.json.error, /没有公布可选推理档位/)
r = await callRoute(rules, { method: 'POST', body: { op: 'set', kind: 'judgeSelection', value: { model: { provider: 'workbuddy', model: 'no-such-model' }, reasoningEffort: null } } })
assert.equal(r.code, 400); assert.match(r.json.error, /不在当前可用模型目录/)
r = await callRoute(rules, { method: 'POST', body: { op: 'remove', kind: 'judgeSelection', value: null } })
assert.equal(r.code, 400); assert.match(r.json.error, /使用 set 操作/)
r = await callRoute(rules, { method: 'POST', headers: { origin: 'https://evil.example', host: '127.0.0.1:6180' }, body: { op: 'set', kind: 'judgeSelection', value: { model: null, reasoningEffort: 'low' } } })
assert.equal(r.code, 403)
r = await callRoute(rules, { method: 'POST', body: { op: 'set', kind: 'judgeSelection', value: null } })
assert.equal(r.code, 400); assert.match(r.json.error, /judgeSelection 必须是对象/)
// config remained the last valid selection (pi-model + default effort)
assert.deepEqual(readAllow().judgeModel, { provider: 'openrouter', model: 'pi-model' })
assert.equal(readAllow().judgeReasoningEffort, null)

// ── 7. Changing judgeModel: unsupported explicit effort is reset to model default; supported effort is kept ──
r = await callRoute(rules, { method: 'POST', body: { op: 'set', kind: 'judgeSelection', value: { model: { provider: 'workbuddy', model: 'reason-flash' }, reasoningEffort: 'high' } } })
assert.equal(r.code, 200)
// reason-flash supports high; pi-model also supports high → switching via legacy judgeModel keeps high
r = await callRoute(rules, { method: 'POST', body: { op: 'set', kind: 'judgeModel', value: { provider: 'openrouter', model: 'pi-model' } } })
assert.equal(r.code, 200); assert.equal(r.json.reasoningEffortReset, false); assert.equal(r.json.reasoningEffort, 'high')
assert.equal(readAllow().judgeReasoningEffort, 'high')
// switch to a model without reasoning metadata → explicit effort resets to null
r = await callRoute(rules, { method: 'POST', body: { op: 'set', kind: 'judgeModel', value: { provider: 'workbuddy', model: 'plain' } } })
assert.equal(r.code, 200); assert.equal(r.json.reasoningEffortReset, true); assert.equal(r.json.reasoningEffort, null)
assert.deepEqual(readAllow().judgeModel, { provider: 'workbuddy', model: 'plain' })
assert.equal(readAllow().judgeReasoningEffort, null)
sent = await runJudge()
assert.equal(sent.model, 'plain'); assert.equal('reasoningEffort' in sent, false)
assert.match(audit(), /推理档位重置为模型默认/)
// unrelated rule writes preserve both model and effort
r = await callRoute(rules, { method: 'POST', body: { op: 'set', kind: 'judgeSelection', value: { model: { provider: 'workbuddy', model: 'reason-flash' }, reasoningEffort: 'medium' } } })
assert.equal(r.code, 200)
r = await callRoute(rules, { method: 'POST', body: { op: 'add', kind: 'denyKeywords', value: 'reasoning-test-keyword' } })
assert.equal(r.code, 200)
assert.deepEqual(readAllow().judgeModel, { provider: 'workbuddy', model: 'reason-flash' })
assert.equal(readAllow().judgeReasoningEffort, 'medium')

console.log('PASS: reasoning-effort suite — catalog metadata, atomic model+effort save, validation, request reasoningEffort/maxTokens behavior, reset on unsupported model switch, client dropdown assertions')
rmSync(TEST_HOME, { recursive: true, force: true })
