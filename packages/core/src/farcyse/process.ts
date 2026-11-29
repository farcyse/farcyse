import { execFile } from "node:child_process"

export type CommandResult = { code: number; stdout: string; stderr: string }
export type RunCommand = (command: string, args: readonly string[]) => Promise<CommandResult>

export function capture(command: string, args: readonly string[], timeout = 30_000): Promise<CommandResult> {
  return new Promise((resolve) => {
    execFile(command, args, { encoding: "buffer", windowsHide: true, timeout }, (error, stdout, stderr) => {
      resolve({
        code: error ? (typeof error.code === "number" ? error.code : 1) : 0,
        stdout: decodeOutput(stdout),
        stderr: decodeOutput(stderr) || (error && typeof error.code !== "number" ? "could not run process" : ""),
      })
    })
  })
}

function decodeOutput(bytes: Buffer) {
  // WSL can return UTF-16LE for distro names and UTF-8 for child command output.
  return new TextDecoder(bytes.includes(0) ? "utf-16le" : "utf-8").decode(bytes).trim()
}
