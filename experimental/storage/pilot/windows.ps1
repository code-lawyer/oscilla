# Fixed local supervisor. No command or executable comes from a relay.
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
$inputData = ConvertFrom-Json -InputObject ([Console]::In.ReadToEnd())
Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
public static class OscillaLimits {
  [StructLayout(LayoutKind.Sequential)] struct Basic {
    public long perProcessTime, perJobTime;
    public uint flags;
    public UIntPtr low, high;
    public uint processCount;
    public UIntPtr affinity;
    public uint priority, scheduling;
  }
  [StructLayout(LayoutKind.Sequential)] struct Memory {
    public Basic basic;
    public ulong readOps, writeOps, otherOps, readBytes, writeBytes, otherBytes;
    public UIntPtr processLimit, jobLimit, processPeak, jobPeak;
  }
  [StructLayout(LayoutKind.Sequential)] struct Cpu { public uint flags, rate; }
  [StructLayout(LayoutKind.Sequential)] struct Input { public uint length, tick; }

  [DllImport("kernel32.dll", SetLastError=true)]
  static extern IntPtr CreateJobObject(IntPtr attrs, string name);
  [DllImport("kernel32.dll", SetLastError=true)]
  static extern bool AssignProcessToJobObject(IntPtr handle, IntPtr process);
  [DllImport("kernel32.dll", SetLastError=true)]
  static extern bool IsProcessInJob(IntPtr process, IntPtr handle, out bool yes);
  [DllImport("kernel32.dll", SetLastError=true)]
  static extern bool SetInformationJobObject(IntPtr handle, int info, ref Memory value, int length);
  [DllImport("kernel32.dll", SetLastError=true)]
  static extern bool SetInformationJobObject(IntPtr handle, int info, ref Cpu value, int length);
  [DllImport("kernel32.dll", SetLastError=true)]
  static extern bool QueryInformationJobObject(IntPtr handle, int info, out Memory value, int length, IntPtr ret);
  [DllImport("kernel32.dll", SetLastError=true)]
  static extern bool QueryInformationJobObject(IntPtr handle, int info, out Cpu value, int length, IntPtr ret);
  [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref Input value);

  const int ExtendedLimit = 9, CpuRateControl = 15;
  const uint JobMemory = 0x200, EnableHardCap = 1 | 4;
  static IntPtr job;
  static void Must(bool ok) {
    if (!ok) throw new InvalidOperationException("Job limit unavailable " + Marshal.GetLastWin32Error());
  }
  public static void Start(int cpu, int memory) {
    Must(cpu >= 1 && cpu <= 100 && memory >= 256 && memory <= 2048);
    job = CreateJobObject(IntPtr.Zero, null);
    Must(job != IntPtr.Zero);
    var m = new Memory();
    m.basic.flags = JobMemory;
    m.jobLimit = new UIntPtr((ulong)memory * 1048576UL);
    var c = new Cpu { flags = EnableHardCap, rate = (uint)cpu * 100 };
    Must(SetInformationJobObject(job, ExtendedLimit, ref m, Marshal.SizeOf(m)));
    Must(SetInformationJobObject(job, CpuRateControl, ref c, Marshal.SizeOf(c)));
    Must(AssignProcessToJobObject(job, Process.GetCurrentProcess().Handle));
    Memory actual;
    Cpu limit;
    Must(QueryInformationJobObject(job, ExtendedLimit, out actual, Marshal.SizeOf(m), IntPtr.Zero));
    Must(QueryInformationJobObject(job, CpuRateControl, out limit, Marshal.SizeOf(c), IntPtr.Zero));
    Must((actual.basic.flags & JobMemory) != 0 && actual.jobLimit == m.jobLimit);
    Must(limit.flags == EnableHardCap && limit.rate == c.rate);
  }
  public static bool Contains(IntPtr worker) {
    bool yes;
    return IsProcessInJob(worker, job, out yes) && yes;
  }
  public static ulong Peak() {
    Memory value;
    Must(QueryInformationJobObject(job, ExtendedLimit, out value, Marshal.SizeOf(typeof(Memory)), IntPtr.Zero));
    return value.jobPeak.ToUInt64();
  }
  public static bool Idle(int seconds) {
    if (seconds == 0) return true;
    Input value = new Input { length = (uint)Marshal.SizeOf(typeof(Input)) };
    Must(GetLastInputInfo(ref value));
    return unchecked((uint)Environment.TickCount - value.tick) / 1000 >= seconds;
  }
}
'@

[OscillaLimits]::Start($inputData.cpuPercent, $inputData.memoryMiB)
if ($inputData.probe) {
  [Console]::Write("ready")
  exit 0
}
if (![OscillaLimits]::Idle($inputData.idleSeconds)) {
  [Console]::Write("ACTIVE_USER")
  exit 0
}
$child = [Diagnostics.Process]::new()
$start = $child.StartInfo
$start.FileName = $inputData.executable
$start.Arguments = $inputData.arguments
$start.UseShellExecute = $false
$start.CreateNoWindow = $true
$start.RedirectStandardInput = $true
$start.RedirectStandardOutput = $true
$start.RedirectStandardError = $true
if (!$child.Start()) { throw 'worker not started' }
try {
  if (![OscillaLimits]::Contains($child.Handle)) { throw 'worker outside job' }
  $result = $child.StandardOutput.ReadToEndAsync()
  $diagnostic = $child.StandardError.ReadToEndAsync()
  $child.StandardInput.WriteLine($inputData.task)
  $deadline = [DateTime]::UtcNow.AddSeconds(35)
  $stopping = $false
  while (!$child.WaitForExit(100)) {
    if ([DateTime]::UtcNow -gt $deadline) { throw 'deadline' }
    if (!$stopping -and ![OscillaLimits]::Idle($inputData.idleSeconds)) {
      $child.StandardInput.WriteLine("STOP")
      $stopping = $true
    }
  }
  if ($child.ExitCode -ne 0) { throw 'worker failed' }
  $reply = @{ payload = $result.Result.Trim(); workerInJob = $true; peakBytes = [OscillaLimits]::Peak()
      cpuPercent = $inputData.cpuPercent; memoryMiB = $inputData.memoryMiB }
  [Console]::Write((ConvertTo-Json -InputObject $reply -Compress))
} finally {
  if (!$child.HasExited) { $child.Kill() }
  $child.Dispose()
}
