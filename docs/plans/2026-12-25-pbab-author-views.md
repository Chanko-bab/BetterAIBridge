# PBAB 作者视图优化方案

> 日期：2026-12-25。用户选择“作者视图优化”并下达开工。范围：`views` 的 `html` / `iframe` 两种作者视图；不重做旧协议和其它 PBAB 页面。

## 1. 设计方向

- **iframe = 动态页面**：每个视图有独立地址 `/?view=<key>`（保留在 loopback 根地址，模组可读取 query 决定显示哪页）；允许脚本、表单、同源自身存储，加 sandbox 限制。高度支持 `compact / tall / fill`，默认 `compact`。加载有状态、失败/超时显示原因并可重试；视图头提供刷新；仅进入可视区域后才在连续两帧后赋 `src`，保留 WebView2 不灰屏的延迟赋值。
- **HTML = 静态片段**：`views/<key>.html` 放进无可执行脚本的 sandboxed `srcdoc` iframe，CSS/ID 与宿主完全隔离，事件属性/脚本无法在控制面板域执行；高度同用 `compact / tall / fill`。需要脚本/交互时改用 `iframe` 视图。
- 两种视图都放在统一的 `.mod-view` 卡片内；刷新按钮可重新加载 iframe（带重试时间戳）或重新载入 HTML srcdoc。模组启用/升级/重启后由现有整页 reload 重新创建视图，拿到新端口/新内容。

## 2. 契约

`module.json` 的 `views[]` 增加可选 `height`：`compact`（320px）、`tall`（560px）、`fill`（响应式，clamp 420px～820px），缺省 `compact`；其它值安装校验拒绝。例：

```json
{"key":"chat","title":"聊天","kind":"iframe","height":"fill"}
{"key":"overview","title":"概览","kind":"html","height":"tall"}
```

## 3. 落点

- Go：`module.go` 的 `ModuleViewSlot` 与 `readManifest` 校验；`docs/module-bridge.md`。
- 前端：`panel/module/page_layout.ts` 生成受控视图卡片/iframe/sandbox/高度类；新增 `panel/module/views.ts` 管理懒加载、延时赋值、加载/超时/错误/重试/刷新；`page.ts` 调用挂载并移除旧的两帧裸 iframe 循环；`style.css` 视图头和状态层。
- Python 工具箱 README 补 `height` 与 iframe query 约定；模板保持现有 HTML 概览可用。

## 4. 验收

- `views` 声明非法 `height` 时 `readManifest` 返回错误；缺省/三档合法。
- iframe HTML 含 `data-src="http://127.0.0.1:<port>/?view=<key>"`、sandbox 属性、高度类，且不出现 `loading="lazy"`。
- HTML 视图内容经属性转义进入 `srcdoc`，sandbox 不允许脚本；内容中的 `<script>` 不会成为宿主 DOM 节点。
- 页面不直接赋 iframe `src`；进入可视区后连续两帧再加载。加载状态在成功时隐藏，失败/超时可重试；刷新按钮可重载两种视图。
- 既有 Go 测试、前端 tsc/vitest、Python 工具箱 31 项与 `tools/build.ps1` 通过；新增 Go 校验/视图单测与前端布局断言。

## 5. 实施结果（2026-12-25）

- Go：`ModuleViewSlot` 新增 `Height`；`readManifest` 规范化 kind/height 并拒绝未知高度。新增 `TestViewHeightManifestValidation`。
- 前端：`page_layout.ts` 的 `viewSection` 统一生成 `.mod-view` 卡片；iframe 地址 `/?view=<key>`、sandbox、状态/重试层、高度类；HTML 改为 attribute-escaped `srcdoc` + `sandbox=""`。新增 `panel/module/views.ts`：IntersectionObserver 懒触发 → requestAnimationFrame 连续两帧后赋 src、12 秒超时、加载/失败/重试、刷新、HTML 克隆重载；`page.ts` 调用统一加载器。样式新增视图头、三档高度和状态层。
- 工具箱：checker 接受 `iframe` 视图、可选 `height` 三档；README 与 `docs/module-bridge.md` 同步。已用真实 CLI 生成项目验证 `kind=iframe,height=fill`（无需视图文件）检查通过。
- 验证：Go 全量 `go test -count=1 -ldflags '-X betteraibridge.appVersion=0.7.0' .` 通过（53.190s，含 Python e2e）；前端 tsc 0、vitest **112 文件 / 873 项通过**；Python 工具箱 **31 项通过**（72.433s）；`go vet .`、`tools/build.ps1` 通过，exe 29,224,448 B / 2026-12-25 18:10:24。
