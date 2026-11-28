import { randomUUID } from "node:crypto"
import { constants } from "node:fs"
import { copyFile, lstat, mkdir, rename, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import { Effect } from "effect"
import { isRecord } from "@opencode/util/record"
import { projectTemplates } from "../../project-templates"
import { Commands } from "../commands"
import { Runtime } from "../../framework/runtime"

export async function initialize(directory: string, force: boolean, profile: "team" | "workspace" = "team") {
  const templates = profile === "team" ? projectTemplates() : { "farcyse.json": "{}\n" }
  const directories = new Set([".farcyse", ".farcyse/inbox", ".farcyse/artifacts"])
  if (profile === "workspace") directories.add("scripts")
  for (const file of Object.keys(templates)) {
    let parent = ""
    for (const segment of file.split("/").slice(0, -1)) {
      parent = path.posix.join(parent, segment)
      directories.add(parent)
    }
  }
  for (const name of directories) {
    const target = path.join(directory, name)
    await mkdir(target, { recursive: true })
    if (!(await lstat(target)).isDirectory()) throw new Error(`Expected a project directory at ${target}`)
  }

  const written: string[] = []
  const skipped: string[] = []
  for (const [name, content] of Object.entries(templates)) {
    const target = path.join(directory, name)
    const temporary = path.join(path.dirname(target), `.farcyse-init-${randomUUID()}`)
    try {
      await writeFile(temporary, content, { flag: "wx" })
      if (force) await rename(temporary, target)
      else await copyFile(temporary, target, constants.COPYFILE_EXCL)
      written.push(name)
    } catch (error) {
      if (force || !isRecord(error) || error.code !== "EEXIST") throw error
      if ((await lstat(target)).isDirectory()) throw new Error(`Expected a template file at ${target}`)
      skipped.push(name)
    } finally {
      await rm(temporary, { force: true })
    }
  }
  return { written, skipped }
}

export default Runtime.handler(
  Commands.commands.init,
  Effect.fn("cli.init")(function* ({ force }) {
    const result = yield* Effect.tryPromise(() => initialize(process.cwd(), force))
    console.log(`Initialized FarCyse project. Wrote ${result.written.length} template file(s).`)
    if (result.skipped.length) console.log(`Kept existing files: ${result.skipped.join(", ")}`)
  }),
)
