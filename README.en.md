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

### From GitHub (recommended)

This package is not published on npm. Install the pinned release tag:

```sh
dsh plugin --profile desktop add github:Lartorias/dsh-approval-gate-fork#v0.5.0-fork.1
```

Replace `desktop` with your profile name. Pinning `#v0.5.0-fork.1` selects the verified release; `main` tracks development and is not recommended as a stable install source.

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

The regression suite uses a temporary `DSH_HOME` and a mock Cordis context; it makes no real model requests and does not modify local approval data.

## License

MIT. Original copyright (c) 2026 moon09300731.
