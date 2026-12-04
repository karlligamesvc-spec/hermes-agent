# hc-1324 — 产品模式收起开发者页面的剩余入口

## 范围

只在 `$singleThreadMode` 开（单线开关开、且不是开发者模式）时生效。开发者模式和开关关闭的行为、文字都不变：新测试对这两种模式逐条断言「和以前一样」，`fold-projects/route-table.json` 这份开关关闭 + 开发者模式的路由表 golden 没有变。

hc-1085 已经收起了开发者页面的 ⌘K 导航行（`nav-skills` 等）和快捷键。这张票收的是 hc-1085 漏掉的入口，以及兜底：开发者页面的路由本身在产品模式转回对话，和 hc-1070 / hc-1123 / hc-1129 收「沉浸式分析」「项目」「工作流」「交付物」的做法一样。

开发者页面指：能力（`/skills`，技能、工具集、MCP、插件四个 tab）、消息平台（`/messaging`）、记忆图谱（`/starmap`）、配置档案（`/profiles`）、代理（`/agents`）、导入会话（`/session-import`）、Webhooks（`/webhooks`）。

## 改了什么

| 入口 | 改之前（产品模式） | 改之后（产品模式） | 代码 |
|---|---|---|---|
| ⌘K 搜「skills / tools / mcp / plugin」出来的四行「技能与工具: 技能 / 工具集 / MCP / 插件」（`cap-*`） | 打开能力页对应 tab | 不列出 | `app/shell/product-fold.ts` `FOLDED_ROWS` |
| ⌘K 搜 MCP 服务器名出来的行（`mcp-<名字>`） | 打开能力 › MCP 并选中该服务器 | 不列出 | `product-fold.ts` `FOLDED_ROW_PREFIXES` |
| ⌘K 搜插件名出来的行（`sp-plugin:*`，来自设置搜索） | 打开能力 › 插件并选中该插件 | 不列出 | 同上 |
| ⌘K 粘贴一个文件夹路径出来的「以项目方式打开」（`open-folder-<路径>`） | 新建项目并开一个工作会话 | 不列出。它是已收起的「Open folder as project」（⌘O）的孪生行 | 同上 |
| `/journey` 和别名 `/learning`、`/memory-graph` | 打开记忆图谱；`/` 弹出列表和 `/help` 里都列着 | 不打开任何东西，回一句「记住的内容在「设置 › 记忆」里看。」（繁中、英文同义，ja、ar 和这个模块的其他文案一样显示英文）；`/` 列表和 `/help` 不再列出 | `lib/desktop-slash-commands.ts`，文案在 `i18n/single-thread.ts` |
| 7 个开发者路由本身：`hermes://open/...` 深链、通知、插件 `host.navigate`、前进后退、MCP / 插件安装后的跳转 | 页面或浮层照常打开 | 转回 `/`，也就是那一条对话；浮层连跳转前的一帧都不挂载 | `app/contrib/surfaces.tsx` 的 `ProductRouteGate`；`app/shell/hooks/use-overlay-routing.ts` |
| 设置旧链接 `/settings?tab=mcp`、`?tab=plugins`（这两个 tab 搬去了能力页） | 跳到能力页 | 留在设置，落在「个性化」，和 hc-1109 对其他没保留的 tab 一样 | `app/settings/index.tsx` |
| 开发者模式里停靠在对话旁边的能力 / 消息平台页面卡片（存了下来） | 切到产品模式后还在对话旁边 | 不显示；存的卡片不动，回到开发者模式重新出现（停靠在默认的右边） | `app/chat/route-tile.tsx` |

## 出口清单（硬规则 12）

数法：⌘K 在产品模式能列出的每一行都点一遍看落点（`src/dev-pages-fold-exits.test.tsx`，种子见文件）；源码里每一处写开发者路由（常量或字面量）的地方逐个归类，同一个测试文件里有普查表（25 处），新增一处不归类就红；斜杠命令按 `desktop-slash-commands.ts` 的命令表逐条看 surface 是不是打开开发者页面；深链和插件导航没法枚举，统一靠路由闸兜底。

### 改了的

见上表。

### 查过、不改的

