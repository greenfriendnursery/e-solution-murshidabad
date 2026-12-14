# E solution - auto tender collector (Murshidabad only)
# Runs from GitHub Actions every 10 minutes. No captcha, no login.
# Reads the public "latest tenders" feed of the WB eProcurement portals,
# keeps whatever looks like Murshidabad, and merges into auto-tenders.json
# Also applies corrigendums (date extensions) to tenders we already have.
# NOTE: keep this file ASCII-only (Windows PowerShell 5.1 reads it as ANSI).

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$autoPath = Join-Path $root "auto-tenders.json"

$UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36"

$sources = @(
  @{ name = "wbtenders"; base = "https://wbtenders.gov.in"; home = "https://wbtenders.gov.in/" },
  @{ name = "newportal"; base = "https://tenders.wb.gov.in"; home = "https://tenders.wb.gov.in/nggepnic/" }
)

# Murshidabad keywords (block / municipality / dept / district code)
$districtPattern = "(?i)murshidabad|berhampore|behrampore|baharampur|kandi|jangipur|beldanga|domkal|domkol|lalgola|sagardighi|raghunathganj|jiaganj|azimganj|dhulian|khargram|burwan|nabagram|naoda|raninagar|suti|farakka|hariharpara|bhagawangola|bharatpur|samserganj|samsherganj|jalangi|\bmbd\b"
if ($env:ES_TEST_ALL -eq "1") { $districtPattern = "(?i)." }

function ConvertFrom-PortalDate {
  param([string]$s)
  if ([string]::IsNullOrWhiteSpace($s)) { return $null }
  $formats = @("dd-MMM-yyyy hh:mm tt", "dd-MM-yyyy hh:mm tt", "dd-MMM-yyyy HH:mm", "dd-MM-yyyy HH:mm")
  foreach ($f in $formats) {
    try {
      return [datetime]::ParseExact($s.Trim(), $f, [System.Globalization.CultureInfo]::InvariantCulture)
    } catch { }
  }
  return $null
}

function Get-Feed {
  param([string]$Base, [string]$HomeUrl)
  # curl.exe is used on purpose: the portal rejects .NET's default POST headers.
  $stamp = [guid]::NewGuid().ToString("N")
  $jar = Join-Path $env:TEMP ("es-cookie-" + $stamp + ".txt")
  $outFile = Join-Path $env:TEMP ("es-feed-" + $stamp + ".json")
  try {
    $null = & curl.exe -s -c $jar -b $jar -o NUL --max-time 25 $HomeUrl
    $null = & curl.exe -s -c $jar -b $jar -o NUL --max-time 25 "$Base/nggepnic_home_service/home/getToken"
    $code = [string](& curl.exe -s -c $jar -b $jar -X POST `
      -H "Content-Type: application/x-www-form-urlencoded" `
      -H "Accept: application/json, text/plain, */*" `
      -H "Referer: $HomeUrl" `
      -H "Origin: $Base" `
      --data "1" -o $outFile -w "%{http_code}" --max-time 25 `
      "$Base/nggepnic_home_service/home/get-home-page-active-tenders")
    $raw = ""
    if (Test-Path -LiteralPath $outFile) { $raw = Get-Content -LiteralPath $outFile -Raw }
    if ($code -ne "200") { throw ("HTTP " + $code + " for " + $Base) }
    $json = $raw | ConvertFrom-Json
    $tenders = @()
    $corr = @()
    if ($null -ne $json.latestTenders) { $tenders = @($json.latestTenders.latestTendersList) }
    if ($null -ne $json.latestCorregendum) { $corr = @($json.latestCorregendum.latestCorregendumList) }
    return @{ tenders = $tenders; corrigendums = $corr }
  } finally {
    Remove-Item -LiteralPath $jar -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $outFile -Force -ErrorAction SilentlyContinue
  }
}

function Get-FeedWithRetry {
  param([string]$Base, [string]$HomeUrl, [int]$Attempts = 2)
  $last = $null
  for ($i = 1; $i -le $Attempts; $i++) {
    try { return Get-Feed -Base $Base -HomeUrl $HomeUrl }
    catch {
      $last = $_
      Write-Output ("  retry " + $i + "/" + $Attempts + " for " + $Base)
      Start-Sleep -Seconds (3 * $i)
    }
  }
  # one short diagnostic line so failed runs explain themselves in the Actions log
  try {
    $diag = & curl.exe -s -o NUL -w "connect=%{http_code} dns=%{time_namelookup}s connect=%{time_connect}s tls=%{time_appconnect}s total=%{time_total}s" --max-time 15 $HomeUrl 2>&1
    Write-Output ("  diag " + $Base + ": " + [string]$diag)
  } catch { }
  throw $last
}

function Get-Key {
  param($t)
  if (-not [string]::IsNullOrWhiteSpace([string]$t.id)) { return "id:" + ([string]$t.id) }
  return "ref:" + ([string]$t.referenceNo).ToUpperInvariant() + "|" + ([string]$t.tenderTitle).ToUpperInvariant()
}

