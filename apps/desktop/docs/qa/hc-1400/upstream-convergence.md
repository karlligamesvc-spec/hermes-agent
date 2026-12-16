# hc-1400 — Hermes v1.0.4 同步（Desktop 保持 APEX 基线）

## 结论

- 上游 v1.0.4（`3158e0779a`）合进 fork main（`853056403b`）。合并基点是 v1.0.0（`2e0157dd93`），之后上游有 3,770 个提交。
- 冲突共 1,102 个：725 个修改/删除、376 个内容冲突、1 个两边都新增。其中 1,066 个在 `apps/desktop`。
  - `apps/desktop` 整个目录保持 fork main 的版本。上游对 Desktop 的改动和新增的 Desktop 文件都不收。Desktop 的改动只有这份说明，和 `settings/constants.ts` 给运行时新增的 Gemini 语音转写补的 3 行模型列表（选单不变）。
  - 其余 36 个逐个处理，各项见下文。
- 合并之后又做了这些：接缝按上游的搬家重新接上；语音的默认值和 APEX 身份；上游 4 个会改变用户默认体验的新行为，接上但默认关；CI 闸门适配；锁文件。
- 全量 Python 测试和 CI 的 ty、code health 闸门查出的合并问题都已修：Anthropic 重定向规则没生效、两个 fork 文件直接读 `.env`、随包飞书的类型标注、合并后过时的 fork 测试和文档；Mac 上 tui_gateway 卡死是上游自己的问题，测试层面绕开。
- 每个修复都做了反向验证，见文末。
- 本 PR 不发 Desktop、不重建云端镜像、不碰生产。

## 接缝（上游搬家后重新接上）

| 接缝 | v1.0.4 的变化 | 处理 |
|---|---|---|
| hc-903 写配置围栏 | 配置改成按键写入：`ConfigStore.set_key` / `patch_keys`、`config_backend._write`、`create_config_if_absent` | 每个写入口先进 `model_mutation_commit(target_home)`，再拿 `CONFIG_MUTATION_LOCK`，写完调用 `model_mutation_written()`。`write_platform_config_field`、`plugins_cmd` 改走 `set_key`。合并时自动合出一个 `create_only` 的 `NameError`，已修。新测试 `test_hc903_key_level_writes.py`（14 条） |
| 子代理预算（第 57 步迁移） | 上游改写了第 57 步 | `_spare_desktop_child_budget(step)` 包在上游这一步外面；`desktop_child_budget.py` 的说明跟着改 |
| hc-1034 审批暂停 | 文件工具搬进 `tools/builtin/files/`，旧的 `tools/file_tools_write_guards.py` 删除 | 暂停逻辑搬进 `guards.py::_check_protected_instruction_write`：读取暂停状态、写回结果，不另起新卡片。测试改从新模块导入（测试里的兼容转发是严格模式） |
| 账号与 IM 的密钥范围（hosted_profiles、im_launch_profile） | `_GLOBAL_ENV_EXACT`、`is_global_env`、`is_process_home` 搬进 `hermes_cli/profile_env.py` | 账号名集合改装到 `profile_env`；`im_launch_profile` 改用 `profile_env.is_process_home`，找不到时安装返回 False，会直接暴露出来。同类第三个接缝 `cron_account_env` 不受影响 |
| 中国模式的 provider 过滤 | OpenRouter 选单行改为在过滤之前直接调 `fetch_openrouter_models`，被拒用也会联网 | 加第 8 道闸：OpenRouter 被拒时这次读取直接返回空，`curated_models_for_provider("openrouter")` 和 `model_ids()` 也一起盖住。原来的拒用测试已经空转通过，现在对照组的选单行必须来自测试替身 |
| 托管环境不懒装 STT | 新增 `_action_provider`：没有 provider 时，只要本地 Whisper 装得上就选它 | 包住 `_local_stt_installable`，托管环境返回 False，恢复合并前的 "none"。测试改用上游自己的错误文案和失败记忆 |
| Desktop 包的 doc-extract | `tools/read_extract.py` 搬到 `tools/builtin/files/extract.py` | 只改测试的导入，断言不变 |
| 回环请求不走代理（`urllib_security`） | 上游自带回环绕过（`_with_loopback_bypass`、`require_tls_or_loopback`） | 取上游的。fork 的 `direct_loopback` 是早先合并带进来的，没有测试钉着它 |
| profile 克隆排除项 | 上游新增 `proxy_token` | 两边取并集：fork 的 `.desktop-model-mutations.sqlite3*` 保留 |

