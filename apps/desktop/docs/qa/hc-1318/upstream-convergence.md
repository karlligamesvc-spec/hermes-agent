# hc-1318 — Hermes v0.23.6 同步、飞书 / 微信 / QQ 改为 fork 自带

## 结论

- 上游 v0.23.6（`a6d60eda2a`）合进 hc-1317 分支（fork main + v0.23.5）。`apps/desktop` 继续留在 APEX 基线（硬规则 #11）。
- v0.23.6 把飞书、微信、QQ、企微、钉钉移出核心，改成 agent / gateway 启动时从 `NousResearch/hermes-official-plugins` `git clone`。fork 按方案 A 自带飞书、微信、QQ：`plugins/platforms/{feishu,weixin,qqbot}` 是官方插件在目录钉住的提交（`apex_overlay/bundled_im_plugins.VENDORED`），运行时不从 GitHub 下载任何东西。企微、钉钉保持退役（hc-1300）。
- v0.23.6 把大批模块从 `tools/` 搬进新包（`approval/`、`bots/`、`browser/`、`speech/`、`terminal_backends/`），旧名字只剩生成的转发壳；`model_tools.py` 拆成 `tools/schemas.py` 和 `tools/calls.py`。fork 代码、接缝、APEX 插件、Desktop 注释和测试都改用新名字。
- 本地验证：失败过的 50 个测试文件在 fork 树和纯 v0.23.6 树上各重跑一遍，按测试 id 对比，fork 独有的失败清零（见下文）；改过的 Desktop 测试 4 个文件 90 条通过。
- 不在本 PR：不发 Desktop、不重建云端镜像；apex 仓的配套改动（镜像能力扫描、CI 稀疏检出、读回脚本）是单独的 apex PR，要先于本 PR 合并。

## 合并冲突处理

| 位置 | 处理 |
|---|---|
| `apps/desktop` | 整目录留在 APEX 基线（fork 侧） |
| fork 原位改过、上游搬了家的五个模块 | fork 改动跟着搬：`tools/approval.py` → `approval/gate.py`，`tools/approval_context.py` → `approval/context.py`，`tools/write_approval.py` → `approval/write_approval.py`，`tools/url_safety.py` → `utils/url_safety.py`，`tools/environments/local.py` → `terminal_backends/local.py`；旧路径用上游生成的转发壳 |
| `model_tools.py` | 云端保留 `browser_exec`（hc-1203）的钩子移到 `tools/schemas.py`，审批保持（hc-1034）移到 `tools/calls.py`；`model_tools.py` 是上游的兼容转发（v0.27.0 删除） |
| IM 适配器 | 合并提交照上游删除，下一个提交按方案 A 恢复飞书 / 微信 / QQ |
| `Dockerfile` | 去掉 dingtalk / wecom 两个 extra；镜像仍选 `--extra feishu`（自带的飞书插件自己不装依赖，新守卫 `test_the_image_installs_the_sdk_the_bundled_feishu_plugin_imports`） |
| 锁文件、nix 哈希、生成的夹具 | 合并时先取上游，后面的提交重新生成（见「锁文件」） |
| `desktop-bundle-smoke.yml`、`stable-release.yml` | v0.23.6 改用 Blacksmith runner 和 `useblacksmith/checkout`；fork 没有 Blacksmith，换回 `ubuntu-24.04(-arm)` 和 `actions/checkout` |

## 自带的飞书 / 微信 / QQ

- 三个插件包加上游仓库的 MIT 声明（`LICENSE`），测试在 `tests/plugins/platforms/<name>`。fork 对副本的改动都标了 `ApexNodes`：自带副本不是要让位的核心孪生（`core_ships_*`）；微信会话过期时报「重试中」直到轮询成功；飞书文档 / 云盘工具在插件发现时注册，和 v0.23.6 之前一样每个进程都有。
- `hermes_cli/left_core_migration/rows.py`：fork 仍自带的平台不算「移出核心」，启动时不 clone、不改写工具集范围、不提示「moved out of core」。
- `apex_overlay/bundled_im_plugins.py`：`feishu_doc`、`feishu_drive` 成了插件工具集后，保持核心时的范围（只在飞书上默认开）。
- 飞书插件的适配器（aiohttp、websockets）改为平台真正启用时才 import（`register.py` 的 `platform_kwargs()`，`lark_client.py` 的转发函数）。原因：插件发现在每个进程都会加载这个包（为了它声明的工具），上游的冷启动测试要求没配飞书的 profile 不 import 任何适配器。
- 边界检查基线（`scripts/boundary_lint_baseline.json`）记下三个插件对核心模块的 25 处 import：这是官方插件自己的 import，装官方插件时也一样；只做加法，上游原有的行全部保留。

