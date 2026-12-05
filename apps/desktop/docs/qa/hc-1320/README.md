# hc-1320 — 产物有了看得见的入口，Word / Excel / PPT 文件也上了产物

叠在 fork PR #652（hc-1318，v0.23.6 同步）之上，必须在 #652 之后合并。只改 `apps/desktop`。

## 用户看到的变化

1. **设置 › 助手与记录多了一行「产物」**，排在「定时运行」后面，说明是「对话里做出来的图片、视频和文件。」，点「打开」进产物页（和定时运行一样用 `navigateToWorkspacePage`）。这一节的介绍改为「定时运行、产物、连接助手，和更早的对话。」。以前产物页只能用 ⌘K 或它的快捷键打开，产品模式里没有任何看得见的入口。
2. **产品模式下产物页的标题改叫「产物」**，副标题是同一句「对话里做出来的图片、视频和文件。」，和设置里那一行一致。原来标题是目录里的「交付物」，而「交付物」也是 hc-1129 在产品模式关掉的那几页的名字。开发者模式和开关关闭时仍是原来的「交付物」和原副标题。
3. **docx / xlsx / pptx 出现在产物页**（旧格式 doc / xls / ppt 也算），归在「文件」里，点名字用系统默认程序打开；打不开时在访达里显示（这是 Electron main 原有的兜底，和 pdf 一样）。不做页内预览。
4. **文件名里有空格的也能上产物**：写文档、表格、PPT 的工具默认文件名是「Agent report_xxxxxxxx.docx」这种带空格的，逐字稿按视频标题命名（「家常菜做法 #家常菜 #美食_逐字稿_xxxxxxxx.docx」）。以前产物页读 `MEDIA:` 时遇到空格就截断，这些文件不会出现；现在和对话一样，单独一行的 `MEDIA:` 整行算一个文件名。
5. **文件名里有 `#`、`?`、`%` 的能正常打开**：以前在本机打开时，`#` 和 `?` 后面被当成网址的片段或参数截掉，`%` 让 main 解析失败、提示「打开失败」，字面的 `%25` 会打开另一个名字（`折扣%.xlsx`）。现在 `lib/media.ts` 的 `mediaExternalUrl` 最后一行换成上游 #84361 的写法（`pathToLocalFileUrl`，只转义这三个字符），本机打开文件的几个地方都走它：
   - 产物页点文件名；
   - 生成的图片读不出来时出现的「打开图片」链接（产品模式也有）；
   - 对话里图片、视频、声音显示不了时的「Open …」链接（开发者模式和开关关闭时）；
   - 没有桌面文件读取时，图片的显示地址。

   远程网关仍走原来的下载地址。

## 决定

- **入口只放在设置 › 助手与记录**。单线程外壳里没有列着「定时运行」的菜单：账号菜单（`single-thread/sidebar-account.tsx`）里没有定时运行，hc-1133 已把它搬进设置；`chat/sidebar/account-panel.tsx` 的菜单有定时运行，但在产品模式里不会出现（已登录时单线程侧栏用自己的账号行；登录过期时只显示「登录已失效」卡片；用自己 Key 时整块不显示）。所以没有新造菜单。
- **`/artifacts` 在产品模式本来就开着**：没有包 `ProductRouteGate`（`contrib/surfaces.tsx`），也不在 `shell/product-fold.ts` 的折叠清单里（它的头注释写着「产物 stays」）。新增 `surfaces.test.tsx` 的 hc-1320 一组测试钉住：直接打开（含 `?tab=file`）和从对话跳过去都停在产物页；开发者模式和开关关闭不变。
- **离开产物页**：和定时运行页一样，左侧单线程侧栏的助手那一行随时回到对话；表格里「对话」一栏打开那条对话（`openSession`）。没有新增返回按钮。
- **页名用 ⌘K 的词**：产物 / 成品 / Artifacts / アーティファクト（ar 的 ⌘K 读英文，ar 另给了 المخرجات）。文字放在 APEX 的产品模式覆盖层 `i18n/product-fold.ts`（`PRODUCT_ARTIFACTS_WORDS`），经 `single-thread/product-words.ts` 的 `useArtifactsWords()` 读，设置那一行和页头读同一份；没有动超限的 `i18n/{en,zh,zh-hant,ja,types}.ts`。
- **pdf 本来就在**，保留。doc / xls / ppt 零成本（`docx?` 一并匹配，打开走扩展名无关的 `shell.openPath`），一起加上。html 没加（上游有，但不在本票）。
- **用自己 Key、没有 APEX 账号的人没有「助手与记录」这一页**（`product-settings.ts` 的 `OWN_KEY_VIEWS`），所以也没有这一行，和定时运行、连接助手、更早的对话一样（hc-1133 的现状）；他们仍可用 ⌘K。见「待 Kael 决定」。
- **转义放在 `mediaExternalUrl` 里，和上游 v0.23.6 一样**：它的最后一行移植自上游 #84361（标了 `ApexNodes hc-1320`）。产物的 `artifactHref` 恢复成 `mediaExternalUrl(value)`，和上游、和改动前一样，所以产物和对话走同一条路。上游同一个函数里另外两处没有移植：
  - `hostHas('urlTokenAuth')`：APEX 没有这个宿主能力判断，远程网关那一段保持 APEX 原样。
  - `data:` / `blob:` 原样返回：APEX 的调用方不会把这两种地址交给它。图片显示在前面就把 `data:` 原样返回了，`blob:` 只在渲染进程里产生。就算交进来，main 打开时也只认 `file:`、`http(s):`、`mailto:`，加不加结果都是打不开。没有测试显示 APEX 需要它们。

