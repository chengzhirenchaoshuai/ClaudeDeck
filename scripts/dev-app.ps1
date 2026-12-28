# 开发版的启动与重启：已在运行就先关掉再启动，所以双击快捷方式就是重启。
# 用法：powershell -ExecutionPolicy Bypass -File scripts\dev-app.ps1 [-Shortcut]
#   -Shortcut  只在当前用户的桌面创建快捷方式，不启动
# 只结束本项目 target\*\debug 下的开发版和本项目的 tauri dev / vite，不碰正式版（target\release 或安装目录）。
param([switch]$Shortcut)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent

if ($Shortcut) {
  $lnk = Join-Path ([Environment]::GetFolderPath('Desktop')) 'ClaudeDeck 开发版.lnk'
  $s = (New-Object -ComObject WScript.Shell).CreateShortcut($lnk)
  $s.TargetPath = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
  $s.Arguments = '-NoProfile -ExecutionPolicy Bypass -File "' + $PSCommandPath + '"'
  $s.WorkingDirectory = $root
  $s.IconLocation = (Join-Path $root 'assets\icons\icon.ico') + ',0'
  $s.WindowStyle = 7  # 日志窗口默认最小化
  $s.Description = '启动或重启 ClaudeDeck 开发版'
  $s.Save()
  Write-Host "已创建快捷方式：$lnk"
  exit 0
}

# 单独的构建目录：target\debug 里可能还记着项目改名前的路径，会编译失败
$targetDir = Join-Path $root 'src-tauri\target\verify'
$env:CARGO_TARGET_DIR = $targetDir
New-Item -ItemType Directory -Force $targetDir | Out-Null
# 重启标记：旧窗口看到它就直接关闭，不当成异常退出停下来等按键
$flag = Join-Path $targetDir '.dev-restarting'

function Get-DevApp {
  $pattern = '^' + [regex]::Escape((Join-Path $root 'src-tauri\target')) + '\\([^\\]+\\)?debug\\claudedeck\.exe$'
  @(Get-Process claudedeck -ErrorAction SilentlyContinue | Where-Object { $_.Path -match $pattern })
}
function Get-DevTool {
  @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object {
    $c = [string]$_.CommandLine
    $c.IndexOf($root + '\', [StringComparison]::OrdinalIgnoreCase) -ge 0 -and
      ($c -match '@tauri-apps[\\/]cli[\\/]tauri\.js"?\s+dev' -or ($c -match 'vite[\\/]bin[\\/]vite\.js' -and $c -notmatch '\sbuild'))
  })
}

if ((Get-DevApp).Count + (Get-DevTool).Count -gt 0) {
  Write-Host '开发版正在运行，先关闭…'
  Set-Content $flag '1'
  Get-DevApp | Stop-Process -Force
  # 应用退出后 tauri dev 会自己收尾，等不到再强制结束
  for ($i = 0; $i -lt 10 -and (Get-DevTool).Count -gt 0; $i++) { Start-Sleep -Milliseconds 500 }
  Get-DevTool | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  Start-Sleep -Seconds 2
}
Remove-Item $flag -ErrorAction SilentlyContinue

Set-Location $root
$host.UI.RawUI.WindowTitle = 'ClaudeDeck 开发版日志（关掉此窗口会一起关掉开发版）'
# 用 cmd 运行：Windows PowerShell 会把原生程序写到 stderr 的日志当成错误
cmd /c 'pnpm dev:app'
$code = $LASTEXITCODE
if ($code -ne 0 -and -not (Test-Path $flag)) {
  Read-Host "开发版异常退出（退出码 $code），报错见上方，按回车关闭"
}
