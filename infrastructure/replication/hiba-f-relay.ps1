# Only after firewall, account, TLS and exposure approval. Run in foreground.
param(
  [Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{64}$')][string]$Candidate,
  [switch]$AfterPromotion,
  [switch]$ApprovedRestrictedIngress
)
$ErrorActionPreference = 'Stop'
if (!$ApprovedRestrictedIngress) { throw 'Restricted ingress approval required' }
$docker = Join-Path $env:LOCALAPPDATA 'Programs\DockerDesktop\resources\bin\docker.exe'
$image = 'alpine/socat@sha256:c20bdf9720e300a0bf4995b28f795e45ff76ad1ad154a659e8e5f4e8e91e9ef6'
function Assert-Candidate {
  $node = & $docker inspect --type container $Candidate | ConvertFrom-Json
  if ($LASTEXITCODE -ne 0 -or $node.Id -ne $Candidate -or !$node.State.Running -or
      $node.Name -ne '/matjari-t08-hiba-physical-f' -or
      $node.Config.Image -ne 'mysql@sha256:7dcddc01f13bab2f15cde676d44d01f61fc9f99fe7785e86196dfc07d358ae2b' -or
      $node.HostConfig.NetworkMode -ne 'none' -or
      $node.Args -notcontains '--bind-address=127.0.0.1' -or $node.Args -notcontains '--port=13383' -or
      $node.Args -notcontains '--require-secure-transport=ON') { throw 'Reverse candidate mismatch' }
}
# Verify the existing rules immediately before binding. Never set up or change them here.
$guard=Join-Path $PSScriptRoot 't08-f-firewall.ps1'
if ((Get-FileHash -Algorithm SHA256 -LiteralPath $guard).Hash -ne '09106f174026659bec614725cd03a1f2ec72c807933ad517bbbd71a70a5e5d34') { throw 'Firewall guard mismatch' }
& $guard -Mode PreBind
if (!$?) { throw 'Firewall guard failed' }
Assert-Candidate
# Read only through the private socket. No credential material in argv.
$expected='2dd61afe-0391-11f2-b226-00155d801291:1-11037'
if ($AfterPromotion) { $expected='2dd61afe-0391-11f2-b226-00155d801291:1-11040,9446c4a2-0482-11f2-bda9-8c5d2bc14825:1' }
$query=@"
SELECT @@server_id=8203 AND @@server_uuid='9446c4a2-0482-11f2-bda9-8c5d2bc14825'
AND GTID_SUBSET(@@global.gtid_executed,'$expected') AND GTID_SUBSET('$expected',@@global.gtid_executed)
AND @@read_only AND @@super_read_only AND @@skip_replica_start
AND @@bind_address='127.0.0.1' AND @@port=13383 AND @@require_secure_transport AND @@have_ssl='YES'
AND (SELECT COUNT(*) FROM mysql.user WHERE account_locked='N')=2
AND EXISTS(SELECT 1 FROM mysql.user WHERE user='root' AND host='localhost' AND plugin='auth_socket' AND account_locked='N')
AND EXISTS(SELECT 1 FROM mysql.user WHERE user='t08_stream' AND host='localhost' AND account_locked='Y')
AND EXISTS(SELECT 1 FROM mysql.user WHERE user='t08_reverse' AND host='localhost' AND account_locked='N'
AND plugin='caching_sha2_password' AND ssl_type='SPECIFIED' AND x509_issuer='/CN=t08-ca' AND x509_subject='/CN=t08-alaa-reverse')
AND NOT EXISTS(SELECT 1 FROM performance_schema.replication_connection_status WHERE service_state<>'OFF')
AND NOT EXISTS(SELECT 1 FROM performance_schema.replication_applier_status WHERE service_state<>'OFF');
SHOW GRANTS FOR 't08_reverse'@'localhost';
"@
$rows=@(& $docker exec -u 0:0 $Candidate mysql --no-defaults --protocol=SOCKET --socket=/var/run/mysqld/hiba.sock -uroot -BNr -e $query)
if ($LASTEXITCODE -ne 0 -or $rows.Count -ne 2 -or $rows[0] -ne '1' -or
    $rows[1] -cne 'GRANT REPLICATION SLAVE ON *.* TO `t08_reverse`@`localhost`') { throw 'Reverse SQL guard failed' }
$listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Parse('100.104.214.101'),13383)
try {
  $listener.ExclusiveAddressUse=$true
  $listener.Start(2)
  Write-Host 'RELAY READY. Run Alaa script now. Ctrl+C after reverse stop.'
  $deadline=[Diagnostics.Stopwatch]::StartNew()
  while ($deadline.Elapsed.TotalMinutes -lt 15) {
    if (!$listener.Pending()) { Start-Sleep -Milliseconds 200; continue }
    $client = $listener.AcceptTcpClient()
    $proc = $null
    try {
      if ($client.Client.RemoteEndPoint.Address.ToString() -ne '100.86.41.43') { continue }
      Assert-Candidate
      $info = [Diagnostics.ProcessStartInfo]::new()
      $info.FileName = $docker
      $info.Arguments = "run --rm -i --pull=never --network container:$Candidate --user 65534:65534 --read-only --cap-drop ALL --security-opt no-new-privileges=true --entrypoint socat $image STDIO TCP4:127.0.0.1:13383,connect-timeout=5"
      $info.UseShellExecute = $false
      $info.RedirectStandardInput = $true
      $info.RedirectStandardOutput = $true
      $proc = [Diagnostics.Process]::Start($info)
      $stream = $client.GetStream()
      $sink = $proc.StandardInput.BaseStream
      $buf = New-Object byte[] 32768
      $receive = $proc.StandardOutput.BaseStream.CopyToAsync($stream)
      while (!$receive.IsCompleted -and $deadline.Elapsed.TotalMinutes -lt 15) {
        if (!$client.Client.Poll(50000,[Net.Sockets.SelectMode]::SelectRead)) { continue }
        $bytes=$stream.Read($buf,0,$buf.Length)
        if (!$bytes) { break }
        $sink.Write($buf,0,$bytes)
        $sink.Flush()
      }
    } finally {
      $client.Dispose()
      if ($proc) {
        $proc.StandardInput.BaseStream.Close()
        if (!$proc.WaitForExit(5000)) { throw 'Relay child still running. Inspect before reuse.' }
        $proc.Dispose()
      }
    }
  }
} finally { $listener.Stop() }
