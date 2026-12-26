[简体中文](README.md) | **English**

# dsh-approval-auto

Personal maintenance fork of the DeepSeek Harness auto-approval gate, based on `moon09300731/dsh-approval-gate@0.5.0`. The original MIT license and copyright notice are retained in [LICENSE](LICENSE).

> This is not an official DeepSeek plugin and is not published by the upstream author.

## Fixes over upstream 0.5.0

- Resolve the active profile's `cordis.patch.yml` instead of hard-coding `profiles/web`.
- Use the DSH 0.4 permission API: `permissionPresets.current(session)`.
- Remove the forced `reasoningEffort: 'off'` that models such as WorkBuddy do not support.
- Fall back to `session.header.cwd` for diff snapshot paths.
- Use the distinct package, Host log, and Client module identifier `dsh-approval-auto`.

## Behavior

Dangerous keywords go straight to a human; normal `workspace-write` whitelist rules auto-approve without calling a model. Other escalation requests are judged by the current global default model: `SAFE` auto-approves, hard-risk categories go to a human, and timeout or failure falls back to a human.

Approval history is not limited to the auto-approve preset (v1.0.3): when a session uses other permission presets such as read-only or workspace-write, the plugin still observes the native human approval waterfall and records pending, approved, rejected, or closed outcomes for the **Approval history** view.

User data remains under `~/.dsh/auto-approve/` (`allowlist.json`, `learning.json`, `reverts.json`, `audit.log`, `events.jsonl`, `snapshots/`). Config writes use atomic replace and keep the previous version as `<file>.bak`.

> Security boundary: the Flash judge only sees the tool name, target sandbox mode, and the natural-language justification written by the agent being gated — not the actual command arguments or diff. Hard-risk categories rely on the model classifying that justification correctly and are not a deterministic barrier against malicious commands or prompt injection. Keyword deny lists and hand-written allow rules are maintained by you.

> Release notes are ordered from newest to oldest, with the latest release at the top.

## 1.0.3: DSH 0.4.0-alpha.2 compatibility and approval history across presets

- **DSH 0.4.0-alpha.2 compatibility**: both Host and Client `inject` lists moved from the removed `timer` key to `std:timer`. Before this fix the host plugin stayed `pending` because its dependency was unsatisfied and the client plugin never activated, so the Approval history tab, notice strip, and auto-approve Settings section all disappeared.
- **Manual approval history is no longer limited to the `auto-approve` (Flash) preset**: when a session uses other presets such as read-only or workspace-write, the plugin only observes the native approval waterfall from the side and records pending → approved/rejected/closed events. It does not call the judge model, does not change the approval outcome, does not enable "approve all this turn", and does not affect learning counters.
- Observer events carry `preset` (the active permission preset name) and `path: "preset:<name>"`; they remain session-filtered and existing `events.jsonl` history stays compatible. The view title is now **Approval history**.
- When an approval request only carries a localized `displayReason` and no `reason`, the recorded/judged text falls back to `displayReason` (Chinese preferred).
- Fixed dispose-time cleanup removing a live preset: when a profile `permission` entry has `defaultPreset` pointing at `auto-approve`, the entry's `auto-approve` preset is no longer removed. Otherwise DSH fails with `unknown preset "auto-approve"`, the `permissionPresets` service fails to load, and the plugin can stay `pending` after a reload. Such an entry is treated as a valid configuration and left untouched.
- Note: presets such as `danger-full-access` with `approval: never` produce no approval request and therefore no approval record; this is expected.

## 1.0.2: reasoning-effort selection for the judge model

- Settings adds a **Reasoning effort** dropdown next to **Judge model**. Its default is **Follow model default** (showing `defaultEffort` when the catalog advertises one); the remaining choices come from the selected model's advertised `reasoning.efforts` (`off / low / medium / high / max`, etc.). Changing the model resets the effort to follow-model-default.
- Model and effort are validated together through `judgeSelection` and written atomically to `allowlist.json` as `judgeModel` + `judgeReasoningEffort` (`null` = follow the model default). If an existing explicit effort is not supported by a model selected later (including through the legacy `judgeModel` op), the server resets it to `null` and reports `reasoningEffortReset: true`.
- Judge requests pass `reasoningEffort` when explicitly set; when unset the field is omitted so DSH applies the model's `defaultEffort` (or the adapter default). Explicit non-`off` thinking tiers no longer force `maxTokens: 256`; the DSH/model output cap is used so the reasoning and final verdict fit. `off` or unset keeps the 256-token judge output cap. A `finish=length` truncation still counts as failure: one retry, then human fallback.
- Each model in `GET /api/auto-approve/models` now carries `reasoning: { efforts, defaultEffort }` when advertised; models without such metadata only offer **Follow model default**.

