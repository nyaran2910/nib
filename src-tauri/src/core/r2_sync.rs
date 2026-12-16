use crate::core::git_sync::{
    check_missing_ref, compute_sync_plan, device_label, download_gh_blob, gh_client, gh_get_json,
    make_conflict_path, should_skip_rel_path, GhCommitResponse, GhRefResponse, GhTreeResponse,
    SyncResult,
};
use crate::providers::storage::R2StorageProvider;
use base64::Engine;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Component, Path};
use std::sync::Arc;
use tokio::sync::Semaphore;
use tokio::task::JoinSet;

pub const WORKFLOW_REL_PATH: &str = ".github/workflows/nib-r2-backup.yml";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct R2BackupSchedule {
    /// "daily" | "weekly" | "monthly"
    pub frequency: String,
    /// Local hour of day (0..=23)
    pub hour: u8,
    /// Local day of week (0 = Sunday .. 6 = Saturday) for weekly backups
    pub weekday: u8,
    /// Local day of month (1..=28) for monthly backups
    pub day: u8,
    /// Minutes east of UTC (matches JS `-new Date().getTimezoneOffset()`, e.g. +540 for JST)
    pub tz_offset_min: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GitHubBackupInitResult {
    pub deleted_r2_objects: usize,
    pub seeded_r2_objects: usize,
    pub repo_was_empty: bool,
    pub workflow_committed: bool,
    pub secrets_uploaded: bool,
    pub secrets_warning: Option<String>,
    pub updated_blobs: HashMap<String, String>,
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
    if is_safe_rel_path(rel) && !should_skip_rel_path(rel) {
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

/// Runs bidirectional 3-way vault synchronization between `vault_dir` and Cloudflare R2 (`prefix`).
pub async fn sync_r2_vault(
    r2: &R2StorageProvider,
    prefix: &str,
    vault_dir: &Path,
    base_blobs: &HashMap<String, String>,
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

    let r2_arc = Arc::new(R2StorageProvider {
        endpoint: r2.endpoint.clone(),
        bucket: r2.bucket.clone(),
        public_base_url: r2.public_base_url.clone(),
        access_key_id: r2.access_key_id.clone(),
        secret_access_key: r2.secret_access_key.clone(),
    });
    let sem = Arc::new(Semaphore::new(12));

    let stamp = Utc::now().format("%Y%m%d-%H%M").to_string();
    let mut conflicts = Vec::new();
    let mut pulled = 0usize;
    let mut pushed = 0usize;
    let mut deleted_local = 0usize;
    let mut deleted_remote = 0usize;

    // 1. Resolve conflicts non-destructively (preserve local edit as conflict copy, accept remote)
    for rel in &plan.conflicts {
        if !is_safe_rel_path(rel) {
            continue;
        }
        let local_full = vault_dir.join(rel);
        let conflict_rel = make_conflict_path(rel, device_label(), &stamp);
        let conflict_full = vault_dir.join(&conflict_rel);
        if let Some(parent) = conflict_full.parent() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Failed to create folder for {conflict_rel}: {e}"))?;
        }
        let local_bytes =
            fs::read(&local_full).map_err(|e| format!("Failed to read {rel}: {e}"))?;
        fs::write(&conflict_full, &local_bytes)
            .map_err(|e| format!("Failed to write conflict copy {conflict_rel}: {e}"))?;
        let conflict_key = key_for_rel(&clean_prefix, &conflict_rel);
        let conflict_etag = r2_arc
            .put_object(
                &conflict_key,
                guess_content_type(&conflict_rel),
                local_bytes.clone(),
            )
            .await
            .map_err(|e| e.to_string())?;
        next_blobs.insert(conflict_rel, conflict_etag);
        pushed += 1;

        let remote_key = key_for_rel(&clean_prefix, rel);
        let remote_bytes = r2_arc
            .get_object(&remote_key)
            .await
            .map_err(|e| e.to_string())?;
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

    let message = if !conflicts.is_empty() {
        format!("Synced ({} conflict copy saved)", conflicts.len())
    } else if pulled > 0 || pushed > 0 || deleted_local > 0 || deleted_remote > 0 {
        format!("Synced (↓{pulled} ↑{pushed})")
    } else {
        "Up to date".to_string()
    };

    Ok(SyncResult {
        pulled,
        pushed,
        deleted_local,
        deleted_remote,
        conflicts,
        head_sha: None,
        synced_at: Utc::now().to_rfc3339(),
        message,
        updated_blobs: Some(next_blobs),
        warnings,
        ref_etag: None,
    })
}

/// Converts user-selected frequency (`daily` | `weekly` | `monthly`) and local hour into a UTC cron expression.
pub fn build_backup_cron(schedule: &R2BackupSchedule) -> Result<(String, String), String> {
    if schedule.hour > 23 {
        return Err("Backup hour must be between 0 and 23.".to_string());
    }
    if schedule.weekday > 6 {
        return Err("Backup weekday must be between 0 (Sun) and 6 (Sat).".to_string());
    }
    if schedule.day == 0 || schedule.day > 28 {
        return Err("Backup day of month must be between 1 and 28.".to_string());
    }
    let freq = schedule.frequency.trim().to_ascii_lowercase();
    if !matches!(freq.as_str(), "daily" | "weekly" | "monthly") {
        return Err(format!("Unsupported backup frequency: {}", schedule.frequency));
    }

    let total_utc_min = (schedule.hour as i32) * 60 - schedule.tz_offset_min;
    let day_shift = total_utc_min.div_euclid(1440);
    let rem = total_utc_min.rem_euclid(1440);
    let utc_hour = rem / 60;
    let utc_min = rem % 60;

    let offset_sign = if schedule.tz_offset_min >= 0 { "+" } else { "-" };
    let abs_off = schedule.tz_offset_min.abs();
    let tz_label = format!("UTC{}{:02}:{:02}", offset_sign, abs_off / 60, abs_off % 60);

    match freq.as_str() {
        "daily" => Ok((
            format!("{utc_min} {utc_hour} * * *"),
            format!("Daily at {:02}:00 ({tz_label})", schedule.hour),
        )),
        "weekly" => {
            let utc_dow = (schedule.weekday as i32 + day_shift).rem_euclid(7);
            const DAYS: [&str; 7] = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
            Ok((
                format!("{utc_min} {utc_hour} * * {utc_dow}"),
                format!(
                    "Weekly ({}) at {:02}:00 ({tz_label})",
                    DAYS[schedule.weekday as usize], schedule.hour
                ),
            ))
        }
        "monthly" => {
            let utc_day = ((schedule.day as i32 - 1 + day_shift).rem_euclid(28)) + 1;
            Ok((
                format!("{utc_min} {utc_hour} {utc_day} * *"),
                format!(
                    "Monthly (day {}) at {:02}:00 ({tz_label})",
                    schedule.day, schedule.hour
                ),
            ))
        }
        _ => unreachable!(),
    }
}

pub fn render_backup_workflow_yaml(
    branch: &str,
    r2_prefix: &str,
    schedule: &R2BackupSchedule,
) -> Result<String, String> {
    let clean_branch = branch.trim();
    if clean_branch.is_empty()
        || clean_branch.contains(['\n', '\r', '\'', '"'])
        || clean_branch.chars().any(char::is_whitespace)
    {
        return Err("Invalid branch name for GitHub Actions workflow.".to_string());
    }
    let clean_prefix = normalize_r2_prefix(r2_prefix);
    if clean_prefix.contains(['\n', '\r', '\'', '"', '$', '`']) {
        return Err("Invalid characters in R2 prefix for workflow.".to_string());
    }
    let (cron, summary) = build_backup_cron(schedule)?;

    Ok(format!(
        r#"# Managed by Nib — {summary}
name: Nib R2 Backup

on:
  schedule:
    - cron: "{cron}"
  workflow_dispatch:

permissions:
  contents: write

concurrency:
  group: nib-r2-backup
  cancel-in-progress: false

jobs:
  backup:
    runs-on: ubuntu-latest
    env:
      AWS_ACCESS_KEY_ID: ${{{{ secrets.NIB_R2_ACCESS_KEY_ID }}}}
      AWS_SECRET_ACCESS_KEY: ${{{{ secrets.NIB_R2_SECRET_ACCESS_KEY }}}}
      AWS_DEFAULT_REGION: auto
      AWS_REQUEST_CHECKSUM_CALCULATION: when_required
      AWS_RESPONSE_CHECKSUM_VALIDATION: when_required
      NIB_R2_ENDPOINT: ${{{{ secrets.NIB_R2_ENDPOINT }}}}
      NIB_R2_BUCKET: ${{{{ secrets.NIB_R2_BUCKET }}}}
      NIB_R2_PREFIX: "{clean_prefix}"
    steps:
      - name: Check out backup branch
        uses: actions/checkout@v4
        with:
          ref: "{clean_branch}"

      - name: Sync vault snapshot from Cloudflare R2
        run: |
          if [ -z "$NIB_R2_ENDPOINT" ] || [ -z "$NIB_R2_BUCKET" ] || [ -z "$AWS_ACCESS_KEY_ID" ] || [ -z "$AWS_SECRET_ACCESS_KEY" ]; then
            echo "::error::Missing R2 backup secrets (NIB_R2_ENDPOINT, NIB_R2_BUCKET, NIB_R2_ACCESS_KEY_ID, NIB_R2_SECRET_ACCESS_KEY)"
            exit 1
          fi
          STAGE_DIR="$(mktemp -d)"
          if [ -n "$NIB_R2_PREFIX" ]; then
            SRC_URI="s3://${{NIB_R2_BUCKET}}/${{NIB_R2_PREFIX}}/"
          else
            SRC_URI="s3://${{NIB_R2_BUCKET}}/"
          fi
          aws s3 sync "$SRC_URI" "$STAGE_DIR/" --endpoint-url "$NIB_R2_ENDPOINT" --region auto --no-progress
          rsync -a --delete --exclude='.git/' --exclude='.github/' "$STAGE_DIR/" ./

      - name: Commit and push backup snapshot
        run: |
          git config user.name "nib-backup[bot]"
          git config user.email "nib-backup[bot]@users.noreply.github.com"
          git add -A
          if git diff --cached --quiet; then
            echo "No changes to back up."
            exit 0
          fi
          git commit -m "backup: R2 snapshot $(date -u +'%Y-%m-%d %H:%M UTC')"
          git push origin "HEAD:{clean_branch}"
"#
    ))
}

#[derive(Deserialize)]
struct GhContentGetResp {
    sha: Option<String>,
}

#[derive(Serialize)]
struct GhUpsertContentReq {
    message: String,
    content: String,
    branch: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    sha: Option<String>,
}

#[derive(Deserialize)]
struct GhActionsPublicKeyResp {
    key_id: String,
    key: String,
}

#[derive(Serialize)]
struct GhPutSecretReq {
    encrypted_value: String,
    key_id: String,
}

async fn upsert_github_file(
    client: &reqwest::Client,
    repo_api: &str,
    branch: &str,
    rel_path: &str,
    bytes: &[u8],
    message: &str,
) -> Result<(), String> {
    let mut url = reqwest::Url::parse(&format!("{repo_api}/contents"))
        .map_err(|e| format!("Invalid repository address: {e}"))?;
    if let Ok(mut segments) = url.path_segments_mut() {
        segments.extend(rel_path.split('/'));
    }

    let mut get_url = url.clone();
    get_url.set_query(Some(&format!("ref={branch}")));
    let (_, existing, _) = gh_get_json::<GhContentGetResp>(client, get_url.as_str()).await?;
    let sha = existing.and_then(|e| e.sha);

    let req = GhUpsertContentReq {
        message: message.to_string(),
        content: base64::engine::general_purpose::STANDARD.encode(bytes),
        branch: branch.to_string(),
        sha,
    };
    let payload = serde_json::to_vec(&req).map_err(|e| format!("JSON encode error: {e}"))?;
    let resp = client
        .put(url)
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .body(payload)
        .send()
        .await
        .map_err(|e| format!("GitHub network error: {e}"))?;
    let status = resp.status();
    if status.is_success() {
        return Ok(());
    }
    let body = resp.text().await.unwrap_or_default();
    if status.as_u16() == 403 || status.as_u16() == 404 {
        return Err(format!(
            "Failed to commit {rel_path} ({status}): {body}. Ensure your GitHub token has Contents + Workflows write permissions."
        ));
    }
    Err(format!("Failed to commit {rel_path} ({status}): {body}"))
}

async fn upload_github_actions_secrets(
    client: &reqwest::Client,
    repo_api: &str,
    r2: &R2StorageProvider,
) -> Result<(), String> {
    let pk_url = format!("{repo_api}/actions/secrets/public-key");
    let (status, pk_opt, err) = gh_get_json::<GhActionsPublicKeyResp>(client, &pk_url).await?;
    let pk_resp = pk_opt.ok_or_else(|| {
        format!(
            "Could not fetch GitHub Actions public key ({status}): {err}. Add secrets NIB_R2_ENDPOINT, NIB_R2_BUCKET, NIB_R2_ACCESS_KEY_ID, and NIB_R2_SECRET_ACCESS_KEY manually in GitHub Settings → Secrets and variables → Actions."
        )
    })?;

    let pk_bytes = base64::engine::general_purpose::STANDARD
        .decode(pk_resp.key.trim())
        .map_err(|e| format!("Invalid GitHub public key base64: {e}"))?;
    let pk_arr: [u8; 32] = pk_bytes
        .try_into()
        .map_err(|_| "Unexpected GitHub Actions public key length".to_string())?;
    let pk = crypto_box::PublicKey::from(pk_arr);

    let secrets = [
        ("NIB_R2_ENDPOINT", r2.endpoint.as_str()),
        ("NIB_R2_BUCKET", r2.bucket.as_str()),
        ("NIB_R2_ACCESS_KEY_ID", r2.access_key_id.as_str()),
        ("NIB_R2_SECRET_ACCESS_KEY", r2.secret_access_key.as_str()),
    ];

    for (name, val) in secrets {
        let sealed = pk
            .seal(&mut crypto_box::aead::OsRng, val.as_bytes())
            .map_err(|_| format!("Failed to encrypt GitHub Actions secret {name}"))?;
        let encrypted_value = base64::engine::general_purpose::STANDARD.encode(sealed);
        let payload = serde_json::to_vec(&GhPutSecretReq {
            encrypted_value,
            key_id: pk_resp.key_id.clone(),
        })
        .map_err(|e| format!("JSON encode error: {e}"))?;

        let secret_url = format!("{repo_api}/actions/secrets/{name}");
        let resp = client
            .put(&secret_url)
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .body(payload)
            .send()
            .await
            .map_err(|e| format!("GitHub network error: {e}"))?;
        if !resp.status().is_success() {
            let st = resp.status();
            let body = resp.text().await.unwrap_or_default();
            return Err(format!(
                "Could not upload secret {name} ({st}): {body}. Add secrets NIB_R2_ENDPOINT, NIB_R2_BUCKET, NIB_R2_ACCESS_KEY_ID, and NIB_R2_SECRET_ACCESS_KEY manually in GitHub Actions settings."
            ));
        }
    }

    Ok(())
}

/// Destructively initializes an R2 vault from a GitHub repository and configures `.github/workflows/nib-r2-backup.yml`.
/// Existing R2 objects under `r2_prefix` are deleted; if the GitHub repo is empty, R2 is initialized as empty.
pub async fn init_r2_from_github_and_install_workflow(
    repo_api: &str,
    branch: &str,
    token: &str,
    r2: &R2StorageProvider,
    r2_prefix: &str,
    vault_dir: &Path,
    schedule: &R2BackupSchedule,
) -> Result<GitHubBackupInitResult, String> {
    if token.trim().is_empty() {
        return Err("GitHub Personal Access Token is required to configure backup.".to_string());
    }
    let clean_prefix = normalize_r2_prefix(r2_prefix);
    let workflow_yaml = render_backup_workflow_yaml(branch, &clean_prefix, schedule)?;

    // Validate both R2 connectivity and GitHub access BEFORE wiping any R2 objects
    r2.test_connection().await.map_err(|e| e.to_string())?;
    let client = gh_client(Some(token))?;
    let ref_url = format!("{repo_api}/git/ref/heads/{branch}");
    let (ref_status, ref_opt, ref_err) = gh_get_json::<GhRefResponse>(&client, &ref_url).await?;
    if ref_status == 404 {
        check_missing_ref(&client, repo_api, branch).await?;
    } else if !((200..300).contains(&ref_status) || ref_status == 409) {
        return Err(format!(
            "Failed to access GitHub branch \"{branch}\" ({ref_status}): {ref_err}"
        ));
    }

    // Download all non-.github files from GitHub BEFORE deleting existing R2 objects
    let mut gh_files: Vec<(String, Vec<u8>)> = Vec::new();
    if let Some(head_ref) = ref_opt {
        let commit_url = format!("{repo_api}/git/commits/{}", head_ref.object.sha);
        let (c_st, commit_opt, c_err) =
            gh_get_json::<GhCommitResponse>(&client, &commit_url).await?;
        let base_tree_sha = commit_opt
            .ok_or_else(|| format!("Failed to read GitHub commit ({c_st}): {c_err}"))?
            .tree
            .sha;

        let tree_url = format!("{repo_api}/git/trees/{base_tree_sha}?recursive=1");
        let (t_st, tree_opt, t_err) = gh_get_json::<GhTreeResponse>(&client, &tree_url).await?;
        let tree_resp = tree_opt
            .ok_or_else(|| format!("Failed to read GitHub tree ({t_st}): {t_err}"))?;
        if tree_resp.truncated {
            return Err("GitHub repository has too many files to import cleanly.".to_string());
        }

        let candidates: Vec<(String, String)> = tree_resp
            .tree
            .into_iter()
            .filter(|e| {
                e.entry_type == "blob"
                    && is_safe_rel_path(&e.path)
                    && !should_skip_rel_path(&e.path)
                    && e.path != ".github"
                    && !e.path.starts_with(".github/")
            })
            .map(|e| (e.path, e.sha))
            .collect();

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
        while let Some(res) = set.join_next().await {
            gh_files.push(res.map_err(|e| format!("GitHub download failed: {e}"))??);
        }
    }

    let r2_arc = Arc::new(R2StorageProvider {
        endpoint: r2.endpoint.clone(),
        bucket: r2.bucket.clone(),
        public_base_url: r2.public_base_url.clone(),
        access_key_id: r2.access_key_id.clone(),
        secret_access_key: r2.secret_access_key.clone(),
    });
    let sem = Arc::new(Semaphore::new(12));

    // Destructively wipe all existing objects under `r2_prefix`
    let lp = list_prefix_for(&clean_prefix);
    let existing: Vec<_> = r2_arc
        .list_objects(&lp)
        .await
        .map_err(|e| e.to_string())?
        .into_iter()
        .filter(|obj| lp.is_empty() || obj.key.starts_with(&lp))
        .collect();
    let mut deleted_r2_objects = 0usize;
    if !existing.is_empty() {
        let mut set = JoinSet::new();
        for obj in existing {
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
    }

    // Seed R2 and mirror into local vault folder
    fs::create_dir_all(vault_dir)
        .map_err(|e| format!("Failed to create vault directory: {e}"))?;
    let mut new_blobs: HashMap<String, String> = HashMap::new();
    let repo_was_empty = gh_files.is_empty();

    if !gh_files.is_empty() {
        let mut set = JoinSet::new();
        for (rel, bytes) in &gh_files {
            let r2 = Arc::clone(&r2_arc);
            let sem = Arc::clone(&sem);
            let rel = rel.clone();
            let bytes = bytes.clone();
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
                fs::write(&full, bytes).map_err(|e| format!("Failed to write {rel}: {e}"))?;
                Ok::<_, String>((rel, hash))
            });
        }
        while let Some(res) = set.join_next().await {
            let (rel, hash) = res.map_err(|e| format!("R2 seed task failed: {e}"))??;
            new_blobs.insert(rel, hash);
        }
    }

    // Remove local vault files absent from GitHub seed so local vault matches R2 cleanly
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

    upsert_github_file(
        &client,
        repo_api,
        branch,
        WORKFLOW_REL_PATH,
        workflow_yaml.as_bytes(),
        "chore: configure Nib R2 backup workflow",
    )
    .await?;

    let (secrets_uploaded, secrets_warning) =
        match upload_github_actions_secrets(&client, repo_api, r2).await {
            Ok(()) => (true, None),
            Err(msg) => (false, Some(msg)),
        };

    Ok(GitHubBackupInitResult {
        deleted_r2_objects,
        seeded_r2_objects: new_blobs.len(),
        repo_was_empty,
        workflow_committed: true,
        secrets_uploaded,
        secrets_warning,
        updated_blobs: new_blobs,
    })
}

/// Non-destructively updates `.github/workflows/nib-r2-backup.yml` (and refreshes secrets if permitted).
pub async fn update_r2_backup_workflow(
    repo_api: &str,
    branch: &str,
    token: &str,
    r2: &R2StorageProvider,
    r2_prefix: &str,
    schedule: &R2BackupSchedule,
) -> Result<(bool, Option<String>), String> {
    if token.trim().is_empty() {
        return Err("GitHub Personal Access Token is required to update the workflow.".to_string());
    }
    let clean_prefix = normalize_r2_prefix(r2_prefix);
    let workflow_yaml = render_backup_workflow_yaml(branch, &clean_prefix, schedule)?;
    let client = gh_client(Some(token))?;
    upsert_github_file(
        &client,
        repo_api,
        branch,
        WORKFLOW_REL_PATH,
        workflow_yaml.as_bytes(),
        "chore: update Nib R2 backup schedule",
    )
    .await?;

    match upload_github_actions_secrets(&client, repo_api, r2).await {
        Ok(()) => Ok((true, None)),
        Err(msg) => Ok((false, Some(msg))),
    }
}

/// Dispatches `.github/workflows/nib-r2-backup.yml` immediately via `workflow_dispatch`.
pub async fn trigger_r2_backup_workflow(
    repo_api: &str,
    branch: &str,
    token: &str,
) -> Result<(), String> {
    if token.trim().is_empty() {
        return Err("GitHub Personal Access Token is required to trigger backup.".to_string());
    }
    let client = gh_client(Some(token))?;
    let url = format!("{repo_api}/actions/workflows/nib-r2-backup.yml/dispatches");
    let payload = serde_json::json!({ "ref": branch.trim() });
    let resp = client
        .post(&url)
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .body(payload.to_string())
        .send()
        .await
        .map_err(|e| format!("GitHub network error: {e}"))?;
    let status = resp.status();
    if status.is_success() {
        return Ok(());
    }
    let body = resp.text().await.unwrap_or_default();
    Err(format!("Failed to trigger backup workflow ({status}): {body}"))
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
        assert_eq!(
            md5_hex(b"message digest"),
            "f96b697d7cb7938d525a2f31aaf161d0"
        );
    }

    #[test]
    fn build_backup_cron_handles_frequencies_and_timezone_rollovers() {
        // 03:00 JST (+540) -> 18:00 UTC previous day
        let (cron, _) = build_backup_cron(&R2BackupSchedule {
            frequency: "daily".into(),
            hour: 3,
            weekday: 0,
            day: 1,
            tz_offset_min: 540,
        })
        .unwrap();
        assert_eq!(cron, "0 18 * * *");

        // Weekly Sunday 03:00 JST -> Saturday (6) 18:00 UTC
        let (cron, _) = build_backup_cron(&R2BackupSchedule {
            frequency: "weekly".into(),
            hour: 3,
            weekday: 0,
            day: 1,
            tz_offset_min: 540,
        })
        .unwrap();
        assert_eq!(cron, "0 18 * * 6");

        // Monthly day 1 03:00 JST -> day 28 18:00 UTC
        let (cron, _) = build_backup_cron(&R2BackupSchedule {
            frequency: "monthly".into(),
            hour: 3,
            weekday: 0,
            day: 1,
            tz_offset_min: 540,
        })
        .unwrap();
        assert_eq!(cron, "0 18 28 * *");

        // PDT (-420) 21:00 -> 04:00 UTC next day
        let (cron, _) = build_backup_cron(&R2BackupSchedule {
            frequency: "weekly".into(),
            hour: 21,
            weekday: 6,
            day: 15,
            tz_offset_min: -420,
        })
        .unwrap();
        assert_eq!(cron, "0 4 * * 0");
    }

    #[test]
    fn workflow_yaml_contains_schedule_and_r2_sync_steps() {
        let yaml = render_backup_workflow_yaml(
            "main",
            "vault",
            &R2BackupSchedule {
                frequency: "daily".into(),
                hour: 2,
                weekday: 0,
                day: 1,
                tz_offset_min: 0,
            },
        )
        .unwrap();
        assert!(yaml.contains("cron: \"0 2 * * *\""));
        assert!(yaml.contains("workflow_dispatch:"));
        assert!(yaml.contains("aws s3 sync"));
        assert!(yaml.contains("--exclude='.git/' --exclude='.github/'"));
        assert!(yaml.contains("NIB_R2_PREFIX: \"vault\""));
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
    fn sync_r2_vault_performs_three_way_sync_and_preserves_conflicts() {
        let rt = tokio::runtime::Runtime::new().unwrap();
        let tmp = tempfile_dir("r2-sync-test");
        let base_sha_shared = md5_hex(b"shared v1");
        let base_sha_del = md5_hex(b"deleted on local");

        let (endpoint, remote_store) = spawn_mock_r2_store(vec![
            ("vault/from_remote.md", b"remote hello"),
            ("vault/conflict.md", b"remote conflict version"),
            ("vault/delete_remote.md", b"deleted on local"),
        ]);

        fs::write(tmp.join("from_local.md"), b"local hello").unwrap();
        fs::write(tmp.join("conflict.md"), b"local conflict version").unwrap();

        let mut base = HashMap::new();
        base.insert("conflict.md".into(), base_sha_shared);
        base.insert("delete_remote.md".into(), base_sha_del);

        let r2 = R2StorageProvider {
            endpoint,
            bucket: "test-bucket".into(),
            public_base_url: None,
            access_key_id: "AK".into(),
            secret_access_key: "SK".into(),
        };

        let res = rt
            .block_on(sync_r2_vault(&r2, "vault", &tmp, &base))
            .unwrap();
        assert_eq!(res.pulled, 2);
        assert_eq!(res.pushed, 2);
        assert_eq!(res.deleted_remote, 1);
        assert_eq!(res.conflicts, vec!["conflict.md".to_string()]);
        assert_eq!(
            fs::read_to_string(tmp.join("from_remote.md")).unwrap(),
            "remote hello"
        );
        assert_eq!(
            fs::read_to_string(tmp.join("conflict.md")).unwrap(),
            "remote conflict version"
        );
        let r_guard = remote_store.lock().unwrap();
        assert_eq!(r_guard.get("vault/from_local.md").unwrap(), b"local hello");
        assert!(!r_guard.contains_key("vault/delete_remote.md"));
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn init_r2_from_empty_github_repo_wipes_existing_r2_and_commits_workflow() {
        let rt = tokio::runtime::Runtime::new().unwrap();
        let tmp = tempfile_dir("r2-gh-empty");
        fs::write(tmp.join("old-local.md"), b"stale local note").unwrap();

        let (r2_endpoint, remote_store) =
            spawn_mock_r2_store(vec![("vault/existing.md", b"should be wiped")]);

        // Mock GitHub API where branch ref returns 404 (empty repo, default_branch=main)
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let gh_api = format!("http://{}/repos/me/notes", listener.local_addr().unwrap());
        let committed = Arc::new(Mutex::new(Vec::<(String, String)>::new()));
        let committed_bg = Arc::clone(&committed);

        std::thread::spawn(move || {
            for stream in listener.incoming().flatten().take(6) {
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

                if method == "GET" && target.ends_with("/git/ref/heads/main") {
                    let _ = write!(&stream, "HTTP/1.1 404 Not Found\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{{}}");
                } else if method == "GET" && target == "/repos/me/notes" {
                    let json = r#"{"default_branch":"main"}"#;
                    let _ = write!(&stream, "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", json.len(), json);
                } else if method == "GET" && target.contains("/contents/.github/workflows/") {
                    let _ = write!(&stream, "HTTP/1.1 404 Not Found\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{{}}");
                } else if method == "PUT" && target.contains("/contents/.github/workflows/") {
                    committed_bg
                        .lock()
                        .unwrap()
                        .push((target.to_string(), String::from_utf8_lossy(&body).to_string()));
                    let json = r#"{"content":{"sha":"abc"}}"#;
                    let _ = write!(&stream, "HTTP/1.1 201 Created\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", json.len(), json);
                } else if target.ends_with("/actions/secrets/public-key") {
                    let _ = write!(&stream, "HTTP/1.1 403 Forbidden\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{{}}");
                }
            }
        });

        let r2 = R2StorageProvider {
            endpoint: r2_endpoint,
            bucket: "test-bucket".into(),
            public_base_url: None,
            access_key_id: "AK".into(),
            secret_access_key: "SK".into(),
        };

        let init = rt
            .block_on(init_r2_from_github_and_install_workflow(
                &gh_api,
                "main",
                "ghp_test",
                &r2,
                "vault",
                &tmp,
                &R2BackupSchedule {
                    frequency: "weekly".into(),
                    hour: 4,
                    weekday: 1,
                    day: 1,
                    tz_offset_min: 540,
                },
            ))
            .unwrap();

        assert_eq!(init.deleted_r2_objects, 1);
        assert_eq!(init.seeded_r2_objects, 0);
        assert!(init.repo_was_empty);
        assert!(init.workflow_committed);
        assert!(!init.secrets_uploaded);
        assert!(init.secrets_warning.is_some());
        assert!(remote_store.lock().unwrap().is_empty());
        assert!(!tmp.join("old-local.md").exists());
        assert_eq!(committed.lock().unwrap().len(), 1);
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn init_r2_from_non_empty_github_repo_replaces_r2_and_uploads_sealed_secrets() {
        let rt = tokio::runtime::Runtime::new().unwrap();
        let tmp = tempfile_dir("r2-gh-seed");
        fs::write(tmp.join("stale.md"), b"old local").unwrap();

        let (r2_endpoint, remote_store) = spawn_mock_r2_store(vec![
            ("vault/old_only_in_r2.md", b"should disappear"),
            ("nib/2026/12/img.webp", b"unrelated media stays"),
        ]);

        let recipient_sk =
            crypto_box::SecretKey::generate(&mut crypto_box::aead::OsRng);
        let recipient_pk_b64 = base64::engine::general_purpose::STANDARD
            .encode(recipient_sk.public_key().as_bytes());
        let note_blob = "Note from GitHub";
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let gh_api = format!("http://{}/repos/me/notes", listener.local_addr().unwrap());
        let put_secrets = Arc::new(Mutex::new(HashMap::<String, String>::new()));
        let put_secrets_bg = Arc::clone(&put_secrets);

        std::thread::spawn(move || {
            for stream in listener.incoming().flatten().take(12) {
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

                let send_json = |st: &str, json: &str| {
                    let _ = write!(
                        &stream,
                        "HTTP/1.1 {st}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{json}",
                        json.len()
                    );
                };

                if method == "GET" && target.ends_with("/git/ref/heads/main") {
                    send_json("200 OK", r#"{"object":{"sha":"commit1"}}"#);
                } else if method == "GET" && target.ends_with("/git/commits/commit1") {
                    send_json("200 OK", r#"{"tree":{"sha":"tree1"}}"#);
                } else if method == "GET" && target.contains("/git/trees/tree1") {
                    send_json(
                        "200 OK",
                        r#"{"tree":[{"path":"daily/hello.md","type":"blob","sha":"blob1"},{"path":".github/workflows/old.yml","type":"blob","sha":"blob2"}],"truncated":false}"#,
                    );
                } else if method == "GET" && target.ends_with("/git/blobs/blob1") {
                    let _ = write!(
                        &stream,
                        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{note_blob}",
                        note_blob.len()
                    );
                } else if method == "GET" && target.contains("/contents/.github/workflows/") {
                    send_json("404 Not Found", "{}");
                } else if method == "PUT" && target.contains("/contents/.github/workflows/") {
                    send_json("201 Created", r#"{"content":{"sha":"wfsha"}}"#);
                } else if method == "GET" && target.ends_with("/actions/secrets/public-key") {
                    send_json(
                        "200 OK",
                        &format!(r#"{{"key_id":"kid1","key":"{recipient_pk_b64}"}}"#),
                    );
                } else if method == "PUT" && target.contains("/actions/secrets/") {
                    let name = target.rsplit('/').next().unwrap_or("").to_string();
                    let v: serde_json::Value = serde_json::from_slice(&body).unwrap();
                    let enc = v["encrypted_value"].as_str().unwrap().to_string();
                    put_secrets_bg.lock().unwrap().insert(name, enc);
                    send_json("201 Created", "{}");
                }
            }
        });

        let r2 = R2StorageProvider {
            endpoint: r2_endpoint,
            bucket: "test-bucket".into(),
            public_base_url: None,
            access_key_id: "AK123".into(),
            secret_access_key: "SK456".into(),
        };

        let init = rt
            .block_on(init_r2_from_github_and_install_workflow(
                &gh_api,
                "main",
                "ghp_test",
                &r2,
                "vault",
                &tmp,
                &R2BackupSchedule {
                    frequency: "monthly".into(),
                    hour: 5,
                    weekday: 0,
                    day: 10,
                    tz_offset_min: 0,
                },
            ))
            .unwrap();

        assert_eq!(init.deleted_r2_objects, 1);
        assert_eq!(init.seeded_r2_objects, 1);
        assert!(!init.repo_was_empty);
        assert!(init.secrets_uploaded);
        assert!(init.secrets_warning.is_none());

        let r_guard = remote_store.lock().unwrap();
        assert!(!r_guard.contains_key("vault/old_only_in_r2.md"));
        assert!(!r_guard.contains_key("vault/.github/workflows/old.yml"));
        assert_eq!(r_guard.get("vault/daily/hello.md").unwrap(), note_blob.as_bytes());
        assert_eq!(r_guard.get("nib/2026/12/img.webp").unwrap(), b"unrelated media stays");
        assert!(!tmp.join("stale.md").exists());
        assert_eq!(fs::read_to_string(tmp.join("daily/hello.md")).unwrap(), note_blob);

        let secs = put_secrets.lock().unwrap();
        assert_eq!(secs.len(), 4);
        assert!(secs.contains_key("NIB_R2_SECRET_ACCESS_KEY"));
        let _ = fs::remove_dir_all(&tmp);
    }

    fn tempfile_dir(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("{name}-{}", uuid::Uuid::new_v4().simple()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }
}
