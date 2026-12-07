# hc-1319 验收记录：产品模式里也能打开「快速输入」

2026-12-04，Mac arm64，fork 分支 `claude/hc-1319-quick-entry-product-settings`。
叠在 #652（`claude/hc-1318-upstream-v0236-sync`，`708f4bc9db`）上，必须在 #652 之后合并。

## 结论

- 产品模式（单线对话开着、没开开发者模式）下，设置 › 外观 多了一节「快速输入」：
  一句说明，加上原来只在 高级 里的两行（开关、快捷键），以及快捷键被别的应用占用或格式不对时的那行提示。
- 默认仍是关。主进程、默认快捷键（`CommandOrControl+Shift+Space`）、设置存在哪里都没动；
  这里的开关和快捷键框就是 高级 里那个组件（`QuickEntrySettings`），走同一个保存入口 `window.hermesDesktop.quickEntry.setSettings`。
- 开发者模式、单线对话开关关着时都不变：只有 高级 有这两行，外观 没有。哪一页都不会出现两次。
- 验证范围：单元测试、身份测试、浏览器预览壳截图。没有打包，没有在真窗口里按全局快捷键（见文末「没有验证的」）。

## 用户看到的变化

之前：hc-1109 把 高级 收进开发者模式后，产品模式里找不到快速输入的开关。
要打开它，得先在 外观 打开开发者模式，再去 高级 打开，最后把开发者模式关回去。

现在：设置 › 外观，「内嵌预览」下面、「宠物」上面：

- 小标题「快速输入」（键盘图标）；
- 一句说明：「在任何界面按快捷键，随手把一句话发给助手，回复会出现在你们的对话里。」
- 开关「快速输入」（默认关）和「快速输入快捷键」输入框；框下面按状态显示
  「快捷键已生效。」「这个快捷键已被别的应用占用，请换一个。」「快捷键格式不对，至少要带一个修饰键。」

截图来自浏览器预览壳（真的 SettingsView 和 外观 页，单线对话开着；壳提供的快速输入接口是模拟的），不是打包产物：

| 默认关 | 打开后 | 快捷键被占用 |
|---|---|---|
| ![默认关](screenshots/1-product-off.jpg) | ![打开后](screenshots/2-product-on.jpg) | ![快捷键被占用](screenshots/3-product-taken.jpg) |

## 做了的决定

1. **放在 外观，不放 个性化。** 外观 放的是这台电脑的偏好：语言、主题、缩放、开发者模式、内嵌预览、宠物。
   快速输入的开关和快捷键也由主进程存在这台电脑上，对所有助手都生效。
   个性化 放的是助手本身：创作者档案、性格、SOUL.md。
2. **小标题直接用开关的名字「快速输入」**（`enabledTitle`），不新造词，所以小标题和开关那一行同名。
   新文案只有说明那一句 `productIntro`：zh、zh-hant、en、ar 都写了，ja 按这个文案模块的惯例回落到 en。
3. **新代码放在新文件** `src/app/settings/product-quick-entry.tsx`。
   上游文件 `appearance-settings.tsx` 只加了一个 import、一行 `ApexNodes hc-1319` 注释、一行 JSX。
   `AppearanceSettings` 已经超过函数长度目标（462 行，只许不涨），所以同时删掉一个空行，抵消新增的那一行。
   不抵消的话，`scripts/check --only health --base 708f4bc9db` 报 1 个 blocking（实测过）。

## 出口清单（硬规则 12）

决定「快速输入显示在哪」的地方：

