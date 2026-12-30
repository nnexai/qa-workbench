import type { EmulatorId } from "./profile.ts"

// The recorded device names both the system image and the network the app had.
// Reports are matched against these exact names, so never edit one in place.
const platforms = {
  "linux-kvm": "Android 36.1 · x86_64",
  "macos-hvf": "Android 36.1 · arm64-v8a · macOS Hypervisor.framework",
} as const satisfies Record<EmulatorId, string>
const networks = ["offline", "guest JSON", "staging"] as const
export type PhoneNetwork = (typeof networks)[number]
export type DeviceName = `${(typeof platforms)[EmulatorId]} · ${PhoneNetwork}`

// Plans from before there was a choice have no emulator. They ran on Linux.
export const emulatorOf = ({ emulator }: { emulator?: EmulatorId }): EmulatorId => emulator ?? "linux-kvm"
export const deviceName = (emulator: EmulatorId, network: PhoneNetwork): DeviceName => `${platforms[emulator]} · ${network}`

const devices = new Map((Object.keys(platforms) as EmulatorId[]).flatMap((emulator) =>
  networks.map((network) => [deviceName(emulator, network), { emulator, network, platform: platforms[emulator] }] as const)))
export const deviceNames = [...devices.keys()]
/** What a validated name stands for. Any other text is an error, not a guess. */
export function readDevice(name: DeviceName) {
  const device = devices.get(name)
  if (!device) throw new Error("Unknown Android device.")
  return device
}
