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

// Only the operator's terminal can turn on Android or install tools. These
// parts show the commands and what each one changes.
export const StartAndroid = () => (
  <>
    <p>On the computer running Workbench, stop this server. Then run this in the Workbench checkout.</p>
    <code>npm run android</code>
    <p>Workbench starts with Android and uploads of trusted APKs on, until you stop it. This installs nothing.</p>
  </>
)
export const InstallAndroid = () => (
  <>
    <code>npm run android -- --install</code>
    <p>
      Downloads only the missing tools to a private folder for your account. This can be several GB, and Google may ask
      you to accept its SDK licenses. It then tests a sample phone and starts Workbench with uploads of trusted APKs on.
    </p>
  </>
)

/** On a Mac, show the host's trust boundary before anything can be added or run.
 * The children follow only a host that can start phones. */
export function HostNote({ apkImport, open, children }: { apkImport?: boolean; open?: boolean; children?: ComponentChildren }) {
  const host = useContext(Host)
  if (host.id === "unsupported") return (
    <p class="phone-host">
      <b>Phones cannot run on this Workbench host.</b> Use Linux x86_64 with KVM or a Mac with Apple Silicon.
      Saved apps and results stay available.
    </p>
  )
  const mac = onMac(host.id)
  const name = emulatorName(host.id)
  if (!host.enabled) return (
    <div class="phone-host">
      <p><b>Android is off on this {mac ? "Mac" : "Linux host"}.</b></p>
      <details class="phone-commands" open={open}>
        <summary>Turn on Android</summary>
        {mac && <p><MacTrust /></p>}
        <StartAndroid />
        <p><b>Tools not installed yet?</b> Run this instead.</p>
        <InstallAndroid />
        {!mac && <p>Linux also needs KVM access, bubblewrap with user namespaces and Python 3.9 or later.</p>}
        <details>
          <summary>Keep APK uploads off</summary>
          <p>Run this instead, then add apps from the terminal.</p>
          <code>{(apkImport ? "QA_WORKBENCH_APK_IMPORT=0 " : "") + "QA_ANDROID_BACKEND=" + host.id + " npm start"}</code>
        </details>
      </details>
    </div>
  )
  return (
    <div class="phone-host phone-host-on">
      {mac
        ? <p><b>Phones run on {name}.</b> <MacTrust /> Each phone starts offline and can reach only the endpoints you approve.</p>
        : <p class="muted">Phones run on {name}</p>}
      {children}
    </div>
  )
}
