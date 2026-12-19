import {defineConfig} from "@playwright/test";

// 桌面应用不经过浏览器：Playwright 通过 CDP 连到 Wails 的 WebView2。
// 启动器需带 WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9222（tools/ui-e2e.ps1 已处理）。
// 依赖不在默认 devDependencies 里，装了才跑：npm i -D @playwright/test && npx playwright install chromium
export default defineConfig({
    testDir: "./e2e",
    timeout: 60_000,
    expect: {timeout: 15_000},
    fullyParallel: false,
    workers: 1,
    reporter: [["list"]],
    use: {
        trace: "retain-on-failure",
    },
});
