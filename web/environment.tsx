import { useState } from "preact/hooks"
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
  const selected = data.environments.find((e) => e.name === site && !e.builtin)
  return (
    <section class="page">
      <div class="row spread wrap">
        <h1>Environment setup</h1>
        <button class="btn" onClick={() => edit({ kind: "create" })}>
          <Icon name="plus" />
          Add environment
        </button>
      </div>
      <p class="lede">Give a site a short name and keep test data on this computer.</p>
      <div class="cardgrid">
        {data.environments.map((env) => (
          <article key={env.name} class="card">
            <div class="row spread">
              <span class="env-symbol">
                <Icon name={env.builtin ? "screen" : "globe"} size={20} />
              </span>
              <small>{env.builtin ? "Built in" : "Local only"}</small>
            </div>
            <h2>{env.name}</h2>
            <p>{env.description || env.host}</p>
            <div class="rows">
              {[
                ...(env.localOnly
                  ? []
                  : [
                      ["Host", env.host],
                      ["Checks", env.checks.length],
                    ]),
                ...(env.localOnly || (env.sources?.length ?? 0) > 1
                  ? [
                      [
                        "Evidence",
                        env.sources
                          ?.filter((s) => s.name !== "entry")
                          .map((s) => s.title)
                          .join(", ") || "None",
                      ],
                    ]
                  : []),
                ["Agent tests", env.allowModels ? "Available" : "Off"],
                ["Data", env.fixtures.map((name) => selectedTitle(env, name)).join(", ") || "None"],
                ...(env.skills?.length
                  ? [["Skills", env.skills.map((s) => s.title || s.name.replaceAll("-", " ")).join(", ")]]
                  : []),
                ...(env.localOnly
                  ? []
                  : [
                      [
                        "Accounts",
                        env.accounts.map((name) => env.accountNames?.[name] || name).join(", ") || "Guest",
                      ],
                      ["Widths", env.widths.join(", ") + " px"],
                    ]),
              ].map((pair) => (
                <div class="row spread" key={pair[0]}>
                  <span>{pair[0]}</span>
                  <b>{pair[1]}</b>
                </div>
              ))}
            </div>
            <div class="card-bottom">
              {!env.builtin && (
                <button class="btn" onClick={() => select(env.name)}>
                  Test setup
                </button>
              )}
              {!env.builtin && (
                <button class="btn" onClick={() => edit({ kind: "access", env })}>
                  Permissions
                </button>
              )}
              <button class="btn" onClick={() => open({ input: `test ${env.name} for ` })}>
                Test here
                <Icon name="arrow" size={15} />
              </button>
            </div>
          </article>
        ))}
      </div>
      <div class="helperbox">
        <Icon name="lock" />
        <span>
          You can start with just a description. In Test setup, save notes, values or a sign-in for this site
          if they help future tests.
        </span>
      </div>
      {selected && (
        <TestSetup
          key={selected.name}
          env={selected}
          refresh={refresh}
          close={() => select("")}
          use={(values) => {
            open({ describe: true, input: { target: selected.name, goal: "", ...values } })
            select("")
          }}
        />
      )}
      {setup && <EnvironmentEditor setup={setup} refresh={refresh} close={() => edit(undefined)} />}
    </section>
  )
}
