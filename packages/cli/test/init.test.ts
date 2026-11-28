import { expect, test } from "bun:test"
import { lstat, mkdir, readFile, readdir, symlink, unlink, writeFile } from "node:fs/promises"
import path from "node:path"
import { initialize } from "../src/commands/handlers/init"
import { isolatedEnv } from "./fixture/environment"
import { tmpdir } from "./fixture/tmpdir"

const root = path.resolve(import.meta.dir, "../../..")
const files = [
  "farcyse.json",
  "docker/Dockerfile.kali",
  "docker-compose.kali.yml",
  "docker/kali_tmux.py",
  "scripts/farcyse_sync_ctfd.py",
  ".farcyse/skills/web-playbook/SKILL.md",
  ".farcyse/skills/crypto-playbook/SKILL.md",
  ".farcyse/skills/pwn-rev-playbook/SKILL.md",
  ".farcyse/skills/forensics-misc-playbook/SKILL.md",
  ".farcyse/skills/writeup-n0v4/SKILL.md",
  ".farcyse/skills/client-side-flag/SKILL.md",
]

test("farcyse init scaffolds an empty directory using the bundled team templates", async () => {
  await using tmp = await tmpdir()
  const project = path.join(tmp.path, "new project")
  await mkdir(project)
  const child = Bun.spawn(
    [
      process.execPath,
      "--preload",
      path.join(import.meta.dir, "../src/preload.ts"),
      path.join(import.meta.dir, "../src/index.ts"),
      "init",
    ],
    { cwd: project, env: isolatedEnv(tmp.path), stdout: "pipe", stderr: "pipe" },
  )
  const [code, stderr, stdout] = await Promise.all([
    child.exited,
    new Response(child.stderr).text(),
    new Response(child.stdout).text(),
  ])
  expect({ code, stderr }).toEqual({ code: 0, stderr: "" })
  expect(stdout).toContain(`Wrote ${files.length} template file(s)`)
  for (const name of files)
    expect(await readFile(path.join(project, name))).toEqual(await readFile(path.join(root, name)))
  for (const name of ["inbox", "artifacts"]) expect(await readdir(path.join(project, ".farcyse", name))).toEqual([])
})

test("a repeat fills missing templates and --force replaces only templates", async () => {
  await using tmp = await tmpdir()
  await initialize(tmp.path, false)
  for (const name of files) await writeFile(path.join(tmp.path, name), "team edits")
  const missing = ".farcyse/skills/writeup-n0v4/SKILL.md"
  await unlink(path.join(tmp.path, missing))
  const evidence = path.join(tmp.path, ".farcyse/artifacts/evidence.txt")
  await writeFile(evidence, "local evidence")

  const repeat = await initialize(tmp.path, false)
  expect(repeat.written).toEqual([missing])
  for (const name of files.filter((name) => name !== missing))
    expect(await readFile(path.join(tmp.path, name), "utf8")).toBe("team edits")

  const forced = await initialize(tmp.path, true)
  expect(forced.skipped).toEqual([])
  for (const name of files)
    expect(await readFile(path.join(tmp.path, name))).toEqual(await readFile(path.join(root, name)))
  expect(await readFile(evidence, "utf8")).toBe("local evidence")
})

test("init refuses to write through a linked template directory", async () => {
  await using tmp = await tmpdir()
  await using outside = await tmpdir()
  const docker = path.join(tmp.path, "docker")
  await symlink(outside.path, docker, process.platform === "win32" ? "junction" : "dir")
  await expect(initialize(tmp.path, true)).rejects.toThrow("Expected a project directory")
  expect((await lstat(docker)).isSymbolicLink()).toBe(true)
  expect(await readdir(outside.path)).toEqual([])
})
