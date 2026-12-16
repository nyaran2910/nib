use crate::core::config::StorageConfig;
use crate::core::git_sync::GITHUB_WARN_FILE_LIMIT_BYTES;
use crate::providers::storage::{R2StorageProvider, StorageProvider};
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LargeFileInfo {
    pub path: String,
    pub bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LocalImageSummary {
    pub image_count: usize,
    pub note_count: usize,
    pub total_bytes: u64,
    pub large_files: Vec<LargeFileInfo>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct R2MigrationResult {
    pub uploaded: usize,
    pub notes_updated: usize,
    pub local_removed: usize,
    pub bytes_offloaded: u64,
    pub skipped: usize,
    pub errors: Vec<String>,
    #[serde(skip)]
    pub updated_notes: Vec<(PathBuf, String)>,
}

const SKIP_SEGMENTS: &[&str] = &[".git", ".DS_Store", "node_modules", "target"];

fn image_link_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r#"!\[([^\]]*)\]\((?:<([^>\n]+)>|([^)"\n]+?))(?:\s+("[^"\n]*"))?\)"#)
            .expect("valid markdown image regex")
    })
}

fn should_skip_dir_entry(vault_dir: &Path, path: &Path) -> bool {
    let Ok(rel) = path.strip_prefix(vault_dir) else {
        return false;
    };
    let rel_str = rel.to_string_lossy().replace('\\', "/");
    if rel_str == ".nib/cache" || rel_str.starts_with(".nib/cache/") {
        return true;
    }
    rel_str.split('/').any(|seg| SKIP_SEGMENTS.contains(&seg))
}

fn is_markdown_file(path: &Path) -> bool {
    matches!(
        path.extension()
            .and_then(|e| e.to_str())
            .map(|s| s.to_ascii_lowercase())
            .as_deref(),
        Some("md" | "markdown" | "mdx")
    )
}

fn mime_for_image_ext(path: &Path) -> Option<&'static str> {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("png") => Some("image/png"),
        Some("jpg" | "jpeg") => Some("image/jpeg"),
        Some("webp") => Some("image/webp"),
        Some("gif") => Some("image/gif"),
        Some("svg") => Some("image/svg+xml"),
        Some("avif") => Some("image/avif"),
        _ => None,
    }
}

fn parse_fence(trimmed: &str) -> Option<(char, usize)> {
    let first = trimmed.chars().next()?;
    if first != '`' && first != '~' {
        return None;
    }
    let len = trimmed.chars().take_while(|&c| c == first).count();
    if len < 3 {
        return None;
    }
    if first == '`' && trimmed[len..].contains('`') {
        return None;
    }
    Some((first, len))
}

fn closes_fence(trimmed: &str, ch: char, open_len: usize) -> bool {
    let count = trimmed.chars().take_while(|&c| c == ch).count();
    count >= open_len && trimmed[count..].trim().is_empty()
}

fn frontmatter_end_index(lines: &[&str]) -> usize {
    if lines.len() < 3 || lines[0].trim() != "---" {
        return 0;
    }
    for (idx, line) in lines.iter().enumerate().skip(1).take(80) {
        if line.trim() == "---" {
            return idx + 1;
        }
    }
    0
}

fn is_remote_target(raw: &str) -> bool {
    let lower = raw.trim().to_ascii_lowercase();
    lower.starts_with("http://")
        || lower.starts_with("https://")
        || lower.starts_with("data:")
        || lower.starts_with("blob:")
        || lower.starts_with("asset:")
}

fn resolve_local_image(
    vault_dir: &Path,
    canon_root: &Path,
    note_path: &Path,
    raw_target: &str,
) -> Option<PathBuf> {
    let trimmed = raw_target.trim();
    if trimmed.is_empty() || is_remote_target(trimmed) {
        return None;
    }
    let target_path = Path::new(trimmed);
    let note_dir = note_path.parent().unwrap_or(vault_dir);
    let primary = if target_path.is_absolute() {
        target_path.to_path_buf()
    } else {
        note_dir.join(target_path)
    };
    let candidate = if primary.exists() {
        primary
    } else if !target_path.is_absolute()
        && !trimmed.starts_with("./")
        && !trimmed.starts_with("../")
    {
        vault_dir.join(target_path)
    } else {
        primary
    };
    let canon = fs::canonicalize(&candidate).ok()?;
    if !canon.is_file() || !canon.starts_with(canon_root) {
        return None;
    }
    mime_for_image_ext(&canon)?;
    Some(canon)
}

