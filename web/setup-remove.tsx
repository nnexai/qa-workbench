import { useEffect, useState } from "preact/hooks"
import type { removeEntry } from "../src/setup.ts"
import { api, message, Modal, Notice } from "./ui.tsx"

export type RemovedEntry = { kind: "account" | "data"; target: string; name: string }
type Info = ReturnType<typeof removeEntry>

export function ConfirmRemoval({
  entry,
  back,
  done,
}: {
  entry: RemovedEntry
  back: () => void
  done: (entry: RemovedEntry) => Promise<void>
}) {
  const [info, show] = useState<Info>()
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const account = entry.kind === "account"
  const endpoint = "test-setup/remove"
  useEffect(() => {
    const controller = new AbortController()
    void api<Info>(endpoint, entry, controller.signal).then(show, (e) => {
      if (!controller.signal.aborted) setError(message(e))
    })
    return () => controller.abort()
  }, [])
  async function confirm() {
    if (!info || info.removed || !info.revision || busy) return
    setBusy(true)
    try {
      const result = await api<Info>(endpoint, { ...entry, revision: info.revision })
      if (!result.removed) throw new Error("Open Test setup again to review this change.")
      await done(entry)
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      title={account ? "Forget this sign-in?" : "Remove saved data?"}
      onClose={() => {
        if (!busy) back()
      }}
    >
      <div class="modal-body">
        {info ? (
          <>
            <p>
              Remove <strong>{info.title}</strong> from <strong>{entry.target}</strong> on this computer?
              Previous results stay in your history.
            </p>
            {account && (
              <p>
                {info.removeCredential
                  ? "Workbench will delete the stored username and password. The sign-in helper stays on this computer."
                  : info.removeFile
                    ? "Workbench will delete its saved browser session."
                    : "Shared files and local scripts will stay on this computer."}{" "}
                Your account on the site stays active.
              </p>
            )}
            {!!(info.uses || info.journeys) && (
              <Notice>
                {[
                  info.uses ? info.uses + " saved test" + (info.uses === 1 ? "" : "s") : "",
                  info.journeys
                    ? info.journeys + " saved " + (info.journeys === 1 ? "journey" : "journeys")
                    : "",
                ]
                  .filter(Boolean)
                  .join(" and ")}{" "}
                may need an updated setup before running again.
              </Notice>
            )}
          </>
        ) : (
          !error && <p>Checking saved tests…</p>
        )}
        {error && <Notice kind="error">{error}</Notice>}
        <div class="footer">
          <button class="btn" type="button" disabled={busy} onClick={back}>
            Cancel
          </button>
          <button class="btn danger" type="button" onClick={confirm} disabled={!info || !!error || busy}>
            {busy ? "Removing…" : account ? "Forget sign-in" : "Remove data"}
          </button>
        </div>
      </div>
    </Modal>
  )
}
