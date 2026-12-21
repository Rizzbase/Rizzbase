param(
  [string]$RepoPath = "",
  [string]$Branch = "crash-recovery-kill-points",
  [string]$ReportPath = ""
)
$ErrorActionPreference = "Continue"
$packDir = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not $ReportPath) { $ReportPath = Join-Path $packDir ("PR42-Windows-Report-" + (Get-Date -Format "yyyyMMdd-HHmmss") + ".txt") }
$logPath = [IO.Path]::ChangeExtension($ReportPath, ".log.txt")
$stages = Import-Csv (Join-Path $packDir "stages.csv")
if ($stages.Count -ne 101) { Write-Host "FAIL: stages.csv must contain 101 stages, found $($stages.Count)"; exit 2 }

function Need($name, $hint) {
  if (-not (Get-Command $name -ErrorAction SilentlyContinue)) {
    Write-Host "FAIL: $name is not installed or not on PATH. $hint"
    exit 2
  }
}
Need "go" "Install Go from https://go.dev/dl/ then open a new PowerShell window."
Need "git" "Install Git for Windows from https://git-scm.com/download/win then open a new PowerShell window."
$goVersion = (& go version) 2>&1 | Out-String
Write-Host $goVersion.Trim()

if (-not $RepoPath) {
  $RepoPath = Join-Path $packDir "Rizzbase"
  if (-not (Test-Path (Join-Path $RepoPath ".git"))) {
    Write-Host "Cloning Rizzbase PR42 branch..."
    & git clone --branch $Branch --single-branch https://github.com/Rizzbase/Rizzbase.git $RepoPath
    if ($LASTEXITCODE -ne 0) { Write-Host "FAIL: clone failed"; exit 2 }
  }
}
Push-Location $RepoPath
try {
  & git fetch origin $Branch
  & git checkout $Branch
  if ($LASTEXITCODE -ne 0) { Write-Host "FAIL: could not checkout $Branch"; exit 2 }
  $commit = (& git rev-parse HEAD).Trim()
  $engine = Join-Path $RepoPath "engine"
  if (-not (Test-Path (Join-Path $engine "storage\crash_stages_test.go"))) {
    Write-Host "FAIL: engine\storage\crash_stages_test.go not found. Wrong branch or checkout."
    exit 2
  }
  Write-Host "Running all 101 kill stages in one run. No manual sequencing needed..."
  Push-Location $engine
  try {
    $pattern = "Test(V1Modify|V1Create|PagedModify|PagedCreate)CrashStages"
    & go test ./storage -run $pattern -v -count=1 -timeout 30m 2>&1 | Tee-Object -FilePath $logPath
    $testExit = $LASTEXITCODE
  } finally { Pop-Location }
} finally { Pop-Location }

$log = Get-Content $logPath -Raw
$results = @()
foreach ($s in $stages) {
  $escaped = [regex]::Escape($s.subtest)
  if ($log -match "--- PASS: $escaped \(") { $status = "PASS" }
  elseif ($log -match "--- FAIL: $escaped \(") { $status = "FAIL" }
  else { $status = "MISSING" }
  $results += [pscustomobject]@{ Number=$s.number; Format=$s.format; Stage=$s.stage; Status=$status }
}
$pass = @($results | Where-Object Status -eq "PASS").Count
$fail = @($results | Where-Object Status -eq "FAIL").Count
$missing = @($results | Where-Object Status -eq "MISSING").Count
$overall = if ($pass -eq 101 -and $testExit -eq 0) { "PASS" } else { "FAIL" }

$lines = @()
$lines += "Rizzbase PR42 Windows kill stage report"
$lines += "Overall: $overall"
$lines += "Date: $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss zzz')"
$lines += "Machine: $env:COMPUTERNAME"
$lines += "Windows: $([Environment]::OSVersion.VersionString)"
$lines += "Go: $($goVersion.Trim())"
$lines += "Branch: $Branch"
$lines += "Commit: $commit"
$lines += "Stages: 101 total, $pass pass, $fail fail, $missing missing"
$lines += "Claim level: app crash only. This does not prove operating system crash or power loss recovery."
$lines += "Note: directory sync is skipped by design on Windows."
$lines += ""
foreach ($r in $results) { $lines += ("{0,3}. [{1}] {2} / {3}" -f $r.Number, $r.Status, $r.Format, $r.Stage) }
$lines += ""
$lines += "Full go test log saved beside this report: $logPath"
$lines | Set-Content -Path $ReportPath -Encoding UTF8
Write-Host ""
Write-Host "Report written: $ReportPath"
Write-Host "Overall: $overall ($pass/101 pass, $fail fail, $missing missing)"
Write-Host "Paste the report file back for review."
if ($overall -eq "PASS") { exit 0 } else { exit 1 }
