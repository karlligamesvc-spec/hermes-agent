# hc-1325 — 本机图片、视频的文件名带 `#` 或 `?`，对话里照样显示成图片和播放器

叠在 fork PR #654（hc-1320）之上，#654 又叠在 #652（hc-1318，v0.23.6 同步）之上，必须在 #654 之后合并。只改 `apps/desktop`。

## 用户看到的变化

1. **回复交付的本机图片、视频、声音，文件名带 `#` 或 `?` 时，显示成图片和播放器。** 图片按提示词命名（hc-1243），话题标签会进文件名，例如「一只橘猫 #萌宠_1a2b3c4d.png」「为什么要做?_1a2b3c4d.png」。以前这类文件在对话里显示成文件卡片（下载 / 打开预览）。产品模式、开发者模式和开关关闭时都是这样，现在三种都显示图片或播放器。macOS / Linux 路径、Windows 盘符路径（`C:\…\封面 #2.png`、`D:/素材/…`）、`~/`、相对路径和 UNC 路径都一样。
2. **回复里指向本机视频、图片的链接也一样**：`[成片](/Users/…/成片#3.mp4)` 显示播放器，以前是文件卡片。
3. **图片读不出来时的「Open …」链接，带 `#` 或 `?` 的名字现在也有了。** 这是开发者模式和开关关闭时的链接；hc-1320 的测试当时写明这类名字到不了它。
4. **Windows 上，带 `#` 或 `?` 的文件名不再被截断。** 以前显示的名字和保存时的默认文件名从 `#`、`?` 处断掉，存图会得到没有扩展名的「封面」。Windows 路径的标签也不再带整串文件夹（`\Users\…`）。
5. **「交给」卡片（hc-1246）上带的这类图片、视频，按短标题显示**，和其他图片、视频一样。以前它们被当成文件，显示「名字.png」。
6. **预览窗格的兜底分类读整个文件名。** main 在本机找不到文件时（比如远程网关），渲染进程自己按扩展名判断预览类型。以前带 `#`、`?` 的图片、PDF、HTML 被当成文本，Markdown 也不按 Markdown 显示。

## 决定

- **移植上游 5691c9fa47 的 `pathExtension`**（上游 v0.23.1 起就有）。fork 历次同步时 Desktop 保持 APEX 基线，`media.ts` 留的是 APEX 自己的版本，这处修复一直没进来。规则如下：
  - 不是网址的路径：整个文件名的扩展名认得（在 `MEDIA_BY_EXT` 或 Markdown 扩展名里），就用它；认不得，再按网址的读法去掉 `?`、`#` 之后读。所以 `…/clip.mp4?v=2`、`…/notes.md#intro` 和以前一样。
  - 网址（带 scheme，盘符不算）：照旧先去掉 query 和 fragment。
  - `mediaInfo`（`mediaKind`、`mediaMime` 都走它）和 `isMarkdownDocumentPath` 都用这条规则。代码标了 `ApexNodes hc-1325`。
- **移植上游 6fac69ced3**（上游 v0.21.x 起就有）：`mediaName` 不再把 Windows 盘符路径当网址解析。原因同上，以前也没进来。
- **`local-preview.ts` 的 `extension()` 改用同一个 `pathExtension`**，为此 `pathExtension` 加了 `export`，这是 `media.ts` 这一段和上游唯一的差别。上游的 `local-preview.ts` 还是旧写法。
- **`file://` 地址按网址读，和上游一致，没有当本机路径改。** 理由：
  - APEX 自己生成的 file 地址会把 `#`、`?`、`%` 转义成 `%23`、`%3F`、`%25`（hc-1320 的 `pathToLocalFileUrl`；Python 的 `Path.as_uri()` 也转义），这种地址以前就认得，表里有用例。
  - 地址里没转义的 `#` 按 URL 规范是片段的开头。之后真正读文件的两处，渲染进程的 `filePathFromMediaPath`（`new URL().pathname`）和 main 的 `fileURLToPath`，都在那里截断。就算把它认成图片，读的也是截断后的路径，只会多一张打不开的图。
  - 要让这种地址也能显示，得同时改这两处读路径的规则，`file:///…/说明书.pdf#page=2` 这类地址就会失效。不在本票。
  - 表里钉了 `file:///Users/xiaoman/封面 #2.png` 仍算文件，作为这个决定的记录。
- **上游的测试 `src/lib/media-hash-path.test.ts` 原样带进来**，和上游 main 逐字相同，以后同步不会冲突。APEX 自己的用例放在新文件 `src/lib/media-local-name.test.ts`。

## 出口清单（硬规则 12）

### 四个函数的调用点

