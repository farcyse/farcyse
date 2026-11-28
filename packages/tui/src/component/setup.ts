export type LightpandaRuntime = "wsl" | "docker" | "native"

export type LightpandaDetection = {
  installed: boolean
  runtime?: LightpandaRuntime
  command?: string[]
  path?: string
  wsl: boolean
  docker: boolean
  state: "already_installed" | "can_install_via_wsl" | "can_install_via_docker" | "needs_runtime_setup"
}

export type SetupForm = {
  url: string
  token: string
  flagFormat: string
  skill: string
  lightpanda: "skip" | LightpandaRuntime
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
  lightpanda?: {
    detect: () => Promise<LightpandaDetection>
    install: (runtime: "wsl" | "docker" | "native") => Promise<{ runtime: LightpandaRuntime; command?: string[]; path?: string }>
  }
}

export function setupStart(exists: boolean) {
  return exists ? "config" : "init"
}

export type SetupStep = "init" | "lightpanda" | "config" | "doctor" | "report" | "kickoff" | "closed"

const transitions = {
  init: { next: "lightpanda", skip: "closed" },
  lightpanda: { next: "config", skip: "config" },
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
  if (step === "lightpanda" && start === "init") return "init"
  if (step === "config") return start === "init" ? "lightpanda" : undefined
  if (step === "doctor" || step === "report") return "config"
  if (step === "kickoff") return hasReport ? "report" : "doctor"
}
