import { useDialog } from "@opencode/ui/context/dialog"
import { lazy, Suspense } from "solid-js"
import { useGlobal } from "@/runtime/server/runtime"
import { ServerConnection } from "@/runtime/server/registry"
import { createProjectSessionActions } from "@/shell/tabs/project-sessions"

const Setup = lazy(() => import("./setup").then((module) => ({ default: module.FarCyseSetupDialog })))

export function useFarCyseSetup() {
  const dialog = useDialog()
  const global = useGlobal()
  const sessions = createProjectSessionActions()

  return (conn: ServerConnection.Any, directory: string) => {
    const api = global.serverCtx(ServerConnection.key(conn))?.sdk.api.experimental.farcyse
    if (!api) return
    void dialog.push(() => (
      <Suspense>
        <Setup api={api} directory={directory} onStart={() => sessions.openProjectNewSession(conn, directory)} />
      </Suspense>
    ))
  }
}
