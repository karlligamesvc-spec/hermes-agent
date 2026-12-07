# hc-1321 验收记录：APEX 定时运行模板、产品模式只列 APEX 模板、中文周期说法触发「定时执行」

2026-12-04，Mac arm64，分支 `claude/hc-1321-apex-blueprints-zh-recurrence`，叠在 #652（hc-1318，引擎同步到 v0.23.6）上。
本记录只覆盖自动化测试，没有跑打包产物，也没有用真实账号跑过一次模板任务（见文末「没有验证的」）。
2026-12-07 更新：这一版不带「商品价格和库存监控」，模板从四个减到三个（原因见「做了哪些决定」第 8 条，重跑结果见「2026-12-07 重跑」）。

## 用户能看到的变化

### 1. 三个 APEX 模板（定时运行 › 新建 › 选择模板）

新插件 `plugins/apexnodes-automation-blueprints`，桌面端默认启用（`MANAGED_PLUGIN_NAMES` 和 `cli-config.yaml.example` 都加了）。云端不启用：
apex-nodes 的云端配置只列它自己的插件，这个插件不在里面，所以云端容器里不会出现这三个模板。

| 模板 | 什么时候跑 | 要填的 | 用到的能力 |
|---|---|---|---|
| 每天 3 个选题 | 每天 09:00（可改） | 你的赛道/领域（必填）；账号定位或风格（可不填，预填「不限，按这个赛道常见的风格」） | 选题调研（topic-research）、巨量算数热度、抖音搜索和热榜 |
| 对标账号更新提醒 | 每天 20:00（可改） | 对标账号主页链接（多行，一行一个） | 读创作者作品列表（`creator_top_posts`） |
| 每周数据复盘 | 每周一 10:00（可改） | 我的账号主页链接 | 读创作者作品和公开数据（按赞播比，抖音会补播放量） |

- 「结果发到哪里」和别的定时任务一样，用桌面的「发送到」勾选（默认本机，已连接的微信、飞书等也能勾）。
- 多个链接的字段是多行输入框；别的模板和别的字段不变。
- 每个模板创建出来的任务都会带上一次的报告：对标账号只报上次检查之后的新作品，周复盘会回看上周给的建议。
- 对标账号在没有新作品时不发消息（回复 `[SILENT]`）。
- 提示词只让模型用桌面真有的工具；读不到的直接说读不到（链接不对、账号不公开、工具报错），不猜；公开数据里没有的数字（完播率、粉丝增量、补不到的播放量）写「公开数据里没有」，不估算。
- 语言：用户的界面语言是英文时（`HERMES_LANGUAGE`，否则 `config.yaml` 的 `display.language`），三个模板整套是英文（标题、字段、提示词），其他情况都是中文。引擎启动时读一次，切换语言后下次引擎启动才变；已经建好的任务保持建时的语言。

### 2. 产品模式只列 APEX 模板

产品模式（单线开关打开、不是开发者模式）下，「选择模板」只有「自定义」和上面三个，顺序固定。开发者模式和开关关闭时照旧列出引擎的全部模板（上游通用模板 + 这三个）。
过滤认的是模板 key 的前缀 `apexnodes-automation-blueprints:`（引擎给插件模板加的命名空间），不认标题：别的插件就算起一样的中文标题也不会混进来。

### 3. 中文周期说法也会出「定时执行」

输入框里写「每天早上 9 点给我 3 个选题」这类话，现在也会出「定时执行」小按钮（以前只认英文）。会触发的说法：

- 每天 / 每日 / 天天，每天早上 / 中午 / 晚上…，每晚，每早
- 每周 / 每星期 / 每礼拜，可带星期几：每周一、每星期天、每个周末
- 每个工作日、工作日（单独出现时）
- 每月 / 每个月 + 几号：每月 1 号、每个月十五号、每月的 15 日
- 每小时、每分钟、每隔 N 小时、每 N 分钟、每三天、每两周、每半小时（阿拉伯数字和中文数字都认，繁体也认）

不会触发：今天下午三点、明天、这周末去哪玩、每次、每个人、每一步、今天天气（「天天」跨了两个词）、3 个工作日内、下个工作日、工作日志、每月 3000 元、每个月花多少钱、每一天。

