//! Cloudflare R2 vault sync.
//!
//! Modelled on Obsidian Sync and Notion: an edit is sent a few seconds after typing stops, other
//! devices notice it through a small change marker (`<prefix>/.nib-sync/head.json`) that they
//! read with `If-None-Match`, so checking costs one cheap request and downloads nothing while
//! nothing changed. Notes changed on two devices are merged line by line (diff3) against the
//! text both started from, which this device keeps in a base cache; when the same lines changed
//! differently a conflict copy keeps both. History can be kept in a GitHub repository.

use crate::core::config::local_state_dir;
use crate::core::git_sync::{
    check_missing_ref, compute_sync_plan, device_label, download_gh_blob, gh_client, gh_get_json,
    make_conflict_path, should_skip_rel_path, GhCommitResponse, GhRefResponse, GhTreeResponse,
    SyncResult,
};
use crate::core::merge::{is_mergeable, merge3};
use crate::providers::storage::{ConditionalObject, R2StorageProvider};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;
use tokio::sync::Semaphore;
use tokio::task::JoinSet;

/// Folder inside the vault prefix that holds the change marker; never synced as a note.
pub const SYNC_MARKER_DIR: &str = ".nib-sync";

fn is_sync_marker(rel: &str) -> bool {
    rel == SYNC_MARKER_DIR || rel.starts_with(".nib-sync/")
}

pub fn head_key(prefix: &str) -> String {
    key_for_rel(prefix, &format!("{SYNC_MARKER_DIR}/head.json"))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GitHubSeedResult {
    pub deleted_r2_objects: usize,
    pub seeded_r2_objects: usize,
    pub repo_was_empty: bool,
    pub updated_blobs: HashMap<String, String>,
}

/// How a sync treats notes changed on both sides.
#[derive(Debug, Clone, Default)]
pub struct R2SyncOptions {
    /// Key of the base cache (the vault ID); empty keeps no cache and never merges
    pub vault_id: String,
    /// Merge Markdown changed on both sides instead of keeping a conflict copy
    pub merge: bool,
    /// Change marker ETag seen last
    pub head_etag: Option<String>,
}

/// Standard RFC 1321 MD5 digest in lowercase hex (used to match S3/R2 single-part ETags).
pub fn md5_hex(data: &[u8]) -> String {
    const S: [u32; 64] = [
        7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5,
        9, 14, 20, 5, 9, 14, 20, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10,
        15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
    ];
    const K: [u32; 64] = [
        0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee, 0xf57c0faf, 0x4787c62a, 0xa8304613,
        0xfd469501, 0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be, 0x6b901122, 0xfd987193,
        0xa679438e, 0x49b40821, 0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa, 0xd62f105d,
        0x02441453, 0xd8a1e681, 0xe7d3fbc8, 0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed,
        0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a, 0xfffa3942, 0x8771f681, 0x6d9d6122,
        0xfde5380c, 0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70, 0x289b7ec6, 0xeaa127fa,
        0xd4ef3085, 0x04881d05, 0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665, 0xf4292244,
        0x432aff97, 0xab9423a7, 0xfc93a039, 0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1,
        0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1, 0xf7537e82, 0xbd3af235, 0x2ad7d2bb,
        0xeb86d391,
    ];

    let bit_len = (data.len() as u64).wrapping_mul(8);
    let mut msg = data.to_vec();
    msg.push(0x80);
    while msg.len() % 64 != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bit_len.to_le_bytes());

    let mut a0: u32 = 0x67452301;
    let mut b0: u32 = 0xefcdab89;
    let mut c0: u32 = 0x98badcfe;
    let mut d0: u32 = 0x10325476;

    for chunk in msg.chunks_exact(64) {
        let mut m = [0u32; 16];
        for (i, w) in m.iter_mut().enumerate() {
            let j = i * 4;
            *w = u32::from_le_bytes([chunk[j], chunk[j + 1], chunk[j + 2], chunk[j + 3]]);
        }
        let (mut a, mut b, mut c, mut d) = (a0, b0, c0, d0);
        for i in 0..64 {
            let (f, g) = match i {
                0..=15 => ((b & c) | (!b & d), i),
                16..=31 => ((d & b) | (!d & c), (5 * i + 1) % 16),
                32..=47 => (b ^ c ^ d, (3 * i + 5) % 16),
                _ => (c ^ (b | !d), (7 * i) % 16),
            };
            let temp = d;
            d = c;
            c = b;
            let sum = a.wrapping_add(f).wrapping_add(K[i]).wrapping_add(m[g]);
            b = b.wrapping_add(sum.rotate_left(S[i]));
            a = temp;
        }
        a0 = a0.wrapping_add(a);
        b0 = b0.wrapping_add(b);
        c0 = c0.wrapping_add(c);
        d0 = d0.wrapping_add(d);
    }

    let mut digest = [0u8; 16];
    digest[0..4].copy_from_slice(&a0.to_le_bytes());
    digest[4..8].copy_from_slice(&b0.to_le_bytes());
    digest[8..12].copy_from_slice(&c0.to_le_bytes());
    digest[12..16].copy_from_slice(&d0.to_le_bytes());
    hex::encode(digest)
}

pub fn normalize_r2_prefix(raw: &str) -> String {
    raw.trim().trim_matches('/').to_string()
}

fn list_prefix_for(prefix: &str) -> String {
    let clean = normalize_r2_prefix(prefix);
    if clean.is_empty() {
        String::new()
    } else {
        format!("{clean}/")
    }
}

