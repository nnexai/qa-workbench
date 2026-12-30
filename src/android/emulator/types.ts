import type { EmulatorProfile } from "./profile.ts"

export type Tools = { sdk: string; java: string; python: string }
export type Command = { file: string; args: string[]; cwd: string; env: NodeJS.ProcessEnv; processGroup?: boolean }
export type Phone = { directory: string; stage?: string }
export type ApkTool = "aapt2" | "apksigner"

// Everything above this boundary uses the same plans, evidence protocol and
// approval checks. The host decides how its trusted SDK tools are launched.
export interface EmulatorBackend {
  profile: EmulatorProfile
  sdkHome(home: string): string
  javaHomes(home: string): string[]
  python(): string
  check(tools: Tools): string[]
  inspect(tools: Tools, apk: string, tool: ApkTool): Command
  launch(tools: Tools, phone: Phone): Command
}

export const buildTools = "build-tools/35.0.0"
export const sdkPlatform = "platforms/android-36"
export const imagePath = ({ abi }: EmulatorProfile) => "system-images/android-36.1/google_apis_playstore/" + abi
export const inspectionArgs = (tool: ApkTool, apk: string) =>
  tool === "aapt2" ? ["dump", "badging", apk] : ["verify", apk]

export const environment = { PATH: "/usr/bin:/bin", LANG: "C.UTF-8" }
export const MiB = 1024 ** 2
