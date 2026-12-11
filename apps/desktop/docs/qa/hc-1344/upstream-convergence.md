# hc-1344 — Hermes v1.0.0 同步（Desktop 保持 APEX 基线）

## 结论

- 上游 v1.0.0（`2e0157dd93`，合并基点 v0.23.6 `a6d60eda2a`）合进 fork main（`ded15f7da3`）。1,566 个冲突文件里 1,524 个在 `apps/desktop`，整目录留在 APEX 基线（硬规则 #11、hc-911）；其余 42 个逐个处理（见合并提交说明）。
- 合并之后的提交：接缝跟着上游搬家重新接上、上游默认插件只装 APEX 白名单里的（目前一个都没有）、飞书 / QQ 按 v1 目录钉住的提交重新带入、Desktop 的三个默认值、v1 新文案的 APEX 说法、CI 闸门适配。每个修复都做了反向验证（见文末）。
- 不在本 PR：不发 Desktop、不重建云端镜像、不碰生产。打包产物的首启验收（PD F③）要先有候选包，并经监督同意首启时的匿名 GET，见「没覆盖的」。

## 接缝（上游搬家后重新接上）

| 接缝 | v1 的变化 | 处理 |
|---|---|---|
| ChatCut MCP（hc-1122） | MCP 引擎拆进 `tools/mcp/*` | 接缝改指新模块；接缝守卫改为读循环里的目标，旧目标会变红 |
| hc-903 写配置围栏 | 新增 MCP 工具过滤、启用开关、webapp `_save_config` 三个写入口 | 都先进 `config_mutation_commit()`；`config_write_scope` 改用它 |
| MCP OAuth 回环不走系统代理 | OAuth 搬进 `tools/mcp/auth/{flows,coordinator}.py` | 两处都带 `trust_env=False`；新守卫 `test_mcp_oauth_loopback_no_proxy.py` |
| 网关存活策略 | 上游挪到 `apps/shared/src/gateway-liveness-policy.ts` 并新增探测函数 | 合并时被 fork 的 Desktop 副本盖掉，恢复上游文件；Desktop 副本留在原处 |
| 卡住探测 | 共享 JSON-RPC 通道在一个心跳周期无响应时探测 `gateway.ping`，客户端报有进行中的工作才再探一次 | Desktop 的主窗口网关、副网关都报 `workingSessionCount`；后台助手由 `liveScopes` 提供 |
| Desktop eslint | v1 改用 oxlint，根 `package.json` 去掉 eslint 系列 | `eslint.config.shared.mjs` 搬进 `apps/desktop`，Desktop 自己声明 `@eslint/js` 9.39.5、`typescript-eslint` 8.71.1 |
| 子代理删除判断（hc-1223） | 命令守卫改走 `_command_guards(cwd)` | 起始目录和运行用同一个会话目录键（`session_cwd_key`）；新增两条子代理测试 |
| Kimi 密钥的端点 | v1 删了 `_resolve_kimi_base_url`，改由内置 provider 档案决定 | Desktop 设置里保存 `KIMI_API_KEY` 走的 `prepare_env_credential_pool_entries` 改用 `resolve_provider_base_url(..., bundled_only=True)`（和 v1 自己的 `_seed_from_env` 一样）。改前保存会 `NameError` |

## 上游默认插件（PD F④）

- v1 在新环境、升级和网关启动时，会从线上插件目录自动安装标了 default 的插件（`git clone`）。`apex_overlay/default_plugin_allowlist.py` 的 `ALLOWED` 为空，`hermes_cli/default_plugins._filter_defaults` 只留白名单里的。网关启动（`catalog_platforms`）和 `ensure` 都经过这个过滤。
- 实测（本机，引擎用本分支，`HERMES_HOME` 是空目录，出网全部指向黑洞代理，只放行线上插件目录 `hermes-agent.nousresearch.com` 和它跳转的 `nousresearch.github.io`）：
  - `python -m hermes_cli.default_plugins ensure --json` 返回 `nothing-pending`，`installed` 为空，没有建 `plugins/`。
  - 同一份线上目录，按上游的过滤（白名单不起作用）会装 `google`、`hermes-mobile-app-connector`。
- 6 条测试钉住过滤；反向：去掉钩子 → 6 条里 5 条红；把移动端连接器加进白名单 → 5 条红。
- 这是引擎层的证据。打包后的 `~/.apexnodes/plugins/` 要等打包首启验收（见「没覆盖的」）。

## 自带的飞书 / QQ

