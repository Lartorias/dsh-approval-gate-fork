**简体中文** | [English](CHANGELOG.en.md)

# 版本记录

[返回 README](README.md)

> 版本记录按发布时间从新到旧排列（最新在上）。

## 未发布（main）

- 增加 DSH 版本支持声明：README 新增「支持的 DSH 版本」，`package.json` 新增 `engines.dsh: ^0.4.0-alpha.2`，并在回归测试中校验。

## 1.0.3：适配 DSH 0.4.0-alpha.2 并记录其它权限预设下的审批

- **兼容 DSH 0.4.0-alpha.2**：Host 与 Client 的 `inject` 都从已移除的 `timer` 键迁移到 `std:timer`。修复前宿主插件因依赖不满足停留在 `pending`，客户端插件也不激活，所以「审批记录」页签、自动放行提示条和「自动审批」设置页全部消失。
- **手工审批记录不再只覆盖 `auto-approve`（Flash）预设**：当会话使用其它权限预设（如只读、工作区写入）时，本插件只旁路观察原生审批瀑布的最终结果并写入审批记录（等待 → 人工通过 / 人工拒绝 / 未放行）；不会调用判定模型、不会改变审批结果、不会启用「本轮对话全部批准」，也不计入学习次数。
- 非自动审批事件新增 `preset`（当前权限预设名）与 `path: "preset:<name>"` 字段，仍按会话过滤，原有 `events.jsonl` 历史事件保持兼容。审批页标题改为「审批记录」。
- 若审批请求只有本地化的 `displayReason` 而没有 `reason`，记录和判定用到的文案会回退到 `displayReason`（优先中文）。
- 修复 dispose 清理误删：当 profile 的 `permission` 条目里 `defaultPreset` 指向 `auto-approve` 时，不再移除该条目里的 `auto-approve` 预设（否则 DSH 会报 `unknown preset "auto-approve"`，`permissionPresets` 服务加载失败，插件重新加载后停在 `pending`）。这类条目视为有效配置保留不动。
- 注意：`danger-full-access` 这类 `approval: never` 的预设下不会产生审批请求，因此也不会产生审批记录；这是正常现象。

## 1.0.2：判定模型增加推理档位

- 设置页「判定模型」旁新增「推理档位」下拉框：默认是 **跟随模型默认档位**（若模型目录公布了 `defaultEffort` 会一并显示），其余选项来自当前所选模型在模型目录中公布的 `reasoning.efforts`（如 `off / low / medium / high / max`）；切换模型时下拉会自动重置为跟随模型默认。
- 模型与档位通过 `judgeSelection` 一次整体校验并原子写入 `allowlist.json`：`judgeModel` 与 `judgeReasoningEffort`（`null` 表示跟随模型默认）。对此前已保存的显式档位，若改用不支持该档位的模型（通过旧 `judgeModel` 接口或历史配置），服务端会自动重置为 `null` 并在响应中标记 `reasoningEffortReset`。
- 判定请求会显式传入 `reasoningEffort`；未选择档位时省略该字段，由 DSH 使用所选模型的 `defaultEffort`（或适配器的默认行为）；选择显式非 `off` 思考档位时不再固定 `maxTokens: 256`，由 DSH/适配器默认输出上限同时容纳思考与结论；`off` 或未选择档位仍保留 256 的判定输出上限。若模型仍因长度截断返回 `finish=length`，继续按失败重试一次并转人工。
- `GET /api/auto-approve/models` 的每个模型现在带上 `reasoning: { efforts, defaultEffort }`（仅模型公布了档位元数据时存在）；没有公布档位的模型只提供「跟随模型默认档位」。

## 1.0.1：插件更名为 dsh-approval-auto

- 包名、Host 名称、Client 模块 ID、bundle 行 id/name、客户端 slot id、样式标记与日志前缀统一改为 **`dsh-approval-auto`**；版本号从 `0.5.0-fork.6` 改为 **`1.0.1`**。
- GitHub 仓库地址仍为 `Lartorias/dsh-approval-gate-fork`（本次仅改包名与版本号），发布标签改为 `v1.0.1`。
- 用户数据目录保持 `~/.dsh/auto-approve/` 不变，旧的白名单、学习状态、审计与审批事件继续可用；`auto-approve` 权限预设名不变。
- 桌面 profile 中旧的 `dsh-approval-gate-fork` link 依赖与 bundle 选择需迁移为 `dsh-approval-auto`（已在本机完成；其他机器请先移除旧包名再安装新包）。

## 0.5.0-fork.6：模型目录改用宿主 modelController.catalog

