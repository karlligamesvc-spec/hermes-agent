# hc-1349 产品模式策略表：QA 记录

## 要验证的

产品模式(单线对话开关开、开发者模式关)显示什么，由 `src/app/shell/product-policy.ts` 这一张表决定。优先级只有一条：

    显示(key) = 本窗口的临时查看 ?? 产品模式的策略 ?? 用户自己的设置

PD 验收(F 列)逐条对应:

| # | 验收 | 证据 |
|---|---|---|
| ① | 产品模式显示什么只由策略表决定，原来各管一摊的 4 个文件改读这张表 | `product-fold.ts`、`product-mode-gate.ts`、`product-settings.ts`、`product-route-gate.tsx` 改读表;孪生入口 `use-overlay-routing.ts` 和斜杠命令的收起(`desktop-slash-commands.ts`)也改读表。`census.json`(第一个提交，在 fork main 上录下)在开关关着时逐字节不变 |
| ② | 守卫测试只钉这张表，身份层守卫通过 | `table.json` 是表的唯一钉子(`product-policy.test.ts`);`identity-layer.test.tsx` 和全部 `*-identity.test.tsx` 通过 |
| ③ | 切到开发者模式再切回来，用户自己的偏好不丢 | `product-policy.test.ts`「the user’s own survives …」:来回一趟，会话行显示项、推理默认收起、状态栏开关都不变;途中只写了开发者模式自己的开关 |
| ④ | 临时查看只在本次会话有效 | `product-policy.test.ts`「the session layer」:不写存储、不动开发者模式、换模式即结束、新窗口(重新加载模块)从策略开始;打包产物上重启后恢复(见下) |
| ⑤ | 打包产物在全新空环境走真实首启 | 见「打包产物首启验收」 |

## census:改之前和改之后决定一样

`src/__identity__/product-policy/census.tsx` 只用 fork main 已有的接口，在 4 种模式(开关关、开关关 + 开发者视图、开发者模式、产品模式)× 32 种布局 × 两种账户下，记录：收起的控件、失效的快捷键、⌘K 被收起的行、标题栏按钮数、Settings 的 tab 和 rail、被扣住的插件贡献、插件面板可见性、8 个路由的浮层开关、运行抽屉的落点。第一个提交在 fork main(`ded15f7da3`)上录下 `census.json`(两次录、`TZ=UTC` 各一次，逐字节相同)，第二个提交起它一个字节都没变。
## 反向验证(硬规则 14)

每一条：把一处修复撤掉或注入一个故障，先断言要改的那段原文在文件里恰好出现一次(落地断言，没命中就不跑),跑测试，记下哪些变红，再从 git 恢复并确认工作区干净。脚本在 CI=true 下跑，不会顺手改写 golden。

第一轮(10 个测试文件，239 条;基线 0 失败):

