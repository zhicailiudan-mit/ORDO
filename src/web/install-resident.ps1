param([switch]$Disable)
$ErrorActionPreference = 'Stop'
$repo = (Get-Item (Join-Path $PSScriptRoot '..\..')).FullName
$dir = Join-Path $env:LOCALAPPDATA 'ORDO\resident'
$config = Join-Path $dir 'config.json'
$startup = [Environment]::GetFolderPath('Startup')
$link = Join-Path $startup 'ORDO Web.lnk'
$powershell = Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\powershell.exe'
$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut($link)
if ((Test-Path -LiteralPath $link) -and ($shortcut.Description -ne "ORDO Web: $repo")) {
  throw "Another Startup shortcut owns $link"
}
if ((Test-Path -LiteralPath $config) -and ((Get-Content -Raw -Encoding UTF8 -LiteralPath $config | ConvertFrom-Json).repo -ne $repo)) {
  throw 'A different ORDO installation owns this profile.'
}
if ($Disable) {
  if (Test-Path -LiteralPath $link) { Remove-Item -LiteralPath $link }
  if (Test-Path -LiteralPath $config) { Remove-Item -LiteralPath $config }
  return
}
$node = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
$hc = (Get-Command hc.exe -CommandType Application | Select-Object -First 1).Source
$ts = Get-Command tailscale.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Source
if (!$ts) { $ts = Join-Path $env:ProgramFiles 'Tailscale\tailscale.exe' }
if (!(Test-Path -LiteralPath $ts -PathType Leaf)) { throw 'Could not locate the Tailscale CLI.' }
$tail = (& $ts status --json | Out-String | ConvertFrom-Json)
$dns = $tail.Self.DNSName.TrimEnd('.')
if ($tail.BackendState -ne 'Running' -or $dns -notmatch '^[a-z0-9.-]+\.ts\.net$') {
  throw 'Connect this PC to Tailscale before enrolling its resident host.'
}
$body = @{repo=$repo;hc=$hc;name='ordo-resident';origin=('https://' + $dns + ':43171')} | ConvertTo-Json
[void][IO.Directory]::CreateDirectory($dir)
$acl = New-Object Security.AccessControl.DirectorySecurity
$acl.SetAccessRuleProtection($true,$false)
$user = [Security.Principal.WindowsIdentity]::GetCurrent().User
foreach ($sid in @($user, [Security.Principal.SecurityIdentifier]'S-1-5-18', [Security.Principal.SecurityIdentifier]'S-1-5-32-544')) {
  $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))
}
Set-Acl -LiteralPath $dir -AclObject $acl
[IO.File]::WriteAllText("$config.new",$body)
Move-Item -Force -LiteralPath "$config.new" -Destination $config
# The Startup folder runs as the signed-in user; no stored passwords, elevation or machine-wide service.
$entry = Join-Path $PSScriptRoot 'resident.js'
$cmd = "& '" + $node.Replace("'","''") + "' '" + $entry.Replace("'","''") + "' login"
$shortcut.TargetPath = $powershell
$encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($cmd))
$shortcut.Arguments = "-NoProfile -NonInteractive -WindowStyle Hidden -EncodedCommand $encoded"
$shortcut.Description = "ORDO Web: $repo"
$shortcut.WorkingDirectory = $repo
$shortcut.Save()
Write-Output "Enabled for the current Windows login. Start now: node src/web/resident.js start"
