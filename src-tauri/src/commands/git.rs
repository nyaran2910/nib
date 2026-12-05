use super::sync::vault_state;
use crate::core::repo::{Commit, CommitRange, FileChange, FileVersions, RepoStatus};
use crate::state::AppState;
use tauri::State;

#[cfg(desktop)]
use crate::{commands::sync::repo_dir, core::config::load_storage_credentials, core::repo::local};

/// Git works on the disk, so it gets a thread of its own.
#[cfg(desktop)]
async fn with_git<T: Send + 'static>(
    state: &AppState,
    target_dir: Option<String>,
    work: impl FnOnce(&std::path::Path) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let dir = repo_dir(&vault_state(state), target_dir.as_deref())?;
    tokio::task::spawn_blocking(move || work(&dir))
        .await
        .map_err(|e| format!("Git task failed: {e}"))?
}

#[cfg(mobile)]
pub(crate) fn github_repo(
    state: &AppState,
) -> Result<crate::core::repo::github::GithubRepo, String> {
    let vault = vault_state(state);
    let (dir, api) = super::sync::github_vault(&vault)?;
    let token = crate::core::config::load_storage_credentials().github_token;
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
        let repo = github_repo(&state)?;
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
        github_repo(&state)?.history(path.as_deref(), skip).await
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
        github_repo(&state)?.commit_files(&range).await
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
        github_repo(&state)?.compare(&path, range.as_ref()).await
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
        github_repo(&state)?.discard(&path).await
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
        let _ = (target_dir, refresh);
        github_repo(&state)?.branches().await
    }
}
