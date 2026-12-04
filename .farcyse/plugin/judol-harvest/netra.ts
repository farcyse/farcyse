import { appendFile, mkdir, readFile } from "node:fs/promises"
import path from "node:path"

/**
 * Klien DeepSeek Uncensored lewat Netra Runtime.
 *
 * Handbook Bagian 4.2 menyatakan pemakaian AI bukan opsional: submission tanpa jejak pemakaian dinyatakan
 * tidak lengkap. Karena itu setiap panggilan yang berhasil dicatat ke `ai-log.jsonl`, dan `ai_used` pada
 * claims.json dibangun dari catatan itu — bukan dari teks yang dikarang. Kalau tidak ada catatan, field itu
 * dibiarkan kosong dan tool melaporkan submission belum lengkap.
 *
 * Batas 30 request/menit per key (Bagian 4.1) ditegakkan di sisi klien dengan jendela geser, supaya rangkaian
 * panggilan otomatis tidak menghabiskan kuota tim hanya untuk menerima 429 berulang.
 */

export const endpoint = "https://api.netra.sh/v1"
export const model = "deepseek/deepseek-v4.1-flash:uncensored"
export const maxRequestsPerMinute = 30

export type ChatMessage = { readonly role: "system" | "user" | "assistant"; readonly content: string }

export type Usage = { readonly prompt?: number; readonly completion?: number }

export type UsageEntry = {
  readonly at: string
  readonly model: string
  readonly purpose: string
  readonly prompt?: number
  readonly completion?: number
}

const logName = "ai-log.jsonl"

/**
 * Kunci dibaca dari lingkungan lebih dulu, lalu dari berkas di luar git. Berkas dipakai supaya kunci tidak
 * perlu ditulis ulang di setiap sesi; lokasinya di `.farcyse/artifacts/judol` yang sudah di-gitignore, dan
 * handbook Bagian 4.3 melarang kunci dibagikan ke repo publik.
 */
export async function netraKey(directory: string) {
  const fromEnv = process.env.NETRA_API_KEY?.trim()
  if (fromEnv !== undefined && fromEnv.length > 0) return fromEnv
  const fromFile = await readFile(path.join(directory, ".farcyse/artifacts/judol/netra-key"), "utf8").catch(() => undefined)
  const trimmed = fromFile?.trim()
  return trimmed === undefined || trimmed.length === 0 ? undefined : trimmed
}

const recent: number[] = []

/** Jendela geser 60 detik. Menunggu di sini lebih murah daripada menunggu balasan 429. */
async function reserve() {
  for (;;) {
    const now = Date.now()
    while (recent.length > 0 && now - (recent[0] as number) >= 60_000) recent.shift()
    if (recent.length < maxRequestsPerMinute) {
      recent.push(now)
      return
    }
    const oldest = recent[0] as number
    await new Promise((resolve) => setTimeout(resolve, Math.max(250, 60_000 - (now - oldest) + 100)))
  }
}

export type ChatOptions = {
  readonly purpose: string
  readonly temperature?: number
  readonly maxTokens?: number
  /** Folder workspace, dipakai untuk menyimpan log pemakaian. Tanpa ini, pemakaian tidak tercatat. */
  readonly directory?: string
  readonly timeoutMs?: number
}

export async function chat(
  key: string,
  messages: readonly ChatMessage[],
  options: ChatOptions,
): Promise<{ readonly text: string; readonly usage?: Usage } | { readonly error: string }> {
  // Empat percobaan: 429 bukan penalti menurut handbook, hanya perlu jeda. Kesalahan lain tidak diulang
  // karena mengulang permintaan yang salah bentuk hanya menghabiskan kuota.
  for (let attempt = 0; attempt < 4; attempt++) {
    await reserve()
    const response = await fetch(`${endpoint}/chat/completions`, {
      method: "POST",
      signal: AbortSignal.timeout(options.timeoutMs ?? 120_000),
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model,
        messages,
        temperature: options.temperature ?? 0.2,
        max_tokens: options.maxTokens ?? 2_000,
        stream: false,
      }),
    }).catch((error: unknown) => (error instanceof Error ? error : new Error(String(error))))

    if (response instanceof Error) return { error: response.message }
    if (response.status === 429) {
      const retryAfter = Number.parseFloat(response.headers.get("retry-after") ?? "")
      const wait = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1_000 : 2_000 * 2 ** attempt
      await new Promise((resolve) => setTimeout(resolve, wait))
      continue
    }
    if (!response.ok) {
      const detail = await response.text().catch(() => "")
      return { error: `HTTP ${response.status}${detail.length === 0 ? "" : `: ${detail.slice(0, 300)}`}` }
    }

    const payload: unknown = await response.json().catch(() => undefined)
    const text = completionText(payload)
    if (text === undefined) return { error: "balasan tidak memuat teks pilihan" }
    const usage = usageOf(payload)
    if (options.directory !== undefined) await record(options.directory, { purpose: options.purpose, usage })
    return usage === undefined ? { text } : { text, usage }
  }
  return { error: "429 berulang: kuota 30 RPM masih penuh setelah 4 percobaan. Tunggu satu menit lalu ulangi." }
}

