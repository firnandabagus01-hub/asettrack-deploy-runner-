[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [ValidateSet("website", "android-group")]
    [string]$Target,
    [Parameter(Mandatory = $true)]
    [ValidatePattern("^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")]
    [string]$RevisionId,
    [string]$SourcePath,
    [string]$OutputDirectory = "$env:USERPROFILE\Desktop\PALAPA_SOURCE_BUNDLES",
    [string]$ProjectSlug = "asettrack"
)

$ErrorActionPreference = "Stop"
$MaximumArchiveBytes = 50MB
$ExcludedDirectories = @(".git", "node_modules", ".gradle", "build", "dist", "coverage")
$ExcludedFiles = @("local.properties", ".env", ".env.local", ".env.production", ".env.development",
                   "service-account.json", "firebase-adminsdk.json")
$ExcludedExtensions = @(".jks", ".keystore", ".p12", ".pfx", ".pem", ".key")

if (-not $SourcePath) {
    if ($Target -eq "website") {
        $SourcePath = "C:\ASETTRACK_BARU\WEBSITE\02_WORKING"
    } else {
        $SourcePath = "C:\ASETTRACK_BARU\ANDROID\04_PRODUCTION_WORK"
    }
}

$root = (Resolve-Path -LiteralPath $SourcePath).Path
if (-not (Test-Path -LiteralPath $root -PathType Container)) {
    throw "Source directory does not exist."
}

New-Item -ItemType Directory -Force -Path $OutputDirectory | Out-Null
$outputRoot = (Resolve-Path -LiteralPath $OutputDirectory).Path
$stamp = Get-Date -Format "yyyyMMdd_HHmmss"
$baseName = "asettrack_" + $Target + "_" + $RevisionId + "_" + $stamp
$zipPath = Join-Path $outputRoot ($baseName + ".zip")
$manifestPath = Join-Path $outputRoot ($baseName + ".manifest.json")

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

$archive = [System.IO.Compression.ZipFile]::Open(
    $zipPath,
    [System.IO.Compression.ZipArchiveMode]::Create
)

try {
    $allItems = Get-ChildItem -LiteralPath $root -Recurse -Force
    $reparse = $allItems | Where-Object { $_.Attributes -band [IO.FileAttributes]::ReparsePoint }
    if ($reparse) { throw "Source tree contains a reparse point or symbolic link." }
    $files = $allItems | Where-Object { -not $_.PSIsContainer }
    $included = 0

    foreach ($file in $files) {
        $relative = $file.FullName.Substring($root.Length).TrimStart('\', '/')
        $parts = $relative -split '[\\/]'
        if ($parts | Where-Object { $ExcludedDirectories -contains $_ }) { continue }
        if ($ExcludedFiles -contains $file.Name) { continue }
        if ($file.Name -like ".env*" -and $file.Name -ne ".env.example") { continue }
        if ($ExcludedExtensions -contains $file.Extension.ToLowerInvariant()) { continue }
        if ($file.Attributes -band [IO.FileAttributes]::ReparsePoint) {
            throw "Reparse point or symbolic link encountered: $relative"
        }

        $entryName = ($parts -join '/')
        $entry = $archive.CreateEntry(
            $entryName,
            [System.IO.Compression.CompressionLevel]::Optimal
        )
        $input = [System.IO.File]::OpenRead($file.FullName)
        try {
            $output = $entry.Open()
            try { $input.CopyTo($output) }
            finally { $output.Dispose() }
        }
        finally { $input.Dispose() }
        $included++
    }

    if ($included -lt 1) {
        throw "No source files remained after security exclusions."
    }
}
catch {
    $archive.Dispose()
    Remove-Item -LiteralPath $zipPath -Force -ErrorAction SilentlyContinue
    throw
}
finally {
    if ($archive) { $archive.Dispose() }
}

$archiveInfo = Get-Item -LiteralPath $zipPath
if ($archiveInfo.Length -gt $MaximumArchiveBytes) {
    Remove-Item -LiteralPath $zipPath -Force
    throw "Archive exceeds the 50 MiB intake limit."
}

$sourceHash = (Get-FileHash -LiteralPath $zipPath -Algorithm SHA256).Hash.ToLowerInvariant()
$manifest = [ordered]@{
    manifest_version = 1
    project_slug = $ProjectSlug
    revision_id = $RevisionId
    target = $Target
    archive_size = [int64]$archiveInfo.Length
    source_sha256 = $sourceHash
}
$manifestJson = $manifest | ConvertTo-Json -Compress
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($manifestPath, $manifestJson, $utf8NoBom)
$manifestHash = (Get-FileHash -LiteralPath $manifestPath -Algorithm SHA256).Hash.ToLowerInvariant()

[pscustomobject]@{
    Target = $Target
    RevisionId = $RevisionId
    Archive = $zipPath
    ArchiveBytes = $archiveInfo.Length
    SourceSha256 = $sourceHash
    Manifest = $manifestPath
    ManifestSha256 = $manifestHash
    IncludedFiles = $included
} | Format-List
