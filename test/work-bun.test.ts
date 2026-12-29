import { temp } from "./support.ts"
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { InputError } from "../src/model.ts"
import { checkBunInstall } from "../src/work/bun.ts"

function fixture() {
  const tree = realpathSync(mkdtempSync(join(temp, "bun-")))
  const local = join(tree, "node_modules")
  const manifest = {
    dependencies: { alias: "npm:@vendor/module@^1", shared: "^2" },
    devDependencies: { "@tools/check": "1.0.0" },
    optionalDependencies: { platform: "*" },
  }
  const packages = {
    alias: [
      "@vendor/module@1.2.0",
      "",
      {
        dependencies: { shared: "^1" },
        peerDependencies: { accelerator: "*" },
        optionalPeers: ["accelerator"],
      },
    ],
    "alias/shared": ["shared@1.0.0", "", {}],
    shared: ["shared@2.0.0", "", {}],
    "@tools/check": ["@tools/check@1.0.0", "", {}],
    platform: ["platform@1.0.0", "", { dependencies: { helper: "*" } }],
    helper: ["helper@1.0.0", "", {}],
  }
  function install(path: string, name: string, version: string) {
    const dir = join(local, path)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name, version }))
  }
  const lock = { lockfileVersion: 1, workspaces: { "": manifest }, packages }
  writeFileSync(join(tree, "bun.lock"), JSON.stringify(lock).slice(0, -1) + ",\n}")
  writeFileSync(join(tree, "package.json"), JSON.stringify(manifest))
  install("alias", "@vendor/module", "1.2.0")
  install("alias/node_modules/shared", "shared", "1.0.0")
  install("shared", "shared", "2.0.0")
  install("@tools/check", "@tools/check", "1.0.0")
  return { tree, local, install, check: () => checkBunInstall(tree, local) }
}

test("Bun accepts hoisted aliases, nested versions, scoped packages and omitted optional trees", () => {
  fixture().check()
})

test("Bun requires each installed package name and version to match its own locked location", () => {
  const { install, check } = fixture()
  install("alias", "alias", "1.2.0")
  assert.throws(check, InputError)
  install("alias", "@vendor/module", "1.2.0")
  install("alias/node_modules/shared", "shared", "2.0.0")
  assert.throws(check, InputError)
  install("alias/node_modules/shared", "shared", "1.0.0")
  install("extra", "extra", "1.0.0")
  assert.throws(check, InputError)
})

test("Bun rejects missing direct and nested dependencies even with another version at the root", () => {
  for (const path of ["@tools/check", "alias/node_modules/shared"]) {
    const { local, check } = fixture()
    rmSync(join(local, path), { recursive: true })
    assert.throws(check, InputError)
  }
})

test("Bun rejects an outdated manifest and an unreadable lock", () => {
  const { tree, check } = fixture()
  writeFileSync(join(tree, "package.json"), JSON.stringify({ dependencies: { shared: "^3" } }))
  assert.throws(check, InputError)
  const other = fixture()
  writeFileSync(join(other.tree, "bun.lock"), "invalid lock")
  assert.throws(other.check, InputError)
})

test("Bun refuses links in metadata and module paths", { skip: process.platform === "win32" }, () => {
  for (const path of [
    "bun.lock",
    "package.json",
    "node_modules/@tools",
    "node_modules/alias/package.json",
    "node_modules/alias/node_modules",
  ]) {
    const { tree, check } = fixture()
    const link = join(tree, path)
    const target = join(tree, "original")
    renameSync(link, target)
    symlinkSync(target, link)
    assert.throws(check, InputError)
  }
})
