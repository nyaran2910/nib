import type { SyncResult } from "../state/ipc";
import { t } from "./index";

/** One line on what a sync did. */
export function describeSync(result: SyncResult): string {
  const { conflicts, pulled, pushed, deleted_local, deleted_remote } = result;
  if (conflicts.length > 0) {
    return t("Synced. Both versions kept for {count}", { count: conflicts.length });
  }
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
  [/^GitHub repository URL is required/, "Enter the GitHub repository"],
  [/^GitHub Personal Access Token is required/, "A GitHub token is needed to send changes"],
  [/^The repository has too many files/, "The repository has too many files to sync on this device"],
  [/^Failed to read file/, "Could not read the file"],
  [/^Failed to write file/, "Could not save the file"],
  [/^New name cannot be empty|^Folder name cannot be empty/, "Enter a name"],
];

export function translateError(error: unknown): string {
  const raw = String(error).replace(/^Error: /, "");
  for (const [pattern, text] of ERRORS) {
    const match = pattern.exec(raw);
    if (match) return t(text, match.groups);
  }
  return raw;
}
