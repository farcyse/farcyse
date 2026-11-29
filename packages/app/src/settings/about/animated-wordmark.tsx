import { createEffect, createUniqueId, For, on, onCleanup } from "solid-js"
import { createStore } from "solid-js/store"
import { logoLetters } from "@opencode/ui/logo"
import { prefersReducedMotion } from "@opencode/ui/motion"

const target = Array.from(logoLetters.keys())

export function AnimatedWordmark(props: { active: boolean }) {
  const id = createUniqueId()
  const [state, setState] = createStore({ letters: [...target] })
  const timers = new Set<ReturnType<typeof setTimeout>>()

  createEffect(
    on(
      () => props.active,
      (active) => {
        timers.forEach(clearTimeout)
        timers.clear()

        if (!active || prefersReducedMotion()) {
          setState("letters", [...target])

          return
        }

        const starts = target.map(() => target[Math.floor(Math.random() * target.length)])
        const settles = target.map(() => 6 + Math.floor(Math.random() * 8))
        const last = Math.max(...settles)
        setState("letters", starts)

        Array.from({ length: last }, (_, index) => index + 1).forEach((tick) => {
          const timer = setTimeout(() => {
            setState(
              "letters",
              target.map((letter, index) =>
                tick >= settles[index] ? letter : target[Math.floor(Math.random() * target.length)],
              ),
            )
            timers.delete(timer)
          }, tick * 75)

          timers.add(timer)
        })
      },
    ),
  )

  onCleanup(() => timers.forEach(clearTimeout))

  return (
    <svg class="settings-about-wordmark" viewBox="0 0 234 42" role="img" aria-label="FarCyse">
      <defs>
        <For each={logoLetters}>
          {(letter, index) => (
            <symbol id={`${id}-${index()}`} viewBox="0 0 24 42">
              <path class="settings-about-letter-shadow" d={letter.shadow} />
              <path d={letter.stem} fill-rule="evenodd" />
            </symbol>
          )}
        </For>
      </defs>
      <For each={state.letters}>
        {(letter, index) => <use href={`#${id}-${letter}`} x={logoLetters[index()].x} width="24" height="42" />}
      </For>
    </svg>
  )
}
