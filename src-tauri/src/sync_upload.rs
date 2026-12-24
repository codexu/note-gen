//! Bound the WebView's request memory. Only bytes explicitly passed by the
//! main WebView can be sent. No paths, file handles or URLs are persisted.
use std::{collections::HashMap, time::Duration};
use tauri::{ipc::{InvokeBody, Request}, Manager, Resource, ResourceId, Webview};
use tokio::{fs::File, io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt}, sync::Mutex};

struct Upload(Mutex<(File, u64)>);
impl Resource for Upload {}

#[tauri::command]
pub async fn begin_sync_upload(webview: Webview, size: u64) -> Result<ResourceId, String> {
    if webview.label() != "main" { return Err("Invalid sync window".into()); }
    let directory = webview.app_handle().path().app_cache_dir().map_err(|e| e.to_string())?;
    let file = tauri::async_runtime::spawn_blocking(move || -> Result<_, String> {
        std::fs::create_dir_all(&directory).map_err(|e| e.to_string())?;
        crate::self_hosted_files::ensure_copy_space(&directory, size)?;
        tempfile::tempfile_in(directory).map_err(|e| e.to_string())
    }).await.map_err(|e| e.to_string())??;
    Ok(webview.resources_table().add(Upload(Mutex::new((File::from_std(file), 0)))))
}

#[tauri::command]
pub async fn append_sync_upload(webview: Webview, request: Request<'_>) -> Result<(), String> {
    let header = |key: &str| request.headers().get(key).and_then(|v| v.to_str().ok());
    let rid: ResourceId = header("upload-id").and_then(|s| s.parse().ok()).ok_or("Missing upload")?;
    let offset: u64 = header("upload-offset").and_then(|s| s.parse().ok()).ok_or("Missing offset")?;
    let upload = webview.resources_table().get::<Upload>(rid).map_err(|e| e.to_string())?;
    let decoded: Vec<u8>;
    let bytes = match request.body() {
        InvokeBody::Raw(bytes) => bytes.as_slice(),
        InvokeBody::Json(data) => {
            decoded = serde_json::from_value(data.clone()).map_err(|_| "Invalid sync chunk")?;
            decoded.as_slice()
        }
    };
    if bytes.len() > 1024 * 1024 { return Err("Oversize sync chunk".into()); }
    let mut state = upload.0.lock().await;
    if state.1 != offset { return Err("Stale sync chunk".into()); }
    // Gitea commits and responses without Content-Length have no size
    // estimate at open. Preserve disk headroom as they grow.
    const STEP: u64 = 16 * 1024 * 1024;
    if offset / STEP != offset.saturating_add(bytes.len() as u64) / STEP {
        let directory = webview.app_handle().path().app_cache_dir().map_err(|e| e.to_string())?;
        crate::self_hosted_files::ensure_copy_space(&directory, STEP)?;
    }
    state.0.write_all(bytes).await.map_err(|e| e.to_string())?;
    state.1 += bytes.len() as u64;
    Ok(())
}

#[tauri::command]
pub async fn send_sync_upload(
    webview: Webview, rid: ResourceId, url: String, headers: HashMap<String, String>,
    proxy: Option<String>, size: u64, hash: String, post: bool,
) -> Result<(u16, HashMap<String, String>), String> {
    let upload = webview.resources_table().get::<Upload>(rid).map_err(|e| e.to_string())?;
    let url = reqwest::Url::parse(&url).map_err(|_| "Invalid sync URL")?;
    if webview.label() != "main" || !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty() || url.password().is_some()
        || !headers.contains_key("authorization")
        || (post && !url.path().ends_with("/contents"))
        || (!post && !headers.contains_key("if-match") && headers.get("if-none-match").map(String::as_str) != Some("*")) {
        return Err("Invalid conditional sync request".into());
    }
    let mut client = reqwest::Client::builder().redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(15)).timeout(Duration::from_secs(1800));
    if let Some(proxy) = proxy {
        client = client.proxy(reqwest::Proxy::all(proxy).map_err(|_| "Invalid sync proxy")?);
    }
    let client = client.build().map_err(|_| "Cannot initialize sync client")?;
    let mut request = if post { client.post(url) } else { client.put(url) };
    for (name, value) in headers {
        if !matches!(name.to_ascii_lowercase().as_str(), "host" | "content-length" | "transfer-encoding" | "connection") {
            request = request.header(name, value);
        }
    }
    let mut state = upload.0.lock().await;
    state.0.flush().await.map_err(|e| e.to_string())?;
    if state.1 != size || state.0.metadata().await.map_err(|e| e.to_string())?.len() != size {
        return Err("Invalid sync size".into());
    }
    state.0.rewind().await.map_err(|e| e.to_string())?;
    let mut digest = ring::digest::Context::new(&ring::digest::SHA256);
    let mut buf = vec![0u8; 128 * 1024];
    loop {
        let count = state.0.read(&mut buf).await.map_err(|e| e.to_string())?;
        if count == 0 { break; }
        digest.update(&buf[..count]);
    }
    if hex::encode(digest.finish().as_ref()) != hash { return Err("Invalid sync snapshot".into()); }
    state.0.rewind().await.map_err(|e| e.to_string())?;
    let file = state.0.try_clone().await.map_err(|e| e.to_string())?;
    let response = request.header(reqwest::header::CONTENT_LENGTH, size).body(reqwest::Body::from(file))
        .send().await.map_err(|e| if e.is_timeout() { "Sync request timed out" } else { "Error sending request" })?;
    let mut result = HashMap::new();
    for name in ["etag", "retry-after", "x-ratelimit-remaining", "x-ratelimit-reset", "x-ratelimit-limit"] {
        if let Some(value) = response.headers().get(name).and_then(|v| v.to_str().ok()) {
            result.insert(name.to_string(), value.to_string());
        }
    }
    Ok((response.status().as_u16(), result))
}

// Download installation consumes exactly one staged body. No HTTP request
// can keep appending bytes while the workspace write is in progress.
pub(crate) async fn take_download(webview: &Webview, rid: ResourceId) -> Result<std::fs::File, String> {
    let resource = webview.resources_table().take::<Upload>(rid).map_err(|e| e.to_string())?;
    let upload = std::sync::Arc::try_unwrap(resource).map_err(|_| "Download is busy")?;
    let (mut file, size) = upload.0.into_inner();
    file.flush().await.map_err(|e| e.to_string())?;
    if file.metadata().await.map_err(|e| e.to_string())?.len() != size {
        return Err("Invalid sync size".into());
    }
    file.rewind().await.map_err(|e| e.to_string())?;
    Ok(file.into_std().await)
}

#[tauri::command]
pub fn close_sync_upload(webview: Webview, rid: ResourceId) -> Result<(), String> {
    webview.resources_table().take::<Upload>(rid).map_err(|e| e.to_string())?;
    Ok(())
}
