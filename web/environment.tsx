import { useLayoutEffect, useRef, useState } from "preact/hooks"
import { TestSetup } from "./test-setup.tsx"
import { selectedTitle } from "../src/data-selection.ts"
import type { Catalog, Environment, Plan } from "../src/model.ts"
import { api, Icon, message, Modal, Notice, type Open, type Refresh } from "./ui.tsx"

type Shared = { data: Catalog; open: Open; refresh: Refresh }
export type Setup = { kind: "create"; from?: Plan } | { kind: "access"; env: Environment }

function accessFields(env?: Environment, showNetwork = false) {
  if (env?.localOnly)
    return (
      <>
        <label class="checkbox">
          <input type="checkbox" name="allowModels" defaultChecked={env.allowModels} />
          Enable agent tests
        </label>
        <Notice>
          Agents can plan checks using source names and notes. Your provider can receive the requirement and
          measured results. File locations and full documents stay on this computer.
        </Notice>
      </>
    )
  return (
    <>
      <label class="checkbox">
        <input type="checkbox" name="screenshots" defaultChecked={!!env?.screenshots} />
        Allow local screenshots for guest runs
      </label>
      <label class="checkbox">
        <input type="checkbox" name="allowModels" defaultChecked={!!env?.allowModels} />
        Enable agent tests by default
      </label>
      <label class="checkbox">
        <input type="checkbox" name="allowScripts" defaultChecked={env?.allowScripts !== false} />
        Allow isolated Python and JavaScript
      </label>
      <Notice>
        Agents can interact with visible controls. The goal, visible text and evidence may go to your model
        provider. Use disposable test data.
      </Notice>
      <details
        class="advanced"
        open={
          !!(
            showNetwork ||
            env?.resources?.length ||
            env?.readPaths?.length ||
            env?.agentWritePaths?.length ||
            env?.agentCommitPaths?.length ||
            env?.commitOrigins?.length
          )
        }
      >
        <summary>Network permissions</summary>
        <p class="helper">
          One same-origin path per line. A trailing slash on a named path allows its subtree. The root path
          matches only itself. Leave blank to block writes.
        </p>
        <label>
          External resource origins
          <textarea
            name="resources"
            class="path-list"
            rows={2}
            defaultValue={env?.resources?.join("\n") || ""}
            placeholder="https://static.invalid"
          />
        </label>
        <p class="helper">
          One trusted origin per line, without a path. Allows GET and HEAD for assets and data on other hosts.
          Page navigation stays on the starting site.
        </p>
        <label>
          Read-only POST paths
          <textarea
            name="readPaths"
            class="path-list"
            rows={3}
            defaultValue={env?.readPaths?.join("\n") || ""}
            placeholder="/search"
          />
        </label>
        <p class="helper">
          Use only endpoints you have verified do not change state. Applies to inspections too.
        </p>
        <label>
          Agent write paths
          <textarea
            name="agentWritePaths"
            class="path-list"
            rows={3}
            defaultValue={env?.agentWritePaths?.join("\n") || ""}
            placeholder="/drafts/"
          />
        </label>
        <p class="helper">
          Allow routine edits such as saving a draft here. Recorded actions use these permissions too. Keep
          final submissions and destructive actions out of this list.
        </p>
        <details class="advanced" open={!!(env?.agentCommitPaths?.length || env?.commitOrigins?.length)}>
          <summary>Submissions that need approval</summary>
          <p class="helper">
            Optional. For disposable test systems only. A final action such as submitting a form needs
            approval for each run. Keep these paths separate from routine edits.
          </p>
          <label>
            Submission POST paths
            <textarea
              name="agentCommitPaths"
              class="path-list"
              rows={2}
              defaultValue={env?.agentCommitPaths?.join("\n") || ""}
              placeholder="/sandbox/submit"
            />
          </label>
          <label>
            External submission origins
            <textarea
              name="commitOrigins"
              class="path-list"
              rows={2}
              defaultValue={env?.commitOrigins?.join("\n") || ""}
              placeholder="https://service.example.invalid"
            />
          </label>
          <p class="helper">
            Only for redirects to another service, such as a test payment provider. Use one exact HTTPS origin
            per line, without a path or trailing slash. Approved tests can send data there.
          </p>
        </details>
      </details>
    </>
  )
}