## 只为上游默认行为而跑的上游测试

`tests/_fixtures/apex_upstream_defaults.py` 只在测上游默认行为的那几个上游测试文件里，把 fork 的改动临时切回上游行为（上游测试文件逐字节不动）：

| 上游测试 | fork 行为 | 切回 |
|---|---|---|
| `tests/approval/test_approval_detached_fork.py`（v0.23.6 新增：后台分叉不问人、直接拒绝） | fork 把探测脚本和只读脚本直接放行（hc-1034、hc-1223），检查在「问不问人」之前，所以 `import os` 在 fork 里不需要审批 | `_readonly_scripts_ask` |
| `test_left_core_{feishu,qqbot,weixin}.py` | 三个平台仍在 fork 里，不迁移 | `_im_platforms_left_core` |

fork 侧另有守卫钉住：`tests/apex_overlay/test_upstream_defaults_gate.py`（后台分叉里探测和只读脚本照常运行、写文件的被拒、不问任何人；切换开关确实生效）。

`BUNDLED_PLATFORM_SKIPS`：7 个上游测试的前提是「平台已不在代码树里」（6 个 webhook `[weixin|qqbot|feishu]` 用例、1 个飞书工具集用例），只在 `plugins/platforms/<name>/__init__.py` 存在时跳过，fork 不再自带时自动恢复运行。

`tests/_fixtures/apex_desktop_baseline.py`：v0.23.6 新增的 `test_per_arch_msixbundle.py::test_channel_artifacts_assemble_validates_per_arch_bundles_and_rejects_incomplete` 读上游 Desktop 的 `apps/desktop/product-identity.cjs`，APEX 基线没有这个文件，加进 `SKIPS`。同类共 5 处，其余 4 处已有跳过或自带跳过。

## APEX 文案

- v0.23.6 把飞书审批卡片标题和澄清卡片标题挪进插件自己的文案表（`plugins/platforms/feishu/_i18n.py`），APEX 语言包够不着，卡片又显示「Hermes」。`apex_overlay/upstream_copy.py` 现在包住 `PlatformRegistry.create_adapter`，把 APEX 的说法写进插件包的文案表（只 zh / en，只在 APEX 界面）。
- `/platform` 在 v0.23.6 退役；APEX 暂停提示改指 `/platforms`，新守卫确认 APEX 文案点名的每个命令都还能运行。
- hc1116 身份基准重新生成，每行差异都对过来源。

## Desktop 命令面变化（用户可见）

`desktop-slash-registry.json` 是引擎命令表的导出，重新生成（= 上游 v0.23.6 导出 + fork 原有的 4 条处理）。v0.23.6 给命令加了 `desktop=` 标记：

- APEX Desktop 上不再提示 `/tools`、`/prompt`（`/compose`）、`/discard`（只在终端）和 `/start`、`/topic`（只在 IM）。这些命令以前会发给 `slash.exec` 再被拒绝，现在输入时显示本地的「只能在……使用」。和 hc-1203 隐藏 `/history`、`/config` 是同一条规则。
- 退役的命令名（`/sessions`、`/topup`、`/heartbeat` 等）离开导出；Desktop 自己的别名（`/sessions`、`/switch` → 会话选择，`/commands` → 帮助）照常本地处理。
- 要恢复：在 `hermes_cli/commands.py` 放回 v0.23.5 的标记再导出，hc-1203 就是这么做的。

## 锁文件

- `uv.lock`：相对 hc-1317 的包增删与上游 v0.23.5 → v0.23.6 逐包一致（dingtalk、google-meet extra 带的 17 个包去掉，pywinpty 3.1.0 → 3.1.2）；`uv lock --check` 通过。
- `pnpm-lock.yaml`：合并取的是上游的整份（Electron 44、pele，缺 fork 的 `extract-zip>yauzl` override），frozen install 报 `ERR_PNPM_LOCKFILE_CONFIG_MISMATCH`。从 hc-1317 的锁重新生成：`apps/desktop` 的解析不变，其余工作区与上游只差 `@noble/hashes` 的 peer 后缀（2.2.0 对 2.4.0，来自 APEX Desktop）。frozen install 通过。
- `nix/pnpm-deps-hash`：合并取了上游的值，和重锁后的 `pnpm-lock.yaml` 对不上（PR 第一轮 CI 的 `pnpm deps hash` 红）。改成 CI 按本分支的锁算出的值（本机没有 nix）。

## 全量 pytest triage

失败过的 50 个测试文件，在 fork 树和纯 v0.23.6 树各跑一遍，按测试 id 对比（143 对 142 个失败 id）：

