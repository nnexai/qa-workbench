import { temp } from "./support.ts"
import { test, type TestContext } from "node:test"
import assert from "node:assert/strict"
import { once } from "node:events"
import { createServer } from "node:http"
import { join } from "node:path"
import { existsSync, readFileSync, writeFileSync, mkdirSync, readdirSync } from "node:fs"
import { configSchema } from "../src/model.ts"
import { authDir, config, init, skillDir, saveConfig, runPath } from "../src/local.ts"
import { plan, resolve, frozen } from "../src/plan.ts"
import { start, replay } from "../src/run.ts"
import { editSkill, packageCommand } from "../src/skill-setup.ts"
import { readSkill, SkillSetupRequest } from "../src/skills.ts"
import { handoff, markdown } from "../src/handoff.ts"
import { report } from "../src/report.ts"
import { serve } from "../src/server.ts"
import { launch } from "../src/browser.ts"
import { runtimes } from "../src/scratch.ts"

init()
const target = "website"
const make = (url: string) =>
  saveConfig(
    configSchema.parse({
      environments: {
        website: {
          url,
          ready: "#landing",
          screenshots: true,
          widths: [390],
          fixtures: { catalog: { "catalog-key": "hidden-nonce-ZXCVBNM" } },
          dataInfo: { catalog: { title: "Example data", access: "available" } },
        },
      },
    }),
  )
