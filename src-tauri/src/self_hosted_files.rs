use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::{sqlite::SqliteConnectOptions, Connection, Row, SqliteConnection};
use std::{
    fs::{self, OpenOptions},
    io::{Read, Write},
    path::{Component, Path, PathBuf},
};
use tauri::{AppHandle, Manager};
use unicode_normalization::UnicodeNormalization;
use uuid::Uuid;

use crate::backup::is_sync_credential_path;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PortablePath {
    normalized: String,
    case_folded: String,
}

#[tauri::command]
pub fn self_hosted_portable_path(relative_path: String) -> Result<PortablePath, String> {
    let normalized = validate_relative_path(&relative_path)?;
    Ok(PortablePath {
        case_folded: normalized.to_lowercase(),
        normalized,
    })
}

#[tauri::command]
pub fn self_hosted_move_source_path(relative_path: String) -> Result<String, String> {
    normalize_relative_path(&relative_path, cfg!(target_os = "windows"))
}

#[tauri::command]
pub fn self_hosted_import_object_id(
    workspace_id: String,
    relative_path: String,
) -> Result<String, String> {
    let namespace = Uuid::parse_str(&workspace_id).map_err(|_| "Workspace ID is invalid".to_string())?;
    let normalized = validate_relative_path(&relative_path)?;
    Ok(Uuid::new_v5(&namespace, normalized.as_bytes()).to_string())
}

#[tauri::command]
pub fn self_hosted_structured_object_id(
    workspace_id: String,
    domain: String,
    local_key: String,
) -> Result<String, String> {
    let namespace = Uuid::parse_str(&workspace_id).map_err(|_| "Workspace ID is invalid".to_string())?;
    if !matches!(domain.as_str(), "tag" | "mark" | "conversation" | "message" | "memory" | "canvas" | "setting")
        || local_key.is_empty()
    {
        return Err("Structured object identity is invalid".to_string());
    }
    let identity = format!("{domain}/{local_key}").nfc().collect::<String>();
    // Preserve UUIDs produced by the original importer for portable keys.
    // Logical keys such as quick-record:<uuid> never become filesystem paths.
    let normalized = validate_relative_path(&identity).unwrap_or(identity);
    Ok(Uuid::new_v5(&namespace, normalized.as_bytes()).to_string())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TargetSnapshot {
    hash: Option<String>,
    #[serde(default)]
    accept_identical: bool,
}

#[tauri::command]
pub async fn self_hosted_atomic_write(
    app_handle: AppHandle,
    workspace_id: String,
    object_id: Option<String>,
    workspace_root: String,
    relative_path: String,
    contents: String,
    expected_hash: String,
    target_snapshot: Option<TargetSnapshot>,
) -> Result<(), String> {
    let normalized = validate_relative_path(&relative_path)?;
    let bytes = URL_SAFE_NO_PAD
        .decode(contents)
        .map_err(|_| "File contents are not valid Base64URL".to_string())?;
    let actual_hash = URL_SAFE_NO_PAD.encode(Sha256::digest(&bytes));
    if actual_hash != expected_hash {
        return Err("File content hash does not match".to_string());
    }
    persist_snapshot(app_handle, workspace_id, object_id, workspace_root, normalized,
        expected_hash, target_snapshot, SnapshotBytes::Memory(bytes)).await
}

enum SnapshotBytes {
    Memory(Vec<u8>),
    Download(fs::File),
}

#[tauri::command]
pub async fn install_sync_download(
    window: tauri::WebviewWindow, webview: tauri::Webview, rid: tauri::ResourceId,
    workspace_root: String, relative_path: String, hash: String,
) -> Result<(), String> {
    validate_synced_move_path(&relative_path)?;
    local_workspace_root(&window, &workspace_root)?;
    if relative_path.to_ascii_lowercase().ends_with(".md") || hash.len() != 64 {
        return Err("Invalid attachment download".into());
    }
    let expected = URL_SAFE_NO_PAD.encode(hex::decode(hash).map_err(|_| "Invalid download digest")?);
    let file = crate::sync_upload::take_download(&webview, rid).await?;
    persist_snapshot(window.app_handle().clone(), "local-file-sync".into(), None, workspace_root,
        relative_path, expected, Some(TargetSnapshot { hash: None, accept_identical: false }),
        SnapshotBytes::Download(file)).await
}

#[allow(clippy::too_many_arguments)]
async fn persist_snapshot(
    app_handle: AppHandle, workspace_id: String, object_id: Option<String>,
    workspace_root: String, normalized: String, expected_hash: String,
    target_snapshot: Option<TargetSnapshot>, bytes: SnapshotBytes,
) -> Result<(), String> {
    let root = safe_workspace_root(&workspace_root)?;
    let target = safe_target(&root, &normalized)?;
    if let Some(snapshot) = target_snapshot.as_ref().filter(|snapshot| snapshot.accept_identical) {
        reject_symlink_path(&root, &target)?;
        if !guarded_editor_write_needed(&target, snapshot.hash.as_deref(), &expected_hash)? {
            return Ok(());
        }
    }
    let database_path = app_handle
        .path()
        .app_data_dir()
        .map_err(|error| format!("Failed to resolve app data directory: {error}"))?
        .join("note.db");
    let temp = target.with_file_name(format!(
        ".{}.notegen-sync-{}.tmp",
        target.file_name().and_then(|value| value.to_str()).unwrap_or("file"),
        Uuid::new_v4()
    ));
    let mut connection = open_database(&database_path).await?;
    let operation = if target_snapshot.is_some() { "guarded-write" } else { "write" };
    let journal_id = insert_journal(
        &mut connection,
        &workspace_id,
        operation,
        object_id.as_deref(),
        None,
        Some(&target),
        Some(&temp),
        Some(&expected_hash),
    )
    .await?;

    let result = (|| -> Result<bool, String> {
        let parent = target.parent().ok_or_else(|| "File target has no parent".to_string())?;
        fs::create_dir_all(parent).map_err(|error| format!("Failed to create file directory: {error}"))?;
        reject_symlink_path(&root, parent)?;
        let mut file = OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&temp)
            .map_err(|error| format!("Failed to create temporary file: {error}"))?;
        match bytes {
            SnapshotBytes::Memory(data) => file.write_all(&data).map_err(|e| e.to_string())?,
            SnapshotBytes::Download(mut source) => {
                let size = source.metadata().map_err(|e| e.to_string())?.len();
                let stage = (|| -> Result<(), String> {
                    ensure_copy_space(parent, size)?;
                    std::io::copy(&mut source, &mut file).map_err(|e| e.to_string())?;
                    if file_hash(&temp)? != expected_hash { return Err("Invalid download digest".into()); }
                    Ok(())
                })();
                if let Err(error) = stage {
                    drop(file);
                    let _ = fs::remove_file(&temp);
                    return Err(error);
                }
            }
        }
        file.sync_all().map_err(|error| format!("Failed to persist temporary file: {error}"))?;
        drop(file);
        if let Some(snapshot) = &target_snapshot {
            if !target_matches_snapshot(&target, snapshot.hash.as_deref())? {
                fs::remove_file(&temp)
                    .map_err(|error| format!("Failed to remove interrupted sync temporary file: {error}"))?;
                return Ok(false);
            }
        }
        if target_snapshot.as_ref().is_some_and(|snapshot| snapshot.hash.is_none()) {
            match rename_without_overwriting(&temp, &target) {
                Ok(()) => (),
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                    fs::remove_file(&temp)
                        .map_err(|error| format!("Failed to remove interrupted sync temporary file: {error}"))?;
                    return Ok(false);
                }
                Err(error) => return Err(format!("Failed to atomically install file: {error}")),
            }
        } else {
            atomic_replace(&temp, &target)?;
        }
        if let Some(parent) = target.parent() {
            if let Ok(directory) = fs::File::open(parent) {
                let _ = directory.sync_all();
            }
        }
        Ok(true)
    })();

    match result {
        Ok(true) => update_journal(&mut connection, journal_id, "committed", None).await,
        Ok(false) => {
            update_journal(&mut connection, journal_id, "rolled-back", None).await?;
            Err("remote_asset_local_activity".to_string())
        }
        Err(error) => {
            let _ = update_journal(&mut connection, journal_id, "failed", Some("file_write_failed")).await;
            Err(error)
        }
    }
}

