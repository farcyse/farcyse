import { randomUUID } from "node:crypto"
import { constants } from "node:fs"
import { copyFile, lstat, mkdir, rename, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import { isRecord } from "@opencode/util/record"

export async function initializeProject(directory: string, force: boolean, templates?: Record<string, string>) {
  const files = templates ?? { "farcyse.json": "{}\n" }
  const directories = new Set([".farcyse", ".farcyse/inbox", ".farcyse/artifacts"])
  if (!templates) directories.add("scripts")
  for (const file of Object.keys(files)) {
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
  for (const [name, content] of Object.entries(files)) {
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

export async function writeAtomic(file: string, text: string) {
  const temporary = path.join(path.dirname(file), `.farcyse-setup-${randomUUID()}`)
  try {
    await writeFile(temporary, text, { flag: "wx", mode: 0o600 })
    await rename(temporary, file)
  } finally {
    await rm(temporary, { force: true })
  }
}
