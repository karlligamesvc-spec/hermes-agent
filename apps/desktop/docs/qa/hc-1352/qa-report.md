# hc-1352 助手模板 — 界面截图

这三张截图来自**开发构建的预览页**，不是打包版：真实组件（`BotSheet`、`BotTemplateFirstOpen`）渲染在一张临时 Vite 页面上，Electron 桥用桩代替，由系统 Chrome 无头截图（760×620，2x）。预览页和桩没有提交。

开关：`desktop_features.multi_bot_templates`（本机可用 `APEXNODES_MULTI_BOT_TEMPLATES=1`）。

| 截图 | 状态 |
|---|---|
| `screenshots/01-pick-a-role.jpg` | 点「+」后的第一步：六个现成角色和「从零开始」 |
| `screenshots/02-name-and-look.jpg` | 选了「口播稿助手」：名字、样子、颜色已填好，顶上一行「角色：口播稿助手 · 换一个」 |
| `screenshots/03-first-open.jpg` | 这个助手第一次打开：说出分工，给两句可以点的话（问候语那一句在预览页里是照抄的文案，其余是真实组件） |

没有覆盖：打包版、Windows、深色主题、英文和繁体界面、真实引擎上建一个助手的全过程。
