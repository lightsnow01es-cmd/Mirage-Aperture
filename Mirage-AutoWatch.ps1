# Mirage: monitor the original Codex icon without modifying the installed app.
$ErrorActionPreference = 'Stop'
$watchStarted = [DateTime]::Now
$mirageRoot = $PSScriptRoot
$runtimeDir = Join-Path $mirageRoot 'work'
$null = New-Item -ItemType Directory -Path $runtimeDir -Force
$logPath = Join-Path $runtimeDir 'Mirage-AutoWatch.log'
$lastLogMessage = ''

function Write-WatchLog([string]$Message) {
    if ($Message -eq $script:lastLogMessage) { return }
    $script:lastLogMessage = $Message
    if ((Test-Path -LiteralPath $logPath) -and (Get-Item -LiteralPath $logPath).Length -gt 262144) {
        [IO.File]::WriteAllText($logPath, '')
    }
    Add-Content -LiteralPath $logPath -Encoding UTF8 -Value ('{0:yyyy-MM-dd HH:mm:ss} {1}' -f [DateTime]::Now, $Message)
}

$mutex = New-Object Threading.Mutex($false, 'Local\Mirage-AutoWatch-v1827')
$ownsMutex = $false
try {
    try { $ownsMutex = $mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $ownsMutex = $true }
    if (-not $ownsMutex) { exit 0 }

    $nodeCommand = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    $nodeExe = if ($nodeCommand) { $nodeCommand.Source } else { Join-Path $env:LOCALAPPDATA 'Lenovo\ByRuntime\node\node.exe' }
    $injector = Join-Path $mirageRoot 'inject.js'
    if (-not (Test-Path -LiteralPath $nodeExe) -or -not (Test-Path -LiteralPath $injector)) {
        throw 'Node.js or inject.js is missing.'
    }

    Add-Type -AssemblyName System.Net.Http
    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -ReferencedAssemblies System.Windows.Forms -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;

public static class MirageLaunchWindow {
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hwnd);
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr hwnd, uint cmd);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd, StringBuilder name, int size);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern IntPtr SendMessageTimeout(
        IntPtr hwnd, uint message, IntPtr wParam, IntPtr lParam, uint flags, uint timeout, out UIntPtr result);
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LastInput info);
    [StructLayout(LayoutKind.Sequential)] struct LastInput { public uint size, tick; }
    // Electron can have several top-level windows during boot. Probe the one
    // actually in front, not the first window returned by Process.MainWindowHandle.
    public static IntPtr ForegroundFor(uint pid) {
        IntPtr hwnd = GetForegroundWindow();
        uint owner;
        if (hwnd == IntPtr.Zero || GetWindowThreadProcessId(hwnd, out owner) == 0 || owner != pid)
            return IntPtr.Zero;
        return hwnd;
    }
    public static string CheckWindow(IntPtr hwnd, uint pid) {
        if (hwnd == IntPtr.Zero || ForegroundFor(pid) != hwnd) return "waiting for foreground";
        if (!IsWindowVisible(hwnd) || !IsWindowEnabled(hwnd) || IsIconic(hwnd) ||
            GetWindow(hwnd, 4) != IntPtr.Zero) return "waiting for a visible unowned window";
        var name = new StringBuilder(128);
        if (GetClassName(hwnd, name, name.Capacity) == 0 || name.ToString() != "Chrome_WidgetWin_1")
            return "waiting for the desktop window";
        // Bound WM_NULL to 120 ms so a busy startup cannot use up the 15 s guard.
        UIntPtr result;
        if (SendMessageTimeout(hwnd, 0, IntPtr.Zero, IntPtr.Zero, 2, 120, out result) == IntPtr.Zero)
            return "waiting for window response";
        return ForegroundFor(pid) == hwnd ? "ready" : "foreground changed";
    }
    public static string RequestQuit(IntPtr hwnd, uint pid, DateTime started) {
        string state = CheckWindow(hwnd, pid);
        if (state != "ready") return state;
        var li = new LastInput { size = 8 };
        if (!GetLastInputInfo(ref li)) return "input state unavailable";
        uint idle = unchecked((uint)Environment.TickCount - li.tick);
        // A mouse movement while the store app starts must not veto this entire launch.
        if (idle < 1200) return "waiting for 1.2 seconds without input";
        foreach (int key in new int[] { 1,2,4,16,17,18,81,91,92 })
            if (GetAsyncKeyState(key) < 0) return "input still held";
        double age = (DateTime.Now - started).TotalSeconds;
        if (age < 0 || age >= 15) return "session protected";
        if (ForegroundFor(pid) != hwnd) return "foreground changed";
        // Normal app quit, once per cold launch. Never answer a confirmation.
        SendKeys.SendWait("^q");
        return "requested";
    }
}
"@
    $handler = New-Object Net.Http.HttpClientHandler
    $handler.UseProxy = $false
    $client = New-Object Net.Http.HttpClient -ArgumentList $handler
    $client.Timeout = [Threading.Timeout]::InfiniteTimeSpan

    function Get-DebugTargets([int]$TimeoutMs = 700) {
        $cancel = New-Object Threading.CancellationTokenSource
        $cancel.CancelAfter([Math]::Max(1, $TimeoutMs))
        $response = $null
        try {
            $response = $client.GetAsync('http://127.0.0.1:9222/json/list', $cancel.Token).GetAwaiter().GetResult()
            $null = $response.EnsureSuccessStatusCode()
            $json = $response.Content.ReadAsStringAsync().GetAwaiter().GetResult()
            $parsed = $json | ConvertFrom-Json
            $targetList = if ($parsed -is [System.Array]) { @($parsed) } else { @($parsed) }
            return [pscustomobject]@{ Responding = $true; Targets = $targetList }
        } catch {
            return [pscustomobject]@{ Responding = $false; Targets = @() }
        } finally {
            if ($response) { $response.Dispose() }
            $cancel.Dispose()
        }
    }

    function Test-MirageTarget($Target) {
        if (-not $Target -or -not $Target.webSocketDebuggerUrl) { return $false }
        if ($Target.type -notin @('page', 'webview', 'iframe')) { return $false }
        try {
            $uri = [Uri]$Target.url
            if ($uri.Scheme -eq 'app' -and $uri.AbsolutePath -eq '/index.html') { return $true }
            if ($uri.Scheme -in @('http', 'https') -and $uri.Host -in @('chatgpt.com', 'chat.openai.com')) {
                if ($uri.AbsolutePath -match '^/(?:api|auth|login|logout|oauth|cdn-cgi|codex/purchase)(?:/|$)') { return $false }
                if ($uri.Query -match '(?:^\?|&)prewarm=true(?:&|$)') { return $false }
                return $true
            }
        } catch {}
        return $false
    }

    function Get-CodexMains {
        @(Get-CimInstance Win32_Process -Filter "Name = 'ChatGPT.exe'" | Where-Object {
            $_.SessionId -eq $watchSession -and
            $_.ExecutablePath -like "$env:ProgramFiles\WindowsApps\OpenAI.Codex_*\app\ChatGPT.exe" -and
            $_.CommandLine -notmatch '(?:^|\s)--type(?:=|\s)'
        })
    }

    # Follow Store updates only for the existing user shortcut already configured
    # for Mirage. Leave unrelated shortcuts and package registrations alone.
    $launchFlags = '--remote-debugging-port=9222 --remote-debugging-address=127.0.0.1'
    function Sync-MirageEntry {
        $exe = Get-AppxPackage -Name 'OpenAI.Codex' -ErrorAction Stop |
            Sort-Object { [version]$_.Version } -Descending | Select-Object -First 1 |
            ForEach-Object { Join-Path $_.InstallLocation 'app\ChatGPT.exe' }
        if (-not $exe -or -not (Test-Path -LiteralPath $exe -PathType Leaf)) { return }
        $path = Join-Path ([Environment]::GetFolderPath('Programs')) 'ChatGPT.lnk'
        if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { return }
        $link = (New-Object -ComObject WScript.Shell).CreateShortcut($path)
        if ($link.TargetPath -like "$env:ProgramFiles\WindowsApps\OpenAI.Codex_*\app\ChatGPT.exe" -and
            $link.Arguments -eq $launchFlags -and $link.TargetPath -ne $exe) {
            $link.TargetPath = $exe
            $link.WorkingDirectory = Split-Path -Parent $exe
            $link.Save()
            Write-WatchLog 'Updated the existing ChatGPT Start menu entry after a package update.'
        }
    }

    function Test-MiragePortBusy {
        $tcp = [System.Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties()
        foreach ($endpoint in $tcp.GetActiveTcpListeners()) {
            if ($endpoint.Port -eq 9222) { return $true }
        }
        return $false
    }

    function Request-FreshCodexExit($Main) {
        $id = $Main.ProcessId
        $prefix = "Fresh Codex PID=$id"
        if (-not $Main.CreationDate -or -not $Main.CommandLine -or
            $Main.CommandLine.Trim().Trim('"') -ne $Main.ExecutablePath) {
            Write-WatchLog "$prefix has special launch arguments; preserving launch."
            return $false
        }
        $proc = Get-Process -Id $id -ErrorAction Stop
        $started = $proc.StartTime
        if ($started -lt $watchStarted -or [Math]::Abs(($started - $Main.CreationDate).TotalSeconds) -gt 1 -or
            $proc.Path -ne $Main.ExecutablePath -or $proc.SessionId -ne $watchSession) {
            Write-WatchLog "$prefix identity or session changed; skipping."
            return $false
        }
        $window = [MirageLaunchWindow]::ForegroundFor($id)
        $state = [MirageLaunchWindow]::CheckWindow($window, $id)
        if ($state -ne 'ready') {
            Write-WatchLog "$prefix $state."
            return $false
        }
        # Recheck focus during the stability interval, including near the deadline.
        for ($i = 0; $i -lt 5; $i++) {
            Start-Sleep -Milliseconds 110
            if ([MirageLaunchWindow]::ForegroundFor($id) -ne $window) {
                Write-WatchLog "$prefix foreground changed during startup."
                return $false
            }
        }
        $current = @(Get-CodexMains)
        $proc.Refresh()
        if ($current.Count -ne 1 -or $current[0].ProcessId -ne $id -or $proc.HasExited -or
            $current[0].CreationDate -ne $Main.CreationDate -or $current[0].CommandLine -ne $Main.CommandLine -or
            $current[0].ExecutablePath -ne $Main.ExecutablePath -or (Test-MiragePortBusy)) {
            Write-WatchLog "$prefix process or listener changed; no quit sent."
            return $false
        }
        $result = [MirageLaunchWindow]::RequestQuit($window, $id, $started)
        if ($result -ne 'requested') {
            Write-WatchLog "$prefix $result."
            return $false
        }
        $script:attemptedLaunch = $Main.CreationDate.Ticks
        Write-WatchLog "Requested normal app quit for fresh Codex PID=$id."
        if (-not $proc.WaitForExit(10000)) {
            throw 'Codex did not quit. Leaving the session alone.'
        }
        if (@(Get-CodexMains).Count -ne 0 -or (Test-MiragePortBusy)) {
            throw 'Another session or listener started. Skipping relaunch.'
        }
        return $true
    }

    function Invoke-Injector([string]$Mode, [switch]$AllowNonZero) {
        $info = New-Object Diagnostics.ProcessStartInfo
        $info.FileName = $nodeExe
        $info.Arguments = '"' + $injector + '" ' + $Mode + ' --watch'
        $info.WorkingDirectory = $mirageRoot
        $info.UseShellExecute = $false
        $info.CreateNoWindow = $true
        $info.RedirectStandardOutput = $true
        $info.RedirectStandardError = $true
        $info.StandardOutputEncoding = [Text.Encoding]::UTF8
        $info.StandardErrorEncoding = [Text.Encoding]::UTF8
        $info.EnvironmentVariables['MIRAGE_CDP_PORT'] = '9222'
        $child = New-Object Diagnostics.Process
        $child.StartInfo = $info
        try {
            $null = $child.Start()
            $outTask = $child.StandardOutput.ReadToEndAsync()
            $errTask = $child.StandardError.ReadToEndAsync()
            if (-not $child.WaitForExit(10000)) {
                throw "Injector $Mode timed out."
            }
            $output = $outTask.GetAwaiter().GetResult()
            $errorText = $errTask.GetAwaiter().GetResult()
            if ($child.ExitCode -ne 0 -and -not $AllowNonZero) { throw "Injector $Mode failed: $errorText" }
            return [pscustomobject]@{ ExitCode = $child.ExitCode; Output = $output; Error = $errorText }
        } finally { $child.Dispose() }
    }

    function Get-MirageStatus {
        $res = Invoke-Injector '--verify' -AllowNonZero
        $statuses = @()
        foreach ($line in ($res.Output -split '\r?\n')) {
            $jsonStart = $line.IndexOf('{')
            if ($jsonStart -ge 0) {
                try { $statuses += ($line.Substring($jsonStart) | ConvertFrom-Json) } catch {}
            }
        }
        # A failed target cannot be silently counted as mounted just because
        # another window passed. Missing styles still produce a valid status.
        if ($statuses.Count -gt 0) {
            if ($res.ExitCode -ne 0 -and @($statuses | Where-Object { -not $_.mounted }).Count -eq 0) {
                throw 'At least one chat target could not be verified. Will retry.'
            }
            return $statuses
        }
        if ($res.ExitCode -ne 0) { throw "Injector --verify failed: $($res.Error)" }
        throw 'Injector returned no status.'
    }

    $watchSession = (Get-Process -Id $PID).SessionId
    $attemptedLaunch = 0
    $nextEntryCheck = [DateTime]::MinValue
    $relaunchedId = 0
    $lastAttempt = [DateTime]::MinValue
    Write-WatchLog "Started watcher PID=$PID"
    while ($true) {
        $cycle = [Diagnostics.Stopwatch]::StartNew()
        try {
            if ([DateTime]::Now -ge $nextEntryCheck) {
                $nextEntryCheck = [DateTime]::Now.AddMinutes(2)
                try { Sync-MirageEntry } catch { Write-WatchLog "Start entry check: $($_.Exception.Message)" }
            }
            $mains = @(Get-CodexMains)
            if ($mains.Count -eq 0) { $relaunchedId = 0 }
            if ($mains.Count -gt 0) {
                $main = $mains | Sort-Object CreationDate | Select-Object -First 1
                $listening = Test-MiragePortBusy
                $debug = if ($listening) { Get-DebugTargets } else {
                    [pscustomobject]@{ Responding = $false; Targets = @() }
                }
                if (-not $debug.Responding) {
                    $hasFlag = $main.CommandLine -match '(?:^|\s)--remote-debugging-port(?:=|\s+)9222(?:\s|$)'
                    $uptimeSec = ([DateTime]::Now - $main.CreationDate).TotalSeconds
                    if ($uptimeSec -lt 0 -or $uptimeSec -ge 15 -or $main.CreationDate -lt $watchStarted) {
                        Write-WatchLog "Existing Codex PID=$($main.ProcessId) protected; no responsive 9222. Waiting for next cold launch."
                    } elseif ($listening -or $hasFlag) {
                        Write-WatchLog "Waiting for the existing listener or flagged session PID=$($main.ProcessId)."
                    } elseif ($mains.Count -ne 1 -or $main.CreationDate.Ticks -eq $attemptedLaunch -or $main.ProcessId -eq $relaunchedId) {
                        Write-WatchLog "Multiple sessions or restart already attempted for PID=$($main.ProcessId); skipping."
                    } else {
                        if (-not (Request-FreshCodexExit $main)) {
                            Start-Sleep -Milliseconds 160
                            continue
                        }
                        # Package alias follows Store updates. Launch the visible app only.
                        $aliasExe = Join-Path $env:LOCALAPPDATA 'Microsoft\WindowsApps\OpenAI.Codex_2p2nqsd0c76g0\chatgpt-desktop.exe'
                        $launchExe = if (Test-Path -LiteralPath $aliasExe -PathType Leaf) { $aliasExe } else { $main.ExecutablePath }
                        try {
                            $launched = Start-Process -FilePath $launchExe -ArgumentList $launchFlags -WindowStyle Normal -PassThru -ErrorAction Stop
                        } catch {
                            if (@(Get-CodexMains).Count -gt 0 -or $launchExe -eq $main.ExecutablePath) { throw }
                            $launched = Start-Process -FilePath $main.ExecutablePath -ArgumentList $launchFlags -WindowStyle Normal -PassThru
                        }
                        $relaunchedId = $launched.Id
                        Write-WatchLog "Relaunched Codex with local Mirage support, PID=$relaunchedId."
                        $wait = [Diagnostics.Stopwatch]::StartNew()
                        while ($wait.ElapsedMilliseconds -lt 15000) {
                            $left = 15000 - [int]$wait.ElapsedMilliseconds
                            $debug = Get-DebugTargets ([Math]::Max(1, [Math]::Min(700, $left)))
                            if ($debug.Responding -and @($debug.Targets | Where-Object { Test-MirageTarget $_ }).Count -gt 0) { break }
                            $left = 15000 - [int]$wait.ElapsedMilliseconds
                            if ($left -gt 0) { Start-Sleep -Milliseconds ([Math]::Min(200, $left)) }
                        }
                        $wait.Stop()
                    }
                }

                $mainPages = @($debug.Targets | Where-Object { Test-MirageTarget $_ })
                if ($debug.Responding -and $mainPages.Count -gt 0) {
                    # Check ownership even when an unrelated browser happens to expose a similar URL.
                    $owners = @(Get-NetTCPConnection -State Listen -LocalPort 9222 -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique)
                    $currentMains = @(Get-CodexMains)
                    if ($owners.Count -eq 0 -or @($owners | Where-Object { $_ -notin @($currentMains | ForEach-Object { $_.ProcessId }) }).Count -gt 0) {
                        throw 'Port 9222 is not owned by Codex; waiting.'
                    }
                    $statuses = @(Get-MirageStatus)
                    $allMounted = ($statuses.Count -gt 0) -and (@($statuses | Where-Object {
                        -not ($_.mounted -eq $true -and $_.hasStyle -eq $true -and $_.hasV18Class -eq $true -and $_.hasHostSkin -eq $true -and $_.hasCanvas -eq $true)
                    }).Count -eq 0)
                    if (@($statuses | Where-Object { $_.paused -eq $true }).Count -gt 0) {
                        Write-WatchLog 'Manual removal active. AutoWatch paused for this Codex session.'
                    } elseif ($allMounted) {
                        Write-WatchLog 'Mounted; monitoring silently.'
                    } elseif (([DateTime]::Now - $lastAttempt).TotalSeconds -ge 1.5) {
                        $lastAttempt = [DateTime]::Now
                        $result = Invoke-Injector '--on'
                        if ($result.Output -notmatch '"paused":true') { Write-WatchLog 'Injected Mirage.' }
                    }
                }
            }
        } catch { Write-WatchLog $_.Exception.Message }
        $delay = [Math]::Max(100, 1200 - [int]$cycle.ElapsedMilliseconds)
        $cycle.Stop()
        Start-Sleep -Milliseconds $delay
    }
} catch { Write-WatchLog $_.Exception.Message }
finally {
    if ($client) { $client.Dispose() }
    if ($ownsMutex) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