fn collect_vault_files(
    vault_dir: &Path,
    dir: &Path,
    md_files: &mut Vec<PathBuf>,
    large_files: &mut Vec<LargeFileInfo>,
) -> Result<(), String> {
    if !dir.exists() {
        return Ok(());
    }
    let entries =
        fs::read_dir(dir).map_err(|e| format!("Failed to read {}: {e}", dir.display()))?;
    for entry in entries {
        let entry =
            entry.map_err(|e| format!("Failed to read {}: {e}", dir.display()))?;
        let path = entry.path();
        if should_skip_dir_entry(vault_dir, &path) {
            continue;
        }
        if path.is_dir() {
            collect_vault_files(vault_dir, &path, md_files, large_files)?;
        } else if path.is_file() {
            if let Ok(meta) = entry.metadata() {
                let bytes = meta.len();
                if bytes >= GITHUB_WARN_FILE_LIMIT_BYTES {
                    if let Ok(rel) = path.strip_prefix(vault_dir) {
                        large_files.push(LargeFileInfo {
                            path: rel.to_string_lossy().replace('\\', "/"),
                            bytes,
                        });
                    }
                }
            }
            if is_markdown_file(&path) {
                md_files.push(path);
            }
        }
    }
    Ok(())
}

fn note_local_image_refs(
    vault_dir: &Path,
    canon_root: &Path,
    note_path: &Path,
    content: &str,
) -> Vec<PathBuf> {
    let lines: Vec<&str> = content.split('\n').collect();
    let fm_end = frontmatter_end_index(&lines);
    let re = image_link_regex();
    let mut fence: Option<(char, usize)> = None;
    let mut found = Vec::new();

    for line in lines.iter().skip(fm_end) {
        let trimmed = line.trim();
        if let Some((ch, len)) = fence {
            if closes_fence(trimmed, ch, len) {
                fence = None;
            }
            continue;
        }
        if let Some(opened) = parse_fence(trimmed) {
            fence = Some(opened);
            continue;
        }
        for cap in re.captures_iter(line) {
            let raw = cap.get(2).or_else(|| cap.get(3)).map(|m| m.as_str()).unwrap_or("");
            if let Some(img) = resolve_local_image(vault_dir, canon_root, note_path, raw) {
                found.push(img);
            }
        }
    }
    found
}

/// Scans the vault for referenced local images in Markdown notes and files >= 5 MiB.
pub fn scan_vault_local_images(vault_dir: &Path) -> Result<LocalImageSummary, String> {
    if !vault_dir.exists() {
        return Ok(LocalImageSummary {
            image_count: 0,
            note_count: 0,
            total_bytes: 0,
            large_files: Vec::new(),
        });
    }
    let canon_root = fs::canonicalize(vault_dir)
        .map_err(|e| format!("Failed to resolve vault directory: {e}"))?;
    let mut md_files = Vec::new();
    let mut large_files = Vec::new();
    collect_vault_files(vault_dir, vault_dir, &mut md_files, &mut large_files)?;
    large_files.sort_by(|a, b| b.bytes.cmp(&a.bytes).then_with(|| a.path.cmp(&b.path)));

    let mut unique_images: HashSet<PathBuf> = HashSet::new();
    let mut note_count = 0usize;

    for note_path in md_files {
        let Ok(content) = fs::read_to_string(&note_path) else {
            continue;
        };
        let refs = note_local_image_refs(vault_dir, &canon_root, &note_path, &content);
        if !refs.is_empty() {
            note_count += 1;
            unique_images.extend(refs);
        }
    }

    let mut total_bytes = 0u64;
    for img in &unique_images {
        if let Ok(meta) = fs::metadata(img) {
            total_bytes += meta.len();
        }
    }

    Ok(LocalImageSummary {
        image_count: unique_images.len(),
        note_count,
        total_bytes,
        large_files,
    })
}

