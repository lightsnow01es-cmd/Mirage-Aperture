<#
  Mirage v1.8.27 "Aperture" — 一键应用
  ---------------------------------------------------------------------------
  -Preview  打开独立外壳（不碰 Codex，最安全，默认）
  -Inject   注入到正在运行的 Codex 渲染进程（需要 9222 调试端口，可逆）
  -Revert   撤销注入
  -Body     指定天体：sun | astra | terra | luna | omni
#>
param(
  [switch]$Preview,
  [switch]$Inject,
  [switch]$Revert,
  [switch]$Verify,
  [ValidateSet("sun", "astra", "terra", "luna", "omni")]
  [string]$Body = "astra"
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$Index = Join-Path $Root "index.html"
$Injector = Join-Path $Root "inject.js"

function Get-Node {
  $n = Get-Command node -ErrorAction SilentlyContinue
  if ($n) { return $n.Source }
  $guess = Join-Path $env:LOCALAPPDATA "Lenovo\ByRuntime\node\node.exe"
  if (Test-Path $guess) { return $guess }
  return $null
}

if ($Verify) {
  $node = Get-Node
  if (-not $node) { Write-Error "未找到 node，可手动执行：node inject.js --verify"; exit 1 }
  & $node $Injector --verify
  exit $LASTEXITCODE
}

if ($Revert) {
  $node = Get-Node
  if (-not $node) { Write-Error "未找到 node，可手动执行：node inject.js --off"; exit 1 }
  & $node $Injector --off
  exit $LASTEXITCODE
}

if ($Inject) {
  try {
    $null = Invoke-RestMethod -Uri "http://127.0.0.1:9222/json/version" -TimeoutSec 3
  } catch {
    Write-Host "[FAIL] 9222 端口没有响应。Codex 需要带 --remote-debugging-port=9222 启动。" -ForegroundColor Red
    Write-Host "       若不方便重启 Codex，请改用 -Preview 打开独立外壳。" -ForegroundColor DarkGray
    exit 1
  }
  $node = Get-Node
  if (-not $node) { Write-Error "未找到 node，无法注入"; exit 1 }
  if ($PSBoundParameters.ContainsKey('Body')) { & $node $Injector --on "--body=$Body" }
  else { & $node $Injector --on }
  exit $LASTEXITCODE
}

# 默认：独立预览
Write-Host "[INFO] 打开独立外壳：$Index" -ForegroundColor Cyan
Start-Process $Index