`mediaInfo`、`mediaKind`、`mediaMime`、`isMarkdownDocumentPath` 只在 `apps/desktop` 里（全仓 `git grep` 核对过），Electron main 不调用它们。

| # | 位置 | 做什么 | 处理 |
|---|---|---|---|
| 1 | `src/lib/media.ts` `mediaInfo` | `mediaKind`、`mediaMime` 共用的扩展名读取 | **改**：移植上游 `pathExtension` |
| 2 | `src/lib/media.ts` `isMarkdownDocumentPath` | 是不是 Markdown 文档 | **改**：同上 |
| 3 | `src/lib/media.ts` `mediaMime` | MIME | 调用点 0 个（只有上游测试用），随 1 修好 |
| 4 | `src/lib/media.ts` `resolveMediaPlaybackSrc` 里的 `mediaKind` | 音视频走 `hermes-media://stream/…`，其他读成 data URL | 随 1 修好。带 `#`、`?` 的音视频第一次走到 main 的流式读取，补了 main 端测试（见下表 17） |
| 5 | `src/lib/media.ts` `mediaDisplayLabel` 里的 `mediaKind` | `MEDIA:` 链接的文字（`chat-messages/parts.ts`） | 随 1 修好：「File: …」变成「Image: …」 |
| 6 | `components/assistant-ui/markdown-text.tsx` `InlineMediaAttachment` | 开发者模式、开关关闭时选 img / audio / video | 随 1 修好 |
| 7 | `markdown-text.tsx` `MarkdownLink` 的 `isMarkdownDocumentPath` | `#media:` 链接是不是 Markdown | 两个分支渲染同一个 `PreviewAttachment`，结果看不出差别。随 2 一致，不另改 |
| 8 | `markdown-text.tsx` `MarkdownLink` 的 `mediaKind(mediaPath) === 'file'` | `#media:` 链接显示文件卡片还是图片 / 播放器 | **本票的症状点**，随 1 修好 |
| 9 | `markdown-text.tsx` `MarkdownLink` 的 `mediaKind(fileHref)` | 普通本机路径链接 | 随 1 修好 |
| 10 | `markdown-text.tsx` `MarkdownImage` | `![](…)` 里的视频、音频改走播放器；产品模式的本机图片走结果卡片 | 随 1 修好 |
| 11 | `src/lib/markdown-preprocess.ts` `routeFileLinksToPreview` | `[名字](本机路径)` 改写成 `#media:` 还是 `#preview/` | 随 1 修好（渲染测试里的链接用例） |
| 12 | `components/chat/result-media-card.tsx` `ResultMediaCard` | 产品模式结果卡片画哪种，下载默认名的回退词 | 随 1 修好 |
| 13 | `app/single-thread/handoff/cards.tsx` `carriedLabel` | 「交给」卡片上文件的标签 | 随 1 修好；没有单加测试，规则就是 `mediaKind` 那张表 |

### 同一类问题（把本机路径当网址读，在 `#` 或 `?` 处截断）

| # | 位置 | 情况 | 处理 |
|---|---|---|---|
| 14 | `src/lib/media.ts` `mediaName` | Windows 盘符路径被 `new URL` 当网址：从 `#`、`?` 截断，还带着文件夹。用到它的有 `mediaDisplayLabel`、`decodedMediaName`（再到 `mediaShortTitle`、`mediaSaveName`、`downloadGatewayMediaFile` 的默认名字）、`markdown-text.tsx` 的三处名字、`generated-image-result.tsx` 的「打开图片」 | **改**：移植上游 6fac69ced3 |
| 15 | `src/lib/local-preview.ts` `extension()` | 渲染进程预览分类的兜底，输入已是文件路径，却在 `#`、`?` 处截断 | **改**：用 `pathExtension` |
| 16 | `electron/main.ts` `previewFileTarget` | 15 的孪生：main 用 `path.extname(resolved)` | 本来就对，不改（main.ts 有行数上限，不加代码） |
| 17 | `electron/media-protocol.ts` `parseMediaProtocolTarget` | 整段解码 `hermes-media://stream/…` 的路径 | 本来就对。**补守卫测试**：真实文件名带 `#`、`?`、`%` 走完整个处理器，读到同名文件 |
| 18 | `electron/hardening.ts` `resolveRequestedPathForIpc` | `readFileDataUrl` 等：普通路径 `path.resolve`，file 地址 `fileURLToPath` | 本来就对，不改；渲染测试断言 `readFileDataUrl` 收到完整路径 |
| 19 | `src/lib/media.ts` `filePathFromMediaPath` | 只处理 `file:` 地址，按 URL 规范读 | 不改，见「决定」 |
| 20 | `src/app/artifacts/artifact-utils.ts` `IMAGE_EXT_RE`、`FILE_EXT_RE` | 结尾锚定，`#`、`?` 在名字中间不影响 | 不改（hc-1320 查过） |
| 21 | `src/hooks/use-image-download.ts` `imageFilename` | 输入是显示用的地址（data: / http / blob），不是本机路径；产品模式结果卡片的下载走 `mediaSaveName` | 不改 |
| 22 | `src/lib/chat-messages/parts.ts` `MEDIA_LINE_RE`、`MEDIA_TAG_RE` | 单独一行的 `MEDIA:` 整行读，行内的读到空白为止，`#`、`?` 都留在路径里 | 本来就对 |
| 23 | `use-prompt-actions/utils.ts` `imageFilenameFromPath`、`lib/markdown-code.ts` `filenameExtToken` | 只按 `/`、`\` 取文件名，不截 | 本来就对 |
| 24 | `analysis-source-link.ts`、`api/plugins.ts`、`app/routes.ts`、`lib/hermes-open-target.ts`、`lib/plugin-source-urls.ts`、`electron/desktop-plugin-install.ts`、`electron/apex-runtime-latest.ts`、`electron/renderer-bundle.ts`、`electron/profile-delete-routing.ts` | 也在 `?`、`#` 处截断，但处理的是网址或应用内路由 | 不改 |

