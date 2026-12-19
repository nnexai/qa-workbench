import type { Page } from "playwright-core"
import { httpUrl, InputError } from "./model.ts"

export type GuestTab = "original" | "second"

// One runner-created sibling in the existing browser context. A site popup
// must never be treated as that sibling, even if it opens at the same time.
export class GuestTabs {
  private original: Page
  private second?: Page
  private opening?: Promise<Page>
  private attempted = false
  private active: Page
  private origin: string
  private prepare: (page: Page) => Promise<void>

  constructor(original: Page, entry: string, prepare: (page: Page) => Promise<void>) {
    this.original = this.active = original
    this.origin = new URL(entry).origin
    this.prepare = prepare
    original.context().on("page", (child) => {
      void this.closeUnknown(child)
    })
  }
  owns(page: Page) {
    return page === this.original || page === this.second
  }
  isActive(page: Page) {
    return this.active === page
  }
  private async closeUnknown(child: Page) {
    if (this.owns(child)) return
    const candidate = await this.opening?.catch(() => undefined)
    if (child !== candidate && !this.owns(child)) await child.close().catch(() => {})
  }
  private address(page: Page) {
    const url = page.url()
    if (page.isClosed() || !httpUrl.safeParse(url).success || new URL(url).origin !== this.origin)
      throw new InputError("The tab must show a page on the configured site with a plain address.")
    return url
  }
  async select(tab: GuestTab) {
    this.address(this.active)
    if (tab === "second" && !this.second) {
      if (this.attempted) throw new InputError("The second tab could not be opened. Start a fresh run.")
      this.attempted = true
      const url = this.address(this.original)
      this.opening = Promise.resolve().then(() => this.original.context().newPage())
      try {
        this.second = await this.opening
        this.active = this.second
        await this.prepare(this.second)
        const response = await this.second.goto(url, { waitUntil: "domcontentloaded", timeout: 15000 })
        if (!response?.ok()) throw new InputError("The second tab did not load the current page.")
        this.address(this.second)
        await this.second.locator("body").waitFor({ state: "visible" })
      } catch {
        this.active = this.original
        await this.second?.close().catch(() => {})
        this.second = undefined
        throw new InputError("The second tab could not load this page. The original tab is still selected.")
      } finally {
        this.opening = undefined
      }
    }
    const next = tab === "original" ? this.original : this.second!
    this.address(next)
    await next.bringToFront()
    this.active = next
    return next
  }
}