| # | 撤掉 / 注入什么 | 变红 | 哪些测试变红 |
|---|---|---|---|
| R1 | 删掉 resolvePolicy 里「临时查看优先」那一层 | 5/239 | `developer-view-row.test.ts` (1); `product-policy.test.ts` (4) |
| R2 | 删掉「不在产品模式就用用户自己的」那一层(策略漏到开发者模式和开关关) | 42/239 | `product-policy-census.test.tsx` (1); `product-mode-gate.test.tsx` (11); `developer-view-row.test.ts` (2); `product-fold.test.tsx` (11); `product-policy.test.ts` (4); `product-settings.test.tsx` (13) |
| R3 | product-fold 不读表，永远什么都不收 | 18/239 | `product-policy-census.test.tsx` (1); `product-fold.test.tsx` (15); `product-policy.test.ts` (2) |
| R4 | product-settings 不读表(当成不在产品模式) | 49/239 | `product-policy-census.test.tsx` (1); `product-policy.test.ts` (1); `product-settings.test.tsx` (47) |
| R5 | 插件闸不读表：被扣住的贡献照样注册 | 11/239 | `product-policy-census.test.tsx` (1); `product-mode-gate.test.tsx` (10) |
| R5b | 插件面板可见性不读表：被扣住的面板算在屏上 | 4/239 | `product-policy-census.test.tsx` (1); `product-mode-gate.test.tsx` (3) |
| R6 | 路由闸不读表：开发者页面永远开着 | 1/239 | `product-policy-census.test.tsx` (1) |
| R7 | 覆盖层孪生入口 use-overlay-routing 不读表 | 1/239 | `product-policy-census.test.tsx` (1) |
| R8 | 想法显示退回只看「是不是产品模式」(不读表的 thoughts) | 1/239 | `single-thread-chat.test.tsx` (1) |
| R9 | 会话行显示项永远用用户自己的(不读表) | 2/239 | `product-policy.test.ts` (2) |
| R10 | 临时查看写进 localStorage | 2/239 | `product-policy.test.ts` (2) |
| R11 | 删掉「换模式就结束临时查看」 | 1/239 | `product-policy.test.ts` (1) |
| R12 | 借鉴开关忽略本机开关(只看平台) | 3/239 | `product-borrowed.test.ts` (3) |
| R12b | Electron 环境变量表删掉 APEXNODES_PRODUCT_POLICY_BORROWED | 2/239 | `apex-desktop-features.test.ts` (2) |
| R13 | ⌘K 的临时查看行不看表，永远注册 | 6/239 | `developer-view-row.test.ts` (6) |
| R14 | 借鉴开关默认开(硬规则 11) | 1/239 | `product-borrowed.test.ts` (1) |
| R15 | 借鉴的想法显示从「折叠」改成「藏起」 | 4/239 | `product-policy.test.ts` (3); `single-thread-chat.test.tsx` (1) |
| R16 | 临时查看连被扣住的插件贡献也放出来 | 2/239 | `product-policy.test.ts` (2) |
| R17 | 表里删掉一个关闭的页面(skills) | 4/239 | `developer-view-row.test.ts` (1); `product-policy.test.ts` (3) |

第二轮：R6、R7、R17 只让 census 或表的 golden 变红，所以加上路由和斜杠命令的测试(`surfaces.test.tsx`、`dev-pages-fold-exits.test.tsx`、两个 fold-routes identity、`use-overlay-routing.test.tsx`、`desktop-slash-commands.test.ts`、`journey-product.test.tsx`,共 416 条;基线 0 失败)重跑，并加上 R18:

| # | 撤掉 / 注入什么 | 变红 | 哪些测试变红 |
|---|---|---|---|
| R7 | 覆盖层孪生入口 use-overlay-routing 不读表 | 7/416 | `product-policy-census.test.tsx` (1); `use-overlay-routing.test.tsx` (6) |
| R17 | 表里删掉一个关闭的页面(skills) | 10/416 | `surfaces.test.tsx` (6); `developer-view-row.test.ts` (1); `product-policy.test.ts` (3) |
| R18 | /journey 的收起不认临时查看(只看表的产品模式策略) | 1/416 | `desktop-slash-commands.test.ts` (1) |
| R6a | 只有 `skills` 的路由闸不读表 | 6/104 | `surfaces.test.tsx` (6):冷启动 `/skills`、`/skills?tab=mcp&server=…`、`/SKILLS`、之后再导航到 `/skills`,都没转回对话 |

R6(所有路由闸都不读表)第二轮时 `surfaces.test.tsx` 挂住不结束：逐个文件跑、每个限 240 秒，它超时;census 1/1 红，其余路由测试不红(它们钉的是 ⌘K 和侧边栏，不是路由)。所有页面同时在产品模式真打开时，那个测试会真渲染开发者页面，等不到结束。这在 CI 上会变成超时失败，但不算一条干净的红，所以补了 R6a:只放开一个页面，`surfaces.test.tsx` 干净地红 6 条。

## 打包产物首启验收(硬规则 11)

