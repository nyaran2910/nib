import {
  Code2,
  FolderOpen,
  FolderTree,
  GitBranch,
  Image as ImageIcon,
  Keyboard,
  Layers,
  Layout,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Sliders,
  X,
} from "lucide-solid";
import { For, Show, createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import { pluginRegistry } from "../plugins/registry";
import {
  DEFAULT_CONFIG,
  pickFolderDialog,
  suggestDirectories,
  type AppConfig,
  type StatusBarAlign,
  type StatusBarItemConfig,
  type StatusBarVisibility,
  type VaultMode,
} from "../state/ipc";
import type { WindowStore } from "../state/store";
import { createBottomSheetDrag } from "../utils/bottomSheetDrag";
import {
  eventToBindingString,
  formatKeyCaps,
  isMacPlatform,
  matchesKeybindQuery,
} from "../utils/keybinds";
import { isMobileUI } from "../utils/longPress";
import { createPresence } from "../utils/presence";
import { STATUSBAR_ITEM_META } from "./StatusBar";

type SectionId = "general" | "sync" | "ui" | "editor" | "explorer" | "sessions" | "storage" | "keybinds";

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

const COMMON_HIDDEN_EXTENSIONS = [
  "png",
  "jpg",
  "jpeg",
  "webp",
  "gif",
  "svg",
  "pdf",
  "json",
  "toml",
  "yaml",
  "log",
  "lock",
  "zip",
  "mp4",
  "mp3",
];

const SECTIONS: Array<{ id: SectionId; label: string; keywords: string }> = [
  { id: "general", label: "General", keywords: "general theme light dark system animations motion transition startup empty last tab directory panel resize step" },
  { id: "sync", label: "Vault & Sync", keywords: "vault sync git github icloud local repo url token pat branch interval commit message startup" },
  { id: "ui", label: "UI", keywords: "ui tabbar topbar statusbar status bar hover command hidden align order left center right sidebar search render vim window settings visibility" },
  { id: "editor", label: "Editor", keywords: "editor vim render rich minimal raw frontmatter properties font family mono size line numbers relative absolute width centered full auto save" },
  { id: "explorer", label: "Explorer & Containers", keywords: "containers explorer properties keymap vim emacs standard hidden ignored dotfile gitignore file types extensions hide" },
  { id: "sessions", label: "Sessions", keywords: "session tmux resurrect restore startup auto save interval ring buffer history" },
  { id: "storage", label: "Images", keywords: "image storage folder webp quality cloudflare r2 bucket key trash" },
  { id: "keybinds", label: "Keybinds", keywords: "keybind keybinding hotkey shortcut command mac windows" },
];

export function SettingsModal(props: { store: WindowStore }) {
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
  const [cmdVersion, setCmdVersion] = createSignal(0);
  const [recordingKeybindId, setRecordingKeybindId] = createSignal<string | null>(null);
  const [keybindFilter, setKeybindFilter] = createSignal("");
  const [customExtDraft, setCustomExtDraft] = createSignal("");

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

  const unsub = pluginRegistry.onChange(() => setCmdVersion((v) => v + 1));
  onCleanup(unsub);

  createEffect(() => {
    if (props.store.settingsOpen()) {
      setDraft(structuredClone(props.store.config()));
      setSearch("");
      setPane("nav");
      setFocusedRowIdx(0);
      setDirDropdownOpen(false);
      setRecordingKeybindId(null);
      setKeybindFilter("");
      setCustomExtDraft("");
      setR2AccessKey("");
      setR2SecretKey("");
      setCredMessage(null);
      setVaultStatusMsg(null);
      setGithubTokenDraft("");
      void props.store.refreshR2CredsStatus();
      void props.store.refreshTrashCount();
      void props.store.refreshVaultInfo().then((info) => {
        const m =
          info.state.mode === "github" || info.state.mode === "icloud" || info.state.mode === "local"
            ? info.state.mode
            : "local";
        setVaultMode(m);
        setVaultPathDraft(info.state.vault_path ?? "");
        setGithubRepoDraft(info.state.github_repo ?? "");
        setGithubBranchDraft(info.state.github_branch || "main");
        setSyncIntervalDraft(info.state.sync_interval_min ?? 5);
        setSyncOnStartupDraft(info.state.sync_on_startup ?? true);
        setCommitTemplateDraft(info.state.commit_message_template || "sync: {{date}} ({{device}})");
      });
      if (typeof window === "undefined" || window.innerWidth > 768) {
        queueMicrotask(() => searchInputRef?.focus());
      }
    }
  });

  const isMobileSettings = () => props.store.isMobile() || isMobileUI();
  const presence = createPresence(() => props.store.settingsOpen());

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
      ? SECTIONS.filter((s) => s.id === "general" || s.id === "sync" || s.id === "editor" || s.id === "storage")
      : SECTIONS;
  });

  const qLower = () => search().trim().toLowerCase();
  const isSearching = () => qLower().length > 0;
  const rowMatches = (text: string) => isSearching() && text.toLowerCase().includes(qLower());

  const matchingSections = createMemo(() => {
    const q = qLower();
    const base = visibleSections();
    if (!q) return base;
    return base.filter((s) => {
      if (s.label.toLowerCase().includes(q) || s.keywords.includes(q)) return true;
      if (s.id === "keybinds") {
        return pluginRegistry.getCommands().some((c) => {
          const binding = draft().keybindings[c.id] ?? "";
          return (
            `${c.category ?? ""} ${c.title} ${c.id}`.toLowerCase().includes(q) ||
            matchesKeybindQuery(binding, q)
          );
        });
      }
      return false;
    });
  });

  createEffect(() => {
    const list = matchingSections();
    if (list.length > 0 && !list.some((s) => s.id === activeSection())) {
      setActiveSection(list[0].id);
    }
  });

  const filteredCommands = createMemo(() => {
    cmdVersion();
    const q = qLower() || keybindFilter().trim().toLowerCase();
    return pluginRegistry.getCommands().filter((cmd) => {
      if (!q) return true;
      const binding = draft().keybindings[cmd.id] ?? "";
      return (
        `${cmd.category ?? ""} ${cmd.title} ${cmd.id}`.toLowerCase().includes(q) ||
        matchesKeybindQuery(binding, q)
      );
    });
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
    if (r2AccessKey().trim() || r2SecretKey().trim()) {
      await props.store.saveR2Creds(r2AccessKey().trim() || null, r2SecretKey().trim() || null);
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

  const handleApplyVault = async () => {
    if (vaultBusy()) return;
    setVaultBusy(true);
    setVaultStatusMsg(null);
    try {
      const res = await props.store.runVaultSetup({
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
      setVaultStatusMsg(res.sync_result?.message ?? `Vault active (${res.info.state.mode})`);
    } catch (err) {
      setVaultStatusMsg(String(err));
    } finally {
      setVaultBusy(false);
    }
  };

  const handleClearGithubToken = async () => {
    await props.store.clearGithubPat();
    setGithubTokenDraft("");
    setVaultStatusMsg("Token cleared");
  };

  const handleBrowseVaultPath = async () => {
    const picked = await pickFolderDialog();
    if (picked) setVaultPathDraft(picked);
  };

  const handleSaveCredsOnly = async () => {
    await props.store.saveR2Creds(r2AccessKey().trim() || null, r2SecretKey().trim() || null);
    setR2AccessKey("");
    setR2SecretKey("");
    setCredMessage("Saved locally");
  };

  const handleClearCreds = async () => {
    await props.store.clearR2Creds();
    setCredMessage("Cleared");
  };

  const updateKeybinding = (action: string, value: string) => {
    setDraft((prev) => ({
      ...prev,
      // Persist explicit "" so cleared defaults are NOT re-populated by Rust on next startup
      keybindings: { ...prev.keybindings, [action]: value.trim() },
    }));
  };

  const resetAllKeybindings = () => {
    setDraft((prev) => ({
      ...prev,
      keybindings: structuredClone(DEFAULT_CONFIG.keybindings),
    }));
    props.store.showToast("Keybinds reset to defaults");
  };

  const toggleDraftHiddenExt = (rawExt: string) => {
    const ext = rawExt.replace(/^\./, "").trim().toLowerCase();
    if (!ext) return;
    setDraft((prev) => {
      const current = (prev.explorer.hidden_extensions ?? []).map((e) =>
        e.replace(/^\./, "").toLowerCase(),
      );
      const exists = current.includes(ext);
      const next = exists ? current.filter((e) => e !== ext) : [...current, ext];
      return { ...prev, explorer: { ...prev.explorer, hidden_extensions: next } };
    });
  };

  const addCustomHiddenExt = () => {
    const raw = customExtDraft()
      .split(/[,\s]+/)
      .map((s) => s.replace(/^\./, "").trim().toLowerCase())
      .filter(Boolean);
    if (raw.length === 0) return;
    setDraft((prev) => {
      const set = new Set(
        (prev.explorer.hidden_extensions ?? []).map((e) => e.replace(/^\./, "").toLowerCase()),
      );
      for (const ext of raw) set.add(ext);
      return { ...prev, explorer: { ...prev.explorer, hidden_extensions: Array.from(set) } };
    });
    setCustomExtDraft("");
  };

  const removeDraftHiddenPath = (targetPath: string) => {
    setDraft((prev) => ({
      ...prev,
      explorer: {
        ...prev.explorer,
        hidden_paths: (prev.explorer.hidden_paths ?? []).filter((p) => p !== targetPath),
      },
    }));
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

  // Live Obsidian-style keybind capture while a keybind row is recording
  createEffect(() => {
    const recId = recordingKeybindId();
    if (!recId) return;
    const onCapture = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") {
        setRecordingKeybindId(null);
        return;
      }
      if (e.key === "Backspace" || e.key === "Delete") {
        updateKeybinding(recId, "");
        setRecordingKeybindId(null);
        return;
      }
      const captured = eventToBindingString(e);
      if (captured) {
        const dup = Object.entries(draft().keybindings).find(
          ([id, val]) => id !== recId && val.toLowerCase() === captured.toLowerCase(),
        );
        updateKeybinding(recId, captured);
        if (dup) {
          props.store.showToast(`Conflict: also bound to ${dup[0]}`);
        }
        setRecordingKeybindId(null);
      }
    };
    window.addEventListener("keydown", onCapture, true);
    onCleanup(() => window.removeEventListener("keydown", onCapture, true));
  });

  const handleKeyDown = (e: KeyboardEvent) => {
    if (recordingKeybindId()) return;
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
      case "explorer":
        return <FolderTree size={14} />;
      case "sessions":
        return <Layers size={14} />;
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
        onClick={(e) => {
          if (e.target === e.currentTarget) {
            props.store.setSettingsOpen(false);
            if (!isMobileSettings()) props.store.focusEditor();
          }
        }}
      >
        <div
          ref={sheetRef}
          class="nib-settings-window"
          role="dialog"
          aria-label="Settings"
          onKeyDown={handleKeyDown}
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
              Cancel
            </button>
            <span class="nib-settings-mobile-title">Settings</span>
            <button
              type="button"
              class="nib-mobile-done-btn"
              onClick={() => void handleSave()}
            >
              Done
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
                placeholder="Search…"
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
                    <span>{sec.label}</span>
                  </button>
                )}
              </For>
            </nav>
          </aside>

          <div class="nib-settings-content">
            <div class="nib-modal-header">
              <span>
                {isSearching()
                  ? `Search`
                  : SECTIONS.find((s) => s.id === activeSection())?.label}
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
                    class={`nib-setting-row ${rowMatches("theme light dark system") ? "is-search-match" : ""}`}
                  >
                    <span>Theme</span>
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
                      <option value="system">System</option>
                      <option value="light">Light</option>
                      <option value="dark">Dark</option>
                    </select>
                  </div>

                  <div
                    data-setting-row
                    class={`nib-setting-row ${rowMatches("animations motion transitions smooth") ? "is-search-match" : ""}`}
                  >
                    <span>Animations</span>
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
                    class={`nib-setting-row nib-desktop-only ${rowMatches("startup empty tab last note open") ? "is-search-match" : ""}`}
                  >
                    <span>On startup</span>
                    <select
                      class="nib-input"
                      value={draft().startup_behavior}
                      onChange={(e) =>
                        setDraft((p) => ({ ...p, startup_behavior: e.currentTarget.value }))
                      }
                    >
                      <option value="empty">Empty tab</option>
                      <option value="last_note">Last opened note</option>
                    </select>
                  </div>

                  <div
                    data-setting-row
                    class={`nib-setting-row nib-desktop-only ${rowMatches("default directory startup folder path") ? "is-search-match" : ""}`}
                  >
                    <span>Default directory</span>
                    <div class="nib-dir-autocomplete">
                      <input
                        class="nib-input nib-input-mono"
                        type="text"
                        placeholder="~/Notes"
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
                    <span>Panel resize step (px)</span>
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
                    <span>Tab bar</span>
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
                    <span>Sidebar search</span>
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
                    <span>Status bar visibility</span>
                    <select
                      class="nib-input"
                      value={draft().statusbar?.visibility ?? "always"}
                      onChange={(e) =>
                        updateStatusBarVisibility(e.currentTarget.value as StatusBarVisibility)
                      }
                    >
                      <option value="always">Always visible</option>
                      <option value="hover">Show on bottom hover</option>
                      <option value="command">Show on command only</option>
                      <option value="hidden">Always hidden</option>
                    </select>
                  </div>

                  <div class="nib-sb-editor">
                    <div class="nib-sb-editor-header">
                      <span class="nib-sb-editor-title">Status bar layout &amp; items</span>
                      <button
                        type="button"
                        class="nib-secondary-btn nib-sb-reset-btn"
                        onClick={resetStatusBarItems}
                      >
                        Reset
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
                              class={`nib-setting-row nib-sb-item-row ${!item.visible ? "is-disabled" : ""} ${isDragging() ? "is-dragging" : ""} ${rowMatches(`status bar ${meta().label} ${meta().description} ${item.id}`) ? "is-search-match" : ""}`}
                              style={
                                isDragging()
                                  ? {
                                      transform: `translate3d(0, ${sbDragY()}px, 0) scale(1.015)`,
                                    }
                                  : undefined
                              }
                            >
                              <div class="nib-sb-item-left">
                                <span class="nib-sb-item-label" title={meta().description}>
                                  {meta().label}
                                </span>
                              </div>

                              <div class="nib-sb-item-controls">
                                <div class="nib-sb-align-seg" role="group" aria-label="Alignment">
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
                                  aria-label={`Show ${meta().label}`}
                                  onChange={(e) =>
                                    patchStatusBarItem(item.id, {
                                      visible: e.currentTarget.checked,
                                    })
                                  }
                                />
                                <button
                                  type="button"
                                  class="nib-sb-drag-handle"
                                  title="Drag to reorder"
                                  aria-label={`Reorder ${meta().label}`}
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
                    <span>Render mode</span>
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
                      <option value="rich">Rich</option>
                      <option value="minimal">Minimal</option>
                      <option value="raw">Raw</option>
                    </select>
                  </div>
                  <div
                    data-setting-row
                    class={`nib-setting-row ${rowMatches("editor width centered full page") ? "is-search-match" : ""}`}
                  >
                    <span>Editor width</span>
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
                      <option value="centered">Centered</option>
                      <option value="full">Full width</option>
                    </select>
                  </div>
                  <div
                    data-setting-row
                    class={`nib-setting-row ${rowMatches("line numbers relative absolute off") ? "is-search-match" : ""}`}
                  >
                    <span>Line numbers</span>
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
                      <option value="relative">Relative</option>
                      <option value="absolute">Absolute</option>
                      <option value="off">Off</option>
                    </select>
                  </div>
                  <div
                    data-setting-row
                    class={`nib-setting-row ${rowMatches("vim mode") ? "is-search-match" : ""}`}
                  >
                    <span>Vim mode</span>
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
                    <span>Font family</span>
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
                        {(preset) => <option value={preset.value}>{preset.label}</option>}
                      </For>
                    </select>
                  </div>
                  <div
                    data-setting-row
                    class={`nib-setting-row ${rowMatches("monospace code font jetbrains sf mono") ? "is-search-match" : ""}`}
                  >
                    <span>Monospace font</span>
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
                        {(preset) => <option value={preset.value}>{preset.label}</option>}
                      </For>
                    </select>
                  </div>
                  <div
                    data-setting-row
                    class={`nib-setting-row ${rowMatches("font size") ? "is-search-match" : ""}`}
                  >
                    <span>Font size</span>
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
                    <span>Show frontmatter in editor</span>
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
                    <span>Auto-save (ms)</span>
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

              <Show when={showSection("explorer")}>
                <section class="nib-settings-section">
                  <div
                    data-setting-row
                    class={`nib-setting-row ${rowMatches("explorer keymap vim emacs standard") ? "is-search-match" : ""}`}
                  >
                    <span>Explorer keymap</span>
                    <select
                      class="nib-input"
                      value={draft().explorer.keymap_mode}
                      onChange={(e) =>
                        setDraft((p) => ({
                          ...p,
                          explorer: { ...p.explorer, keymap_mode: e.currentTarget.value },
                        }))
                      }
                    >
                      <option value="vim">Vim</option>
                      <option value="emacs">Emacs</option>
                      <option value="standard">Standard</option>
                    </select>
                  </div>
                  <div
                    data-setting-row
                    class={`nib-setting-row ${rowMatches("properties keymap vim standard") ? "is-search-match" : ""}`}
                  >
                    <span>Properties keymap</span>
                    <select
                      class="nib-input"
                      value={draft().properties.keymap_mode}
                      onChange={(e) =>
                        setDraft((p) => ({
                          ...p,
                          properties: { ...p.properties, keymap_mode: e.currentTarget.value },
                        }))
                      }
                    >
                      <option value="vim">Vim</option>
                      <option value="standard">Standard</option>
                    </select>
                  </div>

                  <div
                    data-setting-row
                    class={`nib-setting-row ${rowMatches("show hidden dotfiles .config H") ? "is-search-match" : ""}`}
                  >
                    <span>Show hidden files & dotfiles (H)</span>
                    <input
                      type="checkbox"
                      checked={draft().explorer.show_hidden}
                      onChange={(e) =>
                        setDraft((p) => ({
                          ...p,
                          explorer: { ...p.explorer, show_hidden: e.currentTarget.checked },
                        }))
                      }
                    />
                  </div>

                  <div
                    data-setting-row
                    class={`nib-setting-row ${rowMatches("show gitignored files .gitignore I") ? "is-search-match" : ""}`}
                  >
                    <span>Show gitignored files (I)</span>
                    <input
                      type="checkbox"
                      checked={draft().explorer.show_ignored}
                      onChange={(e) =>
                        setDraft((p) => ({
                          ...p,
                          explorer: { ...p.explorer, show_ignored: e.currentTarget.checked },
                        }))
                      }
                    />
                  </div>

                  <div class="nib-setting-block">
                    <div class="nib-setting-block-header">
                      <span>Hidden file types</span>
                      <span class="nib-setting-hint">Toggle with H in Explorer</span>
                    </div>
                    <div class="nib-ext-chips">
                      <For
                        each={Array.from(
                          new Set([
                            ...COMMON_HIDDEN_EXTENSIONS,
                            ...(draft().explorer.hidden_extensions ?? []).map((e) =>
                              e.replace(/^\./, "").toLowerCase(),
                            ),
                          ]),
                        )}
                      >
                        {(ext) => {
                          const isHidden = () =>
                            (draft().explorer.hidden_extensions ?? []).some(
                              (e) => e.replace(/^\./, "").toLowerCase() === ext,
                            );
                          return (
                            <button
                              type="button"
                              class={`nib-ext-chip ${isHidden() ? "is-selected" : ""}`}
                              onClick={() => toggleDraftHiddenExt(ext)}
                            >
                              .{ext}
                            </button>
                          );
                        }}
                      </For>
                    </div>
                    <div class="nib-ext-add-row">
                      <input
                        class="nib-input nib-input-mono"
                        type="text"
                        placeholder="Add extension (e.g. bak, csv)"
                        value={customExtDraft()}
                        onInput={(e) => setCustomExtDraft(e.currentTarget.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            e.stopPropagation();
                            addCustomHiddenExt();
                          }
                        }}
                      />
                      <button
                        type="button"
                        class="nib-secondary-btn"
                        onClick={addCustomHiddenExt}
                      >
                        <span style={{ display: "inline-flex", "align-items": "center", gap: "4px" }}>
                          <Plus size={12} />
                          Add
                        </span>
                      </button>
                    </div>
                  </div>

                  <div class="nib-setting-block">
                    <div class="nib-setting-block-header">
                      <span>Hidden files & folders</span>
                      <span class="nib-setting-hint">Right-click in Explorer to hide</span>
                    </div>
                    <Show
                      when={(draft().explorer.hidden_paths ?? []).length > 0}
                      fallback={
                        <div class="nib-setting-hint" style={{ padding: "4px 2px" }}>
                          No manually hidden files or folders.
                        </div>
                      }
                    >
                      <div class="nib-hidden-path-list">
                        <For each={draft().explorer.hidden_paths ?? []}>
                          {(p) => (
                            <div class="nib-hidden-path-row">
                              <span class="nib-hidden-path-text">{p}</span>
                              <button
                                type="button"
                                class="nib-row-btn"
                                title="Unhide"
                                onClick={() => removeDraftHiddenPath(p)}
                              >
                                <X size={12} />
                              </button>
                            </div>
                          )}
                        </For>
                      </div>
                    </Show>
                  </div>
                </section>
              </Show>

              <Show when={showSection("sessions")}>
                <section class="nib-settings-section">
                  <div
                    data-setting-row
                    class={`nib-setting-row ${rowMatches("restore last session startup") ? "is-search-match" : ""}`}
                  >
                    <span>Restore last session on startup</span>
                    <input
                      type="checkbox"
                      checked={draft().session.restore_on_startup}
                      onChange={(e) =>
                        setDraft((p) => ({
                          ...p,
                          session: { ...p.session, restore_on_startup: e.currentTarget.checked },
                        }))
                      }
                    />
                  </div>
                  <div
                    data-setting-row
                    class={`nib-setting-row ${rowMatches("auto save interval minutes resurrect") ? "is-search-match" : ""}`}
                  >
                    <span>Auto-save interval (min, 0 = off)</span>
                    <input
                      class="nib-input"
                      type="number"
                      min="0"
                      max="240"
                      style={{ width: "86px" }}
                      value={draft().session.auto_save_interval_min}
                      onInput={(e) =>
                        setDraft((p) => ({
                          ...p,
                          session: {
                            ...p.session,
                            auto_save_interval_min: Math.max(0, Number(e.currentTarget.value) || 0),
                          },
                        }))
                      }
                    />
                  </div>
                  <div
                    data-setting-row
                    class={`nib-setting-row ${rowMatches("ring buffer history size") ? "is-search-match" : ""}`}
                  >
                    <span>Auto history size</span>
                    <input
                      class="nib-input"
                      type="number"
                      min="1"
                      max="50"
                      style={{ width: "86px" }}
                      value={draft().session.ring_buffer_size}
                      onInput={(e) =>
                        setDraft((p) => ({
                          ...p,
                          session: {
                            ...p.session,
                            ring_buffer_size: Math.max(1, Number(e.currentTarget.value) || 8),
                          },
                        }))
                      }
                    />
                  </div>
                </section>
              </Show>

              <Show when={showSection("sync")}>
                <section class="nib-settings-section">
                  <div
                    data-setting-row
                    class={`nib-setting-row ${rowMatches("vault storage mode github icloud local") ? "is-search-match" : ""}`}
                  >
                    <span>Vault mode</span>
                    <select
                      class="nib-input"
                      value={vaultMode()}
                      onChange={(e) => setVaultMode(e.currentTarget.value as VaultMode)}
                    >
                      <option value="github">GitHub Sync</option>
                      <option value="icloud">iCloud Drive</option>
                      <option value="local">Local folder</option>
                    </select>
                  </div>

                  <Show when={props.store.vaultInfo().platform !== "mobile" && vaultMode() !== "icloud"}>
                    <div
                      data-setting-row
                      class={`nib-setting-row ${rowMatches("vault folder path local") ? "is-search-match" : ""}`}
                    >
                      <span>Vault folder</span>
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
                          title="Choose Folder"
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
                          : "iCloud Drive requires an iCloud-signed build on iOS (personal sideloads use GitHub or Local)."}
                      </span>
                    </div>
                  </Show>

                  <Show when={vaultMode() === "github"}>
                    <div class="nib-r2-panel">
                      <div
                        data-setting-row
                        class={`nib-setting-row ${rowMatches("github repo url repository") ? "is-search-match" : ""}`}
                      >
                        <span>Repository URL</span>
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
                        <span>Branch</span>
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
                        <span>Personal Access Token</span>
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
                                ? props.store.vaultInfo().github_token_preview ?? "Stored"
                                : "ghp_… / github_pat_…"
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
                              Clear
                            </button>
                          </Show>
                        </div>
                      </div>

                      <div
                        data-setting-row
                        class={`nib-setting-row ${rowMatches("auto sync interval minutes") ? "is-search-match" : ""}`}
                      >
                        <span>Auto-sync interval (min)</span>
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
                        <span>Sync on startup</span>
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
                        <span>Commit message</span>
                        <input
                          class="nib-input"
                          type="text"
                          style={{ width: "240px" }}
                          placeholder="sync: {{date}} ({{device}})"
                          value={commitTemplateDraft()}
                          onInput={(e) => setCommitTemplateDraft(e.currentTarget.value)}
                        />
                      </div>
                    </div>
                  </Show>

                  <div class="nib-setting-row">
                    <span class="nib-setting-hint">
                      {vaultStatusMsg() ??
                        (props.store.vaultInfo().state.last_synced_at
                          ? `Last synced: ${new Date(props.store.vaultInfo().state.last_synced_at!).toLocaleTimeString()}`
                          : "Stored locally in state.json (not in config.toml)")}
                    </span>
                    <div style={{ display: "flex", gap: "8px" }}>
                      <Show
                        when={
                          props.store.vaultInfo().state.mode === "github" &&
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
                            Sync Now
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
                          ? "Applying…"
                          : vaultMode() === "github"
                            ? "Connect & Sync"
                            : "Apply Vault"}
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
                    <span>Storage</span>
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
                      <option value="local_folder">Local folder</option>
                      <option value="r2">Cloudflare R2</option>
                    </select>
                  </div>

                  <Show when={draft().storage.provider === "local_folder"}>
                    <div
                      data-setting-row
                      class={`nib-setting-row ${rowMatches("images folder subfolder") ? "is-search-match" : ""}`}
                    >
                      <span>Images folder</span>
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
                    <span>WebP conversion</span>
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
                      class={`nib-setting-row ${rowMatches("webp quality") ? "is-search-match" : ""}`}
                    >
                      <span>WebP quality</span>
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
                                Math.max(10, Number(e.currentTarget.value) || 82),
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
                        <span>Account ID</span>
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
                        <span>Bucket</span>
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
                        <span>Public URL</span>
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
                        <span>Access Key ID</span>
                        <input
                          class="nib-input"
                          type="password"
                          placeholder={
                            props.store.r2CredsStatus().has_access_key_id
                              ? props.store.r2CredsStatus().access_key_id_preview ?? "Stored"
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
                        <span>Secret Key</span>
                        <input
                          class="nib-input"
                          type="password"
                          placeholder={
                            props.store.r2CredsStatus().has_secret_access_key ? "Stored" : ""
                          }
                          style={{ width: "220px" }}
                          value={r2SecretKey()}
                          onInput={(e) => setR2SecretKey(e.currentTarget.value)}
                        />
                      </div>

                      <div class="nib-setting-row">
                        <span class="nib-setting-hint">{credMessage() ?? ""}</span>
                        <div style={{ display: "flex", gap: "8px" }}>
                          <button class="nib-secondary-btn" onClick={() => void handleClearCreds()}>
                            Clear
                          </button>
                          <button
                            class="nib-secondary-btn"
                            onClick={() => void handleSaveCredsOnly()}
                          >
                            Save Keys
                          </button>
                        </div>
                      </div>
                    </div>
                  </Show>

                  <div
                    data-setting-row
                    class={`nib-setting-row ${rowMatches("trash purge image") ? "is-search-match" : ""}`}
                  >
                    <span>Trash ({props.store.trashedCount()})</span>
                    <button
                      class="nib-secondary-btn"
                      onClick={() => void props.store.purgeTrash()}
                    >
                      Purge
                    </button>
                  </div>
                </section>
              </Show>

              <Show when={showSection("keybinds")}>
                <section class="nib-settings-section">
                  <div class="nib-keybinds-toolbar">
                    <div class="nib-keybinds-filter-wrap">
                      <Search size={13} class="nib-settings-search-ico" />
                      <input
                        class="nib-keybinds-filter-input"
                        type="text"
                        placeholder={`Filter commands or keys (e.g. ${isMacPlatform() ? "cmd f" : "ctrl f"})…`}
                        value={keybindFilter()}
                        onInput={(e) => setKeybindFilter(e.currentTarget.value)}
                      />
                    </div>
                    <button
                      type="button"
                      class="nib-secondary-btn"
                      onClick={resetAllKeybindings}
                    >
                      Reset all
                    </button>
                  </div>

                  <div class="nib-keybinds-list">
                    <For each={filteredCommands()}>
                      {(cmd) => {
                        const binding = () => draft().keybindings[cmd.id] ?? "";
                        const defaultBinding = () =>
                          DEFAULT_CONFIG.keybindings[cmd.id] ?? cmd.defaultKeybinding ?? "";
                        const caps = () => formatKeyCaps(binding());
                        const isRec = () => recordingKeybindId() === cmd.id;
                        const isModified = () => binding() !== defaultBinding();

                        return (
                          <div
                            data-setting-row
                            class={`nib-setting-row nib-keybind-row ${rowMatches(`${cmd.category ?? ""} ${cmd.title} ${cmd.id}`) || (isSearching() && matchesKeybindQuery(binding(), qLower())) ? "is-search-match" : ""}`}
                          >
                            <div class="nib-shortcut-info">
                              <Show when={cmd.category}>
                                <span class="nib-shortcut-cat">{cmd.category}</span>
                              </Show>
                              <span class="nib-shortcut-title">{cmd.title}</span>
                            </div>

                            <div class="nib-shortcut-controls">
                              <button
                                type="button"
                                class={`nib-keybind-pill-btn ${isRec() ? "is-recording" : ""} ${caps().length === 0 ? "is-unset" : ""}`}
                                title="Click and press shortcut keys (Backspace to clear, Esc to cancel)"
                                onClick={() => setRecordingKeybindId(isRec() ? null : cmd.id)}
                              >
                                <Show
                                  when={!isRec()}
                                  fallback={
                                    <span class="nib-keybind-rec-label">
                                      <Keyboard size={11} />
                                      <span>Press keys…</span>
                                    </span>
                                  }
                                >
                                  <Show
                                    when={caps().length > 0}
                                    fallback={<span>Blank</span>}
                                  >
                                    <span class="nib-keycap-group">
                                      <For each={caps()}>
                                        {(cap) => <kbd class="nib-keycap">{cap}</kbd>}
                                      </For>
                                    </span>
                                  </Show>
                                </Show>
                              </button>

                              <Show when={isModified() && !isRec()}>
                                <button
                                  type="button"
                                  class="nib-row-btn"
                                  title="Reset to default"
                                  onClick={() => updateKeybinding(cmd.id, defaultBinding())}
                                >
                                  <RotateCcw size={12} />
                                </button>
                              </Show>
                              <Show when={binding() && !isRec()}>
                                <button
                                  type="button"
                                  class="nib-row-btn"
                                  title="Clear keybind"
                                  onClick={() => updateKeybinding(cmd.id, "")}
                                >
                                  <X size={12} />
                                </button>
                              </Show>
                            </div>
                          </div>
                        );
                      }}
                    </For>
                  </div>
                </section>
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
                  Cancel
                </button>
                <button class="nib-primary-btn" onClick={() => void handleSave()}>
                  Save
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </Show>
  );
}
