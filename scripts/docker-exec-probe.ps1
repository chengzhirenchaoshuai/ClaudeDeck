# docker 直连的前提验证：默认用户、登录环境、中文、stdin 关闭、强杀客户端后容器里有没有残留进程。
# 用法（在能使用 Docker Desktop 的账号下运行）：
#   powershell -ExecutionPolicy Bypass -File scripts\docker-exec-probe.ps1 -Container <容器名> -User abc
# 不带 -Container 时只列出容器。只在容器的 /tmp 下写几个临时文件，结束时删除；不启动、不停止容器。
# 结果同时写到项目根目录的 docker-exec-probe.log（已被 git 忽略）。
param([string]$Container, [string]$User = 'abc', [string]$Docker)

$ErrorActionPreference = 'Stop'
$utf8 = New-Object Text.UTF8Encoding($false)
try { [Console]::OutputEncoding = $utf8 } catch {}
$log = Join-Path (Split-Path $PSScriptRoot -Parent) 'docker-exec-probe.log'
[IO.File]::WriteAllText($log, '', $utf8)
function Say($s) { Write-Host $s; [IO.File]::AppendAllText($log, "$s`n", $utf8) }

# 按 CommandLineToArgvW 规则加引号（PowerShell 5.1 没有 ProcessStartInfo.ArgumentList）
function Quote($a) { '"' + (($a -replace '(\\*)"', '$1$1\"') -replace '(\\+)$', '$1$1') + '"' }
function Start-Docker([string[]]$a) {
  $psi = New-Object Diagnostics.ProcessStartInfo
  $psi.FileName = $script:Docker
  $psi.Arguments = ($a | ForEach-Object { Quote $_ }) -join ' '
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $psi.RedirectStandardInput = $true
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi.StandardOutputEncoding = $utf8
  $psi.StandardErrorEncoding = $utf8
  [Diagnostics.Process]::Start($psi)
}
function Run([string[]]$a, [int]$ms = 30000) {
  $p = Start-Docker $a
  $o = $p.StandardOutput.ReadToEndAsync(); $e = $p.StandardError.ReadToEndAsync()
  $p.StandardInput.Close()
  if (-not $p.WaitForExit($ms)) { $p.Kill(); return @{ code = 'TIMEOUT'; out = ''; err = '' } }
  @{ code = $p.ExitCode; out = $o.Result.Trim(); err = $e.Result.Trim() }
}
function Show($title, $r) { Say "[$title] exit=$($r.code)"; if ($r.out) { Say $r.out }; if ($r.err) { Say "stderr: $($r.err)" }; Say '' }
function InBox([string]$sh) { Run @('exec', '-u', $User, $Container, 'sh', '-c', $sh) }
function Alive($id) { (InBox "kill -0 $id 2>/dev/null && echo alive || echo gone").out }

if (-not $Docker) {
  $c = Get-Command docker.exe -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($c) { $Docker = $c.Source }
}
if (-not $Docker) {
  # Docker Desktop 装在自定义目录时，从正在运行的进程推出 docker.exe 的位置
  foreach ($p in (Get-Process 'Docker Desktop', 'com.docker.backend' -ErrorAction SilentlyContinue)) {
    if (-not $p.Path) { continue }
    $dir = Split-Path $p.Path -Parent
    while ($dir -and -not $Docker) {
      $try = Join-Path $dir 'resources\bin\docker.exe'
      if (Test-Path -LiteralPath $try) { $Docker = $try }
      $dir = Split-Path $dir -Parent
    }
    if ($Docker) { break }
  }
}
if (-not $Docker) { Say '找不到 docker.exe，请用 -Docker <完整路径> 指定'; exit 1 }
Say "docker.exe: $Docker"
Show 'version' (Run @('version', '--format', 'client {{.Client.Version}} / server {{.Server.Version}}'))
Show 'containers' (Run @('ps', '-a', '--format', '{{.Names}} | {{.Image}} | {{.State}}'))
if (-not $Container) { Say '请加 -Container <容器名> 再运行一次'; exit 0 }

Show 'inspect' (Run @('inspect', '-f', 'status={{.State.Status}} user=[{{.Config.User}}]', $Container))
Show 'default user' (Run @('exec', $Container, 'id'))
Show 'as user' (InBox 'id; echo "HOME=$HOME SHELL=$SHELL PATH=$PATH"; getent passwd "$(id -u)" | cut -d: -f7; command -v claude pwsh')
Show 'login shell' (Run @('exec', '-u', $User, $Container, 'bash', '-lc', 'echo "PATH=$PATH"; command -v claude pwsh; claude --version'))
Show 'unicode arg' (InBox 'printf %s "中文 a''b" | od -An -tx1')
Show 'missing container' (Run @('exec', 'no-such-container-claudedeck', 'true'))
Show 'missing user' (Run @('exec', '-u', 'no-such-user', $Container, 'true'))

# stdin 关闭后，容器里读 stdin 的进程应当收到 EOF 并退出
$p = Start-Docker @('exec', '-i', '-u', $User, $Container, 'sh', '-c', 'echo $$; exec cat >/dev/null')
$id = $p.StandardOutput.ReadLine()
Start-Sleep -Milliseconds 500
$sw = [Diagnostics.Stopwatch]::StartNew()
$p.StandardInput.Close()
$done = $p.WaitForExit(5000)
Say "[stdin EOF] client exited=$done after $($sw.ElapsedMilliseconds)ms, process=$(Alive $id)"
if (-not $done) { $p.Kill() }

# 直接杀客户端：读 stdin 的进程、不读 stdin 的进程分别看会不会残留
foreach ($cmd in 'cat >/dev/null', 'sleep 120') {
  $p = Start-Docker @('exec', '-i', '-u', $User, $Container, 'sh', '-c', "echo `$`$; exec $cmd")
  $id = $p.StandardOutput.ReadLine()
  Start-Sleep -Milliseconds 500
  $p.Kill()
  Start-Sleep -Seconds 3
  $state = Alive $id
  Say "[kill client: $cmd] process after 3s=$state"
  if ($state -eq 'alive') { [void](InBox "kill $id") }
}

# 上传做法：按字节数读取，不依赖 EOF；检查大小和属主
$text = '上传测试 upload'
$bytes = $utf8.GetBytes($text)
$p = Start-Docker @('exec', '-i', '-u', $User, $Container, 'sh', '-c', 'head -c "$1" > "$2"', 'sh', "$($bytes.Length)", '/tmp/claudedeck 探测.txt')
$p.StandardInput.BaseStream.Write($bytes, 0, $bytes.Length)
$p.StandardInput.BaseStream.Flush()
$noEof = $p.WaitForExit(5000)
$p.StandardInput.Close()
Say "[upload] finished before EOF=$noEof"
Show 'upload result' (InBox 'cat "/tmp/claudedeck 探测.txt"; echo; stat -c "%U %s" "/tmp/claudedeck 探测.txt"')
$local = Join-Path $env:TEMP 'claudedeck-探测.txt'
Show 'docker cp' (Run @('cp', '-L', "${Container}:/tmp/claudedeck 探测.txt", $local))
if (Test-Path -LiteralPath $local) {
  Say "[download] same=$([IO.File]::ReadAllText($local, $utf8) -eq $text)"
  Remove-Item -LiteralPath $local
}
[void](InBox 'rm -f "/tmp/claudedeck 探测.txt"')
Say "完成，日志：$log"