- v1 目录把飞书、QQ Bot 钉到 hermes-official-plugins `e4bebe24`。两个副本按逐文件三方合并（旧钉为基、新钉为 theirs、我们的副本为 ours）重新带入：两个钉之间上游只改了 5 个测试文件，插件代码没动。
- 4 个审批测试保留 fork 的版本：上游写法 `from tools import approval` 在 v1 的搬家转发壳下报「tools.approval has moved」。
- 本地：飞书 + QQ + 自带插件测试 410 过、7 跳、1 败。那 1 条（`test_qqbot_plugin_packaging.py::test_update_command_is_allowed_from_qq`）只在飞书和 QQ 两个目录一起跑时失败，不重新带入也一样，单独跑通过，属于既有的测试顺序问题。

## Desktop 默认值（APEX 基线 `apex-managed.ts`）

| 项 | v1 行为 | APEX |
|---|---|---|
| 子代理步数 `delegation.max_iterations` | 配置迁移第 57 步清掉「旧默认值」 | Desktop 自己写的 250 保留：第 57 步加 `extra_guard`，带 APEX Desktop 标记的配置不清（`apex_overlay/desktop_child_budget.py`）。是否改成别的值待 Kael 决定 |
| 澄清问题等待 `agent.clarify_timeout` | v0.23.6 起 90 秒 | 600 秒（产品默认 + 新环境种子）。用户直接打字回复仍会立刻取消问题 |
| 预览面板提示 `desktop_preview` | v1 新文案 | APEX 壳有这个工具，取 v1 的文案；身份基准 9 个文件重新生成，逐行对过 |
| 用户设备 `client.capabilities {device}` | Desktop 可把本机声明给远端引擎 | 不声明（共享客户端默认值）；新守卫 `client-user-device.test.ts` |
| 定时任务结果回到对话（A5） | GUI 策略下 `deliver` 缺省为 `inbox` | 照旧回到发起的对话；新增 3 条守卫 |
| `/mcp` 斜杠命令 | v1 唯一新增命令，只在终端 | 重新导出 `desktop-slash-registry.json`，只多 `"/mcp": "terminal"` 一行；APEX 的 `desktop=` 覆盖全部不变 |

开发者模式的 MCP 目录在 v1 变空，按评估接受，不补。

## APEX 文案

- `gateway.errors.workspace_recreated`（v1 新增：对话的 worktree 不见了，新建一个）补 APEX 的中英文说法；改前文案普查测试红。
- 不开机登录自启、不升级 Electron（CVE 记在 PR「后续」）。

## CI 闸门

- ruff：v1 新开的规则在 fork 独有文件里有 16 处，逐个修；自带的飞书 / QQ / 微信副本里的 S324、F402 和钉住的官方提交逐行一致，`ruff.toml` 只对这三个目录豁免这两条。
- 同步基线 `.github/apex-upstream-baseline.json` 记 v1.0.0（`health_allow` 为空）。
- code health（`--base ded15f7da3 --upstream-base 2e0157dd93`）：0 阻断、5 条提示。唯一一次阻断是 `apex-managed.ts` 因澄清默认值涨到 2001 行，注释缩短后 1999 行。
- ty：v1 把 ty 新错误闸改成阻断（fork main 只有提示）。同步 PR 上上游带进来的类型错误相对 fork main 都是「新」的：相对 fork main 117 条，相对 v1 493 条（fork 自己的老代码），两边都新的只有 1 条，就是上面的 Kimi `NameError`。照 hc-911 对 code health 的规则，同步 PR 上 ty 错误只有相对两边都新才阻断（`lint_diff.py --upstream-blocking-ty`、`lint_baseline.py --upstream-base`、`lint.yml` 从同一个 `steps.upstream.outputs.commit` 取值；普通 PR 为空，闸门照旧）。实跑 `lint_baseline.py ty-gate --base ded15f7da3 --upstream-base 2e0157dd93`：0 条新的阻断错误。
- 跳过表（`tests/_fixtures/apex_desktop_baseline.py`）：e2e 更新用例编号 `jobs4` → `jobs5`；删掉 v1 已删的 `test_mcp_enabled_reader.py`；v1 把线性扫描测试改成看增长率，删掉对应跳过；rich-payload（仍是 1 秒墙钟）和重扫窗口（5 秒等待没变）的跳过保留。
- 变更分流：v1 让 `pm/` 的改动也跑 Windows ARM64，fork 的 `pm/lock.json` 用例跟着改。
- 读 v1 契约的测试：`tests/tui_gateway/contracts/` 66 过，生成的契约是新的，保留 fork 的 `prompt.turn.status`。
- CJK 技能索引截断：27 过。

- CI 用时预算：v1 新增的 `scripts/ci/ci_budgets.json` 要求 `ci.yaml` 每个 job 都有预算、每条预算都对得上 job。fork 的 Python 分片（`Run tests slice N/10`、`Generate slices`、`save-durations`）和 macOS 两片换掉 v1 的两条，按 fork main 近 10 次绿的 run 取最大值 × 1.25；重放上游用时的两条测试改用 fork 的 job 名。CI 里这一步仍只提示。
- `ci.yaml`：v1 删了旧的 e2e-desktop job，它的注释讲了延后的 Desktop E2E 为什么必须写成裸 `if: false`；`e2e-desktop-core` 现在自己带上这条原因。