两边都改过的 166 个非 Desktop 文件，fork 新增的每一行都到合并结果里找过。自动合并的文件一行没丢；找不到的都在上面手工处理的文件里，各有去处。

## 语音

- 默认语音模式保持 `chained`。开关在 `hermes_cli/config_defaults_voice.py`（`APEX_VOICE_CHAT_MODE`，上游值另记为 `UPSTREAM_VOICE_CHAT_MODE = "auto"`）。
  - 第 58 步迁移的提示读的是同一个默认值。fork 下只说保持 chained、想自动选实时语音可以设成 auto；恢复上游默认值时，原样输出上游文案。
- 千问实时语音：在上游新的引擎表里单独写一行。它在模式列表里，不在 auto 的候选里。Desktop 读的平铺键只在这一行存在时才输出。
- 身份换名：`apex_overlay/apex_identity.py` 的 `apex_voice_text(part, text)` 覆盖 GPT-Live、Gemini、Grok、ElevenLabs 四个引擎的人设、工具说明和工具描述。
  - 工具名 `ask_hermes` / `steer_hermes` / `cancel_hermes` 不改。
  - 用户自己写的 voice instructions 和对话历史不换名。
  - 上游改了带 Hermes 的句子时，记一条 error 日志、退回上游原文，身份测试变红。
- 身份基准重新生成：
  - hc1103：只有 4 个面的 `voice-live-persona.txt` 变了。
  - hc1116：只有 3 个面的 catalog 变了，新增 `gateway.voice.channel_pipeline_supervisor` 一行。这行只在 Discord 的 `/voice join` 出现，归入「APEX 不接入的平台」，保留上游文案。

## 上游新默认行为（接上，默认关）

| 上游提交 | 行为 | 不改的话 | fork |
|---|---|---|---|
| `3250cf5eae` | 插件每天自动更新（`plugins.auto_apply`） | 每台 Desktop 引擎、云端容器和 CLI gateway 每天会把用户自己装的目录插件、git 插件拉新、改 pin，新会话就加载新代码 | 关（`apex_overlay/plugin_auto_update.py`）。只报告；用户可以 `hermes plugins auto-update on` |
| `f0c5acbde9` | 提前准备压缩摘要（`compression.prepare_ahead`） | 后台多一次摘要模型调用，花用户额度，有的最后用不上 | 关（`apex_overlay/compaction_prepare_ahead.py`）。agent、配置默认值、遥测三处读法都接上 |
| `096b8e7437` | `/goal` 轮数预算 20 → 250 | 无人值守的目标最多跑 250 轮，模型费用最多约 12 倍 | 保持 20。`session_rules` 是中立模块，不能导入 `apex_overlay`，所以开关是它自己的常量 `DEFAULT_MAX_TURNS`，旁边另记 `UPSTREAM_DEFAULT_MAX_TURNS`。与 Desktop 子代理的 250 步无关 |
| `1a7e9e3a93` | 目标等用户时自己复查、自己恢复 | 用户每次回复都触发一次 judge 调用；CLI 闲置约 2/5/10 分钟各跑一次验证 turn | 关（`apex_overlay/goal_defaults.py`）。暂停原因记成 `needs you: <原因>`，TUI 目标栏就不会说「回复后自动继续」 |

- 每个钩子用 try-import 读开关，没有 `apex_overlay` 的树回落到上游值。
- `tests/_fixtures/apex_upstream_defaults.py` 为上游自己的 12 个套件恢复上游值，门禁在 `tests/apex_overlay/test_upstream_defaults_gate.py`。
  - 用 AST 扫全树：凡是在导入时就绑定 `DEFAULT_MAX_TURNS` 的模块，都必须登记在 `GOAL_BUDGET_READERS` 里。
  - `tests/gateway/test_session_authoring_commands.py::test_local_goal_kickoff_is_judged_and_continued_by_the_gateway` 只在 Linux 跑，它在自己起的 gateway 子进程里检查 `2/250 turns`，fixture 改不到那个子进程。fork 保持 20 期间跳过它；预算改回 250，跳过自动失效。
