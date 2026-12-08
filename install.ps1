<#
  把当前目录（或 -PluginDir 指定的目录）当作 DSH 插件包，直接装进 profile。
  不经过 DSH 的「添加插件」对话框，因此不受路径输入、引号、隐藏扩展名的影响。

  用法：
    1) 把本脚本放进插件目录（与 package.json 同级），双击 install.cmd
    2) 或：powershell -ExecutionPolicy Bypass -File install.ps1 -PluginDir "D:\Plugins\dsh-cua-driver"
    3) 预检但不改动：-DryRun
#>
[CmdletBinding()]
param(
  [string]$PluginDir,
  [string]$ProfileName = 'desktop',
  [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
# $PSScriptRoot 在 param 默认值里不一定可用，这里补一次
if (-not $PluginDir) {
  $PluginDir = if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
}
if (-not $PluginDir) { $PluginDir = (Get-Location).Path }
function Say($m, $c = 'Gray') { Write-Host $m -ForegroundColor $c }

Say "== DSH 插件本地安装器 ==" 'Cyan'
Say "插件目录: $PluginDir"

# ---------- 1. 包结构预检（与 DSH 的判定一致） ----------
$pkgPath = Join-Path $PluginDir 'package.json'
$problems = @()

if (-not (Test-Path -LiteralPath $PluginDir)) { $problems += "目录不存在：$PluginDir" }
elseif (-not (Test-Path -LiteralPath $pkgPath)) {
  $problems += "目录里没有 package.json"
  Get-ChildItem -LiteralPath $PluginDir -Force -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -like 'package.json*' } |
    ForEach-Object { $problems += "  但发现了 '$($_.Name)'（Windows 隐藏了扩展名，实际不是 package.json）" }
  Get-ChildItem -LiteralPath $PluginDir -Directory -Force -ErrorAction SilentlyContinue |
    Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName 'package.json') } |
    ForEach-Object { $problems += "  真正的包在子目录里：$($_.Name)\ —— 请把脚本放进那一层再运行" }
}
else {
  $bytes = [IO.File]::ReadAllBytes($pkgPath)
  if ($bytes.Length -ge 3 -and $bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB -and $bytes[2] -eq 0xBF) {
    Say "  ! package.json 带 UTF-8 BOM，正在去除" 'Yellow'
    $text = [IO.File]::ReadAllText($pkgPath)
    if (-not $DryRun) { [IO.File]::WriteAllText($pkgPath, $text, (New-Object System.Text.UTF8Encoding($false))) }
  }
  try { $manifest = [IO.File]::ReadAllText($pkgPath) | ConvertFrom-Json }
  catch { $problems += "package.json 解析失败：$($_.Exception.Message)" }

  if ($manifest) {
    if (-not $manifest.name) { $problems += "package.json 没有 name" }
    $bundle = $manifest.dsh.bundle
    if (-not ($bundle -is [pscustomobject])) { $problems += "package.json 里 dsh.bundle 不是对象" }
    elseif ($bundle.patch -and -not (Test-Path -LiteralPath (Join-Path $PluginDir $bundle.patch))) {
      $problems += "dsh.bundle.patch 指向的文件不存在：$($bundle.patch)"
    }
  }
}

if ($problems.Count -gt 0) {
  Say "预检未通过：" 'Red'
  $problems | ForEach-Object { Say "  - $_" 'Red' }
  exit 1
}
Say "预检通过：$($manifest.name) v$($manifest.version)  patch=$($manifest.dsh.bundle.patch)" 'Green'

# ---------- 2. 找 profile ----------
$profilesRoot = Join-Path $env:USERPROFILE '.dsh\profiles'
if (-not (Test-Path -LiteralPath $profilesRoot)) { Say "找不到 $profilesRoot，DSH 可能没跑过或用了别的 DSH_HOME" 'Red'; exit 1 }
$candidates = Get-ChildItem -LiteralPath $profilesRoot -Directory |
  Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName 'package.json') }
if ($candidates.Count -eq 0) { Say "没有可用 profile" 'Red'; exit 1 }
$profileDir = if ($ProfileName -and (Test-Path -LiteralPath (Join-Path $profilesRoot $ProfileName))) { Join-Path $profilesRoot $ProfileName } else { $candidates[0].FullName }
Say "目标 profile: $profileDir"

# ---------- 3. 建链接 + 写清单 ----------
$name = $manifest.name
$linkPath = Join-Path (Join-Path $profileDir 'node_modules') ($name -replace '/', '\')
$parent = Split-Path -Parent $linkPath
if (-not (Test-Path -LiteralPath $parent)) { if (-not $DryRun) { New-Item -ItemType Directory -Force -Path $parent | Out-Null } }

if (Test-Path -LiteralPath $linkPath) { Say "已存在：$linkPath（将重建）" 'Yellow'; if (-not $DryRun) { Remove-Item -LiteralPath $linkPath -Recurse -Force } }
if (-not $DryRun) {
  New-Item -ItemType Junction -Path $linkPath -Target (Resolve-Path -LiteralPath $PluginDir).Path | Out-Null
  Say "链接已建立：$linkPath -> $PluginDir" 'Green'
} else { Say "[dry] 将建立链接 $linkPath -> $PluginDir" }

$profilePkgPath = Join-Path $profileDir 'package.json'
$profilePkg = [IO.File]::ReadAllText($profilePkgPath) | ConvertFrom-Json
if (-not $profilePkg.dsh) { $problems += 'profile package.json 缺少 dsh 段' }
$linkSpec = 'link:' + ((Resolve-Path -LiteralPath $PluginDir).Path -replace '\\', '/')

if (-not $profilePkg.dependencies) { $profilePkg | Add-Member -NotePropertyName dependencies -NotePropertyValue ([pscustomobject]@{}) }
$profilePkg.dependencies | Add-Member -NotePropertyName $name -NotePropertyValue $linkSpec -Force

$bundles = @($profilePkg.dsh.profile.bundles)
if ($bundles -notcontains $name) { $bundles += $name }
$profilePkg.dsh.profile.bundles = $bundles

if (-not $DryRun) {
  $json = $profilePkg | ConvertTo-Json -Depth 20
  [IO.File]::WriteAllText($profilePkgPath, $json, (New-Object System.Text.UTF8Encoding($false)))
  Say "已写入 profile 清单：dependencies + bundles" 'Green'
} else {
  Say "[dry] 将写入 dependencies['$name'] = $linkSpec 并追加 bundles" 
}

Say ''
Say '完成。请点 DSH 标题栏的「重启」按钮（不是关窗口），重启后：' 'Cyan'
Say "  1) 插件列表应出现 $name"
Say '  2) 会话里试试对应工具（cua-driver 可调 cua_status 自检）'