## v1 测试与 APEX 的约定

- 安装模板：v1 新增两条测试，要求 `cli-config.yaml.example` 除了模型不改任何默认值，并把模板当成 Hermes 写的。APEX 的模板从 v1 以前就带着几项产品值（审批 manual、hc-1275 停用的工具集、不显示中途解说、走 APEX 中转的 MoA 预设、hc-392 的 provider 黑名单）。`tests/_fixtures/apex_template_settings.py` 按确切路径列出它们（每项写了理由），两条测试只放过这几项，并要求每项都还在模板里。
- IM 启动值（hc-1171 接缝测试）：v1 的测试框架每条测试后清掉「启动时的环境」记录，同文件跑时没人再记，`reload_env` 就把飞书凭据当成 `.env` 管的删掉了。产品路径不变（每个入口第一次读 dotenv 先记启动值，Desktop 启的网关带着 IM 凭据），测试改为自己记一次并先断言记上了。
- 提示词基准（hc-1131）：存的干净 main 提示词换上 v1 的 `desktop_preview` 那段（本 PR 已接受的文案），三条、每条一行。
- web 的 `window-timers` 探针（hc-1336）：v1 把 `web/vitest.config.ts` 改成异步函数，探针配置展开它什么也拿不到，探针跑时没装上计时器兜底文件。改为先求值再展开。全仓只有这一个配置引用别的配置。

## 评估会话没核的几条

交接材料在共享笔记目录 `upstream-v1-handover-20261210/`。

- v1 新增的 15 条 REST 路由：7 条只读；写的 8 条里只有 MCP 工具过滤写 `config.yaml`（已进围栏），其余写 MCP 令牌库、Nous Cloud 自己的文件、更新闸，或像改名那样两端都过敏感文件检查，导出下载走已有的 `export_profile`。
- fork 对 `tools/mcp/oauth_device.py`、`oauth_manager.py` 的改动只有 OAuth 回环不走代理，已搬到 `tools/mcp/auth/`，v1 那里一共两个 httpx 客户端都带上了。
- 两边都改过的 168 个非 Desktop 文件：fork 新增的每一行都去本分支找，找不到的 57 行逐条有去处（删掉的工作流注释、本 PR 有意换的写法、上游升的锁版本），丢了道理的只有上面那段 `if: false` 注释。
- 配置迁移和 Electron 对账的先后：Electron 的守卫在每条启动路径上、网关启动前给每个助手目录写预算标记，第 57 步跳过带标记的配置，250 不会空一段。
- `cron_desktop_delivery` 用到的 21 个私有名字都能解析，7 个函数体变了但签名不变；v1 新加的调用方 `cron/delivery_outcome.py` 经 `cron.scheduler` 调 `_deliver_result`，走的是打过补丁的那个。

## 本机全量 Python

`scripts/run_tests.sh -j 12`：9,269 个文件，104,739 过、153 败、8 错误。把失败的 161 个用例分别在 fork main 和本分支上按文件重跑：142 个两边都败（本机环境，fork main 的 CI 是绿的）；只在本分支败的 16 个里，4 组和 CI 的失败一致，已修（见上）；其余（MCP mTLS、tui 历史守卫、凭据池回退、state 替身）CI 上通过，属本机环境。`tests/ci` 本机另有 17 条因 macOS 自带 bash 3.2 没有 `mapfile` 失败，CI 用 bash 5。

## tests-js（根目录的 JS 测试）

| 测试 | 原因 | 处理 |
|---|---|---|
| `override-pins.test.mjs` | v1 为 GHSA-hrxw-jjj6-2g2j 把 dompurify 提到 3.5.0，fork 的 Desktop `package.json` 还写 3.4.17（安装的已经是 3.5.0） | Desktop 的写法改成 3.5.0；锁文件不变 |
| `oxlint-check.test.mjs`（v1 新文件）里的 Desktop 插件用例 | 读上游的 `apps/desktop/oxlint-plugins/desktop-rules.mjs`，APEX 基线用 eslint，没有这个文件 | 只这一组按文件存在与否 `describe.skipIf`；同文件另 9 条照跑。放进 v1 的插件文件后 10 条全过 |

其余 6 条本机失败是本机环境，和 hc-1318 记的同一批：`electron-runtime`、`product-builders` 两条（`/private/var` 路径）、`generate-icons`、`windows-bundled-helpers`（本机没有 `python` 命令；放上 `python` 后这两条通过）、`update-ui`（暂存的启动器用到没装依赖的系统 Python）。

