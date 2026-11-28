import { createHash } from "node:crypto"
import { createReadStream, existsSync } from "node:fs"
import { chmod, copyFile, mkdir, mkdtemp, readdir, rename, stat } from "node:fs/promises"
import path from "node:path"
import { privatePackageName } from "../packages/cli/src/services/private-package"
import pkg from "../package.json"

const root = path.resolve(import.meta.dir, "..")
const args = process.argv.slice(2)
const defaultTargets = ["windows-x64", "linux-x64", "darwin-arm64", "darwin-x64"]
const supported = new Set([
  ...defaultTargets,
  "windows-arm64",
  "linux-x64",
  "linux-arm64",
  "linux-x64-musl",
  "linux-arm64-musl",
])
const hostOnly = args.includes("--host")
const requested = option("--targets")
if (hostOnly && requested) throw new Error("Choose either --host or --targets")

const platform = process.platform === "win32" ? "windows" : process.platform
const hostLibc = platform === "linux" && usesMusl() ? "-musl" : ""
const host = `${platform}-${process.arch}${hostLibc}`
const targets = requested ? requested.split(",").map((target) => target.trim()) : hostOnly ? [host] : defaultTargets
if (!targets.every((target) => supported.has(target)) || new Set(targets).size !== targets.length)
  throw new Error(`Invalid or duplicate targets. Supported targets: ${[...supported].join(", ")}`)

const outputRoot = path.join(root, "dist", "npm-public")
const release = `farcyse-${pkg.version}${hostOnly || requested ? "-" + targets.join("+") : ""}`
const output = path.join(outputRoot, release)
const archives = path.join(outputRoot, "tarballs", release)
if (existsSync(output) || existsSync(archives)) throw new Error(`Release already exists for ${release}`)

await mkdir(path.dirname(archives), { recursive: true })
const staging = await mkdtemp(path.join(outputRoot, ".staging-"))
const source = option("--from")
const binaries = source ? path.resolve(root, source) : path.join(staging, "build")
if (!source) {
  if (!args.includes("--skip-install")) {
    const install = Bun.spawn(
      [process.execPath, "install", "--frozen-lockfile", "--ignore-scripts", "--os=*", "--cpu=*", "--libc=*"],
      { cwd: root, stdin: "inherit", stdout: "inherit", stderr: "inherit" },
    )
    if ((await install.exited) !== 0) throw new Error("Could not install locked dependencies for the release targets")
  }
  const build = Bun.spawn(
    [
      process.execPath,
      "packages/cli/script/build.ts",
      "--outdir=" + binaries,
      "--skip-install",
      ...args.filter((item) => item === "--skip-web-ui"),
    ],
    {
      cwd: root,
      env: {
        ...process.env,
        OPENCODE_VERSION: pkg.version,
        OPENCODE_CHANNEL: "private",
        FARCYSE_BUILD_TARGETS: targets.map(buildTarget).join(","),
      },
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
    },
  )
  if ((await build.exited) !== 0) throw new Error(`FarCyse build failed. Inspect ${staging}`)
}