覆盖到的入口：单独一行的 `MEDIA:`、Markdown 链接 `[x](本机路径)`、图片读不出时的「Open …」链接、`hermes-media://stream`、`readFileDataUrl`、预览窗格兜底。覆盖到的路径写法：macOS / Linux、Windows 反斜杠和正斜杠、UNC、`~/`、相对路径、转义过的 `file://`。

## 测试

命令都在 `apps/desktop` 下，`TZ=UTC`：

| 命令 | 结果 |
|---|---|
| `vitest run --project ui src/lib/media-local-name.test.ts src/lib/media-hash-path.test.ts src/components/assistant-ui/markdown-text.local-media-name.test.tsx src/components/assistant-ui/markdown-text.open-local.test.tsx src/lib/local-preview.test.ts` | 5 个文件，98 条通过 |
| `vitest run --project electron electron/media-protocol.test.ts` | 19 条通过（原有 15 + 新增 4） |
| `vitest run --project ui`（全量） | 1169 个文件全部通过：13351 条通过，6 条跳过，0 条失败 |
| `vitest run --project electron`（全量） | 324 个文件里 322 个通过：4962 条通过，25 条跳过，0 条失败。另外 `electron/app-icon.test.ts`、`electron/window-below.test.ts` 两个文件没能加载（「Electron failed to install correctly」）：这个 worktree 借用的 `node_modules` 没下载 Electron 本体，两个文件也不碰本票的代码，以 CI 为准 |
| typecheck（`package.json` 的四步：`tsc -b tsconfig.electron.json --force`、`tsc -p . --noEmit`、`tsc -p tsconfig.electron.json --noEmit`、`tsc -p tsconfig.release-smoke.json`） | 通过 |
| `tsc -p tsconfig.e2e.json --noEmit` | 本机没跑通：这个 worktree 没装 `tests-js` 的依赖，6 个错误都在 `tests-js/scripts`（缺 zod、js-yaml 类型），与本票无关，以 CI 为准 |
| `eslint` 本票改动和新增的 8 个文件 | 0 个错误，0 个警告 |

新增 / 扩展的测试：

- `src/lib/media-local-name.test.ts`（新，表驱动）：
  - `mediaKind` + `mediaMime` 22 行：本机路径带 `#`、`?`、`%`、空格、中文、大写扩展名，`~/`、相对路径、Windows 反斜杠和正斜杠、UNC；以前就对的对照行（`%` 单独出现、`…/clip.mp4?v=2`、带点的文件夹、`notes.constructor`）；三种 `file://`（转义的 `#`、`#t=10` 片段、未转义的 `#`）；网址带 query / fragment，包括 query 里写着 `.mp3`、fragment 里写着 `.png` 的。
  - `isMarkdownDocumentPath` 7 行。
  - 名字表：`mediaName`、`mediaDisplayLabel`、`mediaSaveName` 5 行（4 行 Windows，1 行 macOS 对照）。
  - 读取位置：`#`、`?`、`%` 的音视频交给 `hermes-media://stream/…`，按 main 的读法还原成原路径；图片交给 `readFileDataUrl` 的是完整路径。
