import { useState } from "preact/hooks"
import type { DataSelection, Environment } from "../src/model.ts"
import { selectedNames, selectedTitle, selection, conflict } from "../src/data-selection.ts"
import { AccountEntry } from "./setup-account.tsx"
import { ConfirmRemoval, type RemovedEntry } from "./setup-remove.tsx"
import { DataEntry, type EntryProps } from "./setup-values.tsx"
import { templates, type Kind } from "./setup-template.tsx"
import { api, Icon, Modal, Notice, message, type Refresh } from "./ui.tsx"

type Step = { kind: Kind | "account" | "journey"; id?: string }
export type ChosenSetup = { fixture?: DataSelection; account?: string }

export function selectionSummary(env: Environment, { fixture, account }: ChosenSetup) {
  return [
    account ? env.accountNames?.[account] || account : "Guest",
    ...selectedNames(fixture ?? env.defaultFixture).map((name) => selectedTitle(env, name)),
  ].join(" · ")
}

export function TestSetup({
  env,
  initial,
  refresh,
  close,
  use,
  removed,
}: {
  env: Environment
  initial?: ChosenSetup
  refresh: Refresh
  close: () => void
  use: (value: ChosenSetup) => void
  removed?: (entry: RemovedEntry) => void
}) {
  const [step, edit] = useState<Step>()
  const [chosen, setChosen] = useState(selectedNames(initial?.fixture ?? env.defaultFixture))
  const [account, setAccount] = useState(initial?.account || "")
  const [notice, setNotice] = useState("")
  const [removing, setRemoving] = useState(false)
  const shared = {
    env,
    id: step?.id,
    back: () => edit(undefined),
    remove: () => setRemoving(true),
    saved: async (name: string) => {
      await refresh()
      if (step?.kind === "account") setAccount(name)
      else if (!step?.id && step?.kind !== "journey" && !chosen.includes(name)) setChosen([...chosen, name])
      setNotice(
        step?.kind === "account"
          ? "Sign-in verified and saved."
          : step?.kind === "journey"
            ? "Journey added."
            : "Saved on this computer.",
      )
      edit(undefined)
    },
  }
  if (step?.kind === "journey") return <Journey {...shared} />
  if (step)
    return (
      <>
        {step.kind === "account" ? <AccountEntry {...shared} /> : <DataEntry {...shared} kind={step.kind} />}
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
  const selections = {
    fixture: chosen.length || initial?.fixture || env.defaultFixture ? selection(chosen) : undefined,
    account: account || undefined,
  }
  return (
    <Modal title={"Test setup · " + env.name} onClose={close}>
      <div class="modal-body setup-body">
        <section>
          <h3>Add to this environment</h3>
          <div class="setup-choices">
            <button type="button" onClick={() => edit({ kind: "account" })}>
              <Icon name="lock" size={19} />
              <span>
                <b>Account</b>
                <small>Sign in on the test site</small>
              </span>
            </button>
            {(Object.keys(templates) as Kind[]).map((kind) => {
              const item = templates[kind]
              return (
                <button type="button" key={kind} onClick={() => edit({ kind })}>
                  <Icon name={item.icon} size={19} />
                  <span>
                    <b>{item.title}</b>
                    <small>{item.hint}</small>
                  </span>
                </button>
              )
            })}
          </div>
        </section>
        {notice && (
          <p class="setup-saved" role="status">
            <Icon name="ok" size={16} />
            {notice}
          </p>
        )}
        <section class="setup-saved-items">
          <h3>Use in this test</h3>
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
          {env.accounts.length ? (
            <div class="row setup-account">
              <label>
                Sign in as
                <select value={account} onChange={(e) => setAccount(e.currentTarget.value)}>
                  <option value="">Guest</option>
                  {env.accounts.map((name) => (
                    <option key={name} value={name}>
                      {env.accountNames?.[name] || name}
                    </option>
                  ))}
                </select>
              </label>
              {account && (
                <button class="link" onClick={() => edit({ kind: "account", id: account })}>
                  <Icon name="refresh" size={15} />
                  Manage sign-in
                </button>
              )}
            </div>
          ) : (
            <p class="setup-hint">Tests start as a guest until you choose a saved account.</p>
          )}
          {env.fixtures.length > 0 && (
            <div class="saved-choices">
              {env.fixtures.map((name) => {
                const kind = env.dataInfo?.[name]?.kind || "custom"
                const title = selectedTitle(env, name)
                return (
                  <div key={name} class={"saved-choice" + (chosen.includes(name) ? " selected" : "")}>
                    <label class="checkbox">
                      <input
                        type="checkbox"
                        checked={chosen.includes(name)}
                        onChange={(e) =>
                          setChosen(
                            e.currentTarget.checked ? [...chosen, name] : chosen.filter((k) => k !== name),
                          )
                        }
                      />
                      <span>
                        <b>{title}</b>
                        <small>
                          {env.dataInfo?.[name] ? templates[kind].title : "Test data"} ·{" "}
                          {env.fixtureFields[name]?.length}{" "}
                          {env.fixtureFields[name]?.length === 1 ? "field" : "fields"}
                          {env.defaultFixture === name ? " · Default" : ""}
                        </small>
                      </span>
                    </label>
                    <button
                      type="button"
                      class="icon"
                      aria-label={"Edit " + title}
                      onClick={() => edit({ kind, id: name })}
                    >
                      <Icon name="edit" size={16} />
                    </button>
                  </div>
                )
              })}
            </div>
          )}
          {chosen.length > 12 && <Notice kind="error">Choose up to 12 entries for this test.</Notice>}
        </section>
        <details class="setup-advanced">
          <summary>Advanced tools</summary>
          <button class="link" onClick={() => edit({ kind: "journey" })}>
            Import a journey from JSON
          </button>
        </details>
        <div class="footer">
          <button class="btn ghost" onClick={close}>
            Close
          </button>
          <button
            class="btn primary"
            disabled={!!clash || chosen.length > 12}
            onClick={() => use(selections)}
          >
            {initial ? "Use in test" : "New test with setup"}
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
