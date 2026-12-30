param(
  [string]$Message = "",
  [string]$Version = "",
  [ValidateSet("patch", "minor", "major")]
  [string]$Bump = "patch",
  [string]$GitHubUser = "listening-ocean21",
  [switch]$NoCommit,
  [switch]$DryRun
)

$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $repoRoot

function Invoke-Git {
  param([Parameter(ValueFromRemainingArguments = $true)][string[]]$Args)
  & git @Args
  if ($LASTEXITCODE -ne 0) {
    throw "git $($Args -join ' ') failed with exit code $LASTEXITCODE"
  }
}

$branch = (git branch --show-current).Trim()
if (-not $branch) {
  throw "Detached HEAD is not supported. Please checkout your working branch first."
}

# 1. Resolve next standard SemVer tag: v<major>.<minor>.<patch> starting at v1.0.0
#    (major >= 1 ensures electron-updater treats it as newer than legacy v0.YYYYMMDD.N releases).
if ($Version) {
  $cleanVersion = $Version.Trim().TrimStart("v")
  if ($cleanVersion -notmatch '^\d+\.\d+\.\d+([.-][0-9A-Za-z.-]+)?$') {
    throw "Invalid SemVer version: $Version"
  }
} else {
  $best = $null
  $existingTags = @(git tag -l "v*")
  foreach ($t in $existingTags) {
    if ($t -match '^v(\d+)\.(\d+)\.(\d+)$') {
      $maj = [int]$Matches[1]
      $min = [int]$Matches[2]
      $pat = [int]$Matches[3]
      # Ignore legacy date-based 0.YYYYMMDD.N tags.
      if ($maj -lt 1) { continue }
      $candidate = [version]::new($maj, $min, $pat)
      if ($null -eq $best -or $candidate -gt $best) {
        $best = $candidate
      }
    }
  }
  if ($null -eq $best) {
    $cleanVersion = "1.0.0"
  } else {
    switch ($Bump) {
      "major" { $cleanVersion = "$($best.Major + 1).0.0" }
      "minor" { $cleanVersion = "$($best.Major).$($best.Minor + 1).0" }
      default { $cleanVersion = "$($best.Major).$($best.Minor).$($best.Build + 1)" }
    }
  }
}
$tag = "v$cleanVersion"

Write-Host "[release-harndock] Branch : $branch" -ForegroundColor Cyan
Write-Host "[release-harndock] Tag    : $tag" -ForegroundColor Cyan

# 2. Stage legitimate code changes (skip $null, docs/design/, temporary artifacts)
if (-not $NoCommit) {
  $includePaths = @(
    "apps",
    "packages",
    "scripts",
    "assets",
    ".github",
    "package.json",
    "pnpm-lock.yaml",
    "pnpm-workspace.yaml",
    "vite.config.ts",
    "release-harndock.ps1",
    "release-harndock.cmd",
    "restart-dev.cmd",
    "oxlint-plugin-t3code"
  ) | Where-Object { Test-Path (Join-Path $repoRoot $_) }

  $statusLines = @(git status --porcelain=v1 --untracked-files=all -- @includePaths)
  if ($statusLines.Count -gt 0) {
    Write-Host "[release-harndock] Files to commit ($($statusLines.Count)):" -ForegroundColor Yellow
    $statusLines | ForEach-Object { Write-Host "  $_" }

    $commitMsg = if ($Message.Trim()) { $Message.Trim() } else { "chore(harndock): release $tag" }
    if ($DryRun) {
      Write-Host "[release-harndock] [DryRun] Would stage & commit: $commitMsg" -ForegroundColor DarkGray
    } else {
      Invoke-Git add -- @includePaths
      Invoke-Git commit -m $commitMsg
    }
  } else {
    Write-Host "[release-harndock] No code changes to commit; will tag current HEAD." -ForegroundColor Green
  }
}

# 3. Create tag on HEAD
$headSha = (git rev-parse --short HEAD).Trim()
Write-Host "[release-harndock] Target : $headSha -> $tag" -ForegroundColor Cyan
if ($DryRun) {
  Write-Host "[release-harndock] [DryRun] Would create tag $tag on $headSha" -ForegroundColor DarkGray
} else {
  Invoke-Git tag -f $tag
}

# 4. Push branch + tag using origin URL (injecting GitHubUser@ for multi-account GCM)
$originUrl = (git remote get-url origin).Trim()
$pushUrl = $originUrl
if ($GitHubUser -and $originUrl -match '^https://github\.com/(.+)$') {
  $pushUrl = "https://$GitHubUser@github.com/$($Matches[1])"
}

if ($DryRun) {
  Write-Host "[release-harndock] [DryRun] Would push $branch and $tag to $originUrl" -ForegroundColor DarkGray
  exit 0
}

Write-Host "[release-harndock] Pushing $branch and $tag..." -ForegroundColor Cyan
Invoke-Git push $pushUrl $branch
Invoke-Git push $pushUrl $tag

$repoPath = if ($originUrl -match 'github\.com[:/](.+?)(?:\.git)?$') { $Matches[1] } else { "listening-ocean21/harndock" }
Write-Host ""
Write-Host "[release-harndock] Done! Release workflow triggered." -ForegroundColor Green
Write-Host "  Actions : https://github.com/$repoPath/actions/workflows/release-fork.yml"
Write-Host "  Release : https://github.com/$repoPath/releases/tag/$tag"