| 位置 | 结论 |
|---|---|
| `app/settings/appearance-settings.tsx`（外观 页） | 已改：插入 `<ProductQuickEntrySection />` |
| `app/settings/product-quick-entry.tsx`（新） | 已改：只在产品模式、且壳有快速输入接口时渲染，其他情况什么都不画 |
| `app/settings/config-settings.tsx`（高级 页） | 行为未改，只补注释：开发者模式、单线对话开关关着时仍在这里显示 |
| `app/settings/quick-entry-settings.tsx`（两行本身） | 已查，无需改：没有快速输入接口（旧壳、浏览器）时自己不渲染，外观 那一节同样不渲染 |
| `app/settings/product-settings.ts`（产品模式保留哪些 tab） | 已查，无需改：两套保留列表都有 `config:appearance`，高级 照旧折叠；只更新头注释 |
| `app/settings/index.tsx`（不在保留列表里的 tab 落到 个性化） | 已查，无需改：产品模式打开 高级 仍落到 个性化 |
| `app/shell/product-fold.ts` / `settingsRowFolded`（⌘K 折叠） | 已查，无需改：⌘K 里没有指向快速输入的行（见下） |
| `app/settings/settings-multi-bot.tsx`（多助手页头） | 已查，未改：页头写「X 的设置」，见「顺手发现」 |

进入这个设置的路：

| 路 | 结论 |
|---|---|
| 设置侧栏 | 已改：产品模式 外观 → 新的一节；开发者模式 高级 → 未改 |
| ⌘K | 已查，无需改：两种模式下搜「快速输入」「快捷键」「quick」「输入」「外观」，没有一行指向快速输入（「快捷键」只命中「语音快捷键」）。产品模式保留的「外观」一行现在通往有这两行的页面 |
| 深链 `hermes://open/settings?tab=…`、`apexnodes://open/settings?tab=…`（`lib/hermes-open-target.ts` → `/settings?tab=…`） | 已查，无需改：`tab=config:appearance` 直达新的一节；产品模式下 `tab=config:advanced` 仍落到 个性化（整个 高级 的链接，不只是快速输入）。外观 的 `?setting=`（`APPEARANCE_SEARCH_TARGETS`）和 高级 的 `?field=`（引擎配置项）都没有快速输入的 id |
| 小贴士 `lib/tips/` | 已查，无需改：没有提到快速输入 |
| 新手引导 `components/onboarding`、`components/onboarding-chat` | 已查，无需改：没有提到快速输入 |
| 键盘快捷键页 `keybind-settings.tsx`（开发者模式） | 已查，无需改：不列快速输入的快捷键 |
| 应用菜单 / 托盘（`electron/main.ts`） | 已查，无需改：没有快速输入的菜单项 |
| 快速输入小窗（`app/quick-entry/`） | 已查，无需改：没有通往设置的链接 |

## 测试

新增 `src/app/settings/product-quick-entry.test.tsx`（11 条，渲染真的 SettingsView、外观、高级；只模拟壳的快速输入接口）：

- 表驱动 6 条：{产品模式, 开发者模式, 单线对话开关关} × {外观, 高级}，数开关「快速输入」、输入框「快速输入快捷键」、说明句各出现几次。
  产品模式只在 外观 各 1 个、高级 落到 个性化；另外两种只在 高级 各 1 个、外观 里 0 个。
  每条先等本页一定有的一行（外观「开发者模式」/ 高级「Keep computer awake」/ 个性化），确认页面渲染完了再数。
- 产品模式 外观：默认关，点开关调用 `setSettings({ enabled: true })`，开关变成开、出现「快捷键已生效。」；
  改快捷键提交 `setSettings({ shortcut: 'Alt+Space' })`；被占用、格式不对各显示对应那一行；
  壳没有快速输入接口时，连小标题都不出现。

`src/quick-entry-identity.test.tsx` 加了产品模式 外观 这一节的身份检查（zh、zh-hant）：
有小标题和说明，没有英文单词，没有 Hermes。原有的「每条文案都有中文」检查自动覆盖新加的 `productIntro`。

跑过的命令（`apps/desktop`，Node 26.12.1，`TZ=UTC`）：

