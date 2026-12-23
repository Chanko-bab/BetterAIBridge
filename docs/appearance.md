# L3 外观：图册、字体、字号、主题、窗口

## 1. 背景图册

- 图册就是 `<agent>/entity/appearance/` 目录里的图片（平铺，不分子目录），旧版 `background.*` 自动成为其中一项，不需要迁移。
- 支持 PNG / JPEG / GIF；单张 ≤24 MB、至少 320×240；图册最多 24 张。
- 配置 `entity/config/appearance.json` 只记「当前用哪张」：
  ```json
  {"image": "bg-1722334455667.jpg", "opacity": 1, "font": "Segoe UI", "fontSize": 110}
  ```
- 导入：`SaveBackground(dataURL, opacity)` 写 `bg-<纳秒>.<ext>` 并切到它，**不删旧图**。
- 切换：`UseBackground(name)`；空名 = 自带默认图。
- 删除：`DeleteBackground(name)`；删的是当前图就回到默认。
- 「用默认图」只清 `image` 字段，图册里的图都留着。
- 读取：`/background`（当前图）或 `/background?img=<name>`（指定图，图册缩略图用）；非法名字 404，`Cache-Control: no-store`。

## 2. 字体与字号

- 字体白名单：`系统默认` / 微软雅黑 UI / 微软雅黑 / 等线 / 宋体 / Segoe UI；其它值回落默认。
- 字号只有 100 / 110 / 120（整页 `zoom`），其它值回落 100。
- 落盘字段 `font`、`fontSize`；前端把字体写到 `--font-ui`、缩放写到 `--ui-zoom`；`#app { zoom: var(--ui-zoom) }`。
- 字体、字号都是本机偏好，不进提示词，不影响数据。

## 3. 主题

- 浅色 / 深色 / 跟随系统；存 localStorage `bab.theme`。
- 跟随系统时监听 `prefers-color-scheme` 变化，切换后即时生效。

## 4. 窗口

- 外观页底部“窗口”卡片显示当前尺寸，并提供紧凑 `960×620` / 标准 `1180×780` / 宽屏 `1440×900` 三档预设。
- 点击预设会立即调整窗口大小，尽量保持窗口位置并把窗口限制在屏幕可见范围内，同时写入该智能体的 `entity/config/window.json`；手动拖边缩放仍然可用。
- 窗口尺寸与位置仍由 Go 侧 `window_state.go` 持久化，预设不会改变手动调整后保存的位置。

## 5. 边界

- 图册与字号只作用于控制面板窗口，不影响安装器的BAB主页窗口（BAB主页没有内核）。
- 图片只在本机；`/background` 只监听 127.0.0.1。
- 缩略图直接用原图（同 URL），不做二次压缩；图册大了会慢，26 张上限就是为这个。

## 6. 测试

`appearance_test.go` 12 例：导入进图册、坏输入、过小图、两次导入并存、切换与非法名字、reset 保留图册、删除清理当前项、字体字号归一化、浓淡、按名取图与 404、缺文件回落、浓淡夹紧。

`window-size.test.ts` 8 例：预设定义、尺寸显示、最近预设匹配、位置保持与屏幕边界夹紧；`window_state_test.go` 覆盖窗口配置默认值、读写、过小值夹紧与坏 JSON。
