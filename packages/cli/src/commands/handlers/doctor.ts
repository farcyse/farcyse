import { Effect } from "effect"
import { Commands } from "../commands"
import { Runtime } from "../../framework/runtime"

const tools = ["7z", "binwalk", "tshark", "exiftool", "fls", "icat", "vol3", "gdb", "objdump", "jq", "python3"] as const
const libraries = ["pwntools", "pycryptodome", "requests"] as const
const distro = "Ubuntu"

export default Runtime.handler(
  Commands.commands.doctor,
  Effect.fn("cli.doctor")(function* () {
    yield* Effect.promise(run)
  }),
)

const paint = (code: number, text: string) =>
  process.stdout.isTTY && process.env.NO_COLOR === undefined ? `\x1b[${code}m${text}\x1b[0m` : text

const mark = (ok: boolean) => (ok ? paint(32, "✓") : paint(31, "✗"))

const exitCode = async (command: string, args: readonly string[]) =>
  (await Bun.spawn([command, ...args], { stdout: "ignore", stderr: "ignore", stdin: "ignore" })).exitCode

async function run() {
  const binary = (name: string) => {
    const found = Bun.which(name)
    process.stdout.write(`  ${mark(found !== null)} ${name}${found ? `  ${found}` : ""}\n`)
    return found !== null
  }

  process.stdout.write("FarCyse doctor\n\nTools:\n")
  const docker = binary("docker")
  const wsl = binary("wsl")
  tools.forEach(binary)

  const python3 = Bun.which("python3")
  const python = python3 ?? Bun.which("python")
  process.stdout.write("\nPython libraries:\n")
  for (const name of libraries) {
    const ok = python ? (await exitCode(python, ["-c", `import ${name}`])) === 0 : false
    process.stdout.write(
      `  ${mark(ok)} ${name}${python ? `  (${python3 ? "python3" : "python"})` : "  (python3 not found)"}\n`,
    )
  }

  if (docker || !wsl) return
  process.stdout.write(`\nDocker is missing. Install the analysis toolchain inside WSL:\n`)
  process.stdout.write(
    `  wsl -d ${distro} -- apt install -y p7zip-full binwalk tshark libimage-exiftool-perl sleuthkit gdb binutils jq python3 python3-pip\n`,
  )
  process.stdout.write(`  wsl -d ${distro} -- pip3 install pwntools pycryptodome requests volatility3\n`)
  const wslPath = Bun.which("wsl")
  process.stdout.write(`\nTools inside WSL (${distro}):\n`)
  for (const name of tools) {
    const ok = wslPath ? (await exitCode(wslPath, ["-d", distro, "--", "which", name])) === 0 : false
    process.stdout.write(`  ${mark(ok)} ${name}  (wsl)\n`)
  }
}