- `src/lib/media-hash-path.test.ts`（新）：上游原样。
- `src/components/assistant-ui/markdown-text.local-media-name.test.tsx`（新）：产品模式、开发者模式、开关关闭三种下，把真实的 `MEDIA:` 行经 `renderMediaTags` 交给对话渲染。带 `#`、`?` 的图片（含 Windows 路径）显示成图片，视频显示播放器且地址还原成原路径，指向本机视频的 Markdown 链接也显示播放器；都没有「Open preview」文件卡片。对照：带 `#` 的逐字稿 docx 仍是文件卡片。
- `src/components/assistant-ui/markdown-text.open-local.test.tsx`（扩展）：「Open …」链接加两行 `#`、`?` 的名字，点开后 `openExternal` 收到的地址用 Node 的 `fileURLToPath` 还原成原路径；头注释改为现在的行为。
- `src/lib/local-preview.test.ts`（扩展）：`localPreviewTarget` 8 行（图片、PDF、HTML、Markdown 带 `#`、`?`，Windows，转义的 `file://`，以及 `#intro` 片段和带点文件夹这两个对照）；远程网关时 main 找不到文件，带 `#` 的图片仍按图片预览，不按文本去读。
- `electron/media-protocol.test.ts`（扩展）：在临时目录建真实文件（`成片 #3 终版_1a2b3c4d.mp4`、`完成度 100%.m4a`、`折扣%25 #1.wav`，非 Windows 再加 `为什么要做?_1a2b3c4d.mov`），按渲染进程的写法拼 `hermes-media://stream/…`，走完 `createMediaProtocolHandler` 和真实的 `fetchLocalMedia`：先断言 `resolveLocalFile` 只调了 1 次、收到的是原路径，再断言 206 和字节。

## 反向验证（撤掉改动 → 哪些测试变红，之后已恢复）

每次注入都先断言替换恰好命中 1 处（脚本见本票的会话记录），只撤一处，跑上面 5 个 ui 文件（98 条）或 electron 那个文件（19 条）。

| 撤掉 / 注入 | 变红 | 仍绿（以前就对的） |
|---|---|---|
| `mediaInfo` 改回在 `#`、`?` 处截断再读扩展名 | 43 条：上游测试 1 条；`media-local-name` 19 条（11 行类型；名字表 4 行，标签变回「File: …」；4 行流式地址）；渲染测试 21 条（3 种模式 × 7）；「Open …」链接新加的 2 条 | 对照行、`file://` 和网址各行、名字表里的 `cover.png`、图片读取 3 行（图片本来就交给 `readFileDataUrl`，和类型无关）、docx 文件卡片、`%` 的两条旧链接 |
| `isMarkdownDocumentPath` 改回旧读法 | 4 条：上游测试 1 条（`C:/notes/#ideas.md`）；本票 3 行（`笔记 #1.md`、`C:\notes\#ideas.md`、`为什么?.markdown`） | `…/report.md?x=1`、网址各行 |
| `mediaName` 去掉盘符判断（Windows 路径又当网址） | 4 条：名字表的 4 行 Windows（`#`、`?`、正斜杠，以及不带 `#` 的 `cover.png`，这条是带文件夹的问题） | macOS 那行 |
| `local-preview.ts` 的 `extension()` 改回旧写法 | 7 条：预览分类 6 行，远程网关的图片 1 条 | `#intro` 片段、带点文件夹两个对照，原有 17 条 |
| `pathExtension` 的网址分支失效（网址也先读整个名字） | 5 条：上游测试 1 条，本票 4 行（query 里的 `.mp3`、fragment 里的 `.png`、未转义 `#` 的 file 地址、query 里的 `.md`） | 其余网址行（整个名字本来就读不出已知扩展名） |
| main 的 `parseMediaProtocolTarget` 解码后在 `#`、`?` 处截断（守卫测试是否会咬） | 3 条：`#`、`?` 的三个真实文件 | `%` 那条，以及原有 15 条：原有测试抓不到这种截断 |

## 没有验证的

- 没有在打包好的 APEX Desktop 上实际看过；没有在 Windows 真机上试过。Windows 路径只在 macOS 上按字符串测，main 端 `?` 那条在 Windows 上跳过（Windows 文件名不允许 `?`）。
- 远程网关模式没实测，预览兜底的远程用例是 mock。
- 没转义 `#` 的 `file://` 地址仍按片段处理，见「决定」。
- 带空格的路径写在行内 `MEDIA:` 里（同一行还有别的字）时，仍在空格处断开，这是 `MEDIA_TAG_RE` 原有的规则，不在本票。

## 待 Kael 决定

1. 没转义 `#` 的 `file://` 地址（模型手写的那种）是否也要当本机文件名读。要做的话得同时改渲染进程和 main 读 file 地址的规则，并接受 `file:///…#page=2` 这类片段写法失效。本票没做。