| fork 独有 | 处理 |
|---|---|
| `tests/scripts/test_boundary_lint.py` | 自带插件的 25 处 import 记进基线（见上） |
| `test_per_arch_msixbundle.py` 的 assemble 用例 | 加进 `apex_desktop_baseline.SKIPS`（见上） |
| `tests/pm/test_install_download_control.py` 暂停 / 续传 `[install-True]` | 单独跑：两棵树 3 次都红（同文件 `[install-False]`、`test_downloader.py` 的暂停用例也一样）。本机环境问题，不是 fork 的，以 CI 为准 |

其余失败两棵树一致（本机缺依赖或 macOS 差异）。`tests/ci/test_fork_runner_compatibility.py`、`test_desktop_bundle_smoke.py`：19 过、2 跳（hc-1317 的 Linux 打包跳过）。

合进 fork main（#650、#651）后：受影响的 8 个测试文件 303 过、2 跳；Desktop vitest（步骤表、斜杠命令、relay 预算、身份层）全过。

## tests-js（根目录的 JS 测试）

本机 `pnpm run check`（typecheck、vitest、lint）。v0.23.6 新增的测试里有 5 条读上游 Desktop 的文件（APEX 基线没有），照 hc-911 / hc-1203 的规则处理：

| 测试 | 读的上游 Desktop 文件 | 处理 |
|---|---|---|
| `linux-publish-config.test.mjs`（新文件） | `apps/desktop/update-feed.cjs`、`electron-builder.config.cjs` | 进 `vitest.config.ts` 的 `APEX_DESKTOP_BASELINE`（APEX 不出 Linux 版） |
| `stage-msixbundle.test.mjs`（新文件） | `apps/desktop/scripts/windows-bundle-tools.mjs` | 同上（APEX 的 Windows 是 NSIS 安装包） |
| `product-builders.test.mjs` 新增的 3 条 Webapp 测试 | `apps/desktop/scripts/build-webapp.mjs`、`preload-main-bundle.mjs` | 照 hc-1203 加 `skipIf(!APEX_HAS_WEBAPP_BUILDER)`，移植 Webapp 构建后自动恢复 |

`apex-desktop-baseline.test.mjs` 校验表项（测试文件存在、引用的路径仍不存在）。撤掉这两条表项和 3 个 `skipIf` 就是第一次运行的状态：两个文件加载失败、3 条测试红。

处理后本机全量 39 个文件：206 过、7 跳、6 失败。这 6 条本机失败（`electron-runtime` 的 `/private/var` 路径、`generate-icons` 本机没有 `python` 命令、`windows-bundled-helpers` 里同一个子测试、`update-ui` 的暂存 Git 探测、`product-builders` 两条）在 fork main 的树上一模一样，fork main 的 CI 是绿的，属于本机环境。typecheck 通过；lint 0 错误、3 条提示，都在本 PR 没改的文件里。

## CI 切片（Python 测试）

- fork 的 Python 测试是自己切片跑的（`.github/workflows/tests.yml`：标准 `ubuntu-latest`，每片 30 分钟上限）。上游不切片，在 32 核机器上整体跑。
- 带上 v0.23.6 的测试后，8 片各要 22–30 分钟（run 47343614466）。第 1 片两次都是测试全部通过（1137 个文件、14106 条、0 失败，1736 秒）之后撞上 30 分钟上限被取消。
- 只要有一片超时，`save-durations` 就不跑，用时缓存学不到新测试文件的用时，下一次切片照样不均，所以重跑解决不了。
- 改成 10 片（`slice_count` 的默认值）。按这次 8 片合计约 210 分钟算，每片平均约 21 分钟。
- 本机跑读工作流的测试（`tests/ci/` 里 7 个、`test_ci_workflow_venv_activation.py`、`test_run_tests_parallel.py`）：改前改后都是 274 过、71 跳、15 败，15 条失败完全相同，都在 `test_update_ci_routing.py`（本机重放工作流步骤的环境问题）。

## macOS 单文件上限（300 → 600 秒）