fn guarded_editor_write_needed(path: &Path, baseline: Option<&str>, desired: &str) -> Result<bool, String> {
    let current = match fs::symlink_metadata(path) {
        Ok(metadata) if metadata.is_file() => Some(file_hash(path)?),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(error) => return Err(format!("Failed to inspect sync target: {error}")),
        Ok(_) => return Err("remote_asset_local_activity".to_string()),
    };
    let current = current.as_deref();
    if current == Some(desired) { return Ok(false); }
    if current != baseline { return Err("remote_asset_local_activity".to_string()); }
    Ok(true)
}

#[tauri::command]
pub async fn self_hosted_delete_file(
    app_handle: AppHandle,
    workspace_id: String,
    object_id: Option<String>,
    workspace_root: String,
    relative_path: String,
    expected_hash: Option<String>,
) -> Result<bool, String> {
    let normalized = validate_relative_path(&relative_path)?;
    let root = safe_workspace_root(&workspace_root)?;
    let target = safe_target(&root, &normalized)?;
    reject_symlink_path(&root, &target)?;
    if !target.exists() {
        return Ok(false);
    }
    if !target.is_file() {
        return Err("Only regular files can be removed by synchronization".to_string());
    }
    if let Some(expected) = expected_hash.as_deref() {
        let bytes = fs::read(&target).map_err(|error| format!("Failed to read file before removal: {error}"))?;
        let actual = URL_SAFE_NO_PAD.encode(Sha256::digest(bytes));
        if actual != expected {
            return Err("File changed locally before remote removal".to_string());
        }
    }
    let database_path = app_handle
        .path()
        .app_data_dir()
        .map_err(|error| format!("Failed to resolve app data directory: {error}"))?
        .join("note.db");
    let mut connection = open_database(&database_path).await?;
    let journal_id = insert_journal(
        &mut connection,
        &workspace_id,
        "delete",
        object_id.as_deref(),
        Some(&target),
        None,
        None,
        expected_hash.as_deref(),
    )
    .await?;
    match remove_synchronized_file(&target) {
        Ok(()) => {
            update_journal(&mut connection, journal_id, "committed", None).await?;
            Ok(true)
        }
        Err(error) => {
            let _ = update_journal(&mut connection, journal_id, "failed", Some("file_delete_failed")).await;
            Err(error)
        }
    }
}

#[tauri::command]
pub async fn self_hosted_create_directory(
    app_handle: AppHandle,
    workspace_id: String,
    object_id: Option<String>,
    workspace_root: String,
    relative_path: String,
    previous_relative_path: Option<String>,
) -> Result<(), String> {
    let normalized = validate_relative_path(&relative_path)?;
    let root = safe_workspace_root(&workspace_root)?;
    let target = safe_target(&root, &normalized)?;
    reject_symlink_path(&root, &target)?;
    let database_path = app_handle.path().app_data_dir()
        .map_err(|error| format!("Failed to resolve app data directory: {error}"))?.join("note.db");
    let mut connection = open_database(&database_path).await?;
    let journal_id = insert_journal(
        &mut connection, &workspace_id, "mkdir", object_id.as_deref(),
        None, Some(&target), None, None,
    ).await?;
    let result = (|| -> Result<(), String> {
        if let Some(previous) = previous_relative_path {
            let source = safe_target(&root, &self_hosted_move_source_path(previous)?)?;
            reject_symlink_path(&root, &source)?;
            if source.is_dir() && case_only_move_state(&source, &target)? == Some(CaseOnlyMove::NeedsRename) {
                return rename_without_overwriting(&source, &target)
                    .map_err(|error| format!("Failed to rename synchronized directory: {error}"));
            }
        }
        fs::create_dir_all(&target).map_err(|error| format!("Failed to create synchronized directory: {error}"))
    })();
    match result {
        Ok(()) => update_journal(&mut connection, journal_id, "committed", None).await,
        Err(error) => {
            let _ = update_journal(&mut connection, journal_id, "failed", Some("directory_create_failed")).await;
            Err(error)
        }
    }
}

#[tauri::command]
pub async fn self_hosted_delete_directory(
    app_handle: AppHandle,
    workspace_id: String,
    object_id: Option<String>,
    workspace_root: String,
    relative_path: String,
    allow_non_empty: Option<bool>,
    preserve_relative_path: Option<String>,
) -> Result<bool, String> {
    let normalized = validate_relative_path(&relative_path)?;
    let root = safe_workspace_root(&workspace_root)?;
    let target = safe_target(&root, &normalized)?;
    reject_symlink_path(&root, &target)?;
    let preserve = preserve_relative_path.as_deref()
        .map(|path| safe_target(&root, &validate_relative_path(path)?))
        .transpose()?;
    if let Some(preserve) = &preserve { reject_symlink_path(&root, preserve)?; }
    if directory_is_preserved(&target, preserve.as_deref())? { return Ok(false); }
    if !target.exists() { return Ok(false); }
    if !target.is_dir() { return Err("Synchronized directory path is not a directory".to_string()); }
    let recursive = allow_non_empty == Some(true);
    let database_path = app_handle.path().app_data_dir()
        .map_err(|error| format!("Failed to resolve app data directory: {error}"))?.join("note.db");
    let mut connection = open_database(&database_path).await?;
    let journal_id = insert_journal(
        &mut connection, &workspace_id, if recursive { "rmdir" } else { "guarded-rmdir" }, object_id.as_deref(),
        Some(&target), None, None, None,
    ).await?;
    let result = reject_symlink_path(&root, &target).and_then(|()| {
        if recursive { remove_synchronized_directory(&target).map(|()| true) }
        else { remove_empty_synchronized_directory(&target, preserve.as_deref()) }
    });
    match result {
        Ok(removed) => {
            let state = if removed { "committed" } else { "rolled-back" };
            update_journal(&mut connection, journal_id, state, None).await?;
            Ok(removed)
        }
        Err(error) if !recursive => {
            // A later inbox pass can re-evaluate a guarded deletion. Retain
            // local contents and never leave a failed cleanup blocking recovery.
            update_journal(&mut connection, journal_id, "rolled-back", None).await?;
            Err(error)
        }
        Err(error) => {
            let _ = update_journal(&mut connection, journal_id, "failed", Some("directory_delete_failed")).await;
            Err(error)
        }
    }
}

fn directory_is_preserved(target: &Path, preserve: Option<&Path>) -> Result<bool, String> {
    match preserve {
        Some(preserve) => Ok(target == preserve || case_only_move_state(target, preserve)?.is_some()),
        None => Ok(false),
    }
}

