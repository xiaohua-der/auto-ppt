$ErrorActionPreference = "SilentlyContinue"

$root = Split-Path -Parent $PSScriptRoot
$tmpDir = Join-Path $root "tmp"
$pidFile = Join-Path $tmpDir "auto-ppt-server.pid"
$urlFile = Join-Path $tmpDir "auto-ppt-server.url"

$stopped = $false
$ports = @()

if (Test-Path $pidFile) {
  $pidValue = (Get-Content -Path $pidFile -Raw).Trim()
  if ($pidValue) {
    $proc = Get-Process -Id $pidValue -ErrorAction SilentlyContinue
    if ($proc) {
      Stop-Process -Id $pidValue -Force
      $stopped = $true
    }
  }
}

if (Test-Path $urlFile) {
  $urlValue = (Get-Content -Path $urlFile -Raw).Trim()
  if ($urlValue -match ":(\d+)$") {
    $ports += [int]$Matches[1]
  }
}

if (-not $ports.Count) {
  $ports = 3000..3019
}

foreach ($port in $ports | Select-Object -Unique) {
  $netstat = netstat -ano | Select-String -Pattern (":{0}\s" -f $port)
  foreach ($line in $netstat) {
    $parts = ($line.ToString() -split "\s+") | Where-Object { $_ }
    $candidatePid = $parts[-1]
    if ($candidatePid -match "^\d+$") {
      $candidateProc = Get-Process -Id $candidatePid -ErrorAction SilentlyContinue
      if ($candidateProc) {
        Stop-Process -Id $candidatePid -Force
        $stopped = $true
      }
    }
  }
}

Remove-Item -LiteralPath $pidFile -ErrorAction SilentlyContinue
Remove-Item -LiteralPath $urlFile -ErrorAction SilentlyContinue

if ($stopped) {
  Write-Host "Auto PPT Studio stopped."
} else {
  Write-Host "No running Auto PPT Studio process was found."
}
