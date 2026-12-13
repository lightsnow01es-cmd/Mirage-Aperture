# Mirage v1.8.27: launch the installed Codex and apply the bundled injector.
$ErrorActionPreference = 'Stop'
$mirageRoot = $PSScriptRoot

function Get-CodexMainProcesses {
    @(Get-CimInstance Win32_Process -Filter "Name = 'ChatGPT.exe'" | Where-Object {
        $_.ExecutablePath -like "$env:ProgramFiles\WindowsApps\OpenAI.Codex_*\app\ChatGPT.exe" -and
        $_.CommandLine -notmatch '(?:^|\s)--type(?:=|\s)'
    })
}

try {
    $injector = Join-Path $mirageRoot 'inject.js'
    foreach ($relativeFile in @('inject.js', 'assets\mirage-observatory-glass.css', 'assets\mirage-astrophysics-engine.js', 'assets\mirage-codex-bridge.js')) {
        if (-not (Test-Path -LiteralPath (Join-Path $mirageRoot $relativeFile) -PathType Leaf)) {
            throw "整合包缺少文件：$relativeFile。请保留启动脚本与整合包的目录结构。"
        }
    }

    $nodeCommand = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    $nodeExe = if ($nodeCommand) { $nodeCommand.Source } else { Join-Path $env:LOCALAPPDATA 'Lenovo\ByRuntime\node\node.exe' }
    if (-not (Test-Path -LiteralPath $nodeExe -PathType Leaf)) { throw '未找到 Node.js，无法运行 inject.js。' }

    # Resolve the current Store package on each launch so app updates keep working.
    $package = Get-AppxPackage -Name 'OpenAI.Codex' -ErrorAction SilentlyContinue |
        Sort-Object { [version]$_.Version } -Descending | Select-Object -First 1
    $codexExe = if ($package) { Join-Path $package.InstallLocation 'app\ChatGPT.exe' } else {
        'C:\Program Files\WindowsApps\OpenAI.Codex_26.1123.13983.0_x64__2p2nqsd0c76g0\app\ChatGPT.exe'
    }
    if (-not (Test-Path -LiteralPath $codexExe -PathType Leaf)) { throw '未找到已安装的 Codex 主程序。' }

    $mainProcesses = @(Get-CodexMainProcesses)
    $listeners = @(Get-NetTCPConnection -State Listen -LocalPort 9222 -ErrorAction SilentlyContinue)
    foreach ($listener in $listeners) {
        if ($listener.OwningProcess -notin @($mainProcesses | ForEach-Object { $_.ProcessId })) {
            throw '9222 端口被其他程序占用。请释放该端口后重新双击启动脚本。'
        }
    }

    $debugProcesses = @($mainProcesses | Where-Object {
        $_.CommandLine -match '(?:^|\s)--remote-debugging-port(?:=|\s+)9222(?:\s|$)'
    })
    if ($debugProcesses.Count -eq 0) {
        if ($mainProcesses.Count -gt 0) {
            # Only request a normal close of a single, positively identified cold launch.
            $main = $mainProcesses[0]
            if ($mainProcesses.Count -ne 1 -or -not $main.CreationDate -or -not $main.CommandLine) {
                throw '无法确认单一新启动会话，已保留现有窗口。请在方便时正常退出 Codex 再启动。'
            }
            $running = Get-Process -Id $main.ProcessId -ErrorAction Stop
            $age = ([DateTime]::Now - $running.StartTime).TotalSeconds
            if ($age -lt 0 -or $age -ge 15 -or [Math]::Abs(($running.StartTime - $main.CreationDate).TotalSeconds) -gt 1) {
                throw '现有 Codex 会话已受保护。请保存工作并正常退出后再使用启动器。'
            }
            if (-not $running.CloseMainWindow() -or -not $running.WaitForExit(4000)) {
                throw 'Codex 未正常退出，已停止启动流程，不会强制结束进程。'
            }
            if (@(Get-CodexMainProcesses).Count -gt 0) { throw '有新的 Codex 会话，已停止重启。' }
        }
        # This is the visible desktop app the user is opening, not a background helper.
        Start-Process -FilePath $codexExe -ArgumentList '--remote-debugging-port=9222', '--remote-debugging-address=127.0.0.1' -WorkingDirectory (Split-Path -Parent $codexExe)
    }

    Add-Type -AssemblyName System.Net.Http
    $handler = New-Object System.Net.Http.HttpClientHandler
    $handler.UseProxy = $false
    $client = New-Object System.Net.Http.HttpClient -ArgumentList $handler
    $client.Timeout = [System.Threading.Timeout]::InfiniteTimeSpan
    $clock = [System.Diagnostics.Stopwatch]::StartNew()
    $ready = $false
    try {
        while ($clock.ElapsedMilliseconds -lt 15000) {
            $remainingMs = 15000 - [int]$clock.ElapsedMilliseconds
            $cancel = New-Object System.Threading.CancellationTokenSource
            $cancel.CancelAfter([Math]::Max(1, [Math]::Min(800, $remainingMs)))
            $response = $null
            try {
                $response = $client.GetAsync('http://127.0.0.1:9222/json/list', $cancel.Token).GetAwaiter().GetResult()
                $null = $response.EnsureSuccessStatusCode()
                $targets = @($response.Content.ReadAsStringAsync().GetAwaiter().GetResult() | ConvertFrom-Json)
                $ready = @($targets | Where-Object {
                    $_.type -eq 'page' -and $_.webSocketDebuggerUrl -and
                    (($_.url -like 'app://*' -and $_.url -notmatch 'splash|auth|login') -or
                     $_.url -match '^https://chatgpt\.com(?:/|$)' -or $_.title -match 'ChatGPT|Codex')
                }).Count -gt 0
            } catch {
                $ready = $false
            } finally {
                if ($response) { $response.Dispose() }
                $cancel.Dispose()
            }
            if ($ready) { break }
            $remainingMs = 15000 - [int]$clock.ElapsedMilliseconds
            if ($remainingMs -gt 0) { Start-Sleep -Milliseconds ([Math]::Min(200, $remainingMs)) }
        }
    } finally {
        $client.Dispose()
        $clock.Stop()
    }
    if (-not $ready) { throw '等待 15 秒后，Codex 调试页面仍未就绪。请待 Codex 打开后再次双击本脚本。' }

    # A manual launch resumes Mirage on the local desktop.
    $previousPort = [Environment]::GetEnvironmentVariable('MIRAGE_CDP_PORT', 'Process')
    Push-Location -LiteralPath $mirageRoot
    try {
        $env:MIRAGE_CDP_PORT = '9222'
        & $nodeExe $injector --on
        $injectExitCode = $LASTEXITCODE
    } finally {
        [Environment]::SetEnvironmentVariable('MIRAGE_CDP_PORT', $previousPort, 'Process')
        Pop-Location
    }
    if ($injectExitCode -ne 0) { throw "Mirage 注入失败（退出码 $injectExitCode）。" }
    Write-Host 'Mirage 已加载。' -ForegroundColor Green
    exit 0
} catch {
    Write-Host ("启动失败：" + $_.Exception.Message) -ForegroundColor Red
    exit 1
}
