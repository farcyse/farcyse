export const setupSteps = ["init", "lightpanda", "config", "doctor"] as const
export type SetupStep = (typeof setupSteps)[number]

export function transitionSetupStep(step: SetupStep, event: "next" | "back"): SetupStep {
  return setupSteps[setupSteps.indexOf(step) + (event === "next" ? 1 : -1)] ?? step
}