点了按钮之后发生什么：按钮只在草稿前面加上「将此设置为定时任务:」，什么都不建。发出去以后由模型把中文说法换成 cron 表达式或间隔，再调用定时任务工具建任务。
引擎的时间解析不认中文：如果模型把「每天早上9点」原样当成时间传过去，工具会报错、不建任务，模型再换成正确的写法。所以中文说法本身不会变成一个错的时间。

## 做了哪些决定

1. **模板放在引擎插件里，不放桌面端**：这样「选择模板」、聊天里的 `/blueprint` 和 web 面板用的是同一份，提示词和字段只有一个出处。
2. **中英文用同一套机制**：每段文案都写成中英一对，插件加载时按用户语言挑一份。桌面端的模板翻译表（`blueprint-i18n.ts`）只管上游模板，不碰这三个。
3. **「带上一次的报告」放在 apex-overlay 的接缝里**（`apex_overlay/apex_blueprint_fill.py`）：上游模板没有这个字段，接缝只对 APEX 插件里带 `continuity` 标记的模板加 `context_from=["self"]`；同一个接缝把清空的可选字段换成默认值（上游会直接拒掉整张表），把只填了空格的必填字段当成没填。上游模板和别的插件的模板完全不变。
4. **模板顺序**：引擎按 key 排插件模板，key 起成 `daily-topic-ideas`、`peer-account-updates`、`weekly-data-review`，排出来正好是需求里的顺序；也和上游内置模板的 key 都不重名。
5. **控制调用次数**：对标账号每个账号每天只读最近 20 条（通常 1 页）；周复盘最多读 60 条（通常 3 页），抖音账号再按两周内的作品数补播放量，每 50 条 1 次。读作品列表的每一页、补播放量的每一次都计入账号的社媒数据额度。
6. **多链接字段画成多行输入框**：单行输入框按回车会直接提交，粘贴多行会被压成一行。字段名以 `_links` 结尾、且属于 APEX 模板时才这样，两种模式都一样。
7. **中文触发只认高精度说法**：宁可漏，不乱弹；匹配到的那段话会显示在按钮提示里。
8. **这一版不带价格监控**（Kael 2026-12-07 定）：读电商页面要用桌面浏览器，桌面的浏览器是用户屏幕上的可见窗口（`browser.headed`，hc-1179），定时任务每 6 小时就会弹一次窗口；电商页面又常要登录，定时任务里没法让用户反复登录。所以整个模板拿掉，不弹窗的做法以后另开票。上游自带的「价格与库存监测」不是本票加的：产品模式的「选择模板」里没有它，开发者模式的列表和聊天里打 `/blueprint` 还看得到（PR 的「待 Kael 决定」里有这一条）。

## 测试和反向验证

自动化测试（命令都在 fork 根目录或 `apps/desktop` 下跑）：

- 插件：`tests/plugins/test_apexnodes_automation_blueprints.py`，真插件加载器注册三个模板、只在启用时注册、英文用户拿英文、中英两套结构一致、每个模板都能填出引擎认得的时间并通过定时任务提示词检查、提示词只点名已注册的工具、用户能看到的文案没有引擎词、和桌面端共用的 `apps/desktop/shared/apex-automation-template-cases.json` 一致。
- 接缝：`tests/apex_overlay/test_apex_blueprint_fill_seam.py`，桌面的创建接口和 `/blueprint` 建出来的任务带 `context_from=["self"]`；下一次运行的提示词里真的有上一次的报告；上游模板和别的插件的模板填出来和原来完全一样；清空的可选字段用默认值；空格当没填。
- 中文不会变成时间：`tests/cron/test_chinese_recurrence_words_refused.py`。
- 桌面端：`src/app/cron/apex-blueprints.test.tsx`（真 CronView：产品模式 / 开发者模式 / 开关关闭三种下拉列表、冒名标题不混入、多行输入框、提交时多行原样发出）、`src/store/suggestion-providers/cron-zh.test.ts`（33 条要触发、19 条不触发、草稿真的弹出按钮）、`electron/apex-managed.test.ts`（托管插件列表）。

