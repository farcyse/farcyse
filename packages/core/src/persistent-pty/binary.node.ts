export const available = true

export async function resolveBinary() {
  return process.env.FARCYSE_PTY_BIN || "farcyse-pty"
}
