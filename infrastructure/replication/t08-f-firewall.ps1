# Windows PowerShell 5.1. No payload is sent or read. Run Peer without elevation.
[CmdletBinding()]
param([Parameter(Mandatory)][ValidateSet('Setup','Verify','Block','Unblock','Rollback','Peer','Inspect','RetryC','PreBind')][string]$Mode)
$ErrorActionPreference='Stop'
$localIP='100.104.214.101'
$peerIP='100.86.41.43'
$port=13383
$group='Matjari T08 Batch F'
$tag='T08-F-13383-20261231-76cbac5d'
$deny='Matjari-T08-F-Block-Others'
$allow='Matjari-T08-F-Allow-Alaa'
$temp='Matjari-T08-F-Verify-Block'
$names=@($deny,$allow,$temp)
$others=@('0.0.0.0-100.86.41.42','100.86.41.44-255.255.255.255')
$created=[Collections.Generic.List[string]]::new()
function Assert-IP([string]$address) {
    $a=@(Get-NetIPAddress -InterfaceAlias Tailscale -AddressFamily IPv4 -IPAddress $address)
    if ($a.Count -ne 1 -or $a[0].AddressState -ne 'Preferred') { throw 'Unexpected Tailscale address' }
}
function Invoke-Probe([bool]$blocked) {
    $c=[Net.Sockets.TcpClient]::new([Net.IPEndPoint]::new([Net.IPAddress]::Parse($peerIP),0))
    try {
        $op=$c.BeginConnect($localIP,$port,$null,$null)
        if (!$op.AsyncWaitHandle.WaitOne(6000)) {
            if (!$blocked) { throw 'Expected connection timed out' }
            Write-Host 'B TIMEOUT (6 seconds)'
            return
        }
        $c.EndConnect($op)
        if ($blocked) { throw 'FAIL: connected during block. Tell Hiba to stop.' }
    } finally { $c.Close() }
}
if ($Mode -eq 'Peer') {
    Assert-IP $peerIP
    Invoke-Probe $false
    $clock=[Diagnostics.Stopwatch]::StartNew()
    Write-Host 'A CONNECTED'
    while ($clock.Elapsed.TotalSeconds -lt 20) { Start-Sleep -Milliseconds 100 }
    if ($clock.Elapsed.TotalSeconds -gt 22) { throw 'Missed block window' }
    Invoke-Probe $true
    if ($clock.Elapsed.TotalSeconds -gt 30) { throw 'Invalid timing' }
    while ($clock.Elapsed.TotalSeconds -lt 50) { Start-Sleep -Milliseconds 100 }
    Invoke-Probe $false
    Write-Host 'C CONNECTED. Send all three results to Hiba.'
    return
}
$principal=[Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
if (!$principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Use Administrator PowerShell' }
function Get-Owned([string]$store) {
    # Enumerate to distinguish an empty result from an access failure.
    $rules=@(Get-NetFirewallRule -PolicyStore $store | Where-Object { $_.Name -in $names })
    foreach ($r in $rules) {
        if ($r.Group -ne $group -or $r.Description -ne $tag) { throw "Name collision: $($r.Name). No overwrite." }
    }
    $rules
}
function Assert-Idle {
    $busy=@(Get-NetTCPConnection -State Listen | Where-Object { $_.LocalPort -eq $port })
    if ($busy.Count) { throw 'TCP 13383 already in use. Close only the test listener before rollback.' }
}
function Assert-Host {
    Assert-IP $localIP
    $ts=& "$env:ProgramFiles\Tailscale\tailscale.exe" status --json | ConvertFrom-Json
    $peers=@($ts.Peer.psobject.Properties.Value | Where-Object { $_.TailscaleIPs -contains $peerIP })
    if ($ts.BackendState -ne 'Running' -or $ts.Self.TailscaleIPs -notcontains $localIP -or
        $peers.Count -ne 1 -or $peers[0].DNSName.TrimEnd('.') -ne 'alaa-dere.tail6c7067.ts.net' -or !$peers[0].Online) {
        throw 'Expected online Tailscale peer missing'
    }
    $profiles=@(Get-NetFirewallProfile -PolicyStore ActiveStore)
    if ($profiles.Count -ne 3) { throw 'Incomplete profile information' }
    foreach ($p in $profiles) {
        if ($p.Enabled -ne 'True' -or $p.AllowLocalFirewallRules -eq 'False' -or
            $p.AllowInboundRules -eq 'False' -or $p.DisabledInterfaceAliases -contains 'Tailscale') {
            throw 'Firewall profile cannot enforce the test'
        }
    }
    $bypass=@(Get-NetFirewallRule -PolicyStore ActiveStore -Enabled True -Direction Inbound -Action Allow |
        Get-NetFirewallSecurityFilter | Where-Object { "$($_.OverrideBlockRules)" -in @('True','1') })
    if ($bypass.Count) { throw 'Authenticated bypass rules require review' }
}
function Add-One([string]$name) {
    $spec=@{Name=$name;DisplayName=$name;Description=$tag;Group=$group;Direction='Inbound'
        PolicyStore='PersistentStore';Action='Block';Enabled='True';Profile='Any';Protocol='TCP'
        LocalAddress=$localIP;LocalPort=$port;RemoteAddress=$peerIP}
    if ($name -eq $deny) { $spec.RemoteAddress=$others }
    if ($name -eq $allow) { $spec.Action='Allow'; $spec.InterfaceAlias='Tailscale' }
    New-NetFirewallRule @spec | Out-Null
    $created.Add($name)
}
function Remove-Owned([string[]]$which) {
    $rules=@(Get-Owned PersistentStore)
    foreach ($n in @($allow,$temp,$deny)) {
        if ($n -in $which -and $n -in $rules.Name) {
            Remove-NetFirewallRule -PolicyStore PersistentStore -Name $n
        }
    }
}
function Assert-Rules([bool]$blocked) {
    $expected=@($deny,$allow)
    if ($blocked) { $expected+=$temp }
    $rules=@(Get-NetFirewallRule -PolicyStore ActiveStore -Name $expected)
    if ($rules.Count -ne $expected.Count) { throw 'Unexpected active rule count' }
    foreach ($n in $expected) {
        $r=$rules | Where-Object Name -eq $n
        $a=$r | Get-NetFirewallAddressFilter
        $p=$r | Get-NetFirewallPortFilter
        $i=$r | Get-NetFirewallInterfaceFilter
        $action='Block'; $remote=@($peerIP); $iface='Any'
        if ($n -eq $deny) { $remote=$others }
        if ($n -eq $allow) { $action='Allow'; $iface='Tailscale' }
        if (!$r -or $r.Description -ne $tag -or $r.Group -ne $group -or
            $r.Enabled -ne 'True' -or $r.Direction -ne 'Inbound' -or $r.Action -ne $action -or
            $r.Profile -ne 'Any' -or $r.PrimaryStatus -ne 'OK' -or
            ($a.LocalAddress -join ',') -ne $localIP -or
            (($a.RemoteAddress | Sort-Object) -join ',') -ne (($remote | Sort-Object) -join ',') -or
            ($i.InterfaceAlias -join ',') -ne $iface -or $p.Protocol -notin @('TCP','6') -or
            ($p.LocalPort -join ',') -ne '13383' -or ($p.RemotePort -join ',') -ne 'Any') {
            throw "Effective filter mismatch: $n"
        }
        Write-Host "Active $action $n $($a.RemoteAddress -join ',') $iface"
    }
}
function Wait-Peer([int]$seconds) {
    $watch=[Diagnostics.Stopwatch]::StartNew()
    while ($watch.Elapsed.TotalSeconds -lt $seconds) {
        if ($listener.Pending()) {
            $client=$listener.AcceptTcpClient()
            try {
                if ($client.Client.RemoteEndPoint.Address.ToString() -ne $peerIP) { throw 'Unexpected peer' }
            } finally { $client.Close() }
            return
        }
        Start-Sleep -Milliseconds 100
    }
    throw 'No positive connection in the allowed window'
}
function Invoke-Check {
    $listener=[Net.Sockets.TcpListener]::new([Net.IPAddress]::Parse($localIP),$port)
    $listener.ExclusiveAddressUse=$true
    try {
        $listener.Start(4)
        Write-Host 'READY. Alaa has 180 seconds to start Peer. Ctrl+C aborts.'
        Wait-Peer 180
        $watch=[Diagnostics.Stopwatch]::StartNew()
        Write-Host 'A ACCEPTED. Applying temporary block.'
        Add-One $temp
        Assert-Rules $true
        if ($watch.Elapsed.TotalSeconds -gt 14) { throw 'Block took too long' }
        while ($watch.Elapsed.TotalSeconds -lt 33) {
            if ($listener.Pending()) { throw 'Unexpected connection during block' }
            Start-Sleep -Milliseconds 100
        }
        if ($listener.Pending() -or $watch.Elapsed.TotalSeconds -gt 35) { throw 'Invalid block window' }
        # Avoid console output between the end of B and rule removal.
        Remove-NetFirewallRule -PolicyStore PersistentStore -Name $temp
        [void]$created.Remove($temp)
        Assert-Rules $false
        if ($temp -in @(Get-Owned ActiveStore).Name) { throw 'Temporary block still active' }
        Write-Host 'B NO ACCEPT. Temporary block removed.'
        # C may already be queued while Windows enumerates active filters.
        Wait-Peer 35
        Write-Host 'C ACCEPTED. Require matching Peer output before accepting results.'
    } finally {
        $listener.Stop()
        Write-Host 'Disposable listener closed.'
        if ($created.Contains($temp)) { Remove-Owned @($temp) }
    }
}
Assert-Idle
if ($Mode -eq 'Rollback') {
    Remove-Owned $names
    if (@(Get-Owned ActiveStore).Count) { throw 'Remaining active rules require review' }
    Write-Host 'Rollback complete.'
    return
}
if ($Mode -eq 'Unblock') {
    Remove-Owned @($temp)
    if ($temp -in @(Get-Owned ActiveStore).Name) { throw 'Temporary block still effective' }
    Write-Host 'Temporary block absent.'
    return
}
Assert-Host
$current=@(Get-Owned ActiveStore)
$saved=@(Get-Owned PersistentStore)
if ($Mode -in @('RetryC','PreBind')) {
    if ($temp -in $current.Name -or $temp -in $saved.Name) {
        throw 'Temporary rule remains. Use Unblock before RetryC.'
    }
    foreach ($n in @($allow,$deny)) {
        if ($n -notin $current.Name -or $n -notin $saved.Name) { throw "Missing base rule $n" }
    }
    Assert-Rules $false
    Write-Host 'Cleanup verified. Temporary block absent from both stores. Base filters active.'
    if ($Mode -eq 'PreBind') { return }
    $listener=[Net.Sockets.TcpListener]::new([Net.IPAddress]::Parse($localIP),$port)
    $listener.ExclusiveAddressUse=$true
    try {
        $listener.Start(1)
        Write-Host 'READY C. Alaa can run the single TCP check now (180 seconds).'
        Wait-Peer 180
    } finally {
        $listener.Stop()
        Write-Host 'Disposable listener closed.'
    }
    Assert-Idle
    Write-Host 'C ACCEPTED from 100.86.41.43. TCP 13383 idle.'
    return
}
if ($Mode -eq 'Setup') {
    if ($current.Count -or $saved.Count) { throw 'Existing rules. Use Verify or Inspect.' }
    try {
        Add-One $deny
        Add-One $allow
        Assert-Rules $false
    } catch {
        if ($created.Count) { Remove-Owned ($created.ToArray()) }
        throw
    }
    Write-Host 'Setup complete. No listener.'
    return
}
if ($Mode -eq 'Inspect') { Assert-Rules ($temp -in $current.Name); return }
if ($current.Count -ne 2 -or $saved.Count -ne 2 -or $temp -in $current.Name -or $temp -in $saved.Name) {
    throw 'Expected only the two base rules. Check setup or unblock.'
}
Assert-Rules $false
if ($Mode -eq 'Block') { Add-One $temp; Assert-Rules $true; return }
Invoke-Check
Assert-Idle
if ($temp -in @(Get-Owned ActiveStore).Name) { throw 'Temporary block still active' }
Write-Host 'Host sequence complete. Base filters remain. No relay started.'
