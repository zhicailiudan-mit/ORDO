param(
    [Parameter(Mandatory=$true)][UInt16] $ClientPort,
    [Parameter(Mandatory=$true)][UInt16] $ServerPort
)
# Node sees the server half of the connection. The *reverse* tuple identifies
# the dialling process, not ORDO. A normal local client also uses loopback.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try {
    $connections = @(Get-NetTCPConnection -State Established -LocalAddress 127.0.0.1 -LocalPort $ClientPort -RemoteAddress 127.0.0.1 -RemotePort $ServerPort)
    if ($connections.Count -ne 1) { exit 1 }
    $service = Get-CimInstance Win32_Service -Filter "Name='Tailscale'"
    if ($service.State -ne 'Running' -or !$service.ProcessId) { exit 1 }
    $owner = Get-CimInstance Win32_Process -Filter "ProcessId=$($connections[0].OwningProcess)"
    if ($owner.SessionId -eq 0 -and $owner.Name -eq 'tailscaled.exe' -and
        ($owner.ProcessId -eq $service.ProcessId -or $owner.ParentProcessId -eq $service.ProcessId)) {
        'verified'
        exit 0
    }
} catch { }
exit 1