反向验证（拿掉改动 → 对应测试变红 → 还原）：

| 拿掉什么 | 变红的测试 |
|---|---|
| 下拉列表不按模式过滤 | `apex-blueprints.test.tsx` › product mode |
| 改成按标题过滤 | product mode、`blueprintsForMode(productMode=true)` |
| 多行字段改回单行输入框 | 「takes one link per line…」（INPUT ≠ TEXTAREA） |
| 接缝不加 `context_from` | 桌面创建、`/blueprint` 带值创建、「每次运行带上一次报告」三条 |
| 接缝不补默认值 | 清空可选字段 4 条、空格必填 2 条 |
| 接缝不加 continuity 那句 | `/blueprint` 不带值那条 |
| apex-overlay 插件不再登记这个接缝 | `test_the_overlay_plugin_applies_the_seam` |
| 托管插件列表去掉这个插件 | `apex-managed.test.ts` 两条 |
| 示例配置去掉这个插件 | `test_the_manifest_name_is_the_namespace…` |
| 插件不看用户语言、总是中文 | 英文用户 1 条、语言表 3 条 |
| `matchRecurrence` 不接中文 | 33 条要触发的全部 + 弹按钮那条 |
| 「天天」不看前一个字 | 今天天气、星期天天气 |
| 「工作日」不排除数量和相对日期 | 3个工作日内、下个工作日、工作日志 |
| 「每月」不要求几号 | 每月 1 号等 4 条要触发的（短语变了）+ 两条钱的 |
| 允许「每一天」 | 每一天都要开心 |
| 时间解析把「每天」读成 09:00 | `test_chinese_recurrence_words_refused.py` 4 条 |
| 把价格监控模板放回插件（2026-12-07） | 插件测试 6 条：注册、英文用户、中英结构、技能表、点名工具、多链接字段 |

身份层：没有改到任何 `src/__identity__` 金样例覆盖的界面（金样例里没有定时运行页），`src/identity-layer.test.tsx` 照常通过。

## 结果

2026-12-04（去掉价格监控之前）：除整套 vitest 外都在当时的最终提交上跑；整套 vitest 跑完之后只改过一段 Python 测试的说明文字和这份记录。

| 跑了什么 | 结果 |
|---|---|
| 三个新的 Python 测试文件（插件、接缝、中文不变成时间） | 59 条通过（25 + 14 + 20） |
| CI 同款逐文件隔离 `scripts/run_tests.sh`：`tests/apex_overlay`、`tests/cron`、`tests/plugins`，加上读 `cli-config.yaml.example` 的其余测试、定时任务面板和边界检查的测试 | 615 个文件，9388 条通过，65 条跳过，1 条失败（见下） |
| `ruff check`（改动的 Python 文件） | 通过 |
| `python -m scripts.code_health --base 708f4bc9db --head HEAD` | 16 个文件，0 阻断，0 提醒 |
| 类型检查（`tsc -b tsconfig.electron.json --force`，再三步 `tsc --noEmit`） | 通过 |
| eslint（改动的 8 个桌面端文件） | 0 错误，1 条提醒（`index.tsx:895`，原有代码） |
| vitest：`src/app/cron/`、`cron-zh.test.ts`、`cron.test.ts`、`electron/apex-managed.test.ts` | 13 个文件，271 条通过 |
| vitest 界面全量（`--project ui`） | 1163 个文件，13283 条通过，6 条跳过 |
| vitest Electron 全量（`--project electron`） | 4957 条通过，25 条跳过，1 条失败，另有 2 个文件起不来（见下） |

和本票无关的本机失败：

- `tests/apex_overlay/test_desktop_e2e_lanes.py` 一条：重放 CI 步骤时用的是 macOS 自带的 bash 3.2，没有 `mapfile`。
- Electron：`app-icon.test.ts`、`window-below.test.ts` 要真的 Electron 程序，本机没装，起不来；`packaged-runtime.test.ts` 有一条在全量负载下 5 秒超时，单独跑 37 条全过。
- 单进程一次跑完整个 `tests/apex_overlay` 时，`test_im_launch_profile_seam.py::test_reload_env_cannot_take_them_away` 会因为前面别的测试文件留下的状态失败；单独跑、按 CI 逐文件隔离跑都通过。

