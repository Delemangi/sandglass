# Reads the Antigravity CLI login from Windows Credential Manager and asks the
# Code Assist backend which paid tier it belongs to. Prints only the tier label;
# the access token never leaves this process.
$ErrorActionPreference = "Stop"

$source = @'
using System;
using System.Runtime.InteropServices;

public class HerdrAntigravityCredential
{
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct CREDENTIAL
    {
        public int Flags;
        public int Type;
        public string TargetName;
        public string Comment;
        public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
        public int CredentialBlobSize;
        public IntPtr CredentialBlob;
        public int Persist;
        public int AttributeCount;
        public IntPtr Attributes;
        public string TargetAlias;
        public string UserName;
    }

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern bool CredRead(string target, int type, int flags, out IntPtr credential);

    [DllImport("advapi32.dll")]
    public static extern void CredFree(IntPtr credential);
}
'@

function Write-Result($plan, $errorText) {
    $result = [ordered]@{ plan = $plan }
    if ($errorText) { $result.error = $errorText }
    $result | ConvertTo-Json -Compress
}

try {
    Add-Type -TypeDefinition $source

    $pointer = [IntPtr]::Zero
    $document = $null
    if ([HerdrAntigravityCredential]::CredRead("gemini:antigravity", 1, 0, [ref]$pointer)) {
        try {
            $credential = [Runtime.InteropServices.Marshal]::PtrToStructure(
                $pointer,
                [type][HerdrAntigravityCredential+CREDENTIAL]
            )
            $bytes = New-Object byte[] $credential.CredentialBlobSize
            [Runtime.InteropServices.Marshal]::Copy(
                $credential.CredentialBlob,
                $bytes,
                0,
                $credential.CredentialBlobSize
            )
            $document = ([Text.Encoding]::UTF8.GetString($bytes)) | ConvertFrom-Json
        }
        finally {
            [HerdrAntigravityCredential]::CredFree($pointer) | Out-Null
        }
    }

    if (-not $document) {
        $fallback = Join-Path $HOME ".gemini/antigravity-cli/antigravity-oauth-token"
        if (Test-Path $fallback) {
            $document = (Get-Content $fallback -Raw) | ConvertFrom-Json
        }
    }

    $token = $document.token.access_token
    if (-not $token) {
        Write-Result $null "no Antigravity login"
        return
    }

    $project = $env:AGY_AUTH_PROJECT_ID
    if (-not $project) { $project = $env:ANTIGRAVITY_PROJECT_ID }
    if (-not $project) { $project = $env:GEMINI_DEFAULT_PROJECT }
    if (-not $project) {
        $projectFile = Join-Path $HOME ".gemini/antigravity-cli/cache/default_project_id.txt"
        if (Test-Path $projectFile) {
            $project = (Get-Content $projectFile -Raw).Trim()
        }
    }
    if (-not $project) { $project = "default-cli-project" }

    $curl = Get-Command curl.exe -ErrorAction SilentlyContinue
    if (-not $curl) { $curl = Get-Command curl -ErrorAction SilentlyContinue }
    if (-not $curl) {
        Write-Result $null "curl is not available"
        return
    }

    $headers = "header = `"Authorization: Bearer $token`"`nheader = `"Content-Type: application/json`"`n"
    $body = @{ cloudaicompanionProject = $project } | ConvertTo-Json -Compress
    $bodyFile = Join-Path $env:TEMP ("herdr-agy-tier-" + [guid]::NewGuid() + ".json")
    try {
        Set-Content -Path $bodyFile -Value $body -Encoding ASCII -NoNewline
        $response = $headers | & $curl.Source -sS --max-time 20 --config - `
            -A "antigravity/cli/1.5.19" --data-binary "@$bodyFile" `
            "https://daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist" 2>$null
    }
    finally {
        Remove-Item $bodyFile -Force -ErrorAction SilentlyContinue
    }
    $response = ($response -join "`n")

    $start = $response.IndexOf("{")
    if ($start -lt 0) {
        Write-Result $null "no reply from Code Assist"
        return
    }

    $json = $response.Substring($start) | ConvertFrom-Json
    $tier = $json.paidTier
    if (-not $tier) { $tier = $json.currentTier }
    if (-not $tier) {
        Write-Result $null "no tier reported"
        return
    }

    $id = [string]$tier.id
    $name = [string]$tier.name
    $plan = switch ($id) {
        "free-tier" { "Free" }
        "standard-tier" { "Standard" }
        "g1-pro-tier" { "Pro" }
        "g1-ultra-tier" { "Ultra" }
        default {
            if ($name) { $name -replace "^Google AI\s+", "" } else { $null }
        }
    }
    Write-Result $plan $null
}
catch {
    Write-Result $null "tier unavailable"
}
