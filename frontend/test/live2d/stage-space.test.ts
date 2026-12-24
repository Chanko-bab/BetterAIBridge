import { describe, expect, it } from "vitest";
import { createSpace, FIT_RATIO } from "../../src/live2d/stage/space";
import { STAGE_BASE_OFFSET_Y } from "../../src/live2d/view/view-settings";

function makeSpace() {
    const baseW = 1000;
    const baseH = 2000;
    const model = {
        width: baseW,
        get height() { return baseH * this.scale.y; },
        scale: {
            x: 1,
            y: 1,
            set(x: number, y = x) { this.x = x; this.y = y; },
        },
        position: {
            x: 0,
            y: 0,
            set(x: number, y: number) { this.x = x; this.y = y; },
        },
    };
    const canvas = { style: {} as CSSStyleDeclaration };
    const screen = { width: 0, height: 0 };
    const view = { scale: 1, offsetX: 0, offsetY: 0, idleMotion: true };
    let refreshes = 0;
    const space = createSpace({
        app: {
            screen,
            renderer: {
                resize(w: number, h: number) {
                    screen.width = w;
                    screen.height = h;
                },
            },
        },
        canvas: canvas as unknown as HTMLCanvasElement,
        model,
        view: () => view,
    });
    space.setRefresh(() => { refreshes += 1; });
    return { space, model, canvas, screen, view, refreshes: () => refreshes };
}

describe("live2d stage space resize", () => {
    it("窗口缩小后按新宿主宽度重算缩放，不会沿用上一次画布宽度", () => {
        const { space, model, canvas, screen, refreshes } = makeSpace();

        space.applySize(800);
        expect(screen.width).toBe(800);
        expect(model.scale.x).toBeCloseTo(800 / 1000 * FIT_RATIO, 8);
        expect(canvas.style.width).toBe("800px");
        expect(model.position.x).toBeCloseTo(400, 8);

        // 真实 ResizeObserver 先给新宽度，而此时 app.screen.width 仍是旧值 800。
        space.applySize(600);
        expect(screen.width).toBe(600);
        expect(model.scale.x).toBeCloseTo(600 / 1000 * FIT_RATIO, 8);
        expect(canvas.style.width).toBe("600px");
        expect(canvas.style.height).toBe(`${Math.round(model.height)}px`);
        expect(model.position.x).toBeCloseTo(300, 8);
        expect(model.position.y).toBeCloseTo(Math.round(model.height) + STAGE_BASE_OFFSET_Y, 8);
        expect(refreshes()).toBe(2);
    });

    it("放大同样按本次宽度；第二次变化不产生一步滞后", () => {
        const { space, model, screen } = makeSpace();
        space.applySize(700);
        const before = model.scale.x;
        expect(before).toBeCloseTo(700 / 1000 * FIT_RATIO, 8);
        space.applySize(1100);
        expect(screen.width).toBe(1100);
        expect(model.scale.x).toBeCloseTo(1100 / 1000 * FIT_RATIO, 8);
        expect(model.position.x).toBeCloseTo(550, 8);
    });

    it("大小倍率仍叠加在新的宽度拟合上", () => {
        const { space, model, view } = makeSpace();
        view.scale = 1.25;
        space.applySize(600);
        expect(model.scale.x).toBeCloseTo((600 / 1000 * FIT_RATIO) * 1.25, 8);
    });
});
