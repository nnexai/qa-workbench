import { execFileSync } from "node:child_process"
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"

if (existsSync(".git") || process.env.FLUTTER_ROOT !== "/sdk" || process.env.PUB_CACHE !== "/pub") {
  throw Error("Build only in the workbench's disposable Timekeeper and Flutter overlays")
}
// Rebuild the SDK's package references inside the overlay. Absolute paths in
// the host cache point outside the sandbox and can trigger an online refresh.
execFileSync(
  "/sdk/bin/cache/dart-sdk/bin/dart",
  [
    "pub",
    "--suppress-analytics",
    "--directory",
    "/sdk/packages/flutter_tools",
    "get",
    "--offline",
    "--enforce-lockfile",
  ],
  { stdio: "inherit" },
)
const flutter = (...args) => execFileSync("flutter", args, { stdio: "inherit" })
flutter("pub", "get", "--offline", "--enforce-lockfile")
const entry = ".dart_tool/qa-timekeeper.dart"
copyFileSync(new URL("./seed.dart", import.meta.url), entry)
const output = resolve("build/qa-timekeeper")
flutter(
  "build",
  "web",
  "--release",
  "--no-pub",
  "--no-web-resources-cdn",
  "--no-wasm-dry-run",
  "--target",
  entry,
  "--output",
  output,
)

// CanvasKit otherwise tries to fetch its default typeface from the network.
const assets = join(output, "assets")
const manifest = join(assets, "FontManifest.json")
const fonts = JSON.parse(readFileSync(manifest, "utf8"))
if (!fonts.some((entry) => entry.family === "Roboto")) {
  const sdk = join(process.env.FLUTTER_ROOT, "bin/cache/artifacts/material_fonts")
  const files = readdirSync(sdk).filter((file) => /^Roboto-.*\.ttf$/.test(file))
  if (!files.length) throw Error("Flutter SDK has no Roboto fonts")
  mkdirSync(join(assets, "qa-fonts"), { recursive: true })
  for (const file of files) copyFileSync(join(sdk, file), join(assets, "qa-fonts", file))
  fonts.push({ family: "Roboto", fonts: files.map((file) => ({ asset: "qa-fonts/" + file })) })
  writeFileSync(manifest, JSON.stringify(fonts))
}
