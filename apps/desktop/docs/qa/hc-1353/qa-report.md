# hc-1353 助手主页 — 界面截图

这两张截图来自**开发构建的预览页**，不是打包版：真实的 `SingleThreadHeader` 渲染在一张临时 Vite 页面上，Electron 桥用桩代替（定时运行的列表是桩给的四条假数据），由系统 Chrome 无头截图（760×620，2x）。预览页和桩没有提交。

开关：`desktop_features.assistant_home`（本机可用 `APEXNODES_ASSISTANT_HOME=1`）。

| 截图 | 状态 |
|---|---|
| `screenshots/01-assistant-home.jpg` | 多个助手时点开「剪辑助手」的药丸：分工、现在、定时运行（最近三个，「还有 1 个」是停掉的那个），「全部定时运行」 |
| `screenshots/02-apex-home-no-runs.jpg` | 只有 APEX、没有定时运行时 |

没有覆盖：打包版、Windows、深色主题、**真实窗口标题栏里药丸能不能点**（预览页没有窗口拖拽区）、真实引擎返回的定时运行、正在做事和等你确认时的「现在」。