- 不用改的三条：
  - `c61add4c72` 按需安装 llama.cpp：只改上游的打包脚本，APEX 引擎包不经过它。
  - `5504e9b89a` 原地迁到 Stable：只在 Electron 端，`apps/desktop` 是基线。
  - `61bd1ab603` 更新通道切换：只有 git 安装才生效。
- 新增的 `security.require_https_downloads` 默认 False，没改。

## 自带的飞书 / QQ / 微信

- 上游目录把飞书、QQ Bot 钉到 hermes-official-plugins 2.0.1（`a2cd37a6`），微信钉到 2.0.2（`53b5b5b5`）。随包副本仍是 2.0.0（`VENDORED`：`e4bebe24` / `d491bd91`）。
- 本地拿不到新钉的源码，所以 `plugin-catalog/{feishu,qqbot,weixin}.yaml` 退回到随包副本的钉，和 fork main 逐字节相同。`bundled_im_plugins.py` 的说明补了一句：没有重新 vendor 时，目录条目跟着 `VENDORED` 走。
- 升到新钉要比较上游插件仓的两段提交（算下载），再按 hc-1344 的三方合并重新带入，留作后续。
- v1.0.4 把基类的文本批处理键改成 `TextBatchKey`（`str | tuple[str, str]`），并把发送者加进键里。2.0.0 的飞书副本仍把这几个表和方法标成 `str`，ty 闸门报 5 条新错误（相对 fork main 和 v1.0.4 都是新的），会让 CI 红。
  - 修法只改类型标注：`FeishuBatchState` 的三张表、`_cancel_pending_tasks`、`_reschedule_batch_task`、`_delayed_flush`、`_pop_text_batch` 改用 `TextBatchKey`，每处标 `ApexNodes hc-1400`，并写进 `VENDORED` 说明的 fork 改动清单。文件行数不变，运行行为不变。
  - 行为上，两个发送者不再合成一批，审批只认本人（见下文飞书测试）。升到 2.0.1 时，这几处随上游一起换掉。

## CI 闸门

- 上游工作流里可执行行写的 Blacksmith runner 有 129 处，全部换成 GitHub 托管的 runner，剩 0 处。
- Linux Desktop 构建搬到了 `desktop-release-linux.yml`，在新文件里仍然停用。`tests-js/setup-pm-cache.test.mjs` 改读这个文件，`apex_desktop_baseline.py` 的 `BUNDLED_RELEASE_WORKFLOW` 也指过去。
- `e2e-desktop-core.yml`：去掉 `workflow_dispatch`，加 fork 的说明头；Desktop e2e 只经 `ci.yaml` 运行。
- 跳过表 `tests/_fixtures/apex_desktop_baseline.py`：
  - 线程测试用的 "(disabled for now)" 占位，由 `pytest_runtest_call` 钩子剥掉；
  - Blacksmith 的 docker_preview 测试进 `FORK_POLICY_SKIPS`；
  - `test_playwright_shards` 跳过（`apps/desktop/e2e/core` 是 APEX 基线）。
  - `tests/apex_overlay/test_desktop_baseline_skips.py` 加了 5 条守卫。
- 生成物：`tests/hermes_cli/serve_handler_ledger.json` 重新生成（`--check` 通过）；gateway 契约 `--check` 通过，fork 的 `prompt.turn.status` 还在；`tests/fixtures/prompt_surface/*` 重新生成，提示词与上游相同，只有 tool_tokens 比上游多 56。
- `scripts/code_health/config.py`：`PY_EXCLUDE` 改成上游的 `apps/docs/*`，同时保留 `website/*`，因为 fork 自己的 APEX 文档还在 website/。
- 上游把 website 下的文档搬进了 `apps/docs`，这里取上游的删除，然后用 `apps/docs/scripts/generate-skill-docs.py` 按 fork 的技能重新生成，补回 fork 的内容：
  - 抖音、公众号、小红书 3 个运营技能的单页和目录行；
  - 地图技能 hc-392 的中国覆盖说明。
  - 现在 `apps/docs/content` 和生成器的输出完全一致。
  - 仍缺的一处：`features/skills.md` 里 fork 关于 `skills.background_review_autowrite` 的那段。