## 测试

命令都在 `apps/desktop` 下，`TZ=UTC`：

| 命令 | 结果 |
|---|---|
| `vitest run src/app/artifacts src/app/settings/product-account-settings.test.tsx src/app/settings/product-settings.test.tsx src/app/contrib/surfaces.test.tsx src/app/shell/product-fold.test.tsx src/lib/chat-messages.test.ts src/lib/chat-messages src/lib/media-short-title.test.ts src/lib/media.remote.test.ts src/lib/media.local-open.test.ts src/components/assistant-ui/markdown-text.open-local.test.tsx src/components/chat/generated-image-open.test.tsx` | 23 个文件，520 条通过 |
| `vitest run src/app/artifacts src/lib src/components/chat src/components/assistant-ui`（覆盖媒体链接的几个目录） | 267 个文件，2944 条通过 |
| `vitest run src/*identity*.test.tsx`（41 个身份层 golden 文件） | 595 条通过，6 条跳过（与改动前相同），没有 golden 需要更新 |
| `vitest run --project ui`（全量渲染层，跑了三次） | 最后一次（最终代码）：1166 个文件全部通过，13272 条通过，6 条跳过，没有错误。前两次各有 1 条只在全量并行时出现的失败：一次是 `src/multi-bot-switch-trace.test.tsx` 的帧顺序 golden，一次是 `src/components/assistant-ui/live-thread-module.test.ts` 冷加载整个对话模块超过 15 秒。第二次还有 1 个未处理错误：`src/app/chat/hooks/use-composer-actions.test.ts` 结束后，`chat/composer/focus.ts:157` 的 `setTimeout` 回调在 jsdom 拆掉之后才执行。这三个文件单独重跑都是 3/3 通过，最后一次全量也都通过；都不在本票的改动范围内 |
| typecheck（`package.json` 的四步：`tsc -b tsconfig.electron.json --force`、`tsc -p . --noEmit`、`tsc -p tsconfig.electron.json --noEmit`、`tsc -p tsconfig.release-smoke.json`） | 通过 |
| `eslint` 本票改动和新增的 15 个 ts/tsx 文件 | 0 个错误；24 个警告全是改动前就有的 |
| `python scripts/check --only health --base 708f4bc9db` | 15 个文件，0 blocking，0 advisory |

新增 / 扩展的测试：

- `src/app/artifacts/office-files.test.tsx`（新）：哪些值算产物里的文件（表驱动：中文名、大写 `.DOCX` / `.XLSX`、单独一行带空格的名字、带 `#` 的逐字稿、Windows 路径带空格、同一行后面跟备注、doc / xls / ppt）；哪些不算（`notes.docx.tmp`、`report.xlsx.bak`、`.pptxx`、叫 docx 的文件夹；网址查询里带 `.xlsx` 的仍是「链接」）；三个写文件工具按真实返回形状（`json.dumps(ensure_ascii=False)`，`instruction` 里带示例路径）各只列一次、名字完整；逐字稿只在回复发出它时才列；打开地址交给 Node 的 `fileURLToPath` 还原（模拟 main：`new URL` → `fileURLToPath`），POSIX 和 Windows 都还原成原路径；在真实的产物页上点文件名，`openExternal` 收到的地址还原成原路径（先断言调用了 1 次）。
- `src/lib/media.local-open.test.ts`（新）：`mediaExternalUrl` 的表驱动测试，覆盖普通名字、空格、中文、`#`、`?`、`%`、字面的 `%25`、已经是 `file://` 的地址、Windows `C:\…`（带 `#` 和带 `%` 各一条）。每条先比对地址，再用 `fileURLToPath` 还原成原路径。另有没有桌面文件读取时 `resolveMediaDisplaySrc` 给出的图片地址（`#`、`%`）。
- `src/components/assistant-ui/markdown-text.open-local.test.tsx`（新）：对话里图片读不出来时点「Open …」，`openExternal` 收到的地址能还原成原路径（`%`、字面的 `%25`；先断言调用了 1 次）。带 `#` 或 `?` 的名字到不了这个链接，原因见文末「顺带发现」。
- `src/components/chat/generated-image-open.test.tsx`（新）：产品模式下生成的图片读不出来时点「打开图片」，`openExternal` 收到的地址能还原成原路径（`#`、`?`、`%`）；没有桌面文件读取时 `<img>` 的地址也能还原成原路径。
- `src/app/artifacts/page-name.test.tsx`（新）：产品模式 zh / zh-hant / en 的页头标题和副标题；开发者模式、开关关闭仍是「交付物」和原副标题。
- `src/app/settings/product-account-settings.test.tsx`：zh / zh-hant / en 下四行的顺序（产物紧跟定时运行）、产物那一行的说明，点「打开」到 `/artifacts`。
- `src/app/contrib/surfaces.test.tsx`：上面「决定」里说的路由测试。

