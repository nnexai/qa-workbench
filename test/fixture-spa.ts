import { readFileSync } from "node:fs"
import { join } from "node:path"
import { root } from "../src/local.ts"
import { createServer } from "node:http"
import { once } from "node:events"

// A disposable, same-origin SPA. No account, external assets or real transactions.
export async function workshop() {
  const received: string[] = []
  const server = createServer((req, res) => {
    const path = req.url?.split("?")[0]
    received.push(req.method + " " + path)
    if (req.method !== "GET") return res.end('{"ready":true}')
    if (path === "/favicon.ico") {
      res.writeHead(204)
      return res.end()
    }
    res.setHeader("Content-Type", "text/html; charset=utf-8")
    const html = readFileSync(join(root, "examples/workshop.html"), "utf8")
      .replace("</main>", '<div id="mask">masked-canary</div></main>')
      .replace('"/bootstrap"', '"/bootstrap?hidden=local-canary"')
      .replace(
        "</script>",
        'if(location.search.includes("extra"))fetch("/telemetry?session=private-canary",{method:"POST"}).catch(()=>{})\n</script>',
      )
    res.end(html)
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const addr = server.address()
  if (!addr || typeof addr === "string") throw new Error("Missing local port.")
  return {
    url: "http://127.0.0.1:" + addr.port + "/",
    received,
    close: () => {
      server.closeAllConnections()
      server.close()
    },
  }
}