图标新鲜度检查：生成器、母版和 `apps/desktop` 以外的已提交图标与 v1、fork main 逐字节相同，`apps/desktop` 仍按 hc-911 豁免（没有 `product-identity.cjs`）。本机重新生成会有差异，是 macOS 上 PNG 编码不同，以 CI 为准。

## 锁文件

- `pnpm-lock.yaml`：上游的整份 + fork 的 `apps/desktop` importer，重锁并去重；`apps/desktop` 的解析和 fork main 一样，只有 dompurify 3.5.0（来自 override）。其余工作区与上游只差 `@noble/hashes` 的 peer 后缀（来自 APEX Desktop）。Desktop 的 eslint 两个包 peer 在 Desktop 自己的 eslint 9.39.5 上。frozen install、`dedupe --check` 通过。
- `nix/pnpm-deps-hash`：合并取了上游的值，改成 CI 按本分支的锁算出的值（本机没有 nix）。

## 本机检查

- Desktop：typecheck 通过；lint 0 错误（483 条提示，本 PR 改的文件里没有）；vitest ui 1184 个文件 13609 过、electron 324 个文件 5122 过（含身份层 `identity-layer.test.tsx`）。
- apex 仓读 fork 的 6 个测试（`FORK_PLUGINS_DIR` 指向本分支的 `plugins/`，apex 取 `origin/main`）：173 过、6 跳。跳过的是企微、钉钉退役（hc-1300）和 hc-1018 的 fork 接缝本来就没合，和 fork main 一样。
- 引擎接缝：hc-941 截止时间与 hc-903 相关测试 219 过；接缝守卫、身份 / 文案 / 交接出口 78 过；上游同步基线 16 过；lint 闸门测试 42 过。

## 反向验证

| 撤掉 / 注入 | 变红 |
|---|---|
| ChatCut 接缝改回旧目标 | 新接缝守卫 2 条、`test_apply_wraps_the_functions_the_mcp_engine_calls`、`test_the_real_engine_connects_only_while_the_account_is_open` |
| `config_write_scope` 改回 `model_mutation_commit` / MCP 写入去掉日志 / webapp 写入去掉日志 | 锁顺序测试 / `background_v1 [enabled] [tools]` / `background_v1 [webapp]` |
| OAuth 两处去掉 `trust_env=False` | 两条回环测试 |
| 网关不报进行中工作数 / 副网关不报 / 不接 `liveScopes` | 「正在运行」用例 / 两条工作数用例 / 后台助手用例 |
| 子代理起始目录改回会话键 / 预备守卫改回 fork 的键 | 两条子代理测试 |
| 去掉默认插件过滤钩子 / 白名单加入移动端连接器 | 6 条里 5 条 / 5 条 |
| 第 57 步去掉 `extra_guard` | 升级安装用例 |
| 去掉澄清时长的种子行 / 去掉产品默认项 | 3 条 Python + TS 同步测试 / 2 条 reconcile |
| 去掉 `workspace_recreated` 的 APEX 说法 | 文案普查 |
| `client.ts` 覆写 `userDevice()` | `client-user-device.test.ts` |
| 缺省 `deliver` 不再改成 `origin` / 接缝让给 inbox | A5 第二、第三条 |
| 去掉 Kimi 修复 | `test_tagged_kimi_env_uses_real_prefix_and_explicit_url_precedence` 3 条 |
| ty 同步豁免关掉 / CI 不传上游清单 / 工作流去掉参数 | 2 条 / 2 条 / 1 条（`test_ty_gate_upstream_sync.py`） |
| Desktop 的 dompurify 写回 3.4.17 | `override-pins.test.mjs` |
| 预算文件换回 v1 的 / fork 条目加在 v1 的旁边 | `test_every_ci_workflow_job_is_budgeted_or_explicitly_exempt` |
| 模板多设一项（`agent.max_turns: 500`）/ 模板去掉 `show_commentary` | 两条模板测试 / 种子测试 |
| `reload_env` 不再放过启动值 | `test_reload_env_cannot_take_them_away` |
| web 探针配置改回直接展开 | `window-timers.test.ts` 的 teardown 用例（与 CI 一致） |

## 没覆盖的

- 打包产物首启（PD F③）：macOS 引擎包要 Developer ID 签名和公证，只能在 CI 上打（`desktop-macos.yml` 诊断构建，先把 `bundled-runtime.json` 钉到本分支的提交，不发布）；首启会向 apex-nodes.com 发匿名的 client-config GET，按本票规则要先经监督同意。两样都等批准，本 PR 没做。
- 云端：镜像没重建。
- 真实 IM：飞书 / QQ 的真机收发没测。