## 反向验证（撤掉改动 → 哪些测试变红，之后已恢复）

| 撤掉 / 注入 | 变红 |
|---|---|
| `FILE_EXT_RE` 去掉 `docx?\|xlsx?\|pptx?` | `src/app/artifacts` 52 条里 26 条红：所有 Office 文件的「算文件」用例、三个写文件工具、逐字稿、6 条打开地址、4 条页面点击 |
| 去掉单独一行 `MEDIA:` 的读取（`mediaLineValues` 那段） | 12 条红：带空格的名字、带 `#` 的逐字稿、Windows 带空格、逐字稿那条、5 条打开地址（带空格的那些）、3 条页面点击（`?` 那条没有空格，仍绿） |
| `mediaExternalUrl` 的最后一行改回原来的 `` `file://${path}` ``（只撤这一行；跑 `src/app/artifacts`、`src/lib`、`src/components/chat`、`src/components/assistant-ui`，共 267 个文件、2944 条） | 4 个文件 24 条红：<br>`media.local-open.test.ts` 8 条：表里的 `#`、`?`、`%`、字面 `%25`、Windows 的 `#` 和 `%`，以及没有桌面文件读取时的 2 条图片地址；<br>产物的 `office-files.test.tsx` 8 条：5 条打开地址、3 条页面点击；<br>对话的 `markdown-text.open-local.test.tsx` 2 条；<br>`generated-image-open.test.tsx` 6 条：3 条「打开图片」、3 条 `<img>` 地址。<br>不转义的地址被 main 还原成（Node `fileURLToPath` 的结果）：`#` → `…/家常菜做法 `（被截断），`?` → `…/为什么要做`，`%` → 抛 `URIError: URI malformed`，字面 `%25` → `…/折扣%.xlsx`（另一个名字）。<br>普通名字、空格、中文、`file://` 输入 4 条仍绿（以前就没问题） |
| 去掉原来的行内 `MEDIA:` 读取 | 3 条红：新的「同一行后面跟备注」，和原有的 `index.test.ts`「keeps explicitly delivered MEDIA files」、`remote-open.test.tsx` |
| `FILE_EXT_RE` 去掉结尾锚点 `(?:\?.*)?$` | 7 条红：`notes.docx.tmp`、`report.xlsx.bak`、`.pptxx`、doc_file_write（`instruction` 里的示例路径被多列一条）、「同一行后面跟备注」，以及原有的 2 条 `index.test.ts` |
| `artifactKind` 注入「以 Office 扩展名结尾就算文件」 | 2 条红：网址查询带 `.xlsx` 仍是链接，以及原有的 `remote-open.test.tsx` |
| `useArtifactsWords` 产品模式也返回目录词 | 6 条红：页头 3 个语言、设置那一行 3 个语言 |
| `useArtifactsWords` 总是返回产品词 | 2 条红：开发者模式、开关关闭的页头 |
| 删掉设置里的产物那一行 | 3 条红（设置 3 个语言） |
| 那一行改为打开 `/cron` | 3 条红（同上，落在 `location()` 断言） |
| `/artifacts` 路由包上 `ProductRouteGate` | `surfaces.test.tsx` 3 条红（直接打开 ×2、从对话跳过去）；开发者模式、开关关闭两条仍绿 |

## 产品模式下产物页的样子（检查结果，本票只改了页头）

