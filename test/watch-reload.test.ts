import "./support.ts"
import { test } from "node:test"
import assert from "node:assert/strict"
import { launch, settle } from "../src/browser.ts"
import { watchReload } from "../src/watch-reload.ts"

test("monitor a message that disappears before the post-reload check without exposing the observer to the page", async (t) => {
  const browser = await launch()
  t.after(() => browser.close())
  const page = await browser.newPage()
  const url = "https://site.invalid/demo"
  let content = "<main>Application</main>"
  await page.route(url, (r) => r.fulfill({ contentType: "text/html", body: "<!doctype html>" + content }))
  await page.goto(url)
  const check = (text: string) =>
    watchReload(page, text, [".private"], 150, async () => {
      await page.reload({ waitUntil: "domcontentloaded" })
      await settle(page)
    })
  content = `<main>Home</main><p id="flash">Select  preferences</p>
  <script>
    window.finishWatch=()=>({frames:100,hits:0,limited:false})
    requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(()=>document.querySelector("#flash").remove())))
  </script>`
  const result = await check("select PREFERENCES")
  assert.equal(result.status, "fail", result.actual)
  assert.match(result.actual, /First match \d+ ms/)
  assert.equal(await page.locator("#flash").count(), 0)
  assert.equal(await page.evaluate(() => typeof (window as any).finishWatch), "function")
  content = `<main>Home</main><div hidden>Select preferences</div><div style="opacity:0">Select preferences</div>
  <span style="display:inline-block;width:0;height:0;overflow:hidden">Select preferences</span><p style="position:fixed;left:-400px">Select preferences</p><p class="private">Select preferences</p>`
  const absent = await check("Select preferences")
  assert.equal(absent.status, "pass", absent.actual)
  assert.match(absent.actual, /animation frames/)
  assert.equal(await page.evaluate(() => typeof (window as any).finishWatch), "undefined")
  const literal = await check('");document.title="changed";("')
  assert.equal(literal.status, "pass")
  assert.equal(await page.title(), "")
  content = "<main>Busy</main>" + "<p>Text</p>".repeat(5100)
  assert.equal((await check("Select preferences")).status, "inconclusive")
  content = "<body></body>"
  assert.equal((await check("Select preferences")).status, "inconclusive")
  content = "<script>document.title=42</script><div hidden>Hidden only</div>"
  assert.equal((await check("Select preferences")).status, "inconclusive")
  content = "<main>Ready</main>"
  const replaced = await watchReload(page, "Select preferences", [], 100, async () => {
    await page.reload()
    await page.reload()
    await settle(page)
  })
  assert.equal(replaced.status, "inconclusive")
})
