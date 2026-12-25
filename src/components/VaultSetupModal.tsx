import { Check, ChevronLeft, Cloud, Database, FolderOpen, GitBranch, HardDrive, Loader2, X } from "lucide-solid";
import ModalDragStrip from "./ModalDragStrip";
import { For, Show, createEffect, createSignal, untrack, type JSX } from "solid-js";
import { t } from "../i18n";
import { translateError } from "../i18n/messages";
import {
  HISTORY_REPO_HAS_FILES,
  confirmDialog,
  listR2Buckets,
  parseVaultSetupCode,
  pickFolderDialog,
  testVaultR2,
  type VaultMode,
  type VaultSyncState,
} from "../state/ipc";
import type { WindowStore } from "../state/store";
import { createBottomSheetDrag } from "../utils/bottomSheetDrag";
import { dismissKeyboard } from "../utils/keyboard";
import { createPresence } from "../utils/presence";

/** Reads `https://<account>.r2.cloudflarestorage.com/<bucket>` (or a bare account ID). */
export function parseR2Address(input: string): { accountId?: string; endpoint?: string; bucket?: string } | null {
  const raw = input.trim();
  if (/^[0-9a-f]{32}$/i.test(raw)) return { accountId: raw.toLowerCase() };
  const m = raw.match(/^(?:https?:\/\/)?([^/\s]+)\.r2\.cloudflarestorage\.com(?:\/([^/?#\s]+))?/i);
  if (!m) return null;
  const [account, ...rest] = m[1].toLowerCase().split(".");
  if (!account) return null;
  return {
    accountId: account,
    endpoint: rest.length > 0 ? `https://${m[1].toLowerCase()}.r2.cloudflarestorage.com` : undefined,
    bucket: m[2] || undefined,
  };
}

type HistoryChoice = "off" | "periodic" | "manual";

export function VaultSetupModal(props: { store: WindowStore }) {
  let backdropRef: HTMLDivElement | undefined;
  let sheetRef: HTMLFormElement | undefined;
  let modeScrollRef: HTMLDivElement | undefined;
  let connectScrollRef: HTMLDivElement | undefined;
  let repoInputRef: HTMLInputElement | undefined;
  let tokenInputRef: HTMLInputElement | undefined;
  let branchInputRef: HTMLInputElement | undefined;
  const presence = createPresence(() => props.store.vaultSetupOpen());
  /** Mobile only: GitHub / R2 details get their own screen so the keyboard never covers them */
  const [step, setStep] = createSignal<"mode" | "connect">("mode");
  const [editing, setEditing] = createSignal<VaultSyncState | null>(null);
  const [name, setName] = createSignal("");
  const [mode, setMode] = createSignal<VaultMode>("r2");
  const [repoUrl, setRepoUrl] = createSignal("");
  const [branch, setBranch] = createSignal("main");
  const [token, setToken] = createSignal("");
  const [vaultPath, setVaultPath] = createSignal("");
  const [r2AccountId, setR2AccountId] = createSignal("");
  const [r2Endpoint, setR2Endpoint] = createSignal("");
  const [r2Bucket, setR2Bucket] = createSignal("");
  const [r2Prefix, setR2Prefix] = createSignal("vault");
  const [r2AccessKey, setR2AccessKey] = createSignal("");
  const [r2SecretKey, setR2SecretKey] = createSignal("");
  const [buckets, setBuckets] = createSignal<string[]>([]);
  const [r2Note, setR2Note] = createSignal<string | null>(null);
  const [history, setHistory] = createSignal<HistoryChoice>("off");
  const [historyRepo, setHistoryRepo] = createSignal("");
  const [historyBranch, setHistoryBranch] = createSignal("main");
  const [historyEvery, setHistoryEvery] = createSignal(24);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [setupCode, setSetupCode] = createSignal("");
  const [codeNote, setCodeNote] = createSignal<string | null>(null);
  const [codeStatus, setCodeStatus] = createSignal<"idle" | "loading" | "valid" | "invalid">("idle");
  let codeSeq = 0;

  const info = () => props.store.vaultInfo();
  const isMobile = () => info().platform === "mobile";
  // Latched on open: a successful setup flips `initialized` while the screen is still leaving
  const [isFirstLaunchRequired, setIsFirstLaunchRequired] = createSignal(false);
  const needsConnectStep = () => isMobile() && (mode() === "github" || mode() === "r2");
  /** A vault that already uses R2 has its keys stored; empty fields keep them. */
  const hasStoredKeys = () => editing()?.mode === "r2";

  const resetForm = () => {
    const id = props.store.vaultSetupTarget();
    const v = id ? (info().vaults.find((x) => x.id === id) ?? null) : null;
    setEditing(v);
    setIsFirstLaunchRequired(isMobile() && info().vaults.length === 0);
    setStep("mode");
    setName(v?.name ?? "");
    setMode((v?.mode as VaultMode) ?? "r2");
    setRepoUrl(v?.github_repo ?? "");
    setBranch(v?.github_branch || "main");
    setToken("");
    setVaultPath(v?.vault_path ?? "");
    setR2AccountId(v?.r2_account_id ?? "");
    setR2Endpoint(v?.r2_endpoint ?? "");
    setR2Bucket(v?.r2_bucket ?? "");
    setR2Prefix(v?.r2_prefix || "vault");
    setR2AccessKey("");
    setR2SecretKey("");
    setBuckets([]);
    setR2Note(null);
    setHistory(((v?.history_mode as HistoryChoice) || "off") as HistoryChoice);
    setHistoryRepo(v?.r2_github_repo ?? "");
    setHistoryBranch(v?.r2_github_branch || "main");
    setHistoryEvery(v?.history_every_hours ?? 24);
    setError(null);
    setBusy(false);
    ++codeSeq;
    setSetupCode("");
    setCodeNote(null);
    setCodeStatus("idle");
  };

  /** A setup code from another device fills in everything, keys included. */
  const takeSetupCode = async (text: string) => {
    const mine = ++codeSeq;
    setSetupCode(text);
    setCodeNote(null);
    setError(null);
    if (!text.trim()) {
      setCodeStatus("idle");
      return;
    }
    setCodeStatus("loading");
    try {
      const code = await parseVaultSetupCode(text);
      if (mine !== codeSeq) return;
      setMode(code.mode);
      if (code.name && (!editing() || !name())) setName(code.name);
      setRepoUrl(code.github_repo ?? "");
      setBranch(code.github_branch || "main");
      setR2AccountId(code.r2_account_id ?? "");
      setR2Endpoint(code.r2_endpoint ?? "");
      setR2Bucket(code.r2_bucket ?? "");
      setR2Prefix(code.r2_prefix || "vault");
      setR2AccessKey(code.r2_access_key_id ?? "");
      setR2SecretKey(code.r2_secret_access_key ?? "");
      setToken(code.github_token ?? "");
      const h = code.history_mode === "periodic" || code.history_mode === "manual" ? code.history_mode : "off";
      setHistory(h);
      setHistoryRepo(code.history_repo ?? "");
      setHistoryBranch(code.history_branch || "main");
      setHistoryEvery(code.history_every_hours || 24);
      setCodeNote(t("Imported: {name}", { name: code.name ?? "" }));
      setCodeStatus("valid");
    } catch (err) {
      if (mine !== codeSeq) return;
      setCodeNote(translateError(err));
      setCodeStatus("invalid");
    }
  };

  // Untracked: vault updates arriving while the form is open must not wipe what was typed
  createEffect(() => {
    if (props.store.vaultSetupOpen()) untrack(resetForm);
  });

  /** A pasted S3 API URL fills account, endpoint and bucket. */
  const takeAddress = (text: string): boolean => {
    const parsed = parseR2Address(text);
    if (!parsed) return false;
    if (parsed.accountId) setR2AccountId(parsed.accountId);
    setR2Endpoint(parsed.endpoint ?? "");
    if (parsed.bucket) setR2Bucket(parsed.bucket);
    void refreshBuckets();
    return true;
  };

  let bucketSeq = 0;
  const refreshBuckets = async () => {
    const ak = r2AccessKey().trim();
    const sk = r2SecretKey().trim();
    if (!(r2AccountId().trim() || r2Endpoint().trim()) || (!(ak && sk) && !hasStoredKeys())) return;
    const mine = ++bucketSeq;
    const list = await listR2Buckets({
      vaultId: editing()?.id ?? null,
      accountId: r2AccountId().trim() || null,
      endpoint: r2Endpoint().trim() || null,
      accessKeyId: ak || null,
      secretAccessKey: sk || null,
    }).catch(() => []);
    if (mine === bucketSeq) setBuckets(list);
  };

  const handleTest = async () => {
    setR2Note(t("Testing connection…"));
    try {
      await testVaultR2({
        vaultId: editing()?.id ?? null,
        accountId: r2AccountId().trim() || null,
        endpoint: r2Endpoint().trim() || null,
        bucket: r2Bucket().trim() || null,
        accessKeyId: r2AccessKey().trim() || null,
        secretAccessKey: r2SecretKey().trim() || null,
      });
      setR2Note(t("Connected"));
    } catch (err) {
      setR2Note(translateError(err));
    }
  };

  const handleBrowseFolder = async () => {
    const picked = await pickFolderDialog();
    if (picked) setVaultPath(picked);
  };

  const validate = (): string | null => {
    if (mode() === "r2" || mode() === "github") {
      if (codeStatus() === "invalid") return codeNote() ?? t("Invalid or incomplete setup code. Copy it again.");
      if (codeStatus() === "loading") return t("Checking setup code…");
    }
    if (mode() === "github" && !repoUrl().trim()) return t("GitHub repository URL (or owner/repo) is required.");
    if (mode() === "github" && isMobile() && !token().trim() && !info().has_github_token) {
      return t("A GitHub token is needed to send changes");
    }
    if (mode() === "r2") {
      if (!r2AccountId().trim() && !r2Endpoint().trim()) return t("Enter the Cloudflare R2 Account ID or S3 API URL");
      if (!r2Bucket().trim()) return t("Enter the Cloudflare R2 bucket name");
      if (!hasStoredKeys() && (!r2AccessKey().trim() || !r2SecretKey().trim())) {
        return t("Enter the R2 Access Key ID and Secret Access Key");
      }
      if (history() !== "off") {
        if (!historyRepo().trim()) return t("GitHub repository for the history is required.");
        if (!token().trim() && !info().has_github_token) return t("A GitHub token is needed for the history repository.");
      }
    }
    return null;
  };

  const submit = async (startFromHistory: boolean) => {
    await props.store.runVaultSetup({
      vaultId: editing()?.id ?? null,
      name: name().trim() || null,
      mode: mode(),
      vaultPath: vaultPath().trim() || null,
      githubRepo: mode() === "github" ? repoUrl().trim() : null,
      githubBranch: branch().trim() || "main",
      githubToken: token().trim() || null,
      r2AccountId: mode() === "r2" ? r2AccountId().trim() || null : null,
      r2Endpoint: mode() === "r2" ? r2Endpoint().trim() : null,
      r2Bucket: mode() === "r2" ? r2Bucket().trim() : null,
      r2Prefix: mode() === "r2" ? r2Prefix().trim() || "vault" : null,
      r2AccessKeyId: mode() === "r2" ? r2AccessKey().trim() || null : null,
      r2SecretAccessKey: mode() === "r2" ? r2SecretKey().trim() || null : null,
      historyMode: mode() === "r2" ? history() : null,
      historyRepo: mode() === "r2" && history() !== "off" ? historyRepo().trim() : null,
      historyBranch: historyBranch().trim() || "main",
      historyEveryHours: historyEvery(),
      startFromHistory,
    });
  };

  const handleSubmit = async (e?: Event) => {
    e?.preventDefault();
    if (busy()) return;
    setError(null);
    if (needsConnectStep() && step() === "mode") {
      setStep("connect");
      return;
    }
    const problem = validate();
    if (problem) {
      setError(problem);
      if (mode() === "github") repoInputRef?.focus({ preventScroll: true });
      return;
    }
    if (isMobile()) dismissKeyboard();
    setBusy(true);
    try {
      try {
        await submit(false);
      } catch (err) {
        if (!String(err).includes(HISTORY_REPO_HAS_FILES)) throw err;
        const ok = await confirmDialog(
          t(
            "{repo} already has notes. They become this vault's starting point: the vault folder and everything under the prefix in R2 are replaced with them. Continue?",
            { repo: historyRepo().trim() },
          ),
          t("Start from GitHub"),
        );
        if (!ok) return;
        await submit(true);
      }
      props.store.setVaultSetupOpen(false);
      if (!isMobile()) props.store.focusEditor();
    } catch (err) {
      setError(translateError(err));
    } finally {
      setBusy(false);
    }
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
    if (mode() !== "github" && mode() !== "r2") return editing() ? t("Save") : t("Add Vault");
    return needsConnectStep() && step() === "mode" ? t("Continue") : t("Connect & Sync");
  };

  const renderHeader = () => (
    <div class="nib-setup-header">
      <div class="nib-setup-brand">
        <div class="nib-setup-title">
          {isFirstLaunchRequired() ? t("Welcome to Nib") : editing() ? t("Vault: {name}", { name: editing()!.name }) : t("Add Vault")}
        </div>
      </div>
      <Show when={!isFirstLaunchRequired()}>
        <button type="button" class="nib-icon-btn" title={t("Close")} onClick={closeIfAllowed}>
          <X size={16} />
        </button>
      </Show>
    </div>
  );

  const renderModeCard = (id: VaultMode, icon: JSX.Element, title: string, desc?: string) => (
    <button
      type="button"
      class={`nib-setup-mode-card ${mode() === id ? "is-selected" : ""}`}
      aria-pressed={mode() === id}
      onClick={() => {
        setMode(id);
        setError(null);
      }}
    >
      <div class="nib-setup-mode-icon">{icon}</div>
      <div class="nib-setup-mode-body">
        <div class="nib-setup-mode-title">{title}</div>
        <Show when={desc}><div class="nib-setup-mode-desc">{desc}</div></Show>
      </div>
      <span class="nib-setup-mode-check">
        <Check size={16} />
      </span>
    </button>
  );

  const field = (label: string, input: JSX.Element, small = false) => (
    <label class={`nib-setup-field ${small ? "nib-setup-field-sm" : ""}`}>
      <span>{label}</span>
      {input}
    </label>
  );

  const textInput = (opts: {
    value: () => string;
    set: (v: string) => void;
    placeholder?: string;
    type?: string;
    ref?: (el: HTMLInputElement) => void;
    onPaste?: (e: ClipboardEvent) => void;
    onBlur?: () => void;
    list?: string;
    onKeyDown?: (e: KeyboardEvent) => void;
  }) => (
    <input
      ref={opts.ref}
      class="nib-input nib-setup-input"
      type={opts.type ?? "text"}
      autocapitalize="none"
      autocomplete="off"
      autocorrect="off"
      spellcheck={false}
      placeholder={opts.placeholder}
      value={opts.value()}
      list={opts.list}
      onInput={(e) => opts.set(e.currentTarget.value)}
      onPaste={opts.onPaste}
      onBlur={opts.onBlur}
      onKeyDown={opts.onKeyDown}
    />
  );

  const tokenPlaceholder = () =>
    info().has_github_token ? (info().github_token_preview ?? t("Stored")) : isMobile() ? "github_pat_..." : t("Optional if git is logged in");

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
            <div class="nib-setup-step" ref={modeScrollRef} inert={isMobile() && step() !== "mode"}>
              <Show when={isMobile()}>{renderHeader()}</Show>
              <div class="nib-setup-modes">
                {renderModeCard("r2", <Database size={18} />, t("Cloudflare R2"), t("Optional GitHub history"))}
                {renderModeCard("github", <GitBranch size={18} />, t("GitHub Sync"))}
                <Show when={info().icloud_available}>
                  {renderModeCard("icloud", <Cloud size={18} />, t("iCloud Drive"))}
                </Show>
                {renderModeCard("local", <HardDrive size={18} />, isMobile() ? t("On This iPhone") : t("Local Folder"))}
              </div>
            </div>

            <div class="nib-setup-step" inert={isMobile() && step() !== "connect"}>
              <Show when={isMobile()}>
                <div class="nib-setup-nav">
                  <button type="button" class="nib-icon-btn" aria-label={t("Back")} onClick={goBack}>
                    <ChevronLeft size={22} />
                  </button>
                  <span class="nib-setup-nav-title">{mode() === "r2" ? t("Cloudflare R2") : t("GitHub Sync")}</span>
                </div>
              </Show>

              <div class="nib-setup-fields" ref={connectScrollRef}>
                <Show when={mode() === "r2" || mode() === "github"}>
                  <div class="nib-setup-group">
                    {field(
                      t("Setup code (optional)"),
                      textInput({
                        value: setupCode,
                        set: (text) => void takeSetupCode(text),
                        type: "password",
                        placeholder: "nib-vault:…",
                        onPaste: (e) => {
                          const text = e.clipboardData?.getData("text");
                          if (text == null) return;
                          e.preventDefault();
                          void takeSetupCode(text);
                        },
                      }),
                    )}
                    <Show when={codeNote()}>
                      <span class="nib-setting-hint">{codeNote()}</span>
                    </Show>
                  </div>
                </Show>
                <Show when={!isMobile()}>
                  {field(t("Name"), textInput({ value: name, set: setName, placeholder: t("Folder name") }))}
                </Show>

                <Show when={mode() === "github"}>
                  <div class="nib-setup-group">
                    {field(
                      isMobile() ? t("Repository") : t("GitHub Repository URL"),
                      textInput({
                        value: repoUrl,
                        set: setRepoUrl,
                        placeholder: isMobile() ? t("owner/repo") : "https://github.com/owner/repo",
                        ref: (el) => (repoInputRef = el),
                        onKeyDown: nextOnEnter(() => tokenInputRef),
                      }),
                    )}
                    <div class="nib-setup-row-2">
                      {field(
                        isMobile() ? t("Token") : t("Personal Access Token"),
                        textInput({
                          value: token,
                          set: setToken,
                          type: "password",
                          placeholder: tokenPlaceholder(),
                          ref: (el) => (tokenInputRef = el),
                          onKeyDown: nextOnEnter(() => branchInputRef),
                        }),
                      )}
                      {field(t("Branch"), textInput({ value: branch, set: setBranch, placeholder: "main", ref: (el) => (branchInputRef = el) }), true)}
                    </div>
                  </div>
                </Show>

                <Show when={mode() === "r2"}>
                  <div class="nib-setup-group">
                    {field(
                      t("Account ID or S3 API URL"),
                      textInput({
                        value: () => (r2Endpoint() ? r2Endpoint() : r2AccountId()),
                        set: (v) => {
                          if (!takeAddress(v)) {
                            setR2AccountId(v);
                            setR2Endpoint("");
                          }
                        },
                        placeholder: "https://<account>.r2.cloudflarestorage.com/<bucket>",
                      }),
                    )}
                    <div class="nib-setup-row-2">
                      {field(
                        t("Access Key ID"),
                        textInput({
                          value: r2AccessKey,
                          set: setR2AccessKey,
                          type: "password",
                          placeholder: info().r2_access_key_id_preview && editing() ? info().r2_access_key_id_preview! : t("R2 Access Key ID"),
                          onBlur: () => void refreshBuckets(),
                        }),
                      )}
                      {field(
                        t("Secret Key"),
                        textInput({
                          value: r2SecretKey,
                          set: setR2SecretKey,
                          type: "password",
                          placeholder: hasStoredKeys() ? t("Stored") : t("R2 Secret Access Key"),
                          onBlur: () => void refreshBuckets(),
                        }),
                      )}
                    </div>
                    <div class="nib-setup-row-2">
                      {field(
                        t("Bucket"),
                        textInput({
                          value: r2Bucket,
                          set: setR2Bucket,
                          placeholder: buckets().length ? t("Choose or type") : "nib-vault",
                          list: "nib-r2-buckets",
                        }),
                      )}
                      {field(t("Prefix"), textInput({ value: r2Prefix, set: setR2Prefix, placeholder: "vault" }), true)}
                    </div>
                    <datalist id="nib-r2-buckets">
                      <For each={buckets()}>{(b) => <option value={b} />}</For>
                    </datalist>
                    <div class="nib-setup-inline-actions">
                      <button type="button" class="nib-secondary-btn" onClick={() => void handleTest()}>
                        {t("Test Connection")}
                      </button>
                      <Show when={r2Note()}>
                        <span class="nib-setting-hint">{r2Note()}</span>
                      </Show>
                    </div>
                  </div>

                  <div class="nib-setup-group">
                    <div class="nib-segmented" role="radiogroup" aria-label={t("History")}>
                      <button type="button" class={history() === "off" ? "is-on" : ""} onClick={() => setHistory("off")}>
                        {t("R2 only")}
                      </button>
                      <button
                        type="button"
                        class={history() !== "off" ? "is-on" : ""}
                        onClick={() => setHistory(history() === "off" ? "periodic" : history())}
                      >
                        {t("R2 + GitHub history")}
                      </button>
                    </div>
                    <Show when={history() !== "off"}>
                      {field(t("History repository"), textInput({ value: historyRepo, set: setHistoryRepo, placeholder: "owner/repo" }))}
                      <div class="nib-setup-row-2">
                        {field(t("Personal Access Token"), textInput({ value: token, set: setToken, type: "password", placeholder: tokenPlaceholder() }))}
                        {field(t("Branch"), textInput({ value: historyBranch, set: setHistoryBranch, placeholder: "main" }), true)}
                      </div>
                      <div class="nib-setup-row-2">
                        {field(
                          t("Save history"),
                          <select
                            class="nib-input nib-setup-input"
                            value={history()}
                            onChange={(e) => setHistory(e.currentTarget.value as HistoryChoice)}
                          >
                            <option value="periodic">{t("Automatically")}</option>
                            <option value="manual">{t("When I ask")}</option>
                          </select>,
                        )}
                        <Show when={history() === "periodic"}>
                          {field(
                            t("Every (hours)"),
                            <input
                              class="nib-input nib-setup-input"
                              type="number"
                              min="1"
                              value={historyEvery()}
                              onInput={(e) => setHistoryEvery(Math.min(4294967295, Math.max(1, Math.trunc(Number(e.currentTarget.value)) || 24)))}
                            />,
                            true,
                          )}
                        </Show>
                      </div>
                      <div class="nib-setting-hint">
                        {t("If R2 is empty, GitHub history replaces this folder. Existing R2 notes are kept.")}
                      </div>
                    </Show>
                  </div>
                </Show>

                <Show when={!isMobile() && mode() !== "icloud"}>
                  {field(
                    t("Local Folder"),
                    <div class="nib-setup-path-row">
                      {textInput({ value: vaultPath, set: setVaultPath, placeholder: info().suggested_local_path })}
                      <button type="button" class="nib-secondary-btn" title={t("Choose Folder")} onClick={() => void handleBrowseFolder()}>
                        <FolderOpen size={14} />
                      </button>
                    </div>,
                  )}
                </Show>

                <Show when={!isMobile() && mode() === "icloud"}>
                  <div class="nib-setup-info-box">
                    {t("Vault folder:")} <code>{info().suggested_icloud_path}</code>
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
                <button type="button" class="nib-secondary-btn" disabled={busy()} onClick={closeIfAllowed}>
                  {t("Cancel")}
                </button>
              </Show>
              <button
                type="submit"
                class="nib-primary-btn nib-setup-submit"
                disabled={busy() || ((mode() === "r2" || mode() === "github") && codeStatus() === "loading") || (mode() === "icloud" && !info().icloud_available)}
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
