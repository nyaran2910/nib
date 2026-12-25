import { invoke } from "@tauri-apps/api/core";
import { For, Show, createEffect, createMemo, createResource, createSignal, type JSX } from "solid-js";
import { t } from "../i18n";
import { describeSync, translateError } from "../i18n/messages";
import {
  saveVaultHistory,
  syncVaultNow,
  vaultSetupCode,
  type VaultSettingsPatch,
  type VaultSyncState,
} from "../state/ipc";
import type { WindowStore } from "../state/store";
import { copyPreparedText } from "../utils/clipboard";

const MODE_LABELS: Record<string, string> = {
  github: "GitHub Sync",
  r2: "Cloudflare R2",
  icloud: "iCloud Drive",
  local: "Local Folder",
};

function when(iso?: string | null): string {
  if (!iso) return t("Never");
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}

/** Settings → Vault & Sync: every vault on this device, each with its own sync settings. */
export function VaultSettings(props: { store: WindowStore; rowMatches: (text: string) => boolean }) {
  const info = () => props.store.vaultInfo();
  const vaults = () => info().vaults;
  const [selectedId, setSelectedId] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal(false);
  const [message, setMessage] = createSignal<string | null>(null);

  // Start at the window's vault, else the current one
  createEffect(() => {
    const list = vaults();
    const sel = selectedId();
    if (sel && list.some((v) => v.id === sel)) return;
    const own = info().state.initialized ? info().state.id : null;
    setSelectedId(own ?? info().current_vault ?? list[0]?.id ?? null);
  });

  const vault = createMemo<VaultSyncState | null>(() => vaults().find((v) => v.id === selectedId()) ?? null);

  const [endpoint] = createResource(selectedId, async (vaultId) =>
    invoke<string>("remote_mcp_endpoint", { vaultId, copyKey: false })
      .then(url => ({ vaultId, url })).catch(() => null),
  );

  const patch = async (p: VaultSettingsPatch) => {
    const v = vault();
    if (!v) return;
    try {
      await props.store.updateVault(v.id, p);
      setMessage(null);
    } catch (err) {
      setMessage(translateError(err));
    }
  };

  const run = async (work: () => Promise<string>) => {
    setBusy(true);
    setMessage(null);
    try {
      setMessage(await work());
      await props.store.refreshVaultInfo();
    } catch (err) {
      setMessage(translateError(err));
    } finally {
      setBusy(false);
    }
  };

  const syncSelected = () =>
    run(async () => {
      const v = vault();
      if (!v?.vault_path) return "";
      await props.store.flushOpenNotes();
      const res = await syncVaultNow(v.vault_path);
      if (v.vault_path === props.store.rootDir()) {
        await props.store.refreshTree();
        await props.store.reconcileOpenNotes();
      }
      return describeSync(res);
    });

  const historyNow = () =>
    run(async () => {
      const v = vault();
      if (!v?.vault_path) return "";
      await props.store.flushOpenNotes();
      const res = await saveVaultHistory(v.vault_path, false);
      if (!res || res.added_or_changed + res.deleted === 0) return t("History is up to date");
      return t("Saved history ({count} files)", { count: res.added_or_changed + res.deleted });
    });

  const row = (keywords: string, label: string, control: JSX.Element) => (
    <div data-setting-row class={`nib-setting-row ${props.rowMatches(keywords) ? "is-search-match" : ""}`}>
      <span>{label}</span>
      {control}
    </div>
  );

  const numberInput = (value: () => number, commit: (n: number) => void, min = 0, width = "72px") => (
    <input
      class="nib-input"
      type="number"
      min={min}
      style={{ width }}
      value={value()}
      onChange={(e) => {
        const n = Number(e.currentTarget.value);
        if (Number.isFinite(n) && n >= min) commit(Math.round(n));
      }}
    />
  );

  const textInput = (value: () => string, commit: (s: string) => void, width = "220px", mono = false) => (
    <input
      class={`nib-input ${mono ? "nib-input-mono" : ""}`}
      type="text"
      spellcheck={false}
      style={{ width }}
      value={value()}
      onChange={(e) => commit(e.currentTarget.value)}
    />
  );

  return (
    <section class="nib-settings-section">
      {row(
        "vault vaults list add remove",
        t("Vault"),
        <div class="nib-setting-inline">
          <Show when={vaults().length > 0} fallback={<span class="nib-setting-hint">{t("No vaults yet")}</span>}>
            <select class="nib-input" value={selectedId() ?? ""} onChange={(e) => setSelectedId(e.currentTarget.value)}>
              <For each={vaults()}>
                {(v) => (
                  <option value={v.id} selected={v.id === selectedId()}>
                    {`${v.name} — ${t(MODE_LABELS[v.mode] ?? v.mode)}`}
                  </option>
                )}
              </For>
            </select>
          </Show>
          <button type="button" class="nib-secondary-btn" onClick={() => props.store.openVaultSetup(null)}>
            {t("Add…")}
          </button>
        </div>,
      )}

      <Show when={vault()}>
        {(v) => (
          <>
            {row("vault name", t("Name"), textInput(() => v().name, (name) => void patch({ name })))}
            {row(
              "vault folder path root open",
              t("Folder"),
              <div class="nib-setting-inline">
                <span class="nib-setting-path" title={v().vault_path ?? ""}>
                  {v().vault_path}
                </span>
                <Show when={v().vault_path !== props.store.rootDir()}>
                  <button type="button" class="nib-secondary-btn" onClick={() => void props.store.openVault(v().id)}>
                    {t("Open")}
                  </button>
                </Show>
              </div>,
            )}
            {row(
              "sync mode github r2 cloudflare icloud local connection bucket repository",
              t("Sync"),
              <div class="nib-setting-inline">
                <span class="nib-setting-hint">
                  {t(MODE_LABELS[v().mode] ?? v().mode)}
                  {v().mode === "github" && v().github_repo ? ` · ${v().github_repo}` : ""}
                  {v().mode === "r2" && v().r2_bucket ? ` · ${v().r2_bucket}/${v().r2_prefix}` : ""}
                </span>
                <button type="button" class="nib-secondary-btn" onClick={() => props.store.openVaultSetup(v().id)}>
                  {t("Change…")}
                </button>
              </div>,
            )}

            <Show when={v().mode === "github" || v().mode === "r2"}>
              {row(
                "sync startup open focus",
                t("Sync when opened and when Nib comes to the front"),
                <input type="checkbox" checked={v().sync_on_startup} onChange={(e) => void patch({ syncOnStartup: e.currentTarget.checked })} />,
              )}
              {row(
                "sync interval minutes full",
                v().mode === "r2" ? t("Full sync every (minutes, 0: never)") : t("Sync every (minutes, 0: only by hand)"),
                numberInput(() => v().sync_interval_min, (n) => void patch({ syncIntervalMin: n })),
              )}
            </Show>

            <Show when={v().mode === "github"}>
              {row(
                "commit message template",
                t("Commit message"),
                textInput(() => v().commit_message_template, (s) => void patch({ commitMessageTemplate: s }), "240px", true),
              )}
              {row("branch", t("Branch"), textInput(() => v().github_branch, (s) => void patch({ githubBranch: s }), "140px", true))}
            </Show>

            <Show when={v().mode === "r2"}>
              <Show when={endpoint()?.vaultId === v().id}>
                {row(
                  "mcp remote ai oauth",
                  t("Remote MCP"),
                  <div class="nib-setting-inline">
                    <button type="button" class="nib-secondary-btn" onClick={() => void run(async () => {
                      await navigator.clipboard.writeText(endpoint()!.url);
                      return t("MCP URL copied");
                    })}>{t("Copy URL")}</button>
                    <button type="button" class="nib-secondary-btn" onClick={() => void run(async () => {
                      await invoke("remote_mcp_endpoint", { vaultId: v().id, copyKey: true });
                      return t("Paste the key only on the Nib authorization page.");
                    })}>{t("Copy MCP Connection Key")}</button>
                  </div>,
                )}
              </Show>
              {row(
                "send edits push delay seconds",
                t("Send edits after typing stops (seconds)"),
                numberInput(() => v().r2_push_delay_sec, (n) => void patch({ r2PushDelaySec: n }), 1),
              )}
              {row(
                "check changes other devices poll seconds",
                t("Check for other devices' edits every (seconds, 0: on focus only)"),
                numberInput(() => v().r2_poll_sec, (n) => void patch({ r2PollSec: n })),
              )}
              {row(
                "conflict merge copy same note two devices",
                t("When a note changed on two devices"),
                <select class="nib-input" value={v().conflict_mode} onChange={(e) => void patch({ conflictMode: e.currentTarget.value })}>
                  <option value="merge" selected={v().conflict_mode !== "copy"}>{t("Merge the edits")}</option>
                  <option value="copy" selected={v().conflict_mode === "copy"}>{t("Keep both as files")}</option>
                </select>,
              )}
              {row(
                "history github backup periodic manual",
                t("History in GitHub"),
                <select
                  class="nib-input"
                  value={v().history_mode}
                  onChange={(e) => {
                    const mode = e.currentTarget.value;
                    if (mode !== "off" && !v().r2_github_repo) props.store.openVaultSetup(v().id);
                    else void patch({ historyMode: mode });
                  }}
                >
                  <option value="off" selected={v().history_mode === "off"}>{t("Off")}</option>
                  <option value="periodic" selected={v().history_mode === "periodic"}>{t("Automatically")}</option>
                  <option value="manual" selected={v().history_mode === "manual"}>{t("When I ask")}</option>
                </select>,
              )}
              <Show when={v().history_mode !== "off"}>
                {row(
                  "history repository",
                  t("History repository"),
                  <span class="nib-setting-path">{`${v().r2_github_repo ?? ""} (${v().r2_github_branch})`}</span>,
                )}
                <Show when={v().history_mode === "periodic"}>
                  {row(
                    "history check minutes",
                    t("Check whether it is due every (minutes)"),
                    numberInput(() => v().history_check_min, (n) => void patch({ historyCheckMin: n }), 1),
                  )}
                  {row(
                    "history hours since last",
                    t("Save when this many hours have passed"),
                    numberInput(() => v().history_every_hours, (n) => void patch({ historyEveryHours: n }), 1),
                  )}
                </Show>
                {row(
                  "history commit message",
                  t("History commit message"),
                  textInput(() => v().history_commit_template, (s) => void patch({ historyCommitTemplate: s }), "240px", true),
                )}
                {row(
                  "history last saved now",
                  t("Last saved: {time}", { time: when(v().history_last_at) }),
                  <button type="button" class="nib-secondary-btn" disabled={busy()} onClick={() => void historyNow()}>
                    {t("Save History Now")}
                  </button>,
                )}
              </Show>
            </Show>

            <Show when={v().mode === "github" || v().mode === "r2"}>
              {row(
                "last synced sync now",
                t("Last synced: {time}", { time: when(v().last_synced_at) }),
                <button type="button" class="nib-secondary-btn" disabled={busy()} onClick={() => void syncSelected()}>
                  {busy() ? t("Syncing…") : t("Sync Now")}
                </button>,
              )}
            </Show>

            <Show when={message()}>
              <div class="nib-setting-row">
                <span class="nib-setting-hint">{message()}</span>
              </div>
            </Show>

            <Show when={v().mode === "github" || v().mode === "r2"}>
              {row(
                "another device phone iphone setup code copy share",
                t("Sync another device"),
                <button
                  type="button"
                  class="nib-secondary-btn"
                  onClick={() =>
                    void run(async () => {
                      await copyPreparedText(() => vaultSetupCode(v().id));
                      return t("Setup code copied. Paste into Nib only; contains vault keys.");
                    })
                  }
                >
                  {t("Copy Setup Code")}
                </button>,
              )}
            </Show>

            {row(
              "remove vault delete forget",
              t("Remove from Nib (notes stay)"),
              <button type="button" class="nib-secondary-btn" onClick={() => void props.store.forgetVault(v().id)}>
                {t("Remove…")}
              </button>,
            )}
          </>
        )}
      </Show>
    </section>
  );
}
