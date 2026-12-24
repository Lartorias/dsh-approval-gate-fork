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

## 安装与升级

从本地源码目录安装（包名已与上游区分）：

```sh
dsh plugin --profile desktop add "D:\DeepSeek-Harness\workspace-01\dsh-approval-gate-fork"
```

升级时先修改 `package.json` 的版本号并提交 Git，再重新安装该目录或按 DSH 插件升级流程加载。切换安装前应先移除旧的 `dsh-approval-gate`，避免同一审批瀑布上同时存在多个门控实现。

DSH 运行中修改 Host 源码后通常需要重新加载插件或重启；旧会话若已记录 `workspace-write`，需手动切换到「自动审批（Flash）」：

```text
/permission auto-approve
```

配置文件需包含 `auto-approve` 预设（本机 desktop profile 已配置）。插件使用的模型跟随全局默认模型 `agentDefaultModel.currentSelection()`，不跟随单次会话的临时模型切换。

## 测试

```sh
npm test
```

测试使用临时 `DSH_HOME` 与模拟 Cordis 上下文，不访问真实模型、不改动本机审批数据。

## License

MIT。原项目版权归 `moon09300731` 所有，详见 [LICENSE](LICENSE)。