| 出口 | 为什么不改 |
|---|---|
| ⌘K `nav-skills`、`nav-messaging`、`nav-profiles`、`nav-agents`、`nav-starmap`、`session-import`、`cc-sessions`、`cc-system`、`cc-restart-gateway` | hc-1085 已收起 |
| 快捷键 `nav.skills`、`nav.messaging`、`nav.profiles`、`nav.agents`、`nav.cron` | hc-1085 已在产品模式失效 |
| ⌘K `cc-usage`（用量）、`cc-desktop-update`（检查更新，落在指挥中心「系统」一节）、`nav.commandCenter` 快捷键 | 指挥中心不算开发者页面：产品模式用它看用量、检查更新。它里面的「会话」「系统」「维护」分区要不要收，待 Kael 定（见文末） |
| `/cron`（定时运行） | 产品模式的账户菜单和设置 › 助手与记录有入口，是产品页面。⌘K `nav-cron` 和快捷键已由 hc-1085 收起，这次不动 |
| `/artifacts`（产物）、`/im-entry`、`/assistant`、`/history`、`/profile`、`/search`、`/tasks`、`/settings` | 产品页面 |
| 用户装的插件自己注册的页面、⌘K 行（例如默认关闭的 Kanban） | 用户自己装的，照 hc-1085 的口径保留 |
| `/skills` 斜杠命令 | 不打开页面，只回一句说明（hc-911 的 `settings` 原因）。说明文字是英文且提到侧边栏，产品模式下不准确，属于文案问题，没在这次改 |
| `/yolo`、`/profile`、`/pet`、`/hatch`、`/help` 等其他斜杠命令 | 不打开开发者页面 |
| 状态栏的代理、Webhooks、定时任务项 | 产品模式的状态栏只留审批和版本两项（hc-1015） |
| 输入框上方状态堆叠里子代理组的「Agents」按钮 | 只在没有会话的堆叠里画，而没有会话就没有子代理；有会话时子代理开自己的窗口，不去 `/agents` |
| 开发者侧边栏的配置档案菜单、旧侧边栏导航（`business-workspace.ts` 的回滚契约） | 产品模式用单线侧边栏，不挂载 |
| `DesktopController` 里的 `openAgents` | 没有挂载 |
| 记住的路由（冷启动恢复） | hc-1014 起产品模式不恢复记住的路由，浮层从来不恢复；就算恢复到了，路由闸也会转回 |
| MCP 安装深链对话框、插件安装对话框本身 | 是安装流程，不是页面。装完以后的跳转落在能力页，现在被路由闸转回对话。要不要在产品模式收起这两个对话框，待 Kael 定 |
| `use-route-resume.ts` 里的 `/skills`、`/messaging` | 不是入口：防止在这些页面上刷新时去恢复会话 |
| Kanban 插件 API 里的 `/profiles` | 是接口路径，不是路由 |
| Electron 菜单、托盘 | 没有通往这些页面的项 |

## 测试

| 文件 | 断言 |
|---|---|
| `src/dev-pages-fold-exits.test.tsx` | 产品模式下 ⌘K 每个种子列出的每一行都点一遍，没有一行落在开发者页面，也没有一行以项目方式打开文件夹；开发者模式和开关关闭时同样的种子能到达每个开发者页面（证明检查看得见）；源码普查表 |
| `src/app/contrib/surfaces.test.tsx` | 真 `ChatRoutesSurface`：产品模式冷启动在 7 个路由（含 `?tab=mcp&server=`、大写）都转回 `/`；之后导航过去也转回；开发者模式下打开着能力 / 消息平台页再关掉开发者模式会转回；开关关闭和开发者模式下 7 个路由照常 |
| `src/app/shell/hooks/use-overlay-routing.test.tsx` | 产品模式下 5 个开发者浮层的开关恒为关；开发者模式和开关关闭时照常打开；切换模式时跟着变；设置、个人资料、指挥中心照常 |
| `src/lib/desktop-slash-commands.test.ts` | 产品模式下 `/journey`、`/JOURNEY`、`/journey last week` 和两个别名不可执行，不在 `/` 列表和 `/help` 里；zh、zh-hant、en、ja 各回对应的提示（ja 是英文）；开发者模式和开关关闭照旧 |
| `src/app/session/hooks/use-prompt-actions/journey-product.test.tsx` | 真 `usePromptActions`：产品模式输入 `/journey`、`/memory-graph`、`/learning`，不打开记忆图谱、不打后端，对话里出现提示（提示文字在测试里写死，不读文案模块）；开发者模式和开关关闭照常打开记忆图谱 |
| `src/app/settings/product-settings.test.tsx` | 产品模式下 `/settings?tab=mcp`、`?tab=mcp&server=`、`?tab=plugins&plugin=` 留在设置的个性化；开发者模式和开关关闭仍跳能力页 |
| `src/app/chat/route-tile.test.tsx` | 产品模式下能力、消息平台卡片不注册，产物和插件页卡片保留，存的卡片不变；切换模式时拿走、放回 |

## 先红后绿

先写测试、后修。记录用的是最终版测试：把这次改的 9 个源码文件退回 base（`a7457cc935`，#652 的 head），测试文件和 golden 保持提交时的样子，跑下面 8 个测试文件。

旧代码上 8 个文件全红：49 条失败，225 条通过。开发者模式、开关关闭「和以前一样」的用例都在通过的 225 条里。

