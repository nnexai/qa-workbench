import { createHash } from "node:crypto"
import { existsSync, readdirSync, rmSync } from "node:fs"
import { request } from "node:http"
import { join } from "node:path"
import { configPath, dataDir, read, write } from "./local.ts"
import { InputError } from "./model.ts"

const directory = join(dataDir, "services")
const fingerprint = (key: string) =>
  createHash("sha256")
    .update(configPath + "\n" + key)
    .digest("hex")

// A port alone is not an identity. Verify the loopback server and workspace
// before sending inputs. No API key, browser session or request is persisted.
export function registerService(port: number, key: string) {
  const file = join(directory, process.pid + "-" + port + ".json")
  write(file, { fingerprint: fingerprint(key) })
  return () => rmSync(file, { force: true })
}

function query(port: number, path: string, key?: string, value?: unknown) {
  return new Promise<{ status: number; text: string }>((resolve, reject) => {
    const origin = "http://127.0.0.1:" + port
    const post = value !== undefined
    const req = request(
      origin + path,
      {
        method: post ? "POST" : "GET",
        headers: key ? { "X-QA-Key": key, "Content-Type": "application/json", Origin: origin } : {},
        signal: AbortSignal.timeout(key ? 30 * 60_000 : 1800),
        // Do not follow redirects or route requests through an environment proxy.
        agent: false,
      },
      (res) => {
        res.setEncoding("utf8")
        let text = ""
        res.on("data", (chunk: string) => {
          text += chunk
          if (!key && text.length > 65536) res.destroy(new Error("Unexpected local server."))
        })
        res.on("error", reject)
        res.on("end", () => resolve({ status: res.statusCode ?? 0, text }))
      },
    )
    req.on("error", reject)
    req.end(post ? JSON.stringify(value) : undefined)
  })
}

async function probe(file: string, wanted?: number) {
  const match = /^([1-9]\d*)-([1-9]\d{0,4})\.json$/.exec(file)
  if (!match) return
  const pid = Number(match[1]),
    port = Number(match[2])
  if ((wanted !== undefined && wanted !== port) || port > 65535) return
  try {
    process.kill(pid, 0)
    const expected = read(join(directory, file)).fingerprint
    const page = await query(port, "/")
    const key = /name="qa-key" content="([a-f0-9-]+)"/.exec(page.text)?.[1]
    if (page.status !== 200 || !key || fingerprint(key) !== expected) return
    return {
      port,
      async api<T = unknown>(path: string, payload?: unknown): Promise<T> {
        let reply
        try {
          const { status, text } = await query(port, "/api/" + path, key, payload)
          reply = { status, data: JSON.parse(text) }
        } catch {
          throw new InputError("Lost contact with the Workbench. Check qa state before retrying.")
        }
        if (reply.status >= 400)
          throw Object.assign(new InputError(reply.data.error || "Workbench request failed."), {
            setup: reply.data.setup,
          })
        return reply.data as T
      },
    }
  } catch {
    // A previous process may have crashed, or shut down during discovery.
  }
}

export async function connect(port?: string, optional = false) {
  if (port !== undefined && (!/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535))
    throw new InputError("Choose a local Workbench port from 1 to 65535.")
  const files = existsSync(directory) ? readdirSync(directory) : []
  const services = (
    await Promise.all(files.map((file) => probe(file, port ? Number(port) : undefined)))
  ).filter((s) => s !== undefined)
  if (services.length > 1)
    throw new InputError(
      "Multiple Workbench servers share this workspace. Select --port " +
        services.map((s) => s.port).join(" or --port ") +
        ".",
    )
  if (!services.length && (!optional || port !== undefined))
    throw new InputError(
      "No matching Workbench server. Start qa ui in the same workspace or use qa run offline.",
    )
  return services[0]
}

export async function live(port?: string) {
  return (await connect(port))!.api
}
