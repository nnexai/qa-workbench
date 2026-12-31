import type { EmulatorProfile } from "./profile.ts"

export type SdkTools = { sdk: string; java: string; flutterEmulator?: string }
/** Installed tools before any of them ran. Python candidates are in order of preference. */
export type FoundTools = SdkTools & { pythons: string[] }
/** Tools for one run, with the Python that passed the readiness check. */
export type Tools = SdkTools & { python: string }
export type Readiness = { python: string; issues: string[] }
export type CheckOptions = { signal?: AbortSignal; limit?: number }
export type Command = { file: string; args: string[]; cwd: string; env: NodeJS.ProcessEnv; processGroup?: boolean }
export type Phone = { directory: string; stage?: string }
export type ApkTool = "aapt2" | "apksigner"

// Everything above this boundary uses the same plans, evidence protocol and
// approval checks. The host decides how its trusted SDK tools are launched.
export interface EmulatorBackend {
  profile: EmulatorProfile
  /** Fixed options for the bundled sample builder. Never supplied by a test plan. */
  sampleArgs: readonly string[]
  sdkHome(home: string): string
  javaHomes(home: string): string[]
  pythons(env?: NodeJS.ProcessEnv): string[]
  /** Runs short SDK probes. Never cached, so every preview and start asks again. */
  check(tools: FoundTools, options?: CheckOptions): Promise<Readiness>
  /** Runs nothing itself. Registration needs no other tool than this command. */
  inspect(tools: SdkTools, apk: string, tool: ApkTool): Command
  launch(tools: Tools, phone: Phone): Command
}

export const buildTools = "build-tools/35.0.0"
export const sdkPlatform = "platforms/android-36"
export const imagePath = ({ abi }: EmulatorProfile) => "system-images/android-36.1/google_apis_playstore/" + abi
export const inspectionArgs = (tool: ApkTool, apk: string) =>
  tool === "aapt2" ? ["dump", "badging", apk] : ["verify", apk]

export const environment = { PATH: "/usr/bin:/bin", LANG: "C.UTF-8" }
export const MiB = 1024 ** 2
