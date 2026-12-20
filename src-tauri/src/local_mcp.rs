use axum::{
    extract::{DefaultBodyLimit, State},
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::post,
    Json, Router,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, VecDeque},
    net::{IpAddr, Ipv4Addr, SocketAddr},
    sync::{
        atomic::{AtomicBool, AtomicU16, Ordering},
        Mutex,
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Emitter, Manager, State as TauriState};
use tauri_plugin_store::StoreExt;
use tokio::sync::oneshot;
use uuid::Uuid;

pub const LOCAL_MCP_PORT: u16 = 37_422;
const STORE_PATH: &str = "local-mcp.json";
const STORE_ENABLED_KEY: &str = "enabled";
const STORE_CONNECTIONS_KEY: &str = "connections";
const STORE_PORT_KEY: &str = "port";
const STORE_HOST_KEY: &str = "host";
const MAX_BODY_BYTES: usize = 2 * 1024 * 1024;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(120);
const RATE_LIMIT_WINDOW_MS: u64 = 60_000;
const RATE_LIMIT_REQUESTS: usize = 240;
const MCP_PROTOCOL_VERSION: &str = "2025-06-18";

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalMcpConnection {
    pub id: String,
    pub name: String,
    pub token_hash: String,
    #[serde(default = "legacy_permission")]
    pub permission: String,
    #[serde(default)]
    pub folder: Option<String>,
    #[serde(default)]
    pub expires_at: Option<u64>,
    #[serde(default)]
    pub workspace: Option<String>,
    #[serde(default)]
    pub activity: VecDeque<(u64, String)>,
    pub created_at: u64,
    pub last_used_at: u64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalMcpConnectionView {
    pub permission: String,
    pub folder: Option<String>,
    pub expires_at: Option<u64>,
    pub workspace: Option<String>,
    pub activity: VecDeque<(u64, String)>,
    pub id: String,
    pub name: String,
    pub created_at: u64,
    pub last_used_at: u64,
}

impl From<&LocalMcpConnection> for LocalMcpConnectionView {
    fn from(value: &LocalMcpConnection) -> Self {
        Self {
            permission: value.permission.clone(),
            folder: value.folder.clone(),
            expires_at: value.expires_at,
            workspace: value.workspace.clone(),
            activity: value.activity.clone(),
            id: value.id.clone(),
            name: value.name.clone(),
            created_at: value.created_at,
            last_used_at: value.last_used_at,
        }
    }
}

type PendingRequest = oneshot::Sender<Result<Value, BridgeError>>;

pub struct LocalMcpState {
    app: Mutex<Option<AppHandle>>,
    enabled: AtomicBool,
    ready: AtomicBool,
    port: AtomicU16,
    host: Mutex<IpAddr>,
    server_error: Mutex<Option<String>>,
    lifecycle: tokio::sync::Mutex<()>,
    server_shutdown: Mutex<Option<ServerShutdown>>,
    connections: Mutex<Vec<LocalMcpConnection>>,
    pending: Mutex<HashMap<String, PendingRequest>>,
    rate_limits: Mutex<HashMap<String, VecDeque<u64>>>,
}

impl LocalMcpState {
    pub fn new() -> Self {
        Self {
            app: Mutex::new(None),
            enabled: AtomicBool::new(false),
            ready: AtomicBool::new(false),
            port: AtomicU16::new(LOCAL_MCP_PORT),
            host: Mutex::new(IpAddr::V4(Ipv4Addr::LOCALHOST)),
            server_error: Mutex::new(None),
            lifecycle: tokio::sync::Mutex::new(()),
            server_shutdown: Mutex::new(None),
            connections: Mutex::new(Vec::new()),
            pending: Mutex::new(HashMap::new()),
            rate_limits: Mutex::new(HashMap::new()),
        }
    }

    fn host(&self) -> Result<IpAddr, String> {
        self.host
            .lock()
            .map(|host| *host)
            .map_err(|_| "Local MCP state is unavailable".to_string())
    }

    fn app(&self) -> Result<AppHandle, ApiError> {
        self.app
            .lock()
            .map_err(|_| ApiError::internal("Local MCP state is unavailable"))?
            .clone()
            .ok_or_else(|| ApiError::unavailable("NoteGen is starting"))
    }

    fn persist_connections(&self) -> Result<(), String> {
        let app = self
            .app
            .lock()
            .map_err(|_| "Local MCP state is unavailable".to_string())?
            .clone()
            .ok_or_else(|| "NoteGen is starting".to_string())?;
        let connections = self
            .connections
            .lock()
            .map_err(|_| "Local MCP connections are unavailable".to_string())?
            .clone();
        let store = app.store(STORE_PATH).map_err(|error| error.to_string())?;
        store.set(STORE_CONNECTIONS_KEY, json!(connections));
        store.save().map_err(|error| error.to_string())
    }

    fn persist_enabled(&self, enabled: bool) -> Result<(), String> {
        let app = self
            .app
            .lock()
            .map_err(|_| "Local MCP state is unavailable".to_string())?
            .clone()
            .ok_or_else(|| "NoteGen is starting".to_string())?;
        let store = app.store(STORE_PATH).map_err(|error| error.to_string())?;
        store.set(STORE_ENABLED_KEY, json!(enabled));
        store.save().map_err(|error| error.to_string())
    }

    fn persist_port(&self, port: u16) -> Result<(), String> {
        let app = self
            .app
            .lock()
            .map_err(|_| "Local MCP state is unavailable".to_string())?
            .clone()
            .ok_or_else(|| "NoteGen is starting".to_string())?;
        let store = app.store(STORE_PATH).map_err(|error| error.to_string())?;
        store.set(STORE_PORT_KEY, json!(port));
        store.save().map_err(|error| error.to_string())
    }

    fn persist_host(&self, host: IpAddr) -> Result<(), String> {
        let app = self
            .app
            .lock()
            .map_err(|_| "Local MCP state is unavailable".to_string())?
            .clone()
            .ok_or_else(|| "NoteGen is starting".to_string())?;
        let store = app.store(STORE_PATH).map_err(|error| error.to_string())?;
        let previous = self.host()?;
        store.set(STORE_HOST_KEY, json!(host.to_string()));
        store.save().map_err(|error| {
            store.set(STORE_HOST_KEY, json!(previous.to_string()));
            error.to_string()
        })
    }
}

#[derive(Clone)]
struct HttpState {
    app: AppHandle,
}

#[derive(Debug)]
struct ApiError {
    status: StatusCode,
    code: &'static str,
    message: String,
}

impl ApiError {
    fn unauthorized(message: impl Into<String>) -> Self {
        Self {
            status: StatusCode::UNAUTHORIZED,
            code: "unauthorized",
            message: message.into(),
        }
    }

    fn unavailable(message: impl Into<String>) -> Self {
        Self {
            status: StatusCode::SERVICE_UNAVAILABLE,
            code: "unavailable",
            message: message.into(),
        }
    }

    fn rate_limited(message: impl Into<String>) -> Self {
        Self {
            status: StatusCode::TOO_MANY_REQUESTS,
            code: "rate_limited",
            message: message.into(),
        }
    }

    fn internal(message: impl Into<String>) -> Self {
        Self {
            status: StatusCode::INTERNAL_SERVER_ERROR,
            code: "internal_error",
            message: message.into(),
        }
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (
            self.status,
            Json(json!({
                "jsonrpc": "2.0",
                "id": Value::Null,
                "error": {
                    "code": -32000,
                    "message": self.message,
                    "data": { "code": self.code },
                }
            })),
        )
            .into_response()
    }
}

#[derive(Clone, Debug)]
struct BridgeError {
    code: String,
    message: String,
    data: Option<Value>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolveLocalMcpRequest {
    request_id: String,
    result: Option<Value>,
    error: Option<ResolveLocalMcpError>,
}

#[derive(Debug, Deserialize)]
struct ResolveLocalMcpError {
    code: String,
    message: String,
    data: Option<Value>,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn hash_value(value: &str) -> String {
    hex::encode(Sha256::digest(value.as_bytes()))
}

fn create_token() -> String {
    let mut token_bytes = [0_u8; 32];
    token_bytes[..16].copy_from_slice(Uuid::new_v4().as_bytes());
    token_bytes[16..].copy_from_slice(Uuid::new_v4().as_bytes());
    URL_SAFE_NO_PAD.encode(token_bytes)
}

fn normalize_connection_name(name: &str) -> Result<String, String> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 80 {
        return Err("Connection name must contain between 1 and 80 characters".to_string());
    }
    Ok(name.to_string())
}

fn check_rate_limit(state: &LocalMcpState, connection_id: &str) -> Result<(), ApiError> {
    let now = now_ms();
    let cutoff = now.saturating_sub(RATE_LIMIT_WINDOW_MS);
    let mut limits = state
        .rate_limits
        .lock()
        .map_err(|_| ApiError::internal("Rate limit state is unavailable"))?;
    let requests = limits.entry(connection_id.to_string()).or_default();
    while requests
        .front()
        .is_some_and(|timestamp| *timestamp < cutoff)
    {
        requests.pop_front();
    }
    if requests.len() >= RATE_LIMIT_REQUESTS {
        return Err(ApiError::rate_limited("Too many local MCP requests"));
    }
    requests.push_back(now);
    Ok(())
}

fn bearer_token(headers: &HeaderMap) -> Result<&str, ApiError> {
    let value = headers
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .ok_or_else(|| ApiError::unauthorized("Authorization bearer token is required"))?;
    value
        .strip_prefix("Bearer ")
        .filter(|token| !token.is_empty())
        .ok_or_else(|| ApiError::unauthorized("Authorization bearer token is invalid"))
}

fn legacy_permission() -> String {
    "full".into()
}

fn permitted(connection: &LocalMcpConnection, name: &str) -> bool {
    if connection.folder.is_some() && !name.starts_with("note_") {
        return false;
    }
    match connection.permission.as_str() {
        "full" => true,
        "write" => {
            matches!(
                name,
                "note_create"
                    | "note_update"
                    | "note_append"
                    | "note_patch"
                    | "note_copy"
                    | "record_create"
                    | "record_update"
                    | "conversation_create"
                    | "conversation_append"
                    | "canvas_create"
                    | "canvas_create_diagram"
            ) || read_only(name)
        }
        "read" => read_only(name),
        _ => false,
    }
}

fn read_only(name: &str) -> bool {
    matches!(
        name,
        "notegen_get_context"
            | "notegen_search"
            | "notegen_read_sources"
            | "note_list"
            | "note_read"
            | "note_get_document_map"
            | "tag_list"
            | "record_list"
            | "conversation_list"
            | "conversation_read"
            | "canvas_list"
            | "canvas_read"
    )
}

fn authorize(state: &LocalMcpState, headers: &HeaderMap) -> Result<LocalMcpConnection, ApiError> {
    if !state.enabled.load(Ordering::Relaxed) {
        return Err(ApiError::unavailable("Local MCP server is disabled"));
    }
    // Native clients omit Origin. Browser origins are not authorized for this endpoint.
    if headers.contains_key(header::ORIGIN) {
        return Err(ApiError::unauthorized("Browser origins are not allowed"));
    }
    let token_hash = hash_value(bearer_token(headers)?);
    let mut connections = state
        .connections
        .lock()
        .map_err(|_| ApiError::internal("Local MCP connections are unavailable"))?;
    let connection = connections
        .iter_mut()
        .find(|connection| connection.token_hash == token_hash)
        .ok_or_else(|| ApiError::unauthorized("Local MCP token is invalid or revoked"))?;
    if connection
        .expires_at
        .is_some_and(|expires| expires <= now_ms())
    {
        return Err(ApiError::unauthorized("Local MCP token expired"));
    }
    check_rate_limit(state, &connection.id)?;
    connection.last_used_at = now_ms();
    let connection = connection.clone();
    drop(connections);
    Ok(connection)
}

fn read_annotations() -> Value {
    json!({
        "readOnlyHint": true,
        "destructiveHint": false,
        "idempotentHint": true,
        "openWorldHint": false,
    })
}

fn write_annotations(idempotent: bool) -> Value {
    json!({
        "readOnlyHint": false,
        "destructiveHint": false,
        "idempotentHint": idempotent,
        "openWorldHint": false,
    })
}

fn tool_definitions() -> Vec<Value> {
    let empty = json!({ "type": "object", "properties": {}, "additionalProperties": false });
    vec![
        json!({
            "name": "notegen_get_context",
            "description": "Get the current NoteGen workspace and live editor context. Connections follow the workspace currently open in NoteGen.",
            "inputSchema": empty,
            "annotations": read_annotations(),
        }),
        json!({
            "name": "notegen_search",
            "description": "Search NoteGen articles, records, and canvases. Results are candidates; use notegen_read_sources to read the sources you need.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "query": { "type": "string" },
                    "mode": { "type": "string", "enum": ["rag", "keyword"] },
                    "sourceTypes": { "type": "array", "items": { "type": "string", "enum": ["article", "record", "canvas"] } },
                    "sourceMode": { "type": "string", "enum": ["prefer", "only"] },
                    "folderPath": { "type": "string" },
                    "tagId": { "type": "integer", "minimum": 1 },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 50 }
                },
                "required": ["query"],
                "additionalProperties": false
            },
            "annotations": read_annotations(),
        }),
        json!({
            "name": "notegen_read_sources",
            "description": "Read full content or the next page for candidates returned by notegen_search.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "requests": {
                        "type": "array",
                        "minItems": 1,
                        "items": {
                            "type": "object",
                            "properties": { "sourceKey": { "type": "string" }, "cursor": { "type": "string" } },
                            "required": ["sourceKey"],
                            "additionalProperties": false
                        }
                    }
                },
                "required": ["requests"],
                "additionalProperties": false
            },
            "annotations": read_annotations(),
        }),
        json!({
            "name": "note_list",
            "description": "List Markdown files in the current NoteGen workspace, optionally restricted to a folder.",
            "inputSchema": {
                "type": "object",
                "properties": { "folderPath": { "type": "string" }, "recursive": { "type": "boolean", "default": true } },
                "additionalProperties": false
            },
            "annotations": read_annotations(),
        }),
        json!({
            "name": "note_read",
            "description": "Read a Markdown note, including unsaved content when it is active in the editor. Returns an opaque revision required by content-writing tools.",
            "inputSchema": {
                "type": "object",
                "properties": { "filePath": { "type": "string" } },
                "required": ["filePath"],
                "additionalProperties": false
            },
            "annotations": read_annotations(),
        }),
        json!({
            "name": "note_get_document_map",
            "description": "Read a note's headings, line ranges, and frontmatter keys for precise edits.",
            "inputSchema": {
                "type": "object",
                "properties": { "filePath": { "type": "string" } },
                "required": ["filePath"],
                "additionalProperties": false
            },
            "annotations": read_annotations(),
        }),
        json!({
            "name": "note_create",
            "description": "Create a new Markdown note. Existing files are never overwritten.",
            "inputSchema": {
                "type": "object",
                "properties": { "filePath": { "type": "string" }, "content": { "type": "string" } },
                "required": ["filePath", "content"],
                "additionalProperties": false
            },
            "annotations": write_annotations(false),
        }),
        json!({
            "name": "note_update",
            "description": "Replace a Markdown note's complete content when expectedRevision still matches.",
            "inputSchema": {
                "type": "object",
                "properties": { "filePath": { "type": "string" }, "content": { "type": "string" }, "expectedRevision": { "type": "string" } },
                "required": ["filePath", "content", "expectedRevision"],
                "additionalProperties": false
            },
            "annotations": write_annotations(true),
        }),
        json!({
            "name": "note_append",
            "description": "Append Markdown to a note when expectedRevision still matches.",
            "inputSchema": {
                "type": "object",
                "properties": { "filePath": { "type": "string" }, "content": { "type": "string" }, "expectedRevision": { "type": "string" } },
                "required": ["filePath", "content", "expectedRevision"],
                "additionalProperties": false
            },
            "annotations": write_annotations(false),
        }),
        json!({
            "name": "note_patch",
            "description": "Apply non-overlapping line replacements or insertions to a Markdown note when expectedRevision still matches. All line numbers refer to the original content.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "filePath": { "type": "string" },
                    "expectedRevision": { "type": "string" },
                    "operations": {
                        "type": "array",
                        "minItems": 1,
                        "items": {
                            "type": "object",
                            "properties": {
                                "type": { "type": "string", "enum": ["replace_lines", "insert_before_line", "insert_after_line"] },
                                "startLine": { "type": "integer", "minimum": 1 },
                                "endLine": { "type": "integer", "minimum": 1 },
                                "line": { "type": "integer", "minimum": 1 },
                                "content": { "type": "string" }
                            },
                            "required": ["type", "content"],
                            "additionalProperties": false
                        }
                    }
                },
                "required": ["filePath", "expectedRevision", "operations"],
                "additionalProperties": false
            },
            "annotations": write_annotations(false),
        }),
        json!({
            "name": "note_copy",
            "description": "Copy a Markdown note to another folder, optionally with a new name.",
            "inputSchema": {
                "type": "object",
                "properties": { "filePath": { "type": "string" }, "targetFolderPath": { "type": "string" }, "newName": { "type": "string" } },
                "required": ["filePath"],
                "additionalProperties": false
            },
            "annotations": write_annotations(false),
        }),
        json!({
            "name": "note_move",
            "description": "Move a Markdown note to an existing folder.",
            "inputSchema": {
                "type": "object",
                "properties": { "filePath": { "type": "string" }, "targetFolderPath": { "type": "string" } },
                "required": ["filePath", "targetFolderPath"],
                "additionalProperties": false
            },
            "annotations": write_annotations(false),
        }),
        json!({
            "name": "note_rename",
            "description": "Rename a Markdown note without changing its folder.",
            "inputSchema": {
                "type": "object",
                "properties": { "filePath": { "type": "string" }, "newName": { "type": "string" } },
                "required": ["filePath", "newName"],
                "additionalProperties": false
            },
            "annotations": write_annotations(false),
        }),
        json!({
            "name": "note_delete",
            "description": "Move a Markdown note to the operating system trash and update NoteGen state.",
            "inputSchema": {
                "type": "object",
                "properties": { "filePath": { "type": "string" } },
                "required": ["filePath"],
                "additionalProperties": false
            },
            "annotations": {
                "readOnlyHint": false,
                "destructiveHint": true,
                "idempotentHint": true,
                "openWorldHint": false
            },
        }),
        json!({
            "name": "note_open",
            "description": "Open an existing Markdown note in the NoteGen editor.",
            "inputSchema": {
                "type": "object",
                "properties": { "filePath": { "type": "string" } },
                "required": ["filePath"],
                "additionalProperties": false
            },
            "annotations": read_annotations(),
        }),
        json!({
            "name": "tag_list",
            "description": "List NoteGen record tags.",
            "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false },
            "annotations": read_annotations(),
        }),
        json!({
            "name": "record_list", "description": "List NoteGen records, optionally filtered by tag.",
            "inputSchema": { "type": "object", "properties": { "tagId": { "type": "integer", "minimum": 1 }, "includeDeleted": { "type": "boolean", "default": false } }, "additionalProperties": false },
            "annotations": read_annotations(),
        }),
        json!({
            "name": "record_create", "description": "Create a NoteGen record and update its knowledge index.",
            "inputSchema": { "type": "object", "properties": { "tagId": { "type": "integer", "minimum": 1 }, "type": { "type": "string", "enum": ["scan", "text", "image", "link", "file", "recording", "todo"], "default": "text" }, "content": { "type": "string" }, "description": { "type": "string" }, "url": { "type": "string" } }, "required": ["tagId"], "additionalProperties": false },
            "annotations": write_annotations(false),
        }),
        json!({
            "name": "record_update", "description": "Update an existing NoteGen record.",
            "inputSchema": { "type": "object", "properties": { "id": { "type": "integer", "minimum": 1 }, "tagId": { "type": "integer", "minimum": 1 }, "content": { "type": "string" }, "description": { "type": "string" }, "url": { "type": "string" } }, "required": ["id"], "additionalProperties": false },
            "annotations": write_annotations(true),
        }),
        json!({
            "name": "record_delete", "description": "Move a NoteGen record to its trash.",
            "inputSchema": { "type": "object", "properties": { "id": { "type": "integer", "minimum": 1 } }, "required": ["id"], "additionalProperties": false },
            "annotations": { "readOnlyHint": false, "destructiveHint": true, "idempotentHint": true, "openWorldHint": false },
        }),
        json!({
            "name": "record_restore", "description": "Restore a NoteGen record from its trash.",
            "inputSchema": { "type": "object", "properties": { "id": { "type": "integer", "minimum": 1 } }, "required": ["id"], "additionalProperties": false },
            "annotations": write_annotations(false),
        }),
        json!({
            "name": "conversation_list", "description": "List unarchived NoteGen conversations by default. Set archived to true to list only archived conversations.",
            "inputSchema": { "type": "object", "properties": { "archived": { "type": "boolean", "default": false } }, "additionalProperties": false }, "annotations": read_annotations(),
        }),
        json!({
            "name": "conversation_read", "description": "Read a NoteGen conversation, its archive status and a page of its messages. Reading an archived conversation keeps it archived.",
            "inputSchema": { "type": "object", "properties": { "id": { "type": "integer", "minimum": 1 }, "offset": { "type": "integer", "minimum": 0 }, "limit": { "type": "integer", "minimum": 1, "maximum": 200 } }, "required": ["id"], "additionalProperties": false },
            "annotations": read_annotations(),
        }),
        json!({
            "name": "conversation_create", "description": "Create a NoteGen conversation.",
            "inputSchema": { "type": "object", "properties": { "title": { "type": "string" } }, "required": ["title"], "additionalProperties": false }, "annotations": write_annotations(false),
        }),
        json!({
            "name": "conversation_append", "description": "Append a user or assistant message to an unarchived NoteGen conversation. Restore archived conversations with conversation_restore first. The system alias is accepted for compatibility.",
            "inputSchema": { "type": "object", "properties": { "id": { "type": "integer", "minimum": 1 }, "role": { "type": "string", "enum": ["user", "assistant", "system"] }, "content": { "type": "string" } }, "required": ["id", "role", "content"], "additionalProperties": false }, "annotations": write_annotations(false),
        }),
        json!({
            "name": "conversation_rename", "description": "Rename a NoteGen conversation.",
            "inputSchema": { "type": "object", "properties": { "id": { "type": "integer", "minimum": 1 }, "title": { "type": "string" } }, "required": ["id", "title"], "additionalProperties": false }, "annotations": write_annotations(true),
        }),
        json!({
            "name": "conversation_open", "description": "Open a NoteGen conversation for viewing in the app and report its archive status. Archived conversations stay archived.",
            "inputSchema": { "type": "object", "properties": { "id": { "type": "integer", "minimum": 1 } }, "required": ["id"], "additionalProperties": false }, "annotations": read_annotations(),
        }),
        json!({
            "name": "conversation_archive", "description": "Move a NoteGen conversation to the archive, keeping its messages. Use conversation_restore to bring it back.",
            "inputSchema": { "type": "object", "properties": { "id": { "type": "integer", "minimum": 1 } }, "required": ["id"], "additionalProperties": false },
            "annotations": write_annotations(true),
        }),
        json!({
            "name": "conversation_restore", "description": "Restore an archived NoteGen conversation to the regular history list.",
            "inputSchema": { "type": "object", "properties": { "id": { "type": "integer", "minimum": 1 } }, "required": ["id"], "additionalProperties": false },
            "annotations": write_annotations(true),
        }),
        json!({
            "name": "canvas_list", "description": "List NoteGen canvas projects.",
            "inputSchema": { "type": "object", "properties": { "includeDeleted": { "type": "boolean", "default": false } }, "additionalProperties": false }, "annotations": read_annotations(),
        }),
        json!({
            "name": "canvas_create", "description": "Create a NoteGen native canvas.",
            "inputSchema": { "type": "object", "properties": { "title": { "type": "string" }, "canvasType": { "type": "string", "enum": ["blank", "flowchart", "mindmap", "timeline", "quadrant", "kanban", "swot"], "default": "blank" } }, "required": ["title"], "additionalProperties": false }, "annotations": write_annotations(false),
        }),
        json!({
            "name": "canvas_read", "description": "Read a NoteGen canvas including nodes, edges, positions, and settings.",
            "inputSchema": { "type": "object", "properties": { "canvasId": { "type": "string" } }, "required": ["canvasId"], "additionalProperties": false }, "annotations": read_annotations(),
        }),
        json!({
            "name": "canvas_open", "description": "Open a canvas in the NoteGen interface.",
            "inputSchema": { "type": "object", "properties": { "canvasId": { "type": "string" } }, "required": ["canvasId"], "additionalProperties": false }, "annotations": read_annotations(),
        }),
        json!({
            "name": "canvas_create_diagram", "description": "Create a complete diagram on a NoteGen canvas from named nodes and edges.",
            "inputSchema": { "type": "object", "properties": { "canvasId": { "type": "string" }, "replaceExisting": { "type": "boolean" }, "nodes": { "type": "array", "minItems": 1, "items": { "type": "object", "properties": { "id": { "type": "string" }, "nodeType": { "type": "string" }, "label": { "type": "string" }, "description": { "type": "string" }, "x": { "type": "number" }, "y": { "type": "number" } }, "required": ["id", "nodeType", "label", "x", "y"], "additionalProperties": false } }, "edges": { "type": "array", "items": { "type": "object", "properties": { "id": { "type": "string" }, "source": { "type": "string" }, "target": { "type": "string" }, "label": { "type": "string" } }, "required": ["id", "source", "target"], "additionalProperties": false } } }, "required": ["canvasId", "replaceExisting", "nodes", "edges"], "additionalProperties": false }, "annotations": write_annotations(true),
        }),
        json!({
            "name": "canvas_apply_operations", "description": "Incrementally add, update, move, or delete nodes and edges on a NoteGen canvas.",
            "inputSchema": { "type": "object", "properties": { "canvasId": { "type": "string" }, "operations": { "type": "array", "minItems": 1, "items": { "type": "object", "properties": { "type": { "type": "string", "enum": ["add_node", "update_node", "delete_node", "add_edge", "delete_edge", "clear"] }, "id": { "type": "string" }, "nodeType": { "type": "string" }, "label": { "type": "string" }, "description": { "type": "string" }, "x": { "type": "number" }, "y": { "type": "number" }, "source": { "type": "string" }, "target": { "type": "string" } }, "required": ["type"], "additionalProperties": false } } }, "required": ["canvasId", "operations"], "additionalProperties": false }, "annotations": write_annotations(false),
        }),
        json!({
            "name": "canvas_rename", "description": "Rename a NoteGen canvas.",
            "inputSchema": { "type": "object", "properties": { "canvasId": { "type": "string" }, "title": { "type": "string" } }, "required": ["canvasId", "title"], "additionalProperties": false }, "annotations": write_annotations(true),
        }),
        json!({
            "name": "canvas_delete", "description": "Move a NoteGen canvas to its trash.",
            "inputSchema": { "type": "object", "properties": { "canvasId": { "type": "string" } }, "required": ["canvasId"], "additionalProperties": false },
            "annotations": { "readOnlyHint": false, "destructiveHint": true, "idempotentHint": true, "openWorldHint": false },
        }),
        json!({
            "name": "canvas_restore", "description": "Restore a NoteGen canvas from its trash.",
            "inputSchema": { "type": "object", "properties": { "canvasId": { "type": "string" } }, "required": ["canvasId"], "additionalProperties": false }, "annotations": write_annotations(false),
        }),
    ]
}