- 模型目录优先读取宿主 `modelController.catalog()`（与 DSH 自身模型选择器同一份目录投影，自动过滤空分组并带失败项），不可用时回退到 `llm.listProviders()` + `llm.listModels()`；设置页增加「刷新模型目录」按钮并显示目录读取失败原因。本地 `link:` 源码更新后，宿主代码需一次插件重新加载/重组或重启 DSH 才会生效；客户端下拉框随之重新读取。

## 0.5.0-fork.5 新增：判定模型可选

- 设置页新增「判定模型」下拉框：默认选项 **跟随全局默认模型**（显示当前全局默认的 `provider / model`），其余选项按已注册提供方分组列出 `ctx.llm.listProviders()` + `ctx.llm.listModels(provider)` 当前公布的模型。
- 选择并保存后写入 `~/.dsh/auto-approve/allowlist.json` 的 `judgeModel: { provider, model }`；设为跟随全局默认时写回 `null`。修改热更新，仅影响之后的自动审批判定（Flash 风险判定与同类验证），**不会修改你的对话默认模型，也不影响已有会话当前使用的模型**。
- 保存时校验所选模型确实存在于当前模型目录中；未知提供方、目录外模型、加载失败的提供方模型会被拒绝，不会写入配置。部分提供方目录读取失败不影响其他提供方；模型目录接口为 `GET /api/auto-approve/models`。
- 如果所选模型随后不可用或调用失败，判定仍按原有 fail-safe 重试一次后转人工，不会因此自动放行。清空选择或选「跟随全局默认模型」即可恢复原行为。

## 0.5.0-fork.4：干净退出（禁用/卸载恢复原样）

- **预设改为由插件包提供**：`auto-approve` 权限预设写在包自带的 `cordis.patch.yml`（bundle 层）中，启动组合时覆盖 `permission` 行加入该预设；插件包禁用或卸载后，这一层随插件一起移除，权限选择器回到原生的 `read-only / workspace-write / danger-full-access`，不需要手工改回 profile。
- **运行时不再改写 profile 配置**：已移除设置页的“一键写入 profile”逻辑与 `POST /api/auto-approve/setup` 的写文件行为（现在只读检查当前进程的权限目录）；安装、使用、禁用、卸载都不需要编辑你的 `cordis.patch.yml`。
- **运行态清理**：插件卸载/禁用时，Cordis 生命周期会注销审批瀑布监听、HTTP 路由与 `session/event` 监听；客户端 `conversation.composer` / `conversation.input.dock` / `conversation.view` / `settings.section` 注册与样式标签随插件作用域销毁；“本轮对话全部批准”授权与待人工计数仅存内存，随进程/插件销毁立即失效。
- **旧版残留自动清理（<=0.5.0-fork.3）**：若 profile 的 `cordis.patch.yml` 中仍有旧版插件写入的 `auto-approve` 预设块（模板完全一致时），插件禁用/卸载的清理会将其移除，并把清理前原文备份到 `~/.dsh/auto-approve/profile-cordis.patch.before-cleanup.yml`；若你手改过预设内容或整条 `permission` 条目不是旧版插件追加的，则只移除未改动的 `auto-approve` 子块、保留你的自定义条目。已迁移到新版本的 profile 无需清理。
- **会话兼容**：`auto-approve` 与原生 `workspace-write` 预设使用相同旋钮（`sandbox: workspace-write` + `approval: ask`）。禁用后仍在记录为该预设的会话会按匹配到的 `workspace-write` 生效，审批交回原生人工确认，不会留下失效的权限状态。
- **数据保留**：`~/.dsh/auto-approve/` 下的白名单、学习状态、审计与审批记录不随卸载删除，便于审计或重新启用后继续使用；它们不会在插件禁用时被加载。确认不再需要时可手动删除该目录。
- **生效时机**：有 HMR 时禁用/卸载会重新组合并卸载插件；没有 HMR 或被禁用的组合包仍驻留时，需重启 DSH。重启后启动组合中不再出现 `auto-approve` 与该插件的 UI/审批逻辑。

## 0.5.0-fork.3 新增：本轮对话全部批准

