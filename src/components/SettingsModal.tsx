import {
  Code2,
  FolderOpen,
  FolderTree,
  GitBranch,
  Image as ImageIcon,
  Keyboard,
  Layout,
  Puzzle,
  RefreshCw,
  Search,
  Sliders,
  Smartphone,
  X,
} from "lucide-solid";
import ModalDragStrip from "./ModalDragStrip";
import { For, Show, createEffect, createMemo, createSignal, untrack } from "solid-js";
import { ContainerSettings, containerSettingsText } from "../containers/ContainerSettings";
import { LANGUAGES, language, t } from "../i18n";
import { describeSync, translateError } from "../i18n/messages";
import { KeymapSettings, keymapMatches } from "../keymap/KeymapSettings";
import type { KeyScope } from "../keymap/resolve";
import {
  DEFAULT_CONFIG,
  confirmDialog,
  pickFolderDialog,
  saveVaultStorageSettings,
  scanVaultLocalImages,
  suggestDirectories,
  testR2Connection,
  type AppConfig,
  type LocalImageSummary,
  type StatusBarAlign,
  type StatusBarItemConfig,
  type StatusBarVisibility,
  type VaultMode,
} from "../state/ipc";
import { PluginSettings } from "../plugins/sandbox/PluginSettings";
import type { PluginManager } from "../plugins/sandbox/manager";
import { MobileSettings } from "../mobile/MobileSettings";
import type { WindowStore } from "../state/store";
import { createBottomSheetDrag } from "../utils/bottomSheetDrag";
import { formatShortcutInline } from "../utils/keybinds";
import { isMobileUI } from "../utils/longPress";
import { createPresence } from "../utils/presence";
import { STATUSBAR_ITEM_META } from "./StatusBar";

type SectionId = "general" | "sync" | "ui" | "editor" | "mobile" | "containers" | "plugins" | "storage" | "keybinds";

const FONT_PRESETS: Array<{ label: string; value: string }> = [
  {
    label: "Obsidian Default (SF Pro / System Sans)",
    value:
      "ui-sans-serif, -apple-system, BlinkMacSystemFont, system-ui, 'Hiragino Sans', 'Hiragino Kaku Gothic ProN', 'Segoe UI', Roboto, 'Inter', sans-serif",
  },
  {
    label: "Inter + Hiragino Sans",
    value:
      "'Inter Variable', 'Inter', -apple-system, BlinkMacSystemFont, 'Hiragino Sans', 'Hiragino Kaku Gothic ProN', 'Yu Gothic UI', 'Segoe UI', sans-serif",
  },
  {
    label: "Editorial Serif (Georgia / Hiragino Mincho)",
    value: "Georgia, 'Hiragino Mincho ProN', 'Yu Mincho', 'Times New Roman', serif",
  },
  {
    label: "Monospace (SF Mono / Menlo)",
    value: "ui-monospace, SFMono-Regular, 'SF Mono', Menlo, Consolas, monospace",
  },
];

const MONO_PRESETS: Array<{ label: string; value: string }> = [
  {
    label: "Obsidian Default (SF Mono / Menlo)",
    value: "ui-monospace, SFMono-Regular, 'SF Mono', Menlo, Consolas, monospace",
  },
  {
    label: "JetBrains Mono",
    value:
      "'JetBrains Mono Variable', 'JetBrains Mono', ui-monospace, 'SF Mono', Menlo, Consolas, monospace",
  },
  {
    label: "System Monospace",
    value: "ui-monospace, monospace",
  },
];

const SECTIONS: Array<{ id: SectionId; label: string; keywords: string }> = [
  { id: "general", label: "General", keywords: "general language theme light dark system animations motion transition startup empty last tab directory panel resize step" },
  { id: "sync", label: "Vault & Sync", keywords: "vault sync git github icloud local repo url token pat branch interval commit message startup" },
  { id: "ui", label: "UI", keywords: "ui tabbar topbar statusbar status bar hover command hidden align order left center right sidebar search render vim window settings visibility" },
  { id: "editor", label: "Editor", keywords: "editor vim render rich minimal raw frontmatter properties font family mono size line numbers relative absolute width centered full auto save" },
  { id: "mobile", label: "Phone", keywords: "phone mobile toolbar panel right" },
  { id: "containers", label: "Containers", keywords: "containers" },
  { id: "plugins", label: "Plugins", keywords: "plugins extensions" },
  { id: "storage", label: "Images", keywords: "image storage folder webp quality cloudflare r2 bucket key trash" },
  { id: "keybinds", label: "Keybinds", keywords: "keybind keybinding hotkey shortcut command mac windows" },
];

const MOBILE_SECTIONS = new Set<SectionId>(["general", "sync", "mobile", "editor", "containers", "plugins", "storage"]);