fn remove_empty_synchronized_directory(target: &Path, preserve: Option<&Path>) -> Result<bool, String> {
    if directory_is_preserved(target, preserve)? { return Ok(false); }
    match fs::remove_dir(target) {
        Ok(()) => Ok(true),
        Err(error) => match error.kind() {
            std::io::ErrorKind::NotFound => Ok(false),
            std::io::ErrorKind::DirectoryNotEmpty => Err("Remote directory removal conflicts with local contents".to_string()),
            _ => Err(format!("Failed to remove empty synchronized directory: {error}")),
        },
    }
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn remove_synchronized_file(path: &Path) -> Result<(), String> {
    trash::delete(path)
        .map_err(|error| format!("Failed to move synchronized file to trash: {error}"))
}

#[cfg(any(target_os = "android", target_os = "ios"))]
fn remove_synchronized_file(path: &Path) -> Result<(), String> {
    fs::remove_file(path)
        .map_err(|error| format!("Failed to remove synchronized file: {error}"))
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn remove_synchronized_directory(path: &Path) -> Result<(), String> {
    trash::delete(path)
        .map_err(|error| format!("Failed to move synchronized directory to trash: {error}"))
}

#[cfg(any(target_os = "android", target_os = "ios"))]
fn remove_synchronized_directory(path: &Path) -> Result<(), String> {
    fs::remove_dir_all(path)
        .map_err(|error| format!("Failed to remove synchronized directory: {error}"))
}

#[tauri::command]
pub async fn self_hosted_move_path(
    app_handle: AppHandle,
    workspace_id: String,
    workspace_root: String,
    source_relative_path: String,
    target_relative_path: String,
    remote_object_id: Option<String>,
) -> Result<bool, String> {
    // Existing macOS/Linux files may predate portable-name enforcement. Allow
    // renaming those sources into a portable target, while retaining traversal
    // and symlink protection. Windows sources still reject alternate streams.
    let source_relative_path = self_hosted_move_source_path(source_relative_path)?;
    let target_relative_path = validate_relative_path(&target_relative_path)?;
    let root = safe_workspace_root(&workspace_root)?;
    let source = safe_target(&root, &source_relative_path)?;
    let target = safe_target(&root, &target_relative_path)?;
    reject_symlink_path(&root, &source)?;
    reject_symlink_path(&root, &target)?;
    let database_path = app_handle.path().app_data_dir()
        .map_err(|error| format!("Failed to resolve app data directory: {error}"))?.join("note.db");
    let mut connection = open_database(&database_path).await?;
    let operation = if let Some(object_id) = remote_object_id.as_deref() {
        // The inbox owns the mapping update. A committed journal row proves
        // this move already ran even if a user has since reused the old name.
        let previous = sqlx::query(
            "select id, state from self_hosted_file_journal
             where workspace_id = ? and object_id = ? and operation = 'received-move'
               and source_path = ? and target_path = ? and state in ('prepared', 'committed')
             order by id desc limit 1",
        )
        .bind(&workspace_id)
        .bind(object_id)
        .bind(path_string(&source))
        .bind(path_string(&target))
        .fetch_optional(&mut connection)
        .await
        .map_err(|error| format!("Failed to read move journal: {error}"))?;
        if let Some(previous) = previous {
            let state = previous.get::<String, _>("state");
            if state == "committed" { return Ok(true); }
            if path_move_completed(&source, &target)? && target.is_file() {
                update_journal(&mut connection, previous.get("id"), "committed", None).await?;
                return Ok(true);
            }
            update_journal(&mut connection, previous.get("id"), "rolled-back", None).await?;
        }
        if target.exists() && case_only_move_state(&source, &target)?.is_none() {
            return Err("remote_path_move_local_activity".to_string());
        }
        if source.exists() && !source.is_file() {
            return Err("remote_path_move_local_activity".to_string());
        }
        "received-move"
    } else {
        if !source.exists() { return Err("Move source does not exist".to_string()); }
        if target.exists() && case_only_move_state(&source, &target)?.is_none() {
            return Err("Move target already exists".to_string());
        }
        "move"
    };
    let journal_id = insert_journal(
        &mut connection, &workspace_id, operation, remote_object_id.as_deref(),
        Some(&source), Some(&target), None, None,
    ).await?;
    if remote_object_id.is_some() && !source.exists() {
        // The inbox will hydrate the missing source at the new path. Keep its
        // destination tied to this object until the mapping and snapshot land.
        update_journal(&mut connection, journal_id, "committed", None).await?;
        return Ok(false);
    }
    let result = (|| -> Result<(), String> {
        let parent = target.parent().ok_or_else(|| "Move target has no parent".to_string())?;
        fs::create_dir_all(parent).map_err(|error| format!("Failed to create move target directory: {error}"))?;
        reject_symlink_path(&root, parent)?;
        let case_move = case_only_move_state(&source, &target)?;
        if remote_object_id.is_some() {
            reject_symlink_path(&root, &source)?;
            if !source.is_file() || (case_move.is_none() && !target_matches_snapshot(&target, None)?) {
                return Err("remote_path_move_local_activity".to_string());
            }
            if case_move == Some(CaseOnlyMove::AlreadyRenamed) { return Ok(()); }
            return rename_without_overwriting(&source, &target).map_err(|error| {
                if error.kind() == std::io::ErrorKind::AlreadyExists {
                    "remote_path_move_local_activity".to_string()
                } else {
                    format!("Failed to atomically move synchronized file: {error}")
                }
            });
        }
        if case_move == Some(CaseOnlyMove::AlreadyRenamed) { return Ok(()); }
        if case_move == Some(CaseOnlyMove::NeedsRename) {
            return rename_without_overwriting(&source, &target)
                .map_err(|error| format!("Failed to atomically move path: {error}"));
        }
        fs::rename(&source, &target).map_err(|error| format!("Failed to atomically move path: {error}"))
    })();
    match result {
        Ok(()) => {
            for directory in [source.parent(), target.parent()].into_iter().flatten() {
                if let Ok(directory) = fs::File::open(directory) {
                    let _ = directory.sync_all();
                }
            }
            update_journal(&mut connection, journal_id, "committed", None).await?;
            Ok(true)
        }
        Err(error) if remote_object_id.is_some() => {
            update_journal(&mut connection, journal_id, "rolled-back", None).await?;
            Err(error)
        }
        Err(error) => {
            let _ = update_journal(&mut connection, journal_id, "failed", Some("path_move_failed")).await;
            Err(error)
        }
    }
}

#[derive(PartialEq, Eq)]
enum CaseOnlyMove {
    NeedsRename,
    AlreadyRenamed,
}

fn case_only_move_state(source: &Path, target: &Path) -> Result<Option<CaseOnlyMove>, String> {
    if source == target || !source.exists() || !target.exists() {
        return Ok(None);
    }
    let (Some(source_parent), Some(target_parent), Some(source_name), Some(target_name)) = (
        source.parent(), target.parent(), source.file_name(), target.file_name(),
    ) else { return Ok(None); };
    let source_name = source_name.to_string_lossy().nfc().collect::<String>();
    let target_name = target_name.to_string_lossy().nfc().collect::<String>();
    if source_name.to_lowercase() != target_name.to_lowercase() {
        return Ok(None);
    }
    if source_parent != target_parent {
        let canonical_parent = |parent: &Path| parent.canonicalize()
            .map_err(|error| format!("Failed to resolve move parent: {error}"));
        if canonical_parent(source_parent)? != canonical_parent(target_parent)? {
            return Ok(None);
        }
    }
    // Filesystem lookups can resolve both spellings to one entry. Inspect the
    // actual directory entries to distinguish that from two existing paths.
    let mut has_source = false;
    let mut has_target = false;
    let entries = fs::read_dir(target_parent).map_err(|error| format!("Failed to inspect move parent: {error}"))?;
    for entry in entries {
        let name = entry.map_err(|error| format!("Failed to inspect move entry: {error}"))?
            .file_name().to_string_lossy().nfc().collect::<String>();
        has_source |= name == source_name;
        has_target |= name == target_name;
    }
    Ok(match (has_source, has_target) {
        (true, false) => Some(CaseOnlyMove::NeedsRename),
        (false, true) => Some(CaseOnlyMove::AlreadyRenamed),
        (true, true) if source_name == target_name => Some(CaseOnlyMove::AlreadyRenamed),
        _ => None,
    })
}

fn path_move_completed(source: &Path, target: &Path) -> Result<bool, String> {
    Ok(target.exists() && (!source.exists()
        || case_only_move_state(source, target)? == Some(CaseOnlyMove::AlreadyRenamed)))
}

#[cfg(any(target_os = "macos", target_os = "ios", target_os = "linux", target_os = "android"))]
fn rename_without_overwriting(source: &Path, target: &Path) -> std::io::Result<()> {
    use rustix::fs::{renameat_with, RenameFlags, CWD};
    Ok(renameat_with(CWD, source, CWD, target, RenameFlags::NOREPLACE)?)
}

#[cfg(target_os = "windows")]
fn rename_without_overwriting(source: &Path, target: &Path) -> std::io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows::{
        core::PCWSTR,
        Win32::Storage::FileSystem::{MoveFileExW, MOVEFILE_WRITE_THROUGH},
    };
    let source = source.as_os_str().encode_wide().chain(Some(0)).collect::<Vec<_>>();
    let target = target.as_os_str().encode_wide().chain(Some(0)).collect::<Vec<_>>();
    unsafe {
        MoveFileExW(PCWSTR(source.as_ptr()), PCWSTR(target.as_ptr()), MOVEFILE_WRITE_THROUGH)
    }
    .map_err(|error| std::io::Error::from_raw_os_error(error.code().0 & 0xffff))
}

fn local_workspace_root(window: &tauri::WebviewWindow, workspace_root: &str) -> Result<PathBuf, String> {
    use tauri_plugin_store::StoreExt;

    if window.label() != "main" {
        return Err("Only the main window can move workspace files".into());
    }
    let app = window.app_handle();
    let settings = app.store("store.json").map_err(|error| error.to_string())?;
    let configured = settings.get("workspacePath")
        .and_then(|value| value.as_str().map(PathBuf::from))
        .filter(|path| !path.as_os_str().is_empty())
        .unwrap_or(app.path().app_data_dir().map_err(|error| error.to_string())?.join("article"));
    let root = safe_workspace_root(workspace_root)?;
    if configured.canonicalize().map_err(|error| error.to_string())? != root {
        return Err("The workspace changed during the move".into());
    }
    Ok(root)
}

fn local_entry_path(root: &Path, relative: &str) -> Result<PathBuf, String> {
    if relative.is_empty() || relative.contains('\\') || relative.split('/').any(|part| {
        part.is_empty() || part == "." || part == ".." || part.contains('\0')
            || (cfg!(windows) && part.contains(':'))
    }) || !Path::new(relative).components().all(|part| matches!(part, Component::Normal(_))) {
        return Err("Invalid workspace path".into());
    }
    let path = safe_target(root, relative)?;
    reject_symlink_path(root, &path)?;
    Ok(path)
}

/// Local moves share the no-replace primitive with journaled moves. Never fall
/// back to an overwriting rename if a filesystem cannot guarantee exclusivity.
#[tauri::command]
pub async fn move_local_workspace_entry(
    window: tauri::WebviewWindow,
    workspace_root: String,
    source_path: String,
    target_path: String,
) -> Result<(), String> {
    let root = local_workspace_root(&window, &workspace_root)?;
    let source = local_entry_path(&root, &source_path)?;
    let target = local_entry_path(&root, &target_path)?;
    if target.starts_with(&source) {
        return Err("Invalid move destination".into());
    }
    rename_without_overwriting(&source, &target).map_err(|error| match error.kind() {
        std::io::ErrorKind::AlreadyExists => "target_occupied".to_string(),
        _ => error.to_string(),
    })
}

// Only visit ancestors of the entry just removed. A nonempty directory,
// including one containing an empty child or a hidden file, stops the walk.
fn prune_vacated_parents(root: &Path, source: &Path, limit: Option<&str>) -> Option<String> {
    let boundary = local_entry_path(root, limit?).ok()?;
    if boundary == root || !source.starts_with(&boundary) { return None; }
    let mut removed = None;
    for directory in source.ancestors().skip(1) {
        if !directory.starts_with(&boundary) || reject_symlink_path(root, directory).is_err()
            || fs::remove_dir(directory).is_err() { break; }
        removed = directory.strip_prefix(root).ok().map(|path| path.to_string_lossy().replace('\\', "/"));
    }
    removed
}

fn validate_synced_move_path(path: &str) -> Result<(), String> {
    if validate_relative_path(path)? != path
        || path.split('/').any(|part| part.starts_with('.') || part.eq_ignore_ascii_case("skills"))
        || crate::backup::is_bm25_cache_file(Path::new(path))
    {
        return Err("Invalid synchronized attachment path".into());
    }
    Ok(())
}

fn same_move_entry(before: &fs::Metadata, after: &fs::Metadata) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if before.dev() != after.dev() || before.ino() != after.ino()
            || before.ctime() != after.ctime() || before.ctime_nsec() != after.ctime_nsec() {
            return false;
        }
    }
    !after.is_symlink() && before.file_type() == after.file_type() && before.len() == after.len()
        && before.modified().is_ok_and(|time| after.modified().ok() == Some(time))
}

