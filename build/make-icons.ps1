# Generates the PWA icon set in icons/ - a Windows/PowerShell port of what would otherwise be
# an ImageMagick or sharp invocation, neither of which is available here (no Node.js on this
# machine either - see build/make-www.ps1 for the same constraint).
#
# Rasterisation is done by headless Chrome, which is present on this machine and renders the
# SVG at an exact pixel size with a real alpha channel (verified: --default-background-color=
# 00000000 + Format32bppArgb output). Edge works as a fallback browser if Chrome is missing.
#
# The SVG sources are written OUT by this script (icons/icon.svg, icons/icon-maskable.svg) so
# the artwork has exactly one definition, and the generated PNGs are committed to the repo -
# nobody needs to run this to build or deploy the site, it is only for regenerating the icons.
#
# ASCII-ONLY, DELIBERATELY: Windows PowerShell 5.1 reads a BOM-less .ps1 using the system ANSI
# code page (CP1252 here), not UTF-8. An em dash's trailing byte 0x94 decodes as a smart closing
# quote, which silently terminates any double-quoted string containing one and can swallow the
# rest of the file. Keep every .ps1 in this repo pure ASCII (or save it with a UTF-8 BOM).
#
# Usage:
#   powershell -ExecutionPolicy Bypass -File build\make-icons.ps1
$ErrorActionPreference = "Stop"

$ROOT     = Split-Path -Parent $PSScriptRoot
$ICON_DIR = Join-Path $ROOT "icons"
New-Item -ItemType Directory -Force -Path $ICON_DIR | Out-Null

# ---------- artwork ----------
# Mushaf green (the app's own body gradient: #2a4235 -> #132119 -> #0E1A14) as a rounded-square
# tile, with an open mushaf in warm paper/cream outlined in the app's gold accent, a rubric-red
# bookmark ribbon (--rubric #8E3A2C, the colour the app already uses for its exit/emphasis
# affordances), and a hairline gold inner frame for the "bound volume" feel.
#
# Two variants, both full-bleed so an OS mask (circle/squircle) never reveals transparent
# corners - the only difference is how much margin the content keeps:
#   icon.svg           - rounded corners, content fills the tile (purpose "any")
#   icon-maskable.svg  - square, content scaled to 78% about the centre (purpose "maskable":
#                        the spec's safe zone is a circle of radius 40% of the canvas, so this
#                        leaves generous room for aggressive circular/teardrop masks)
$ART_OPEN = @'
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="100%" height="100%">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0.35" y2="1">
      <stop offset="0" stop-color="#2A4A38"/>
      <stop offset="0.55" stop-color="#163527"/>
      <stop offset="1" stop-color="#0C1710"/>
    </linearGradient>
    <radialGradient id="glow" cx="0.5" cy="0.4" r="0.68">
      <stop offset="0" stop-color="#3D7154" stop-opacity="0.9"/>
      <stop offset="1" stop-color="#3D7154" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="page" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#FFFDF4"/>
      <stop offset="0.6" stop-color="#F7EFDC"/>
      <stop offset="1" stop-color="#E7DAB7"/>
    </linearGradient>
    <linearGradient id="gold" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#EFDCA2"/>
      <stop offset="0.45" stop-color="#C9A64B"/>
      <stop offset="1" stop-color="#9C7826"/>
    </linearGradient>
    <linearGradient id="ribbon" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#A84833"/>
      <stop offset="1" stop-color="#73261A"/>
    </linearGradient>
  </defs>
  <rect width="512" height="512" rx="116" fill="url(#bg)"/>
  <rect width="512" height="512" rx="116" fill="url(#glow)"/>
  <rect x="20" y="20" width="472" height="472" rx="98" fill="none"
        stroke="url(#gold)" stroke-opacity="0.45" stroke-width="4"/>
  <g>
    <path d="M256 196 C 221 165 180 153 139 151 L139 363 C 180 365 221 377 256 408 Z"
          fill="url(#page)" stroke="url(#gold)" stroke-width="9" stroke-linejoin="round"/>
    <path d="M256 196 C 291 165 332 153 373 151 L373 363 C 332 365 291 377 256 408 Z"
          fill="url(#page)" stroke="url(#gold)" stroke-width="9" stroke-linejoin="round"/>
    <path d="M256 196 L256 408" fill="none" stroke="url(#gold)" stroke-width="9"
          stroke-linecap="round"/>
    <path d="M301 155 L301 271 L323 248 L345 271 L345 155 Z" fill="url(#ribbon)"/>
  </g>
