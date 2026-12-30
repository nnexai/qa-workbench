"use strict"
// The app hands this document one end of a private message channel, addressed
// to this exact origin. Without it the page can show a space but do nothing.
const at = (id) => document.getElementById(id)
const say = (text) => { at("status").textContent = text }
let app

addEventListener("message", (event) => {
  // A message from the app has no source window.
  if (event.source || event.ports.length !== 1 || !["guest", "member"].includes(event.data)) return
  app = event.ports[0]
  app.onmessage = ({ data }) => void reserve(data)
  const member = event.data === "member"
  at("sign-in").hidden = member
  at("reserve").hidden = !member
  say(member ? "Ready to reserve" : "Free to hold with a sample account")
})

at("sign-in").addEventListener("click", () => {
  at("sign-in").disabled = true
  app.postMessage(JSON.stringify({ type: "sign-in" }))
})
at("reserve").addEventListener("click", () => {
  at("reserve").disabled = true
  say("Reserving")
  app.postMessage(JSON.stringify({ type: "reserve" }))
})

// The access token lives in this call only. It is never stored or displayed.
async function reserve(token) {
  try {
    const response = await fetch("/reserve", {
      method: "POST", credentials: "omit", cache: "no-store", redirect: "error",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify({ item: "window-desk" }),
    })
    if (response.status === 409 && (await response.json()).error === "desk_taken") {
      say("Someone else reserved this desk.")
      return
    }
    if (!response.ok) throw new Error()
    const { reservation } = await response.json()
    app.postMessage(JSON.stringify({ type: "reserved", reservation }))
    say("Checking with the app")
  } catch {
    at("reserve").disabled = false
    say("The desk could not be reserved. Try again.")
  }
}
