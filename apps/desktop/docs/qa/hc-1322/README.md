# hc-1322 验收记录：「把这套做法学下来」和「学会的做法」

2026-12-04，Mac arm64，分支 `claude/hc-1322-learn-entry`。叠在 fork PR #652（hc-1318，v0.23.6 同步）上，起点 `708f4bc9db`，必须在 #652 之后合并。

## 用户看到的变化（只在产品模式）

### 1. 输入框「+」菜单：把这套做法学下来

- 菜单里多了一行「把这套做法学下来」，下面一行小字「整理成以后能照着做的步骤，存在这台电脑上」。
- 点它，就在这段对话里发引擎自己的 `/learn`，不带参数，意思是「学刚做完的这一套」。
  - 走的是和手打 `/learn` 同一条发送路径（这个输入框自己的提交）。
  - 回来的就是引擎自己的那一轮回复。不另外弹「已学会」之类的提示，也不假装成功。
- 什么时候是灰的（鼠标停上去说原因）：
  - 正在回复时：「它还在做，等做完再学」；
  - 还没有做完的回复时：「先让它做完一件事，再来学」。包括新对话、只有你发的消息、回复还在写、回复失败。
- 线程里，这条消息显示为「把这套做法学下来」。
  - 引擎存下来的其实是一页英文指令，里面写着 Hermes。
  - 刷新或重开以后也显示成这句话。
- 发 `/learn` 不会先开「新的一段」。
  - 新的一天、或闲了 6 小时以后点它，不会先把对话压成摘要再学。
  - 原因：分段摘要按设计「不记做法」，先压再学就学不到这一套了。

### 2. 设置 › 记忆：学会的做法

「它记得什么」下面多了一节「学会的做法」（没登录 APEX 时，上面是登录提示）。

- 说明：「你让它学下来的，和它自己总结的做法，都只存在这台电脑上：这台电脑上的助手会照着做，云端的微信、飞书助手看不到。」
- 列出这台电脑上学会的做法，最近的在前。每条显示：
  - 名字和描述；
  - 来源：「你让它学的」或「它自己总结的」。
- 删除：
  - 每条有「删除」，先弹确认：「删除「名字」？」「删掉后，这台电脑上的助手以后不再照这套做法做。」
  - 确认后删掉，并重新读一遍列表。
  - 删不掉时，确认框里说「没删掉，稍后再试。」，不露引擎原话。
- 一条都没有时：「还没有学会的做法。它做完一件事后，点输入框左边的「+」，选「把这套做法学下来」。」
- 读不到时：「现在读不到，稍后再来看。」
- 不登录 APEX 也显示：这些做法跟着这台电脑上的引擎，不跟账号。

开发者模式、产品模式开关关着时都没有变化：菜单里没有这一行，设置里没有这一节，消息照存的原样显示。

## 做的决定

- **「学会的」怎么认**：用引擎已有的创建来源标记。
  - 标记存在 `.usage.json` 的 `created_by` 里，`GET /api/learning/graph` 返回成 `createdBy`。
  - `learn`：用户在场的那一轮里建的，显示「你让它学的」。
    - 包括 `/learn`（本入口），也包括对话中途用 skill_manage 建的。hc-1323 的纠正规则让助手这样存的做法也在这里。
  - `agent`：后台复盘自己建的，显示「它自己总结的」。`/refine` 也走这条路。
  - 不列：
    - 随 APEX 带的：内置的，和同步到 `skills/apexnodes` 的平台做法，都没有标记；
    - 技能市场装的（`installed`）；
    - 外部目录；
    - 记忆卡片。
  - 只被补充过的做法保持原来的标记：学会的照样列出；随 APEX 带的被补充以后仍然不列（见待决定 1）。
- **不改引擎**：
  - 列表：`GET /api/learning/graph`，描述取自 `GET /api/skills`；
  - 删除：`DELETE /api/learning/node`，是归档到 `skills/.archive`，钉住的会被拒绝。
  - 没有新增 apex_overlay seam。
  - 加了一个 pytest 契约 `tests/apex_overlay/test_learn_entry_contract.py`，钉住 Desktop 依赖的两处引擎行为：
    - `/learn` 提示的开头 `[/learn] `，从 `learn-request.ts` 里读；
    - slash.exec 把裸 `/learn` 变成「发送这段对话的学习提示」。
- **入口位置**：「+」菜单，只在产品模式的主输入框里有。HUD 和分屏 tile 的输入框没有。
- **「删除」其实是归档**：命令行能恢复，产品界面里没有恢复入口。
- **`/learn` 算一次活动**：学完以后，下一条消息就不会因为「新的一天」再开一段。
- **文案**：
  - 放在新模块 `src/i18n/learned-methods.ts`：zh、zh-hant、en，ar 和 ja 用 en。
  - 没碰超过行数上限的主语言文件。
  - 产品模式文案里没有 skill、slash、Hermes 之类的词。
