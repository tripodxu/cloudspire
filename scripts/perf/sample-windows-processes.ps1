# Samples all processes and Win32 Private Working Set counters once per tick.
param(
  [Parameter(Mandatory = $true)][int]$RootPid,
  [int]$IntervalMs = 1000,
  [int]$FastIntervalMs = 200,
  [int]$FastForMs = 0,
  [int]$MaxDurationMs = 0
)

$start = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
$samplesEmitted = 0
while ($true) {
  $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  $elapsed = $now - $start
  if ($samplesEmitted -gt 0 -and $MaxDurationMs -gt 0 -and $elapsed -ge $MaxDurationMs) { break }
  try {
    $rows = @(Get-CimInstance Win32_Process -ErrorAction Stop)
    $perfError = ''
    $perfByPid = @{}
    try {
      $perfRows = @(Get-CimInstance Win32_PerfRawData_PerfProc_Process -ErrorAction Stop)
      foreach ($sample in $perfRows) {
        if ($null -ne $sample.IDProcess -and $null -ne $sample.WorkingSetPrivate) {
          $perfByPid[[int]$sample.IDProcess] = [long]$sample.WorkingSetPrivate
        }
      }
    } catch {
      $perfError = $_.Exception.Message
    }
    $processes = @()
    $missingPrivateWorkingSet = @()
    $exitedBeforePrivateWorkingSet = @()
    $matchedPrivateWorkingSet = 0
    foreach ($p in $rows) {
      $created = ''
      if ($null -ne $p.CreationDate) {
        try { $created = ([DateTime]$p.CreationDate).ToUniversalTime().ToString('o') } catch { $created = '' }
      }
      $cpu = 0.0
      if ($null -ne $p.KernelModeTime -and $null -ne $p.UserModeTime) {
        $cpu = ([double]$p.KernelModeTime + [double]$p.UserModeTime) / 10000000.0
      }
      $processId = [int]$p.ProcessId
      $private = 0L
      if ($perfByPid.ContainsKey($processId)) {
        $private = $perfByPid[$processId]
        $matchedPrivateWorkingSet++
      } elseif ($processId -ne 0) {
        $hasExited = $false
        try { $hasExited = [System.Diagnostics.Process]::GetProcessById($processId).HasExited } catch { $hasExited = $true }
        if ($hasExited) {
          $exitedBeforePrivateWorkingSet += $processId
          continue
        }
        $missingPrivateWorkingSet += $processId
      }
      $processes += [pscustomobject]@{
        pid = $processId
        ppid = [int]$p.ParentProcessId
        name = [string]$p.Name
        cmd = [string]$p.CommandLine
        created = [string]$created
        ws = [long]$p.WorkingSetSize
        private = $private
        handles = [int]$p.HandleCount
        threads = [int]$p.ThreadCount
        cpu = [double]$cpu
        read = [long]$p.ReadTransferCount
        write = [long]$p.WriteTransferCount
      }
    }
    $snapshot = [pscustomobject]@{
      t = [long]$elapsed
      wall = [long]$now
      root = $RootPid
      processes = $processes
      measurement = [pscustomobject]@{
        privateWorkingSetSource = 'Win32_PerfRawData_PerfProc_Process.WorkingSetPrivate'
        matched = $matchedPrivateWorkingSet
        total = $processes.Count
        missingPids = $missingPrivateWorkingSet
        exitedBeforeMeasurement = $exitedBeforePrivateWorkingSet
        error = $perfError
      }
    }
    [Console]::Out.WriteLine(($snapshot | ConvertTo-Json -Depth 6 -Compress))
    [Console]::Out.Flush()
  } catch {
    [Console]::Out.WriteLine(($([pscustomobject]@{ t = [long]$elapsed; wall = [long]$now; root = $RootPid; error = $_.Exception.Message; processes = @() }) | ConvertTo-Json -Depth 4 -Compress))
    [Console]::Out.Flush()
  }
  $samplesEmitted++
  $interval = $IntervalMs
  if ($FastForMs -gt 0 -and $elapsed -lt $FastForMs -and $FastIntervalMs -gt 0) { $interval = $FastIntervalMs }
  $spent = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - $now
  $wait = $interval - $spent
  if ($wait -lt 15) { $wait = 15 }
  Start-Sleep -Milliseconds $wait
}
