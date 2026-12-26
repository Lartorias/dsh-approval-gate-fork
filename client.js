/**
 * dsh-approval-auto — 自动审批审查界面（浏览器端 bundle）
 *
 * 提供两处 UI（严格按 DSH 设计语言，--dsw-alias-* tokens）：
 * 1. ✅ 自动放行提示条：conversation.input.dock（输入框上方独立行，order=30，
 *    排在 todo/goal/queue 之下；无事件时完全隐藏不占位；不随流式对话滚动）
 * 2. 「审批」历史视图：conversation.view（order=20，chat=0/trajectory=10 →
 *    tab 显示在「轨迹」右侧），展示当前会话所有自动放行的动作时间线
 *    （命令、原因、涉及文件、判定路径、时间）
 *
 * 数据源：轮询 host 提供的 GET /api/auto-approve/events?sessionId=&since=
 * （events.jsonl 由 host 插件在每次自动放行时追加）。
 */
window.__ModuleLoader__.load({
  id: 'dsh-approval-auto',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })
    const React = require('react')

    const CSS = `
.ag-notice{box-sizing:border-box;width:calc(100% - var(--dsh-composer-side-clearance) - var(--dsh-composer-side-clearance) - var(--dsh-composer-dock-inset) - var(--dsh-composer-dock-inset));max-width:calc(var(--dsh-composer-card-max-width) - var(--dsh-composer-dock-inset) - var(--dsh-composer-dock-inset));margin:0 auto;flex:none}
.ag-notice-card{box-sizing:border-box;display:flex;align-items:center;gap:10px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);border-radius:12px;padding:6px 10px 6px 12px;box-shadow:var(--dsw-shadow-lv1)}
.ag-notice-card-pending{border-color:var(--dsw-alias-state-warn-primary);background:var(--dsw-alias-state-warn-tertiary)}
.ag-notice-card-manual{border-color:var(--dsw-alias-state-warn-primary)}
.ag-notice-glyph{color:var(--dsw-alias-state-success-primary);flex:none;display:inline-flex;align-items:center;justify-content:center}
.ag-notice-glyph-warn{color:var(--dsw-alias-state-warn-label);flex:none;display:inline-flex;align-items:center;justify-content:center;font-size:13px;line-height:16px;width:16px;height:16px}
.ag-notice-glyph-err{color:var(--dsw-alias-state-error-primary);flex:none;display:inline-flex;align-items:center;justify-content:center;font-size:13px;line-height:16px;width:16px;height:16px}
.ag-notice-body{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:1px}
.ag-notice-head{display:flex;align-items:center;gap:8px;min-width:0}
.ag-notice-tool{flex:none;color:var(--dsw-alias-label-primary);font:500 12px/18px var(--ds-font-family-code)}
.ag-notice-text{flex:1 1 auto;min-width:0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;text-overflow:ellipsis;white-space:nowrap;overflow:hidden}
.ag-notice-meta{display:flex;align-items:center;gap:8px}
.ag-tag{box-sizing:border-box;flex:none;height:18px;color:var(--dsw-alias-state-success-primary);background:var(--dsw-alias-state-success-tertiary);border-radius:9px;align-items:center;padding:0 8px;font-size:11px;line-height:18px;display:inline-flex;letter-spacing:.02em}
.ag-tag-neutral{color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-module-platform)}
.ag-tag-warn{box-sizing:border-box;flex:none;height:18px;color:var(--dsw-alias-state-warn-label);background:var(--dsw-alias-state-warn-tertiary);border-radius:9px;align-items:center;padding:0 8px;font-size:11px;line-height:18px;display:inline-flex;letter-spacing:.02em}
.ag-tag-err{box-sizing:border-box;flex:none;height:18px;color:var(--dsw-alias-state-error-primary);background:var(--dsw-alias-interactive-bg-hover-danger);border-radius:9px;align-items:center;padding:0 8px;font-size:11px;line-height:18px;display:inline-flex;letter-spacing:.02em}
.ag-time{flex:none;color:var(--dsw-alias-label-caption);font-size:11px;line-height:16px;font-variant-numeric:tabular-nums}
.ag-notice-close{width:24px;height:24px;flex:none;color:var(--dsw-alias-label-tertiary);cursor:pointer;background:transparent;border:none;border-radius:999px;display:inline-flex;align-items:center;justify-content:center;padding:0}
.ag-notice-close:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary)}
.ag-view{box-sizing:border-box;height:100%;min-height:0;display:flex;flex-direction:column;background:var(--dsw-alias-bg-layer-1);position:relative}
.ag-view::after{content:"";pointer-events:none;position:absolute;left:0;right:0;bottom:0;height:32px;z-index:3;background:linear-gradient(180deg, color-mix(in srgb, var(--dsw-alias-bg-layer-1) 0%, transparent) 0px, var(--dsw-alias-bg-layer-1) 32px)}
.ag-view-head{box-sizing:border-box;flex:none;border-bottom:1px solid var(--dsw-alias-border-l2);padding:10px 14px 8px;display:flex;flex-direction:column;gap:2px}
.ag-view-title{color:var(--dsw-alias-label-primary);font-size:14px;font-weight:500;line-height:22px}
.ag-view-sub{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}
.ag-list{flex:1 1 auto;min-height:0;overflow-y:auto;padding:8px 14px 48px;display:flex;flex-direction:column;gap:2px}
.ag-row{box-sizing:border-box;display:flex;gap:10px;padding:9px 10px;border-radius:10px;transition:background .1s ease}
.ag-row:hover{background:var(--dsw-alias-interactive-bg-hover)}
.ag-row-rail{flex:none;display:flex;flex-direction:column;align-items:center;gap:4px;padding-top:2px}
.ag-row-glyph{color:var(--dsw-alias-state-success-primary);flex:none;display:inline-flex}
.ag-row-glyph-warn{color:var(--dsw-alias-state-warn-label);flex:none;display:inline-flex;font-size:12px;line-height:16px;width:14px;height:14px;align-items:center;justify-content:center}
.ag-row-glyph-err{color:var(--dsw-alias-state-error-primary);flex:none;display:inline-flex;font-size:12px;line-height:16px;width:14px;height:14px;align-items:center;justify-content:center}
.ag-row-line{flex:1 1 auto;flex:none;width:1px;background:var(--dsw-alias-border-l1);min-height:10px}
.ag-row:last-child .ag-row-line{display:none}
.ag-row-body{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:4px}
.ag-row-top{display:flex;align-items:center;gap:8px;min-width:0}
.ag-row-tool{flex:none;color:var(--dsw-alias-label-primary);font:500 12px/18px var(--ds-font-family-code)}
.ag-row-reason{flex:1 1 auto;min-width:0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;word-break:break-all;white-space:pre-wrap}
.ag-row-files{display:flex;flex-wrap:wrap;gap:4px}
.ag-file-chip{box-sizing:border-box;max-width:260px;height:20px;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l1);border-radius:5px;align-items:center;padding:0 7px;font:11px/18px var(--ds-font-family-code);display:inline-flex;text-overflow:ellipsis;white-space:nowrap;overflow:hidden}
.ag-empty{flex:1 1 auto;color:var(--dsw-alias-label-tertiary);display:flex;align-items:center;justify-content:center;font-size:13px;line-height:20px;padding:24px}
.ag-loading{flex:1 1 auto;color:var(--dsw-alias-label-tertiary);display:flex;align-items:center;justify-content:center;font-size:13px;line-height:20px;padding:24px}
.ag-mono{font-family:var(--ds-font-family-code)}
.ag-set{box-sizing:border-box;width:100%;max-width:720px;padding:0 0 28px;color:var(--dsw-alias-label-primary);flex-direction:column;gap:12px;display:flex}
.ag-set-title{color:var(--dsw-alias-label-primary);margin:0;font-size:16px;font-weight:500;line-height:24px}
.ag-set-intro{color:var(--dsw-alias-label-tertiary);margin:0;font-size:14px;line-height:22px}
.ag-set-card{border:1px solid var(--dsw-alias-border-l2);border-radius:12px;flex-direction:column;gap:12px;padding:12px 14px;display:flex}
.ag-set-card-head{flex-direction:column;gap:4px;display:flex}
.ag-set-card-title{color:var(--dsw-alias-label-primary);align-items:center;gap:8px;font-size:14px;font-weight:500;line-height:20px;display:flex}
.ag-set-stage{box-sizing:border-box;flex:none;height:20px;color:var(--dsw-alias-state-business-primary);background:var(--dsw-alias-state-business-tertiary);border-radius:10px;align-items:center;padding:0 8px;font-size:11px;font-weight:500;line-height:20px;display:inline-flex;letter-spacing:.02em}
.ag-set-card-sub{color:var(--dsw-alias-label-tertiary);margin:0;font-size:13px;line-height:20px}
.ag-set-note{color:var(--dsw-alias-state-warn-label);margin:0;font-size:13px;line-height:20px}
.ag-set-ok{color:var(--dsw-alias-state-success-primary);margin:0;font-size:13px;line-height:20px}
.ag-set-err{color:var(--dsw-alias-state-error-primary);margin:0;font-size:13px;line-height:20px}
.ag-set-row{flex-wrap:wrap;gap:8px;display:flex}
.ag-set-input{box-sizing:border-box;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);height:32px;min-width:0;color:var(--dsw-alias-label-primary);font:inherit;border-radius:8px;outline:none;padding:0 10px;font-size:13px;line-height:20px;font-family:var(--ds-font-family-code)}
.ag-set-input:focus{border-color:var(--dsw-alias-state-business-primary);box-shadow:0 0 0 2px color-mix(in srgb, var(--dsw-alias-state-business-primary) 18%, transparent)}
.ag-set-input::placeholder{color:var(--dsw-alias-label-caption)}
.ag-set-input-num{width:96px}
.ag-set-model-select{flex:1 1 280px;min-width:220px;max-width:100%;padding:0 8px}
.ag-set-reasoning-select{flex:0 1 220px;min-width:180px;max-width:100%;padding:0 8px}
.ag-set-btn{box-sizing:border-box;height:32px;color:var(--dsw-alias-label-primary);cursor:pointer;font:inherit;border:1px solid var(--dsw-alias-border-l2);background:transparent;border-radius:16px;justify-content:center;align-items:center;gap:4px;padding:0 14px;font-size:13px;line-height:20px;display:inline-flex;white-space:nowrap}
.ag-set-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.ag-set-btn:disabled{opacity:.4;cursor:default}
.ag-set-btn-primary{border:none;background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground)}
.ag-set-btn-primary:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover)}
.ag-set-btn-danger{color:var(--dsw-alias-state-error-primary)}
.ag-set-btn-danger:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-danger)}
.ag-set-list{flex-direction:column;gap:6px;display:flex}
.ag-set-item{border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);border-radius:8px;align-items:center;gap:8px;padding:6px 10px;min-width:0;display:flex}
.ag-set-item-label{flex:1 1 auto;min-width:0;color:var(--dsw-alias-label-primary);font-size:12px;line-height:18px;font-family:var(--ds-font-family-code);word-break:break-all}
.ag-set-item-meta{flex:none;color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px;white-space:nowrap}
.ag-set-item-del{flex:none;width:24px;height:24px;color:var(--dsw-alias-label-tertiary);cursor:pointer;background:transparent;border:none;border-radius:6px;display:inline-flex;align-items:center;justify-content:center;font-size:12px;padding:0}
.ag-set-item-del:hover{background:var(--dsw-alias-interactive-bg-hover-danger);color:var(--dsw-alias-state-error-primary)}
.ag-set-empty{color:var(--dsw-alias-label-caption);margin:0;font-size:13px;line-height:20px;padding:4px 2px}
.ag-set-tag{box-sizing:border-box;flex:none;height:18px;border-radius:9px;align-items:center;padding:0 8px;font-size:11px;line-height:18px;display:inline-flex;letter-spacing:.02em}
.ag-set-tag-blue{color:var(--dsw-alias-state-business-primary);background:var(--dsw-alias-state-business-tertiary)}
.ag-set-tag-green{color:var(--dsw-alias-state-success-primary);background:var(--dsw-alias-state-success-tertiary)}
.ag-set-tag-gray{color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-module-platform)}
.ag-set-tag-red{color:var(--dsw-alias-state-error-primary);background:var(--dsw-alias-interactive-bg-hover-danger)}
.ag-set-grid{grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:6px;display:grid}
.ag-set-hc{box-sizing:border-box;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);border-radius:8px;color:var(--dsw-alias-label-secondary);align-items:center;justify-content:center;gap:6px;height:30px;font-size:12px;line-height:18px;display:inline-flex}
.ag-set-learn{flex-direction:column;gap:8px;display:flex}
.ag-set-learn-item{border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);border-radius:8px;align-items:center;gap:8px;padding:6px 10px;min-width:0;display:flex}
.ag-set-learn-info{flex:1 1 auto;min-width:0;flex-direction:column;gap:2px;display:flex}
.ag-set-learn-key{color:var(--dsw-alias-label-primary);font-size:12px;line-height:18px;font-family:var(--ds-font-family-code);word-break:break-all}
.ag-set-learn-sub{color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px}
.ag-set-learn-stop{flex:none;height:24px;color:var(--dsw-alias-state-error-primary);cursor:pointer;font:inherit;background:transparent;border:1px solid var(--dsw-alias-border-l2);border-radius:12px;align-items:center;padding:0 10px;font-size:12px;line-height:24px;display:inline-flex;white-space:nowrap}
.ag-set-learn-stop:hover{background:var(--dsw-alias-interactive-bg-hover-danger)}
.ag-diff-overlay{position:fixed;inset:0;z-index:900;display:flex;align-items:center;justify-content:center;background:var(--dsw-alias-bg-mask-1);backdrop-filter:var(--dsw-mask-blur)}
.ag-diff-panel{box-sizing:border-box;width:min(760px,calc(100vw - 48px));max-height:min(720px,calc(100vh - 48px));display:flex;flex-direction:column;background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l1);border-radius:16px;box-shadow:var(--dsw-shadow-lv3);overflow:hidden}
.ag-diff-head{box-sizing:border-box;flex:none;border-bottom:1px solid var(--dsw-alias-border-l2);padding:12px 14px;display:flex;flex-direction:column;gap:4px}
.ag-diff-title{color:var(--dsw-alias-label-primary);font-size:14px;font-weight:500;line-height:22px;display:flex;align-items:center;gap:8px}
.ag-diff-path{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px;font-family:var(--ds-font-family-code);word-break:break-all}
.ag-diff-stats{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
.ag-diff-stats-add{color:var(--dsw-alias-state-success-primary)}
.ag-diff-stats-del{color:var(--dsw-alias-state-error-primary)}
.ag-diff-body{flex:1 1 auto;min-height:0;overflow-y:auto;padding:8px 10px;display:flex;flex-direction:column;font-family:var(--ds-font-family-code);font-size:12px;line-height:19px}
.ag-diff-line{box-sizing:border-box;display:flex;gap:8px;padding:1px 8px;white-space:pre-wrap;word-break:break-all;min-width:0}
.ag-diff-line-add{background:var(--dsw-alias-state-success-tertiary);color:var(--dsw-alias-label-primary)}
.ag-diff-line-del{background:var(--dsw-alias-interactive-bg-hover-danger);color:var(--dsw-alias-state-error-primary)}
.ag-diff-line-ctx{background:transparent;color:var(--dsw-alias-label-secondary)}
.ag-diff-line-add .ag-diff-marker{color:var(--dsw-alias-state-success-primary)}
.ag-diff-line-del .ag-diff-marker{color:var(--dsw-alias-state-error-primary)}
.ag-diff-line-ctx .ag-diff-marker{color:var(--dsw-alias-label-tertiary)}
.ag-diff-marker{flex:none;width:16px;user-select:none}
.ag-diff-line-no{flex:none;width:52px;color:var(--dsw-alias-label-caption);text-align:right;user-select:none;font-variant-numeric:tabular-nums}
.ag-diff-text{flex:1 1 auto;min-width:0}
.ag-diff-hunk-sep{box-sizing:border-box;flex:none;display:flex;align-items:center;justify-content:center;color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px;padding:2px 8px;border-top:1px solid var(--dsw-alias-border-l1);border-bottom:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2);margin:2px 0;user-select:none}
.ag-diff-empty{color:var(--dsw-alias-label-tertiary);font-size:13px;line-height:20px;padding:16px;text-align:center}
.ag-diff-foot{box-sizing:border-box;flex:none;border-top:1px solid var(--dsw-alias-border-l2);padding:10px 14px;display:flex;align-items:center;gap:8px;justify-content:flex-end}
.ag-file-chip-snap{cursor:pointer;border-color:var(--dsw-alias-state-business-primary);color:var(--dsw-alias-state-business-primary)}
.ag-file-chip-snap:hover{background:var(--dsw-alias-interactive-bg-hover)}
.ag-snap-bar{flex:none;display:flex;align-items:center;gap:8px;padding:6px 14px 10px;border-bottom:1px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px;flex-wrap:wrap}
.ag-snap-bar b{color:var(--dsw-alias-label-secondary);font-weight:500}
.ag-snap-bar-spacer{flex:1 1 auto}

/* ---- 本轮对话全部批准：审批卡片 / 状态指示 ---- */
.ag-approval-root{box-sizing:border-box;display:flex;flex-direction:column;align-items:center;padding:8px calc(var(--dsh-composer-side-clearance, 16px) + 16px) 12px}
.ag-approval-card{overflow:hidden;width:100%;max-width:var(--dsh-chat-content-width, 720px);border:1px solid var(--dsw-alias-state-warn-secondary);border-radius:var(--dsw-radius-xl, 16px);background:var(--dsw-specific-input-major, var(--dsw-alias-bg-layer-1));box-shadow:var(--dsw-shadow-lv2)}
.ag-approval-strip{display:flex;align-items:center;gap:8px;padding:10px 16px;background:var(--dsw-alias-state-warn-tertiary);color:var(--dsw-alias-state-warn-primary);font-size:13px;line-height:18px}
.ag-approval-strip-dot{flex:none;font-size:11px;line-height:16px}
.ag-approval-body{box-sizing:border-box;display:flex;flex-direction:column;gap:6px;max-height:var(--dsh-composer-text-max-height, 240px);overflow-y:auto;padding:12px 16px 0}
.ag-approval-headline{color:var(--dsw-alias-label-primary);font-size:15px;font-weight:500;line-height:24px;word-break:break-word}
.ag-approval-desc{margin:0;color:var(--dsw-alias-label-secondary);font-size:13px;line-height:20px;word-break:break-word;white-space:pre-wrap}
.ag-approval-note{margin:0;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}
.ag-approval-error{margin:0;padding:0 16px 8px;color:var(--dsw-alias-state-error-primary);font-size:12px;line-height:18px}
.ag-approval-actions{display:flex;align-items:center;justify-content:flex-end;flex-wrap:wrap;gap:8px;padding:14px 16px}
.ag-approval-btn{box-sizing:border-box;height:32px;padding:0 14px;border-radius:16px;border:1px solid var(--dsw-alias-border-l2);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:20px;cursor:pointer;white-space:nowrap;display:inline-flex;align-items:center;justify-content:center}
.ag-approval-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.ag-approval-btn:disabled{opacity:.4;cursor:default}
.ag-approval-btn-danger:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-danger);color:var(--dsw-alias-state-error-primary)}
.ag-approval-btn-grant{border-color:var(--dsw-alias-state-warn-secondary);background:var(--dsw-alias-state-warn-tertiary);color:var(--dsw-alias-state-warn-label)}
.ag-approval-btn-grant:hover:not(:disabled){background:var(--dsw-alias-state-warn-secondary)}
.ag-approval-btn-primary{border:none;background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground)}
.ag-approval-btn-primary:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover)}
.ag-grant-bar{box-sizing:border-box;display:flex;align-items:center;gap:8px;border:1px solid var(--dsw-alias-state-warn-primary);background:var(--dsw-alias-state-warn-tertiary);border-radius:12px;padding:6px 10px 6px 12px;margin-bottom:6px;color:var(--dsw-alias-state-warn-label);font-size:12px;line-height:18px}
.ag-grant-dot{flex:none;font-size:11px;line-height:16px;color:var(--dsw-alias-state-warn-primary)}
.ag-grant-text{flex:1 1 auto;min-width:0;font-weight:500}
.ag-grant-btn{flex:none;height:24px;padding:0 10px;border-radius:12px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:22px;cursor:pointer;white-space:nowrap}
.ag-grant-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.ag-grant-btn:disabled{opacity:.4;cursor:default}
`

    const VERDICT_LABELS = {
      rule: '白名单规则',
      'flash-safe': 'Flash 判定安全',
      learned: '沉淀规则',
      fpHit: '已确认操作',
      'flash-same': 'Flash 同类验证',
      'turn-grant': '本轮全批准'
    }
    const VERDICT_NEUTRAL = new Set(['rule', 'learned', 'fpHit', 'flash-same'])
    const HARD_CATEGORIES = new Set(['deletion', 'credential', 'remote', 'system', 'bulk'])

    // 拒绝记录文案：按 host 记录的 path（判定路径）精确分类
    function rejectLabel(ev) {
      const p = ev && ev.path
      if (p === 'hard-category') return '人工拒绝（硬风险类别，本就永久人工）'
      if (p === 'unknown-category') return '人工拒绝（协议外类别，不升级）'
      if (p === 'deny-rule') return '人工拒绝（永久人工规则命中）'
      if (p === 'neutral-reject' || (ev && ev.category === 'neutral')) return '人工拒绝 · 已升级永久人工'
      // 兜底：旧事件无 path——按 category 兼容
      if (ev && HARD_CATEGORIES.has(ev.category)) return '人工拒绝（硬风险类别，本就永久人工）'
      return '人工拒绝'
    }

    function fmtTime(iso) {
      try {
        const d = new Date(iso)
        const p = (n) => String(n).padStart(2, '0')
        return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds())
      } catch (e) { return String(iso || '') }
    }

    function GlyphCheck() {
      return React.createElement('svg', {
        width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true,
      },
        React.createElement('circle', { cx: 8, cy: 8, r: 7, fill: 'var(--dsw-alias-state-success-tertiary)' }),
        React.createElement('path', { d: 'M5 8.3L7.1 10.4L11 6', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round' }),
      )
    }

    function resolveFrame(sp) {
      let sessionId = (sp && sp.sessionId) || null
      try {
        if (!sessionId && sp && typeof sp.useSessions === 'function') {
          const state = sp.useSessions(function (s) { return s })
          sessionId = (state && state.current) || null
        }
      } catch (e) {}
      return { sessionId }
    }

    function fetchEvents(sessionId, since) {
      const q = '/api/auto-approve/events?sessionId=' + encodeURIComponent(sessionId || '') + (since ? '&since=' + since : '')
      return fetch(q, { headers: { 'cache-control': 'no-cache' } }).then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status)
        return r.json()
      }).then(function (data) {
        return (data && Array.isArray(data.events)) ? data.events : []
      })
    }

    // ---- 本轮对话全部批准：状态查询 / 启用 / 恢复逐次审批 ----
    function fetchTurnGrant(sessionId) {
      return fetch('/api/auto-approve/turn-grant?sessionId=' + encodeURIComponent(sessionId || ''), { headers: { 'cache-control': 'no-cache' } })
        .then(function (r) { return r.json() })
    }
    function requestTurnGrant(sessionId, action) {
      const payload = { sessionId: sessionId }
      if (action) payload.action = action
      return fetch('/api/auto-approve/turn-grant', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      }).then(function (r) {
        return r.json().catch(function () { return {} }).then(function (data) {
          if (!r.ok || !data || !data.ok) throw new Error((data && data.error) || ('HTTP ' + r.status))
          return data
        })
      })
    }
    function notifyGrantChanged() {
      try { window.dispatchEvent(new Event('dsh-approval-gate:grant-changed')) } catch (e) {}
    }

    // ================= ✅ 自动放行提示条（conversation.input.dock，order=30） =================
    function NoticeStrip(props) {
      const frame = resolveFrame(props.slotsProps || {})
      const sessionId = frame.sessionId
      const [notice, setNotice] = React.useState(null)
      const sinceRef = React.useRef(0)
      const lastShownIdRef = React.useRef(0) // 已弹过的事件最大 id（跨会话全局递增，防重复弹历史）
      const hideTimerRef = React.useRef(null)
      const [grant, setGrant] = React.useState(null)
      const [grantBusy, setGrantBusy] = React.useState(false)

      React.useEffect(function () {
        let alive = true
        let timer = null
        sinceRef.current = 0
        setNotice(null)
        if (!sessionId) return

        // 轮询主体：拉取游标之后的新事件；去重兜底（id 不大于已弹过的最大 id 直接跳过）
        const startPolling = function () {
          if (!alive) return
          timer = setInterval(function () {
            fetchEvents(sessionId, sinceRef.current).then(function (evs) {
              if (!alive) return
              if (evs.length === 0) return
              const last = evs[evs.length - 1]
              if (!last || last.id <= lastShownIdRef.current) return
              lastShownIdRef.current = last.id
              sinceRef.current = last.id
              const kind = last.kind || 'auto'
              setNotice(last)
              // pending（等待人工审批）不自动收起；其余按类型定时收起
              if (hideTimerRef.current) clearTimeout(hideTimerRef.current)
              if (kind !== 'manual-pending') {
                const hold = kind === 'manual-approved' ? 5000 : 4000
                hideTimerRef.current = setTimeout(function () { setNotice(null) }, hold)
              }
            }).catch(function () {})
          }, 2000)
        }

        // 打开会话：先静默拉一次全量，仅把游标推进到最新，不弹任何历史提示；完成后再开始轮询
        fetchEvents(sessionId, 0).then(function (evs) {
          if (!alive) return
          if (evs.length > 0) sinceRef.current = evs[evs.length - 1].id
          startPolling()
        }).catch(function () {
          // 静默拉取失败：游标保持 0，靠 lastShownIdRef 去重兜底，仍启动轮询
          if (!alive) return
          startPolling()
        })

        return function () {
          alive = false
          if (timer) clearInterval(timer)
          if (hideTimerRef.current) clearTimeout(hideTimerRef.current)
        }
      }, [sessionId])

      // 本轮对话全部批准：轮询授权状态（选择后、手动恢复、轮次结束时刷新）
      React.useEffect(function () {
        let alive = true
        if (!sessionId) { setGrant(null); return }
        const loadGrant = function () {
          fetchTurnGrant(sessionId).then(function (data) {
            if (!alive) return
            setGrant(data && data.active ? data : null)
          }).catch(function () {})
        }
        loadGrant()
        const grantTimer = setInterval(loadGrant, 2000)
        const onChange = function () { loadGrant() }
        window.addEventListener('dsh-approval-gate:grant-changed', onChange)
        return function () {
          alive = false
          clearInterval(grantTimer)
          window.removeEventListener('dsh-approval-gate:grant-changed', onChange)
        }
      }, [sessionId])

      const revokeGrant = function () {
        if (grantBusy) return
        setGrantBusy(true)
        requestTurnGrant(sessionId, 'revoke').then(function () {
          setGrant(null)
          notifyGrantChanged()
        }).catch(function () {}).finally(function () { setGrantBusy(false) })
      }

      if (!notice && !grant) return null
      const children = []
      if (grant) {
        children.push(React.createElement('div', { className: 'ag-grant-bar', key: 'grant-bar', role: 'status' },
          React.createElement('span', { className: 'ag-grant-dot' }, '●'),
          React.createElement('span', { className: 'ag-grant-text' }, '本轮对话：后续审批全部自动放行中（本轮结束自动失效）'),
          React.createElement('button', {
            type: 'button', className: 'ag-grant-btn', disabled: grantBusy, onClick: revokeGrant,
            title: '关闭本轮全批准，恢复逐次人工审批',
          }, grantBusy ? '处理中…' : '恢复逐次审批'),
        ))
      }
      if (notice) {
        const kind = notice.kind || 'auto'
        const isPending = kind === 'manual-pending'
        const isManual = kind === 'manual-approved' || kind === 'manual-rejected'
        // 文案
        let title = ''
        let tagText = ''
        let glyph = null
        if (isPending) {
          title = '等待人工审批：' + (notice.justification || notice.reason || '')
          tagText = '人工审批中'
          glyph = React.createElement('span', { className: 'ag-notice-glyph-warn' }, '◔')
        } else if (kind === 'manual-closed') {
          title = '未放行：' + (notice.justification || notice.reason || '')
          tagText = notice.outcome === 'cancelled' ? '已取消 · 未放行' : '未完成 · 未放行'
          glyph = React.createElement('span', { className: 'ag-notice-glyph-err' }, '✕')
        } else if (kind === 'manual-approved') {
          const lc = notice.learningCount !== undefined ? notice.learningCount : null
          const th = notice.threshold || 3
          title = '人工审批通过：' + (notice.justification || notice.reason || '')
          if (notice.grantAction === 'approve-turn') tagText = '人工通过 · 已选择本轮对话全部批准'
          else tagText = lc !== null ? ('学习 ' + lc + '/' + th + '，满 ' + th + ' 次后精确/同类放行') : '人工审批通过'
          glyph = React.createElement('span', { className: 'ag-notice-glyph-warn' }, '✓')
        } else if (kind === 'manual-rejected') {
          title = '已拒绝：' + (notice.justification || notice.reason || '')
          tagText = rejectLabel(notice).replace('人工拒绝', '已拒绝')
          glyph = React.createElement('span', { className: 'ag-notice-glyph-err' }, '✕')
        } else {
          title = (notice.justification || notice.reason || '')
          const label = VERDICT_LABELS[notice.verdict] || notice.verdict || '自动放行'
          tagText = '自动放行 · ' + label
          glyph = React.createElement(GlyphCheck, null)
        }
        const cardCls = 'ag-notice-card' + (isPending ? ' ag-notice-card-pending' : (isManual || kind === 'manual-closed') ? ' ag-notice-card-manual' : '')
        children.push(React.createElement('div', { className: cardCls, key: 'notice-card' },
            React.createElement('span', { className: 'ag-notice-glyph' }, glyph),
            React.createElement('div', { className: 'ag-notice-body' },
              React.createElement('div', { className: 'ag-notice-head' },
                React.createElement('span', { className: 'ag-notice-tool' }, notice.tool || 'tool'),
                React.createElement('span', { className: 'ag-notice-text' }, title),
              ),
              React.createElement('div', { className: 'ag-notice-meta' },
                React.createElement('span', { className: isPending ? 'ag-tag-warn' : (kind === 'manual-rejected' || kind === 'manual-closed') ? 'ag-tag-err' : kind === 'manual-approved' ? 'ag-tag-warn' : 'ag-tag' + (VERDICT_NEUTRAL.has(notice.verdict) ? ' ag-tag-neutral' : '') }, tagText),
                React.createElement('span', { className: 'ag-time' }, fmtTime(notice.ts)),
              ),
            ),
            React.createElement('button', {
              type: 'button',
              className: 'ag-notice-close',
              title: '关闭提示',
              'aria-label': '关闭提示',
              onClick: function () { setNotice(null) },
            }, '✕'),
          ))
      }
      return React.createElement('div', { className: 'ag-notice' }, children)
    }

    // ================= 人工审批卡片（接管 conversation.composer，增加“本轮对话全部批准”） =================
    // 仅当宿主确认“当前有本插件等待中的人工审批”（managed）时才显示第三个选项；
    // 点击后先向宿主登记本轮临时授权，再把当前请求按 allowed-once 结算，随后由宿主自动放行本轮后续请求。
    function ApprovalTurnPanel(props) {
      const pending = props.matched || {}
      const sessionId = pending.sessionId || props.sessionId || ''
      const [busy, setBusy] = React.useState(false)
      const [error, setError] = React.useState(null)
      const [canTurnGrant, setCanTurnGrant] = React.useState(false)
      const alive = React.useRef(true)

      React.useEffect(function () {
        alive.current = true
        return function () { alive.current = false }
      }, [])

      React.useEffect(function () {
        let ok = true
        if (!sessionId) return
        fetchTurnGrant(sessionId).then(function (data) {
          if (!ok) return
          // 只有本插件的 auto-approve 预设正在等待人工审批时才提供第三选项；其它审批仍只有允许一次/拒绝
          setCanTurnGrant(Boolean(data && data.managed && data.state !== 'active'))
        }).catch(function () {})
        return function () { ok = false }
      }, [sessionId])

      const answer = function (action) {
        if (busy || pending.answerable === false) return
        setBusy(true)
        setError(null)
        const run = async function () {
          if (action === 'turn') {
            await requestTurnGrant(sessionId, 'activate')
            try {
              await pending.answer('allowed-once')
            } catch (e) {
              // 登记成功但当前请求未能结算：撤销尚未生效的授权，避免状态与界面不一致
              try { await requestTurnGrant(sessionId, 'revoke') } catch (e2) {}
              notifyGrantChanged()
              throw e
            }
            notifyGrantChanged()
            return
          }
          await pending.answer(action === 'allow' ? 'allowed-once' : 'rejected')
        }
        run().catch(function (e) {
          if (!alive.current) return
          setBusy(false)
          setError('审批未完成：' + String((e && e.message) || e))
        })
      }

      const keydown = function (event) {
        const el = event.target
        if (event.defaultPrevented) return
        if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
        if (event.key !== 'Enter' && event.key !== 'Escape') return
        if (el && typeof el.closest === 'function' && el.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]') !== null) return
        if (event.key === 'Enter' && el && typeof el.closest === 'function' && el.closest('button, a[href], [role="button"]') !== null) return
        event.preventDefault()
        event.stopPropagation()
        if (busy) return
        answer(event.key === 'Enter' ? 'allow' : 'reject')
      }

      const rawReason = String(pending.reason || '')
      const parsed = rawReason.match(/escalate\s+sandbox\s+to\s+([^\s:]+):?\s*([\s\S]*)/i)
      const modeLabel = parsed ? (parsed[1] === 'danger-full-access' ? '全权限模式（danger-full-access）' : (parsed[1] === 'workspace-write' ? '工作区写入（workspace-write）' : parsed[1])) : ''
      const desc = parsed ? modeLabel + (parsed[2] ? '：' + parsed[2].trim() : '') : (rawReason || '操作需要人工确认。')

      return React.createElement('div', { className: 'ag-approval-root', onKeyDown: keydown },
        React.createElement('div', { className: 'ag-approval-card' },
          React.createElement('div', { className: 'ag-approval-strip' },
            React.createElement('span', { className: 'ag-approval-strip-dot' }, '●'),
            '等待审批 · ' + (pending.toolName || 'tool'),
          ),
          React.createElement('div', { className: 'ag-approval-body', tabIndex: 0, role: 'group', 'aria-label': '审批详情' },
            React.createElement('div', { className: 'ag-approval-headline' }, '工具 ' + (pending.toolName || '工具') + ' 请求越权执行'),
            React.createElement('p', { className: 'ag-approval-desc' }, desc),
            canTurnGrant
              ? React.createElement('p', { className: 'ag-approval-note' }, '选择「本轮对话全部批准」：当前请求获批后，本轮后续越界请求将直接自动放行、不再弹窗；本轮结束或你点击“恢复逐次审批”后失效。')
              : null,
          ),
          error ? React.createElement('p', { className: 'ag-approval-error' }, error) : null,
          React.createElement('div', { className: 'ag-approval-actions' },
            React.createElement('button', { type: 'button', className: 'ag-approval-btn ag-approval-btn-danger', disabled: busy, onClick: function () { answer('reject') } }, '拒绝'),
            canTurnGrant
              ? React.createElement('button', { type: 'button', className: 'ag-approval-btn ag-approval-btn-grant', disabled: busy, onClick: function () { answer('turn') } }, busy ? '处理中…' : '本轮对话全部批准')
              : null,
            React.createElement('button', { type: 'button', className: 'ag-approval-btn ag-approval-btn-primary', disabled: busy, onClick: function () { answer('allow') } }, '允许一次'),
          ),
        ),
      )
    }

    // ================= diff 面板（审批记录文件改动查看 + 撤销） =================
    function fmtBytes(n) {
      if (n < 1024) return n + ' B'
      if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB'
      return (n / 1024 / 1024).toFixed(2) + ' MB'
    }

    function DiffPanel(props) {
      const sessionId = props.sessionId
      const eventId = props.eventId
      const path = props.path
      const onClose = props.onClose
      const [data, setData] = React.useState(null)
      const [error, setError] = React.useState(null)
      const [revertMsg, setRevertMsg] = React.useState(null)
      const [reverting, setReverting] = React.useState(false)
      const [revertDone, setRevertDone] = React.useState(false)

      React.useEffect(function () {
        setData(null)
        setError(null)
        setRevertDone(false)
        fetch('/api/auto-approve/diff?eventId=' + eventId + '&path=' + encodeURIComponent(path), { headers: { 'cache-control': 'no-cache' } })
          .then(function (r) { return r.json() })
          .then(function (res) {
            if (res && res.ok) setData(res)
            else setError((res && res.error) || '加载 diff 失败')
          })
          .catch(function (e) { setError('加载 diff 失败：' + String((e && e.message) || e)) })
      }, [eventId, path])

      const doRevert = function () {
        // 防重复：同一事件只允许投递一次撤销指令（v0.5.0 事故中同一 event 被重复撤销 4 次）
        if (reverting || revertDone) return
        setReverting(true)
        setRevertMsg(null)
        fetch('/api/auto-approve/revert', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ sessionId: sessionId, eventId: eventId }),
        }).then(function (r) { return r.json() }).then(function (res) {
          if (res && res.ok) {
            setRevertMsg('已发送恢复请求到对话框：AI 将先对比快照与当前文件，再尝试恢复（不是自动回滚）')
            setRevertDone(true)
          } else {
            if (res && res.code === 'already-reverted') setRevertDone(true)
            setRevertMsg((res && res.error) || '发送失败')
          }
        }).catch(function (e) {
          setRevertMsg('发送失败：' + String((e && e.message) || e))
        }).finally(function () {
          setReverting(false)
        })
      }

      const changedLines = data ? (data.changedLines || []) : []
      const hunks = data && Array.isArray(data.hunks) ? data.hunks : null
      const stats = data ? (data.stats || {}) : null

      return React.createElement('div', { className: 'ag-diff-overlay', onClick: function (e) { if (e.target === e.currentTarget) onClose() } },
        React.createElement('div', { className: 'ag-diff-panel' },
          React.createElement('div', { className: 'ag-diff-head' },
            React.createElement('div', { className: 'ag-diff-title' },
              React.createElement('span', null, '文件改动对比（当前文件 ↔ 审批前快照）'),
              React.createElement('button', { type: 'button', className: 'ag-notice-close', title: '关闭', 'aria-label': '关闭', onClick: onClose }, '✕'),
            ),
            React.createElement('div', { className: 'ag-diff-path' }, path),
            stats
              ? React.createElement('div', { className: 'ag-diff-stats' },
                  React.createElement('span', { className: 'ag-diff-stats-add' }, '+' + stats.added),
                  ' / ',
                  React.createElement('span', { className: 'ag-diff-stats-del' }, '-' + stats.removed),
                  ' 行变更' + (data.afterExists === false ? '（文件当前已不存在）' : '') + ' · 与当前文件比较，可能包含后续改动',
                )
              : null,
          ),
          React.createElement('div', { className: 'ag-diff-body' },
            error
              ? React.createElement('div', { className: 'ag-diff-empty' }, error)
              : !data
                ? React.createElement('div', { className: 'ag-diff-empty' }, '加载中…')
                : hunks
                  ? hunks.map(function (h, hi) {
                      return React.createElement('div', { key: 'hunk' + hi },
                        h.hiddenBefore > 0
                          ? React.createElement('div', { className: 'ag-diff-hunk-sep' }, h.hiddenBefore + ' unmodified lines')
                          : null,
                        h.lines.map(function (c, i) {
                          const isAdd = c.type === 'add'
                          const isDel = c.type === 'del'
                          const cls = isAdd ? 'ag-diff-line-add' : (isDel ? 'ag-diff-line-del' : 'ag-diff-line-ctx')
                          const marker = isAdd ? '+' : (isDel ? '-' : ' ')
                          const aNo = c.aNo != null ? String(c.aNo) : ''
                          const bNo = c.bNo != null ? String(c.bNo) : ''
                          return React.createElement('div', { className: 'ag-diff-line ' + cls, key: 'hl' + i },
                            React.createElement('span', { className: 'ag-diff-marker' }, marker),
                            React.createElement('span', { className: 'ag-diff-line-no' }, aNo + (aNo && bNo ? ' ' : '') + bNo),
                            React.createElement('span', { className: 'ag-diff-text' }, c.text),
                          )
                        }),
                      )
                    })
                  : changedLines.length === 0
                    ? React.createElement('div', { className: 'ag-diff-empty' }, '该文件无内容变化（或文件不可读）')
                    : changedLines.map(function (c, i) {
                        return React.createElement('div', {
                          className: 'ag-diff-line ' + (c.type === 'add' ? 'ag-diff-line-add' : 'ag-diff-line-del'),
                          key: i,
                        },
                          React.createElement('span', { className: 'ag-diff-marker' }, c.type === 'add' ? '+' : '-'),
                          React.createElement('span', { className: 'ag-diff-line-no' }, String(c.line)),
                          React.createElement('span', { className: 'ag-diff-text' }, c.text),
                        )
                      }),
          ),
          React.createElement('div', { className: 'ag-diff-foot' },
            revertMsg
              ? React.createElement('span', { className: (revertMsg.indexOf('已发送') === 0 || revertMsg.indexOf('该事件已发送') === 0) ? 'ag-set-ok' : 'ag-set-err' }, revertMsg)
              : null,
            React.createElement('button', {
              type: 'button', className: 'ag-set-btn ag-set-btn-primary',
              onClick: doRevert,
              disabled: reverting || revertDone,
            }, reverting ? '发送中…' : (revertDone ? '已发送恢复请求' : '请求 AI 恢复')),
            React.createElement('button', { type: 'button', className: 'ag-set-btn', onClick: onClose }, '关闭'),
          ),
        ),
      )
    }

    // ================= 审批历史视图（conversation.view，order=20，轨迹右侧） =================
    function HistoryView(props) {
      const sessionId = (props && (props.sessionId || (props.slotsProps && props.slotsProps.sessionId))) || null
      const [events, setEvents] = React.useState(null)
      const [error, setError] = React.useState(null)
      const [snapStats, setSnapStats] = React.useState(null) // {count, bytes} | null
      const [snapIds, setSnapIds] = React.useState(null) // Set<eventId> | null（当前存在快照的事件）
      const [diffOpen, setDiffOpen] = React.useState(null) // {eventId, path} | null

      const loadSnapStats = function (sid) {
        const q = sid ? ('?sessionId=' + encodeURIComponent(sid)) : ''
        fetch('/api/auto-approve/snapshots-stats' + q, { headers: { 'cache-control': 'no-cache' } })
          .then(function (r) { return r.json() })
          .then(function (res) {
            if (!res || !res.ok) return
            setSnapStats({ count: res.count || 0, bytes: res.bytes || 0 })
            setSnapIds(new Set((res.ids || []).map(String)))
          })
          .catch(function () {})
      }

      // 清除快照：mode='session' 仅本会话（默认），mode='all' 清全部（含其他会话，需二次确认）
      const doClearSnapshots = function (mode) {
        const sid = mode === 'session' ? sessionId : ''
        const msg = mode === 'all'
          ? '确定清除【全部会话】的 diff 快照？这可能删除其他会话还没看过的改动对比记录，且不可恢复。'
          : '确定清除【本会话】的 diff 快照？仅删除本会话审批产生的改动对比数据，不影响审批记录本身。'
        if (!window.confirm(msg)) return
        const body = {}
        if (sid) body.sessionId = sid
        fetch('/api/auto-approve/snapshots-clear', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }).then(function (r) { return r.json() }).then(function (res) {
          if (res && res.ok) {
            if (mode === 'all') { setSnapStats({ count: 0, bytes: 0 }); setSnapIds(new Set()) }
            else loadSnapStats(sessionId)
          }
        }).catch(function () {})
      }

      React.useEffect(function () {
        setEvents(null)
        setError(null)
        loadSnapStats(sessionId)
        if (!sessionId) { setEvents([]); return }
        let alive = true
        const load = function () {
          fetchEvents(sessionId, 0).then(function (evs) {
            if (!alive) return
            evs.sort(function (a, b) { return b.id - a.id }) // 时间倒序：最新在最上面
            setEvents(evs)
            setError(null)
          }).catch(function (e) {
            if (!alive) return
            setError(String((e && e.message) || e))
          })
          loadSnapStats(sessionId)
        }
        load()
        const timer = setInterval(load, 5000)
        return function () { alive = false; clearInterval(timer) }
      }, [sessionId])

      return React.createElement('div', { className: 'ag-view' },
        React.createElement('div', { className: 'ag-view-head' },
          React.createElement('div', { className: 'ag-view-title' }, '审批记录'),
          React.createElement('div', { className: 'ag-view-sub' }, '本会话中自动放行与人工审批（含其他权限预设）的记录（最新在上）'),
        ),
        React.createElement('div', { className: 'ag-snap-bar' },
          React.createElement('span', null,
            'diff 快照 ',
            React.createElement('b', null, snapStats ? (fmtBytes(snapStats.bytes) + ' · ' + snapStats.count + ' 条') : '…'),
          ),
          React.createElement('span', { className: 'ag-snap-bar-spacer' }),
          React.createElement('button', {
            type: 'button',
            className: 'ag-set-btn',
            onClick: function () { doClearSnapshots('session') },
            disabled: !snapStats || snapStats.count === 0,
            title: '仅清除本会话的 diff 快照（不影响其他会话）',
          }, '仅清本会话'),
          React.createElement('button', {
            type: 'button',
            className: 'ag-set-btn ag-set-btn-danger',
            onClick: function () { doClearSnapshots('all') },
            disabled: !snapStats || snapStats.count === 0,
            title: '清空全部会话（含其他会话未查看过的）diff 快照，需二次确认',
          }, '清空全部'),
        ),
        events === null
          ? React.createElement('div', { className: 'ag-loading' }, '加载中…')
          : events.length === 0
            ? React.createElement('div', { className: 'ag-empty' }, error ? ('加载失败：' + error) : '本会话暂无审批记录')
            : React.createElement('div', { className: 'ag-list' },
                events.map(function (ev) {
                  const kind = ev.kind || 'auto'
                  // pending（等待中）不在视图展示终态记录（提示条负责）
                  if (kind === 'manual-pending') return null
                  const files = Array.isArray(ev.files) ? ev.files : []
                  const hasSnap = snapIds !== null && snapIds.has(String(ev.id))
                  let tagText = ''
                  let tagCls = 'ag-tag'
                  let glyph = React.createElement(GlyphCheck, null)
                  let glyphCls = 'ag-row-glyph'
                  if (kind === 'manual-approved') {
                    const lc = ev.learningCount !== undefined ? ev.learningCount : null
                    const th = ev.threshold || 3
                    if (ev.grantAction === 'approve-turn') {
                      tagText = '人工通过 · 已选择「本轮对话全部批准」' + (lc !== null ? '（学习 ' + lc + '/' + th + '）' : '')
                    } else {
                      tagText = lc !== null ? ('人工通过 · 学习 ' + lc + '/' + th + '（满 ' + th + ' 次后精确/同类放行）') : '人工通过'
                      if (ev.turnGrant) tagText += ' · 本轮全批准生效中'
                    }
                    tagCls = 'ag-tag-warn'
                    glyphCls = 'ag-row-glyph-warn'
                    glyph = React.createElement('span', null, '✓')
                  } else if (kind === 'manual-rejected') {
                    // 按拒绝路径精确分类文案（reason 由 host 记录）
                    tagText = rejectLabel(ev)
                    tagCls = 'ag-tag-err'
                    glyphCls = 'ag-row-glyph-err'
                    glyph = React.createElement('span', null, '✕')
                  } else if (kind === 'manual-closed') {
                    // 取消/不可用/超时等：请求未获批，也没有被明确拒绝
                    tagText = '未放行 · ' + (ev.outcome === 'cancelled' ? '已取消' : (ev.outcome || '未完成'))
                    tagCls = 'ag-tag-err'
                    glyphCls = 'ag-row-glyph-err'
                    glyph = React.createElement('span', null, '✕')
                  } else {
                    tagText = '自动放行 · ' + (VERDICT_LABELS[ev.verdict] || ev.verdict || 'auto')
                    tagCls = 'ag-tag' + (VERDICT_NEUTRAL.has(ev.verdict) ? ' ag-tag-neutral' : '')
                  }
                  return React.createElement('div', { className: 'ag-row', key: ev.id },
                    React.createElement('div', { className: 'ag-row-rail' },
                      React.createElement('span', { className: glyphCls }, glyph),
                      React.createElement('span', { className: 'ag-row-line' }),
                    ),
                    React.createElement('div', { className: 'ag-row-body' },
                      React.createElement('div', { className: 'ag-row-top' },
                        React.createElement('span', { className: 'ag-row-tool' }, ev.tool || 'tool'),
                        React.createElement('span', { className: tagCls }, tagText),
                        React.createElement('span', { className: 'ag-time' }, fmtTime(ev.ts)),
                      ),
                      React.createElement('div', { className: 'ag-row-reason' }, ev.justification || ev.reason || '(无说明)'),
                      files.length > 0
                        ? React.createElement('div', { className: 'ag-row-files' },
                            files.map(function (f, i) {
                              // 该事件存在快照 → 文件可点击查看改动对比
                              const chipProps = { key: i, className: 'ag-file-chip' }
                              if (hasSnap) {
                                chipProps.className += ' ag-file-chip-snap'
                                chipProps.title = '查看该文件改动对比'
                                chipProps.role = 'button'
                                chipProps.onClick = function () { setDiffOpen({ eventId: ev.id, path: f }) }
                              }
                              // 只显示文件名本身（去重后同一文件只有一个 chip）
                              const fname = String(f).split(/[\\/]/).pop()
                              return React.createElement('span', chipProps, fname)
                            }),
                          )
                        : null,
                    ),
                  )
                }).filter(Boolean),
              ),
        diffOpen
          ? React.createElement(DiffPanel, {
              sessionId: sessionId,
              eventId: diffOpen.eventId,
              path: diffOpen.path,
              onClose: function () { setDiffOpen(null) },
            })
          : null,
      )
    }

    // ================= 设置页：自动审批规则管理（settings.section） =================
    const RULE_SOURCE_TAGS = {
      default: React.createElement('span', { className: 'ag-set-tag ag-set-tag-blue' }, '预置'),
      learned: React.createElement('span', { className: 'ag-set-tag ag-set-tag-green' }, '学习沉淀'),
      user: React.createElement('span', { className: 'ag-set-tag ag-set-tag-gray' }, '用户'),
    }
    function ruleSource(rule) {
      const d = String(rule && rule.description || '')
      if (d.indexOf('自动沉淀') === 0 || d.indexOf('人工确认后') >= 0 || d.indexOf('flash 同类') >= 0) return 'learned'
      if (d === '用户自定义') return 'user'
      return 'default'
    }
    function modelKey(provider, model) {
      return JSON.stringify([String(provider || ''), String(model || '')])
    }

    function RulesSettings(props) {
      const [snapshot, setSnapshot] = React.useState(null)
      const [error, setError] = React.useState(null)
      const [busy, setBusy] = React.useState(false)
      const [feedback, setFeedback] = React.useState(null)
      const [newKeyword, setNewKeyword] = React.useState('')
      const [newRule, setNewRule] = React.useState({ tool: '', mode: '', category: '', contains: '' })
      const [threshold, setThreshold] = React.useState('3')
      const [timeoutMs, setTimeoutMs] = React.useState('20000')
      const [modelCatalog, setModelCatalog] = React.useState(null)
      const [modelChoice, setModelChoice] = React.useState('__default__')
      const [effortChoice, setEffortChoice] = React.useState('__default__')
      const [modelError, setModelError] = React.useState(null)

      const load = function () {
        fetch('/api/auto-approve/rules', { headers: { 'cache-control': 'no-cache' } })
          .then(function (r) { return r.json() })
          .then(function (data) {
            if (data && data.config) {
              setSnapshot(data)
              setThreshold(String(data.config.riskyThreshold))
              setTimeoutMs(String(data.config.judgeTimeoutMs))
              setModelChoice(data.config.judgeModel && data.config.judgeModel.provider && data.config.judgeModel.model
                ? modelKey(data.config.judgeModel.provider, data.config.judgeModel.model)
                : '__default__')
              setEffortChoice(data.config.judgeReasoningEffort || '__default__')
              setError(null)
            } else {
              setError('加载规则失败：' + JSON.stringify(data).slice(0, 200))
            }
          })
          .catch(function (e) { setError('加载规则失败：' + String((e && e.message) || e)) })
        fetch('/api/auto-approve/models', { headers: { 'cache-control': 'no-cache' } })
          .then(function (r) {
            if (!r.ok) throw new Error('HTTP ' + r.status)
            return r.json()
          })
          .then(function (data) {
            if (data && data.ok) { setModelError(null); setModelCatalog(data) } else {
              setModelError((data && data.error) || '模型目录返回无效数据')
              setModelCatalog({ providers: [], defaultModel: null })
            }
          }).catch(function (e) {
            setModelError(String((e && e.message) || e))
            setModelCatalog({ providers: [], defaultModel: null })
          })
      }
      React.useEffect(function () { load() }, [])

      const showFeedback = function (msg, ok) {
        setFeedback({ msg: String(msg), ok: ok !== false })
        setTimeout(function () { setFeedback(null) }, 4000)
      }

      const api = function (body) {
        setBusy(true)
        return fetch('/api/auto-approve/rules', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }).then(function (r) { return r.json() }).then(function (res) {
          if (res && res.ok) { load(); showFeedback('已生效（热更新，无需重启）'); return res }
          showFeedback((res && res.error) || '操作失败', false)
          return res
        }).catch(function (e) {
          showFeedback('请求失败：' + String((e && e.message) || e), false)
        }).finally(function () { setBusy(false) })
      }

      const setupNow = function () {
        setBusy(true)
        // 只读检查当前进程是否加载了插件包提供的 auto-approve 预设；不再写入 profile 配置
        fetch('/api/auto-approve/setup', { headers: { 'cache-control': 'no-cache' } })
          .then(function (r) { return r.json() })
          .then(function (res) {
            if (res && res.configured !== undefined) {
              if (res.configured) showFeedback('auto-approve 预设已加载')
              else showFeedback('当前进程未加载 auto-approve 预设；请确认插件包已启用并重启 DSH', false)
            } else {
              showFeedback((res && res.error) || '检查失败', false)
            }
            load()
          }).catch(function (e) { showFeedback('检查请求失败：' + String((e && e.message) || e), false) })
          .finally(function () { setBusy(false) })
      }

      if (!snapshot) {
        return React.createElement('div', { className: 'ag-set' },
          React.createElement('div', { className: error ? 'ag-set-err' : 'ag-set-ok' }, error || '加载中…'))
      }

      const cfg = snapshot.config
      const setup = snapshot.setup || { configured: false }
      const predefined = snapshot.predefined || {}
      const preDeny = new Set(predefined.denyKeywords || [])
      const preAllow = (predefined.allowRules || []).map(function (r) { return JSON.stringify(r) })
      const preHard = new Set(predefined.hardCategories || [])
      const learnStats = snapshot.learning && snapshot.learning.stats ? snapshot.learning.stats : {}
      const learnHistory = snapshot.learning && snapshot.learning.history ? snapshot.learning.history : {}
      const statKeys = Object.keys(learnStats)
      const histKeys = Object.keys(learnHistory)
      const storage = snapshot.storage || {}
      const storageProblems = []
      for (const label of ['config', 'learning']) {
        const st = storage[label]
        if (!st) continue
        if (st.degraded) storageProblems.push((label === 'config' ? '配置' : '学习状态') + '存储异常：' + (st.error || '文件损坏'))
        else if (st.recoveredFromBackup && st.error) storageProblems.push((label === 'config' ? '配置' : '学习状态') + '：' + st.error)
      }

      const submitNewRule = function () {
        const rule = Object.assign({}, newRule)
        api({ op: 'add', kind: 'allowRules', value: rule }).then(function (res) {
          if (!res) return
          if (res.needsConfirm) {
            if (!window.confirm('这是宽规则：不限定风险类别或操作内容，会跳过 Flash 判定与硬风险类别，除关键词黑名单外将直接自动放行。\n\n确定仍要添加吗？')) return
            api({ op: 'add', kind: 'allowRules', value: Object.assign({}, rule, { confirmBroad: true }) }).then(function (res2) {
              if (res2 && res2.ok) setNewRule({ tool: '', mode: '', category: '', contains: '' })
            })
            return
          }
          if (res.ok) setNewRule({ tool: '', mode: '', category: '', contains: '' })
        })
      }

      const saveModel = function () {
        if (busy) return
        let value = null
        if (modelChoice !== '__default__') {
          let pair = null
          try { pair = JSON.parse(modelChoice) } catch (e) { pair = null }
          if (!Array.isArray(pair) || pair.length !== 2) { showFeedback('无效的模型选择', false); return }
          value = { provider: String(pair[0]), model: String(pair[1]) }
        }
        const effort = effortChoice === '__default__' ? null : effortChoice
        api({ op: 'set', kind: 'judgeSelection', value: { model: value, reasoningEffort: effort } }).then(function (res) {
          if (res && res.ok) {
            const label = value ? (value.provider + ' / ' + value.model) : '跟随全局默认模型'
            showFeedback('判定模型已更新为：' + label + ' · 推理档位：' + (effort || '模型默认') + '（热更新，仅影响后续判定）')
          }
        })
      }
      const catalogData = modelCatalog || { providers: [], defaultModel: null }
      const globalDefault = catalogData.defaultModel
      const effectiveModel = cfg.judgeModel && cfg.judgeModel.provider && cfg.judgeModel.model
        ? (cfg.judgeModel.provider + ' / ' + cfg.judgeModel.model)
        : ('全局默认' + (globalDefault ? ('（' + globalDefault.provider + ' / ' + globalDefault.model + '）') : '（模型信息未读取到，使用内置回退）'))
      const modelOptions = [
        React.createElement('option', { key: '__default__', value: '__default__' },
          '跟随全局默认模型' + (globalDefault ? ('（' + globalDefault.provider + ' / ' + globalDefault.model + '）') : '')),
      ]
      const knownModelKeys = new Set()
      for (const p of (catalogData.providers || [])) {
        const options = (p.models || []).map(function (m) {
          const key = modelKey(m.provider || p.id, m.id)
          knownModelKeys.add(key)
          const label = (m.name && m.name !== m.id ? (m.name + '（' + m.id + '）') : m.id) + (m.description ? (' — ' + m.description) : '')
          return React.createElement('option', { key: key, value: key }, label)
        })
        if (options.length > 0) {
          modelOptions.push(React.createElement('optgroup', { key: 'p-' + p.id, label: (p.name || p.id) + ' · ' + p.id }, options))
        } else if (p.error) {
          modelOptions.push(React.createElement('option', { key: 'err-' + p.id, value: '__unavailable_' + p.id, disabled: true }, (p.name || p.id) + '：模型目录加载失败'))
        }
      }
      if (cfg.judgeModel && cfg.judgeModel.provider && cfg.judgeModel.model) {
        const savedKey = modelKey(cfg.judgeModel.provider, cfg.judgeModel.model)
        if (!knownModelKeys.has(savedKey)) {
          modelOptions.push(React.createElement('option', { key: savedKey, value: savedKey },
            cfg.judgeModel.provider + ' / ' + cfg.judgeModel.model + '（当前模型目录中未找到）'))
        }
      }
      const pairFromKey = function (key) {
        if (key === '__default__') return globalDefault ? [globalDefault.provider, globalDefault.model] : null
        let pair = null
        try { pair = JSON.parse(key) } catch (e) { pair = null }
        return Array.isArray(pair) && pair.length === 2 ? pair : null
      }
      const findReasoning = function (pair) {
        if (!pair) return null
        for (const p of (catalogData.providers || [])) {
          const m = (p.models || []).find(function (x) { return x.provider === pair[0] && x.id === pair[1] })
          if (m) return m.reasoning || null
        }
        return null
      }
      const selectedReasoning = findReasoning(pairFromKey(modelChoice))
      const savedReasoning = findReasoning(cfg.judgeModel && cfg.judgeModel.provider && cfg.judgeModel.model
        ? [cfg.judgeModel.provider, cfg.judgeModel.model]
        : (globalDefault ? [globalDefault.provider, globalDefault.model] : null))
      const effectiveEffort = cfg.judgeReasoningEffort
        ? cfg.judgeReasoningEffort
        : ('模型默认' + (savedReasoning && savedReasoning.defaultEffort ? ('（' + savedReasoning.defaultEffort + '）') : ''))
      const effortOptions = [
        React.createElement('option', { key: '__default__', value: '__default__' },
          '跟随模型默认档位' + (selectedReasoning && selectedReasoning.defaultEffort ? ('（模型默认：' + selectedReasoning.defaultEffort + '）') : '')),
      ]
      const knownEffortIds = new Set()
      if (selectedReasoning && Array.isArray(selectedReasoning.efforts)) {
        for (const e of selectedReasoning.efforts) {
          knownEffortIds.add(e.id)
          effortOptions.push(React.createElement('option', { key: 'eff-' + e.id, value: e.id },
            (e.name && e.name !== e.id ? (e.name + '（' + e.id + '）') : e.id) + (e.id === selectedReasoning.defaultEffort ? ' · 模型默认' : '')))
        }
      }
      if (effortChoice !== '__default__' && !knownEffortIds.has(effortChoice)) {
        effortOptions.push(React.createElement('option', { key: 'eff-missing-' + effortChoice, value: effortChoice },
          effortChoice + '（当前所选模型目录中未找到）'))
      }

      return React.createElement('div', { className: 'ag-set' },
        React.createElement('h3', { className: 'ag-set-title' }, '自动审批'),
        React.createElement('p', { className: 'ag-set-intro' },
          '管理自动审批的放行与阻塞规则：查看当前判定管道、黑/白名单与学习进度，可自行添加规则（如把 edit 加入白名单后自动放行）或终止错误的学习。修改即时生效（热更新）。'),
        storageProblems.length
          ? React.createElement('div', { className: 'ag-set-card' },
              React.createElement('div', { className: 'ag-set-card-title' }, '存储状态'),
              storageProblems.map(function (msg, i) {
                return React.createElement('div', { key: 'storage-' + i, className: 'ag-set-err' }, msg)
              }),
              React.createElement('p', { className: 'ag-set-card-sub' }, '损坏文件不会被默认值覆盖；修复原文件或恢复 .bak 后重新打开设置页。'),
            )
          : null,

        // ---- 权限预设卡片（由 bundle patch 提供，不再写 profile 配置） ----
        React.createElement('div', { className: 'ag-set-card' },
          React.createElement('div', { className: 'ag-set-card-head' },
            React.createElement('div', { className: 'ag-set-card-title' }, '权限预设'),
            React.createElement('p', { className: 'ag-set-card-sub' },
              'auto-approve 预设由插件包自带的 bundle patch 在启动组合时提供，不会写入或修改你的 profile 的 cordis.patch.yml。禁用或卸载插件包后，预设与界面随插件层一起移除，恢复原生审批；历史审批数据保留在 ~/.dsh/auto-approve/。' +
              (setup.configured ? '当前已加载 ✓' : '当前进程未加载：请确认插件包已启用，并重启 DSH。'))),
          React.createElement('div', { className: 'ag-set-row' },
            React.createElement('button', {
              type: 'button',
              className: 'ag-set-btn',
              disabled: busy,
              onClick: setupNow,
            }, '重新检查'),
            !setup.configured ? React.createElement('span', { className: 'ag-set-note' }, '插件包启用并重启 DSH 后生效') : null,
          ),
        ),

        // ---- 判定模型卡片 ----
        React.createElement('div', { className: 'ag-set-card' },
          React.createElement('div', { className: 'ag-set-card-head' },
            React.createElement('div', { className: 'ag-set-card-title' }, '判定模型'),
            React.createElement('p', { className: 'ag-set-card-sub' },
              '自动审批的风险判定与同类验证使用这里选择的模型与推理档位；默认跟随全局默认模型与模型默认档位。可选模型和档位来自当前进程已注册的模型目录，所选配置写入本插件的 allowlist.json，不会修改你的对话默认模型。显式选择非 off 的思考档位时，判定输出不再限制为 256 tokens，以便容纳思考过程。修改后热更新，只影响后续判定请求。')),
          React.createElement('div', { className: 'ag-set-row' },
            React.createElement('select', {
              className: 'ag-set-input ag-set-model-select',
              value: modelChoice,
              disabled: busy,
              'aria-label': '判定模型',
              onChange: function (e) { setModelChoice(e.target.value); setEffortChoice('__default__') },
            }, modelOptions),
            React.createElement('select', {
              className: 'ag-set-input ag-set-reasoning-select',
              value: effortChoice,
              disabled: busy,
              'aria-label': '推理档位',
              onChange: function (e) { setEffortChoice(e.target.value) },
            }, effortOptions),
            React.createElement('button', {
              type: 'button',
              className: 'ag-set-btn ag-set-btn-primary',
              disabled: busy,
              onClick: saveModel,
            }, '保存模型'),
            React.createElement('button', {
              type: 'button',
              className: 'ag-set-btn',
              disabled: busy,
              onClick: function () { setModelCatalog(null); setModelError(null); load() },
            }, '刷新模型目录'),
          ),
          React.createElement('p', { className: 'ag-set-card-sub' }, '当前生效：' + effectiveModel + ' · 推理档位：' + effectiveEffort),
          !selectedReasoning
            ? React.createElement('p', { className: 'ag-set-note' }, '当前所选模型未公布可选推理档位，仅支持「跟随模型默认档位」（按模型/提供方默认行为调用）。')
            : null,
          modelError
            ? React.createElement('p', { className: 'ag-set-err' }, '模型目录读取失败：' + modelError + '（请确认宿主插件已重新加载，或点「刷新模型目录」重试）')
            : !modelCatalog
            ? React.createElement('p', { className: 'ag-set-note' }, '正在读取模型目录…')
            : ((catalogData.providers || []).length === 0
                ? React.createElement('p', { className: 'ag-set-note' }, '未读取到可用的模型目录；仍可使用全局默认模型。')
                : ((catalogData.providers || []).some(function (p) { return p.error })
                    ? React.createElement('p', { className: 'ag-set-note' }, '部分提供方的模型目录加载失败，见下拉框中的不可用项；其他模型不受影响。')
                    : null)),
        ),

        // ---- 管道总览 ----
        React.createElement('div', { className: 'ag-set-card' },
          React.createElement('div', { className: 'ag-set-card-head' },
            React.createElement('div', { className: 'ag-set-card-title' }, '当前判定管道'),
            React.createElement('p', { className: 'ag-set-card-sub' },
              '每次沙箱越界按下述链路判定，下面的配置卡片按管道顺序排列：')),
          React.createElement('div', { className: 'ag-set-grid' },
            (cfg.hardCategories || []).map(function (c) {
              const isPre = preHard.has(c)
              return React.createElement('span', { className: 'ag-set-hc', key: c },
                c + (isPre ? '' : ' · 自定义'))
            })),
        ),

        // ---- 黑名单（denyKeywords） ----
        React.createElement('div', { className: 'ag-set-card' },
          React.createElement('div', { className: 'ag-set-card-head' },
            React.createElement('div', { className: 'ag-set-card-title' },
              React.createElement('span', { className: 'ag-set-stage' }, '① DENY 层'),
              '黑名单 · 不可逆危险词'),
            React.createElement('p', { className: 'ag-set-card-sub' }, '管道第一步：命中即转人工（fail-safe，最高优先）。可添加自定义危险词；删除预置词有风险，请谨慎。')),
          React.createElement('div', { className: 'ag-set-row' },
            React.createElement('input', {
              className: 'ag-set-input', value: newKeyword, placeholder: '输入危险词，如 sudo rm',
              onChange: function (e) { setNewKeyword(e.target.value) },
              onKeyDown: function (e) { if (e.key === 'Enter' && newKeyword.trim()) { api({ op: 'add', kind: 'denyKeywords', value: newKeyword.trim() }); setNewKeyword('') } },
            }),
            React.createElement('button', {
              type: 'button', className: 'ag-set-btn', disabled: busy || !newKeyword.trim(),
              onClick: function () { api({ op: 'add', kind: 'denyKeywords', value: newKeyword.trim() }); setNewKeyword('') },
            }, '添加'),
          ),
          (cfg.denyKeywords || []).length === 0
            ? React.createElement('div', { className: 'ag-set-empty' }, '无黑名单词')
            : React.createElement('div', { className: 'ag-set-list' },
                cfg.denyKeywords.map(function (kw) {
                  return React.createElement('div', { className: 'ag-set-item', key: kw },
                    React.createElement('span', { className: 'ag-set-item-label' }, kw),
                    preDeny.has(kw)
                      ? React.createElement('span', { className: 'ag-set-item-meta' }, '预置')
                      : null,
                    React.createElement('button', {
                      type: 'button', className: 'ag-set-item-del', title: '删除', 'aria-label': '删除 ' + kw,
                      onClick: function () {
                        if (preDeny.has(kw) && !window.confirm('删除预置危险词「' + kw + '」会降低安全性，确定？')) return
                        api({ op: 'remove', kind: 'denyKeywords', value: kw })
                      },
                    }, '✕'),
                  )
                }),
              ),
        ),

        // ---- 白名单（allowRules） ----
        React.createElement('div', { className: 'ag-set-card' },
          React.createElement('div', { className: 'ag-set-card-head' },
            React.createElement('div', { className: 'ag-set-card-title' },
              React.createElement('span', { className: 'ag-set-stage' }, '② 白名单层'),
              '白名单 · 自动放行规则'),
            React.createElement('p', { className: 'ag-set-card-sub' },
              '管道第二步：命中规则直接自动放行（不过 Flash）。示例：tool=edit + mode=danger-full-access → 所有工作区外 edit 自动放行。')),
          React.createElement('div', { className: 'ag-set-row' },
            React.createElement('input', { className: 'ag-set-input', style: { width: 110 }, placeholder: 'tool', value: newRule.tool, onChange: function (e) { setNewRule(Object.assign({}, newRule, { tool: e.target.value })) } }),
            React.createElement('input', { className: 'ag-set-input', style: { width: 150 }, placeholder: 'mode（可选）', value: newRule.mode, onChange: function (e) { setNewRule(Object.assign({}, newRule, { mode: e.target.value })) } }),
            React.createElement('input', { className: 'ag-set-input', style: { width: 110 }, placeholder: 'category（可选）', value: newRule.category, onChange: function (e) { setNewRule(Object.assign({}, newRule, { category: e.target.value })) } }),
            React.createElement('input', { className: 'ag-set-input', style: { width: 130 }, placeholder: 'contains（可选）', value: newRule.contains, onChange: function (e) { setNewRule(Object.assign({}, newRule, { contains: e.target.value })) } }),
            React.createElement('button', {
              type: 'button', className: 'ag-set-btn ag-set-btn-primary', disabled: busy || !(newRule.tool || newRule.mode || newRule.category || newRule.contains),
              onClick: submitNewRule,
            }, '添加'),
          ),
          (cfg.allowRules || []).length === 0
            ? React.createElement('div', { className: 'ag-set-empty' }, '无白名单规则')
            : React.createElement('div', { className: 'ag-set-list' },
                cfg.allowRules.map(function (rule, idx) {
                  const parts = []
                  if (rule.tool) parts.push('tool=' + rule.tool)
                  if (rule.mode) parts.push('mode=' + rule.mode)
                  if (rule.category) parts.push('category=' + rule.category)
                  if (rule.contains) parts.push('contains=' + rule.contains)
                  if (rule.exactHash) parts.push('exactHash=' + String(rule.exactHash).slice(0, 12) + '…（完整理由精确匹配）')
                  const label = parts.join('  ') || '(任意)'
                  const src = ruleSource(rule)
                  const isPre = preAllow.indexOf(JSON.stringify({ mode: rule.mode, description: rule.description })) >= 0 || (rule.mode === 'workspace-write' && !rule.tool && !rule.category && !rule.contains)
                  return React.createElement('div', { className: 'ag-set-item', key: idx },
                    React.createElement('span', { className: 'ag-set-item-label' }, label),
                    rule.description ? React.createElement('span', { className: 'ag-set-item-meta' }, rule.description) : null,
                    RULE_SOURCE_TAGS[src] || RULE_SOURCE_TAGS.default,
                    React.createElement('button', {
                      type: 'button', className: 'ag-set-item-del', title: '删除', 'aria-label': '删除规则',
                      onClick: function () {
                        if (isPre && !window.confirm('删除预置白名单规则后，相应的 workspace-write 请求会重新交给 Flash 判定，确定删除？')) return
                        api({ op: 'remove', kind: 'allowRules', value: { tool: rule.tool, mode: rule.mode, category: rule.category, contains: rule.contains, exactHash: rule.exactHash } })
                      },
                    }, '✕'),
                  )
                }),
              ),
        ),

        // ---- 永久人工（denyRules） ----
        React.createElement('div', { className: 'ag-set-card' },
          React.createElement('div', { className: 'ag-set-card-head' },
            React.createElement('div', { className: 'ag-set-card-title' },
              React.createElement('span', { className: 'ag-set-stage' }, '③ denyRules 层'),
              '永久人工 · 拒绝升级规则'),
            React.createElement('p', { className: 'ag-set-card-sub' },
              '管道第三步：neutral 操作被你拒绝后自动升级到这里，命中直接转人工（永不自动放行）。硬风险类别（删除/凭据/远程/系统/批量）本身永久人工，不在此记录。可手动移除。')),
          (cfg.denyRules || []).length === 0
            ? React.createElement('div', { className: 'ag-set-empty' }, '无升级规则（硬风险类别本就永久人工，不在此记录）')
            : React.createElement('div', { className: 'ag-set-list' },
                cfg.denyRules.map(function (rule, idx) {
                  const parts = []
                  if (rule.tool) parts.push('tool=' + rule.tool)
                  if (rule.mode) parts.push('mode=' + rule.mode)
                  if (rule.category) parts.push('category=' + rule.category)
                  if (rule.contains) parts.push('contains=' + rule.contains)
                  if (rule.exactHash) parts.push('exactHash=' + String(rule.exactHash).slice(0, 12) + '…（完整理由精确匹配）')
                  return React.createElement('div', { className: 'ag-set-item', key: idx },
                    React.createElement('span', { className: 'ag-set-item-label' }, parts.join('  ') || '(任意)'),
                    React.createElement('button', {
                      type: 'button', className: 'ag-set-item-del', title: '移除', 'aria-label': '移除规则',
                      onClick: function () {
                        api({ op: 'remove', kind: 'denyRules', value: { tool: rule.tool, mode: rule.mode, category: rule.category, contains: rule.contains, exactHash: rule.exactHash } })
                      },
                    }, '✕'),
                  )
                }),
              ),
        ),

        // ---- 学习状态（⑤ 学习沉淀） ----
        React.createElement('div', { className: 'ag-set-card' },
          React.createElement('div', { className: 'ag-set-card-head' },
            React.createElement('div', { className: 'ag-set-card-title' },
              React.createElement('span', { className: 'ag-set-stage' }, '⑤ 学习沉淀'),
              '正在学习'),
            React.createElement('p', { className: 'ag-set-card-sub' },
              '中立操作人工确认制：同一「工具|模式|类别」每确认一次计数 +1，满 ' + cfg.riskyThreshold + ' 次后，只有理由完全一致或 Flash 判为同类才自动放行并沉淀精确规则；否则仍转人工。若学习有误可终止（删除计数与样本）。')),
          statKeys.length === 0
            ? React.createElement('div', { className: 'ag-set-empty' }, '暂无正在学习的内容')
            : React.createElement('div', { className: 'ag-set-learn' },
                statKeys.map(function (k) {
                  const samples = (learnHistory[k] || []).map(function (s) { return (s && (s.fp || s.ctx)) || '' }).join(' / ').slice(0, 160)
                  return React.createElement('div', { className: 'ag-set-learn-item', key: k },
                    React.createElement('div', { className: 'ag-set-learn-info' },
                      React.createElement('span', { className: 'ag-set-learn-key' }, k),
                      React.createElement('span', { className: 'ag-set-learn-sub' },
                        '已确认 ' + learnStats[k] + '/' + cfg.riskyThreshold + (samples ? ' · ' + samples : '')),
                    ),
                    React.createElement('button', {
                      type: 'button', className: 'ag-set-learn-stop', title: '终止学习（删除计数与样本）',
                      onClick: function () {
                        if (!window.confirm('终止「' + k + '」的学习？将删除其确认计数与样本。')) return
                        api({ op: 'remove', kind: 'learning', value: k })
                      },
                    }, '终止'),
                  )
                }),
              ),
        ),

        // ---- 阈值 / 超时（④ Flash 判定参数） ----
        React.createElement('div', { className: 'ag-set-card' },
          React.createElement('div', { className: 'ag-set-card-head' },
            React.createElement('div', { className: 'ag-set-card-title' },
              React.createElement('span', { className: 'ag-set-stage' }, '④ Flash 判定'),
              '阈值与超时'),
            React.createElement('p', { className: 'ag-set-card-sub' },
              '确认阈值 N 与 Flash 判断超时：同一类操作确认满 N 次后，理由完全一致或 Flash 判同类才自动放行；超时自动重试 1 次，仍失败转人工。')),
          React.createElement('div', { className: 'ag-set-row' },
            React.createElement('span', { className: 'ag-set-item-meta' }, '确认阈值 N：'),
            React.createElement('input', {
              className: 'ag-set-input ag-set-input-num', type: 'number', min: 1, value: threshold,
              onChange: function (e) { setThreshold(e.target.value) },
            }),
            React.createElement('button', {
              type: 'button', className: 'ag-set-btn', disabled: busy,
              onClick: function () { api({ op: 'set', kind: 'riskyThreshold', value: Number(threshold) }) },
            }, '保存'),
            React.createElement('span', { className: 'ag-set-item-meta' }, '满 ' + Number(threshold) + ' 次后精确/同类才放行'),
          ),
          React.createElement('div', { className: 'ag-set-row' },
            React.createElement('span', { className: 'ag-set-item-meta' }, 'Flash 判断超时(ms)：'),
            React.createElement('input', {
              className: 'ag-set-input ag-set-input-num', type: 'number', min: 1000, value: timeoutMs,
              onChange: function (e) { setTimeoutMs(e.target.value) },
            }),
            React.createElement('button', {
              type: 'button', className: 'ag-set-btn', disabled: busy,
              onClick: function () { api({ op: 'set', kind: 'judgeTimeoutMs', value: Number(timeoutMs) }) },
            }, '保存'),
          ),
        ),

        // ---- 反馈 ----
        feedback
          ? React.createElement('div', { className: feedback.ok ? 'ag-set-ok' : 'ag-set-err' }, feedback.msg)
          : null,
      )
    }

    const plugin = {
      // DSH 0.4.0-alpha.2 起 timer 服务键迁移为 std:timer；旧键会使客户端插件不激活，
      // 导致审批记录页签、提示条和设置页都不注册。
      inject: ['std:timer'],
      async apply(ctx) {
        const slots = ctx.get('slots')
        if (slots === undefined) return

        let styleEl = null
        try {
          styleEl = document.createElement('style')
          styleEl.setAttribute('data-plugin-css', 'dsh-approval-auto')
          styleEl.textContent = CSS
          document.head.appendChild(styleEl)
        } catch (e) {
          console.error('[dsh-approval-auto] 注入样式失败：' + String((e && e.message) || e))
        }
        ctx.effect(() => {
          return () => {
            if (styleEl && styleEl.parentNode) {
              try { styleEl.parentNode.removeChild(styleEl) } catch (e) {}
            }
          }
        })

        // 人工审批卡片接管：在原生 approval panel（priority=1）之前匹配沙箱越权审批，提供第三个选项
        slots.inject('conversation.composer', function () {
          return slots.register({
            name: 'conversation.composer',
            priority: 0.5,
            select: function (owner) {
              const pending = owner && owner.pendingInteraction
              if (!pending || pending.kind !== 'approval' || typeof pending.answer !== 'function') return null
              return /escalate\s+sandbox\s+to/i.test(String(pending.reason || '')) ? pending : null
            },
          }, function (props) { return React.createElement(ApprovalTurnPanel, { matched: props.matched, sessionId: props.sessionId }) })
        })

        // ✅ 自动放行提示条：输入框上方独立行（order=30，排在 todo/goal/queue 之下，天然不重叠）
        slots.inject('conversation.input.dock', function () {
          return slots.register(
            { name: 'conversation.input.dock', id: 'dsh-approval-auto.notice', order: 30, label: '自动放行提示' },
            function (props) { return React.createElement(NoticeStrip, { slotsProps: props }) },
          )
        })

        // 审批历史视图：conversation.view（order=20，位于轨迹 order=10 右侧）
        slots.inject('conversation.view', function () {
          return slots.register(
            {
              name: 'conversation.view',
              id: 'dsh-approval-auto.history',
              order: 20,
              label: '审批',
              inject: (sessionId) => ({ sessionId }),
            },
            function (props) { return React.createElement(HistoryView, { slotsProps: props }) },
          )
        })

        // 设置页：自动审批规则管理（settings.section）
        slots.inject('settings.section', function () {
          return slots.register(
            { name: 'settings.section', id: 'dsh-approval-auto.settings', order: 60, label: '自动审批' },
            function (props) { return React.createElement(RulesSettings, { slotsProps: props }) },
          )
        })
      },
    }

    exports.default = plugin
    exports.apply = plugin.apply
    exports.inject = plugin.inject
    return module.exports
  },
})