// A rename does not need a second in-memory copy. For older Git receipts,
// verify the Git object ID and compute our plain SHA-256 in the same pass.
fn move_file_hash(path: &Path, before: &fs::Metadata, blob: Option<&str>) -> Result<String, String> {
    use ring::digest::{Context, SHA1_FOR_LEGACY_USE_ONLY, SHA256};
    const STALE: &str = "remote_path_move_local_activity";
    if !before.is_file() { return Err(STALE.into()); }
    if blob.is_some_and(|id| !matches!(id.len(), 40 | 64) || !id.bytes().all(|c| c.is_ascii_hexdigit())) {
        return Err("Invalid synchronized blob".into());
    }
    let mut file = fs::File::open(path).map_err(|e| e.to_string())?;
    if !same_move_entry(before, &file.metadata().map_err(|e| e.to_string())?) {
        return Err(STALE.into());
    }
    let mut digest = Context::new(&SHA256);
    let mut git = blob.map(|id| {
        let mut ctx = Context::new(if id.len() == 40 { &SHA1_FOR_LEGACY_USE_ONLY } else { &SHA256 });
        ctx.update(format!("blob {}\0", before.len()).as_bytes());
        ctx
    });
    let mut buffer = vec![0u8; 128 * 1024];
    let mut remaining = before.len();
    while remaining > 0 {
        let size = remaining.min(buffer.len() as u64) as usize;
        let chunk = &mut buffer[..size];
        file.read_exact(chunk).map_err(|e| e.to_string())?;
        digest.update(chunk);
        if let Some(ctx) = &mut git { ctx.update(chunk); }
        remaining -= size as u64;
    }
    if !same_move_entry(before, &file.metadata().map_err(|e| e.to_string())?)
        || !same_move_entry(before, &fs::symlink_metadata(path).map_err(|e| e.to_string())?) {
        return Err(STALE.into());
    }
    if let (Some(ctx), Some(id)) = (git, blob) {
        if !hex::encode(ctx.finish().as_ref()).eq_ignore_ascii_case(id) {
            return Err("git_move_blob_mismatch".into());
        }
    }
    Ok(hex::encode(digest.finish().as_ref()))
}

#[tauri::command]
pub async fn verified_git_move_hash(
    window: tauri::WebviewWindow,
    workspace_root: String,
    relative_path: String,
    expected_blob: Option<String>,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = local_workspace_root(&window, &workspace_root)?;
        validate_synced_move_path(&relative_path)?;
        let path = local_entry_path(&root, &relative_path)?;
        let meta = fs::symlink_metadata(&path).map_err(|e| e.to_string())?;
        move_file_hash(&path, &meta, expected_blob.as_deref())
    }).await.map_err(|e| e.to_string())?
}