- **三个选项**：插件在 `conversation.composer` 链中以 priority 0.5 接管 `escalate sandbox to ...` 类审批，显示「拒绝」「本轮对话全部批准」「允许一次」；第三个选项仅在本插件确实正在等待人工审批（`auto-approve` 预设）时出现，不会给其他预置的审批提供该选项。
- **生效方式**：点击第三个选项时，插件先通过 `POST /api/auto-approve/turn-grant` 登记本轮临时授权（`arming`），再把当前请求以 `allowed-once` 结算；当前请求获批后授权转为 `active`。此后本插件审批瀑布在关键词黑名单/Flash/硬风险类别判断之前直接返回 `allowed-once`，**本轮后续所有越界请求（包括本应命中危险词或硬风险类别的请求）都不再调用模型、不再弹窗**。
- **范围与失效**：仅当前这一轮任务有效。监听 DSH `session/event` 的 `turn/end` 后立即清除授权；下一轮助手回复、你发送下一条消息、插件重载或重启 DSH 后都回到逐次审批。授权只保存在宿主内存中，不写入磁盘、不写入浏览器存储。
- **提前关闭**：输入框上方在授权生效期间持续显示状态条「本轮对话：后续审批全部自动放行中（本轮结束自动失效）」，右侧「恢复逐次审批」按钮调用 `POST /api/auto-approve/turn-grant`（`action: "revoke"`）立即失效。
- **记录与标注**：
  - 当前这次审批的 `events.jsonl` 记录为 `kind: "manual-approved"`，并带 `turnGrant: true`、`grantAction: "approve-turn"`；审批历史与提示条标注「已选择本轮对话全部批准」。
  - 本轮后续自动放行的记录为 `kind: "auto"`、`verdict: "turn-grant"`、`turnGrant: true`，历史视图显示「自动放行 · 本轮全批准」。
  - `audit.log` 依次记录 `GRANT 用户选择…`、`GRANT 已启用…`、每条 `ALLOW ... (turn-grant)`，以及 `GRANT 失效（本轮结束 / 用户手动恢复逐次审批 / 未启用…）`。
- **边界情况**：若点击第三个选项后当前审批结果是 `rejected`、`cancelled` 或通道异常，授权不会被激活；`setup/rule` 写接口仍受同源校验，`turn-grant` 的启用需要当前会话确有本插件等待中的人工审批（否则返回 `409`）。不存在的授权不会从历史恢复。

## 0.5.0-fork.2 加固

- **判定严格解析**：只读取最终答案文本（忽略 `reasoning-delta`），整段必须严格为 `SAFE`、`RISKY:<类别>`、`SAME` 或 `DIFFERENT`。`UNSAFE`、`NOT SAFE`、`NOT SAME`、无法确定等表述不再被当成放行；`finish=length`（截断）视为失败，重试一次后仍失败即转人工。
- **配置与学习数据可靠性**：JSON 先写临时文件再原子 rename，覆盖前保存 `.bak`。主文件损坏时优先从 `.bak` 恢复；无可用备份时保留原文件与 `.corrupt-<时间>` 副本并进入只读保护，绝不用默认值覆盖。保存失败会回滚内存修改并在设置页显示存储状态。
- **学习规则改为精确哈希**：人工确认后的自动沉淀规则使用 `exactHash`（规范化整段理由的 SHA-256）精确匹配，不再把理由里的项目名/文件名当子串放行。旧的自动沉淀 `contains` 子串规则会被忽略；用户手写的 `contains` 规则不受影响。
- **Windows 与中文路径**：文件识别支持盘符与反斜杠、中文文件名、引号包裹的带空格路径、dotfile 以及更多源码/脚本扩展名；diff 路径匹配兼容 Windows 分隔符。快照仍只覆盖能从理由中识别出的文本文件（单文件 ≤256KB、每事件最多 5 个）。
- **审批流程**：人工等待新增 `manual-closed` 终态（覆盖取消、不可用、下游异常），提示条不再永久停在等待；下游 `next()` 最多调用一次；请求中止后不再自动放行。
- **恢复请求幂等**：`/api/auto-approve/revert` 只接受当前会话的自动放行事件，发送前同步占位并有持久化记录，重复/并发请求返回 `409` 不再重复投递。写接口增加同源校验，并拒绝来自其他站点的浏览器请求。
- **白名单护栏**：未限定风险类别、理由子串或精确哈希的宽规则（如只填 `mode=danger-full-access`）必须带 `confirmBroad: true` 二次确认；设置页删除预置白名单前也会确认。
- **轮询与缓存**：事件查询使用内存索引缓存（文件变化才重读），支持 `limit`（默认 500、上限 2000）与 `truncated/total` 元数据；快照会话过滤使用索引缓存；`readBody` 按字节限流并一次性 UTF-8 解码；审计日志中的换行会被转义。
- **命名清理**：Client 样式标记、slot id、日志前缀统一为 `dsh-approval-auto`。