async function site(t: TestContext) {
  const hits: string[] = []
  const server = createServer((req, res) => {
    const u = new URL(req.url!, "http://localhost")
    if (u.pathname === "/favicon.ico") {
      res.end()
      return
    }
    hits.push(u.pathname + " " + (u.searchParams.get("ref") ?? ""))
    if (u.pathname === "/unavailable") {
      res.writeHead(503)
      res.end("Unavailable")
      return
    }
    res.setHeader("Content-type", "text/html; charset=utf-8")
    if (u.pathname === "/reader-signin") {
      const visit = hits.filter((h) => h.startsWith("/reader-signin ")).length
      res.end(`<main id="member">Signed in</main>
        <script>localStorage.setItem("card","test-card-${visit}")</script>`)
    } else if (u.pathname === "/shelf") {
      const visit = hits.filter((h) => h.startsWith("/reader-signin ")).length
      res.end(`<main>Opening the shelf</main><script>
        window.reader.requestCard(card => {
          document.body.innerHTML = card === "test-card-${visit}"
            ? "<main id='member'>Your reading list</main>" : "<main>Sign in</main>"
        })
      </script>`)
    } else if (u.pathname === "/draft") {
      res.end('<main id="draft">Draft ' + u.searchParams.get("item") + "</main>")
    } else if (u.pathname === "/estimate") {
      res.end('<article><h2>Printing</h2><p id="estimate">12,15 €</p></article>')
    } else if (u.pathname === "/count") {
      res.end(hits.some((h) => h.startsWith("/estimate ")) ? "different" : "initial")
    } else {
      res.end(
        '<main id="landing">Library</main><script>document.getElementById("landing").textContent=window.host?.getLabel?.()??"Library"</script>',
      )
    }
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  const addr = server.address()
  assert(addr && typeof addr !== "string")
  const url = "http://127.0.0.1:" + addr.port
  make(url)
  return { url, hits }
}
function install(name: string, manifest: object, script: string, init?: string) {
  const folder = join(skillDir, name)
  mkdirSync(join(folder, "scripts"), { recursive: true })
  writeFileSync(
    join(folder, "SKILL.md"),
    "---\nname: " +
      name +
      "\ndescription: Retrieve a draft when the user asks for one.\n---\nCheck the visible draft title.",
  )
  writeFileSync(join(folder, "workbench.json"), JSON.stringify(manifest))
  const file = join(folder, "scripts", "prepare.mjs")
  writeFileSync(file, script)
  if (init) writeFileSync(join(folder, "scripts", "init.js"), init)
  packageCommand(["enable", target, name])
  return file
}

test("fresh data comes from one selected skill per run, without per-item configuration or stale links", async (t) => {
  const { hits } = await site(t)
  const file = install(
    "library",
    {
      kind: "live",
      required: ["item"],
      inputs: { item: "The requested draft" },
      data: ["catalog"],
      fields: ["lookup-id"],
    },
    [
      "export default async ({args,data,target,context})=>{",
      " if(context.pages().length)throw Error('Shared browser')",
      " const ref=data.catalog['catalog-key']+Math.random()",
      " const open=target+'/draft?item='+args.item+'&ref='+ref",
      " return {open,values:{'lookup-id':ref},summary:'Found a current draft. '+data.catalog['catalog-key']}",
      "}",
    ].join("\n"),
  )
  const entry = {
    target,
    goal: "Open the library",
    assertions: [{ title: "Library", selector: "#landing", text: "Library" }],
  }
  const plain = await plan(entry)
  const ordinary = await start(plain).done
  assert.equal(ordinary.verdict, "pass")
  assert.equal(ordinary.skills, undefined)
  const request = (item: string) => ({
    target,
    goal: "Open draft " + item,
    skills: [{ name: "library", args: { item } }],
    assertions: [{ title: "Title", selector: "#draft", text: "Draft " + item }],
  })
  const first = await plan({ ...request("Alpha"), widths: [390, 1280] })
  assert.equal(hits.length, 1, "planning must not execute a skill")
  assert(!first.screenshots)
  assert(!JSON.stringify(resolve(target).env).includes("hidden-nonce"))
  const r = await start(first).done
  assert.equal(r.verdict, "pass", JSON.stringify(r.rows))
  assert.equal(r.skills?.length, 1)
  assert.equal(hits[1], hits[2], "widths use the same materialized context")
  const next = await plan(frozen(first))
  assert.equal(next.revision, first.revision)
  const follow = await start(next).done
  assert.equal(follow.verdict, "pass")
  assert.notEqual(hits[1], hits[3])
  const other = await start(await plan(request("Beta"))).done
  assert.equal(other.verdict, "pass")
  assert.equal(other.rows.length, 1)
  const b = handoff(r)
  assert(!JSON.stringify([r, follow, b, markdown(b)]).includes("hidden-nonce"))
  for (const file of readdirSync(runPath(r.id)).filter((f) => /\.(md|html|json|jsonl)$/.test(f)))
    assert(!readFileSync(join(runPath(r.id), file), "utf8").includes("hidden-nonce"), file)
  assert.equal(replay(r.id).skills?.[0]?.name, "library")
  writeFileSync(file, "export default ()=>({summary:'Changed'})")
  assert.throws(() => start(first), /changed/)
  assert.throws(() => replay(r.id), /changed/)
  assert.equal((await plan(entry)).revision, plain.revision)
  assert.deepEqual(Object.keys(config().environments.website!.fixtures), ["catalog"])
})

test("a saved comparison resolves a fresh reference field rather than copying the original displayed price", async (t) => {
  const { url } = await site(t)
  install(
    "estimate",
    { kind: "live", fields: ["reference"] },
    [
      "export default async ({target,context})=>{",
      "const count=await (await context.request.get(new URL('/count',target).href)).text()",
      "const reference=count.includes('different')?'EUR 15.18':'EUR 12.15'",
      "return {open:new URL('/estimate',target).href,values:{reference},summary:'Current quote.'}",
      "}",
    ].join("\n"),
  )
  const p = await plan({
    target,
    goal: "Check the latest printing estimate",
    skills: [{ name: "estimate" }],
    recording: {
      checkpoints: [{ id: "quote", title: "Current price", expected: "Same price as the current quote" }],
      actions: [{ op: "checkpoint", id: "quote", selector: "#estimate", state: "price", from: "reference" }],
    },
  })
  assert.equal(resolve(target).profile.url, url)
  const initial = await start(p).done
  assert.equal(initial.verdict, "pass", JSON.stringify(initial.rows))
  assert.equal(initial.rows[0]?.priceProof?.reference?.relation, "equal")
  const changed = await start(replay(initial.id)).done
  assert.equal(changed.verdict, "fail")
  assert.equal(changed.rows[0]?.priceProof?.reference?.relation, "lower")
  assert(!JSON.stringify(changed).includes("EUR 15.18"))
})

test("the same skill can select different saved fields without seeing other entries or storing the values", async (t) => {
  const { hits } = await site(t)
  const c = config()
  const p = c.environments.website!
  p.fixtures.extra = { sample: "private-ZXCV" }
  p.dataInfo!.extra = { title: "Other", access: "restricted" }
  saveConfig(c)
  install(
    "lookup",
    {
      kind: "supplied",
      inputs: { document: "Field holding a document reference" },
      references: ["document"],
      required: ["document"],
    },
    [
      "export default ({target, args, data, references})=>{",
      "if(Object.keys(data).length||Object.keys(references).length!==1)throw Error('Excess data')",
      "const v=references.document",
      "return {open: target+'/draft?item=Test&ref='+v,summary:'Using '+v}",
      "}",
    ].join("\n"),
  )
  const request = (field: string) => ({
    target,
    goal: "Open the saved document",
    skills: [{ name: "lookup", args: { document: field } }],
    assertions: [{ title: "Title", selector: "#draft", text: "Draft Test" }],
  })
  await assert.rejects(plan(request("sample")), /name of a field/)
  await assert.rejects(plan(request("private-ZXCV")), /name of a field/)
  await assert.rejects(plan({ ...request("catalog-key"), availableData: [] }), /name of a field/)
  for (const [field, group] of [
    ["catalog-key", "catalog"],
    ["sample", "extra"],
  ] as const) {
    const planned = await plan({ ...request(field), fixture: group === "extra" ? group : undefined })
    const run = await start(await plan(frozen(planned))).done
    assert.equal(run.verdict, "pass", JSON.stringify(run.rows))
    assert.deepEqual(run.dataUsed, [group])
    assert.equal(hits.at(-1), "/draft " + p.fixtures[group]![field])
    assert(!JSON.stringify([run, handoff(run), markdown(handoff(run))]).includes("ZXCV"))
  }
})

test("skills have typed inputs, require opted-in data, and cannot install code through editable instructions", async () => {
  make("https://example.invalid/")
  install(
    "option",
    { kind: "supplied", data: ["catalog"], inputs: { choice: "Which draft" }, required: ["choice"] },
    "export default ()=>({summary:'Ready'})",
  )
  const req = {
    target,
    goal: "Check",
    checks: ["render"],
    skills: [{ name: "option", args: { choice: "first" } }],
  }
  await assert.rejects(plan({ ...req, skills: [{ name: "option" }] }), /needs an input/)
  await assert.rejects(
    plan({ ...req, skills: [{ name: "option", args: { choice: "password=unsafe" } }] }),
    /passwords/,
  )
  assert.throws(
    () =>
      editSkill({
        op: "save",
        target,
        value: { title: "Directions", description: "Open", instructions: "password=unsafe" },
      }),
    /passwords/,
  )
  await assert.rejects(
    plan({ ...req, skills: [{ name: "option", args: { unknown: "?" } }] }),
    /Unknown input/,
  )
  await assert.rejects(plan({ ...req, environmentData: false }), /optional setup/)
  await assert.rejects(plan({ ...req, responseOnly: true, checks: undefined }), /browser|response/i)
  await assert.rejects(plan({ ...req, skills: [{ name: "../outside" }] }))
  const c = config()
  c.environments.website!.dataInfo!.catalog!.access = "restricted"
  saveConfig(c)
  await assert.rejects(plan(req), /unavailable/)
  assert.equal((await plan({ ...req, fixture: "catalog" })).skills!.length, 1)
  assert.throws(() => editSkill({ op: "save", target, name: "option", value: "local" }))
  assert.throws(
    () => editSkill({ op: "save", target, name: "option", value: { description: "A", instructions: "B" } }),
    /installed/,
  )
  assert.throws(() =>
    editSkill({
      op: "save",
      target,
      name: "new",
      value: { description: "A", instructions: "B", script: "ignored" },
    }),
  )
  const old = editSkill({
    op: "save",
    target,
    value: { title: "Draft guide", description: "When requested", instructions: "Open the drafts list." },
  })
  assert.equal(old.name, "draft-guide")
  const revision = editSkill({ op: "get", target, name: old.name }).revision
  const updated = {
    op: "save",
    target,
    name: old.name,
    revision,
    value: { description: "Find drafts", instructions: "Look up an existing draft." },
  }
  editSkill(updated)
  assert.throws(() => editSkill(updated), /changed/)
  assert.throws(() => editSkill({ op: "remove", target, name: old.name, revision }), /changed/)
  const guide = await plan({ ...req, skills: [{ name: "draft-guide" }] })
  assert(guide.screenshots)
  assert(!JSON.stringify(guide).includes("Look up an existing draft."))
})

test("notes belong to one installation and can only change a plan using that skill", async () => {
  make("https://example.invalid/")
  const name = "draft-viewer"
  const file = install(name, { kind: "live" }, "export default ()=>({summary:'Ready'})")
  const cfg = config()
  cfg.environments.other = structuredClone(cfg.environments.website!)
  saveConfig(cfg)
  const request = { target, goal: "Look at the draft", checks: ["render"] }
  const use = { ...request, skills: [{ name }] }
  const before = await plan(use)
  const plain = await plan(request)
  const revision = editSkill({ op: "get", target, name }).revision
  const save = { op: "note", target, name, revision, note: "Choose an item from the Science section." }
  assert.throws(() => editSkill({ ...save, note: "password=unsafe" }), /passwords/)
  assert.throws(() => editSkill({ ...save, script: "ignored" }))
  assert.throws(() => editSkill({ ...save, name: "uninstalled" }), /installed/)
  editSkill(save)
  packageCommand(["enable", target, name])
  const withNote = readSkill(config().environments.website!, name)
  assert(withNote.info.hasNote)
  assert.match(withNote.instructions, /visible draft title[\s\S]*Science section/)
  assert(!readSkill(config().environments.other!, name).instructions.includes(save.note))
  assert(!JSON.stringify(resolve(target).env).includes(save.note))
  assert(!JSON.stringify(editSkill({ op: "get", target, name })).includes("export default"))
  assert.throws(() => start(before), /changed/)
  assert.throws(() => editSkill(save), /changed/)
  assert.equal((await plan(request)).revision, plain.revision)
  assert.notEqual((await plan(use)).revision, before.revision)
  editSkill({ ...save, revision: withNote.version, note: "" })
  assert.equal((await plan(use)).revision, before.revision)
  writeFileSync(file, "export default ()=>({summary:'New behavior'})")
  assert.throws(() => editSkill(save), /changed/)
})

test("a simulation is explicit, starts before page code and does not carry into another run", async (t) => {
  await site(t)
  install(
    "preview-host",
    { kind: "simulated" },
    "export default ()=>({host:{item:'internal-17'},summary:'Provided a simulated host response.'})",
    "window.host={getLabel:()=>host.item==='internal-17'?'Example':'Missing'}",
  )
  const req = {
    target,
    goal: "Check the embedded view",
    skills: [{ name: "preview-host" }],
    assertions: [{ title: "Host ready", selector: "#landing", text: "Example" }],
  }
  await assert.rejects(plan(req), /simulation/i)
  const p = await plan({ ...req, allowSimulation: true })
  assert(p.warnings.some((t) => /simulated/i.test(t)))
  const r = await start(p).done
  assert.equal(r.verdict, "pass", JSON.stringify(r.rows))
  assert.equal(r.skills?.[0]?.kind, "simulated")
  assert.equal(handoff(r).run.skills?.[0]?.kind, "simulated")
  assert.match(markdown(handoff(r)), /Simulated setup/)
  const natural = await start(
    await plan({
      target,
      goal: "Check the homepage",
      assertions: [{ title: "Ordinary", selector: "#landing", text: "Library" }],
    }),
  ).done
  assert.equal(natural.verdict, "pass")
})

test("the embedded page must recognize each fresh sign-in independently of a host reply", async (t) => {
  const { url, hits } = await site(t)
  const cfg = config()
  const profile = cfg.environments.website!
  profile.accounts = { reader: "reader.mjs" }
  profile.accountReady = "#member"
  writeFileSync(
    join(authDir, "reader.mjs"),
    `export const origin=${JSON.stringify(url)}
    export default async ({page,url})=>{
      await page.goto(new URL('/reader-signin',url).href)
      if(await page.evaluate(()=>!!window.reader)) throw Error('Host installed during sign-in')
    }`,
  )
  saveConfig(cfg)
  const host = (accept: boolean) =>
    install(
      "reader-host",
      {
        kind: "simulated",
        signals: { reply: "The reader answered." },
        blockers: { account: "Choose a reader account." },
      },
      "export default ({target})=>({open:target+'/shelf',summary:'Opened the shelf.'})",
      `window.reader={requestCard(done){
        const card=localStorage.getItem('card')
        if(!card) return block('account')
        queueMicrotask(()=>{observe('reply');done(${accept ? "card" : "'outdated'"})})
      }}`,
    )
  host(true)
  const req = {
    target,
    goal: "The member can open the reading list",
    skills: [{ name: "reader-host" }],
    allowSimulation: true,
    assertions: [{ title: "Reading list", selector: "#member", text: "Your reading list" }],
  }
  const signed = { ...req, account: "reader" }
  const run = await start(await plan({ ...signed, widths: [390, 1280] })).done
  assert.equal(run.verdict, "pass")
  assert.equal(hits.filter((h) => h.startsWith("/reader-signin ")).length, 2)
  assert.equal(run.skills?.[0]?.hostVisits?.length, 2)
  assert.equal(run.plan.screenshots, false)
  const guest = await start(await plan(req)).done
  assert.equal(guest.rows[0]?.actual, "Choose a reader account.")
  assert.equal(guest.rows[0]?.blockedBy, "setup")
  host(false)
  const unverified = await start(await plan(signed)).done
  assert.equal(unverified.skills?.[0]?.hostVisits?.[0]?.observed[0]?.name, "reply")
  assert.equal(unverified.verdict, "inconclusive")
  assert.equal(unverified.coverage.reached, 0)
  assert.equal(unverified.rows[0]?.blockedBy, "setup")
  assert.match(report(unverified), /Sign-in succeeded during setup.*could not verify the account/)
  for (const result of [run, guest, unverified]) {
    assert.doesNotMatch(JSON.stringify([result, handoff(result), report(result)]), /test-card-/)
  }
})

test("the report distinguishes installing a host from a page calling it, per browser", async (t) => {
  await site(t)
  const label = "Requested the selected document."
  install(
    "document-host",
    { kind: "simulated", signals: { document: label, other: "Unused feature." } },
    "export default ()=>({host:{id:'private-selection'},summary:'Supplied a document.'})",
    `window.host={getLabel(){
      if(innerWidth<500){
        observe("document")
        observe("document")
        observe(host.id)
        observe("constructor")
        observe("untrusted-label")
      }
      return "Library"
    }}`,
  )
  const r = await start(
    await plan({
      target,
      goal: "Check the embedded view",
      widths: [390, 1280],
      skills: [{ name: "document-host" }],
      allowSimulation: true,
      assertions: [{ title: "Heading", selector: "#landing", text: "Library" }],
    }),
  ).done
  assert.equal(r.verdict, "pass")
  const b = handoff(r)
  const visits = b.run.skills?.[0]?.hostVisits
  assert.deepEqual(
    visits?.map((v) => ({ width: v.width, observed: v.observed })),
    [
      { width: 390, observed: [{ name: "document", label }] },
      { width: 1280, observed: [] },
    ],
  )
  assert.deepEqual(visits, r.skills?.[0]?.hostVisits)
  for (const text of [markdown(b), report(r)]) {
    assert.match(text, /390 px · Requested the selected document/)
    assert.match(text, /1280 px · No calls to the simulated host were recorded/)
  }
  assert.doesNotMatch(JSON.stringify([b, r]), /private-selection|untrusted-label|Unused feature/)
})

test("a model can propose a stand-in but cannot start it, save it or release restricted inputs", async (t) => {
  await site(t)
  const dir = join(temp, "skill-model")
  mkdirSync(dir)
  const prompt = join(dir, "prompt.json")
  const marker = join(dir, "initialized")
  const goal = "Check the selected draft"
  const answer = {
    strategy: "Check the selection.",
    steps: ["Check the document."],
    skills: [{ name: "stand-in" }],
    checkpoints: [{ id: "document", title: "Document", expected: "A draft is visible.", requirement: goal }],
  }
  writeFileSync(
    join(dir, "pi"),
    `#!/usr/bin/env node
    if(process.argv.includes("--version")) process.exit()
    const fs=require('node:fs')
    const text=fs.readFileSync(0,'utf8')
    fs.writeFileSync(${JSON.stringify(prompt)},text)
    const draft=${JSON.stringify(answer)}
    if(!text.includes('stand-in'))delete draft.skills
    console.log(JSON.stringify(draft))
    `,
    { mode: 0o700 },
  )
  const path = process.env.PATH
  process.env.PATH = dir + ":" + path
  t.after(() => {
    process.env.PATH = path
  })
  const code = `import fs from 'node:fs'
    export default ()=>{fs.writeFileSync(${JSON.stringify(marker)},'started');return {summary:'Simulated selection.'}}`
  const name = "stand-in"
  const init = "block('unavailable')"
  install(name, { kind: "simulated" }, code, init)
  const cfg = config()
  cfg.environments.website!.allowModels = true
  cfg.models = { planner: { model: "test/plan", thinking: "low" } }
  saveConfig(cfg)
  const input = { target, goal, usePi: true }
  const proposal = await plan(input)
  assert(proposal.pendingSimulation)
  assert(!proposal.request.allowSimulation)
  assert.throws(() => frozen(proposal), /simulated setup/)
  assert.throws(() => start(proposal), /simulation/)
  assert.throws(() => start(proposal, { allowCommit: true }), /simulation/)
  assert(!existsSync(marker))
  const approved = await plan({ ...input, allowSimulation: true })
  assert(!approved.pendingSimulation)
  assert.equal(approved.skills?.[0]?.name, name)
  for (const off of [{ environmentData: false }, { allowSimulation: false }]) {
    const plain = await plan({ ...input, ...off })
    assert(!plain.skills)
    assert(!plain.pendingSimulation)
    assert(!readFileSync(prompt, "utf8").includes("stand-in"))
  }
  const ui = await serve(0)
  t.after(() => ui.close())
  const b = await launch()
  t.after(() => b.close())
  const p = await b.newPage({ viewport: { width: 360, height: 800 } })
  p.setDefaultTimeout(7500)
  await p.goto(ui.url)
  const button = (name: string) => p.getByRole("button", { name, exact: true })
  await p.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Tests" }).click()
  await p.getByRole("button", { name: "Test a requirement", exact: true }).click()
  await p
    .getByRole("dialog")
    .getByRole("textbox", { name: "What should we test?" })
    .fill("test website for " + goal)
  await button("Plan and run").click()
  await button("Review plan").click()
  const run = button("Run test")
  await run.waitFor()
  assert(await run.isDisabled())
  assert(!existsSync(marker))
  const allow = p.getByRole("checkbox", { name: "Allow simulated setup for this test" })
  assert(!(await allow.isChecked()))
  await allow.check()
  assert(await run.isEnabled())
  await p.keyboard.press("Escape")
  await button("Discard plan").click()
  await button("Discard plan").waitFor({ state: "hidden" })
  assert(!existsSync(marker))
  const completed = await start(proposal, { allowSimulation: true }).done
  assert(existsSync(marker))
  assert(!completed.plan.pendingSimulation)
  assert(completed.plan.request.allowSimulation)
  assert.equal(completed.skills?.[0]?.kind, "simulated")
  assert.throws(() => start(proposal), /simulation/)
  install(name, { kind: "simulated", data: ["catalog"], inputs: { section: "Meaningful input" } }, code, init)
  const locked = config()
  locked.environments.website!.dataInfo!.catalog!.access = "restricted"
  saveConfig(locked)
  await assert.rejects(plan(input), (err) => {
    assert(err instanceof SkillSetupRequest)
    assert.deepEqual(err.setup.data, ["catalog"])
    assert(err.setup.simulation)
    assert.match(err.message, /Example data/)
    return true
  })
  const limited = readFileSync(prompt, "utf8")
  assert.match(limited, /skillsNeedingData/)
  assert(!/Meaningful input|catalog-key|hidden-nonce|Example data/.test(limited))
  const explicit = await plan({ ...input, fixture: "catalog" })
  assert(explicit.pendingSimulation)
  assert.equal(explicit.skills?.[0]?.name, name)
  install(
    name,
    {
      kind: "simulated",
      inputs: { item: "The document identifier" },
      required: ["item"],
      references: ["item"],
    },
    code,
    init,
  )
  await assert.rejects(plan(input), (err) => {
    assert(err instanceof SkillSetupRequest)
    assert.deepEqual(err.setup.references, ["item"])
    assert.match(err.message, /document identifier/)
    return true
  })
  await p.goto(ui.url)
  await p.reload()
  await p.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Tests" }).click()
  await p.getByRole("button", { name: "Test a requirement", exact: true }).click()
  await p
    .getByRole("dialog")
    .getByRole("textbox", { name: "What should we test?" })
    .fill("test website for " + goal)
  await button("Plan and run").click()
  await button("Open test setup").click()
  await p.getByRole("dialog").getByText("Example data", { exact: true }).waitFor()
  assert.equal(
    await p.getByRole("checkbox", { name: "Allow simulated setup for this test" }).isChecked(),
    false,
  )
})

test("the companion's private selection is separate from the displayed value used for evidence", async (t) => {
  await site(t)
  install(
    "document-host",
    { kind: "simulated", fields: ["expected-title"] },
    `export default ()=>({
      host:{selection:'internal-497',theme:'d'},
      values:{'expected-title':'Current draft'},
      summary:'Selected internal-497.'
    })`,
    `window.host={getLabel:()=>{
      if(host.selection!=='internal-497'||host.theme!=='d'||'expected-title' in host) return 'Missing'
      const debug=document.createElement('span')
      debug.id='debug'
      debug.textContent=host.selection
      document.body.append(debug)
      return 'Current draft'
    }}`,
  )
  const request = (from: string) => ({
    target,
    goal: "Check the selected draft",
    skills: [{ name: "document-host" }],
    allowSimulation: true,
    recording: {
      checkpoints: [
        { id: "title", title: "Title", expected: "Same document" },
        { id: "debug", title: "Status", expected: "Inspect the status" },
      ],
      actions: [
        { op: "checkpoint", id: "title", selector: "#landing", state: "text", from },
        { op: "checkpoint", id: "debug", selector: "#debug", state: "text" },
      ],
    },
  })
  await assert.rejects(plan(request("selection")), /needs “selection”/)
  await assert.rejects(plan(request("theme")), /needs “theme”/)
  const r = await start(await plan(request("expected-title"))).done
  assert.equal(r.rows[0]?.status, "pass", JSON.stringify(r.rows))
  assert.equal(r.rows[1]?.status, "review")
  assert(!JSON.stringify([r, handoff(r)]).includes("internal-497"))
})

test("a missing host feature blocks startup and cannot inject a finding or private reason", async (t) => {
  await site(t)
  for (const [name, init] of [
    ["known", "window.host={getLabel(){block('preview');return 'Library'}}"],
    ["unknown", "block('private-value')"],
    ["broken", "throw Error('private-value')"],
  ] as const) {
    install(
      name,
      { kind: "simulated", blockers: { preview: "The companion cannot supply a preview." } },
      "export default ()=>({summary:'Installed a simulated host.'})",
      init,
    )
    const r = await start(
      await plan({
        target,
        goal: "Check a preview",
        allowSimulation: true,
        skills: [{ name }],
        assertions: [{ title: "Library", selector: "#landing", text: "Library" }],
      }),
    ).done
    assert.equal(r.verdict, "inconclusive")
    assert.equal(r.coverage.reached, 0)
    assert.equal(r.rows[0]?.blockedBy, "setup")
    assert.match(r.rows[0]!.actual, name === "known" ? /cannot supply a preview/ : /could not start/)
    assert(!JSON.stringify(r).includes("private-value"))
  }
})

test("a host feature requested after a click preserves earlier evidence and stops dependent checks", async (t) => {
  await site(t)
  install(
    "printer",
    {
      kind: "simulated",
      blockers: { print: "The companion cannot start a print session." },
      signals: { print: "Requested printing." },
    },
    "export default ()=>({summary:'Supplied the selected document.'})",
    `document.addEventListener('DOMContentLoaded',()=>{
      const b=document.createElement('button')
      b.textContent='Print'
      b.onclick=()=>{observe('print');block('print')}
      document.body.append(b)
    })`,
  )
  const p = await plan({
    target,
    goal: "View and print a document",
    skills: [{ name: "printer" }],
    allowSimulation: true,
    recording: {
      checkpoints: [
        { id: "loaded", title: "View", expected: "The document is visible." },
        { id: "print", title: "Print preview", expected: "A print preview opens." },
      ],
      actions: [
        { op: "checkpoint", id: "loaded", selector: "#landing", state: "visible" },
        { op: "click", role: "button", name: "Print" },
        { op: "checkpoint", id: "print", selector: "#landing", state: "text", text: "Preview" },
      ],
    },
  })
  const r = await start(p).done
  assert.equal(r.verdict, "inconclusive")
  assert.equal(r.rows.find((row) => row.id === "loaded")?.status, "pass")
  assert.equal(
    r.rows.find((row) => row.id === "print"),
    undefined,
  )
  const blocked = r.rows.find((row) => row.blockedBy === "setup")
  assert.match(blocked?.actual ?? "", /cannot start a print session/)
  assert.deepEqual(r.skills?.[0]?.hostVisits, [
    { check: "recording", width: 390, observed: [{ name: "print", label: "Requested printing." }] },
  ])
  assert.equal(r.coverage.reached, 1)
  assert.equal(r.coverage.required, 2)
})

test("a missing host callback during a wait explains why the control never appeared", async (t) => {
  await site(t)
  install(
    "sharing-dialog",
    { kind: "simulated", blockers: { dialog: "The companion cannot open a share sheet." } },
    "export default ()=>({summary:'Supplied the selected note.'})",
    `document.addEventListener('click',()=>setTimeout(()=>block('dialog'),400))`,
  )
  const p = await plan({
    target,
    goal: "Check the share sheet",
    skills: [{ name: "sharing-dialog" }],
    allowSimulation: true,
    recording: {
      checkpoints: [{ id: "dialog", title: "Share sheet", expected: "The share sheet opens." }],
      actions: [
        { op: "click", selector: "#landing" },
        { op: "wait", selector: "#dialog", ms: 900 },
        { op: "checkpoint", id: "dialog", selector: "#dialog", state: "visible" },
      ],
    },
  })
  const r = await start(p).done
  assert.equal(r.verdict, "inconclusive")
  assert.equal(r.coverage.reached, 0)
  assert.match(r.rows.find((row) => row.blockedBy === "setup")?.actual ?? "", /cannot open a share sheet/)
})

test("Pi stops on a missing host capability, including inside a batch or browser script", async (t) => {
  await site(t)
  install(
    "sharing",
    { kind: "simulated", blockers: { share: "The companion cannot open a share sheet." } },
    "export default ()=>({summary:'Supplied the selected note.'})",
    `document.addEventListener('DOMContentLoaded',()=>{
      const b=document.createElement('button')
      b.textContent='Share'
      b.onclick=()=>block('share')
      document.body.append(b)
    })`,
  )
  const dir = join(temp, "companion-model")
  mkdirSync(dir)
  const path = process.env.PATH
  process.env.PATH = dir + ":" + path
  t.after(() => {
    process.env.PATH = path
  })
  const cfg = config()
  cfg.environments.website!.allowModels = true
  cfg.models = { executor: { model: "test/executor", thinking: "low" } }
  saveConfig(cfg)
  const goal = "Open the share sheet"
  const planInput = {
    target,
    goal,
    usePi: true,
    allowSimulation: true,
    skills: [{ name: "sharing" }],
    agentPlan: {
      strategy: goal,
      steps: [goal],
      checkpoints: [{ id: "share", title: goal, expected: goal, requirement: goal }],
    },
  }
  const click = { role: "button", name: "Share" }
  const tools = [
    { name: "qa_click", params: click },
    { name: "qa_batch", params: { actions: [{ op: "click", ...click }] } },
    ...(runtimes().includes("JavaScript")
      ? [
          {
            name: "qa_browser_script",
            params: {
              name: "share.mjs",
              code: `import qa from "./qa.cjs"; qa.click({role:"button",name:"Share"})`,
            },
          },
        ]
      : []),
  ]
  for (const tool of tools) {
    writeFileSync(
      join(dir, "pi"),
      `#!/usr/bin/env node
      if(process.argv.includes("--version"))process.exit()
      require('node:fs').readFileSync(0,'utf8')
      process.once("message",()=>process.exit(1))
      process.send(${JSON.stringify({ id: "one", ...tool })})
      setTimeout(()=>process.exit(1),4500)`,
      { mode: 0o700 },
    )
    const r = await start(await plan(planInput)).done
    assert.equal(r.verdict, "inconclusive")
    const row = r.rows.find((row) => row.blockedBy === "setup")
    assert.match(row?.actual ?? "", /cannot open a share sheet/, tool.name + " " + JSON.stringify(r.rows))
    const attempts = r.trace?.filter((s) => s.kind === "role" && s.role === "executor")
    assert.equal(attempts?.length, 1)
    assert.equal(attempts?.[0]?.problem, "browser")
    assert(!r.events.some((event) => event.text.includes("Retrying")))
  }
})

test("a failed skill yields a setup blocker with no visit, fallback or private exception in the report", async (t) => {
  const { hits } = await site(t)
  for (const [name, code] of [
    ["outside", "return {open:'https://other.invalid/',summary:'outside'}"],
    ["auth", "return {open:target+'/?token=do-not-disclose',summary:'outside'}"],
    ["wrong-host", "return {host:{id:'do-not-disclose'},summary:'unsupported'}"],
    ["thrown", "throw Error('do-not-disclose')"],
    ["service", "return {blocked:'dependency',summary:'The catalogue is temporarily unavailable.'}"],
    ["missing", "return {blocked:'input',summary:'Choose a size.'}"],
  ] as const) {
    install(name, { kind: "live" }, "export default ({target})=>{" + code + "}")
    const run = await start(
      await plan({ target, goal: "View draft", checks: ["render"], skills: [{ name }] }),
    ).done
    assert.equal(run.verdict, "inconclusive")
    assert.equal(run.coverage.reached, 0)
    assert.equal(run.rows.length, 1)
    assert.equal(
      run.rows[0]?.blockedBy,
      name === "service" ? "dependency" : name === "missing" ? "input" : "setup",
    )
    assert(!JSON.stringify(run).includes("do-not-disclose"))
  }
  assert.equal(hits.length, 0)
})

test("a missing setup blocks only the browser and dependent evidence, leaving independent checks intact", async (t) => {
  const { hits } = await site(t)
  install(
    "pending",
    { kind: "live" },
    "export default ()=>({blocked:'input',summary:'Choose a section with a draft.'})",
  )
  const planned = await plan({
    target,
    goal: "Check a preview and the independent response",
    skills: [{ name: "pending" }],
    recording: {
      actions: [{ op: "checkpoint", id: "reader", state: "visible", selector: "#reader" }],
      checkpoints: [{ id: "reader", title: "Reader", expected: "A preview appears." }],
    },
    probes: [
      {
        id: "after",
        title: "After preview",
        read: { source: "entry", op: "status", value: 200, after: "reader" },
      },
      { id: "response", title: "Independent check", read: { source: "entry", op: "status", value: 200 } },
    ],
  })
  const r = await start(planned).done
  assert.equal(r.verdict, "inconclusive")
  assert.equal(r.rows.find((row) => row.id === "response")?.status, "pass")
  assert.equal(r.rows.find((row) => row.id === "after")?.proof?.blockedBy, "reader")
  assert.equal(r.rows[0]?.blockedBy, "input")
  assert.equal(r.coverage.reached, 1)
  assert.equal(hits.length, 1)
})

test("a person can add, edit and remove a guidance skill on a phone", async (t) => {
  make("https://site.invalid/")
  install("lookup-guide", { kind: "live" }, "export default ()=>({summary:'Ready'})")
  const ui = await serve(0)
  t.after(() => ui.close())
  const b = await launch()
  t.after(() => b.close())
  const p = await b.newPage({ viewport: { width: 360, height: 800 } })
  p.setDefaultTimeout(5000)
  await p.goto(ui.url + "/#environments/website")
  const button = (name: string) => p.getByRole("button", { name, exact: true })
  await button("Notes for lookup-guide").click()
  await p.getByText("Read installed instructions", { exact: true }).click()
  await p.getByText("Check the visible draft title.", { exact: true }).waitFor()
  const note = p.getByLabel("Notes for website")
  await note.fill("Only draft editors have access here.")
  await button("Save notes").click()
  await button("Notes for lookup-guide").click()
  await p.getByText("Check the visible draft title.", { exact: true }).waitFor({ state: "attached" })
  assert.equal(await note.inputValue(), "Only draft editors have access here.")
  await button("Cancel").click()
  await button("Add skill").click()
  await p.getByLabel("Name", { exact: true }).fill("Draft guide")
  await p.getByLabel("When to use it").fill("Find a draft item")
  await p.getByLabel("How it works").fill("Open the Library and choose Drafts.")
  await button("Save skill").click()
  await button("Edit Draft guide").waitFor()
  assert(
    await p
      .locator("dialog[open]")
      .last()
      .evaluate((d) => d.scrollWidth <= d.clientWidth + 1),
  )
  await button("Edit Draft guide").click()
  const field = p.getByLabel("How it works")
  await field.fill("Select an item from the draft list.")
  await button("Save changes").click()
  await button("Edit Draft guide").click()
  await button("Remove skill").click()
  await button("Remove skill").click()
  await button("Add skill").waitFor()
  assert.deepEqual(Object.keys(config().environments.website!.skills!), ["lookup-guide"])
})

test("editing a preview retains explicit setup and its arguments", async (t) => {
  make("https://site.invalid/")
  install(
    "selection",
    { kind: "supplied", inputs: { section: "Draft section" } },
    "export default ()=>({summary:'Ready'})",
  )
  const ui = await serve(0)
  t.after(() => ui.close())
  const b = await launch()
  t.after(() => b.close())
  const p = await b.newPage({ viewport: { width: 390, height: 844 } })
  p.setDefaultTimeout(5000)
  await p.goto(ui.url)
  await p.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Tests" }).click()
  await p.getByRole("button", { name: "Test a requirement", exact: true }).click()
  const modal = p.getByRole("dialog")
  const button = (name: string) => modal.getByRole("button", { name, exact: true })
  const skills = [{ name: "selection", args: { section: "Culture" } }]
  await button("JSON").click()
  const input = modal.getByLabel("Structured request")
  await input.fill(JSON.stringify({ target, goal: "View the current draft", checks: ["render"], skills }))
  await button("Preview plan").click()
  await modal.getByText("section · Culture", { exact: true }).waitFor()
  await button("Edit").click()
  assert.deepEqual(JSON.parse(await input.inputValue()).skills, skills)
  await button("Preview plan").click()
  await modal.getByText("section · Culture", { exact: true }).waitFor()
})

test("do not multiply one interrupted load into application failures or hide a real rejection", async (t) => {
  let requests = 0
  const server = createServer((req, res) => {
    const u = new URL(req.url!, "http://localhost")
    if (u.pathname === "/results") {
      requests++
      res.writeHead(503)
      res.end()
      return
    }
    res.setHeader("Content-type", "text/html")
    res.end(`<!doctype html>
   <main>
     <button onclick="show()">Open</button>
     <button onclick="reject()">Unrelated</button>
     <div role="alert"></div>
     <output>Original</output>
   </main>
   <script>
   const reject=()=>document.querySelector('[role=alert]').textContent="Could not load content."
   function show(){fetch("/results",{method:"POST"}).then(reject,reject)}
   </script>`)
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  const addr = server.address()
  assert(addr && typeof addr !== "string")
  const url = "http://127.0.0.1:" + addr.port
  const go = async (allow: boolean, unrelated = false, comparison = false) => {
    const goal = "Content should open"
    const p = await plan({
      goal,
      target: url,
      usePi: false,
      widths: [390],
      ...(allow ? { readPaths: ["/results"] } : {}),
      recording: {
        actions: [
          { op: "click", role: "button", name: "Open" },
          { op: "wait", role: "alert" },
          ...(unrelated ? [{ op: "click", role: "button", name: "Unrelated" }] : []),
          comparison
            ? { op: "checkpoint", id: "content", state: "text", selector: "output", text: "Changed" }
            : {
                op: "checkpoint",
                id: "content",
                role: "alert",
                state: "blocking-message",
                text: "Could not load content.",
              },
        ],
        checkpoints: [{ id: "content", title: goal, expected: goal, requirement: goal }],
      },
    })
    const run = await start(p).done
    const row = run.rows.find((r) => r.id === "content")
    assert(row, JSON.stringify(run.rows))
    return { run, row }
  }
  const policy = await go(false)
  assert.equal(policy.row.blockedBy, "workbench")
  assert.equal(policy.row.status, "inconclusive")
  assert.equal(policy.run.verdict, "inconclusive")
  assert.equal(policy.run.coverage.reached, 0)
  assert.equal(requests, 0)
  assert.equal(
    handoff(policy.run)
      .findings.flatMap((g) => g.observations)
      .find((o) => o.blockedBy)?.blockedBy,
    "workbench",
  )
  const outage = await go(true)
  assert.equal(outage.row.blockedBy, "dependency")
  assert.match(outage.row.actual, /503/)
  assert.equal(requests, 1)
  const later = await go(false, true)
  assert.equal(later.row.status, "fail")
  assert.equal(later.row.blockedBy, undefined)
  const direct = await go(false, false, true)
  assert.equal(direct.row.status, "fail")
})
