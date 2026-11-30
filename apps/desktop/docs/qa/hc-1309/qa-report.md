# hc-1309 验收记录：Desktop 登录 APEX 账号后用自己的模型 Key

2026-11-29，Mac arm64（macOS 27.0），分支 `claude/hc-1309-desktop-own-key`。

## 结论

开发构建和打包产物上，同一条端到端用例都已通过（打包产物 @ `e651f01857d`）。

打包产物的第一遍（@ `b8116c8d9bf`）在最后一步「切回 APEX 模型（自动）」失败，开发构建上没有暴露。
原因和修法见下文「打包产物上发现的问题」，修复在 `e651f01857d`。

## 怎么跑的

同一条端到端用例 `e2e/own-key-signed-in.spec.ts` 跑了两种构建：

1. **开发构建**：`npm run build` 后用 Electron 跑 `dist/`，引擎是本分支源码。
2. **打包产物**：hc-826 的 APEX Diagnostic Trial（`electron-builder --dir --mac --arm64 --config electron-builder.diagnostic-trial.cjs`）。
   - 独立 appId `com.apexnodes.desktop.diagnostic-trial`，本机 ad-hoc 签名，不自动更新，不注册 `apexnodes://`。
   - 包里写死引擎源码提交（第二遍是 `e651f01857d`），引擎从这个提交的源码跑。
   - 首次启动用全新的空目录（user-data / hermes-home / workspace 都是新建的）。
     启动前只写了诊断启动器本来就会写的标记文件 `.apex-diagnostic-trial.json`。

两种构建都跑真实引擎，外部服务全部换成本机替身：
- APEX 账号服务器：浏览器登录回调、provision-key、工具网关 `/tools/v1/writing/draft`；
- 中转：转给假模型，需要时回 hc-1307 的周额度 402；
- 厂商：OpenAI 形状的假模型。

发往真实厂商的 HTTPS 一律被 `HTTPS_PROXY=http://127.0.0.1:9` 拒掉（api.kimi.com 不在 Desktop 的 NO_PROXY 白名单里），
没有请求离开本机。

### 打包时的一处变通

electron-builder 的打包钩子要求 `build/bundled-runtime/` 里有一份**签名并公证过**的内置引擎包，
而且要和 `apps/desktop/bundled-runtime.json` 完全一致。本机没有 Developer ID，打不出这样的包。

所以打包时临时借用了 0.18.1 正式安装包自带的那一份：
- 引擎 `0d12e53a`，取自本机更新器缓存 `~/Library/Caches/hermes-updater/pending/APEX-0.18.1-mac-arm64.zip`；
- 同时把 `bundled-runtime.json` 临时换成与它配套的版本，打完即还原。

诊断模式从不安装内置引擎包（`electron/packaged-runtime.ts` 的 `shouldInstallPackagedRuntime` 在诊断模式下恒为 false）。
这份包只是躺在 Resources 里，被测的引擎仍是本分支源码。

## 走的路（用户视角）

| 步骤 | 期望 | 开发构建 | 打包产物 |
|---|---|---|---|
| 1 登录 APEX（登录页 →「登录 APEX」→ 浏览器回调） | 第一条消息走中转，带账号 key | 通过 | 通过 |
| 2 中转回周额度 402 | 卡片正文是服务端原话，主按钮是「用我自己的 Key」，没有英文 toast 或横幅 | 通过 | 通过 |
| 3 点「用我自己的 Key」→ 设置 › 模型 → Kimi Code → 填 Key → 保存并使用 | 显示「用我自己的 Key · 正在用」「Kimi Code · kimi-for-coding」；`.env` 里有 Key 和地址；`config.yaml` 主模型是 kimi-coding，且不含 Key | 通过 | 通过 |
| 4 接着发消息 | 这一轮去连 api.kimi.com（被代理端口拒掉），中转一条都没收到 | 通过 | 通过 |
| 5 把 Kimi 地址指到本地替身，重启应用后发一条会调写稿工具的消息 | 续接的主线走自己的 Key（替身收到 `sk-kimi-…`）；写稿工具打到工具网关，带的是账号 key | 通过 | 通过 |
| 6 设置 › 用量 →「对话模型 · 更换」→「切回 APEX 模型（自动）」 | 显示「APEX 模型（自动）· 正在用」；下一条消息走中转，带账号 key | 通过 | 第一遍失败，修复后通过 |

