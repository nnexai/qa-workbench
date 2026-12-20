import { useState } from "preact/hooks"
import type { DataSelection, Environment } from "../src/model.ts"
import { availableNames, selectedNames, selectedTitle, selection, conflict } from "../src/data-selection.ts"
import { AccountEntry } from "./setup-account.tsx"
import { ConfirmRemoval, type RemovedEntry } from "./setup-remove.tsx"
import { DataEntry, StartingLink, type EntryProps } from "./setup-values.tsx"
import { NewSource, SourceList } from "./setup-sources.tsx"
import { api, Icon, Modal, Notice, message, type Refresh } from "./ui.tsx"

type Step = { kind: "data" | "link" | "account" | "journey" | "source"; id?: string }
export type ChosenSetup = { fixture?: DataSelection; account?: string; environmentData?: boolean }

export function selectionSummary(
  env: Environment,
  { fixture, account, environmentData }: ChosenSetup,
  dataOnly = false,
) {
  const selected = selectedNames(fixture)
  const n = availableNames(env).filter((k) => !selected.includes(k)).length
  return [
    env.localOnly ? "" : account ? env.accountNames?.[account] || account : "Guest",
    ...(dataOnly ? [] : (env.sources?.filter((s) => s.name !== "entry").map((s) => s.title) ?? [])),
    ...selected.map((name) => selectedTitle(env, name)),
    n > 0 ? (environmentData === false ? "Optional data off" : n + " available if needed") : "",
  ]
    .filter(Boolean)
    .join(" · ")
}