- website/ 下还留着 fork 自己的文档：developer-guide 的 5 个产品契约、HC690 计划、`runtime-bundle-release.md`、3 个运营技能的旧单页；`website/static/api/model-catalog.json` 仍被几个脚本和测试按旧路径引用。这次都没动。

- 同步基线 `.github/apex-upstream-baseline.json` 改记 v1.0.4（`3158e0779a`，`health_allow` 为空）。基于 diff 的闸门（code health、供应链扫描、目录准入）因此也和 v1.0.4 比，只有相对两边都新的才算。
  - `test_the_committed_record_names_a_merged_commit_when_history_has_it` 在合并提交之前必红：它问 v1.0.4 是不是 `HEAD` 的祖先，提交之后就是。其余 15 条通过。
- ty 闸门（CI 的 `--ty-gate` 规则，`--upstream-base 3158e0779a`）：本机用 fork 自己的 `lint_baseline.py ty-gate` 跑。它会给 base 和上游各建一个临时工作树；这里换成把已有的备用检出依次切到 fork main 和 v1.0.4，跑完切回，没有新建工作树，也没改仓库文件。
  - 修前 5 条阻断，都在飞书副本里（见上节）；表改宽之后又暴露出媒体批处理共用的 `_delayed_flush` 1 条，一并改。最终 0 条新阻断。
- code health（`--base 853056403b --upstream-base 3158e0779a`）：第一次 4 条阻断；修后 0 条阻断、7 条提示（都是上游自己的代码或 fork main 已有的写法）。
  - `apex_overlay/provider_filter.py` 新加的 OpenRouter 目录闸（接缝第 8 道）照旧写法裸 `except Exception: pass`（BLE001、S110）。保留兜底（闸出错时照上游读目录），改成带 traceback 记 debug 日志；新测试 `test_openrouter_catalog_read_goes_through_when_the_denylist_check_fails` 注入检查失败，断言照常读目录、日志记一条带 traceback。改回裸 `pass` 这条测试变红。同文件里 fork main 已有的 9 处同样写法不在这次范围。
  - 两个文件超行数，都是上游新增的行加上 fork 原有补丁：`tests/gateway/test_status.py` 2044 行（上游 1867 → 1892，fork 的 hc-615/617 测试 152 行），`tools/terminal_tool.py` 2009 行（上游 1926 → 1989，fork 的 hc-1223 补丁 20 行）。照 hc-1318 的先例记进同步基线的 `health_allow`，各写明原因，评审时请核对。

## 锁文件

- `pnpm-lock.yaml`：以上游的整份为底，换上 fork 的 `apps/desktop` importer 和 override `extract-zip>yauzl: 3.4.0`，联网重锁，通过供应链策略检查（minimumReleaseAge 20160）。
  - 按可达性清掉孤儿条目：59 个包、61 个 snapshot，包括 electron@44.10.2。
  - frozen install 通过，再重锁一次结果逐字节不变。
  - `apps/desktop` 的解析和 fork main 一样，其余 7 个工作区和上游一样。
  - 没跑 `pnpm dedupe`：它会把 Desktop 的 `@codemirror/commands` 从 6.10.4 升到 6.11.1。CI 不查 dedupe。
- `nix/pnpm-deps-hash`：先取上游的值，等 CI 按这份锁算出正确值再改（本机没有 nix）。
- `uv.lock`：`uv lock --check` 通过（345 个包）。`pyproject.toml` 保留 fork 的打包设置和依赖，加上游的 `assets/**/*` 和 `faulthandler_timeout = 240`。

## 全量跑出来的两处合并问题

