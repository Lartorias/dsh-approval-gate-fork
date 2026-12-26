[简体中文](README.md) | **English**

# dsh-approval-auto

Auto-approval plugin for DeepSeek Harness (DSH): it judges risk in the approval waterfall, auto-approves safe operations, sends risky ones to a human, and records every approval decision.

> Current version **1.0.3** · Full release history in [CHANGELOG.en.md](CHANGELOG.en.md) · Upstream project [dsh-approval-gate](https://github.com/moon09300731/dsh-approval-gate)

## Origin

`dsh-approval-auto` is a personal maintenance fork of [moon09300731/dsh-approval-gate](https://github.com/moon09300731/dsh-approval-gate) `0.5.0`. The upstream project provides the basic auto-approval framework; this fork adapts it to DSH 0.4 API changes and adds hardening, more controllable judge models, a better human approval experience, and complete approval history.

- Personal fork — **not an official DeepSeek plugin**, nor a release by the upstream author.
- Original project is MIT-licensed; original copyright remains with its author — see [LICENSE](LICENSE).
- npm package / plugin identifier: `dsh-approval-auto`; GitHub repository remains `Lartorias/dsh-approval-gate-fork`.
- User data remains under `~/.dsh/auto-approve/`, and the permission preset name remains `auto-approve`; existing data stays usable.

## Supported DSH versions

| Plugin version | Supported DSH version | Notes |
| --- | --- | --- |
| 1.0.3 | 0.4.0-alpha.2 | Current release; adapts the `timer` → `std:timer` service-key migration and records manual approvals under other permission presets; verified on DSH 0.4.0-alpha.2 |
| 1.0.2 and earlier (since 0.5.0-fork.1) | 0.4.0-alpha.1 | Injects the old `timer` service; does not activate on DSH 0.4.0-alpha.2 — upgrade to 1.0.3 |

- The repository's `package.json` declares `engines.dsh: ^0.4.0-alpha.2` (a SemVer range covering `0.4.0-alpha.2` and later `0.4.x` releases below `0.5.0`), which DSH checks before loading the plugin. This declaration applies to the `main` branch and will ship with the next npm release.
- DSH versions other than `0.4.0-alpha.2` have not been individually tested yet; earlier DSH versions are unverified. If the plugin is inactive after a DSH upgrade, check this table first.

## Features

### Auto-approval

When a session uses the auto-approve (Flash) permission preset (`auto-approve`), the plugin hooks the front of DSH's `approval/request` waterfall and processes escalation requests in this order:

1. **Danger keywords / deny rules** — requests matching custom danger keywords or permanent-human rules go straight to a human; no model call.
2. **Allow rules** — the default rule auto-approves `workspace-write` (recoverable workspace edits, no model call); you can add rules matching tool, mode, risk category, justification substring, or exact hash in Settings.
3. **Flash risk judgment** — the selected judge model replies `SAFE` for auto-approval or `RISKY:<category>` for a human. Hard-risk categories (deletion, credentials, remote, system, bulk, etc.) always go to a human; `neutral` enters counted learning.
4. **Learning and similarity checks** — after the same category has been confirmed by a human N times (default 3), later requests with the identical justification (exact hash) or verified by the model as similar may be auto-approved and are saved as exact-hash allow rules; a human rejection becomes a permanent human rule.
5. **Fail safe** — judge timeout, call failure, unparseable output, or truncation is retried once and then sent to a human; a failing judge never causes auto-approval.

A judge request contains only the tool name, target sandbox mode, and the rationale written by the agent — no conversation history, command arguments, or code diffs. See the security boundary below.

### Judge model and reasoning effort

- In **Settings → 自动审批 (Auto-approval)** you can choose the judge model: follow DSH's global default, or pick any available model grouped by provider from the current model catalog. Changes affect only later auto-approval judgments, never your conversation's default model.
- The **Reasoning effort** dropdown lists the tiers actually advertised by the selected model (e.g. `low`, `medium`, `high`) plus **Follow model default**. Switching models resets it to follow-model-default.
- With an explicit non-`off` thinking tier, the judge output is no longer capped at 256 tokens, so both reasoning and final verdict fit. Truncated output is still treated as failure: retry once, then human.
- If the model is unavailable or the judge fails, the fail-safe path falls back to a human.

### Human approvals and "approve all for this turn"

- Under the auto-approve preset, a pending escalation approval card offers three choices: **Reject / Approve all for this turn / Allow once**.
- "Approve all for this turn" activates only after the current request is allowed; every later escalation in that turn is auto-approved without a model call or popup, even if it would have matched danger keywords or a hard-risk category.
- The grant applies only to the current turn: it expires on `turn/end`, when you click **恢复逐次审批** (Restore per-request approval) in the notice bar, or when the plugin reloads / DSH restarts. It lives only in host memory — not on disk, not in browser storage.
- Other permission presets never get "Approve all for this turn"; their native approval flow is unchanged.

### Approval history

- The **审批 (Approval)** view on a session page lists that session's approval records, newest first, including auto approvals and human decisions.
- Even without the auto-approve preset, other presets that ask the user (e.g. read-only, workspace-write) are recorded via side observation: waiting → approved / rejected / not allowed (closed). The plugin does not call the judge model, does not change the outcome, and does not affect learning counters. Presets with `approval: never` such as `danger-full-access` raise no approval request and therefore have no approval record.
- When an auto-approved request mentions recognizable text files in its justification, the plugin saves pre-change snapshots (max 256 KB per file, at most 5 files per approval) and shows their diffs in the approval history.
- **请求 AI 恢复 (Ask AI to restore)** sends a restore instruction to the conversation and asks the AI to compare snapshots with the current files first. It is an AI-assisted restore request, not a deterministic rollback. Restore requests are idempotent with concurrency protection.
- The status bar above the composer shows pending approvals, outcomes, or an active turn-wide grant, with a button to restore per-request approval.

### Settings, data, and clean exit

- **Settings → 自动审批 (Auto-approval)** manages the judge model and reasoning effort, danger keywords, allow rules / permanent-human rules, confirmation threshold N, and Flash judge timeout.
- The `auto-approve` permission preset is provided by the package's bundle patch at DSH startup composition (`sandbox: workspace-write`, `approval: ask`, display name 自动审批（Flash）). The plugin does not rewrite your profile configuration at runtime; disabling or uninstalling removes that layer with the bundle.
- Data lives in `~/.dsh/auto-approve/`: `allowlist.json` (rules and judge model config), `learning.json` (learning state), `reverts.json` (restore requests), `audit.log`, `events.jsonl` (approval records), and `snapshots/` (diff snapshots). Disabling or uninstalling does not delete this data.
- Config and learning JSON files are written atomically via temp file + replace with a `.bak` copy. A damaged main file is recovered from `.bak` first; if no usable backup exists, the original is kept with a `.corrupt-*` copy and the store becomes read-only — defaults never overwrite it.

## Install

### From npm (recommended)

```sh
dsh plugin --profile desktop add dsh-approval-auto@1.0.3
```

Replace `desktop` with your profile name. Omitting `@1.0.3` installs the registry `latest`; pin an exact version for reproducible environments.

If the upstream `dsh-approval-gate` bundle is installed, remove it first so only one approval gate is mounted:

```sh
dsh plugin --profile desktop remove dsh-approval-gate
```

Once enabled, the preset is supplied by the package automatically; no manual edit of the profile's `cordis.patch.yml` is needed. Existing sessions still recorded as `workspace-write` need to switch explicitly:

```text
/permission auto-approve
```

### From GitHub (alternative)

```sh
dsh plugin --profile desktop add github:Lartorias/dsh-approval-gate-fork#v1.0.3
```

Pin `#v1.0.3` for the verified release; `main` tracks development and is not recommended as a stable install source.

### Upgrade

```sh
dsh plugin --profile desktop add dsh-approval-auto@<version>
```

Or keep using a pinned GitHub tag:

```sh
dsh plugin --profile desktop add github:Lartorias/dsh-approval-gate-fork#<new-tag>
```

Restart DSH or follow the reload prompt after upgrading. Existing sessions may need `/permission auto-approve` again if they were not on the new preset. See [CHANGELOG.en.md](CHANGELOG.en.md) for version-by-version changes.

### Local development install

```sh
dsh plugin --profile desktop add "<absolute path to your clone>"
```

This records a `link:` dependency in your profile, suitable for development only; keep the directory in place. Use an exact npm version or pinned GitHub tag for distribution and reproducible installs.

## Permission presets and approval behavior

| Preset | Sandbox | Approval policy | Plugin behavior |
| --- | --- | --- | --- |
| `auto-approve` (自动审批（Flash）) | `workspace-write` | `ask` | Flash / rule / learning auto-approval; three choices when a human is needed; records all automatic and human outcomes |
| `read-only` (只读) | `read-only` | `ask` | Native human approval; plugin only records the outcome from the side |
| `workspace-write` (工作区写入) | `workspace-write` | `ask` | Native human approval; plugin only records the outcome from the side |
| `danger-full-access` (完全访问) | `danger-full-access` | `never` | No approval requests, therefore no approval records |

> Available preset names and behavior depend on your profile's DSH configuration.

## Security boundary

- The Flash judge sees only the tool name, target sandbox mode, and the agent-written justification — not real command arguments or diffs, and no conversation history.
- Hard-risk categories depend on how the model classifies the rationale; keyword deny lists and hand-written allow rules are yours to maintain. None of this is a deterministic barrier against malicious commands or prompt injection.
- On judge timeout, error, unparseable output, or truncation, the plugin retries once and then asks a human; a failed judgment never auto-approves. A model can still misclassify a dangerous operation as safe, so maintain your rules and model choice carefully.
- "Approve all for this turn" skips all later escalation checks in that turn (including danger keywords and hard-risk categories). Use it only when you trust the current task; it expires at turn end, reload, or restart.
- The plugin can only record requests that reach DSH's approval flow. Under an `approval: never` preset such as `danger-full-access`, those operations do not appear in the approval history.

## Test

```sh
npm test
```

The tests use a temporary `DSH_HOME` and a mock Cordis context; they make no real model requests and do not modify local approval data. Eight groups cover: original 6 regression scenarios, config corruption/backup recovery (4 cases), hardening (strict parsing negatives, reasoning/truncation, Windows/Chinese paths, rule guardrails, exact-hash learning, restore idempotency/concurrency, event pagination), turn-wide approval, clean exit (bundle-layer preset, no runtime profile writes, legacy cleanup and backup), model selection, reasoning effort, and record-all (std:timer compatibility injection; manual approval recording under non-auto presets; events API visibility).

## Version history and license

- Current version: **1.0.3**. Full history in [CHANGELOG.en.md](CHANGELOG.en.md).
- License: MIT. Original copyright belongs to `moon09300731`; see [LICENSE](LICENSE).
