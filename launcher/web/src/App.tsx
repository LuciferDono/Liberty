import { useCallback, useEffect, useState } from "react"
import { toast } from "sonner"
import { Gamepad2, HardDrive, Keyboard, Gauge, MonitorCog, Play, Square, Sparkles, Wrench, FolderOpen, FileText, Check, X } from "lucide-react"
import { act, getState, when, type Settings, type State } from "@/api"
import { Skyline } from "@/Skyline"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Separator } from "@/components/ui/separator"
import { Slider } from "@/components/ui/slider"
import { Switch } from "@/components/ui/switch"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Toaster } from "@/components/ui/sonner"
import { LIBERTY_KEYS, DEFAULT_KEYS } from "@/keys"

type Page = "play" | "graphics" | "controls" | "saves" | "shaders" | "performance" | "setup"
const PAGES: { id: Page; name: string; icon: typeof Play }[] = [
  { id: "play", name: "Play", icon: Gamepad2 },
  { id: "graphics", name: "Graphics", icon: MonitorCog },
  { id: "controls", name: "Controls", icon: Keyboard },
  { id: "saves", name: "Saves", icon: HardDrive },
  { id: "shaders", name: "Shaders", icon: Sparkles },
  { id: "performance", name: "Performance", icon: Gauge },
]

type Set = (change: Partial<Settings>) => void
type Do = (action: string, body?: object) => Promise<void>

export default function App() {
  const [state, setState] = useState<State | null>(null)
  const fromHash = () => (["play", "graphics", "controls", "saves", "shaders", "performance", "setup"].includes(location.hash.slice(1)) ? (location.hash.slice(1) as Page) : null)
  const [page, setPageState] = useState<Page | null>(fromHash)
  const setPage = (p: Page | ((p: Page | null) => Page | null)) =>
    setPageState((old) => {
      const next = typeof p === "function" ? p(old) : p
      if (next && location.hash !== `#${next}`) history.replaceState(null, "", `#${next}`)
      return next
    })
  const [lost, setLost] = useState(false)

  const refresh = useCallback(async () => {
    try {
      const s = await getState()
      setState(s)
      setLost(false)
      setPage((p) => p ?? (s.settings.setup_done ? "play" : "setup"))
    } catch {
      setLost(true)
    }
  }, [])

  useEffect(() => {
    refresh()
    const t = setInterval(refresh, 2000) // also tells the server this window is open
    return () => clearInterval(t)
  }, [refresh])

  const run: Do = async (action, body = {}) => {
    const r = await act(action, body)
    setState(r.state)
    if (action !== "settings") (r.ok ? toast.success : toast.error)(r.message)
  }
  const set: Set = (change) => {
    if (state) setState({ ...state, settings: { ...state.settings, ...change } })
    run("settings", change)
  }

  const busy = state?.running ?? []
  const status = lost ? "The launcher's server stopped. Start Liberty again." : busy.length ? `Running: ${busy.join(", ")}` : "Ready"

  return (
    <div className="flex h-full flex-col">
      <Skyline status={status} />
      <div className="flex min-h-0 flex-1">
        <nav className="flex w-48 shrink-0 flex-col bg-sidebar py-4" aria-label="Pages">
          {PAGES.map(({ id, name, icon: Icon }) => (
            <NavItem key={id} active={page === id} onClick={() => setPage(id)} icon={<Icon className="size-4" />}>{name}</NavItem>
          ))}
          <div className="mt-auto">
            <NavItem active={page === "setup"} onClick={() => setPage("setup")} icon={<Wrench className="size-4" />}>Setup</NavItem>
          </div>
        </nav>
        <main className="min-w-0 flex-1 overflow-y-auto px-10 py-8">
          {!state ? (
            <p className="text-muted-foreground">{lost ? status : "Loading…"}</p>
          ) : (
            <div className="max-w-3xl">
              {page === "play" && <PlayPage state={state} set={set} run={run} />}
              {page === "graphics" && <GraphicsPage s={state.settings} set={set} />}
              {page === "controls" && <ControlsPage s={state.settings} set={set} />}
              {page === "saves" && <SavesPage state={state} run={run} />}
              {page === "shaders" && <ShadersPage state={state} run={run} />}
              {page === "performance" && <PerformancePage state={state} />}
              {page === "setup" && <SetupPage state={state} run={run} go={() => setPage("play")} />}
            </div>
          )}
        </main>
      </div>
      <footer className="flex shrink-0 items-center justify-between bg-ink px-6 py-2 text-xs text-muted-foreground">
        <span>Liberty · GPL-3.0</span>
        {state?.memory.ram_free != null && (
          <span>Memory free: {state.memory.ram_free.toLocaleString()} MB RAM, {state.memory.commit_free?.toLocaleString()} MB commit</span>
        )}
      </footer>
      <Toaster position="bottom-right" theme="dark" />
    </div>
  )
}