- **Anthropic 客户端的同源重定向规则没生效。** v1.0.4 新增 `_refuse_cross_origin_redirects`：307/308 只允许跟到同一个源，这样 `x-api-key`、自定义头不会被带到别的主机。但只要 kwargs 里已经有 `http_client`，上游就不加这条规则（那是给 Entra 调用方自带传输留的）。fork 的 `build_anthropic_client` 总会塞进自己的传输（`build_keepalive_http_client`，只认显式代理变量），所以主路径上这条规则从来没装上，而且 httpx 默认根本不跟重定向。
  - 修复：fork 的传输打开 `follow_redirects`，和 SDK 自己的客户端一样；`build_anthropic_client` 返回前对它加上同源规则。Entra 路径不变。
  - 新测试 `tests/apex_overlay/test_anthropic_fork_transport_redirects.py`：经 fork 的传输，同源重定向带着 key 跟过去；换主机、端口 0、换 scheme 都在发出之前拒绝。
  - 上游有两条测试改 SDK 自己的客户端包装、或读单个客户端的连接池，进 `FORK_POLICY_SKIPS`（fork 的传输按设计共用进程级连接池）。
- **两个 fork 文件直接读 `.env`。** 上游新增的 `scripts/check_dotenv_readers.py` 要求经引擎的解析器读。`apex_overlay/doubao_tts.py` 和 `voice_realtime.py` 改用 `resolve_home_dotenv(home, include_managed=False)`，仍然只读这个助手目录自己的 `.env`。

## 本机全量 Python

全量跑在本机 macOS 上，和 fork main 逐个文件对比，只在合并树上出问题的分组查清，结论在下面几节。

- 隔离方式：外层 `env -i`；PATH 只放替身目录、草稿区的 python、`/usr/bin:/bin`。替身覆盖 launchctl、npm、npx、pnpm、pip、pip3、uv、uvx、claude、claude-code、codex，都只记日志、退出 97；另有一个 git 包装，强制 `GIT_NO_LAZY_FETCH=1`。HOME 用假的，其 `.gitconfig` 把 ssh、https、git 协议设成 never。
- 排除：会注册 launchd 任务或起真 codex/claude 的文件，以及 e2e/integration/docker 目录（和平常的全量一样）。另 deselect 5 条会真调 `launchctl bootstrap` 的测试。
- 跑的过程中每 20 秒核一次 launchd 任务数、共享克隆里的 promisor 包数、替身日志里的 `launchctl bootstrap`、三项 git 协议，全程没变。
- 结果：9,499 个文件，109,790 条通过、279 条失败。有问题的文件 187 个：103 个有失败、52 个有 fixture 错误、32 个一条测试也没跑。
  - 这 187 个在合并树上重跑（加上碰到 4 个上游默认值的文件，共 383 个），仍有 186 个有问题。
  - fork main 上重跑其中存在的 177 个，136 个同样失败，属本机环境。
  - 只在合并树上出问题的 41 个，加上 v1.0.4 新增、没有基线的 9 个，结论见上一节和下面各组。

### 引擎和插件：合并后 fork 侧过时，已修

| 测试 | 原因 | 处理 |
|---|---|---|
| `test_gateway_command_parity` | 合并时这份文档取了上游的，Desktop 列写的是上游 Desktop 才有的命令 | 按 fork 的代码用 `scripts/gen_gateway_command_parity.py` 重新生成，`--check` 通过 |
| `test_stt_picker` | v1.0.4 的 STT 目录加了 Gemini，Desktop 的 `ENUM_OPTIONS` 没有 `stt.gemini.model` | `apps/desktop/src/app/settings/constants.ts` 加这一项，写法同 xAI。fork 精简过的 provider 选单不变，界面上看不到变化。这是 `apps/desktop` 和 fork main 唯一的代码差异 |
| 飞书 `test_approval_shared_burst` | v1.0.4 把发送者加进了批处理的键，两个人的消息不再合成一批；随包的 2.0.0 测试还在断言合批 | 改为断言新行为：各自一批，审批只认本人，Alice 回答 Bob 的审批会被拒，管理员可以答。等升级到 2.0.1 时随上游测试一起换回 |
| `test_apexnodes_honesty_exec_writes` | fork 测试还从 `tools.file_tools` 导入，v1.0.4 已搬到 `tools.builtin.files.tool` | 改导入 |
| `test_authority_active_list_off_loop` | fork 的 hc-1337 收尾写死了 `sessions['chat']`，上游新测试会在中途移除它 | 收尾改成取不到就跳过 |

