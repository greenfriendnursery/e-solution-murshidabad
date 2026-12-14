# E solution - local auto tender runner
# Runs fetch-auto.ps1 on this PC (this network can reach both WB portals, the
# GitHub runner cannot reach tenders.wb.gov.in) and pushes auto-tenders.json
# to GitHub only when the content actually changed.
# Keep this file ASCII-only.

$ErrorActionPreference = "Stop"
$repo = "greenfriendnursery/e-solution-murshidabad"

$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$autoPath = Join-Path $root "auto-tenders.json"
$logPath = Join-Path $root "scripts\auto-log.txt"

function Write-Log([string]$msg) {
  $line = (Get-Date -Format "yyyy-MM-dd HH:mm:ss") + "  " + $msg
  try { Add-Content -LiteralPath $logPath -Value $line -Encoding UTF8 } catch { }
}

try {
  $out = & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $root "scripts\fetch-auto.ps1") 2>&1
  Write-Log ((($out | Out-String) -replace "\s+", " ").Trim())
} catch {
  Write-Log ("collect failed: " + $_.Exception.Message)
  exit 1
}

$localText = (Get-Content -LiteralPath $autoPath -Raw -Encoding UTF8).Trim()
if ([string]::IsNullOrWhiteSpace($localText)) { $localText = "[]" }

$sha = ""
$remoteText = ""
try { $sha = [string](gh api "repos/$repo/contents/auto-tenders.json" --jq .sha 2>$null).Trim() } catch { }
if ($sha) {
  try {
    $b64 = [string](gh api "repos/$repo/contents/auto-tenders.json" --jq .content 2>$null)
    $b64 = $b64 -replace "\s", ""
    $remoteText = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($b64)).Trim()
  } catch { }
}

if ($remoteText -eq $localText) {
  Write-Log "no change"
  exit 0
}

$body = [ordered]@{
  message = "auto: local refresh " + (Get-Date -Format "yyyy-MM-dd HH:mm")
  content = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($localText))
  branch  = "main"
}
if ($sha) { $body.sha = $sha }

$tmp = Join-Path $env:TEMP ("es-push-auto-" + [guid]::NewGuid().ToString("N") + ".json")
try {
  [System.IO.File]::WriteAllText($tmp, ($body | ConvertTo-Json -Compress), (New-Object System.Text.UTF8Encoding($false)))
  gh api -X PUT "repos/$repo/contents/auto-tenders.json" --input $tmp | Out-Null
  Write-Log "pushed"
} catch {
  Write-Log ("push failed: " + $_.Exception.Message)
} finally {
  Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue
}
exit 0
