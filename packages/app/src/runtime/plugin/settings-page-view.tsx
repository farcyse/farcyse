import { For, Show } from "solid-js"
import { SettingsPanel } from "@/settings/navigation"
import { useSettingsSurface } from "@/settings/surface"
import { Contribution } from "./render"

/** One settings panel per plugin page; the tab value is the SettingsPage id. */
export function PluginSettingsPages(props: { omit?: string }) {
  const surface = useSettingsSurface()

  return (
    <For each={surface.plugins.pages().filter((item) => item.value.id !== props.omit)}>
      {(item) => (
        <SettingsPanel value={item.value.id}>
          <PluginPage item={item} />
        </SettingsPanel>
      )}
    </For>
  )
}

type PageItem = ReturnType<ReturnType<typeof useSettingsSurface>["plugins"]["pages"]>[number]

function PluginPage(props: { item: PageItem }) {
  const surface = useSettingsSurface()
  return (
    <Contribution plugin={props.item.plugin}>
      {() =>
        props.item.value.render({
          get target() {
            const view = surface.view()
            return view.tab === props.item.value.id ? view.target : undefined
          },
        })
      }
    </Contribution>
  )
}

export function PluginSettingsPageContent(props: { id: string }) {
  const surface = useSettingsSurface()
  return (
    <Show when={surface.plugins.pages().find((item) => item.value.id === props.id)} keyed>
      {(item) => <PluginPage item={item} />}
    </Show>
  )
}

/**
 * Plugin sections on a host settings page, in contribution order; with `section`, the plugin rows placed in
 * that host section, rendered where the host lists them.
 */
export function PluginSettingsSections(props: { page: "general" | "servers"; section?: "general" }) {
  const surface = useSettingsSurface()

  return (
    <For each={surface.plugins.sections(props.page, props.section)}>
      {(item) => (
        <Contribution plugin={item.plugin}>
          {() =>
            item.value.render({
              get target() {
                return surface.view().target
              },
            })
          }
        </Contribution>
      )}
    </For>
  )
}
