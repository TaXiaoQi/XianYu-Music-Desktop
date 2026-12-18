# Core rev 三端对齐校验（desktop submodule / mobile submodule / server git 依赖）
# 防止 Core 更新后某一端漏 bump 造成语义分叉（排行榜归一化、resolve_plan、
# creds_ledger 等三端同口径单点全在 Core，rev 漂移即语义漂移）。
#
# 用法：
#   check_core_rev.ps1                 # 本地比对：三仓在同级目录时全比对，
#                                      # 缺哪个仓跳过哪个（至少 2 个在场才判定）
#   check_core_rev.ps1 -Check          # CI 单仓自检：本地读自身 gitlink，
#                                      # mobile/server 走 GitHub API/raw（匿名限流 60/h，够用）
#   check_core_rev.ps1 -Root D:\XianYu-Music
# 退出码：0 三端一致（或本地仅 1 端在场）；1 不一致/错误。
#
# rev 读取口径：
#   desktop → git ls-tree HEAD src-tauri/core（gitlink，不要求 submodule 已初始化）
#   mobile  → git ls-tree HEAD rust/core；CI 用 contents API（submodule 返回 mode 160000 的 sha）
#   server  → server/Cargo.toml 的 xianyu_core 行 rev 字段
[CmdletBinding()]
param(
    [switch]$Check,
    [string]$Root
)
$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$repoName = Split-Path $repoRoot -Leaf
$workspaceRoot = if ($Root) { $Root } else { Split-Path $repoRoot -Parent }

function Get-DesktopRev([string]$desktopDir) {
    if (-not (Test-Path (Join-Path $desktopDir 'src-tauri'))) { return $null }
    $out = git -C $desktopDir ls-tree HEAD src-tauri/core 2>$null
    # ls-tree 行格式：<mode> commit <sha> TAB <path>
    if ($out -match 'commit\s+([0-9a-f]{40})') { return $Matches[1] }
    return $null
}

function Get-MobileRev([string]$mobileDir) {
    if (-not (Test-Path (Join-Path $mobileDir 'rust'))) { return $null }
    $out = git -C $mobileDir ls-tree HEAD rust/core 2>$null
    if ($out -match 'commit\s+([0-9a-f]{40})') { return $Matches[1] }
    return $null
}

function Get-ServerRev([string]$serverDir) {
    $toml = Join-Path $serverDir 'server/Cargo.toml'
    if (-not (Test-Path $toml)) { return $null }
    $line = (Get-Content $toml -Raw) -split "`n" |
        Where-Object { $_ -match 'xianyu_core\s*=' } | Select-Object -First 1
    if ($line -match 'rev\s*=\s*"([0-9a-f]{7,40})"') { return $Matches[1] }
    throw "server/Cargo.toml 的 xianyu_core 行缺 rev 钉版：$line"
}

function Get-MobileRevRemote {
    # contents API 对 submodule 路径返回 mode 160000 条目，sha 即 gitlink
    $headers = @{}
    if ($env:GITHUB_TOKEN) { $headers['Authorization'] = "Bearer $($env:GITHUB_TOKEN)" }
    $r = Invoke-RestMethod -Uri 'https://api.github.com/repos/TaXiaoQi/XianYu-Music-Mobile/contents/rust/core?ref=master' -Headers $headers
    return $r.sha
}

function Get-ServerRevRemote {
    $headers = @{}
    if ($env:GITHUB_TOKEN) { $headers['Authorization'] = "Bearer $($env:GITHUB_TOKEN)" }
    $toml = Invoke-RestMethod -Uri 'https://raw.githubusercontent.com/TaXiaoQi/XianYu-Music-Server/master/server/Cargo.toml' -Headers $headers
    if ($toml -match 'xianyu_core\s*=[^\n]*rev\s*=\s*"([0-9a-f]{7,40})"') { return $Matches[1] }
    throw "远程 server/Cargo.toml 的 xianyu_core 行缺 rev 钉版"
}

$revs = [ordered]@{}
if ($Check) {
    # CI 单仓：只支持在 Desktop 仓跑（自身 ls-tree + 两个远程读取）
    if ($repoName -ne 'XianYu-Music-Desktop') {
        Write-Host "[core-rev] -Check 仅在 Desktop 仓 CI 接线（当前仓 $repoName 跳过）" -ForegroundColor Yellow
        exit 0
    }
    $revs['desktop'] = Get-DesktopRev $repoRoot
    $revs['mobile']  = Get-MobileRevRemote
    $revs['server']  = Get-ServerRevRemote
} else {
    $d = Join-Path $workspaceRoot 'XianYu-Music-Desktop'
    $m = Join-Path $workspaceRoot 'XianYu-Music-Mobile'
    $s = Join-Path $workspaceRoot 'XianYu-Music-Server'
    $revs['desktop'] = Get-DesktopRev $d
    $revs['mobile']  = Get-MobileRev $m
    $revs['server']  = Get-ServerRev $s
}

$present = @($revs.Keys | Where-Object { $revs[$_] })
$missing = @($revs.Keys | Where-Object { -not $revs[$_] })
foreach ($k in $present) { Write-Host ("[core-rev] {0,-8} {1}" -f $k, $revs[$k]) }
foreach ($k in $missing) { Write-Host "[core-rev] $k 不在场，跳过（本地未克隆或路径不符）" -ForegroundColor Yellow }

if ($present.Count -lt 2) {
    Write-Host '[core-rev] 在场端不足 2 个，无法判定（本地至少需 desktop+任一端）' -ForegroundColor Yellow
    exit 0
}
# 归一化比较：server Cargo.toml 常写短 sha（7 位），取最短长度做前缀比对
$sorted = @($present | Sort-Object { $revs[$_].Length })
$shortest = $revs[$sorted[0]].ToLowerInvariant()
$diverged = @($sorted | Where-Object { -not $revs[$_].ToLowerInvariant().StartsWith($shortest) })
if ($diverged.Count -gt 0) {
    $detail = ($present | ForEach-Object { "$_=$($revs[$_])" }) -join '  '
    Write-Host "[core-rev] Core rev 三端不一致：$detail" -ForegroundColor Red
    Write-Host '[core-rev] 落后的一端请 bump submodule / 更新 Cargo.toml rev（git submodule update --remote 后提交）' -ForegroundColor Red
    exit 1
}
Write-Host "[core-rev] 三端一致：$($revs[$sorted[0]])" -ForegroundColor Green
exit 0