### tests/tui_gateway 的 28 个文件在 Mac 上卡死：上游的问题，测试层面已绕开

- 现象：这 28 个文件在合并树上一条没跑完，300 秒被杀，fork main 上都能过。
- 原因：v1.0.4 新增 `persistence/sqlite/_state/darwinfds.py`（macOS 的 libproc 占用者扫描），它在持着扫描锁的时候启动 walk 线程，walk 结束时又去拿这把锁。这些测试把全局 `threading.Thread` 换成在 `start()` 里直接执行的替身，walk 就在调用者线程里跑，第二次拿锁时把自己锁死（`threading.Lock` 不可重入）。
- 不是 fork 引入的：纯 v1.0.4（3158e0779a）在本机跑其中 3 个文件，卡在同一行。fork main 能过，是因为旧的扫描写在 `dbfile.py` 里，用替身时抛的 AttributeError 被吞掉，扫描被静默跳过。
- 生产不受影响：真线程的 `start()` 立即返回，持锁方先放锁，最多等 5 秒；生产代码里没有任何地方替换 `threading.Thread`。代价只是每次打开写连接多一次扫描，本机实测 0.03 秒。
- CI 碰不到：fork 和上游的 Python 测试都在 Linux 上跑（走 `/proc`，不起线程）；macOS 那一片只跑带 `platforms` 标记的文件，这 28 个都不在。
- 处理：`tests/conftest.py` 的 fork 段让这个扫描始终用真的 Thread 类，其余 `threading` 名字照常取；生产代码不改，上游文件不改。
  - 新守卫 `tests/apex_overlay/test_darwinfds_scan_real_thread.py`：替身装上之后，扫描仍拿到真 Thread；在 macOS 上，写连接的扫描 10 秒内结束并放锁。
  - 拿掉绑定：守卫 2 条变红，`test_prompt_title_text.py` 又卡在 `darwinfds.py:195`。
- 可以报给上游（通用 OS 层问题，在 Mac 上跑这些测试的人都会碰到），报不报由维护者定。

### 发布和 CI 脚本

- fork 的 `test_run_tests_parallel_cleanup.py`、`test_run_tests_parallel_timeout_stacks.py`：把 runner 拷进临时目录时没拷 `scripts/run_tests/`，v1.0.4 的 runner 要导入它。照上游自己的 runner 测试补上。
- `test_skill_docs_contract`：fork 技能的文档页随搬家丢了，已重新生成（见「CI 闸门」）。
- 上游的 waiver / 失败报告测试（7 条）写死上游的 Python 分片名 `Run tests (1/6)`，fork 的分片叫 `Run tests slice N/M`（hc-1318）。`workflow_jobs` 按 fork 的工作流读，找不到这个名字。
  - 处理：进 `FORK_POLICY_SKIPS`。
  - 新守卫 `tests/apex_overlay/test_release_waiver_fork_ci_leg.py` 原样运行这 7 个函数，只把 job 名换成 fork 真跑的 Python e2e 分片；同时钉住「上游这个名字在 fork 里不存在」，哪天存在了就该撤掉跳过。
  - 不改名的原因：fork 不跑 `stable-release.yml`，Desktop 发布走 `desktop-release.yml`，不经过 waiver。改名会牵动 CI 预算、检查名和分支保护。
  - 另记一笔：fork 的 Python 分片在 waiver 里算 NEEDED。哪天 fork 真跑 stable-release，红的分片会直接阻断，而不是自动豁免。

### 本机环境，Linux CI 会过

- `test_desktop_release_tag_admission` 的新用例：浅取之后 checkout 要按需取 blob，被 git 包装器挡住。
- `test_install_e2e_macos_arch`：隔离 PATH 里没有 node。
- `test_release_sequencer` 的新用例：隔离 PATH 里没有 gh。
- `test_tests_tree_layout`：合并树里留下一个空的 `tests/website` 目录。git 不跟踪空目录，新检出不会有它。

