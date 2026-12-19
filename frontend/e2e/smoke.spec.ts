import {chromium, expect, test, type Browser, type Page} from "@playwright/test";

// 冒烟：连上启动器的 WebView2（CDP 9222），走「选智能体 → PBAB → 进一个模组页」。
// 只读断言为主；不做安装/卸载这类破坏性操作。
let browser: Browser;
let page: Page;

test.beforeAll(async () => {
    browser = await chromium.connectOverCDP(process.env.BAB_CDP_URL || "http://127.0.0.1:9222");
    const ctx = browser.contexts()[0] || (await browser.newContext());
    page = ctx.pages()[0] || (await ctx.newPage());
    await page.waitForLoadState("domcontentloaded");
});

test.afterAll(async () => {
    await browser?.close().catch(() => undefined);
});

test("冒烟：启动器起来了，且能进 PBAB", async () => {
    // 选择智能体卡片（标题为「选择或创建智能体」）。
    const picker = page.getByText("选择或创建智能体");
    if (await picker.count()) {
        await page.locator(".agent-card, .picker-card, [data-testid^=\"agent-card\"]").first().click();
    }
    const nav = page.getByText("PBAB", {exact: true}).first();
    await expect(nav).toBeVisible({timeout: 20_000});
    await nav.click();
    await expect(page.getByText("安装 .pbab").first()).toBeVisible({timeout: 20_000});
});

test("W5-T2：门模组的「换选」浮层能打开", async () => {
    const gateRow = page.locator("[data-testid^=\"module-card-\"]").filter({hasText: "门模组"}).first();
    if (!(await gateRow.count())) test.skip(true, "这台机器上还没有门模组");
    const open = gateRow.locator("[data-testid^=\"gate-adopt-open-\"]");
    if (!(await open.count())) test.skip(true, "门模组没有换选按钮");
    await open.click();
    await expect(page.locator("[data-testid=\"gate-adopt-popover\"]")).toBeVisible();
});