| 文件 | 失败 | 红的原因 |
|---|---|---|
| `src/dev-pages-fold-exits.test.tsx` | 1 | 产品模式 ⌘K 点遍每一行，12 次落到开发者页面（9 个不同的行，同一行被两个搜索词各列出一次就算两次）：「技能与工具: 技能 / 工具集 / MCP / 插件」到 `/skills?tab=…`；MCP 服务器 `demo-server` 到 `/skills?tab=mcp&server=demo-server`；Demo plugin、Bots、Kanban、Radio 四个插件行到 `/skills?tab=plugins&plugin=…` |
| `src/app/contrib/surfaces.test.tsx` | 19 | 7 个开发者路由在产品模式照常打开 |
| `src/lib/desktop-slash-commands.test.ts` | 10 | `/journey` 和别名在产品模式可执行，`/` 列表和 `/help` 里也有 |
| `src/app/shell/hooks/use-overlay-routing.test.tsx` | 8 | 5 个开发者浮层在产品模式照常打开 |
| `src/app/session/hooks/use-prompt-actions/journey-product.test.tsx` | 3 | 三个命令都打开了记忆图谱 |
| `src/app/settings/product-settings.test.tsx` | 3 | 设置旧链接跳到了能力页 |
| `src/settings-fold-identity.test.tsx` | 3 | 产品模式三份设置 golden 的两项落点，见「身份层 golden」 |
| `src/app/chat/route-tile.test.tsx` | 2 | 能力、消息平台页面卡片在产品模式还挂在对话旁边 |

「以项目方式打开」那一行这里看不到：同一个用例里前一条断言（开发者页面）已经失败，后一条「没有以项目方式打开文件夹」没有机会跑。反向验证 R4 单独证明它。

修复后这 8 个文件全绿；UI 全量也全绿，见「门禁」。

## 反向验证（硬规则 14）

每次只撤掉修复里的一处，或者注入一个新出口。改之前先断言要替换的那段原文在文件里恰好出现 1 次，然后跑守它的测试文件，跑完把文件还原。全部跑完，工作树里只剩这份 README 没提交。

| # | 撤掉什么 | 哪条变红 |
|---|---|---|
| R1 | `product-fold.ts`：从 `FOLDED_ROWS` 删掉四个 `cap-*` | `dev-pages-fold-exits.test.tsx` 的「opens no developer page and no folder as a project」，列出「技能与工具: 技能 / 工具集 / MCP / 插件」落到 `/skills?tab=…` |
| R2 | `product-fold.ts`：删掉前缀 `'mcp-'` | 同一条，列出 `demo-server` 落到 `/skills?tab=mcp&server=demo-server` |
| R3 | `product-fold.ts`：删掉前缀 `'sp-plugin:'` | 同一条，列出 Demo plugin、Bots、Kanban、Radio 落到 `/skills?tab=plugins&plugin=…` |
| R4 | `product-fold.ts`：删掉前缀 `'open-folder-'` | 同一条，`openFolderAsProject` 被调用 1 次 |
| R5 | `desktop-slash-commands.ts`：`resolveDesktopCommand` 不看产品模式 | `journey-product.test.tsx` 3 条（三个命令都打开了记忆图谱）；`desktop-slash-commands.test.ts` 10 条（`/journey`、`/JOURNEY`、`/journey last week`、`/learning`、`/memory-graph` 可执行；`/help` 列出它；zh、zh-hant、en、ja 都没有提示） |
| R6 | `surfaces.tsx`：`/skills` 去掉 `ProductRouteGate` | `surfaces.test.tsx` 6 条：冷启动 `/skills`、`/SKILLS`、`/skills?tab=mcp&server=demo-server`；之后再导航到 `/skills`、`/skills?tab=mcp&server=demo-server`；开发者模式开着页面、再关掉 |
| R7 | `surfaces.tsx`：`/messaging` 去掉 `ProductRouteGate` | `surfaces.test.tsx` 3 条：冷启动、之后导航、关掉开发者模式 |
| R8 | `surfaces.tsx`：5 个浮层路由退回 `element={null}`，`/session-import` 退回由 `:sessionId` 接住 | `surfaces.test.tsx` 10 条：`/agents`、`/profiles`、`/session-import`、`/starmap`、`/webhooks` 的冷启动和之后导航 |
| R9 | `use-overlay-routing.ts`：产品模式也打开开发者浮层 | `use-overlay-routing.test.tsx` 6 条：5 个浮层各 1 条（连路由转回前那一帧也不打开），切换模式 1 条 |
| R10 | `settings/index.tsx`：产品模式也把旧链接跳去能力页 | `product-settings.test.tsx` 3 条；`settings-fold-identity.test.tsx` 产品模式 3 条（golden） |
| R11 | `route-tile.tsx`：产品模式也挂出全部卡片 | `route-tile.test.tsx` 2 条 |
| R12 | 注入一个没归类的新出口：`route-tile.tsx` 里多写一个 `'/starmap'` | `dev-pages-fold-exits.test.tsx` 的普查「census: every route into a developer page › is placed」，多出 `app/chat/route-tile.tsx → /starmap` |
| R13 | `wiring.tsx`：导入会话浮层改回自己比 `currentView === 'session-import'` | 没有一条变红：整个 UI 项目 1164 个文件、13270 条照样通过。没有测试渲染 `ContribWiring`，这一行没被钉住；坏了的后果是产品模式打开 `/session-import` 时导入会话浮层先挂载一帧（连同它挂载时做的事），再随路由转回关掉；落点仍由 R8（路由转回）钉住，hook 那一半由 R9 钉住。见「没做的」 |