export function EnvironmentEditor({
  setup,
  refresh,
  close,
  saved,
  blocked = [],
}: {
  setup: Setup
  refresh: Refresh
  close: () => void
  saved?: (name: string) => void
  blocked?: string[]
}) {
  const [err, setErr] = useState("")
  const [busy, setBusy] = useState(false)
  const permit = setup.kind === "access" ? setup.env : undefined
  const from = setup.kind === "create" ? setup.from : undefined
  return (
    <Modal title={permit ? "Permissions · " + permit.name : "Add environment"} onClose={close}>
      <form
        class="modal-body"
        onSubmit={async (e) => {
          e.preventDefault()
          setErr("")
          setBusy(true)
          const form = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>
          try {
            const paths = (value?: string) => value?.split(/\s+/).filter(Boolean) ?? []
            const access = {
              allowModels: !!form.allowModels,
              allowScripts: !!form.allowScripts,
              screenshots: !!form.screenshots,
              resources: paths(form.resources),
              readPaths: paths(form.readPaths),
              agentWritePaths: paths(form.agentWritePaths),
              agentCommitPaths: paths(form.agentCommitPaths),
              commitOrigins: paths(form.commitOrigins),
            }
            if (permit) {
              await api(
                "permissions",
                permit.localOnly
                  ? { name: permit.name, allowModels: access.allowModels }
                  : { name: permit.name, ...access },
              )
            } else {
              await api("environments", {
                name: form.name,
                url: form.url,
                description: form.description,
                timezone: form.timezone || undefined,
                locale: form.locale || undefined,
                ready: form.ready || undefined,
                ...access,
                widths: form.widths?.split(/[,\s]+/).map(Number),
              })
            }
            await refresh()
            saved?.(permit?.name ?? form.name!)
            close()
          } catch (e) {
            setErr(message(e))
          } finally {
            setBusy(false)
          }
        }}
      >
        {!!blocked.length && (
          <div class="scope-help">
            <strong>Blocked during this run</strong>
            <ul>
              {blocked.map((item) => (
                <li key={item}>
                  <code>{item}</code>
                </li>
              ))}
            </ul>
            <p>
              These are requests the page attempted. Decide which ones the task needs before granting access.
              Changes apply to future runs in this environment.
            </p>
          </div>
        )}
        {permit ? (
          accessFields(permit, !!blocked.length)
        ) : (
          <>
            <label>
              Environment name
              <input name="name" required placeholder="staging" />
            </label>
            <label>
              Starting URL
              <input
                type="url"
                name="url"
                required
                defaultValue={from?.target}
                placeholder="Paste an HTTP or HTTPS address"
              />
            </label>
            <label>
              Description
              <input name="description" placeholder="Optional" />
            </label>
            <details class="advanced">
              <summary>Screen size, language and page readiness</summary>
              <div class="grid3">
                <label>
                  Widths in px
                  <input name="widths" defaultValue={from?.widths.join(", ") ?? "390, 1280"} required />
                </label>
                <label>
                  Locale
                  <input name="locale" defaultValue={from?.locale ?? "en-GB"} />
                </label>
                <label>
                  Time zone
                  <input name="timezone" defaultValue={from?.timezone ?? "UTC"} />
                </label>
              </div>
              <label>
                Ready selector
                <input name="ready" placeholder="Optional, e.g. main" />
              </label>
            </details>
            {accessFields(undefined, !!blocked.length)}
          </>
        )}
        {err && <Notice kind="error">{err}</Notice>}
        <div class="footer">
          <button class="btn ghost" type="button" onClick={close}>
            Cancel
          </button>
          <button class="btn primary" disabled={busy}>
            {permit ? "Save permissions" : "Add environment"}
          </button>
        </div>
      </form>
    </Modal>
  )
}

const deployed = (env: Environment) => !env.builtin && !env.localOnly
const appPage = (name: string) => "#runs/deployment/" + name
// Short lists stay plain. Longer ones get a search, as they do in Apps.
const long = 8

