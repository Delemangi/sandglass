// Reads the Antigravity CLI login from the macOS Keychain or Linux Secret
// Service and asks Code Assist which paid tier it belongs to. Prints only the
// tier label; the access token never leaves this process.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const HOME = os.homedir();
const URL = "https://daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist";

function print(plan, error) {
  console.log(JSON.stringify(error ? { plan: null, error } : { plan }));
}

function readTokenFile() {
  try {
    const file = path.join(HOME, ".gemini", "antigravity-cli", "antigravity-oauth-token");
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function readCredential() {
  if (process.platform === "darwin") {
    try {
      const text = execFileSync(
        "/usr/bin/security",
        ["find-generic-password", "-s", "gemini", "-a", "antigravity", "-w"],
        { encoding: "utf8", timeout: 10000 },
      );
      return JSON.parse(text.trim());
    } catch {
      return readTokenFile();
    }
  }

  if (process.platform === "linux") {
    const lookups = [
      ["lookup", "service", "gemini", "username", "antigravity"],
      ["lookup", "service", "gemini", "account", "antigravity"],
    ];
    for (const lookup of lookups) {
      try {
        const text = execFileSync("secret-tool", lookup, { encoding: "utf8", timeout: 10000 });
        return JSON.parse(text.trim());
      } catch {
        // Try the next attribute spelling, then the plain-file fallback.
      }
    }
    return readTokenFile();
  }

  return null;
}

function readProject() {
  const fromEnv = process.env.AGY_AUTH_PROJECT_ID
    ?? process.env.ANTIGRAVITY_PROJECT_ID
    ?? process.env.GEMINI_DEFAULT_PROJECT;
  if (fromEnv) return fromEnv;
  try {
    return fs
      .readFileSync(path.join(HOME, ".gemini", "antigravity-cli", "cache", "default_project_id.txt"), "utf8")
      .trim() || null;
  } catch {
    return null;
  }
}

async function main() {
  if (process.platform === "win32") {
    print(null, "unsupported platform");
    return;
  }

  const document = readCredential();
  const token = document?.token?.access_token;
  if (!token) {
    print(null, "no Antigravity login");
    return;
  }

  const project = readProject() || "default-cli-project";
  const osType = process.platform === "darwin" ? "darwin" : "linux";
  const arch = process.arch === "arm64" ? "arm64" : "amd64";
  const response = await fetch(URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "User-Agent": `antigravity/cli/1.5.19 (os_type=${osType}; arch=${arch}; auth_method=consumer)`,
    },
    body: JSON.stringify({ cloudaicompanionProject: project }),
    signal: AbortSignal.timeout(15000),
  });

  if (!response.ok) {
    print(null, `Code Assist answered HTTP ${response.status}`);
    return;
  }

  let body;
  try {
    body = await response.json();
  } catch {
    print(null, "invalid reply");
    return;
  }

  const tier = body?.paidTier ?? body?.currentTier;
  if (!tier) {
    print(null, "no tier reported");
    return;
  }

  const id = String(tier.id ?? "");
  const name = String(tier.name ?? "");
  const plans = {
    "free-tier": "Free",
    "standard-tier": "Standard",
    "g1-pro-tier": "Pro",
    "g1-ultra-tier": "Ultra",
  };
  const plan = plans[id] ?? (name ? name.replace(/^Google AI\s+/, "") : null);
  print(plan, plan ? null : "no tier reported");
}

main().catch(() => print(null, "tier unavailable"));
