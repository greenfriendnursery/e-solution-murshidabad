# E solution.in - Supabase sync helper for collected tenders
# Modes:
#   -Pull : download current auto tenders from Supabase into a temp JSON file
#           (legacy camelCase shape) so fetch-auto.ps1 can merge and apply corrigendums.
#   -Push : upsert tenders from that JSON file into Supabase (public.tenders) via
#           PostgREST with the service_role key, then prune removed/expired auto rows.
#
# Config (first match wins):
#   1) env SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY
#   2) scripts/supabase.local.json  { "url": "https://xxx.supabase.co", "serviceRoleKey": "..." }
#
# NOTE: keep this file ASCII-only (Windows PowerShell 5.1 reads it as ANSI).
# The service_role key must never be committed or put in supabase-config.js.

param(
  [switch]$Pull,
  [switch]$Push,
  [string]$StorePath = ""
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
if ([string]::IsNullOrWhiteSpace($StorePath)) {
  $StorePath = Join-Path $env:TEMP "es-auto-tenders-cloud.json"
}

function Get-SupabaseConfig {
  $url = [string]$env:SUPABASE_URL
  $key = [string]$env:SUPABASE_SERVICE_ROLE_KEY
  if ([string]::IsNullOrWhiteSpace($url) -or [string]::IsNullOrWhiteSpace($key)) {
    $local = Join-Path $root "scripts\supabase.local.json"
    if (Test-Path -LiteralPath $local) {
      try {
        $cfg = Get-Content -LiteralPath $local -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($cfg.url) { $url = [string]$cfg.url }
        if ($cfg.serviceRoleKey) { $key = [string]$cfg.serviceRoleKey }
        elseif ($cfg.service_role_key) { $key = [string]$cfg.service_role_key }
      } catch { }
    }
  }
  if ([string]::IsNullOrWhiteSpace($url) -or [string]::IsNullOrWhiteSpace($key)) { return $null }
  return @{ url = $url.Trim().TrimEnd("/"); key = $key.Trim() }
}

$cfg = Get-SupabaseConfig
if ($null -eq $cfg) {
  Write-Output "supabase not configured - skipping"
  $global:LASTEXITCODE = 0
  exit 0
}

$headers = @{
  apikey        = $cfg.key
  Authorization = "Bearer " + $cfg.key
  Accept        = "application/json"
}

function Invoke-Sb {
  param([string]$Method, [string]$Path, [string]$Json = "", [string]$Prefer = "")
  $h = @{}
  foreach ($k in $headers.Keys) { $h[$k] = $headers[$k] }
  if ($Prefer) { $h["Prefer"] = $Prefer }
  if ($Json) { $h["Content-Type"] = "application/json" }
  $p = @{
    Method         = $Method
    Uri            = ($cfg.url + $Path)
    Headers        = $h
    UseBasicParsing = $true
    TimeoutSec     = 90
    ErrorAction    = "Stop"
  }
  if ($Json) { $p["Body"] = [System.Text.Encoding]::UTF8.GetBytes($Json) }
  $resp = Invoke-WebRequest @p
  if ($null -eq $resp) { return "" }
  if ($resp.Content) { return [string]$resp.Content }
  return ""
}

$inv = [System.Globalization.CultureInfo]::InvariantCulture
$ist = [TimeSpan]::FromHours(5.5)

function ConvertTo-IstText {
  param([string]$Iso, [string]$Format)
  if ([string]::IsNullOrWhiteSpace($Iso)) { return $null }
  try {
    $dto = [datetimeoffset]::Parse($Iso, $inv)
    return $dto.ToOffset($ist).ToString($Format, $inv)
  } catch { return $null }
}

function ConvertTo-WallTimestamp {
  # accepts legacy wall-clock ("yyyy-MM-ddTHH:mm", meant as IST) or full ISO;
  # returns ISO-8601 with an explicit +05:30 offset, or $null.
  param([string]$Value)
  if ([string]::IsNullOrWhiteSpace($Value)) { return $null }
  $v = $Value.Trim()
  if ($v -match '^\d{4}-\d{2}-\d{2}$') { return $v + "T00:00:00+05:30" }
  $formats = @("yyyy-MM-ddTHH:mm", "yyyy-MM-ddTHH:mm:ss", "yyyy-MM-dd HH:mm", "yyyy-MM-dd HH:mm:ss")
  foreach ($f in $formats) {
    try {
      $dt = [datetime]::ParseExact($v, $f, $inv)
      return $dt.ToString("yyyy-MM-ddTHH:mm:ss", $inv) + "+05:30"
    } catch { }
  }
  try {
    $dto = [datetimeoffset]::Parse($v, $inv)
    return $dto.ToOffset($ist).ToString("yyyy-MM-ddTHH:mm:sszzz", $inv)
  } catch { return $null }
}

function Convert-ToLegacy {
  param($Row)
  $closing = ConvertTo-IstText ([string]$Row.closing_date) "yyyy-MM-ddTHH:mm"
  $opening = ConvertTo-IstText ([string]$Row.opening_date) "yyyy-MM-ddTHH:mm"
  $publish = ConvertTo-IstText ([string]$Row.publish_date) "yyyy-MM-ddTHH:mm"
  $added = $null
  if ($Row.added_at) { $added = ([string]$Row.added_at).Substring(0, [Math]::Min(10, ([string]$Row.added_at).Length)) }
  $val = $null
  if ($null -ne $Row.value -and [string]$Row.value -ne "") { $val = [double]$Row.value }
  return [ordered]@{
    id          = [string]$Row.id
    title       = [string]$Row.title
    refNo       = [string]$Row.ref_no
    org         = [string]$Row.org
    type        = [string]$Row.type
    location    = [string]$Row.location
    district    = [string]$Row.district
    category    = [string]$Row.category
    value       = $val
    publishDate = $publish
    closingDate = $closing
    openingDate = $opening
    sourceUrl   = [string]$Row.source_url
    pdfUrl      = [string]$Row.pdf_url
    summary     = [string]$Row.summary
    addedAt     = $added
    auto        = [bool]$Row.auto
    demo        = [bool]$Row.demo
    extended    = [bool]$Row.extended
  }
}

function Convert-ToRow {
  param($T)
  $id = [string]$T.id
  $title = [string]$T.title
  if ([string]::IsNullOrWhiteSpace($id) -or [string]::IsNullOrWhiteSpace($title)) { return $null }
  $closing = ConvertTo-WallTimestamp ([string]$T.closingDate)
  if ($null -eq $closing) { return $null }
  $opening = ConvertTo-WallTimestamp ([string]$T.openingDate)
  $publish = ConvertTo-WallTimestamp ([string]$T.publishDate)
  $type = [string]$T.type
  if ($type -notin @("block", "municipality", "department")) { $type = "department" }
  $value = $null
  if ($null -ne $T.value -and [string]$T.value -ne "") {
    $num = 0.0
    if ([double]::TryParse([string]$T.value, [System.Globalization.NumberStyles]::Float, $inv, [ref]$num)) { $value = $num }
  }
  $added = $null
  $addedRaw = [string]$T.addedAt
  if ($addedRaw -match '^\d{4}-\d{2}-\d{2}') { $added = $addedRaw.Substring(0, 10) }
  $district = [string]$T.district
  if ([string]::IsNullOrWhiteSpace($district)) { $district = "" }
  $sourceUrl = [string]$T.sourceUrl
  if ([string]::IsNullOrWhiteSpace($sourceUrl)) { $sourceUrl = "https://tenders.wb.gov.in/" }
  return [ordered]@{
    id            = $id
    title         = $title
    ref_no        = [string]$T.refNo
    org           = [string]$T.org
    type          = $type
    location      = [string]$T.location
    district      = $district
    category      = [string]$T.category
    value         = $value
    publish_date  = $publish
    closing_date  = $closing
    opening_date  = $opening
    source_url    = $sourceUrl
    pdf_url       = [string]$T.pdfUrl
    summary       = [string]$T.summary
    auto          = $true
    demo          = $false
    added_at      = $added
    extended      = [bool]$T.extended
    updated_at    = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ", $inv)
  }
}

try {
  if ($Pull) {
    $rows = New-Object System.Collections.ArrayList
    $offset = 0
    $pageSize = 1000
    while ($true) {
      $raw = Invoke-Sb -Method "GET" -Path ("/rest/v1/tenders?select=*&auto=eq.true&order=closing_date.asc,id.asc&limit=" + $pageSize + "&offset=" + $offset)
      $pageRows = @()
      if (-not [string]::IsNullOrWhiteSpace($raw)) {
        $parsed = $raw | ConvertFrom-Json
        if ($null -ne $parsed) { $pageRows = @($parsed) }
      }
      if ($pageRows.Count -eq 0) { break }
      foreach ($r in $pageRows) { [void]$rows.Add($r) }
      if ($pageRows.Count -lt $pageSize) { break }
      $offset += $pageRows.Count
    }
    $legacy = New-Object System.Collections.ArrayList
    foreach ($r in $rows) { [void]$legacy.Add((Convert-ToLegacy $r)) }
    $json = "[]"
    if ($legacy.Count -gt 0) { $json = ConvertTo-Json -InputObject @($legacy) -Depth 6 -Compress }
    $dir = Split-Path -Parent $StorePath
    if ($dir -and -not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
    [System.IO.File]::WriteAllText($StorePath, $json, (New-Object System.Text.UTF8Encoding($false)))
    Write-Output ("supabase pull: " + $legacy.Count + " auto tenders")
  }

  if ($Push) {
    $items = @()
    if (Test-Path -LiteralPath $StorePath) {
      $raw = Get-Content -LiteralPath $StorePath -Raw -Encoding UTF8
      if (-not [string]::IsNullOrWhiteSpace($raw)) {
        $parsed = $raw | ConvertFrom-Json
        if ($null -ne $parsed) { $items = @($parsed) }
      }
    }
    $rows = New-Object System.Collections.ArrayList
    foreach ($t in $items) {
      $row = Convert-ToRow $t
      if ($null -ne $row) { [void]$rows.Add($row) }
    }

    $upserted = 0
    for ($i = 0; $i -lt $rows.Count; $i += 100) {
      $end = [Math]::Min($i + 99, $rows.Count - 1)
      $chunk = @($rows[$i..$end])
      $json = ConvertTo-Json -InputObject $chunk -Depth 5 -Compress
      Invoke-Sb -Method "POST" -Path "/rest/v1/tenders?on_conflict=id" -Json $json -Prefer "resolution=merge-duplicates,return=minimal" | Out-Null
      $upserted += $chunk.Count
      if (($upserted % 2000) -eq 0) { Write-Output ("supabase push progress: " + $upserted + "/" + $rows.Count) }
    }

    $existing = New-Object System.Collections.ArrayList
    $offset = 0
    $pageSize = 1000
    while ($true) {
      $existingRaw = Invoke-Sb -Method "GET" -Path ("/rest/v1/tenders?select=id&auto=eq.true&order=id.asc&limit=" + $pageSize + "&offset=" + $offset)
      $pageRows = @()
      if (-not [string]::IsNullOrWhiteSpace($existingRaw)) {
        $parsed = $existingRaw | ConvertFrom-Json
        if ($null -ne $parsed) { $pageRows = @($parsed) }
      }
      if ($pageRows.Count -eq 0) { break }
      foreach ($r in $pageRows) { [void]$existing.Add($r) }
      if ($pageRows.Count -lt $pageSize) { break }
      $offset += $pageRows.Count
    }
    $keep = @{}
    foreach ($r in $rows) { $keep[[string]$r.id] = $true }
    $toDelete = @()
    foreach ($e in $existing) {
      $eid = [string]$e.id
      if (-not $keep.ContainsKey($eid)) { $toDelete += $eid }
    }
    $pruned = 0
    for ($i = 0; $i -lt $toDelete.Count; $i += 50) {
      $end = [Math]::Min($i + 49, $toDelete.Count - 1)
      $chunk = @($toDelete[$i..$end])
      $list = ($chunk | ForEach-Object { [uri]::EscapeDataString($_) }) -join ","
      Invoke-Sb -Method "DELETE" -Path ("/rest/v1/tenders?auto=eq.true&id=in.(" + $list + ")") -Prefer "return=minimal" | Out-Null
      $pruned += $chunk.Count
    }
    Write-Output ("supabase push: upserted=" + $upserted + " pruned=" + $pruned + " auto_total=" + ($existing.Count - $pruned))
  }
} catch {
  $msg = $_.Exception.Message
  if ($_.ErrorDetails -and $_.ErrorDetails.Message) { $msg = $msg + " " + $_.ErrorDetails.Message }
  Write-Output ("supabase sync failed: " + $msg)
  $global:LASTEXITCODE = 1
  exit 1
}

$global:LASTEXITCODE = 0
exit 0