## 1.0.1: renamed to dsh-approval-auto

- Package name, Host name, Client module ID, bundle row id/name, client slot ids, style marker, and log prefix are now **`dsh-approval-auto`**; version is **`1.0.1`** (previous `0.5.0-fork.6`).
- The GitHub repository URL remains `Lartorias/dsh-approval-gate-fork` (only package name and version changed); the release tag is `v1.0.1`.
- User data stays under `~/.dsh/auto-approve/` — existing allowlists, learning state, audit logs, and approval events remain usable; the `auto-approve` permission preset name is unchanged.
- The desktop profile's old `dsh-approval-gate-fork` link dependency and bundle selection must migrate to `dsh-approval-auto` (done on this machine; on other machines remove the old package name before installing the new one).

## 0.5.0-fork.6: host modelController.catalog for the model list

- The catalog now prefers the host's `modelController.catalog()` (the same provider-grouped projection used by DSH's own model selector, filtering empty groups and carrying failure entries), falling back to `llm.listProviders()` + `llm.listModels()`. Settings adds a **Refresh model catalog** button and shows the concrete load error. After updating a local `link:` checkout, host code becomes active after one plugin reload/recomposition or a DSH restart; the client dropdown then refetches.

## New in 0.5.0-fork.5: selectable judge model

- Settings adds a **Judge model** dropdown. The default choice is **Follow global default model** (showing the current global `provider / model`); other choices are grouped by registered provider from the models currently advertised by `ctx.llm.listProviders()` + `ctx.llm.listModels(provider)`.
- Saving persists `judgeModel: { provider, model }` in `~/.dsh/auto-approve/allowlist.json`; choosing follow-global writes `null`. The change is hot-reloaded and affects only later auto-approval judgments (Flash risk judgment and similarity verification) — **it does not change your conversation default model or the model an existing session is using**.
- Saving validates that the model exists in the current catalog: unknown providers, unlisted models, and providers whose catalog failed to load are rejected without writing the config. One failing provider does not break the rest of the catalog; the catalog endpoint is `GET /api/auto-approve/models`.
- If the selected model later becomes unavailable or a call fails, the existing fail-safe behavior applies: one retry, then fall back to a human instead of auto-approving. Choose follow-global (or reset to `null`) to restore the original behavior.

## Clean exit in 0.5.0-fork.4: disabling/uninstalling restores the original setup

- **The preset lives in the bundle layer**: `auto-approve` is contributed by the package's own `cordis.patch.yml` bundle patch, which overrides the `permission` row during composition. Disabling or uninstalling the bundle removes that layer together with the plugin, so the permission chooser returns to the native `read-only / workspace-write / danger-full-access` entries without editing the profile back.
- **No runtime profile writes**: the Settings page no longer offers a one-click profile writer, and `POST /api/auto-approve/setup` no longer writes files (it only reports whether the current process loaded the preset). Installing, using, disabling, and uninstalling never require editing your `cordis.patch.yml`.
- **Runtime teardown**: Cordis lifecycle disposal removes the approval waterfall listener, HTTP routes, and the `session/event` listener; client registrations in `conversation.composer`, `conversation.input.dock`, `conversation.view`, and `settings.section`, plus the injected style tag, are torn down with the plugin scope. Turn-wide grants and pending-human counters exist only in memory and disappear with the plugin/process.
- **Legacy cleanup (<=0.5.0-fork.3)**: if the profile's `cordis.patch.yml` still contains the exact preset block written by older versions, plugin disposal removes it and saves the pre-cleanup text to `~/.dsh/auto-approve/profile-cordis.patch.before-cleanup.yml`. A user-customized preset is left untouched; if the whole `permission` entry is not the legacy generated template, only the unmodified `auto-approve` sub-block is removed and your custom entry stays. Profiles already migrated to the bundle-layer model need no cleanup.
- **Session compatibility**: `auto-approve` and native `workspace-write` share the same knobs (`sandbox: workspace-write` + `approval: ask`). Existing sessions recorded as `auto-approve` resolve to the matching `workspace-write` preset after the plugin is gone, and approvals fall back to the native human confirmation — no broken permission state remains.
- **Data retained**: `~/.dsh/auto-approve/` (allowlist, learning, audit, approval events, snapshots) is kept for audit and re-enable; it is not loaded while the plugin is disabled. Delete the directory manually if you no longer need it.
- **When it takes effect**: with HMR, disabling/uninstalling recomposes and unloads the plugin immediately; without HMR (or while a disabled bundle stays resident), restart DSH. After restart, `auto-approve` and the plugin's UI/approval logic are absent from the composition.

