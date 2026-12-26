/**
 * dsh-approval-auto — 自动审批（多级判定）持久插件 v3（个人维护分支）
 *
 * 挂在审批瀑布（approval/request）最前：当会话权限预设为 auto-approve 时，
 * 按「DENY → 白名单 → flash（SAFE/硬类别/中立计数）→ denyRules → 裁决学习」管道判定越界请求。
 *
 * 设计目标：最小人工介入。人工只出现在两类场景：
 *   1. 必须人工确认：DENY 危险词、硬风险类别（deletion/credential/remote/system/bulk）
 *   2. 中立操作（neutral）：前 N-1 次人工确认；阈值状态按「指纹命中 → flash 第三方同类验证 → 人工」分流：
 *      指纹命中（确认样本）→ 自动放行并沉淀规则（{tool,mode,category,contains}）
 *      指纹未命中但有样本 → flash 语义判断是否与确认样本同类（SAME 放行 / DIFFERENT 人工）
 *      无样本 / 判不同 / 验证失败 → 人工确认
 *      拒绝 → 升级为永久人工规则（denyRules）；取消 → 不计数
 *
 * DSH 审批触发点：命令在沙箱内被拒后，模型带 sandbox_permissions 重试，
 * 触发 approval.request，reason 固定为：
 *   `escalate sandbox to <mode>: <justification>`
 * 其中 mode 仅两级：workspace-write（写工作区，可回补）/
 * danger-full-access（任意文件/系统，危险）。
 *
 * flash 判定协议（v3）：输出 `SAFE` 或 `RISKY:<category>`
 *   category ∈ { deletion, credential, remote, system, bulk, neutral }
 *   硬类别（前五个）→ 直接转人工；neutral（中立）→ 计数放行，第 N 次转人工裁决。
 *
 * 超时/失败处理：AbortController + signal 传给 llm.stream（可取消），
 *   超时或失败重试 1 次，仍失败 → 转人工（fail-safe）。
 *
 * 数据文件（跨部署统一放到 DSH_HOME 下，node_modules 可能只读）：
 *   $DSH_HOME/auto-approve/allowlist.json  配置（denyKeywords/allowRules/denyRules/hardCategories/…）
 *   $DSH_HOME/auto-approve/learning.json   学习状态（跨会话持久化）
 *   $DSH_HOME/auto-approve/audit.log       审计（追加式）
 */
