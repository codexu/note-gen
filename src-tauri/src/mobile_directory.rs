use crate::article_search::workspace_read_scope;
use serde::Serialize;
use std::fs::ReadDir;
use std::path::{Component, PathBuf};
use std::sync::Mutex;
use tauri::{Manager, Resource, ResourceId, Webview};

const PAGE_SIZE: usize = 80;

struct Directory(Mutex<ReadDir>);
impl Resource for Directory {}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    name: String,
    is_directory: bool,
    is_file: bool,
    is_symlink: bool,
}

// Keep the OS iterator on the caller's webview. No snapshot, per-file stat
// or repeated scan from the beginning when the list asks for another page.
#[tauri::command]
pub async fn read_mobile_directory(
    webview: Webview,
    root: Option<PathBuf>,
    directory: PathBuf,
    cursor: Option<ResourceId>,
) -> Result<(Vec<Entry>, Option<ResourceId>), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let reader = if let Some(id) = cursor {
            webview.resources_table().get::<Directory>(id).map_err(|e| e.to_string())?
        } else {
            if !directory.components().all(|c| matches!(c, Component::Normal(_))) {
                return Err("Invalid workspace directory".into());
            }
            let (scope, dynamic, root) = workspace_read_scope(&webview, root, "read_dir")?;
            let root = root.canonicalize().map_err(|e| e.to_string())?;
            let path = root.join(directory).canonicalize().map_err(|e| e.to_string())?;
            if !path.starts_with(root)
                || scope.is_forbidden(&path)
                || dynamic.is_forbidden(&path)
                || !(scope.is_allowed(&path) || dynamic.is_allowed(&path))
            {
                return Err("Directory outside filesystem scope".into());
            }
            let iter = std::fs::read_dir(path).map_err(|e| e.to_string())?;
            std::sync::Arc::new(Directory(Mutex::new(iter)))
        };
        let mut iter = reader.0.lock().map_err(|e| e.to_string())?;
        let mut entries = Vec::new();
        for _ in 0..PAGE_SIZE {
            let Some(item) = iter.next() else {
                return Ok((entries, None));
            };
            let item = item.map_err(|e| e.to_string())?;
            let name = item.file_name().into_string().map_err(|_| "Invalid filename")?;
            if name.starts_with('.') {
                continue;
            }
            let kind = item.file_type().map_err(|e| e.to_string())?;
            entries.push(Entry {
                name,
                is_directory: kind.is_dir(),
                is_file: kind.is_file(),
                is_symlink: kind.is_symlink(),
            });
        }
        drop(iter);
        let id = cursor.unwrap_or_else(|| webview.resources_table().add_arc(reader));
        Ok((entries, Some(id)))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EntryMetadata {
    created_at: Option<i64>,
    modified_at: Option<i64>,
    size: u64,
}

fn millis(time: std::io::Result<std::time::SystemTime>) -> Option<i64> {
    match time.ok()?.duration_since(std::time::UNIX_EPOCH) {
        Ok(duration) => Some(duration.as_millis() as i64),
        Err(error) => Some(-(error.duration().as_millis() as i64)),
    }
}

// Keep stat permissions independent of directory access. A removed or denied
// entry leaves a hole in the response without losing the rest of the window.
#[tauri::command]
pub async fn read_mobile_metadata(
    webview: Webview,
    root: Option<PathBuf>,
    paths: Vec<PathBuf>,
) -> Result<Vec<Option<EntryMetadata>>, String> {
    if paths.len() > PAGE_SIZE {
        return Err("Too many metadata paths".into());
    }
    let (scope, dynamic, root) = workspace_read_scope(&webview, root, "stat")?;
    tauri::async_runtime::spawn_blocking(move || {
        let root = root.canonicalize().map_err(|e| e.to_string())?;
        let entries = paths
            .into_iter()
            .map(|relative| {
                if relative.as_os_str().is_empty()
                    || !relative.components().all(|c| matches!(c, Component::Normal(_)))
                {
                    return None;
                }
                let path = root.join(relative).canonicalize().ok()?;
                if !path.starts_with(&root)
                    || scope.is_forbidden(&path)
                    || dynamic.is_forbidden(&path)
                    || !(scope.is_allowed(&path) || dynamic.is_allowed(&path))
                {
                    return None;
                }
                let metadata = std::fs::metadata(path).ok()?;
                Some(EntryMetadata {
                    created_at: millis(metadata.created()),
                    modified_at: millis(metadata.modified()),
                    size: metadata.len(),
                })
            })
            .collect();
        Ok(entries)
    })
    .await
    .map_err(|e| e.to_string())?
}
