**简体中文** | [English](README.en.md)

# dsh-approval-auto

DeepSeek Harness（DSH）的自动审批插件：在审批瀑布中预判风险，让安全操作自动放行，把有风险的操作交给人工，并记录每一次审批。

> 当前版本 **1.0.3** · 完整版本记录见 [CHANGELOG.md](CHANGELOG.md) · 上游项目 [dsh-approval-gate](https://github.com/moon09300731/dsh-approval-gate)

## 项目由来

`dsh-approval-auto` 是 [moon09300731/dsh-approval-gate](https://github.com/moon09300731/dsh-approval-gate) `0.5.0` 的个人维护分支。上游提供了自动审批的基本框架；本分支针对 DSH 0.4 的接口变化做适配，并围绕日常使用补上了可靠性加固、更可控的判定模型、人工审批体验和完整审批记录。

- 这是个人维护分支，**不是 DeepSeek 官方插件**，也不代表上游作者发布。
- 原项目采用 MIT 许可证，原版权归原作者所有，详见 [LICENSE](LICENSE)。
- npm 包名与插件标识为 `dsh-approval-auto`；GitHub 仓库名沿用 `Lartorias/dsh-approval-gate-fork`。
- 用户数据目录保持 `~/.dsh/auto-approve/`，权限预设名保持 `auto-approve`，旧数据可继续使用。

## 功能

### 自动审批

当会话使用「自动审批（Flash）」（`auto-approve`）权限预设时，插件挂在 DSH `approval/request` 审批瀑布最前，按以下管道处理越界请求：

1. **危险词 / 禁止规则**：命中自定义危险词或永久人工规则的请求直接转人工，不调用模型。
2. **白名单**：默认规则自动放行 `workspace-write`（工作区写入可回补，不调用模型）；也可以在设置页添加按工具、模式、风险类别、理由子串或精确哈希匹配的规则。
3. **Flash 风险判定**：由所选判定模型输出 `SAFE` 自动放行，或输出 `RISKY:<类别>` 转人工。硬风险类别（删除、凭据、远程、系统、大量操作等）始终人工；`neutral` 类进入计数学习。
4. **学习与同类验证**：同一类人工确认达到阈值（默认 3 次）后，再次遇到相同理由（精确哈希）或经模型验证为同类的请求可自动放行，并沉淀为精确哈希白名单规则；人工拒绝会升级为永久人工规则。
5. **失败即转人工**：判定超时、调用失败、输出无法解析或被截断时重试一次，仍失败转人工；插件不会因为模型异常而自动放行。

判定请求只包含工具名、目标沙箱模式和 Agent 写的操作理由，不包含对话历史、命令参数或代码 diff。完整的安全边界见下文。

### 判定模型与推理档位

- 设置页「自动审批」中可以选择判定模型：默认跟随 DSH 全局默认模型，也可以从当前模型目录中按提供方选择任意可用模型。修改只影响之后的自动审批判定，不会改变你的对话默认模型。
- 「推理档位」下拉框列出所选模型实际公布的档位（如 `low`、`medium`、`high`）以及「跟随模型默认档位」。切换模型时自动重置为跟随模型默认。
- 选择非 `off` 的思考档位时，判定请求不再限制为 256 tokens，以便同时容纳思考与最终结论；仍会检查输出是否因长度截断，截断按失败重试后转人工。
- 如果模型不可用或判定失败，会按 fail-safe 路径转人工。

### 人工审批与本轮全批准

- 在自动审批预设下，等待人工的越界审批卡提供三个选项：**拒绝 / 本轮对话全部批准 / 允许一次**。
- 「本轮对话全部批准」只在当前请求获批后生效；本轮后续越界请求直接放行，不再调用模型或弹窗，即使它原本会命中危险词或硬风险类别。
- 该授权只作用于当前一轮：本轮结束（`turn/end`）、点击提示条上的「恢复逐次审批」、插件重载或 DSH 重启后即失效。授权只保存在宿主内存中，不写入磁盘或浏览器存储。
- 其它权限预设下不提供「本轮对话全部批准」；原生审批流程保持不变。

### 审批记录

- 会话页的「审批」视图展示本会话的审批记录（最新在上），包括自动放行与人工审批。
- 即使没有选择自动审批预设，只要会话使用会询问用户的其它预设（如「只读」「工作区写入」），插件也会旁路记录：等待人工 → 人工通过 / 人工拒绝 / 未放行；不会调用判定模型、不影响审批结果，也不计入学习次数。`danger-full-access` 等 `approval: never` 的预设不会产生审批请求，因此没有审批记录。
- 自动放行且理由中识别出文本文件路径时，会保存改动前快照（单文件 ≤256KB、每次审批最多 5 个文件），在审批记录里可查看 diff。
- 「请求 AI 恢复」会向当前对话发送恢复指令，由 AI 先对比快照与当前文件再处理；它是请求 AI 协助恢复，不是确定性自动回滚。恢复请求有幂等与并发保护。
- 输入框上方的状态条显示等待人工、审批结果或本轮全批准状态，并可在本轮全批准生效时点击「恢复逐次审批」。

### 设置、数据与干净退出

- 设置页「自动审批」分区可管理：判定模型与推理档位、危险词、白名单/永久人工规则、确认阈值 N、Flash 判定超时。
- `auto-approve` 权限预设由插件包内的 bundle patch 在启动组合时提供（`sandbox: workspace-write`、`approval: ask`，显示名「自动审批（Flash）」）；插件运行时不改写 profile 配置，禁用或卸载时该层随 bundle 移除。
- 数据保存在 `~/.dsh/auto-approve/`：`allowlist.json`（规则与判定模型配置）、`learning.json`（学习状态）、`reverts.json`（恢复请求记录）、`audit.log`、`events.jsonl`（审批记录）和 `snapshots/`（diff 快照）。禁用或卸载不删除这些数据。
- 配置与学习 JSON 使用临时文件 + 原子替换写入并保留 `.bak`；主文件损坏时优先从 `.bak` 恢复，无可用备份时保留原文件与 `.corrupt-*` 副本并进入只读保护，不会用默认值覆盖。

## 安装

### 从 npm 安装（推荐）

```sh
dsh plugin --profile desktop add dsh-approval-auto@1.0.3
```

把 `desktop` 换成实际使用的 profile。省略 `@1.0.3` 会安装 registry 上的 `latest`；对外复现环境建议锁定版本。

若此前装过上游 `dsh-approval-gate`，先移除旧包，避免同一审批瀑布上存在多个门控实现：

```sh
dsh plugin --profile desktop remove dsh-approval-gate
```

启用后，预设由插件包自动提供，无需手动编辑 profile 的 `cordis.patch.yml`。已存在的会话若权限仍是 `workspace-write`，需要切换到自动审批预设：

```text
/permission auto-approve
```

### 从 GitHub 安装（备选）

```sh
dsh plugin --profile desktop add github:Lartorias/dsh-approval-gate-fork#v1.0.3
```

`#v1.0.3` 用于锁定已验证版本；`main` 分支跟随开发，不建议直接作为稳定版本的安装来源。

### 升级

```sh
dsh plugin --profile desktop add dsh-approval-auto@<版本>
```

或继续使用 GitHub 固定标签：

```sh
dsh plugin --profile desktop add github:Lartorias/dsh-approval-gate-fork#<新标签>
```

升级后如提示需要重新加载，按提示操作或重启 DSH。旧会话若未采用新预设，可能需要再次执行 `/permission auto-approve`。完整版本变化见 [CHANGELOG.md](CHANGELOG.md)。

### 本地开发安装

克隆仓库后可以直接安装克隆目录：

```sh
dsh plugin --profile desktop add "<克隆仓库的绝对路径>"
```

本地目录以 `link:` 方式记录在 profile 中，适合开发调试，路径不可移动或删除。对外分发与可复现安装请使用 npm 精确版本或 GitHub 固定标签。

## 权限预设与审批行为

| 权限预设 | 沙箱 | 审批策略 | 插件行为 |
| --- | --- | --- | --- |
| `auto-approve`（自动审批（Flash）） | `workspace-write` | `ask` | Flash / 规则 / 学习自动审批；需要人工时提供三选项；记录全部自动与人工结果 |
| `read-only`（只读） | `read-only` | `ask` | 原生人工审批；插件只旁路记录审批结果 |
| `workspace-write`（工作区写入） | `workspace-write` | `ask` | 原生人工审批；插件只旁路记录审批结果 |
| `danger-full-access`（完全访问） | `danger-full-access` | `never` | 不产生审批请求，因此无审批记录 |

> 实际可选预设名称与行为以你当前 profile 的 DSH 配置为准。

## 安全边界

- Flash 判定只看工具名、目标沙箱模式和 Agent 自己写的操作理由（justification），看不到真实命令参数或 diff，也不携带对话历史。
- 硬风险类别依赖模型对理由的分类能力，关键词黑名单和手写白名单规则由你维护；这些机制不构成对恶意命令或提示注入的确定性隔离。
- 判定超时、异常、输出无法解析或截断时，会按失败重试一次后转人工，不会因判定失败而自动放行。但模型仍可能把危险操作误判为安全，请谨慎维护规则与模型选择。
- 「本轮对话全部批准」会跳过本轮后续所有越界审批（包括危险词与硬风险类别判断），请只在信任当前任务时使用；本轮结束、重载或重启后失效。
- 插件只能记录进入 DSH 审批流程的请求；使用 `approval: never` 的预设（如 `danger-full-access`）时，相关操作不会出现在审批记录中。

## 测试

```sh
npm test
```

测试使用临时 `DSH_HOME` 与模拟 Cordis 上下文，不访问真实模型、不改动本机审批数据。共八组：原有 6 项回归、配置损坏与备份恢复（4 种场景）、加固测试（严格解析反例、推理与截断、Windows 中文路径、规则护栏、哈希学习、恢复幂等与并发、事件分页）、本轮全批准测试、干净退出测试（bundle 层预设、运行时不写 profile、旧版清理与备份）、模型选择测试、推理档位测试、全部审批记录测试（`std:timer` 兼容注入、非自动审批预设下的人工审批记录与事件 API 可见性）。

## 版本记录与许可证

- 当前版本：**1.0.3**。完整历史见 [CHANGELOG.md](CHANGELOG.md)。
- 许可证：MIT；原项目版权归 `moon09300731` 所有，详见 [LICENSE](LICENSE)。