fn rewrite_note_image_links(
    vault_dir: &Path,
    canon_root: &Path,
    note_path: &Path,
    content: &str,
    uploaded_urls: &HashMap<PathBuf, String>,
) -> Option<String> {
    let lines: Vec<&str> = content.split('\n').collect();
    let fm_end = frontmatter_end_index(&lines);
    let re = image_link_regex();
    let mut fence: Option<(char, usize)> = None;
    let mut out_lines: Vec<String> = Vec::with_capacity(lines.len());
    let mut changed = false;

    for (idx, raw_line) in lines.iter().enumerate() {
        if idx < fm_end {
            out_lines.push((*raw_line).to_string());
            continue;
        }
        let line_no_cr = raw_line.strip_suffix('\r').unwrap_or(raw_line);
        let has_cr = raw_line.ends_with('\r');
        let trimmed = line_no_cr.trim();

        if let Some((ch, len)) = fence {
            if closes_fence(trimmed, ch, len) {
                fence = None;
            }
            out_lines.push((*raw_line).to_string());
            continue;
        }
        if let Some(opened) = parse_fence(trimmed) {
            fence = Some(opened);
            out_lines.push((*raw_line).to_string());
            continue;
        }

        let mut rebuilt = String::with_capacity(line_no_cr.len());
        let mut last = 0usize;
        let mut line_changed = false;

        for cap in re.captures_iter(line_no_cr) {
            let full = cap.get(0).unwrap();
            let raw_target = cap.get(2).or_else(|| cap.get(3)).map(|m| m.as_str()).unwrap_or("");
            if let Some(canon) = resolve_local_image(vault_dir, canon_root, note_path, raw_target) {
                if let Some(remote_url) = uploaded_urls.get(&canon) {
                    rebuilt.push_str(&line_no_cr[last..full.start()]);
                    let alt = cap.get(1).map(|m| m.as_str()).unwrap_or("");
                    if let Some(title) = cap.get(4) {
                        rebuilt.push_str(&format!("![{alt}]({remote_url} {})", title.as_str()));
                    } else {
                        rebuilt.push_str(&format!("![{alt}]({remote_url})"));
                    }
                    last = full.end();
                    line_changed = true;
                }
            }
        }

        if line_changed {
            rebuilt.push_str(&line_no_cr[last..]);
            if has_cr {
                rebuilt.push('\r');
            }
            out_lines.push(rebuilt);
            changed = true;
        } else {
            out_lines.push((*raw_line).to_string());
        }
    }

    changed.then(|| out_lines.join("\n"))
}

