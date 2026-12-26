import { resolve } from "node:path"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig } from "electron-vite"

const shared = resolve("src/shared")

export default defineConfig({
  main: {
    resolve: { alias: { "@shared": shared } },
    // mcp.js is a program of its own, started by Claude.
    build: { rollupOptions: { input: { index: resolve("src/main/index.ts"), mcp: resolve("src/main/mcp.ts") } } },
  },
  preload: {
    resolve: { alias: { "@shared": shared } },
    // Sandboxed preload scripts must be CommonJS.
    build: { rollupOptions: { output: { format: "cjs", entryFileNames: "[name].cjs" } } },
  },
  renderer: {
    resolve: { alias: { "@": resolve("src/renderer/src"), "@shared": shared } },
    plugins: [react(), tailwindcss()],
    build: {
      // The page only allows its own files, so small fonts must not become data: URLs.
      assetsInlineLimit: 0,
      rollupOptions: { input: { index: resolve("src/renderer/index.html"), pill: resolve("src/renderer/pill.html") } },
    },
  },
})
