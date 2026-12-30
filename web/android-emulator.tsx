import { createContext, type ComponentChildren } from "preact"
import { useContext } from "preact/hooks"

import type { EmulatorId as Emulator, EmulatorHost as AndroidHost } from "../src/android/emulator/profile.ts"
export type { Emulator, AndroidHost }
export { emulatorOf } from "../src/android/emulator/device.ts"

const names: Record<Emulator, string> = {
  "linux-kvm": "Linux KVM · x86_64",
  "macos-hvf": "Apple Silicon · arm64-v8a",
}
// Older servers and plans name no emulator. They only ever ran on Linux.
export const legacyHost: AndroidHost = { id: "linux-kvm", enabled: true }
export const Host = createContext(legacyHost)
export const onMac = (emulator?: AndroidHost["id"]) => emulator === "macos-hvf"
export const emulatorName = (emulator: Emulator = "linux-kvm") => names[emulator]
export const phonesOff = ({ id, enabled }: AndroidHost) => id === "unsupported" || !enabled

export const guestUrl = "http://127.0.0.1:18765/qa-data"
const macBackend = "QA_ANDROID_BACKEND=macos-hvf "
/** Each terminal command on a Mac has to select the emulator too. */
export const hostCommand = (host: AndroidHost, command: string) => (onMac(host.id) ? macBackend : "") + command

export const MacTrust = () => <>SDK tools run under your Mac account without a Linux sandbox. Use trusted builds only.</>

/** On a Mac, show the host's trust boundary before anything can be added or run.
 * The children follow only a host that can start phones. */
export function HostNote({ apkImport, children }: { apkImport?: boolean; children?: ComponentChildren }) {
  const host = useContext(Host)
  if (host.id === "unsupported") return (
    <p class="phone-host">
      <b>Phones cannot run on this Workbench host.</b> Use Linux x86_64 with KVM or a Mac with Apple Silicon.
      Saved apps and results stay available.
    </p>
  )
  const name = emulatorName(host.id)
  if (!onMac(host.id)) return host.enabled
    ? <div class="phone-host phone-host-on"><p class="muted">Phones run on {name}</p>{children}</div>
    : <p class="phone-host"><b>Android is off on this Linux host.</b> Restart Workbench with <code>QA_ANDROID_BACKEND=linux-kvm</code>.</p>
  return (
    <div class={"phone-host" + (host.enabled ? " phone-host-on" : "")}>
      {host.enabled ? (
        <>
          <p><b>Phones run on {name}.</b> <MacTrust /> Each phone starts offline and can reach only the endpoints you approve.</p>
          {children}
        </>
      ) : (
        <div class="phone-commands">
          <p><b>Android is off on this Mac.</b> <MacTrust /></p>
          <p>Check the emulator ({name}) in a terminal on the Mac, then restart Workbench.</p>
          <code>{hostCommand(host, "qa android doctor")}</code>
          <code>{hostCommand(host, (apkImport ? "QA_WORKBENCH_APK_IMPORT=1 " : "") + "qa ui")}</code>
        </div>
      )}
    </div>
  )
}
