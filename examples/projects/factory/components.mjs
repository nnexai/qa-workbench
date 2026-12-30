// The Desk tests use node:test, extensionless TSX imports and React's JSX runtime.
// Compile their existing assertions with the project's locked Vite installation.
import { mkdirSync } from "node:fs"
import { createRequire } from "node:module"
import { resolve } from "node:path"

const { build } = await import(createRequire(resolve("package.json")).resolve("vite"))
const outDir = ".qa-components"
mkdirSync(outDir)
await build({
  configFile: false,
  mode: "test",
  logLevel: "warn",
  build: {
    ssr: true,
    outDir,
    emptyOutDir: false,
    rolldownOptions: {
      input: process.argv[2] === "item" ? ["ItemOutcome.test.tsx"] : ["Repair.test.tsx", "ReviewTime.test.tsx", "ItemOutcome.test.tsx"],
      output: { entryFileNames: "[name].mjs" },
    },
  },
})