fn tool_exists(name: &str) -> bool {
    tool_definitions()
        .iter()
        .any(|tool| tool.get("name").and_then(Value::as_str) == Some(name))
}

fn jsonrpc_result(id: Value, result: Value) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "result": result })
}

fn jsonrpc_error(id: Value, code: i64, message: impl Into<String>, data: Option<Value>) -> Value {
    let mut error = json!({ "code": code, "message": message.into() });
    if let Some(data) = data {
        error["data"] = data;
    }
    json!({ "jsonrpc": "2.0", "id": id, "error": error })
}

async fn request_frontend(
    state: &LocalMcpState,
    connection: &LocalMcpConnection,
    tool_name: &str,
    arguments: Value,
) -> Result<Value, BridgeError> {
    if !state.ready.load(Ordering::Relaxed) {
        return Err(BridgeError {
            code: "not_ready".to_string(),
            message: "NoteGen is still initializing".to_string(),
            data: None,
        });
    }
    let request_id = Uuid::new_v4().to_string();
    let (sender, receiver) = oneshot::channel();
    state
        .pending
        .lock()
        .map_err(|_| BridgeError {
            code: "bridge_unavailable".to_string(),
            message: "Local MCP bridge state is unavailable".to_string(),
            data: None,
        })?
        .insert(request_id.clone(), sender);
    let emit_result = state
        .app()
        .map_err(|error| BridgeError {
            code: error.code.to_string(),
            message: error.message,
            data: None,
        })?
        .emit(
            "local-mcp://request",
            json!({
                "requestId": request_id,
                "connection": LocalMcpConnectionView::from(connection),
                "toolName": tool_name,
                "arguments": arguments,
            }),
        );
    if let Err(error) = emit_result {
        if let Ok(mut pending) = state.pending.lock() {
            pending.remove(&request_id);
        }
        return Err(BridgeError {
            code: "bridge_emit_failed".to_string(),
            message: error.to_string(),
            data: None,
        });
    }
    match tokio::time::timeout(REQUEST_TIMEOUT, receiver).await {
        Ok(Ok(result)) => result,
        Ok(Err(_)) => Err(BridgeError {
            code: "bridge_closed".to_string(),
            message: "Local MCP bridge closed unexpectedly".to_string(),
            data: None,
        }),
        Err(_) => {
            if let Ok(mut pending) = state.pending.lock() {
                pending.remove(&request_id);
            }
            Err(BridgeError {
                code: "request_timeout".to_string(),
                message: "NoteGen did not respond within 120 seconds".to_string(),
                data: None,
            })
        }
    }
}