function completionText(payload: unknown) {
  if (typeof payload !== "object" || payload === null) return undefined
  const choices = (payload as { choices?: unknown }).choices
  if (!Array.isArray(choices)) return undefined
  const first = choices[0]
  if (typeof first !== "object" || first === null) return undefined
  const message = (first as { message?: unknown }).message
  if (typeof message !== "object" || message === null) return undefined
  const content = (message as { content?: unknown }).content
  return typeof content === "string" ? content : undefined
}

function usageOf(payload: unknown): Usage | undefined {
  if (typeof payload !== "object" || payload === null) return undefined
  const usage = (payload as { usage?: unknown }).usage
  if (typeof usage !== "object" || usage === null) return undefined
  const prompt = (usage as { prompt_tokens?: unknown }).prompt_tokens
  const completion = (usage as { completion_tokens?: unknown }).completion_tokens
  return {
    ...(typeof prompt === "number" ? { prompt } : {}),
    ...(typeof completion === "number" ? { completion } : {}),
  }
}

async function record(directory: string, entry: { purpose: string; usage?: Usage }) {
  const target = path.join(directory, ".farcyse/artifacts/judol", logName)
  await mkdir(path.dirname(target), { recursive: true })
  const line: UsageEntry = {
    at: new Date().toISOString(),
    model,
    purpose: entry.purpose,
    ...(entry.usage?.prompt === undefined ? {} : { prompt: entry.usage.prompt }),
    ...(entry.usage?.completion === undefined ? {} : { completion: entry.usage.completion }),
  }
  await appendFile(target, `${JSON.stringify(line)}\n`, { mode: 0o600 })
}

/** Isi `ai-log.jsonl`. Baris rusak dilewati supaya satu tulisan gagal tidak mengosongkan seluruh riwayat. */
export async function usageLog(directory: string): Promise<UsageEntry[]> {
  const raw = await readFile(path.join(directory, ".farcyse/artifacts/judol", logName), "utf8").catch(() => undefined)
  if (raw === undefined) return []
  return raw
    .split("\n")
    .flatMap((line) => {
      if (line.trim().length === 0) return []
      const parsed: unknown = JSON.parse(line)
      if (typeof parsed !== "object" || parsed === null) return []
      const entry = parsed as { at?: unknown; model?: unknown; purpose?: unknown }
      if (typeof entry.at !== "string" || typeof entry.model !== "string" || typeof entry.purpose !== "string") return []
      return [parsed as UsageEntry]
    })
}

/**
 * Baris `ai_used` untuk claims.json, dibangun dari log. Menyebut model, kanal, jumlah panggilan, dan bagian
 * pekerjaan yang dibantu AI — bentuk yang diminta handbook Bagian 4.2 butir 2.
 */
export async function aiUsedLines(directory: string) {
  const entries = await usageLog(directory)
  if (entries.length === 0) return []
  const purposes = [...new Set(entries.map((entry) => entry.purpose))]
  const tokens = entries.reduce((sum, entry) => sum + (entry.prompt ?? 0) + (entry.completion ?? 0), 0)
  return [
    `${model} via api.netra.sh — ${entries.length} panggilan${tokens === 0 ? "" : `, ${tokens} token`}; bagian: ${purposes.join(", ")}`,
  ]
}
