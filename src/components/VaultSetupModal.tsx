import { Check, ChevronLeft, Cloud, Database, FolderOpen, GitBranch, HardDrive, Loader2, X } from "lucide-solid";
import ModalDragStrip from "./ModalDragStrip";
import { For, Show, createEffect, createSignal, untrack, type JSX } from "solid-js";
import { t } from "../i18n";
import { confirmDialog, pickFolderDialog, type VaultMode } from "../state/ipc";
import type { WindowStore } from "../state/store";
import { createBottomSheetDrag } from "../utils/bottomSheetDrag";
import { dismissKeyboard } from "../utils/keyboard";
import { createPresence } from "../utils/presence";

const HOURS_24 = Array.from({ length: 24 }, (_, i) => i);
const DAYS_28 = Array.from({ length: 28 }, (_, i) => i + 1);
const weekdayLabels = () => [
  t("Sunday"),
  t("Monday"),
  t("Tuesday"),
  t("Wednesday"),
  t("Thursday"),
  t("Friday"),
  t("Saturday"),
];

function localTzOffsetMin(): number {
  return -new Date().getTimezoneOffset();
}

function formatUtcOffsetLabel(offsetMin: number): string {
  const sign = offsetMin >= 0 ? "+" : "-";
  const abs = Math.abs(offsetMin);
  const h = String(Math.floor(abs / 60)).padStart(2, "0");
  const m = String(abs % 60).padStart(2, "0");
  return `UTC${sign}${h}:${m}`;
}

