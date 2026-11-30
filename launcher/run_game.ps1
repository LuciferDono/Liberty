# Liberty: starts the game with the Liberty engine (engines\vnv, `victory.exe play`), watches memory while it runs,
# and scores the session when it ends. The Liberty launcher (launcher\server.py) runs this; it can also be run by hand:
#   powershell -ExecutionPolicy Bypass -File launcher\run_game.ps1 -GameExe <the title's .exe> [options]
#
# Everything this writes goes to %LOCALAPPDATA%\Liberty: runs\<time>_<label>.log (and .mem.csv), metrics\runs.csv,
# saves_backup\<time>_<label> (a copy of the game's saves taken before every start).
param(
    [Parameter(Mandatory = $true)] [string]$GameExe,
    [ValidateSet('series-s', 'series-x')] [string]$Console = 'series-s',
    [ValidateSet('1440', '1080to1440', '4k')] [string]$Res = '1440',
    [ValidateSet('off', 'dlaa', 'quality', 'balanced', 'performance', 'ultraperformance')] [string]$Dlss = 'quality',
    [ValidateRange(0, 6)] [int]$FrameGen = 0,
    [ValidateRange(1, 1000)] [int]$Fps = 1000,
    # native: the mouse turns the camera 1:1; stick: the mouse is played as the right stick.
    [ValidateSet('native', 'stick')] [string]$Mouse = 'native',
    # liberty: E interact, Space jump, F vehicle, Numpad flight keys (see the launcher's Controls page); default: the
    # engine's own stand-in pad keys.
    [ValidateSet('liberty', 'default')] [string]$Keys = 'liberty',
    [ValidateRange(0.1, 10)] [double]$MouseSpeed = 1.0,
    [switch]$InvertY,
    [switch]$Panel,
    [switch]$Windowed,
    [ValidateSet('release', 'diag')] [string]$Build = 'release',
    [string]$Label = 'play',
    # More switches, NAME=VALUE, passed to the engine as they are.
    [string[]]$Set = @(),
    # The game is ended below this much free commit (MB), before Windows runs out of memory.
    [int]$StopFreeCommitMB = 1500
)
$ErrorActionPreference = 'Stop'
$repo = Split-Path $PSScriptRoot -Parent
$engine = Join-Path $repo 'engines\vnv'
$exe = Join-Path $engine "target\$Build\victory.exe"
$data = Join-Path $env:LOCALAPPDATA 'Liberty'
$runs = Join-Path $data 'runs'
New-Item -ItemType Directory -Force $runs | Out-Null
$Label = ($Label -replace '[^A-Za-z0-9_-]', '')
if (-not $Label) { $Label = 'play' }
$log = Join-Path $runs ('{0:yyyyMMdd_HHmm}_{1}.log' -f (Get-Date), $Label)
$mem = [IO.Path]::ChangeExtension($log, '.mem.csv')
if (-not (Test-Path -LiteralPath $exe)) { throw "The Liberty engine is not built: $exe (cd engines\vnv; cargo build --release -p victory)" }
if (-not (Test-Path -LiteralPath $GameExe)) { throw "The game's executable was not found: $GameExe" }
if (Get-Process -Name victory, liberty -ErrorAction SilentlyContinue) { throw 'A game (or a shader warm-up) is already running.' }

# What the engine is told beyond its own defaults (`victory play` applies those).
$switches = [ordered]@{
    VICTORY_MNK = '1'                     # keyboard and mouse play the game
    VICTORY_FRAME_TIMES = '1'             # frame-to-frame times every 5 s (the run's score reads them)
    VICTORY_INPUT_TRACE = '1'             # each change of the buttons the game reads
}
if ($Mouse -eq 'native') {
    $switches.VICTORY_NATIVE_MOUSE = '1'
    # Radians of camera turn per mouse count; the engine's default is 0.0015.
    $switches.VICTORY_MOUSE_SENS = ([double]0.0015 * $MouseSpeed).ToString([Globalization.CultureInfo]::InvariantCulture)
} else {
    $switches.VICTORY_NATIVE_MOUSE = '0'
}
if ($Keys -eq 'liberty') { $switches.VICTORY_LAYOUT = 'liberty' }
if ($InvertY) { $switches.VICTORY_MOUSE_INVERT_Y = '1' }
if ($Panel) { $switches.VICTORY_PANEL = '1' }
if (-not $Windowed) { $switches.VICTORY_FULLSCREEN = '1' }
$sl = Join-Path $engine 'nvidia-sdk\Streamline\bin\x64'
if ($Dlss -ne 'off' -and (Test-Path -LiteralPath (Join-Path $sl 'sl.interposer.dll'))) { $env:VICTORY_STREAMLINE_DIR = $sl }