export function TestSetup({
  env,
  dataOnly,
  initial,
  refresh,
  close,
  use,
  removed,
}: {
  env: Environment
  dataOnly?: boolean
  initial?: ChosenSetup
  refresh: Refresh
  close: () => void
  use: (value: ChosenSetup) => void
  removed?: (entry: RemovedEntry) => void
}) {
  const [step, edit] = useState<Step>()
  const [chosen, setChosen] = useState(selectedNames(initial?.fixture))
  const [allow, setAllow] = useState(initial?.environmentData !== false)
  const [account, setAccount] = useState(initial?.account || "")
  const [notice, setNotice] = useState("")
  const [removing, setRemoving] = useState(false)
  const starts = env.startLinks ?? {}
  const start = chosen.find((id) => starts[id]) ?? ""
  const selectStart = (id: string) =>
    setChosen([...chosen.filter((name) => !starts[name]), ...(id ? [id] : [])])
  const entries = env.fixtures.filter((name) => !starts[name])
  const shared = {
    env,
    id: step?.id,
    back: () => edit(undefined),
    remove: () => setRemoving(true),
    saved: async (name: string) => {
      await refresh()
      if (step?.kind === "account") setAccount(name)
      if (step?.kind === "link") selectStart(name)
      setNotice(
        step?.kind === "account"
          ? "Sign-in verified and saved."
          : step?.kind === "link"
            ? "Starting link saved."
            : step?.kind === "source"
              ? "Evidence source added."
              : step?.kind === "journey"
                ? "Journey added."
                : "Data saved for " + env.name + ".",
      )
      edit(undefined)
    },
  }
  if (step?.kind === "journey") return <Journey {...shared} />
  if (step?.kind === "source") return <NewSource {...shared} />
  if (step)
    return (
      <>
        {step.kind === "account" ? (
          <AccountEntry {...shared} />
        ) : step.kind === "link" ? (
          <StartingLink {...shared} />
        ) : (
          <DataEntry {...shared} />
        )}
        {removing && step.id && (
          <ConfirmRemoval
            entry={{ target: env.name, name: step.id, kind: step.kind === "account" ? "account" : "data" }}
            back={() => setRemoving(false)}
            done={async (entry) => {
              await refresh()
              if (entry.kind === "account") setAccount("")
              else setChosen(chosen.filter((name) => name !== entry.name))
              removed?.(entry)
              setNotice(
                entry.kind === "account" ? "Sign-in forgotten on this computer." : "Saved data removed.",
              )
              setRemoving(false)
              edit(undefined)
            }}
          />
        )}
      </>
    )
  const clash = conflict(chosen, env.fixtureFields)
  const optional = availableNames(env)
  const selections: ChosenSetup = {
    fixture: chosen.length ? selection(chosen) : undefined,
    environmentData: allow ? undefined : false,
    account: account || undefined,
  }
  return (
    <Modal title={"Test setup · " + env.name} onClose={close}>
      <div class="modal-body setup-body">
        <section>
          <div class="row spread wrap setup-section">
            <h3>Environment data</h3>
            <button type="button" class="btn small" onClick={() => edit({ kind: "data" })}>
              <Icon name="plus" size={15} /> Add data
            </button>
          </div>
          <p class="setup-hint">
            Save values or notes for this environment. Tests use them only when relevant.
          </p>
          {notice && (
            <p class="setup-saved" role="status">
              <Icon name="ok" size={16} />
              {notice}
            </p>
          )}
          {entries.length > 0 && (
            <div class="saved-choices">
              {entries.map((name) => {
                const title = selectedTitle(env, name)
                const info = env.dataInfo?.[name]
                const included = chosen.includes(name)
                const choose = !optional.includes(name) || included
                const fields = env.fixtureFields[name]?.length ?? 0
                const body = (
                  <span class="entry-text">
                    <b>{title}</b>
                    {info?.note && <span class="entry-hint">{info.note}</span>}
                    <small>
                      {fields > 1 ? fields + " values · " : ""}
                      {!optional.includes(name)
                        ? included
                          ? "Included for this test"
                          : "Select to include for this test"
                        : included
                          ? "Selected for this test"
                          : allow
                            ? "Available when useful"
                            : "Off for this test"}
                    </small>
                  </span>
                )
                return (
                  <div key={name} class={"saved-choice" + (included ? " selected" : "")}>
                    {choose ? (
                      <label class="checkbox">
                        <input
                          type="checkbox"
                          checked={included}
                          onChange={(e) =>
                            setChosen(
                              e.currentTarget.checked ? [...chosen, name] : chosen.filter((k) => k !== name),
                            )
                          }
                        />
                        {body}
                      </label>
                    ) : (
                      <div class="entry-label">
                        <Icon name={fields ? "list" : "file"} size={16} />
                        {body}
                      </div>
                    )}
                    <button
                      type="button"
                      class="icon"
                      aria-label={"Edit " + title}
                      onClick={() => edit({ kind: "data", id: name })}
                    >
                      <Icon name="edit" size={16} />
                    </button>
                  </div>
                )
              })}
            </div>
          )}
          {optional.length > 0 && (
            <label class="checkbox setup-allow">
              <input type="checkbox" checked={allow} onChange={(e) => setAllow(e.currentTarget.checked)} />
              Allow optional data for this test
            </label>
          )}
          {clash && (
            <Notice>
              “{selectedTitle(env, clash.first)}” and “{selectedTitle(env, clash.second)}” both supply{" "}
              {clash.field.replaceAll("-", " ")}. Choose one.
              <span class="row wrap setup-conflict">
                {[clash.second, clash.first].map((id) => (
                  <button
                    type="button"
                    class="btn"
                    key={id}
                    onClick={() =>
                      setChosen(
                        chosen.filter(
                          (name) => name === id || (name !== clash.first && name !== clash.second),
                        ),
                      )
                    }
                  >
                    Use {selectedTitle(env, id)}
                  </button>
                ))}
              </span>
            </Notice>
          )}
          {chosen.length > 12 && <Notice kind="error">Choose up to 12 entries for this test.</Notice>}
        </section>
        {!env.localOnly && !dataOnly && (
          <section class="setup-saved-items">
            <div class="row spread wrap setup-section">
              <h3>Starting page</h3>
              <button type="button" class="btn small" onClick={() => edit({ kind: "link" })}>
                <Icon name="plus" size={15} /> Add link
              </button>
            </div>
            {Object.keys(starts).length ? (
              <>
                <div class="row setup-account">
                  <label>
                    Open first
                    <select value={start} onChange={(e) => selectStart(e.currentTarget.value)}>
                      <option value="">Environment address</option>
                      {Object.keys(starts).map((id) => (
                        <option key={id} value={id}>
                          {selectedTitle(env, id)}
                        </option>
                      ))}
                    </select>
                  </label>
                  {start && (
                    <button type="button" class="link" onClick={() => edit({ kind: "link", id: start })}>
                      <Icon name="edit" size={15} /> Edit link
                    </button>
                  )}
                </div>
                {start && (
                  <p class="setup-hint">
                    {starts[start]?.useBefore && "Use before " + starts[start]!.useBefore + " · "}
                    {env.dataInfo?.[start]?.note || "Only tests that select this link will open it."}
                  </p>
                )}
              </>
            ) : (
              <p class="setup-hint">Start partway through a task with a link from another app.</p>
            )}
          </section>
        )}
        {!env.localOnly && !dataOnly && (
          <section class="setup-saved-items">
            <div class="row spread wrap setup-section">
              <h3>Sign-in</h3>
              <button type="button" class="btn small" onClick={() => edit({ kind: "account" })}>
                <Icon name="plus" size={15} /> Add account
              </button>
            </div>
            {env.accounts.length ? (
              <div class="row setup-account">
                <label>
                  Sign in as
                  <select value={account} onChange={(e) => setAccount(e.currentTarget.value)}>
                    <option value="">Guest</option>
                    {env.accounts.map((name) => (
                      <option key={name} value={name}>
                        {env.accountNames?.[name] || name}
                        {env.automaticAccounts?.includes(name) ? " · automatic" : ""}
                      </option>
                    ))}
                  </select>
                </label>
                {account && (
                  <button class="link" onClick={() => edit({ kind: "account", id: account })}>
                    <Icon name="refresh" size={15} /> Manage sign-in
                  </button>
                )}
              </div>
            ) : (
              <p class="setup-hint">
                Tests start as a guest. Sign in on the site to reuse a session without entering passwords
                here.
              </p>
            )}
          </section>
        )}
        {!dataOnly && <SourceList env={env} add={() => edit({ kind: "source" })} refresh={refresh} />}
        {!env.localOnly && !dataOnly && (
          <details class="setup-advanced">
            <summary>Advanced tools</summary>
            <button class="link" onClick={() => edit({ kind: "journey" })}>
              Import a journey from JSON
            </button>
          </details>
        )}
        <div class="footer">
          <button class="btn ghost" onClick={close}>
            {initial ? "Cancel" : "Close"}
          </button>
          <button
            class="btn primary"
            disabled={!!clash || chosen.length > 12}
            onClick={() => use(selections)}
          >
            {initial ? "Done" : "New test"}
            <Icon name="arrow" size={15} />
          </button>
        </div>
      </div>
    </Modal>
  )
}

function Journey({ env, back, saved }: EntryProps) {
  const [err, setErr] = useState("")
  const [busy, setBusy] = useState(false)
  return (
    <Modal title="Import journey" onClose={back}>
      <form
        class="modal-body setup-editor"
        onSubmit={async (e) => {
          e.preventDefault()
          const fields = new FormData(e.currentTarget)
          setBusy(true)
          try {
            const { name } = await api<{ name: string }>("journeys", {
              target: env.name,
              name: fields.get("name"),
              journey: JSON.parse(String(fields.get("journey"))),
            })
            await saved(name)
          } catch (e) {
            setErr(message(e))
          } finally {
            setBusy(false)
          }
        }}
      >
        <label>
          Journey ID
          <input required name="name" placeholder="menu" />
        </label>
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
        <p class="setup-hint">
          Adjust the steps for your site. The environment’s write permissions still apply.
        </p>
        {err && <Notice kind="error">{err}</Notice>}
        <div class="footer">
          <button type="button" class="btn ghost" onClick={back}>
            Cancel
          </button>
          <button disabled={busy} class="btn primary">
            Add journey
          </button>
        </div>
      </form>
    </Modal>
  )
}