### 2026-12-07 重跑（去掉价格监控之后）

| 跑了什么 | 结果 |
|---|---|
| 三个 Python 测试文件（插件、接缝、中文不变成时间） | 58 条通过（24 + 14 + 20） |
| `tests/apex_overlay/test_discovery_import_deadlock.py`（接缝登记） | 12 条通过 |
| vitest：`src/app/cron/`、`src/store/suggestion-providers/` | 16 个文件，210 条通过 |
| vitest：`electron/apex-managed.test.ts` | 112 条通过 |
| `ruff check`（改动的 Python 文件）、eslint（改动的 3 个桌面端文件） | 通过；0 错误 0 提醒 |
| 反向验证：把价格监控模板放回插件 | 插件测试 6 条变红，还原后 24 条通过 |

## 没有验证的

- 没有跑打包产物，没有在真实桌面应用里点过「选择模板」；截图来自渲染预览（见「截图」）。
- 没有用真实账号和模型跑过任何一个模板：模型会不会照提示词调工具、抖音链接能不能读到、`[SILENT]` 时是否真的不打扰，都没有实测。
- `/blueprint <模板>` 不带值时，只验证了发给模型的那段话里有「continuity=true」，没验证模型照做。
- 中文触发只在单元测试里验证，没有在真实输入框里打字试过。
- 没在 Linux CI 上跑过（推送后才会跑）；Windows 上没跑过任何测试。

## 截图

截图来自渲染预览（真实组件 + 假数据），不是打包产物；打包验收等下一次 Desktop 候选包。

- [1-cron-template-picker-product.jpg](screenshots/1-cron-template-picker-product.jpg)：产品模式，定时运行 › 新建定时任务，「选择模板」展开：只有「自定义」和 3 个 APEX 模板（每天 3 个选题、对标账号更新提醒、每周数据复盘）；假数据里另有 3 个上游模板，没有出现。2026-12-07 去掉价格监控后重拍，假数据由改后的插件生成。
- [2-cron-template-picker-developer.jpg](screenshots/2-cron-template-picker-developer.jpg)：同一份假数据，开发者模式：上游的「晨间简报」「每周回顾」「价格与库存监测」排在 3 个 APEX 模板前面。2026-12-07 重拍。
- [3-peer-account-updates-form.jpg](screenshots/3-peer-account-updates-form.jpg)：选「对标账号更新提醒」后的表单，多行的「对标账号主页链接」里填了两条抖音主页链接（一条短链、一条长链），下面是「每天几点检查」和「结果发到哪里」。
- [4-composer-daily-topics-schedule-pill.jpg](screenshots/4-composer-daily-topics-schedule-pill.jpg)：产品模式的对话输入框里打了「每天早上 9 点给我 3 个选题」，输入框上方出现「定时执行」按钮。

截图暴露、已在本票修掉的一处（第 3 张是修完后重拍的）：时间栏下的提示原来是「24 小时制，比如 20:00」，可 Desktop 的时间框按系统的时钟格式显示，英文系统上是「08:00 PM」，两句对不上。提示改成「比如 20:00」（英文 "e.g. 20:00"）；新测试 `test_a_time_field_gives_an_example_and_names_no_clock_format`，换回旧提示会变红。

截图里看到、不是本票引入的（在 PR 的「待 Kael 决定」里）：
- 新建定时任务对话框的说明是「排程一个提示词以自动运行。使用 cron 语法或类似"每 15 分钟"的自然语言。」，「自定义」表单直接显示 `0 9 * * *`。
- 投递选项写「助理对话 (默认)」：用的是「助理」，括号是半角。
- 页面标题是「定时任务」「自动化执行」，设置里的入口叫「定时运行」。
- 「定时执行」按钮的提示用了带空格的英文破折号。
- 对话还没有会话 id 时（第一次发消息之前），「定时执行」按钮不出现：按钮的提议按会话 id 存放，空 id 读不到。这是上游原有的机制；产品模式的主线程建好以后都有 id。

