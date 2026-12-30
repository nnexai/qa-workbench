// Labels that can start an irreversible or private action. The browser guard
// enforces them on the live control. The journey builder reports them early.
export const unsafeLabel =
  /\b(?:subscribe|send|delete|erase|transfer|sign out|log out|löschen|senden|supprimer)\b/i
export const paymentLabel =
  /\b(?:pay(?:ment)?(?: now)?|place (?:an? )?order|purchase|buy now|book now|confirm (?:order|booking)|bestellen|bezahlen|kaufen|zahlungspflichtig|buchen|payer|acheter|commander)\b/i
const privateLabel =
  /\b(?:password|passcode|passwort|mot de passe|card number|cvv|cvc|security code|one-time code|verification code|otp|social security|ssn|iban)\b/i

export const riskyControl = (name: string) => unsafeLabel.test(name) || paymentLabel.test(name)
export const privateField = (label: string) => privateLabel.test(label)

function cardNumber(text: string) {
  return (text.match(/\d(?:[ -]?\d){12,18}/g) ?? []).some((run) => {
    let sum = 0
    const digits = run.replace(/\D/g, "")
    for (let i = 0; i < digits.length; i++) {
      const n = Number(digits[digits.length - 1 - i]) * (i % 2 ? 2 : 1)
      sum += n > 9 ? n - 9 : n
    }
    return sum % 10 === 0
  })
}
// Saved tests and reports keep typed values in plain text. Only accept
// addresses on domains reserved for examples, and refuse obvious secrets.
export function privateValue(text: string) {
  const addresses = text.match(/[^\s@]+@[^\s@]+/g) ?? []
  if (addresses.some((s) => !/@(?:[\w-]+\.)*(?:example\.(?:com|org|net)|(?:example|test|invalid))[.,;)]?$/i.test(s)))
    return "Use a made-up address at example.com."
  if (cardNumber(text)) return "Remove the card number. Journeys keep typed values in plain text."
  if (/\b(?:sk|pk|rk|ghp|gho|xox[abp]|eyJ)[-_A-Za-z0-9]{16,}/.test(text))
    return "Remove the access token. Journeys keep typed values in plain text."
}