## New in 0.5.0-fork.3: approve all for the rest of this turn

- **Third choice**: for sandbox-escalation approval prompts handled by this plugin, the approval card offers "Reject", "Approve all for this turn", and "Allow once". The third choice appears only when this plugin (under the `auto-approve` preset) is actually waiting for a human decision; other presets never get this option.
- **Activation**: clicking the third choice arms a temporary in-memory turn grant (`POST /api/auto-approve/turn-grant`), then settles the current request as `allowed-once`. Once the current request is allowed, the grant becomes `active`. For the rest of the turn, this plugin returns `allowed-once` before keyword deny, Flash, or hard-category checks — **every later escalation in that turn, including ones that would otherwise hit deny keywords or hard-risk categories, is auto-approved without a model call or popup**.
- **Scope and expiry**: current turn only. The host listens to `session/event` `turn/end` and clears the grant immediately; the next turn, agent reply end, your next message, plugin reload, or DSH restart returns to per-request approval. The grant lives only in host memory: no disk file, no browser storage.
- **Visible indication and early exit**: while active, a persistent bar above the composer reads "本轮对话：后续审批全部自动放行中（本轮结束自动失效）" with a "恢复逐次审批" button that calls `POST /api/auto-approve/turn-grant` with `action: "revoke"`.
- **Records**:
  - The current approval is recorded in `events.jsonl` as `kind: "manual-approved"` with `turnGrant: true` and `grantAction: "approve-turn"`; the history and notice strip show that the turn-wide option was chosen.
  - Later auto approvals are recorded as `kind: "auto"`, `verdict: "turn-grant"`, `turnGrant: true`, labelled "自动放行 · 本轮全批准" in the history view.
  - `audit.log` records `GRANT` arming/activation/expiry and each `ALLOW ... (turn-grant)`.
- **Failure handling**: if the current request resolves as `rejected`, `cancelled`, or the approval channel fails after arming, the grant is not activated. Activation requires a pending approval managed by this plugin (otherwise the API returns `409`); the write route keeps the same-origin guard and nothing is persisted across restarts.

## Hardening in 0.5.0-fork.2

- **Strict verdict parsing**: only final answer text is collected (`reasoning-delta` is ignored), and the whole output must be exactly `SAFE`, `RISKY:<category>`, `SAME`, or `DIFFERENT`. `UNSAFE`, `NOT SAFE`, `NOT SAME`, or uncertain prose no longer auto-approves; `finish=length` (truncation) counts as failure, and after one retry the request goes to a human.
- **Durable config and learning state**: JSON is written to a temp file then atomically renamed, with `<file>.bak` kept before replacement. A damaged main file is recovered from `.bak` when possible; otherwise the original and a `.corrupt-<timestamp>` copy are preserved, the store becomes read-only, and defaults never overwrite it. Failed saves roll back in-memory changes and surface storage status in Settings.
- **Exact-hash learned rules**: auto-learned rules after human confirmation now store `exactHash` (SHA-256 of the normalized full justification) instead of a substring of the prose. Legacy auto-learned `contains` rules are ignored; hand-written `contains` rules still work.
- **Windows and Chinese paths**: file extraction handles drive letters and backslashes, Chinese names, quoted paths with spaces, dotfiles, and more source/script extensions; diff path lookup is separator-insensitive. Snapshots still cover text files identified in the justification (≤256 KB each, at most 5 per event).
- **Approval flow**: a new `manual-closed` terminal record covers cancellation, unavailability, and downstream errors so notices do not stay pending forever; the downstream `next()` is invoked at most once; an aborted request is never auto-approved.
- **Idempotent restore request**: `/api/auto-approve/revert` accepts only auto-allowed events of the same session; an in-flight guard and persisted `reverts.json` make duplicates/concurrent requests return `409` without re-delivering. Mutating routes also check same-origin browser headers.
- **Whitelist guardrails**: broad allow rules with no category, contains, or exactHash (for example `mode=danger-full-access` alone) require `confirmBroad: true` after a confirmation dialog; deleting the preset allow rule also asks for confirmation.
- **Polling and caches**: event queries use an in-memory index cache refreshed only when the file changes, with a `limit` parameter (default 500, max 2000) and `truncated/total` metadata; snapshot session filtering is cached; `readBody` enforces a byte limit and decodes UTF-8 once; newlines in audit entries are escaped.
- **Naming cleanup**: client style marker, slot ids, and log prefixes now consistently use `dsh-approval-auto`.

