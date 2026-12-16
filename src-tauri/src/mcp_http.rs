use serde_json::{json, Value};
use std::{collections::HashMap, sync::Mutex, time::Duration};
use tauri::{ipc::Channel, State};
use tokio_util::sync::CancellationToken;

#[derive(Default)]
pub struct Requests(Mutex<HashMap<String, CancellationToken>>);

#[tauri::command]
pub fn cancel_mcp_http(id: String, requests: State<'_, Requests>) {
    if let Some(token) = requests.0.lock().unwrap().remove(&id) {
        token.cancel();
    }
}

#[tauri::command]
pub async fn mcp_http(
    id: String,
    url: String,
    headers: HashMap<String, String>,
    body: Option<String>,
    events: Channel<Value>,
    requests: State<'_, Requests>,
) -> Result<(), String> {
    let token = CancellationToken::new();
    requests.0.lock().unwrap().insert(id.clone(), token.clone());
    let run = async {
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(610))
            .connect_timeout(Duration::from_secs(15))
            .build()
            .map_err(|_| "MCP HTTP client error")?;
        let mut request = match body {
            Some(data) => client.post(&url).body(data),
            None => client.delete(&url),
        };
        for (name, value) in headers {
            request = request.header(name, value);
        }
        let mut response = request
            .send()
            .await
            .map_err(|e| e.without_url().to_string())?;
        let header = |key: &str| {
            response
                .headers()
                .get(key)
                .and_then(|h| h.to_str().ok())
                .map(str::to_owned)
        };
        events
            .send(
                json!({"status": response.status().as_u16(), "session": header("mcp-session-id"),
            "contentType": header("content-type")}),
            )
            .map_err(|e| e.to_string())?;
        if !response.status().is_success() {
            return Ok(());
        }
        let mut count = 0;
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|e| e.without_url().to_string())?
        {
            count += chunk.len();
            if count > 16 * 1024 * 1024 {
                return Err("MCP response too large".to_string());
            }
            events
                .send(json!({"data": chunk.as_ref()}))
                .map_err(|e| e.to_string())?;
        }
        events.send(json!({"done":true})).map_err(|e| e.to_string())
    };
    let result = tokio::select! {
        _ = token.cancelled() => Ok(()),
        result = run => result,
    };
    requests.0.lock().unwrap().remove(&id);
    result
}
