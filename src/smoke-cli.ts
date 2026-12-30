import { sitePath } from "./evidence-spec.ts"
import { config, hasCase } from "./local.ts"
import { InputError, type Plan } from "./model.ts"
import { isSample, resolvePlan } from "./plan.ts"
import { isAddress } from "./request.ts"

const quote = (s: string) => (/^[\w@%+=:,./-]+$/.test(s) ? s : "'" + s.replaceAll("'", "'\\''") + "'")
// A query can hold an identifier. Say that there is one, never its value.
const shown = (url: URL) => url.origin + url.pathname + (url.search && "?…")
const site = (target: string) => {
  const { environments } = config()
  return !isSample(target) && Object.hasOwn(environments, target) ? environments[target] : undefined
}

/** The request path for --path, or undefined for the site's own address. */
export function smokePath(target: string, paths: string[] | undefined) {
  if (!paths) return
  if (paths.length > 1) throw new InputError("Check one page at a time. Supply --path once.")
  if (isAddress(target))
    throw new InputError("Use --path with a saved site, such as qa smoke shop --path /delivery. For a URL, include the path in the address.")
  const path = sitePath.safeParse(paths[0])
  if (!path.success)
    throw new InputError("Use an exact path such as --path /delivery, without a query string, fragment or unencoded characters.")
  // The start page keeps the site's own ready marker and settings, as it does
  // without --path. Every other page gets only the guest settings.
  const url = site(target)?.url
  return url && new URL(url).href === new URL(url).origin + path.data ? undefined : path.data
}

export function smokePreview(p: Plan, save?: string) {
  const { path, target } = p.request
  const { profile } = resolvePlan(p)
  const own = site(target)
  const rows = [
    ["Site", isAddress(target) ? "None. This is a direct address" : target],
    ["Page", isSample(target) ? "Bundled example" : shown(new URL(profile.url))],
    ["Widths", p.widths.join(", ") + " px"],
    ["Screenshots", p.screenshots ? "Saved locally" : "Off"],
  ]
  if (own?.ready)
    rows.push(["Ready", path === undefined ? "Waits for the site's ready marker" : "Waits for visible content. The site's ready marker is for its start page"])
  if (path !== undefined && own?.readPaths?.length)
    rows.push(["POST", "Blocked, including paths approved for other tests"])
  if (save) rows.push(["Save as", save])
  return [
    p.goal,
    ...rows.map(([name, value]) => "  " + name!.padEnd(13) + value),
    "",
    "Nothing was opened" + (save ? " or saved" : "") + ". Repeat without --plan to run it" + (save ? " and save the test." : "."),
  ].join("\n")
}

/** Where a saved smoke test will run again. A direct address belongs to no site. */
export function savedSmoke(p: Plan, name: string, dry = false) {
  const { target, screenshots, readPaths } = p.request
  if (!isAddress(target))
    return isSample(target)
      ? "Saved " + name + ". Repeat it with qa run --case " + name + "."
      : "Saved " + name + " for " + target + ". qa verify --environment " + target + " includes it."
  const url = new URL(target)
  const lead = name + (dry ? " would be" : " is") + " saved for a direct address, so qa verify --environment leaves it out."
  const matches = Object.entries(config().environments).filter(
    ([id, s]) => !isSample(id) && s.url && new URL(s.url).origin === url.origin,
  )
  const fits = !url.search && !url.hash && sitePath.safeParse(url.pathname).success
  const command = (id: string, path?: string) =>
    [
      "  qa smoke", id, ...(path === undefined ? [] : ["--path", quote(path)]),
      ...(p.request.widths ? ["--widths", p.widths.join(",")] : []),
      ...(screenshots === false ? ["--no-screenshots"] : []),
      "--save", dry ? name : unused(name, id),
    ].join(" ")
  const commands = matches.flatMap(([id, s]) =>
    new URL(s.url).href === url.href ? [command(id)] : fits ? [command(id, url.pathname)] : [],
  )
  const posts = readPaths?.length ? ["Its --read-paths approval does not carry over."] : []
  if (commands.length)
    return [lead, "To check this page as part of a saved site, run", ...commands, ...posts].join("\n")
  if (!fits)
    return lead + "\nIts query string or encoded path cannot be used with --path. Use a plain page address for deployment checks."
  return [
    lead,
    "No saved site uses " + url.origin + ". To add one, choose a name for SITE and run",
    "  qa env add SITE " + url.origin + "/",
    command("SITE", url.pathname === "/" ? undefined : url.pathname),
    ...posts,
  ].join("\n")
}
// The first save already has this name. Suggest one that the command can use.
function unused(name: string, id: string) {
  const base = id === "SITE" ? name + "-site" : name + "-" + id
  for (let n = 1; ; n++) {
    const tail = n > 1 ? "-" + n : ""
    const next = base.slice(0, 48 - tail.length).replace(/-+$/, "") + tail
    if (!hasCase(next)) return next
  }
}