# ---------- load existing ----------
$existing = @()
if (Test-Path -LiteralPath $autoPath) {
  try {
    $raw = Get-Content -LiteralPath $autoPath -Raw -Encoding UTF8
    if (-not [string]::IsNullOrWhiteSpace($raw)) {
      $parsed = $raw | ConvertFrom-Json
      if ($null -ne $parsed) { $existing = @($parsed) }
    }
  } catch { $existing = @() }
}

$byId = @{}
foreach ($item in $existing) { if ($item.id) { $byId[[string]$item.id] = $item } }

$added = 0
$dups = 0
$extended = 0

foreach ($src in $sources) {
  $feed = $null
  try {
    $feed = Get-FeedWithRetry -Base $src.base -HomeUrl $src.home
  } catch {
    Write-Output ("SOURCE FAILED " + $src.name + ": " + $_.Exception.Message)
    continue
  }

  Write-Output ("SOURCE " + $src.name + " tenders=" + $feed.tenders.Count + " corrigendums=" + $feed.corrigendums.Count)

  foreach ($t in $feed.tenders) {
    $title = [string]$t.tenderTitle
    $ref = [string]$t.referenceNo
    if ([string]::IsNullOrWhiteSpace($title)) { continue }
    if (("$title $ref") -notmatch $districtPattern) { continue }

    $closing = ConvertFrom-PortalDate ([string]$t.closingDate)
    if ($null -eq $closing) { continue }
    if ($closing -lt (Get-Date).AddDays(-2)) { continue }

    $key = Get-Key $t
    $itemId = "auto-" + ([string]$t.id)
    if ($byId.ContainsKey($itemId) -or $byId.ContainsKey($key)) { $dups++; continue }

    $opening = ConvertFrom-PortalDate ([string]$t.BidOpeningDate)

    $item = [ordered]@{
      id          = $itemId
      title       = $title
      refNo       = $ref
      org         = ""
      type        = "auto"
      location    = "MURSHIDABAD"
      category    = ""
      value       = $null
      publishDate = $null
      closingDate = $closing.ToString("yyyy-MM-ddTHH:mm")
      openingDate = ""
      sourceUrl   = $src.base + "/"
      pdfUrl      = ""
      summary     = "Collected automatically from the official WB eProcurement portal. Open the portal for full details."
      auto        = $true
      demo        = $false
    }
    if ($null -ne $opening) { $item.openingDate = $opening.ToString("yyyy-MM-ddTHH:mm") }

    $byId[$itemId] = $item
    $added++
  }

  # corrigendums: only update tenders we already track (date extensions)
  foreach ($c in $feed.corrigendums) {
    $cRef = [string]$c.referenceNo
    if ([string]::IsNullOrWhiteSpace($cRef)) { continue }
    $norm = ($cRef.ToUpperInvariant() -replace '[^A-Z0-9]', '')

    $target = $null
    foreach ($k in @($byId.Keys)) {
      $v = $byId[$k]
      $en = (([string]$v.refNo).ToUpperInvariant() -replace '[^A-Z0-9]', '')
      if ($en.Length -ge 8 -and $norm.StartsWith($en)) { $target = $k; break }
    }
    if ($null -eq $target) { continue }

    $newClose = ConvertFrom-PortalDate ([string]$c.closingDate)
    if ($null -eq $newClose) { continue }
    $old = $byId[$target]
    $oldClose = $null
    try { $oldClose = [datetime]::ParseExact([string]$old.closingDate, "yyyy-MM-ddTHH:mm", [System.Globalization.CultureInfo]::InvariantCulture) } catch { }
    if ($null -ne $oldClose -and $newClose -le $oldClose) { continue }

    $old.closingDate = $newClose.ToString("yyyy-MM-ddTHH:mm")
    $newOpen = ConvertFrom-PortalDate ([string]$c.BidOpeningDate)
    if ($null -ne $newOpen) { $old.openingDate = $newOpen.ToString("yyyy-MM-ddTHH:mm") }
    $old.extended = $true
    $byId[$target] = $old
    $extended++
  }
}

# ---------- prune old ----------
$cutoff = (Get-Date).AddDays(-10)
$all = @()
foreach ($v in $byId.Values) {
  if (-not $v.closingDate) { continue }
  try {
    $d = [datetime]::ParseExact([string]$v.closingDate, "yyyy-MM-ddTHH:mm", [System.Globalization.CultureInfo]::InvariantCulture)
    if ($d -gt $cutoff) { $all += $v }
  } catch { }
}
$all = @($all | Sort-Object -Property closingDate | Select-Object -First 400)

$outJson = ConvertTo-Json -InputObject $all -Depth 6
if ($all.Count -eq 0 -or [string]::IsNullOrWhiteSpace($outJson)) { $outJson = "[]" }

$utf8 = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($autoPath, $outJson, $utf8)

Write-Output ("added=" + $added + " dup=" + $dups + " extended=" + $extended + " total=" + $all.Count)

# GitHub's pwsh wrapper exits with $LASTEXITCODE, and curl returns non-zero on
# timeouts. A portal being down must not fail the job, so reset it here.
$global:LASTEXITCODE = 0