const packages = path.join(staging, "packages")
const tarballs = path.join(staging, "tarballs")
await mkdir(tarballs)
const metadata = {
  version: pkg.version,
  license: "MIT",
  publishConfig: { registry: "https://registry.npmjs.org/", access: "public" },
  repository: { type: "git", url: "https://github.com/farcyse/farcyse.git" },
}
const optionalDependencies: Record<string, string> = {}
for (const target of targets) {
  const builtTarget = buildTarget(target)
  const directory = path.join(binaries, "cli-" + builtTarget)
  const manifest = await Bun.file(path.join(directory, "package.json")).json()
  if (manifest.version !== pkg.version || manifest.name !== privatePackageName + "-" + builtTarget)
    throw new Error(`Wrong binary package for ${target}`)

  const [os, cpu, libc] = target.split("-")
  const name = privatePackageName + "-" + target
  const bundle = path.join(packages, "cli-" + target)
  const payload = path.join(bundle, "payload")
  await mkdir(payload, { recursive: true })
  const filename = os === "windows" ? "farcyse.exe" : "farcyse"
  const hash = createHash("sha256")
  let parts = 0
  for await (const chunk of createReadStream(path.join(directory, "bin", filename), { highWaterMark: 64 * 1024 * 1024 })) {
    hash.update(chunk)
    await Bun.write(path.join(payload, `${target}.${parts++}.gz`), Bun.gzipSync(chunk))
  }
  if (!parts) throw new Error(`Empty executable for ${target}`)
  await Bun.write(path.join(payload, "manifest.json"), json({ [target]: { sha256: hash.digest("hex"), parts } }))
  await Bun.write(path.join(bundle, "package.json"), json({
    ...metadata,
    name,
    description: `FarCyse executable for ${target}`,
    os: [os === "windows" ? "win32" : os],
    cpu: [cpu],
    ...(os === "linux" ? { libc: [libc ?? "glibc"] } : {}),
    files: ["payload", "LICENSE"],
  }))
  await copyFile(path.join(root, "LICENSE"), path.join(bundle, "LICENSE"))
  await pack(bundle)
  optionalDependencies[name] = pkg.version
}

const cli = path.join(packages, "cli")
await mkdir(cli)
await Bun.write(path.join(cli, "package.json"), json({
  ...metadata,
  name: privatePackageName,
  description: "FarCyse CLI",
  bin: { farcyse: "./farcyse.cjs" },
  files: ["farcyse.cjs", "farcyse.json", "LICENSE"],
  optionalDependencies,
}))
await copyFile(path.join(root, "farcyse.json"), path.join(cli, "farcyse.json"))
await copyFile(path.join(root, "LICENSE"), path.join(cli, "LICENSE"))
await copyFile(path.join(import.meta.dir, "private-launcher.cjs"), path.join(cli, "farcyse.cjs"))
await chmod(path.join(cli, "farcyse.cjs"), 0o755)
await pack(cli)

const archiveSizes = await Promise.all((await readdir(tarballs)).map((archive) => stat(path.join(tarballs, archive))))
const archiveBytes = archiveSizes.reduce((total, archive) => total + archive.size, 0)
await rename(tarballs, archives)
try {
  await rename(packages, output)
} catch (error) {
  await rename(archives, tarballs)
  throw error
}
console.log(`Distribution folders: ${output}\nTarballs: ${archives}\nTotal tarball size: ${(archiveBytes / 1_000_000).toFixed(2)} MB`)

function option(name: string) {
  const index = args.findIndex((item) => item === name || item.startsWith(name + "="))
  if (index === -1) return
  const value = args[index] === name ? args[index + 1] : args[index].slice(name.length + 1)
  if (!value || value.startsWith("--")) throw new Error(`Missing value for ${name}`)
  return value
}

function buildTarget(target: string) {
  // Keep the native builder's baseline x64 runtime while exposing the standard npm target name.
  return target.replace(/-x64(?=-|$)/, "-x64-baseline")
}

function json(value: object) {
  return JSON.stringify(value, null, 2) + "\n"
}

async function pack(directory: string) {
  const child = Bun.spawn([process.execPath, "pm", "pack", "--destination", tarballs], {
    cwd: directory,
    stdout: "inherit",
    stderr: "inherit",
  })
  if ((await child.exited) !== 0) throw new Error(`FarCyse pack failed. Inspect ${staging}`)
}

function usesMusl() {
  if (existsSync("/etc/alpine-release")) return true
  const ldd = Bun.which("ldd")
  if (!ldd) return false
  const result = Bun.spawnSync([ldd, "--version"], { stdout: "pipe", stderr: "pipe" })
  return /musl/i.test(result.stdout.toString() + result.stderr.toString())
}