fn key_for_rel(prefix: &str, rel: &str) -> String {
    let clean = normalize_r2_prefix(prefix);
    let r = rel.trim_start_matches('/');
    if clean.is_empty() {
        r.to_string()
    } else {
        format!("{clean}/{r}")
    }
}

fn rel_from_key(prefix: &str, key: &str) -> Option<String> {
    if key.ends_with('/') {
        return None;
    }
    let lp = list_prefix_for(prefix);
    let rel = if lp.is_empty() {
        key
    } else {
        key.strip_prefix(&lp)?
    };
    if is_safe_rel_path(rel) && !should_skip_rel_path(rel) && !is_sync_marker(rel) {
        Some(rel.to_string())
    } else {
        None
    }
}

fn is_safe_rel_path(rel: &str) -> bool {
    if rel.is_empty() || rel.starts_with('/') || rel.contains('\\') || rel.contains('\0') {
        return false;
    }
    Path::new(rel)
        .components()
        .all(|c| matches!(c, Component::Normal(_)))
}

fn guess_content_type(rel: &str) -> &'static str {
    let ext = Path::new(rel)
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "md" | "markdown" | "mdx" => "text/markdown; charset=utf-8",
        "txt" => "text/plain; charset=utf-8",
        "json" => "application/json; charset=utf-8",
        "toml" | "yaml" | "yml" => "text/plain; charset=utf-8",
        "html" | "htm" => "text/html; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "svg" => "image/svg+xml",
        "pdf" => "application/pdf",
        _ => "application/octet-stream",
    }
}

/// Scans `root` into normalized relative path -> lowercase MD5 hex.
pub fn scan_local_md5(root: &Path) -> Result<HashMap<String, String>, String> {
    let mut map = HashMap::new();
    if !root.exists() {
        return Ok(map);
    }
    fn walk(root: &Path, dir: &Path, out: &mut HashMap<String, String>) -> Result<(), String> {
        let entries =
            fs::read_dir(dir).map_err(|e| format!("Failed to read {}: {e}", dir.display()))?;
        for entry in entries {
            let entry = entry.map_err(|e| format!("Failed to read {}: {e}", dir.display()))?;
            let path = entry.path();
            let rel = path
                .strip_prefix(root)
                .map_err(|e| format!("Path prefix error: {e}"))?
                .to_string_lossy()
                .replace('\\', "/");
            if should_skip_rel_path(&rel) {
                continue;
            }
            if path.is_dir() {
                walk(root, &path, out)?;
            } else if path.is_file() {
                let bytes = fs::read(&path)
                    .map_err(|e| format!("Failed to read {}: {e}", path.display()))?;
                out.insert(rel, md5_hex(&bytes));
            }
        }
        Ok(())
    }
    walk(root, root, &mut map)?;
    Ok(map)
}

fn unchanged_since_scan_md5(path: &Path, scanned: Option<&String>) -> bool {
    match (fs::read(path), scanned) {
        (Ok(bytes), Some(hash)) => md5_hex(&bytes) == *hash,
        (Err(_), None) => true,
        _ => false,
    }
}

fn remove_empty_parents(file_path: &Path, root: &Path) {
    let mut cur = file_path.parent();
    while let Some(dir) = cur {
        if dir == root || !dir.starts_with(root) {
            break;
        }
        let Ok(mut rd) = fs::read_dir(dir) else {
            break;
        };
        if rd.next().is_some() {
            break;
        }
        if fs::remove_dir(dir).is_err() {
            break;
        }
        cur = dir.parent();
    }
}

// ---------------------------------------------------------------------------
// Base cache: the text of each note as of the last sync, for three-way merges
// ---------------------------------------------------------------------------

fn base_cache_dir(vault_id: &str) -> PathBuf {
    let safe: String = vault_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect();
    local_state_dir().join("sync-base").join(safe)
}

/// Text the note had after the last sync, if this device kept it and it still matches `hash`.
fn read_base_text(vault_id: &str, rel: &str, hash: &str) -> Option<String> {
    if vault_id.is_empty() || !is_safe_rel_path(rel) {
        return None;
    }
    let bytes = fs::read(base_cache_dir(vault_id).join("files").join(rel)).ok()?;
    if md5_hex(&bytes) != hash {
        return None;
    }
    String::from_utf8(bytes).ok()
}

/// Keeps the base cache in step with what was synced: every mergeable note whose text on disk is
/// the synced one is copied, notes no longer synced are dropped.
fn update_base_cache(vault_id: &str, vault_dir: &Path, synced: &HashMap<String, String>) {
    if vault_id.is_empty() {
        return;
    }
    let dir = base_cache_dir(vault_id);
    let files = dir.join("files");
    let index_path = dir.join("index.json");
    let mut index: HashMap<String, String> = fs::read(&index_path)
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    for (rel, hash) in synced {
        if !is_mergeable(rel) || !is_safe_rel_path(rel) || index.get(rel) == Some(hash) {
            continue;
        }
        let Ok(bytes) = fs::read(vault_dir.join(rel)) else { continue };
        if bytes.len() > 2 * 1024 * 1024 || md5_hex(&bytes) != *hash {
            continue;
        }
        let target = files.join(rel);
        if let Some(parent) = target.parent() {
            let _ = fs::create_dir_all(parent);
        }
        if fs::write(&target, &bytes).is_ok() {
            index.insert(rel.clone(), hash.clone());
        }
    }
    let gone: Vec<String> = index.keys().filter(|k| !synced.contains_key(*k)).cloned().collect();
    for rel in gone {
        index.remove(&rel);
        let _ = fs::remove_file(files.join(&rel));
    }
    let _ = fs::create_dir_all(&dir);
    if let Ok(json) = serde_json::to_vec(&index) {
        let _ = fs::write(index_path, json);
    }
}