pub(crate) fn ensure_copy_space(directory: &Path, bytes: u64) -> Result<(), String> {
    #[cfg(unix)]
    let available = {
        let stats = rustix::fs::statvfs(directory).map_err(|e| e.to_string())?;
        stats.f_bavail.saturating_mul(stats.f_frsize)
    };
    #[cfg(windows)]
    let available = {
        use std::os::windows::ffi::OsStrExt;
        use windows::{core::PCWSTR, Win32::Storage::FileSystem::GetDiskFreeSpaceExW};
        let path = directory.as_os_str().encode_wide().chain(Some(0)).collect::<Vec<_>>();
        let mut free = 0u64;
        unsafe { GetDiskFreeSpaceExW(PCWSTR(path.as_ptr()), Some(&mut free), None, None) }
            .map_err(|e| e.to_string())?;
        free
    };
    if available < bytes.saturating_add(256 * 1024 * 1024) {
        return Err("Insufficient space for attachment recovery".into());
    }
    Ok(())
}

// The final name becomes visible only after the copy is flushed and read back.
// Both backup and restore use create-only publication, even after a restart.
#[tauri::command]
pub async fn copy_sync_attachment(
    window: tauri::WebviewWindow,
    workspace_root: String,
    relative_path: String,
    recovery_scope: String,
    recovery_name: String,
    restore_to: Option<String>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        let root = local_workspace_root(&window, &workspace_root)?;
        validate_synced_move_path(&relative_path)?;
        let is_digest = |s: &str| s.len() == 64 && s.bytes().all(|c| c.is_ascii_hexdigit());
        let fields = recovery_name.strip_suffix(".md").unwrap_or("").split('-').collect::<Vec<_>>();
        if !is_digest(&recovery_scope) || fields.len() != 5 || fields[0].parse::<u64>().is_err()
            || fields[1] != "local" || !is_digest(fields[2]) || !is_digest(fields[3])
            || relative_path.to_ascii_lowercase().ends_with(".md") {
            return Err("Invalid attachment snapshot".into());
        }
        let size = fields[4].parse::<u64>().map_err(|_| "Invalid recovery size")?;
        let app_data = window.app_handle().path().app_data_dir().map_err(|e| e.to_string())?;
        let directory = app_data.join("sync-note-recovery/v1").join(&recovery_scope).join("attachments");
        let label = directory.join(format!("{}.txt", fields[2]));
        let backup = directory.join(&recovery_name);
        reject_symlink_path(&app_data, &backup)?;
        reject_symlink_path(&app_data, &label)?;
        if restore_to.is_none() {
            fs::create_dir_all(&directory).map_err(|e| e.to_string())?;
            reject_symlink_path(&app_data, &label)?;
            if !label.exists() {
                let mut output = OpenOptions::new().create_new(true).write(true).open(&label).map_err(|e| e.to_string())?;
                output.write_all(relative_path.as_bytes()).and_then(|_| output.sync_all()).map_err(|e| e.to_string())?;
            }
        }
        if fs::read_to_string(&label).map_err(|e| e.to_string())? != relative_path {
            return Err("Invalid attachment label".into());
        }
        let restoring = restore_to.is_some();
        let (source, target, base) = if let Some(path) = restore_to {
            validate_synced_move_path(&path)?;
            if Path::new(&path).parent() != Path::new(&relative_path).parent()
                || Path::new(&path).extension() != Path::new(&relative_path).extension() || path == relative_path {
                return Err("Invalid attachment destination".into());
            }
            (backup, local_entry_path(&root, &path)?, &root)
        } else {
            (local_entry_path(&root, &relative_path)?, backup, &app_data)
        };
        let before = fs::symlink_metadata(&source).map_err(|e| e.to_string())?;
        if !before.is_file() || before.len() != size { return Err("Attachment changed".into()); }
        if !restoring && target.exists() {
            let saved = fs::symlink_metadata(&target).map_err(|e| e.to_string())?;
            if saved.len() == size && move_file_hash(&target, &saved, None)? == fields[3] { return Ok(()); }
            return Err("Invalid recovery content".into());
        }
        let parent = target.parent().ok_or("Invalid attachment directory")?;
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        reject_symlink_path(base, &target)?;
        ensure_copy_space(parent, size)?;
        let temp = parent.join(format!(".notegen-recovery-{}.tmp", Uuid::new_v4()));
        let mut output = OpenOptions::new().create_new(true).write(true).open(&temp).map_err(|e| e.to_string())?;
        let result = (|| -> Result<(), String> {
            let input = fs::File::open(&source).map_err(|e| e.to_string())?;
            if !same_move_entry(&before, &input.metadata().map_err(|e| e.to_string())?) {
                return Err("Attachment changed".into());
            }
            let copied = std::io::copy(&mut input.take(size), &mut output).map_err(|e| e.to_string())?;
            output.sync_all().map_err(|e| e.to_string())?;
            drop(output);
            let saved = fs::symlink_metadata(&temp).map_err(|e| e.to_string())?;
            if copied != size || move_file_hash(&temp, &saved, None)? != fields[3]
                || !same_move_entry(&before, &fs::symlink_metadata(&source).map_err(|e| e.to_string())?)
                || local_workspace_root(&window, &workspace_root)? != root {
                return Err("Attachment changed during recovery".into());
            }
            reject_symlink_path(base, &target)?;
            rename_without_overwriting(&temp, &target).map_err(|e| e.to_string())?;
            #[cfg(unix)]
            fs::File::open(parent).and_then(|file| file.sync_all()).map_err(|e| e.to_string())?;
            Ok(())
        })();
        if result.is_err() { let _ = fs::remove_file(&temp); }
        result
    }).await.map_err(|e| e.to_string())?
}

// A tree ID proves the remote move, not the local contents. Require an exact
// set of regular files and their accepted bytes before one exclusive rename.
#[tauri::command]
pub async fn move_verified_note_folder(
    window: tauri::WebviewWindow,
    workspace_root: String,
    source_path: String,
    target_path: String,
    expected: std::collections::HashMap<String, String>,
    prune_root: Option<String>,
) -> Result<(Option<String>, std::collections::HashMap<String, String>), String> {
    tauri::async_runtime::spawn_blocking(move || {
        move_verified_note_folder_blocking(window, workspace_root, source_path, target_path, expected, prune_root)
    }).await.map_err(|e| e.to_string())?
}

fn move_verified_note_folder_blocking(
    window: tauri::WebviewWindow,
    workspace_root: String,
    source_path: String,
    target_path: String,
    expected: std::collections::HashMap<String, String>,
    prune_root: Option<String>,
) -> Result<(Option<String>, std::collections::HashMap<String, String>), String> {
    let root = local_workspace_root(&window, &workspace_root)?;
    if expected.is_empty() { return Err("Invalid synchronized folder".into()); }
    validate_synced_move_path(&source_path)?;
    validate_synced_move_path(&target_path)?;
    let source = local_entry_path(&root, &source_path)?;
    let target = local_entry_path(&root, &target_path)?;
    if source.starts_with(&target) || target.starts_with(&source) || !source.is_dir()
        || (target.exists() && case_only_move_state(&source, &target)? != Some(CaseOnlyMove::NeedsRename)) {
        return Err("folder_not_movable".into());
    }
    let mut remaining = expected;
    let mut pending = vec![source.clone()];
    let mut files = Vec::new();
    let mut observed = Vec::new();
    while let Some(directory) = pending.pop() {
        reject_symlink_path(&root, &directory)?;
        let metadata = fs::symlink_metadata(&directory)
            .map_err(|_| "folder_not_movable")?;
        observed.push((directory.clone(), metadata));
        let mut empty = true;
        for entry in fs::read_dir(&directory).map_err(|error| error.to_string())? {
            let entry = entry.map_err(|error| error.to_string())?;
            let path = entry.path();
            let meta = fs::symlink_metadata(&path).map_err(|error| error.to_string())?;
            empty = false;
            if meta.is_dir() {
                pending.push(path);
                continue;
            }
            if !meta.is_file() || is_sync_credential_path(&path) {
                return Err("folder_not_movable".into());
            }
            let key = path.strip_prefix(&source).ok().and_then(Path::to_str)
                .ok_or("folder_not_movable")?.replace(std::path::MAIN_SEPARATOR, "/");
            validate_synced_move_path(&key)?;
            let hash = remaining.remove(&key).ok_or("folder_not_movable")?;
            files.push((path, meta, key, hash));
        }
        if empty { return Err("folder_not_movable".into()); }
    }
    if !remaining.is_empty() { return Err("folder_not_movable".into()); }
    // Avoid reading an entire folder if a local-only entry already rules it out.
    let mut resolved = std::collections::HashMap::new();
    for (path, meta, key, hash) in files {
        reject_symlink_path(&root, &path)?;
        let blob = hash.strip_prefix("git:");
        let actual = move_file_hash(&path, &meta, blob).map_err(|_| "folder_not_movable")?;
        if blob.is_some() {
            resolved.insert(key, actual);
        } else if actual != hash {
            return Err("folder_not_movable".into());
        }
        observed.push((path, meta));
    }
    // Notice files added, replaced or edited during verification without a
    // second directory walk. The final rename must also refuse collisions.
    for (path, metadata) in observed {
        let current = fs::symlink_metadata(path).map_err(|_| "folder_not_movable")?;
        if !same_move_entry(&metadata, &current) {
            return Err("folder_not_movable".into());
        }
    }
    let parent = target.parent().ok_or("Invalid synchronized folder")?;
    fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    reject_symlink_path(&root, &target)?;
    reject_symlink_path(&root, &source)?;
    if local_workspace_root(&window, &workspace_root)? != root {
        return Err("folder_not_movable".into());
    }
    rename_without_overwriting(&source, &target).map_err(|error| error.to_string())?;
    Ok((prune_vacated_parents(&root, &source, prune_root.as_deref()), resolved))
}