- **没做 `/refine` 入口**，原因见 PR 的待决定。

## 身份层 golden

- `src/__identity__/settings-fold/tabs-product-{tier,apex,own-key}.json` 重新录了。
  - 每个文件只有「记忆」页那一行变了：多了「学会的做法」一节。
  - 这套测试环境没有引擎，所以录下的是「现在读不到，稍后再来看。」
- 开发者模式和开关关着的 golden 没动，全部通过。

## 测试与反向验证

新测试：

| 文件 | 测什么 |
|---|---|
| `src/app/single-thread/learn/learn-entry.test.tsx`（9） | 真的 ChatBar：做完一轮后点它，输入框提交收到 `/learn`；忙时灰、悬停说原因、点了不发；新对话、只有你的消息、回复在写、回复失败四种情况都灰，悬停说原因；中文里没有英文和命令；开发者模式和开关关时没有这一行 |
| `src/app/single-thread/learn/learn-request-message.test.tsx`（3） | 真的 Thread：产品模式下学习提示显示成「把这套做法学下来」，没有英文、没有 Hermes，别的消息不变；开发者模式和开关关时照原样 |
| `src/app/single-thread/learn/learned-methods-section.test.tsx`（18） | 来源标记对照表（7 种）；排序和描述；列出学会的、不列随 APEX 带的；空状态；读不到；先确认再删、调对接口、删完重读；取消不删；引擎拒绝或连不上时说「没删掉」、不露原话、行还在；中文无英文；开发者模式和开关关时什么都不渲染也不读 |
| `src/app/single-thread/composer-middleware.test.ts`（+6） | 新的一天、闲 6 小时后，`/learn`、`/learn 把剪辑那套也记下来`、` /LEARN ` 直接发出，不压缩；落地对照：同样的历史，`早` 和 `/learning` 照样开一段 |
| `src/app/settings/product-settings.test.tsx`（+2，另加 1 个断言） | 记忆页在账号底账或登录提示下面有「学会的做法」（tier、own-key）；开发者模式没有 |
| `tests/apex_overlay/test_learn_entry_contract.py`（6） | 见上 |
| `src/i18n/learned-methods.test.ts`（7） | 每种语言的文案都不出现引擎词（hermes、skill、slash、profile、gateway、blueprint、cron、/learn、/refine）；zh、zh-hant 没有英文 |

反向验证：每条都是改坏一处，看对应的测试变红，然后还原。

| 改坏了什么 | 哪些测试变红 |
|---|---|
| 把 `<LearnEntryRow />` 从「+」菜单拿掉 | learn-entry 7 条（产品模式的全部） |
| 发出去的命令改成 `/learn this` | learn-entry「picking it sends /learn」 |
| 灰色判断写死成可用（`block = null`） | learn-entry 6 条（忙、四种没做完、中文悬停） |
| 忙时不灰（`learnBlock(false, …)`） | learn-entry「is off while a turn runs」 |
| 产品模式判断写死成 true | learn-entry「developer mode」「the switch off」 |
| 中间件不再放过 `/learn` | composer-middleware 4 条 `/learn …` |
| `/learn` 识别放宽成前缀匹配 | composer-middleware「/learning after a new day still opens one」 |
| 线程改回用原来的消息组件 | learn-request-message 产品模式那条 |
| 消息替换不看产品模式 | learn-request-message 开发者模式、开关关两条 |
| 技能市场装的也算学会的 | learned-methods-section 8 条 |
| 没标记的（随 APEX 带的）也算 | learned-methods-section 11 条 |
| 记忆卡片也算 | learned-methods-section「a memory card」 |
| 删完不重读 | learned-methods-section「deletes one only after you confirm…」 |
| 不确认直接删 | learned-methods-section 5 条（确认、取消、两种失败、中文检查） |
| 引擎拒绝也当删掉了 | learned-methods-section「the engine refuses (a pinned one)」 |
| 这一节不看产品模式 | learned-methods-section 开发者模式、开关关两条 |
| 记忆页不放这一节 / 放到底账上面 | product-settings「记忆 then lists 学会的做法」2 条 |
| TS 里 `LEARN_PROMPT_HEAD` 改成 `[learn] ` | 契约测试 4 条 |
| TS 里 `LEARN_THIS_CONVERSATION` 改成 `/learn what we did` | 契约测试 2 条（读常量、slash.exec） |
| 引擎 `_SLASH_BUILTINS` 去掉 `learn` | 契约测试「slash_exec turns the entry command into a send」 |
| 英文标题改成 `Learned skills` | 文案测试 3 条（en，以及用 en 的 ar、ja） |
| 繁体标题改成英文 | 文案测试「zh-hant has no English」 |

整套跑的结果：

