use axum::{extract::Query, routing::get, Router};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri_plugin_opener::OpenerExt;

#[tauri::command]
pub async fn mcp_authorize(
    app: tauri::AppHandle,
    endpoint: String,
    state: String,
) -> Result<(String, String), String> {
    let mut url = url::Url::parse(&endpoint).map_err(|e| e.to_string())?;
    if url.scheme() != "https" || state.is_empty() {
        return Err("Invalid authorization request".into());
    }
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| e.to_string())?;
    let redirect = format!(
        "http://{}/callback",
        listener.local_addr().map_err(|e| e.to_string())?
    );
    url.query_pairs_mut()
        .append_pair("redirect_uri", &redirect)
        .append_pair("state", &state);
    let (tx, rx) = tokio::sync::oneshot::channel();
    let sender = Arc::new(Mutex::new(Some(tx)));
    let router = Router::new().route(
        "/callback",
        get(move |Query(params): Query<HashMap<String, String>>| {
            let valid = params.get("state") == Some(&state);
            let sender = sender.clone();
            async move {
                if !valid {
                    return "Invalid OAuth state";
                }
                if let Some(tx) = sender.lock().unwrap().take() {
                    let _ = tx.send(params.get("code").cloned());
                }
                "Return to NoteGen. You may close this window."
            }
        }),
    );
    app.opener()
        .open_url(url.to_string(), None::<String>)
        .map_err(|_| "Cannot open browser")?;
    let (stop, stopped) = tokio::sync::oneshot::channel();
    tauri::async_runtime::spawn(async move {
        let _ = axum::serve(listener, router)
            .with_graceful_shutdown(async {
                let _ = stopped.await;
            })
            .await;
    });
    let result = tokio::time::timeout(Duration::from_secs(180), rx).await;
    let _ = stop.send(());
    let code = result
        .map_err(|_| "OAuth timeout")?
        .map_err(|_| "OAuth cancelled")?
        .ok_or("OAuth denied")?;
    Ok((code, redirect))
}
