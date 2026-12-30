// A journey describes the app. A preview also pins the computer that will
// run it, so switching host isolation always requires a fresh review.
export const profiles = {
  "linux-kvm": {
    id: "linux-kvm", host: "Linux", accelerator: "KVM", abi: "x86_64",
    isolation: "Disposable AVD and ADB server in private Linux user, PID and network namespaces.",
  },
  "macos-hvf": {
    id: "macos-hvf", host: "macOS", accelerator: "Hypervisor.framework", abi: "arm64-v8a",
    isolation: "Disposable AVD and ADB server. SDK tools run as your Mac account without a Linux sandbox. Use trusted builds only.",
  },
} as const
export type EmulatorId = keyof typeof profiles
export type EmulatorProfile = (typeof profiles)[EmulatorId]
export type EmulatorHost = { id: EmulatorId | "unsupported"; enabled: boolean }

export function platformEmulator(platform: NodeJS.Platform, arch: string): EmulatorId | undefined {
  if (platform === "linux" && arch === "x64") return "linux-kvm"
  if (platform === "darwin" && arch === "arm64") return "macos-hvf"
}

// Only operator configuration can enable native SDK execution. An uploaded
// plan, browser or project cannot choose a host, binary, AVD or device.
export function emulatorHost(
  platform = process.platform, arch: string = process.arch, selection = process.env.QA_ANDROID_BACKEND,
): EmulatorHost {
  const id = platformEmulator(platform, arch)
  if (!id) return { id: "unsupported", enabled: false }
  return { id, enabled: selection ? id === selection : id === "linux-kvm" }
}

export function emulatorId() {
  return platformEmulator(process.platform, process.arch)
}

export function hostIssue(host: EmulatorHost) {
  if (host.id === "unsupported")
    return "Run Android checks on Linux x86_64 with KVM or macOS on Apple Silicon with an arm64 build of Node."
  if (!host.enabled)
    return host.id === "macos-hvf"
      ? "To run trusted APKs with local SDK tools as your Mac account, set QA_ANDROID_BACKEND=macos-hvf and restart Workbench."
      : "This Linux runner requires QA_ANDROID_BACKEND=linux-kvm or an unset QA_ANDROID_BACKEND."
}
