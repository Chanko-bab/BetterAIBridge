import {describe, expect, it} from "vitest";
import {restartBar, rowsHtml} from "../../src/panel/module/settings";

const view = (extra: Record<string, unknown>) => ({
    title: "设置",
    fields: [
        {key: "name", label: "名字", type: "string", required: true},
        {key: "limit", label: "上限", type: "number"},
    ],
    values: {name: "旧值", limit: 10},
    hasSchema: true,
    ...extra,
});

describe("设置：字段级错误", () => {
    it("错误行有 ms-invalid、ms-err、data-testid，且输入值保留", () => {
        const html = rowsHtml(view({values: {name: "新值"}, fieldErrors: {name: "名字不能为空"}}));
        expect(html).toContain("ms-invalid");
        expect(html).toContain("ms-err");
        expect(html).toContain("名字不能为空");
        expect(html).toContain('data-testid="settings-field-name"');
        expect(html).toContain('value="新值"');
        // 没报错的字段不标红。
        const errRows = html.split("ms-invalid").length - 1;
        expect(errRows).toBe(1);
    });

    it("没有 fieldErrors 时不出红框", () => {
        const html = rowsHtml(view({}));
        expect(html).not.toContain("ms-invalid");
        expect(html).not.toContain("ms-err");
    });
});

describe("设置：重启提示", () => {
    it("restartRequired 时出现重启条与按钮", () => {
        const html = restartBar(view({restartRequired: true, running: true}));
        expect(html).toContain('data-testid="ms-restart"');
        expect(html).toContain("重启 PBAB");
    });

    it("不需要重启时为空", () => {
        expect(restartBar(view({restartRequired: false}))).toBe("");
    });
});
