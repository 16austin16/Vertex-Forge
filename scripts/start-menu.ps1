# Adds (or refreshes) the "Vertex Forge" Start Menu entry for the current user.   npm run shortcut
$root = Split-Path -Parent $PSScriptRoot
$exe = Join-Path $root 'dist\Vertex Forge-win32-x64\Vertex Forge.exe'
if (-not (Test-Path -LiteralPath $exe)) { Write-Error "Build the exe first: npm run dist"; exit 1 }
$lnk = Join-Path ([Environment]::GetFolderPath('Programs')) 'Vertex Forge.lnk'
$s = (New-Object -ComObject WScript.Shell).CreateShortcut($lnk)
$s.TargetPath = $exe
$s.WorkingDirectory = Split-Path -Parent $exe
$s.IconLocation = "$exe,0"
$s.Description = 'Vertex Forge 3D modeler'
$s.Save()
Write-Output "Start Menu entry: $lnk"
