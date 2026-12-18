import { actions, always, extract } from "@antithesishq/bombadil"
import { getFingerprint } from "@antithesishq/bombadil/browser"

// This specification is intentionally confined to the bundled offline editor.
const draft = extract((state) => {
  const button = state.document.querySelector("#toggle")
  const field = state.document.querySelector<HTMLInputElement>("#title")
  const save = state.document.querySelector<HTMLButtonElement>("#save")
  if (!button || !field || !save) return null
  const box = button.getBoundingClientRect()
  return {
    blank: field.value === "",
    disabled: save.disabled,
    target: {
      point: { x: box.x + box.width / 2, y: box.y + box.height / 2 },
      fingerprint: getFingerprint(button),
    },
  }
})
export const toggle = actions(() => (draft.current ? [{ Click: draft.current.target }] : ["Wait"]))
export const empty_requires_disabled = always(() => !draft.current?.blank || draft.current.disabled)
