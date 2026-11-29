import type { FarCyseSetupState } from "@opencode/client/promise"
import { createStoryFetch, STORY_DIRECTORY } from "@/components-lab/dialog-story-runtime"

export function createFarCyseStoryFetch(): typeof fetch {
  const fallback = createStoryFetch()
  const workspaces = new Map<string, FarCyseSetupState>()
  const blank = { url: "", flagFormat: "", skill: "", lightpanda: "skip" as const }
  let installed = false

  const handler = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init)
    const url = new URL(request.url)
    const prefix = "/api/experimental/farcyse"
    const pathname = url.pathname

    if (pathname === "/api/fs/list" && workspaces.has(url.searchParams.get("path") ?? "")) {
      const directory = url.searchParams.get("location[directory]") ?? STORY_DIRECTORY
      return Response.json({ location: { directory }, data: [] })
    }
    if (!pathname.startsWith(prefix)) return fallback(input, init)

    if (pathname === prefix + "/workspace/mkdir") {
      const { parentDir, name } = await request.json()
      const directory = `${parentDir}/${name}`
      if (workspaces.has(directory) || name === "docs")
        return Response.json({ _tag: "ConflictError", message: "Folder already exists" }, { status: 409 })
      if (name === "..")
        return Response.json(
          { _tag: "InvalidRequestError", message: "Invalid folder name", field: "name" },
          { status: 400 },
        )
      workspaces.set(directory, { exists: false, form: blank })
      return Response.json({ directory })
    }
    if (pathname === prefix + "/setup" && request.method === "GET") {
      return Response.json(workspaces.get(url.searchParams.get("directory") ?? "") ?? { exists: false, form: blank })
    }
    if (pathname === prefix + "/init") {
      const { directory } = await request.json()
      const exists = workspaces.get(directory)?.exists ?? false
      workspaces.set(directory, { exists: true, form: blank })
      return Response.json({ written: exists ? [] : ["farcyse.json"], skipped: exists ? ["farcyse.json"] : [] })
    }
    if (pathname === prefix + "/setup") {
      const { directory, form } = await request.json()
      const { url, flagFormat, skill, lightpanda, token } = form
      if (token !== "fixture-token")
        return Response.json({ _tag: "InvalidRequestError", message: "Missing fixture token" }, { status: 400 })
      const saved = { exists: true, form: { url, flagFormat, skill, lightpanda } }
      workspaces.set(directory, saved)
      return Response.json(saved)
    }
    if (pathname === prefix + "/lightpanda/install") {
      const { runtime } = await request.json()
      if (runtime !== "docker") return new Response(null, { status: 400 })
      installed = true
      return Response.json({ runtime })
    }
    if (pathname === prefix + "/lightpanda")
      return Response.json(
        installed
          ? { installed: true, runtime: "docker", docker: true, wsl: false, state: "already_installed" }
          : { installed: false, docker: true, wsl: false, state: "can_install_via_docker" },
      )
    if (pathname === prefix + "/doctor") {
      const { directory } = await request.json()
      return Response.json({
        summary: [{ label: "Workspace", detail: directory, status: "OK" }],
        checks: [{ name: "workspace", category: "workspace", detail: directory, ok: true }],
      })
    }
    if (pathname === prefix + "/update")
      return Response.json({ type: "npm", installedVersion: "2.7.0", latestVersion: "2.8.0", updateAvailable: true })
    return new Response(null, { status: 404 })
  }

  return Object.assign(handler, { preconnect: globalThis.fetch.preconnect })
}
