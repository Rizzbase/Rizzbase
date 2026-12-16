# Rizzbase PR42 Windows kill stage test pack

One run checks all 101 real process kill stages from PR42 across both formats:

- V1 modify: 28 stages
- V1 create: 9 stages
- Paged modify: 35 stages
- Paged create: 29 stages
- Total: 101 stages

Claim level is app crash only. This does not prove operating system crash or power loss recovery. Directory sync is skipped by design on Windows.

## Before you run

Confirm Go is installed on your Windows machine:

```powershell
go version
```

If that fails, install Go from https://go.dev/dl/ and open a new PowerShell window. Git for Windows is also needed if the script must clone the branch.

## Run

Unzip the pack, open PowerShell in the unzipped folder, then run:

```powershell
powershell -ExecutionPolicy Bypass -File .\Run-RizzbasePR42WindowsKillStages.ps1
```

Or double click `Run-Pack.bat`.

The script checks Go and Git, clones branch `crash-recovery-kill-points` if no checkout is present, verifies `engine\storage\crash_stages_test.go`, runs all 101 stages in one `go test` run with no manual sequencing, then writes a paste ready report beside the script.

To use an existing checkout:

```powershell
powershell -ExecutionPolicy Bypass -File .\Run-RizzbasePR42WindowsKillStages.ps1 -RepoPath C:\path\to\Rizzbase
```

## Paste back

Paste the whole `PR42-Windows-Report-*.txt` file back for review. Keep the matching `.log.txt` file in case a stage fails.

PR42 stays draft. This pack does not merge or publish anything.
