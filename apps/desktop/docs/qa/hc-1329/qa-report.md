# hc-1329 — 读自己的抖音账号（Desktop 一半）

## 范围

- 抖音官方命令行工具 douyin-open-cli 1.0.12 现在只开放三项只读能力：自己的作品列表（带点赞、评论、分享、收藏数）、自己的收藏、自己作品的文案。APEX Desktop 只做这三项，不做发布、搜索、评论（抖音已收回）。
- 引擎：三个只读工具 `douyin_my_works`、`douyin_my_favorites`、`douyin_my_video_text`（`apex_overlay/douyin_read.py`），以及登录文件的读保护（`apex_overlay/douyin_guard.py`）。
- 主进程：下载并校验固定版本的 CLI、扫码连接、断开（`electron/apex-douyin-account.ts`），开关 `desktop_features.douyin`（`electron/apex-douyin.ts`）。
- 界面：对话里的结果卡片（`components/chat/douyin-cards.tsx`），「连接微信和飞书」页里的抖音连接区（`app/im-entry/douyin-connection.tsx`），「看过程」里三个步骤的名字。
- 服务端一半在 apex-nodes 的配对 PR：权益 `douyin_read`（默认关）、`GET /api/v1/desktop/douyin`、平台技能 `douyin-my-account`。

## 改后的样子

截图来自开发页面：临时 Vite 页渲染真实组件，数据全部是编的，Electron 桥用替身。**不是打包产物，也没有连真实抖音账号。**

扫码框里的二维码也是替身：替身桥给的是编的地址 `https://api.amemv.com/passport/open/device_code/?code=PREVIEW-ONLY`，不是 CLI 的 `auth login --begin` 返回的真授权地址。已用 OpenCV 解码 06 号截图核对过；其余截图里没有二维码。

| 状态 | 样子 | 截图 |
|---|---|---|
| 作品 | 表格：发布时间、标题、点赞、评论、分享、收藏；过万写「2.3万」；先显示 8 条，「展开全部 12 条」；每行「看文案」；还有更早的作品时「读更早的」 | `screenshots/01-chat-cards-zh.jpg` |
| 展开并按点赞排序 | 点表头排序，再点一次反过来 | `screenshots/02-chat-works-expanded-sorted-zh.jpg` |
| 收藏 | 第一列换成作者；别人的视频没有标题时写「（没有标题）」；没有「看文案」 | `screenshots/01-chat-cards-zh.jpg` |
| 文案 | 字数、读取日期；长文折叠 6 行，「展开」「复制」 | `screenshots/01-chat-cards-zh.jpg` |
| 没连接 | 「还没有连接抖音」+「去连接」，点了打开「连接微信和飞书」 | `screenshots/09-chat-not-connected-zh.jpg` |
| 深色 / 英文 | 同上 | `screenshots/03-chat-cards-dark-zh.jpg`、`screenshots/04-chat-cards-en.jpg` |
| 连接区：未连接 | 「抖音（只读）」，说明能读什么、只读、登录只留在这台电脑；「连接」 | `screenshots/05-settings-not-connected-zh.jpg` |
| 扫码 | 二维码（真用时画的是抖音给的授权页；截图里是上面那个替身地址），「等你在手机上确认…」，说明授权的是只读权限 | `screenshots/06-settings-scan-dialog-zh.jpg` |
| 已连接 / 已过期 | 「已连接」+「断开」；「连接已过期，请重新连接」+「重新连接」 | `screenshots/07-settings-connected-zh.jpg`、`screenshots/08-settings-expired-zh.jpg` |
| CLI 对不上 | 扫码框里说「抖音那边的工具更新了，和我们核对过的版本对不上……暂时连不上」，只有「关闭」，没有「再试一次」 | 没截图；文案和按钮由 `douyin-connection.test.tsx` 钉着 |

## 规则

- 只有这些都满足才出现抖音（连接区、三个工具、技能）：开关 `desktop_features.douyin` 打开（或本机 `APEXNODES_DOUYIN=1`）；macOS（服务端只给 Apple 芯片 Mac 固定了 CLI 包）；已登录；服务端说这个账号开了 `douyin_read`。少一项就什么都不显示，工具也不注册。
- 卡片上的按钮只替用户发一句话（「读一下我这条抖音作品的文案：…」「继续读我更早的抖音作品。」），助手不能接话时按钮变灰。卡片自己不调用工具。
- 只有点「连接」才下载 CLI，而且只从抖音自己的发布地址 `https://lf-aihub.douyinpic.com` 下（写死在主进程里，服务端只给版本号和校验值）。先核对整个包的大小和 sha256，再只取出可执行文件，核对后装进本机账号目录，只有当前用户能读写。对不上就说明原因，不装别的版本；服务端换了钉住的版本以后，以前连过的电脑显示「连接已过期」。
- 行里的链接只认 `https://www.douyin.com/video/<作品 ID>`；分享短链带设备号，一律不显示。
- 登录文件只在本机 `<Hermes 根目录>/apex/douyin/accounts/<账号>/`；助手的文件工具读不了这个目录，终端里直接跑 CLI 或碰这个目录要先问用户。

## 和方案不一样的地方 / 还没做的

- v1 不显示封面：封面地址很长、会过期，还要多花模型 token。
- 收藏没有「拆解」按钮：抖音只给读自己作品的文案，别人的视频读不到（28001007）。
- 权益关掉以后，本机的抖音登录还留在磁盘上，界面上也没有断开入口（读保护仍然生效）。要彻底清掉，得在权益关掉之前先断开。
- Windows 不显示：服务端没有给 Windows 固定 CLI 包，Windows 的 1.0.12 包也还没批准下载。
- 抖音 SDK 会在真实用户目录写 `~/Library/Application Support/device-register/`，这不在我们的账号目录里。
- 真实账号的端到端验收（打包产物 + 服务端开权益 + 扫码）还没做，要等服务端部署并打开内测账号以后。
