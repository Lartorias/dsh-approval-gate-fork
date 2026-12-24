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

User data remains under `~/.dsh/auto-approve/` (`allowlist.json`, `learning.json`, `audit.log`, `events.jsonl`, `snapshots/`).

## Install

```sh
dsh plugin --profile desktop add "D:\DeepSeek-Harness\workspace-01\dsh-approval-gate-fork"
```

Remove the upstream `dsh-approval-gate` bundle first when migrating, so only one approval gate is mounted. After updating Host source, reload the plugin or restart DSH. For existing sessions switch explicitly with `/permission auto-approve`.

## Test

```sh
npm test
```

The regression suite uses a temporary `DSH_HOME` and a mock Cordis context; it makes no real model requests and does not modify local approval data.

## License

MIT. Original copyright (c) 2026 moon09300731.
