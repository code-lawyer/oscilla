param([Parameter(Mandatory)][string]$Destination, [Parameter(Mandatory)][string]$NodeLicense)
$ErrorActionPreference = 'Stop'
$node = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
if ((Get-AuthenticodeSignature $node).Status -ne 'Valid' -or
    (Get-FileHash $node).Hash -ne 'B3094D0B49F9AD602262A9921551737BB97637C05DD357A06AE98188D7290AA3' -or
    (Get-FileHash -LiteralPath $NodeLicense).Hash -ne '4573185D56580DA2B890BA34A85A409257640F1C5632EADE4300137266194D18') {
  throw 'Expected the verified Node 24.16.0 Windows x64 binary and matching upstream license.'
}
if (![IO.Path]::IsPathFullyQualified($Destination) -or (Test-Path -LiteralPath $Destination) -or
    (Test-Path -LiteralPath "$Destination.zip")) { throw 'Choose a new absolute output path.' }
$dir = (New-Item -ItemType Directory -Path $Destination).FullName
New-Item -ItemType Directory -Path (Join-Path $dir Tickets) | Out-Null
foreach ($name in 'visitor.mjs','common.mjs','Start-T20-B.cmd','README.txt') {
  Copy-Item -LiteralPath (Join-Path $PSScriptRoot $name) -Destination $dir
}
Copy-Item -LiteralPath "$PSScriptRoot\..\..\test\experiments\online_remote.mjs" -Destination $dir
Copy-Item -LiteralPath "$PSScriptRoot\..\..\LICENSE" -Destination $dir
Copy-Item -LiteralPath $node -Destination $dir
Copy-Item -LiteralPath $NodeLicense -Destination (Join-Path $dir 'NODE-LICENSE.txt')
[IO.Compression.ZipFile]::CreateFromDirectory($dir,"$dir.zip")
Get-FileHash -LiteralPath "$dir.zip" | Format-List
