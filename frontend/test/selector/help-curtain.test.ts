import {describe, expect, it} from "vitest";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {helpDocMarkup} from "../../src/selector/home/help";

const frontendRoot = fileURLToPath(new URL("../..", import.meta.url));
const cards = readFileSync(join(frontendRoot, "src", "selector", "home", "cards.ts"), "utf8");
const css = readFileSync(join(frontendRoot, "public", "style.css"), "utf8");

describe("BAB主页说明帷幕", () => {
    it("说明正文已接入，不再留空白占位", () => {
        expect(cards).toContain('import {helpDocMarkup} from "./help"');
        expect(cards).toContain("${helpDocMarkup()}");
        expect(cards).not.toContain("selector-curtain-placeholder");
        expect(css).not.toContain("selector-curtain-placeholder");
    });

    it("正文覆盖开始使用、主页、面板、模组、隐私与常见问题，并使用统一术语", () => {
        const html = helpDocMarkup();
        for (const heading of ["从这里开始", "BAB主页", "控制面板里有什么", "PBAB、模组与门", "数据与隐私", "常见问题"]) {
            expect(html).toContain(heading);
        }
        expect(html).toContain("BAB（全名 BetterAIBridge）");
        expect(html).not.toMatch(/启动器|选择器/);
    });
});
