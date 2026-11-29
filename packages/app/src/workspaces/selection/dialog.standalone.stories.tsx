import { Button } from "@opencode/ui/button"
import { useDialog } from "@opencode/ui/context/dialog"
import { onMount } from "solid-js"
import { createStore } from "solid-js/store"
import { DialogStoryRuntime, STORY_DIRECTORY, STORY_SERVER } from "@/components-lab/dialog-story-runtime"
import { useFarCyseSetup } from "@/farcyse/open-setup"
import { createFarCyseStoryFetch } from "@/farcyse/story-fetch"
import { useTabs } from "@/shell/tabs/tabs"
import { DirectoryPickerDialog } from "./dialog"

function DirectoryPickerStory(props: { mode?: "directory" | "file"; start?: string; farcyse?: boolean }) {
  const dialog = useDialog()
  const openSetup = useFarCyseSetup()
  const tabs = useTabs()
  const draft = () => tabs.store.find((tab) => tab.type === "draft")?.directory

  const [store, setStore] = createStore({ selected: "No path selected" })

  const open = () =>
    void dialog.show(() => (
      <DirectoryPickerDialog
        server={STORY_SERVER}
        location={{ directory: STORY_DIRECTORY }}
        start={props.start ?? STORY_DIRECTORY}
        mode={props.mode}
        allowCreate={props.farcyse}
        onSetup={
          props.farcyse
            ? (directory) => {
                dialog.close()
                setStore("selected", directory)
                openSetup(STORY_SERVER, directory)
              }
            : undefined
        }
        onSelect={(result) => {
          const text = Array.isArray(result) ? result.join(", ") : (result ?? "Cancelled")
          setStore("selected", text)
        }}
      />
    ))

  onMount(open)

  return (
    <div class="flex flex-col items-start gap-3">
      <Button variant="neutral" onClick={open}>
        Open directory picker
      </Button>
      <p role="status">{store.selected}</p>
      {props.farcyse && <p>{draft() ? `Draft workspace ${draft()}` : "No draft"}</p>}
    </div>
  )
}

export default {
  title: "App/Dialogs/Directory Picker",
  id: "app-dialog-directory-picker",
}

export const OpenProject = {
  render: () => (
    <DialogStoryRuntime>
      <DirectoryPickerStory />
    </DialogStoryRuntime>
  ),
}

export const SelectFile = {
  render: () => (
    <DialogStoryRuntime>
      <DirectoryPickerStory mode="file" />
    </DialogStoryRuntime>
  ),
}

export const FarCyseWorkspace = {
  render: () => (
    <DialogStoryRuntime fetch={createFarCyseStoryFetch()}>
      <DirectoryPickerStory farcyse />
    </DialogStoryRuntime>
  ),
}

export const MissingDirectory = {
  render: () => (
    <DialogStoryRuntime>
      <DirectoryPickerStory start={`${STORY_DIRECTORY}/removed-folder`} />
    </DialogStoryRuntime>
  ),
}
