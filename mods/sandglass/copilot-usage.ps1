# Reads the Copilot CLI's own logins (`copilot login`) from Windows Credential
# Manager, where the CLI keeps each account's token under
# "<host>:<login>.copilot-cli", and asks GitHub for each account's Copilot
# usage. Prints only { accounts: [{ login, savedAt, status, usage }] } (or
# { error }), savedAt being when the CLI saved the token; the tokens never
# leave this process. An account given with the savedAt of a token GitHub
# refused is not asked again until the CLI saves another one: its reply is
# status 401 with skipped.
# Usage: copilot-usage.ps1 <host>|<login>[|<savedAt>] ...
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

# { Token, SavedAt } kept under `target`, or $null. The CLI stores the token as
# UTF-16.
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
        if ($text) {
            $written = $credential.LastWritten
            $savedAt = "{0:x8}{1:x8}" -f $written.dwHighDateTime, $written.dwLowDateTime
            return @{ Token = $text; SavedAt = $savedAt }
        }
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
    $offline = $false
    foreach ($entry in $args) {
        $hostName, $login, $refusedAt = ([string]$entry) -split "\|"
        if (-not $hostName -or -not $login) { continue }
        $saved = Read-Token "${hostName}:${login}.copilot-cli"
        if (-not $saved) { $saved = Read-Token "${hostName}:${login}:github.copilot-cli" }
        if (-not $saved) {
            $accounts += [ordered]@{ login = $login; status = 0; usage = $null }
            continue
        }
        $savedAt = $saved.SavedAt
        if ($refusedAt -and $refusedAt -eq $savedAt) {
            $accounts += [ordered]@{ login = $login; savedAt = $savedAt; skipped = $true; status = 401; usage = $null }
            continue
        }

        # GitHub wasn't reached for the one before: waiting again would only run
        # out the time the panel gives this helper.
        if ($offline) {
            $accounts += [ordered]@{ login = $login; savedAt = $savedAt; status = 0; usage = $null }
            continue
        }

        $token = $saved.Token
        $headers = "header = `"Authorization: Bearer $token`"`nheader = `"Accept: application/json`"`nheader = `"X-GitHub-Api-Version: 2025-05-01`"`n"
        # Without -S: Windows PowerShell stops at anything curl writes to stderr.
        $response = $headers | & $curl.Source -s --max-time 20 --config - `
            -A "herdr-sandglass" -w "`n%{http_code}" `
            "https://api.github.com/copilot_internal/user" 2>$null
        $lines = @($response)
        $status = 0
        $usage = $null
        if ($lines.Count -gt 0) { $status = [int]$lines[-1] }
        if ($status -ge 200 -and $status -lt 300 -and $lines.Count -gt 1) {
            # Not JSON (a proxy's page, say): the other accounts still count.
            try { $usage = ($lines[0..($lines.Count - 2)] -join "`n") | ConvertFrom-Json } catch { }
        }
        $offline = $status -eq 0
        $accounts += [ordered]@{ login = $login; savedAt = $savedAt; status = $status; usage = $usage }
    }
    Write-Result @{ accounts = $accounts }
}
catch {
    Write-Result @{ error = "usage unavailable" }
}
