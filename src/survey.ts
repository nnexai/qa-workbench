import { launch, openPage, newTraffic } from "./browser.ts"
import type { Request } from "./model.ts"
import type { Resolved } from "./plan.ts"
import { Observation } from "./observation.ts"
import type { Scratch } from "./scratch.ts"

// A direct run may inspect the landing page to ground the plan. A preview
// doesn't visit the target. Never reuse this temporary session for evidence.
export async function survey(
  res: Resolved,
  req: Request,
  scratch: Scratch,
  clean: (s: string) => string,
  signal?: AbortSignal,
  retainSnapshot = true,
) {
  const at = Date.now()
  const traffic = newTraffic()
  const width = req.widths?.[0] ?? res.env.widths[0]!
  const check = {
    id: "survey",
    title: "Entry page",
    effect: "inspect" as const,
    required: [],
    instructions: [],
  }
  const scope = req.readPaths?.length
    ? { ...res, profile: { ...res.profile, readPaths: req.readPaths } }
    : res
  let browser: Awaited<ReturnType<typeof launch>> | undefined
  let ok = false
  const stop = () => void browser?.close().catch(() => {})
  signal?.throwIfAborted()
  signal?.addEventListener("abort", stop, { once: true })
  try {
    browser = await launch()
    signal?.throwIfAborted()
    const { page } = await openPage(
      browser,
      { ...res.env, account: req.account },
      scope,
      check,
      width,
      undefined,
      undefined,
      traffic,
    )
    const snapshot = await new Observation(page, res, clean).snapshot()
    if (retainSnapshot && !req.account) scratch.put("entry.json", snapshot)
    scratch.log({
      role: "planner",
      tool: "survey",
      description: "Inspected the entry page · " + snapshot.total + " controls and text regions.",
      width,
    })
    ok = true
    return snapshot
  } catch {
    signal?.throwIfAborted()
    scratch.log({
      role: "planner",
      tool: "survey",
      description: "Could not inspect the initial page. Planning from the requirement alone.",
      error: true,
      width,
    })
  } finally {
    await browser?.close().catch(() => {})
    signal?.removeEventListener("abort", stop)
    scratch.span({
      kind: "check",
      name: "survey",
      role: "planner",
      width,
      at,
      ms: Date.now() - at,
      ok,
      problem: ok ? undefined : "browser",
    })
  }
}
