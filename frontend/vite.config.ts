import { defineConfig } from "vite";
import wails from "@wailsio/runtime/plugins/vite";

// https://vitejs.dev/config/
export default defineConfig({
  server: {
    host: "127.0.0.1",
    port: Number(process.env.WAILS_VITE_PORT) || 9245,
    strictPort: true,
  },
  plugins: [wails("./bindings")],
  test: {
    // e2e/ 是 Playwright 的用例，别让 vitest 收进来。
    exclude: ["e2e/**", "node_modules/**"],
  },
  build: {
    // Vite 8 会把 pixi 拆成多个 chunk，而 pixi 的类之间有初始化顺序依赖；
    // 合成一个 chunk 后 `t is not a constructor` 才不会出现。
    rollupOptions: {
      output: {
        manualChunks(id: string) {
          if (id.includes("node_modules/pixi.js") || id.includes("node_modules/@pixi")) return "pixi";
          return undefined;
        },
      },
    },
  },
});