产物:APEX Diagnostic Trial(hc-826 的诊断试用包:独立 appId `com.apexnodes.desktop.diagnostic-trial`、ad-hoc 签名、没有自动更新、不注册 `apexnodes://`),2026-12-10 在 Mac arm64 上从这个分支打包。

- 引擎来自同一个提交的干净检出,产物里嵌的提交 = `3c6d6f7aab`(打包审计:`runtimeSourceCommit` = `sourceHead`,`protocolCount` 0)。
- 用 `scripts/launch-diagnostic-trial.mjs` 的检查模式准备目录后启动。每一轮都是新建的空目录(`HERMES_HOME`、Electron 用户数据、工作区都在里面),没登录，遥测关(`APEXNODES_TELEMETRY=off`)。
- 用 CDP 读页面、截图。

**A 轮：借鉴开关关(默认，什么都不强制)**

- 首屏是「开始使用」。点「使用自己的密钥」→「稍后再选择提供方」进入，没填任何密钥。
- 进来就是产品模式:单线对话开关开、开发者模式关，侧边栏只有助手行([截图](screenshots/a1-switch-off-product-shell.png))。
- ⌘K 搜「开发者」:未找到匹配结果，没有「临时看开发者视图」那一行([截图](screenshots/a2-switch-off-palette-no-row.png))。
- 直接导航到 `#/skills`、`#/starmap`、`#/workflows`:都转回 `#/`。
- Settings 只有产品模式的 10 个 tab:个性化、记忆、语音、通知、外观、连接微信和飞书、用量、模型、提供方、关于([截图](screenshots/a3-switch-off-settings.png))。
- `/journey` 没打开星图。斜杠命令的输出要先有会话，没选提供方时会话起不来(「No usable credentials」),所以「设置 › 记忆」的提示没机会显示。这和 fork main 一样，提示本身由 `desktop-slash-commands.test.ts` / `journey-product.test.tsx` 钉着。

**B 轮：借鉴开关开(`APEXNODES_PRODUCT_POLICY_BORROWED=1`),另一个新的空目录**

- 进入方式同 A。⌘K 搜「开发者」出现「临时看开发者视图 · 只在这个窗口，重启后恢复」([截图](screenshots/b1-borrowed-palette-row.png))。
- 运行这一行之后:
  - `#/skills`、`#/starmap`、`#/workflows` 都能打开([截图](screenshots/b2-revealed-workflows-page.png));
  - 标题栏的开发者按钮出现;
  - Settings 变成开发者模式的 18 个 tab([截图](screenshots/b3-revealed-settings.png));
  - 开发者模式开关仍是关(`hermes.desktop.toolView.technical` = `false`),localStorage 里没有多出任何键;
  - ⌘K 那一行变成「收起开发者视图」。
- 运行「收起开发者视图」:页面又转回 `#/`,Settings 回到 10 个 tab。
- 再打开一次临时查看，然后退出、在同一个目录重启:
  - 开发者页面又转回 `#/`;
  - ⌘K 那一行回到「临时看开发者视图」;
  - 开发者模式仍是关。
  - 重启后登录页又出现了(没选提供方)。这一步的路由和 ⌘K 是在登录页还盖着时从页面读的，没有截图。

**顺带看到的(不是这次改的)**:⌘K 里打字之后，只有原来就排第一的行会被自动选中，别的行(「更改主题」「外观」「语音快捷键」和这一行)都要先按一下方向键，回车才生效。这是面板现有的行为,`command-palette` 和 `components/ui/command.tsx` 这次没动。

**碰到的外部请求**

- 三次启动(A 首启、B 首启、B 重启)各有一次匿名的 client-config 读取(platform config v9)。
- 没有登录、没有 relay 或模型调用、没有遥测、没有自动更新(诊断包没有 updater)。
- 本机正式安装的 `~/.apexnodes/logs/desktop.log` 前后大小一样,`apexnodes` 的处理程序仍是 `com.apexnodes.desktop`。
- 试用包用完已从 LaunchServices 注销。
