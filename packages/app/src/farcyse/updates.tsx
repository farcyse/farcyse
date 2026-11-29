import type { FarCyseNpmUpdate } from "@opencode/client/promise"
import { Button } from "@opencode/ui/button"
import { onMount, Show } from "solid-js"
import { useLanguage } from "@/runtime/i18n/language"
import { useServerSDK } from "@/runtime/server/client"
import { createFarCyseRequest } from "./request"
import { RequestError } from "./status"

export function FarCyseServerUpdates() {
  const language = useLanguage()
  const sdk = useServerSDK()
  const check = createFarCyseRequest<FarCyseNpmUpdate>()
  const run = () => void check.run((signal) => sdk.api.experimental.farcyse.update({ signal }))
  onMount(run)

  return (
    <div class="settings-tab-body">
      <section class="settings-section">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h3 class="settings-extension-heading text-13-medium">{language.t("farcyse.update.title")}</h3>
          <Button variant="neutral" disabled={check.view().pending} onClick={run}>
            {language.t("farcyse.update.check")}
          </Button>
        </div>
        <Show when={check.view().pending}>
          <p role="status">{language.t("farcyse.update.checking")}</p>
        </Show>
        <RequestError error={check.view().error} />
        <Show when={check.view().result} keyed>
          {(result) => (
            <div class="grid gap-2 text-13-regular" role="status">
              <dl class="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-x-3 gap-y-1">
                <dt>{language.t("farcyse.update.installed")}</dt>
                <dd class="break-words">
                  <bdi>{result.installedVersion}</bdi>
                </dd>
                <dt>{language.t("farcyse.update.latest")}</dt>
                <dd class="break-words">
                  <bdi>{result.latestVersion ?? language.t("farcyse.update.unknown")}</bdi>
                </dd>
              </dl>
              <p class="text-v2-text-text-muted">
                {language.t(
                  !result.latestVersion
                    ? "farcyse.update.npmUnavailable"
                    : result.updateAvailable
                      ? "farcyse.update.available"
                      : "farcyse.update.current",
                )}
              </p>
            </div>
          )}
        </Show>
      </section>
    </div>
  )
}