- macOS 那条线（`.github/workflows/tests-os.yml`）不读用时缓存。运行器本来会把上限放宽到「上次用时的 3 倍」，这条线上用不到，每个文件都按固定上限 300 秒算。
- v0.23.6 新带的 `tests/hermes_cli/test_plugin_identity_property.py`（18 个属性用例）在 16 核的 Mac 上要 87 秒；在 3 核的 runner 上，通过的两次分别用了 150 秒和 248 秒。run 47402327212 里它跑过 16 个用例后，在 300 秒时被杀掉，照这个速度跑完约需 340 秒。
- 前一次 run 47360308683 第 2 次重跑时，同一个文件超时被杀，留下权限为 000 的目录，导致运行器清理时崩溃（hc-1327 已修）。
- 改成 macOS 600 秒、Windows 照旧 900 秒、其余 300 秒。
- `tests/apex_overlay/test_desktop_baseline_ci_gates.py` 改为按三分支表达式解析，每个分支仍须是数字，Windows 仍须是 900 秒。新加的 `test_macos_lane_file_timeout_outlasts_the_slowest_property_file` 要求 macOS 不少于 600 秒。
- 反向验证：
  - 把 macOS 改回 300 秒，新测试变红；
  - 退回原来的两分支写法，两条测试都变红。
- 读这个工作流的 CI 测试，改前改后的失败相同，都是上面那 15 条。

## code health

`python -m scripts.code_health --base 64340c04d0 --upstream-base a6d60eda2a`（fork main 对上游 v0.23.6）：0 阻断，2 条提示。两条提示（`pm/client.py`、`pm/worker.py` 的 HX012 裸线程）在与上游逐字节相同的文件里，不改。

第一次运行有 5 条对 fork 基线和上游都阻断的发现。同步 PR 上只有两边都阻断才算数，这 5 条在 `.github/apex-upstream-baseline.json` 的 `health_allow` 登记理由：

| 位置 | 规则 | 理由 |
|---|---|---|
| `agent/tool_executor.py` | FILE_LINES | v0.23.6 把上游文件从 1997 行涨到正好 2000 行；超出的 3 行是 fork 的 hc-1068 补丁（同一工具的 `generate_video` 批次按该工具自己的时限等待，标了 `ApexNodes`） |
| `tests/gateway/test_status.py` | FILE_LINES | v0.23.6 给上游文件加了 33 行（1834 → 1867）；fork 的 hc-615 / hc-617 连接失败计数测试（152 行）原来就在里面（fork 基线 1986 行，没超） |
| `plugins/platforms/feishu/_i18n.py` | HX004 | 官方插件原样带入；读的是显示语言 `HERMES_LANGUAGE`，未绑定 profile 时退回进程环境，和核心 `agent/i18n.py` 一样 |
| `plugins/platforms/weixin/_i18n.py` | HX004 | 同上 |
| `tests/plugins/platforms/feishu/test_feishu.py` | FILE_LINES | 随官方飞书插件带入的测试（一行 `ApexNodes` 改动）；替换的是核心的 `tests/gateway/test_feishu.py`（fork 基线 2530 行，v0.23.6 随适配器删除） |

`tests/apex_overlay/test_upstream_sync_baseline.py` 校验这份登记（16 条通过）。

## 反向验证

| 撤掉 / 注入 | 变红 |
|---|---|
| `register.py` 恢复模块级 `from .adapter import` | `test_discovery_defers_the_adapters_and_registers_the_feishu_tools` |
| `lark_client.py` 恢复模块级适配器 import | 同上 |
| Desktop 导出里 `/tools` 改回 `null` | `desktop-slash-commands.test.ts` 的 `/tools` 用例（35 条里 1 条） |
| 接缝目标模块改成旧名字（`tools.transcription_tools` / `toolsets` / `model_tools`） | `test_seam_target_modules.py` 对应那一条 |
| fixture 插件关掉（`-o addopts=""`） | 上游 `test_approval_detached_fork.py` 的 `[execute_code]` |
| 去掉只读脚本放行 | fork 守卫 2 条 |
| 平台改成解析不到 | webhook 守卫 3 条（提示 `hermes plugins install …`） |
| 去掉切换开关 / 跳过 | 原来的 38 个失败 |
| `upstream_copy` 去掉注册表钩子 / 文案表找错位置（类旁边而不是插件包）/ 写不进 | 4 / 2 / 2 条（`test_upstream_copy_seam.py`） |
| APEX 暂停提示改回 `/platform` | `test_every_command_an_apex_line_names_still_runs` |
| 镜像去掉 `--extra feishu` | `test_the_image_installs_the_sdk_the_bundled_feishu_plugin_imports` |
| 边界基线去掉 25 行、`SKIPS` 去掉 msixbundle 那条 | 各自的测试（triage 那次运行） |

## 没覆盖的

- 打包产物：本 PR 不发版，没有在全新环境里跑打包后的首启。下一次 Desktop 发版前要做（硬规则 #11、#15）。
- 云端：镜像没重建。新镜像里飞书依赖由 `--extra feishu` 提供（有守卫），微信、QQ 只用核心依赖。
- 真实 IM：飞书 / 微信 / QQ 的真机收发没测；单元测试只覆盖注册、发现、迁移、webhook 路由和文案。
