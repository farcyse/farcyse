export type SetupForm = {
  url: string
  token: string
  flagFormat: string
  skill: string
}

export type DoctorSummary = {
  label: string
  status: "OK" | "WARN" | "FAIL"
  detail: string
}

export type KickoffOptions = {
  localReadiness: boolean
  publicRules: boolean
  autoWatch: boolean
  autoSync: boolean
  autoSubmit: boolean
  autoWriteup: boolean
}

export const kickoffDefaults: KickoffOptions = {
  localReadiness: true,
  publicRules: true,
  autoWatch: true,
  autoSync: true,
  autoSubmit: true,
  autoWriteup: false,
}

export const SetupDialogKey = Symbol("setup")

export type SetupWizard = {
  startupDirectory?: string
  load: (directory: string) => Promise<{ exists: boolean; form: SetupForm; kickoff?: KickoffOptions }>
  initialize: (directory: string) => Promise<void>
  save: (directory: string, form: SetupForm) => Promise<void>
  doctor: (directory: string) => Promise<DoctorSummary[]>
  kickoff: (directory: string, options: KickoffOptions) => Promise<string>
}

export function setupStart(exists: boolean) {
  return exists ? "config" : "init"
}

export type SetupStep = "init" | "config" | "doctor" | "report" | "kickoff" | "closed"

const transitions = {
  init: { next: "config", skip: "closed" },
  config: { next: "doctor", skip: "doctor" },
  doctor: { next: "report", skip: "kickoff" },
  report: { next: "kickoff", skip: "closed" },
  kickoff: { next: "closed", skip: "closed" },
  closed: { next: "closed", skip: "closed" },
} satisfies Record<SetupStep, { next: SetupStep; skip: SetupStep }>

export function setupTransition(step: SetupStep, action: "next" | "skip"): SetupStep {
  return transitions[step][action]
}

export function setupBack(
  step: SetupStep,
  start: ReturnType<typeof setupStart>,
  hasReport: boolean,
): SetupStep | undefined {
  if (step === "config" && start === "init") return "init"
  if (step === "doctor" || step === "report") return "config"
  if (step === "kickoff") return hasReport ? "report" : "doctor"
}
