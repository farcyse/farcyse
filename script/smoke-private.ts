import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { createReadStream } from "node:fs"
import { mkdir, mkdtemp, readdir } from "node:fs/promises"
import path from "node:path"
import { privatePackageName } from "../packages/cli/src/services/private-package"
import { projectTemplates } from "../packages/cli/src/project-templates"

const input = process.argv[2]
if (!input) throw new Error("Usage: bun script/smoke-private.ts <release tarball directory>")
const archives = path.resolve(input)
const packages = path.join(path.dirname(path.dirname(archives)), path.basename(archives))
const tarballs = new Map<string, string>()
const manifests = new Map<string, { name: string; version: string; optionalDependencies?: Record<string, string> }>()
const integrity = new Map<string, string>()
for (const directory of await readdir(packages)) {
  const manifest = await Bun.file(path.join(packages, directory, "package.json")).json()
  const filename = `${manifest.name.slice(1).replace("/", "-")}-${manifest.version}.tgz`
  const file = path.join(archives, filename)
  const hash = createHash("sha512")
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  manifests.set(manifest.name, manifest)
  tarballs.set(filename, file)
  integrity.set(filename, "sha512-" + hash.digest("base64"))
}
const main = manifests.get(privatePackageName)
assert(main)
const platform = process.platform === "win32" ? "windows" : process.platform
const available = [...manifests.keys()].filter((name) => name.startsWith(`${privatePackageName}-${platform}-${process.arch}`))
assert(available.length, "The test platform needs a binary in the release")

const scratch = path.resolve(import.meta.dir, "../.cache")
await mkdir(scratch, { recursive: true })
const root = await mkdtemp(path.join(scratch, "farcyse-npm-smoke-"))
const prefix = path.join(root, "global")
const bin = process.platform === "win32" ? prefix : path.join(prefix, "bin")
const home = path.join(root, "home")
const tmp = path.join(root, "tmp")
const cwd = path.join(root, "workspace")
const userconfig = path.join(root, "user.npmrc")
const globalconfig = path.join(root, "global.npmrc")
await Promise.all([home, tmp, cwd].map((dir) => mkdir(dir)))
await Bun.write(globalconfig, "")

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request) {
    const pathname = decodeURIComponent(new URL(request.url).pathname.slice(1))
    if (pathname.startsWith("tarballs/")) {
      const tarball = tarballs.get(pathname.slice("tarballs/".length))
      return tarball ? new Response(Bun.file(tarball)) : new Response(null, { status: 404 })
    }
    const manifest = manifests.get(pathname)
    if (!manifest) return new Response(null, { status: 404 })
    const filename = `${manifest.name.slice(1).replace("/", "-")}-${manifest.version}.tgz`
    return Response.json({
      name: manifest.name,
      "dist-tags": { latest: manifest.version },
      versions: {
        [manifest.version]: {
          ...manifest,
          dist: { tarball: new URL(`/tarballs/${filename}`, request.url).href, integrity: integrity.get(filename) },
        },
      },
    })
  },
})

const env = {
  ...process.env,
  HOME: home,
  USERPROFILE: home,
  PATH: [bin, path.dirname(process.execPath), process.env.PATH].join(path.delimiter),
  NPM_CONFIG_PREFIX: prefix,
  NPM_CONFIG_USERCONFIG: userconfig,
  NPM_CONFIG_GLOBALCONFIG: globalconfig,
  NPM_CONFIG_CACHE: path.join(root, "npm-cache"),
  NPM_CONFIG_REGISTRY: server.url.href,
  NPM_CONFIG_AUDIT: "false",
  NPM_CONFIG_FUND: "false",
  NPM_TOKEN: undefined,
  NODE_AUTH_TOKEN: undefined,
  GITHUB_TOKEN: undefined,
  GH_TOKEN: undefined,
  BUN_RUNTIME_TRANSPILER_CACHE_PATH: path.join(root, "transpiler"),
  TEMP: tmp,
  TMP: tmp,
  TMPDIR: tmp,
  FARCYSE_TEST_HOME: home,
  FARCYSE_CONFIG: undefined,
  FARCYSE_CONFIG_DIR: undefined,
  FARCYSE_CONFIG_CONTENT: undefined,
  FARCYSE_DB: undefined,
  FARCYSE_DISABLE_MODELS_FETCH: "1",
  XDG_CACHE_HOME: path.join(root, "cache"),
  XDG_CONFIG_HOME: path.join(root, "config"),
  XDG_DATA_HOME: path.join(root, "data"),
  XDG_STATE_HOME: path.join(root, "state"),
}

