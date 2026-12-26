// Clean-exit regression tests:
// - auto-approve preset now lives in the package's bundle patch layer (removed with the bundle);
// - the plugin never writes the user's profile cordis.patch.yml at runtime;
// - legacy profile preset blocks written by <=0.5.0-fork.3 are removed only when unmodified.
import { mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'

const HERE = fileURLToPath(new URL('.', import.meta.url))
const ROOT = fileURLToPath(new URL('../', import.meta.url))
const TEST_HOME = join(HERE, 'test-home-clean-exit')
rmSync(TEST_HOME, { recursive: true, force: true })
mkdirSync(join(TEST_HOME, 'profiles', 'desktop'), { recursive: true })
process.env.DSH_HOME = TEST_HOME
process.env.DSH_PROFILE = 'desktop'
process.env.DSH_PROFILE_DIR = join(TEST_HOME, 'profiles', 'desktop')

const mod = await import(new URL('../src/index.mjs', import.meta.url).href)
const { removeLegacyAutoApproveBlock, getSetupState } = mod

const PRESET = [
  '      auto-approve:',
  '        sandbox: workspace-write',
  '        approval: ask',
  '        name: 自动审批（Flash）',
  '        description: Flash 预判写入/命令是否不可回补：安全自动批准，有风险转人工审批。',
].join('\n')
const ENTRY = [
  '# ── 自动审批模式（dsh-approval-gate）─────────────────────────',
  '- id: permission',
  "  name: '@deepseek-ai/dsh-permission-presets'",
  '  config:',
  '    presets:',
  '      read-only:',
  '        sandbox: read-only',
  '        approval: ask',
  '      workspace-write:',
  '        sandbox: workspace-write',
  '        approval: ask',
  '      danger-full-access:',
  '        sandbox: danger-full-access',
  '        approval: never',
].join('\n')

// ── 1. bundle patch provides the preset at composition time; no manual profile edit is instructed ──
{
  const patch = readFileSync(join(ROOT, 'cordis.patch.yml'), 'utf8')
  assert.match(patch, /- insert:\s*\n\s+- id: dsh-approval-auto\s*\n\s+name: 'dsh-approval-auto'/)
  assert.match(patch, /- id: permission\s*\n\s+name: '@deepseek-ai\/dsh-permission-presets'/)
  assert.match(patch, /presets:/)
  assert.match(patch, /auto-approve:\s*\n\s+sandbox: workspace-write\s*\n\s+approval: ask/)
  assert.match(patch, /name: 自动审批（Flash）/)
  assert.doesNotMatch(patch, /manually|手动添加|must be added manually/, 'bundle patch should not claim manual profile edits are required')
  assert.ok(JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).files.includes('cordis.patch.yml'))
}

