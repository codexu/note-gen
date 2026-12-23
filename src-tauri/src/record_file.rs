use tauri::AppHandle;

#[cfg(target_os = "android")]
use tauri::{
    ipc::Channel,
    plugin::{Builder, PluginHandle, TauriPlugin},
    Emitter, Manager, Runtime, State, Wry,
};

#[cfg(target_os = "android")]
struct AndroidRecordFilePlugin<R: Runtime>(PluginHandle<R>);

#[cfg(target_os = "android")]
pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("record-file")
        .setup(|app, api| {
            match api.register_android_plugin("com.codexu.NoteGen", "RecordFilePlugin") {
                Ok(handle) => {
                    let app_handle = app.clone();
                    let listener: Channel = Channel::new(move |_| {
                        let _ = app_handle.emit("mobile-inbox-ready", "share");
                        Ok(())
                    });
                    if let Err(error) = handle.run_mobile_plugin::<()>(
                        "setInboxListener",
                        serde_json::json!({ "handler": listener }),
                    ) {
                        eprintln!("Android inbox listener unavailable: {error}");
                    }
                    app.manage(AndroidRecordFilePlugin(handle));
                }
                Err(error) => eprintln!("Android record file opener unavailable: {error}"),
            }
            Ok(())
        })
        .build()
}

#[cfg(target_os = "android")]
fn android_plugin(app: &AppHandle) -> Result<State<'_, AndroidRecordFilePlugin<Wry>>, String> {
    app.try_state::<AndroidRecordFilePlugin<Wry>>()
        .ok_or_else(|| "The Android file opener is unavailable.".to_string())
}

#[cfg(target_os = "android")]
fn open_file(app: AppHandle, path: String) -> Result<(), String> {
    android_plugin(&app)?
        .0
        .run_mobile_plugin::<()>("openRecordFile", serde_json::json!({ "path": path }))
        .map_err(|error| error.to_string())
}

#[cfg(target_os = "android")]
#[derive(serde::Deserialize, serde::Serialize)]
pub struct PickedRecordFile {
    path: String,
    name: Option<String>,
}

#[cfg(target_os = "android")]
#[derive(serde::Deserialize, serde::Serialize)]
pub struct PickedRecordFiles {
    files: Vec<PickedRecordFile>,
    skipped: usize,
}

#[cfg(target_os = "android")]
#[tauri::command]
pub async fn pick_android_record_file(app: AppHandle) -> Result<PickedRecordFiles, String> {
    tauri::async_runtime::spawn_blocking(move || {
        android_plugin(&app)?
            .0
            .run_mobile_plugin::<PickedRecordFiles>("pickRecordFile", serde_json::json!({}))
            .map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| format!("Failed to select the record file: {error}"))?
}

#[cfg(target_os = "ios")]
use tauri::Manager;

type Payload = serde_json::Value;

async fn transfer(app: AppHandle, method: &'static str, args: Payload) -> Result<Payload, String> {
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(target_os = "ios")]
        {
            crate::ios_ocr::transfer(&app, method, args)
        }
        #[cfg(target_os = "android")]
        {
            android_plugin(&app)?
                .0
                .run_mobile_plugin::<Payload>(method, args)
                .map_err(|error| error.to_string())
        }
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn mobile_inbox(app: AppHandle) -> Result<Payload, String> {
    transfer(app, "mobileInbox", serde_json::json!({})).await
}

#[cfg(target_os = "ios")]
#[tauri::command]
pub async fn process_ios_share(
    app: AppHandle,
    id: String,
    keep: Option<bool>,
) -> Result<Payload, String> {
    let directory = app.path().app_data_dir().map_err(|e| e.to_string())?.join("shared-documents");
    let method = if keep.is_some() { "finishShare" } else { "prepareShare" };
    let args = serde_json::json!({ "directory": directory, "id": id, "keep": keep });
    transfer(app, method, args).await
}

#[cfg(target_os = "android")]
#[tauri::command]
pub async fn retain_android_file(app: AppHandle, path: String) -> Result<Payload, String> {
    transfer(app, "retainFile", serde_json::json!({ "path": path })).await
}

#[tauri::command]
pub async fn export_mobile_document(
    app: AppHandle, name: String, text: String, action: String,
) -> Result<Payload, String> {
    if !matches!(action.as_str(), "save" | "share" | "text")
        || name.starts_with('.') || name.contains(['/', '\\']) || name.chars().any(char::is_control)
        || name.len() > 240 || text.len() > 16 * 1024 * 1024
        || (action == "text" && text.len() > 128 * 1024)
    {
        return Err("Invalid export or size limit exceeded".into());
    }
    let mime = match name.rsplit_once('.').map(|(_, ext)| ext) {
        Some("md") => "text/markdown",
        Some("html") => "text/html",
        Some("json") => "application/json",
        Some("txt") => "text/plain",
        _ => return Err("Unsupported export format".into()),
    };
    transfer(app, "exportDocument", serde_json::json!({
        "name": name, "text": text, "action": action, "mime": mime
    })).await
}

#[cfg(target_os = "ios")]
use crate::ios_ocr::open_file;

#[tauri::command]
pub async fn open_record_file(app: AppHandle, path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || open_file(app, path))
        .await
        .map_err(|error| format!("Failed to open the record file: {error}"))?
}

// Only files staged by the preview UI may be handed to another app. The
// native bridge never accepts an arbitrary device path from the document.
#[tauri::command]
pub async fn mobile_attachment(
    app: AppHandle,
    id: String,
    name: String,
    action: String,
    page: Option<u32>,
) -> Result<Payload, String> {
    if !matches!(action.as_str(), "save" | "share" | "photos" | "open" | "page")
        || name.is_empty() || name.starts_with('.') || name.contains(['/', '\\'])
        || name.chars().any(char::is_control) || name.len() > 240
    {
        return Err("Invalid attachment".into());
    }
    let id = uuid::Uuid::parse_str(&id).map_err(|e| e.to_string())?;
    let cache = app.path().app_cache_dir().map_err(|e| e.to_string())?;
    let relative = std::path::Path::new("preview").join(id.to_string()).join(&name);
    let path = cache.join(&relative).canonicalize().map_err(|e| e.to_string())?;
    if !path.is_file() || path != cache.canonicalize().map_err(|e| e.to_string())?.join(relative) {
        return Err("Invalid attachment path".into());
    }
    #[cfg(target_os = "ios")]
    if action == "open" {
        open_record_file(app, path.to_string_lossy().into_owned()).await?;
        return Ok(serde_json::json!({ "status": "presented" }));
    }
    let args = serde_json::json!({
        "name": name, "source": path, "text": "", "mime": "application/octet-stream",
        "action": action, "page": page.unwrap_or(0),
    });
    let method = if action == "page" { "previewPdfPage" } else { "exportDocument" };
    transfer(app, method, args).await
}
