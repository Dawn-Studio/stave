import { resolve } from "node:path"
import { defineConfig } from "vite"

// The search server for Claude: one file that any recent Node can run, so that the app itself does not have to act as Node.
export default defineConfig({
  resolve: { alias: { "@shared": resolve("src/shared") } },
  ssr: { noExternal: true },
  build: { ssr: resolve("src/main/mcp.ts"), outDir: "out/mcp", target: "node22", rollupOptions: { output: { entryFileNames: "mcp.mjs", codeSplitting: false } } },
})
