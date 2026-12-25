import type { SyncResult } from "../state/ipc";
import { t } from "./index";

/** One line on what a sync did. */
export function describeSync(result: SyncResult): string {
  const { conflicts, pulled, pushed, deleted_local, deleted_remote } = result;
  if (conflicts.length > 0) {
    return t("Synced. Both versions kept for {count}", { count: conflicts.length });
  }
  const merged = result.merged?.length ?? 0;
  if (merged > 0) return t("Synced. Edits from two devices merged in {count}", { count: merged });
  const received = pulled + deleted_local;
  const sent = pushed + deleted_remote;
  if (received > 0 && sent > 0) return t("Synced (↓{received} ↑{sent})", { received, sent });
  if (received > 0) return t("Received {count} changes", { count: received });
  if (sent > 0) return t("Sent {count} changes", { count: sent });
  return t("Up to date");
}

/** Errors arrive from the Rust side in English; the ones people run into are translated here. */
const ERRORS: Array<[pattern: RegExp, text: string]> = [
  [/^"(?<name>.*)" cannot be a branch name$/, "“{name}” cannot be a branch name"],
  [/^"(?<name>.+)" already exists$/, "“{name}” already exists"],
  [
    /^(?<name>\S+) was not found, or the token has no access to it\.$/,
    "{name} was not found, or the token has no access to it",
  ],
  [
    /^(?<name>\S+) has no branch "(?<branch>.+)"\. Its default branch is "(?<actual>.+)"\.$/,
    "{name} has no branch “{branch}”. Its default branch is “{actual}”",
  ],
  [/^GitHub network error/, "Could not reach GitHub. Check the connection"],
  [/^This folder is not a vault/, "This folder is not a vault, so it does not sync"],
  [/^“(?<name>.+)” already uses this folder\.$/, "“{name}” already uses this folder"],
  [/^This vault no longer exists/, "This vault no longer exists"],
  [/^Invalid or incomplete setup code\./, "Invalid or incomplete setup code. Copy it again."],
  [/^This is an MCP connection key\./, "This is an MCP connection key. Use Copy Setup Code instead."],
  [/^Unsupported setup code version\./, "Unsupported setup code version. Update Nib."],
  [/^Setup code is missing R2 settings or keys\./, "Setup code is missing R2 settings or keys."],
  [/^Setup code is missing the GitHub history repository or token\./, "Setup code is missing the GitHub history repository or token."],
  [/^Setup code is missing the GitHub repository\./, "Setup code is missing the GitHub repository."],

  [/^No history repository is set/, "GitHub repository for the history is required."],
  [/^A GitHub token is needed/, "A GitHub token is needed for the history repository."],
  [/Invalid R2 credentials or insufficient bucket permissions/, "R2 refused the keys. Check them and their access to the bucket"],
  [/^Connection failed: R2 bucket "(?<name>.+)" was not found/, "There is no R2 bucket “{name}”"],
  [/^GitHub repository URL is required/, "Enter the GitHub repository"],
  [/^GitHub Personal Access Token is required/, "A GitHub token is needed to send changes"],
  [/^The repository has too many files/, "The repository has too many files to sync on this device"],
  [/^Failed to read file/, "Could not read the file"],
  [/^Failed to write file/, "Could not save the file"],
  [/^New name cannot be empty|^Folder name cannot be empty/, "Enter a name"],
  [
    /^File "(?<name>.+)" \((?<size>[^)]+)\) exceeds the (?<limit>\d+) MB GitHub sync limit\./,
    "“{name}” ({size}) exceeds the {limit} MB GitHub sync limit. Move images to Cloudflare R2 or add it to .gitignore",
  ],
  [
    /^Large file "(?<name>.+)" \((?<size>[^)]+)\) synced to GitHub/,
    "Large file “{name}” ({size}) synced to GitHub — consider Cloudflare R2 for images",
  ],
  [
    /^Storage provider not configured: Cloudflare R2 bucket is missing$/,
    "Enter the Cloudflare R2 bucket name",
  ],
  [
    /^Storage provider not configured: Cloudflare R2 Account ID or Endpoint is missing$/,
    "Enter the Cloudflare R2 Account ID",
  ],
  [
    /^Storage provider not configured: Cloudflare R2 Access Key ID is missing$/,
    "Enter the Cloudflare R2 Access Key ID",
  ],
  [
    /^Storage provider not configured: Cloudflare R2 Secret Access Key is missing$/,
    "Enter the Cloudflare R2 Secret Access Key",
  ],
  [
    /^Connection failed: Invalid R2 credentials or insufficient bucket permissions/,
    "Invalid R2 keys or missing bucket permissions",
  ],
  [
    /^Connection failed: R2 bucket "(?<bucket>.+)" was not found/,
    "R2 bucket “{bucket}” was not found",
  ],
  [
    /^Set a Public URL for Cloudflare R2 before moving local images to R2\.$/,
    "Enter the Cloudflare R2 Public URL before moving local images",
  ],
  [
    /^Cloudflare R2 bucket is missing|Storage provider not configured: Cloudflare R2 bucket is missing$/,
    "Enter the Cloudflare R2 bucket name",
  ],
  [
    /^GitHub Actions backup failed|Failed to commit \.github\/workflows\/nib-r2-backup\.yml/,
    "Failed to configure the GitHub Actions workflow. Ensure your token has Contents + Workflows write permissions",
  ],
];

export function translateError(error: unknown): string {
  const raw = String(error).replace(/^Error: /, "");
  for (const [pattern, text] of ERRORS) {
    const match = pattern.exec(raw);
    if (match) return t(text, match.groups);
  }
  return raw;
}