/// Uploads local images referenced in Markdown notes to R2, rewrites the note links to R2 URLs,
/// and optionally removes local image files that are no longer referenced anywhere in the vault.
pub async fn migrate_local_images_to_r2(
    vault_dir: &Path,
    storage_cfg: &StorageConfig,
    r2: &R2StorageProvider,
    remove_local: bool,
) -> Result<R2MigrationResult, String> {
    if r2.public_base_url.is_none() {
        return Err(
            "Set a Public URL for Cloudflare R2 before moving local images to R2.".to_string(),
        );
    }
    let canon_root = fs::canonicalize(vault_dir)
        .map_err(|e| format!("Failed to resolve vault directory: {e}"))?;

    let mut md_files = Vec::new();
    let mut _large_files = Vec::new();
    collect_vault_files(vault_dir, vault_dir, &mut md_files, &mut _large_files)?;
    md_files.sort();

    let mut note_contents: Vec<(PathBuf, String)> = Vec::new();
    let mut unique_images: Vec<PathBuf> = Vec::new();
    let mut seen_images: HashSet<PathBuf> = HashSet::new();

    for note_path in md_files {
        let Ok(content) = fs::read_to_string(&note_path) else {
            continue;
        };
        let refs = note_local_image_refs(vault_dir, &canon_root, &note_path, &content);
        if !refs.is_empty() {
            for r in refs {
                if seen_images.insert(r.clone()) {
                    unique_images.push(r);
                }
            }
            note_contents.push((note_path, content));
        }
    }

    let mut uploaded_urls: HashMap<PathBuf, String> = HashMap::new();
    let mut bytes_offloaded = 0u64;
    let mut skipped = 0usize;
    let mut errors = Vec::new();

    for img_path in &unique_images {
        let rel_display = img_path
            .strip_prefix(&canon_root)
            .map(|p| p.to_string_lossy().replace('\\', "/"))
            .unwrap_or_else(|_| img_path.to_string_lossy().to_string());

        let Some(orig_mime) = mime_for_image_ext(img_path) else {
            skipped += 1;
            continue;
        };
        let orig_bytes = match fs::read(img_path) {
            Ok(b) => b,
            Err(e) => {
                errors.push(format!("{rel_display}: {e}"));
                continue;
            }
        };
        let orig_len = orig_bytes.len() as u64;

        let (upload_mime, upload_bytes) =
            if storage_cfg.auto_convert_webp && orig_mime == "image/png" {
                match crate::core::webp::from_png(
                    &orig_bytes,
                    storage_cfg.webp_mode == "lossless",
                    storage_cfg.webp_quality,
                ) {
                    Ok(webp) if webp.len() < orig_bytes.len() => ("image/webp", webp),
                    _ => (orig_mime, orig_bytes),
                }
            } else {
                (orig_mime, orig_bytes)
            };

        let stem = img_path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("image");

        match r2.upload_asset(stem, upload_mime, upload_bytes).await {
            Ok(asset) => {
                uploaded_urls.insert(img_path.clone(), asset.url);
                bytes_offloaded += orig_len;
            }
            Err(e) => {
                errors.push(format!("{rel_display}: {e}"));
            }
        }
    }

    let mut updated_notes = Vec::new();
    for (note_path, content) in note_contents {
        if let Some(next_content) =
            rewrite_note_image_links(vault_dir, &canon_root, &note_path, &content, &uploaded_urls)
        {
            if let Err(e) = fs::write(&note_path, &next_content) {
                let rel = note_path
                    .strip_prefix(vault_dir)
                    .map(|p| p.to_string_lossy().to_string())
                    .unwrap_or_else(|_| note_path.to_string_lossy().to_string());
                errors.push(format!("{rel}: {e}"));
                continue;
            }
            updated_notes.push((note_path, next_content));
        }
    }

    let mut local_removed = 0usize;
    if remove_local && !uploaded_urls.is_empty() {
        let mut remaining_md = Vec::new();
        let mut _ignored = Vec::new();
        let _ = collect_vault_files(vault_dir, vault_dir, &mut remaining_md, &mut _ignored);
        let mut still_referenced: HashSet<PathBuf> = HashSet::new();
        for note_path in remaining_md {
            if let Ok(content) = fs::read_to_string(&note_path) {
                still_referenced.extend(note_local_image_refs(
                    vault_dir,
                    &canon_root,
                    &note_path,
                    &content,
                ));
            }
        }
        for img_path in uploaded_urls.keys() {
            if !still_referenced.contains(img_path) && fs::remove_file(img_path).is_ok() {
                local_removed += 1;
                if let Some(parent) = img_path.parent() {
                    if parent != canon_root {
                        let _ = fs::remove_dir(parent);
                    }
                }
            }
        }
    }

    Ok(R2MigrationResult {
        uploaded: uploaded_urls.len(),
        notes_updated: updated_notes.len(),
        local_removed,
        bytes_offloaded,
        skipped,
        errors,
        updated_notes,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::TcpListener;
    use std::sync::{Arc, Mutex};

    fn start_mock_r2(fail: bool) -> (String, Arc<Mutex<Vec<String>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let endpoint = format!("http://{}", listener.local_addr().unwrap());
        let uploaded_paths = Arc::new(Mutex::new(Vec::new()));
        let shared = Arc::clone(&uploaded_paths);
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
                let path = req_line.split_whitespace().nth(1).unwrap_or("").to_string();
                let status = if fail { 500 } else { 200 };
                if !fail {
                    shared.lock().unwrap().push(path);
                }
                let _ = write!(
                    &stream,
                    "HTTP/1.1 {status} OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                );
            }
        });
        (endpoint, uploaded_paths)
    }

    #[test]
    fn scans_and_migrates_local_images_dedup_and_skips_fenced_blocks() {
        let dir = std::env::temp_dir().join(format!("nib-r2-mig-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(dir.join("images")).unwrap();
        fs::create_dir_all(dir.join("sub")).unwrap();
        fs::write(dir.join("images/pic.jpg"), b"fakejpegdata").unwrap();
        fs::write(dir.join("images/in-code.jpg"), b"keepme").unwrap();

        fs::write(
            dir.join("a.md"),
            "# Note A\n\n![pic](./images/pic.jpg \"cap\")\n\n```md\n![raw](./images/in-code.jpg)\n```\n",
        )
        .unwrap();
        fs::write(dir.join("sub/b.md"), "![same](../images/pic.jpg)\n").unwrap();

        let summary = scan_vault_local_images(&dir).unwrap();
        assert_eq!(summary.image_count, 1);
        assert_eq!(summary.note_count, 2);
        assert_eq!(summary.total_bytes, 12);

        let (endpoint, uploaded) = start_mock_r2(false);
        let r2 = R2StorageProvider {
            endpoint,
            bucket: "vault".into(),
            public_base_url: Some("https://cdn.example.com".into()),
            access_key_id: "AKIA".into(),
            secret_access_key: "SECRET".into(),
        };
        let cfg = StorageConfig {
            auto_convert_webp: false,
            ..StorageConfig::default()
        };

        let rt = tokio::runtime::Runtime::new().unwrap();
        let res = rt
            .block_on(migrate_local_images_to_r2(&dir, &cfg, &r2, true))
            .unwrap();

        assert_eq!(res.uploaded, 1);
        assert_eq!(res.notes_updated, 2);
        assert_eq!(res.local_removed, 1);
        assert_eq!(uploaded.lock().unwrap().len(), 1);
        assert!(!dir.join("images/pic.jpg").exists());
        assert!(dir.join("images/in-code.jpg").exists());

        let a_after = fs::read_to_string(dir.join("a.md")).unwrap();
        assert!(a_after.contains("https://cdn.example.com/nib/"));
        assert!(a_after.contains("\"cap\")"));
        assert!(a_after.contains("![raw](./images/in-code.jpg)"));

        let b_after = fs::read_to_string(dir.join("sub/b.md")).unwrap();
        assert!(b_after.contains("https://cdn.example.com/nib/"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn failed_r2_upload_keeps_local_image_and_note_intact() {
        let dir = std::env::temp_dir().join(format!("nib-r2-fail-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(dir.join("images")).unwrap();
        fs::write(dir.join("images/pic.jpg"), b"fakejpeg").unwrap();
        fs::write(dir.join("a.md"), "![pic](./images/pic.jpg)\n").unwrap();

        let (endpoint, _) = start_mock_r2(true);
        let r2 = R2StorageProvider {
            endpoint,
            bucket: "vault".into(),
            public_base_url: Some("https://cdn.example.com".into()),
            access_key_id: "AKIA".into(),
            secret_access_key: "SECRET".into(),
        };
        let cfg = StorageConfig {
            auto_convert_webp: false,
            ..StorageConfig::default()
        };

        let rt = tokio::runtime::Runtime::new().unwrap();
        let res = rt
            .block_on(migrate_local_images_to_r2(&dir, &cfg, &r2, true))
            .unwrap();

        assert_eq!(res.uploaded, 0);
        assert_eq!(res.notes_updated, 0);
        assert_eq!(res.local_removed, 0);
        assert_eq!(res.errors.len(), 1);
        assert!(dir.join("images/pic.jpg").exists());
        assert_eq!(
            fs::read_to_string(dir.join("a.md")).unwrap(),
            "![pic](./images/pic.jpg)\n"
        );

        let _ = fs::remove_dir_all(&dir);
    }
}