## 身份层 golden

变了的只有 `src/__identity__/settings-fold/tabs-product-{apex,own-key,tier}.json`（`settings-fold-identity.test.tsx` 录的产品模式设置浮层：每个 tab 的落点、页面和侧栏）。三份各变两项，只变 `location`：

- `/settings?tab=mcp`：`/skills?tab=mcp` 改为 `/settings?tab=mcp`
- `/settings?tab=plugins&plugin=demo`：`/skills?tab=plugins&plugin=demo` 改为 `/settings?tab=plugins&plugin=demo`

`page`（`personalization-view`）和 `rail` 都没变：以前也是先画出个性化、再被跳去能力页，现在留在原地。这是本票有意的改动（产品模式没有能力页），用 `vitest -u` 重录。

没变的：

- `settings-fold/` 里开发者模式、开关关闭的 golden（`tabs-developer-*`、`tabs-switch-off-*` 等），一个字节没变。
- `palette/{developer,product,switch-off}.json`（⌘K 不输入搜索词时的全部行）：`cap-*`、MCP 服务器、插件这些行只在搜索时出现，不在这份 golden 里；产品版本来就没有「技能与工具」导航行（hc-1085）。
- `fold-projects/route-table.json`（开关关闭和开发者模式的路由表）和 `src/identity-layer.test.tsx` 不涉及这些行。

`-u` 那次跑的是整个 UI 项目，只更新了上面 3 份快照，没有别的快照被写。

## 门禁

- UI 全量（`vitest run --project ui`）：1164 个文件，13270 条通过，6 条 skip。跑过两次：一次在修复并重录 golden 之后；一次是反向验证 R13，用的就是提交的代码，只多了 `wiring.tsx` 那一行注入（没有测试看得到它）。
- 最后一个提交只动排版：用 Prettier 排了本 PR 自己写的、原本不合 Prettier 的三处（两个新测试文件，和 `desktop-slash-commands.ts` 新加的联合类型），再在 `journey-product.test.tsx` 补一个空行（eslint 的 `padding-line-between-statements`），并更新这一节。别的文件里原本就不合 Prettier 的行没动。排完重跑了这三个文件对应的测试和 `check:lint`。
- `pnpm run check:lint` 的三步：`typecheck`、`typecheck:e2e`、`lint`。lint 0 error；483 条 warning 都是存量，本 PR 改动的行上没有。
- 代码健康棘轮（`scripts/code_health --base a7457cc935`）：16 个文件，0 blocking，0 advisory。`ContribWiring` 已经超过函数长度目标（只许不涨），`wiring.tsx` 多解构一个 `sessionImportOpen`，同时删掉一个空行抵消。

## 没做的

- 没跑打包产物，也没有在真实 Electron 里点一遍：验证全部在组件和 hook 层，用的是真的 `CommandPalette`（含真实的核心贡献和内置插件）、真的 `ChatRoutesSurface`、真的 `usePromptActions`。
- `app/contrib/wiring.tsx` 改成读 hook 给的 `sessionImportOpen`（以前自己比 `currentView === 'session-import'`），这一行没有测试直接钉住：`ContribWiring` 没有能单独渲染的测试架子。兜底的是两层：hook 的测试钉住产品模式下 `sessionImportOpen` 恒为关，`surfaces.test.tsx` 钉住 `/session-import` 在产品模式转回 `/`。
- 没写 PD 表。

## 待 Kael 定

1. 指挥中心在产品模式能从「用量」「检查更新」和快捷键 `nav.commandCenter` 进去，里面还有「会话」「系统」「维护」分区。要不要在产品模式只留用量和更新？
2. MCP 安装深链和插件安装对话框在产品模式还会弹出，装完以后落回对话。要不要在产品模式整个不接这两种深链？
3. `/skills` 斜杠命令在产品模式回的是英文「managed from the desktop sidebar」，产品侧边栏里并没有。要不要也改成一句中文提示？