export function VaultSetupModal(props: { store: WindowStore }) {
  let backdropRef: HTMLDivElement | undefined;
  let sheetRef: HTMLFormElement | undefined;
  let modeScrollRef: HTMLDivElement | undefined;
  let connectScrollRef: HTMLDivElement | undefined;
  let repoInputRef: HTMLInputElement | undefined;
  let tokenInputRef: HTMLInputElement | undefined;
  let branchInputRef: HTMLInputElement | undefined;
  let r2AccountInputRef: HTMLInputElement | undefined;
  let r2BucketInputRef: HTMLInputElement | undefined;
  const presence = createPresence(() => props.store.vaultSetupOpen());
  /** Mobile only: GitHub / R2 details get their own screen so the keyboard never covers them */
  const [step, setStep] = createSignal<"mode" | "connect">("mode");
  const [mode, setMode] = createSignal<VaultMode>("github");
  const [repoUrl, setRepoUrl] = createSignal("");
  const [branch, setBranch] = createSignal("main");
  const [token, setToken] = createSignal("");
  const [vaultPath, setVaultPath] = createSignal("");
  const [intervalMin, setIntervalMin] = createSignal(5);
  const [syncOnStartup, setSyncOnStartup] = createSignal(true);
  const [commitMsg, setCommitMsg] = createSignal("sync: {{date}} ({{device}})");
  // Cloudflare R2 vault fields
  const [r2AccountId, setR2AccountId] = createSignal("");
  const [r2Bucket, setR2Bucket] = createSignal("");
  const [r2Prefix, setR2Prefix] = createSignal("vault");
  const [r2AccessKey, setR2AccessKey] = createSignal("");
  const [r2SecretKey, setR2SecretKey] = createSignal("");
  // Optional GitHub Backup (GitHub Actions) inside R2 setup
  const [r2BackupEnabled, setR2BackupEnabled] = createSignal(false);
  const [r2BackupRepo, setR2BackupRepo] = createSignal("");
  const [r2BackupBranch, setR2BackupBranch] = createSignal("main");
  const [r2BackupToken, setR2BackupToken] = createSignal("");
  const [r2BackupFreq, setR2BackupFreq] = createSignal<"daily" | "weekly" | "monthly">("daily");
  const [r2BackupHour, setR2BackupHour] = createSignal(3);
  const [r2BackupWeekday, setR2BackupWeekday] = createSignal(0);
  const [r2BackupDay, setR2BackupDay] = createSignal(1);
  const [r2BackupConfirmed, setR2BackupConfirmed] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  const isMobile = () => props.store.vaultInfo().platform === "mobile";
  // Latched on open: a successful setup flips `initialized` while the screen is still leaving
  const [isFirstLaunchRequired, setIsFirstLaunchRequired] = createSignal(false);
  const needsConnectStep = () => isMobile() && (mode() === "github" || mode() === "r2");

  const r2FieldsReady = () => {
    const info = props.store.vaultInfo();
    const creds = props.store.r2CredsStatus();
    const hasAk = Boolean(r2AccessKey().trim() || info.r2_access_key_id_preview || creds.has_access_key_id);
    const hasSk = Boolean(r2SecretKey().trim() || info.has_r2_secret_key || creds.has_secret_access_key);
    return Boolean(r2AccountId().trim() && r2Bucket().trim() && hasAk && hasSk);
  };

  const resetForm = () => {
    const info = props.store.vaultInfo();
    const st = info.state;
    const storage = props.store.config().storage;
    setIsFirstLaunchRequired(info.platform === "mobile" && !st.initialized);
    setStep("mode");
    setMode(
      st.initialized
        ? st.mode === "github" || st.mode === "r2" || st.mode === "icloud" || st.mode === "local"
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
    setR2AccountId(st.r2_account_id ?? storage.r2_account_id ?? "");
    setR2Bucket(st.r2_bucket ?? storage.r2_bucket ?? "");
    setR2Prefix(st.r2_prefix || "vault");
    setR2AccessKey("");
    setR2SecretKey("");
    setR2BackupEnabled(Boolean(st.r2_github_backup_enabled));
    setR2BackupRepo(st.r2_github_repo ?? "");
    setR2BackupBranch(st.r2_github_branch || "main");
    setR2BackupToken("");
    setR2BackupFreq(
      st.r2_backup_frequency === "weekly" || st.r2_backup_frequency === "monthly"
        ? st.r2_backup_frequency
        : "daily",
    );
    setR2BackupHour(Number.isFinite(st.r2_backup_hour) ? st.r2_backup_hour : 3);
    setR2BackupWeekday(Number.isFinite(st.r2_backup_weekday) ? st.r2_backup_weekday : 0);
    setR2BackupDay(st.r2_backup_day >= 1 && st.r2_backup_day <= 28 ? st.r2_backup_day : 1);
    setR2BackupConfirmed(false);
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

    const info = props.store.vaultInfo();
    const creds = props.store.r2CredsStatus();
    if (mode() === "r2") {
      if (!r2AccountId().trim()) {
        setError(t("Enter the Cloudflare R2 Account ID"));
        r2AccountInputRef?.focus({ preventScroll: true });
        return;
      }
      if (!r2Bucket().trim()) {
        setError(t("Enter the Cloudflare R2 bucket name"));
        r2BucketInputRef?.focus({ preventScroll: true });
        return;
      }
      if (!r2AccessKey().trim() && !info.r2_access_key_id_preview && !creds.has_access_key_id) {
        setError(t("Enter the Cloudflare R2 Access Key ID"));
        return;
      }
      if (!r2SecretKey().trim() && !info.has_r2_secret_key && !creds.has_secret_access_key) {
        setError(t("Enter the Cloudflare R2 Secret Access Key"));
        return;
      }

      if (r2BackupEnabled()) {
        if (!r2BackupRepo().trim()) {
          setError(t("GitHub repository URL (or owner/repo) is required."));
          return;
        }
        if (!r2BackupToken().trim() && !info.has_github_token) {
          setError(t("A GitHub token is needed to send changes"));
          return;
        }
        const st = info.state;
        const needsInit =
          !st.r2_github_initialized ||
          (st.r2_github_repo ?? "").toLowerCase() !== r2BackupRepo().trim().toLowerCase() ||
          (st.r2_github_branch || "main") !== (r2BackupBranch().trim() || "main");
        if (needsInit) {
          if (!r2BackupConfirmed()) {
            setError(t("Confirm that existing R2 data can be overwritten before linking GitHub."));
            return;
          }
          const ok = await confirmDialog(
            t(
              "Linking GitHub will delete all existing data currently in this R2 vault and initialize R2 from the GitHub repository. If the repository is empty, R2 will also become empty. Continue?",
            ),
            t("Initialize R2 from GitHub"),
          );
          if (!ok) return;
        }
      }
    }

    if (isMobile()) dismissKeyboard();
    setBusy(true);
    try {
      await props.store.runVaultSetup({
        mode: mode(),
        vaultPath: vaultPath().trim() || null,
        githubRepo: mode() === "github" ? repoUrl().trim() : null,
        githubBranch: branch().trim() || "main",
        githubToken: mode() === "github" ? token().trim() || null : null,
        r2AccountId: mode() === "r2" ? r2AccountId().trim() : null,
        r2Bucket: mode() === "r2" ? r2Bucket().trim() : null,
        r2Prefix: mode() === "r2" ? r2Prefix().trim() || "vault" : null,
        r2AccessKeyId: mode() === "r2" ? r2AccessKey().trim() || null : null,
        r2SecretAccessKey: mode() === "r2" ? r2SecretKey().trim() || null : null,
        syncIntervalMin: Math.max(0, Number(intervalMin()) || 0),
        syncOnStartup: syncOnStartup(),
        commitMessageTemplate: commitMsg().trim() || "sync: {{date}} ({{device}})",
      });

      if (mode() === "r2" && r2BackupEnabled()) {
        const st = props.store.vaultInfo().state;
        const needsInit =
          !st.r2_github_initialized ||
          (st.r2_github_repo ?? "").toLowerCase() !== r2BackupRepo().trim().toLowerCase() ||
          (st.r2_github_branch || "main") !== (r2BackupBranch().trim() || "main");
        if (needsInit) {
          await props.store.linkR2GithubBackup({
            githubRepo: r2BackupRepo().trim(),
            githubBranch: r2BackupBranch().trim() || "main",
            githubToken: r2BackupToken().trim() || null,
            frequency: r2BackupFreq(),
            hour: r2BackupHour(),
            weekday: r2BackupWeekday(),
            day: r2BackupDay(),
            tzOffsetMin: localTzOffsetMin(),
            confirmedWipe: true,
          });
        } else {
          await props.store.saveR2GithubBackupSchedule({
            frequency: r2BackupFreq(),
            hour: r2BackupHour(),
            weekday: r2BackupWeekday(),
            day: r2BackupDay(),
            tzOffsetMin: localTzOffsetMin(),
            githubToken: r2BackupToken().trim() || null,
          });
        }
      }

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
    if (mode() !== "github" && mode() !== "r2") return t("Use Vault");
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
        <ModalDragStrip />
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
                {renderModeCard(
                  "r2",
                  <Database size={18} />,
                  t("Cloudflare R2"),
                  t("Sync notes directly via Cloudflare R2"),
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
                  <span class="nib-setup-nav-title">
                    {mode() === "r2" ? t("Cloudflare R2") : t("GitHub Sync")}
                  </span>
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

                <Show when={mode() === "r2"}>
                  <div class="nib-setup-group">
                    <div class="nib-setup-row-2">
                      <label class="nib-setup-field">
                        <span>{t("Account ID")}</span>
                        <input
                          ref={r2AccountInputRef}
                          class="nib-input nib-setup-input"
                          type="text"
                          autocapitalize="none"
                          autocorrect="off"
                          spellcheck={false}
                          placeholder="a1b2c3d4..."
                          value={r2AccountId()}
                          onInput={(e) => setR2AccountId(e.currentTarget.value)}
                        />
                      </label>
                      <label class="nib-setup-field">
                        <span>{t("Bucket")}</span>
                        <input
                          ref={r2BucketInputRef}
                          class="nib-input nib-setup-input"
                          type="text"
                          autocapitalize="none"
                          autocorrect="off"
                          spellcheck={false}
                          placeholder="nib-vault"
                          value={r2Bucket()}
                          onInput={(e) => setR2Bucket(e.currentTarget.value)}
                        />
                      </label>
                    </div>

                    <div class="nib-setup-row-2">
                      <label class="nib-setup-field">
                        <span>{t("Access Key ID")}</span>
                        <input
                          class="nib-input nib-setup-input"
                          type="password"
                          autocapitalize="none"
                          autocorrect="off"
                          spellcheck={false}
                          placeholder={
                            props.store.vaultInfo().r2_access_key_id_preview ??
                            props.store.r2CredsStatus().access_key_id_preview ??
                            t("R2 Access Key ID")
                          }
                          value={r2AccessKey()}
                          onInput={(e) => setR2AccessKey(e.currentTarget.value)}
                        />
                      </label>
                      <label class="nib-setup-field">
                        <span>{t("Secret Key")}</span>
                        <input
                          class="nib-input nib-setup-input"
                          type="password"
                          autocapitalize="none"
                          autocorrect="off"
                          spellcheck={false}
                          placeholder={
                            props.store.vaultInfo().has_r2_secret_key ||
                            props.store.r2CredsStatus().has_secret_access_key
                              ? t("Stored")
                              : t("R2 Secret Access Key")
                          }
                          value={r2SecretKey()}
                          onInput={(e) => setR2SecretKey(e.currentTarget.value)}
                        />
                      </label>
                    </div>

                    <label class="nib-setup-field">
                      <span>{t("Vault Prefix")}</span>
                      <input
                        class="nib-input nib-setup-input"
                        type="text"
                        autocapitalize="none"
                        autocorrect="off"
                        spellcheck={false}
                        placeholder="vault"
                        value={r2Prefix()}
                        onInput={(e) => setR2Prefix(e.currentTarget.value)}
                      />
                    </label>

                    <div class="nib-setup-info-box">
                      <label class="nib-sync-confirm-label">
                        <input
                          type="checkbox"
                          disabled={!r2FieldsReady()}
                          checked={r2BackupEnabled()}
                          onChange={(e) => {
                            setR2BackupEnabled(e.currentTarget.checked);
                            setR2BackupConfirmed(false);
                          }}
                        />
                        <span>{t("Back up R2 history to GitHub (GitHub Actions)")}</span>
                      </label>
                      <Show when={!r2FieldsReady()}>
                        <div class="nib-setting-hint" style={{ "margin-top": "4px" }}>
                          {t("Enter the 4 Cloudflare R2 fields above to enable optional GitHub backup.")}
                        </div>
                      </Show>
                      <Show when={r2FieldsReady() && r2BackupEnabled()}>
                        <div class="nib-setup-group" style={{ "margin-top": "10px" }}>
                          <label class="nib-setup-field">
                            <span>{t("Repository URL")}</span>
                            <input
                              class="nib-input nib-setup-input"
                              type="url"
                              inputmode="url"
                              autocapitalize="none"
                              autocorrect="off"
                              spellcheck={false}
                              placeholder="https://github.com/owner/repo"
                              value={r2BackupRepo()}
                              onInput={(e) => {
                                setR2BackupRepo(e.currentTarget.value);
                                setR2BackupConfirmed(false);
                              }}
                            />
                          </label>

                          <div class="nib-setup-row-2">
                            <label class="nib-setup-field">
                              <span>{t("Personal Access Token")}</span>
                              <input
                                class="nib-input nib-setup-input"
                                type="password"
                                autocapitalize="none"
                                autocorrect="off"
                                spellcheck={false}
                                placeholder={
                                  props.store.vaultInfo().has_github_token
                                    ? props.store.vaultInfo().github_token_preview ?? t("Stored")
                                    : "github_pat_..."
                                }
                                value={r2BackupToken()}
                                onInput={(e) => setR2BackupToken(e.currentTarget.value)}
                              />
                            </label>
                            <label class="nib-setup-field nib-setup-field-sm">
                              <span>{t("Branch")}</span>
                              <input
                                class="nib-input nib-setup-input"
                                type="text"
                                autocapitalize="none"
                                autocorrect="off"
                                spellcheck={false}
                                placeholder="main"
                                value={r2BackupBranch()}
                                onInput={(e) => setR2BackupBranch(e.currentTarget.value)}
                              />
                            </label>
                          </div>

                          <div class="nib-setup-row-2">
                            <label class="nib-setup-field">
                              <span>{t("Frequency")}</span>
                              <select
                                class="nib-input nib-setup-input"
                                value={r2BackupFreq()}
                                onChange={(e) =>
                                  setR2BackupFreq(
                                    e.currentTarget.value as "daily" | "weekly" | "monthly",
                                  )
                                }
                              >
                                <option value="daily">{t("Daily")}</option>
                                <option value="weekly">{t("Weekly")}</option>
                                <option value="monthly">{t("Monthly")}</option>
                              </select>
                            </label>
                            <label class="nib-setup-field">
                              <span>
                                {t("Backup time ({tz})", {
                                  tz: formatUtcOffsetLabel(localTzOffsetMin()),
                                })}
                              </span>
                              <select
                                class="nib-input nib-setup-input"
                                value={String(r2BackupHour())}
                                onChange={(e) => setR2BackupHour(Number(e.currentTarget.value) || 0)}
                              >
                                <For each={HOURS_24}>
                                  {(h) => (
                                    <option value={String(h)}>
                                      {`${String(h).padStart(2, "0")}:00`}
                                    </option>
                                  )}
                                </For>
                              </select>
                            </label>
                          </div>

                          <Show when={r2BackupFreq() === "weekly"}>
                            <label class="nib-setup-field">
                              <span>{t("Day of week")}</span>
                              <select
                                class="nib-input nib-setup-input"
                                value={String(r2BackupWeekday())}
                                onChange={(e) =>
                                  setR2BackupWeekday(Number(e.currentTarget.value) || 0)
                                }
                              >
                                <For each={weekdayLabels()}>
                                  {(label, idx) => <option value={String(idx())}>{label}</option>}
                                </For>
                              </select>
                            </label>
                          </Show>

                          <Show when={r2BackupFreq() === "monthly"}>
                            <label class="nib-setup-field">
                              <span>{t("Day of month")}</span>
                              <select
                                class="nib-input nib-setup-input"
                                value={String(r2BackupDay())}
                                onChange={(e) => setR2BackupDay(Number(e.currentTarget.value) || 1)}
                              >
                                <For each={DAYS_28}>
                                  {(d) => <option value={String(d)}>{String(d)}</option>}
                                </For>
                              </select>
                            </label>
                          </Show>

                          <div class="nib-sync-warning">
                            <div>
                              {t(
                                "Warning: Linking GitHub deletes all existing data currently in this R2 vault and initializes R2 from the linked GitHub repository. If the repository has an empty body/branch, R2 will also become empty — back up or evacuate your existing data first.",
                              )}
                            </div>
                          </div>
                          <label class="nib-sync-confirm-label">
                            <input
                              type="checkbox"
                              checked={r2BackupConfirmed()}
                              onChange={(e) => setR2BackupConfirmed(e.currentTarget.checked)}
                            />
                            <span>
                              {t(
                                "I have backed up any existing R2 data and understand it will be overwritten by GitHub.",
                              )}
                            </span>
                          </label>
                        </div>
                      </Show>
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