</svg>
'@

# The maskable variant is the same artwork with the inner group scaled about the canvas centre
# (translate(256,256) scale(0.78) translate(-256,-256)) and the corner radius dropped.
# NB: PowerShell 5.1 has no multi-line method chaining ("$x." + newline + ".Replace"), so these
# are successive statements rather than one fluent chain.
$ART_MASKABLE = $ART_OPEN.Replace('rx="116"', 'rx="0"')
$ART_MASKABLE = $ART_MASKABLE.Replace('stroke-opacity="0.45"', 'stroke-opacity="0"')
$ART_MASKABLE = $ART_MASKABLE.Replace('  <g>', '  <g transform="translate(256 256) scale(0.78) translate(-256 -256)">')

[IO.File]::WriteAllText((Join-Path $ICON_DIR "icon.svg"), $ART_OPEN)
[IO.File]::WriteAllText((Join-Path $ICON_DIR "icon-maskable.svg"), $ART_MASKABLE)

# ---------- rasterise ----------
$chrome = @(
  "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
  "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
  "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe",
  "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
  "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe"
) | Where-Object { Test-Path $_ } | Select-Object -First 1

if (-not $chrome) {
  Write-Error "No Chrome or Edge found; cannot rasterise the icons. The committed PNGs in icons/ are already usable, so only re-run this if the artwork changes."
  exit 1
}

$TMP = Join-Path $ICON_DIR "_render.html"
$uriBase = "file:///" + ($ICON_DIR -replace '\\', '/')

# Renders an SVG at `Size` px straight to `OutName`. The SVG is loaded through an <img> in a
# chromeless HTML shell so the window size alone decides the output resolution (an <img>-loaded
# SVG scales to whatever box it is given, whereas a top-level SVG file would need its own
# width/height attributes rewritten per size).
# NB: the arg array is named $chromeArgs, not $args - $args is a reserved automatic variable.
function New-Icon {
  param([string]$SvgFile, [int]$Size, [string]$OutName)
  # NB: an array + -join rather than a @"..."@ here-string - PS 5.1 parses here-string bodies
  # eagerly and the CSS braces make that fragile.
  $html = @(
    '<!doctype html><html><head><meta charset="utf-8"><style>',
    'html,body{margin:0;padding:0;background:transparent;overflow:hidden}',
    'img{display:block;width:100vw;height:100vh}',
    '</style></head><body><img src="' + $SvgFile + '"></body></html>'
  ) -join ''
  [IO.File]::WriteAllText($TMP, $html)
  $out = Join-Path $ICON_DIR $OutName
  if (Test-Path $out) { Remove-Item $out -Force }
  $chromeArgs = @(
    "--headless=new", "--disable-gpu", "--hide-scrollbars",
    "--force-device-scale-factor=1", "--window-size=$Size,$Size",
    "--default-background-color=00000000", "--screenshot=$out", "$uriBase/_render.html"
  )
  # Chrome reports progress ("N bytes written to file ...") on STDERR, and with
  # $ErrorActionPreference = "Stop" PowerShell 5.1 promotes a native command's stderr output to a
  # terminating NativeCommandError even when it is redirected. Drop to "Continue" for the call
  # and merge the streams so the success path stays silent, then restore.
  $prevEap = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  & $chrome @chromeArgs 2>&1 | Out-Null
  $ErrorActionPreference = $prevEap
  if (-not (Test-Path $out)) { throw "Chrome produced no output for $OutName" }
  Write-Output ("  icons/" + $OutName + "  " + $Size + "px")
}

# 192/512 are the manifest's two required sizes; 512 maskable is the Android adaptive icon;
# 180 is what iOS Safari uses for the home-screen bookmark; 32 is the browser tab favicon.
New-Icon "icon.svg"          192 "icon-192.png"
New-Icon "icon.svg"          512 "icon-512.png"
New-Icon "icon-maskable.svg" 512 "icon-maskable-512.png"
New-Icon "icon.svg"          180 "apple-touch-icon.png"
New-Icon "icon.svg"           32 "favicon-32.png"

Remove-Item $TMP -Force
Write-Output "icons/ ready"