- `test_gitspawn_config_injection`、`test_bundle_migration_partial_clone`：git 包装器强制 `GIT_NO_LAZY_FETCH=1`，把测试自己 unset 的变量又设了回来；partial clone 之后的 checkout 要按需取 blob，也被它挡住。HOME 里的协议封锁不相关。
- `test_plugin_install_capability_consent`、`pm/test_publication_first_stamp`：要真的 uv，本机是替身。
- `tools/builtin/files/test_search`：本机 PATH 上没有 ripgrep；CI 装了。
- `test_backup_proxy_token`：测试归档里同时有 `profiles/work` 和 `profiles/Work`，在大小写不敏感的 APFS 上是同一个目录，同一进程对同一个 `gateway.lock` 第二次加锁被拒。相关代码和上游一字不差，是上游在 Mac 上的问题，Linux CI 会过。

## tests-js（根目录的 JS 测试）

`setup-pm-cache.test.mjs` 改读 Linux 构建的新文件，11 条通过。其余 6 条本机失败是本机环境，和 hc-1344 记的是同一批：`electron-runtime`、`product-builders` 两条、`generate-icons`、`windows-bundled-helpers`、`update-ui`。

## 本机检查

- Desktop：typecheck 通过；vitest 全量 1514 个文件、18783 条通过。
  - 有 2 个文件失败，都处理了：`electron-desktop-pin` 是因为锁文件里残留孤儿 electron@44，清掉后通过；packaged-runtime 是负载下超时，单独重跑通过（40 条全过）。
  - 身份层 `identity-layer.test.tsx` 41 条通过。
- 暂存的 2359 个 .py：ruff 全部通过；`scripts/check --only shims` 通过；oxlint（web、ui-tui、apps/shared、tests-js）0 错误。
- fork 接缝 `tests/apex_overlay` 全量，加上原先超时的 28 个 tui_gateway 文件：153 个文件，3367 条通过、41 条跳过；唯一 1 条失败是 `test_desktop_e2e_lanes` 的 `mapfile`（本机 bash 3.2）。跑的时候 launchd 任务数、promisor 包数、`launchctl bootstrap`、git 协议都没变。
- 改了 `constants.ts` 之后重跑 Desktop：typecheck 通过；身份层和设置页 83 个文件、1125 条通过。替身日志没有新增，没调用 npm/pnpm。
- 飞书 `tests/plugins/platforms/feishu` 加 `test_bundled_im_plugins`：294 条通过、7 条跳过。
- 最终暂存的 2389 个 .py：ruff 全部通过；`scripts/check --only shims` 通过；`constants.ts` 的 oxlint 0 警告。
- `tests/ci`：3813 通过；17 条失败是本机环境：15 条是 macOS 自带的 bash 3.2 没有 `mapfile`，2 条是 prompt_surface 在 macOS 上的 zoneinfo。
- apex 仓读 fork 的 32 个测试：`FORK_ROOT` 和 `FORK_PLUGINS_DIR` 指向本分支，1475 条通过、16 条跳过。跳过的是企微、钉钉已退役，hc-1018 的接缝没合进来，以及本机没有 ffmpeg，和合并前一样。
  - apex main 新加的 3 个读 fork 的测试，涉及的插件和 `tools/memory_tool_store.py` 在合并里都没变。
  - webhook V2 签名用合并后的 `gateway/platforms/webhook.py` 实测：V2 接受、重放超过 301 秒拒绝、签名错拒绝、V1 拒绝。

## 反向验证

