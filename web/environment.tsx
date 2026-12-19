import { useState } from "preact/hooks"
import { blankField, TestFields, collectFields, readFields } from "./test-fields.tsx"
import type { Catalog, Environment, Plan } from "../src/model.ts"
import { api, Icon, message, Modal, Notice, type Open, type Refresh } from "./ui.tsx"

type Shared = { data: Catalog; open: Open; refresh: Refresh }
export type Setup =
  { kind: "create"; from?: Plan } | { kind: "access"; env: Environment } | { kind: "data"; env: Environment }

function accessFields(env?: Environment, showNetwork = false) {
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
  const [binding, setBinding] = useState("fixture")
  const [fields, setFields] = useState([blankField()])
  const [json, setJSON] = useState<string>()
  function switchInput() {
    setErr("")
    try {
      if (json === undefined)
        setJSON(fields.some((f) => f.name || f.value) ? JSON.stringify(collectFields(fields), null, 2) : "")
      else {
        setFields(json.trim() ? readFields(json) : [blankField()])
        setJSON(undefined)
      }
    } catch (error) {
      setErr(message(error))
    }
  }
  const permit = setup.kind === "access" ? setup.env : undefined
  const from = setup.kind === "create" ? setup.from : undefined
  const show = setup.kind === "create" ? "+" : setup.env.name
  return (
    <Modal
      title={
        permit ? "Permissions · " + permit.name : show === "+" ? "Add environment" : "Add data to " + show
      }
      onClose={close}
    >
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
              await api("permissions", { name: permit.name, ...access })
            } else if (show === "+") {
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
            } else {
              await api("bind", {
                target: show,
                name: form.name,
                ...(binding === "fixture"
                  ? {
                      fixture: collectFields(json === undefined ? fields : readFields(json)),
                      makeDefault: !!form.makeDefault,
                    }
                  : binding === "journey"
                    ? { journey: JSON.parse(form.journey!) }
                    : { state: form.state, marker: form.marker || undefined }),
              })
            }
            await refresh()
            if (setup.kind !== "data") saved?.(permit?.name ?? form.name!)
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
        ) : show === "+" ? (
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
            {accessFields(undefined, !!blocked.length)}
          </>
        ) : (
          <>
            <div class="segmented">
              {["fixture", "account", "journey"].map((t) => (
                <button type="button" class={t === binding ? "selected" : ""} onClick={() => setBinding(t)}>
                  {t === "fixture" ? "Test data" : t === "account" ? "Account" : "Journey"}
                </button>
              ))}
            </div>
            <label>
              Alias
              <input required name="name" placeholder="sample-data" />
            </label>
            {binding === "fixture" ? (
              <>
                <div>
                  <div class="row wrap spread">
                    <strong>Reusable values</strong>
                    <button class="link" type="button" onClick={switchInput}>
                      {json === undefined ? "Paste JSON" : "Edit fields"}
                    </button>
                  </div>
                  <p class="helper">
                    Use lowercase field names and fictional values. Choose Account for sign-in.
                  </p>
                  {json === undefined ? (
                    <TestFields fields={fields} change={setFields} />
                  ) : (
                    <label>
                      Test data (JSON)
                      <textarea
                        class="code"
                        rows={6}
                        required
                        value={json}
                        onInput={(e) => setJSON(e.currentTarget.value)}
                        placeholder={'{\n  "title": "Field notes"\n}'}
                      />
                    </label>
                  )}
                </div>
                <label class="checkbox">
                  <input type="checkbox" name="makeDefault" />
                  Use by default in {show}
                  {setup.kind === "data" && setup.env.defaultFixture
                    ? " (currently " + setup.env.defaultFixture + ")"
                    : ""}
                </label>
                <Notice>
                  These values stay in the local workspace. Agents can use them by name to fill forms. Keep
                  passwords and other secrets out of test data.
                </Notice>
              </>
            ) : binding === "journey" ? (
              <>
                <label>
                  Journey definition
                  <textarea
                    class="code"
                    name="journey"
                    rows={12}
                    required
                    spellcheck={false}
                    defaultValue={JSON.stringify(
                      {
                        title: "Check menu dismissal",
                        keywords: ["menu"],
                        effect: "interact",
                        steps: [
                          { op: "click", selector: "[aria-haspopup=menu]" },
                          {
                            op: "expect",
                            id: "opened",
                            selector: "[role=menu]",
                            state: "visible",
                            title: "Menu opens",
                          },
                          { op: "press", selector: "[role=menuitem]:first-child", key: "Escape" },
                          {
                            op: "expect",
                            id: "return",
                            selector: "[aria-haspopup=menu]",
                            state: "focused",
                            title: "Focus returns",
                          },
                        ],
                      },
                      null,
                      2,
                    )}
                  />
                </label>
                <Notice>
                  Adjust the selectors for your application. Use commit for a submitting journey. Configure
                  allowed write paths separately on disk.
                </Notice>
              </>
            ) : (
              <>
                <label>
                  Browser state filename
                  <input required name="state" placeholder="reader.json" />
                </label>
                <label>
                  Signed-in selector
                  <input name="marker" placeholder="A control visible only when signed in" />
                </label>
                <Notice>
                  Register an existing Playwright storage state from the local accounts folder, or sign in
                  with <code>npm run qa -- login {show} reader --ready SELECTOR</code> instead.
                </Notice>
              </>
            )}
          </>
        )}
        {err && <Notice kind="error">{err}</Notice>}
        <div class="footer">
          <button class="btn ghost" type="button" onClick={close}>
            Cancel
          </button>
          <button class="btn primary" disabled={busy}>
            {permit
              ? "Save permissions"
              : show === "+"
                ? "Add environment"
                : binding === "fixture"
                  ? "Add test data"
                  : "Add " + binding}
          </button>
        </div>
      </form>
    </Modal>
  )
}

export function Environments({ data, open, refresh }: Shared) {
  const [setup, edit] = useState<Setup>()
  return (
    <section class="page">
      <div class="row spread wrap">
        <h1>Environments</h1>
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
                ["Host", env.host],
                ["Checks", env.checks.length],
                ["Agent tests", env.allowModels ? "Available" : "Off"],
                ["Test data", env.fixtures.join(", ") || "None"],
                ["Accounts", env.accounts.join(", ") || "Guest"],
                ["Widths", env.widths.join(", ") + " px"],
              ].map((pair) => (
                <div class="row spread" key={pair[0]}>
                  <span>{pair[0]}</span>
                  <b>{pair[1]}</b>
                </div>
              ))}
            </div>
            <div class="card-bottom">
              {!env.builtin && (
                <button class="btn" onClick={() => edit({ kind: "data", env })}>
                  Add data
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
          Private journeys, request permissions and account files live outside the project. Run{" "}
          <code>npm run qa -- doctor</code> to locate your workspace.
        </span>
      </div>
      {setup && <EnvironmentEditor setup={setup} refresh={refresh} close={() => edit(undefined)} />}
    </section>
  )
}
