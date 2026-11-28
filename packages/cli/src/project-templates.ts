import { readFileSync } from "node:fs"
import path from "node:path"

declare const FARCYSE_PROJECT_TEMPLATES: Record<string, string> | undefined

// Both release builds embed these files. Running from source reads the same originals.
export function projectTemplates(): Record<string, string> {
  if (typeof FARCYSE_PROJECT_TEMPLATES !== "undefined") return FARCYSE_PROJECT_TEMPLATES
  const root = path.resolve(import.meta.dirname, "../../..")
  const names = [
    "farcyse.json",
    "docker/Dockerfile.kali",
    "docker-compose.kali.yml",
    "docker/kali_tmux.py",
    "scripts/farcyse_sync_ctfd.py",
    ".farcyse/skills/web-playbook/SKILL.md",
    ".farcyse/skills/crypto-playbook/SKILL.md",
    ".farcyse/skills/pwn-rev-playbook/SKILL.md",
    ".farcyse/skills/forensics-misc-playbook/SKILL.md",
    ".farcyse/skills/writeup-n0v4/SKILL.md",
    ".farcyse/skills/client-side-flag/SKILL.md",
  ]
  return Object.fromEntries(names.map((name) => [name, readFileSync(path.join(root, name), "utf8")]))
}
