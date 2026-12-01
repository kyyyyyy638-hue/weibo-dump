# run.ps1 — 微博全量抓取一键脚本
#
#   .\run.ps1                        # 先校验登录态，再全量抓（.today uid 用默认示例）
#   .\run.ps1 -Uid 1234567890        # 抓指定博主
#   .\run.ps1 -Uid 1234567890 -Login # 先扫码登录再抓
#   .\run.ps1 -Media                 # 同时下载图片/视频（体积大）
#
# 流程：node login.mjs --check 校验第 2 页能不能开 → python dump_weibo.py 分页抓
param(
  [string]$Uid = "1669879400",
  [switch]$Login,
  [switch]$Media,
  [int]$MaxPages = 0,
  [string]$Out = "data"
)
$ErrorActionPreference = "Stop"
$env:PYTHONIOENCODING = "utf-8"
Set-Location $PSScriptRoot

function Step($msg) { Write-Host "`n== $msg" -ForegroundColor Cyan }

Step "1/2 校验登录态"
if ($Login -or -not (Test-Path "cookie.txt")) {
  Write-Host "打开浏览器窗口，请扫码登录微博（一次即可，profile 会保存）" -ForegroundColor Yellow
  node login.mjs --timeout 420
  if ($LASTEXITCODE -ne 0) { Write-Host "登录未完成，退出" -ForegroundColor Red; exit 1 }
} else {
  node login.mjs --check
  if ($LASTEXITCODE -eq 3) {
    Write-Host "登录态失效 → 走扫码登录" -ForegroundColor Yellow
    node login.mjs --timeout 420
    if ($LASTEXITCODE -ne 0) { Write-Host "登录未完成，退出" -ForegroundColor Red; exit 1 }
  }
}

Step "2/2 抓取 uid=$Uid"
$args2 = @("dump_weibo.py", "--uid", $Uid, "--cookie-file", "cookie.txt", "--out", $Out, "--delay", "1.2")
if ($MaxPages -gt 0) { $args2 += @("--max-pages", "$MaxPages") }
if (-not $Media) { }
$py = if (Test-Path ".venv\Scripts\python.exe") { ".venv\Scripts\python.exe" } else { "python" }
& $py @args2

Write-Host "`n完成。结果在 $PSScriptRoot\$Out （posts.jsonl / posts.csv / state.json）" -ForegroundColor Green
