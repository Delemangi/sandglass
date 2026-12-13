# Reads the Copilot CLI's own logins (`copilot login`) from Windows Credential
# Manager, where the CLI keeps each account's token under
# "<host>:<login>.copilot-cli", and asks GitHub for each account's Copilot
# usage. Prints only { accounts: [{ login, status, usage }] } (or { error });
# the tokens never leave this process.
# Usage: copilot-usage.ps1 <host>|<login> [<host>|<login> ...]
$ErrorActionPreference = "Stop"

$source = @'
using System;
using System.Runtime.InteropServices;

public class HerdrCopilotCredential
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

function Write-Result($result) {
    $result | ConvertTo-Json -Compress -Depth 10
}

# The token kept under `target`, or $null. The CLI stores it as UTF-16.
function Read-Token([string]$target) {
    $pointer = [IntPtr]::Zero
    if (-not [HerdrCopilotCredential]::CredRead($target, 1, 0, [ref]$pointer)) {
        return $null
    }
    try {
        $credential = [Runtime.InteropServices.Marshal]::PtrToStructure(
            $pointer,
            [type][HerdrCopilotCredential+CREDENTIAL]
        )
        $bytes = New-Object byte[] $credential.CredentialBlobSize
        [Runtime.InteropServices.Marshal]::Copy(
            $credential.CredentialBlob,
            $bytes,
            0,
            $credential.CredentialBlobSize
        )
        $text = [Text.Encoding]::Unicode.GetString($bytes).Trim([char]0).Trim()
        if ($text) { return $text }
        return $null
    }
    finally {
        [HerdrCopilotCredential]::CredFree($pointer) | Out-Null
    }
}

try {
    Add-Type -TypeDefinition $source

    $curl = Get-Command curl.exe -ErrorAction SilentlyContinue
    if (-not $curl) {
        Write-Result @{ error = "curl is not available" }
        return
    }
    # The token goes to curl on stdin, without a BOM (see cursor-usage.ps1).
    $noBom = New-Object Text.UTF8Encoding $false
    $OutputEncoding = $noBom
    try { [Console]::InputEncoding = $noBom } catch { }

    $accounts = @()
    foreach ($entry in $args) {
        $at = ([string]$entry).LastIndexOf("|")
        if ($at -le 0) { continue }
        $hostName = $entry.Substring(0, $at)
        $login = $entry.Substring($at + 1)
        $token = Read-Token "${hostName}:${login}.copilot-cli"
        if (-not $token) { $token = Read-Token "${hostName}:${login}:github.copilot-cli" }
        if (-not $token) {
            $accounts += [ordered]@{ login = $login; status = 0; usage = $null }
            continue
        }

        $headers = "header = `"Authorization: Bearer $token`"`nheader = `"Accept: application/json`"`nheader = `"X-GitHub-Api-Version: 2025-05-01`"`n"
        $response = $headers | & $curl.Source -sS --max-time 20 --config - `
            -A "herdr-sandglass" -w "`n%{http_code}" `
            "https://api.github.com/copilot_internal/user" 2>$null
        $lines = @($response)
        $status = 0
        $usage = $null
        if ($lines.Count -gt 0) { $status = [int]$lines[-1] }
        if ($status -ge 200 -and $status -lt 300 -and $lines.Count -gt 1) {
            $usage = ($lines[0..($lines.Count - 2)] -join "`n") | ConvertFrom-Json
        }
        $accounts += [ordered]@{ login = $login; status = $status; usage = $usage }
    }
    Write-Result @{ accounts = $accounts }
}
catch {
    Write-Result @{ error = "usage unavailable" }
}
