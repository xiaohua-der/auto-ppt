$ErrorActionPreference = "Stop"

$root = Split-Path -Parent $PSScriptRoot
$tmpDir = Join-Path $root "tmp"
$pidFile = Join-Path $tmpDir "auto-ppt-server.pid"
$urlFile = Join-Path $tmpDir "auto-ppt-server.url"
$logFile = Join-Path $tmpDir "auto-ppt-server.log"
$errFile = Join-Path $tmpDir "auto-ppt-server.err.log"
$envFile = Join-Path $root ".env"
$envTemplateFile = Join-Path $root ".env.example"
$nodeModulesDir = Join-Path $root "node_modules"
$packageLockFile = Join-Path $root "package-lock.json"
$depsHashFile = Join-Path $tmpDir "auto-ppt-deps.sha256"

function Assert-CommandExists($commandName, $installHint) {
  if (Get-Command $commandName -ErrorAction SilentlyContinue) {
    return
  }

  throw "$commandName was not found. $installHint"
}

function Assert-NodeVersion {
  $versionText = (& node --version).Trim()
  if ($versionText -notmatch '^v(\d+)') {
    throw "Unable to detect the current Node.js version. Found: $versionText"
  }

  $major = [int]$Matches[1]
  if ($major -lt 20) {
    throw "Node.js 20 or later is required. Current version: $versionText"
  }
}

function Ensure-EnvFile {
  if (Test-Path $envFile) {
    return
  }

  if (-not (Test-Path $envTemplateFile)) {
    throw "Missing .env.example. Cannot create the initial .env file."
  }

  Copy-Item -LiteralPath $envTemplateFile -Destination $envFile
  Write-Host "Created .env from .env.example."
  Write-Host "Fill TEXT_API_KEY and OPENAI_API_KEY in .env before generating outlines or images."
}

function Ensure-NpmDependencies {
  $currentLockHash = Get-PackageLockHash
  $savedLockHash = if (Test-Path $depsHashFile) { (Get-Content -Path $depsHashFile -Raw).Trim() } else { "" }

  $shouldInstall = -not (Test-Path $nodeModulesDir)
  if (-not $shouldInstall -and $currentLockHash) {
    if (-not $savedLockHash -or $savedLockHash -ne $currentLockHash) {
      $shouldInstall = $true
    }
  }

  if (-not $shouldInstall) {
    return
  }

  Write-Host "Installing npm dependencies. This may take a minute on first run..."
  Push-Location $root
  try {
    & npm install
    if ($LASTEXITCODE -ne 0) {
      throw "npm install failed with exit code $LASTEXITCODE."
    }
  } finally {
    Pop-Location
  }

  $updatedLockHash = Get-PackageLockHash
  if ($updatedLockHash) {
    Set-Content -Path $depsHashFile -Value $updatedLockHash
  }

  Write-Host "npm dependencies are ready."
}

function Get-PackageLockHash {
  if (-not (Test-Path $packageLockFile)) {
    return ""
  }

  return (Get-FileHash -LiteralPath $packageLockFile -Algorithm SHA256).Hash
}

New-Item -ItemType Directory -Force -Path $tmpDir | Out-Null

if (Test-Path $pidFile) {
  $existingPid = (Get-Content -Path $pidFile -Raw).Trim()
  if ($existingPid) {
    $existingProcess = Get-Process -Id $existingPid -ErrorAction SilentlyContinue
    if ($existingProcess) {
      $existingUrl = if (Test-Path $urlFile) { (Get-Content -Path $urlFile -Raw).Trim() } else { "" }
      if (-not $existingUrl) {
        $existingUrl = "http://localhost:3000"
      }
      Start-Process $existingUrl
      Write-Host "Auto PPT Studio is already running at $existingUrl"
      exit 0
    }
  }
}

Assert-CommandExists "node" "Install Node.js 20 or later from https://nodejs.org/ and then run this script again."
Assert-CommandExists "npm" "npm was not found. Reinstall Node.js so that npm is included, then run this script again."
Assert-NodeVersion
Ensure-EnvFile
Ensure-NpmDependencies

Remove-Item -LiteralPath $logFile -ErrorAction SilentlyContinue
Remove-Item -LiteralPath $errFile -ErrorAction SilentlyContinue

$command = "node .\src\server.mjs 1>`"$logFile`" 2>`"$errFile`""
$proc = Start-Process -FilePath "cmd.exe" -ArgumentList "/c", $command -WorkingDirectory $root -PassThru -WindowStyle Hidden

Set-Content -Path $pidFile -Value $proc.Id

$url = $null
for ($i = 0; $i -lt 50; $i++) {
  Start-Sleep -Milliseconds 300

  if ($proc.HasExited) {
    break
  }

  if (Test-Path $logFile) {
    $match = Select-String -Path $logFile -Pattern "http://localhost:(\d+)" | Select-Object -Last 1
    if ($match) {
      $url = $match.Matches[0].Value
      break
    }
  }
}

if (-not $url) {
  if (Test-Path $logFile) {
    Get-Content -Path $logFile | Write-Host
  }
  if (Test-Path $errFile) {
    Get-Content -Path $errFile | Write-Host
  }
  throw "Start failed. No listening URL was found in the server log."
}

Set-Content -Path $urlFile -Value $url
Start-Process $url
Write-Host "Auto PPT Studio started at $url"
