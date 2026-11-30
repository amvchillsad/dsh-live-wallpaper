param(
  [Parameter(Mandatory = $true)][string]$Script
)
# Runs a JS file through the running Electron executable in Node mode so that
# reads inside app.asar work. Usage: .\tools\asar-run.ps1 -Script .\tools\list-packages.js
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$start = New-Object System.Diagnostics.ProcessStartInfo
$start.FileName = $env:DSH_NODE_EXECUTABLE
$start.Arguments = '"' + (Resolve-Path $Script).Path + '"'
$start.EnvironmentVariables['ELECTRON_RUN_AS_NODE'] = '1'
$start.UseShellExecute = $false
$start.RedirectStandardOutput = $true
$start.RedirectStandardError = $true
$start.StandardOutputEncoding = [System.Text.Encoding]::UTF8
$start.StandardErrorEncoding = [System.Text.Encoding]::UTF8
$p = [System.Diagnostics.Process]::Start($start)
$errTask = $p.StandardError.ReadToEndAsync()
$out = $p.StandardOutput.ReadToEnd()
$p.WaitForExit()
[Console]::Out.Write($out)
[Console]::Error.Write($errTask.Result)
exit $p.ExitCode