$arguments = @('play', $GameExe, '--dlss', $Dlss, '--fps', [string]$Fps)
if ($Console -eq 'series-s') { $arguments += '--series-s' } else { $arguments += @('--res', $Res) }
if ($FrameGen -ge 2) { $arguments += @('--framegen', [string]$FrameGen) }
foreach ($k in $switches.Keys) { $arguments += @('--set', "$k=$($switches[$k])") }
foreach ($s in $Set) { if ($s -match '^[A-Z0-9_]+=') { $arguments += @('--set', $s) } }

function Get-Memory($p) {
    $o = Get-CimInstance Win32_OperatingSystem
    $private = 0; $ws = 0
    if ($p -and -not $p.HasExited) {
        $g = Get-Process -Id $p.Id -ErrorAction SilentlyContinue
        if ($g) { $private = [int]($g.PrivateMemorySize64 / 1MB); $ws = [int]($g.WorkingSet64 / 1MB) }
    }
    [pscustomobject]@{ Avail = [int]($o.FreePhysicalMemory / 1024); FreeCommit = [int]($o.FreeVirtualMemory / 1024); Private = $private; WS = $ws }
}

# The game's saves, copied before every start (restore one from the launcher's Saves page, with the game closed).
$saves = Get-ChildItem -Path (Join-Path $env:LOCALAPPDATA 'VIctory\data') -Directory -ErrorAction SilentlyContinue |
    ForEach-Object { Join-Path $_.FullName 'saves' } | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
if ($saves) {
    $backup = Join-Path $data ('saves_backup\{0:yyyyMMdd_HHmmss}_{1}' -f (Get-Date), $Label)
    New-Item -ItemType Directory -Force (Split-Path $backup) | Out-Null
    Copy-Item -LiteralPath $saves -Destination $backup -Recurse
    Write-Host "Saves backed up to $backup"
}

$m = Get-Memory $null
Write-Host ("Liberty: {0} MB of memory free, {1} MB of commit free." -f $m.Avail, $m.FreeCommit)
if ($m.FreeCommit -lt 25000) { Write-Host 'Under 25 GB of commit free: close heavy programs for a smoother game.' -ForegroundColor Yellow }
Write-Host "Starting. Log: $log"

# The engine is started itself, not through cmd.exe (no shell parses the arguments). Each argument is quoted
# by the rules programs split their command line with (CommandLineToArgvW). Its input is an empty file, so it
# never waits for a key; its output and errors go to the log.
function Format-Argument([string]$a) {
    if ($a -and $a -notmatch '[\s"]') { return $a }
    $a = $a -replace '(\\*)"', '$1$1\"'
    $a = $a -replace '(\\+)$', '$1$1'
    return '"' + $a + '"'
}
$argline = ($arguments | ForEach-Object { Format-Argument $_ }) -join ' '
$errors = [IO.Path]::ChangeExtension($log, '.err.log')
$noInput = Join-Path $runs 'no-input.txt'
Set-Content -LiteralPath $noInput -Value $null
$p = Start-Process -FilePath $exe -ArgumentList $argline -PassThru -WindowStyle Hidden -WorkingDirectory $engine `
    -RedirectStandardOutput $log -RedirectStandardError $errors -RedirectStandardInput $noInput
't_s,avail_mb,free_commit_mb,game_private_mb,game_ws_mb' | Out-File $mem -Encoding utf8
$sw = [Diagnostics.Stopwatch]::StartNew(); $game = $null; $printed = 0
try {
    while (-not $p.HasExited) {
        Start-Sleep -Seconds 2
        $t = [int]$sw.Elapsed.TotalSeconds
        if (-not $game) { $game = Get-Process -Name victory -ErrorAction SilentlyContinue | Select-Object -First 1 }
        $m = Get-Memory $game
        ('{0},{1},{2},{3},{4}' -f $t, $m.Avail, $m.FreeCommit, $m.Private, $m.WS) | Out-File $mem -Append -Encoding utf8
        if ($t - $printed -ge 30) {
            $printed = $t
            Write-Host ("{0,5}s  memory free {1} MB  commit free {2} MB  game {3} MB" -f $t, $m.Avail, $m.FreeCommit, $m.Private)
        }
        if ($m.FreeCommit -lt $StopFreeCommitMB) {
            Write-Host ("MEMORY GUARD: {0} MB of commit free. Closing the game before Windows runs out of memory." -f $m.FreeCommit) -ForegroundColor Red
            Add-Content $log ("MEMORY GUARD at {0}s: free commit {1} MB" -f $t, $m.FreeCommit)
            & taskkill /PID $p.Id /T /F *> $null
            break
        }
    }
}
finally {
    Get-Process -Name victory -ErrorAction SilentlyContinue | Stop-Process -Force
    # One log for the scorer: the errors after the output.
    Start-Sleep -Milliseconds 500
    if (Test-Path -LiteralPath $errors) { Get-Content -LiteralPath $errors | Add-Content -LiteralPath $log; Remove-Item -LiteralPath $errors }
}
Write-Host ''
$python = Get-Command python -ErrorAction SilentlyContinue
if ($python) { & $python.Source -I (Join-Path $PSScriptRoot 'score_run.py') $log "$Label $Console" }
