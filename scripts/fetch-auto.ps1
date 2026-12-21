# E solution.in - auto tender collector (ALL active tenders of West Bengal)
# Runs from the local runner (Windows Task Scheduler / run-local.ps1) or manually.
# No captcha, no login. Uses the portal's public organisation-wise active tender
# list: POST /nggepnic_home_service/home/front-end-latest-active-tenders-orgwise
# together with the public active organisation dropdown.
# Stores every active tender statewide (all districts, all organisations) and
# writes the merged list to the store file.
# NOTE: keep this file ASCII-only (Windows PowerShell 5.1 reads it as ANSI).

param(
  [string]$StorePath = "",
  [string]$NewPath = "",
  [string]$ValueCachePath = "",
  [string]$WorkCachePath = ""
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$autoPath = $StorePath
if ([string]::IsNullOrWhiteSpace($autoPath)) { $autoPath = Join-Path $root "auto-tenders.json" }

$UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.7977.167 Safari/537.36"
$BASE = "https://tenders.wb.gov.in"
$SVC = $BASE + "/nggepnic_home_service"
$PAGE_SIZE = 50
$MAX_ORG_ATTEMPTS = 3

# ---------- HTTP client (portal rejects some raw/curl JSON posts; .NET works) ----------
Add-Type -AssemblyName System.Net.Http
$script:handler = $null
$script:client = $null

function Connect-Portal {
  if ($script:client) { try { $script:client.Dispose() } catch { } }
  $script:handler = New-Object System.Net.Http.HttpClientHandler
  $script:handler.CookieContainer = New-Object System.Net.CookieContainer
  $script:handler.AutomaticDecompression = ([System.Net.DecompressionMethods]::GZip -bor [System.Net.DecompressionMethods]::Deflate)
  $script:client = New-Object System.Net.Http.HttpClient($script:handler)
  $script:client.Timeout = [TimeSpan]::FromSeconds(45)
  $script:client.DefaultRequestHeaders.TryAddWithoutValidation("User-Agent", $UA) | Out-Null
  $script:client.DefaultRequestHeaders.TryAddWithoutValidation("Accept", "application/json, text/plain, */*") | Out-Null
  $script:client.DefaultRequestHeaders.TryAddWithoutValidation("Accept-Language", "en-US") | Out-Null
  $script:client.DefaultRequestHeaders.TryAddWithoutValidation("Referer", ($BASE + "/")) | Out-Null
  $script:client.DefaultRequestHeaders.TryAddWithoutValidation("Origin", $BASE) | Out-Null
  $null = $script:client.GetAsync($BASE + "/nggepnic/").Result
  $tok = $script:client.GetAsync($SVC + "/home/getToken").Result
  $null = $tok.Content.ReadAsByteArrayAsync().Result
}

function Post-PortalJson {
  param([string]$Path, [string]$Body, [int]$Attempts = 3)
  $lastErr = ""
  for ($a = 1; $a -le $Attempts; $a++) {
    try {
      $req = New-Object System.Net.Http.HttpRequestMessage([System.Net.Http.HttpMethod]::Post, ($SVC + $Path))
      $req.Content = New-Object System.Net.Http.StringContent($Body, [System.Text.Encoding]::UTF8, "application/json")
      $resp = $script:client.SendAsync($req).Result
      $status = [int]$resp.StatusCode
      $bytes = $resp.Content.ReadAsByteArrayAsync().Result
      $text = [System.Text.Encoding]::UTF8.GetString($bytes)
      if ($status -eq 200) { return $text }
      $lastErr = "HTTP " + $status + " " + ($text -replace '\s+', ' ')
      if ($lastErr.Length -gt 160) { $lastErr = $lastErr.Substring(0, 160) }
      if ($status -eq 400) { break }
    } catch {
      $lastErr = $_.Exception.Message
    }
    Start-Sleep -Milliseconds (700 * $a)
    if ($a -ge 2) { try { Connect-Portal } catch { } }
  }
  throw ("portal request failed (" + $Path + "): " + $lastErr)
}

# ---------- district detection ----------
# weight 10 = the district's own name, 5 = portal short code, 1 = block / town.
$districtOrder = @(
  "murshidabad", "malda", "nadia", "birbhum", "hooghly", "howrah", "jalpaiguri",
  "jhargram", "north-24-parganas", "paschim-bardhaman", "paschim-medinipur",
  "purba-bardhaman", "purba-medinipur", "purulia", "south-24-parganas",
  "uttar-dinajpur", "alipurduar", "bankura", "cooch-behar",
  "dakshin-dinajpur", "darjeeling", "kalimpong"
)

$districtNames = @{
  "murshidabad"        = "murshidabad"
  "malda"              = "malda|maldah"
  "nadia"              = "nadia"
  "birbhum"            = "birbhum"
  "hooghly"            = "hooghly|hugli"
  "howrah"             = "howrah"
  "jalpaiguri"         = "jalpaiguri"
  "jhargram"           = "jhargram"
  "north-24-parganas"  = "north 24 parganas|uttar 24 parganas|24 parganas north|24 parganas \(n\)|24 pgs \(n\)|24 pgs north"
  "paschim-bardhaman"  = "paschim bardhaman|west bardhaman|bardhaman paschim"
  "paschim-medinipur"  = "paschim medinipur|paschim midnapore|west midnapore|west medinipur|medinipur paschim"
  "purba-bardhaman"    = "purba bardhaman|east bardhaman|bardhaman purba|bardhaman|burdwan"
  "purba-medinipur"    = "purba medinipur|purba midnapore|east midnapore|east medinipur|medinipur purba"
  "purulia"            = "purulia|puruliya"
  "south-24-parganas"  = "south 24 parganas|dakshin 24 parganas|24 parganas south|24 parganas \(s\)|24 pgs \(s\)|24 pgs south"
  "uttar-dinajpur"     = "uttar dinajpur|north dinajpur"
  "alipurduar"         = "alipurduar|alipur duar"
  "bankura"            = "bankura"
  "cooch-behar"        = "cooch behar|coochbehar|cooch bihar"
  "dakshin-dinajpur"   = "dakshin dinajpur|south dinajpur"
  "darjeeling"         = "darjeeling"
  "kalimpong"          = "kalimpong"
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
  "hooghly"            = "chinsurah|chunchura|chandannagar|serampore|sreerampur|tarakeswar|arambagh|goghat|pursurah|dhaniakhali|polba|balagarh|pandua|haripal|singur|chanditala|jangipara|uttarpara|dankuni"
  "howrah"             = "bally|uluberia|amta|udaynara|udaynarayanpur|bagnan|shyampur|domjur|jagatballavpur|panchla|sankrail"
  "jalpaiguri"         = "dhupguri|maynaguri|malbazar|nagrakata|rajganj|matiali|kranti|lataguri"
  "jhargram"           = "binpur|jamboni|gopiballavpur|nayagram|belpahari"
  "malda"              = "english bazar|old malda|chanchal|harishchandrapur|ratua|gazole|kaliachak|habibpur|bamongola|manikchak"
  "murshidabad"        = "berhampore|behrampore|baharampur|kandi|jangipur|beldanga|domkal|domkol|lalgola|sagardighi|raghunathganj|jiaganj|azimganj|dhulian|khargram|burwan|nabagram|naoda|nowda|raninagar|suti|farakka|hariharpara|bhagawangola|bharatpur|samserganj|samsherganj|jalangi"
  "nadia"              = "krishnanagar|ranaghat|naldanga|santipur|tehatta|karimpur|chapra|nakashipara|haringhata|chakdah|kalyani"
  "north-24-parganas"  = "barasat|barrackpore|barrackpur|bidhannagar|basirhat|bongaon|bangaon|habra|hashnabad|amdanga|deganga|swarupnagar|baduria|haroa|minakhan|sandeshkhali|ashokenagar|ashoknagar|kalyangarh|panihati"
  "paschim-bardhaman"  = "asansol|durgapur|raniganj|jamuria|kulti|barabani|salanpur|pandabeswar|andal"
  "paschim-medinipur"  = "kharagpur|midnapore|medinipur|ghatal|salbani|keshpur|dantan|sabang|debra|pingla|narayangarh|mohanpur|keshiary|chandrakona|garhbeta|garbeta"
  "purba-bardhaman"    = "katwa|kalna|memari|jamalpur|monteswar|ausgram|bhatar|raina|khandaghosh|galsi"
  "purba-medinipur"    = "tamluk|haldia|contai|kanthi|egra|mecheda|panskura|mahishadal|nandigram|sutahata|ramnagar|bhagabanpur|moyna"
  "purulia"            = "manbazar|jhalda|bagmundi|balarampur|barabazar|hura|kashipur|neturia|puncha|raghunathpur|santuri|arsha|adra"
  "south-24-parganas"  = "diamond harbour|baruipur|canning|kakdwip|mathurapur|sonarpur|mandirbazar|magrahat|falta|namkhana|patharpratima|basanti|gosaba|joynagar|jaynagar|budgebudge"
  "uttar-dinajpur"     = "raiganj|isampur|itahar|kaliaganj|hemtabad|chopra|goalpokhar|karandighi|dalkhola"
  "alipurduar"         = "falakata|kalchini|kumargram|madarihat|birpara|hasimara"
  "bankura"            = "khatra|indus|indas|sonamukhi|patrasayer|kotulpur|joypur|saltora|mejia|ranibandh|simlapal|taldangra|barjora|chhatna|gangajalghati|hirbandh|sarenga"
  "cooch-behar"        = "dinhata|mathabhanga|mekliganj|sitai|sitalkuchi|tufanganj|halua"
  "dakshin-dinajpur"   = "balurghat|gangarampur|bansihari|harirampur|kumarganj|hili|tapan"
  "darjeeling"         = "siliguri|kurseong|mirik|bijonbari|bijanbari|kharibari|naxalbari|phansidewa|matigara|sukhia"
  "kalimpong"          = "kalimpong|pedong|gorubathan|algarah"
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
  # normalise hyphens / dashes so "North 24-Parganas", "Paschim-Bardhaman" etc. match
  $text = $text -replace '[\u2010-\u2015-]', ' '
  # undivided Bardhaman: route industrial towns to Paschim, rest to Purba
  if ($text -match '(?i)paschim\s+bardhaman|west\s+bardhaman|\basansol\b|\bdurgapur\b|\braniganj\b|\bkulti\b|\bjamuria\b|\bandal\b|\bpandabeswar\b|\bbarabani\b|\bsalanpur\b') { return "paschim-bardhaman" }
  if ($text -match '(?i)purba\s+bardhaman|east\s+bardhaman') { return "purba-bardhaman" }
  # undivided Medinipur: explicit Purba / Paschim name wins over generic town names
  if ($text -match '(?i)paschim\s+medinipur|paschim\s+midnapore|west\s+medinipur|west\s+midnapore') { return "paschim-medinipur" }
  if ($text -match '(?i)purba\s+medinipur|purba\s+midnapore|east\s+medinipur|east\s+midnapore') { return "purba-medinipur" }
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
  param([string]$orgDept, [string]$title, [string]$ref)
  $text = "$orgDept $title $ref"
  if ($text -match '(?i)municipality|municipal corporation|municipal council|pourasabha|\bWBMAD\b') { return "municipality" }
  if ($ref -match '(?i)WBMAD|MUNICIPAL|POURASABHA') { return "municipality" }
  if ($text -match '(?i)panchayat|panchayet|panchyat|\bzilla parishad\b|\bgram panchayat\b|\bBDO\b|\bGP\b|\bPS\b|\bblock\b') { return "block" }
  if ($ref -match '(?i)\bZP\b|ZILLA|PANCHAYAT|\bGP\b|\bPS\b') { return "block" }
  return "department"
}

# ---------- date parsing ----------
$dateFormats = [string[]]@(
  "dd-MMM-yyyy hh:mm tt", "d-MMM-yyyy hh:mm tt", "dd-MMM-yyyy h:mm tt", "d-MMM-yyyy h:mm tt",
  "dd-MM-yyyy hh:mm tt", "dd-MM-yyyy h:mm tt", "dd-MM-yyyy HH:mm", "dd-MMM-yyyy HH:mm"
)
$inv = [System.Globalization.CultureInfo]::InvariantCulture

function ConvertFrom-PortalDate {
  param([string]$s)
  if ([string]::IsNullOrWhiteSpace($s)) { return $null }
  $v = $s.Trim()
  $dt = [datetime]::MinValue
  if ([datetime]::TryParseExact($v, $dateFormats, $inv, [System.Globalization.DateTimeStyles]::None, [ref]$dt)) { return $dt }
  if ([datetime]::TryParse($v, $inv, [System.Globalization.DateTimeStyles]::None, [ref]$dt)) { return $dt }
  return $null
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
foreach ($item in $existing) {
  if ($item.id) {
    # re-run district detection for rows pulled from the store (fixes older rows
    # and keeps the mapping consistent when rules improve)
    if ($item.auto -and ($item.org -or $item.title)) {
      $d2 = Get-DistrictId ([string]$item.org + " " + [string]$item.title + " " + [string]$item.refNo)
      if ([string]::IsNullOrWhiteSpace($d2)) { $d2 = "" }
      $item.district = $d2
      $item.location = $d2
    }
    $byId[[string]$item.id] = $item
  }
}
$existingCount = $byId.Count

# ---------- connect and get organisation list ----------
Connect-Portal
$orgText = Post-PortalJson -Path "/activesearch/get-org-list-active" -Body "{}"
if ([string]::IsNullOrWhiteSpace($orgText)) { throw "portal returned empty organisation list" }
$orgJson = $orgText | ConvertFrom-Json
$orgs = @()
foreach ($o in @($orgJson.dropdownList)) { if ($o -and $o.stringValue) { $orgs += [string]$o.stringValue } }
if ($orgs.Count -eq 0) { throw "portal organisation list is empty" }
Write-Output ("organisations=" + $orgs.Count)

$today = (Get-Date).ToString("yyyy-MM-dd")
$summaryText = "Collected automatically from the official WB eProcurement portal. Open the portal for full details."
$sourceUrl = $BASE + "/"

$fetchedItems = 0
$newCount = 0
$updatedCount = 0
$failedOrgs = 0
$seen = @{}
$newItems = New-Object System.Collections.ArrayList
$districtHits = @{}
$orgsWithData = 0
$orgIndex = 0

foreach ($org in $orgs) {
  $orgIndex++
  $count = 0
  $collectedForOrg = 0
  $offset = 0
  $failed = $false
  try {
    $firstBody = '{"limit":"' + $PAGE_SIZE + '","offset":0,"isCountRequest":true,"org":' + (ConvertTo-Json -InputObject $org -Compress) + '}'
    $text = Post-PortalJson -Path "/home/front-end-latest-active-tenders-orgwise" -Body $firstBody -Attempts $MAX_ORG_ATTEMPTS
    if (-not [string]::IsNullOrWhiteSpace($text)) {
      $page = $text | ConvertFrom-Json
      if ($null -ne $page.tendersCount) { $count = [int]$page.tendersCount }
      $items = @($page.frontEndLatestActiveTendersList)
      if ($count -gt 0) { $orgsWithData++ }
      $more = $true
      while ($more) {
        if ($items.Count -gt 0) {
          foreach ($t in $items) {
            if ($null -eq $t) { continue }
            $wid = [string]$t.workItemId
            if ([string]::IsNullOrWhiteSpace($wid)) { $wid = [string]$t.tenderId }
            $title = [string]$t.tenderTitle
            $ref = [string]$t.tenderRefNo
            if ([string]::IsNullOrWhiteSpace($wid)) { continue }
            if ([string]::IsNullOrWhiteSpace($title) -and [string]::IsNullOrWhiteSpace($ref)) { continue }
            $itemId = "auto-wb-" + $wid
            if ($seen.ContainsKey($itemId)) { continue }
            $seen[$itemId] = $true

            $closing = ConvertFrom-PortalDate ([string]$t.closingDate)
            if ($null -eq $closing) { continue }
            $opening = ConvertFrom-PortalDate ([string]$t.openingDate)
            $publish = ConvertFrom-PortalDate ([string]$t.publishDate)
            $orgDept = [string]$t.orgDept

            if ([string]::IsNullOrWhiteSpace($title)) { $title = $ref }
            $district = Get-DistrictId ($orgDept + " " + $title + " " + $ref)
            if ([string]::IsNullOrWhiteSpace($district)) { $district = "" }

            $old = $byId[$itemId]
            $addedAt = $today
            $wasExtended = $false
            $isNew = $true
            if ($null -ne $old) {
              $isNew = $false
              if ($old.addedAt) { $addedAt = [string]$old.addedAt }
              if ($old.extended) { $wasExtended = $true }
            }

            # Store the official Tender ID (e.g. 2026_ZPHD_5097092_3) in the
            # summary column for auto rows. The app uses it to take the user to
            # this exact work on the official portal. Summary text is hidden for
            # auto rows, so this marker is never shown as a description.
            $tenderId = ""
            if ($null -ne $t.tenderId) { $tenderId = ([string]$t.tenderId).Trim() }
            if ($tenderId -notmatch '^[A-Za-z0-9_\-]+$') { $tenderId = "" }
            $summaryVal = $summaryText
            if ($tenderId) {
              $summaryVal = "TENDERID:" + $tenderId
            } elseif ($null -ne $old -and ([string]$old.summary) -match '^TENDERID:') {
              $summaryVal = [string]$old.summary
            }

            $item = [ordered]@{
              id          = $itemId
              title       = $title
              refNo       = $ref
              org         = $orgDept
              type        = Get-Category $orgDept $title $ref
              location    = $district
              district    = $district
              category    = ""
              workDesc    = ""
              value       = $null
              publishDate = ""
              closingDate = $closing.ToString("yyyy-MM-ddTHH:mm")
              openingDate = ""
              sourceUrl   = $sourceUrl
              pdfUrl      = ""
              summary     = $summaryVal
              addedAt     = $addedAt
              auto        = $true
              demo        = $false
              extended    = $wasExtended
            }
            if ($null -ne $opening) { $item.openingDate = $opening.ToString("yyyy-MM-ddTHH:mm") }
            if ($null -ne $publish) { $item.publishDate = $publish.ToString("yyyy-MM-ddTHH:mm") }
            if ($null -ne $old -and $null -ne $old.value -and [string]$old.value -ne "") {
              $oldNum = 0.0
              if ([double]::TryParse([string]$old.value, [System.Globalization.NumberStyles]::Float, $inv, [ref]$oldNum)) { $item.value = $oldNum }
            }
            if ($null -ne $old -and $null -ne $old.workDesc -and [string]$old.workDesc -ne "") {
              $item.workDesc = [string]$old.workDesc
            }

            $byId[$itemId] = $item
            $fetchedItems++
            $collectedForOrg++
            if ($isNew) {
              $newCount++
              [void]$newItems.Add($item)
            } else {
              $updatedCount++
            }
            if ($district) {
              if ($districtHits.ContainsKey($district)) { $districtHits[$district]++ } else { $districtHits[$district] = 1 }
            }
          }
        }
        $offset += $items.Count
        if ($items.Count -lt $PAGE_SIZE -or $offset -ge $count) { $more = $false; break }
        $nextBody = '{"limit":"' + $PAGE_SIZE + '","offset":' + $offset + ',"isCountRequest":false,"org":' + (ConvertTo-Json -InputObject $org -Compress) + '}'
        $text = Post-PortalJson -Path "/home/front-end-latest-active-tenders-orgwise" -Body $nextBody -Attempts $MAX_ORG_ATTEMPTS
        if ([string]::IsNullOrWhiteSpace($text)) { $more = $false; break }
        $page = $text | ConvertFrom-Json
        $items = @($page.frontEndLatestActiveTendersList)
        if ($items.Count -eq 0) { $more = $false }
        Start-Sleep -Milliseconds 40
      }
    }
  } catch {
    $failed = $true
    $failedOrgs++
    Write-Output ("org FAILED: " + $org + " :: " + ($_.Exception.Message -replace '\s+', ' '))
  }
  if ($count -gt 0 -and $collectedForOrg -gt 0) {
    Write-Output ("org " + $collectedForOrg + "/" + $count + " " + $org)
  }
  if ($orgIndex % 50 -eq 0) { Write-Output ("progress " + $orgIndex + "/" + $orgs.Count + " fetched=" + $fetchedItems) }
  Start-Sleep -Milliseconds 30
}

# ---------- prune old ----------
$cutoff = (Get-Date).AddDays(-1)
$allList = New-Object System.Collections.ArrayList
foreach ($v in $byId.Values) {
  if (-not $v.closingDate) { continue }
  $d = [datetime]::MinValue
  if ([datetime]::TryParseExact([string]$v.closingDate, "yyyy-MM-ddTHH:mm", $inv, [System.Globalization.DateTimeStyles]::None, [ref]$d)) {
    if ($d -gt $cutoff) { [void]$allList.Add($v) }
  } else {
    $dto = [datetimeoffset]::MinValue
    if ([datetimeoffset]::TryParse([string]$v.closingDate, $inv, [System.Globalization.DateTimeStyles]::None, [ref]$dto)) {
      if ($dto.UtcDateTime -gt (Get-Date).ToUniversalTime().AddDays(-1)) { [void]$allList.Add($v) }
    }
  }
}
$all = @($allList | Sort-Object -Property closingDate, refNo, title | Select-Object -First 60000)

# ---------- fill tender value + work description (public detail endpoint) ----------
# The orgwise list endpoint returns tenderValue = null and often a reference-only
# tenderTitle (same as the tender reference). The portal's public detail endpoint
# (POST /home/tender-details {workItemId}) returns
# tenderOtherInfo.tenderWorkItemDetails.tenderValue for tenders where the
# department publishes the value (showTenderValue = true) and
# tenderOtherInfo.tenderWorkItemDetails.workDescription for the actual work /
# scheme name. No captcha / login. Local caches keep tenders that have no
# published value / description from being re-asked.
$valueCachePath = $ValueCachePath
if ([string]::IsNullOrWhiteSpace($valueCachePath)) { $valueCachePath = Join-Path $root "scripts\value-cache.txt" }
$valueCache = @{}
if (Test-Path -LiteralPath $valueCachePath) {
  try {
    foreach ($line in [System.IO.File]::ReadAllLines($valueCachePath)) {
      if ([string]::IsNullOrWhiteSpace($line)) { continue }
      $p = $line.IndexOf("=")
      if ($p -le 0) { continue }
      $valueCache[$line.Substring(0, $p)] = $line.Substring($p + 1)
    }
  } catch { $valueCache = @{} }
}

$workCachePath = $WorkCachePath
if ([string]::IsNullOrWhiteSpace($workCachePath)) { $workCachePath = Join-Path $root "scripts\work-cache.txt" }
$workCache = @{}
if (Test-Path -LiteralPath $workCachePath) {
  try {
    foreach ($line in [System.IO.File]::ReadAllLines($workCachePath, [System.Text.Encoding]::UTF8)) {
      if ([string]::IsNullOrWhiteSpace($line)) { continue }
      $p = $line.IndexOf("=")
      if ($p -le 0) { continue }
      $workCache[$line.Substring(0, $p)] = $line.Substring($p + 1)
    }
  } catch { $workCache = @{} }
}

function Clean-WorkDesc {
  param([string]$s)
  if ([string]::IsNullOrWhiteSpace($s)) { return "" }
  $v = $s -replace '[\r\n\t]+', ' '
  $v = $v -replace '\s{2,}', ' '
  $v = $v.Trim()
  if ($v.Length -gt 1200) { $v = $v.Substring(0, 1200).Trim() }
  return $v
}

$detailCands = New-Object System.Collections.ArrayList
$valueHave = 0
$workHave = 0
foreach ($v in $all) {
  if (-not $v.auto) { continue }
  $idStr = [string]$v.id
  if (-not $idStr.StartsWith("auto-wb-")) { continue }
  $wid = $idStr.Substring(8)

  # value: keep known value, else use cache, else ask the detail endpoint
  $needValue = $false
  $num = 0.0
  if ($null -ne $v.value -and [string]$v.value -ne "" -and [double]::TryParse([string]$v.value, [System.Globalization.NumberStyles]::Float, $inv, [ref]$num) -and $num -gt 0) {
    $v.value = $num
    $valueHave++
    if (-not $valueCache.ContainsKey($wid)) { $valueCache[$wid] = $num.ToString("0.######", $inv) }
  } elseif ($valueCache.ContainsKey($wid)) {
    $cv = [string]$valueCache[$wid]
    if ($cv -ne "" -and $cv -ne "-") {
      $num = 0.0
      if ([double]::TryParse($cv, [System.Globalization.NumberStyles]::Float, $inv, [ref]$num) -and $num -gt 0) {
        $v.value = $num
        $valueHave++
      }
    }
  } else {
    $needValue = $true
  }

  # work description: prefer cache, keep pulled value (and seed cache), else ask
  $wdProp = ""
  if ($null -ne $v.workDesc) { $wdProp = Clean-WorkDesc ([string]$v.workDesc) }
  if ($workCache.ContainsKey($wid)) {
    $cw = [string]$workCache[$wid]
    if ($cw -ne "" -and $cw -ne "-") {
      $wdProp = Clean-WorkDesc $cw
      $v.workDesc = $wdProp
    } elseif ([string]::IsNullOrEmpty($wdProp)) {
      $v.workDesc = ""
    }
  } elseif ($wdProp) {
    $workCache[$wid] = $wdProp
    $v.workDesc = $wdProp
  }
  if ($wdProp) { $workHave++ }
  $needWork = -not $workCache.ContainsKey($wid)
  if ($needValue -or $needWork) {
    [void]$detailCands.Add(@{ item = $v; wid = $wid; needValue = $needValue; needWork = $needWork })
  }
}
Write-Output ("detail candidates=" + $detailCands.Count + " with_value=" + $valueHave + " with_work=" + $workHave)

$detailChecked = 0
$valueShown = 0
$workShown = 0
$detailFailed = 0
$detailBatchSize = 12
$valueDirty = 0
$workDirty = 0
$utf8c = New-Object System.Text.UTF8Encoding($false)

function Save-CacheFile {
  param([string]$Path, [hashtable]$Cache)
  try {
    $dir = Split-Path -Parent $Path
    if ($dir -and -not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
    $outLines = New-Object System.Collections.ArrayList
    foreach ($k in ($Cache.Keys | Sort-Object)) {
      $val = ([string]$Cache[$k]) -replace '[\r\n\t]+', ' '
      $val = ($val -replace '\s{2,}', ' ').Trim()
      if ($val -eq "") { $val = "-" }
      [void]$outLines.Add([string]$k + "=" + $val)
    }
    $tmpCache = $Path + ".tmp"
    [System.IO.File]::WriteAllLines($tmpCache, [string[]]$outLines.ToArray([string]), $utf8c)
    Move-Item -LiteralPath $tmpCache -Destination $Path -Force
  } catch { }
}

$candIdx = 0
while ($candIdx -lt $detailCands.Count) {
  $end = [Math]::Min($detailCands.Count, $candIdx + $detailBatchSize) - 1
  $batch = @($detailCands[$candIdx..$end])
  $candIdx = $end + 1
  $reqs = @()
  $tasks = @()
  foreach ($c in $batch) {
    try {
      $req = New-Object System.Net.Http.HttpRequestMessage([System.Net.Http.HttpMethod]::Post, ($SVC + "/home/tender-details"))
      $reqBody = '{"workItemId":' + (ConvertTo-Json -InputObject ([string]$c.wid) -Compress) + '}'
      $req.Content = New-Object System.Net.Http.StringContent($reqBody, [System.Text.Encoding]::UTF8, "application/json")
      $reqs += $req
      $tasks += $script:client.SendAsync($req)
    } catch {
      $reqs += $null
      $tasks += $null
    }
  }
  $validTasks = @($tasks | Where-Object { $null -ne $_ })
  if ($validTasks.Count -gt 0) {
    try { [System.Threading.Tasks.Task]::WaitAll([System.Threading.Tasks.Task[]]$validTasks) } catch { }
  }
  $authFail = $false
  for ($k = 0; $k -lt $batch.Count; $k++) {
    $c = $batch[$k]
    $task = $tasks[$k]
    $st = 0
    $txt = ""
    try {
      if ($null -ne $task) {
        $resp = $task.Result
        $st = [int]$resp.StatusCode
        $txt = $resp.Content.ReadAsStringAsync().Result
        $resp.Dispose()
      }
    } catch { $st = -1 }
    if ($null -ne $reqs[$k]) { try { $reqs[$k].Dispose() } catch { } }
    if ($st -eq 200) {
      $detailChecked++
      $parsedOk = $false
      $jj = $null
      try { $jj = $txt | ConvertFrom-Json; $parsedOk = ($null -ne $jj) } catch { $parsedOk = $false }
      if ($parsedOk) {
        $w = $jj.tenderOtherInfo.tenderWorkItemDetails
        if ($c.needValue) {
          $valueDirty++
          $saved = "-"
          try {
            $sv = ([string]$w.showTenderValue).ToLowerInvariant()
            $tv = [string]$w.tenderValue
            if ($sv -eq "true" -and -not [string]::IsNullOrWhiteSpace($tv)) {
              $clean = $tv -replace '[^0-9\.]', ''
              $num = 0.0
              if ([double]::TryParse($clean, [System.Globalization.NumberStyles]::Float, $inv, [ref]$num) -and $num -gt 0) {
                $saved = $num.ToString("0.######", $inv)
                $c.item.value = $num
                $valueShown++
              }
            }
          } catch { }
          $valueCache[[string]$c.wid] = $saved
        }
        if ($c.needWork) {
          $workDirty++
          $savedWork = "-"
          try {
            $wd = Clean-WorkDesc ([string]$w.workDescription)
            if ($wd) {
              $savedWork = $wd
              $c.item.workDesc = $wd
              $workShown++
            }
          } catch { }
          $workCache[[string]$c.wid] = $savedWork
        }
      }
    } else {
      if ($st -eq 401 -or $st -eq 403 -or $st -eq 419) { $authFail = $true }
      $detailFailed++
    }
  }
  if ($authFail) { try { Connect-Portal } catch { } }
  if ($valueDirty -ge 150) { Save-CacheFile -Path $valueCachePath -Cache $valueCache; $valueDirty = 0 }
  if ($workDirty -ge 400) { Save-CacheFile -Path $workCachePath -Cache $workCache; $workDirty = 0 }
  if (($candIdx % 600) -lt $detailBatchSize) {
    Write-Output ("detail progress " + [Math]::Min($candIdx, $detailCands.Count) + "/" + $detailCands.Count + " value=" + $valueShown + " work=" + $workShown + " failed=" + $detailFailed)
  }
  if ($candIdx -lt $detailCands.Count) { Start-Sleep -Milliseconds 8 }
}

# drop cache entries for tenders that are no longer active
$activeWids = @{}
foreach ($v in $all) {
  $idStr = [string]$v.id
  if ($v.auto -and $idStr.StartsWith("auto-wb-")) { $activeWids[$idStr.Substring(8)] = $true }
}
foreach ($k in @($valueCache.Keys)) {
  if (-not $activeWids.ContainsKey($k)) { $valueCache.Remove($k) }
}
foreach ($k in @($workCache.Keys)) {
  if (-not $activeWids.ContainsKey($k)) { $workCache.Remove($k) }
}
if ($detailCands.Count -gt 0 -or $valueDirty -gt 0) { Save-CacheFile -Path $valueCachePath -Cache $valueCache }
if ($detailCands.Count -gt 0 -or $workDirty -gt 0) { Save-CacheFile -Path $workCachePath -Cache $workCache }
$valueHidden = 0
$workMissing = 0
foreach ($v in $all) {
  if ($v.auto) {
    if ($null -eq $v.value -or [string]$v.value -eq "") { $valueHidden++ }
    if ([string]::IsNullOrWhiteSpace([string]$v.workDesc)) { $workMissing++ }
  }
}
Write-Output ("details checked=" + $detailChecked + " value_shown=" + $valueShown + " work_shown=" + $workShown + " failed=" + $detailFailed + " with_value=" + $valueHave + " missing_value=" + $valueHidden + " missing_work=" + $workMissing)

$utf8 = New-Object System.Text.UTF8Encoding($false)
$outJson = "[]"
if ($all.Count -gt 0) { $outJson = ConvertTo-Json -InputObject $all -Depth 6 -Compress }
if ([string]::IsNullOrWhiteSpace($outJson)) { $outJson = "[]" }
$autoDir = Split-Path -Parent $autoPath
if ($autoDir -and -not (Test-Path -LiteralPath $autoDir)) { New-Item -ItemType Directory -Force -Path $autoDir | Out-Null }
[System.IO.File]::WriteAllText($autoPath, $outJson, $utf8)

# tenders found for the first time in this run
$newPath = $NewPath
if ([string]::IsNullOrWhiteSpace($newPath)) { $newPath = Join-Path $root "scripts\new-tenders.json" }
$newDir = Split-Path -Parent $newPath
if ($newDir -and -not (Test-Path -LiteralPath $newDir)) { New-Item -ItemType Directory -Force -Path $newDir | Out-Null }
$newJson = "[]"
if ($newItems.Count -gt 0) { $newJson = ConvertTo-Json -InputObject @($newItems) -Depth 6 -Compress }
if ([string]::IsNullOrWhiteSpace($newJson)) { $newJson = "[]" }
[System.IO.File]::WriteAllText($newPath, $newJson, $utf8)

if ($script:client) { try { $script:client.Dispose() } catch { } }

$districtSummary = ($districtHits.GetEnumerator() | Sort-Object Name | ForEach-Object { $_.Key + ":" + $_.Value }) -join " "
Write-Output ("orgs=" + $orgs.Count + " orgs_with_data=" + $orgsWithData + " failed_orgs=" + $failedOrgs)
Write-Output ("fetched=" + $fetchedItems + " added=" + $newCount + " updated=" + $updatedCount + " existing=" + $existingCount + " total=" + $all.Count)
if ($districtSummary) { Write-Output ("districts " + $districtSummary) }
Write-Output ("unassigned=" + @($all | Where-Object { -not $_.district }).Count)

$global:LASTEXITCODE = 0