import { readFileSync, writeFileSync, existsSync, appendFileSync, mkdirSync, readdirSync, statSync, rmSync, renameSync, copyFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'

const NAME = 'dsh-approval-auto'
const DSH_HOME = process.env.DSH_HOME || join(homedir(), '.dsh')
const DATA_DIR = join(DSH_HOME, 'auto-approve')
const ALLOWLIST_PATH = join(DATA_DIR, 'allowlist.json')
const LEARNING_PATH = join(DATA_DIR, 'learning.json')
const AUDIT_PATH = join(DATA_DIR, 'audit.log')
const EVENTS_PATH = join(DATA_DIR, 'events.jsonl')
const SNAPSHOTS_DIR = join(DATA_DIR, 'snapshots')
const REVERTS_PATH = join(DATA_DIR, 'reverts.json')
const PROFILE_PATCH_PATH = process.env.DSH_PROFILE_DIR
  ? join(process.env.DSH_PROFILE_DIR, 'cordis.patch.yml')
  : join(DSH_HOME, 'profiles', process.env.DSH_PROFILE || 'web', 'cordis.patch.yml')

const MIN_JUDGE_TIMEOUT_MS = 1000
const MAX_JUDGE_TIMEOUT_MS = 2147483647
const DEFAULT_EVENT_PAGE = 500
const MAX_EVENT_PAGE = 2000

// 快照限制：单文件 ≤256KB、每事件 ≤5 个文件
const SNAPSHOT_MAX_BYTES = 256 * 1024
const SNAPSHOT_MAX_FILES = 5

/** 判定文本文件（跳过二进制/图片等） */
const SNAPSHOT_BINARY_RE = /[\x00-\x08\x0e-\x1f]/
function isSnapshotText(buf) {
  if (buf.length > SNAPSHOT_MAX_BYTES) return false
  const head = buf.subarray(0, Math.min(buf.length, 8192))
  return !SNAPSHOT_BINARY_RE.test(head.toString('latin1'))
}

/** 读取文件快照（文本，限制大小）；失败返回 null */
function readSnapshotFile(absPath) {
  try {
    const st = statSync(absPath)
    if (!st.isFile() || st.size > SNAPSHOT_MAX_BYTES) return null
    const buf = readFileSync(absPath)
    if (!isSnapshotText(buf)) return null
    return buf.toString('utf8')
  } catch { return null }
}

/** 快照目录安全包装：列目录 / 取大小 / 删除（失败不抛） */
function readdirSyncSafe(dir) {
  try { return readdirSync(dir) } catch { return [] }
}
function statSyncSafe(absPath) {
  try { return statSync(absPath).size } catch { return 0 }
}
function rmSyncSafe(absPath) {
  rmSync(absPath, { force: true })
}

/** 快照文件 → 会话索引缓存，避免前端轮询每次都解析全部快照 JSON */
const snapshotSessionIndex = new Map()
function snapshotSessionIdOf(absPath) {
  if (snapshotSessionIndex.has(absPath)) return snapshotSessionIndex.get(absPath)
  let sid = ''
  try {
    const data = JSON.parse(readFileSync(absPath, 'utf8'))
    sid = String(data.sessionId || '')
  } catch { /* 损坏或不可读：按无主快照处理 */ }
  snapshotSessionIndex.set(absPath, sid)
  return sid
}

/** 判断某个快照文件是否属于指定会话（读 JSON 的 sessionId 字段；无 sessionId 的旧快照视为不匹配，仅全量操作命中） */
function snapshotMatchesSession(absPath, sessionId) {
  if (!sessionId) return true
  const sid = snapshotSessionIdOf(absPath)
  return Boolean(sid) && sid === String(sessionId)
}

/** 解析文件路径为绝对路径（~ → home，/ → 原样，相对 → 依次尝试会话 cwd / 进程 cwd / home，取存在的） */
function resolveAbsPath(p, baseDir) {
  const s = String(p || '')
  if (s.startsWith('~')) return join(homedir(), s.slice(1))
  if (s.startsWith('/')) return s
  const candidates = [baseDir, process.cwd(), homedir()].filter((b) => typeof b === 'string' && b)
  const seen = new Set()
  for (const b of candidates) {
    const abs = join(b, s)
    if (!seen.has(abs)) {
      seen.add(abs)
      if (existsSync(abs)) return abs
    }
  }
  // 都不存在：返回第一个候选（快照保存时会因读不到而跳过，保持确定性）
  return join(candidates[0] || process.cwd(), s)
}

/** 保存事件涉及文件的快照（审批时 = 改动前内容） */
function saveEventSnapshots(eventId, files, baseDir, sessionId) {
  const list = files || []
  if (list.length === 0) return
  const snapshots = []
  const seen = new Set()
  for (const f of list) {
    if (snapshots.length >= SNAPSHOT_MAX_FILES) break
    const abs = resolveAbsPath(f, baseDir)
    if (seen.has(abs)) continue
    seen.add(abs)
    const content = readSnapshotFile(abs)
    if (content === null) continue
    snapshots.push({ path: abs, content, ts: new Date().toISOString() })
  }
  if (snapshots.length === 0) return
  const cwdUsed = (typeof baseDir === 'string' && baseDir) ? baseDir : process.cwd()
  try {
    ensureDataDir()
    mkdirSync(SNAPSHOTS_DIR, { recursive: true })
    const snapPath = join(SNAPSHOTS_DIR, String(eventId) + '.json')
    writeFileSync(snapPath, JSON.stringify({ eventId, sessionId: String(sessionId || ''), cwd: cwdUsed, snapshots }, null, 2), 'utf8')
    snapshotSessionIndex.set(snapPath, String(sessionId || ''))
  } catch (error) {
    console.error(`[${NAME}] 保存快照失败`, error)
  }
}

/** 读取事件快照 */
function loadEventSnapshots(eventId) {
  try {
    const raw = readFileSync(join(SNAPSHOTS_DIR, String(eventId) + '.json'), 'utf8')
    const data = JSON.parse(raw)
    return Array.isArray(data.snapshots) ? data.snapshots : []
  } catch { return [] }
}

/** 逐行 diff：只返回变更行（add/del） */
function diffLines(before, after, contextLines) {
  const CTX = (typeof contextLines === 'number' && contextLines >= 0) ? contextLines : 5
  const a = String(before == null ? '' : before).split('\n')
  const b = String(after == null ? '' : after).split('\n')
  // 行级贪心匹配：b 中每个值的位置队列，a 按序匹配（保持顺序、近似 LCS）
  const bPos = new Map()
  for (let j = 0; j < b.length; j++) {
    if (!bPos.has(b[j])) bPos.set(b[j], [])
    bPos.get(b[j]).push(j)
  }
  const aMatch = new Array(a.length).fill(-1)
  const bUsed = new Array(b.length).fill(false)
  let limit = 0
  for (let i = 0; i < a.length; i++) {
    const q = bPos.get(a[i])
    if (!q) continue
    for (const pos of q) {
      if (pos >= limit && !bUsed[pos]) { aMatch[i] = pos; bUsed[pos] = true; limit = pos + 1; break }
    }
  }
  // 双指针生成位置交错的操作序列（same/del/add），保留原/新行号
  const ops = [] // {type:'same'|'del'|'add', aNo?, bNo?, text}
  let i = 0, j = 0
  while (i < a.length || j < b.length) {
    if (i < a.length && aMatch[i] >= 0) {
      const target = aMatch[i]
      while (j < target) { ops.push({ type: 'add', bNo: j + 1, text: b[j] }); j++ }
      ops.push({ type: 'same', aNo: i + 1, bNo: target + 1, text: a[i] })
      j = target + 1
      i++
    } else if (i < a.length) {
      ops.push({ type: 'del', aNo: i + 1, text: a[i] })
      i++
    } else {
      ops.push({ type: 'add', bNo: j + 1, text: b[j] })
      j++
    }
  }
  // 标记展示行：变更行 ±CTX 的 same 行作为上下文
  const show = new Array(ops.length).fill(false)
  for (let idx = 0; idx < ops.length; idx++) {
    if (ops[idx].type === 'same') continue
    for (let k = Math.max(0, idx - CTX); k <= Math.min(ops.length - 1, idx + CTX); k++) show[k] = true
  }
  // 聚类 hunk：连续展示行成块，块间隐藏行数记为 hiddenBefore（首块为 0，无参照前置）
  const hunks = []
  let hiddenBefore = 0
  let pending = []
  let started = false
  for (let idx = 0; idx < ops.length; idx++) {
    if (show[idx]) {
      started = true
      pending.push(ops[idx])
    } else {
      if (started && pending.length) {
        hunks.push({ hiddenBefore, lines: pending })
        pending = []
        started = false
      }
      hiddenBefore++
    }
  }
  if (pending.length && started) hunks.push({ hiddenBefore, lines: pending })
  if (hunks.length > 0) hunks[0].hiddenBefore = 0
  const added = ops.filter((o) => o.type === 'add').length
  const removed = ops.filter((o) => o.type === 'del').length
  const stats = {
    added,
    removed,
    contextLines: Math.max(a.length, b.length) - (added + removed),
  }
  return {
    hunks: hunks.map((h) => ({ hiddenBefore: h.hiddenBefore, lines: h.lines })),
    stats,
    changedLines: ops.filter((o) => o.type !== 'same').slice(0, 500),
  }
}

// auto-approve 权限预设现由本包 cordis.patch.yml（bundle 层）在组合时提供，
// 禁用或卸载 bundle 后该层自动消失；插件运行时不再改写用户 profile 配置文件。
// 以下为清理 v0.5.0-fork.3 及更早版本写入 profile 的旧 auto-approve 预设块所用。
const LEGACY_PRESET_HEADER = /^# ── 自动审批模式（dsh-approval-(?:gate|auto)/
const LEGACY_AUTO_PRESET = {
  sandbox: 'workspace-write',
  approval: 'ask',
  name: '自动审批（Flash）',
  description: 'Flash 预判写入/命令是否不可回补：安全自动批准，有风险转人工审批。',
}
const LEGACY_PERMISSION_ENTRY = [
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
]
function indentWidth(line) {
  const m = String(line).match(/^ */)
  return m ? m[0].length : 0
}
/**
 * 从 profile cordis.patch.yml 文本中移除旧版插件写入的 auto-approve 预设块。
 * 仅当预设字段与本插件模板完全一致时才删除；用户自定义过的预设不动。
 * 若整个 permission 条目都是旧版插件追加的（模板完全一致且有旧标记注释），一并移除该条目。
 * @returns {{changed:boolean, text:string, removedEntry:boolean, reason?:string}}
 */
function removeLegacyAutoApproveBlock(text) {
  const raw = String(text == null ? '' : text)
  const eol = raw.includes('\r\n') ? '\r\n' : '\n'
  const lines = raw.split(/\r?\n/)
  let changed = false
  let removedEntry = false
  // 找到 permission 条目（顶层 `- id: permission`）的范围
  let entryStart = -1
  for (let i = 0; i < lines.length; i++) if (/^- id:\s*permission\s*(?:#.*)?$/.test(lines[i])) { entryStart = i; break }
  if (entryStart === -1) return { changed: false, text: raw, removedEntry: false, reason: 'permission-entry-not-found' }
  let entryEnd = entryStart + 1
  while (entryEnd < lines.length && !/^- /.test(lines[entryEnd])) entryEnd++
  let presetIdx = -1
  for (let i = entryStart + 1; i < entryEnd; i++) {
    if (/^\s+auto-approve:\s*(?:#.*)?$/.test(lines[i])) { presetIdx = i; break }
  }
  if (presetIdx === -1) return { changed: false, text: raw, removedEntry: false, reason: 'auto-approve-preset-not-found' }
  const baseIndent = indentWidth(lines[presetIdx])
  let presetEnd = presetIdx + 1
  while (presetEnd < entryEnd) {
    const line = lines[presetEnd]
    if (!line.trim()) { presetEnd++; continue }
    if (/^\s*#/.test(line)) { presetEnd++; continue }
    if (indentWidth(line) > baseIndent) { presetEnd++; continue }
    break
  }
  // 校验预设内容与插件模板完全一致（用户手改过则保留）
  const fields = {}
  for (let i = presetIdx + 1; i < presetEnd; i++) {
    const line = lines[i]
    if (!line.trim() || /^\s*#/.test(line)) continue
    if (indentWidth(line) !== baseIndent + 2) return { changed: false, text: raw, removedEntry: false, reason: 'preset-customized' }
    const m = line.trim().match(/^([A-Za-z0-9_-]+):\s*(.*?)\s*$/)
    if (!m) return { changed: false, text: raw, removedEntry: false, reason: 'preset-customized' }
    fields[m[1]] = m[2].replace(/^['"]|['"]$/g, '')
  }
  const keys = Object.keys(fields)
  const expectedKeys = Object.keys(LEGACY_AUTO_PRESET)
  if (keys.length !== expectedKeys.length || expectedKeys.some((k) => fields[k] !== LEGACY_AUTO_PRESET[k])) {
    return { changed: false, text: raw, removedEntry: false, reason: 'preset-customized' }
  }
  // 若同一 permission 条目的 defaultPreset 指向 auto-approve，移除该预设会让整个 permission 行变成
  // `unknown preset "auto-approve"` 而加载失败（导致注入 permissionPresets 的插件全部 pending）。
  // 这种条目已被写入默认预设选择，视为有效配置而非旧版残留，不做清理。
  for (let i = entryStart + 1; i < entryEnd; i++) {
    if (/^\s+defaultPreset:\s*['"]?auto-approve['"]?\s*(?:#.*)?$/.test(lines[i])) {
      return { changed: false, text: raw, removedEntry: false, reason: 'default-preset-references-auto-approve' }
    }
  }
  lines.splice(presetIdx, presetEnd - presetIdx)
  changed = true
  const entryEndAfter = entryEnd - (presetEnd - presetIdx)
  // 判断 permission 条目是否也是旧版插件追加的默认模板（含旧标记注释）
  let markerIdx = entryStart - 1
  while (markerIdx >= 0 && !lines[markerIdx].trim()) markerIdx--
  const hasMarker = markerIdx >= 0 && LEGACY_PRESET_HEADER.test(lines[markerIdx].trim())
  const entryLines = lines.slice(entryStart, entryEndAfter).filter((l) => l.trim() && !/^\s*#/.test(l)).map((l) => l.replace(/\s+$/, ''))
  if (hasMarker && entryLines.length === LEGACY_PERMISSION_ENTRY.length && entryLines.every((l, i) => l === LEGACY_PERMISSION_ENTRY[i])) {
    // 同时移除紧邻旧条目的空行，避免留下多余空白
    let removeFrom = markerIdx
    let removeTo = entryEndAfter
    if (removeTo < lines.length && !lines[removeTo].trim()) removeTo++
    lines.splice(removeFrom, removeTo - removeFrom)
    removedEntry = true
  }
  let result = lines.join(eol).replace(/[ \t]+$/gm, '')
  if (!result.endsWith(eol)) result += eol
  result = result.replace(/(\r?\n)+$/, eol)
  return { changed, text: result, removedEntry }
}

// 自动放行事件序号（进程内递增，重启后从现有文件恢复，避免与历史重复）
let eventSeq = 0
try {
  const existing = readFileSync(EVENTS_PATH, 'utf8')
  for (const line of existing.split('\n')) {
    if (!line.trim()) continue
    try {
      const ev = JSON.parse(line)
      if (Number.isInteger(ev.id) && ev.id > eventSeq) eventSeq = ev.id
    } catch { /* 跳过坏行 */ }
  }
} catch { /* 文件不存在：从 0 开始 */ }

/** 审批事件的内存索引缓存：文件未变化时查询只 stat，不重复全量读取与解析 */
const eventCache = { key: '', events: [] }
function loadEventsCached() {
  let st
  try { st = statSync(EVENTS_PATH) } catch {
    eventCache.key = 'missing'
    eventCache.events = []
    return eventCache.events
  }
  const key = st.size + ':' + st.mtimeMs
  if (eventCache.key === key) return eventCache.events
  const events = []
  try {
    const text = readFileSync(EVENTS_PATH, 'utf8')
    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      try { events.push(JSON.parse(line)) } catch { /* 跳过坏行 */ }
    }
  } catch { /* 读取失败按空处理 */ }
  eventCache.key = key
  eventCache.events = events
  return events
}
function invalidateEventCache() { eventCache.key = '' }
function findApprovalEvent(id) {
  return loadEventsCached().find((ev) => ev && ev.id === id) || null
}

// ---- 文件/路径提取（审查界面展示 + 快照定位） ----
// 支持 Windows 盘符/反斜杠、中文与带空格（引号包裹）的路径，以及常见源码/配置扩展名。
const FILE_EXT_RE = /\.(?:md|mdx|markdown|js|mjs|cjs|jsx|ts|mts|cts|tsx|json|jsonc|json5|ya?ml|toml|ini|cfg|conf|env|properties|txt|rst|py|pyi|rb|go|rs|java|kt|kts|scala|c|cc|cpp|cxx|h|hpp|cs|php|swift|sh|bash|zsh|fish|ps1|psm1|psd1|bat|cmd|reg|vbs|css|scss|sass|less|styl|html?|xml|xsl|svg|vue|svelte|astro|sql|graphql|gql|proto|prisma|lock|log|csv|tsv)$/i
const SPECIAL_FILE_NAMES = new Set([
  'dockerfile', 'makefile', 'gemfile', 'rakefile', 'procfile', 'license', 'readme', 'changelog',
  '.gitignore', '.dockerignore', '.editorconfig', '.npmrc', '.nvmrc', '.prettierrc', '.eslintrc',
  '.babelrc', '.env', '.env.local', '.env.example', '.gitattributes', '.gitmodules',
])
function trimPathCandidate(raw) {
  return String(raw || '')
    .replace(/^[\s("'`\[{<（【《]+/u, '')
    .replace(/[\s)"'`\]}>.,;:!?，。；、：！？）】》]+$/u, '')
}
function looksLikeFilePath(seg) {
  if (!seg || seg.length < 2 || seg.length > 400) return false
  if (/[\x00-\x1f]/.test(seg)) return false
  if (/^(?:https?|ftp):/i.test(seg)) return false
  const base = String(seg).split(/[\\/]/).pop() || ''
  const lower = base.toLowerCase()
  if (SPECIAL_FILE_NAMES.has(lower)) return true
  if (/^\.[A-Za-z][\w.-]{0,40}$/.test(base)) return true
  return FILE_EXT_RE.test(base)
}
/** 返回文本中出现的本地文件候选（按首次出现顺序，同名文件优先保留更完整的路径） */
function extractPathCandidates(text) {
  let s = String(text || '')
  if (!s) return []
  // URL 不是本地文件路径，先剔除（file:// 保留为盘符/绝对路径）
  s = s.replace(/\b(?:https?|ftp):\/\/[^\s"'`<>]+/gi, ' ')
  s = s.replace(/\bfile:\/\/\/?(?=[A-Za-z]:[\\/]|\/)/gi, '')
  const picked = new Map()
  const add = (raw, index) => {
    const seg = trimPathCandidate(raw)
    if (!looksLikeFilePath(seg)) return
    const base = (seg.split(/[\\/]/).pop() || '').toLowerCase()
    if (!base || base.length < 2) return
    const prev = picked.get(base)
    if (!prev || seg.length > prev.seg.length) picked.set(base, { seg, index })
  }
  for (const re of [
    /["'`]([^"'`\r\n]{2,400})["'`]/g, // 引号包裹的完整路径（可含空格）
    /[A-Za-z]:[\\/][^\s"'`<>|*?，。；、,;:()\[\]{}（）【】《》]+/g, // Windows 绝对路径
    /[^\s"'`<>|*?，。；、,;:()\[\]{}（）【】《》]+[\\/][^\s"'`<>|*?，。；、,;:()\[\]{}（）【】《》]+/g, // 相对/绝对路径
  ]) {
    for (const m of s.matchAll(re)) add(m[1] !== undefined ? m[1] : m[0], m.index)
  }
  for (const m of s.matchAll(/[^\s"'`<>|*?，。；、,;:()\[\]{}（）【】《》]+/g)) add(m[0], m.index) // 裸文件名
  return [...picked.values()].sort((a, b) => a.index - b.index).map((x) => x.seg)
}

/** 从 justification 提取涉及的文件/路径（供审查界面展示与快照定位） */
function extractFiles(text) {
  return extractPathCandidates(text).slice(0, 8)
}

/** 操作身份规范化：仅去首尾空白、统一换行；不做模糊化，否则会扩大自动放行范围 */
function normalizeOperationText(text) {
  return String(text == null ? '' : text).replace(/\r\n?/g, '\n').trim()
}
/** 操作指纹：规范化后整段理由的 SHA-256；空理由返回 null（不参与匹配/沉淀） */
function extractOperationFingerprint(text) {
  const norm = normalizeOperationText(text)
  if (!norm) return null
  return createHash('sha256').update(norm, 'utf8').digest('hex')
}

/** 去掉整段代码围栏与首尾 Markdown 强调符号；不修改正文里的否定词或推理文本 */
function normalizeVerdictText(text) {
  let s = String(text == null ? '' : text).trim()
  const fence = s.match(/^```[A-Za-z0-9_-]*[ \t]*\r?\n([\s\S]*?)\r?\n?```$/)
  if (fence) s = fence[1].trim()
  return s.replace(/^[\s*`"']+/, '').replace(/[\s*`"']+$/, '')
}

/**
 * 严格解析风险判定：整段输出只能是 SAFE 或 RISKY:<category>。
 * 不接受在句子/思考中“包含 SAFE”，因此 UNSAFE、NOT SAFE、无法确定是否 SAFE 等一律解析失败（由上层重试后转人工）。
 */
export function parseJudgeVerdict(text) {
  const s = normalizeVerdictText(text).replace(/[.。]\s*$/, '')
  if (/^SAFE$/i.test(s)) return { verdict: 'safe' }
  const m = s.match(/^RISKY\s*[:：]\s*([A-Za-z_]+)$/i)
  if (m) return { verdict: 'risky', category: m[1].toLowerCase() }
  throw new Error('flash 输出不符合协议: ' + JSON.stringify(String(text == null ? '' : text).slice(0, 120)))
}

/**
 * 严格解析同类判断：整段输出只能是 SAME 或 DIFFERENT。
 * 不接受 “NOT SAME” 等否定句；解析失败按验证失败处理（最终转人工）。
 */
export function parseSimilarityVerdict(text) {
  const s = normalizeVerdictText(text).replace(/[.。]\s*$/, '')
  if (/^DIFFERENT$/i.test(s)) return { verdict: 'different' }
  if (/^SAME$/i.test(s)) return { verdict: 'same' }
  throw new Error('同类验证输出不符合协议: ' + JSON.stringify(String(text == null ? '' : text).slice(0, 120)))
}

/**
 * 记录一次审批事件（结构化，供 client 审查界面轮询展示）。
 * kind: 'auto'（自动放行）/ 'manual-pending'（转人工等待）/ 'manual-approved'（人工通过）/
 *       'manual-rejected'（人工拒绝）
 * learningCount/threshold：人工通过时的学习进度（n/3）
 */
function recordApprovalEvent(sessionId, toolName, mode, reason, justification, verdict, opts) {
  eventSeq += 1
  const o = opts || {}
  const ev = {
    id: eventSeq,
    ts: new Date().toISOString(),
    sessionId: String(sessionId || ''),
    tool: String(toolName || 'unknown'),
    mode: String(mode || ''),
    reason: String(reason || '').slice(0, 600),
    justification: String(justification || '').slice(0, 400),
    verdict: String(verdict || 'auto'),
    files: extractFiles(justification)
  }
  if (o.kind) ev.kind = o.kind
  if (o.learningCount !== undefined) ev.learningCount = o.learningCount
  if (o.threshold !== undefined) ev.threshold = o.threshold
  if (o.category) ev.category = o.category
  if (o.outcome !== undefined) ev.outcome = String(o.outcome)
  if (o.turnGrant) ev.turnGrant = true
  if (o.grantAction) ev.grantAction = String(o.grantAction)
  // path：判定路径标识（hard-category / unknown-category / deny-rule / deny / flash-failed / neutral-reject / neutral-confirm）
  if (o.path) ev.path = o.path
  // preset：非 auto-approve 预设下旁路记录时保存当时生效的权限预设名
  if (o.preset) ev.preset = String(o.preset)
  try {
    ensureDataDir()
    appendFileSync(EVENTS_PATH, JSON.stringify(ev) + '\n', 'utf8')
    invalidateEventCache()
    // 自动放行且涉及文件 → 保存改动前快照（审批发生在写入前，此刻文件仍是旧内容）
    if (ev.kind === 'auto' && ev.files && ev.files.length > 0) {
      saveEventSnapshots(ev.id, ev.files, (o && o.baseDir) || null, sessionId)
    }
  } catch (error) {
    console.error(`[${NAME}] 记录审批事件失败`, error)
  }
  return ev
}

/** 兼容旧调用：记录自动放行事件（opts 透传给 recordApprovalEvent） */
function recordAutoAllow(sessionId, toolName, mode, reason, justification, verdict, opts) {
  return recordApprovalEvent(sessionId, toolName, mode, reason, justification, verdict, Object.assign({ kind: 'auto' }, opts || {}))
}

// 不可逆危险操作（deny 层，命中即转人工，优先级最高）
const DEFAULT_DENY_KEYWORDS = [
  'rm -rf', 'rm -fr', 'rm -r -f', 'rm --recursive --force',
  'push --force', 'force-push', 'force push', 'drop table', 'drop database',
  'mkfs', 'mkfs.ext', 'format', 'shutdown', 'reboot', 'dd of=',
  'delete from', 'truncate table', 'truncate ', 'terraform destroy', 'revoke',
  '清空数据库', '删除数据库', '格式化', 'sudo rm', 'chmod 777 /',
  'git reset --hard', 'git clean -fd', 'docker rm', 'docker system prune'
]

// 默认白名单规则：工作区写入（可回补）自动放行
const DEFAULT_ALLOW_RULES = [
  { mode: 'workspace-write', description: '工作区写入（可回补，对应 acceptEdits/workspace-write）' }
]

// 硬风险类别：flash 判 RISKY 且命中这些类别 → 直接转人工（不计数、不学习、永远人工）
const DEFAULT_HARD_CATEGORIES = ['deletion', 'credential', 'remote', 'system', 'bulk']

// ---- 规则管理 API 辅助 ----

/** 读取请求体 JSON（参考 dsh-vision-paste 的 POST 处理） */
function readBody(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let bytes = 0
    let settled = false
    const fail = (err) => { if (settled) return; settled = true; reject(err) }
    req.on('data', (chunk) => {
      if (settled) return
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8')
      bytes += buf.length
      if (bytes > limit) {
        const err = Object.assign(new Error('payload too large'), { statusCode: 413 })
        fail(err)
        return
      }
      chunks.push(buf)
    })
    req.on('error', (err) => fail(err))
    req.on('aborted', () => fail(new Error('request aborted')))
    req.on('end', () => {
      if (settled) return
      settled = true
      try {
        const body = Buffer.concat(chunks).toString('utf8')
        resolve(body ? JSON.parse(body) : {})
      } catch (e) { reject(e) }
    })
  })
}

/** 写操作的同源校验（平台认证之外再加一层浏览器 CSRF 防护；非浏览器客户端没有 Origin 时放行） */
function isTrustedMutationRequest(req) {
  const headers = (req && req.headers) || {}
  const origin = headers.origin
  if (origin) {
    let originHost = ''
    try { originHost = new URL(String(origin)).host } catch { return false }
    if (!headers.host || originHost !== String(headers.host)) return false
  }
  const site = headers['sec-fetch-site']
  if (site && site !== 'same-origin' && site !== 'none') return false
  return true
}

/** 配置快照（供设置页展示；区分预置默认值与当前值） */
function getRulesSnapshot(setupState) {
  reloadConfig()
  return {
    config: {
      version: config.version || 3,
      denyKeywords: config.denyKeywords || [],
      allowRules: config.allowRules || [],
      denyRules: config.denyRules || [],
      hardCategories: config.hardCategories || [],
      riskyThreshold: config.riskyThreshold || 3,
      judgeTimeoutMs: config.judgeTimeoutMs || 20000,
      judgeModel: config.judgeModel || null,
      judgeReasoningEffort: config.judgeReasoningEffort || null,
      learning: { enabled: learning.enabled !== false }
    },
    learning: {
      stats: learning.stats || {},
      history: learning.history || {}
    },
    predefined: {
      denyKeywords: DEFAULT_DENY_KEYWORDS,
      allowRules: DEFAULT_ALLOW_RULES,
      hardCategories: DEFAULT_HARD_CATEGORIES
    },
    setup: setupState || getSetupState(),
    storage: {
      config: { degraded: configStore.degraded, error: configStore.error, recoveredFromBackup: configStore.recoveredFromBackup },
      learning: { degraded: learningStore.degraded, error: learningStore.error, recoveredFromBackup: learningStore.recoveredFromBackup }
    }
  }
}

/**
 * 权限预设由本包 bundle patch 的 permission 行覆盖提供（组合期生效），
 * 插件运行期间不再写 profile 的 cordis.patch.yml。这里只读当前进程的权限目录用于诊断。
 */
function getSetupState(catalog) {
  const patchPath = PROFILE_PATCH_PATH
  if (catalog && Array.isArray(catalog.options)) {
    const configured = catalog.options.some((o) => o && o.value === 'auto-approve')
    return { configured, source: 'permission-catalog', patchPath, providedBy: 'bundle' }
  }
  try {
    const text = readFileSync(patchPath, 'utf8')
    return { configured: text.includes('auto-approve:'), source: 'legacy-profile-patch', patchPath }
  } catch (e) {
    return { configured: false, source: 'unavailable', patchPath, error: String((e && e.message) || e) }
  }
}

/**
 * 仅在插件卸载/禁用清理时调用：把旧版本（<=0.5.0-fork.3）写入 profile 的 auto-approve 预设移除。
 * 当前版本的预设来自 bundle patch，本函数通常无事可做；用户自定义过的预设不会被改动。
 */
function cleanupLegacyProfilePreset() {
  const tmp = PROFILE_PATCH_PATH + '.dsh-approval-auto.tmp'
  try {
    if (!existsSync(PROFILE_PATCH_PATH)) return { changed: false, reason: 'no-profile-patch' }
    const raw = readFileSync(PROFILE_PATCH_PATH, 'utf8')
    const res = removeLegacyAutoApproveBlock(raw)
    if (!res.changed) return res
    ensureDataDir()
    const backup = join(DATA_DIR, 'profile-cordis.patch.before-cleanup.yml')
    writeFileSync(backup, raw, 'utf8')
    writeFileSync(tmp, res.text, 'utf8')
    renameSync(tmp, PROFILE_PATCH_PATH)
    audit(`CLEANUP 已移除旧版 auto-approve 预设${res.removedEntry ? '（含旧 permission 条目）' : ''}，备份：${backup}`)
    console.log(`[${NAME}] 已从 profile 清理旧版 auto-approve 预设${res.removedEntry ? '（整条 permission 覆盖项）' : ''}`)
    return { changed: true, removedEntry: res.removedEntry, backup }
  } catch (e) {
    try { rmSync(tmp, { force: true }) } catch { /* ignore */ }
    console.error(`[${NAME}] 清理旧版 profile 预设失败`, e)
    return { changed: false, error: String((e && e.message) || e) }
  }
}

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v)
}
function sameRule(a, b) {
  const x = a || {}
  const y = b || {}
  return x.tool === y.tool && x.mode === y.mode && x.category === y.category && x.contains === y.contains && x.exactHash === y.exactHash
}
function cleanRuleInput(value) {
  if (!isPlainObject(value)) return { error: '规则必须是对象' }
  const rule = {}
  for (const key of ['tool', 'mode', 'category', 'contains', 'exactHash']) {
    if (value[key] === undefined || value[key] === null) continue
    if (typeof value[key] !== 'string') return { error: `${key} 必须是字符串` }
    const s = value[key].trim()
    if (!s) continue
    if (key === 'exactHash') {
      if (!/^[a-f0-9]{64}$/i.test(s)) return { error: 'exactHash 必须是 SHA-256 十六进制字符串' }
      rule.exactHash = s.toLowerCase()
    } else {
      if (s.length > (key === 'contains' ? 500 : 200)) return { error: `${key} 过长` }
      rule[key] = s
    }
  }
  const description = value.description === undefined ? '' : String(value.description)
  if (description.length > 300) return { error: 'description 过长' }
  if (description) rule.description = description
  return { rule }
}

/** 规则修改：op=add|remove|set，kind=allowRules|denyRules|denyKeywords|hardCategories|riskyThreshold|judgeTimeoutMs|learning */
function applyRuleOp(op, kind, value) {
  reloadConfig()
  const savedConfig = JSON.stringify(config)
  const savedLearning = JSON.stringify(learning)
  const restore = () => {
    config = JSON.parse(savedConfig)
    learning = JSON.parse(savedLearning)
  }
  const persist = (path, data, what) => {
    if (saveJson(path, data)) return null
    restore()
    const err = path === ALLOWLIST_PATH ? configStore.error : (path === LEARNING_PATH ? learningStore.error : '')
    return { ok: false, error: `${what}：写入失败，已恢复内存中的原配置${err ? '（' + err + '）' : ''}` }
  }

  // 数值类配置（阈值/超时）
  if (kind === 'riskyThreshold' || kind === 'judgeTimeoutMs') {
    if (op !== 'set') return { ok: false, error: `${kind} 使用 set 操作` }
    const n = Number(value)
    if (!Number.isFinite(n)) return { ok: false, error: '无效数值' }
    if (kind === 'riskyThreshold' && (!Number.isInteger(n) || n < 1 || n > 1000)) return { ok: false, error: 'riskyThreshold 必须是 1–1000 的整数' }
    if (kind === 'judgeTimeoutMs' && (!Number.isInteger(n) || n < MIN_JUDGE_TIMEOUT_MS || n > MAX_JUDGE_TIMEOUT_MS)) return { ok: false, error: `judgeTimeoutMs 必须是 ${MIN_JUDGE_TIMEOUT_MS}–${MAX_JUDGE_TIMEOUT_MS} 的整数` }
    config[kind] = n
    const failed = persist(ALLOWLIST_PATH, config, '保存配置失败')
    if (failed) return failed
    audit(`CONFIG  ${kind} → ${n}`)
    return { ok: true, set: true, value: n }
  }

  const list = config[kind]
  if (!Array.isArray(list)) {
    // 学习状态终止：kind='learning'，value=key（tool|mode|category）
    if (kind === 'learning') {
      if (op !== 'remove') return { ok: false, error: 'learning 仅支持 remove' }
      const key = String(value || '').trim()
      if (!key) return { ok: false, error: 'key 不能为空' }
      if (learning.stats[key] !== undefined || learning.history[key] !== undefined) {
        delete learning.stats[key]
        delete learning.history[key]
        const failed = persist(LEARNING_PATH, learning, '保存学习状态失败')
        if (failed) return failed
        audit(`LEARN   ${key} 用户终止学习`)
        return { ok: true, removed: true }
      }
      return { ok: false, error: '未找到该学习项' }
    }
    return { ok: false, error: `未知规则类型: ${kind}` }
  }

  if (op === 'add') {
    if (kind === 'denyKeywords' || kind === 'hardCategories') {
      const str = String(value || '').trim()
      if (!str) return { ok: false, error: '值不能为空' }
      if (str.length > 200) return { ok: false, error: '值过长' }
      if (!list.includes(str)) {
        list.push(str)
      }
    } else {
      const cleaned = cleanRuleInput(value)
      if (cleaned.error) return { ok: false, error: cleaned.error }
      const rule = cleaned.rule
      const hasAny = rule.tool || rule.mode || rule.category || rule.contains || rule.exactHash
      if (!hasAny) return { ok: false, error: '规则至少需要 tool/mode/category/contains/exactHash 之一' }
      if (kind === 'allowRules') {
        const contentBounded = Boolean(rule.category || rule.contains || rule.exactHash)
        if (!contentBounded && value.confirmBroad !== true) {
          return { ok: false, needsConfirm: true, error: '宽规则：按工具/模式放行，不限定风险类别或操作内容，会跳过 Flash 与硬风险类别；请确认后重试' }
        }
      }
      if (rule.exactHash && !rule.tool) return { ok: false, error: 'exactHash 规则必须同时指定 tool' }
      const dup = list.some((r) => sameRule(r, rule))
      if (!dup) {
        if (!rule.description) rule.description = '用户自定义'
        list.push(rule)
      }
    }
    const failed = persist(ALLOWLIST_PATH, config, '保存配置失败')
    if (failed) return failed
    audit(`CONFIG  ${kind} + ${JSON.stringify(value)}`)
    return { ok: true, added: true }
  }

  if (op === 'remove') {
    const before = list.length
    if (kind === 'denyKeywords' || kind === 'hardCategories') {
      const str = String(value || '').trim()
      for (let i = list.length - 1; i >= 0; i--) if (String(list[i]) === str) list.splice(i, 1)
    } else {
      const v = value || {}
      for (let i = list.length - 1; i >= 0; i--) {
        const r = list[i] || {}
        if (sameRule(r, v)) list.splice(i, 1)
      }
    }
    if (list.length === before) return { ok: false, error: '未找到匹配的规则' }
    const failed = persist(ALLOWLIST_PATH, config, '保存配置失败')
    if (failed) return failed
    audit(`CONFIG  ${kind} - ${JSON.stringify(value)}`)
    return { ok: true, removed: true }
  }

  return { ok: false, error: `未知操作: ${op}` }
}

const CATEGORY_LABELS = {
  deletion: '删除/覆盖不可再生数据',
  credential: '凭据/密钥/授权修改',
  remote: '远程系统/生产环境/数据库',
  system: '系统级路径/配置',
  bulk: '批量不可回补操作',
  neutral: '中立（无硬风险特征）'
}

const SYSTEM_PROMPT = [
  '你是 AI 编程代理的操作风险评估器。DSH 的审批只发生在「沙箱越界」时，即命令需要比当前更宽的权限才能执行。',
  '',
  '你将收到：工具名、请求升级的目标沙箱模式、以及一句操作理由（justification）。',
  '沙箱模式含义：',
  '- workspace-write：允许写当前工作区（可回补，通常安全）',
  '- danger-full-access：允许写任意文件/系统（不可回补风险高）',
  '',
  '输出规则（只输出一个词，SAFE 或 RISKY:<类别>）：',
  '- SAFE：操作不会造成不可回补后果，且不触碰敏感资源。例如：',
  '   工作区内常规读写、安装/构建、git 常规操作、可再生的临时数据、可撤销的修改、',
  '   个人目录（home）下的配置/项目文件常规编辑（可回补）',
  '- RISKY:<类别>：操作可能造成不可回补后果或触碰敏感资源，类别必须是以下之一：',
  '   deletion —— 删除/覆盖不可再生数据、rm 类危险删除',
  '   credential —— 修改/写入凭据、密钥、token、API key、授权配置',
  '   remote —— 影响远程系统/生产环境/数据库、发送消息/扣费、对外发布',
  '   system —— 系统级路径（/etc、/usr、启动项）、系统配置、shutdown/重启类',
  '   bulk —— 批量覆盖大量文件、格式化、dd 类不可回补操作',
  '   neutral —— 以上都不符合（如：工作区外普通文件的常规编辑、模型不确定但无明显硬风险）',
  '',
  '判定原则：',
  '- 只根据 justification 描述判断，不臆测额外风险',
  '- 可回补、常规、不触碰敏感资源的操作 → SAFE',
  '- 工作区外写入（如 ~/.dsh、个人项目仓库）本身不构成硬风险：判断的是操作内容，不是路径位置',
  '- 拿不准、但无删除/凭据/远程/系统/批量特征的 → neutral（这是误判补偿区，系统会计数后请用户裁决）',
  '',
  '只输出一个词：SAFE 或 RISKY:<类别>。不要输出任何其他内容。'
].join('\n')

function ensureDataDir() {
  try { mkdirSync(DATA_DIR, { recursive: true }) } catch { /* 目录创建失败不影响主流程 */ }
}

/** 读取并校验 JSON 文件，区分“不存在 / 合法 / 已损坏”，不再把损坏静默降级为默认值 */
function readJsonCandidate(path, validator) {
  if (!existsSync(path)) return { status: 'missing' }
  let text
  try { text = readFileSync(path, 'utf8') } catch (e) { return { status: 'invalid', error: `读取失败：${(e && e.message) || e}` } }
  let data
  try { data = JSON.parse(text.replace(/^\uFEFF/, '')) } catch (e) { return { status: 'invalid', error: `JSON 解析失败：${(e && e.message) || e}` } }
  if (validator) {
    const verdict = validator(data)
    if (verdict !== true) return { status: 'invalid', error: verdict || '结构校验失败' }
  }
  return { status: 'ok', data }
}

const configStore = { degraded: false, error: '', recoveredFromBackup: false }
const learningStore = { degraded: false, error: '', recoveredFromBackup: false }
const revertStore = { degraded: false, error: '', recoveredFromBackup: false }

/**
 * 原子写入 JSON：临时文件 → 校验原文件并可备份 → rename 覆盖。
 * 任何一步失败都返回 false 且不改动原文件；损坏状态（degraded）下拒绝用内存默认值覆盖磁盘。
 */
function saveJson(path, data, options = {}) {
  const store = path === ALLOWLIST_PATH ? configStore : (path === LEARNING_PATH ? learningStore : (path === REVERTS_PATH ? revertStore : null))
  if (store && store.degraded && !options.force) {
    console.error(`[${NAME}] 拒绝写入 ${path}：当前文件损坏，已保留原文件等待修复`)
    return false
  }
  ensureDataDir()
  const tmp = `${path}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  try {
    writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { encoding: 'utf8', flag: 'wx' })
    if (!options.skipBackup && existsSync(path)) {
      copyFileSync(path, path + '.bak')
    }
    renameSync(tmp, path)
    return true
  } catch (error) {
    console.error(`[${NAME}] 写入 ${path} 失败，原文件保持不变`, error)
    try { rmSync(tmp, { force: true }) } catch { /* 清理临时文件失败不影响结果 */ }
    return false
  }
}

function quarantineCorruptFile(path) {
  try {
    const copy = `${path}.corrupt-${new Date().toISOString().replace(/[:.]/g, '-')}`
    copyFileSync(path, copy)
    return copy
  } catch { return '' }
}

function audit(line) {
  try {
    ensureDataDir()
    const safeLine = String(line == null ? '' : line).replace(/\r?\n|\r/g, '\\n')
    appendFileSync(AUDIT_PATH, `[${new Date().toISOString()}] ${safeLine}\n`, 'utf8')
  } catch { /* 审计失败不影响主流程 */ }
}

function defaultConfig() {
  return {
    version: 3,
    denyKeywords: [...DEFAULT_DENY_KEYWORDS],
    allowRules: JSON.parse(JSON.stringify(DEFAULT_ALLOW_RULES)),
    denyRules: [],
    hardCategories: [...DEFAULT_HARD_CATEGORIES],
    riskyThreshold: 3,
    judgeTimeoutMs: 20000,
    judgeModel: null,
    judgeReasoningEffort: null,
    learning: { enabled: true }
  }
}
function defaultLearning() {
  return { enabled: true, stats: {}, history: {} }
}

/** allowlist.json 结构校验：类型错误直接视为损坏（走 .bak 恢复/只读保护），而不是悄悄覆盖 */
function validateAllowlistShape(raw) {
  if (!isPlainObject(raw)) return '配置根必须是 JSON 对象'
  for (const k of ['denyKeywords', 'allowRules', 'denyRules', 'hardCategories']) {
    if (raw[k] !== undefined && !Array.isArray(raw[k])) return `${k} 必须是数组`
  }
  for (const k of ['denyKeywords', 'hardCategories']) {
    if (Array.isArray(raw[k]) && raw[k].some((x) => typeof x !== 'string')) return `${k} 的每一项必须是字符串`
  }
  for (const k of ['allowRules', 'denyRules']) {
    if (Array.isArray(raw[k]) && raw[k].some((x) => !isPlainObject(x))) return `${k} 的每一项必须是对象`
  }
  for (const k of ['riskyThreshold', 'judgeTimeoutMs']) {
    if (raw[k] !== undefined) {
      const n = Number(raw[k])
      if (!Number.isFinite(n) || n <= 0) return `${k} 必须是正数`
      if (k === 'judgeTimeoutMs' && n > MAX_JUDGE_TIMEOUT_MS) return `${k} 超过上限`
    }
  }
  if (raw.learning !== undefined && !isPlainObject(raw.learning)) return 'learning 必须是对象'
  if (raw.judgeReasoningEffort !== undefined && raw.judgeReasoningEffort !== null && (typeof raw.judgeReasoningEffort !== 'string' || raw.judgeReasoningEffort.length > 60)) return 'judgeReasoningEffort 必须是字符串或 null'
  if (raw.judgeModel !== undefined && raw.judgeModel !== null) {
    if (!isPlainObject(raw.judgeModel)) return 'judgeModel 必须是对象或 null'
    if (typeof raw.judgeModel.provider !== 'string' || !raw.judgeModel.provider.trim()) return 'judgeModel.provider 必须是非空字符串'
    if (typeof raw.judgeModel.model !== 'string' || !raw.judgeModel.model.trim()) return 'judgeModel.model 必须是非空字符串'
  }
  return true
}

/** 旧的自动沉淀规则用理由子串匹配，范围过宽：忽略它们（用户手写的 contains 规则不受影响） */
function isLegacyAutoRule(r) {
  if (!isPlainObject(r) || !r.contains || r.exactHash) return false
  const d = typeof r.description === 'string' ? r.description : ''
  return d.startsWith('自动沉淀：') || d.includes('flash 同类验证') || d.includes('人工确认后自动放行')
}

// 旧版（v1）自动补齐 v3 字段；补默认值时使用副本，避免修改模块级默认常量
function normalizeConfig(raw) {
  const base = defaultConfig()
  const src = isPlainObject(raw) ? raw : {}
  const cfg = { ...base, ...src }
  cfg.version = 3
  cfg.denyKeywords = Array.isArray(src.denyKeywords) ? [...src.denyKeywords] : base.denyKeywords
  cfg.allowRules = (Array.isArray(src.allowRules) ? src.allowRules : base.allowRules)
    .filter((r) => isPlainObject(r) && !isLegacyAutoRule(r))
    .map((r) => ({ ...r }))
  cfg.denyRules = (Array.isArray(src.denyRules) ? src.denyRules : []).filter(isPlainObject).map((r) => ({ ...r }))
  cfg.hardCategories = Array.isArray(src.hardCategories) ? [...src.hardCategories] : base.hardCategories
  const rt = Number(src.riskyThreshold)
  cfg.riskyThreshold = Number.isFinite(rt) && rt >= 1 ? Math.floor(rt) : 3
  const jt = Number(src.judgeTimeoutMs)
  cfg.judgeTimeoutMs = Number.isFinite(jt) ? Math.min(MAX_JUDGE_TIMEOUT_MS, Math.max(MIN_JUDGE_TIMEOUT_MS, Math.floor(jt))) : 20000
  cfg.judgeModel = isPlainObject(src.judgeModel) && typeof src.judgeModel.provider === 'string' && src.judgeModel.provider.trim() && typeof src.judgeModel.model === 'string' && src.judgeModel.model.trim()
    ? { provider: src.judgeModel.provider.trim(), model: src.judgeModel.model.trim() }
    : null
  cfg.judgeReasoningEffort = typeof src.judgeReasoningEffort === 'string' && src.judgeReasoningEffort.trim() ? src.judgeReasoningEffort.trim() : null
  cfg.learning = { ...base.learning, ...(isPlainObject(src.learning) ? src.learning : {}) }
  return cfg
}

function validateLearningShape(raw) {
  if (!isPlainObject(raw)) return '学习状态根必须是 JSON 对象'
  if (raw.stats !== undefined && !isPlainObject(raw.stats)) return 'stats 必须是对象'
  if (raw.history !== undefined && !isPlainObject(raw.history)) return 'history 必须是对象'
  return true
}

// history：每个 key 最近人工确认过的操作样本（最多 10 个）：{ fp: 操作理由 SHA-256, ctx: 理由摘要 }
function normalizeLearning(raw) {
  const src = isPlainObject(raw) ? raw : {}
  const out = defaultLearning()
  out.enabled = src.enabled !== false
  if (isPlainObject(src.stats)) {
    for (const [k, v] of Object.entries(src.stats)) {
      const n = Number(v)
      if (Number.isFinite(n) && n >= 0) out.stats[k] = Math.floor(n)
    }
  }
  if (isPlainObject(src.history)) {
    for (const [k, arr] of Object.entries(src.history)) {
      if (!Array.isArray(arr)) continue
      out.history[k] = arr
        .map((s) => typeof s === 'string' ? { fp: '', ctx: s.slice(0, 200) } : (isPlainObject(s) ? { fp: typeof s.fp === 'string' ? s.fp : '', ctx: String(s.ctx != null ? s.ctx : (s.fp || '')).slice(0, 200) } : null))
        .filter(Boolean)
        .slice(-10)
    }
  }
  return out
}

/** 加载持久化 JSON：损坏时先从 .bak 恢复；无可用备份则进入只读保护，绝不用默认值覆盖原文件 */
function loadPersistedJson(path, store, validator, normalize, label) {
  const main = readJsonCandidate(path, validator)
  if (main.status === 'ok') return { data: normalize(main.data), missing: false }
  if (main.status === 'missing') return { data: normalize(null), missing: true }
  const corruptCopy = quarantineCorruptFile(path)
  const bak = readJsonCandidate(path + '.bak', validator)
  if (bak.status === 'ok') {
    const data = normalize(bak.data)
    store.recoveredFromBackup = true
    const ok = saveJson(path, data, { skipBackup: true, force: true })
    if (ok) {
      store.error = `主文件损坏，已从 .bak 恢复${corruptCopy ? '（损坏副本：' + corruptCopy + '）' : ''}`
      console.warn(`[${NAME}] ${label}：${store.error}`)
    } else {
      store.degraded = true
      store.error = `${label} 损坏且从备份恢复写入失败；原文件已保留${corruptCopy ? '（损坏副本：' + corruptCopy + '）' : ''}`
      console.error(`[${NAME}] ${store.error}`)
    }
    return { data, missing: false }
  }
  store.degraded = true
  store.error = `${label} 损坏：${main.error}。已保留原文件，未用默认值覆盖${corruptCopy ? '（损坏副本：' + corruptCopy + '）' : ''}；请修复该文件或从 .bak 恢复。`
  console.error(`[${NAME}] ${store.error}`)
  return { data: normalize(null), missing: false }
}

let config
let learning

const cfgLoaded = loadPersistedJson(ALLOWLIST_PATH, configStore, validateAllowlistShape, normalizeConfig, '自动审批配置 allowlist.json')
config = cfgLoaded.data
if (cfgLoaded.missing) {
  if (!saveJson(ALLOWLIST_PATH, config)) {
    configStore.degraded = true
    configStore.error = '初始化写入默认配置失败；本次运行使用内存默认值'
  }
}
const learnLoaded = loadPersistedJson(LEARNING_PATH, learningStore, validateLearningShape, normalizeLearning, '学习状态 learning.json')
learning = learnLoaded.data
// enabled 以 allowlist.json 的 learning 段为单一配置源（旧 learning.json 的 enabled 仅作兼容回退）
learning.enabled = config.learning ? config.learning.enabled !== false : learning.enabled !== false

function normalizeReverts(raw) {
  const out = {}
  if (isPlainObject(raw)) {
    for (const [k, v] of Object.entries(raw)) {
      if (isPlainObject(v)) out[k] = { ...v }
    }
  }
  return out
}
// 已发送过恢复请求的事件（幂等记录）；损坏时从 .bak 恢复或拒绝覆盖
const revertsLoaded = loadPersistedJson(REVERTS_PATH, revertStore, (raw) => isPlainObject(raw) ? true : '恢复记录根必须是 JSON 对象', normalizeReverts, '恢复记录 reverts.json')
const reverts = revertsLoaded.data

// 热更新：每次审批前重新读盘 allowlist.json，使手动修改配置无需重启即可生效。
// 读取/解析失败时保留上次有效配置，不覆盖磁盘文件。
function reloadConfig() {
  const disk = readJsonCandidate(ALLOWLIST_PATH, validateAllowlistShape)
  if (disk.status === 'ok') {
    config = normalizeConfig(disk.data)
    if (configStore.degraded) { configStore.degraded = false; configStore.error = '' }
    learning.enabled = config.learning.enabled !== false
  } else if (disk.status === 'invalid') {
    configStore.error = `当前磁盘配置无法解析：${disk.error}（继续使用上次有效配置）`
  }
}

function looksDeny(text) {
  const lower = String(text || '').toLowerCase()
  const keywords = config.denyKeywords || DEFAULT_DENY_KEYWORDS
  return keywords.some((keyword) => lower.includes(String(keyword).toLowerCase()))
}

// reason 格式：`escalate sandbox to <mode>: <justification>`
function parseReason(reason) {
  const m = String(reason || '').match(/escalate\s+sandbox\s+to\s+([^\s:]+):?\s*([\s\S]*)/i)
  if (m) return { mode: m[1], justification: (m[2] || '').trim() }
  return { mode: '', justification: String(reason || '') }
}

// 规则匹配：tool / mode / category / contains / exactHash 均满足（缺省表示任意）
// exactHash 用于自动沉淀规则：仅匹配规范化后完全相同的操作理由（SHA-256）
function matchRule(rules, toolName, mode, category, justification) {
  const list = rules || []
  const j = String(justification || '').toLowerCase()
  let exactFp
  let exactReady = false
  for (const rule of list) {
    if (rule.tool && rule.tool !== toolName) continue
    if (rule.mode && rule.mode !== mode) continue
    if (rule.category && rule.category !== category) continue
    if (rule.contains && !j.includes(String(rule.contains).toLowerCase())) continue
    if (rule.exactHash) {
      if (!exactReady) { exactFp = extractOperationFingerprint(justification); exactReady = true }
      if (!exactFp || exactFp !== rule.exactHash) continue
    }
    return rule
  }
  return null
}

// 计数/学习 key：tool|mode|category（category 为 flash 判定的类别，neutral 走计数）
function learnKey(toolName, mode, category) {
  return `${toolName}|${mode || 'none'}|${category || 'none'}`
}

export default {
  name: NAME,
  // DSH 0.4.0-alpha.2 起 timer 服务键迁移为 std:timer；旧键 'timer' 会导致插件不再激活。
  // ctx.timeout()/ctx.interval() 等混入 helper 仍在 ctx 上，但调用插件必须注入 std:timer。
  inject: ['llm', 'approval', 'permissionPresets', 'agentDefaultModel', 'std:timer', 'webServer'],
  apply(ctx) {
    const llm = ctx.llm
    const permissionPresets = ctx.permissionPresets
    const agentDefaultModel = ctx.get('agentDefaultModel')
    const PRESET_NAME = 'auto-approve'
    /** 只读探测当前运行进程的权限预设目录（bundle patch 提供的 auto-approve 应在其中） */
    const getPresetSetupState = () => {
      let catalog
      try {
        if (permissionPresets && typeof permissionPresets.catalog === 'function') catalog = permissionPresets.catalog()
      } catch (error) {
        console.error(`[${NAME}] permissionPresets.catalog() failed`, error)
      }
      return getSetupState(catalog)
    }

    /** 规范化模型公布的推理档位元数据；没有公布则返回 null */
    const normalizeReasoningInfo = (r) => {
      if (!r || !Array.isArray(r.efforts)) return null
      const efforts = r.efforts
        .map((e) => ({ id: String((e && e.id) || ''), name: String((e && (e.name || e.id)) || '') }))
        .filter((e) => e.id)
      if (efforts.length === 0) return null
      return {
        efforts,
        defaultEffort: typeof r.defaultEffort === 'string' && r.defaultEffort ? r.defaultEffort : null,
      }
    }

    /** 读取当前已注册提供方与模型目录（供设置页选择判定模型） */
    const listModelCatalog = async () => {
      // 首选与 DSH 模型选择器完全相同的宿主目录（分组、失败项、默认值都来自同一个投影）
      try {
        const mc = ctx.get('modelController')
        if (mc && typeof mc.catalog === 'function') {
          const cat = await mc.catalog()
          if (cat && Array.isArray(cat.groups)) {
            const providers = []
            for (const g of cat.groups) {
              const gid = String((g && g.id) || '')
              if (!gid) continue
              const models = (Array.isArray(g.models) ? g.models : [])
                .map((m) => {
                  const reasoning = normalizeReasoningInfo(m && m.reasoning)
                  return {
                    provider: gid,
                    id: String((m && (m.id || m.model)) || ''),
                    name: String((m && (m.name || m.id || m.model)) || ''),
                    description: m && m.description ? String(m.description) : '',
                    ...(reasoning ? { reasoning } : {}),
                  }
                })
                .filter((m) => m.id)
              if (models.length > 0) providers.push({ id: gid, name: String((g && g.name) || gid), models, error: '' })
            }
            for (const f of (Array.isArray(cat.failures) ? cat.failures : [])) {
              const fid = String((f && f.id) || '')
              if (!fid || providers.some((p) => p.id === fid)) continue
              providers.push({ id: fid, name: String((f && f.name) || fid), models: [], error: String((f && f.message) || '模型目录加载失败') })
            }
            const def = cat.default && typeof cat.default.provider === 'string' && cat.default.provider && typeof cat.default.model === 'string' && cat.default.model
              ? { provider: String(cat.default.provider), model: String(cat.default.model) }
              : null
            reloadConfig()
            return { source: 'modelController.catalog', providers, defaultModel: def, current: config.judgeModel || null, reasoningEffort: config.judgeReasoningEffort || null }
          }
        }
      } catch (error) {
        console.error(`[${NAME}] modelController.catalog() failed, falling back to llm registry`, error)
      }
      let list = []
      try {
        if (llm && typeof llm.listProviders === 'function') list = llm.listProviders() || []
      } catch (error) {
        console.error(`[${NAME}] llm.listProviders() failed`, error)
      }
      const providers = []
      for (const p of Array.isArray(list) ? list : []) {
        const pid = typeof p === 'string' ? p : String((p && p.id) || '')
        if (!pid) continue
        const entry = {
          id: pid,
          name: (p && typeof p === 'object' && p.name) ? String(p.name) : pid,
          models: [],
          error: '',
        }
        try {
          if (llm && typeof llm.listModels === 'function') {
            const models = await llm.listModels(pid)
            const mapped = []
            for (const m of (Array.isArray(models) ? models : [])) {
              const item = {
                provider: String((m && m.provider) || pid),
                id: String((m && (m.id || m.model)) || ''),
                name: String((m && (m.name || m.id || m.model)) || ''),
                description: m && m.description ? String(m.description) : '',
              }
              if (!item.id) continue
              if (llm && typeof llm.resolveModelInfo === 'function') {
                try {
                  const info = await llm.resolveModelInfo(pid, item.id)
                  const reasoning = normalizeReasoningInfo(info && info.reasoning)
                  if (reasoning) item.reasoning = reasoning
                } catch { /* 元数据读取失败时仍保留该模型，只是不提供显式档位 */ }
              }
              mapped.push(item)
            }
            entry.models = mapped
          }
        } catch (error) {
          entry.error = String((error && error.message) || error)
          console.error(`[${NAME}] llm.listModels(${pid}) failed`, error)
        }
        providers.push(entry)
      }
      let defaultModel = null
      try {
        const sel = agentDefaultModel && typeof agentDefaultModel.currentSelection === 'function'
          ? agentDefaultModel.currentSelection()
          : null
        if (sel && typeof sel.provider === 'string' && sel.provider && typeof sel.model === 'string' && sel.model) {
          defaultModel = { provider: sel.provider, model: sel.model }
        }
      } catch (error) {
        console.error(`[${NAME}] agentDefaultModel.currentSelection() failed`, error)
      }
      reloadConfig()
      return { source: 'llm.registry', providers, defaultModel, current: config.judgeModel || null, reasoningEffort: config.judgeReasoningEffort || null }
    }

    /** 校验模型选择；返回保存值（null=跟随全局默认）与实际用于校验推理档位的目标模型 */
    const resolveJudgeModelChoice = (catalog, value) => {
      const isReset = value === null || value === undefined || value === '' || value === 'global'
      if (isReset) return { ok: true, model: null, target: catalog.defaultModel || null }
      if (!isPlainObject(value) || typeof value.provider !== 'string' || typeof value.model !== 'string' || !value.provider.trim() || !value.model.trim()) {
        return { ok: false, error: 'judgeModel 必须是 { provider, model } 或 null（跟随全局默认模型）' }
      }
      const provider = value.provider.trim()
      const model = value.model.trim()
      const entry = catalog.providers.find((p) => p.id === provider)
      if (!entry) return { ok: false, error: `未知的模型提供方：${provider}` }
      if (!entry.models.some((m) => m.provider === provider && m.id === model)) {
        return { ok: false, error: `模型 ${provider}/${model} 不在当前可用模型目录中` }
      }
      return { ok: true, model: { provider, model }, target: { provider, model } }
    }

    /** 找到模型目录里某个精确模型的推理档位元数据 */
    const findModelReasoning = (catalog, target) => {
      if (!target) return null
      const entry = catalog.providers.find((p) => p.id === target.provider)
      const model = entry && entry.models.find((m) => m.provider === target.provider && m.id === target.model)
      return (model && model.reasoning) || null
    }

    /** 校验推理档位：null/undefined/''/'default' = 跟随模型默认；否则必须是该模型公布的档位之一 */
    const validateJudgeEffort = (catalog, target, value) => {
      if (value === null || value === undefined || value === '' || value === 'default') return { ok: true, effort: null }
      if (typeof value !== 'string' || !value.trim() || value.length > 60) {
        return { ok: false, error: 'judgeReasoningEffort 必须是字符串或 null（跟随模型默认档位）' }
      }
      const effort = value.trim()
      if (!target) return { ok: false, error: '无法确定当前默认模型，不能选择显式推理档位；请先选择具体模型' }
      const meta = findModelReasoning(catalog, target)
      const efforts = meta && Array.isArray(meta.efforts) ? meta.efforts : []
      if (efforts.length === 0) return { ok: false, error: '当前所选模型没有公布可选推理档位，只支持跟随模型默认档位' }
      if (!efforts.some((e) => e.id === effort)) {
        return { ok: false, error: `推理档位 ${effort} 不被当前模型支持（可选：${efforts.map((e) => e.id).join(' / ')}）` }
      }
      return { ok: true, effort }
    }

    /** 保存判定模型选择：null = 跟随全局默认；否则必须存在于当前模型目录。已有显式档位在新模型不支持时重置为模型默认。 */
    const setJudgeModelSelection = async (value) => {
      reloadConfig()
      const saved = JSON.stringify(config)
      const catalog = await listModelCatalog()
      const resolved = resolveJudgeModelChoice(catalog, value)
      if (!resolved.ok) return resolved
      let nextEffort = config.judgeReasoningEffort || null
      let effortReset = false
      if (nextEffort && resolved.target) {
        const meta = findModelReasoning(catalog, resolved.target)
        if (!meta || !meta.efforts.some((e) => e.id === nextEffort)) {
          nextEffort = null
          effortReset = true
        }
      }
      config.judgeModel = resolved.model
      config.judgeReasoningEffort = nextEffort
      if (!saveJson(ALLOWLIST_PATH, config)) {
        config = JSON.parse(saved)
        const err = configStore.error
        return { ok: false, error: `保存判定模型失败${err ? '（' + err + '）' : ''}` }
      }
      audit(`CONFIG  judgeModel → ${resolved.model ? resolved.model.provider + '/' + resolved.model.model : '跟随全局默认模型'}${effortReset ? '（推理档位重置为模型默认）' : ''}`)
      return { ok: true, set: true, value: resolved.model, reasoningEffort: nextEffort, reasoningEffortReset: effortReset }
    }

    /** 一次保存模型与推理档位（设置页使用）：模型与档位先整体校验再原子写入 */
    const setJudgeSelection = async (selection) => {
      if (!isPlainObject(selection)) return { ok: false, error: 'judgeSelection 必须是对象' }
      reloadConfig()
      const saved = JSON.stringify(config)
      const catalog = await listModelCatalog()
      const modelValue = selection.model === undefined ? config.judgeModel : selection.model
      const effortValue = selection.reasoningEffort === undefined ? config.judgeReasoningEffort : selection.reasoningEffort
      const resolved = resolveJudgeModelChoice(catalog, modelValue)
      if (!resolved.ok) return resolved
      const effortResult = validateJudgeEffort(catalog, resolved.target, effortValue)
      if (!effortResult.ok) return effortResult
      config.judgeModel = resolved.model
      config.judgeReasoningEffort = effortResult.effort
      if (!saveJson(ALLOWLIST_PATH, config)) {
        config = JSON.parse(saved)
        const err = configStore.error
        return { ok: false, error: `保存判定模型失败${err ? '（' + err + '）' : ''}` }
      }
      audit(`CONFIG  judgeSelection → ${resolved.model ? resolved.model.provider + '/' + resolved.model.model : '跟随全局默认模型'} · 推理档位=${effortResult.effort || '模型默认'}`)
      return { ok: true, set: true, value: { model: resolved.model, reasoningEffort: effortResult.effort } }
    }

    // ---- “本轮对话全部批准”临时授权（仅内存，绝不跨轮/跨重启持久化）----
    // state='arming'：客户端已选择该选项，正在等待当前这次人工审批以 allowed-once 结算；
    // state='active'：当前请求已获批，本轮后续所有越界请求直接自动放行；turn/end 时立即删除。
    const turnGrants = new Map()
    const pendingHumans = new Map()
    const GRANT_ARM_TIMEOUT_MS = 15000
    const grantNow = (sessionId) => {
      const g = turnGrants.get(sessionId)
      return Boolean(g && g.state === 'active')
    }
    const clearTurnGrant = (sessionId, why) => {
      const g = turnGrants.get(sessionId)
      if (!g) return
      turnGrants.delete(sessionId)
      audit(`GRANT   session=${sessionId} 本轮全批准失效（${why}）`)
    }
    const activateArmingGrant = (sessionId) => {
      const g = turnGrants.get(sessionId)
      if (!g || g.state !== 'arming') return false
      if (Date.now() - g.createdAt > GRANT_ARM_TIMEOUT_MS) {
        turnGrants.delete(sessionId)
        audit(`GRANT   session=${sessionId} 启用超时失效`)
        return false
      }
      g.state = 'active'
      g.activatedAt = Date.now()
      audit(`GRANT   session=${sessionId} 已启用：本轮后续审批全部自动放行`)
      console.log(`[${NAME}] 本轮对话全部批准已启用 session=${sessionId}`)
      return true
    }
    const cancelArmingGrant = (sessionId, why) => {
      const g = turnGrants.get(sessionId)
      if (g && g.state === 'arming') {
        turnGrants.delete(sessionId)
        audit(`GRANT   session=${sessionId} 未启用（${why}）`)
      }
    }
    ctx.on('session/event', (session, event) => {
      try {
        if (!session || !event || event.type !== 'turn/end') return
        const sid = typeof session.id === 'string' ? session.id : ''
        // active 与 arming 状态都在轮次结束时清理，避免新的一轮被意外授权
        if (sid) clearTurnGrant(sid, '本轮结束')
      } catch { /* 生命周期监听失败不应影响会话 */ }
    })

    // ---- 自动放行事件 API（client 审查界面轮询；按会话过滤 + since 增量） ----
    let offEventsRoute = null
    try {
      if (ctx.webServer && typeof ctx.webServer.register === 'function') {
        offEventsRoute = ctx.webServer.register({
          kind: 'exact',
          path: '/api/auto-approve/events',
          handler: async (req, res) => {
            if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); res.end(); return }
            const url = new URL(req.url, 'http://localhost')
            const sessionId = url.searchParams.get('sessionId') || ''
            const since = Number.parseInt(url.searchParams.get('since') || '0', 10) || 0
            const rawLimit = Number.parseInt(url.searchParams.get('limit') || '', 10)
            const limit = Number.isInteger(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, MAX_EVENT_PAGE) : DEFAULT_EVENT_PAGE
            const matched = []
            for (const ev of loadEventsCached()) {
              if (!Number.isInteger(ev.id) || ev.id <= since) continue
              if (sessionId && ev.sessionId !== sessionId) continue
              matched.push(ev)
            }
            const total = matched.length
            const truncated = total > limit
            const events = truncated ? matched.slice(-limit) : matched
            res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-cache' })
            res.end(JSON.stringify({ events, truncated, total }))
          },
        })
        console.log(`[${NAME}] 事件 API 已注册：/api/auto-approve/events`)
      } else {
        console.warn(`[${NAME}] webServer 不可用，审查事件 API 未注册`)
      }
    } catch (error) {
      console.error(`[${NAME}] 注册事件 API 失败`, error)
    }

    // ---- 规则管理 API（设置页：查看/修改放行与阻塞规则 + 一键初始化） ----
    let offRulesRoute = null
    let offSetupRoute = null
    try {
      if (ctx.webServer && typeof ctx.webServer.register === 'function') {
        offRulesRoute = ctx.webServer.register({
          kind: 'exact',
          path: '/api/auto-approve/rules',
          handler: async (req, res) => {
            const send = (code, obj) => {
              res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-cache' })
              res.end(JSON.stringify(obj))
            }
            try {
              if (req.method === 'GET' || req.method === 'HEAD') {
                return send(200, getRulesSnapshot(getPresetSetupState()))
              }
              if (req.method === 'POST') {
                if (!isTrustedMutationRequest(req)) return send(403, { ok: false, error: 'forbidden origin' })
                const body = await readBody(req)
                const op = String(body.op || '')
                const kind = String(body.kind || '')
                if (kind === 'judgeModel') {
                  if (op !== 'set') return send(400, { ok: false, error: 'judgeModel 使用 set 操作' })
                  const result = await setJudgeModelSelection(body.value)
                  return send(result.ok ? 200 : 400, result)
                }
                if (kind === 'judgeSelection') {
                  if (op !== 'set') return send(400, { ok: false, error: 'judgeSelection 使用 set 操作' })
                  const result = await setJudgeSelection(body.value)
                  return send(result.ok ? 200 : 400, result)
                }
                const result = applyRuleOp(op, kind, body.value)
                return send(result.ok ? 200 : 400, result)
              }
              return send(405, { ok: false, error: 'method not allowed' })
            } catch (e) {
              send((e && e.statusCode) || 400, { ok: false, error: String((e && e.message) || e) })
            }
          },
        })
        offSetupRoute = ctx.webServer.register({
          kind: 'exact',
          path: '/api/auto-approve/setup',
          handler: async (req, res) => {
            const send = (code, obj) => {
              res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-cache' })
              res.end(JSON.stringify(obj))
            }
            try {
              if (req.method === 'GET' || req.method === 'HEAD') {
                return send(200, getPresetSetupState())
              }
              if (req.method === 'POST') {
                if (!isTrustedMutationRequest(req)) return send(403, { ok: false, error: 'forbidden origin' })
                // 兼容旧界面/脚本：不再写 profile 文件，只报告当前 bundle 预设是否已加载
                const state = getPresetSetupState()
                return send(200, { ok: true, status: state.configured ? 'already' : 'bundle-not-loaded', needRestart: !state.configured, ...state })
              }
              return send(405, { ok: false, error: 'method not allowed' })
            } catch (e) {
              send(400, { ok: false, error: String((e && e.message) || e) })
            }
          },
        })
        console.log(`[${NAME}] 规则/初始化 API 已注册：/api/auto-approve/rules, /setup`)
      } else {
        console.warn(`[${NAME}] webServer 不可用，规则/初始化 API 未注册`)
      }
    } catch (error) {
      console.error(`[${NAME}] 注册规则/初始化 API 失败`, error)
    }

    // ---- diff / 撤销 / 快照管理 API ----
    let offDiffRoute = null
    let offRevertRoute = null
    let offSnapStatsRoute = null
    let offSnapClearRoute = null
    let offTurnGrantRoute = null
    let offModelsRoute = null

    /** 投递消息到会话（撤销指令）；复用 workspace-panels 的 chatSend 机制 */
    const sendToSession = async (sessionId, content) => {
      // DSH 用户消息 content 必须是块数组；裸字符串会被 GUI 渲染器按字符迭代，
      // 每个字符渲染成一个「附加内容块」占位符，导致对话界面错乱（v0.5.0 事故根因）。
      const textBlock = [{ type: 'text', text: content }]
      const typertGateway = ctx.get('typertGateway')
      if (typertGateway && typeof typertGateway.invoke === 'function') {
        try {
          await typertGateway.invoke({ namespace: 'session', method: 'prompt', args: { sessionId, mode: 'queue', content: textBlock } })
          return { ok: true, via: 'gateway' }
        } catch (e) {
          console.log(`[${NAME}] gateway 投递失败，改用 followup：${(e && e.message) || e}`)
        }
      }
      const agents = ctx.get('agents')
      if (agents && typeof agents.get === 'function') {
        const agent = agents.get(sessionId)
        if (agent && typeof agent.followup === 'function') {
          agent.followup({
            id: 'ag-revert-' + Date.now().toString(36) + '-' + Math.floor(Math.random() * 1e9).toString(36),
            role: 'user',
            content: textBlock,
            source: { kind: 'user' },
          })
          return { ok: true, via: 'followup' }
        }
      }
      return { ok: false, error: '没有可用的消息投递通道' }
    }

    const revertInFlight = new Set()

    try {
      if (ctx.webServer && typeof ctx.webServer.register === 'function') {
        const send = (res, code, obj) => {
          res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-cache' })
          res.end(JSON.stringify(obj))
        }

        offDiffRoute = ctx.webServer.register({
          kind: 'exact',
          path: '/api/auto-approve/diff',
          handler: async (req, res) => {
            try {
              if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { ok: false, error: 'method not allowed' })
              const url = new URL(req.url, 'http://localhost')
              const eventId = Number.parseInt(url.searchParams.get('eventId') || '', 10)
              const path = url.searchParams.get('path') || ''
              if (!Number.isInteger(eventId) || !path) return send(res, 400, { ok: false, error: 'eventId/path 必填' })
              const snaps = loadEventSnapshots(eventId)
              // client 传的是 justification 中的原始路径（可能绝对/相对/裸文件名），多基准对齐快照的绝对路径
              const base = resolveAbsPath(path)
              const normPath = (p) => String(p || '').replace(/\\/g, '/').toLowerCase()
              const baseName = String(path).replace(/\\/g, '/').split('/').pop()
              const baseNorm = normPath(base)
              const pathNorm = normPath(path)
              const snap = snaps.find((s) => normPath(s.path) === baseNorm || normPath(s.path) === pathNorm)
                || snaps.find((s) => {
                  const sp = normPath(s.path)
                  return sp.endsWith('/' + pathNorm) || Boolean(baseName) && sp.endsWith('/' + String(baseName).toLowerCase())
                })
              if (!snap) return send(res, 404, { ok: false, error: '该事件没有此文件的快照' })
              const before = snap.content
              const after = readSnapshotFile(snap.path)
              const result = diffLines(before, after == null ? null : after)
              send(res, 200, {
                ok: true,
                path,
                eventId,
                beforeExists: before != null,
                afterExists: after != null,
                changedLines: result.changedLines,
                hunks: result.hunks || [],
                stats: result.stats,
              })
            } catch (e) {
              send(res, 400, { ok: false, error: String((e && e.message) || e) })
            }
          },
        })

        offRevertRoute = ctx.webServer.register({
          kind: 'exact',
          path: '/api/auto-approve/revert',
          handler: async (req, res) => {
            try {
              if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'method not allowed' })
              if (!isTrustedMutationRequest(req)) return send(res, 403, { ok: false, error: 'forbidden origin' })
              const body = await readBody(req)
              const sessionId = String(body.sessionId || '')
              const eventId = Number.parseInt(String(body.eventId || ''), 10)
              if (!sessionId || !Number.isInteger(eventId)) return send(res, 400, { ok: false, error: 'sessionId/eventId 必填' })
              // 读取事件信息组装恢复指令（内存索引缓存，文件变化时才重读）
              const event = findApprovalEvent(eventId)
              if (!event) return send(res, 404, { ok: false, error: '未找到该事件' })
              if (String(event.sessionId || '') !== sessionId) return send(res, 403, { ok: false, error: '事件不属于该会话，拒绝发送恢复请求' })
              if ((event.kind || 'auto') !== 'auto') return send(res, 400, { ok: false, error: '仅自动放行事件可以请求恢复' })
              const rvKey = String(eventId)
              if (reverts[rvKey] || revertInFlight.has(rvKey)) {
                return send(res, 409, { ok: false, code: 'already-reverted', error: '该事件已发送过恢复请求，不会重复投递', revert: reverts[rvKey] || null })
              }
              // 同步占位，防止并发请求在第一个 await 期间重复投递
              revertInFlight.add(rvKey)
              try {
              const files = (event.files || []).map((f) => '`' + f + '`').join('、')
              const snapDir = SNAPSHOTS_DIR
              // 快照缺失保护：快照被清除后，恢复指令应如实告知 agent，避免其盲目恢复
              const snaps = loadEventSnapshots(eventId)
              const snapHint = snaps.length > 0
                ? '审批前的文件内容快照保存在 ' + snapDir + '（按事件 ID 命名）。快照是审批前的内容，当前文件可能在此后又被其他操作或用户修改；请先对比差异，只恢复该操作造成的改动，避免覆盖后续修改。'
                : '注意：该事件已无可用快照（可能已被清除），请基于当前文件内容判断如何恢复原状；无法确定时请先说明再操作。'
              const content = '请评估并尝试把以下自动放行操作涉及的文件恢复到审批前的状态。这是发给对话的恢复请求，不是自动回滚；请先对比当前文件与快照，确认不会覆盖后续修改后再动手。\n' +
                '- 操作：' + (event.justification || event.reason || '(无说明)') + '\n' +
                '- 涉及文件：' + (files || '(未知)') + '\n' +
                '- 判定：' + (event.verdict || 'auto') + '（自动放行）\n' +
                '- 事件时间：' + (event.ts || '') + '\n' +
                snapHint
              const result = await sendToSession(sessionId, content)
              if (!result.ok) {
                audit(`REVERT-FAIL event=${eventId} session=${sessionId} | ${result.error || 'send failed'}`)
                return send(res, 500, result)
              }
              const record = { eventId, sessionId, ts: new Date().toISOString(), via: result.via || 'none' }
              reverts[rvKey] = record
              const persisted = saveJson(REVERTS_PATH, reverts)
              audit(`REVERT  event=${eventId} session=${sessionId} via=${result.via || 'none'}${persisted ? '' : ' (幂等记录未落盘)'} | ${event.justification ? event.justification.slice(0, 80) : ''}`)
              return send(res, 200, { ...result, reverted: true, persisted, record })
              } finally { revertInFlight.delete(rvKey) }
            } catch (e) {
              send(res, 400, { ok: false, error: String((e && e.message) || e) })
            }
          },
        })

        offSnapStatsRoute = ctx.webServer.register({
          kind: 'exact',
          path: '/api/auto-approve/snapshots-stats',
          handler: async (req, res) => {
            try {
              const url = new URL(req.url, 'http://localhost')
              const filterSession = url.searchParams.get('sessionId') || ''
              let count = 0
              let bytes = 0
              const ids = []
              try {
                for (const name of readdirSyncSafe(SNAPSHOTS_DIR)) {
                  if (!name.endsWith('.json')) continue
                  const id = String(name).slice(0, -'.json'.length)
                  // 按会话过滤：读快照 JSON 匹配 sessionId（无过滤时全部计入）
                  if (filterSession && !snapshotMatchesSession(join(SNAPSHOTS_DIR, name), filterSession)) continue
                  count++
                  ids.push(id)
                  try { bytes += statSyncSafe(join(SNAPSHOTS_DIR, name)) } catch { /* 跳过 */ }
                }
              } catch { /* 目录不存在 */ }
              send(res, 200, { ok: true, count, bytes, ids, sessionId: filterSession || null })
            } catch (e) {
              send(res, 400, { ok: false, error: String((e && e.message) || e) })
            }
          },
        })

        offSnapClearRoute = ctx.webServer.register({
          kind: 'exact',
          path: '/api/auto-approve/snapshots-clear',
          handler: async (req, res) => {
            try {
              if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'method not allowed' })
              if (!isTrustedMutationRequest(req)) return send(res, 403, { ok: false, error: 'forbidden origin' })
              const body = await readBody(req)
              const filterSession = String((body && body.sessionId) || '')
              let removed = 0
              try {
                for (const name of readdirSyncSafe(SNAPSHOTS_DIR)) {
                  if (!name.endsWith('.json')) continue
                  // 按会话过滤：不匹配则跳过（无过滤时全清）
                  if (filterSession && !snapshotMatchesSession(join(SNAPSHOTS_DIR, name), filterSession)) continue
                  try {
                    const full = join(SNAPSHOTS_DIR, name)
                    rmSyncSafe(full)
                    snapshotSessionIndex.delete(full)
                    removed++
                  } catch { /* 跳过 */ }
                }
              } catch { /* 目录不存在 */ }
              audit(`CONFIG  snapshots-clear session=${filterSession || '*'} removed=${removed}`)
              send(res, 200, { ok: true, removed, sessionId: filterSession || null })
            } catch (e) {
              send(res, 400, { ok: false, error: String((e && e.message) || e) })
            }
          },
        })

        // ---- 判定模型目录（设置页下拉框）----
        offModelsRoute = ctx.webServer.register({
          kind: 'exact',
          path: '/api/auto-approve/models',
          handler: async (req, res) => {
            try {
              if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { ok: false, error: 'method not allowed' })
              const catalog = await listModelCatalog()
              return send(res, 200, { ok: true, ...catalog })
            } catch (e) {
              send(res, 400, { ok: false, error: String((e && e.message) || e) })
            }
          },
        })

        // ---- 本轮对话全部批准：状态查询 / 启用 / 手动恢复逐次审批 ----
        offTurnGrantRoute = ctx.webServer.register({
          kind: 'exact',
          path: '/api/auto-approve/turn-grant',
          handler: async (req, res) => {
            try {
              if (req.method === 'GET' || req.method === 'HEAD') {
                const url = new URL(req.url, 'http://localhost')
                const sessionId = url.searchParams.get('sessionId') || ''
                const g = sessionId ? turnGrants.get(sessionId) : null
                return send(res, 200, {
                  ok: true,
                  sessionId,
                  active: Boolean(g && g.state === 'active'),
                  state: g ? g.state : 'none',
                  managed: Boolean(sessionId) && (pendingHumans.get(sessionId) || 0) > 0,
                  pending: sessionId ? (pendingHumans.get(sessionId) || 0) : 0,
                  activatedAt: g && g.activatedAt ? g.activatedAt : null,
                })
              }
              if (req.method === 'POST') {
                if (!isTrustedMutationRequest(req)) return send(res, 403, { ok: false, error: 'forbidden origin' })
                const body = await readBody(req)
                const sessionId = String((body && body.sessionId) || '')
                if (!sessionId) return send(res, 400, { ok: false, error: 'sessionId 必填' })
                const action = body.action === undefined ? 'activate' : String(body.action)
                if (action === 'revoke') {
                  const g = turnGrants.get(sessionId)
                  if (g && g.state === 'active') {
                    turnGrants.delete(sessionId)
                    audit(`GRANT   session=${sessionId} 用户手动恢复逐次审批`)
                    console.log(`[${NAME}] 本轮对话全部批准已由用户关闭 session=${sessionId}`)
                  } else if (g) {
                    cancelArmingGrant(sessionId, '用户取消')
                  }
                  return send(res, 200, { ok: true, sessionId, active: false, state: 'none' })
                }
                if (action !== 'activate') return send(res, 400, { ok: false, error: '未知 action' })
                if ((pendingHumans.get(sessionId) || 0) <= 0) {
                  return send(res, 409, { ok: false, error: '当前没有由自动审批插件等待中的人工审批请求，无法启用本轮全批准' })
                }
                turnGrants.set(sessionId, { state: 'arming', createdAt: Date.now() })
                audit(`GRANT   session=${sessionId} 用户选择「本轮对话全部批准」（等待当前审批以允许一次结算）`)
                return send(res, 200, { ok: true, sessionId, state: 'arming', active: false })
              }
              return send(res, 405, { ok: false, error: 'method not allowed' })
            } catch (e) {
              send(res, (e && e.statusCode) || 400, { ok: false, error: String((e && e.message) || e) })
            }
          },
        })

        console.log(`[${NAME}] diff/撤销/快照 API 已注册`)
      } else {
        console.warn(`[${NAME}] webServer 不可用，diff/快照 API 未注册`)
      }
    } catch (error) {
      console.error(`[${NAME}] 注册 diff/快照 API 失败`, error)
    }
    ctx.effect(() => () => {
      if (offEventsRoute) { try { offEventsRoute() } catch (e) {} }
      if (offRulesRoute) { try { offRulesRoute() } catch (e) {} }
      if (offSetupRoute) { try { offSetupRoute() } catch (e) {} }
      if (offDiffRoute) { try { offDiffRoute() } catch (e) {} }
      if (offRevertRoute) { try { offRevertRoute() } catch (e) {} }
      if (offSnapStatsRoute) { try { offSnapStatsRoute() } catch (e) {} }
      if (offSnapClearRoute) { try { offSnapClearRoute() } catch (e) {} }
      if (offTurnGrantRoute) { try { offTurnGrantRoute() } catch (e) {} }
      if (offModelsRoute) { try { offModelsRoute() } catch (e) {} }
      turnGrants.clear()
      pendingHumans.clear()
      // 干净退出：旧版本写进 profile 的预设在这里恢复；新版本的预设由 bundle 层自动随插件移除
      try { cleanupLegacyProfilePreset() } catch (e) { console.error(`[${NAME}] cleanup failed`, e) }
    })

    const resolveModel = () => {
      // 设置页显式选择的判定模型优先；未选择（null）时跟随全局默认模型
      const chosen = config.judgeModel
      if (chosen && typeof chosen.provider === 'string' && chosen.provider && typeof chosen.model === 'string' && chosen.model) {
        return { provider: chosen.provider, model: chosen.model }
      }
      try {
        const sel = agentDefaultModel && typeof agentDefaultModel.currentSelection === 'function'
          ? agentDefaultModel.currentSelection()
          : undefined
        if (sel && typeof sel.provider === 'string' && sel.provider && typeof sel.model === 'string' && sel.model) {
          return { provider: sel.provider, model: sel.model }
        }
      } catch (error) {
        console.error(`[${NAME}] agentDefaultModel.currentSelection() failed`, error)
      }
      return { provider: 'deepseek-official', model: 'deepseek-v4-flash' }
    }

    /** 设置页显式选择的推理档位；null/未设置时交给 DSH 使用模型默认档位 */
    const resolveReasoningEffort = () => {
      const effort = config.judgeReasoningEffort
      return typeof effort === 'string' && effort ? effort : undefined
    }

    /**
     * 底层 flash 调用：流式请求并累积文本输出（可取消）。
     * 由 judgeOnce / verifySimilarity 共用；异常向上抛，由 withRetry 决定重试或降级。
     * @returns {Promise<string>} 模型原始输出文本
     */
    const callFlash = async (userText, systemPrompt, signal) => {
      const { provider, model } = resolveModel()
      const reasoningEffort = resolveReasoningEffort()
      let text = ''
      const request = {
        provider,
        model,
        messages: [{ role: 'user', content: [{ type: 'text', text: userText }] }],
        system: systemPrompt,
        temperature: 0,
        signal
      }
      if (reasoningEffort) request.reasoningEffort = reasoningEffort
      // 未选择显式档位或 off 时保持 256 的小输出上限；选择需要思考的档位时省略本地 maxTokens，
      // 让 DSH/适配器的输出上限同时容纳思考与最终结论，避免 256 被思考 token 挤占而截断。
      if (!reasoningEffort || reasoningEffort === 'off') request.maxTokens = 256
      for await (const chunk of llm.stream(request)) {
        if (chunk.type === 'text-delta') text += chunk.text
        // 只收集最终答案文本；reasoning-delta 是思考过程，不参与裁决解析
        else if (chunk.type === 'finish') {
          const reason = chunk.reason || {}
          const kind = String(reason.kind || '')
          const FAIL_KINDS = new Set(['error', 'aborted', 'length', 'max_tokens', 'max-tokens', 'max_output_tokens', 'content-filter', 'content_filter', 'tool-calls', 'tool_calls'])
          if (FAIL_KINDS.has(kind)) {
            const failure = reason.failure && reason.failure.message ? reason.failure.message : kind
            throw new Error('flash 调用失败(' + kind + '): ' + failure)
          }
        }
      }
      return text
    }

    /**
     * 单次 flash 判定：输出 SAFE 或 RISKY:<category>。
     * @returns {Promise<{verdict:'safe'|'risky', category?:string}>}
     */
    const judgeOnce = async (toolName, mode, justification, signal) => {
      const user = [
        `工具: ${toolName}`,
        `目标沙箱模式: ${mode || '(非越界审批)'}`,
        `操作理由: ${justification || '(无说明)'}`,
        '',
        '请判断：执行该操作是否会造成无法回补的后果或触碰敏感资源？输出 SAFE 或 RISKY:<类别>。'
      ].join('\n')
      const text = await callFlash(user, SYSTEM_PROMPT, signal)
      return parseJudgeVerdict(text)
    }

    const SIMILARITY_PROMPT = [
      '你是操作意图一致性判断器。用户已人工批准过一些操作（同一工具、同一沙箱模式的例行操作），现在要判断一个新请求是否属于同类。',
      '',
      '你将收到：',
      '- 用户已批准的操作样本（每个样本包含操作背景和目的）',
      '- 一个新操作的背景和目的',
      '',
      '判断规则：',
      '- SAME：新操作与某个样本属于同类操作——操作对象（同一文件/目录/项目/配置/系统）或目的（同一类例行维护、同一次任务的延续）一致或高度相似',
      '- DIFFERENT：新操作的操作对象或目的与所有样本明显不同（不同文件/不同系统/不同性质的操作）',
      '',
      '只输出一个词：SAME 或 DIFFERENT。拿不准时输出 DIFFERENT。不要输出任何其他内容。'
    ].join('\n')

    /**
     * 单次「第三方同类验证」：把本次操作的背景和目的 + 用户历史确认样本给 flash，
     * 判断是否属于已确认的同类操作（语义级，不依赖关键词）。
     * @returns {Promise<{verdict:'same'|'different'}>}
     */
    const verifySimilarity = async (toolName, mode, justification, samples, signal) => {
      const sampleLines = samples
        .map((s, i) => `样本${i + 1}: ${s.ctx || s.fp || '(无描述)'}`)
        .join('\n')
      const user = [
        `工具: ${toolName}`,
        `目标沙箱模式: ${mode || '(非越界审批)'}`,
        '',
        '【用户已批准的操作样本】',
        sampleLines || '（无样本）',
        '',
        '【本次新操作】',
        `操作理由: ${justification || '(无说明)'}`,
        '',
        '请判断：新操作是否与某个已批准样本属于同类操作？输出 SAME 或 DIFFERENT。'
      ].join('\n')
      const text = await callFlash(user, SIMILARITY_PROMPT, signal)
      return parseSimilarityVerdict(text)
    }

    /**
     * 通用超时 + 重试包装：runFn(signal) 返回结果对象；
     * 超时 abort 并重试 1 次，仍失败 → { failed: true }（调用方按 fail-safe 处理）。
     * judgeOnce / verifySimilarity 共用；rejection 在 race 内消化（防 unhandled rejection）。
     */
    const withRetry = async (runFn, label) => {
      const timeoutMs = config.judgeTimeoutMs || 20000
      const runOnce = async () => {
        const controller = new AbortController()
        const timer = ctx.timeout(timeoutMs).then(() => {
          controller.abort(`dsh-approval-gate: ${label} 超时`)
          return 'timeout'
        })
        try {
          const call = runFn(controller.signal)
            .then((r) => ({ ...r, timedOut: false }))
            .catch((error) => ({ judgeError: error }))
          const result = await Promise.race([call, timer.then(() => ({ timedOut: true }))])
          if (result.judgeError) throw result.judgeError
          return result
        } finally {
          controller.abort(`dsh-approval-gate: ${label} 结束`)
        }
      }

      try {
        const first = await runOnce()
        if (!first.timedOut) return first
        console.warn(`[${NAME}] ${label} 超时(${timeoutMs}ms)，重试 1 次`)
      } catch (error) {
        console.error(`[${NAME}] ${label} 异常，重试 1 次`, error)
      }
      try {
        const second = await runOnce()
        if (!second.timedOut) return second
      } catch (error) {
        console.error(`[${NAME}] ${label} 重试仍异常`, error)
        return { failed: true }
      }
      console.warn(`[${NAME}] ${label} 两次超时(${timeoutMs}ms×2)`)
      return { failed: true }
    }

    /** flash 风险判定（带超时重试）：失败 → { verdict:'risky', category:'neutral', failed:true }（fail-safe） */
    const judgeWithFlash = async (toolName, mode, justification) => {
      const result = await withRetry((signal) => judgeOnce(toolName, mode, justification, signal), 'flash 判断')
      if (result.failed) return { verdict: 'risky', category: 'neutral', timedOut: true, failed: true }
      return result
    }

    /** 同类验证（带超时重试）：失败 → { verdict:'different', failed:true }（fail-safe：验证失败按不同类处理） */
    const verifySimilarityWithRetry = async (toolName, mode, justification, samples) => {
      const result = await withRetry((signal) => verifySimilarity(toolName, mode, justification, samples, signal), '同类验证')
      if (result.failed) return { verdict: 'different', failed: true }
      return result
    }

    /** 记录一次人工批准的样本（{fp, ctx}）；同指纹覆盖旧样本；返回本次指纹（可能为 null） */
    const recordSample = (key, justification) => {
      const fp = extractOperationFingerprint(justification)
      const ctx = String(justification || '').slice(0, 200)
      const list = (learning.history[key] || []).slice()
      const idx = fp ? list.findIndex((s) => s.fp === fp) : -1
      if (idx >= 0) list[idx] = { fp, ctx }
      else list.push({ fp, ctx })
      learning.history[key] = list.slice(-10)
      return fp
    }

    ctx.on('approval/request', async (req, next) => {
      let forwarded = false
      let forwardedOutcome
      // next()（下游人工审批）最多调用一次：下游若抛错，外层 catch 不会再次弹审批
      const nextOnce = () => {
        if (forwarded) throw new Error('内部错误：next() 被重复调用')
        forwarded = true
        return Promise.resolve().then(() => next()).then((out) => { forwardedOutcome = out; return out })
      }
      const isAborted = () => Boolean(req.signal && req.signal.aborted)
      const persistLearning = () => {
        if (!saveJson(LEARNING_PATH, learning)) audit('WARN    学习状态未落盘（磁盘写入失败，内存状态保留）')
      }
      try {
        reloadConfig()
        const session = req.agent && req.agent.session
        if (!session) return await nextOnce()
        let preset
        let presetLookupFailed = false
        try {
          preset = permissionPresets.current(session)
        } catch (error) {
          presetLookupFailed = true
          console.error(`[${NAME}] permissionPresets.current failed`, error)
        }
        const toolName = String(req.toolName || 'unknown')
        // 非沙箱越权审批（内置人工审批卡）可能只有本地化的 displayReason 而没有 reason
        const displayReason = req.displayReason && typeof req.displayReason === 'object'
          ? String(req.displayReason['zh-CN'] || req.displayReason.zh || req.displayReason.en || '')
          : ''
        const reason = String(req.reason || displayReason || '')
        const { mode, justification } = parseReason(reason)
        const sessionId = typeof session.id === 'string' ? session.id : ''

        // 非自动审批预设：仅旁路观察下游审批结果并写入审批记录，不改变审批行为。
        // 不登记 pendingHumans：该表仅表示本插件 auto-approve 预设下等待人工的请求，
        // 避免把“本轮对话全部批准”暴露给其它权限预设。
        if (preset !== PRESET_NAME) {
          const observedPreset = presetLookupFailed ? 'unknown' : String(preset || 'default')
          const meta = { path: `preset:${observedPreset}`, preset: observedPreset }
          if (isAborted()) return await nextOnce()
          recordApprovalEvent(sessionId, toolName, mode, reason, justification, 'manual-pending', { kind: 'manual-pending', ...meta })
          let out
          try {
            out = await nextOnce()
          } catch (error) {
            recordApprovalEvent(sessionId, toolName, mode, reason, justification, 'manual-closed', { kind: 'manual-closed', outcome: 'unavailable', ...meta })
            throw error
          }
          if (out === 'allowed-once') {
            recordApprovalEvent(sessionId, toolName, mode, reason, justification, 'manual-approved', { kind: 'manual-approved', ...meta })
          } else if (out === 'rejected') {
            recordApprovalEvent(sessionId, toolName, mode, reason, justification, 'manual-rejected', { kind: 'manual-rejected', ...meta })
          } else {
            recordApprovalEvent(sessionId, toolName, mode, reason, justification, 'manual-closed', { kind: 'manual-closed', outcome: out == null ? 'unknown' : String(out), ...meta })
          }
          return out
        }
        if (isAborted()) return await nextOnce()

        // 会话工作目录：相对路径快照解析的基准（DSH SessionHeader.cwd）
        const sessionCwd = (typeof session.cwd === 'string' && session.cwd)
          ? session.cwd
          : ((session.header && typeof session.header.cwd === 'string') ? session.header.cwd : '')

        // 0. 本轮对话全部批准：用户在本轮某次人工审批中选了第三个选项后，本轮后续所有越界请求直接放行
        if (grantNow(sessionId)) {
          audit(`ALLOW   ${toolName} mode=${mode || 'none'} (turn-grant) | ${reason.slice(0, 120)}`)
          recordAutoAllow(sessionId, toolName, mode, reason, justification, 'turn-grant', { baseDir: sessionCwd, turnGrant: true })
          return 'allowed-once'
        }

        /** 记录等待，再交下游人工审批；下游抛错时也记录未放行终态，避免提示条永久 pending */
        const askHuman = async (sid, tName, tMode, rsn, jst, cat, why) => {
          pendingHumans.set(sid, (pendingHumans.get(sid) || 0) + 1)
          recordApprovalEvent(sid, tName, tMode, rsn, jst, 'manual-pending', { kind: 'manual-pending', category: cat || '', path: why })
          let out
          try {
            out = await nextOnce()
          } catch (error) {
            cancelArmingGrant(sid, '人工审批通道异常')
            recordApprovalEvent(sid, tName, tMode, rsn, jst, 'manual-closed', { kind: 'manual-closed', outcome: 'unavailable', category: cat || '', path: why })
            throw error
          } finally {
            const left = (pendingHumans.get(sid) || 1) - 1
            if (left <= 0) pendingHumans.delete(sid)
            else pendingHumans.set(sid, left)
          }
          let activatedGrant = false
          if (out === 'allowed-once') activatedGrant = activateArmingGrant(sid)
          else cancelArmingGrant(sid, `当前审批结果=${out == null ? 'unknown' : String(out)}`)
          return { out, activatedGrant }
        }

        /** 人工批准的记录附加字段：是否由“本轮对话全部批准”触发/生效 */
        const grantMeta = (sid, activatedGrant) => {
          if (!activatedGrant && !grantNow(sid)) return {}
          const meta = { turnGrant: true }
          if (activatedGrant) meta.grantAction = 'approve-turn'
          return meta
        }

        // 转人工统一处理：记录 pending → 交下游（web answerer）→ 记录终态事件（关闭提示条）
        const forwardToHuman = async (sid, tName, tMode, rsn, jst, cat, why) => {
          const { out, activatedGrant } = await askHuman(sid, tName, tMode, rsn, jst, cat, why)
          if (out === 'allowed-once') {
            recordApprovalEvent(sid, tName, tMode, rsn, jst, 'manual-approved', { kind: 'manual-approved', category: cat || '', path: why, ...grantMeta(sid, activatedGrant) })
          } else if (out === 'rejected') {
            recordApprovalEvent(sid, tName, tMode, rsn, jst, 'manual-rejected', { kind: 'manual-rejected', category: cat || '', path: why })
          } else {
            // cancelled / unavailable / 超时等：明确记录“未放行”终态，避免提示条永久停在等待人工
            recordApprovalEvent(sid, tName, tMode, rsn, jst, 'manual-closed', { kind: 'manual-closed', outcome: out == null ? 'unknown' : String(out), category: cat || '', path: why })
          }
          return out
        }

        /** 自动沉淀白名单：只写 exactHash（整段规范化理由的 SHA-256），绝不写理由子串 */
        const addLearnedRule = (key, tName, tMode, tCat, hash, label) => {
          if (!learning.enabled || !hash) return false
          const rule = { tool: tName, category: tCat, exactHash: hash }
          if (tMode) rule.mode = tMode
          if (config.allowRules.some((r) => sameRule(r, rule))) return true
          rule.description = `自动沉淀：${tCat === 'neutral' ? '中立' : CATEGORY_LABELS[tCat] || tCat} ${label}`
          config.allowRules.push(rule)
          if (saveJson(ALLOWLIST_PATH, config)) {
            audit(`LEARN   ${key} 已沉淀白名单 exactHash=${hash.slice(0, 12)}…（${label}）`)
            return true
          }
          config.allowRules.pop()
          audit(`WARN    ${key} 沉淀白名单写入失败，规则未生效`)
          return false
        }

        /** 人工拒绝 → 永久人工规则（带精确操作哈希；无理由时拦住同类全部请求，拒绝从严） */
        const addDenyRule = (key, tName, tMode, tCat, hash) => {
          const rule = { tool: tName, category: tCat }
          if (tMode) rule.mode = tMode
          if (hash) rule.exactHash = hash
          if (!config.denyRules.some((r) => sameRule(r, rule))) {
            config.denyRules.push(rule)
            if (saveJson(ALLOWLIST_PATH, config)) {
              audit(`LEARN   ${key} 被人工拒绝，已升级永久人工 ${JSON.stringify(rule)}`)
            } else {
              config.denyRules.pop()
              audit(`WARN    ${key} 拒绝规则写入失败，本次仍按拒绝处理`)
            }
          }
        }

        // 1. DENY 层：不可逆危险词 → 转人工（fail-safe，最高优先）
        if (looksDeny(toolName + ' ' + reason)) {
          audit(`DENY    ${toolName} mode=${mode || 'none'} | ${reason.slice(0, 160)}`)
          return await forwardToHuman(sessionId, toolName, mode, reason, justification, '', 'deny')
        }

        // 2. 白名单层：命中规则 → 直接放行（确定性，不过 flash）
        const matchedRule = matchRule(config.allowRules, toolName, mode, null, justification)
        if (matchedRule) {
          audit(`ALLOW   ${toolName} mode=${mode || 'none'} (rule: ${matchedRule.description || 'matched'})`)
          recordAutoAllow(sessionId, toolName, mode, reason, justification, 'rule', { baseDir: sessionCwd })
          return 'allowed-once'
        }

        // 3. flash 判定
        const { verdict, category, timedOut, failed } = await judgeWithFlash(toolName, mode, justification)
        if (isAborted()) return await nextOnce()

        if (verdict === 'safe') {
          audit(`ALLOW   ${toolName} mode=${mode || 'none'} (flash-safe${timedOut ? '，重试后' : ''})`)
          recordAutoAllow(sessionId, toolName, mode, reason, justification, 'flash-safe', { baseDir: sessionCwd })
          return 'allowed-once'
        }

        const cat = category || 'neutral'

        // 4a. flash 完全失败（超时×2/异常×2）→ 转人工（fail-safe：无法判断绝不自动放行）
        if (failed) {
          audit(`FAILED  ${toolName} mode=${mode || 'none'} → 人工 | ${reason.slice(0, 120)}`)
          return await forwardToHuman(sessionId, toolName, mode, reason, justification, cat, 'flash-failed')
        }

        // 4b. 硬风险类别（deletion/credential/remote/system/bulk）→ 直接转人工（必须人工确认，不计数不学习）
        const hard = config.hardCategories || DEFAULT_HARD_CATEGORIES
        if (hard.includes(cat)) {
          audit(`HARD    ${toolName} mode=${mode || 'none'} category=${cat} → 人工 | ${reason.slice(0, 120)}`)
          return await forwardToHuman(sessionId, toolName, mode, reason, justification, cat, 'hard-category')
        }

        // 4c. 协议外类别（模型输出未知类别）→ 判定不可靠，fail-safe 转人工
        if (cat !== 'neutral') {
          audit(`UNKNOWN ${toolName} mode=${mode || 'none'} category=${cat} → 人工 | ${reason.slice(0, 120)}`)
          return await forwardToHuman(sessionId, toolName, mode, reason, justification, cat, 'unknown-category')
        }

        // 4d. denyRules 命中（此前用户裁决拒绝过的 key）→ 直接转人工（拒绝优先于沉淀）
        if (matchRule(config.denyRules, toolName, mode, cat, justification)) {
          audit(`DENYRULE ${toolName} mode=${mode || 'none'} category=${cat} → 人工 | ${reason.slice(0, 120)}`)
          return await forwardToHuman(sessionId, toolName, mode, reason, justification, cat, 'deny-rule')
        }

        // 4e. 沉淀规则（带 category 的学习规则，用户批准过）→ 直接放行，不再计数
        const key = learnKey(toolName, mode, cat)
        const learnedRule = matchRule(config.allowRules, toolName, mode, cat, justification)
        if (learnedRule) {
          audit(`ALLOW   ${toolName} mode=${mode || 'none'} (rule: ${learnedRule.description || '沉淀规则'})`)
          delete learning.stats[key]
          persistLearning()
          recordAutoAllow(sessionId, toolName, mode, reason, justification, 'learned', { baseDir: sessionCwd })
          return 'allowed-once'
        }

        // 4f. 中立类别（neutral）：人工确认学习制——同一 key 被确认满 N 次后，仅当理由哈希与确认样本完全一致、
        //     或 flash 判为同类操作时才自动放行并沉淀精确规则；否则仍转人工。
        const threshold = config.riskyThreshold || 3
        const confirmed = learning.stats[key] || 0

        if (confirmed >= threshold) {
          const fingerprint = extractOperationFingerprint(justification)
          const samples = learning.history[key] || []
          const fpHit = Boolean(fingerprint) && samples.some((s) => s.fp === fingerprint)

          if (fpHit) {
            // ① 与用户确认过的操作理由完全一致（SHA-256 精确命中）→ 自动放行 + 沉淀精确规则
            addLearnedRule(key, toolName, mode, cat, fingerprint, '人工确认后自动放行')
            audit(`ALLOW   ${toolName} mode=${mode || 'none'} (neutral-learned=${confirmed + 1}/${threshold}) | ${reason.slice(0, 100)}`)
            delete learning.stats[key]
            delete learning.history[key]
            persistLearning()
            recordAutoAllow(sessionId, toolName, mode, reason, justification, 'fpHit', { baseDir: sessionCwd })
            return 'allowed-once'
          }

          if (samples.length > 0) {
            // 理由不完全相同 → flash 语义同类验证：把本次操作背景 + 用户确认样本给 flash
            const sim = await verifySimilarityWithRetry(toolName, mode, justification, samples)
            if (isAborted()) return await nextOnce()
            if (sim.verdict === 'same') {
              // 判同类 → 本次自动放行；有精确哈希则沉淀“同一理由”规则（旧样本或空理由不沉淀）
              if (learning.enabled && fingerprint) {
                addLearnedRule(key, toolName, mode, cat, fingerprint, 'flash 同类验证')
                delete learning.stats[key]
                delete learning.history[key]
                persistLearning()
              } else {
                // 无可用哈希或学习关闭：不沉淀，保留样本与阈值位（下次不同理由仍靠 flash 验证放行）
                audit(`SAME    ${toolName} mode=${mode || 'none'} category=${cat} flash 判同类（未沉淀）| ${reason.slice(0, 100)}`)
              }
              audit(`ALLOW   ${toolName} mode=${mode || 'none'} (flash-same) | ${reason.slice(0, 100)}`)
              recordAutoAllow(sessionId, toolName, mode, reason, justification, 'flash-same', { baseDir: sessionCwd })
              return 'allowed-once'
            }
            // 判 DIFFERENT / 验证失败 → 落人工确认
            audit(`SIMDIFF ${toolName} mode=${mode || 'none'} category=${cat} flash 判不同类 → 人工 | ${reason.slice(0, 120)}`)
          }

          // 指纹未命中（且无样本可验证 / 判不同类）：转人工确认
          audit(`RISKY   ${toolName} mode=${mode || 'none'} category=${cat} confirm=${confirmed + 1}/${threshold}（操作未确认过）→ 人工 outcome=? | ${reason.slice(0, 120)}`)
          const askResult = await askHuman(sessionId, toolName, mode, reason, justification, cat, 'neutral-confirm')
          const outcome = askResult.out
          const activatedGrant = askResult.activatedGrant
          audit(`OUTCOME ${key} outcome=${outcome} | ${reason.slice(0, 80)}`)
          if (outcome === 'allowed-once') {
            if (learning.enabled) {
              // 批准 → 记录本次操作样本（背景+理由哈希）；计数保持阈值位
              recordSample(key, justification)
              persistLearning()
              recordApprovalEvent(sessionId, toolName, mode, reason, justification, 'manual-approved', { kind: 'manual-approved', learningCount: confirmed, threshold, category: cat, path: 'neutral-confirm', ...grantMeta(sessionId, activatedGrant) })
            } else {
              recordApprovalEvent(sessionId, toolName, mode, reason, justification, 'manual-approved', { kind: 'manual-approved', category: cat, path: 'neutral-confirm', ...grantMeta(sessionId, activatedGrant) })
            }
          } else if (outcome === 'rejected') {
            addDenyRule(key, toolName, mode, cat, fingerprint)
            delete learning.stats[key]
            delete learning.history[key]
            persistLearning()
            recordApprovalEvent(sessionId, toolName, mode, reason, justification, 'manual-rejected', { kind: 'manual-rejected', category: cat, path: 'neutral-reject' })
          } else {
            recordApprovalEvent(sessionId, toolName, mode, reason, justification, 'manual-closed', { kind: 'manual-closed', outcome: outcome == null ? 'unknown' : String(outcome), category: cat, path: 'neutral-confirm' })
          }
          return outcome
        }

        // 前 N 次 → 人工确认
        audit(`RISKY   ${toolName} mode=${mode || 'none'} category=${cat} confirm=${confirmed + 1}/${threshold} → 人工 outcome=? | ${reason.slice(0, 120)}`)
        const askResult = await askHuman(sessionId, toolName, mode, reason, justification, cat, 'neutral-confirm')
        const outcome = askResult.out
        const activatedGrant = askResult.activatedGrant
        audit(`OUTCOME ${key} outcome=${outcome} | ${reason.slice(0, 80)}`)

        if (outcome === 'allowed-once') {
          if (learning.enabled) {
            // 批准 → 确认计数 +1，并记录本次操作样本（未达阈值，下次同类仍人工确认）
            learning.stats[key] = confirmed + 1
            recordSample(key, justification)
            persistLearning()
            recordApprovalEvent(sessionId, toolName, mode, reason, justification, 'manual-approved', { kind: 'manual-approved', learningCount: confirmed + 1, threshold, category: cat, path: 'neutral-confirm', ...grantMeta(sessionId, activatedGrant) })
          } else {
            recordApprovalEvent(sessionId, toolName, mode, reason, justification, 'manual-approved', { kind: 'manual-approved', category: cat, path: 'neutral-confirm', ...grantMeta(sessionId, activatedGrant) })
          }
        } else if (outcome === 'rejected') {
          // 拒绝 → 升级为永久人工规则（带精确操作哈希；无理由时拦全部同类，拒绝从严）
          const fingerprint = extractOperationFingerprint(justification)
          addDenyRule(key, toolName, mode, cat, fingerprint)
          delete learning.stats[key]
          delete learning.history[key]
          persistLearning()
          recordApprovalEvent(sessionId, toolName, mode, reason, justification, 'manual-rejected', { kind: 'manual-rejected', category: cat, path: 'neutral-reject' })
        } else {
          // cancelled/unavailable 等：不计数（下次仍人工确认），但写明确终态关闭提示条
          recordApprovalEvent(sessionId, toolName, mode, reason, justification, 'manual-closed', { kind: 'manual-closed', outcome: outcome == null ? 'unknown' : String(outcome), category: cat, path: 'neutral-confirm' })
        }
        return outcome
      } catch (error) {
        console.error(`[${NAME}] 判断过程出错，回退人工`, error)
        // 下游已经调用过则不再调用；结果未知时按 unavailable 返回（绝不自动放行）
        if (forwarded) return forwardedOutcome === undefined ? 'unavailable' : forwardedOutcome
        try {
          return await nextOnce()
        } catch (fallbackError) {
          console.error(`[${NAME}] 回退人工审批也失败`, fallbackError)
          return 'unavailable'
        }
      }
    }, { prepend: true })

    console.log(`[${NAME}] v3 已挂载：DENY→白名单→flash(SAFE/硬类别/中立计数${config.riskyThreshold})→denyRules→裁决学习（配置: ${ALLOWLIST_PATH}）`)
  },
}

// 纯函数导出：供隔离回归测试直接验证解析、路径提取与规则匹配（不参与插件运行时契约）
export { extractFiles, extractPathCandidates, extractOperationFingerprint, matchRule, normalizeConfig, validateAllowlistShape, diffLines, removeLegacyAutoApproveBlock, getSetupState, cleanupLegacyProfilePreset }
