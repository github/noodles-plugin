import { execFileSync } from "node:child_process";

function getToken() {
    const pat = process.env.GITHUB_PAT?.trim();
    if (pat) return pat;

    try {
        return execFileSync("gh", ["auth", "token", "--hostname", "github.com"], {
            encoding: "utf8",
            stdio: ["ignore", "pipe", "ignore"],
            timeout: 5000,
            windowsHide: true,
        }).trim();
    } catch {
        return "";
    }
}

const token = getToken();
if (token) {
    process.stdout.write(JSON.stringify({ Authorization: `Bearer ${token}` }) + "\n");
} else {
    console.error("Noodles MCP: Set GITHUB_PAT or sign in with gh auth login --hostname github.com.");
    process.exitCode = 1;
}
