import type { DataDetails } from "../src/model.ts"
import { Icon, type IconName } from "./ui.tsx"

export type Kind = DataDetails["kind"]
export type Field = [id: string, label: string, placeholder?: string, type?: string]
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

export function withExample(kind: Kind, values: Record<string, string>) {
  return { ...examples[kind], ...Object.fromEntries(Object.entries(values).filter(([, v]) => v.trim())) }
}
export function TemplateFields({
  inputs,
  values,
  setValues,
  existing = [],
  discard = [],
  setDiscard,
}: {
  inputs: Field[]
  values: Record<string, string>
  setValues: (values: Record<string, string>) => void
  existing?: string[]
  discard?: string[]
  setDiscard?: (discard: string[]) => void
}) {
  return (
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
                placeholder={removed ? "Will be removed" : kept ? "Saved · leave blank to keep" : placeholder}
                autoComplete="off"
                maxLength={4096}
                onInput={(e) => setValues({ ...values, [key]: e.currentTarget.value })}
              />
              {kept && (
                <small>{removed ? "Will be removed" : values[key] ? "Will be replaced" : "Saved"}</small>
              )}
            </label>
            {kept && (
              <button
                type="button"
                class="icon"
                aria-label={(removed ? "Keep " : "Remove ") + label}
                onClick={() => setDiscard?.(removed ? discard.filter((k) => k !== key) : [...discard, key])}
              >
                <Icon name={removed ? "refresh" : "trash"} size={16} />
              </button>
            )}
          </div>
        )
      })}
    </div>
  )
}