/// Forgets the base cache of a vault (when it is removed or set up again).
pub fn clear_base_cache(vault_id: &str) {
    if !vault_id.is_empty() {
        let _ = fs::remove_dir_all(base_cache_dir(vault_id));
    }
}

// ---------------------------------------------------------------------------
// Change marker
// ---------------------------------------------------------------------------

/// Tells other devices that the vault changed. Returns the marker's new ETag.
pub async fn touch_head(r2: &R2StorageProvider, prefix: &str) -> Result<String, String> {
    let body = serde_json::json!({
        "rev": uuid::Uuid::new_v4().simple().to_string(),
        "at": Utc::now().to_rfc3339(),
        "device": device_label(),
    });
    r2.put_object(&head_key(prefix), "application/json", body.to_string().into_bytes())
        .await
        .map_err(|e| e.to_string())
}

/// Whether the vault changed since `known` (the marker's ETag seen last). `Some(new)` when it did.
/// One conditional GET: nothing is downloaded while nothing changed.
pub async fn remote_changed(
    r2: &R2StorageProvider,
    prefix: &str,
    known: Option<&str>,
) -> Result<Option<String>, String> {
    match r2
        .get_object_if_changed(&head_key(prefix), known)
        .await
        .map_err(|e| e.to_string())?
    {
        ConditionalObject::NotModified => Ok(None),
        ConditionalObject::Missing => Ok(known.map(|_| String::new())),
        ConditionalObject::Found { etag, .. } => {
            Ok((Some(etag.as_str()) != known).then_some(etag))
        }
    }
}

// ---------------------------------------------------------------------------
// Sync
// ---------------------------------------------------------------------------

