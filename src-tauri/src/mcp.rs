use crate::mcp_runtime::runtime_command;
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::{Arc, Mutex};
use tauri::{Emitter, Manager, State};
use tokio::sync::oneshot;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

/// MCP 服务器进程管理器
pub struct McpServerManager {
    processes: Mutex<HashMap<String, Arc<McpProcess>>>,
}

struct McpProcess {
    child: Arc<Mutex<Child>>,
    stdin: Arc<Mutex<ChildStdin>>,
    pending: Arc<Mutex<HashMap<String, oneshot::Sender<Result<String, String>>>>>,
}

impl McpServerManager {
    pub fn new() -> Self {
        Self {
            processes: Mutex::new(HashMap::new()),
        }
    }
}

impl McpProcess {
    fn stop(&self) {
        if let Ok(mut pending) = self.pending.lock() {
            pending.clear();
        }
        if let Ok(mut child) = self.child.lock() {
            // Package launchers often spawn a second process that owns the pipes.
            if child.try_wait().ok().flatten().is_some() {
                return;
            }
            #[cfg(unix)]
            let _ = Command::new("/bin/kill")
                .args(["-TERM", &format!("-{}", child.id())])
                .stderr(Stdio::null())
                .status();
            #[cfg(windows)]
            let _ = Command::new("taskkill")
                .args(["/PID", &child.id().to_string(), "/T", "/F"])
                .creation_flags(0x08000000)
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

pub fn shutdown(app: &tauri::AppHandle) {
    let state = app.state::<McpServerManager>();
    let processes = std::mem::take(&mut *state.processes.lock().unwrap());
    for process in processes.into_values() {
        process.stop();
    }
}

const MAX_FRAME: usize = 16 * 1024 * 1024;

fn encode_mcp_message(message: &str) -> Vec<u8> {
    format!("{}\n", message).into_bytes()
}

fn mcp_message_id(message: &str) -> Result<Option<String>, String> {
    let value = serde_json::from_str::<serde_json::Value>(message)
        .map_err(|e| format!("Invalid MCP JSON: {}", e))?;
    Ok(value.get("id").map(|id| {
        id.as_str()
            .map(str::to_owned)
            .unwrap_or_else(|| id.to_string())
    }))
}

fn read_mcp_message<R: BufRead>(reader: &mut R) -> Result<String, String> {
    let mut reader = reader.take((MAX_FRAME + 1) as u64);
    let mut first_line = String::new();
    let bytes_read = reader
        .read_line(&mut first_line)
        .map_err(|e| format!("Failed to read MCP response: {}", e))?;

    if bytes_read > MAX_FRAME {
        return Err("MCP frame too large".into());
    }
    if bytes_read == 0 {
        return Err("Unexpected EOF while reading MCP response".to_string());
    }

    let first_line_trimmed = first_line.trim();
    if first_line_trimmed.starts_with('{') {
        return Ok(first_line_trimmed.to_string());
    }

    let mut content_length: Option<usize> = None;
    if let Some((name, value)) = first_line_trimmed.split_once(':') {
        if name.eq_ignore_ascii_case("Content-Length") {
            content_length = Some(
                value
                    .trim()
                    .parse::<usize>()
                    .map_err(|e| format!("Invalid Content-Length header: {}", e))?,
            );
        }
    }

    loop {
        let mut line = String::new();
        let bytes_read = reader
            .read_line(&mut line)
            .map_err(|e| format!("Failed to read MCP header: {}", e))?;

        if bytes_read == 0 {
            return Err("Unexpected EOF while reading MCP headers".to_string());
        }

        let trimmed = line.trim();
        if trimmed.is_empty() {
            break;
        }

        if let Some((name, value)) = trimmed.split_once(':') {
            if name.eq_ignore_ascii_case("Content-Length") {
                content_length = Some(
                    value
                        .trim()
                        .parse::<usize>()
                        .map_err(|e| format!("Invalid Content-Length header: {}", e))?,
                );
            }
        }
    }

    let content_length = content_length
        .ok_or_else(|| format!("Unsupported MCP response prelude: {}", first_line_trimmed))?;
    if content_length > MAX_FRAME {
        return Err("MCP frame too large".into());
    }
    let mut body = vec![0; content_length];
    reader
        .read_exact(&mut body)
        .map_err(|e| format!("Unexpected EOF while reading MCP body: {}", e))?;

    String::from_utf8(body).map_err(|e| format!("MCP body is not valid UTF-8: {}", e))
}

/// 启动 stdio 类型的 MCP 服务器
#[tauri::command]
pub async fn start_mcp_stdio_server(
    server_id: String,
    command: String,
    args: Vec<String>,
    env: HashMap<String, String>,
    app: tauri::AppHandle,
    manager: State<'_, McpServerManager>,
) -> Result<String, String> {
    // 检查是否已经启动，如果已启动则先停止
    {
        let mut processes = manager.processes.lock().unwrap();
        if let Some(old_process) = processes.remove(&server_id) {
            old_process.stop();
        }
    }

    let mut cmd = runtime_command(&command, env.get("PATH").map(String::as_str))
        .unwrap_or_else(|| Command::new(&command));
    cmd.args(&args);
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }

    // 设置标准输入输出
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    cmd.envs(env);

    // 在 Windows 上设置 CREATE_NO_WINDOW 标志，防止弹出控制台窗口
    #[cfg(target_os = "windows")]
    {
        use windows::Win32::System::Threading::CREATE_NO_WINDOW;
        cmd.creation_flags(CREATE_NO_WINDOW.0);
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to spawn process: {}", e))?;
    let stdin = child.stdin.take().ok_or("Failed to get stdin")?;
    let stdout = child.stdout.take().ok_or("Failed to get stdout")?;
    let stderr = child.stderr.take().ok_or("Failed to get stderr")?;
    let pending = Arc::new(Mutex::new(HashMap::<
        String,
        oneshot::Sender<Result<String, String>>,
    >::new()));
    let process = Arc::new(McpProcess {
        child: Arc::new(Mutex::new(child)),
        stdin: Arc::new(Mutex::new(stdin)),
        pending: pending.clone(),
    });

    manager
        .processes
        .lock()
        .unwrap()
        .insert(server_id.clone(), process.clone());
    let reader_server_id = server_id.clone();
    let reader_app = app.clone();
    std::thread::spawn(move || {
        let mut reader = BufReader::new(stdout);
        loop {
            match read_mcp_message(&mut reader) {
                Ok(message) => {
                    let Ok(parsed) = serde_json::from_str::<serde_json::Value>(&message) else {
                        continue;
                    };
                    if let Some(method) = parsed.get("method") {
                        if let Some(id) = parsed.get("id") {
                            let reply = if method == "ping" {
                                serde_json::json!({"jsonrpc":"2.0","id":id,"result":{}})
                            } else {
                                serde_json::json!({"jsonrpc":"2.0","id":id,"error":{"code":-32601,"message":"Unsupported method"}})
                            };
                            let _ = process
                                .stdin
                                .lock()
                                .unwrap()
                                .write_all(&encode_mcp_message(&reply.to_string()));
                        } else {
                            let _ = reader_app.emit("mcp://notification",
                                serde_json::json!({ "serverId": &reader_server_id, "message": parsed }));
                        }
                    } else if let Some(id) = mcp_message_id(&message).ok().flatten() {
                        if let Some(sender) = pending.lock().unwrap().remove(&id) {
                            let _ = sender.send(Ok(message));
                        }
                    }
                }
                Err(error) => {
                    let mut waiting = pending.lock().unwrap();
                    for (_, sender) in waiting.drain() {
                        let _ = sender.send(Err(error.clone()));
                    }
                    drop(waiting);
                    let manager = reader_app.state::<McpServerManager>();
                    let mut processes = manager.processes.lock().unwrap();
                    if processes
                        .get(&reader_server_id)
                        .is_some_and(|old| Arc::ptr_eq(old, &process))
                    {
                        processes.remove(&reader_server_id);
                    }
                    drop(processes);
                    process.stop();
                    let _ = reader_app.emit(
                        "mcp://closed",
                        serde_json::json!({ "serverId": &reader_server_id, "error": error }),
                    );
                    break;
                }
            }
        }
    });

    // Drain potentially sensitive diagnostics without logging arguments or credentials.
    std::thread::spawn(move || {
        let _ = std::io::copy(&mut BufReader::new(stderr), &mut std::io::sink());
    });

    Ok(format!("Server {} started", server_id))
}

/// 停止 MCP 服务器
#[tauri::command]
pub async fn stop_mcp_server(
    server_id: String,
    manager: State<'_, McpServerManager>,
) -> Result<(), String> {
    let child = {
        let mut processes = manager.processes.lock().unwrap();
        processes.remove(&server_id)
    };

    if let Some(process) = child {
        process.stop();
        Ok(())
    } else {
        Err(format!("Server {} not found", server_id))
    }
}

/// 发送 JSON-RPC 消息到 MCP 服务器
#[tauri::command]
pub async fn send_mcp_message(
    server_id: String,
    message: String,
    timeout_ms: Option<u64>,
    manager: State<'_, McpServerManager>,
) -> Result<String, String> {
    let child = {
        let processes = manager.processes.lock().unwrap();
        processes.get(&server_id).cloned()
    };

    if let Some(process) = child {
        let request_id = mcp_message_id(&message)?.ok_or("MCP request is missing an id")?;
        let (sender, receiver) = oneshot::channel();
        process
            .pending
            .lock()
            .unwrap()
            .insert(request_id.clone(), sender);
        let writer = process.stdin.clone();
        let payload = encode_mcp_message(&message);
        let waiting = process.pending.clone();
        let write_id = request_id.clone();
        let write = tauri::async_runtime::spawn_blocking(move || {
            let mut stdin = writer.lock().unwrap();
            if !waiting.lock().unwrap().contains_key(&write_id) {
                return Ok(());
            }
            stdin.write_all(&payload).and_then(|_| stdin.flush())
        });
        let result = async {
            write
                .await
                .map_err(|e| e.to_string())?
                .map_err(|e| e.to_string())?;
            receiver
                .await
                .map_err(|_| "MCP response channel closed".to_string())?
        };
        let timeout_ms = timeout_ms.unwrap_or(30_000);
        let response =
            tokio::time::timeout(std::time::Duration::from_millis(timeout_ms), result).await;
        process.pending.lock().unwrap().remove(&request_id);
        response.unwrap_or_else(|_| Err(format!("MCP request timed out after {}ms", timeout_ms)))
    } else {
        Err(format!("Server {} not found", server_id))
    }
}

#[tauri::command]
pub fn cancel_mcp_message(
    server_id: String,
    request_id: String,
    manager: State<'_, McpServerManager>,
) {
    if let Some(process) = manager.processes.lock().unwrap().get(&server_id) {
        process.pending.lock().unwrap().remove(&request_id);
    }
}

/// 向 stdio MCP 服务器发送无需响应的 JSON-RPC notification。
#[tauri::command]
pub async fn send_mcp_notification(
    server_id: String,
    message: String,
    manager: State<'_, McpServerManager>,
) -> Result<(), String> {
    let child = {
        let processes = manager.processes.lock().unwrap();
        processes.get(&server_id).cloned()
    };

    if let Some(process) = child {
        tauri::async_runtime::spawn_blocking(move || {
            let mut stdin = process.stdin.lock().unwrap();
            stdin
                .write_all(&encode_mcp_message(&message))
                .and_then(|_| stdin.flush())
                .map_err(|e| format!("Failed to write MCP notification: {e}"))
        })
        .await
        .map_err(|e| e.to_string())?
    } else {
        Err(format!("Server {} not found", server_id))
    }
}

#[cfg(test)]
mod tests {
    use super::{encode_mcp_message, mcp_message_id, read_mcp_message};
    use std::io::Cursor;

    #[test]
    fn writes_newline_delimited_message() {
        let body = r#"{"jsonrpc":"2.0","id":1}"#;
        let encoded = encode_mcp_message(body);

        assert_eq!(encoded, format!("{}\n", body).into_bytes());
    }

    #[test]
    fn extracts_numeric_response_id() {
        let id = mcp_message_id(r#"{"jsonrpc":"2.0","id":42,"result":{}}"#).expect("valid JSON");
        assert_eq!(id.as_deref(), Some("42"));
    }

    #[test]
    fn leaves_notification_without_response_id() {
        let id = mcp_message_id(r#"{"jsonrpc":"2.0","method":"notifications/tools/list_changed"}"#)
            .expect("valid JSON");
        assert_eq!(id, None);
    }

    #[test]
    fn reads_single_json_line_message() {
        let body = r#"{"jsonrpc":"2.0","result":{"ok":true}}"#;
        let payload = format!("{}\n", body);
        let mut cursor = Cursor::new(payload.into_bytes());

        let read = read_mcp_message(&mut cursor).expect("should parse json line body");

        assert_eq!(read, body);
    }

    #[test]
    fn reads_single_framed_message() {
        let body = r#"{"jsonrpc":"2.0","result":{"ok":true}}"#;
        let payload = format!("Content-Length: {}\r\n\r\n{}", body.len(), body);
        let mut cursor = Cursor::new(payload.into_bytes());

        let read = read_mcp_message(&mut cursor).expect("should parse framed body");

        assert_eq!(read, body);
    }

    #[test]
    fn rejects_missing_content_length_header() {
        let payload = b"X-Test: 1\r\n\r\n{}".to_vec();
        let mut cursor = Cursor::new(payload);

        let error = read_mcp_message(&mut cursor).expect_err("should reject invalid frame");

        assert!(error.contains("Unsupported MCP response prelude"));
    }

    #[test]
    fn rejects_truncated_framed_message() {
        let payload = b"Content-Length: 10\r\n\r\n{}".to_vec();
        let mut cursor = Cursor::new(payload);

        let error = read_mcp_message(&mut cursor).expect_err("should reject short body");

        assert!(error.contains("Unexpected EOF"));
    }
}
