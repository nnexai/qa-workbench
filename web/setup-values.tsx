import { useState } from "preact/hooks"
import type { DataDetails, Environment } from "../src/model.ts"
import { selectedTitle, setupKey } from "../src/data-selection.ts"
import { blankField, collectFields, readFields, TestFields } from "./test-fields.tsx"
import { api, Icon, message, Modal, Notice, type IconName } from "./ui.tsx"

export type Kind = DataDetails["kind"]
type Field = [id: string, label: string, placeholder?: string, type?: string]
type Template = { title: string; hint: string; example: string; icon: IconName; fields: Field[] }
export const templates: Record<Kind, Template> = {
  person: {
    title: "Test person",
    hint: "Details to fill in forms",
    example: "Adult passenger",
    icon: "user",
    fields: [
      ["first-name", "First name", "Sam"],
      ["last-name", "Last name", "River"],
      ["email", "Email", "sam@example.invalid", "email"],
      ["birth-date", "Date of birth", "", "date"],
      ["phone", "Phone", "Test number", "tel"],
      ["customer-id", "Customer ID", "Optional"],
    ],
  },
  vehicle: {
    title: "Vehicle",
    hint: "A car or bike to book",
    example: "Station car",
    icon: "car",
    fields: [
      ["vehicle-name", "Vehicle name or model", "Compact electric car"],
      ["vehicle-id", "Vehicle ID", "Car 07"],
      ["license-plate", "Licence plate", "TEST 07"],
      ["pickup-location", "Pick-up location", "Central station"],
      ["pickup-time", "Pick-up time", "", "datetime-local"],
      ["return-time", "Return time", "", "datetime-local"],
    ],
  },
  item: {
    title: "Bookable item",
    hint: "A room, product or slot",
    example: "Meeting room",
    icon: "package",
    fields: [
      ["item-name", "Item name", "Small meeting room"],
      ["item-id", "Reference", "Room 3"],
      ["location", "Location", "Main office"],
      ["quantity", "Quantity", "1", "number"],
      ["start-time", "Start", "", "datetime-local"],
      ["end-time", "End", "", "datetime-local"],
    ],
  },
  payment: {
    title: "Test payment",
    hint: "A sandbox method or card",
    example: "Test checkout",
    icon: "card",
    fields: [
      ["payment-method", "Method shown on the site", "Test invoice"],
      ["payment-reference", "Sandbox reference", "Optional test ID"],
    ],
  },
  custom: {
    title: "Other data",
    hint: "Your own fields",
    example: "Discount codes",
    icon: "list",
    fields: [],
  },
}

const examples: Partial<Record<Kind, Record<string, string>>> = {
  person: {
    "first-name": "Sam",
    "last-name": "River",
    email: "sam@example.invalid",
    "birth-date": "1994-06-15",
  },
  vehicle: {
    "vehicle-name": "Test car 07",
    "vehicle-id": "CAR-07",
    "license-plate": "TEST 07",
    "pickup-location": "Central station",
  },
  item: { "item-name": "Meeting room", "item-id": "ROOM-03", location: "Main office", quantity: "1" },
}

export type EntryProps = {
  env: Environment
  id?: string
  back: () => void
  saved: (id: string) => Promise<void>
}

