import { Check, ChevronLeft, Cloud, FolderOpen, GitBranch, HardDrive, Loader2, X } from "lucide-solid";
import { Show, createEffect, createSignal, untrack, type JSX } from "solid-js";
import { t } from "../i18n";
import { pickFolderDialog, type VaultMode } from "../state/ipc";
import type { WindowStore } from "../state/store";
import { createBottomSheetDrag } from "../utils/bottomSheetDrag";
import { dismissKeyboard } from "../utils/keyboard";
import { createPresence } from "../utils/presence";

export function VaultSetupModal(props: { store: WindowStore }) {
  let backdropRef: HTMLDivElement | undefined;
  let sheetRef: HTMLFormElement | undefined;
  let modeScrollRef: HTMLDivElement | undefined;
  let connectScrollRef: HTMLDivElement | undefined;
  let repoInputRef: HTMLInputElement | undefined;
  let tokenInputRef: HTMLInputElement | undefined;
  let branchInputRef: HTMLInputElement | undefined;
  const presence = createPresence(() => props.store.vaultSetupOpen());
  /** Mobile only: GitHub details get their own screen so the keyboard never covers them */
  const [step, setStep] = createSignal<"mode" | "connect">("mode");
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
  // Latched on open: a successful setup flips `initialized` while the screen is still leaving
  const [isFirstLaunchRequired, setIsFirstLaunchRequired] = createSignal(false);
  const needsConnectStep = () => isMobile() && mode() === "github";

  const resetForm = () => {
    const info = props.store.vaultInfo();
    const st = info.state;
    setIsFirstLaunchRequired(info.platform === "mobile" && !st.initialized);
    setStep("mode");
    setMode(
      st.initialized
        ? st.mode === "github" || st.mode === "icloud" || st.mode === "local"
          ? st.mode
          : "local"
        : "github",
    );
    setRepoUrl(st.github_repo ?? "");
    setBranch(st.github_branch || "main");
    setToken("");
    setVaultPath(st.vault_path ?? "");
    setIntervalMin(st.sync_interval_min ?? 5);
    setSyncOnStartup(st.sync_on_startup ?? true);
    setCommitMsg(st.commit_message_template || "sync: {{date}} ({{device}})");
    setError(null);
    setBusy(false);
  };

  // Untracked: vault updates arriving while the form is open must not wipe what was typed
  createEffect(() => {
    if (props.store.vaultSetupOpen()) untrack(resetForm);
  });

  const handleBrowseFolder = async () => {
    const picked = await pickFolderDialog();
    if (picked) setVaultPath(picked);
  };

  const handleSubmit = async (e?: Event) => {
    e?.preventDefault();
    if (busy()) return;
    setError(null);

    if (needsConnectStep() && step() === "mode") {
      setStep("connect");
      return;
    }

    if (mode() === "github" && !repoUrl().trim()) {
      setError(t("GitHub repository URL (or owner/repo) is required."));
      repoInputRef?.focus({ preventScroll: true });
      return;
    }

    if (isMobile()) dismissKeyboard();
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
      if (!isMobile()) props.store.focusEditor();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  const selectMode = (next: VaultMode) => {
    setMode(next);
    setError(null);
  };

  const goBack = () => {
    if (busy()) return;
    dismissKeyboard();
    setError(null);
    setStep("mode");
  };

  /** Return key moves to the next field; the last one falls through to the form's submit */
  const nextOnEnter = (next: () => HTMLInputElement | undefined) => (e: KeyboardEvent) => {
    if (e.key !== "Enter" || e.isComposing || !isMobile()) return;
    e.preventDefault();
    next()?.focus({ preventScroll: true });
  };

  const closeIfAllowed = () => {
    if (busy() || isFirstLaunchRequired()) return;
    props.store.setVaultSetupOpen(false);
    if (!isMobile()) props.store.focusEditor();
  };

  const sheetDrag = createBottomSheetDrag(() => sheetRef, {
    onDismiss: closeIfAllowed,
    getScrollEl: () => (step() === "connect" ? connectScrollRef : modeScrollRef),
    getBackdropEl: () => backdropRef,
    isDisabled: () => !isMobile() || isFirstLaunchRequired() || busy(),
  });

  const submitLabel = () => {
    if (mode() !== "github") return t("Use Vault");
    return needsConnectStep() && step() === "mode" ? t("Continue") : t("Connect & Sync");
  };

  const renderHeader = () => (
    <div class="nib-setup-header">
      <div class="nib-setup-brand">
        <div class="nib-setup-title">
          {isFirstLaunchRequired() ? t("Welcome to Nib") : t("Vault & Sync Setup")}
        </div>
        <div class="nib-setup-subtitle">{t("Choose where your notes live on this device")}</div>
      </div>
      <Show when={!isFirstLaunchRequired()}>
        <button type="button" class="nib-icon-btn" title={t("Close")} onClick={closeIfAllowed}>
          <X size={16} />
        </button>
      </Show>
    </div>
  );

  const renderModeCard = (id: VaultMode, icon: JSX.Element, title: string, desc: string) => (
    <button
      type="button"
      class={`nib-setup-mode-card ${mode() === id ? "is-selected" : ""}`}
      aria-pressed={mode() === id}
      onClick={() => selectMode(id)}
    >
      <div class="nib-setup-mode-icon">{icon}</div>
      <div class="nib-setup-mode-body">
        <div class="nib-setup-mode-title">{title}</div>
        <div class="nib-setup-mode-desc">{desc}</div>
      </div>
      <span class="nib-setup-mode-check">
        <Check size={16} />
      </span>
    </button>
  );

  return (
    <Show when={presence.mounted()}>
      <div
        ref={backdropRef}
        class={`nib-modal-backdrop nib-setup-backdrop ${isFirstLaunchRequired() ? "is-fullscreen-mobile" : ""} ${presence.closingClass()}`}
        onClick={(e) => {
          if (e.target === e.currentTarget) closeIfAllowed();
        }}
      >
        <form
          ref={sheetRef}
          class={`nib-setup-modal ${isFirstLaunchRequired() ? "is-fullscreen-mobile" : ""}`}
          role="dialog"
          aria-label={t("Vault Setup")}
          novalidate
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
          <Show when={!isMobile()}>{renderHeader()}</Show>

          <div class={`nib-setup-steps ${step() === "connect" ? "is-connect" : ""}`}>
            <div
              class="nib-setup-step"
              ref={modeScrollRef}
              inert={isMobile() && step() !== "mode"}
            >
              <Show when={isMobile()}>{renderHeader()}</Show>
              <div class="nib-setup-modes">
                {renderModeCard(
                  "github",
                  <GitBranch size={18} />,
                  t("GitHub Sync"),
                  t("Sync notes with a GitHub repository"),
                )}
                <Show when={props.store.vaultInfo().icloud_available}>
                  {renderModeCard("icloud", <Cloud size={18} />, t("iCloud Drive"), t("Sync with iCloud Drive"))}
                </Show>
                {renderModeCard(
                  "local",
                  <HardDrive size={18} />,
                  isMobile() ? t("On This iPhone") : t("Local Folder"),
                  t("Save notes on this device"),
                )}
              </div>
            </div>

            <div class="nib-setup-step" inert={isMobile() && step() !== "connect"}>
              <Show when={isMobile()}>
                <div class="nib-setup-nav">
                  <button type="button" class="nib-icon-btn" aria-label={t("Back")} onClick={goBack}>
                    <ChevronLeft size={22} />
                  </button>
                  <span class="nib-setup-nav-title">{t("GitHub Sync")}</span>
                </div>
              </Show>

              <div class="nib-setup-fields" ref={connectScrollRef}>
                <Show when={mode() === "github"}>
                  <div class="nib-setup-group">
                    <label class="nib-setup-field">
                      <span>{isMobile() ? t("Repository") : t("GitHub Repository URL")}</span>
                      <input
                        ref={repoInputRef}
                        class="nib-input nib-setup-input"
                        type="url"
                        inputmode="url"
                        autocapitalize="none"
                        autocorrect="off"
                        spellcheck={false}
                        enterkeyhint="next"
                        placeholder={isMobile() ? t("owner/repo") : "https://github.com/owner/repo"}
                        value={repoUrl()}
                        onInput={(e) => setRepoUrl(e.currentTarget.value)}
                        onKeyDown={nextOnEnter(() => tokenInputRef)}
                      />
                    </label>

                    <div class="nib-setup-row-2">
                      <label class="nib-setup-field">
                        <span>{isMobile() ? t("Token") : t("Personal Access Token")}</span>
                        <div class="nib-setup-path-row">
                          <input
                            ref={tokenInputRef}
                            class="nib-input nib-setup-input"
                            type="password"
                            autocapitalize="none"
                            autocorrect="off"
                            spellcheck={false}
                            enterkeyhint="next"
                            placeholder={
                              props.store.vaultInfo().has_github_token
                                ? props.store.vaultInfo().github_token_preview ?? t("Stored")
                                : isMobile()
                                  ? "github_pat_..."
                                  : t("Optional if git is logged in")
                            }
                            value={token()}
                            onInput={(e) => setToken(e.currentTarget.value)}
                            onKeyDown={nextOnEnter(() => branchInputRef)}
                          />
                          <Show when={props.store.vaultInfo().has_github_token}>
                            <button
                              type="button"
                              class="nib-secondary-btn"
                              onClick={() => void props.store.clearGithubPat()}
                            >
                              {t("Clear")}
                            </button>
                          </Show>
                        </div>
                      </label>

                      <label class="nib-setup-field nib-setup-field-sm">
                        <span>{t("Branch")}</span>
                        <input
                          ref={branchInputRef}
                          class="nib-input nib-setup-input"
                          type="text"
                          autocapitalize="none"
                          autocorrect="off"
                          spellcheck={false}
                          enterkeyhint="go"
                          placeholder="main"
                          value={branch()}
                          onInput={(e) => setBranch(e.currentTarget.value)}
                        />
                      </label>
                    </div>
                  </div>
                </Show>

                <Show when={!isMobile() && mode() !== "icloud"}>
                  <label class="nib-setup-field">
                    <span>{t("Local Folder")}</span>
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
                        title={t("Choose Folder")}
                        onClick={() => void handleBrowseFolder()}
                      >
                        <FolderOpen size={14} />
                      </button>
                    </div>
                  </label>
                </Show>

                <Show when={!isMobile() && mode() === "icloud"}>
                  <div class="nib-setup-info-box">
                    {t("Vault folder:")} <code>{props.store.vaultInfo().suggested_icloud_path}</code>
                  </div>
                </Show>
              </div>
            </div>
          </div>

          <div class="nib-setup-footer">
            <Show when={error()}>
              <div class="nib-setup-error" role="alert">
                {error()}
              </div>
            </Show>
            <div class="nib-setup-footer-actions">
              <Show when={!isMobile()}>
                <button
                  type="button"
                  class="nib-secondary-btn"
                  disabled={busy()}
                  onClick={closeIfAllowed}
                >
                  {t("Cancel")}
                </button>
              </Show>
              <button
                type="submit"
                class="nib-primary-btn nib-setup-submit"
                disabled={busy() || (mode() === "icloud" && !props.store.vaultInfo().icloud_available)}
              >
                <Show when={busy()} fallback={submitLabel()}>
                  <span class="nib-btn-spinner">
                    <Loader2 size={14} class="nib-spin" />
                    <span>{t("Setting up…")}</span>
                  </span>
                </Show>
              </button>
            </div>
          </div>
        </form>
      </div>
    </Show>
  );
}
