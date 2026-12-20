import { useEffect, useRef, useState } from "preact/hooks"
import type { EntryProps } from "./setup-values.tsx"
import { api, Icon, message, Modal, Notice } from "./ui.tsx"

export function AccountEntry({ env, id, back, saved, remove }: EntryProps) {
  const [title, setTitle] = useState(id ? env.accountNames?.[id] || id : "")
  const [proof, setProof] = useState("")
  const [session, setSession] = useState("")
  const [err, setErr] = useState("")
  const [busy, setBusy] = useState(false)
  const mounted = useRef(true)
  const current = useRef("")
  const cancel = (id: string) => api("sign-in/cancel", { id }).catch(() => {})
  useEffect(
    () => () => {
      mounted.current = false
      if (current.current) void cancel(current.current)
    },
    [],
  )
  async function submit() {
    if (busy) return
    setBusy(true)
    setErr("")
    try {
      if (!session) {
        const { id: token } = await api<{ id: string }>("sign-in/open", {
          target: env.name,
          title,
          refresh: id,
        })
        if (!mounted.current) {
          await cancel(token)
          return
        }
        current.current = token
        setSession(token)
      } else {
        const result = await api<{ name: string }>("sign-in/save", {
          id: session,
          text: proof.trim() || undefined,
        })
        current.current = ""
        if (mounted.current) await saved(result.name)
      }
    } catch (e) {
      setErr(message(e))
    } finally {
      setBusy(false)
    }
  }
  if (id && env.automaticAccounts?.includes(id))
    return (
      <Modal title="Manage sign-in" onClose={back}>
        <div class="modal-body setup-editor">
          <h3>{title}</h3>
          <p>
            A local script signs in when a test uses this account. Workbench checks the signed-in page before
            collecting evidence. Forgetting the account leaves the script on this computer.
          </p>
          <div class="footer">
            <button type="button" class="link danger" onClick={remove}>Forget sign-in</button>
            <button type="button" class="btn" onClick={back}>Close</button>
          </div>
        </div>
      </Modal>
    )
  return (
    <Modal title={id ? "Manage sign-in" : "Add account"} onClose={back}>
      <form
        class="modal-body setup-editor"
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <div class="setup-intro">
          <span>{env.name}</span>
          <span>{env.host}</span>
        </div>
        {session ? (
          <>
            <h3>Sign in as {title} in the new window</h3>
            <p>
              Finish signing in on the test site, then return here. Leave the window open until the session is
              saved. It closes automatically after five minutes.
            </p>
            <label>
              Text visible only after sign-in (optional)
              <input
                value={proof}
                placeholder="For example, My bookings"
                maxLength={160}
                autoComplete="off"
                onInput={(e) => setProof(e.currentTarget.value)}
              />
            </label>
            <p class="setup-hint">
              Workbench looks for a sign-out link. If the starting page has none, enter a short label that
              guests cannot see.
            </p>
            <button
              type="button"
              class="link"
              disabled={busy}
              onClick={async () => {
                setBusy(true)
                await cancel(session)
                current.current = ""
                setSession("")
                setErr("")
                setBusy(false)
              }}
            >
              <Icon name="refresh" size={15} />
              Start over
            </button>
          </>
        ) : (
          <>
            <label>
              Account name
              <input
                autoComplete="off"
                required
                maxLength={80}
                value={title}
                placeholder="For example, Returning customer"
                onInput={(e) => setTitle(e.currentTarget.value)}
              />
            </label>
            <div class="setup-steps">
              <div>
                <Icon name="screen" />
                <p>
                  <strong>Sign in on the test site</strong>Chrome will open on the computer running Workbench.
                  Use a test account there, then come back here.
                </p>
              </div>
              <div>
                <Icon name="lock" />
                <p>
                  <strong>Save the session locally</strong>Workbench reopens the site to check the session.
                  Your password stays with the site. Screenshots are off for signed-in tests.
                </p>
              </div>
            </div>
          </>
        )}
        {id && !session && (
          <button class="link remove-group" type="button" onClick={remove} disabled={busy}>
            <Icon name="trash" size={16} />
            Forget sign-in
          </button>
        )}
        {err && <Notice kind="error">{err}</Notice>}
        <div class="footer">
          <button class="btn ghost" type="button" onClick={back} disabled={busy && !!session}>
            Cancel
          </button>
          <button class="btn primary" disabled={busy || !title.trim()}>
            {session
              ? busy
                ? "Verifying…"
                : "Verify and save"
              : busy
                ? "Opening…"
                : id
                  ? "Refresh sign-in"
                  : "Open sign-in window"}
          </button>
        </div>
      </form>
    </Modal>
  )
}
