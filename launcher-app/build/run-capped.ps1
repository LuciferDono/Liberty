# Runs a command under a hard memory cap (a Windows job object) and prints how it went.
#   powershell -NoProfile -ExecutionPolicy Bypass -File run-capped.ps1 -CapGB 16 [-WorkDir <dir>] -Exe <exe> [-ArgLine "<already quoted arguments>"]
# Windows PowerShell 5.1 rejects a bare '--' ("parameter name '' is ambiguous"), so the command comes
# This script puts ITSELF in the job, then starts the command as its child, so the child
# (and anything it starts) is inside the same job. The child shares this process's output.
# Last lines printed:  peak=<GB committed at most>   exit=<exit code>
param([int]$CapGB, [string]$WorkDir = '', [string]$Exe = '', [string]$ArgLine = '')
$ErrorActionPreference = 'Stop'
if (-not $Exe) { throw 'no command given' }
if ($CapGB -lt 1) { throw 'CapGB must be 1 or more' }

Add-Type -TypeDefinition @'
using System; using System.ComponentModel; using System.Runtime.InteropServices;
public static class JobCap {
    [StructLayout(LayoutKind.Sequential)] struct Basic { public long UserTime, JobUserTime; public uint Flags; public UIntPtr MinWs, MaxWs; public uint ActiveProcs; public UIntPtr Affinity; public uint Priority, Scheduling; }
    [StructLayout(LayoutKind.Sequential)] struct Io { public ulong R, W, O, RB, WB, OB; }
    [StructLayout(LayoutKind.Sequential)] struct Ext { public Basic B; public Io I; public UIntPtr ProcMem, JobMem, PeakProcMem, PeakJobMem; }
    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr CreateJobObject(IntPtr a, string n);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr j, int c, ref Ext i, int l);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool QueryInformationJobObject(IntPtr j, int c, out Ext i, int l, IntPtr r);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr j, IntPtr p);
    [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
    static IntPtr job;
    public static void Cap(ulong bytes) {
        job = CreateJobObject(IntPtr.Zero, null);
        if (job == IntPtr.Zero) throw new Win32Exception();
        var e = new Ext(); e.B.Flags = 0x200; e.JobMem = new UIntPtr(bytes);  // JOB_OBJECT_LIMIT_JOB_MEMORY
        if (!SetInformationJobObject(job, 9, ref e, Marshal.SizeOf(typeof(Ext)))) throw new Win32Exception();  // JobObjectExtendedLimitInformation
        if (!AssignProcessToJobObject(job, GetCurrentProcess())) throw new Win32Exception();
    }
    public static ulong PeakBytes() {
        Ext e; return QueryInformationJobObject(job, 9, out e, Marshal.SizeOf(typeof(Ext)), IntPtr.Zero) ? e.PeakJobMem.ToUInt64() : 0;
    }
}
'@

[JobCap]::Cap([uint64]$CapGB * 1GB)
$psi = New-Object System.Diagnostics.ProcessStartInfo
$psi.FileName = $Exe
$psi.Arguments = $ArgLine
$psi.UseShellExecute = $false
if ($WorkDir) { $psi.WorkingDirectory = $WorkDir }
$code = -1
try {
    $p = [System.Diagnostics.Process]::Start($psi)
    $p.WaitForExit()
    $code = $p.ExitCode
} catch {
    [Console]::Error.WriteLine("could not start: $($_.Exception.Message)")
}
$peak = [math]::Round([JobCap]::PeakBytes() / 1GB, 1)
Write-Output ('peak=' + $peak.ToString([Globalization.CultureInfo]::InvariantCulture))
Write-Output "exit=$code"
exit $code