/// Runs bidirectional 3-way vault synchronization between `vault_dir` and Cloudflare R2 (`prefix`).
/// `ref_etag` of the result is the change marker's ETag afterwards.
pub async fn sync_r2_vault(
    r2: &R2StorageProvider,
    prefix: &str,
    vault_dir: &Path,
    base_blobs: &HashMap<String, String>,
    opts: &R2SyncOptions,
) -> Result<SyncResult, String> {
    fs::create_dir_all(vault_dir)
        .map_err(|e| format!("Failed to create vault directory: {e}"))?;

    let clean_prefix = normalize_r2_prefix(prefix);
    let lp = list_prefix_for(&clean_prefix);
    let entries = r2.list_objects(&lp).await.map_err(|e| e.to_string())?;

    let mut remote_map: HashMap<String, String> = HashMap::new();
    let mut warnings: Vec<String> = Vec::new();
    for entry in entries {
        if let Some(rel) = rel_from_key(&clean_prefix, &entry.key) {
            if entry.etag.contains('-') {
                warnings.push(format!(
                    "Multipart object {rel} uses non-MD5 ETag; verify sync if modified externally."
                ));
            }
            remote_map.insert(rel, entry.etag);
        }
    }

    let local_map = scan_local_md5(vault_dir)?;
    // If local vault is empty while remote has notes, treat as initial pull instead of deleting remote
    let no_base = HashMap::new();
    let effective_base = if local_map.is_empty() && !remote_map.is_empty() {
        &no_base
    } else {
        base_blobs
    };

    let plan = compute_sync_plan(effective_base, &local_map, &remote_map);
    let mut next_blobs = effective_base.clone();
    for (k, v) in &local_map {
        if remote_map.get(k) == Some(v) {
            next_blobs.insert(k.clone(), v.clone());
        }
    }
    next_blobs.retain(|k, _| local_map.contains_key(k) || remote_map.contains_key(k));

    let r2_arc = Arc::new(r2.clone());
    let sem = Arc::new(Semaphore::new(12));

    let stamp = Utc::now().format("%Y%m%d-%H%M").to_string();
    let mut conflicts = Vec::new();
    let mut merged = Vec::new();
    let mut pulled = 0usize;
    let mut pushed = 0usize;
    let mut deleted_local = 0usize;
    let mut deleted_remote = 0usize;

    // 1. Changed on both sides: merge Markdown against the shared base, else keep a conflict copy
    for rel in &plan.conflicts {
        if !is_safe_rel_path(rel) {
            continue;
        }
        let local_full = vault_dir.join(rel);
        let local_bytes =
            fs::read(&local_full).map_err(|e| format!("Failed to read {rel}: {e}"))?;
        let remote_key = key_for_rel(&clean_prefix, rel);
        let remote_bytes = r2_arc
            .get_object(&remote_key)
            .await
            .map_err(|e| e.to_string())?;

        let merged_text = if opts.merge && is_mergeable(rel) {
            effective_base
                .get(rel)
                .and_then(|hash| read_base_text(&opts.vault_id, rel, hash))
                .zip(String::from_utf8(local_bytes.clone()).ok())
                .zip(String::from_utf8(remote_bytes.clone()).ok())
                .and_then(|((base, local), remote)| merge3(&base, &local, &remote))
        } else {
            None
        };

        if let Some(text) = merged_text {
            let bytes = text.into_bytes();
            if !unchanged_since_scan_md5(&local_full, local_map.get(rel)) {
                // Typed into meanwhile: the next sync merges again with the newer text
                continue;
            }
            fs::write(&local_full, &bytes).map_err(|e| format!("Failed to write {rel}: {e}"))?;
            let etag = r2_arc
                .put_object(&remote_key, guess_content_type(rel), bytes)
                .await
                .map_err(|e| e.to_string())?;
            next_blobs.insert(rel.clone(), etag);
            merged.push(rel.clone());
            continue;
        }

        let conflict_rel = make_conflict_path(rel, device_label(), &stamp);
        let conflict_full = vault_dir.join(&conflict_rel);
        if let Some(parent) = conflict_full.parent() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Failed to create folder for {conflict_rel}: {e}"))?;
        }
        fs::write(&conflict_full, &local_bytes)
            .map_err(|e| format!("Failed to write conflict copy {conflict_rel}: {e}"))?;
        let conflict_key = key_for_rel(&clean_prefix, &conflict_rel);
        let conflict_etag = r2_arc
            .put_object(&conflict_key, guess_content_type(&conflict_rel), local_bytes)
            .await
            .map_err(|e| e.to_string())?;
        next_blobs.insert(conflict_rel, conflict_etag);
        pushed += 1;

        fs::write(&local_full, &remote_bytes)
            .map_err(|e| format!("Failed to write {rel}: {e}"))?;
        next_blobs.insert(rel.clone(), md5_hex(&remote_bytes));
        pulled += 1;
        conflicts.push(rel.clone());
    }

    // 2. Pull remote additions/updates concurrently
    if !plan.pull_from_remote.is_empty() {
        let mut set = JoinSet::new();
        for rel in &plan.pull_from_remote {
            if !is_safe_rel_path(rel) {
                continue;
            }
            let r2 = Arc::clone(&r2_arc);
            let sem = Arc::clone(&sem);
            let rel = rel.clone();
            let key = key_for_rel(&clean_prefix, &rel);
            let full = vault_dir.join(&rel);
            let scanned = local_map.get(&rel).cloned();
            set.spawn(async move {
                let _permit = sem
                    .acquire_owned()
                    .await
                    .map_err(|e| format!("Sync semaphore error: {e}"))?;
                let bytes = r2.get_object(&key).await.map_err(|e| e.to_string())?;
                if !unchanged_since_scan_md5(&full, scanned.as_ref()) {
                    return Ok::<_, String>(None);
                }
                if let Some(parent) = full.parent() {
                    fs::create_dir_all(parent)
                        .map_err(|e| format!("Failed to create folder for {rel}: {e}"))?;
                }
                let hash = md5_hex(&bytes);
                fs::write(&full, bytes).map_err(|e| format!("Failed to write {rel}: {e}"))?;
                Ok(Some((rel, hash)))
            });
        }
        while let Some(res) = set.join_next().await {
            if let Some((rel, hash)) = res.map_err(|e| format!("Download task failed: {e}"))?? {
                next_blobs.insert(rel, hash);
                pulled += 1;
            }
        }
    }

    // 3. Delete local files deleted remotely (only if unchanged on disk since scan)
    for rel in &plan.delete_local {
        if !is_safe_rel_path(rel) {
            continue;
        }
        let full = vault_dir.join(rel);
        if unchanged_since_scan_md5(&full, local_map.get(rel)) && full.exists() {
            fs::remove_file(&full).map_err(|e| format!("Failed to delete {rel}: {e}"))?;
            remove_empty_parents(&full, vault_dir);
            next_blobs.remove(rel);
            deleted_local += 1;
        }
    }

    // 4. Push local additions/updates concurrently
    if !plan.push_to_remote.is_empty() {
        let mut set = JoinSet::new();
        for rel in &plan.push_to_remote {
            if !is_safe_rel_path(rel) {
                continue;
            }
            let r2 = Arc::clone(&r2_arc);
            let sem = Arc::clone(&sem);
            let rel = rel.clone();
            let key = key_for_rel(&clean_prefix, &rel);
            let full = vault_dir.join(&rel);
            set.spawn(async move {
                let _permit = sem
                    .acquire_owned()
                    .await
                    .map_err(|e| format!("Sync semaphore error: {e}"))?;
                let bytes = fs::read(&full).map_err(|e| format!("Failed to read {rel}: {e}"))?;
                let hash = md5_hex(&bytes);
                r2.put_object(&key, guess_content_type(&rel), bytes)
                    .await
                    .map_err(|e| e.to_string())?;
                Ok::<_, String>((rel, hash))
            });
        }
        while let Some(res) = set.join_next().await {
            let (rel, hash) = res.map_err(|e| format!("Upload task failed: {e}"))??;
            next_blobs.insert(rel, hash);
            pushed += 1;
        }
    }

    // 5. Delete remote objects removed locally
    if !plan.delete_remote.is_empty() {
        let mut set = JoinSet::new();
        for rel in &plan.delete_remote {
            let r2 = Arc::clone(&r2_arc);
            let sem = Arc::clone(&sem);
            let rel = rel.clone();
            let key = key_for_rel(&clean_prefix, &rel);
            set.spawn(async move {
                let _permit = sem
                    .acquire_owned()
                    .await
                    .map_err(|e| format!("Sync semaphore error: {e}"))?;
                r2.delete_object(&key).await.map_err(|e| e.to_string())?;
                Ok::<_, String>(rel)
            });
        }
        while let Some(res) = set.join_next().await {
            let rel = res.map_err(|e| format!("Delete task failed: {e}"))??;
            next_blobs.remove(&rel);
            deleted_remote += 1;
        }
    }

    // 6. Tell other devices, or learn the marker another device left
    let changed_remote = pushed > 0 || deleted_remote > 0 || !merged.is_empty();
    let head_etag = if changed_remote {
        Some(touch_head(r2, &clean_prefix).await?)
    } else {
        match remote_changed(r2, &clean_prefix, opts.head_etag.as_deref()).await {
            Ok(Some(tag)) if tag.is_empty() => None,
            Ok(Some(tag)) => Some(tag),
            Ok(None) => opts.head_etag.clone(),
            Err(_) => opts.head_etag.clone(),
        }
    };

    update_base_cache(&opts.vault_id, vault_dir, &next_blobs);

    let message = if !conflicts.is_empty() {
        format!("Synced ({} conflict copy saved)", conflicts.len())
    } else if !merged.is_empty() {
        format!("Synced ({} merged)", merged.len())
    } else if pulled > 0 || pushed > 0 || deleted_local > 0 || deleted_remote > 0 {
        format!("Synced (↓{pulled} ↑{pushed})")
    } else {
        "Up to date".to_string()
    };

    Ok(SyncResult {
        pulled: pulled + merged.len(),
        pushed,
        deleted_local,
        deleted_remote,
        conflicts,
        merged,
        head_sha: None,
        synced_at: Utc::now().to_rfc3339(),
        message,
        updated_blobs: Some(next_blobs),
        warnings,
        ref_etag: head_etag,
    })
}

