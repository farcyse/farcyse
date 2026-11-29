import { For, type ComponentProps } from "solid-js"

export const logoLetters: readonly { x: number; stem: string; shadow?: string }[] = [
  { x: 0, stem: "M0 0H24V6H6V15H21V21H6V36H0Z" },
  { x: 36, stem: "M0 6H24V36H0V18H18V12H0ZM6 24H18V30H6Z", shadow: "M6 27H18V30H6Z" },
  { x: 69, stem: "M0 36V6H24V15H18V12H6V36Z", shadow: "M6 12H18V18H6Z" },
  { x: 105, stem: "M24 9H6V30H24V36H0V0H24Z", shadow: "M6 18H24V30H6Z" },
  { x: 141, stem: "M0 6H6V24H18V6H24V42H0V36H18V30H0Z", shadow: "M6 18H18V24H6Z" },
  { x: 174, stem: "M0 6H24V12H6V18H24V36H0V30H18V24H0Z", shadow: "M6 24H18V30H6Z" },
  { x: 210, stem: "M0 6H24V24H6V30H24V36H0ZM6 12H18V18H6Z", shadow: "M6 24H24V30H6Z" },
]

export const Mark = (props: { class?: string }) => {
  return (
    <svg
      data-component="logo-mark"
      classList={{ [props.class ?? ""]: !!props.class }}
      viewBox="0 0 16 20"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      <path data-slot="logo-logo-mark-shadow" d="M12 16H4V8H12V16Z" fill="var(--icon-weak-base)" />
      <path data-slot="logo-logo-mark-o" d="M12 4H4V16H12V4ZM16 20H0V0H16V20Z" fill="var(--icon-strong-base)" />
    </svg>
  )
}

export const Splash = (props: Pick<ComponentProps<"svg">, "ref" | "class">) => {
  return (
    <svg
      ref={props.ref}
      data-component="logo-splash"
      classList={{ [props.class ?? ""]: !!props.class }}
      viewBox="0 0 80 100"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      <path d="M60 80H20V40H60V80Z" fill="var(--icon-base)" />
      <path d="M60 20H20V80H60V20ZM80 100H0V0H80V100Z" fill="var(--icon-strong-base)" />
    </svg>
  )
}

export const Logo = (props: { class?: string }) => {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 234 42"
      fill="none"
      fill-rule="evenodd"
      aria-hidden="true"
      classList={{ [props.class ?? ""]: !!props.class }}
    >
      <For each={logoLetters}>
        {(letter, index) => (
          <g transform={`translate(${letter.x})`}>
            <path d={letter.shadow} fill="var(--icon-weak-base)" />
            <path d={letter.stem} fill={index() < 3 ? "var(--icon-base)" : "var(--icon-strong-base)"} />
          </g>
        )}
      </For>
    </svg>
  )
}