/// Receive a remote change without enqueueing a local rename or deleting a
/// replacement file. Removal requires a verified recovery copy.
#[tauri::command]
pub async fn apply_remote_note_path_change(
    window: tauri::WebviewWindow,
    workspace_root: String,
    source_path: String,
    target_path: Option<String>,
    expected_hash: String,
    expected_blob: Option<String>,
    recovery_scope: String,
    recovery_name: String,
    prune_root: Option<String>,
) -> Result<(Option<String>, String), String> {
    tauri::async_runtime::spawn_blocking(move || {
        apply_remote_note_path_change_blocking(
            window, workspace_root, source_path, target_path, expected_hash, expected_blob,
            recovery_scope, recovery_name, prune_root,
        )
    }).await.map_err(|e| e.to_string())?
}

fn apply_remote_note_path_change_blocking(
    window: tauri::WebviewWindow,
    workspace_root: String,
    source_path: String,
    target_path: Option<String>,
    expected_hash: String,
    expected_blob: Option<String>,
    recovery_scope: String,
    recovery_name: String,
    prune_root: Option<String>,
) -> Result<(Option<String>, String), String> {
    let root = local_workspace_root(&window, &workspace_root)?;
    let attachment = !source_path.to_ascii_lowercase().ends_with(".md");
    if attachment {
        // Attachment moves must be children of a disappearing directory.
        // Renaming a folder never changes the filename or file type.
        let folder = prune_root.as_deref().ok_or("Missing synchronized folder")?;
        validate_synced_move_path(folder)?;
        if !source_path.strip_prefix(folder).is_some_and(|rest| rest.starts_with('/')) {
            return Err("Invalid synchronized attachment path".into());
        }
    }
    let entry = |path: &str| -> Result<PathBuf, String> {
        validate_synced_move_path(path)?;
        if attachment {
            if !path.contains('/') || Path::new(path).file_name() != Path::new(&source_path).file_name() {
                return Err("Invalid synchronized attachment path".into());
            }
        } else if !path.to_ascii_lowercase().ends_with(".md") {
            return Err("Invalid synchronized note path".into());
        }
        local_entry_path(&root, path)
    };
    let source = entry(&source_path)?;
    let target = target_path.as_deref().map(entry).transpose()?;
    if let Some(destination) = &target {
        let parent = destination.parent().ok_or("Invalid note directory")?;
        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
        reject_symlink_path(&root, destination)?;
        if destination.exists() {
            match case_only_move_state(&source, destination)? {
                Some(CaseOnlyMove::AlreadyRenamed) => return Err("remote_path_move_local_activity".into()),
                Some(CaseOnlyMove::NeedsRename) => {}
                None => return Err("target_occupied".into()),
            }
        }
    } else {
        // Mobile platforms have no system trash. Require a surviving copy in
        // Note Recovery on every platform, even if pruning ran after preflight.
        let streamed = attachment && recovery_name.starts_with("attachments/");
        let recovery_name = if streamed { &recovery_name["attachments/".len()..] } else { recovery_name.as_str() };
        if recovery_scope.len() != 64 || !recovery_scope.bytes().all(|c| c.is_ascii_hexdigit())
            || !recovery_name.ends_with(".md") || !recovery_name.contains("-local-")
            || !recovery_name.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'.')
        {
            return Err("Invalid note recovery reference".into());
        }
        let app_data = window.app_handle().path().app_data_dir().map_err(|error| error.to_string())?;
        let mut directory = app_data.join("sync-note-recovery/v1").join(recovery_scope);
        if streamed { directory.push("attachments"); }
        if attachment {
            let key = recovery_name.split('-').nth(2).ok_or("Invalid recovery key")?;
            if key.len() != 64 || !key.bytes().all(|c| c.is_ascii_hexdigit()) {
                return Err("Invalid recovery key".into());
            }
            let label = directory.join(format!("{key}.txt"));
            reject_symlink_path(&app_data, &label)?;
            if fs::read_to_string(label).map_err(|error| error.to_string())? != source_path {
                return Err("Invalid attachment recovery path".into());
            }
        }
        let backup = directory.join(recovery_name);
        reject_symlink_path(&app_data, &backup)?;
        let saved = fs::symlink_metadata(&backup).map_err(|error| error.to_string())?;
        if (!streamed && saved.len() > 128 * 1024 * 1024) || move_file_hash(&backup, &saved, None)? != expected_hash {
            return Err("Invalid note recovery copy".into());
        }
    }
    reject_symlink_path(&root, &source)?;
    let metadata = fs::symlink_metadata(&source).map_err(|error| error.to_string())?;
    if !metadata.is_file() || (!attachment && metadata.len() > 128 * 1024 * 1024) {
        return Err("Invalid synchronized note".into());
    }
    let legacy = expected_hash.strip_prefix("git:");
    if legacy.is_some() && (!attachment || target.is_none() || legacy != expected_blob.as_deref()) {
        return Err("Invalid synchronized blob".into());
    }
    let actual = move_file_hash(&source, &metadata, expected_blob.as_deref())?;
    if (legacy.is_none() && actual != expected_hash) || local_workspace_root(&window, &workspace_root)? != root {
        return Err("remote_path_move_local_activity".into());
    }
    reject_symlink_path(&root, &source)?;
    let latest = fs::symlink_metadata(&source).map_err(|e| e.to_string())?;
    if !same_move_entry(&metadata, &latest) {
        return Err("remote_path_move_local_activity".into());
    }
    if let Some(destination) = target {
        reject_symlink_path(&root, &destination)?;
        rename_without_overwriting(&source, &destination).map_err(|error| error.to_string())?;
    } else {
        remove_synchronized_file(&source)?;
    }
    Ok((prune_vacated_parents(&root, &source, prune_root.as_deref()), actual))
}