用 jsdom 渲染真实的产物页（产品模式，zh 和 en，一张图片、一个 docx、一个抖音链接）逐个列出可见文字和无障碍标签，没有「Hermes」，没有 skill / blueprint / cron / slash command / profile / gateway 这类词。没改、留给 Kael 的：

- 页头上方的小字仍是「结果资产」（en：Result assets）。
- 表格列名「会话」（产品模式别处都叫「对话」），文件一栏显示完整本机路径（`/Users/…/.apexnodes/cache/documents/…`）和「复制路径」按钮，偏开发者。
- 空状态「未找到产物 / 当会话生成图片和文件输出时，它们会显示在这里。」用的是「会话」，句子也生硬。
- 有对话读取失败时弹的提示正文是写死的英文（`Skipped N of M recent sessions while indexing artifacts.` 和 `… exceeded the safe transcript load limit.`），中文用户也会看到。
- 链接的标题从网址猜（抖音视频链接显示成英文「Video」）。
- 搜索框的提示是扩展名（「试试“.png”」）。

## 没有验证的

- **没有在打包好的 APEX Desktop 上实际点过**：没有在真机上用 Word / Excel / Keynote / Numbers / WPS 打开过这些文件，也没在 Windows 上试过。打开链路靠代码阅读（main 的 `openExternalUrl` → `resolveRequestedPathForIpc` → `fileURLToPath` → `shell.openPath`，失败时 `showItemInFolder`）加 Node 的 `fileURLToPath` 模拟。
- 没有用真实的写文件工具跑一遍再看产物页；工具返回形状照插件源码写的测试夹具。
- 远程网关模式没测。有令牌时仍是原来的下载地址；没有令牌时退回的 file 地址现在也转义了，交给网关下载时由网关的 `_file_url_path`（`urlparse` + `url2pathname`）解码，能还原原路径。这是读代码得出的，没有实测。
- ja / ar 的页名和说明不是母语者写的。
- 产物页只读最近 30 个对话，每个对话超过 32,000,000 个 JSON 字符就整条跳过（`getAllSessionMessages` 的安全上限）。单线程产品模式只有一条长对话，它长到多大会碰到这个上限，没有实测；碰到了，那条对话里的产物会全部不显示，并弹上面那条英文提示。

## 待 Kael 决定

1. 用自己 Key、没有 APEX 账号的人没有「助手与记录」，也就看不到这个入口（仍有 ⌘K）；定时运行、连接助手、更早的对话对他们也是这样。要不要给他们另找位置？
2. 多助手时，「助手与记录」是按当前助手的（标题是「某某 的设置」），但产物页列的是所有助手的对话（`listAllProfileSessions`）。要不要只列当前助手的？
3. 上面「产品模式下产物页的样子」里列的文案：结果资产、会话、完整路径和复制路径、空状态、英文提示。要改的话照本票的做法，放进 `PRODUCT_ARTIFACTS_WORDS` 覆盖层。
4. html 要不要也算产物里的文件（上游 v0.23.6 算）。
5. 逐字稿只有在回复里发出 `MEDIA:` 那一行时才上产物，工具结果里的 `transcript_doc_path` 不单独收录（和现在其他工具的规则一致）。

## 顺带发现（没改）

- `src/lib/media.ts` 的 `mediaInfo`（`mediaKind`、`mediaMime` 都用它）和 `isMarkdownDocumentPath`，读扩展名前先在第一个 `?` 或 `#` 处截断。这是给网址写的。
- 后果：本机文件名里带 `#` 或 `?` 时读不到扩展名，对话就把这样的图片、视频当成普通文件。两种模式都显示成文件卡片（下载 / 打开预览），而不是图片或播放器。
- 逐字稿按视频标题命名，标题里常有 `#话题`，但逐字稿是 docx，本来就是文件，不受影响。图片、视频的文件名会不会带 `#` 或 `?`，没有查。
- 它不决定产物列什么，也不决定文件怎么打开，所以本票没改。建议另开票：只对网址做这一步截断。

## 截图

截图来自渲染预览（真实组件 + 假数据），不是打包产物；打包验收等下一次 Desktop 候选包。

- [1-settings-activity-artifacts-row.jpg](screenshots/1-settings-activity-artifacts-row.jpg)：设置 › 助手与记录。「产物」一行排在「定时运行」后面，说明是「对话里做出来的图片、视频和文件。」
- [2-artifacts-page-office-files.jpg](screenshots/2-artifacts-page-office-files.jpg)：产品模式的产物页，标题「产物」；「全部」里上面两张图片，下面的文件表有 `.xlsx`、`.docx`、`.pptx`，其中「选题 #3 分镜表.xlsx」名字里有空格和 `#`，「口播稿 第二版.docx」名字里有空格。