export function DataEntry({ env, kind, id, back, saved }: EntryProps & { kind: Kind }) {
  const template = templates[kind]
  const [title, setTitle] = useState(id ? selectedTitle(env, id) : "")
  const [card, setCard] = useState(!!id && env.dataInfo?.[id]?.preset === "test-visa")
  const [values, setValues] = useState<Record<string, string>>({})
  const [extra, setExtra] = useState(kind === "custom" && !id ? [blankField()] : [])
  const [raw, setRaw] = useState<string>()
  const [discard, setDiscard] = useState<string[]>([])
  const [err, setErr] = useState("")
  const [busy, setBusy] = useState(false)
  const [makeDefault, setDefault] = useState(!!id && id === env.defaultFixture)
  const existing = (id ? (env.fixtureFields[id] ?? []) : []).filter(
    (k) => !(kind === "payment" && k.startsWith("card-")),
  )
  const inputs: Field[] = [...template.fields]
  for (const key of existing)
    if (!inputs.some((f) => f[0] === key)) inputs.push([key, key.replaceAll("-", " ")])
  const sample = examples[kind]
  const base = card ? "Test Visa" : template.title
  const taken = new Set(env.fixtures.flatMap((name) => [name, selectedTitle(env, name).toLowerCase()]))
  function available(label: string) {
    let name = label
    for (let n = 2; taken.has(name.toLowerCase()) || taken.has(setupKey(name, kind)); n++)
      name = label + " " + n
    return name
  }
  const suggested = id ? selectedTitle(env, id) : available(base)
  function toggle() {
    try {
      if (raw === undefined)
        setRaw(extra.some((e) => e.name || e.value) ? JSON.stringify(collectFields(extra), null, 2) : "")
      else {
        setExtra(raw.trim() ? readFields(raw) : [blankField()])
        setRaw(undefined)
      }
      setErr("")
    } catch (e) {
      setErr(message(e))
    }
  }
  async function submit() {
    if (busy) return
    setErr("")
    setBusy(true)
    try {
      const changed = Object.fromEntries(
        Object.entries(values).filter(([k, v]) => v.trim() && !discard.includes(k)),
      )
      const retained = existing.filter((k) => !Object.hasOwn(changed, k) && !discard.includes(k))
      const add = raw === undefined ? extra.filter((f) => f.name.trim() || f.value) : readFields(raw)
      const additional = add.map(({ name, value }) => {
        if (!name.trim() || !value.trim())
          throw new Error("Complete the field name and value or remove the empty field.")
        const key = setupKey(name, "")
        if (!/^[a-z]/.test(key)) throw new Error("Give each field a name that begins with a letter.")
        if (inputs.some((f) => f[0] === key))
          throw new Error("That field is already on the form. Use the existing field.")
        return { name: key, value }
      })
      const data = card ? {} : { ...changed, ...(additional.length ? collectFields(additional) : {}) }
      const item = await api<{ name: string }>("test-data", {
        target: env.name,
        name: id,
        replace: !!id,
        info: { kind, title: title.trim() || suggested, preset: card ? "test-visa" : undefined },
        values: data,
        keep: card ? [] : retained,
        makeDefault,
      })
      await saved(item.name)
    } catch (e) {
      setErr(message(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal title={(id ? "Edit " : "Add ") + template.title.toLowerCase()} onClose={back}>
      <form
        class="modal-body setup-editor"
        autoComplete="off"
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <div class="setup-intro">
          <span>{env.name}</span>
          {!!sample && !id && (
            <button
              type="button"
              class="link"
              onClick={() => {
                setValues({
                  ...sample,
                  ...Object.fromEntries(Object.entries(values).filter(([, v]) => v.trim())),
                })
                if (!title.trim()) setTitle(available(template.example))
              }}
            >
              Use sample details
            </button>
          )}
        </div>
        <label>
          Name in Workbench
          <input
            value={title}
            onInput={(e) => setTitle(e.currentTarget.value)}
            maxLength={80}
            placeholder={suggested}
          />
        </label>
        {kind === "payment" ? (
          <>
            <label>
              Payment option
              <select
                value={card ? "card" : "method"}
                onChange={(e) => setCard(e.currentTarget.value === "card")}
              >
                <option value="method">Existing sandbox method</option>
                <option value="card">Test Visa ending in 4242</option>
              </select>
            </label>
            <Notice>
              {card
                ? "Use only in a compatible test checkout. Workbench supplies the simulation number, expiry and test code. "
                : "Use the name of a method available in your test checkout. Keep real payment details out of this form. "}
              Submitting a payment still needs approval for that run.
            </Notice>
          </>
        ) : (
          <p class="setup-hint">
            {id
              ? "Leave a saved field blank to keep its value. Use the remove button to clear it."
              : kind === "person"
                ? "Use fictional details. Add only the fields this test needs. Sign-in is separate."
                : "Fill in only the details the test needs. Use data available on the test site."}
          </p>
        )}
        {!card && inputs.length > 0 && (
          <div class="setup-fields">
            {inputs.map(([key, label, placeholder, type]) => {
              const kept = existing.includes(key),
                removed = discard.includes(key)
              return (
                <div key={key} class="setup-field">
                  <label>
                    {label}
                    <input
                      type={type || "text"}
                      value={values[key] || ""}
                      disabled={removed}
                      placeholder={
                        removed ? "Will be removed" : kept ? "Saved · leave blank to keep" : placeholder
                      }
                      maxLength={4096}
                      onInput={(e) => setValues({ ...values, [key]: e.currentTarget.value })}
                    />
                    {kept && (
                      <small>
                        {removed ? "Will be removed" : values[key] ? "Will be replaced" : "Saved"}
                      </small>
                    )}
                  </label>
                  {kept && (
                    <button
                      type="button"
                      class="icon"
                      aria-label={(removed ? "Keep " : "Remove ") + label}
                      onClick={() =>
                        setDiscard(removed ? discard.filter((k) => k !== key) : [...discard, key])
                      }
                    >
                      <Icon name={removed ? "refresh" : "trash"} size={16} />
                    </button>
                  )}
                </div>
              )
            })}
          </div>
        )}
        {kind !== "payment" && (
          <>
            {kind === "custom" && (
              <div class="row spread">
                <strong>Fields</strong>
                <button class="link" type="button" onClick={toggle}>
                  {raw === undefined ? "Paste JSON" : "Edit fields"}
                </button>
              </div>
            )}
            {raw === undefined ? (
              <TestFields fields={extra} change={setExtra} />
            ) : (
              <label>
                Test data (JSON)
                <textarea
                  required
                  class="code"
                  rows={6}
                  value={raw}
                  onInput={(e) => setRaw(e.currentTarget.value)}
                />
              </label>
            )}
            <label class="checkbox">
              <input
                type="checkbox"
                checked={makeDefault}
                onChange={(e) => setDefault(e.currentTarget.checked)}
              />
              Use by default in {env.name}
              {makeDefault && env.defaultFixture && env.defaultFixture !== id
                ? " (replaces " + selectedTitle(env, env.defaultFixture) + ")"
                : ""}
            </label>
          </>
        )}
        {err && <Notice kind="error">{err}</Notice>}
        <div class="footer">
          <button type="button" class="btn ghost" onClick={back}>
            Cancel
          </button>
          <button disabled={busy} class="btn primary">
            {busy ? "Saving…" : id ? "Save changes" : "Save " + template.title.toLowerCase()}
          </button>
        </div>
      </form>
    </Modal>
  )
}
