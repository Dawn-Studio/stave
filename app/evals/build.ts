// Not a test: `pnpm eval` uses vitest to run TypeScript with the app's import paths.
import { it } from "vitest"
import { buildArchive } from "./archive"
it("builds the archive", () => buildArchive(process.env.OWN_FLOW_EVAL!))