用时：开发构建 27.9 s，打包产物 29.2 s（均为修复后的一遍）。

从修复起，第 6 步之前会先清掉页面记下的中转（见下文），两种构建走的都是按地址查找。

## 打包产物上发现的问题（已修，`e651f01857d`）

第一遍打包产物在第 6 步点「切回 APEX 模型（自动）」后，按钮先变成「正在切换…」，随后弹出：

> 没能切换，请再试一次。
> Unknown provider 'custom:apex-nodes.com'. Check 'hermes model' for available providers, or define it in config.yaml under 'providers:'.

「APEX 模型（自动）」卡片 90 秒内一直没出现「正在用」，用例在这里失败。

**原因**：切回时用的中转名，是页面在切走那一刻记进 localStorage 的。重启后这份记忆是空的，于是退回内置名
`custom:apex-nodes.com`。可是引擎按 `custom_providers` 条目的 `name` 给提供方起名：
- 测试里的本地中转叫 `custom:local-(127.0.0.1:端口)`；
- OneClickSetup 写的条目叫 `APEX`，引擎叫它 `custom:apex`。

在这些机器上，内置名都不存在，引擎直接回 400。开发构建那一遍恰好记住了，所以没暴露。

**修法**：切回时先读主进程的账号状态拿到中转地址，再在引擎的 `GET /api/model/options` 里找地址相同的那一行，用它的名字。
找不到才用记下的，再不行才用内置名；记忆只用来还原原来的档位。

**守卫**：
- `src/lib/own-key.test.ts`：按地址找，不按名字；回退顺序。
- `src/app/settings/product-model-settings.test.tsx`：本机什么都没记时，按地址找到 `custom:local-(127.0.0.1:9)`。
- `tests/apex_overlay/test_own_key_presets.py`：切到六家任一家后，引擎仍列出中转那一行并带地址，按它切回走账号 key；
  条目叫 `APEX` 时内置名回 400，按地址找到 `custom:apex`。
- 端到端第 6 步先清掉这份记忆。

**反向验证**：
- `relayProvider` 恒返回 null → 2 个测试变红；
- 页面切回时不查地址 → 1 个变红；
- 引擎测试的配置去掉中转条目 → 1 个变红。

## 截图（打包产物）

| | |
|---|---|
| 1 周额度用完的卡片 | ![](screenshots/1-weekly-credit-card.jpg) |
| 2 设置 › 模型，切到自己的 Key 后 | ![](screenshots/2-model-settings-own-key.jpg) |
| 3 开着的对话立刻离开中转 | ![](screenshots/3-own-key-turn-left-the-relay.jpg) |
| 4 自己的 Key + 平台工具（写稿） | ![](screenshots/4-own-key-turn-with-a-platform-tool.jpg) |
| 5 切回 APEX 模型后 | ![](screenshots/5-back-on-apex.jpg) |

## 没覆盖到的

- 没用六家的真实 Key 调过真实厂商（手上没有这些 Key）。
  地址、Key 变量和协议由 `tests/apex_overlay/test_own_key_presets.py` 逐家核对：走引擎真实的 `PUT /api/env`、
  `POST /api/model/set` 和运行时解析。
- 诊断包是 ad-hoc 签名，引擎跑源码，不是公证过的正式包；首次安装内置引擎那条路也没走（本改动不涉及）。
  正式包要等发版候选，发版需要用户点头。
- Windows 未测。
