# Chess Arena Local Server (Windows PowerShell built-in HttpListener)
$ErrorActionPreference = "Stop"

[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$RootDir = [System.IO.Path]::GetFullPath($PSScriptRoot)
$EnginesDir = [System.IO.Path]::Combine($RootDir, "engines")
$ManifestPath = [System.IO.Path]::Combine($RootDir, "engines-manifest.json")

if (-not (Test-Path -LiteralPath $EnginesDir)) {
    New-Item -ItemType Directory -Path $EnginesDir -Force | Out-Null
}

$Manifest = Get-Content -LiteralPath $ManifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
$AllowedHosts = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::OrdinalIgnoreCase)
foreach ($h in $Manifest.allowedHosts) {
    [void]$AllowedHosts.Add($h)
}

$CatalogMap = @{}
foreach ($eng in $Manifest.engines) {
    $CatalogMap[$eng.id] = $eng
}

$SafeNameRegex = '^[A-Za-z0-9._-]+$'
$CustomDirRegex = '^custom-[A-Za-z0-9._-]+$'
$AllowedExts = @(".js", ".wasm", ".nnue")
$BlockedRootFiles = @("server.py", "server.js", "server.ps1", "start.bat", "start.command")

$MimeMap = @{
    ".html" = "text/html; charset=utf-8"
    ".htm"  = "text/html; charset=utf-8"
    ".js"   = "text/javascript; charset=utf-8"
    ".mjs"  = "text/javascript; charset=utf-8"
    ".css"  = "text/css; charset=utf-8"
    ".json" = "application/json; charset=utf-8"
    ".wasm" = "application/wasm"
    ".svg"  = "image/svg+xml"
    ".png"  = "image/png"
    ".webp"  = "image/webp"
    ".woff2"  = "font/woff2"
    ".jpg"  = "image/jpeg"
    ".jpeg" = "image/jpeg"
    ".ico"  = "image/x-icon"
    ".txt"  = "text/plain; charset=utf-8"
    ".md"   = "text/markdown; charset=utf-8"
    ".nnue" = "application/octet-stream"
}