// ── 2. plugin source never writes profile cordis.patch.yml at runtime; legacy cleanup only removes ──
{
  const src = readFileSync(join(ROOT, 'src', 'index.mjs'), 'utf8')
  assert.equal(src.includes('function ensureAutoApprovePreset'), false, 'one-click profile writer must be gone')
  assert.equal(src.includes('writeFileSync(PROFILE_PATCH_PATH'), false, 'handler code must not write the profile file directly')
  assert.match(src, /function cleanupLegacyProfilePreset/, 'dispose-time legacy cleanup should exist')
  assert.match(src, /cleanupLegacyProfilePreset\(\)/, 'cleanup must be invoked from the effect disposer')
  const client = readFileSync(join(ROOT, 'client.js'), 'utf8')
  assert.doesNotMatch(client, /fetch\('\/api\/auto-approve\/setup',\s*\{\s*method:\s*'POST'/, 'settings page must not call a profile-mutating POST')
  assert.match(client, /bundle patch/, 'settings page should explain preset comes from bundle patch')
  assert.match(client, /历史审批数据保留在 ~\/\.dsh\/auto-approve\//, 'settings page should explain data retention')
}

// ── 3. legacy appended block (<=.3 installs) is removed as a whole, restoring original content ──
{
  const original = 'model:\n  provider: deepseek\n- id: shell-env\n  name: foo\n'
  const legacy = original + ENTRY + '\n' + PRESET + '\n'
  const res = removeLegacyAutoApproveBlock(legacy)
  assert.equal(res.changed, true)
  assert.equal(res.removedEntry, true)
  assert.equal(res.text, original, 'appended legacy permission entry + marker should be removed completely')
  assert.equal(res.text.includes('auto-approve'), false)
}

// ── 4. auto-approve inserted into an existing permission entry: only the preset is removed, user entry kept ──
{
  const before = [
    '- id: permission',
    "  name: '@deepseek-ai/dsh-permission-presets'",
    '  config:',
    '    presets:',
    '      read-only:',
    '        sandbox: read-only',
    '        approval: ask',
    '      workspace-write:',
    '        sandbox: workspace-write',
    '        approval: ask',
    '      danger-full-access:',
    '        sandbox: danger-full-access',
    '        approval: never',
    '      team-custom:',
    '        sandbox: workspace-write',
    '        approval: ask',
    '        name: 自定义',
  ].join('\n') + '\n'
  const withAuto = before + PRESET + '\n'
  const res = removeLegacyAutoApproveBlock(withAuto)
  assert.equal(res.changed, true)
  assert.equal(res.removedEntry, false, 'user permission entry must be kept')
  assert.equal(res.text, before)
  assert.equal(res.text.includes('auto-approve'), false)
  assert.equal(res.text.includes('team-custom'), true)
}

// ── 5. customized auto-approve preset is left untouched (no destructive cleanup of user changes) ──
{
  const custom = ENTRY + '\n      auto-approve:\n        sandbox: danger-full-access\n        approval: ask\n        name: 我的自定义自动审批\n'
  const res = removeLegacyAutoApproveBlock(custom)
  assert.equal(res.changed, false)
  assert.equal(res.reason, 'preset-customized')
  assert.equal(res.text, custom)
}

// ── 6. CRLF files keep CRLF newlines after cleanup ──
{
  const original = 'model:\r\n  provider: deepseek\r\n'
  const legacy = original + (ENTRY + '\r\n' + PRESET + '\r\n').replace(/\n/g, '\r\n')
  const res = removeLegacyAutoApproveBlock(legacy)
  assert.equal(res.changed, true)
  assert.equal(res.text, original)
}

// ── 7. setup state reads the live catalog; fallback file check is diagnostic only ──
{
  const fromCatalog = getSetupState({ options: [{ value: 'read-only' }, { value: 'workspace-write' }, { value: 'auto-approve' }] })
  assert.equal(fromCatalog.configured, true)
  assert.equal(fromCatalog.source, 'permission-catalog')
  assert.equal(fromCatalog.providedBy, 'bundle')
  const withoutAuto = getSetupState({ options: [{ value: 'read-only' }, { value: 'workspace-write' }] })
  assert.equal(withoutAuto.configured, false)
  writeFileSync(join(process.env.DSH_PROFILE_DIR, 'cordis.patch.yml'), '[]\n', 'utf8')
  const fallback = getSetupState()
  assert.equal(fallback.source, 'legacy-profile-patch')
  assert.equal(fallback.configured, false)
}

// ── 7b. a permission entry whose defaultPreset points at auto-approve is a valid configuration, not legacy residue:
//        removing the preset would make DSH fail with `unknown preset "auto-approve"` and block the plugin ──
{
  const withDefault = ENTRY + '\n' + PRESET + '\n    defaultPreset: auto-approve\n'
  const quoted = ENTRY + '\n' + PRESET + '\n    defaultPreset: "auto-approve"\n'
  for (const text of [withDefault, quoted]) {
    const res = removeLegacyAutoApproveBlock(text)
    assert.equal(res.changed, false, 'entry with defaultPreset auto-approve must never lose its auto-approve preset')
    assert.equal(res.reason, 'default-preset-references-auto-approve')
    assert.equal(res.text, text)
    assert.equal(res.removedEntry, false)
  }
  const otherDefault = ENTRY + '\n' + PRESET + '\n    defaultPreset: workspace-write\n'
  const res = removeLegacyAutoApproveBlock(otherDefault)
  assert.equal(res.changed, true, 'a different defaultPreset does not reference auto-approve, legacy preset can still be cleaned')
  assert.equal(res.text.includes('auto-approve'), false)
  assert.equal(res.text.includes('defaultPreset: workspace-write'), true)
}

// ── 8. dispose-time cleanup (new module instance with its own profile) removes the legacy block and keeps a backup ──
{
  const home2 = join(TEST_HOME, 'dispose-home')
  const profileDir2 = join(home2, 'profiles', 'desktop')
  mkdirSync(profileDir2, { recursive: true })
  const patchFile2 = join(profileDir2, 'cordis.patch.yml')
  const original2 = 'model:\n  provider: deepseek\n'
  const legacy2 = original2 + ENTRY + '\n' + PRESET + '\n'
  writeFileSync(patchFile2, legacy2, 'utf8')
  const saved = { home: process.env.DSH_HOME, dir: process.env.DSH_PROFILE_DIR }
  process.env.DSH_HOME = home2
  process.env.DSH_PROFILE_DIR = profileDir2
  try {
    const fresh = await import(new URL('../src/index.mjs', import.meta.url).href + '?dispose-test=1')
    assert.equal(typeof fresh.cleanupLegacyProfilePreset, 'function')
    const c = fresh.cleanupLegacyProfilePreset()
    assert.equal(c.changed, true)
    assert.equal(c.removedEntry, true)
    assert.equal(readFileSync(patchFile2, 'utf8'), original2, 'profile file restored to pre-plugin content')
    assert.equal(existsSync(c.backup), true, 'backup of the pre-cleanup profile must be kept')
    assert.equal(readFileSync(c.backup, 'utf8'), legacy2)
    assert.ok(c.backup.startsWith(join(home2, 'auto-approve')), 'backup stored under plugin data dir')
    const again = fresh.cleanupLegacyProfilePreset()
    assert.equal(again.changed, false, 'cleanup is idempotent')
    assert.equal(readFileSync(patchFile2, 'utf8'), original2)
  } finally {
    process.env.DSH_HOME = saved.home
    process.env.DSH_PROFILE_DIR = saved.dir
  }
}

console.log('PASS: clean-exit suite — bundle-layer preset, no runtime profile writes, legacy cleanup (whole entry / preset-only / custom untouched / CRLF / dispose backup)')

rmSync(TEST_HOME, { recursive: true, force: true })
