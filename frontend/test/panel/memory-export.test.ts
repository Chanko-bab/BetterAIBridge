import {describe, expect, it} from "vitest";
import {memorySection} from "../../src/panel/settings/memory";

describe("设置 · 记忆导出按钮", () => {
    it("按钮用当前智能体名显示“导出 XX的记忆”", () => {
        const html = memorySection("枫");
        expect(html).toContain('id="mem-export"');
        expect(html).toContain(">导出枫的记忆</button>");
        expect(html).not.toContain("导出我的记忆");
    });

    it("空名回退为“我的记忆”，与后端回退一致", () => {
        expect(memorySection("")).toContain(">导出我的记忆</button>");
        expect(memorySection("   ")).toContain(">导出我的记忆</button>");
    });

    it("智能体名里的 HTML 特殊字符被转义", () => {
        const html = memorySection("<b>枫</b>");
        expect(html).toContain(">导出&lt;b&gt;枫&lt;/b&gt;的记忆</button>");
        expect(html).not.toContain(">导出<b>枫</b>的记忆");
    });
});
