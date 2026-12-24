// Hardening regression tests: persistent JSON stores must never overwrite damaged data with defaults.
// Each case runs against its own temporary DSH_HOME and imports a fresh module instance.
import { mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Readable } from 'node:stream'
import assert from 'node:assert/strict'

const HERE = fileURLToPath(new URL('.', import.meta.url))
const SRC = new URL('../src/index.mjs', import.meta.url)
const ROOT = join(HERE, 'test-home-config')
rmSync(ROOT, { recursive: true, force: true })

function prepareHome(name) {
  const home = join(ROOT, name)
  const data = join(home, 'auto-approve')
  const profile = join(home, 'profiles', 'desktop')
  mkdirSync(data, { recursive: true })
  mkdirSync(profile, { recursive: true })
  writeFileSync(join(profile, 'cordis.patch.yml'), '[]\n', 'utf8')
  return { home, data, profile, allowlist: join(data, 'allowlist.json'), learning: join(data, 'learning.json') }
}
function activateEnv(paths) {
  process.env.DSH_HOME = paths.home
  process.env.DSH_PROFILE = 'desktop'
  process.env.DSH_PROFILE_DIR = paths.profile
}
function mockCtx() {
  const routes = new Map()
  const ctx = {
    llm: {},
    permissionPresets: { current: () => 'workspace-write' },
    get: () => undefined,
    webServer: { register(route) { routes.set(route.path, route); return () => {} } },
    effect(fn) { return fn() },
    on() { return () => {} },
    timeout(ms) { return new Promise((r) => setTimeout(r, ms).unref?.()) },
  }
  return { ctx, routes }
}
async function callRoute(route, { method = 'GET', url, body, headers = {} } = {}) {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body), 'utf8')])
  req.method = method
  req.url = url || route.path
  req.headers = headers
  const res = {
    code: 0,
    raw: '',
    writeHead(code) { this.code = code },
    end(s) { this.raw += s || '' },
  }
  await route.handler(req, res)
  let json = null
  try { json = JSON.parse(res.raw) } catch { /* not json */ }
  return { code: res.code, json, raw: res.raw }
}
const validConfig = (extra = {}) => ({
  version: 3,
  denyKeywords: ['custom-from-backup', 'rm -rf'],
  allowRules: [],
  denyRules: [],
  hardCategories: ['deletion', 'credential', 'remote', 'system', 'bulk'],
  riskyThreshold: 4,
  judgeTimeoutMs: 12000,
  learning: { enabled: true },
  ...extra,
})

