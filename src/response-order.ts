import { setTimeout as delay } from "node:timers/promises"
import type { Page } from "playwright-core"
import type { OrderProof } from "./actions.ts"

// Delay the delivery of the original response in Chrome. No second request,
// response replacement, body capture or network permission is needed. The
// runner's normal page-wide request and redirect rules continue to apply.
export async function reverseReplies(
  page: Page,
  firstValue: string,
  secondValue: string,
  change: (value: string) => Promise<void>,
  signal: AbortSignal,
  measureNewer?: () => Promise<boolean | undefined>,
): Promise<OrderProof> {
  const session = await page.context().newCDPSession(page)
  const origin = new URL(page.url()).origin
  const stop = AbortSignal.any([signal, AbortSignal.timeout(10500)])
  let held: string | undefined
  let heldAt: number | undefined
  let releasedAt: number | undefined
  let firstId: string | undefined
  let secondId: string | undefined
  let endpoint: string | undefined
  let parameter: string | undefined
  let firstStatus: number | undefined
  let secondStatus: number | undefined
  let newerMatched: boolean | undefined
  let phase: "before" | "first" | "second" | "releasing" = "before"
  let failure: OrderProof["outcome"] | undefined
  const finished = new Set<string>()
  const snapshot = (outcome: OrderProof["outcome"]): OrderProof => ({
    kind: "reversed-responses",
    outcome,
    firstStatus,
    secondStatus,
    newerMatched,
    heldMs:
      heldAt === undefined ? undefined : Math.max(0, Math.round((releasedAt ?? performance.now()) - heldAt)),
  })
  async function until(fn: () => boolean) {
    const limit = performance.now() + 2750
    while (!fn() && !failure && performance.now() < limit) await delay(15, undefined, { signal: stop })
    return !failure && fn()
  }
  async function resume(requestId: string) {
    await session.send("Fetch.continueRequest", { requestId }).catch(() => {
      failure ??= "interrupted"
    })
  }
  try {
    const main = (await session.send("Page.getFrameTree")).frameTree.frame.id
    session.on("Network.requestWillBeSent", (e) => {
      if (
        phase === "before" ||
        e.frameId !== main ||
        e.request.method !== "GET" ||
        (e.type !== "Fetch" && e.type !== "XHR")
      )
        return
      if (e.redirectResponse) {
        if (e.requestId === firstId || e.requestId === secondId) failure = "interrupted"
        return
      }
      const url = new URL(e.request.url)
      if (url.origin !== origin) return
      // Only pair requests tied to the two values we entered. Background
      // fetches and arbitrary "next responses" are not proof of this test.
      if (phase === "first") {
        const matches = [...url.searchParams].filter(([, v]) => v === firstValue)
        if (!matches.length) return
        if (firstId || matches.length !== 1 || url.searchParams.getAll(matches[0]![0]).length !== 1) {
          failure = "ambiguous"
          return
        }
        firstId = e.requestId
        endpoint = url.pathname
        parameter = matches[0]![0]
        return
      }
      if (url.pathname !== endpoint || parameter === undefined) return
      const values = url.searchParams.getAll(parameter)
      if (!values.includes(secondValue) && !values.includes(firstValue)) return
      if (secondId || values.length !== 1 || values[0] !== secondValue) {
        failure = "ambiguous"
        return
      }
      secondId = e.requestId
    })
    session.on("Network.loadingFinished", (e) => {
      if (e.requestId !== firstId && e.requestId !== secondId) return
      if (e.requestId === firstId && !releasedAt) failure = "interrupted"
      finished.add(e.requestId)
    })
    session.on("Network.loadingFailed", (e) => {
      if (e.requestId === firstId && e.canceled) failure = "cancelled"
      else if (e.requestId === firstId || e.requestId === secondId) failure = "interrupted"
    })
    session.on("Fetch.requestPaused", (e) => {
      const { requestId, networkId, responseStatusCode: code } = e
      if (networkId && (networkId === firstId || networkId === secondId)) {
        if (networkId === firstId) firstStatus = code
        else secondStatus = code
        if (!code || code < 200 || code >= 300 || e.responseErrorReason) failure = "interrupted"
        if (networkId === firstId && !failure && !held) {
          held = requestId
          heldAt = performance.now()
          return
        }
      }
      void resume(requestId)
    })
    await session.send("Network.enable")
    await session.send("Fetch.enable", {
      patterns: [
        { requestStage: "Response", resourceType: "XHR", urlPattern: "*" },
        { requestStage: "Response", resourceType: "Fetch", urlPattern: "*" },
      ],
    })
    phase = "first"
    await change(firstValue)
    if (!(await until(() => !!held))) return snapshot(failure ?? "no-first")
    phase = "second"
    await change(secondValue)
    if (!(await until(() => !!secondStatus && !!secondId && finished.has(secondId))))
      return snapshot(failure ?? "no-second")
    // Allow the application to render the newer result before releasing
    // the older response. Verify actual delivery independently of the DOM.
    await delay(120, undefined, { signal: stop })
    if (measureNewer && !failure) newerMatched = await measureNewer()
    stop.throwIfAborted()
    if (failure) return snapshot(failure)
    phase = "releasing"
    releasedAt = performance.now()
    await resume(held!)
    if (!(await until(() => !!firstId && finished.has(firstId)))) return snapshot(failure ?? "interrupted")
    await delay(400, undefined, { signal: stop })
    return snapshot(failure ?? "reordered")
  } catch (e) {
    signal.throwIfAborted()
    if (stop.aborted) return snapshot("interrupted")
    throw e
  } finally {
    // Fetch.disable releases every paused response, including a failed
    // second interaction, navigation, timeout, or cancellation mid-run.
    await session.send("Fetch.disable").catch(() => {})
    await session.detach().catch(() => {})
  }
}

export function orderingResult(proof: OrderProof) {
  switch (proof.outcome) {
    case "reordered":
      return proof.newerMatched
        ? "The page showed the expected result before Chrome delivered the earlier reply."
        : "The newer reply finished first. Chrome then delivered the earlier reply."
    case "cancelled":
      return "The earlier request was cancelled. A late reply could not be tested."
    case "ambiguous":
      return "Several requests matched the inputs. The reply order could not be verified."
    case "no-first":
      return "No matching read followed the first change. The late-reply test could not start."
    case "no-second":
      return "No matching second reply finished while Chrome held the first."
    case "interrupted":
      return "Both successful replies were needed to measure the effect of reversed delivery."
  }
}