## Install

### From npm (recommended)

The package name on npm is `dsh-approval-auto`. Once this version is published, install it with:

```sh
dsh plugin --profile desktop add dsh-approval-auto@1.0.3
```

Replace `desktop` with your profile name. Omitting `@1.0.3` installs the registry `latest`; pin an exact version for reproducible environments.

### From GitHub (alternative)

You can also install the pinned release tag directly:

```sh
dsh plugin --profile desktop add github:Lartorias/dsh-approval-gate-fork#v1.0.3
```

Replace `desktop` with your profile name. Pinning `#v1.0.3` selects the verified release; `main` tracks development and is not recommended as a stable install source. If the tag has not been pushed to GitHub yet, this command is unavailable; use npm or the local development install instead.

If the upstream `dsh-approval-gate` bundle is installed, remove it first so only one approval gate is mounted:

```sh
dsh plugin --profile desktop remove dsh-approval-gate
```

Once the bundle is enabled, the `auto-approve` permission preset is supplied by the package's bundle patch at DSH startup composition; no edit to the profile's `cordis.patch.yml` is needed. Existing sessions recorded as `workspace-write` must switch explicitly:

```text
/permission auto-approve
```

### Upgrade

Upgrade to a specific npm version:

```sh
dsh plugin --profile desktop add dsh-approval-auto@<version>
```

Alternatively install a newer GitHub tag: `dsh plugin --profile desktop add github:Lartorias/dsh-approval-gate-fork#<new-tag>`.

Restart DSH or reload when prompted by the plugin manager. When no judge model is selected in Settings, the judge follows `agentDefaultModel.currentSelection()`, not temporary model changes within a session; once saved, the selected model is used. After upgrading from `<=0.5.0-fork.3`, the old inline profile block is no longer needed: plugin disposal removes it automatically, or you can delete it manually using the migration note above.

### Local development install

After cloning the repository, install the checkout directory directly:

```sh
dsh plugin --profile desktop add "<absolute path to your clone>"
```

This records a `link:` dependency in the profile, which is suitable for development only; keep the directory in place. Use the exact npm version or pinned GitHub tag above for reproducible installation.

## Test

```sh
npm test
```

The test suite uses a temporary `DSH_HOME` and a mock Cordis context; it makes no real model requests and does not modify local approval data. It contains eight groups: the original 6 regression scenarios, config corruption/backup recovery (4 cases), hardening tests (parser negatives, reasoning/truncation, Windows/Chinese paths, rule guardrails, exact-hash learning, revert idempotency/concurrency, event pagination), the turn-grant suite (pending precondition, arming/activation, later auto approvals, manual revoke, rejection never activates, `turn/end` expiry, client takeover assertions), the clean-exit suite (bundle-layer preset, no runtime profile writes, legacy whole-entry/preset-only/custom-preserved/CRLF cleanup, disposal backup), the model-select suite (catalog endpoint, provider grouping, save validation, actual judge request switching, reset to follow-global, unrelated rule writes preserving the selection), the reasoning-effort suite (catalog metadata, atomic model+effort validation/save, request `reasoningEffort`/output-cap behavior, reset when switching to a model without that tier), and the record-all suite (`std:timer` compatibility injection; non-auto preset allowed/rejected/cancelled/unavailable/downstream-error/displayReason-only/preset-lookup-failure/pre-aborted cases; auto-approve regression; events API visibility).

## License

MIT. Original copyright (c) 2026 moon09300731.