| 命令 | 结果 |
|---|---|
| `vitest run src/app/settings/product-quick-entry.test.tsx src/quick-entry-identity.test.tsx` | 2 个文件，31 条通过 |
| `vitest run src/app/settings/ src/*identity*.test.tsx src/settings-fold-exits.test.tsx src/multi-bot-exits.test.tsx`（设置目录 54 个文件 + 身份测试 41 个 + 两个出口测试） | 97 个文件，1270 条通过，6 条跳过 |
| 其余带身份金标的测试（`first-launch-identity`、`data.identity`、`bot-open-focus-identity` 和所有读 `src/__identity__` 的测试） | 18 个文件，369 条通过；金标文件没有变化 |
| 快速输入相关的其他测试（`src/app/quick-entry/`、`store/quick-entry`、`electron/quick-entry*`、`use-multi-bot-shell`、`composer-gate`） | 8 个文件，143 条通过 |
| `npm run typecheck` 的四步（`tsc -b tsconfig.electron.json --force` 等） | 全部退出 0 |
| `eslint`、`prettier --check`（改动的 7 个文件） | 通过 |
| 仓库根目录 `scripts/check --base 708f4bc9db` | 22 项通过（health：7 个文件，0 blocking） |

## 反向验证

每次只注入一处故障，跑上面两个测试文件，看到变红后还原（脚本先断言注入点恰好命中 1 次）：

| 注入 | 变红的测试 |
|---|---|
| R1 外观 去掉 `<ProductQuickEntrySection />` | 5 条：表里「产品模式 × 外观」（期望 1 个开关，实际 0），以及产品模式 外观 的 4 条（等不到这两行） |
| R2 新的一节不看模式（开发者模式、开关关着时也在 外观 显示） | 2 条：「开发者模式 × 外观」「开关关 × 外观」 |
| R3 新的一节不看壳有没有快速输入接口 | 1 条：「壳没有快速输入时不出现小标题」 |
| R4 开关不再保存 | 1 条：「默认关，点开关走壳保存」 |
| R5 高级 去掉 `<QuickEntrySettings />` | 2 条：「开发者模式 × 高级」「开关关 × 高级」 |
| R6 `productIntro` 的 zh 留成英文 | 5 条：身份测试「zh 文案是中文」「产品模式 外观 在 zh 没有英文」，以及 3 条按中文说明句找元素的测试 |
| R7 小标题写死英文 `"Quick Entry"` | 2 条：身份测试「产品模式 外观 没有英文」的 zh、zh-hant |

## 顺手发现、没有改的

- **小窗的「发到」选择框**：产品模式下小窗仍显示「发到：当前会话 / 新建会话 / 最近的会话」，
  但单线对话里这句话总是进那一条对话，选什么都不管用（`app/single-thread/quick-entry.ts`）。「新建会话」也和「只有一条对话」矛盾。
  改它要让小窗知道是不是产品模式（小窗没有 I18nProvider，也不连引擎，靠 localStorage 拿语言），超出本票。
- **快捷键框用的是 Electron 的写法** `CommandOrControl+Shift+Space`，说明文字要用户照着写「修饰键」。
  对普通用户偏技术；更好的做法是录制按键。本票按要求不动快捷键和它的输入方式。
- **多助手时 外观 的页头写「X 的设置」**（`settings-multi-bot.tsx`，只有 账号、套餐、用量 不写名字），
  可 外观 上的东西（语言、主题、缩放、开发者模式，现在加上快速输入）都是整台电脑的。这是 外观 原来就有的问题。
- **产品模式 外观 在中文下还有英文**：主题卡片的说明（如 Nous 的「Claude-style gray-white neutrals…」）；
  Message Bubble、Intro Splash、App Actions（zh 缺这几个键，回落到 en）；搜主题市场时的「From the VS Code Marketplace」（写死在 `appearance-settings.tsx`）。
  外观 这一页不分模式，所以产品模式也看得到。与本票无关，没有动。
- **小标题和开关同名「快速输入」**：见「做了的决定」第 2 条。

## 没有验证的

- 没有打包，也没有在 Electron 开发构建里打开设置；截图来自浏览器预览壳，壳的快速输入接口是模拟的。
- 没有真按全局快捷键唤出小窗，也没有真的让别的应用占住快捷键；「被占用」那一行是模拟状态下渲染出来的。
- 开发者模式 高级 页在预览壳里一直停在骨架屏（壳不提供引擎配置），只靠单元测试（模拟 `@/hermes`）确认它仍显示这两行。
- Windows、ja、ar 没有看过画面；ar 的说明句没有请懂阿拉伯语的人看过。
- 多助手同时开着时只读了代码，没有渲染验证页头。
