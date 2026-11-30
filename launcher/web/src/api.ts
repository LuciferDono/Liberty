// The launcher's server (launcher/server.py): its state, and the actions it runs.

export type Settings = {
  game_exe: string
  console: "series-s" | "series-x"
  res: "1440" | "1080to1440" | "4k"
  dlss: "off" | "dlaa" | "quality" | "balanced" | "performance" | "ultraperformance"
  framegen: 0 | 2 | 3 | 4
  fps: 30 | 60 | 120 | 1000
  windowed: boolean
  panel: boolean
  build: "release" | "diag"
  mouse: "native" | "stick"
  keys: "liberty" | "default"
  mouse_speed: number
  invert_y: boolean
  label: string
  setup_done: boolean
}

export type Check = { name: string; ok: boolean; fix: string }
export type Folder = { files: number; kb: number; newest: number }
export type Run = Record<"label" | "fps" | "frame_ms" | "fg_shown_fps" | "ft_p99" | "ft_over250" | "min_free_commit_mb" | "log", string>

export type State = {
  settings: Settings
  presets: Record<string, Partial<Settings>>
  checks: Check[]
  memory: { ram_free: number | null; commit_free: number | null; ram_total: number | null }
  running: string[]
  saves: (Folder & { path: string }) | null
  backups: (Folder & { name: string })[]
  warmed: number | null
  warm_current: boolean
  runs: Run[]
}

// The key the launcher's server gave this window (its address, ?key=...): every API request carries it.
const key = new URLSearchParams(location.search).get("key") ?? ""

export async function getState(): Promise<State> {
  const r = await fetch("/api/state", { cache: "no-store", headers: { "X-Liberty-Token": key } })
  if (!r.ok) throw new Error(`The launcher's server answered ${r.status}`)
  return r.json()
}

export type Reply = { ok: boolean; message: string; state: State }

export async function act(action: string, body: object = {}): Promise<Reply> {
  const r = await fetch(`/api/${action}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Liberty-Token": key },
    body: JSON.stringify(body),
  })
  return r.json()
}

export function when(seconds: number | null | undefined): string {
  if (!seconds) return "never"
  return new Date(seconds * 1000).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })
}
