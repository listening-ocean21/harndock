param(
  [string]$Message = "",
  [string]$Version = "",
  [ValidateSet("patch", "minor", "major")]
  [string]$Bump = "patch",
  [string]$GitHubUser = "listening-ocean21",
  [string]$Notes = "",
  [string]$NotesModel = "deepseek-flash",
  [switch]$NoAiNotes,
  [switch]$NoCommit,
  [switch]$DryRun
)

$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $repoRoot

function Invoke-Git {
  # 用自动变量 $args 透传：写成 param 时，git 的 -a/-f/-F 会被 PowerShell 绑定成函数自身的命名参数
  & git @args
  if ($LASTEXITCODE -ne 0) {
    throw "git $($args -join ' ') failed with exit code $LASTEXITCODE"
  }
}

function Get-PreviousReleaseTag {
  param([string]$CurrentTag)
  if ($CurrentTag -notmatch '^v(\d+)\.(\d+)\.(\d+)$') {
    throw "Invalid release tag: $CurrentTag"
  }
  $current = [version]::new([int]$Matches[1], [int]$Matches[2], [int]$Matches[3])
  $best = $null
  foreach ($t in @(git tag -l "v*")) {
    if ($t -match '^v(\d+)\.(\d+)\.(\d+)$') {
      $ver = [version]::new([int]$Matches[1], [int]$Matches[2], [int]$Matches[3])
      if ($ver -lt $current -and ($null -eq $best -or $ver -gt $best)) { $best = $ver }
    }
  }
  if ($null -ne $best) { return "v$best" }
  return $null
}

function Get-ReleaseNoteCommits {
  param([string]$CurrentTag)
  $previous = Get-PreviousReleaseTag -CurrentTag $CurrentTag
  $gitArgs = @("log", "--no-merges", "--pretty=format:%s")
  if ($previous) { $gitArgs += "$previous..HEAD" } else { $gitArgs += @("-n", "20", "HEAD") }
  $line = & git @gitArgs
  if ($LASTEXITCODE -ne 0) { return @() }
  return @($line | Where-Object { $_.Trim() -and $_ -notmatch '^chore(\([^)]*\))?: release\b' })
}

function Get-AiReleaseNotes {
  param([string[]]$Commits, [string]$Model)
  if (-not (Get-Command claude -ErrorAction SilentlyContinue)) { return $null }
  $list = ($Commits | ForEach-Object { "- $_" }) -join "`n"
  $prompt = @"
你是 Harndock 的发版说明编辑。下面是本次发版包含的提交：

$list

请把它们改写成中文版更新说明，只输出 Markdown 正文：
- 第一行固定为：## 更新内容
- 用三级标题分组：### 破坏性变更 / ### 新功能 / ### 问题修复 / ### 其他更新，没有内容的分组不要输出
- 每条一行，格式为 "- 说明"，用简洁中文说清用户能感知的变化
- 保留模块名和专有名词原文（如 sidebar、DSH、Harndock、Android），可写成 "sidebar：..."
- 合并重复条目，忽略纯发布或版本号类提交
- 不要输出代码块、解释或任何额外文字
"@
  try {
    $out = $prompt | & claude -p --output-format text --model $Model --tools "" --disable-slash-commands --permission-mode dontAsk 2>$null
    if ($LASTEXITCODE -ne 0 -or -not $out) { return $null }
    $text = ($out | Out-String).Trim()
    if ($text -notmatch '^##\s') { return $null }
    return $text
  } catch {
    return $null
  }
}

function Get-ReleaseNotes {
  param([string]$CurrentTag, [string]$Version)
  if ($Notes.Trim()) { return $Notes.Trim() }
  $commits = @(Get-ReleaseNoteCommits -CurrentTag $CurrentTag)
  if (-not $NoAiNotes -and $commits.Count -gt 0) {
    $ai = Get-AiReleaseNotes -Commits $commits -Model $NotesModel
    if ($ai) { return $ai }
  }
  $script = Join-Path $repoRoot ".github\scripts\harndock-release-notes.cjs"
  if ((Test-Path $script) -and (Get-Command node -ErrorAction SilentlyContinue)) {
    $fallback = (& node $script --version $Version 2>$null | Out-String).Trim()
    if ($fallback) { return $fallback }
  }
  return ""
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

# 3. Create annotated tag on HEAD (release notes live in the tag message so the
#    release workflow can use them as the GitHub release body).
$headSha = (git rev-parse --short HEAD).Trim()
$notesText = Get-ReleaseNotes -CurrentTag $tag -Version $cleanVersion
Write-Host "[release-harndock] Target : $headSha -> $tag" -ForegroundColor Cyan
if ($notesText) {
  Write-Host "[release-harndock] Release notes:" -ForegroundColor Cyan
  Write-Host $notesText
} else {
  Write-Host "[release-harndock] No release notes text collected; tag will carry the default message." -ForegroundColor Yellow
}
if ($DryRun) {
  Write-Host "[release-harndock] [DryRun] Would create tag $tag on $headSha" -ForegroundColor DarkGray
} else {
  $notesFile = Join-Path ([System.IO.Path]::GetTempPath()) "harndock-release-notes-$tag.md"
  $notesBody = if ($notesText) { $notesText } else { "## 更新内容`n`n- $tag" }
  [System.IO.File]::WriteAllText($notesFile, $notesBody, (New-Object System.Text.UTF8Encoding($false)))
  Invoke-Git tag -a -f $tag -F $notesFile --cleanup=verbatim
  Remove-Item -LiteralPath $notesFile -ErrorAction SilentlyContinue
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
