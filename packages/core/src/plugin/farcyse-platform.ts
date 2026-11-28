export * as FarcysePlatform from "./farcyse-platform.js"

import { isRecord } from "@opencode/util/record"

export type PlatformType = "ctfd" | "custom-spa-bearer" | "browser-assisted"
export type AuthType = "bearer" | "cookie" | "browser"

export interface PlatformConfig {
  type: PlatformType
  base_url?: string
  api_base?: string
  auth_type?: AuthType
  challenge_list_path?: string
  submit_path?: string
}

export interface PlatformAdapter {
  readonly type: PlatformType
  syncManifest(input: { project: string; config: PlatformConfig; at: string }): SyncManifest
}

export interface SyncManifest {
  version: 2
  platform: PlatformConfig
  synced_at: string
  status: "ok" | "manual" | "unsupported"
  note?: string
}

const types = new Set<PlatformType>(["ctfd", "custom-spa-bearer", "browser-assisted"])
const authTypes = new Set<AuthType>(["bearer", "cookie", "browser"])

export function parsePlatformConfig(value: unknown): PlatformConfig | undefined {
  if (!isRecord(value)) return undefined
  const type = typeof value.type === "string" && types.has(value.type as PlatformType) ? (value.type as PlatformType) : undefined
  if (!type) return undefined
  const auth = typeof value.auth_type === "string" && authTypes.has(value.auth_type as AuthType) ? (value.auth_type as AuthType) : undefined
  const cfg: PlatformConfig = { type }
  if (typeof value.base_url === "string" && value.base_url) cfg.base_url = value.base_url
  if (typeof value.api_base === "string" && value.api_base) cfg.api_base = value.api_base
  if (auth) cfg.auth_type = auth
  if (typeof value.challenge_list_path === "string" && value.challenge_list_path) cfg.challenge_list_path = value.challenge_list_path
  if (typeof value.submit_path === "string" && value.submit_path) cfg.submit_path = value.submit_path
  return cfg
}

export function getPlatformAdapter(config: PlatformConfig): PlatformAdapter {
  if (config.type === "ctfd") return ctfd(config)
  if (config.type === "custom-spa-bearer") return customSpaBearer(config)
  return browserAssisted(config)
}

function baseManifest(config: PlatformConfig, at: string, status: SyncManifest["status"], note?: string): SyncManifest {
  return {
    version: 2,
    platform: config,
    synced_at: at,
    status,
    ...(note ? { note } : {}),
  }
}

function ctfd(config: PlatformConfig): PlatformAdapter {
  return {
    type: "ctfd",
    syncManifest({ at }) {
      return baseManifest(config, at, "manual", "CTFd adapter configured; use platform sync tooling or browser-assisted flow to populate challenges.")
    },
  }
}

function customSpaBearer(config: PlatformConfig): PlatformAdapter {
  return {
    type: "custom-spa-bearer",
    syncManifest({ at }) {
      return baseManifest(
        config,
        at,
        "manual",
        "custom-spa-bearer platform configured; sync-manifest written without hard failure. Use browser/API-assisted sync for challenge enumeration.",
      )
    },
  }
}

function browserAssisted(config: PlatformConfig): PlatformAdapter {
  return {
    type: "browser-assisted",
    syncManifest({ at }) {
      return baseManifest(config, at, "manual", "browser-assisted platform configured; challenge sync requires browser session.")
    },
  }
}

export async function writeSyncManifest(file: string, manifest: SyncManifest, fs: { mkdir: (dir: string, opts: { recursive: boolean }) => Promise<void>; writeFile: (file: string, data: string) => Promise<void> }) {
  const path = await import("node:path")
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, JSON.stringify(manifest, null, 2) + "\n")
}