function NavItem({ active, onClick, icon, children }: { active: boolean; onClick: () => void; icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <button
      onClick={onClick}
      aria-current={active ? "page" : undefined}
      className={`flex items-center gap-3 border-l-2 px-5 py-2.5 text-left font-heading text-[15px] transition-colors focus-visible:outline-2 focus-visible:outline-ring ${
        active ? "border-primary bg-background text-foreground" : "border-transparent text-sidebar-foreground hover:text-foreground"
      }`}
    >
      {icon}
      {children}
    </button>
  )
}

function Title({ children, lead }: { children: React.ReactNode; lead?: string }) {
  return (
    <div className="mb-7">
      <h2 className="font-heading text-[28px] leading-tight font-semibold">{children}</h2>
      {lead && <p className="mt-1.5 max-w-prose text-sm text-muted-foreground">{lead}</p>}
    </div>
  )
}

function Row({ label, note, children }: { label: string; note?: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[180px_220px_1fr] items-center gap-x-6 py-3">
      <Label>{label}</Label>
      <div>{children}</div>
      <p className="text-xs leading-relaxed text-muted-foreground">{note}</p>
    </div>
  )
}

function Choice<T extends string | number>({ value, items, onChange, disabled }: { value: T; items: [T, string][]; onChange: (v: T) => void; disabled?: boolean }) {
  return (
    <Select
      value={String(value)}
      items={items.map(([v, label]) => ({ value: String(v), label }))}
      onValueChange={(v) => {
        const hit = items.find(([iv]) => String(iv) === v)
        if (hit) onChange(hit[0])
      }}
      disabled={disabled}
    >
      <SelectTrigger className="w-52"><SelectValue /></SelectTrigger>
      <SelectContent>
        {items.map(([v, label]) => (
          <SelectItem key={String(v)} value={String(v)}>{label}</SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

function summary(s: Settings) {
  const parts = [s.console === "series-s" ? "Series S" : `Series X at ${s.res}`]
  parts.push(s.dlss === "off" ? "no DLSS" : `DLSS ${s.dlss}`)
  if (s.dlss !== "off" && s.framegen) parts.push(`frame generation ${s.framegen}x`)
  parts.push(s.mouse === "native" ? "1:1 mouse" : "mouse as a stick")
  parts.push(s.keys === "liberty" ? "Liberty keys" : "engine keys")
  parts.push(s.windowed ? "in a window" : "full screen")
  return parts.join(", ") + "."
}

function PlayPage({ state, set, run }: { state: State; set: Set; run: Do }) {
  const s = state.settings
  const busy = state.running.length > 0
  const last = state.runs[0]
  const missing = state.checks.filter((c) => !c.ok && c.name !== "NVIDIA DLSS files" && c.name !== "25 GB of memory free")
  return (
    <>
      <Title>Ready to play</Title>
      <p className="mb-8 text-[15px]">{summary(s)}</p>
      <div className="flex items-center gap-3">
        <Button
          size="lg"
          className="h-14 px-14 font-heading text-2xl font-semibold [font-stretch:condensed]"
          disabled={busy || missing.length > 0}
          onClick={() => run("play")}
        >
          <Play className="size-5 fill-current" /> Play
        </Button>
        <Button variant="outline" disabled={!busy} onClick={() => run("stop")}><Square className="size-4" /> Stop game</Button>
        <Button variant="ghost" onClick={() => run("open", { what: "log" })}><FileText className="size-4" /> Last log</Button>
      </div>
      {missing.length > 0 && (
        <p className="mt-4 text-sm text-destructive">Before playing: {missing.map((c) => c.name.toLowerCase()).join(", ")}. See Setup.</p>
      )}
      <Separator className="my-8" />
      <Row label="Session name" note="Names this session's log and its row under Performance.">
        <input
          className="h-8 w-52 rounded-md border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
          defaultValue={s.label}
          onBlur={(e) => e.target.value !== s.label && set({ label: e.target.value })}
        />
      </Row>
      {last && (
        <div className="mt-6">
          <h3 className="mb-3 font-heading text-lg">Last session · {last.label}</h3>
          <div className="grid grid-cols-4 gap-3">
            <Stat value={last.fps} unit="fps" label="frames drawn" />
            <Stat value={last.fg_shown_fps || "–"} unit="fps" label="shown with frame generation" />
            <Stat value={last.ft_over250 || "–"} unit="" label="freezes over 250 ms" />
            <Stat value={last.min_free_commit_mb ? `${Math.round(+last.min_free_commit_mb / 1024)}` : "–"} unit="GB" label="least memory free" />
          </div>
        </div>
      )}
      <p className="mt-8 max-w-prose text-xs text-muted-foreground">
        A console opens beside the game: it shows memory every 30 seconds, closes the game before Windows runs out of memory,
        and scores the session when the game closes. F1 in the game opens the engine's own settings; F3 the stats panel.
      </p>
    </>
  )
}

function Stat({ value, unit, label }: { value: string; unit: string; label: string }) {
  return (
    <div className="rounded-lg bg-card px-4 py-3">
      <p className="font-heading text-2xl tabular-nums">{value}<span className="ml-1 text-sm text-muted-foreground">{unit}</span></p>
      <p className="mt-0.5 text-xs text-muted-foreground">{label}</p>
    </div>
  )
}

function GraphicsPage({ s, set }: { s: Settings; set: Set }) {
  return (
    <>
      <Title lead="Changes apply the next time you press Play.">Graphics</Title>
      <Row label="Console" note="Series S draws a lighter scene and runs faster. Series X is sharper and about 1.5x the work.">
        <Choice value={s.console} items={[["series-s", "Series S"], ["series-x", "Series X"]]} onChange={(console) => set({ console })} />
      </Row>
      <Row label="Series X picture" note="1080 shown at 1440 is lighter than 1440. 4K is the game's own output.">
        <Choice value={s.res} disabled={s.console !== "series-x"} items={[["1440", "1440"], ["1080to1440", "1080 shown at 1440"], ["4k", "4K"]]} onChange={(res) => set({ res })} />
      </Row>
      <Row label="DLSS" note="NVIDIA's upscaling instead of the game's own. Quality is the sharpest of the fast modes.">
        <Choice value={s.dlss} items={[["quality", "Quality"], ["balanced", "Balanced"], ["performance", "Performance"], ["ultraperformance", "Ultra performance"], ["dlaa", "DLAA (native)"], ["off", "Off"]]} onChange={(dlss) => set({ dlss })} />
      </Row>
      <Row label="Frame generation" note="Frames shown for each frame drawn. Smoother to look at; the game still reacts at the drawn rate, and it takes graphics memory.">
        <Choice value={s.framegen} disabled={s.dlss === "off"} items={[[0, "Off"], [2, "2x"], [3, "3x"], [4, "4x"]]} onChange={(framegen) => set({ framegen })} />
      </Row>
      <Row label="Frame rate cap" note="No cap draws as fast as it can.">
        <Choice value={s.fps} items={[[1000, "No cap"], [120, "120"], [60, "60"], [30, "30"]]} onChange={(fps) => set({ fps })} />
      </Row>
      <Row label="Full screen" note="Off plays in a window. Alt+Enter switches while playing.">
        <Switch checked={!s.windowed} onCheckedChange={(on) => set({ windowed: !on })} />
      </Row>
      <Row label="Stats panel" note="Frame rate, frame time, CPU and graphics card load, memory, top left. F3 toggles it in the game.">
        <Switch checked={s.panel} onCheckedChange={(panel) => set({ panel })} />
      </Row>
      <Row label="Engine build" note="Diagnostics logs a memory map and runs slower; use it only to investigate a problem.">
        <Choice value={s.build} items={[["release", "Release"], ["diag", "Diagnostics"]]} onChange={(build) => set({ build })} />
      </Row>
    </>
  )
}

function ControlsPage({ s, set }: { s: Settings; set: Set }) {
  const table = s.keys === "liberty" ? LIBERTY_KEYS : DEFAULT_KEYS
  return (
    <>
      <Title lead="Keyboard and mouse. Both key layouts work with either mouse mode.">Controls</Title>
      <Row label="Mouse" note="1:1 turns the camera directly with the mouse, aiming included; the cursor frees itself in menus and maps. As a stick, the mouse is played as the right stick (capped at the game's top turn speed).">
        <Choice value={s.mouse} items={[["native", "1:1 camera (recommended)"], ["stick", "As a stick"]]} onChange={(mouse) => set({ mouse })} />
      </Row>
      <Row label="Mouse speed" note={`${s.mouse_speed.toFixed(2)}x. In the game, [ and ] step it by 15%.`}>
        <Slider
          className="w-52"
          min={0.25}
          max={4}
          step={0.05}
          value={s.mouse_speed}
          onValueChange={(v) => set({ mouse_speed: Array.isArray(v) ? v[0] : v })}
        />
      </Row>
      <Row label="Invert vertical look">
        <Switch checked={s.invert_y} onCheckedChange={(invert_y) => set({ invert_y })} />
      </Row>
      <Row label="Keys" note="Liberty: E interacts, Space jumps, Numpad flies aircraft. Engine: the engine's own layout.">
        <Choice value={s.keys} items={[["liberty", "Liberty"], ["default", "Engine"]]} onChange={(keys) => set({ keys })} />
      </Row>
      <Table className="mt-6">
        <TableHeader>
          <TableRow><TableHead className="w-56">Action</TableHead><TableHead>Key</TableHead></TableRow>
        </TableHeader>
        <TableBody>
          {table.map(([action, key]) => (
            <TableRow key={action}><TableCell className="text-muted-foreground">{action}</TableCell><TableCell>{key}</TableCell></TableRow>
          ))}
        </TableBody>
      </Table>
      <p className="mt-4 text-xs text-muted-foreground">Driving is detected by itself: in a driver's seat W and S are throttle and brake. F9 frees or captures the mouse; F8 turns the vehicle camera's auto-centre on or off.</p>
    </>
  )
}

function SavesPage({ state, run }: { state: State; run: Do }) {
  const [restore, setRestore] = useState<string | null>(null)
  return (
    <>
      <Title lead="The game saves at its own checkpoints and missions, not when you quit. Liberty copies your saves before every session.">Saves</Title>
      <p className="mb-5 text-[15px]">
        {state.saves ? `Your saves: ${state.saves.files} files, ${state.saves.kb} KB, last written ${when(state.saves.newest)}.` : "No saves yet. The game makes them at its first checkpoint."}
      </p>
      <div className="mb-6 flex gap-2">
        <Button variant="secondary" onClick={() => run("backup")}>Back up now</Button>
        <Button variant="ghost" onClick={() => run("open", { what: "saves" })}><FolderOpen className="size-4" /> Saves folder</Button>
        <Button variant="ghost" onClick={() => run("open", { what: "backups" })}><FolderOpen className="size-4" /> Backups folder</Button>
      </div>
      {state.backups.length === 0 ? (
        <p className="text-sm text-muted-foreground">No backups yet. One is made each time you press Play.</p>
      ) : (
        <Table>
          <TableHeader><TableRow><TableHead>Backup</TableHead><TableHead>Newest save inside</TableHead><TableHead className="text-right">Files</TableHead><TableHead /></TableRow></TableHeader>
          <TableBody>
            {state.backups.map((b) => (
              <TableRow key={b.name}>
                <TableCell className="font-mono text-xs">{b.name}</TableCell>
                <TableCell>{when(b.newest)}</TableCell>
                <TableCell className="text-right tabular-nums">{b.files}</TableCell>
                <TableCell className="text-right">
                  <Button size="sm" variant="outline" disabled={state.running.length > 0} onClick={() => setRestore(b.name)}>Restore</Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      <AlertDialog open={restore !== null} onOpenChange={(open) => !open && setRestore(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Restore this backup?</AlertDialogTitle>
            <AlertDialogDescription>{restore} replaces your saves. Your current saves are backed up first, so nothing is lost.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep my saves</AlertDialogCancel>
            <AlertDialogAction onClick={() => { run("restore", { name: restore }); setRestore(null) }}>Restore backup</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

function ShadersPage({ state, run }: { state: State; run: Do }) {
  return (
    <>
      <Title lead="Warming builds every shader and graphics pipeline ahead of time, so the game does not stop to make them while you play. About 20 minutes the first time and a few minutes after an engine update; finished work is skipped. The game cannot run meanwhile.">Shaders</Title>
      <p className="mb-5 text-[15px]">
        {!state.warmed
          ? "Not warmed yet. Warm before your first session to avoid stutter."
          : state.warm_current
            ? `Warmed for this engine build, ${when(state.warmed)}.`
            : `The engine was updated after the last warm-up (${when(state.warmed)}). Warm again before playing.`}
      </p>
      <Button variant="secondary" disabled={state.running.length > 0} onClick={() => run("warm")}><Sparkles className="size-4" /> Warm shaders</Button>
    </>
  )
}

function PerformancePage({ state }: { state: State }) {
  return (
    <>
      <Title lead="Each session is scored when the game closes. Newest first.">Performance</Title>
      {state.runs.length === 0 ? (
        <p className="text-sm text-muted-foreground">No sessions yet. Play one and it appears here.</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Session</TableHead><TableHead className="text-right">fps</TableHead><TableHead className="text-right">ms a frame</TableHead>
              <TableHead className="text-right">Shown fps</TableHead><TableHead className="text-right">Slowest 1% (ms)</TableHead>
              <TableHead className="text-right">Freezes</TableHead><TableHead className="text-right">Least free (MB)</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {state.runs.map((r, i) => (
              <TableRow key={`${r.log}-${i}`}>
                <TableCell>{r.label}</TableCell>
                {[r.fps, r.frame_ms, r.fg_shown_fps, r.ft_p99, r.ft_over250, r.min_free_commit_mb].map((v, j) => (
                  <TableCell key={j} className="text-right tabular-nums">{v || "–"}</TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      <p className="mt-4 max-w-prose text-xs text-muted-foreground">Freezes are frames over 250 ms. Least free is the least commit memory left during the session; below 1,500 MB Liberty closes the game.</p>
    </>
  )
}

const PRESET_TEXT: Record<string, [string, string]> = {
  recommended: ["Recommended", "Series S scene, DLSS quality, no frame generation: the steadiest feel on an 8 GB card."],
  smooth: ["Smoother picture", "As recommended, with 3x frame generation. Looks smoother; uses more graphics memory."],
  sharp: ["Sharper picture", "Series X scene at 1080 shown at 1440, DLSS balanced, 3x frame generation. Heaviest."],
}

function SetupPage({ state, run, go }: { state: State; run: Do; go: () => void }) {
  const s = state.settings
  return (
    <>
      <Title lead="Liberty checks what it needs. Anything missing has one step beside it.">Setup</Title>
      <ul className="mb-6 space-y-2.5">
        {state.checks.map((c) => (
          <li key={c.name} className="flex items-start gap-3 text-[15px]">
            {c.ok ? <Check className="mt-0.5 size-4 shrink-0 text-ok" /> : <X className="mt-0.5 size-4 shrink-0 text-destructive" />}
            <span>{c.name}</span>
            {!c.ok && <span className="text-sm text-muted-foreground">{c.fix}</span>}
          </li>
        ))}
      </ul>
      <div className="mb-10 flex items-center gap-3">
        <Button variant="secondary" onClick={() => run("pick-game")}><FolderOpen className="size-4" /> Choose the game's executable</Button>
        {s.game_exe && <Badge variant="outline" className="max-w-md truncate font-mono">{s.game_exe}</Badge>}
      </div>
      <h3 className="mb-4 font-heading text-lg">Pick how to start</h3>
      <div className="grid grid-cols-3 gap-3">
        {Object.keys(state.presets).map((name) => (
          <button
            key={name}
            onClick={async () => { await run("preset", { name }); go() }}
            className="rounded-lg bg-card p-4 text-left transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
          >
            <p className="font-heading text-[17px]">{PRESET_TEXT[name]?.[0] ?? name}</p>
            <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">{PRESET_TEXT[name]?.[1]}</p>
          </button>
        ))}
      </div>
      <p className="mt-4 text-xs text-muted-foreground">Every choice can be changed later under Graphics and Controls.</p>
    </>
  )
}