let caseNo = 0
try {
  // ── Case 1: damaged config with no backup → keep original bytes, run read-only, refuse writes ──
  {
    const paths = prepareHome('corrupt-no-backup')
    activateEnv(paths)
    const broken = '{"version":3,"denyKeywords":["custom-danger"],"allowRules":['
    writeFileSync(paths.allowlist, broken, 'utf8')
    const plugin = (await import(pathToFileURL(fileURLToPath(SRC)).href + `?case=${++caseNo}`)).default
    assert.equal(readFileSync(paths.allowlist, 'utf8'), broken, 'damaged allowlist must not be overwritten with defaults')
    assert.ok(readdirSync(paths.data).some((n) => n.startsWith('allowlist.json.corrupt-')), 'corrupt copy should be preserved')
    const { ctx, routes } = mockCtx()
    plugin.apply(ctx)
    const rules = routes.get('/api/auto-approve/rules')
    const snapshot = await callRoute(rules)
    assert.equal(snapshot.code, 200)
    assert.equal(snapshot.json.storage.config.degraded, true)
    assert.match(snapshot.json.storage.config.error, /损坏|无法解析/)
    const denied = await callRoute(rules, { method: 'POST', body: { op: 'add', kind: 'denyKeywords', value: 'extra-word' } })
    assert.equal(denied.code, 400)
    assert.equal(denied.json.ok, false)
    assert.match(denied.json.error, /写入失败/)
    assert.equal(readFileSync(paths.allowlist, 'utf8'), broken, 'damaged file still untouched after rejected write')
    const after = await callRoute(rules)
    assert.equal(after.json.config.denyKeywords.includes('extra-word'), false, 'failed write must roll back in-memory change')
  }

  // ── Case 2: damaged main + valid .bak → recover from backup, preserve backup and corrupt copy ──
  {
    const paths = prepareHome('recover-from-backup')
    activateEnv(paths)
    writeFileSync(paths.allowlist, '{broken', 'utf8')
    const backupText = JSON.stringify(validConfig(), null, 2) + '\n'
    writeFileSync(paths.allowlist + '.bak', backupText, 'utf8')
    const plugin = (await import(pathToFileURL(fileURLToPath(SRC)).href + `?case=${++caseNo}`)).default
    const restored = JSON.parse(readFileSync(paths.allowlist, 'utf8'))
    assert.deepEqual(restored.denyKeywords, ['custom-from-backup', 'rm -rf'])
    assert.equal(restored.riskyThreshold, 4)
    assert.equal(restored.judgeTimeoutMs, 12000)
    assert.equal(readFileSync(paths.allowlist + '.bak', 'utf8'), backupText, 'good backup must not be replaced by the corrupt source')
    assert.ok(readdirSync(paths.data).some((n) => n.startsWith('allowlist.json.corrupt-')), 'corrupt original kept separately')
    const { ctx, routes } = mockCtx()
    plugin.apply(ctx)
    const snapshot = await callRoute(routes.get('/api/auto-approve/rules'))
    assert.equal(snapshot.json.storage.config.degraded, false)
    assert.equal(snapshot.json.storage.config.recoveredFromBackup, true)
    assert.match(snapshot.json.storage.config.error, /\.bak/)
    assert.equal(snapshot.json.config.riskyThreshold, 4)
  }

  // ── Case 3: damaged learning.json → preserve bytes, surface degraded state, keep appending events elsewhere ──
  {
    const paths = prepareHome('corrupt-learning')
    activateEnv(paths)
    writeFileSync(paths.allowlist, JSON.stringify(validConfig({ denyKeywords: ['rm -rf'] }), null, 2) + '\n', 'utf8')
    const brokenLearning = '{"stats":{"write_file|danger-full-access|neutral":'
    writeFileSync(paths.learning, brokenLearning, 'utf8')
    const plugin = (await import(pathToFileURL(fileURLToPath(SRC)).href + `?case=${++caseNo}`)).default
    assert.equal(readFileSync(paths.learning, 'utf8'), brokenLearning, 'damaged learning state must be preserved')
    const { ctx, routes } = mockCtx()
    plugin.apply(ctx)
    const snapshot = await callRoute(routes.get('/api/auto-approve/rules'))
    assert.equal(snapshot.json.storage.learning.degraded, true)
    assert.match(snapshot.json.storage.learning.error, /损坏/)
  }

  // ── Case 4: fresh missing files are created normally (and version-less old shapes still normalize) ──
  {
    const paths = prepareHome('fresh-home')
    activateEnv(paths)
    const plugin = (await import(pathToFileURL(fileURLToPath(SRC)).href + `?case=${++caseNo}`)).default
    const fresh = JSON.parse(readFileSync(paths.allowlist, 'utf8'))
    assert.equal(fresh.version, 3)
    assert.ok(fresh.allowRules.some((r) => r.mode === 'workspace-write'))
    assert.equal(existsSync(paths.learning), false, 'learning file is created lazily on first learning write')
    const { ctx, routes } = mockCtx()
    plugin.apply(ctx)
    const snapshot = await callRoute(routes.get('/api/auto-approve/rules'))
    assert.equal(snapshot.json.storage.config.degraded, false)
    assert.equal(snapshot.json.storage.learning.degraded, false)
    // legacy auto substring rules are ignored; hand-written contains rules are kept
    writeFileSync(paths.allowlist, JSON.stringify(validConfig({
      allowRules: [
        { tool: 'write_file', mode: 'danger-full-access', category: 'neutral', contains: 'proj', description: '自动沉淀：中立 人工确认后自动放行' },
        { tool: 'write_file', mode: 'danger-full-access', category: 'neutral', contains: 'proj', description: '用户自定义' },
      ],
    }), null, 2) + '\n', 'utf8')
    const normalized = await callRoute(routes.get('/api/auto-approve/rules'))
    assert.equal(normalized.json.config.allowRules.length, 1)
    assert.equal(normalized.json.config.allowRules[0].description, '用户自定义')
  }

  console.log('PASS: config store hardening (4 cases)')
} finally {
  rmSync(ROOT, { recursive: true, force: true })
}
