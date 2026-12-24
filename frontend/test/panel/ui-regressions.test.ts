import {describe, expect, it} from "vitest";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {fileURLToPath} from "node:url";

const frontendRoot = fileURLToPath(new URL("../..", import.meta.url));
const read = (rel: string) => readFileSync(join(frontendRoot, rel), "utf8");
const style = read("public/style.css");
const folderCss = read("public/folder-v2.css");
const folderSrc = read("src/panel/folder/page.ts");
const routerSrc = read("src/panel/shell/router.ts");

describe("2026-12-23 三个 UI 回归修复", () => {
    it("回收站弹层挂到 body：遮罩覆盖整窗，不随 .page-in transform 缩进内容区", () => {
        expect(folderSrc).toContain("document.body.appendChild(modalRoot)");
        expect(folderSrc).not.toContain('<div class="fv2-modal-root" id="fv-modal-root"></div>');
        expect(folderSrc).toContain("export function disposeFolderPage");
        expect(folderSrc).toContain("if (modalRoot.isConnected) modalRoot.remove()");
        expect(routerSrc).toContain("folder: disposeFolderPage");
        expect(folderCss).toMatch(/\.fv2-overlay\s*\{[^}]*position:\s*fixed;[^}]*inset:\s*0/);
    });

    it("立绘操作台禁止整栏文字被拖选；输入框仍可选中输入", () => {
        expect(style).toMatch(/\.l2d-side\s*\{[^}]*user-select:\s*none/);
        expect(style).toMatch(/\.l2d-side\s*\{[^}]*\-webkit-user-select:\s*none/);
        expect(style).not.toMatch(/\.l2d-side\s*\{[^}]*user-select:\s*text/);
        // 全局 input/textarea 的文本选择规则还在，不能因为禁选把输入框也禁了。
        expect(style).toMatch(/input,\s*textarea,\s*select,\s*\[contenteditable="true"\]\s*\{[^}]*user-select:\s*text/);
    });

    it("日志页模组审计卡在包装 div 里仍与上一张卡保持 24px 栏距", () => {
        expect(style).toContain("#mod-audit-all > .card { margin-top: var(--gap-rail); }");
        expect(style).toContain(".card + .card { margin-top: var(--gap-rail); }");
    });
});
