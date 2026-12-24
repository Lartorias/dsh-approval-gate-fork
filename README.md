**简体中文** | [English](README.en.md)

# dsh-approval-gate-fork

DeepSeek Harness 自动审批门控的**个人维护分支**。基于 `moon09300731/dsh-approval-gate@0.5.0`，保留原 MIT 许可证与版权声明。

> 本分支不是 DeepSeek 官方插件，也不代表上游作者发布。

## 本分支相对上游 0.5.0 的修复

- 按当前运行 profile 定位 `cordis.patch.yml`，不再写死 `profiles/web`。
- 权限预设读取改用 DSH 0.4 的 `permissionPresets.current(session)`。
- 移除模型不支持的强制 `reasoningEffort: 'off'`，避免 WorkBuddy 等模型每次判定失败后回退人工。
- 会话工作目录兼容 DSH 0.4 的 `session.header.cwd`，保证 diff 快照路径正确。
- 包名、Host 日志名与 Client 模块 ID 改为独立标识 `dsh-approval-gate-fork`。

## 功能

- 危险关键词直接转人工；普通 `workspace-write` 白名单规则直接自动放行，不调用模型。
- 其他越界请求调用当前全局默认模型判定：`SAFE` 自动放行，硬风险类别转人工，模型超时或异常时 fail-safe 转人工。
- 自动放行提示、审批历史视图、diff 与撤销、规则设置页。
- 用户数据仍位于 `~/.dsh/auto-approve/`：`allowlist.json`、`learning.json`、`audit.log`、`events.jsonl` 与 `snapshots/`。

## 安装

### 从 GitHub 安装（推荐）

本包尚未发布到 npm。安装固定版本标签：

```sh
dsh plugin --profile desktop add github:Lartorias/dsh-approval-gate-fork#v0.5.0-fork.1
```

把 `desktop` 换成实际使用的 profile。`#v0.5.0-fork.1` 用于锁定已验证版本；`main` 分支跟随开发，不建议直接作为稳定版本的安装来源。

若此前安装过上游 `dsh-approval-gate`，先移除旧包，避免同一审批瀑布上同时存在多个门控实现：

```sh
dsh plugin --profile desktop remove dsh-approval-gate
```

配置文件需包含 `auto-approve` 预设。若旧会话记录的权限仍是 `workspace-write`，需手动切换到「自动审批（Flash）」：

```text
/permission auto-approve
```

### 升级

安装新的版本标签即可：

```sh
dsh plugin --profile desktop add github:Lartorias/dsh-approval-gate-fork#<新标签>
```

升级后如提示需要重新加载，重启 DSH 或按插件管理器提示操作。旧会话若未采用新预设，可能需要再次执行 `/permission auto-approve`。

### 本地开发安装

克隆仓库后，可以直接安装克隆目录：

```sh
dsh plugin --profile desktop add "<克隆仓库的绝对路径>"
```

本地目录会以 `link:` 方式记录在 profile 中，适合开发调试；该路径不能移动或删除。对外使用和可复现安装请采用上面的 GitHub 固定标签方式。

插件使用的模型跟随全局默认模型 `agentDefaultModel.currentSelection()`，不跟随单次会话的临时模型切换。

## 测试

```sh
npm test
```

测试使用临时 `DSH_HOME` 与模拟 Cordis 上下文，不访问真实模型、不改动本机审批数据。

## License

MIT。原项目版权归 `moon09300731` 所有，详见 [LICENSE](LICENSE)。
