# E solution - auto tender collector (all 21 districts of West Bengal)
# Runs from GitHub Actions / Windows Task Scheduler. No captcha, no login.
# Reads the public "latest tenders" feed of the WB eProcurement portals,
# keeps every tender whose title/ref matches a district, block, municipality
# or portal code, and merges it into auto-tenders.json.
# Also applies corrigendums (date extensions) to tenders we already have.
# NOTE: keep this file ASCII-only (Windows PowerShell 5.1 reads it as ANSI).

param(
  [string]$StorePath = "",
  [string]$NewPath = ""
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$autoPath = $StorePath
if ([string]::IsNullOrWhiteSpace($autoPath)) { $autoPath = Join-Path $root "auto-tenders.json" }

$UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36"

$sources = @(
  @{ name = "wbtenders"; base = "https://wbtenders.gov.in"; home = "https://wbtenders.gov.in/" },
  @{ name = "newportal"; base = "https://tenders.wb.gov.in"; home = "https://tenders.wb.gov.in/nggepnic/" }
)

# ---------- district detection ----------
# weight 10 = the district's own name, 5 = portal short code, 1 = block / municipality.
# The longest match wins, so "paschim medinipur" beats a stray "medinipur".
$districtOrder = @(
  "murshidabad", "malda", "nadia", "birbhum", "hooghly", "howrah", "jalpaiguri",
  "jhargram", "north-24-parganas", "paschim-bardhaman", "paschim-medinipur",
  "purba-bardhaman", "purba-medinipur", "purulia", "south-24-parganas",
  "uttar-dinajpur", "alipurduar", "bankura", "cooch-behar",
  "dakshin-dinajpur", "darjeeling"
)

$districtNames = @{
  "murshidabad"        = "murshidabad"
  "malda"              = "malda|malda district"
  "nadia"              = "nadia"
  "birbhum"            = "birbhum"
  "hooghly"            = "hooghly|hugli"
  "howrah"             = "howrah"
  "jalpaiguri"         = "jalpaiguri"
  "jhargram"           = "jhargram|jhargram district"
  "north-24-parganas"  = "north 24 parganas|uttar 24 parganas|24 parganas north"
  "paschim-bardhaman"  = "paschim bardhaman|west bardhaman"
  "paschim-medinipur"  = "paschim medinipur|west midnapore|west medinipur"
  "purba-bardhaman"    = "purba bardhaman|east bardhaman"
  "purba-medinipur"    = "purba medinipur|east midnapore|east medinipur"
  "purulia"            = "purulia|puruliya"
  "south-24-parganas"  = "south 24 parganas|dakshin 24 parganas|24 parganas south"
  "uttar-dinajpur"     = "uttar dinajpur|north dinajpur"
  "alipurduar"         = "alipurduar|alipur duar"
  "bankura"            = "bankura"
  "cooch-behar"        = "cooch behar|coochbehar|cooch bihar"
  "dakshin-dinajpur"   = "dakshin dinajpur|south dinajpur"
  "darjeeling"         = "darjeeling"
}

$districtCodes = @{
  "murshidabad"        = "mbd|mbzp"
  "paschim-medinipur"  = "pmzp"
  "north-24-parganas"  = "n24p"
  "south-24-parganas"  = "s24p"
  "purba-bardhaman"    = "pbzp"
  "paschim-bardhaman"  = "aslzp|dgpzp"
}

$districtPlaces = @{
  "birbhum"            = "suri|bolpur|rampurhat|sainthia|saithia|dubrajpur|nalhati|mayureswar|rajnagar|khoyrasol|labpur|illambazar|nanoor|mahammad bazar|mohammad bazar"
  "hooghly"            = "chinsurah|chunchura|chandannagar|serampore|sreerampur|tarakeswar|arambagh|goghat|pursurah|dhaniakhali|polba|balagarh|pandua|haripal|singur|chanditala|jangipara|uttarpara"
  "howrah"             = "bally|uluberia|amta|udaynara|udaynarayanpur|bagnan|shyampur|domjur|jagatballavpur|panchla|sankrail"
  "jalpaiguri"         = "dhupguri|maynaguri|malbazar|nagrakata|rajganj|matiali|kranti|lataguri"
  "jhargram"           = "binpur|jamboni|gopiballavpur|nayagram|belpahari"
  "malda"              = "english bazar|old malda|chanchal|harishchandrapur|ratua|gazole|kaliachak|habibpur|bamongola|manikchak"
  "murshidabad"        = "berhampore|behrampore|baharampur|kandi|jangipur|beldanga|domkal|domkol|lalgola|sagardighi|raghunathganj|jiaganj|azimganj|dhulian|khargram|burwan|nabagram|naoda|nowda|raninagar|suti|farakka|hariharpara|bhagawangola|bharatpur|samserganj|samsherganj|jalangi"
  "nadia"              = "krishnanagar|ranaghat|naldanga|santipur|tehatta|karimpur|chapra|nakashipara|haringhata|chakdah|kalyani"
  "north-24-parganas"  = "barasat|barrackpore|barrackpur|bidhannagar|basirhat|bongaon|bangaon|habra|hashnabad|amdanga|deganga|swarupnagar|baduria|haroa|minakhan|sandeshkhali"
  "paschim-bardhaman"  = "asansol|durgapur|raniganj|jamuria|kulti|barabani|salanpur|pandabeswar|faridpur"
  "paschim-medinipur"  = "kharagpur|midnapore|medinipur|ghatal|salbani|keshpur|dantan|sabang|debra|pingla|narayangarh|mohanpur|keshiary|chandrakona|garhbeta|garbeta"
  "purba-bardhaman"    = "bardhaman|burdwan|katwa|kalna|memari|jamalpur|monteswar|ausgram|bhatar|raina|khandaghosh|galsi"
  "purba-medinipur"    = "tamluk|haldia|contai|kanthi|egra|mecheda|panskura|mahishadal|nandigram|sutahata|ramnagar|bhagabanpur|moyna"
  "purulia"            = "manbazar|jhalda|bagmundi|balarampur|barabazar|hura|kashipur|neturia|puncha|raghunathpur|santuri|arsha|adra"
  "south-24-parganas"  = "diamond harbour|baruipur|canning|kakdwip|mathurapur|sonarpur|mandirbazar|magrahat|falta|namkhana|patharpratima|basanti|gosaba|joynagar|jaynagar|budgebudge"
  "uttar-dinajpur"     = "raiganj|isampur|itahar|kaliaganj|hemtabad|chopra|goalpokhar|karandighi"
  "alipurduar"         = "falakata|kalchini|kumargram|madarihat|birpara|hasimara"
  "bankura"            = "khatra|indus|indas|sonamukhi|patrasayer|kotulpur|joypur|saltora|mejia|ranibandh|simlapal|taldangra|barjora|chhatna|gangajalghati|hirbandh|sarenga"
  "cooch-behar"        = "dinhata|mathabhanga|mekliganj|sitai|sitalkuchi|tufanganj|halua"
  "dakshin-dinajpur"   = "balurghat|gangarampur|bansihari|harirampur|kumarganj|hili|tapan"
  "darjeeling"         = "siliguri|kurseong|mirik|bijonbari|bijanbari|kharibari|naxalbari|phansidewa|matigara|sukhia"
}

$districtRules = @()
foreach ($id in $districtOrder) {
  if ($districtNames.ContainsKey($id)) {
    $districtRules += @{ id = $id; w = 10; pat = ($districtNames[$id] -replace ' ', '\s+') }
  }
  if ($districtCodes.ContainsKey($id)) {
    $districtRules += @{ id = $id; w = 5; pat = ('\b(' + $districtCodes[$id] + ')\b') }
  }
  if ($districtPlaces.ContainsKey($id)) {
    $districtRules += @{ id = $id; w = 1; pat = $districtPlaces[$id] }
  }
}

function Get-DistrictId {
  param([string]$text)
  if ([string]::IsNullOrWhiteSpace($text)) { return $null }
  $bestId = $null
  $bestScore = 0
  foreach ($rule in $districtRules) {
    $m = [regex]::Match($text, $rule.pat, [System.Text.RegularExpressions.RegexOptions]::IgnoreCase)
    if (-not $m.Success) { continue }
    $score = ($rule.w * 100) + $m.Length
    if ($score -gt $bestScore) { $bestScore = $score; $bestId = $rule.id }
  }
  return $bestId
}

function Get-Category {
  param([string]$title, [string]$ref)
  $text = "$title $ref"
  if ($text -match '(?i)municipality|municipal|pourasabha') { return "municipality" }
  if ($ref -match '(?i)WBMAD|MUNICIPAL|POURASABHA') { return "municipality" }
  if ($text -match '(?i)panchayat|panchayet|panchyat|\bgp\b|\bps\b|block') { return "block" }
  if ($ref -match 'ZP|ZILLA|PANCHAYAT|\bGP\b|\bPS\b') { return "block" }
  return "department"
}

if ($env:ES_TEST_ALL -eq "1") {
  $districtRules = @(@{ id = "murshidabad"; w = 10; pat = "." })
}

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
  return "ref:" + (([string]$t.referenceNo).ToUpperInvariant() -replace '[^A-Z0-9]', '') + "|" + (([string]$t.tenderTitle).ToUpperInvariant() -replace '[^A-Z0-9]', '')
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
$byKey = @{}
$byRef = @{}
foreach ($item in $existing) {
  if ($item.id) { $byId[[string]$item.id] = $item }
  $k = Get-Key $item
  if ($k) { $byKey[$k] = $item }
  $rk = ([string]$item.refNo).ToUpperInvariant() -replace '[^A-Z0-9]', ''
  if ($rk) {
    if (-not $byRef.ContainsKey($rk)) { $byRef[$rk] = @() }
    $byRef[$rk] += $item
  }
}

$added = 0
$dups = 0
$newItems = @()
$extended = 0
$districtHits = @{}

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
    if ([string]::IsNullOrWhiteSpace($title) -and [string]::IsNullOrWhiteSpace($ref)) { continue }

    $district = Get-DistrictId ("$title $ref")
    if ([string]::IsNullOrWhiteSpace($district)) { continue }

    $closing = ConvertFrom-PortalDate ([string]$t.closingDate)
    if ($null -eq $closing) { continue }
    if ($closing -lt (Get-Date).AddDays(-2)) { continue }

    $key = Get-Key $t
    $normRef = $ref.ToUpperInvariant() -replace '[^A-Z0-9]', ''
    $itemId = "auto-" + $src.name + "-" + ([string]$t.id)
    if ($byId.ContainsKey($itemId) -or $byKey.ContainsKey($key)) { $dups++; continue }

    $opening = ConvertFrom-PortalDate ([string]$t.BidOpeningDate)

    $item = [ordered]@{
      id          = $itemId
      title       = $title
      refNo       = $ref
      org         = ""
      type        = Get-Category $title $ref
      location    = $district
      district    = $district
      category    = ""
      value       = $null
      publishDate = $null
      closingDate = $closing.ToString("yyyy-MM-ddTHH:mm")
      openingDate = ""
      sourceUrl   = $src.base + "/"
      pdfUrl      = ""
      summary     = "Collected automatically from the official WB eProcurement portal. Open the portal for full details."
      addedAt     = (Get-Date).ToString("yyyy-MM-dd")
      auto        = $true
      demo        = $false
    }
    if ($null -ne $opening) { $item.openingDate = $opening.ToString("yyyy-MM-ddTHH:mm") }

    $byId[$itemId] = $item
    $byKey[$key] = $item
    if ($normRef) {
      if (-not $byRef.ContainsKey($normRef)) { $byRef[$normRef] = @() }
      $byRef[$normRef] += $item
    }
    $added++
    $newItems += $item
    if ($districtHits.ContainsKey($district)) { $districtHits[$district]++ } else { $districtHits[$district] = 1 }
  }

  # corrigendums: only update tenders we already track (date extensions)
  foreach ($c in $feed.corrigendums) {
    $cRef = [string]$c.referenceNo
    if ([string]::IsNullOrWhiteSpace($cRef)) { continue }
    $norm = ($cRef.ToUpperInvariant() -replace '[^A-Z0-9]', '')

    $targets = @()
    if ($byRef.ContainsKey($norm)) { $targets = @($byRef[$norm]) }
    if (-not $targets.Count) {
      foreach ($k in @($byRef.Keys)) {
        if ($k.Length -ge 8 -and $norm.StartsWith($k)) { $targets = @($byRef[$k]); break }
      }
    }
    if (-not $targets.Count) { continue }

    $newClose = ConvertFrom-PortalDate ([string]$c.closingDate)
    if ($null -eq $newClose) { continue }
    $newOpen = ConvertFrom-PortalDate ([string]$c.BidOpeningDate)

    foreach ($target in $targets) {
      $oldClose = $null
      try { $oldClose = [datetime]::ParseExact([string]$target.closingDate, "yyyy-MM-ddTHH:mm", [System.Globalization.CultureInfo]::InvariantCulture) } catch { }
      if ($null -ne $oldClose -and $newClose -le $oldClose) { continue }

      $target.closingDate = $newClose.ToString("yyyy-MM-ddTHH:mm")
      if ($null -ne $newOpen) { $target.openingDate = $newOpen.ToString("yyyy-MM-ddTHH:mm") }
      $target.extended = $true
      $byId[[string]$target.id] = $target
      $extended++
    }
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
$all = @($all | Sort-Object -Property closingDate, refNo, title | Select-Object -First 500)

$outJson = ConvertTo-Json -InputObject $all -Depth 6 -Compress
if ($all.Count -eq 0 -or [string]::IsNullOrWhiteSpace($outJson)) { $outJson = "[]" }

$utf8 = New-Object System.Text.UTF8Encoding($false)
$autoDir = Split-Path -Parent $autoPath
if ($autoDir -and -not (Test-Path -LiteralPath $autoDir)) { New-Item -ItemType Directory -Force -Path $autoDir | Out-Null }
[System.IO.File]::WriteAllText($autoPath, $outJson, $utf8)

# tenders found for the first time in this run (for alerts / digest)
$newPath = $NewPath
if ([string]::IsNullOrWhiteSpace($newPath)) { $newPath = Join-Path $root "scripts\new-tenders.json" }
$newDir = Split-Path -Parent $newPath
if ($newDir -and -not (Test-Path -LiteralPath $newDir)) { New-Item -ItemType Directory -Force -Path $newDir | Out-Null }
$newJson = ConvertTo-Json -InputObject @($newItems) -Depth 6 -Compress
if ($newItems.Count -eq 0 -or [string]::IsNullOrWhiteSpace($newJson)) { $newJson = "[]" }
[System.IO.File]::WriteAllText($newPath, $newJson, $utf8)

$districtSummary = ($districtHits.GetEnumerator() | Sort-Object Name | ForEach-Object { $_.Key + ":" + $_.Value }) -join " "
Write-Output ("added=" + $added + " dup=" + $dups + " extended=" + $extended + " total=" + $all.Count)
if ($districtSummary) { Write-Output ("districts " + $districtSummary) }

# GitHub's pwsh wrapper exits with $LASTEXITCODE, and curl returns non-zero on
# timeouts. A portal being down must not fail the job, so reset it here.
$global:LASTEXITCODE = 0