// ---------------------------------------------------------------------------
// Starting an R2 vault from a GitHub repository
// ---------------------------------------------------------------------------

/// Whether the vault prefix in R2 holds any files (the change marker does not count). A vault that
/// does is joined as it is; only an empty one may start from a history repository.
pub async fn r2_vault_has_files(r2: &R2StorageProvider, prefix: &str) -> Result<bool, String> {
    let clean = normalize_r2_prefix(prefix);
    let lp = list_prefix_for(&clean);
    let objects = r2.list_objects(&lp).await.map_err(|e| e.to_string())?;
    Ok(objects.iter().any(|o| rel_from_key(&clean, &o.key).is_some()))
}

/// Whether the history repository has any files (outside `.github/`).
pub async fn github_repo_has_files(repo_api: &str, branch: &str, token: &str) -> Result<bool, String> {
    Ok(!fetch_github_files(repo_api, branch, token, false).await?.is_empty())
}

/// Files of the branch's head (`download` false: names only, empty contents).
async fn fetch_github_files(
    repo_api: &str,
    branch: &str,
    token: &str,
    download: bool,
) -> Result<Vec<(String, Vec<u8>)>, String> {
    let client = gh_client(Some(token))?;
    let ref_url = format!("{repo_api}/git/ref/heads/{branch}");
    let (ref_status, ref_opt, ref_err) = gh_get_json::<GhRefResponse>(&client, &ref_url).await?;
    if ref_status == 404 || ref_status == 409 {
        if ref_status == 404 {
            check_missing_ref(&client, repo_api, branch).await?;
        }
        return Ok(Vec::new());
    }
    let head_ref = ref_opt.ok_or_else(|| {
        format!("Failed to access GitHub branch \"{branch}\" ({ref_status}): {ref_err}")
    })?;
    let commit_url = format!("{repo_api}/git/commits/{}", head_ref.object.sha);
    let (c_st, commit_opt, c_err) = gh_get_json::<GhCommitResponse>(&client, &commit_url).await?;
    let tree_sha = commit_opt
        .ok_or_else(|| format!("Failed to read GitHub commit ({c_st}): {c_err}"))?
        .tree
        .sha;
    let tree_url = format!("{repo_api}/git/trees/{tree_sha}?recursive=1");
    let (t_st, tree_opt, t_err) = gh_get_json::<GhTreeResponse>(&client, &tree_url).await?;
    let tree = tree_opt.ok_or_else(|| format!("Failed to read GitHub tree ({t_st}): {t_err}"))?;
    if tree.truncated {
        return Err("GitHub repository has too many files to import cleanly.".to_string());
    }
    let candidates: Vec<(String, String)> = tree
        .tree
        .into_iter()
        .filter(|e| {
            e.entry_type == "blob"
                && is_safe_rel_path(&e.path)
                && !should_skip_rel_path(&e.path)
                && !e.path.starts_with(".github/")
        })
        .map(|e| (e.path, e.sha))
        .collect();
    if !download {
        return Ok(candidates.into_iter().map(|(p, _)| (p, Vec::new())).collect());
    }
    let sem = Arc::new(Semaphore::new(12));
    let mut set = JoinSet::new();
    for (rel, sha) in candidates {
        let sem = Arc::clone(&sem);
        let client = client.clone();
        let repo_api = repo_api.to_string();
        set.spawn(async move {
            let _permit = sem
                .acquire_owned()
                .await
                .map_err(|e| format!("Download semaphore error: {e}"))?;
            let data = download_gh_blob(&client, &repo_api, &sha).await?;
            Ok::<_, String>((rel, data))
        });
    }
    let mut files = Vec::new();
    while let Some(res) = set.join_next().await {
        files.push(res.map_err(|e| format!("GitHub download failed: {e}"))??);
    }
    Ok(files)
}

