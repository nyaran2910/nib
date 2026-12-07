//! Archived folders. A folder carries `archived = true` in its own `.nib/config.toml`, so the mark
//! moves with the folder, whoever renames it, and every device that syncs the vault sees it.

use crate::core::config::folder_config_file;
use std::fs;
use std::path::Path;
use toml_edit::{DocumentMut, Item, value};

const KEY: &str = "archived";

pub fn is_folder_archived(dir: &Path) -> bool {
    let Ok(raw) = fs::read_to_string(folder_config_file(dir)) else {
        return false;
    };
    raw.parse::<DocumentMut>()
        .ok()
        .and_then(|doc| doc.get(KEY).and_then(Item::as_bool))
        .unwrap_or(false)
}

/// Marks or unmarks a folder, keeping whatever else (and any comments) its config holds. An
/// unmarked folder whose config held nothing else is left without `.nib/` at all.
pub fn set_folder_archived(dir: &Path, archived: bool) -> Result<(), String> {
    if !dir.is_dir() {
        return Err(format!("Not a folder: {}", dir.display()));
    }
    let file = folder_config_file(dir);
    let raw = match fs::read_to_string(&file) {
        Ok(raw) => raw,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(e) => return Err(format!("Failed to read {}: {e}", file.display())),
    };
    let mut doc = raw
        .parse::<DocumentMut>()
        .map_err(|e| format!("Failed to parse {}: {e}", file.display()))?;
    if archived {
        doc.insert(KEY, value(true));
    } else {
        doc.remove(KEY);
    }

    let text = doc.to_string();
    if text.trim().is_empty() {
        if file.exists() {
            fs::remove_file(&file).map_err(|e| format!("Failed to update folder: {e}"))?;
        }
        // Only an emptied `.nib/` goes; one with plugins or caches stays
        if let Some(nib) = file.parent() {
            let _ = fs::remove_dir(nib);
        }
        return Ok(());
    }
    if let Some(nib) = file.parent() {
        fs::create_dir_all(nib).map_err(|e| format!("Failed to update folder: {e}"))?;
    }
    fs::write(&file, text).map_err(|e| format!("Failed to update folder: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("nib-archive-{name}-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_folder_is_marked_in_its_own_config() {
        let dir = temp_dir("mark");
        assert!(!is_folder_archived(&dir));
        set_folder_archived(&dir, true).unwrap();
        assert!(is_folder_archived(&dir));
        assert_eq!(fs::read_to_string(dir.join(".nib/config.toml")).unwrap(), "archived = true\n");

        set_folder_archived(&dir, false).unwrap();
        assert!(!is_folder_archived(&dir));
        assert!(!dir.join(".nib").exists());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_rest_of_the_config_is_kept() {
        let dir = temp_dir("keep");
        fs::create_dir_all(dir.join(".nib/plugins")).unwrap();
        let own = "# Wider notes here\n[editor]\neditor_width = \"full\"\n";
        fs::write(dir.join(".nib/config.toml"), own).unwrap();

        set_folder_archived(&dir, true).unwrap();
        assert!(is_folder_archived(&dir));
        let text = fs::read_to_string(dir.join(".nib/config.toml")).unwrap();
        assert!(text.contains("# Wider notes here") && text.contains("archived = true"));

        set_folder_archived(&dir, false).unwrap();
        assert_eq!(fs::read_to_string(dir.join(".nib/config.toml")).unwrap().trim(), own.trim());
        assert!(dir.join(".nib/plugins").exists());
        fs::remove_dir_all(&dir).unwrap();
    }
}
