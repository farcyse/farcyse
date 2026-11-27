#!/usr/bin/env bun

const { createHash } = require("node:crypto")
const { spawn } = require("node:child_process")
const { chmod, copyFile, mkdir, mkdtemp, rename, rm, stat, unlink } = require("node:fs/promises")
const { existsSync, realpathSync } = require("node:fs")
const os = require("node:os")
const path = require("node:path")

async function main() {
  const root = path.dirname(realpathSync(__filename))
  const args = process.argv.slice(2)
  const platform = process.platform === "win32" ? "windows" : process.platform
  const musl = platform === "linux" && isMusl() ? "-musl" : ""
  const target = `${platform}-${process.arch}${musl}`
  const manifest = require(path.join(root, "package.json"))
  const assetName = manifest.name + "-" + target
  if (!manifest.optionalDependencies?.[assetName]) throw new Error(`This FarCyse package does not include ${target}`)
  let assetManifest
  try {
    assetManifest = require.resolve(assetName + "/package.json", { paths: [root] })
  } catch (error) {
    if (error.code !== "MODULE_NOT_FOUND") throw error
    throw new Error(`Missing ${assetName}. Reinstall FarCyse with optional dependencies enabled.`)
  }
  const payload = path.join(path.dirname(assetManifest), "payload")
  const assets = require(path.join(payload, "manifest.json"))
  const asset = assets[target]
  if (!asset) throw new Error(`This FarCyse package does not include ${target}`)
  const cache = path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache"), "farcyse", "private-cli")
  const filename = platform === "windows" ? "farcyse.exe" : "farcyse"
  const executable = path.join(cache, asset.sha256, filename)
  if (!existsSync(executable)) await unpack(payload, cache, filename, target, asset)

  const env = { ...process.env }
  delete env.FARCYSE_PRIVATE_UNINSTALL_BUN
  delete env.FARCYSE_PRIVATE_UNINSTALL_NPM
  env.FARCYSE_CONFIG ||= path.join(root, "farcyse.json")
  const uninstall = args.find((arg) => !/^--(?:no-)?print-logs(?:=|$)/.test(arg)) === "uninstall"
  const manager = uninstall ? locateGlobalPackage(root, manifest.name) : undefined
  if (manager?.method === "bun") env.FARCYSE_PRIVATE_UNINSTALL_BUN = process.execPath
  if (manager?.method === "npm") env.FARCYSE_PRIVATE_UNINSTALL_NPM = "1"

  // Windows locks running executables. Run uninstall from a temporary copy so its own cache can be removed.
  const temp = platform === "windows" && uninstall
    ? await mkdtemp(path.join(os.tmpdir(), "farcyse-uninstall-"))
    : undefined
  try {
    const binary = temp ? path.join(temp, filename) : executable
    if (temp) await copyFile(executable, binary)
    const proc = Bun.spawn([binary, ...args], { env, stdin: "inherit", stdout: "inherit", stderr: "inherit" })
    const signals = platform === "windows" ? ["SIGINT", "SIGTERM"] : ["SIGINT", "SIGTERM", "SIGHUP", "SIGUSR1"]
    const handlers = signals.map((signal) => [signal, () => {
      if (proc.exitCode === null) proc.kill(signal)
    }])
    for (const [signal, handler] of handlers) process.on(signal, handler)
    try {
      process.exitCode = await proc.exited
      if (platform === "windows" && process.exitCode === 0 && manager?.method === "bun" && !existsSync(manager.package)) {
        await removeWindowsShim(manager)
      }
    } finally {
      for (const [signal, handler] of handlers) process.off(signal, handler)
    }
  } finally {
    if (temp) await rm(temp, { recursive: true, force: true })
  }
}

function locateGlobalPackage(root, name) {
  const query = (command) => {
    if (!Bun.which(command[0])) return ""
    const result = Bun.spawnSync(command, { stdout: "pipe", stderr: "pipe" })
    return result.success ? result.stdout.toString().trim() : ""
  }
  const npmModules = query(["npm", "root", "--global"])
  if (path.isAbsolute(npmModules)) {
    const installed = path.join(npmModules, name)
    if (existsSync(installed) && realpathSync(installed) === root) return { method: "npm", package: installed }
  }
  const directory = query([process.execPath, "pm", "ls", "--global"]).match(/^(.+) node_modules \(\d+ installed\)/m)?.[1]
  if (!directory) return
  const installed = path.join(directory, "node_modules", name)
  if (!existsSync(installed) || realpathSync(installed) !== root) return
  const bin = query([process.execPath, "pm", "bin", "--global"])
  return { method: "bun", package: installed, bin: path.isAbsolute(bin) ? bin : undefined }
}

async function removeWindowsShim(manager) {
  if (!manager.bin) return
  const shim = path.join(manager.bin, "farcyse.exe")
  const metadata = path.join(manager.bin, "farcyse.bunx")
  if (existsSync(metadata) || !existsSync(shim)) return
  try {
    await unlink(shim)
  } catch (error) {
    if (error.code === "ENOENT") return
    if (error.code !== "EPERM" && error.code !== "EBUSY" && error.code !== "EACCES") throw error
    // Bun removes the package and shim metadata, but Windows may lock the shim until the caller exits.
    spawn(process.execPath, ["--eval", `(${retryShimRemoval.toString()})()`], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
      env: {
        ...process.env,
        FARCYSE_STALE_SHIM: shim,
        FARCYSE_STALE_SHIM_MARKER: metadata,
        FARCYSE_STALE_SHIM_PACKAGE: manager.package,
      },
    }).unref()
  }
}

async function retryShimRemoval() {
  const { existsSync, unlinkSync } = require("node:fs")
  for (let attempts = 0; attempts < 40; attempts++) {
    if (existsSync(process.env.FARCYSE_STALE_SHIM_MARKER) || existsSync(process.env.FARCYSE_STALE_SHIM_PACKAGE)) return
    try {
      unlinkSync(process.env.FARCYSE_STALE_SHIM)
      return
    } catch (error) {
      if (error.code === "ENOENT") return
      if (error.code !== "EPERM" && error.code !== "EBUSY" && error.code !== "EACCES") throw error
    }
    await Bun.sleep(250)
  }
}

function isMusl() {
  if (existsSync("/etc/alpine-release")) return true
  const ldd = Bun.which("ldd")
  if (!ldd) return false
  const result = Bun.spawnSync([ldd, "--version"], { stdout: "pipe", stderr: "pipe" })
  return /musl/i.test(result.stdout.toString() + result.stderr.toString())
}

async function unpack(payload, cache, filename, target, asset) {
  await mkdir(cache, { recursive: true })
  const staging = await mkdtemp(path.join(cache, ".extract-"))
  try {
    const hash = createHash("sha256")
    const uncompressed = path.join(staging, filename)
    const writer = Bun.file(uncompressed).writer()
    try {
      for (let index = 0; index < asset.parts; index++) {
        const bytes = Bun.gunzipSync(await Bun.file(path.join(payload, `${target}.${index}.gz`)).bytes())
        hash.update(bytes)
        await writer.write(bytes)
      }
    } finally {
      await writer.end()
    }
    if (hash.digest("hex") !== asset.sha256) throw new Error(`Checksum mismatch for ${target}`)
    await chmod(uncompressed, 0o755)
    const destination = path.join(cache, asset.sha256)
    await rename(staging, destination).catch(async (error) => {
      if (!(await stat(path.join(destination, filename)).catch(() => undefined))?.isFile()) throw error
    })
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
