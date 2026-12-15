# E solution.in - local auto tender runner
# Runs the collector on this PC (this network can reach both WB portals, the
# GitHub runner cannot reach tenders.wb.gov.in) and syncs the results.
#   - Supabase mode (env SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY, or
#     scripts\supabase.local.json): Pull -> fetch-auto -> Push to Supabase,
#     and keeps the public JSON files empty on GitHub.
#   - Legacy mode (not configured): writes auto-tenders.json and pushes it.
# Keep this file ASCII-only.

$ErrorActionPreference = "Stop"
$repo = "greenfriendnursery/e-solution-murshidabad"

$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$scripts = Join-Path $root "scripts"
$autoPath = Join-Path $root "auto-tenders.json"
$tendersPath = Join-Path $root "tenders.json"
$logPath = Join-Path $scripts "auto-log.txt"
$utf8 = New-Object System.Text.UTF8Encoding($false)

function Write-Log([string]$msg) {
  $line = (Get-Date -Format "yyyy-MM-dd HH:mm:ss") + "  " + $msg
  try { Add-Content -LiteralPath $logPath -Value $line -Encoding UTF8 } catch { }
}

function Test-CloudConfig {
  if (-not [string]::IsNullOrWhiteSpace([string]$env:SUPABASE_URL) -and
      -not [string]::IsNullOrWhiteSpace([string]$env:SUPABASE_SERVICE_ROLE_KEY)) { return $true }
  $local = Join-Path $scripts "supabase.local.json"
  if (Test-Path -LiteralPath $local) {
    try {
      $cfg = Get-Content -LiteralPath $local -Raw -Encoding UTF8 | ConvertFrom-Json
      $key = [string]$cfg.serviceRoleKey
      if ([string]::IsNullOrWhiteSpace($key)) { $key = [string]$cfg.service_role_key }
      if (-not [string]::IsNullOrWhiteSpace([string]$cfg.url) -and -not [string]::IsNullOrWhiteSpace($key)) { return $true }
    } catch { }
  }
  return $false
}

function Push-PublicFile([string]$relPath, [string]$localFilePath, [string]$text, [string]$message) {
  if ([string]::IsNullOrWhiteSpace($text)) { $text = "[]" }
  if (Test-Path -LiteralPath $localFilePath) {
    try {
      $current = [System.IO.File]::ReadAllText($localFilePath)
      if ($current.Trim() -ne $text.Trim()) { [System.IO.File]::WriteAllText($localFilePath, $text, $utf8) }
    } catch { }
  }

  $sha = ""
  $remoteText = ""
  try { $sha = [string](gh api "repos/$repo/contents/$relPath" --jq .sha 2>$null).Trim() } catch { }
  if ($sha) {
    try {
      $b64 = [string](gh api "repos/$repo/contents/$relPath" --jq .content 2>$null)
      $b64 = $b64 -replace "\s", ""
      $remoteText = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($b64)).Trim()
    } catch { }
  }

  if ($remoteText -eq $text) {
    Write-Log ($relPath + ": no change")
    return
  }

  $body = [ordered]@{
    message = $message
    content = [Convert]::ToBase64String($utf8.GetBytes($text))
    branch  = "main"
  }
  if ($sha) { $body.sha = $sha }

  $tmp = Join-Path $env:TEMP ("es-push-auto-" + [guid]::NewGuid().ToString("N") + ".json")
  try {
    [System.IO.File]::WriteAllText($tmp, ($body | ConvertTo-Json -Compress), $utf8)
    gh api -X PUT "repos/$repo/contents/$relPath" --input $tmp | Out-Null
    Write-Log ($relPath + ": pushed")
  } catch {
    Write-Log ($relPath + ": push failed: " + $_.Exception.Message)
  } finally {
    Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue
  }
}

try {
  if (Test-CloudConfig) {
    $workDir = Join-Path $env:TEMP ("es-cloud-" + (Get-Date -Format "yyyyMMdd-HHmmss") + "-" + [guid]::NewGuid().ToString("N").Substring(0, 6))
    New-Item -ItemType Directory -Force -Path $workDir | Out-Null
    $storePath = Join-Path $workDir "auto-tenders-cloud.json"
    $newPath = Join-Path $workDir "new-tenders.json"
    try {
      $pullOut = & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $scripts "sync-supabase.ps1") -Pull -StorePath $storePath 2>&1
      Write-Log ("pull: " + ((($pullOut | Out-String) -replace "\s+", " ").Trim()))
      if ($LASTEXITCODE -ne 0) { throw "supabase pull failed" }

      $fetchOut = & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $scripts "fetch-auto.ps1") -StorePath $storePath -NewPath $newPath 2>&1
      Write-Log ("fetch: " + ((($fetchOut | Out-String) -replace "\s+", " ").Trim()))
      if ($LASTEXITCODE -ne 0) { throw "fetch-auto failed" }

      $pushOut = & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $scripts "sync-supabase.ps1") -Push -StorePath $storePath 2>&1
      Write-Log ("push: " + ((($pushOut | Out-String) -replace "\s+", " ").Trim()))
      if ($LASTEXITCODE -ne 0) { throw "supabase push failed" }
    } finally {
      Remove-Item -LiteralPath $workDir -Recurse -Force -ErrorAction SilentlyContinue
    }

    # Tenders now live in Supabase (RLS-gated). Public JSON files must stay empty.
    $msg = "auto: cloud refresh " + (Get-Date -Format "yyyy-MM-dd HH:mm")
    Push-PublicFile "auto-tenders.json" $autoPath "[]" $msg
    Push-PublicFile "tenders.json" $tendersPath "[]" $msg
    exit 0
  }

  # Legacy mode: public auto-tenders.json
  $out = & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $scripts "fetch-auto.ps1") 2>&1
  Write-Log ((($out | Out-String) -replace "\s+", " ").Trim())
  if ($LASTEXITCODE -ne 0) { throw "fetch-auto failed" }

  $localText = (Get-Content -LiteralPath $autoPath -Raw -Encoding UTF8).Trim()
  if ([string]::IsNullOrWhiteSpace($localText)) { $localText = "[]" }
  Push-PublicFile "auto-tenders.json" $autoPath $localText ("auto: local refresh " + (Get-Date -Format "yyyy-MM-dd HH:mm"))
  exit 0
} catch {
  Write-Log ("collect failed: " + $_.Exception.Message)
  exit 1
}
