param([string]$Release = 'ppo-2026.12.14', [string]$Go2 = 'runs/go2-aligned')
$ErrorActionPreference = 'Stop'
Set-Location (Split-Path $PSScriptRoot -Parent)
if ($Release -notmatch '^[a-zA-Z0-9][a-zA-Z0-9._-]+$') { throw 'Invalid release directory' }
$dir = Join-Path 'releases' $Release
if (Test-Path -LiteralPath $dir) { throw 'Release exists; choose another -Release name.' }
foreach ($pair in @(@('runs/cartpole','cartpole-ppo'), @($Go2,'go2-residual'))) {
  foreach ($ext in '.onnx','.mapping.json') {
    $name = $pair[1] + $ext
    $hash = (Get-FileHash -LiteralPath (Join-Path $pair[0] $name)).Hash
    if ($hash -ne (Get-FileHash "dist/policies/$name").Hash) { throw "Rebuild before packaging $name" }
  }
}
if (Get-ChildItem dist -Recurse -File -Include *.zip,*.pt,*.pth,*.py,*.env) { throw 'Unexpected training data' }
$licenses = Join-Path $dir 'licenses'
New-Item -ItemType Directory -Path $licenses | Out-Null
foreach ($name in 'three','lucide') { Copy-Item "node_modules/$name/LICENSE" "$licenses/$name.txt" }
foreach ($name in 'unitree-go2','unitree-g1') { Copy-Item "src/models/$name/LICENSE" "$licenses/$name.txt" }
Copy-Item 'src/policies/licenses/onnxruntime-MIT.txt' $licenses
Copy-Item 'LICENSE' "$licenses/RoboRehearsal-Apache-2.0.txt"
Copy-Item '.venv/Lib/site-packages/mujoco_core-4.0.1.dist-info/licenses/LICENSE' "$licenses/MuJoCo.txt"
Copy-Item '.venv/Lib/site-packages/mujoco_core-4.0.1.dist-info/licenses/LICENSES_THIRD_PARTY.md' "$licenses/MuJoCo-third-party.md"
Copy-Item -LiteralPath $licenses -Destination dist/licenses -Recurse
Copy-Item -LiteralPath $licenses -Destination dist-single/licenses -Recurse
Compress-Archive -Path 'dist/*' -DestinationPath "$dir/RoboRehearsal-web.zip" -CompressionLevel Optimal
Compress-Archive -Path 'dist-single/index.html','dist-single/user-guide.html','dist-single/licenses' -DestinationPath "$dir/RoboRehearsal-offline.zip" -CompressionLevel Optimal
$research = Join-Path $dir 'research'
New-Item -ItemType Directory -Path $research | Out-Null
Copy-Item -LiteralPath 'runs/cartpole',$Go2,'runs/report','runs/repeat-7','runs/repeat-42','runs/repeat-91','runs/cpu-speed','runs/cpu-single','runs/gpu-speed' -Destination $research -Recurse
New-Item -ItemType Directory -Path "$research/browser" | Out-Null
Copy-Item 'runs/browser/*.csv' "$research/browser"
Copy-Item 'training/README.md' $research
Compress-Archive -Path "$research/*" -DestinationPath "$dir/RoboRehearsal-research.zip" -CompressionLevel Optimal
$source = @('src','public','scripts','tests','training/*.py','training/configs','training/README.md','training/requirements.lock','LICENSE','README.md','index.html','package.json','package-lock.json','vite.config.js','.gitignore')
$srcDir = New-Item -ItemType Directory -Path "$dir/source"
foreach ($pattern in $source) {
  $dest = $srcDir.FullName
  if ($pattern.StartsWith('training/')) {
    $dest = Join-Path $srcDir.FullName 'training'
    New-Item -ItemType Directory -Path $dest -Force | Out-Null
  }
  Copy-Item -Path $pattern -Destination $dest -Recurse
}
[IO.Compression.ZipFile]::CreateFromDirectory($srcDir.FullName,(Join-Path $srcDir.Parent.FullName 'RoboRehearsal-source.zip'))
Get-ChildItem "$dir/*.zip" | ForEach-Object {
  $zip = [IO.Compression.ZipFile]::OpenRead($_.FullName)
  try {
    if ($_.Name -match 'web|offline') {
      if (!$zip.GetEntry('index.html') -or !$zip.GetEntry('user-guide.html')) {throw 'Missing entry point'}
      if ($zip.Entries.FullName -match '(^|/)(runs|training|\.venv)/|\.(pt|pth|zip)$') {throw 'Private files in release'}
    }
  } finally { $zip.Dispose() }
  "{0}  {1}" -f (Get-FileHash $_.FullName).Hash,$_.Name
} | Set-Content "$dir/SHA256SUMS.txt" -Encoding ascii
Get-ChildItem "$dir/*.zip" | Select-Object Name, Length
