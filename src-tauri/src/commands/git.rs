use crate::core::repo::{Commit, CommitRange, FileChange, FileVersions, RepoStatus};
use crate::state::AppState;
use tauri::State;

#[cfg(desktop)]
use crate::{core::config::load_storage_credentials, core::repo::local};

/// The Git repository of a window: its folder when that is one, else the vault rooted there.
#[cfg(desktop)]
fn repo_dir(target_dir: Option<&str>) -> Result<std::path::PathBuf, String> {
    use crate::core::config::expand_tilde;
    if let Some(dir) = target_dir.map(expand_tilde).filter(|d| d.join(".git").exists()) {
        return Ok(dir);
    }
    target_dir
        .and_then(crate::core::vault_ops::vault_for_root)
        .and_then(|v| v.dir())
        .filter(|d| d.join(".git").exists())
        .ok_or_else(|| "This folder is not a Git repository.".to_string())
}

/// Git works on the disk, so it gets a thread of its own.
#[cfg(desktop)]
async fn with_git<T: Send + 'static>(
    state: &AppState,
    target_dir: Option<String>,
    work: impl FnOnce(&std::path::Path) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let _ = state;
    let dir = repo_dir(target_dir.as_deref())?;
    tokio::task::spawn_blocking(move || work(&dir))
        .await
        .map_err(|e| format!("Git task failed: {e}"))?
}

#[cfg(mobile)]
pub(crate) fn github_repo(
    _state: &AppState,
    target_dir: Option<&str>,
) -> Result<crate::core::repo::github::GithubRepo, String> {
    let st = crate::core::vault_ops::load_state();
    let vault = target_dir
        .and_then(|d| st.vault_for_dir(&crate::core::config::expand_tilde(d)).cloned())
        .or_else(|| st.current().cloned())
        .filter(|v| v.mode == "github")
        .ok_or_else(|| "GitHub sync is not enabled for this vault.".to_string())?;
    let dir = vault.dir().ok_or_else(|| "Vault folder is not configured.".to_string())?;
    let raw = vault.github_repo.as_deref().ok_or_else(|| "GitHub repository URL is not configured.".to_string())?;
    let (owner, repo) = crate::core::git_sync::parse_github_repo(raw)?;
    let api = format!("https://api.github.com/repos/{owner}/{repo}");
    let token = crate::core::vault_ops::vault_credentials(&vault.id).github_token;
    crate::core::repo::github::GithubRepo::new(
        api,
        token.as_deref(),
        vault.github_branch,
        dir,
        vault.synced_blobs,
    )
}

#[tauri::command]
pub async fn git_status(
    state: State<'_, AppState>,
    target_dir: Option<String>,
) -> Result<RepoStatus, String> {
    #[cfg(desktop)]
    return with_git(&state, target_dir, local::status).await;
    #[cfg(mobile)]
    {
        let _ = target_dir;
        let repo = github_repo(&state, target_dir.as_deref())?;
        tokio::task::spawn_blocking(move || repo.status())
            .await
            .map_err(|e| format!("Git task failed: {e}"))?
    }
}

/// A page of commits, newest first; with `path` only those that changed the file.
#[tauri::command]
pub async fn git_history(
    state: State<'_, AppState>,
    target_dir: Option<String>,
    path: Option<String>,
    skip: usize,
) -> Result<Vec<Commit>, String> {
    #[cfg(desktop)]
    return with_git(&state, target_dir, move |dir| local::history(dir, path.as_deref(), skip)).await;
    #[cfg(mobile)]
    {
        let _ = target_dir;
        github_repo(&state, target_dir.as_deref())?.history(path.as_deref(), skip).await
    }
}

#[tauri::command]
pub async fn git_commit_files(
    state: State<'_, AppState>,
    target_dir: Option<String>,
    range: CommitRange,
) -> Result<Vec<FileChange>, String> {
    #[cfg(desktop)]
    return with_git(&state, target_dir, move |dir| local::commit_files(dir, &range)).await;
    #[cfg(mobile)]
    {
        let _ = target_dir;
        github_repo(&state, target_dir.as_deref())?.commit_files(&range).await
    }
}

/// A file before and after a commit, or without `range` the last commit and now.
#[tauri::command]
pub async fn git_compare(
    state: State<'_, AppState>,
    target_dir: Option<String>,
    path: String,
    range: Option<CommitRange>,
) -> Result<FileVersions, String> {
    #[cfg(desktop)]
    return with_git(&state, target_dir, move |dir| local::compare(dir, &path, range.as_ref())).await;
    #[cfg(mobile)]
    {
        let _ = target_dir;
        github_repo(&state, target_dir.as_deref())?.compare(&path, range.as_ref()).await
    }
}

#[tauri::command]
pub async fn git_discard(
    state: State<'_, AppState>,
    target_dir: Option<String>,
    path: String,
) -> Result<(), String> {
    #[cfg(desktop)]
    return with_git(&state, target_dir, move |dir| local::discard(dir, &path)).await;
    #[cfg(mobile)]
    {
        let _ = target_dir;
        github_repo(&state, target_dir.as_deref())?.discard(&path).await
    }
}

/// `refresh` asks GitHub first; phones always do.
#[tauri::command]
pub async fn git_branches(
    state: State<'_, AppState>,
    target_dir: Option<String>,
    refresh: bool,
) -> Result<Vec<String>, String> {
    #[cfg(desktop)]
    return with_git(&state, target_dir, move |dir| {
        local::branches(dir, load_storage_credentials().github_token.as_deref(), refresh)
    })
    .await;
    #[cfg(mobile)]
    {
        let _ = refresh;
        github_repo(&state, target_dir.as_deref())?.branches().await
    }
}
