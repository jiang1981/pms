# 后台常驻启动：API(3001) + 前端 Vite(127.0.0.1:5173)
#
# 参考本机 suda 项目的做法：它的 dev 进程并没有专门的“隐藏窗口启动器”，
# 而是由 IDE 以「隐藏 + 非交互」的 powershell（-NoLogo -NoProfile -NonInteractive）
# 派生，进程本身不拥有任何终端窗口，所以界面上完全看不到终端。
#
# 这里用等价的机制：WMI Win32_Process.Create + Win32_ProcessStartup.ShowWindow = 0（SW_HIDE）
# 进程挂在 WmiPrvSE 下，既脱离调用方的进程树（关掉会话后仍在跑），
# 控制台窗口也以隐藏状态创建，界面上不会出现任何终端窗口。
# 注意：CreateFlags 必须留空；实测 DETACHED_PROCESS / CREATE_NEW_CONSOLE 都会露出窗口，
#       CREATE_NO_WINDOW(0x08000000) 会被 Win32_Process.Create 拒绝（ReturnValue=21）。
# 输出全部写入 data/*.log。
#
# 用法：powershell -NoProfile -ExecutionPolicy Bypass -File scripts\dev-detached.ps1

$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$logDir = Join-Path $root 'data'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null

$apiLog = Join-Path $logDir 'server-run.log'
$webLog = Join-Path $logDir 'web-run.log'
foreach ($f in @($apiLog, $webLog)) {
  if (Test-Path $f) { Remove-Item $f -Force }
}

function Start-HiddenProcess([string]$commandLine, [string]$cwd) {
  $startup = ([wmiclass]'Win32_ProcessStartup').CreateInstance()
  $startup.ShowWindow = 0
  $result = ([wmiclass]'Win32_Process').Create($commandLine, $cwd, $startup)
  if ($result.ReturnValue -ne 0) {
    throw ('Win32_Process.Create 失败，ReturnValue=' + $result.ReturnValue)
  }
  return [int]$result.ProcessId
}

$apiPid = Start-HiddenProcess ('cmd.exe /c node --watch server/index.js >> "' + $apiLog + '" 2>&1') $root
$webPid = Start-HiddenProcess ('cmd.exe /c node node_modules\vite\bin\vite.js --host 127.0.0.1 --port 5173 >> "' + $webLog + '" 2>&1') $root

Write-Output ('API wrapper PID=' + $apiPid + '  node --watch server/index.js        log: ' + $apiLog)
Write-Output ('WEB wrapper PID=' + $webPid + '  vite --host 127.0.0.1 --port 5173  log: ' + $webLog)
Write-Output '已用 WMI + SW_HIDE 派生，无任何终端窗口。'

for ($i = 0; $i -lt 30; $i++) {
  Start-Sleep -Milliseconds 1000
  $apiOk = $false
  $webOk = $false
  try { $r = Invoke-WebRequest -Uri 'http://127.0.0.1:3001/api/health' -UseBasicParsing -TimeoutSec 3; $apiOk = ($r.StatusCode -eq 200) } catch {}
  try { $r = Invoke-WebRequest -Uri 'http://127.0.0.1:5173/' -UseBasicParsing -TimeoutSec 3; $webOk = ($r.StatusCode -eq 200) } catch {}
  if ($apiOk -and $webOk) { Write-Output ('READY after ' + ($i + 1) + 's: API 200 / WEB 200'); break }
  if ($i -eq 29) { Write-Output 'TIMEOUT: 请查看 data/server-run.log 与 data/web-run.log' }
}