async fn handle_mcp(
    State(http): State<HttpState>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Result<Response, ApiError> {
    let state = http.app.state::<LocalMcpState>();
    let connection = authorize(&state, &headers)?;
    let id = body.get("id").cloned().unwrap_or(Value::Null);
    let method = body.get("method").and_then(Value::as_str).unwrap_or("");

    if body["jsonrpc"] != "2.0" || method.is_empty() {
        return Ok(Json(jsonrpc_error(id, -32600, "Invalid request", None)).into_response());
    }
    if id.is_null() || method.starts_with("notifications/") {
        return Ok(StatusCode::ACCEPTED.into_response());
    }

    let instructions = if let Some(folder) = &connection.folder {
        format!("Only note tools under {folder} are available. Start with note_list. Use note_read and pass expectedRevision when editing.")
    } else {
        "Only use the tools returned by tools/list. For knowledge retrieval, call notegen_search and then notegen_read_sources. Before editing, use note_read and pass its revision as expectedRevision. Prefer note_patch for localized edits. Resolve paths and IDs before use. Require explicit user intent before moving, deleting or replacing content.".to_string()
    };
    let response = match method {
        "initialize" => jsonrpc_result(
            id,
            json!({
                "protocolVersion": MCP_PROTOCOL_VERSION,
                "capabilities": { "tools": { "listChanged": false } },
                "serverInfo": {
                    "name": "notegen",
                    "title": "NoteGen Local MCP",
                    "version": http.app.package_info().version.to_string(),
                },
                "instructions": instructions
            }),
        ),
        "ping" => jsonrpc_result(id, json!({})),
        "tools/list" => jsonrpc_result(
            id,
            json!({ "tools": tool_definitions().into_iter().filter(|tool| permitted(&connection, tool["name"].as_str().unwrap_or(""))).collect::<Vec<_>>() }),
        ),
        "tools/call" => {
            let params = body.get("params").cloned().unwrap_or_else(|| json!({}));
            let name = params.get("name").and_then(Value::as_str).unwrap_or("");
            if name == "conversation_delete" {
                jsonrpc_error(
                    id,
                    -32602,
                    "conversation_delete was removed. Use conversation_archive to archive a conversation and conversation_restore to recover it.",
                    Some(json!({ "code": "tool_removed" })),
                )
            } else if !tool_exists(name) {
                jsonrpc_error(
                    id,
                    -32602,
                    format!("Unknown NoteGen tool: {name}"),
                    Some(json!({ "code": "unknown_tool" })),
                )
            } else if !permitted(&connection, name) {
                jsonrpc_error(id, -32003, "Access denied for this client", None)
            } else {
                {
                    let mut connections = state
                        .connections
                        .lock()
                        .map_err(|_| ApiError::internal("Connection state unavailable"))?;
                    let client = connections
                        .iter_mut()
                        .find(|c| c.token_hash == connection.token_hash)
                        .ok_or_else(|| ApiError::unauthorized("Connection revoked"))?;
                    client.activity.push_front((now_ms(), name.to_string()));
                    client.activity.truncate(20);
                }
                state.persist_connections().map_err(ApiError::internal)?;
                let arguments = params
                    .get("arguments")
                    .cloned()
                    .unwrap_or_else(|| json!({}));
                match request_frontend(&state, &connection, name, arguments).await {
                    Ok(result) => jsonrpc_result(id, result),
                    Err(error) => jsonrpc_error(
                        id,
                        -32002,
                        error.message,
                        Some(json!({ "code": error.code, "details": error.data })),
                    ),
                }
            }
        }
        _ => jsonrpc_error(id, -32601, format!("Method not found: {method}"), None),
    };

    Ok(Json(response).into_response())
}

struct ServerShutdown {
    stop: oneshot::Sender<()>,
    released: oneshot::Receiver<()>,
}

// Axum 释放监听端口后仍会等待在途请求。按字段顺序析构，确保先关闭 socket 再通知。
trait Socket: tokio::io::AsyncRead + tokio::io::AsyncWrite + Send + Unpin {}
impl<T: tokio::io::AsyncRead + tokio::io::AsyncWrite + Send + Unpin> Socket for T {}

fn tls_acceptor(paths: &Value) -> Result<Option<tokio_rustls::TlsAcceptor>, String> {
    use tokio_rustls::rustls::{
        self,
        pki_types::{pem::PemObject, CertificateDer, PrivateKeyDer},
    };
    if paths.is_null() {
        return Ok(None);
    }
    let cert = paths["cert"].as_str().ok_or("Missing certificate")?;
    let key = paths["key"].as_str().ok_or("Missing key")?;
    let chain = CertificateDer::pem_file_iter(cert)
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    let key = PrivateKeyDer::from_pem_file(key).map_err(|e| e.to_string())?;
    let config = rustls::ServerConfig::builder_with_provider(
        rustls::crypto::aws_lc_rs::default_provider().into(),
    )
    .with_safe_default_protocol_versions()
    .map_err(|e| e.to_string())?
    .with_no_client_auth()
    .with_single_cert(chain, key)
    .map_err(|e| e.to_string())?;
    Ok(Some(tokio_rustls::TlsAcceptor::from(std::sync::Arc::new(
        config,
    ))))
}

#[tauri::command]
pub async fn set_local_mcp_tls(
    app: AppHandle,
    cert: String,
    key: String,
    state: TauriState<'_, LocalMcpState>,
) -> Result<(), String> {
    let _guard = state.lifecycle.lock().await;
    if state.enabled.load(Ordering::Relaxed) {
        return Err("Stop MCP before changing TLS".into());
    }
    let paths = if cert.is_empty() && key.is_empty() {
        Value::Null
    } else {
        json!({ "cert": cert, "key": key })
    };
    tls_acceptor(&paths)?;
    let store = app.store(STORE_PATH).map_err(|e| e.to_string())?;
    store.set("tls", paths);
    store.save().map_err(|e| e.to_string())
}

struct McpListener {
    tls: Option<tokio_rustls::TlsAcceptor>,
    socket: tokio::net::TcpListener,
    _released: oneshot::Sender<()>,
}

impl axum::serve::Listener for McpListener {
    type Io = Box<dyn Socket>;
    type Addr = SocketAddr;

    async fn accept(&mut self) -> (Self::Io, Self::Addr) {
        loop {
            let (stream, address) = axum::serve::Listener::accept(&mut self.socket).await;
            let Some(tls) = &self.tls else {
                return (Box::new(stream), address);
            };
            if let Ok(Ok(secured)) =
                tokio::time::timeout(Duration::from_secs(5), tls.accept(stream)).await
            {
                return (Box::new(secured), address);
            }
        }
    }

    fn local_addr(&self) -> std::io::Result<Self::Addr> {
        self.socket.local_addr()
    }
}

fn install_server(
    app: AppHandle,
    listener: tokio::net::TcpListener,
    port: u16,
    host: IpAddr,
) -> Result<(), String> {
    let (stop, shutdown_receiver) = oneshot::channel();
    let (release, released) = oneshot::channel();
    let listener = McpListener {
        tls: tls_acceptor(
            &app.store(STORE_PATH)
                .map_err(|e| e.to_string())?
                .get("tls")
                .unwrap_or(Value::Null),
        )?,
        socket: listener,
        _released: release,
    };
    let previous_shutdown = {
        let state = app.state::<LocalMcpState>();
        let mut shutdown = state
            .server_shutdown
            .lock()
            .map_err(|_| "Local MCP server state is unavailable".to_string())?;
        let previous = shutdown.replace(ServerShutdown { stop, released });
        state.port.store(port, Ordering::Relaxed);
        if let Ok(mut current) = state.host.lock() {
            *current = host;
        }
        if let Ok(mut error) = state.server_error.lock() {
            *error = None;
        }
        previous
    };
    if let Some(shutdown) = previous_shutdown {
        let _ = shutdown.stop.send(());
    }

    tauri::async_runtime::spawn(async move {
        let router = Router::new()
            .route("/mcp", post(handle_mcp))
            .layer(DefaultBodyLimit::max(MAX_BODY_BYTES))
            .with_state(HttpState { app: app.clone() });
        let result = axum::serve(listener, router)
            .with_graceful_shutdown(async {
                let _ = shutdown_receiver.await;
            })
            .await;
        if let Err(error) = result {
            let state = app.state::<LocalMcpState>();
            if state.port.load(Ordering::Relaxed) == port && state.host() == Ok(host) {
                *state
                    .server_error
                    .lock()
                    .expect("local MCP server error poisoned") = Some(error.to_string());
            }
        }
    });
    Ok(())
}

async fn stop_server(state: &LocalMcpState) -> Result<(), String> {
    let shutdown = state
        .server_shutdown
        .lock()
        .map_err(|_| "Local MCP server state is unavailable".to_string())?
        .take();
    if let Some(shutdown) = shutdown {
        let _ = shutdown.stop.send(());
        let _ = shutdown.released.await;
    }
    if let Ok(mut error) = state.server_error.lock() {
        *error = None;
    }
    Ok(())
}

async fn bind_listener(host: IpAddr, port: u16) -> Result<tokio::net::TcpListener, String> {
    let address = SocketAddr::new(host, port);
    tokio::net::TcpListener::bind(address)
        .await
        .map_err(|error| error.to_string())
}

async fn bind_server(app: AppHandle, port: u16, host: IpAddr) -> Result<(), String> {
    let listener = bind_listener(host, port).await?;
    install_server(app, listener, port, host)
}

pub fn start_server(app: &AppHandle) {
    let state = app.state::<LocalMcpState>();
    *state.app.lock().expect("local MCP app state poisoned") = Some(app.clone());

    if let Ok(store) = app.store(STORE_PATH) {
        state.enabled.store(
            store
                .get(STORE_ENABLED_KEY)
                .and_then(|value| value.as_bool())
                .unwrap_or(false),
            Ordering::Relaxed,
        );
        if let Some(value) = store.get(STORE_CONNECTIONS_KEY) {
            if let Ok(connections) = serde_json::from_value::<Vec<LocalMcpConnection>>(value) {
                *state
                    .connections
                    .lock()
                    .expect("local MCP connections poisoned") = connections;
                // Re-serialize legacy records without their previously stored raw tokens.
                let _ = state.persist_connections();
            }
        }
        let port = store
            .get(STORE_PORT_KEY)
            .and_then(|value| value.as_u64())
            .and_then(|value| u16::try_from(value).ok())
            .filter(|value| *value >= 1024)
            .unwrap_or(LOCAL_MCP_PORT);
        state.port.store(port, Ordering::Relaxed);
        if let Some(host) = store.get(STORE_HOST_KEY).and_then(|value| {
            value
                .as_str()
                .and_then(|host| host.trim().parse::<IpAddr>().ok())
        }) {
            if let Ok(mut current) = state.host.lock() {
                *current = host;
            }
        }
    }

    if !state.enabled.load(Ordering::Relaxed) {
        return;
    }

    let app_handle = app.clone();
    tauri::async_runtime::spawn(async move {
        let state = app_handle.state::<LocalMcpState>();
        let _guard = state.lifecycle.lock().await;
        if !state.enabled.load(Ordering::Relaxed)
            || state
                .server_shutdown
                .lock()
                .map_or(true, |server| server.is_some())
        {
            return;
        }
        let port = state.port.load(Ordering::Relaxed);
        let Ok(host) = state.host() else {
            return;
        };
        if let Err(error) = bind_server(app_handle.clone(), port, host).await {
            *app_handle
                .state::<LocalMcpState>()
                .server_error
                .lock()
                .expect("local MCP server error poisoned") = Some(error);
        }
    });
}

#[tauri::command]
pub fn set_local_mcp_ready(ready: bool, state: TauriState<'_, LocalMcpState>) {
    state.ready.store(ready, Ordering::Relaxed);
}

#[tauri::command]
pub async fn set_local_mcp_enabled(
    enabled: bool,
    app: AppHandle,
    state: TauriState<'_, LocalMcpState>,
) -> Result<(), String> {
    let _guard = state.inner().lifecycle.lock().await;
    let current = state.enabled.load(Ordering::Relaxed);
    let server_has_error = state
        .server_error
        .lock()
        .map_err(|_| "Local MCP server state is unavailable".to_string())?
        .is_some();
    if current == enabled && (!enabled || !server_has_error) {
        return Ok(());
    }

    if !enabled {
        state.persist_enabled(false)?;
        state.enabled.store(false, Ordering::Relaxed);
        return stop_server(&state).await;
    }

    let port = state.port.load(Ordering::Relaxed);
    let host = state.host()?;
    let listener = bind_listener(host, port).await?;
    state.persist_enabled(true)?;
    state.enabled.store(true, Ordering::Relaxed);
    if let Err(error) = install_server(app, listener, port, host) {
        state.enabled.store(false, Ordering::Relaxed);
        let _ = state.persist_enabled(false);
        return Err(error);
    }
    Ok(())
}

#[tauri::command]
pub fn get_local_mcp_status(state: TauriState<'_, LocalMcpState>) -> Value {
    json!({
        "enabled": state.enabled.load(Ordering::Relaxed),
        "tls": state.app().ok().and_then(|app| app.store(STORE_PATH).ok()).and_then(|store| store.get("tls")),
        "ready": state.ready.load(Ordering::Relaxed),
        "port": state.port.load(Ordering::Relaxed),
        "host": state.host().unwrap_or(IpAddr::V4(Ipv4Addr::LOCALHOST)).to_string(),
        "serverError": state.server_error.lock().ok().and_then(|value| value.clone()),
    })
}

#[tauri::command]
pub async fn set_local_mcp_port(
    port: u16,
    app: AppHandle,
    state: TauriState<'_, LocalMcpState>,
) -> Result<Value, String> {
    let _guard = state.inner().lifecycle.lock().await;
    if port < 1024 {
        return Err("Local MCP port must be between 1024 and 65535".to_string());
    }
    let current_port = state.port.load(Ordering::Relaxed);
    let enabled = state.enabled.load(Ordering::Relaxed);
    let server_has_error = state
        .server_error
        .lock()
        .map_err(|_| "Local MCP server state is unavailable".to_string())?
        .is_some();
    if current_port == port && (!enabled || !server_has_error) {
        return Ok(get_local_mcp_status(state));
    }

    if !enabled {
        state.persist_port(port)?;
        state.port.store(port, Ordering::Relaxed);
        if let Ok(mut error) = state.server_error.lock() {
            *error = None;
        }
        return Ok(get_local_mcp_status(state));
    }

    let host = state.host()?;
    let listener = bind_listener(host, port).await?;
    state.persist_port(port)?;
    install_server(app, listener, port, host)?;
    Ok(get_local_mcp_status(state))
}

#[tauri::command]
pub async fn set_local_mcp_host(
    host: String,
    app: AppHandle,
    state: TauriState<'_, LocalMcpState>,
) -> Result<Value, String> {
    let _guard = state.inner().lifecycle.lock().await;
    let host = host.trim();
    if host.is_empty() {
        return Err("Local MCP host must not be empty".to_string());
    }
    let Ok(host) = host.parse::<IpAddr>() else {
        return Err(format!("Invalid Local MCP host: {host}"));
    };
    let current_host = state.host()?;
    let enabled = state.enabled.load(Ordering::Relaxed);
    let server_has_error = state
        .server_error
        .lock()
        .map_err(|_| "Local MCP server state is unavailable".to_string())?
        .is_some();
    if current_host == host && (!enabled || !server_has_error) {
        return Ok(get_local_mcp_status(state));
    }

    let port = state.port.load(Ordering::Relaxed);
    if !enabled {
        state.persist_host(host)?;
        if let Ok(mut current) = state.host.lock() {
            *current = host;
        }
        if let Ok(mut error) = state.server_error.lock() {
            *error = None;
        }
        return Ok(get_local_mcp_status(state));
    }

    // 通配地址与具体地址可能占用同一端口。仅在冲突时中断旧监听。
    let mut stopped = false;
    let listener = match tokio::net::TcpListener::bind(SocketAddr::new(host, port)).await {
        Ok(listener) => Ok(listener),
        Err(error)
            if error.kind() == std::io::ErrorKind::AddrInUse
                && (host.is_unspecified() || current_host.is_unspecified())
                && !server_has_error =>
        {
            stop_server(&state).await?;
            stopped = true;
            bind_listener(host, port).await
        }
        Err(error) => Err(error.to_string()),
    };
    let result = listener.and_then(|listener| {
        state.persist_host(host)?;
        install_server(app.clone(), listener, port, host)
    });
    if let Err(error) = result {
        if stopped {
            if let Err(restore_error) = bind_server(app, port, current_host).await {
                let message =
                    format!("{error}. Failed to restore {current_host}:{port}: {restore_error}");
                *state
                    .server_error
                    .lock()
                    .expect("local MCP server error poisoned") = Some(message.clone());
                return Err(message);
            }
        }
        return Err(error);
    }
    Ok(get_local_mcp_status(state))
}

#[tauri::command]
pub fn list_local_mcp_connections(
    state: TauriState<'_, LocalMcpState>,
) -> Result<Vec<LocalMcpConnectionView>, String> {
    Ok(state
        .connections
        .lock()
        .map_err(|_| "Local MCP connections are unavailable".to_string())?
        .iter()
        .map(LocalMcpConnectionView::from)
        .collect())
}

#[tauri::command]
pub fn create_local_mcp_connection(
    name: String,
    permission: String,
    folder: Option<String>,
    workspace: String,
    expires_at: Option<u64>,
    state: TauriState<'_, LocalMcpState>,
) -> Result<Value, String> {
    let name = normalize_connection_name(&name)?;
    if let Some(path) = &folder {
        if path.contains('\\')
            || path.contains(':')
            || path.split('/').any(|part| matches!(part, "" | "." | ".."))
        {
            return Err("Invalid relative folder".into());
        }
    }
    let token = create_token();
    let now = now_ms();
    let connection = LocalMcpConnection {
        id: Uuid::new_v4().to_string(),
        name,
        token_hash: hash_value(&token),
        permission: match permission.as_str() {
            "read" | "write" | "full" => permission,
            _ => return Err("Invalid permission".into()),
        },
        folder: folder.filter(|path| !path.is_empty()),
        expires_at,
        workspace: Some(workspace),
        activity: VecDeque::new(),
        created_at: now,
        last_used_at: 0,
    };
    state
        .connections
        .lock()
        .map_err(|_| "Local MCP connections are unavailable".to_string())?
        .push(connection.clone());
    if let Err(error) = state.persist_connections() {
        if let Ok(mut connections) = state.connections.lock() {
            connections.retain(|item| item.id != connection.id);
        }
        return Err(error);
    }
    Ok(json!({
        "connection": LocalMcpConnectionView::from(&connection),
        "token": token,
    }))
}

#[tauri::command]
pub fn rename_local_mcp_connection(
    id: String,
    name: String,
    state: TauriState<'_, LocalMcpState>,
) -> Result<(), String> {
    let name = normalize_connection_name(&name)?;
    let mut connections = state
        .connections
        .lock()
        .map_err(|_| "Local MCP connections are unavailable".to_string())?;
    let connection = connections
        .iter_mut()
        .find(|connection| connection.id == id)
        .ok_or_else(|| "Local MCP connection was not found".to_string())?;
    let previous_name = connection.name.clone();
    connection.name = name;
    drop(connections);
    if let Err(error) = state.persist_connections() {
        if let Ok(mut connections) = state.connections.lock() {
            if let Some(connection) = connections
                .iter_mut()
                .find(|connection| connection.id == id)
            {
                connection.name = previous_name;
            }
        }
        return Err(error);
    }
    Ok(())
}

#[tauri::command]
pub fn reset_local_mcp_connection_token(
    id: String,
    state: TauriState<'_, LocalMcpState>,
) -> Result<Value, String> {
    let token = create_token();
    let mut connections = state
        .connections
        .lock()
        .map_err(|_| "Local MCP connections are unavailable".to_string())?;
    let connection = connections
        .iter_mut()
        .find(|connection| connection.id == id)
        .ok_or_else(|| "Local MCP connection was not found".to_string())?;
    let previous_hash = connection.token_hash.clone();
    connection.token_hash = hash_value(&token);
    let connection = connection.clone();
    drop(connections);
    if let Err(error) = state.persist_connections() {
        if let Ok(mut connections) = state.connections.lock() {
            if let Some(item) = connections.iter_mut().find(|item| item.id == id) {
                item.token_hash = previous_hash;
            }
        }
        return Err(error);
    }
    Ok(json!({
        "connection": LocalMcpConnectionView::from(&connection),
        "token": token,
    }))
}

#[tauri::command]
pub fn revoke_local_mcp_connection(
    id: String,
    state: TauriState<'_, LocalMcpState>,
) -> Result<(), String> {
    let mut connections = state
        .connections
        .lock()
        .map_err(|_| "Local MCP connections are unavailable".to_string())?;
    let index = connections
        .iter()
        .position(|connection| connection.id == id)
        .ok_or_else(|| "Local MCP connection was not found".to_string())?;
    let removed = connections.remove(index);
    drop(connections);
    if let Err(error) = state.persist_connections() {
        if let Ok(mut connections) = state.connections.lock() {
            let restore_index = index.min(connections.len());
            connections.insert(restore_index, removed);
        }
        return Err(error);
    }
    if let Ok(mut limits) = state.rate_limits.lock() {
        limits.remove(&id);
    }
    Ok(())
}

#[tauri::command]
pub fn resolve_local_mcp_request(
    body: ResolveLocalMcpRequest,
    state: TauriState<'_, LocalMcpState>,
) -> Result<(), String> {
    let sender = state
        .pending
        .lock()
        .map_err(|_| "Local MCP bridge state is unavailable".to_string())?
        .remove(&body.request_id)
        .ok_or_else(|| "Local MCP request was not found".to_string())?;
    let result = if let Some(error) = body.error {
        Err(BridgeError {
            code: error.code,
            message: error.message,
            data: error.data,
        })
    } else {
        Ok(body.result.unwrap_or_else(|| json!({})))
    };
    sender
        .send(result)
        .map_err(|_| "Local MCP response receiver closed".to_string())
}