function Test-WithinDir([string]$Target, [string]$Base) {
    $FullTarget = [System.IO.Path]::GetFullPath($Target)
    $FullBase = [System.IO.Path]::GetFullPath($Base).TrimEnd('\') + '\'
    return $FullTarget.Equals($FullBase.TrimEnd('\'), [System.StringComparison]::OrdinalIgnoreCase) -or
           $FullTarget.StartsWith($FullBase, [System.StringComparison]::OrdinalIgnoreCase)
}

function Add-IsolationHeaders([System.Net.HttpListenerResponse]$Res) {
    $Res.Headers["Cross-Origin-Opener-Policy"] = "same-origin"
    $Res.Headers["Cross-Origin-Embedder-Policy"] = "require-corp"
    $Res.Headers["Cross-Origin-Resource-Policy"] = "same-origin"
}

function Send-Json([System.Net.HttpListenerResponse]$Res, [int]$Status, $Obj) {
    $Json = $Obj | ConvertTo-Json -Depth 10 -Compress
    $Bytes = [System.Text.Encoding]::UTF8.GetBytes($Json)
    Add-IsolationHeaders $Res
    $Res.StatusCode = $Status
    $Res.ContentType = "application/json; charset=utf-8"
    $Res.Headers["Cache-Control"] = "no-store"
    $Res.ContentLength64 = $Bytes.Length
    $Res.OutputStream.Write($Bytes, 0, $Bytes.Length)
    $Res.OutputStream.Close()
}

function Test-HeaderValid([string]$Kind, [byte[]]$Bytes, [int]$Length) {
    if ($Length -le 0) { return "File is empty." }
    $CheckLen = [Math]::Min(512, $Length)
    $Text = [System.Text.Encoding]::UTF8.GetString($Bytes, 0, $CheckLen).TrimStart().ToLowerInvariant()
    if ($Text.StartsWith("<!doctype") -or $Text.StartsWith("<html") -or $Text.StartsWith("<head") -or $Text.StartsWith("<body")) {
        return "File appears to be an HTML error page instead of an engine binary."
    }
    if ($Kind -eq "wasm") {
        if ($Length -lt 4 -or $Bytes[0] -ne 0 -or $Bytes[1] -ne 0x61 -or $Bytes[2] -ne 0x73 -or $Bytes[3] -ne 0x6D) {
            return "Invalid WebAssembly file (missing \0asm magic header)."
        }
    }
    return $null
}

function Get-NnueFiles([string]$DirPath, [string]$DirName) {
    $List = @()
    if (Test-Path -LiteralPath $DirPath -PathType Container) {
        Get-ChildItem -LiteralPath $DirPath -File | Sort-Object Name | ForEach-Object {
            if ($_.Extension.ToLowerInvariant() -eq ".nnue" -and $_.Name -match $SafeNameRegex) {
                $List += @{
                    name = $_.Name
                    size = $_.Length
                    url  = "/engines/$DirName/$($_.Name)"
                }
            }
        }
    }
    return $List
}

function Get-EnginesPayload {
    $Out = @()
    foreach ($Item in $Manifest.engines) {
        $EngDir = [System.IO.Path]::Combine($EnginesDir, $Item.directory)
        $AllPresent = $true
        $TotalSize = [int64]0
        $FilesInfo = @()
        foreach ($FSpec in $Item.files) {
            $FPath = [System.IO.Path]::Combine($EngDir, $FSpec.name)
            $Exists = $false
            $FSize = [int64]0
            if ((Test-WithinDir $FPath $EnginesDir) -and (Test-Path -LiteralPath $FPath -PathType Leaf)) {
                $Info = Get-Item -LiteralPath $FPath
                if ($Info.Length -gt 0) {
                    $Exists = $true
                    $FSize = $Info.Length
                    $TotalSize += $FSize
                }
            }
            if (-not $Exists) { $AllPresent = $false }
            $FilesInfo += @{
                name        = $FSpec.name
                kind        = $FSpec.kind
                approxBytes = $FSpec.approxBytes
                installed   = $Exists
                size        = $FSize
                url         = "/engines/$($Item.directory)/$($FSpec.name)"
            }
        }
        $NnueFiles = @()
        if ($Item.supportsExternalNnue) { $NnueFiles = Get-NnueFiles $EngDir $Item.directory }
        $Out += @{
            id                   = $Item.id
            name                 = $Item.name
            family               = $Item.family
            version              = $Item.version
            adapterType          = $Item.adapterType
            directory            = $Item.directory
            entryFile            = $Item.entryFile
            entryUrl             = "/engines/$($Item.directory)/$($Item.entryFile)"
            baseUrl              = "/engines/$($Item.directory)/"
            multiThreaded        = [bool]$Item.multiThreaded
            requiresCOI          = [bool]$Item.requiresCOI
            approxBytes          = $Item.approxBytes
            recommendedFor       = $Item.recommendedFor
            memoryWarning        = [bool]$Item.memoryWarning
            supportsVariants     = [bool]$Item.supportsVariants
            supportsExternalNnue = [bool]$Item.supportsExternalNnue
            installed            = $AllPresent
            totalSize            = $TotalSize
            files                = $FilesInfo
            nnueFiles            = $NnueFiles
            custom               = $false
        }
    }

    Get-ChildItem -LiteralPath $EnginesDir -Directory | Sort-Object Name | ForEach-Object {
        if ($_.Name -match $CustomDirRegex) {
            $DirName = $_.Name
            $EngDir = $_.FullName
            $Meta = @{}
            $MetaPath = [System.IO.Path]::Combine($EngDir, "meta.json")
            if (Test-Path -LiteralPath $MetaPath -PathType Leaf) {
                try { $Meta = Get-Content -LiteralPath $MetaPath -Raw -Encoding UTF8 | ConvertFrom-Json } catch { $Meta = @{} }
            }
            $Files = Get-ChildItem -LiteralPath $EngDir -File | Where-Object {
                $_.Name -match $SafeNameRegex -and $AllowedExts -contains $_.Extension.ToLowerInvariant()
            } | Sort-Object Name
            $JsFiles = @($Files | Where-Object { $_.Extension.ToLowerInvariant() -eq ".js" -and -not $_.Name.EndsWith(".worker.js") })
            $WasmFiles = @($Files | Where-Object { $_.Extension.ToLowerInvariant() -eq ".wasm" })
            if ($JsFiles.Count -gt 0) {
                $EntryFile = $JsFiles[0].Name
                if ($Meta.entryFile -and (Test-Path -LiteralPath ([System.IO.Path]::Combine($EngDir, $Meta.entryFile)) -PathType Leaf)) {
                    $EntryFile = $Meta.entryFile
                }
                $TotalSize = ($Files | Measure-Object -Property Length -Sum).Sum
                $AdapterType = if ($Meta.adapterType -eq "fairy") { "fairy" } else { "stockfish" }
                $IsMT = [bool]$Meta.multiThreaded
                $DispName = if ($Meta.name) { [string]$Meta.name } else { "Custom Engine ($($DirName.Substring(7)))" }
                $Out += @{
                    id                   = $DirName
                    name                 = $DispName
                    family               = if ($AdapterType -eq "fairy") { "fairy-stockfish" } else { "stockfish" }
                    version              = "local"
                    adapterType          = $AdapterType
                    directory            = $DirName
                    entryFile            = $EntryFile
                    entryUrl             = "/engines/$DirName/$EntryFile"
                    baseUrl              = "/engines/$DirName/"
                    multiThreaded        = $IsMT
                    requiresCOI          = $IsMT
                    approxBytes          = [int64]$TotalSize
                    recommendedFor       = "Locally imported engine files."
                    memoryWarning        = ($TotalSize -gt 40MB)
                    supportsVariants     = ($AdapterType -eq "fairy")
                    supportsExternalNnue = ($AdapterType -eq "fairy")
                    installed            = ($WasmFiles.Count -gt 0 -or $EntryFile.EndsWith("-asm.js"))
                    totalSize            = [int64]$TotalSize
                    files                = @($Files | ForEach-Object { @{ name = $_.Name; kind = $_.Extension.TrimStart('.').ToLowerInvariant(); approxBytes = $_.Length; installed = $true; size = $_.Length; url = "/engines/$DirName/$($_.Name)" } })
                    nnueFiles            = Get-NnueFiles $EngDir $DirName
                    custom               = $true
                }
            }
        }
    }

    return @{
        server     = "powershell"
        enginesDir = $EnginesDir
        engines    = $Out
    }
}

function Write-NdjsonEvent([System.IO.Stream]$Stream, $Obj) {
    $Line = ($Obj | ConvertTo-Json -Depth 6 -Compress) + "`n"
    $Bytes = [System.Text.Encoding]::UTF8.GetBytes($Line)
    $Stream.Write($Bytes, 0, $Bytes.Length)
    $Stream.Flush()
}

function Open-SafeHttpsResponse([string]$Url) {
    $Current = $Url
    for ($Hop = 0; $Hop -lt 10; $Hop++) {
        $Uri = [System.Uri]$Current
        if ($Uri.Scheme.ToLowerInvariant() -ne "https") {
            throw "Disallowed URL scheme: $($Uri.Scheme)"
        }
        if (-not $AllowedHosts.Contains($Uri.Host)) {
            throw "Disallowed download host: $($Uri.Host)"
        }
        $WebReq = [System.Net.HttpWebRequest]::Create($Uri)
        $WebReq.Method = "GET"
        $WebReq.AllowAutoRedirect = $false
        $WebReq.UserAgent = "ChessArenaLocalServer/1.0"
        $WebReq.Timeout = 30000
        $WebReq.ReadWriteTimeout = 30000
        $WebRes = [System.Net.HttpWebResponse]$WebReq.GetResponse()
        $Code = [int]$WebRes.StatusCode
        if ($Code -in @(301, 302, 303, 307, 308)) {
            $Loc = $WebRes.Headers["Location"]
            $WebRes.Close()
            if (-not $Loc) { throw "Redirect missing Location header." }
            $Current = (New-Object System.Uri($Uri, $Loc)).AbsoluteUri
            continue
        }
        if ($Code -lt 200 -or $Code -ge 300) {
            $WebRes.Close()
            throw "HTTP $Code"
        }
        return $WebRes
    }
    throw "Too many redirects."
}

function Handle-InstallEngine([System.Net.HttpListenerRequest]$Req, [System.Net.HttpListenerResponse]$Res) {
    $Reader = New-Object System.IO.StreamReader($Req.InputStream, [System.Text.Encoding]::UTF8)
    $BodyText = $Reader.ReadToEnd()
    $Reader.Close()
    try {
        $Body = $BodyText | ConvertFrom-Json
        $EngineId = [string]$Body.engineId
    } catch {
        Send-Json $Res 400 @{ error = "Invalid JSON request." }
        return
    }

    if (-not $CatalogMap.ContainsKey($EngineId)) {
        Send-Json $Res 400 @{ error = "Unknown or disallowed engineId." }
        return
    }

    $Spec = $CatalogMap[$EngineId]
    $EngDir = [System.IO.Path]::Combine($EnginesDir, $Spec.directory)
    if (-not (Test-WithinDir $EngDir $EnginesDir)) {
        Send-Json $Res 403 @{ error = "Invalid engine directory." }
        return
    }

    Add-IsolationHeaders $Res
    $Res.StatusCode = 200
    $Res.ContentType = "application/x-ndjson; charset=utf-8"
    $Res.SendChunked = $true
    $Res.Headers["Cache-Control"] = "no-store"
    $OutStream = $Res.OutputStream
    $PartFiles = @()

    try {
        if (-not (Test-Path -LiteralPath $EngDir)) {
            New-Item -ItemType Directory -Path $EngDir -Force | Out-Null
        }
        $TotalAll = [int64]0
        foreach ($F in $Spec.files) { $TotalAll += [Math]::Max(1, [int64]$F.approxBytes) }
        $Completed = [int64]0

        Write-NdjsonEvent $OutStream @{ type = "start"; engineId = $EngineId; totalBytes = $TotalAll; fileCount = $Spec.files.Count }

        for ($i = 0; $i -lt $Spec.files.Count; $i++) {
            $FSpec = $Spec.files[$i]
            if ($FSpec.name -notmatch $SafeNameRegex) { throw "Unsafe filename: $($FSpec.name)" }
            $Dest = [System.IO.Path]::Combine($EngDir, $FSpec.name)
            $Part = [System.IO.Path]::Combine($EngDir, "$($FSpec.name).part")
            if (-not (Test-WithinDir $Dest $EnginesDir) -or -not (Test-WithinDir $Part $EnginesDir)) {
                throw "Resolved path escaped engines directory."
            }
            $PartFiles += $Part
            $Ok = $false
            $LastErr = $null

            foreach ($Url in $FSpec.urls) {
                if (Test-Path -LiteralPath $Part) { Remove-Item -LiteralPath $Part -Force }
                try {
                    Write-NdjsonEvent $OutStream @{
                        type = "file_start"; engineId = $EngineId; fileName = $FSpec.name; fileIndex = ($i + 1); fileCount = $Spec.files.Count; url = $Url
                    }
                    $WebRes = Open-SafeHttpsResponse $Url
                    $Expected = if ($WebRes.ContentLength -gt 0) { $WebRes.ContentLength } else { [int64]$FSpec.approxBytes }
                    $InStream = $WebRes.GetResponseStream()
                    $FsOut = [System.IO.File]::Create($Part)
                    $Buf = New-Object byte[] 65536
                    $HeadBuf = New-Object byte[] 512
                    $HeadLen = 0
                    $Loaded = [int64]0
                    $Validated = $false
                    $Sw = [System.Diagnostics.Stopwatch]::StartNew()
                    $LastMs = [int64]-500

                    try {
                        while (($Read = $InStream.Read($Buf, 0, $Buf.Length)) -gt 0) {
                            if (-not $Validated) {
                                $CopyLen = [Math]::Min($Read, 512 - $HeadLen)
                                if ($CopyLen -gt 0) {
                                    [Array]::Copy($Buf, 0, $HeadBuf, $HeadLen, $CopyLen)
                                    $HeadLen += $CopyLen
                                }
                                if ($HeadLen -ge 16) {
                                    $Err = Test-HeaderValid $FSpec.kind $HeadBuf $HeadLen
                                    if ($Err) { throw $Err }
                                    $Validated = $true
                                }
                            }
                            $FsOut.Write($Buf, 0, $Read)
                            $Loaded += $Read
                            if (($Sw.ElapsedMilliseconds - $LastMs) -ge 150) {
                                $LastMs = $Sw.ElapsedMilliseconds
                                $Overall = $Completed + $Loaded
                                $Denom = [Math]::Max($TotalAll, [Math]::Max($Overall, 1))
                                $Pct = [Math]::Min(99.5, [Math]::Round(($Overall / $Denom) * 100.0, 1))
                                Write-NdjsonEvent $OutStream @{
                                    type = "progress"; engineId = $EngineId; fileName = $FSpec.name
                                    fileLoaded = $Loaded; fileTotal = $Expected; loadedBytes = $Overall; totalBytes = $Denom; percent = $Pct
                                }
                            }
                        }
                    } finally {
                        $FsOut.Close()
                        $InStream.Close()
                        $WebRes.Close()
                    }

                    $ErrFinal = Test-HeaderValid $FSpec.kind $HeadBuf $HeadLen
                    if ($Loaded -le 0 -or $ErrFinal) { throw ($(if ($ErrFinal) { $ErrFinal } else { "Empty file." })) }

                    Move-Item -LiteralPath $Part -Destination $Dest -Force
                    $Completed += $Loaded
                    $Ok = $true
                    break
                } catch {
                    $LastErr = $_.Exception.Message
                    if (Test-Path -LiteralPath $Part) { Remove-Item -LiteralPath $Part -Force -ErrorAction SilentlyContinue }
                    try {
                        Write-NdjsonEvent $OutStream @{ type = "warn"; engineId = $EngineId; message = "Source failed for $($FSpec.name): $LastErr. Trying fallback..." }
                    } catch {
                        return
                    }
                }
            }
            if (-not $Ok) { throw "All sources failed for $($FSpec.name): $LastErr" }
        }
        Write-NdjsonEvent $OutStream @{ type = "done"; engineId = $EngineId; loadedBytes = $Completed; totalBytes = $Completed; percent = 100 }
    } catch {
        try { Write-NdjsonEvent $OutStream @{ type = "error"; engineId = $EngineId; message = $_.Exception.Message } } catch {}
    } finally {
        foreach ($P in $PartFiles) {
            if (Test-Path -LiteralPath $P) { Remove-Item -LiteralPath $P -Force -ErrorAction SilentlyContinue }
        }
        try { $OutStream.Close() } catch {}
    }
}

function Handle-DeleteEngine([System.Net.HttpListenerRequest]$Req, [System.Net.HttpListenerResponse]$Res) {
    $Reader = New-Object System.IO.StreamReader($Req.InputStream, [System.Text.Encoding]::UTF8)
    $BodyText = $Reader.ReadToEnd()
    $Reader.Close()
    try {
        $Body = $BodyText | ConvertFrom-Json
        $EngineId = [string]$Body.engineId
        $NnueName = if ($Body.nnueFileName) { [string]$Body.nnueFileName } else { "" }
    } catch {
        Send-Json $Res 400 @{ error = "Invalid JSON request." }
        return
    }

    if ($CatalogMap.ContainsKey($EngineId)) {
        $DirName = $CatalogMap[$EngineId].directory
    } elseif ($EngineId -match $CustomDirRegex) {
        $DirName = $EngineId
    } else {
        Send-Json $Res 400 @{ error = "Invalid or disallowed engineId." }
        return
    }

    $EngDir = [System.IO.Path]::Combine($EnginesDir, $DirName)
    if (-not (Test-WithinDir $EngDir $EnginesDir) -or ([System.IO.Path]::GetFullPath($EngDir) -eq [System.IO.Path]::GetFullPath($EnginesDir))) {
        Send-Json $Res 403 @{ error = "Unsafe delete target." }
        return
    }

    if ($NnueName) {
        if ($NnueName -notmatch $SafeNameRegex -or -not $NnueName.ToLowerInvariant().EndsWith(".nnue")) {
            Send-Json $Res 400 @{ error = "Invalid NNUE filename." }
            return
        }
        $NnuePath = [System.IO.Path]::Combine($EngDir, $NnueName)
        if (-not (Test-WithinDir $NnuePath $EnginesDir)) {
            Send-Json $Res 403 @{ error = "Unsafe delete path." }
            return
        }
        if (Test-Path -LiteralPath $NnuePath -PathType Leaf) { Remove-Item -LiteralPath $NnuePath -Force }
        Send-Json $Res 200 @{ ok = $true; deleted = $NnueName }
        return
    }

    if (Test-Path -LiteralPath $EngDir) { Remove-Item -LiteralPath $EngDir -Recurse -Force }
    Send-Json $Res 200 @{ ok = $true; deleted = $EngineId }
}

function Parse-QueryString([string]$Query) {
    $Map = @{}
    $Q = $Query.TrimStart('?')
    if (-not $Q) { return $Map }
    foreach ($Pair in $Q.Split('&')) {
        if (-not $Pair) { continue }
        $Kv = $Pair.Split('=', 2)
        $K = [System.Uri]::UnescapeDataString($Kv[0].Replace('+', ' '))
        $V = if ($Kv.Count -gt 1) { [System.Uri]::UnescapeDataString($Kv[1].Replace('+', ' ')) } else { "" }
        $Map[$K] = $V
    }
    return $Map
}

function Handle-UploadEngine([System.Net.HttpListenerRequest]$Req, [System.Net.HttpListenerResponse]$Res) {
    $Params = Parse-QueryString $Req.Url.Query
    $TargetId = if ($Params["engineId"]) { $Params["engineId"] } else { "" }
    $FileName = if ($Params["fileName"]) { $Params["fileName"] } else { "" }
    $DisplayName = if ($Params["displayName"]) { $Params["displayName"] } else { "" }
    $AdapterType = if ($Params["adapterType"] -eq "fairy") { "fairy" } else { "stockfish" }
    $IsMT = ($Params["multiThreaded"] -eq "true")
    $IsEntry = ($Params["isEntry"] -eq "true")

    if ($FileName -notmatch $SafeNameRegex) { Send-Json $Res 400 @{ error = "Invalid filename." }; return }
    $Ext = [System.IO.Path]::GetExtension($FileName).ToLowerInvariant()
    if ($AllowedExts -notcontains $Ext) { Send-Json $Res 400 @{ error = "Unsupported extension: $Ext" }; return }

    $IsCustom = $false
    if ($CatalogMap.ContainsKey($TargetId)) {
        $DirName = $CatalogMap[$TargetId].directory
    } elseif ($TargetId -match $CustomDirRegex) {
        $DirName = $TargetId
        $IsCustom = $true
    } else {
        Send-Json $Res 400 @{ error = "Invalid upload engineId." }
        return
    }

    $EngDir = [System.IO.Path]::Combine($EnginesDir, $DirName)
    $Dest = [System.IO.Path]::Combine($EngDir, $FileName)
    $Part = [System.IO.Path]::Combine($EngDir, "$FileName.part")
    if (-not (Test-WithinDir $Dest $EnginesDir) -or -not (Test-WithinDir $Part $EnginesDir)) {
        Send-Json $Res 403 @{ error = "Path traversal blocked." }
        return
    }

    try {
        if (-not (Test-Path -LiteralPath $EngDir)) { New-Item -ItemType Directory -Path $EngDir -Force | Out-Null }
        $FsOut = [System.IO.File]::Create($Part)
        $Buf = New-Object byte[] 65536
        $HeadBuf = New-Object byte[] 512
        $HeadLen = 0
        $Total = [int64]0
        try {
            while (($Read = $Req.InputStream.Read($Buf, 0, $Buf.Length)) -gt 0) {
                if ($HeadLen -lt 512) {
                    $Copy = [Math]::Min($Read, 512 - $HeadLen)
                    [Array]::Copy($Buf, 0, $HeadBuf, $HeadLen, $Copy)
                    $HeadLen += $Copy
                }
                $FsOut.Write($Buf, 0, $Read)
                $Total += $Read
                if ($Total -gt 250MB) { throw "Upload exceeded 250 MB limit." }
            }
        } finally {
            $FsOut.Close()
        }

        $Kind = $Ext.TrimStart('.')
        $Err = Test-HeaderValid $Kind $HeadBuf $HeadLen
        if ($Total -le 0 -or $Err) { throw ($(if ($Err) { $Err } else { "Empty file." })) }

        Move-Item -LiteralPath $Part -Destination $Dest -Force
        if ($IsCustom) {
            $MetaPath = [System.IO.Path]::Combine($EngDir, "meta.json")
            $Meta = @{}
            if (Test-Path -LiteralPath $MetaPath -PathType Leaf) {
                try {
                    $Parsed = Get-Content -LiteralPath $MetaPath -Raw -Encoding UTF8 | ConvertFrom-Json
                    $Parsed.PSObject.Properties | ForEach-Object { $Meta[$_.Name] = $_.Value }
                } catch {}
            }
            if ($DisplayName) { $Meta["name"] = $DisplayName }
            $Meta["adapterType"] = $AdapterType
            $Meta["multiThreaded"] = $IsMT
            if ($IsEntry -and $Ext -eq ".js") { $Meta["entryFile"] = $FileName }
            $MetaJson = $Meta | ConvertTo-Json -Depth 4
            [System.IO.File]::WriteAllText($MetaPath, $MetaJson, [System.Text.Encoding]::UTF8)
        }

        Send-Json $Res 200 @{ ok = $true; engineId = $DirName; fileName = $FileName; url = "/engines/$DirName/$FileName"; size = $Total }
    } catch {
        if (Test-Path -LiteralPath $Part) { Remove-Item -LiteralPath $Part -Force -ErrorAction SilentlyContinue }
        Send-Json $Res 400 @{ error = $_.Exception.Message }
    }
}

function Serve-Static([System.Net.HttpListenerRequest]$Req, [System.Net.HttpListenerResponse]$Res, [string]$RawPath) {
    $Decoded = [System.Uri]::UnescapeDataString($RawPath)
    if ($Decoded.Contains([char]0) -or $Decoded.Contains("\") -or $Decoded.Contains("..")) {
        Send-Json $Res 403 @{ error = "Forbidden path." }
        return
    }
    $Rel = $Decoded.TrimStart('/')
    if (-not $Rel -or $Rel.EndsWith('/')) { $Rel = "index.html" }
    $RelWin = $Rel.Replace('/', '\')
    $Target = [System.IO.Path]::Combine($RootDir, $RelWin)
    if (-not (Test-WithinDir $Target $RootDir)) {
        Send-Json $Res 403 @{ error = "Path traversal blocked." }
        return
    }
    if (Test-Path -LiteralPath $Target -PathType Container) {
        $Target = [System.IO.Path]::Combine($Target, "index.html")
        if (-not (Test-WithinDir $Target $RootDir)) { Send-Json $Res 403 @{ error = "Forbidden directory." }; return }
    }
    $BaseName = [System.IO.Path]::GetFileName($Target)
    if ($BlockedRootFiles -contains $BaseName -or $BaseName.StartsWith(".")) {
        Send-Json $Res 403 @{ error = "Access denied." }
        return
    }
    if (-not (Test-Path -LiteralPath $Target -PathType Leaf)) {
        Send-Json $Res 404 @{ error = "File not found: $Rel" }
        return
    }

    $Ext = [System.IO.Path]::GetExtension($Target).ToLowerInvariant()
    $Mime = if ($MimeMap.ContainsKey($Ext)) { $MimeMap[$Ext] } else { "application/octet-stream" }
    $FileInfo = Get-Item -LiteralPath $Target
    Add-IsolationHeaders $Res
    $Res.StatusCode = 200
    $Res.ContentType = $Mime
    $Res.ContentLength64 = $FileInfo.Length
    $Res.Headers["Cache-Control"] = if ($Ext -eq ".wasm" -or $Ext -eq ".nnue") { "public, max-age=86400" } else { "no-cache" }

    if ($Req.HttpMethod -eq "HEAD") {
        $Res.OutputStream.Close()
        return
    }
    $Fs = [System.IO.File]::OpenRead($Target)
    try {
        $Fs.CopyTo($Res.OutputStream)
    } finally {
        $Fs.Close()
        $Res.OutputStream.Close()
    }
}

$Listener = $null
$Port = 8080
for ($p = 8080; $p -lt 8110; $p++) {
    $Candidate = New-Object System.Net.HttpListener
    $Candidate.Prefixes.Add("http://localhost:$p/")
    try {
        $Candidate.Start()
        $Listener = $Candidate
        $Port = $p
        break
    } catch {
        $Candidate.Close()
    }
}

if (-not $Listener) {
    Write-Host "ERROR: Could not bind to any port from 8080 to 8109."
    exit 1
}

$Url = "http://localhost:$Port/"
Write-Host "============================================================"
Write-Host "Chess Arena (PowerShell Server) is running at: $Url"
Write-Host "Headers enabled: COOP=same-origin, COEP=require-corp, CORP=same-origin"
Write-Host "Keep this window open while playing. Press Ctrl+C to stop."
Write-Host "============================================================"

Start-Process $Url

try {
    while ($Listener.IsListening) {
        $Ctx = $Listener.GetContext()
        $Req = $Ctx.Request
        $Res = $Ctx.Response
        try {
            $Path = $Req.Url.AbsolutePath
            if ($Req.HttpMethod -eq "GET" -and $Path -eq "/api/engines") {
                Send-Json $Res 200 (Get-EnginesPayload)
            } elseif ($Req.HttpMethod -eq "POST" -and $Path -eq "/api/install-engine") {
                Handle-InstallEngine $Req $Res
            } elseif ($Req.HttpMethod -eq "POST" -and $Path -eq "/api/delete-engine") {
                Handle-DeleteEngine $Req $Res
            } elseif ($Req.HttpMethod -eq "POST" -and $Path -eq "/api/upload-engine") {
                Handle-UploadEngine $Req $Res
            } elseif ($Req.HttpMethod -eq "GET" -or $Req.HttpMethod -eq "HEAD") {
                Serve-Static $Req $Res $Path
            } else {
                Send-Json $Res 405 @{ error = "Method not allowed." }
            }
        } catch {
            try { Send-Json $Res 500 @{ error = $_.Exception.Message } } catch {}
        }
    }
} finally {
    $Listener.Stop()
    $Listener.Close()
}
