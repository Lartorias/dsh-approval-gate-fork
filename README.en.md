[简体中文](README.md) | **English**

# dsh-approval-gate-fork

Personal maintenance fork of the DeepSeek Harness auto-approval gate, based on `moon09300731/dsh-approval-gate@0.5.0`. The original MIT license and copyright notice are retained in [LICENSE](LICENSE).

> This is not an official DeepSeek plugin and is not published by the upstream author.

## Fixes over upstream 0.5.0

- Resolve the active profile's `cordis.patch.yml` instead of hard-coding `profiles/web`.
- Use the DSH 0.4 permission API: `permissionPresets.current(session)`.
- Remove the forced `reasoningEffort: 'off'` that models such as WorkBuddy do not support.
- Fall back to `session.header.cwd` for diff snapshot paths.
- Use the distinct package, Host log, and Client module identifier `dsh-approval-gate-fork`.

## Behavior

Dangerous keywords go straight to a human; normal `workspace-write` whitelist rules auto-approve without calling a model. Other escalation requests are judged by the current global default model: `SAFE` auto-approves, hard-risk categories go to a human, and timeout or failure falls back to a human.

User data remains under `~/.dsh/auto-approve/` (`allowlist.json`, `learning.json`, `reverts.json`, `audit.log`, `events.jsonl`, `snapshots/`). Config writes use atomic replace and keep the previous version as `<file>.bak`.

> Security boundary: the Flash judge only sees the tool name, target sandbox mode, and the natural-language justification written by the agent being gated — not the actual command arguments or diff. Hard-risk categories rely on the model classifying that justification correctly and are not a deterministic barrier against malicious commands or prompt injection. Keyword deny lists and hand-written allow rules are maintained by you.

## Hardening in 0.5.0-fork.2

- **Strict verdict parsing**: only final answer text is collected (`reasoning-delta` is ignored), and the whole output must be exactly `SAFE`, `RISKY:<category>`, `SAME`, or `DIFFERENT`. `UNSAFE`, `NOT SAFE`, `NOT SAME`, or uncertain prose no longer auto-approves; `finish=length` (truncation) counts as failure, and after one retry the request goes to a human.
- **Durable config and learning state**: JSON is written to a temp file then atomically renamed, with `<file>.bak` kept before replacement. A damaged main file is recovered from `.bak` when possible; otherwise the original and a `.corrupt-<timestamp>` copy are preserved, the store becomes read-only, and defaults never overwrite it. Failed saves roll back in-memory changes and surface storage status in Settings.
- **Exact-hash learned rules**: auto-learned rules after human confirmation now store `exactHash` (SHA-256 of the normalized full justification) instead of a substring of the prose. Legacy auto-learned `contains` rules are ignored; hand-written `contains` rules still work.
- **Windows and Chinese paths**: file extraction handles drive letters and backslashes, Chinese names, quoted paths with spaces, dotfiles, and more source/script extensions; diff path lookup is separator-insensitive. Snapshots still cover text files identified in the justification (≤256 KB each, at most 5 per event).
- **Approval flow**: a new `manual-closed` terminal record covers cancellation, unavailability, and downstream errors so notices do not stay pending forever; the downstream `next()` is invoked at most once; an aborted request is never auto-approved.
- **Idempotent restore request**: `/api/auto-approve/revert` accepts only auto-allowed events of the same session; an in-flight guard and persisted `reverts.json` make duplicates/concurrent requests return `409` without re-delivering. Mutating routes also check same-origin browser headers.
- **Whitelist guardrails**: broad allow rules with no category, contains, or exactHash (for example `mode=danger-full-access` alone) require `confirmBroad: true` after a confirmation dialog; deleting the preset allow rule also asks for confirmation.
- **Polling and caches**: event queries use an in-memory index cache refreshed only when the file changes, with a `limit` parameter (default 500, max 2000) and `truncated/total` metadata; snapshot session filtering is cached; `readBody` enforces a byte limit and decodes UTF-8 once; newlines in audit entries are escaped.
- **Naming cleanup**: client style marker, slot ids, and log prefixes now consistently use `dsh-approval-gate-fork`.

## Install

### From GitHub (recommended)

This package is not published on npm. Install the pinned release tag:

```sh
dsh plugin --profile desktop add github:Lartorias/dsh-approval-gate-fork#v0.5.0-fork.2
```

Replace `desktop` with your profile name. Pinning `#v0.5.0-fork.2` selects the verified release; `main` tracks development and is not recommended as a stable install source. If the tag has not been pushed to GitHub yet, use the local development install until it is published.

If the upstream `dsh-approval-gate` bundle is installed, remove it first so only one approval gate is mounted:

```sh
dsh plugin --profile desktop remove dsh-approval-gate
```

The profile must contain an `auto-approve` permission preset. Existing sessions recorded as `workspace-write` must switch explicitly:

```text
/permission auto-approve
```

### Upgrade

Install a newer release tag:

```sh
dsh plugin --profile desktop add github:Lartorias/dsh-approval-gate-fork#<new-tag>
```

Restart DSH or reload when prompted by the plugin manager. The default model used by the judge follows `agentDefaultModel.currentSelection()`, not temporary model changes within a session.

### Local development install

After cloning the repository, install the checkout directory directly:

```sh
dsh plugin --profile desktop add "<absolute path to your clone>"
```

This records a `link:` dependency in the profile, which is suitable for development only; keep the directory in place. Use the pinned GitHub tag above for reproducible installation.

## Test

```sh
npm test
```

The test suite uses a temporary `DSH_HOME` and a mock Cordis context; it makes no real model requests and does not modify local approval data. It contains three groups: the original 6 regression scenarios, config corruption/backup recovery (4 cases), and hardening tests (parser negatives, reasoning/truncation, Windows/Chinese paths, rule guardrails, exact-hash learning, revert idempotency/concurrency, event pagination).

## License

MIT. Original copyright (c) 2026 moon09300731.