| 撤掉 / 注入 | 变红 |
|---|---|
| 去掉审批暂停（`guards.py`） | `test_protected_instruction_writes_read_and_feed_the_hold`、`test_a_refusal_in_the_turn_ends_the_grant` |
| hc-903 围栏 5 项，逐项撤掉 | 每项都有 `test_hc903_key_level_writes.py` 或 `test_hc903_side_config_mutations.py` 的用例变红 |
| 默认语音模式改成 auto | 门禁 3 条 |
| 删掉插件里 `test_live_engines` 的登记 / 删掉 qwen 那一行 | `test_live_engines.py` 5 条 / qwen 守卫 |
| 删掉一对换名 | 四个引擎的身份用例和「用户文字」用例，共 6 条 |
| 账号名集合装回 `secret_scope` / 改回 `_is_process_home` | hosted_profiles 1 败 5 错 / im_launch 1 败 8 错 |
| 飞书目录钉改回 2.0.1 | `[feishu]` |
| read_extract 测试改回旧导入 | `test_document_reading_installs_its_extra_on_first_use` |
| 去掉 OpenRouter 第 8 道闸 | `test_denylisted_provider_makes_no_catalog_fetch_and_no_row` 等 2 条 |
| 去掉托管 STT 闸 / 不包 `_local_stt_installable` | 5 条 / 2 条 |
| `AUTO_APPLY` / `PREPARE_AHEAD` / `BLOCKER_RECHECKS` 改成上游值，`DEFAULT_MAX_TURNS` 改成 250 | 各自的门禁用例（预算那一项 2 条） |
| setup-pm-cache 的 "(disabled for now)" 改名 | 1 条 |
| Anthropic 重定向修复整段撤掉 | 10 条（fork 新测试 4 条、上游 6 条） |
| 保留 `follow_redirects`、去掉同源规则（等于把 key 带去别的主机） | 8 条，含 fork 新测试的 3 个跨源用例 |
| 豆包 TTS / 千问实时语音读 `.env` 的那一行换成空字典 | 各 2 条（外部 profile 不借默认 key、同一引擎托管的助手用账号 key） |
| 去掉 `stt.gemini.model` | `test_every_model_picker_lists_the_runtime_catalog` |
| 飞书测试改回 / 引擎里 `shared_sender_suffix` 打桩成空串（又合成一批） | `[text]`、`[photo]` 2 条 / 新断言 2 条 |
| honesty 测试改回旧导入 / authority 收尾改回 / parity 文档改回 | 5 条 / off_loop 的 teardown 错误 / `test_committed_parity_table_matches_every_client_verdict` |
| runner 测试不拷 `scripts/run_tests/` | 2 条 |
| 技能目录页改回 / 再拿掉 3 个单页 | `test_catalog_lists_every_shipped_skill[optional-skills]` / `test_catalog_links_resolve[optional-skills]` |
| waiver 守卫的替身换回上游的 job 名 | 守卫 8 条全红 |
| OpenRouter 目录闸的兜底改回裸 `pass` | `test_openrouter_catalog_read_goes_through_when_the_denylist_check_fails` |
| 飞书副本的批处理键标注改回 `str` | ty 闸门 5 条阻断（修前实测） |
| 拿掉 conftest 里 darwinfds 的真 Thread 绑定 | 守卫 2 条；`test_prompt_title_text.py` 卡在 `darwinfds.py:195` |
| CI 跳过表、工作流守卫（逐项撤） | `test_desktop_baseline_skips.py` 对应用例 |

## 待维护者决定

1. 默认关的 4 个上游行为，以后要不要打开、按什么顺序打开。
2. 没有带 Desktop 标记的按键写配置，现在不再等 Desktop 的提交日志。`config_mutation_commit` 可以恢复等待，这里没用。
3. 飞书、QQ Bot 升 2.0.1、微信升 2.0.2：要先下载比较上游插件仓。
4. 文档：`features/skills.md` 里 `skills.background_review_autowrite` 那段要不要补进 `apps/docs`；website/ 下剩下的 fork 文档和 `model-catalog.json` 要不要搬。
5. `pnpm dedupe` 会升 Desktop 的 codemirror，这次没跑。
6. 上游文案里还写着和新默认不一致的值：kanban 帮助和工具 schema 写 "(default 250)"，`hermes update` 之后的提示说 gateway 会自动应用插件更新。
7. GPT-Live 单线程模式的人设会出现 "Hand every question and request to APEX" 这类句子：逐词沿用上游「声音和大脑同名」的写法，和 hc-1103 一致。
8. Mac 上 darwinfds 自锁要不要报给上游（通用 OS 层问题）。
9. 上游的 waiver / 失败报告测试改为在 fork 的 e2e 分片上重放；以后 fork 要是跑 `stable-release.yml`，红的 Python 分片会直接阻断，不会自动豁免。

## 没覆盖的

- 打包产物首启：要在 CI 上打诊断包，首启时的匿名请求要先经同意，本 PR 没做。
- 云端：镜像没重建。
- 真实 IM：飞书、QQ、微信没做真机收发。