// Name a few entries and count the rest, so a well-used site stays one row.
const some = (names: string[]) =>
  names.length > 4 ? names.slice(0, 3).join(", ") + " and " + (names.length - 3) + " more" : names.join(", ")

/** What someone has set up here. Anything unused is left out. */
function savedSetup(env: Environment) {
  const facts: [string, string[]][] = [
    [
      "Sign-in",
      env.accounts.length || env.localOnly
        ? env.accounts.map((name) => env.accountNames?.[name] || name)
        : ["Guest"],
    ],
    ["Data", env.fixtures.map((name) => selectedTitle(env, name))],
    ["Evidence", env.sources?.filter((s) => s.name !== "entry").map((s) => s.title) ?? []],
    ["Skills", env.skills?.map((s) => s.title || s.name.replaceAll("-", " ")) ?? []],
  ]
  return [
    ...facts.filter(([, names]) => names.length).map(([label, names]) => [label, some(names)] as const),
    ["Agent tests", env.allowModels ? "Available" : "Off"] as const,
    ...(env.localOnly ? [] : [["Widths", env.widths.join(", ") + " px"] as const]),
  ]
}

function Row({
  env,
  tests,
  alone = false,
  setup,
  permissions,
  start,
}: {
  env: Environment
  /** Saved tests of a deployed site. Links to its page in Apps. */
  tests?: number
  alone?: boolean
  setup: () => void
  permissions: () => void
  /** Only for environments without a page in Apps. */
  start?: () => void
}) {
  const id = "env-" + env.name
  const Name = alone ? "h2" : "h3"
  return (
    <li class="env-row">
      <div class="env-about">
        <Name id={id}>{env.name}</Name>
        {deployed(env) && <p>{env.host}</p>}
        {env.description && <p>{env.description}</p>}
        {tests !== undefined && (
          <a class="deploy-quiet" href={appPage(env.name)} aria-describedby={id}>
            {tests ? tests + (tests === 1 ? " saved test" : " saved tests") : "No tests yet"}
            <Icon name="right" size={14} />
          </a>
        )}
        {start && (
          <button class="deploy-quiet" aria-describedby={id} onClick={start}>
            Test here
            <Icon name="right" size={14} />
          </button>
        )}
      </div>
      {!env.builtin && (
        <dl>
          {savedSetup(env).map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      )}
      {!env.builtin && (
        <div class="env-actions">
          <button class="btn" aria-describedby={id} onClick={setup}>
            Test setup
          </button>
          <button class="btn" aria-describedby={id} onClick={permissions}>
            Permissions
          </button>
        </div>
      )}
    </li>
  )
}

export function Environments({
  data,
  open,
  refresh,
  site,
  select,
}: Shared & {
  site?: string
  select: (name: string) => void
}) {
  const [setup, edit] = useState<Setup>()
  const [query, setQuery] = useState("")
  // Test setup opened from the list returns to the list. A link to one
  // environment, such as the one on its app page, stays with that environment.
  const [picked, pick] = useState("")
  const [closed, setClosed] = useState("")
  const [added, setAdded] = useState("")
  const page = useRef<HTMLElement>(null)
  const own = data.environments.filter((e) => !e.builtin)
  const selected = own.find((e) => e.name === site)
  const alone = selected && picked !== selected.name ? selected : undefined
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  const shown = own.filter((e) => {
    const text = [e.name, e.host, e.description].join(" ").toLowerCase()
    return own.length <= long || words.every((word) => text.includes(word))
  })
  const sites = shown.filter(deployed)
  const local = shown.filter((e) => e.localOnly)

  // Nothing had the focus when a link opened the dialog. Move it before paint,
  // so a test started from the dialog also returns it here.
  useLayoutEffect(() => {
    if (closed) page.current?.querySelector<HTMLElement>(".env-actions button")?.focus()
  }, [closed])

  function closeSetup() {
    if (alone) return setClosed(alone.name)
    pick("")
    select("")
  }
  function row(env: Environment) {
    return (
      <Row
        key={env.name}
        env={env}
        alone={!!alone}
        tests={
          deployed(env) && !alone ? data.cases.filter((t) => t.request.target === env.name).length : undefined
        }
        setup={() => {
          setClosed("")
          if (alone) return
          pick(env.name)
          select(env.name)
        }}
        permissions={() => edit({ kind: "access", env })}
        start={deployed(env) ? undefined : () => open({ input: `test ${env.name} for ` })}
      />
    )
  }
  return (
    <section class="page env-page" ref={page}>
      {alone && deployed(alone) && added !== alone.name && (
        <a class="link verification-back" href={appPage(alone.name)}>
          <Icon name="back" size={15} /> Back to {alone.name}
        </a>
      )}
      <div class="row spread wrap">
        <h1>Environment setup</h1>
        {alone ? (
          <a class="deploy-quiet" href="#environments">
            All environments
          </a>
        ) : (
          <button class="btn" onClick={() => edit({ kind: "create" })}>
            <Icon name="plus" />
            Add environment
          </button>
        )}
      </div>
      <p class="lede">Sign-ins, test data and permissions for your tests, saved on this computer.</p>
      {alone ? (
        <>
          {added === alone.name && (
            <p class="verify-next" role="status">
              Added {alone.name}. Save a sign-in or test data here if it needs them, or{" "}
              <a class="link" href={appPage(alone.name)}>
                add a first test
              </a>
              .
            </p>
          )}
          <ul class="work-surface">{row(alone)}</ul>
        </>
      ) : (
        <>
          {site && !data.environments.some((e) => e.name === site) && (
            <Notice kind="error">“{site}” is not configured here. Choose an environment below or add it.</Notice>
          )}
          {own.length > long && (
            <label class="search">
              <Icon name="find" size={16} />
              <input
                type="search"
                aria-label="Search environments"
                placeholder="Search environments"
                value={query}
                onInput={(e) => setQuery(e.currentTarget.value)}
              />
              <span class="count" aria-live="polite" aria-label={shown.length + " shown"}>
                {shown.length}
              </span>
            </label>
          )}
          {!!own.length && !shown.length && (
            <p class="work-surface env-none" role="status">
              No environments match.{" "}
              <button class="link" onClick={() => setQuery("")}>
                Clear search
              </button>
            </p>
          )}
          {(!!sites.length || !own.some(deployed)) && (
            <section aria-labelledby="env-sites">
              <h2 id="env-sites">Websites and APIs</h2>
              {sites.length ? (
                <ul class="work-surface">{sites.map(row)}</ul>
              ) : (
                <p class="work-surface env-none">
                  None yet. For a quick guest check, paste an address in{" "}
                  <a class="link" href="#apps">
                    Apps
                  </a>
                  . Add an environment here when tests need a sign-in, saved data or network permissions.
                </p>
              )}
            </section>
          )}
          {!!local.length && (
            <section aria-labelledby="env-local">
              <h2 id="env-local">Local sources</h2>
              <p class="env-hint">Files and records on this computer, checked without opening a website.</p>
              <ul class="work-surface">{local.map(row)}</ul>
            </section>
          )}
          <p class="env-hint env-android">
            Android apps have their own setup.{" "}
            <a class="link" href="#runs/android">
              Open Android apps
            </a>
          </p>
          <details class="env-examples" open={!own.length}>
            <summary>Built-in examples</summary>
            <p class="env-hint">Try Workbench offline. These need no setup.</p>
            <ul class="work-surface">{data.environments.filter((e) => e.builtin).map(row)}</ul>
          </details>
        </>
      )}
      {selected && closed !== selected.name && (
        <TestSetup
          key={selected.name}
          env={selected}
          refresh={refresh}
          close={closeSetup}
          start={(choose) => {
            open({ describe: true, configureSetup: choose, input: { target: selected.name, goal: "" } })
            closeSetup()
          }}
        />
      )}
      {setup && (
        <EnvironmentEditor
          setup={setup}
          refresh={refresh}
          close={() => edit(undefined)}
          saved={
            setup.kind === "create"
              ? (name) => {
                  setAdded(name)
                  setClosed(name)
                  setQuery("")
                  select(name)
                }
              : undefined
          }
        />
      )}
    </section>
  )
}