/// Write the replacement next to the original. A failed write or stale
/// editor snapshot must leave the previous file intact.
#[tauri::command]
pub async fn replace_local_note_links(
    window: tauri::WebviewWindow,
    workspace_root: String,
    relative_path: String,
    expected: String,
    content: String,
) -> Result<(), String> {
    let root = local_workspace_root(&window, &workspace_root)?;
    let target = local_entry_path(&root, &relative_path)?;
    let name = relative_path.to_ascii_lowercase();
    if !(name.ends_with(".md") || name.ends_with(".markdown")) {
        return Err("Expected a Markdown note".into());
    }
    let metadata = fs::metadata(&target).map_err(|error| error.to_string())?;
    if !metadata.is_file() || metadata.permissions().readonly() {
        return Err("Note is not writable".into());
    }
    let original = fs::read_to_string(&target).map_err(|error| error.to_string())?;
    if original.strip_prefix('\u{feff}').unwrap_or(&original) != expected {
        return Err("Note changed while updating links".into());
    }
    let temp = target.with_file_name(format!(".notegen-links-{}.tmp", Uuid::new_v4()));
    let mut file = OpenOptions::new().create_new(true).write(true).open(&temp)
        .map_err(|error| error.to_string())?;
    let result = (|| -> Result<(), String> {
        file.set_permissions(metadata.permissions()).map_err(|error| error.to_string())?;
        if original.starts_with('\u{feff}') {
            file.write_all(b"\xef\xbb\xbf").map_err(|error| error.to_string())?;
        }
        file.write_all(content.as_bytes()).map_err(|error| error.to_string())?;
        file.sync_all().map_err(|error| error.to_string())?;
        drop(file);
        reject_symlink_path(&root, &target)?;
        if fs::read_to_string(&target).map_err(|error| error.to_string())? != original {
            return Err("Note changed while updating links".into());
        }
        atomic_replace(&temp, &target)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result
}

#[tauri::command]
pub async fn self_hosted_flush_switch_data(
    app_handle: AppHandle,
    relative_path: String,
) -> Result<(), String> {
    let directory = relative_path
        .strip_prefix("self-hosted-switch-backups/")
        .or_else(|| relative_path.strip_prefix("restored-workspaces/self-hosted-"))
        .ok_or_else(|| "Invalid self-hosted backup directory".to_string())?;
    let (timestamp, identity) = directory
        .split_once('-')
        .ok_or_else(|| "Invalid self-hosted backup identity".to_string())?;
    if timestamp.is_empty()
        || !timestamp.bytes().all(|value| value.is_ascii_digit())
        || Uuid::parse_str(identity).is_err()
    {
        return Err("Invalid self-hosted backup identity".to_string());
    }
    let root = app_handle.path().app_data_dir()
        .map_err(|error| format!("Failed to locate self-hosted backup: {error}"))?;
    let target = root.join(&relative_path);
    reject_symlink_path(&root, &target)?;
    tauri::async_runtime::spawn_blocking(move || {
        fn flush(path: &Path) -> Result<(), String> {
            let metadata = fs::symlink_metadata(path)
                .map_err(|error| format!("Failed to inspect backup data: {error}"))?;
            if metadata.file_type().is_symlink() {
                return Err("Backup data must not contain symbolic links".to_string());
            }
            if metadata.is_dir() {
                for entry in fs::read_dir(path)
                    .map_err(|error| format!("Failed to read backup directory: {error}"))?
                {
                    flush(&entry.map_err(|error| error.to_string())?.path())?;
                }
                #[cfg(unix)]
                fs::File::open(path).and_then(|directory| directory.sync_all())
                    .map_err(|error| format!("Failed to persist backup directory: {error}"))?;
            } else if metadata.is_file() {
                OpenOptions::new().read(true).write(true).open(path)
                    .and_then(|file| file.sync_all())
                    .map_err(|error| format!("Failed to persist backup data: {error}"))?;
            } else {
                return Err("Backup contains an unsupported filesystem entry".to_string());
            }
            Ok(())
        }
        if relative_path.starts_with("self-hosted-switch-backups/") && !target.join("manifest.json").is_file() {
            return Err("Backup manifest is missing".to_string());
        }
        flush(&target)?;
        #[cfg(unix)]
        if let Some(parent) = target.parent() {
            fs::File::open(parent).and_then(|directory| directory.sync_all())
                .map_err(|error| format!("Failed to persist backup parent directory: {error}"))?;
        }
        #[cfg(unix)]
        fs::File::open(&root).and_then(|directory| directory.sync_all())
            .map_err(|error| format!("Failed to persist application data directory: {error}"))?;
        Ok(())
    }).await.map_err(|error| format!("Backup durability task failed: {error}"))?
}

#[tauri::command]
pub async fn self_hosted_pending_file_journal(app_handle: AppHandle) -> Result<Vec<i64>, String> {
    let database_path = app_handle
        .path()
        .app_data_dir()
        .map_err(|error| format!("Failed to resolve app data directory: {error}"))?
        .join("note.db");
    let mut connection = open_database(&database_path).await?;
    let rows = sqlx::query(
        "select id from self_hosted_file_journal where state not in ('committed', 'rolled-back') order by id",
    )
    .fetch_all(&mut connection)
    .await
    .map_err(|error| format!("Failed to read file journal: {error}"))?;
    Ok(rows.into_iter().map(|row| row.get::<i64, _>(0)).collect())
}

#[tauri::command]
pub async fn self_hosted_recover_file_journal(app_handle: AppHandle) -> Result<usize, String> {
    let database_path = app_handle.path().app_data_dir()
        .map_err(|error| format!("Failed to resolve app data directory: {error}"))?.join("note.db");
    let mut connection = open_database(&database_path).await?;
    let rows = sqlx::query(
        "select id, operation, source_path, target_path, temp_path, expected_hash from self_hosted_file_journal where state not in ('committed', 'rolled-back') order by id",
    ).fetch_all(&mut connection).await
        .map_err(|error| format!("Failed to read file journal: {error}"))?;
    let mut recovered = 0usize;
    for row in rows {
        let id = row.get::<i64, _>(0);
        let operation = row.get::<String, _>(1);
        let source = row.get::<Option<String>, _>(2).map(PathBuf::from);
        let target = row.get::<Option<String>, _>(3).map(PathBuf::from);
        let temp = row.get::<Option<String>, _>(4).map(PathBuf::from);
        let expected_hash = row.get::<Option<String>, _>(5);
        let completed = match operation.as_str() {
            "write" => recover_write(temp.as_deref(), target.as_deref(), expected_hash.as_deref()),
            "guarded-write" => recover_guarded_write(temp.as_deref(), target.as_deref(), expected_hash.as_deref()),
            "mkdir" => Ok(target.as_deref().is_some_and(Path::is_dir)),
            "delete" | "rmdir" | "guarded-rmdir" => Ok(source.as_deref().map_or(true, |path| !path.exists())),
            "move" | "received-move" => match (source.as_deref(), target.as_deref()) {
                (Some(source), Some(target)) => path_move_completed(source, target),
                _ => Ok(false),
            },
            _ => Ok(false),
        }?;
        if completed {
            update_journal(&mut connection, id, "committed", None).await?;
            recovered += 1;
        } else if matches!(operation.as_str(), "guarded-write" | "guarded-rmdir" | "received-move") {
            update_journal(&mut connection, id, "rolled-back", None).await?;
        } else {
            update_journal(&mut connection, id, "failed", Some("recovery_required")).await?;
        }
    }
    Ok(recovered)
}

fn recover_write(temp: Option<&Path>, target: Option<&Path>, expected_hash: Option<&str>) -> Result<bool, String> {
    let Some(target) = target else { return Ok(false); };
    let Some(expected_hash) = expected_hash else { return Ok(false); };
    if target.is_file() && file_hash(target)? == expected_hash { return Ok(true); }
    let Some(temp) = temp else { return Ok(false); };
    if !temp.is_file() || file_hash(temp)? != expected_hash { return Ok(false); }
    atomic_replace(temp, target)?;
    Ok(true)
}

fn recover_guarded_write(temp: Option<&Path>, target: Option<&Path>, expected_hash: Option<&str>) -> Result<bool, String> {
    // Let the persistent inbox retry interrupted writes after inspecting the
    // current file. Installing a journal temp could overwrite a newer edit.
    let completed = match (target, expected_hash) {
        (Some(target), Some(expected_hash)) => target_matches_snapshot(target, Some(expected_hash))?,
        _ => false,
    };
    if let Some(temp) = temp {
        match fs::remove_file(temp) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(format!("Failed to remove interrupted sync temporary file: {error}")),
        }
    }
    Ok(completed)
}

fn target_matches_snapshot(path: &Path, hash: Option<&str>) -> Result<bool, String> {
    match fs::symlink_metadata(path) {
        Ok(metadata) if metadata.is_file() => match hash {
            Some(expected_hash) => Ok(file_hash(path)? == expected_hash),
            None => Ok(false),
        },
        Ok(_) => Ok(false),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(hash.is_none()),
        Err(error) => Err(format!("Failed to inspect sync target: {error}")),
    }
}

fn file_hash(path: &Path) -> Result<String, String> {
    let mut file = fs::File::open(path).map_err(|e| e.to_string())?;
    let mut digest = Sha256::new();
    let mut chunk = vec![0u8; 128 * 1024];
    loop {
        let size = file.read(&mut chunk).map_err(|e| e.to_string())?;
        if size == 0 { break; }
        digest.update(&chunk[..size]);
    }
    Ok(URL_SAFE_NO_PAD.encode(digest.finalize()))
}

async fn open_database(path: &Path) -> Result<SqliteConnection, String> {
    SqliteConnection::connect_with(
        &SqliteConnectOptions::new().filename(path).create_if_missing(false),
    )
    .await
    .map_err(|error| format!("Failed to open sync journal database: {error}"))
}

#[allow(clippy::too_many_arguments)]
async fn insert_journal(
    connection: &mut SqliteConnection,
    workspace_id: &str,
    operation: &str,
    object_id: Option<&str>,
    source: Option<&Path>,
    target: Option<&Path>,
    temp: Option<&Path>,
    expected_hash: Option<&str>,
) -> Result<i64, String> {
    let now = epoch_millis();
    let result = sqlx::query(
        "insert into self_hosted_file_journal(workspace_id, operation, object_id, source_path, target_path, temp_path, expected_hash, state, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, 'prepared', ?, ?)",
    )
    .bind(workspace_id)
    .bind(operation)
    .bind(object_id)
    .bind(source.map(path_string))
    .bind(target.map(path_string))
    .bind(temp.map(path_string))
    .bind(expected_hash)
    .bind(now)
    .bind(now)
    .execute(connection)
    .await
    .map_err(|error| format!("Failed to prepare file journal: {error}"))?;
    Ok(result.last_insert_rowid())
}

async fn update_journal(
    connection: &mut SqliteConnection,
    id: i64,
    state: &str,
    error_code: Option<&str>,
) -> Result<(), String> {
    sqlx::query("update self_hosted_file_journal set state = ?, error_code = ?, updated_at = ? where id = ?")
        .bind(state)
        .bind(error_code)
        .bind(epoch_millis())
        .bind(id)
        .execute(connection)
        .await
        .map_err(|error| format!("Failed to update file journal: {error}"))?;
    Ok(())
}

fn safe_workspace_root(value: &str) -> Result<PathBuf, String> {
    let path = PathBuf::from(value);
    let metadata = fs::symlink_metadata(&path)
        .map_err(|error| format!("Workspace directory is unavailable: {error}"))?;
    if metadata.file_type().is_symlink() {
        return Err("Symbolic-link workspace roots are not synchronized".to_string());
    }
    let root = path
        .canonicalize()
        .map_err(|error| format!("Workspace directory is unavailable: {error}"))?;
    if is_sync_credential_path(&root) {
        return Err("The private credential store cannot be used as a workspace".to_string());
    }
    if !root.is_dir() {
        return Err("Workspace root is not a directory".to_string());
    }
    reject_symlink_path(&root, &root)?;
    Ok(root)
}

#[cfg(not(target_os = "windows"))]
fn atomic_replace(source: &Path, target: &Path) -> Result<(), String> {
    fs::rename(source, target).map_err(|error| format!("Failed to atomically replace file: {error}"))
}

#[cfg(target_os = "windows")]
fn atomic_replace(source: &Path, target: &Path) -> Result<(), String> {
    if !target.exists() {
        return fs::rename(source, target)
            .map_err(|error| format!("Failed to atomically install file: {error}"));
    }
    use std::os::windows::ffi::OsStrExt;
    use windows::{core::PCWSTR, Win32::Storage::FileSystem::{ReplaceFileW, REPLACE_FILE_FLAGS}};

    let source_wide = source.as_os_str().encode_wide().chain(Some(0)).collect::<Vec<_>>();
    let target_wide = target.as_os_str().encode_wide().chain(Some(0)).collect::<Vec<_>>();
    unsafe {
        ReplaceFileW(
            PCWSTR(target_wide.as_ptr()),
            PCWSTR(source_wide.as_ptr()),
            PCWSTR::null(),
            REPLACE_FILE_FLAGS(0),
            None,
            None,
        )
    }
    .map_err(|error| format!("Failed to atomically replace file: {error}"))
}

fn safe_target(root: &Path, relative_path: &str) -> Result<PathBuf, String> {
    let target = root.join(relative_path);
    if !target.starts_with(root) {
        return Err("File target escapes the workspace".to_string());
    }
    if is_sync_credential_path(&target) {
        return Err("The private credential store cannot be used as a workspace target".to_string());
    }
    Ok(target)
}

fn reject_symlink_path(root: &Path, target: &Path) -> Result<(), String> {
    let mut current = root.to_path_buf();
    let relative = target.strip_prefix(root).map_err(|_| "File target escapes the workspace".to_string())?;
    for component in relative.components() {
        current.push(component.as_os_str());
        match fs::symlink_metadata(&current) {
            Ok(metadata) if metadata.file_type().is_symlink() => {
                return Err(format!("Symbolic links are not synchronized: {}", current.display()));
            }
            Ok(_) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(format!("Failed to inspect workspace path: {error}")),
        }
    }
    Ok(())
}

fn validate_relative_path(value: &str) -> Result<String, String> {
    normalize_relative_path(value, true)
}

fn normalize_relative_path(value: &str, require_portable: bool) -> Result<String, String> {
    let nfc = value.nfc().collect::<String>().replace('\\', "/");
    let path = Path::new(&nfc);
    if nfc.is_empty() || path.is_absolute() {
        return Err("Workspace path must be relative".to_string());
    }
    let mut normalized = Vec::new();
    for component in path.components() {
        let Component::Normal(name) = component else {
            return Err("Workspace path contains an unsafe component".to_string());
        };
        let name = name.to_str().ok_or_else(|| "Workspace path is not valid UTF-8".to_string())?;
        if require_portable {
            validate_portable_name(name)?;
        }
        normalized.push(name);
    }
    Ok(normalized.join("/"))
}

fn validate_portable_name(name: &str) -> Result<(), String> {
    let upper = name
        .trim_end_matches(|character| character == '.' || character == ' ')
        .to_ascii_uppercase();
    let stem = upper.split('.').next().unwrap_or(&upper);
    let reserved = matches!(stem, "CON" | "PRN" | "AUX" | "NUL")
        || (stem.len() == 4
            && (stem.starts_with("COM") || stem.starts_with("LPT"))
            && stem.as_bytes()[3].is_ascii_digit()
            && stem.as_bytes()[3] != b'0');
    if name.is_empty()
        || name.ends_with('.')
        || name.ends_with(' ')
        || name.chars().any(|value| value < ' ' || "<>:\"/\\|?*".contains(value))
        || reserved
    {
        return Err(format!("File name is not portable across platforms: {name}"));
    }
    Ok(())
}

fn path_string(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

fn epoch_millis() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}
