import { Check, Cloud, FolderOpen, GitBranch, HardDrive, Loader2, X } from "lucide-solid";
import { Show, createEffect, createSignal } from "solid-js";
import { pickFolderDialog, type VaultMode } from "../state/ipc";
import type { WindowStore } from "../state/store";
import { createBottomSheetDrag } from "../utils/bottomSheetDrag";

export function VaultSetupModal(props: { store: WindowStore }) {
  let backdropRef: HTMLDivElement | undefined;
  let sheetRef: HTMLFormElement | undefined;
  let scrollRef: HTMLDivElement | undefined;
  const [mode, setMode] = createSignal<VaultMode>("github");
  const [repoUrl, setRepoUrl] = createSignal("");
  const [branch, setBranch] = createSignal("main");
  const [token, setToken] = createSignal("");
  const [vaultPath, setVaultPath] = createSignal("");
  const [intervalMin, setIntervalMin] = createSignal(5);
  const [syncOnStartup, setSyncOnStartup] = createSignal(true);
  const [commitMsg, setCommitMsg] = createSignal("sync: {{date}} ({{device}})");
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  const isMobile = () => props.store.vaultInfo().platform === "mobile";
  const isFirstLaunchRequired = () => isMobile() && !props.store.vaultInfo().state.initialized;

  createEffect(() => {
    if (props.store.vaultSetupOpen()) {
      const info = props.store.vaultInfo();
      const m = info.state.initialized
        ? ((info.state.mode === "github" || info.state.mode === "icloud" || info.state.mode === "local"
            ? info.state.mode
            : "local") as VaultMode)
        : "github";
      setMode(m);
      setRepoUrl(info.state.github_repo ?? "");
      setBranch(info.state.github_branch || "main");
      setToken("");
      setVaultPath(info.state.vault_path ?? "");
      setIntervalMin(info.state.sync_interval_min ?? 5);
      setSyncOnStartup(info.state.sync_on_startup ?? true);
      setCommitMsg(info.state.commit_message_template || "sync: {{date}} ({{device}})");
      setError(null);
      setBusy(false);
    }
  });

  const handleBrowseFolder = async () => {
    const picked = await pickFolderDialog();
    if (picked) setVaultPath(picked);
  };

  const handleSubmit = async (e?: Event) => {
    e?.preventDefault();
    if (busy()) return;
    setError(null);

    if (mode() === "github" && !repoUrl().trim()) {
      setError("GitHub repository URL (or owner/repo) is required.");
      return;
    }

    setBusy(true);
    try {
      await props.store.runVaultSetup({
        mode: mode(),
        vaultPath: vaultPath().trim() || null,
        githubRepo: mode() === "github" ? repoUrl().trim() : null,
        githubBranch: branch().trim() || "main",
        githubToken: token().trim() || null,
        syncIntervalMin: Math.max(0, Number(intervalMin()) || 0),
        syncOnStartup: syncOnStartup(),
        commitMessageTemplate: commitMsg().trim() || "sync: {{date}} ({{device}})",
      });
      props.store.setVaultSetupOpen(false);
      props.store.focusEditor();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  const closeIfAllowed = () => {
    if (busy() || isFirstLaunchRequired()) return;
    props.store.setVaultSetupOpen(false);
    if (!isMobile()) props.store.focusEditor();
  };

  const sheetDrag = createBottomSheetDrag(() => sheetRef, {
    onDismiss: closeIfAllowed,
    getScrollEl: () => scrollRef,
    getBackdropEl: () => backdropRef,
    isDisabled: () => !isMobile() || isFirstLaunchRequired() || busy(),
  });

  return (
    <Show when={props.store.vaultSetupOpen()}>
      <div
        ref={backdropRef}
        class={`nib-modal-backdrop nib-setup-backdrop ${isFirstLaunchRequired() ? "is-fullscreen-mobile" : ""}`}
        onClick={(e) => {
          if (e.target === e.currentTarget) closeIfAllowed();
        }}
      >
        <form
          ref={sheetRef}
          class={`nib-setup-modal ${isFirstLaunchRequired() ? "is-fullscreen-mobile" : ""}`}
          role="dialog"
          aria-label="Vault Setup"
          onSubmit={(e) => void handleSubmit(e)}
          onTouchStart={sheetDrag.onTouchStart}
          onTouchMove={sheetDrag.onTouchMove}
          onTouchEnd={sheetDrag.onTouchEnd}
          onTouchCancel={sheetDrag.onTouchCancel}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              closeIfAllowed();
            }
          }}
        >
          <Show when={!isFirstLaunchRequired()}>
            <div class="nib-ios-sheet-handle-zone nib-mobile-only">
              <div class="nib-ios-sheet-handle" />
            </div>
          </Show>
          <div class="nib-setup-header">
            <div class="nib-setup-brand">
              <div class="nib-setup-title">
                {isFirstLaunchRequired() ? "Welcome to Nib" : "Vault & Sync Setup"}
              </div>
              <div class="nib-setup-subtitle">
                Choose where your notes live on this device
              </div>
            </div>
            <Show when={!isFirstLaunchRequired()}>
              <button
                type="button"
                class="nib-icon-btn"
                title="Close"
                onClick={closeIfAllowed}
              >
                <X size={16} />
              </button>
            </Show>
          </div>

          <div class="nib-setup-scroll" ref={scrollRef}>
          <div class="nib-setup-modes">
            <button
              type="button"
              class={`nib-setup-mode-card ${mode() === "github" ? "is-selected" : ""}`}
              onClick={() => {
                setMode("github");
                setError(null);
              }}
            >
              <div class="nib-setup-mode-icon">
                <GitBranch size={18} />
              </div>
              <div class="nib-setup-mode-body">
                <div class="nib-setup-mode-title">GitHub Sync</div>
                <div class="nib-setup-mode-desc">Sync notes with a GitHub repository</div>
              </div>
              <Show when={mode() === "github"}>
                <span class="nib-setup-mode-check">
                  <Check size={16} />
                </span>
              </Show>
            </button>

            <Show when={props.store.vaultInfo().icloud_available}>
              <button
                type="button"
                class={`nib-setup-mode-card ${mode() === "icloud" ? "is-selected" : ""}`}
                onClick={() => {
                  setMode("icloud");
                  setError(null);
                }}
              >
                <div class="nib-setup-mode-icon">
                  <Cloud size={18} />
                </div>
                <div class="nib-setup-mode-body">
                  <div class="nib-setup-mode-title">iCloud Drive</div>
                  <div class="nib-setup-mode-desc">Sync with iCloud Drive</div>
                </div>
                <Show when={mode() === "icloud"}>
                  <span class="nib-setup-mode-check">
                    <Check size={16} />
                  </span>
                </Show>
              </button>
            </Show>

            <button
              type="button"
              class={`nib-setup-mode-card ${mode() === "local" ? "is-selected" : ""}`}
              onClick={() => {
                setMode("local");
                setError(null);
              }}
            >
              <div class="nib-setup-mode-icon">
                <HardDrive size={18} />
              </div>
              <div class="nib-setup-mode-body">
                <div class="nib-setup-mode-title">
                  {isMobile() ? "On This iPhone" : "Local Folder"}
                </div>
                <div class="nib-setup-mode-desc">Save notes on this device</div>
              </div>
              <Show when={mode() === "local"}>
                <span class="nib-setup-mode-check">
                  <Check size={16} />
                </span>
              </Show>
            </button>
          </div>

          <div class="nib-setup-fields">
            <Show when={mode() === "github"}>
              <label class="nib-setup-field">
                <span>GitHub Repository URL</span>
                <input
                  class="nib-input nib-setup-input"
                  type="url"
                  inputmode="url"
                  autocapitalize="none"
                  autocorrect="off"
                  spellcheck={false}
                  enterkeyhint="next"
                  placeholder="https://github.com/owner/repo"
                  value={repoUrl()}
                  onInput={(e) => setRepoUrl(e.currentTarget.value)}
                />
              </label>

              <div class="nib-setup-row-2">
                <label class="nib-setup-field">
                  <span>Personal Access Token</span>
                  <div class="nib-setup-path-row">
                    <input
                      class="nib-input nib-setup-input"
                      type="password"
                      autocapitalize="none"
                      autocorrect="off"
                      spellcheck={false}
                      enterkeyhint="done"
                      placeholder={
                        props.store.vaultInfo().has_github_token
                          ? props.store.vaultInfo().github_token_preview ?? "Stored"
                          : isMobile()
                            ? "ghp_... / github_pat_..."
                            : "Optional if git is logged in"
                      }
                      value={token()}
                      onInput={(e) => setToken(e.currentTarget.value)}
                    />
                    <Show when={props.store.vaultInfo().has_github_token}>
                      <button
                        type="button"
                        class="nib-secondary-btn"
                        onClick={() => void props.store.clearGithubPat()}
                      >
                        Clear
                      </button>
                    </Show>
                  </div>
                </label>

                <label class="nib-setup-field nib-setup-field-sm">
                  <span>Branch</span>
                  <input
                    class="nib-input nib-setup-input"
                    type="text"
                    autocapitalize="none"
                    autocorrect="off"
                    spellcheck={false}
                    enterkeyhint="done"
                    placeholder="main"
                    value={branch()}
                    onInput={(e) => setBranch(e.currentTarget.value)}
                  />
                </label>
              </div>
            </Show>

            <Show when={!isMobile() && mode() !== "icloud"}>
              <label class="nib-setup-field">
                <span>Local Folder</span>
                <div class="nib-setup-path-row">
                  <input
                    class="nib-input nib-setup-input"
                    type="text"
                    autocapitalize="none"
                    autocorrect="off"
                    spellcheck={false}
                    placeholder={props.store.vaultInfo().suggested_local_path}
                    value={vaultPath()}
                    onInput={(e) => setVaultPath(e.currentTarget.value)}
                  />
                  <button
                    type="button"
                    class="nib-secondary-btn"
                    title="Choose Folder"
                    onClick={() => void handleBrowseFolder()}
                  >
                    <FolderOpen size={14} />
                  </button>
                </div>
              </label>
            </Show>

            <Show when={mode() === "icloud"}>
              <div class="nib-setup-info-box">
                <Show
                  when={props.store.vaultInfo().icloud_available}
                  fallback={
                    <span>
                      Personal sideload builds cannot enable the iOS iCloud entitlement. Use{" "}
                      <strong>GitHub Sync</strong> for seamless Mac ⇄ iPhone sync, or{" "}
                      <strong>On This iPhone</strong> for local storage.
                    </span>
                  }
                >
                  <span>
                    Vault folder: <code>{props.store.vaultInfo().suggested_icloud_path}</code>
                  </span>
                </Show>
              </div>
            </Show>

            <Show when={error()}>
              <div class="nib-setup-error">{error()}</div>
            </Show>
          </div>
          </div>

          <div class="nib-setup-footer">
            <Show when={!isFirstLaunchRequired()}>
              <button
                type="button"
                class="nib-secondary-btn"
                disabled={busy()}
                onClick={closeIfAllowed}
              >
                Cancel
              </button>
            </Show>
            <button
              type="submit"
              class="nib-primary-btn nib-setup-submit"
              disabled={busy() || (mode() === "icloud" && !props.store.vaultInfo().icloud_available)}
            >
              <Show when={busy()} fallback={mode() === "github" ? "Connect & Sync" : "Use Vault"}>
                <span class="nib-btn-spinner">
                  <Loader2 size={14} class="nib-spin" />
                  <span>Setting up…</span>
                </span>
              </Show>
            </button>
          </div>
        </form>
      </div>
    </Show>
  );
}