try {
  await Bun.write(userconfig, "")
  const original = path.join(root, "fixture-opencode")
  await mkdir(original)
  await Bun.write(path.join(original, "package.json"), JSON.stringify({
    name: "@opencode/cli",
    version: "1.0.0",
    bin: { opencode: "./opencode.cjs" },
  }))
  await Bun.write(path.join(original, "opencode.cjs"), '#!/usr/bin/env bun\nconsole.log("opencode fixture 1.0.0")\n')
  const marker = "original OpenCode data"
  const originalFiles = [env.XDG_CACHE_HOME, env.XDG_CONFIG_HOME, env.XDG_DATA_HOME, env.XDG_STATE_HOME].map(
    (directory) => path.join(directory, "opencode", "marker"),
  )
  await Promise.all(originalFiles.map((file) => Bun.write(file, marker)))

  await run(["npm", "install", "-g", original])
  await run(["npm", "install", "-g", privatePackageName + "@latest"])
  const modules = (await run(["npm", "root", "-g"])).trim()
  const installed = path.join(modules, privatePackageName)
  const manifest = await Bun.file(path.join(installed, "package.json")).json()
  assert.equal(manifest.bin.farcyse, "./farcyse.cjs")
  assert.equal((await Bun.file(path.join(installed, "farcyse.json")).json()).agents.web.mode, "subagent")
  for (const name of Object.keys(main.optionalDependencies ?? {})) {
    if (!available.includes(name)) assert(!(await Bun.file(path.join(modules, name, "package.json")).exists()))
  }

  const farcyse = shim("farcyse")
  const opencode = shim("opencode")
  assert.equal((await run([farcyse, "--version"])).trim(), "farcyse v" + manifest.version)
  assert.match(await run([farcyse, "--help"]), /farcyse/)
  await run([farcyse, "init"])
  for (const [name, contents] of Object.entries(projectTemplates()))
    assert.equal(await Bun.file(path.join(cwd, name)).text(), contents, name)
  assert.match(await run([farcyse, "upgrade"], 1), /from npm with npm install -g @farcyse\/cli@latest/)
  assert.match(await run([farcyse, "uninstall", "--dry-run"]), /npm uninstall --global @farcyse\/cli/)
  assert.equal(shim("farcyse"), farcyse)
  assert.match(await run([opencode, "--version"]), /opencode fixture 1\.0\.0/)

  await run([farcyse, "uninstall", "--force"])
  assert.equal(Bun.which("farcyse", { PATH: bin }), null)
  assert(!(await Bun.file(path.join(installed, "package.json")).exists()))
  assert.match(await run([opencode, "--version"]), /opencode fixture 1\.0\.0/)
  for (const file of originalFiles) assert.equal(await Bun.file(file).text(), marker)
  console.log("Passed: npm registry install, platform selection, upgrade guidance, uninstall, and OpenCode coexistence.")
} finally {
  server.stop(true)
}

async function run(command: string[], expected = 0) {
  const child = Bun.spawn(command, { cwd, env, stdout: "pipe", stderr: "pipe" })
  const [stdout, stderr, exitCode] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited])
  assert.equal(exitCode, expected, command.slice(1).join(" ") + "\n" + stdout + stderr)
  return stdout + stderr
}

function shim(name: string) {
  const executable = Bun.which(name, { PATH: bin })
  assert(executable, `Missing ${name} in the isolated global bin directory`)
  return executable
}
