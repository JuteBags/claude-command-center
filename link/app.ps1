# CCC Link for Windows, the app. In PowerShell:  irm https://<your CCC address>/link/app.ps1 | iex
# Installs for this user only, without administrator rights. To remove it: Windows Settings > Apps > Installed apps.
& {
  $ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'
  $url = if ($env:CCC_LINK_URL) { $env:CCC_LINK_URL } else { '__CCC_URL__' }
  $sums = '__SUMS__' | ConvertFrom-Json
  $conf = Join-Path $env:USERPROFILE '.ccc-link'
  $prog = Join-Path $env:LOCALAPPDATA 'Programs\CCC Link'
  $new = Join-Path $env:TEMP ("ccc-link-" + [guid]::NewGuid().ToString('N'))
  $names = 'ccc-link.exe', 'ccc-linkd.exe', 'ccc-link-app.exe'

  # Everything is fetched and checked before anything here changes.
  New-Item -ItemType Directory -Force $new | Out-Null
  foreach ($n in $names) {
    Write-Host "Getting $n"
    Invoke-WebRequest -UseBasicParsing "$url/link/app/$n" -OutFile (Join-Path $new $n)
    if ((Get-FileHash (Join-Path $new $n) -Algorithm SHA256).Hash -ne $sums.$n) { Remove-Item -Recurse $new; throw "$n did not arrive as it should. Nothing was changed. Run this again." }
  }

  # An older copy of this app has to stop before its files can be replaced.
  Get-Process ccc-link, ccc-linkd, ccc-link-app -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$prog\*" } | Stop-Process -Force
  Start-Sleep -Milliseconds 500
  New-Item -ItemType Directory -Force $prog, $conf | Out-Null
  foreach ($n in $names) { Move-Item -Force (Join-Path $new $n) (Join-Path $prog $n) }
  Remove-Item -Recurse $new

  # A computer that isn't set up yet only learns the address; pairing and sharing happen in the window.
  $f = Join-Path $conf 'config.json'
  $known = Test-Path $f
  if (-not $known) { [IO.File]::WriteAllText($f, (@{ url = $url } | ConvertTo-Json)) }

  # The PowerShell version stops by itself once this one connects. Its sign-in entry goes; its program file stays.
  $vbs = Join-Path ([Environment]::GetFolderPath('Startup')) 'CCC Link.vbs'
  if (Test-Path $vbs) { Move-Item -Force $vbs (Join-Path $conf 'CCC Link (old).vbs') }
  if ($known) {
    Set-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' 'CCC Link' "`"$prog\ccc-linkd.exe`""
    # The note that tells Claude here how to reach the box pointed at the old program.
    if (Test-Path (Join-Path $env:USERPROFILE '.claude\skills\ccc-link\SKILL.md')) { & "$prog\ccc-link.exe" skill | Out-Null }
  }

  $lnk = Join-Path ([Environment]::GetFolderPath('Programs')) 'CCC Link.lnk'
  $s = (New-Object -ComObject WScript.Shell).CreateShortcut($lnk); $s.TargetPath = "$prog\ccc-link-app.exe"; $s.Save()

  $un = Join-Path $prog 'uninstall.ps1'
  @'
Get-Process ccc-link, ccc-linkd, ccc-link-app -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$PSScriptRoot\*" } | Stop-Process -Force
Start-Sleep -Milliseconds 500
Remove-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' 'CCC Link' -ErrorAction SilentlyContinue
Remove-Item -Recurse 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\CCC Link' -ErrorAction SilentlyContinue
Remove-Item (Join-Path ([Environment]::GetFolderPath('Programs')) 'CCC Link.lnk') -ErrorAction SilentlyContinue
$k = Join-Path $env:USERPROFILE '.claude\skills\ccc-link\SKILL.md'
if ((Test-Path $k) -and (Select-String -Quiet -SimpleMatch 'ccc-link' $k)) { Remove-Item $k }
# The settings and the message list stay in .ccc-link, in case it is installed again.
foreach ($n in 'ccc-link.exe', 'ccc-linkd.exe', 'ccc-link-app.exe', 'uninstall.ps1') { Remove-Item (Join-Path $PSScriptRoot $n) -ErrorAction SilentlyContinue }
'@ | Set-Content -Path $un -Encoding UTF8
  $k = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\CCC Link'
  New-Item -Force $k | Out-Null
  Set-ItemProperty $k DisplayName 'CCC Link'; Set-ItemProperty $k DisplayVersion $sums.version; Set-ItemProperty $k DisplayIcon "$prog\ccc-link-app.exe"
  Set-ItemProperty $k UninstallString "powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"$un`""
  Set-ItemProperty $k NoModify 1 -Type DWord; Set-ItemProperty $k NoRepair 1 -Type DWord

  Start-Process "$prog\ccc-linkd.exe"
  if (-not $env:CCC_LINK_QUIET) { Start-Process "$prog\ccc-link-app.exe" }
  Write-Host 'Done. CCC Link is open, and it is in the Start menu.'
}