- 类型检查：`tsc -p . --noEmit`、`tsc -p tsconfig.electron.json --noEmit`、`tsc -p tsconfig.release-smoke.json` 都通过。
- eslint：改动文件 0 个错误。product-settings.test.tsx 有 12 条 `document` 警告，都是原有的行。
- 新 Python 文件过了 ruff。
- 和本票相关的目录一起跑：272 个文件、3424 条通过、6 条跳过（不含后加的 `src/i18n/learned-methods.test.ts`，它单独跑 7/7）。
  - 目录：`src/app/single-thread`、`src/app/settings`、`src/app/chat/composer`、`src/components/assistant-ui/thread`；
  - 还有 `src/zh-cards-copy.test.tsx`，以及全部 `src/*identity*.test.tsx`、`src/*exits*.test.tsx`。
- Desktop 全量 vitest：18201 通过、3 失败、31 跳过。3 个失败都是环境问题，和本改动无关：
  - `electron/app-icon.test.ts`、`electron/window-below.test.ts`：本机 node_modules 里没有 Electron 二进制（「Electron failed to install correctly」）；
  - `electron/packaged-runtime.test.ts` 有 3 条在全量并发时 5 秒超时，单独跑全部通过。
- `pytest tests/apex_overlay` 整个目录在一个进程里跑：2384 通过、2 失败、41 跳过。2 个失败是原有的：
  - `test_desktop_e2e_lanes.py`：macOS 自带的 bash 3.2 没有 `mapfile`；
  - `test_im_launch_profile_seam.py::test_reload_env_cannot_take_them_away`：同一进程里，排在别的引用网关的测试后面就会失败，不带本票文件也一样。CI 按文件分进程跑，不受影响。
  - 本票的契约测试会把它用到的「启动时环境」还原，排在这条前面也不会让它失败（验证过）。
- `python scripts/check --only health`：17 个阻断、2 个提示，和 #652 上一样，都在同步进来的引擎文件里，没有本票的文件。

## 没有验证的

- 没在真实应用里点过，开发构建和打包产物都没有。
- 没让真实模型跑一次 `/learn`。下面这些都没看到：
  - 建出来的做法叫什么，名字和描述是什么语言；
  - 是新建了一个，还是补充了已有的（包括平台做法）；
  - 跑完以后能不能在「学会的做法」里看到。
- `createdBy` 的取值靠读引擎代码（`tools/skill_usage.py`、`agent/learning_graph.py`）和引擎已有测试确认，没在真实引擎上读过 graph。
- 没在 Windows 上测。
- ⌘K 搜索行和 `/journey` 进技能页、星图这两个原有出口只读了代码（见 PR 出口清单）。

## 截图

截图来自渲染预览（真实组件 + 假数据），不是打包产物；打包验收等下一次 Desktop 候选包。

- [1-add-menu-learn-entry.jpg](screenshots/1-add-menu-learn-entry.jpg)：产品模式，回复做完以后点输入框左边的「+」：「把这套做法学下来」和下面那行小字，排在「生成」后面。
- [2-add-menu-learn-entry-busy.jpg](screenshots/2-add-menu-learn-entry-busy.jpg)：正在回复时同一个菜单，这一行是灰的，鼠标停上去显示「它还在做，等做完再学」。
- [3-thread-learn-request-bubble.jpg](screenshots/3-thread-learn-request-bubble.jpg)：线程里用户消息是引擎的 `/learn` 指令（以 `[/learn] ` 开头的英文），显示成「把这套做法学下来」，后面是助手的回复。
- [4-settings-memory-learned-methods.jpg](screenshots/4-settings-memory-learned-methods.jpg)：设置 › 记忆，「它记得什么」下面的「学会的做法」列出两条：「家常菜选题三步法」（你让它学的）和「口播稿压到 30 秒」（它自己总结的）；假数据里随 APEX 带的做法、装的做法和记忆卡片都没列出来。
- [5-learned-method-delete-confirm.jpg](screenshots/5-learned-method-delete-confirm.jpg)：点「口播稿压到 30 秒」的「删除」后的确认框。
- [6-settings-memory-learned-methods-empty.jpg](screenshots/6-settings-memory-learned-methods-empty.jpg)：一条都没有时的「学会的做法」。

截图暴露、已在本票修掉的两处（第 1、4、5、6 张是修完后重拍的）：

- 「+」菜单那行小字原来是「整理成以后能照着做的步骤，存在这台电脑上」，在菜单宽度里折成两行，「脑上」单独落到第二行。改成「整理成照着做的步骤，存在这台电脑上」（繁体同改），一行放下。
- 「学会的做法」原来用设置页的 `ListRow`：它在 40rem 以上是两列网格，右列固定留 13.5–20rem 给控件，描述和空状态只能用卡片左半边，空状态还在「输入框」中间断行。做法行改成文字占满、「删除」靠右；空状态改成 `wide` 行。新测试「gives a 做法 and the empty line the card’s whole width」：做法行退回 `ListRow`、或空状态去掉 `wide`，都会变红。

截图里看到、不是本票引入的：设置里打开确认框时，遮罩在设置面板下面，只有面板外变暗（设置里的确认框都这样）。