/// Makes the repository's files the vault's starting point: everything under the vault prefix in
/// R2 and in the local folder is replaced with them. Nothing is deleted before GitHub and R2 both
/// answered.
pub async fn init_r2_from_github(
    repo_api: &str,
    branch: &str,
    token: &str,
    r2: &R2StorageProvider,
    r2_prefix: &str,
    vault_dir: &Path,
) -> Result<GitHubSeedResult, String> {
    if token.trim().is_empty() {
        return Err("GitHub Personal Access Token is required to read the history repository.".to_string());
    }
    let clean_prefix = normalize_r2_prefix(r2_prefix);
    r2.test_connection().await.map_err(|e| e.to_string())?;
    let gh_files = fetch_github_files(repo_api, branch, token, true).await?;

    let r2_arc = Arc::new(r2.clone());
    let sem = Arc::new(Semaphore::new(12));

    let lp = list_prefix_for(&clean_prefix);
    let existing: Vec<_> = r2_arc
        .list_objects(&lp)
        .await
        .map_err(|e| e.to_string())?
        .into_iter()
        .filter(|obj| lp.is_empty() || obj.key.starts_with(&lp))
        .collect();
    let keep: std::collections::HashSet<String> =
        gh_files.iter().map(|(rel, _)| key_for_rel(&clean_prefix, rel)).collect();
    let mut deleted_r2_objects = 0usize;
    let mut set = JoinSet::new();
    for obj in existing.into_iter().filter(|o| !keep.contains(&o.key)) {
        let r2 = Arc::clone(&r2_arc);
        let sem = Arc::clone(&sem);
        set.spawn(async move {
            let _permit = sem
                .acquire_owned()
                .await
                .map_err(|e| format!("Delete semaphore error: {e}"))?;
            r2.delete_object(&obj.key).await.map_err(|e| e.to_string())
        });
    }
    while let Some(res) = set.join_next().await {
        res.map_err(|e| format!("R2 delete task failed: {e}"))??;
        deleted_r2_objects += 1;
    }

    fs::create_dir_all(vault_dir).map_err(|e| format!("Failed to create vault directory: {e}"))?;
    let mut new_blobs: HashMap<String, String> = HashMap::new();
    let repo_was_empty = gh_files.is_empty();
    let mut set = JoinSet::new();
    for (rel, bytes) in gh_files {
        let r2 = Arc::clone(&r2_arc);
        let sem = Arc::clone(&sem);
        let key = key_for_rel(&clean_prefix, &rel);
        let full = vault_dir.join(&rel);
        set.spawn(async move {
            let _permit = sem
                .acquire_owned()
                .await
                .map_err(|e| format!("Upload semaphore error: {e}"))?;
            let hash = md5_hex(&bytes);
            r2.put_object(&key, guess_content_type(&rel), bytes.clone())
                .await
                .map_err(|e| e.to_string())?;
            if let Some(parent) = full.parent() {
                fs::create_dir_all(parent)
                    .map_err(|e| format!("Failed to create folder for {rel}: {e}"))?;
            }
            if fs::read(&full).ok().as_deref() != Some(bytes.as_slice()) {
                fs::write(&full, &bytes).map_err(|e| format!("Failed to write {rel}: {e}"))?;
            }
            Ok::<_, String>((rel, hash))
        });
    }
    while let Some(res) = set.join_next().await {
        let (rel, hash) = res.map_err(|e| format!("R2 seed task failed: {e}"))??;
        new_blobs.insert(rel, hash);
    }

    // Local notes the repository does not have go, so folder, R2 and GitHub agree
    let local_after = scan_local_md5(vault_dir)?;
    for rel in local_after.keys() {
        if !new_blobs.contains_key(rel) {
            let full = vault_dir.join(rel);
            if full.exists() {
                fs::remove_file(&full).map_err(|e| format!("Failed to clean {rel}: {e}"))?;
                remove_empty_parents(&full, vault_dir);
            }
        }
    }
    touch_head(r2, &clean_prefix).await?;

    Ok(GitHubSeedResult {
        deleted_r2_objects,
        seeded_r2_objects: new_blobs.len(),
        repo_was_empty,
        updated_blobs: new_blobs,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::TcpListener;
    use std::sync::Mutex;

    #[test]
    fn md5_matches_rfc1321_vectors() {
        assert_eq!(md5_hex(b""), "d41d8cd98f00b204e9800998ecf8427e");
        assert_eq!(md5_hex(b"a"), "0cc175b9c0f1b6a831c399e269772661");
        assert_eq!(md5_hex(b"abc"), "900150983cd24fb0d6963f7d28e17f72");
        assert_eq!(md5_hex(b"message digest"), "f96b697d7cb7938d525a2f31aaf161d0");
    }

    fn provider(endpoint: String) -> R2StorageProvider {
        R2StorageProvider {
            endpoint,
            bucket: "test-bucket".into(),
            public_base_url: None,
            access_key_id: "AK".into(),
            secret_access_key: "SK".into(),
        }
    }

    fn spawn_mock_r2_store(
        initial: Vec<(&str, &[u8])>,
    ) -> (String, Arc<Mutex<HashMap<String, Vec<u8>>>>) {
        let store = Arc::new(Mutex::new(
            initial
                .into_iter()
                .map(|(k, v)| (k.to_string(), v.to_vec()))
                .collect::<HashMap<String, Vec<u8>>>(),
        ));
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let endpoint = format!("http://{}", listener.local_addr().unwrap());
        let shared = Arc::clone(&store);
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut req_line = String::new();
                if reader.read_line(&mut req_line).unwrap_or(0) == 0 {
                    continue;
                }
                let mut len = 0usize;
                loop {
                    let mut line = String::new();
                    reader.read_line(&mut line).unwrap();
                    if line.trim().is_empty() {
                        break;
                    }
                    if let Some(v) = line.to_lowercase().strip_prefix("content-length:") {
                        len = v.trim().parse().unwrap_or(0);
                    }
                }
                let mut body = vec![0u8; len];
                let _ = reader.read_exact(&mut body);
                let mut parts = req_line.split_whitespace();
                let method = parts.next().unwrap_or("");
                let target = parts.next().unwrap_or("");
                let (path, query) = target.split_once('?').unwrap_or((target, ""));

                if method == "HEAD" && path == "/test-bucket" {
                    let _ = write!(
                        &stream,
                        "HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                    );
                    continue;
                }
                if method == "GET" && path == "/test-bucket" && query.contains("list-type=2") {
                    let req_prefix = query
                        .split('&')
                        .find_map(|kv| kv.strip_prefix("prefix="))
                        .map(percent_decode)
                        .unwrap_or_default();
                    let guard = shared.lock().unwrap();
                    let mut xml = String::from("<ListBucketResult><IsTruncated>false</IsTruncated>");
                    let mut keys: Vec<_> = guard
                        .keys()
                        .filter(|k| req_prefix.is_empty() || k.starts_with(&req_prefix))
                        .collect();
                    keys.sort();
                    for k in keys {
                        let bytes = &guard[k];
                        let etag = md5_hex(bytes);
                        xml.push_str(&format!(
                            "<Contents><Key>{k}</Key><ETag>&quot;{etag}&quot;</ETag><Size>{}</Size></Contents>",
                            bytes.len()
                        ));
                    }
                    xml.push_str("</ListBucketResult>");
                    let _ = write!(
                        &stream,
                        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        xml.len(),
                        xml
                    );
                    continue;
                }
                if let Some(raw_key) = path.strip_prefix("/test-bucket/") {
                    let key = percent_decode(raw_key);
                    match method {
                        "GET" => {
                            let guard = shared.lock().unwrap();
                            if let Some(val) = guard.get(&key) {
                                let etag = md5_hex(val);
                                let _ = write!(
                                    &stream,
                                    "HTTP/1.1 200 OK\r\nETag: \"{etag}\"\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                                    val.len()
                                );
                                let _ = (&stream).write_all(val);
                            } else {
                                let _ = write!(
                                    &stream,
                                    "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                                );
                            }
                        }
                        "PUT" => {
                            let etag = md5_hex(&body);
                            shared.lock().unwrap().insert(key, body);
                            let _ = write!(
                                &stream,
                                "HTTP/1.1 200 OK\r\nETag: \"{etag}\"\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                            );
                        }
                        "DELETE" => {
                            shared.lock().unwrap().remove(&key);
                            let _ = write!(
                                &stream,
                                "HTTP/1.1 204 No Content\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                            );
                        }
                        _ => {}
                    }
                }
            }
        });
        (endpoint, store)
    }

    fn percent_decode(input: &str) -> String {
        let mut bytes = Vec::with_capacity(input.len());
        let b = input.as_bytes();
        let mut i = 0;
        while i < b.len() {
            if b[i] == b'%' && i + 2 < b.len() {
                if let Ok(hex_str) = std::str::from_utf8(&b[i + 1..i + 3]) {
                    if let Ok(val) = u8::from_str_radix(hex_str, 16) {
                        bytes.push(val);
                        i += 3;
                        continue;
                    }
                }
            }
            bytes.push(b[i]);
            i += 1;
        }
        String::from_utf8_lossy(&bytes).to_string()
    }


    #[test]
    fn three_way_sync_pushes_pulls_and_keeps_a_copy_of_conflicts() {
        let rt = tokio::runtime::Runtime::new().unwrap();
        let tmp = tempfile_dir("r2-sync-test");
        let (endpoint, remote_store) = spawn_mock_r2_store(vec![
            ("vault/from_remote.md", b"remote hello"),
            ("vault/conflict.md", b"remote conflict version"),
            ("vault/delete_remote.md", b"deleted on local"),
        ]);
        fs::write(tmp.join("from_local.md"), b"local hello").unwrap();
        fs::write(tmp.join("conflict.md"), b"local conflict version").unwrap();
        let mut base = HashMap::new();
        base.insert("conflict.md".into(), md5_hex(b"shared v1"));
        base.insert("delete_remote.md".into(), md5_hex(b"deleted on local"));

        let res = rt
            .block_on(sync_r2_vault(&provider(endpoint), "vault", &tmp, &base, &R2SyncOptions::default()))
            .unwrap();
        assert_eq!(res.pulled, 2);
        assert_eq!(res.pushed, 2);
        assert_eq!(res.deleted_remote, 1);
        assert_eq!(res.conflicts, vec!["conflict.md".to_string()]);
        assert_eq!(fs::read_to_string(tmp.join("from_remote.md")).unwrap(), "remote hello");
        assert_eq!(fs::read_to_string(tmp.join("conflict.md")).unwrap(), "remote conflict version");
        let r = remote_store.lock().unwrap();
        assert_eq!(r.get("vault/from_local.md").unwrap(), b"local hello");
        assert!(!r.contains_key("vault/delete_remote.md"));
        // Other devices learn about the change from the marker, which is never a note
        assert!(r.contains_key("vault/.nib-sync/head.json"));
        assert!(res.ref_etag.is_some());
        assert!(!tmp.join(".nib-sync").exists());
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn notes_edited_on_both_sides_are_merged_against_the_cached_base() {
        let rt = tokio::runtime::Runtime::new().unwrap();
        let tmp = tempfile_dir("r2-merge-test");
        let vault_id = format!("test-{}", uuid::Uuid::new_v4().simple());
        let base_text = "# Plan\n\nmonday\ntuesday\nwednesday\n";
        let (endpoint, remote_store) = spawn_mock_r2_store(vec![("vault/plan.md", base_text.as_bytes())]);
        let r2 = provider(endpoint);
        let opts = R2SyncOptions { vault_id: vault_id.clone(), merge: true, head_etag: None };

        // First sync pulls the note and remembers its text as the base
        let first = rt.block_on(sync_r2_vault(&r2, "vault", &tmp, &HashMap::new(), &opts)).unwrap();
        let base = first.updated_blobs.unwrap();

        // The phone edits the first line, another device the last one
        fs::write(tmp.join("plan.md"), "# Plan\n\nmonday (gym)\ntuesday\nwednesday\n").unwrap();
        remote_store.lock().unwrap().insert(
            "vault/plan.md".into(),
            b"# Plan\n\nmonday\ntuesday\nwednesday (dentist)\n".to_vec(),
        );
        let res = rt.block_on(sync_r2_vault(&r2, "vault", &tmp, &base, &opts)).unwrap();
        assert_eq!(res.merged, vec!["plan.md".to_string()]);
        assert!(res.conflicts.is_empty());
        let merged = "# Plan\n\nmonday (gym)\ntuesday\nwednesday (dentist)\n";
        assert_eq!(fs::read_to_string(tmp.join("plan.md")).unwrap(), merged);
        assert_eq!(remote_store.lock().unwrap().get("vault/plan.md").unwrap(), merged.as_bytes());

        // The same line changed differently keeps both versions
        let base = res.updated_blobs.unwrap();
        fs::write(tmp.join("plan.md"), "# Plan A\n").unwrap();
        remote_store.lock().unwrap().insert("vault/plan.md".into(), b"# Plan B\n".to_vec());
        let res = rt.block_on(sync_r2_vault(&r2, "vault", &tmp, &base, &opts)).unwrap();
        assert_eq!(res.conflicts, vec!["plan.md".to_string()]);
        assert_eq!(fs::read_to_string(tmp.join("plan.md")).unwrap(), "# Plan B\n");
        clear_base_cache(&vault_id);
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn the_change_marker_tells_when_another_device_wrote() {
        let rt = tokio::runtime::Runtime::new().unwrap();
        let (endpoint, _store) = spawn_mock_r2_store(vec![]);
        let r2 = provider(endpoint);
        assert_eq!(rt.block_on(remote_changed(&r2, "vault", None)).unwrap(), None);
        let tag = rt.block_on(touch_head(&r2, "vault")).unwrap();
        assert_eq!(rt.block_on(remote_changed(&r2, "vault", Some(&tag))).unwrap(), None);
        let other = rt.block_on(touch_head(&r2, "vault")).unwrap();
        assert_eq!(rt.block_on(remote_changed(&r2, "vault", Some(&tag))).unwrap(), Some(other));
    }

    #[test]
    fn a_repository_with_notes_becomes_the_starting_point() {
        let rt = tokio::runtime::Runtime::new().unwrap();
        let tmp = tempfile_dir("r2-gh-seed");
        fs::write(tmp.join("stale.md"), b"old local").unwrap();
        let (r2_endpoint, remote_store) = spawn_mock_r2_store(vec![
            ("vault/old_only_in_r2.md", b"should disappear"),
            ("nib/2026/12/img.webp", b"unrelated media stays"),
        ]);
        let note_blob = "Note from GitHub";
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let gh_api = format!("http://{}/repos/me/notes", listener.local_addr().unwrap());
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut req_line = String::new();
                if reader.read_line(&mut req_line).unwrap_or(0) == 0 {
                    continue;
                }
                loop {
                    let mut line = String::new();
                    reader.read_line(&mut line).unwrap();
                    if line.trim().is_empty() {
                        break;
                    }
                }
                let mut parts = req_line.split_whitespace();
                let _method = parts.next().unwrap_or("");
                let target = parts.next().unwrap_or("");
                let send = |st: &str, body: &str| {
                    let _ = write!(
                        &stream,
                        "HTTP/1.1 {st}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    );
                };
                if target.ends_with("/git/ref/heads/main") {
                    send("200 OK", r#"{"object":{"sha":"commit1"}}"#);
                } else if target.ends_with("/git/commits/commit1") {
                    send("200 OK", r#"{"tree":{"sha":"tree1"}}"#);
                } else if target.contains("/git/trees/tree1") {
                    send("200 OK", r#"{"tree":[{"path":"daily/hello.md","type":"blob","sha":"blob1"},{"path":".github/workflows/old.yml","type":"blob","sha":"blob2"}],"truncated":false}"#);
                } else if target.ends_with("/git/blobs/blob1") {
                    send("200 OK", note_blob);
                } else {
                    send("404 Not Found", "{}");
                }
            }
        });

        let init = rt
            .block_on(init_r2_from_github(&gh_api, "main", "ghp_test", &provider(r2_endpoint), "vault", &tmp))
            .unwrap();
        assert_eq!(init.seeded_r2_objects, 1);
        assert!(!init.repo_was_empty);
        let r = remote_store.lock().unwrap();
        assert!(!r.contains_key("vault/old_only_in_r2.md"));
        assert!(!r.contains_key("vault/.github/workflows/old.yml"));
        assert_eq!(r.get("vault/daily/hello.md").unwrap(), note_blob.as_bytes());
        assert_eq!(r.get("nib/2026/12/img.webp").unwrap(), b"unrelated media stays");
        assert!(!tmp.join("stale.md").exists());
        assert_eq!(fs::read_to_string(tmp.join("daily/hello.md")).unwrap(), note_blob);
        let _ = fs::remove_dir_all(&tmp);
    }

    fn tempfile_dir(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("{name}-{}", uuid::Uuid::new_v4().simple()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }
}
