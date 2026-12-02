param(
  [Parameter(Mandatory = $true)][string]$WebsiteRoot,
  [Parameter(Mandatory = $true)][string]$MysqlBin,
  [Parameter(Mandatory = $true)][string]$PhpExe,
  [Parameter(Mandatory = $true)][string]$PhpExt
)
$ErrorActionPreference = 'Stop'
$arcTempRoot = Join-Path ([System.IO.Path]::GetTempPath()) ('arc-support-flow-' + [guid]::NewGuid().ToString('N'))
$arcDataDir = Join-Path $arcTempRoot 'mysql'
$arcServer = $null
try {
  $arcListener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, 33317)
  $arcListener.Start()
  $arcListener.Stop()
  New-Item -ItemType Directory -Path $arcDataDir -Force | Out-Null
  $arcMysqlServer = Join-Path $MysqlBin 'mysqld.exe'
  $arcMysqlClient = Join-Path $MysqlBin 'mysql.exe'
  $env:ARC_LOCAL_MYSQL_EXE = $arcMysqlClient
  $arcBase = Split-Path $MysqlBin -Parent
  $arcArgs = @('--no-defaults', "--basedir=`"$arcBase`"", "--datadir=`"$arcDataDir`"", "--innodb-undo-directory=`"$arcDataDir`"")
  $arcInit = Start-Process -FilePath $arcMysqlServer -ArgumentList ($arcArgs + @('--initialize-insecure', '--console')) -WindowStyle Hidden -Wait -PassThru
  if ($arcInit.ExitCode -ne 0) { throw 'MySQL initialization failed.' }
  $arcServer = Start-Process -FilePath $arcMysqlServer -ArgumentList ($arcArgs + @('--port=33317', '--bind-address=127.0.0.1', '--mysqlx=0', '--skip-log-bin', '--console')) -WindowStyle Hidden -PassThru
  $arcReady = $false
  for ($arcAttempt = 0; $arcAttempt -lt 100; $arcAttempt++) {
    if ($arcServer.HasExited) { throw 'MySQL exited during startup.' }
    & $arcMysqlClient --protocol=tcp --host=127.0.0.1 --port=33317 --user=root --execute='SELECT 1' 2>$null | Out-Null
    if ($LASTEXITCODE -eq 0) { $arcReady = $true; break }
    Start-Sleep -Milliseconds 100
  }
  if (-not $arcReady) { throw 'MySQL did not become ready.' }
  python (Join-Path $WebsiteRoot 'server/tests/LocalSupportFlowTest.py') $PhpExe $PhpExt $arcMysqlClient (Split-Path $PSScriptRoot -Parent)
  if ($LASTEXITCODE -ne 0) { throw 'Local support flow failed.' }
} finally {
  if ($arcServer) {
    & (Join-Path $MysqlBin 'mysqladmin.exe') --protocol=tcp --host=127.0.0.1 --port=33317 --user=root shutdown 2>$null
    if (-not $arcServer.HasExited -and -not $arcServer.WaitForExit(10000)) { Stop-Process -Id $arcServer.Id -Force; $arcServer.WaitForExit() }
  }
  if (Test-Path -LiteralPath $arcTempRoot) {
    $arcResolved = (Resolve-Path -LiteralPath $arcTempRoot).Path
    $arcTempBase = [System.IO.Path]::GetFullPath([System.IO.Path]::GetTempPath()).TrimEnd('\') + '\'
    if (-not $arcResolved.StartsWith($arcTempBase + 'arc-support-flow-', [StringComparison]::OrdinalIgnoreCase)) { throw 'Unexpected temporary path.' }
    for ($arcCleanupAttempt = 0; $arcCleanupAttempt -lt 20; $arcCleanupAttempt++) {
      try { Remove-Item -LiteralPath $arcResolved -Recurse -Force -ErrorAction Stop; break }
      catch { if ($arcCleanupAttempt -eq 19) { throw }; Start-Sleep -Milliseconds 250 }
    }
  }
}
