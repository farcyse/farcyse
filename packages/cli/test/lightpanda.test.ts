import { describe, expect, test } from "bun:test"
import { detectLightpanda, lightpandaMcpServer } from "../src/services/lightpanda"

type Result = { code: number; stdout: string; stderr: string }

function runMap(map: Record<string, Result | ((args: readonly string[]) => Result)>) {
  return async (command: string, args: readonly string[]) => {
    const key = [command, ...args].join(" ")
    const value = map[key]
    if (typeof value === "function") return value(args)
    return value ?? { code: 1, stdout: "", stderr: "missing" }
  }
}

describe("lightpanda detection", () => {
  test("reports already installed from WSL", async () => {
    const original = process.platform
    Object.defineProperty(process, "platform", { value: "win32" })
    try {
      const result = await detectLightpanda(
        runMap({
          "wsl.exe --status": { code: 0, stdout: "Default Distribution: Ubuntu", stderr: "" },
          "docker info": { code: 1, stdout: "", stderr: "no docker" },
          "wsl.exe -- sh -lc command -v 'lightpanda'": { code: 0, stdout: "/home/u/.farcyse/bin/lightpanda\n", stderr: "" },
        }),
      )
      expect(result).toEqual({
        installed: true,
        runtime: "wsl",
        command: ["wsl.exe", "--", "/home/u/.farcyse/bin/lightpanda"],
        path: "/home/u/.farcyse/bin/lightpanda",
        wsl: true,
        docker: false,
        state: "already_installed",
      })
    } finally {
      Object.defineProperty(process, "platform", { value: original })
    }
  })

  test("reports can_install_via_wsl when WSL available but lightpanda missing", async () => {
    const original = process.platform
    Object.defineProperty(process, "platform", { value: "win32" })
    try {
      const result = await detectLightpanda(
        runMap({
          "wsl.exe --status": { code: 0, stdout: "ok", stderr: "" },
          "docker info": { code: 1, stdout: "", stderr: "no docker" },
          "wsl.exe -- sh -lc command -v 'lightpanda'": { code: 1, stdout: "", stderr: "" },
          "wsl.exe -- sh -lc printf %s \"$HOME\"": { code: 0, stdout: "/home/u", stderr: "" },
          "wsl.exe -- test -x /home/u/.farcyse/bin/lightpanda": { code: 1, stdout: "", stderr: "" },
        }),
      )
      expect(result.installed).toBe(false)
      expect(result.wsl).toBe(true)
      expect(result.docker).toBe(false)
      expect(result.state).toBe("can_install_via_wsl")
    } finally {
      Object.defineProperty(process, "platform", { value: original })
    }
  })

  test("reports can_install_via_docker when Docker available but lightpanda missing", async () => {
    const original = process.platform
    Object.defineProperty(process, "platform", { value: "win32" })
    try {
      const result = await detectLightpanda(
        runMap({
          "wsl.exe --status": { code: 1, stdout: "", stderr: "" },
          "wsl.exe --list --quiet": { code: 1, stdout: "", stderr: "" },
          "docker info": { code: 0, stdout: "ok", stderr: "" },
          "docker image inspect lightpanda/browser": { code: 1, stdout: "", stderr: "missing" },
        }),
      )
      expect(result.installed).toBe(false)
      expect(result.wsl).toBe(false)
      expect(result.docker).toBe(true)
      expect(result.state).toBe("can_install_via_docker")
    } finally {
      Object.defineProperty(process, "platform", { value: original })
    }
  })

  test("reports needs_runtime_setup when neither WSL nor Docker available", async () => {
    const original = process.platform
    Object.defineProperty(process, "platform", { value: "win32" })
    try {
      const result = await detectLightpanda(
        runMap({
          "wsl.exe --status": { code: 1, stdout: "", stderr: "" },
          "wsl.exe --list --quiet": { code: 1, stdout: "", stderr: "" },
          "docker info": { code: 1, stdout: "", stderr: "" },
        }),
      )
      expect(result).toEqual({
        installed: false,
        wsl: false,
        docker: false,
        state: "needs_runtime_setup",
      })
    } finally {
      Object.defineProperty(process, "platform", { value: original })
    }
  })

  test("builds MCP config with telemetry disabled and focused tools", () => {
    expect(lightpandaMcpServer("docker")).toEqual({
      type: "local",
      command: [
        "docker",
        "run",
        "-i",
        "--rm",
        "-e",
        "LIGHTPANDA_DISABLE_TELEMETRY=true",
        "lightpanda/browser",
        "mcp",
        "--tools",
        "goto,tree,markdown,click,fill,evaluate",
      ],
      disabled: false,
      protocol: "legacy",
      environment: { LIGHTPANDA_DISABLE_TELEMETRY: "true" },
    })
    expect(lightpandaMcpServer("wsl", ["wsl.exe", "--", "/home/u/.farcyse/bin/lightpanda"]).command[0]).toBe("wsl.exe")
    expect(lightpandaMcpServer("native", ["/usr/bin/lightpanda"]).command[0]).toBe("/usr/bin/lightpanda")
  })
})
