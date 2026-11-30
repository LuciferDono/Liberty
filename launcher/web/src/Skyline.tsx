// The header: a city at dusk under the wordmark. The same skyline every start (a fixed seed).

function towers(width: number, height: number) {
  let seed = 7
  const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646
  const buildings: { x: number; top: number; w: number }[] = []
  const windows: { x: number; y: number }[] = []
  for (let x = 0; x < width; ) {
    const w = 26 + Math.floor(rnd() * 32)
    const tall = x < 460 ? 10 : 96 // low under the wordmark
    const top = height - ((x < 460 ? 8 : 16) + Math.floor(rnd() * tall))
    buildings.push({ x, top, w })
    for (let y = top + 10; y < height - 6; y += 11)
      for (let wx = x + 6; wx < x + w - 6; wx += 9) if (rnd() < 0.15) windows.push({ x: wx, y })
    x += w + [0, 0, 2, 4][Math.floor(rnd() * 4)]
  }
  return { buildings, windows }
}

const W = 1600
const H = 132
const { buildings, windows } = towers(W, H)

export function Skyline({ status }: { status: string }) {
  return (
    <header className="relative h-[132px] shrink-0 overflow-hidden select-none">
      <svg className="absolute inset-0 h-full w-full" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="xMinYMax slice" aria-hidden>
        <defs>
          <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#21123d" />
            <stop offset="0.35" stopColor="#4a1a5e" />
            <stop offset="0.65" stopColor="#b23a6e" />
            <stop offset="0.85" stopColor="#f0687a" />
            <stop offset="1" stopColor="#ffb347" />
          </linearGradient>
        </defs>
        <rect width={W} height={H} fill="url(#sky)" />
        <circle cx={W - 300} cy={H + 6} r={70} fill="#ffb347" />
        {buildings.map((b) => (
          <rect key={b.x} x={b.x} y={b.top} width={b.w} height={H - b.top} fill="#140b26" />
        ))}
        {windows.map((w) => (
          <rect key={`${w.x}-${w.y}`} x={w.x} y={w.y} width={3} height={4} fill="#ffd27a" />
        ))}
      </svg>
      <div className="relative flex h-full items-start justify-between px-8 pt-5">
        <div>
          <h1 className="font-heading text-[44px] leading-none font-semibold tracking-tight text-foreground [font-stretch:condensed]">Liberty</h1>
          <p className="mt-1.5 text-sm text-[#fbe3f0]">Your own copy, running natively</p>
        </div>
        <p className="rounded-full bg-ink/60 px-3 py-1 text-xs text-[#fbe3f0] backdrop-blur-sm" aria-live="polite">
          {status}
        </p>
      </div>
    </header>
  )
}
