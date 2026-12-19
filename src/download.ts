import type { Page, CDPSession } from "playwright-core"
import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import type { Traffic } from "./browser.ts"
import type { DownloadCheck, DownloadProof } from "./evidence-spec.ts"
import { decode, maxBytes, readBoundedFile } from "./source-registry.ts"
import { compareLabels } from "./list-comparison.ts"
import { compareDocument, documentLabels } from "./document-checks.ts"
import { InputError } from "./model.ts"

type Outcome = DownloadProof["outcome"]
type Receipt =
  | { outcome: Exclude<Outcome, "captured" | "invalid"> }
  | { outcome: "captured"; snapshot: string; bytes: number; document: unknown }
  | { outcome: "invalid"; snapshot: string; bytes: number }
export const downloadGroup = (check: DownloadCheck) => check.group ?? "export"

// Downloads stay disabled in the context except for one explicit click.
// Chrome chooses an opaque GUID. Never construct a path from a site-supplied
// name, open the file in another app or fetch the link a second time.
export async function receiveDownload(
  page: Page,
  traffic: Traffic,
  format: DownloadCheck["format"],
  click: () => Promise<void>,
  signal: AbortSignal,
): Promise<Receipt> {
  signal.throwIfAborted()
  const context = page.context(),
    browser = context.browser()
  if (!browser) return { outcome: "interrupted" }
  const origin = new URL(page.url()).origin
  const stop = AbortSignal.any([signal, AbortSignal.timeout(8700)])
  const before = traffic.denied
  const path = mkdtempSync(join(resolve(tmpdir()), "qa-export-"))
  let host: CDPSession | undefined, client: CDPSession | undefined, contextId: string | undefined
  let guid: string | undefined,
    complete = false,
    armed = false
  let reason: Exclude<Outcome, "captured" | "invalid"> | undefined
  const cancel = (id: string) =>
    host?.send("Browser.cancelDownload", { guid: id, browserContextId: contextId }).catch(() => {})
  const navigate = (frame: ReturnType<Page["mainFrame"]>) => {
    if (frame === page.mainFrame()) reason = "interrupted"
  }
  try {
    client = await context.newCDPSession(page)
    host = await browser.newBrowserCDPSession()
    const frameId = (await client.send("Page.getFrameTree")).frameTree.frame.id
    contextId = (await client.send("Target.getTargetInfo")).targetInfo.browserContextId
    if (!contextId) return { outcome: "interrupted" }
    host.on("Browser.downloadWillBegin", (e) => {
      const url = URL.parse(e.url)
      if (
        !armed ||
        e.frameId !== frameId ||
        !url ||
        !["blob:", "http:", "https:"].includes(url.protocol) ||
        url.origin !== origin ||
        !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(e.guid)
      ) {
        reason = "blocked"
        void cancel(e.guid)
      } else if (guid) {
        reason = "ambiguous"
        void cancel(e.guid)
      } else guid = e.guid
    })
    host.on("Browser.downloadProgress", (e) => {
      if (!guid || e.guid !== guid) return
      if (e.totalBytes > maxBytes || e.receivedBytes > maxBytes) {
        reason = "oversize"
        void cancel(guid)
      } else if (e.state === "completed") complete = true
      else if (e.state === "canceled") reason ??= "interrupted"
    })
    page.on("framenavigated", navigate)
    traffic.readOnlyChallenge = "download"
    await host.send("Browser.setDownloadBehavior", {
      behavior: "allowAndName",
      browserContextId: contextId,
      downloadPath: path,
      eventsEnabled: true,
    })
    stop.throwIfAborted()
    armed = true
    await click()
    while (!reason && !complete && traffic.denied === before && !page.isClosed())
      await delay(20, undefined, { signal: stop })
    if (complete && !reason) await delay(180, undefined, { signal: stop })
    armed = false
    if (traffic.denied !== before) return { outcome: "blocked" }
    if (reason) return { outcome: reason }
    if (!complete || !guid || page.isClosed()) return { outcome: "interrupted" }
    const data = readBoundedFile(join(path, guid))
    const facts = { snapshot: randomUUID(), bytes: data.length }
    try {
      if (!data.length) return { outcome: "invalid", ...facts }
      const document = decode({ bytes: data, format })
      return { outcome: "captured", ...facts, document }
    } catch {
      return { outcome: "invalid", ...facts }
    }
  } catch {
    signal.throwIfAborted()
    if (traffic.denied !== before) return { outcome: "blocked" }
    return { outcome: reason ?? (stop.aborted && !guid ? "missing" : "interrupted") }
  } finally {
    armed = false
    page.off("framenavigated", navigate)
    if (host && contextId) {
      await host
        .send("Browser.setDownloadBehavior", {
          behavior: "deny",
          browserContextId: contextId,
          eventsEnabled: false,
        })
        .catch(() => context.close().catch(() => {}))
      if (guid && !complete) await cancel(guid)
    }
    await host?.detach().catch(() => {})
    await client?.detach().catch(() => {})
    traffic.readOnlyChallenge = false
    rmSync(path, { recursive: true, force: true, maxRetries: 3 })
  }
}

const reason: Record<Exclude<Outcome, "captured">, string> = {
  invalid: "The download was empty or could not be read in the requested format.",
  blocked: "The browser blocked a request or a download from another origin or frame.",
  ambiguous: "More than one download started. The runner could not identify a single file.",
  missing: "No download was observed after the export action.",
  oversize: "The download exceeded the 1 MiB inspection limit.",
  interrupted: "The download did not complete in the original page.",
}
export function measureDownload(
  receipt: Receipt,
  check: DownloadCheck,
  ctx: {
    clean: (s: string) => string
    resolveField: (name: string) => string | undefined
    labels?: string[]
  },
) {
  const download: DownloadProof = {
    group: downloadGroup(check),
    format: check.format,
    outcome: receipt.outcome,
    op: check.op,
    path: check.path,
    itemPath: check.itemPath,
    against: check.against,
    ...("snapshot" in receipt ? { snapshot: receipt.snapshot, bytes: receipt.bytes } : {}),
  }
  if (receipt.outcome !== "captured")
    return { status: "inconclusive" as const, actual: reason[receipt.outcome], download }
  try {
    if (check.op === "same-list") {
      if (!ctx.labels || !check.order || !check.against)
        throw new InputError("A verified list from this page is required.")
      const compared = compareLabels(
        ctx.labels,
        documentLabels(receipt.document, check.path, check.itemPath),
        check.order,
        true,
      )
      download.hidden = true
      return {
        status: compared.ok ? ("pass" as const) : ("fail" as const),
        actual: ctx.clean("Downloaded " + check.format.toUpperCase() + ". " + compared.actual),
        download,
        listProof: compared.listProof,
      }
    }
    const result = compareDocument(
      receipt.document,
      { ...check, op: check.op },
      { ...ctx, table: check.format === "csv" },
    )
    if (result.hidden) download.hidden = true
    if (result.items) download.items = result.items
    const status =
      result.ok === undefined ? ("inconclusive" as const) : result.ok ? ("pass" as const) : ("fail" as const)
    const observed =
      check.op === "exists" && !check.path && !check.items ? "The file was readable." : result.actual
    return { status, actual: "Downloaded " + check.format.toUpperCase() + ". " + observed, download }
  } catch (e) {
    return {
      status: "inconclusive" as const,
      actual: e instanceof InputError ? e.message : "The file could not be compared.",
      download,
    }
  }
}
