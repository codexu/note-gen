use futures_util::{SinkExt, StreamExt};
use reqwest_websocket::{Message, RequestBuilderExt};
use tokio::sync::mpsc;
use reqwest::{
    header::{HeaderMap, HeaderName, HeaderValue, AUTHORIZATION, CONTENT_TYPE},
    multipart::{Form, Part},
    Client, Method, Proxy, Url,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{collections::HashMap, str::FromStr};
use tauri::{ipc::Channel, AppHandle, State};
use tokio::sync::Mutex;
use tokio_util::sync::CancellationToken;

#[derive(Default)]
pub struct AiRequestManager {
    requests: Mutex<HashMap<String, CancellationToken>>,
    dictation: Mutex<HashMap<String, mpsc::Sender<String>>>,
}

impl AiRequestManager {
    pub fn new() -> Self {
        Self::default()
    }

    async fn register(&self, request_id: &str) -> CancellationToken {
        let token = CancellationToken::new();
        self.requests
            .lock()
            .await
            .insert(request_id.to_string(), token.clone());
        token
    }

    async fn cancel(&self, request_id: &str) -> bool {
        if let Some(token) = self.requests.lock().await.remove(request_id) {
            token.cancel();
            true
        } else {
            false
        }
    }

    async fn finish(&self, request_id: &str) {
        self.requests.lock().await.remove(request_id);
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiConfigPayload {
    pub base_url: String,
    pub api_key: Option<String>,
    pub custom_headers: Option<HashMap<String, String>>,
    pub proxy: Option<AiProxyConfig>,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "mode", rename_all = "camelCase")]
pub enum AiProxyConfig {
    Direct,
    System,
    Custom { url: String },
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiJsonRequest {
    pub config: AiConfigPayload,
    pub path: String,
    pub method: Option<String>,
    pub body: Option<Value>,
    pub request_id: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiMultipartFile {
    pub bytes: Vec<u8>,
    pub file_name: String,
    pub content_type: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiMultipartRequest {
    pub config: AiConfigPayload,
    pub path: String,
    pub fields: Option<HashMap<String, String>>,
    pub file_field_name: String,
    pub file: AiMultipartFile,
    pub request_id: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiStreamRequest {
    pub config: AiConfigPayload,
    pub request_id: String,
    pub body: Value,
}

#[derive(Debug, Serialize, Clone)]
#[serde(tag = "type", content = "data", rename_all = "camelCase")]
pub enum AiStreamEvent {
    Chunk(Value),
    Error(String),
    Done,
}

fn abort_error() -> String {
    "Request was aborted.".to_string()
}

fn build_client(config: &AiConfigPayload, app: &AppHandle) -> Result<Client, String> {
    client_builder(config, app)?
        .build()
        .map_err(|error| format!("Failed to build HTTP client: {error}"))
}

fn client_builder(config: &AiConfigPayload, app: &AppHandle) -> Result<reqwest::ClientBuilder, String> {
    let user_agent = format!(
        "NoteGen/{} ({}; {})",
        app.package_info().version,
        std::env::consts::OS,
        std::env::consts::ARCH,
    );
    let mut builder = Client::builder().user_agent(user_agent);
    // Consent on iOS covers one origin. A 307/308 must not replay note or audio
    // content to another host, port, or protocol without explicit permission.
    #[cfg(target_os = "ios")]
    {
        builder = builder.redirect(reqwest::redirect::Policy::custom(|attempt| {
            if attempt.previous().len() >= 10 {
                return attempt.error("Too many model service redirects");
            }
            if attempt.previous().first().is_some_and(|first| first.origin() != attempt.url().origin()) {
                return attempt.error("Model service redirected to another origin. Configure the final API address directly.");
            }
            attempt.follow()
        }));
    }

    match &config.proxy {
        Some(AiProxyConfig::Direct) => {
            builder = builder.no_proxy();
        }
        Some(AiProxyConfig::Custom { url }) => {
            let proxy = Proxy::all(url).map_err(|_| "Invalid proxy URL.".to_string())?;
            builder = builder.proxy(proxy);
        }
        // A fresh client discovers the current OS/environment proxy settings.
        Some(AiProxyConfig::System) | None => {}
    }

    Ok(builder)
}

fn build_url(base_url: &str, path: &str) -> Result<Url, String> {
    let normalized_base = base_url.trim_end_matches('/');
    let normalized_path = path.trim_start_matches('/');
    let full_url = format!("{normalized_base}/{normalized_path}");
    Url::parse(&full_url).map_err(|error| format!("Invalid request URL `{full_url}`: {error}"))
}

fn build_headers(
    config: &AiConfigPayload,
    include_json_content_type: bool,
) -> Result<HeaderMap, String> {
    let mut headers = HeaderMap::new();
    if let Some(api_key) = &config.api_key {
        if !api_key.is_empty() {
            let bearer = format!("Bearer {api_key}");
            let value = HeaderValue::from_str(&bearer)
                .map_err(|error| format!("Invalid authorization header: {error}"))?;
            headers.insert(AUTHORIZATION, value);
        }
    }

    if include_json_content_type {
        headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
    }

    if let Some(custom_headers) = &config.custom_headers {
        for (key, value) in custom_headers {
            let key = HeaderName::from_str(key)
                .map_err(|error| format!("Invalid header name `{key}`: {error}"))?;
            let value = HeaderValue::from_str(value)
                .map_err(|error| format!("Invalid header value for `{key}`: {error}"))?;
            headers.insert(key, value);
        }
    }

    Ok(headers)
}

async fn read_response_json(response: reqwest::Response) -> Result<Value, String> {
    let status = response.status();
    if !status.is_success() {
        let error_text = response.text().await.unwrap_or_default();
        return Err(format!("Request failed: {status} {error_text}"));
    }
    response
        .json::<Value>()
        .await
        .map_err(|error| format!("Failed to parse JSON response: {error}"))
}

async fn run_json_request(
    request: AiJsonRequest,
    manager: &AiRequestManager,
    app: &AppHandle,
) -> Result<Value, String> {
    let client = build_client(&request.config, app)?;
    let url = build_url(&request.config.base_url, &request.path)?;
    let method = Method::from_str(request.method.as_deref().unwrap_or("POST"))
        .map_err(|error| format!("Invalid HTTP method: {error}"))?;
    let headers = build_headers(&request.config, request.body.is_some())?;
    let cancellation = if let Some(request_id) = &request.request_id {
        Some(manager.register(request_id).await)
    } else {
        None
    };

    let mut builder = client.request(method, url).headers(headers);
    if let Some(body) = request.body {
        builder = builder.json(&body);
    }

    let send_future = builder.send();

    let response = if let Some(token) = cancellation {
        tokio::select! {
            _ = token.cancelled() => {
                if let Some(request_id) = &request.request_id {
                    manager.finish(request_id).await;
                }
                return Err(abort_error())
            },
            response = send_future => response.map_err(|error| format!("Request failed: {error}"))?,
        }
    } else {
        send_future
            .await
            .map_err(|error| format!("Request failed: {error}"))?
    };

    let result = read_response_json(response).await;
    if let Some(request_id) = &request.request_id {
        manager.finish(request_id).await;
    }
    result
}

struct SseDecoder {
    buffer: String,
}

impl SseDecoder {
    fn new() -> Self {
        Self {
            buffer: String::new(),
        }
    }

    fn push(&mut self, chunk: &[u8]) -> Vec<String> {
        self.buffer.push_str(&String::from_utf8_lossy(chunk));
        let mut messages = Vec::new();

        loop {
            let separator = self
                .buffer
                .find("\n\n")
                .or_else(|| self.buffer.find("\r\n\r\n"));

            let Some(separator) = separator else {
                break;
            };

            let raw = self.buffer[..separator].to_string();
            let drain_len = if self.buffer[separator..].starts_with("\r\n\r\n") {
                separator + 4
            } else {
                separator + 2
            };
            self.buffer.drain(..drain_len);

            let event = raw.replace("\r\n", "\n");
            let mut data_lines = Vec::new();
            for line in event.lines() {
                if let Some(data) = line.strip_prefix("data:") {
                    data_lines.push(data.trim_start().to_string());
                }
            }

            if !data_lines.is_empty() {
                messages.push(data_lines.join("\n"));
            }
        }

        messages
    }
}

#[tauri::command]
pub async fn ai_json_request(
    request: AiJsonRequest,
    manager: State<'_, AiRequestManager>,
    app: AppHandle,
) -> Result<Value, String> {
    run_json_request(request, &manager, &app).await
}

#[tauri::command]
pub async fn ai_binary_request(
    request: AiJsonRequest,
    manager: State<'_, AiRequestManager>,
    app: AppHandle,
) -> Result<Vec<u8>, String> {
    receive_binary(request, None, manager, app).await
}

#[tauri::command]
pub async fn ai_speech_stream(
    request: AiJsonRequest,
    on_audio: Channel<AiStreamEvent>,
    manager: State<'_, AiRequestManager>,
    app: AppHandle,
) -> Result<Vec<u8>, String> {
    receive_binary(request, Some(on_audio), manager, app).await
}

fn encoded_speech_or_json(bytes: &[u8]) -> bool {
    bytes.starts_with(b"RIFF") || bytes.starts_with(b"OggS") || bytes.starts_with(b"ID3")
        || bytes.starts_with(b"fLaC") || bytes.starts_with(b"FORM")
        || bytes.get(4..8) == Some(b"ftyp".as_slice())
        // Quiet PCM often starts with ff ff 00 00 (-1, 0). Check the MPEG
        // layer, bitrate and sample-rate fields, not just the sync bits.
        || matches!(bytes, [0xff, b, c, ..] if
            (*b & 0xf6 == 0xf0 && *c & 0x3c != 0x3c) ||
            (*b & 0xe6 == 0xe2 && *b & 0x18 != 0x08 &&
                !matches!(*c >> 4, 0 | 15) && *c & 0x0c != 0x0c))
        || bytes.trim_ascii_start().starts_with(b"{\"")
        || bytes.trim_ascii_start().starts_with(b"<html")
        || bytes.trim_ascii_start().starts_with(b"<!DOCTYPE")
}

async fn receive_binary(
    request: AiJsonRequest,
    on_audio: Option<Channel<AiStreamEvent>>,
    manager: State<'_, AiRequestManager>,
    app: AppHandle,
) -> Result<Vec<u8>, String> {
    let client = build_client(&request.config, &app)?;
    let url = build_url(&request.config.base_url, &request.path)?;
    let method = Method::from_str(request.method.as_deref().unwrap_or("POST"))
        .map_err(|error| format!("Invalid HTTP method: {error}"))?;
    let headers = build_headers(&request.config, request.body.is_some())?;
    let mut builder = client.request(method, url).headers(headers);
    if let Some(body) = request.body.as_ref() {
        builder = builder.json(body);
    }

    let wants_pcm = request.body.as_ref()
        .and_then(|body| body.get("response_format"))
        .and_then(Value::as_str) == Some("pcm");
    let receive = async {
        let response = builder.send().await.map_err(|e| format!("Request failed: {e}"))?;
        let status = response.status();
        if !status.is_success() {
            let error = response.text().await.unwrap_or_default();
            return Err(format!("Request failed: {status} {error}"));
        }

        if let Some(channel) = on_audio {
            let mime = response.headers().get(CONTENT_TYPE)
                .and_then(|v| v.to_str().ok()).unwrap_or("")
                .split(';').next().unwrap_or("").trim().to_ascii_lowercase();
            let sse = mime == "text/event-stream";
            let generic_pcm = wants_pcm && mime == "application/octet-stream";
            if sse || generic_pcm || matches!(mime.as_str(), "audio/pcm" | "audio/x-pcm") {
                use base64::{engine::general_purpose::STANDARD, Engine};
                let mut decoder = SseDecoder::new();
                let mut stream = response.bytes_stream();
                let send = |event| channel.send(event).map_err(|e| e.to_string());
                let mut prefix = Vec::new();
                let mut sniff = generic_pcm;
                'audio: while let Some(chunk) = stream.next().await {
                    let chunk = chunk.map_err(|e| e.to_string())?;
                    if sse {
                        for message in decoder.push(&chunk) {
                            if message == "[DONE]" {
                                break 'audio;
                            }
                            let value = serde_json::from_str(&message).map_err(|e| e.to_string())?;
                            send(AiStreamEvent::Chunk(value))?;
                        }
                    } else {
                        // A relay may ignore response_format and return a complete
                        // encoded file or a signed URL with a generic content type.
                        let data = if sniff {
                            prefix.extend_from_slice(&chunk);
                            if prefix.len() < 16 { continue; }
                            sniff = false;
                            if encoded_speech_or_json(&prefix) {
                                while let Some(rest) = stream.next().await {
                                    prefix.extend_from_slice(&rest.map_err(|e| e.to_string())?);
                                }
                                return Ok(prefix);
                            }
                            STANDARD.encode(&prefix)
                        } else {
                            STANDARD.encode(&chunk)
                        };
                        send(AiStreamEvent::Chunk(serde_json::json!({ "audio": data })))?;
                    }
                }
                send(AiStreamEvent::Done)?;
                return Ok(Vec::new());
            }
        }
        // Signed URL responses and encoded files use the existing download/decoder.
        let bytes = response.bytes().await.map_err(|e| e.to_string())?;
        if bytes.is_empty() {
            return Err("Empty binary response".into());
        }
        Ok(bytes.to_vec())
    };

    if let Some(id) = request.request_id {
        let token = manager.register(&id).await;
        let result = tokio::select! {
            _ = token.cancelled() => Err(abort_error()),
            result = receive => result,
        };
        manager.finish(&id).await;
        result
    } else {
        receive.await
    }
}

#[tauri::command]
pub async fn ai_multipart_request(
    request: AiMultipartRequest,
    manager: State<'_, AiRequestManager>,
    app: AppHandle,
) -> Result<Value, String> {
    let client = build_client(&request.config, &app)?;
    let url = build_url(&request.config.base_url, &request.path)?;
    let headers = build_headers(&request.config, false)?;
    let cancellation = if let Some(request_id) = &request.request_id {
        Some(manager.register(request_id).await)
    } else {
        None
    };

    let mut form = Form::new();
    if let Some(fields) = request.fields {
        for (key, value) in fields {
            form = form.text(key, value);
        }
    }

    let mut part = Part::bytes(request.file.bytes).file_name(request.file.file_name);
    if let Some(content_type) = request.file.content_type {
        part = part
            .mime_str(&content_type)
            .map_err(|error| format!("Invalid file content type: {error}"))?;
    }
    form = form.part(request.file_field_name, part);

    let send_future = client.post(url).headers(headers).multipart(form).send();
    let response = if let Some(token) = cancellation {
        tokio::select! {
            _ = token.cancelled() => {
                if let Some(request_id) = &request.request_id {
                    manager.finish(request_id).await;
                }
                return Err(abort_error())
            },
            response = send_future => response.map_err(|error| format!("Request failed: {error}"))?,
        }
    } else {
        send_future
            .await
            .map_err(|error| format!("Request failed: {error}"))?
    };

    let result = read_response_json(response).await;
    if let Some(request_id) = &request.request_id {
        manager.finish(request_id).await;
    }
    result
}

#[tauri::command]
pub async fn ai_chat_completion_stream(
    request: AiStreamRequest,
    on_event: Channel<AiStreamEvent>,
    manager: State<'_, AiRequestManager>,
    app: AppHandle,
) -> Result<(), String> {
    let client = build_client(&request.config, &app)?;
    let url = build_url(&request.config.base_url, "/chat/completions")?;
    let headers = build_headers(&request.config, true)?;
    let cancellation = manager.register(&request.request_id).await;

    let response = tokio::select! {
        _ = cancellation.cancelled() => {
            manager.finish(&request.request_id).await;
            return Err(abort_error());
        }
        response = client
            .post(url)
            .headers(headers)
            .json(&request.body)
            .send() => response.map_err(|error| format!("Request failed: {error}"))?,
    };

    if !response.status().is_success() {
        let status = response.status();
        let error_text = response.text().await.unwrap_or_default();
        manager.finish(&request.request_id).await;
        return Err(format!("Request failed: {status} {error_text}"));
    }

    let mut decoder = SseDecoder::new();
    let mut stream = response.bytes_stream();

    loop {
        let next = tokio::select! {
            _ = cancellation.cancelled() => {
                manager.finish(&request.request_id).await;
                return Err(abort_error());
            }
            item = stream.next() => item,
        };

        let Some(item) = next else {
            break;
        };

        let chunk = item.map_err(|error| format!("Stream read failed: {error}"))?;
        for message in decoder.push(chunk.as_ref()) {
            if message == "[DONE]" {
                let _ = on_event.send(AiStreamEvent::Done);
                manager.finish(&request.request_id).await;
                return Ok(());
            }

            match serde_json::from_str::<Value>(&message) {
                Ok(value) => {
                    let _ = on_event.send(AiStreamEvent::Chunk(value));
                }
                Err(error) => {
                    let _ = on_event.send(AiStreamEvent::Error(format!(
                        "Failed to parse stream chunk: {error}"
                    )));
                    manager.finish(&request.request_id).await;
                    return Err(format!("Failed to parse stream chunk: {error}"));
                }
            }
        }
    }

    let _ = on_event.send(AiStreamEvent::Done);
    manager.finish(&request.request_id).await;
    Ok(())
}

// One stream per dictation. Only PCM frames cross IPC, never arbitrary socket messages.
#[tauri::command]
pub async fn ai_transcribe_append(
    request_id: String,
    audio: String,
    manager: State<'_, AiRequestManager>,
) -> Result<(), String> {
    let tx = manager.dictation.lock().await.get(&request_id).cloned()
        .ok_or("Inactive dictation")?;
    tx.try_send(audio).map_err(|_| "Dictation queue unavailable".to_owned())
}

#[tauri::command]
pub async fn ai_transcribe_stream(
    app: AppHandle,
    manager: State<'_, AiRequestManager>,
    request_id: String,
    config: AiConfigPayload,
    transcription: Value,
    query_mode: String,
    on_event: Channel<Value>,
) -> Result<String, String> {
    let model = transcription["model"].as_str().ok_or("Missing transcription model")?;
    let mut url = build_url(&config.base_url, "realtime")?;
    url.query_pairs_mut().append_pair("intent", "transcription");
    let mut gateway_url = url.clone();
    gateway_url.query_pairs_mut().append_pair("model", model);
    let client = client_builder(&config, &app)?
        .http1_only()
        .redirect(reqwest::redirect::Policy::none())
        .build().map_err(|e| e.to_string())?;
    let headers = build_headers(&config, false)?;
    let token = manager.register(&request_id).await;
    let (tx, mut rx) = mpsc::channel::<String>(128);
    manager.dictation.lock().await.insert(request_id.clone(), tx);
    let run = async {
        use serde_json::json;
        on_event.send(json!({"type":"ready"})).map_err(|e| e.to_string())?;
        let connect = async {
            let handshake = |target: Url| client.get(target).headers(headers.clone()).upgrade().send();
            let target = if query_mode == "model" { gateway_url.clone() } else { url };
            let mut response = handshake(target).await.map_err(|e| e.to_string())?;
            // Some relays route by model before the session.update message arrives.
            if query_mode == "auto" && matches!(response.status().as_u16(), 400 | 422) {
                response = handshake(gateway_url).await.map_err(|e| e.to_string())?;
            }
            if response.status() != reqwest::StatusCode::SWITCHING_PROTOCOLS {
                return Err(format!("Realtime handshake failed: {}", response.status()));
            }
            response.into_websocket().await.map_err(|e| e.to_string())
        };
        let mut socket = tokio::time::timeout(std::time::Duration::from_secs(10), connect)
            .await.map_err(|_| "Dictation connection timed out")??;
        let session = json!({
            "type": "session.update",
            "session": {"type":"transcription","audio":{"input":{
                "format":{"type":"audio/pcm","rate":24000},
                "transcription":transcription, "turn_detection":null
            }}}
        });
        socket.send(Message::Text(session.to_string())).await.map_err(|e| e.to_string())?;
        let mut committed = false;
        loop {
            tokio::select! {
                Some(audio) = rx.recv(), if !committed => {
                    committed = audio.is_empty();
                    let frame = if committed {
                        json!({"type":"input_audio_buffer.commit"})
                    } else {
                        json!({"type":"input_audio_buffer.append","audio":audio})
                    };
                    socket.send(Message::Text(frame.to_string())).await.map_err(|e| e.to_string())?;
                }
                incoming = socket.next() => {
                    let message = incoming.ok_or("Dictation disconnected")?.map_err(|e| e.to_string())?;
                    let Message::Text(text) = message else { continue };
                    let event: Value = serde_json::from_str(&text).map_err(|e| e.to_string())?;
                    match event["type"].as_str() {
                        Some("conversation.item.input_audio_transcription.delta") => {
                            on_event.send(json!({"type":"delta","text":event["delta"]}))
                                .map_err(|e| e.to_string())?;
                        }
                        Some("conversation.item.input_audio_transcription.completed") if committed => {
                            return event["transcript"].as_str().map(str::to_owned)
                                .ok_or_else(|| "Missing transcript".to_owned());
                        }
                        Some("error" | "conversation.item.input_audio_transcription.failed") => {
                            return Err("Realtime transcription failed".to_owned());
                        }
                        _ => {}
                    }
                }
            }
        }
    };
    let result = tokio::select! {
        _ = token.cancelled() => Err("Dictation cancelled".to_owned()),
        _ = tokio::time::sleep(std::time::Duration::from_secs(1800)) => Err("Dictation timed out".to_owned()),
        result = run => result,
    };
    manager.dictation.lock().await.remove(&request_id);
    manager.finish(&request_id).await;
    result
}

#[tauri::command]
pub async fn cancel_ai_request(
    request_id: String,
    manager: State<'_, AiRequestManager>,
) -> Result<bool, String> {
    Ok(manager.cancel(&request_id).await)
}

#[cfg(test)]
mod tests {
    use super::SseDecoder;

    #[test]
    fn parses_split_sse_chunks() {
        let mut decoder = SseDecoder::new();
        let first = decoder.push(br#"data: {"id":"1"}"#);
        assert!(first.is_empty());

        let second = decoder.push(b"\n\ndata: [DONE]\n\n");
        assert_eq!(
            second,
            vec![r#"{"id":"1"}"#.to_string(), "[DONE]".to_string()]
        );
    }

    #[test]
    fn parses_multiline_sse_messages() {
        let mut decoder = SseDecoder::new();
        let messages = decoder.push(b"data: hello\r\ndata: world\r\n\r\n");
        assert_eq!(messages, vec!["hello\nworld".to_string()]);
    }
}