export function SettingsModal(props: { store: WindowStore; plugins: PluginManager }) {
  let searchInputRef: HTMLInputElement | undefined;
  let bodyRef: HTMLDivElement | undefined;
  let sheetRef: HTMLDivElement | undefined;
  let backdropRef: HTMLDivElement | undefined;

  const [draft, setDraft] = createSignal<AppConfig>(structuredClone(props.store.config()));
  const [activeSection, setActiveSection] = createSignal<SectionId>("general");
  const [search, setSearch] = createSignal("");
  const [pane, setPane] = createSignal<"nav" | "items">("nav");
  const [focusedRowIdx, setFocusedRowIdx] = createSignal(0);

  // Directory autocomplete state
  const [dirSuggestions, setDirSuggestions] = createSignal<string[]>([]);
  const [dirDropdownOpen, setDirDropdownOpen] = createSignal(false);
  const [dirSelectedIdx, setDirSelectedIdx] = createSignal(0);

  const [r2AccessKey, setR2AccessKey] = createSignal("");
  const [r2SecretKey, setR2SecretKey] = createSignal("");
  const [credMessage, setCredMessage] = createSignal<string | null>(null);
  const [r2Busy, setR2Busy] = createSignal(false);
  const [localImages, setLocalImages] = createSignal<LocalImageSummary | null>(null);
  const [migrateMsg, setMigrateMsg] = createSignal<string | null>(null);
  const [keyScope, setKeyScope] = createSignal<KeyScope | null>(null);

  // Device-local Vault & Sync draft state (stored in state.json / credentials.json, never in config.toml)
  const [vaultMode, setVaultMode] = createSignal<VaultMode>("local");
  const [vaultPathDraft, setVaultPathDraft] = createSignal("");
  const [githubRepoDraft, setGithubRepoDraft] = createSignal("");
  const [githubBranchDraft, setGithubBranchDraft] = createSignal("main");
  const [githubTokenDraft, setGithubTokenDraft] = createSignal("");
  const [syncIntervalDraft, setSyncIntervalDraft] = createSignal(5);
  const [syncOnStartupDraft, setSyncOnStartupDraft] = createSignal(true);
  const [commitTemplateDraft, setCommitTemplateDraft] = createSignal("sync: {{date}} ({{device}})");
  const [vaultStatusMsg, setVaultStatusMsg] = createSignal<string | null>(null);
  const [vaultBusy, setVaultBusy] = createSignal(false);
  // Cloudflare R2 vault draft & optional scheduled GitHub backup
  const [r2VaultAccountIdDraft, setR2VaultAccountIdDraft] = createSignal("");
  const [r2VaultBucketDraft, setR2VaultBucketDraft] = createSignal("");
  const [r2VaultPrefixDraft, setR2VaultPrefixDraft] = createSignal("vault");
  const [r2VaultAccessKeyDraft, setR2VaultAccessKeyDraft] = createSignal("");
  const [r2VaultSecretKeyDraft, setR2VaultSecretKeyDraft] = createSignal("");
  const [r2BackupEnabledDraft, setR2BackupEnabledDraft] = createSignal(false);
  const [r2BackupRepoDraft, setR2BackupRepoDraft] = createSignal("");
  const [r2BackupBranchDraft, setR2BackupBranchDraft] = createSignal("main");
  const [r2BackupTokenDraft, setR2BackupTokenDraft] = createSignal("");
  const [r2BackupFreqDraft, setR2BackupFreqDraft] = createSignal<"daily" | "weekly" | "monthly">("daily");
  const [r2BackupHourDraft, setR2BackupHourDraft] = createSignal(3);
  const [r2BackupWeekdayDraft, setR2BackupWeekdayDraft] = createSignal(0);
  const [r2BackupDayDraft, setR2BackupDayDraft] = createSignal(1);
  const [r2BackupConfirmWipe, setR2BackupConfirmWipe] = createSignal(false);
  const [r2BackupForceReinit, setR2BackupForceReinit] = createSignal(false);
  const [r2BackupBusy, setR2BackupBusy] = createSignal(false);
  const [r2BackupMsg, setR2BackupMsg] = createSignal<string | null>(null);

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
  const localTzOffsetMin = () => -new Date().getTimezoneOffset();
  const formatUtcOffsetLabel = (offsetMin: number) => {
    const sign = offsetMin >= 0 ? "+" : "-";
    const abs = Math.abs(offsetMin);
    return `UTC${sign}${String(Math.floor(abs / 60)).padStart(2, "0")}:${String(abs % 60).padStart(2, "0")}`;
  };

  createEffect(() => {
    if (props.store.settingsOpen()) {
      // Only the open flag and the target are dependencies. Everything below reads config, vault
      // info and more: tracking those re-ran this effect, reset the draft and made the window flicker
      const { section, container } = props.store.settingsTarget();
      untrack(() => {
      setDraft(structuredClone(props.store.config()));
      const start = container ? "containers" : SECTIONS.find((s) => s.id === section)?.id;
      if (start) setActiveSection(start);
      setSearch("");
      setPane("nav");
      setFocusedRowIdx(0);
      setDirDropdownOpen(false);
      setKeyScope(null);
      setR2AccessKey("");
      setR2SecretKey("");
      setCredMessage(null);
      setR2Busy(false);
      setMigrateMsg(null);
      setVaultStatusMsg(null);
      setGithubTokenDraft("");
      setR2VaultAccessKeyDraft("");
      setR2VaultSecretKeyDraft("");
      setR2BackupTokenDraft("");
      setR2BackupConfirmWipe(false);
      setR2BackupForceReinit(false);
      setR2BackupMsg(null);
      void props.store.refreshR2CredsStatus();
      void props.store.refreshTrashCount();
      refreshLocalImages();
      void props.store.refreshVaultInfo().then((info) => {
        const m =
          info.state.mode === "github" ||
          info.state.mode === "r2" ||
          info.state.mode === "icloud" ||
          info.state.mode === "local"
            ? info.state.mode
            : "local";
        const storage = props.store.config().storage;
        setVaultMode(m);
        setVaultPathDraft(info.state.vault_path ?? "");
        setGithubRepoDraft(info.state.github_repo ?? "");
        setGithubBranchDraft(info.state.github_branch || "main");
        setSyncIntervalDraft(info.state.sync_interval_min ?? 5);
        setSyncOnStartupDraft(info.state.sync_on_startup ?? true);
        setCommitTemplateDraft(info.state.commit_message_template || "sync: {{date}} ({{device}})");
        setR2VaultAccountIdDraft(info.state.r2_account_id ?? storage.r2_account_id ?? "");
        setR2VaultBucketDraft(info.state.r2_bucket ?? storage.r2_bucket ?? "");
        setR2VaultPrefixDraft(info.state.r2_prefix || "vault");
        setR2BackupEnabledDraft(Boolean(info.state.r2_github_backup_enabled));
        setR2BackupRepoDraft(info.state.r2_github_repo ?? "");
        setR2BackupBranchDraft(info.state.r2_github_branch || "main");
        setR2BackupFreqDraft(
          info.state.r2_backup_frequency === "weekly" || info.state.r2_backup_frequency === "monthly"
            ? info.state.r2_backup_frequency
            : "daily",
        );
        setR2BackupHourDraft(
          Number.isFinite(info.state.r2_backup_hour) ? info.state.r2_backup_hour : 3,
        );
        setR2BackupWeekdayDraft(
          Number.isFinite(info.state.r2_backup_weekday) ? info.state.r2_backup_weekday : 0,
        );
        setR2BackupDayDraft(
          info.state.r2_backup_day >= 1 && info.state.r2_backup_day <= 28
            ? info.state.r2_backup_day
            : 1,
        );
      });
      if (typeof window === "undefined" || window.innerWidth > 768) {
        queueMicrotask(() => searchInputRef?.focus());
      }
      });
    }
  });

  const isMobileSettings = () => props.store.isMobile() || isMobileUI();
  const presence = createPresence(() => props.store.settingsOpen());
  let pressedBackdrop = false;

  const sheetDrag = createBottomSheetDrag(() => sheetRef, {
    onDismiss: () => {
      props.store.setSettingsOpen(false);
      if (!isMobileSettings()) props.store.focusEditor();
    },
    getScrollEl: () => bodyRef,
    getBackdropEl: () => backdropRef,
    isDisabled: () => !isMobileSettings(),
  });

  const visibleSections = createMemo(() => {
    const mobile = isMobileSettings();
    return mobile
      ? SECTIONS.filter((s) => MOBILE_SECTIONS.has(s.id))
      : SECTIONS.filter((s) => s.id !== "mobile");
  });

  const qLower = () => search().trim().toLowerCase();
  const isSearching = () => qLower().length > 0;
  const rowMatches = (text: string) => isSearching() && text.toLowerCase().includes(qLower());
  const closeWindowKeys = () => formatShortcutInline(props.store.keymap.keyOf("nib:close-window"));

  const matchingSections = createMemo(() => {
    const q = qLower();
    const base = visibleSections();
    if (!q) return base;
    return base.filter((s) => {
      if (s.label.toLowerCase().includes(q) || s.keywords.includes(q)) return true;
      if (s.id === "containers") return containerSettingsText().includes(q);
      if (s.id === "keybinds") return keymapMatches(draft(), q);
      return false;
    });
  });

  createEffect(() => {
    const list = matchingSections();
    if (list.length > 0 && !list.some((s) => s.id === activeSection())) {
      setActiveSection(list[0].id);
    }
  });

  const showSection = (id: SectionId) =>
    isSearching() ? matchingSections().some((s) => s.id === id) : activeSection() === id;

  const getSettingRows = (): HTMLElement[] => {
    if (!bodyRef) return [];
    return Array.from(bodyRef.querySelectorAll<HTMLElement>("[data-setting-row]"));
  };

  // Highlight focused row visually & scroll into view when in `items` pane
  createEffect(() => {
    const inItems = pane() === "items";
    const idx = focusedRowIdx();
    activeSection();
    search();
    queueMicrotask(() => {
      const rows = getSettingRows();
      rows.forEach((el, i) => {
        if (inItems && i === idx) {
          el.classList.add("is-kb-focus");
          el.scrollIntoView({ block: "nearest" });
        } else {
          el.classList.remove("is-kb-focus");
        }
      });
    });
  });

  // Auto-scroll first search match into view while typing in search
  createEffect(() => {
    if (!isSearching()) return;
    search();
    queueMicrotask(() => {
      const firstMatch = bodyRef?.querySelector<HTMLElement>(".is-search-match");
      firstMatch?.scrollIntoView({ block: "nearest" });
    });
  });

  const updateDirSuggestions = async (val: string) => {
    const list = await suggestDirectories(val);
    setDirSuggestions(list);
    setDirSelectedIdx(0);
    setDirDropdownOpen(list.length > 0);
  };

  const applyDirSuggestion = (dir: string) => {
    setDraft((p) => ({ ...p, default_directory: dir }));
    void updateDirSuggestions(dir);
  };

  const handleSave = async () => {
    await props.store.updateConfig(draft());
    const ak = r2AccessKey().trim() || r2VaultAccessKeyDraft().trim() || null;
    const sk = r2SecretKey().trim() || r2VaultSecretKeyDraft().trim() || null;
    if (ak || sk) {
      await props.store.saveR2Creds(ak, sk);
    }
    await props.store.saveVaultSyncSettings({
      syncIntervalMin: Math.max(0, Number(syncIntervalDraft()) || 0),
      syncOnStartup: syncOnStartupDraft(),
      commitMessageTemplate: commitTemplateDraft().trim() || "sync: {{date}} ({{device}})",
      githubBranch: githubBranchDraft().trim() || "main",
      githubToken: githubTokenDraft().trim() || null,
    });
    props.store.setSettingsOpen(false);
    props.store.focusEditor();
  };

  const applyR2VaultSetup = async () => {
    const res = await props.store.runVaultSetup({
      mode: "r2",
      vaultPath: vaultPathDraft().trim() || null,
      r2AccountId: r2VaultAccountIdDraft().trim(),
      r2Bucket: r2VaultBucketDraft().trim(),
      r2Prefix: r2VaultPrefixDraft().trim() || "vault",
      r2AccessKeyId: r2VaultAccessKeyDraft().trim() || null,
      r2SecretAccessKey: r2VaultSecretKeyDraft().trim() || null,
      syncIntervalMin: Math.max(0, Number(syncIntervalDraft()) || 0),
      syncOnStartup: syncOnStartupDraft(),
      commitMessageTemplate: commitTemplateDraft().trim() || "sync: {{date}} ({{device}})",
    });
    setVaultPathDraft(res.info.state.vault_path ?? "");
    setR2VaultAccountIdDraft(res.info.state.r2_account_id ?? r2VaultAccountIdDraft());
    setR2VaultBucketDraft(res.info.state.r2_bucket ?? r2VaultBucketDraft());
    setR2VaultPrefixDraft(res.info.state.r2_prefix || "vault");
    setR2VaultAccessKeyDraft("");
    setR2VaultSecretKeyDraft("");
    return res;
  };

  const handleApplyVault = async () => {
    if (vaultBusy()) return;
    setVaultBusy(true);
    setVaultStatusMsg(null);
    try {
      const res =
        vaultMode() === "r2"
          ? await applyR2VaultSetup()
          : await props.store.runVaultSetup({
              mode: vaultMode(),
              vaultPath: vaultPathDraft().trim() || null,
              githubRepo: vaultMode() === "github" ? githubRepoDraft().trim() : null,
              githubBranch: githubBranchDraft().trim() || "main",
              githubToken: githubTokenDraft().trim() || null,
              syncIntervalMin: Math.max(0, Number(syncIntervalDraft()) || 0),
              syncOnStartup: syncOnStartupDraft(),
              commitMessageTemplate: commitTemplateDraft().trim() || "sync: {{date}} ({{device}})",
            });
      setVaultPathDraft(res.info.state.vault_path ?? "");
      setGithubRepoDraft(res.info.state.github_repo ?? "");
      setGithubTokenDraft("");
      setVaultStatusMsg(
        res.sync_result ? describeSync(res.sync_result) : t("Vault is ready"),
      );
    } catch (err) {
      setVaultStatusMsg(translateError(err));
    } finally {
      setVaultBusy(false);
    }
  };

  const r2VaultFieldsReady = () => {
    const info = props.store.vaultInfo();
    const creds = props.store.r2CredsStatus();
    const hasAk = Boolean(
      r2VaultAccessKeyDraft().trim() || info.r2_access_key_id_preview || creds.has_access_key_id,
    );
    const hasSk = Boolean(
      r2VaultSecretKeyDraft().trim() || info.has_r2_secret_key || creds.has_secret_access_key,
    );
    return Boolean(r2VaultAccountIdDraft().trim() && r2VaultBucketDraft().trim() && hasAk && hasSk);
  };

  const r2BackupNeedsInit = () => {
    const st = props.store.vaultInfo().state;
    if (!st.r2_github_initialized || r2BackupForceReinit()) return true;
    const norm = (s: string) => s.trim().replace(/^https?:\/\/github\.com\//i, "").replace(/\.git$/i, "").toLowerCase();
    return (
      norm(r2BackupRepoDraft()) !== norm(st.r2_github_repo ?? "") ||
      (r2BackupBranchDraft().trim() || "main") !== (st.r2_github_branch || "main")
    );
  };

  const handleTestVaultR2 = async () => {
    if (vaultBusy()) return;
    setVaultBusy(true);
    setVaultStatusMsg(t("Testing connection…"));
    try {
      await testR2Connection({
        rootDir: props.store.rootDir(),
        accountId: r2VaultAccountIdDraft().trim() || null,
        bucket: r2VaultBucketDraft().trim() || null,
        accessKeyId: r2VaultAccessKeyDraft().trim() || null,
        secretAccessKey: r2VaultSecretKeyDraft().trim() || null,
      });
      setVaultStatusMsg(t("R2 connection succeeded"));
    } catch (err) {
      setVaultStatusMsg(translateError(err));
    } finally {
      setVaultBusy(false);
    }
  };

  const handleInitR2GithubBackup = async () => {
    if (r2BackupBusy()) return;
    setR2BackupMsg(null);
    if (!r2BackupRepoDraft().trim()) {
      setR2BackupMsg(t("GitHub repository URL (or owner/repo) is required."));
      return;
    }
    if (!r2BackupTokenDraft().trim() && !props.store.vaultInfo().has_github_token) {
      setR2BackupMsg(t("A GitHub token is needed to send changes"));
      return;
    }
    if (!r2BackupConfirmWipe()) {
      setR2BackupMsg(t("Confirm that existing R2 data can be overwritten before linking GitHub."));
      return;
    }
    const ok = await confirmDialog(
      t(
        "Linking GitHub will delete all existing data currently in this R2 vault and initialize R2 from the GitHub repository. If the repository is empty, R2 will also become empty. Continue?",
      ),
      t("Initialize R2 from GitHub"),
    );
    if (!ok) return;

    setR2BackupBusy(true);
    try {
      const st = props.store.vaultInfo().state;
      if (st.mode !== "r2" || !st.initialized) {
        await applyR2VaultSetup();
      }
      const res = await props.store.linkR2GithubBackup({
        githubRepo: r2BackupRepoDraft().trim(),
        githubBranch: r2BackupBranchDraft().trim() || "main",
        githubToken: r2BackupTokenDraft().trim() || null,
        frequency: r2BackupFreqDraft(),
        hour: r2BackupHourDraft(),
        weekday: r2BackupWeekdayDraft(),
        day: r2BackupDayDraft(),
        tzOffsetMin: localTzOffsetMin(),
        confirmedWipe: true,
      });
      setR2BackupTokenDraft("");
      setR2BackupConfirmWipe(false);
      setR2BackupForceReinit(false);
      setR2BackupMsg(
        res.result.secrets_warning
          ? translateError(res.result.secrets_warning)
          : res.result.repo_was_empty
            ? t("Initialized empty R2 vault from GitHub")
            : t("Initialized R2 from GitHub ({count} files)", {
                count: res.result.seeded_r2_objects,
              }),
      );
    } catch (err) {
      setR2BackupMsg(translateError(err));
    } finally {
      setR2BackupBusy(false);
    }
  };

  const handleUpdateR2BackupSchedule = async () => {
    if (r2BackupBusy()) return;
    setR2BackupBusy(true);
    setR2BackupMsg(null);
    try {
      const res = await props.store.saveR2GithubBackupSchedule({
        frequency: r2BackupFreqDraft(),
        hour: r2BackupHourDraft(),
        weekday: r2BackupWeekdayDraft(),
        day: r2BackupDayDraft(),
        tzOffsetMin: localTzOffsetMin(),
        githubToken: r2BackupTokenDraft().trim() || null,
      });
      setR2BackupTokenDraft("");
      setR2BackupMsg(
        res.secrets_warning ? res.secrets_warning : t("Backup schedule updated"),
      );
    } catch (err) {
      setR2BackupMsg(translateError(err));
    } finally {
      setR2BackupBusy(false);
    }
  };

  const handleRunR2BackupNow = async () => {
    if (r2BackupBusy()) return;
    setR2BackupBusy(true);
    setR2BackupMsg(null);
    try {
      await props.store.runR2GithubBackupNow();
      setR2BackupMsg(t("GitHub Actions backup triggered"));
    } catch (err) {
      setR2BackupMsg(translateError(err));
    } finally {
      setR2BackupBusy(false);
    }
  };

  const handleDisableR2Backup = async () => {
    if (r2BackupBusy()) return;
    setR2BackupBusy(true);
    try {
      await props.store.turnOffR2GithubBackup();
      setR2BackupEnabledDraft(false);
      setR2BackupMsg(t("GitHub backup disabled"));
    } catch (err) {
      setR2BackupMsg(translateError(err));
    } finally {
      setR2BackupBusy(false);
    }
  };

  const handleClearGithubToken = async () => {
    await props.store.clearGithubPat();
    setGithubTokenDraft("");
    setVaultStatusMsg(t("Token cleared"));
  };

  const handleBrowseVaultPath = async () => {
    const picked = await pickFolderDialog();
    if (picked) setVaultPathDraft(picked);
  };

  const refreshLocalImages = () => {
    const dir = props.store.rootDir();
    if (!dir) {
      setLocalImages(null);
      return;
    }
    void scanVaultLocalImages(dir)
      .then(setLocalImages)
      .catch(() => setLocalImages(null));
  };

  const formatBytes = (bytes: number): string => {
    if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    if (bytes >= 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
    return `${bytes} B`;
  };

  const handleSaveCredsOnly = async () => {
    await props.store.saveR2Creds(r2AccessKey().trim() || null, r2SecretKey().trim() || null);
    setR2AccessKey("");
    setR2SecretKey("");
    setCredMessage(t("Saved locally"));
  };

  const handleClearCreds = async () => {
    await props.store.clearR2Creds();
    setCredMessage(t("Cleared"));
  };

  const handleTestR2 = async () => {
    if (r2Busy()) return;
    setR2Busy(true);
    setCredMessage(t("Testing connection…"));
    try {
      await testR2Connection({
        rootDir: props.store.rootDir(),
        accountId: draft().storage.r2_account_id ?? null,
        bucket: draft().storage.r2_bucket ?? null,
        endpoint: draft().storage.r2_endpoint ?? null,
        accessKeyId: r2AccessKey().trim() || null,
        secretAccessKey: r2SecretKey().trim() || null,
      });
      setCredMessage(t("R2 connection succeeded"));
    } catch (err) {
      setCredMessage(translateError(err));
    } finally {
      setR2Busy(false);
    }
  };

  const handleSaveVaultStorage = async () => {
    const dir = props.store.rootDir();
    if (!dir || r2Busy()) return;
    setR2Busy(true);
    try {
      await saveVaultStorageSettings(dir, draft().storage);
      setMigrateMsg(t("Saved bucket settings to .nib/config.toml"));
    } catch (err) {
      setMigrateMsg(translateError(err));
    } finally {
      setR2Busy(false);
    }
  };

  const handleOffloadToR2 = async () => {
    const dir = props.store.rootDir();
    const summary = localImages();
    if (!dir || !summary || summary.image_count === 0 || r2Busy()) return;
    const ok = await confirmDialog(
      t("Upload {count} local images ({size}) to Cloudflare R2 and replace links in {notes} notes?", {
        count: summary.image_count,
        size: formatBytes(summary.total_bytes),
        notes: summary.note_count,
      }),
      t("Move to R2"),
    );
    if (!ok) return;

    setR2Busy(true);
    setMigrateMsg(t("Moving images to R2…"));
    try {
      await props.store.updateConfig(draft());
      if (r2AccessKey().trim() || r2SecretKey().trim()) {
        await props.store.saveR2Creds(r2AccessKey().trim() || null, r2SecretKey().trim() || null);
        setR2AccessKey("");
        setR2SecretKey("");
      }
      const res = await props.store.offloadLocalImagesToR2(true);
      refreshLocalImages();
      if (res) {
        if (res.errors.length > 0 && res.uploaded === 0) {
          setMigrateMsg(translateError(res.errors[0]));
        } else if (res.errors.length > 0) {
          setMigrateMsg(
            t("Moved {uploaded} images ({notes} notes); {failed} failed", {
              uploaded: res.uploaded,
              notes: res.notes_updated,
              failed: res.errors.length,
            }),
          );
        } else {
          setMigrateMsg(
            t("Moved {uploaded} images across {notes} notes", {
              uploaded: res.uploaded,
              notes: res.notes_updated,
            }),
          );
        }
      }
    } catch (err) {
      setMigrateMsg(translateError(err));
    } finally {
      setR2Busy(false);
    }
  };

  const getDraftStatusBarItems = (): StatusBarItemConfig[] =>
    draft().statusbar?.items?.length
      ? draft().statusbar.items
      : structuredClone(DEFAULT_CONFIG.statusbar.items);

  const updateStatusBarVisibility = (vis: StatusBarVisibility) => {
    setDraft((prev) => ({
      ...prev,
      ui: { ...prev.ui, show_statusbar: vis !== "hidden" },
      statusbar: {
        ...(prev.statusbar ?? structuredClone(DEFAULT_CONFIG.statusbar)),
        visibility: vis,
      },
    }));
  };

  const patchStatusBarItem = (id: string, patch: Partial<StatusBarItemConfig>) => {
    setDraft((prev) => {
      const items = (prev.statusbar?.items ?? DEFAULT_CONFIG.statusbar.items).map((it) =>
        it.id === id ? { ...it, ...patch } : it,
      );
      return {
        ...prev,
        statusbar: {
          ...(prev.statusbar ?? structuredClone(DEFAULT_CONFIG.statusbar)),
          items,
        },
      };
    });
  };

  const [draggingSbId, setDraggingSbId] = createSignal<string | null>(null);
  const [sbDragY, setSbDragY] = createSignal(0);
  let sbListRef: HTMLDivElement | undefined;

  const moveStatusBarItem = (idx: number, delta: -1 | 1) => {
    setDraft((prev) => {
      const items = [...(prev.statusbar?.items ?? DEFAULT_CONFIG.statusbar.items)];
      const targetIdx = idx + delta;
      if (targetIdx < 0 || targetIdx >= items.length) return prev;
      const [moved] = items.splice(idx, 1);
      items.splice(targetIdx, 0, moved);
      return {
        ...prev,
        statusbar: {
          ...(prev.statusbar ?? structuredClone(DEFAULT_CONFIG.statusbar)),
          items,
        },
      };
    });
  };

  const startStatusBarDrag = (itemId: string, e: PointerEvent) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    e.preventDefault();
    e.stopPropagation();

    const handle = e.currentTarget as HTMLElement;
    try {
      handle.setPointerCapture(e.pointerId);
    } catch {
      // Ignore capture failures
    }

    let anchorY = e.clientY;
    setDraggingSbId(itemId);
    setSbDragY(0);

    const onMove = (ev: PointerEvent) => {
      if (!sbListRef) return;
      const rows = Array.from(
        sbListRef.querySelectorAll<HTMLElement>("[data-sb-item-id]"),
      );
      const curIdx = rows.findIndex((el) => el.dataset.sbItemId === itemId);
      if (curIdx === -1) return;

      const dy = ev.clientY - anchorY;
      const curRect = rows[curIdx].getBoundingClientRect();

      if (dy < 0 && curIdx > 0) {
        const prevRect = rows[curIdx - 1].getBoundingClientRect();
        if (ev.clientY < prevRect.top + prevRect.height * 0.55) {
          const step = curRect.top - prevRect.top;
          moveStatusBarItem(curIdx, -1);
          anchorY -= step;
          setSbDragY(ev.clientY - anchorY);
          return;
        }
      } else if (dy > 0 && curIdx < rows.length - 1) {
        const nextRect = rows[curIdx + 1].getBoundingClientRect();
        if (ev.clientY > nextRect.top + nextRect.height * 0.45) {
          const step = nextRect.top - curRect.top;
          moveStatusBarItem(curIdx, 1);
          anchorY += step;
          setSbDragY(ev.clientY - anchorY);
          return;
        }
      }

      // Gently auto-scroll the settings modal body when dragging near viewport edges
      if (bodyRef) {
        const bodyRect = bodyRef.getBoundingClientRect();
        if (ev.clientY < bodyRect.top + 36) {
          bodyRef.scrollTop -= 8;
        } else if (ev.clientY > bodyRect.bottom - 36) {
          bodyRef.scrollTop += 8;
        }
      }

      setSbDragY(ev.clientY - anchorY);
    };

    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      setDraggingSbId(null);
      setSbDragY(0);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  const resetStatusBarItems = () => {
    setDraft((prev) => ({
      ...prev,
      ui: { ...prev.ui, show_statusbar: true },
      statusbar: structuredClone(DEFAULT_CONFIG.statusbar),
    }));
  };

  const handleKeyDown = (e: KeyboardEvent) => {
    const activeEl = document.activeElement as HTMLElement | null;
    const inSearch = activeEl === searchInputRef;
    const inRowControl = Boolean(
      activeEl &&
        !inSearch &&
        (activeEl.tagName === "INPUT" || activeEl.tagName === "SELECT"),
    );

    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      e.stopPropagation();
      void handleSave();
      return;
    }

    // If typing inside a setting row's input/select, Esc returns to row-focus mode
    if (inRowControl) {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setDirDropdownOpen(false);
        activeEl?.blur();
        bodyRef?.focus();
      }
      return;
    }

    // Ctrl+L moves focus into Right Pane setting items
    if (pane() === "nav" && e.ctrlKey && e.key === "l") {
      e.preventDefault();
      const rows = getSettingRows();
      if (rows.length > 0) {
        const matchIdx = rows.findIndex((r) => r.classList.contains("is-search-match"));
        setFocusedRowIdx(matchIdx >= 0 ? matchIdx : 0);
        setPane("items");
        searchInputRef?.blur();
        bodyRef?.focus();
      }
      return;
    }

    if (pane() === "nav") {
      if (e.key === "Escape") {
        e.preventDefault();
        if (search().length > 0) {
          setSearch("");
        } else {
          props.store.setSettingsOpen(false);
          props.store.focusEditor();
        }
        return;
      }
      const list = matchingSections();
      if (list.length === 0) return;
      if ((e.ctrlKey && e.key === "n") || e.key === "ArrowDown") {
        e.preventDefault();
        const idx = list.findIndex((s) => s.id === activeSection());
        setActiveSection(list[(idx + 1) % list.length].id);
      } else if ((e.ctrlKey && e.key === "p") || e.key === "ArrowUp") {
        e.preventDefault();
        const idx = list.findIndex((s) => s.id === activeSection());
        setActiveSection(list[(idx - 1 + list.length) % list.length].id);
      }
      return;
    }

    // Inside Right Pane (`items` keyboard mode)
    const rows = getSettingRows();
    if (e.key === "Escape" || (e.ctrlKey && e.key === "h")) {
      e.preventDefault();
      setPane("nav");
      searchInputRef?.focus();
      return;
    }
    if (rows.length === 0) return;

    if ((e.ctrlKey && e.key === "n") || e.key === "ArrowDown" || (!e.ctrlKey && e.key === "j")) {
      e.preventDefault();
      setFocusedRowIdx((i) => (i + 1) % rows.length);
      return;
    }
    if ((e.ctrlKey && e.key === "p") || e.key === "ArrowUp" || (!e.ctrlKey && e.key === "k")) {
      e.preventDefault();
      setFocusedRowIdx((i) => (i - 1 + rows.length) % rows.length);
      return;
    }

    const row = rows[focusedRowIdx()];
    if (!row) return;

    // Space toggles checkbox, cycles select, or triggers button
    if (e.key === " ") {
      e.preventDefault();
      const cb = row.querySelector<HTMLInputElement>('input[type="checkbox"]');
      if (cb) {
        cb.click();
        return;
      }
      const sel = row.querySelector<HTMLSelectElement>("select");
      if (sel && sel.options.length > 0) {
        sel.selectedIndex = (sel.selectedIndex + 1) % sel.options.length;
        sel.dispatchEvent(new Event("change", { bubbles: true }));
        return;
      }
      const btn = row.querySelector<HTMLButtonElement>("button");
      if (btn) btn.click();
      return;
    }

    // Enter enters text/number/select input or toggles checkbox
    if (e.key === "Enter") {
      e.preventDefault();
      const textInput = row.querySelector<HTMLInputElement>(
        'input:not([type="checkbox"])',
      );
      if (textInput) {
        textInput.focus();
        textInput.select();
        return;
      }
      const sel = row.querySelector<HTMLSelectElement>("select");
      if (sel) {
        sel.focus();
        return;
      }
      const cb = row.querySelector<HTMLInputElement>('input[type="checkbox"]');
      if (cb) {
        cb.click();
        return;
      }
      const btn = row.querySelector<HTMLButtonElement>("button");
      if (btn) btn.click();
    }
  };

  const renderSectionIcon = (id: SectionId) => {
    switch (id) {
      case "general":
        return <Sliders size={14} />;
      case "sync":
        return <GitBranch size={14} />;
      case "ui":
        return <Layout size={14} />;
      case "editor":
        return <Code2 size={14} />;
      case "mobile":
        return <Smartphone size={14} />;
      case "plugins":
        return <Puzzle size={14} />;
      case "containers":
        return <FolderTree size={14} />;
      case "storage":
        return <ImageIcon size={14} />;
      case "keybinds":
        return <Keyboard size={14} />;
    }
  };

  return (
    <Show when={presence.mounted()}>
      <div
        ref={backdropRef}
        class={`nib-modal-backdrop ${presence.closingClass()}`}
        onMouseDown={(e) => {
          pressedBackdrop = e.target === e.currentTarget;
        }}
        onClick={(e) => {
          // A drag that starts inside (text selection) and ends outside is not a click outside
          const started = pressedBackdrop;
          pressedBackdrop = false;
          if (e.target === e.currentTarget && started) {
            props.store.setSettingsOpen(false);
            if (!isMobileSettings()) props.store.focusEditor();
          }
        }}
      >
        <ModalDragStrip />
        <div
          ref={sheetRef}
          class="nib-settings-window"
          role="dialog"
          aria-label={t("Settings")}
          tabIndex={-1}
          onKeyDown={handleKeyDown}
          onClick={() => {
            // WebKit does not focus a clicked button, and without focus in here Esc would not close
            if (!isMobileSettings() && !sheetRef?.contains(document.activeElement)) sheetRef?.focus();
          }}
          onTouchStart={sheetDrag.onTouchStart}
          onTouchMove={sheetDrag.onTouchMove}
          onTouchEnd={sheetDrag.onTouchEnd}
          onTouchCancel={sheetDrag.onTouchCancel}
        >
          <div class="nib-ios-sheet-handle-zone nib-mobile-only">
            <div class="nib-ios-sheet-handle" />
          </div>
          <div class="nib-settings-mobile-topbar nib-mobile-only">
            <button
              type="button"
              class="nib-mobile-cancel-btn"
              onClick={() => props.store.setSettingsOpen(false)}
            >
              {t("Cancel")}
            </button>
            <span class="nib-settings-mobile-title">{t("Settings")}</span>
            <button
              type="button"
              class="nib-mobile-done-btn"
              onClick={() => void handleSave()}
            >
              {t("Done")}
            </button>
          </div>
          <aside class="nib-settings-nav">
            <div class="nib-settings-nav-search">
              <Search size={13} class="nib-settings-search-ico" />
              <input
                ref={searchInputRef}
                class="nib-settings-nav-input"
                type="text"
                autocapitalize="none"
                autocorrect="off"
                spellcheck={false}
                enterkeyhint="search"
                placeholder={t("Search…")}
                value={search()}
                onFocus={() => setPane("nav")}
                onInput={(e) => setSearch(e.currentTarget.value)}
              />
            </div>

            <nav class="nib-settings-nav-list">
              <For each={matchingSections()}>
                {(sec) => (
                  <button
                    class={`nib-settings-nav-item ${activeSection() === sec.id ? "is-active" : ""}`}
                    onClick={() => {
                      setSearch("");
                      setActiveSection(sec.id);
                      setPane("nav");
                    }}
                  >
                    {renderSectionIcon(sec.id)}
                    <span>{t(sec.label)}</span>
                  </button>
                )}
              </For>
            </nav>
          </aside>

          <div class="nib-settings-content">
            <div class="nib-modal-header">
              <span>
                {isSearching()
                  ? t("Search")
                  : t(SECTIONS.find((s) => s.id === activeSection())?.label ?? "")}
              </span>
              <button
                class="nib-icon-btn"
                onClick={() => {
                  props.store.setSettingsOpen(false);
                  props.store.focusEditor();
                }}
              >
                <X size={15} />
              </button>
            </div>

            <div class="nib-modal-body" ref={bodyRef} tabIndex={-1}>
              <Show when={showSection("general")}>
                <section class="nib-settings-section">
                  <div
                    data-setting-row
                    class={`nib-setting-row ${rowMatches("language 日本語 english japanese") ? "is-search-match" : ""}`}
                  >
                    <span>{t("Language")}</span>
                    <select
                      class="nib-input"
                      value={draft().language}
                      onChange={(e) => setDraft((p) => ({ ...p, language: e.currentTarget.value }))}
                    >
                      <For each={LANGUAGES}>
                        {(option) => (
                          <option value={option.value} selected={option.value === draft().language}>
                            {t(option.label)}
                          </option>
                        )}
                      </For>
                    </select>
                  </div>
                  <div
                    data-setting-row
                    class={`nib-setting-row ${rowMatches("theme light dark system") ? "is-search-match" : ""}`}
                  >
                    <span>{t("Theme")}</span>
                    <select
                      class="nib-input"
                      value={draft().appearance.theme}
                      onChange={(e) =>
                        setDraft((p) => ({
                          ...p,
                          appearance: { ...p.appearance, theme: e.currentTarget.value },
                        }))
                      }
                    >
                      <option value="system">{t("System")}</option>
                      <option value="light">{t("Light")}</option>
                      <option value="dark">{t("Dark")}</option>
                    </select>
                  </div>

                  <div
                    data-setting-row
                    class={`nib-setting-row ${rowMatches("animations motion transitions smooth") ? "is-search-match" : ""}`}
                  >
                    <span>{t("Animations")}</span>
                    <input
                      type="checkbox"
                      checked={draft().appearance.animations !== false}
                      onChange={(e) =>
                        setDraft((p) => ({
                          ...p,
                          appearance: { ...p.appearance, animations: e.currentTarget.checked },
                        }))
                      }
                    />
                  </div>

                  <div
                    data-setting-row
                    class={`nib-setting-row nib-desktop-only ${rowMatches("startup new window empty tab restore last window close") ? "is-search-match" : ""}`}
                  >
                    <span>{t("New window")}</span>
                    <select
                      class="nib-input"
                      value={draft().startup_behavior}
                      onChange={(e) =>
                        setDraft((p) => ({ ...p, startup_behavior: e.currentTarget.value }))
                      }
                    >
                      <option value="empty">{t("Empty tab")}</option>
                      <option value="restore">{t("Last closed window")}</option>
                      <option value="close_window">
                        {closeWindowKeys()
                          ? t("Window closed with {keys}", { keys: closeWindowKeys() })
                          : t("Window closed with Close Window")}
                      </option>
                    </select>
                  </div>

                  <div
                    data-setting-row
                    class={`nib-setting-row nib-desktop-only ${rowMatches("close tab last tab window cmd w quit") ? "is-search-match" : ""}`}
                  >
                    <span>{t("Closing the last tab")}</span>
                    <select
                      class="nib-input"
                      value={draft().last_tab_close}
                      onChange={(e) =>
                        setDraft((p) => ({ ...p, last_tab_close: e.currentTarget.value }))
                      }
                    >
                      <option value="keep">{t("Keeps the window")}</option>
                      <option value="empty">{t("Closes the window if the tab is empty")}</option>
                      <option value="always">{t("Closes the window")}</option>
                    </select>
                  </div>

                  <div
                    data-setting-row
                    class={`nib-setting-row nib-desktop-only ${rowMatches("default directory startup folder path") ? "is-search-match" : ""}`}
                  >
                    <span>{t("Default directory")}</span>
                    <div class="nib-dir-autocomplete">
                      <input
                        class="nib-input nib-input-mono"
                        type="text"
                        placeholder={t("~/Notes")}
                        style={{ width: "240px" }}
                        value={draft().default_directory ?? ""}
                        onFocus={(e) => void updateDirSuggestions(e.currentTarget.value)}
                        onBlur={() => window.setTimeout(() => setDirDropdownOpen(false), 140)}
                        onInput={(e) => {
                          const v = e.currentTarget.value;
                          setDraft((p) => ({ ...p, default_directory: v.trim() || null }));
                          void updateDirSuggestions(v);
                        }}
                        onKeyDown={(e) => {
                          const list = dirSuggestions();
                          if (!dirDropdownOpen() || list.length === 0) return;
                          if (e.key === "ArrowDown" || (e.ctrlKey && e.key === "n")) {
                            e.preventDefault();
                            e.stopPropagation();
                            setDirSelectedIdx((i) => (i + 1) % list.length);
                          } else if (e.key === "ArrowUp" || (e.ctrlKey && e.key === "p")) {
                            e.preventDefault();
                            e.stopPropagation();
                            setDirSelectedIdx((i) => (i - 1 + list.length) % list.length);
                          } else if (e.key === "Enter" || e.key === "Tab") {
                            e.preventDefault();
                            e.stopPropagation();
                            const chosen = list[dirSelectedIdx()];
                            if (chosen) applyDirSuggestion(chosen);
                          }
                        }}
                      />
                      <Show when={dirDropdownOpen() && dirSuggestions().length > 0}>
                        <div class="nib-dir-dropdown">
                          <For each={dirSuggestions()}>
                            {(dir, idx) => (
                              <div
                                class={`nib-dir-option ${idx() === dirSelectedIdx() ? "is-active" : ""}`}
                                onMouseDown={(e) => {
                                  e.preventDefault();
                                  applyDirSuggestion(dir);
                                }}
                              >
                                {dir}
                              </div>
                            )}
                          </For>
                        </div>
                      </Show>
                    </div>
                  </div>

                  <div
                    data-setting-row
                    class={`nib-setting-row nib-desktop-only ${rowMatches("panel resize step px") ? "is-search-match" : ""}`}
                  >
                    <span>{t("Panel resize step (px)")}</span>
                    <input
                      class="nib-input"
                      type="number"
                      min="1"
                      max="200"
                      style={{ width: "86px" }}
                      value={draft().appearance.panel_resize_step}
                      onInput={(e) =>
                        setDraft((p) => ({
                          ...p,
                          appearance: {
                            ...p.appearance,
                            panel_resize_step: Math.max(1, Number(e.currentTarget.value) || 5),
                          },
                        }))
                      }
                    />
                  </div>
                </section>
              </Show>

              <Show when={showSection("ui")}>
                <section class="nib-settings-section">
                  <div
                    data-setting-row
                    class={`nib-setting-row ${rowMatches("tab bar topbar") ? "is-search-match" : ""}`}
                  >
                    <span>{t("Tab bar")}</span>
                    <input
                      type="checkbox"
                      checked={draft().ui.show_topbar}
                      onChange={(e) =>
                        setDraft((p) => ({
                          ...p,
                          ui: { ...p.ui, show_topbar: e.currentTarget.checked },
                        }))
                      }
                    />
                  </div>
                  <div
                    data-setting-row
                    class={`nib-setting-row ${rowMatches("sidebar search") ? "is-search-match" : ""}`}
                  >
                    <span>{t("Sidebar search")}</span>
                    <input
                      type="checkbox"
                      checked={draft().ui.show_sidebar_search}
                      onChange={(e) =>
                        setDraft((p) => ({
                          ...p,
                          ui: { ...p.ui, show_sidebar_search: e.currentTarget.checked },
                        }))
                      }
                    />
                  </div>

                  <div
                    data-setting-row
                    class={`nib-setting-row ${rowMatches("status bar visibility always hover command hidden") ? "is-search-match" : ""}`}
                  >
                    <span>{t("Status bar visibility")}</span>
                    <select
                      class="nib-input"
                      value={draft().statusbar?.visibility ?? "always"}
                      onChange={(e) =>
                        updateStatusBarVisibility(e.currentTarget.value as StatusBarVisibility)
                      }
                    >
                      <option value="always">{t("Always visible")}</option>
                      <option value="hover">{t("Show on bottom hover")}</option>
                      <option value="command">{t("Show on command only")}</option>
                      <option value="hidden">{t("Always hidden")}</option>
                    </select>
                  </div>

                  <div class="nib-sb-editor">
                    <div class="nib-sb-editor-header">
                      <span class="nib-sb-editor-title">{t("Status bar layout & items")}</span>
                      <button
                        type="button"
                        class="nib-secondary-btn nib-sb-reset-btn"
                        onClick={resetStatusBarItems}
                      >
                        {t("Reset")}
                      </button>
                    </div>
                    <div
                      ref={sbListRef}
                      class={`nib-sb-editor-list ${draggingSbId() ? "is-reordering" : ""}`}
                    >
                      <For each={getDraftStatusBarItems()}>
                        {(item, idx) => {
                          const meta = () =>
                            STATUSBAR_ITEM_META[item.id] ?? { label: item.id, description: "" };
                          const align = () => (item.align as StatusBarAlign) || "left";
                          const isDragging = () => draggingSbId() === item.id;
                          return (
                            <div
                              data-setting-row
                              data-sb-item-id={item.id}
                              class={`nib-setting-row nib-sb-item-row ${!item.visible ? "is-disabled" : ""} ${isDragging() ? "is-dragging" : ""} ${rowMatches(`status bar ${meta().label} ${t(meta().label)} ${item.id}`) ? "is-search-match" : ""}`}
                              style={
                                isDragging()
                                  ? {
                                      transform: `translate3d(0, ${sbDragY()}px, 0) scale(1.015)`,
                                    }
                                  : undefined
                              }
                            >
                              <div class="nib-sb-item-left">
                                <span class="nib-sb-item-label" title={t(meta().description)}>
                                  {t(meta().label)}
                                </span>
                              </div>

                              <div class="nib-sb-item-controls">
                                <div class="nib-sb-align-seg" role="group" aria-label={t("Alignment")}>
                                  <For each={["left", "center", "right"] as StatusBarAlign[]}>
                                    {(a) => (
                                      <button
                                        type="button"
                                        class={`nib-sb-align-btn ${align() === a ? "is-active" : ""}`}
                                        onClick={() => patchStatusBarItem(item.id, { align: a })}
                                      >
                                        {a === "left" ? "L" : a === "center" ? "C" : "R"}
                                      </button>
                                    )}
                                  </For>
                                </div>
                                <input
                                  type="checkbox"
                                  checked={item.visible}
                                  aria-label={t("Show {name}", { name: t(meta().label) })}
                                  onChange={(e) =>
                                    patchStatusBarItem(item.id, {
                                      visible: e.currentTarget.checked,
                                    })
                                  }
                                />
                                <button
                                  type="button"
                                  class="nib-sb-drag-handle"
                                  title={t("Drag to reorder")}
                                  aria-label={t("Reorder {name}", { name: t(meta().label) })}
                                  onPointerDown={(e) => startStatusBarDrag(item.id, e)}
                                  onKeyDown={(e) => {
                                    if (e.key === "ArrowUp") {
                                      e.preventDefault();
                                      moveStatusBarItem(idx(), -1);
                                    } else if (e.key === "ArrowDown") {
                                      e.preventDefault();
                                      moveStatusBarItem(idx(), 1);
                                    }
                                  }}
                                >
                                  <span class="nib-sb-grip-bars" aria-hidden="true">
                                    <span />
                                    <span />
                                    <span />
                                  </span>
                                </button>
                              </div>
                            </div>
                          );
                        }}
                      </For>
                    </div>
                  </div>
                </section>
              </Show>

              <Show when={showSection("editor")}>
                <section class="nib-settings-section">
                  <div
                    data-setting-row
                    class={`nib-setting-row ${rowMatches("render mode rich minimal raw markdown") ? "is-search-match" : ""}`}
                  >
                    <span>{t("Render mode")}</span>
                    <select
                      class="nib-input"
                      value={draft().editor.render_mode}
                      onChange={(e) =>
                        setDraft((p) => ({
                          ...p,
                          editor: { ...p.editor, render_mode: e.currentTarget.value },
                        }))
                      }
                    >
                      <option value="rich">{t("Rich")}</option>
                      <option value="minimal">{t("Minimal")}</option>
                      <option value="raw">{t("Raw")}</option>
                    </select>
                  </div>
                  <div
                    data-setting-row
                    class={`nib-setting-row ${rowMatches("editor width centered full page") ? "is-search-match" : ""}`}
                  >
                    <span>{t("Editor width")}</span>
                    <select
                      class="nib-input"
                      value={draft().editor.editor_width}
                      onChange={(e) =>
                        setDraft((p) => ({
                          ...p,
                          editor: { ...p.editor, editor_width: e.currentTarget.value },
                        }))
                      }
                    >
                      <option value="centered">{t("Centered")}</option>
                      <option value="full">{t("Full width")}</option>
                    </select>
                  </div>
                  <div
                    data-setting-row
                    class={`nib-setting-row ${rowMatches("line numbers relative absolute off") ? "is-search-match" : ""}`}
                  >
                    <span>{t("Line numbers")}</span>
                    <select
                      class="nib-input"
                      value={draft().editor.line_number_mode}
                      onChange={(e) =>
                        setDraft((p) => ({
                          ...p,
                          editor: { ...p.editor, line_number_mode: e.currentTarget.value },
                        }))
                      }
                    >
                      <option value="relative">{t("Relative")}</option>
                      <option value="absolute">{t("Absolute")}</option>
                      <option value="off">{t("Off")}</option>
                    </select>
                  </div>
                  <div
                    data-setting-row
                    class={`nib-setting-row ${rowMatches("vim mode") ? "is-search-match" : ""}`}
                  >
                    <span>{t("Vim mode")}</span>
                    <input
                      type="checkbox"
                      checked={draft().editor.vim_mode}
                      onChange={(e) =>
                        setDraft((p) => ({
                          ...p,
                          editor: { ...p.editor, vim_mode: e.currentTarget.checked },
                        }))
                      }
                    />
                  </div>
                  <div
                    data-setting-row
                    class={`nib-setting-row ${rowMatches("font family typeface sans inter hiragino serif") ? "is-search-match" : ""}`}
                  >
                    <span>{t("Font family")}</span>
                    <select
                      class="nib-input"
                      value={
                        FONT_PRESETS.some((p) => p.value === draft().editor.font_family)
                          ? draft().editor.font_family
                          : FONT_PRESETS[0].value
                      }
                      onChange={(e) =>
                        setDraft((p) => ({
                          ...p,
                          editor: { ...p.editor, font_family: e.currentTarget.value },
                        }))
                      }
                    >
                      <For each={FONT_PRESETS}>
                        {(preset) => <option value={preset.value}>{t(preset.label)}</option>}
                      </For>
                    </select>
                  </div>
                  <div
                    data-setting-row
                    class={`nib-setting-row ${rowMatches("monospace code font jetbrains sf mono") ? "is-search-match" : ""}`}
                  >
                    <span>{t("Monospace font")}</span>
                    <select
                      class="nib-input"
                      value={
                        MONO_PRESETS.some((p) => p.value === draft().editor.mono_font_family)
                          ? draft().editor.mono_font_family
                          : MONO_PRESETS[0].value
                      }
                      onChange={(e) =>
                        setDraft((p) => ({
                          ...p,
                          editor: { ...p.editor, mono_font_family: e.currentTarget.value },
                        }))
                      }
                    >
                      <For each={MONO_PRESETS}>
                        {(preset) => <option value={preset.value}>{t(preset.label)}</option>}
                      </For>
                    </select>
                  </div>
                  <div
                    data-setting-row
                    class={`nib-setting-row ${rowMatches("font size") ? "is-search-match" : ""}`}
                  >
                    <span>{t("Font size")}</span>
                    <input
                      class="nib-input"
                      type="number"
                      min="12"
                      max="28"
                      style={{ width: "86px" }}
                      value={draft().editor.font_size}
                      onInput={(e) =>
                        setDraft((p) => ({
                          ...p,
                          editor: { ...p.editor, font_size: Number(e.currentTarget.value) || 16 },
                        }))
                      }
                    />
                  </div>
                  <div
                    data-setting-row
                    class={`nib-setting-row ${rowMatches("frontmatter properties editor") ? "is-search-match" : ""}`}
                  >
                    <span>{t("Show frontmatter in editor")}</span>
                    <input
                      type="checkbox"
                      checked={draft().editor.show_frontmatter_in_editor}
                      onChange={(e) =>
                        setDraft((p) => ({
                          ...p,
                          editor: { ...p.editor, show_frontmatter_in_editor: e.currentTarget.checked },
                        }))
                      }
                    />
                  </div>
                  <div
                    data-setting-row
                    class={`nib-setting-row ${rowMatches("auto save delay") ? "is-search-match" : ""}`}
                  >
                    <span>{t("Auto-save (ms)")}</span>
                    <input
                      class="nib-input"
                      type="number"
                      min="0"
                      max="10000"
                      step="200"
                      style={{ width: "86px" }}
                      value={draft().editor.auto_save_ms}
                      onInput={(e) =>
                        setDraft((p) => ({
                          ...p,
                          editor: {
                            ...p.editor,
                            auto_save_ms: Math.max(0, Number(e.currentTarget.value) || 0),
                          },
                        }))
                      }
                    />
                  </div>
                </section>
              </Show>

              <Show when={showSection("mobile")}>
                <MobileSettings config={draft()} onChange={setDraft} />
              </Show>

              <Show when={showSection("containers")}>
                <ContainerSettings
                  config={draft()}
                  onChange={setDraft}
                  onMessage={props.store.showToast}
                  query={qLower()}
                  mobile={isMobileSettings()}
                  target={props.store.settingsTarget().container}
                  onShowKeys={(kind) => {
                    setSearch("");
                    setKeyScope({ kind: "container", id: kind });
                    setActiveSection("keybinds");
                  }}
                />
              </Show>

              <Show when={showSection("plugins")}>
                <PluginSettings manager={props.plugins} />
              </Show>

              <Show when={showSection("sync")}>
                <section class="nib-settings-section">
                  <div
                    data-setting-row
                    class={`nib-setting-row ${rowMatches("vault storage mode github r2 cloudflare icloud local") ? "is-search-match" : ""}`}
                  >
                    <span>{t("Vault mode")}</span>
                    <select
                      class="nib-input"
                      value={vaultMode()}
                      onChange={(e) => setVaultMode(e.currentTarget.value as VaultMode)}
                    >
                      <option value="github">{t("GitHub Sync")}</option>
                      <option value="r2">{t("Cloudflare R2")}</option>
                      <option value="icloud">{t("iCloud Drive")}</option>
                      <option value="local">{t("Local folder")}</option>
                    </select>
                  </div>

                  <Show when={props.store.vaultInfo().platform !== "mobile" && vaultMode() !== "icloud"}>
                    <div
                      data-setting-row
                      class={`nib-setting-row ${rowMatches("vault folder path local") ? "is-search-match" : ""}`}
                    >
                      <span>{t("Vault folder")}</span>
                      <div style={{ display: "flex", gap: "6px", "align-items": "center" }}>
                        <input
                          class="nib-input"
                          type="text"
                          style={{ width: "210px" }}
                          placeholder={props.store.vaultInfo().suggested_local_path}
                          value={vaultPathDraft()}
                          onInput={(e) => setVaultPathDraft(e.currentTarget.value)}
                        />
                        <button
                          type="button"
                          class="nib-secondary-btn"
                          title={t("Choose Folder")}
                          onClick={() => void handleBrowseVaultPath()}
                        >
                          <FolderOpen size={13} />
                        </button>
                      </div>
                    </div>
                  </Show>

                  <Show when={vaultMode() === "icloud"}>
                    <div class="nib-setting-row">
                      <span class="nib-setting-hint">
                        {props.store.vaultInfo().icloud_available
                          ? props.store.vaultInfo().suggested_icloud_path
                          : t("iCloud Drive requires an iCloud-signed build on iOS (personal sideloads use GitHub or Local).")}
                      </span>
                    </div>
                  </Show>

                  <Show when={vaultMode() === "github"}>
                    <div class="nib-r2-panel">
                      <div
                        data-setting-row
                        class={`nib-setting-row ${rowMatches("github repo url repository") ? "is-search-match" : ""}`}
                      >
                        <span>{t("Repository URL")}</span>
                        <input
                          class="nib-input"
                          type="url"
                          inputmode="url"
                          autocapitalize="none"
                          autocorrect="off"
                          spellcheck={false}
                          style={{ width: "240px" }}
                          placeholder="https://github.com/owner/repo"
                          value={githubRepoDraft()}
                          onInput={(e) => setGithubRepoDraft(e.currentTarget.value)}
                        />
                      </div>

                      <div
                        data-setting-row
                        class={`nib-setting-row ${rowMatches("github branch main") ? "is-search-match" : ""}`}
                      >
                        <span>{t("Branch")}</span>
                        <input
                          class="nib-input"
                          type="text"
                          autocapitalize="none"
                          autocorrect="off"
                          spellcheck={false}
                          style={{ width: "130px" }}
                          placeholder="main"
                          value={githubBranchDraft()}
                          onInput={(e) => setGithubBranchDraft(e.currentTarget.value)}
                        />
                      </div>

                      <div
                        data-setting-row
                        class={`nib-setting-row ${rowMatches("github token pat auth") ? "is-search-match" : ""}`}
                      >
                        <span>{t("Personal Access Token")}</span>
                        <div class="nib-setting-inline-group" style={{ display: "flex", gap: "6px", "align-items": "center" }}>
                          <input
                            class="nib-input"
                            type="password"
                            autocapitalize="none"
                            autocorrect="off"
                            spellcheck={false}
                            style={{ width: "184px" }}
                            placeholder={
                              props.store.vaultInfo().has_github_token
                                ? props.store.vaultInfo().github_token_preview ?? t("Stored")
                                : t("ghp_… / github_pat_…")
                            }
                            value={githubTokenDraft()}
                            onInput={(e) => setGithubTokenDraft(e.currentTarget.value)}
                          />
                          <Show when={props.store.vaultInfo().has_github_token}>
                            <button
                              type="button"
                              class="nib-secondary-btn"
                              onClick={() => void handleClearGithubToken()}
                            >
                              {t("Clear")}
                            </button>
                          </Show>
                        </div>
                      </div>

                      <div
                        data-setting-row
                        class={`nib-setting-row ${rowMatches("auto sync interval minutes") ? "is-search-match" : ""}`}
                      >
                        <span>{t("Auto-sync interval (min)")}</span>
                        <input
                          class="nib-input"
                          type="number"
                          min="0"
                          max="1440"
                          style={{ width: "86px" }}
                          value={syncIntervalDraft()}
                          onInput={(e) =>
                            setSyncIntervalDraft(Math.max(0, Number(e.currentTarget.value) || 0))
                          }
                        />
                      </div>

                      <div
                        data-setting-row
                        class={`nib-setting-row ${rowMatches("sync on startup launch") ? "is-search-match" : ""}`}
                      >
                        <span>{t("Sync on startup")}</span>
                        <input
                          type="checkbox"
                          checked={syncOnStartupDraft()}
                          onChange={(e) => setSyncOnStartupDraft(e.currentTarget.checked)}
                        />
                      </div>

                      <div
                        data-setting-row
                        class={`nib-setting-row ${rowMatches("commit message template") ? "is-search-match" : ""}`}
                      >
                        <span>{t("Commit message")}</span>
                        <input
                          class="nib-input"
                          type="text"
                          style={{ width: "240px" }}
                          placeholder={t("sync: {{date}} ({{device}})")}
                          value={commitTemplateDraft()}
                          onInput={(e) => setCommitTemplateDraft(e.currentTarget.value)}
                        />
                      </div>

                      <Show
                        when={
                          draft().storage.provider !== "r2" &&
                          ((localImages()?.image_count ?? 0) > 0 ||
                            (localImages()?.large_files.length ?? 0) > 0)
                        }
                      >
                        <div
                          data-setting-row
                          class={`nib-setting-row ${rowMatches("r2 images large files offload") ? "is-search-match" : ""}`}
                        >
                          <span class="nib-setting-hint">
                            {localImages()!.large_files.length > 0
                              ? t("{count} local images ({size}), including {large} large files (>5 MB)", {
                                  count: localImages()!.image_count,
                                  size: formatBytes(localImages()!.total_bytes),
                                  large: localImages()!.large_files.length,
                                })
                              : t("{count} local images in vault ({size})", {
                                  count: localImages()!.image_count,
                                  size: formatBytes(localImages()!.total_bytes),
                                })}
                          </span>
                          <button
                            type="button"
                            class="nib-secondary-btn"
                            onClick={() => {
                              setDraft((p) => ({
                                ...p,
                                storage: { ...p.storage, provider: "r2" },
                              }));
                              setActiveSection("storage");
                            }}
                          >
                            {t("Use Cloudflare R2")}
                          </button>
                        </div>
                      </Show>
                    </div>
                  </Show>

                  <Show when={vaultMode() === "r2"}>
                    <div class="nib-r2-panel">
                      <div
                        data-setting-row
                        class={`nib-setting-row ${rowMatches("r2 account id cloudflare vault") ? "is-search-match" : ""}`}
                      >
                        <span>{t("Account ID")}</span>
                        <input
                          class="nib-input"
                          type="text"
                          style={{ width: "220px" }}
                          value={r2VaultAccountIdDraft()}
                          onInput={(e) => setR2VaultAccountIdDraft(e.currentTarget.value)}
                        />
                      </div>

                      <div
                        data-setting-row
                        class={`nib-setting-row ${rowMatches("r2 bucket cloudflare vault") ? "is-search-match" : ""}`}
                      >
                        <span>{t("Bucket")}</span>
                        <input
                          class="nib-input"
                          type="text"
                          style={{ width: "220px" }}
                          value={r2VaultBucketDraft()}
                          onInput={(e) => setR2VaultBucketDraft(e.currentTarget.value)}
                        />
                      </div>

                      <div
                        data-setting-row
                        class={`nib-setting-row ${rowMatches("r2 access key id cloudflare") ? "is-search-match" : ""}`}
                      >
                        <span>{t("Access Key ID")}</span>
                        <input
                          class="nib-input"
                          type="password"
                          autocapitalize="none"
                          autocorrect="off"
                          spellcheck={false}
                          style={{ width: "220px" }}
                          placeholder={
                            props.store.vaultInfo().r2_access_key_id_preview ??
                            props.store.r2CredsStatus().access_key_id_preview ??
                            ""
                          }
                          value={r2VaultAccessKeyDraft()}
                          onInput={(e) => setR2VaultAccessKeyDraft(e.currentTarget.value)}
                        />
                      </div>

                      <div
                        data-setting-row
                        class={`nib-setting-row ${rowMatches("r2 secret key cloudflare") ? "is-search-match" : ""}`}
                      >
                        <span>{t("Secret Key")}</span>
                        <input
                          class="nib-input"
                          type="password"
                          autocapitalize="none"
                          autocorrect="off"
                          spellcheck={false}
                          style={{ width: "220px" }}
                          placeholder={
                            props.store.vaultInfo().has_r2_secret_key ||
                            props.store.r2CredsStatus().has_secret_access_key
                              ? t("Stored")
                              : ""
                          }
                          value={r2VaultSecretKeyDraft()}
                          onInput={(e) => setR2VaultSecretKeyDraft(e.currentTarget.value)}
                        />
                      </div>

                      <div
                        data-setting-row
                        class={`nib-setting-row ${rowMatches("r2 prefix vault path") ? "is-search-match" : ""}`}
                      >
                        <span>{t("Vault Prefix")}</span>
                        <input
                          class="nib-input"
                          type="text"
                          autocapitalize="none"
                          autocorrect="off"
                          spellcheck={false}
                          style={{ width: "160px" }}
                          placeholder="vault"
                          value={r2VaultPrefixDraft()}
                          onInput={(e) => setR2VaultPrefixDraft(e.currentTarget.value)}
                        />
                      </div>

                      <div
                        data-setting-row
                        class={`nib-setting-row ${rowMatches("auto sync interval minutes r2") ? "is-search-match" : ""}`}
                      >
                        <span>{t("Auto-sync interval (min)")}</span>
                        <input
                          class="nib-input"
                          type="number"
                          min="0"
                          max="1440"
                          style={{ width: "86px" }}
                          value={syncIntervalDraft()}
                          onInput={(e) =>
                            setSyncIntervalDraft(Math.max(0, Number(e.currentTarget.value) || 0))
                          }
                        />
                      </div>

                      <div
                        data-setting-row
                        class={`nib-setting-row ${rowMatches("sync on startup launch r2") ? "is-search-match" : ""}`}
                      >
                        <span>{t("Sync on startup")}</span>
                        <input
                          type="checkbox"
                          checked={syncOnStartupDraft()}
                          onChange={(e) => setSyncOnStartupDraft(e.currentTarget.checked)}
                        />
                      </div>

                      <div class="nib-setting-row">
                        <span class="nib-setting-hint">{t("Verify R2 access before syncing")}</span>
                        <div style={{ display: "flex", gap: "8px" }}>
                          <button
                            type="button"
                            class="nib-secondary-btn"
                            disabled={vaultBusy()}
                            onClick={() => void handleTestVaultR2()}
                          >
                            {t("Test Connection")}
                          </button>
                          <button
                            type="button"
                            class="nib-secondary-btn"
                            onClick={() => void handleClearCreds()}
                          >
                            {t("Clear")}
                          </button>
                        </div>
                      </div>
                    </div>

                    <div class="nib-r2-panel" style={{ "margin-top": "8px" }}>
                      <div
                        data-setting-row
                        class={`nib-setting-row ${rowMatches("github backup actions history r2 daily weekly monthly") ? "is-search-match" : ""}`}
                      >
                        <span>{t("Back up R2 history to GitHub (GitHub Actions)")}</span>
                        <input
                          type="checkbox"
                          disabled={!r2VaultFieldsReady()}
                          checked={r2BackupEnabledDraft()}
                          onChange={(e) => {
                            const next = e.currentTarget.checked;
                            setR2BackupEnabledDraft(next);
                            setR2BackupConfirmWipe(false);
                            setR2BackupMsg(null);
                            if (!next && props.store.vaultInfo().state.r2_github_backup_enabled) {
                              void handleDisableR2Backup();
                            }
                          }}
                        />
                      </div>

                      <Show when={!r2VaultFieldsReady()}>
                        <div class="nib-setting-hint">
                          {t("Fill in the 4 Cloudflare R2 fields above to configure optional scheduled GitHub backup.")}
                        </div>
                      </Show>

                      <Show when={r2VaultFieldsReady() && r2BackupEnabledDraft()}>
                        <div
                          data-setting-row
                          class={`nib-setting-row ${rowMatches("github backup repository url") ? "is-search-match" : ""}`}
                        >
                          <span>{t("Repository URL")}</span>
                          <input
                            class="nib-input"
                            type="url"
                            inputmode="url"
                            autocapitalize="none"
                            autocorrect="off"
                            spellcheck={false}
                            style={{ width: "240px" }}
                            placeholder="https://github.com/owner/repo"
                            value={r2BackupRepoDraft()}
                            onInput={(e) => {
                              setR2BackupRepoDraft(e.currentTarget.value);
                              setR2BackupConfirmWipe(false);
                            }}
                          />
                        </div>

                        <div
                          data-setting-row
                          class={`nib-setting-row ${rowMatches("github backup branch") ? "is-search-match" : ""}`}
                        >
                          <span>{t("Branch")}</span>
                          <input
                            class="nib-input"
                            type="text"
                            autocapitalize="none"
                            autocorrect="off"
                            spellcheck={false}
                            style={{ width: "130px" }}
                            placeholder="main"
                            value={r2BackupBranchDraft()}
                            onInput={(e) => {
                              setR2BackupBranchDraft(e.currentTarget.value);
                              setR2BackupConfirmWipe(false);
                            }}
                          />
                        </div>

                        <div
                          data-setting-row
                          class={`nib-setting-row ${rowMatches("github backup token pat") ? "is-search-match" : ""}`}
                        >
                          <span>{t("Personal Access Token")}</span>
                          <div class="nib-setting-inline-group" style={{ display: "flex", gap: "6px", "align-items": "center" }}>
                            <input
                              class="nib-input"
                              type="password"
                              autocapitalize="none"
                              autocorrect="off"
                              spellcheck={false}
                              style={{ width: "184px" }}
                              placeholder={
                                props.store.vaultInfo().has_github_token
                                  ? props.store.vaultInfo().github_token_preview ?? t("Stored")
                                  : t("ghp_… / github_pat_…")
                              }
                              value={r2BackupTokenDraft()}
                              onInput={(e) => setR2BackupTokenDraft(e.currentTarget.value)}
                            />
                            <Show when={props.store.vaultInfo().has_github_token}>
                              <button
                                type="button"
                                class="nib-secondary-btn"
                                onClick={() => void handleClearGithubToken()}
                              >
                                {t("Clear")}
                              </button>
                            </Show>
                          </div>
                        </div>

                        <div
                          data-setting-row
                          class={`nib-setting-row ${rowMatches("backup schedule frequency daily weekly monthly") ? "is-search-match" : ""}`}
                        >
                          <span>{t("Frequency")}</span>
                          <select
                            class="nib-input"
                            value={r2BackupFreqDraft()}
                            onChange={(e) =>
                              setR2BackupFreqDraft(
                                e.currentTarget.value as "daily" | "weekly" | "monthly",
                              )
                            }
                          >
                            <option value="daily">{t("Daily")}</option>
                            <option value="weekly">{t("Weekly")}</option>
                            <option value="monthly">{t("Monthly")}</option>
                          </select>
                        </div>

                        <div
                          data-setting-row
                          class={`nib-setting-row ${rowMatches("backup time hour schedule") ? "is-search-match" : ""}`}
                        >
                          <span>
                            {t("Backup time ({tz})", {
                              tz: formatUtcOffsetLabel(localTzOffsetMin()),
                            })}
                          </span>
                          <select
                            class="nib-input"
                            value={String(r2BackupHourDraft())}
                            onChange={(e) => setR2BackupHourDraft(Number(e.currentTarget.value) || 0)}
                          >
                            <For each={HOURS_24}>
                              {(h) => (
                                <option value={String(h)}>
                                  {`${String(h).padStart(2, "0")}:00`}
                                </option>
                              )}
                            </For>
                          </select>
                        </div>

                        <Show when={r2BackupFreqDraft() === "weekly"}>
                          <div class="nib-setting-row">
                            <span>{t("Day of week")}</span>
                            <select
                              class="nib-input"
                              value={String(r2BackupWeekdayDraft())}
                              onChange={(e) =>
                                setR2BackupWeekdayDraft(Number(e.currentTarget.value) || 0)
                              }
                            >
                              <For each={weekdayLabels()}>
                                {(label, idx) => <option value={String(idx())}>{label}</option>}
                              </For>
                            </select>
                          </div>
                        </Show>

                        <Show when={r2BackupFreqDraft() === "monthly"}>
                          <div class="nib-setting-row">
                            <span>{t("Day of month")}</span>
                            <select
                              class="nib-input"
                              value={String(r2BackupDayDraft())}
                              onChange={(e) => setR2BackupDayDraft(Number(e.currentTarget.value) || 1)}
                            >
                              <For each={DAYS_28}>
                                {(d) => <option value={String(d)}>{String(d)}</option>}
                              </For>
                            </select>
                          </div>
                        </Show>

                        <Show
                          when={r2BackupNeedsInit()}
                          fallback={
                            <div class="nib-setting-row" style={{ "flex-wrap": "wrap", gap: "8px" }}>
                              <span class="nib-setting-hint">
                                {props.store.vaultInfo().state.r2_github_secrets_configured
                                  ? t("Workflow: .github/workflows/nib-r2-backup.yml")
                                  : t(
                                      "Workflow ready; add NIB_R2_* repository secrets if Actions lack access",
                                    )}
                              </span>
                              <div style={{ display: "flex", gap: "6px", "flex-wrap": "wrap" }}>
                                <button
                                  type="button"
                                  class="nib-secondary-btn"
                                  disabled={r2BackupBusy()}
                                  onClick={() => void handleUpdateR2BackupSchedule()}
                                >
                                  {t("Update Schedule")}
                                </button>
                                <Show when={props.store.vaultInfo().state.r2_github_backup_enabled}>
                                  <button
                                    type="button"
                                    class="nib-secondary-btn"
                                    disabled={r2BackupBusy()}
                                    onClick={() => void handleRunR2BackupNow()}
                                  >
                                    {t("Run Backup Now")}
                                  </button>
                                </Show>
                                <button
                                  type="button"
                                  class="nib-secondary-btn"
                                  disabled={r2BackupBusy()}
                                  onClick={() => {
                                    setR2BackupForceReinit(true);
                                    setR2BackupConfirmWipe(false);
                                  }}
                                >
                                  {t("Re-initialize from GitHub")}
                                </button>
                              </div>
                            </div>
                          }
                        >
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
                              checked={r2BackupConfirmWipe()}
                              onChange={(e) => setR2BackupConfirmWipe(e.currentTarget.checked)}
                            />
                            <span>
                              {t(
                                "I have backed up any existing R2 data and understand it will be overwritten by GitHub.",
                              )}
                            </span>
                          </label>
                          <div class="nib-setting-row">
                            <span class="nib-setting-hint">{r2BackupMsg() ?? ""}</span>
                            <div style={{ display: "flex", gap: "8px" }}>
                              <Show when={r2BackupForceReinit()}>
                                <button
                                  type="button"
                                  class="nib-secondary-btn"
                                  disabled={r2BackupBusy()}
                                  onClick={() => {
                                    setR2BackupForceReinit(false);
                                    setR2BackupConfirmWipe(false);
                                  }}
                                >
                                  {t("Cancel")}
                                </button>
                              </Show>
                              <button
                                type="button"
                                class="nib-primary-btn"
                                disabled={r2BackupBusy() || !r2BackupConfirmWipe()}
                                onClick={() => void handleInitR2GithubBackup()}
                              >
                                {r2BackupBusy()
                                  ? t("Applying…")
                                  : t("Initialize R2 from GitHub & Enable Backup")}
                              </button>
                            </div>
                          </div>
                        </Show>

                        <Show when={!r2BackupNeedsInit() && r2BackupMsg()}>
                          <div class="nib-setting-row">
                            <span class="nib-setting-hint">{r2BackupMsg()}</span>
                          </div>
                        </Show>
                      </Show>
                    </div>
                  </Show>

                  <div class="nib-setting-row">
                    <span class="nib-setting-hint">
                      {vaultStatusMsg() ??
                        (props.store.vaultInfo().state.last_synced_at
                          ? t("Last synced: {time}", {
                            time: new Date(
                              props.store.vaultInfo().state.last_synced_at!,
                            ).toLocaleTimeString(language()),
                          })
                          : t("Stored locally in state.json (not in config.toml)"))}
                    </span>
                    <div style={{ display: "flex", gap: "8px" }}>
                      <Show
                        when={
                          (props.store.vaultInfo().state.mode === "github" ||
                            props.store.vaultInfo().state.mode === "r2") &&
                          props.store.vaultInfo().state.initialized
                        }
                      >
                        <button
                          type="button"
                          class="nib-secondary-btn"
                          disabled={props.store.syncStatus() === "syncing"}
                          onClick={() => void props.store.syncNow(false)}
                        >
                          <span style={{ display: "inline-flex", "align-items": "center", gap: "5px" }}>
                            <RefreshCw
                              size={12}
                              class={props.store.syncStatus() === "syncing" ? "nib-spin" : ""}
                            />
                            {t("Sync Now")}
                          </span>
                        </button>
                      </Show>
                      <button
                        type="button"
                        class="nib-primary-btn"
                        disabled={
                          vaultBusy() ||
                          (vaultMode() === "icloud" && !props.store.vaultInfo().icloud_available)
                        }
                        onClick={() => void handleApplyVault()}
                      >
                        {vaultBusy()
                          ? t("Applying…")
                          : vaultMode() === "github" || vaultMode() === "r2"
                            ? t("Connect & Sync")
                            : t("Apply Vault")}
                      </button>
                    </div>
                  </div>
                </section>
              </Show>

              <Show when={showSection("storage")}>
                <section class="nib-settings-section">
                  <div
                    data-setting-row
                    class={`nib-setting-row ${rowMatches("storage destination local folder cloudflare r2") ? "is-search-match" : ""}`}
                  >
                    <span>{t("Storage")}</span>
                    <select
                      class="nib-input"
                      value={draft().storage.provider}
                      onChange={(e) =>
                        setDraft((p) => ({
                          ...p,
                          storage: { ...p.storage, provider: e.currentTarget.value },
                        }))
                      }
                    >
                      <option value="local_folder">{t("Local folder")}</option>
                      <option value="r2">{t("Cloudflare R2")}</option>
                    </select>
                  </div>

                  <Show when={draft().storage.provider === "local_folder"}>
                    <div
                      data-setting-row
                      class={`nib-setting-row ${rowMatches("images folder subfolder") ? "is-search-match" : ""}`}
                    >
                      <span>{t("Images folder")}</span>
                      <input
                        class="nib-input"
                        type="text"
                        placeholder="images"
                        style={{ width: "160px" }}
                        value={draft().storage.local_images_dir}
                        onInput={(e) =>
                          setDraft((p) => ({
                            ...p,
                            storage: {
                              ...p.storage,
                              local_images_dir: e.currentTarget.value.trim() || "images",
                            },
                          }))
                        }
                      />
                    </div>
                  </Show>

                  <div
                    data-setting-row
                    class={`nib-setting-row ${rowMatches("webp convert") ? "is-search-match" : ""}`}
                  >
                    <span>{t("WebP conversion")}</span>
                    <input
                      type="checkbox"
                      checked={draft().storage.auto_convert_webp}
                      onChange={(e) =>
                        setDraft((p) => ({
                          ...p,
                          storage: { ...p.storage, auto_convert_webp: e.currentTarget.checked },
                        }))
                      }
                    />
                  </div>

                  <Show when={draft().storage.auto_convert_webp}>
                    <div
                      data-setting-row
                      class={`nib-setting-row ${rowMatches("webp compression lossy lossless") ? "is-search-match" : ""}`}
                    >
                      <span>{t("WebP compression")}</span>
                      <select
                        class="nib-input"
                        value={draft().storage.webp_mode}
                        onChange={(e) =>
                          setDraft((p) => ({
                            ...p,
                            storage: { ...p.storage, webp_mode: e.currentTarget.value },
                          }))
                        }
                      >
                        <option value="lossy">{t("Lossy")}</option>
                        <option value="lossless">{t("Lossless")}</option>
                      </select>
                    </div>
                  </Show>

                  <Show
                    when={draft().storage.auto_convert_webp && draft().storage.webp_mode !== "lossless"}
                  >
                    <div
                      data-setting-row
                      class={`nib-setting-row ${rowMatches("webp quality") ? "is-search-match" : ""}`}
                    >
                      <span>{t("WebP quality")}</span>
                      <input
                        class="nib-input"
                        type="number"
                        min="10"
                        max="100"
                        style={{ width: "86px" }}
                        value={draft().storage.webp_quality}
                        onInput={(e) =>
                          setDraft((p) => ({
                            ...p,
                            storage: {
                              ...p.storage,
                              webp_quality: Math.min(
                                100,
                                Math.max(10, Number(e.currentTarget.value) || 85),
                              ),
                            },
                          }))
                        }
                      />
                    </div>
                  </Show>

                  <Show when={draft().storage.provider === "r2"}>
                    <div class="nib-r2-panel">
                      <div
                        data-setting-row
                        class={`nib-setting-row ${rowMatches("r2 account id cloudflare") ? "is-search-match" : ""}`}
                      >
                        <span>{t("Account ID")}</span>
                        <input
                          class="nib-input"
                          type="text"
                          style={{ width: "220px" }}
                          value={draft().storage.r2_account_id ?? ""}
                          onInput={(e) =>
                            setDraft((p) => ({
                              ...p,
                              storage: {
                                ...p.storage,
                                r2_account_id: e.currentTarget.value.trim() || null,
                              },
                            }))
                          }
                        />
                      </div>

                      <div
                        data-setting-row
                        class={`nib-setting-row ${rowMatches("r2 bucket cloudflare") ? "is-search-match" : ""}`}
                      >
                        <span>{t("Bucket")}</span>
                        <input
                          class="nib-input"
                          type="text"
                          style={{ width: "220px" }}
                          value={draft().storage.r2_bucket ?? ""}
                          onInput={(e) =>
                            setDraft((p) => ({
                              ...p,
                              storage: {
                                ...p.storage,
                                r2_bucket: e.currentTarget.value.trim() || null,
                              },
                            }))
                          }
                        />
                      </div>

                      <div
                        data-setting-row
                        class={`nib-setting-row ${rowMatches("r2 public url cloudflare") ? "is-search-match" : ""}`}
                      >
                        <span>{t("Public URL")}</span>
                        <input
                          class="nib-input"
                          type="url"
                          placeholder="https://..."
                          style={{ width: "220px" }}
                          value={draft().storage.r2_public_base_url ?? ""}
                          onInput={(e) =>
                            setDraft((p) => ({
                              ...p,
                              storage: {
                                ...p.storage,
                                r2_public_base_url: e.currentTarget.value.trim() || null,
                              },
                            }))
                          }
                        />
                      </div>

                      <div
                        data-setting-row
                        class={`nib-setting-row ${rowMatches("r2 access key id cloudflare") ? "is-search-match" : ""}`}
                      >
                        <span>{t("Access Key ID")}</span>
                        <input
                          class="nib-input"
                          type="password"
                          placeholder={
                            props.store.r2CredsStatus().has_access_key_id
                              ? props.store.r2CredsStatus().access_key_id_preview ?? t("Stored")
                              : ""
                          }
                          style={{ width: "220px" }}
                          value={r2AccessKey()}
                          onInput={(e) => setR2AccessKey(e.currentTarget.value)}
                        />
                      </div>

                      <div
                        data-setting-row
                        class={`nib-setting-row ${rowMatches("r2 secret access key cloudflare") ? "is-search-match" : ""}`}
                      >
                        <span>{t("Secret Key")}</span>
                        <input
                          class="nib-input"
                          type="password"
                          placeholder={
                            props.store.r2CredsStatus().has_secret_access_key ? t("Stored") : ""
                          }
                          style={{ width: "220px" }}
                          value={r2SecretKey()}
                          onInput={(e) => setR2SecretKey(e.currentTarget.value)}
                        />
                      </div>

                      <div class="nib-setting-row">
                        <span class="nib-setting-hint">{credMessage() ?? ""}</span>
                        <div style={{ display: "flex", gap: "8px" }}>
                          <button
                            type="button"
                            class="nib-secondary-btn"
                            disabled={r2Busy()}
                            onClick={() => void handleTestR2()}
                          >
                            {t("Test Connection")}
                          </button>
                          <button
                            type="button"
                            class="nib-secondary-btn"
                            onClick={() => void handleClearCreds()}
                          >
                            {t("Clear")}
                          </button>
                          <button
                            type="button"
                            class="nib-secondary-btn"
                            onClick={() => void handleSaveCredsOnly()}
                          >
                            {t("Save Keys")}
                          </button>
                        </div>
                      </div>
                    </div>

                    <Show when={props.store.rootDir()}>
                      <div
                        data-setting-row
                        class={`nib-setting-row ${rowMatches("share vault config .nib bucket") ? "is-search-match" : ""}`}
                      >
                        <span>{t("Share bucket in vault (.nib/config.toml)")}</span>
                        <button
                          type="button"
                          class="nib-secondary-btn"
                          disabled={r2Busy()}
                          onClick={() => void handleSaveVaultStorage()}
                        >
                          {t("Save to Vault")}
                        </button>
                      </div>

                      <Show when={(localImages()?.image_count ?? 0) > 0 || migrateMsg()}>
                        <div
                          data-setting-row
                          class={`nib-setting-row ${rowMatches("move migrate local images r2 offload") ? "is-search-match" : ""}`}
                        >
                          <span>
                            {localImages() && localImages()!.image_count > 0
                              ? t("{count} local images in vault ({size})", {
                                  count: localImages()!.image_count,
                                  size: formatBytes(localImages()!.total_bytes),
                                })
                              : t("Move local images to R2")}
                          </span>
                          <button
                            type="button"
                            class="nib-secondary-btn"
                            disabled={r2Busy() || (localImages()?.image_count ?? 0) === 0}
                            onClick={() => void handleOffloadToR2()}
                          >
                            {t("Move to R2")}
                          </button>
                        </div>
                      </Show>

                      <Show when={migrateMsg()}>
                        <div class="nib-setting-row">
                          <span class="nib-setting-hint">{migrateMsg()}</span>
                        </div>
                      </Show>
                    </Show>
                  </Show>

                  <div
                    data-setting-row
                    class={`nib-setting-row ${rowMatches("trash purge image") ? "is-search-match" : ""}`}
                  >
                    <span>{t("Trash ({count})", { count: props.store.trashedCount() })}</span>
                    <button
                      class="nib-secondary-btn"
                      onClick={() => void props.store.purgeTrash()}
                    >
                      {t("Purge")}
                    </button>
                  </div>
                </section>
              </Show>

              <Show when={showSection("keybinds")}>
                <KeymapSettings
                  config={draft()}
                  onChange={setDraft}
                  onMessage={props.store.showToast}
                  query={qLower()}
                  target={keyScope()}
                />
              </Show>
            </div>

            <div class="nib-modal-footer">
              <span class="nib-config-path" title={props.store.configPaths().global_config_file}>
                {props.store.configPaths().global_config_file}
              </span>
              <div style={{ display: "flex", gap: "8px" }}>
                <button
                  class="nib-secondary-btn"
                  onClick={() => {
                    props.store.setSettingsOpen(false);
                    props.store.focusEditor();
                  }}
                >
                  {t("Cancel")}
                </button>
                <button class="nib-primary-btn" onClick={() => void handleSave()}>
                  {t("Save")}
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </Show>
  );
}
