import { useEffect, useRef, useState } from "preact/hooks"
import type { EntryProps } from "./setup-values.tsx"
import { api, Icon, message, Modal, Notice } from "./ui.tsx"

export function AccountEntry({ env, id, back, saved, remove }: EntryProps) {
  const canSave = env.canSaveLogin && window.isSecureContext
  const stored = !!id && env.loginAccounts?.includes(id)
  const [fresh, setFresh] = useState(!id && !!canSave)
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
  async function submit(form: HTMLFormElement) {
    if (busy) return
    setBusy(true)
    setErr("")
    try {
      if (fresh) {
        const data = new FormData(form)
        form.querySelector<HTMLInputElement>('input[type="password"]')!.value = ""
        const result = await api<{ name: string }>("sign-in/credentials", {
          target: env.name,
          title,
          name: id,
          replace: !!id,
          username: data.get("username"),
          password: data.get("password"),
        })
        if (mounted.current) await saved(result.name)
      } else if (!session) {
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
  if (id && env.automaticAccounts?.includes(id) && !fresh)
    return (
      <Modal title="Manage sign-in" onClose={back}>
        <div class="modal-body setup-editor">
          <h3>{title}</h3>
          <p>
            {stored
              ? "Workbench uses the runner’s credential store to sign in for each new test browser. After replacing the login, review saved tests that use this account."
              : "A local script signs in when a test uses this account. Workbench checks the signed-in page before collecting evidence. Forgetting the account leaves the script on this computer."}
          </p>
          {stored && canSave && (
            <button type="button" class="btn" onClick={() => setFresh(true)}>
              Replace credentials
            </button>
          )}
          <div class="footer">
            <button type="button" class="link danger" onClick={remove}>
              Forget sign-in
            </button>
            <button type="button" class="btn" onClick={back}>
              Close
            </button>
          </div>
        </div>
      </Modal>
    )
  return (
    <Modal
      title={id ? (fresh ? "Replace credentials" : "Manage sign-in") : "Add account"}
      onClose={() => {
        if (!busy || (!fresh && !session)) back()
      }}
    >
      <form
        class="modal-body setup-editor"
        onSubmit={(e) => {
          e.preventDefault()
          void submit(e.currentTarget)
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
                disabled={busy}
                value={title}
                placeholder="For example, Returning customer"
                onInput={(e) => setTitle(e.currentTarget.value)}
              />
            </label>
            {!id && canSave && (
              <label>
                Sign-in method
                <select
                  value={fresh ? "fresh" : "manual"}
                  disabled={busy}
                  onChange={(e) => {
                    setFresh(e.currentTarget.value === "fresh")
                    setErr("")
                  }}
                >
                  <option value="fresh">Sign in before each test</option>
                  <option value="manual">Save a browser session</option>
                </select>
              </label>
            )}
            {fresh ? (
              <>
                <label>
                  Username or email
                  <input
                    name="username"
                    required
                    maxLength={320}
                    autoComplete="off"
                    disabled={busy}
                    autoCapitalize="none"
                    spellcheck={false}
                  />
                </label>
                <label>
                  Password
                  <input
                    name="password"
                    type="password"
                    required
                    maxLength={4096}
                    autoComplete="new-password"
                    disabled={busy}
                  />
                </label>
                <p class="setup-hint">
                  Use a test account. The installed helper signs in and checks that the session works. The
                  computer running Workbench keeps the login in its credential store. Only the account name
                  appears in test setup.
                </p>
              </>
            ) : (
              <div class="setup-steps">
                <div>
                  <Icon name="screen" />
                  <p>
                    <strong>Sign in on the test site</strong>Chrome will open on the computer running
                    Workbench. Use a test account there, then come back here.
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
            )}
          </>
        )}
        {id && !session && !fresh && (
          <button class="link remove-group" type="button" onClick={remove} disabled={busy}>
            <Icon name="trash" size={16} />
            Forget sign-in
          </button>
        )}
        {err && <Notice kind="error">{err}</Notice>}
        <div class="footer">
          <button class="btn ghost" type="button" onClick={back} disabled={busy && (!!session || fresh)}>
            Cancel
          </button>
          <button class="btn primary" disabled={busy || !title.trim()}>
            {session || fresh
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
