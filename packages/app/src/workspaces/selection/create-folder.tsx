import { Button } from "@opencode/ui/button"
import { useDialog } from "@opencode/ui/context/dialog"
import { Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitle } from "@opencode/ui/dialog"
import { TextInput } from "@opencode/ui/text-input"
import { createSignal, createUniqueId } from "solid-js"
import { createFarCyseRequest, type FarCyseApi } from "@/farcyse/request"
import { RequestError } from "@/farcyse/status"
import { useLanguage } from "@/runtime/i18n/language"

export function CreateFolderDialog(props: {
  api: FarCyseApi
  parentDir: string
  onCreated: (directory: string) => void
}) {
  const language = useLanguage()
  const dialog = useDialog()
  const id = createUniqueId()
  const [name, setName] = createSignal("")
  const create = createFarCyseRequest<{ directory: string }>()

  function submit(event: SubmitEvent) {
    event.preventDefault()
    void create
      .run((signal) => props.api.workspace.mkdir({ parentDir: props.parentDir, name: name() }, { signal }))
      .then((result) => {
        if (!result || dialog.closing) return
        dialog.close()
        props.onCreated(result.directory)
      })
  }

  return (
    <Dialog preventBackdropDismiss={create.view().pending}>
      <DialogHeader hideClose={create.view().pending}>
        <DialogTitle>{language.t("farcyse.folder.new")}</DialogTitle>
      </DialogHeader>
      <DialogBody class="grid gap-3">
        <p class="break-words text-13-regular text-v2-text-text-muted">
          {language.t("farcyse.folder.parent", { directory: props.parentDir })}
        </p>
        <form id={id + "-form"} class="grid gap-1" onSubmit={submit}>
          <label for={id + "-name"}>{language.t("farcyse.folder.name")}</label>
          <TextInput
            id={id + "-name"}
            value={name()}
            appearance="large"
            autocomplete="off"
            autofocus
            required
            invalid={!!create.view().error}
            aria-describedby={create.view().error ? id + "-error" : undefined}
            disabled={create.view().pending}
            onInput={(event) => {
              setName(event.currentTarget.value)
              if (create.view().error) create.reset()
            }}
          />
        </form>
        <RequestError folder id={id + "-error"} error={create.view().error} />
      </DialogBody>
      <DialogFooter>
        <Button variant="neutral" disabled={create.view().pending} onClick={() => dialog.close()}>
          {language.t("common.cancel")}
        </Button>
        <Button variant="contrast" type="submit" form={id + "-form"} disabled={!name().trim() || create.view().pending}>
          {language.t(create.view().pending ? "farcyse.folder.creating" : "farcyse.folder.create")}
        </Button>
      </DialogFooter>
    </Dialog>
  )
}
