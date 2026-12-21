/// <reference types="vitest/config" />
import { renderBrandHtml } from "./scripts/brand-html.js";
import { brand } from "./src/shared/config/index.js";
import { readFileSync } from "node:fs";
import path from "node:path";
import { sentryVitePlugin } from "@sentry/vite-plugin";
import react from "@vitejs/plugin-react";
import { defaultClientConditions, defaultServerConditions, defineConfig } from "vite";
import { parseChangelog } from "./src/shared/changelog.js";
import { canvasValidatorPlugin } from "./scripts/canvas-validator-plugin.js";

const packageJson = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as {
  name: string;
  version: string;
};
// 发行后将隐藏的源地图上传到哨兵公司并删除，因此包件从不运送。
const sentryAuthToken = process.env.SENTRY_AUTH_TOKEN?.trim();

export default defineConfig({
  base: "./",
  define: {
    __APP_VERSION__: JSON.stringify(packageJson.version),
    __APP_CHANGELOG__: JSON.stringify(parseChangelog(readFileSync(new URL("./CHANGELOG.md", import.meta.url), "utf8"))),
  },
  // 工作区包在开发和测试中解决他们的 TypeScript 源。
  resolve: {
    alias: [
      { find: "@", replacement: path.resolve(import.meta.dirname, "src/renderer") },
      { find: "@shared", replacement: path.resolve(import.meta.dirname, "src/shared") },
      { find: /^@brand\/logo\.svg(?=\?|$)/, replacement: path.resolve(import.meta.dirname, "config", brand.logo.source) },
    ],
    conditions: ["ohmygame-source", ...defaultClientConditions],
  },
  ssr: { resolve: { conditions: ["ohmygame-source", ...defaultServerConditions] } },
  plugins: [
    {
      name: "product-brand",
      transformIndexHtml: { order: "pre", handler: renderBrandHtml },
    },
    canvasValidatorPlugin(),
    react(),
    sentryAuthToken
      ? sentryVitePlugin({
          org: "whitetower-hk-limited",
          project: "ohmygame",
          authToken: sentryAuthToken,
          telemetry: false,
          // 默认匹配发布 @sentry/electron 报告。
          release: { name: `${packageJson.name}@${packageJson.version}`, inject: false },
          sourcemaps: { filesToDeleteAfterUpload: ["dist/renderer/**/*.map"] },
        })
      : undefined,
  ],
  build: {
    outDir: "dist/renderer",
    emptyOutDir: true,
    sourcemap: sentryAuthToken ? "hidden" : false,
    rolldownOptions: {
      input: {
        main: path.resolve(import.meta.dirname, "index.html"),
        webGameHost: path.resolve(import.meta.dirname, "web-game-host.html"),
        gameRecorder: path.resolve(import.meta.dirname, "game-recorder.html"),
      },
    },
  },
  test: {
    include: ["test/**/*.test.{ts,tsx}"],
    setupFiles: ["test/provider-environment.ts", "test/dom-environment.ts"],
    // 真正的编译器构建和语法初始化需要在 Bun 上设定界限的并行主义。
    maxWorkers: 4,
    // 可玩性构建测试运行真实的 esbuild/vite 构建并超过平行负载下的5s默认值。
    testTimeout: 30_000,
    // 等待产卵过程的投影需要超过平行负载下1s默认值。
    expect: { poll: { timeout: 10_000 } },
  },
  optimizeDeps: {
    // 只有懒惰的导入到达模型查看器，所以启动扫描错过了它，并且中段重新优化可以离开dev服务器回答504。
    include: ["@google/model-viewer"],
  },
  server: {
    strictPort: true,
    watch: { ignored: ["**/.data/**", "**/dist/**"] },
    proxy: {
      "/api": {
        target: "http://127.0.0.1:43110",
        changeOrigin: false,
        rewrite: (path) => path.replace(/^\/api/, ""),
      },
    },
  },
});
