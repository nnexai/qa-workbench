// The only extension loaded by a workbench role. There is no HTTP or filesystem RPC endpoint.
import { randomUUID } from "node:crypto"

export default function workbench(pi) {
  const tools = JSON.parse(process.env.QA_ROLE_TOOLS || "[]")
  if (!process.send || !tools.length) throw new Error("Missing workbench transport.")
  process.once("disconnect", () => process.exit(1))
  process.channel?.unref()
  // Receipts contain timing and counts only. No prompts, reasoning, headers or message bodies.
  let start, first
  const begin = () => {
    start = Date.now()
    first = undefined
    process.send({ kind: "call-start", at: start })
  }
  pi.on("before_provider_request", begin)
  pi.on("message_start", ({ message }) => {
    if (message.role === "assistant" && start === undefined) begin()
  })
  pi.on("message_update", (event) => {
    if (event.assistantMessageEvent?.type?.endsWith("_delta")) first ??= Date.now()
  })
  pi.on("message_end", ({ message }) => {
    if (message.role !== "assistant") return
    const end = Date.now()
    const at = start ?? end
    const u = message.usage
    const usage = u && {
      input: u.input,
      output: u.output,
      cacheRead: u.cacheRead,
      cacheWrite: u.cacheWrite,
      reasoning: u.reasoning,
      totalTokens: u.totalTokens,
      cost: { total: u.cost?.total, totalFromProvider: u.cost?.totalFromProvider },
    }
    process.send({
      kind: "usage",
      at,
      ms: end - at,
      firstTokenMs: first ? first - at : undefined,
      stop: message.stopReason,
      usage,
    })
    start = first = undefined
  })
  for (const spec of tools) {
    pi.registerTool({
      ...spec,
      label: spec.name,
      executionMode: "sequential",
      async execute(_callId, params, signal) {
        const id = randomUUID()
        const result = await new Promise((resolve, reject) => {
          process.channel?.ref()
          const clear = () => {
            process.channel?.unref()
            process.off("message", reply)
            signal?.removeEventListener("abort", cancel)
          }
          function reply(message) {
            if (message.id !== id) return
            clear()
            resolve(message)
          }
          function cancel() {
            clear()
            reject(new Error("Run cancelled"))
          }
          if (signal?.aborted) return cancel()
          signal?.addEventListener("abort", cancel, { once: true })
          process.on("message", reply)
          process.send({ id, name: spec.name, params })
        })
        if (result.error) throw new Error(result.error)
        return {
          content: [{ type: "text", text: JSON.stringify(result.value ?? {}) }],
          details: {},
          terminate: result.terminate === true,
        }
      },
    })
  }
}
