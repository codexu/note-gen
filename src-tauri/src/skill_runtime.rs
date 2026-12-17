use regex::Regex;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::SeekFrom;
use std::path::{Component, Path, PathBuf};
use std::process::Stdio;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, State};
use tauri::ipc::Channel;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncSeekExt, AsyncWriteExt};
use tokio::process::Command;
use tokio::sync::Mutex;
use uuid::Uuid;

const MAX_ARGUMENTS: usize = 20;
const MAX_ARGUMENT_BYTES: usize = 4096;
const MAX_CAPTURE_BYTES: usize = 50 * 1024;
const MAX_CAPTURE_LINES: usize = 2000;
const MAX_LOG_BYTES: usize = 10 * 1024 * 1024;
const MIN_TIMEOUT_MS: u64 = 1_000;
const MAX_TIMEOUT_MS: u64 = 300_000;
const MAX_CODE_BYTES: usize = 128 * 1024;

#[derive(Default)]
pub struct SkillProcessManager {
    processes: Mutex<HashMap<String, RunningProcess>>,
    pending: Mutex<HashMap<String, Arc<AtomicBool>>>,
    runtime_locks: Mutex<HashMap<PathBuf, Arc<Mutex<()>>>>,
}

#[derive(Clone)]
struct RunningProcess {
    pid: u32,
    cancelled: Arc<AtomicBool>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillCommandRequest {
    execution_id: String,
    task_id: String,
    skill_id: String,
    skill_root: String,
    runtime_dir: String,
    workspace_root: String,
    command: SkillCommand,
    #[serde(default)]
    args: Vec<String>,
    workdir: String,
    #[serde(default)]
    create_dirs: Vec<String>,
    timeout_ms: u64,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
enum SkillCommand {
    Script { id: String, hash: String },
    Code { language: String, code: String, hash: String },
    Program { name: String },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillCommandResult {
    #[serde(flatten)]
    process: RunSkillScriptResult,
    output_files: Vec<String>,
    output_scan_error: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunSkillScriptResult {
    exit_code: i32,
    stdout: String,
    stderr: String,
    output_truncated: bool,
    timed_out: bool,
    cancelled: bool,
    execution_time_ms: u128,
    stdout_log: String,
    stderr_log: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillPythonRequest {
    skill_id: String,
    skill_root: String,
    runtime_dir: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallSkillPythonDependenciesRequest {
    skill_id: String,
    skill_root: String,
    runtime_dir: String,
    packages: Vec<String>,
    #[serde(default)]
    execution_id: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallSkillNodeDependenciesRequest {
    skill_id: String,
    skill_root: String,
    runtime_dir: String,
    packages: Vec<String>,
    #[serde(default)]
    execution_id: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillPythonStatus {
    available: bool,
    managed: bool,
    interpreter: Option<String>,
    version: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallSkillPythonDependenciesResult {
    interpreter: String,
    version: String,
    packages: Vec<String>,
    stdout: String,
    stderr: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallSkillNodeDependenciesResult {
    interpreter: String,
    version: String,
    packages: Vec<String>,
    stdout: String,
    stderr: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillCommandStatus {
    name: String,
    available: bool,
    path: Option<String>,
    version: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillEnvironmentStatus {
    python: SkillPythonStatus,
    node: SkillCommandStatus,
    npm: SkillCommandStatus,
    commands: Vec<SkillCommandStatus>,
    system_installer: Option<&'static str>,
    sandbox: Option<&'static str>,
    python_packages: Option<BTreeMap<String, String>>,
    node_packages: Option<BTreeMap<String, String>>,
}

struct CaptureResult {
    tail: String,
    truncated: bool,
}

// All Skill entry points share the same task directory, process lifecycle and
// dependency environment. The frontend supplies a task ID, never a free-form cwd.
#[tauri::command]
pub async fn run_skill_command(
    app_handle: AppHandle,
    manager: State<'_, SkillProcessManager>,
    request: SkillCommandRequest,
    on_output: Channel<String>,
) -> Result<SkillCommandResult, String> {
    if !is_safe_identifier(&request.skill_id, 64) || request.create_dirs.len() > 20 {
        return Err("Invalid Skill ID or too many directories".to_string());
    }
    validate_arguments(&request.args)?;
    let execution_id = Uuid::parse_str(&request.execution_id)
        .map_err(|_| "Invalid Skill execution ID".to_string())?.to_string();
    let task_id = Uuid::parse_str(&request.task_id)
        .map_err(|_| "Invalid Skill task ID".to_string())?.to_string();
    let pending = register_pending_execution(&manager, &execution_id).await?;
    let result = async {
        validate_absolute_path(&request.workspace_root, "Workspace")?;
        let workspace = canonical_directory(&request.workspace_root, "Workspace")?;
        let skill_root = canonical_directory(&request.skill_root, "Skill root")?;
        validate_skill_root(&app_handle, &skill_root, &request.skill_id)?;
        let global = app_handle.path().app_data_dir().map_err(|e| e.to_string())?
            .join("skills").join(&request.skill_id);
        if skill_root != workspace.join("skills").join(&request.skill_id)
            && global.canonicalize().ok().as_ref() != Some(&skill_root) {
            return Err("Skill does not belong to the active workspace".to_string());
        }
        validate_absolute_path(&request.runtime_dir, "Skill runtime directory")?;
        let runtime_dir = canonical_directory(&request.runtime_dir, "Skill runtime directory")?;
        validate_managed_runtime_directory(&app_handle, &runtime_dir, &request.runtime_dir, &skill_root, &request.skill_id)?;
        let lock = lock_for_runtime(&manager, &runtime_dir).await;
        let _guard = acquire_runtime_lock(lock, &pending).await?;
        let output_dir = task_directory(&workspace, &format!("outputs/{}/runs/{task_id}", request.skill_id)).await?;
        validate_output_directory(&output_dir, &request.skill_id)?;
        let cwd = task_directory(&output_dir, &request.workdir).await?;
        for directory in &request.create_dirs {
            task_directory(&output_dir, directory).await?;
        }
        let before = scan_outputs(&output_dir).await;
        // Keep generated source and scratch files alive through process exit and pipe draining.
        let scratch = tempfile::Builder::new().prefix("ng-").tempdir()
            .map_err(|error| format!("Failed to create Skill temporary directory: {error}"))?;
        let temp_dir = scratch.path().canonicalize().map_err(|error| error.to_string())?;
        let scripts_root = skill_root.join("scripts");
        let (program, args) = match &request.command {
            SkillCommand::Program { name } => {
                // Only document programs already exposed by environment inspection.
                if !matches!(name.as_str(), "soffice" | "pdftoppm" | "pdftotext" | "pandoc" | "qpdf" | "tesseract") {
                    return Err("Unsupported Skill command".to_string());
                }
                let path = inspect_command(name).await.path
                    .ok_or_else(|| format!("Required command is unavailable: {name}"))?;
                (SkillProgram::plain(path), request.args.clone())
            }
            SkillCommand::Script { id, hash } => {
                validate_relative_script_id(id)?;
                validate_hash(hash)?;
                let path = scripts_root.join(id);
                let script = tokio::fs::canonicalize(&path).await
                    .map_err(|error| format!("Failed to resolve registered Skill script: {error}"))?;
                if script != path || !script.is_file() {
                    return Err("Skill script must be a regular file below scripts/".to_string());
                }
                let language = match script.extension().and_then(|ext| ext.to_str()).unwrap_or_default().to_ascii_lowercase().as_str() {
                    "py" => "python",
                    "js" | "mjs" | "cjs" => "javascript",
                    "sh" | "bash" => "bash",
                    _ => return Err("Unsupported Skill script extension".to_string()),
                };
                verify_hash(&script, hash).await?;
                let program = resolve_interpreter(language, &manager, &execution_id, &runtime_dir).await?;
                verify_hash(&script, hash).await?;
                (program, build_command_args(language, &script, &scripts_root, &request.args))
            }
            SkillCommand::Code { language, code, hash } => {
                let script = prepare_source(&temp_dir, language, code, hash).await?;
                let program = resolve_interpreter(language, &manager, &execution_id, &runtime_dir).await?;
                verify_hash(&script, hash).await?;
                (program, build_command_args(language, &script, &scripts_root, &request.args))
            }
        };
        ensure_not_cancelled(&pending)?;
        let process = execute_skill_process(
            &manager, execution_id.clone(), &skill_root, &runtime_dir, &output_dir,
            &cwd, &temp_dir, program, args, request.timeout_ms, Some(on_output),
        ).await?;
        let after = scan_outputs(&output_dir).await;
        let mut files: Vec<_> = after.files.into_iter()
            .filter(|(name, stamp)| before.files.get(name) != Some(stamp))
            .map(|(name, _)| name).collect();
        files.sort();
        Ok(SkillCommandResult {
            process,
            output_files: files,
            output_scan_error: before.error.or(after.error),
        })
    }.await;
    manager.pending.lock().await.remove(&execution_id);
    result
}

async fn task_directory(base: &Path, relative: &str) -> Result<PathBuf, String> {
    let mut path = base.to_path_buf();
    if relative == "." {
        return Ok(path);
    }
    if relative.len() > 1024 || relative.split('/').count() > 12 {
        return Err("Skill directory is too long or deeply nested".to_string());
    }
    for name in relative.split('/') {
        if name.is_empty() || name.starts_with('.') || name.contains(['\\', ':', '\0']) {
            return Err("Expected a task-relative directory without traversal".to_string());
        }
        path.push(name);
        match tokio::fs::create_dir(&path).await {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(format!("Cannot create Skill directory: {e}")),
        }
        let info = tokio::fs::symlink_metadata(&path).await.map_err(|e| e.to_string())?;
        if !info.is_dir() || info.is_symlink() || path.canonicalize().ok().as_ref() != Some(&path) {
            return Err("Skill directory cannot be redirected".to_string());
        }
    }
    Ok(path)
}

async fn prepare_source(
    temp_dir: &Path, language: &str, code: &str, hash: &str,
) -> Result<PathBuf, String> {
    if code.is_empty() || code.len() > MAX_CODE_BYTES || code.contains('\0') {
        return Err("Invalid Skill source size or content".to_string());
    }
    validate_hash(hash)?;
    if format!("{:x}", Sha256::digest(code.as_bytes())) != hash {
        return Err("Skill code changed after approval".to_string());
    }
    let extension = match language {
        "python" => "py",
        "javascript" => "cjs",
        "javascript-module" => "mjs",
        "bash" => "sh",
        _ => return Err("Unsupported Skill language".to_string()),
    };
    let script_path = temp_dir.join(format!("{hash}.{extension}"));
    let mut script = tokio::fs::OpenOptions::new()
        .write(true).create_new(true).open(&script_path).await
        .map_err(|error| format!("Failed to create Skill source: {error}"))?;
    script.write_all(code.as_bytes()).await.map_err(|error| error.to_string())?;
    script.flush().await.map_err(|error| error.to_string())?;
    Ok(script_path)
}

#[derive(Default)]
struct OutputScan {
    files: HashMap<String, (u64, std::time::SystemTime)>,
    error: Option<String>,
}

// Scope both snapshots to this run. Never follow links or promote executables
// into clickable chat artifacts. Report incomplete scans instead of silently
// dropping the tail of a large document conversion.
async fn scan_outputs(root: &Path) -> OutputScan {
    let mut scan = OutputScan::default();
    let result: Result<(), String> = async {
        let mut stack = vec![(root.to_path_buf(), 0)];
        let mut entries = 0;
        while let Some((dir, depth)) = stack.pop() {
            if depth > 16 || dir.canonicalize().ok().as_ref() != Some(&dir) {
                return Err("Output directory changed or exceeded the depth limit".into());
            }
            let mut reader = tokio::fs::read_dir(&dir).await.map_err(|e| e.to_string())?;
            while let Some(entry) = reader.next_entry().await.map_err(|e| e.to_string())? {
                entries += 1;
                if entries > 4096 {
                    return Err("Output scan reached the 4096 entry limit".into());
                }
                let name = entry.file_name();
                let Some(name) = name.to_str() else { continue };
                if name.starts_with('.') || name.contains(['\\', ':']) || name == "node_modules" {
                    continue;
                }
                let path = entry.path();
                let kind = entry.file_type().await.map_err(|e| e.to_string())?;
                if kind.is_dir() {
                    stack.push((path, depth + 1));
                } else if kind.is_file() {
                    let ext = path.extension().and_then(|v| v.to_str()).unwrap_or_default().to_ascii_lowercase();
                    if !matches!(ext.as_str(),
                        "pdf" | "docx" | "xlsx" | "pptx" | "odt" | "ods" | "odp" | "rtf" | "epub" |
                        "png" | "jpg" | "jpeg" | "webp" | "tif" | "tiff" | "bmp" | "gif" | "svg" |
                        "json" | "jsonl" | "md" | "txt" | "log" | "xml" | "csv" | "tsv" | "ipynb" | "html" |
                        "zip" | "tar" | "gz" | "yaml" | "yml" | "tex" | "srt" | "vtt" | "ics" |
                        "mp3" | "m4a" | "wav" | "flac" | "ogg" | "mp4" | "mov" | "webm") {
                        continue;
                    }
                    let info = entry.metadata().await.map_err(|e| e.to_string())?;
                    let relative = path.strip_prefix(root).map_err(|e| e.to_string())?;
                    scan.files.insert(relative.to_string_lossy().replace('\\', "/"),
                        (info.len(), info.modified().map_err(|e| e.to_string())?));
                }
            }
        }
        Ok(())
    }.await;
    scan.error = result.err();
    scan
}

// Apply the profile to scripts and their descendants, never to the host's
// package manager. A failed sandbox launch must not retry unsandboxed.
#[cfg(target_os = "macos")]
fn macos_skill_command(
    program: &str, skill: &Path, runtime: &Path, output: &Path, temp: &Path,
) -> Result<Command, String> {
    const PROFILE: &str = r#"(version 1)
(allow default)
(deny network*)
(deny file-write*)
(deny file-read-data
  (subpath (param "WORKSPACE")) (subpath (param "APPDATA"))
  (subpath (string-append (param "HOME") "/.ssh"))
  (subpath (string-append (param "HOME") "/.aws"))
  (subpath (string-append (param "HOME") "/.gnupg"))
  (subpath (string-append (param "HOME") "/Library/Keychains")))
(allow file-read-data (subpath (param "SKILL")) (subpath (param "PYTHON"))
  (subpath (param "NODE")) (subpath (param "INPUTS")))
(allow file-read-data file-write* (subpath (param "OUTPUT")) (subpath (param "TEMP")))
(allow file-write* (literal "/dev/null") (literal "/dev/tty"))"#;
    // These roots have already been validated as outputs/<skill>/runs/<task>
    // and skill-runtimes/<scope>/<skill> respectively.
    let workspace = output.ancestors().nth(4).ok_or("Missing workspace root")?;
    let app_data = runtime.ancestors().nth(3).ok_or("Missing app data root")?;
    let home = PathBuf::from(std::env::var_os("HOME").ok_or("Missing home directory")?);
    let inputs = runtime.join("inputs").join(output.file_name().ok_or("Missing task ID")?);
    let mut command = Command::new("/usr/bin/sandbox-exec");
    for (key, path) in [
        ("WORKSPACE", workspace), ("APPDATA", app_data), ("HOME", home.as_path()),
        ("SKILL", skill), ("PYTHON", &runtime.join("python-env")), ("NODE", &runtime.join("node")),
        ("INPUTS", &inputs), ("OUTPUT", output), ("TEMP", temp),
    ] {
        command.arg("-D").arg(format!("{key}={}", path.display()));
    }
    command.arg("-p").arg(PROFILE).arg(program);
    Ok(command)
}

async fn execute_skill_process(
    manager: &SkillProcessManager,
    execution_id: String,
    skill_root: &Path,
    runtime_dir: &Path,
    output_dir: &Path,
    cwd: &Path,
    temp_dir: &Path,
    program: SkillProgram,
    command_args: Vec<String>,
    timeout_ms: u64,
    on_output: Option<Channel<String>>,
) -> Result<RunSkillScriptResult, String> {
    #[cfg(target_os = "macos")]
    let mut command = macos_skill_command(&program.path, skill_root, runtime_dir, output_dir, temp_dir)?;
    #[cfg(not(target_os = "macos"))]
    let mut command = Command::new(&program.path);
    if program.node_import_hook {
        command.arg("--import").arg(node_import_hook());
    }
    command
        .args(command_args)
        // Relative paths produced by third-party Skill scripts must land in
        // the user-visible output directory, never inside the installed Skill
        // package. Scripts that need package resources receive SKILL_ROOT_DIR
        // and should resolve bundled files from their own script location.
        .current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .env_clear()
        .env("PATH", skill_execution_path(runtime_dir))
        .env("SKILL_ROOT_DIR", &skill_root)
        .env("SKILL_RUNTIME_DIR", &runtime_dir)
        .env("SKILL_OUTPUT_DIR", &output_dir)
        .env("NOTEGEN_OUTPUT_DIR", &output_dir)
        .env("PYTHONNOUSERSITE", "1")
        .env("PYTHONDONTWRITEBYTECODE", "1")
        .env("VIRTUAL_ENV", runtime_dir.join("python-env"))
        .env("NODE_PATH", runtime_dir.join("node").join("node_modules"))
        .env("SKILL_TEMP_DIR", temp_dir)
        .env("TMPDIR", temp_dir)
        .env("TEMP", temp_dir)
        .env("TMP", temp_dir);
    inherit_platform_environment(&mut command);
    command.env("HOME", temp_dir).env("USERPROFILE", temp_dir);
    #[cfg(target_os = "macos")]
    for directory in ["/opt/homebrew/etc/fonts", "/usr/local/etc/fonts"] {
        let config = Path::new(directory).join("fonts.conf");
        if config.is_file() {
            command.env("FONTCONFIG_FILE", config).env("FONTCONFIG_PATH", directory);
            break;
        }
    }
    execute_prepared_skill_process(manager, execution_id, runtime_dir, command, timeout_ms, on_output).await
}

async fn execute_prepared_skill_process(
    manager: &SkillProcessManager,
    execution_id: String,
    runtime_dir: &Path,
    mut command: Command,
    timeout_ms: u64,
    on_output: Option<Channel<String>>,
) -> Result<RunSkillScriptResult, String> {
    let stdout_log = runtime_dir.join(format!("{execution_id}.stdout.log"));
    let stderr_log = runtime_dir.join(format!("{execution_id}.stderr.log"));
    configure_process_group(&mut command);

    let started_at = Instant::now();
    let mut processes = manager.processes.lock().await;
    if processes.contains_key(&execution_id) {
        return Err("Skill execution ID is already active".to_string());
    }
    let cancelled = manager.pending.lock().await.get(&execution_id).cloned()
        .unwrap_or_else(|| Arc::new(AtomicBool::new(false)));
    ensure_not_cancelled(&cancelled)?;
    let mut child = command
        .spawn()
        .map_err(|error| format!("Failed to start registered Skill script: {error}"))?;
    let pid = child.id().ok_or("Failed to determine Skill process ID")?;
    processes.insert(
            execution_id.clone(),
            RunningProcess {
                pid,
                cancelled: cancelled.clone(),
            },
    );
    drop(processes);

    let stdout = child
        .stdout
        .take()
        .ok_or("Failed to capture Skill stdout")?;
    let stderr = child
        .stderr
        .take()
        .ok_or("Failed to capture Skill stderr")?;
    let stdout_task = tokio::spawn(capture_progress(stdout, stdout_log.clone(), on_output.clone(), "stdout"));
    let stderr_task = tokio::spawn(capture_progress(stderr, stderr_log.clone(), on_output, "stderr"));
    let timeout_ms = timeout_ms.clamp(MIN_TIMEOUT_MS, MAX_TIMEOUT_MS);

    let wait_result: Result<(std::process::ExitStatus, bool), String> = async {
        let result = match tokio::time::timeout(Duration::from_millis(timeout_ms), child.wait()).await {
            Ok(status) => (
                status
                    .map_err(|error| format!("Failed while waiting for Skill script: {error}"))?,
                false,
            ),
            Err(_) => {
                terminate_process_tree(pid, false).await?;
                let status = match tokio::time::timeout(Duration::from_secs(3), child.wait()).await
                {
                    Ok(status) => status
                        .map_err(|error| format!("Failed while stopping Skill script: {error}"))?,
                    Err(_) => {
                        terminate_process_tree(pid, true).await?;
                        child.wait().await.map_err(|error| {
                            format!("Failed while force-stopping Skill script: {error}")
                        })?
                    }
                };
                (status, true)
            }
        };
        Ok(result)
    }.await;

    manager.processes.lock().await.remove(&execution_id);
    if wait_result.is_err() {
        let _ = terminate_process_tree(pid, true).await;
        let _ = child.kill().await;
        let _ = child.wait().await;
    }
    // Do not leave descendants holding pipes or changing the environment after
    // the Skill's main process has exited and its runtime lock is released.
    #[cfg(unix)]
    let _ = terminate_process_tree(pid, true).await;
    let (stdout_capture, stderr_capture) = tokio::join!(
        finish_capture(stdout_task, &stdout_log),
        finish_capture(stderr_task, &stderr_log),
    );
    let (status, timed_out) = wait_result?;
    let stdout_capture = stdout_capture?;
    let stderr_capture = stderr_capture?;
    Ok(RunSkillScriptResult {
        exit_code: status.code().unwrap_or(-1),
        stdout: stdout_capture.tail,
        stderr: stderr_capture.tail,
        output_truncated: stdout_capture.truncated || stderr_capture.truncated,
        timed_out,
        cancelled: cancelled.load(Ordering::SeqCst),
        execution_time_ms: started_at.elapsed().as_millis(),
        stdout_log: stdout_log.to_string_lossy().to_string(),
        stderr_log: stderr_log.to_string_lossy().to_string(),
    })
}

#[tauri::command]
pub async fn inspect_skill_python(
    app_handle: AppHandle,
    request: SkillPythonRequest,
) -> Result<SkillPythonStatus, String> {
    let (_, runtime_dir) = validate_python_request(&app_handle, &request)?;
    Ok(inspect_python_status(&runtime_dir).await)
}

async fn inspect_python_status(runtime_dir: &Path) -> SkillPythonStatus {
    let managed = managed_python_path(runtime_dir);
    if managed.is_file() {
        let version = python_version(&managed).await;
        return SkillPythonStatus {
            available: version.is_some(),
            managed: true,
            interpreter: Some(managed.to_string_lossy().to_string()),
            version,
        };
    }
    match resolve_python_interpreter().await {
        Ok((interpreter, version)) => SkillPythonStatus {
            available: true,
            managed: false,
            interpreter: Some(interpreter),
            version: Some(version),
        },
        Err(_) => SkillPythonStatus {
            available: false,
            managed: false,
            interpreter: None,
            version: None,
        },
    }
}

#[tauri::command]
pub async fn install_skill_python_dependencies(
    app_handle: AppHandle,
    manager: State<'_, SkillProcessManager>,
    request: InstallSkillPythonDependenciesRequest,
) -> Result<InstallSkillPythonDependenciesResult, String> {
    if request.packages.is_empty() || request.packages.len() > 20 {
        return Err("Choose between 1 and 20 Python packages".to_string());
    }
    for package in &request.packages {
        validate_python_package_spec(package)?;
    }
    let execution_id = dependency_execution_id(request.execution_id.as_deref())?;
    let pending = register_pending_execution(&manager, &execution_id).await?;
    let result = async {
        let base_request = SkillPythonRequest {
            skill_id: request.skill_id,
            skill_root: request.skill_root,
            runtime_dir: request.runtime_dir,
        };
        let (_, runtime_dir) = validate_python_request(&app_handle, &base_request)?;
        let runtime_lock = lock_for_runtime(&manager, &runtime_dir).await;
        let _runtime_guard = acquire_runtime_lock(runtime_lock, &pending).await?;
        ensure_not_cancelled(&pending)?;
        let managed = ensure_managed_python(&manager, &execution_id, &runtime_dir).await?;

        let mut command = Command::new(&managed);
        command.args([
            "-I",
            "-m",
            "pip",
            "install",
            "--no-input",
            "--disable-pip-version-check",
            "--only-binary=:all:",
        ]);
        command.args(&request.packages);
        command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped())
            .env_clear().env("PATH", skill_execution_path(&runtime_dir))
            .env("PYTHONNOUSERSITE", "1").kill_on_drop(true);
        inherit_platform_environment(&mut command);
        let output = execute_prepared_skill_process(
            &manager, execution_id.clone(), &runtime_dir, command, MAX_TIMEOUT_MS, None,
        ).await?;
        let stdout = output.stdout;
        let stderr = output.stderr;
        if output.cancelled {
            return Err("Python dependency installation was cancelled".to_string());
        }
        if output.timed_out {
            return Err("Python dependency installation timed out after 300 seconds".to_string());
        }
        if output.exit_code != 0 {
            return Err(format!("Python dependency installation failed: {stderr}"));
        }
        let version = python_version(&managed)
            .await
            .ok_or("The managed Python environment is not usable")?;
        Ok(InstallSkillPythonDependenciesResult {
            interpreter: managed.to_string_lossy().to_string(),
            version,
            packages: request.packages,
            stdout,
            stderr,
        })
    }.await;
    manager.pending.lock().await.remove(&execution_id);
    result
}

#[tauri::command]
pub async fn install_skill_node_dependencies(
    app_handle: AppHandle,
    manager: State<'_, SkillProcessManager>,
    request: InstallSkillNodeDependenciesRequest,
) -> Result<InstallSkillNodeDependenciesResult, String> {
    if request.packages.is_empty() || request.packages.len() > 20 {
        return Err("Choose between 1 and 20 Node.js packages".to_string());
    }
    for package in &request.packages {
        validate_node_package_spec(package)?;
    }
    let execution_id = dependency_execution_id(request.execution_id.as_deref())?;
    let pending = register_pending_execution(&manager, &execution_id).await?;
    let result = async {
        let base_request = SkillPythonRequest {
            skill_id: request.skill_id,
            skill_root: request.skill_root,
            runtime_dir: request.runtime_dir,
        };
        let (_, runtime_dir) = validate_python_request(&app_handle, &base_request)?;
        let runtime_lock = lock_for_runtime(&manager, &runtime_dir).await;
        let _runtime_guard = acquire_runtime_lock(runtime_lock, &pending).await?;
        ensure_not_cancelled(&pending)?;
        let node = inspect_command("node").await;
        let npm = inspect_command("npm").await;
        if !node.available || !npm.available {
            return Err("Node.js and npm must be installed before adding Skill packages".to_string());
        }
        let interpreter = node.path
            .ok_or("Node.js is unavailable; install Node.js before adding Skill packages")?;
        let version = node.version.ok_or("Failed to determine the Node.js version")?;
        let npm_path = npm.path
            .ok_or("npm is unavailable; install npm before adding Skill packages")?;
        let node_dir = ensure_canonical_directory(
            &runtime_dir.join("node").to_string_lossy(), "Skill Node.js environment",
        ).await?;
        if !node_dir.starts_with(&runtime_dir) {
            return Err("Skill Node.js environment escaped its managed runtime".to_string());
        }
        let mut arguments = vec![
            "--prefix".to_string(), node_dir.to_string_lossy().to_string(),
            "install".to_string(), "--ignore-scripts".to_string(),
            "--no-audit".to_string(), "--no-fund".to_string(), "--save-exact".to_string(),
            "--registry=https://registry.npmjs.org".to_string(),
        ];
        arguments.extend(request.packages.iter().cloned());
        let mut command = npm_command(Path::new(&npm_path), &arguments)?;
        command.current_dir(&node_dir)
            .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped())
            .env_clear().env("PATH", skill_execution_path(&runtime_dir))
            .env("npm_config_cache", node_dir.join("cache"))
            .env("npm_config_userconfig", node_dir.join(".npmrc"))
            .env("npm_config_ignore_scripts", "true")
            .env("TMPDIR", &runtime_dir).env("TEMP", &runtime_dir).env("TMP", &runtime_dir)
            .kill_on_drop(true);
        inherit_platform_environment(&mut command);
        let output = execute_prepared_skill_process(
            &manager, execution_id.clone(), &runtime_dir, command, MAX_TIMEOUT_MS, None,
        ).await?;
        let stdout = output.stdout;
        let stderr = output.stderr;
        if output.cancelled {
            return Err("Node.js dependency installation was cancelled".to_string());
        }
        if output.timed_out {
            return Err("Node.js dependency installation timed out after 300 seconds".to_string());
        }
        if output.exit_code != 0 {
            return Err(format!("Node.js dependency installation failed: {stderr}"));
        }
        Ok(InstallSkillNodeDependenciesResult {
            interpreter, version, packages: request.packages, stdout, stderr,
        })
    }.await;
    manager.pending.lock().await.remove(&execution_id);
    result
}

// Inspect distribution metadata without importing Skill packages. An absent
// environment is empty. A failed probe is unknown, never evidence to reinstall.
async fn python_packages(runtime: &Path) -> Option<BTreeMap<String, String>> {
    let python = managed_python_path(runtime);
    if !python.is_file() {
        return Some(BTreeMap::new());
    }
    let output = tokio::time::timeout(Duration::from_secs(5), Command::new(python)
        .args(["-I", "-B", "-c", concat!(
            "import importlib.metadata as m,json;",
            "print(json.dumps({d.metadata['Name']:d.version for d in m.distributions() if d.metadata['Name']}))"
        )])
        .stdin(Stdio::null()).stderr(Stdio::null()).kill_on_drop(true).output())
        .await.ok()?.ok()?;
    if !output.status.success() || output.stdout.len() > 128 * 1024 {
        return None;
    }
    serde_json::from_slice(&output.stdout).ok()
}

async fn node_packages(runtime: &Path) -> Option<BTreeMap<String, String>> {
    let root = runtime.join("node");
    let manifest = root.join("package.json");
    if !manifest.is_file() {
        return Some(BTreeMap::new());
    }
    let manifest = read_package_metadata(&manifest, runtime).await?;
    let mut packages = BTreeMap::new();
    if let Some(dependencies) = manifest.get("dependencies").and_then(|d| d.as_object()) {
        if dependencies.len() > 512 { return None; }
        for name in dependencies.keys() {
            validate_node_package_spec(name).ok()?;
            let file = root.join("node_modules").join(name).join("package.json");
            let package = read_package_metadata(&file, runtime).await?;
            packages.insert(name.clone(), package.get("version")?.as_str()?.to_owned());
        }
    }
    Some(packages)
}

async fn read_package_metadata(path: &Path, runtime: &Path) -> Option<serde_json::Value> {
    let file = tokio::fs::canonicalize(path).await.ok()?;
    if !file.starts_with(runtime) || !file.is_file() { return None; }
    let mut bytes = Vec::new();
    tokio::fs::File::open(file).await.ok()?.take(256 * 1024).read_to_end(&mut bytes).await.ok()?;
    serde_json::from_slice(&bytes).ok()
}

fn homebrew_path() -> Option<&'static Path> {
    if !cfg!(target_os = "macos") { return None; }
    ["/opt/homebrew/bin/brew", "/usr/local/bin/brew"].into_iter()
        .map(Path::new).find(|path| path.is_file())
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct InstallSkillProgramRequest {
    skill_id: String,
    skill_root: String,
    runtime_dir: String,
    execution_id: String,
    program: String,
}

// The host selects the package and every flag. Never execute setup instructions
// supplied as shell text by a Skill or install an arbitrary tap/formula.
#[tauri::command]
pub async fn install_skill_program(
    app_handle: AppHandle,
    manager: State<'_, SkillProcessManager>,
    request: InstallSkillProgramRequest,
) -> Result<(), String> {
    let brew = homebrew_path().ok_or("System installation requires Homebrew on macOS")?;
    let name = request.program.as_str();
    let package = match name {
        "python" | "node" | "pandoc" | "qpdf" | "tesseract" => name,
        "pdftoppm" | "pdftotext" => "poppler",
        "soffice" => "libreoffice",
        _ => return Err("Unsupported system program".into()),
    };
    let (_, runtime) = validate_python_request(&app_handle, &SkillPythonRequest {
        skill_id: request.skill_id, skill_root: request.skill_root, runtime_dir: request.runtime_dir,
    })?;
    let execution_id = dependency_execution_id(Some(&request.execution_id))?;
    let pending = register_pending_execution(&manager, &execution_id).await?;
    let result = async {
        let lock = lock_for_runtime(&manager, &runtime).await;
        let _guard = acquire_runtime_lock(lock, &pending).await?;
        let available = || async {
            if name == "python" { inspect_python_status(&runtime).await.available }
            else { inspect_command(name).await.available }
        };
        if available().await { return Ok(()); }
        let mut command = Command::new(brew);
        command.arg("install").arg(if name == "soffice" { "--cask" } else { "--formula" })
            .arg(package).current_dir("/").env_clear()
            .env("PATH", "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin")
            .env("HOMEBREW_NO_AUTO_UPDATE", "1").env("HOMEBREW_NO_INSTALL_CLEANUP", "1")
            .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
        inherit_platform_environment(&mut command);
        let output = execute_prepared_skill_process(
            &manager, execution_id.clone(), &runtime, command, MAX_TIMEOUT_MS, None,
        ).await?;
        if output.cancelled { return Err("System installation cancelled".into()); }
        if output.timed_out { return Err("System installation timed out".into()); }
        if output.exit_code != 0 || !available().await {
            return Err(format!("Homebrew could not provide {name}: {}", output.stderr));
        }
        Ok(())
    }.await;
    manager.pending.lock().await.remove(&execution_id);
    result
}

#[tauri::command]
pub async fn inspect_skill_environment(
    app_handle: AppHandle,
    request: SkillPythonRequest,
) -> Result<SkillEnvironmentStatus, String> {
    // The caller chooses a Skill, never an executable or a version command.
    let (_, runtime) = validate_python_request(&app_handle, &request)?;
    let python = inspect_python_status(&runtime).await;
    let (node, npm, bash, pandoc, soffice, pdftoppm, pdftotext, qpdf, tesseract, python_packages, node_packages) = tokio::join!(
        inspect_command("node"), inspect_command("npm"), inspect_command("bash"), inspect_command("pandoc"),
        inspect_command("soffice"), inspect_command("pdftoppm"), inspect_command("pdftotext"),
        inspect_command("qpdf"), inspect_command("tesseract"),
        python_packages(&runtime), node_packages(&runtime),
    );
    Ok(SkillEnvironmentStatus {
        system_installer: homebrew_path().map(|_| "homebrew"),
        sandbox: cfg!(target_os = "macos").then_some("macos-sandbox-exec"),
        python, node, npm, python_packages, node_packages, commands: vec![bash, pandoc, soffice, pdftoppm, pdftotext, qpdf, tesseract],
    })
}

#[tauri::command]
pub async fn cancel_skill_script(
    manager: State<'_, SkillProcessManager>,
    execution_id: String,
) -> Result<bool, String> {
    let execution_id = Uuid::parse_str(&execution_id)
        .map_err(|_| "Invalid Skill execution ID".to_string())?.to_string();
    let processes = manager.processes.lock().await;
    let process = processes.get(&execution_id).cloned();
    let pending = manager.pending.lock().await.get(&execution_id).cloned();
    if let Some(pending) = &pending {
        pending.store(true, Ordering::SeqCst);
    }
    if let Some(process) = &process {
        process.cancelled.store(true, Ordering::SeqCst);
    }
    drop(processes);
    let Some(process) = process else { return Ok(pending.is_some()); };
    terminate_process_tree(process.pid, false).await?;
    tokio::time::sleep(Duration::from_millis(500)).await;
    let still_active = manager.processes.lock().await.get(&execution_id)
        .map(|active| active.pid == process.pid).unwrap_or(false);
    if still_active {
        let _ = terminate_process_tree(process.pid, true).await;
    }
    Ok(true)
}

fn validate_arguments(args: &[String]) -> Result<(), String> {
    if args.len() > MAX_ARGUMENTS {
        return Err(format!(
            "Skill scripts accept at most {MAX_ARGUMENTS} arguments"
        ));
    }
    if args
        .iter()
        .any(|argument| argument.as_bytes().len() > MAX_ARGUMENT_BYTES || argument.contains('\0'))
    {
        return Err("Invalid Skill script argument".to_string());
    }
    Ok(())
}

fn validate_hash(hash: &str) -> Result<(), String> {
    if hash.len() != 64 || !hash.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err("Invalid Skill code or script hash".to_string());
    }
    Ok(())
}

async fn lock_for_runtime(manager: &SkillProcessManager, runtime_dir: &Path) -> Arc<Mutex<()>> {
    manager.runtime_locks.lock().await
        .entry(runtime_dir.to_path_buf()).or_insert_with(|| Arc::new(Mutex::new(()))).clone()
}

async fn acquire_runtime_lock(
    runtime_lock: Arc<Mutex<()>>,
    cancelled: &AtomicBool,
) -> Result<tokio::sync::OwnedMutexGuard<()>, String> {
    let waiting = runtime_lock.lock_owned();
    tokio::pin!(waiting);
    loop {
        ensure_not_cancelled(cancelled)?;
        tokio::select! {
            guard = &mut waiting => {
                ensure_not_cancelled(cancelled)?;
                return Ok(guard);
            }
            _ = tokio::time::sleep(Duration::from_millis(100)) => {}
        }
    }
}

fn dependency_execution_id(value: Option<&str>) -> Result<String, String> {
    match value {
        Some(value) => Uuid::parse_str(value).map(|value| value.to_string())
            .map_err(|_| "Invalid Skill dependency execution ID".to_string()),
        None => Ok(Uuid::new_v4().to_string()),
    }
}

async fn register_pending_execution(manager: &SkillProcessManager, execution_id: &str) -> Result<Arc<AtomicBool>, String> {
    let processes = manager.processes.lock().await;
    let mut pending = manager.pending.lock().await;
    if processes.contains_key(execution_id) || pending.contains_key(execution_id) {
        return Err("Skill execution ID is already active".to_string());
    }
    let cancelled = Arc::new(AtomicBool::new(false));
    pending.insert(execution_id.to_string(), cancelled.clone());
    Ok(cancelled)
}

fn ensure_not_cancelled(cancelled: &AtomicBool) -> Result<(), String> {
    if cancelled.load(Ordering::SeqCst) {
        Err("Skill execution was cancelled before it started".to_string())
    } else {
        Ok(())
    }
}

fn validate_relative_script_id(script_id: &str) -> Result<(), String> {
    let path = Path::new(script_id);
    if script_id.is_empty()
        || path.is_absolute()
        || script_id.contains('\\')
        || script_id
            .split('/')
            .any(|segment| segment.is_empty() || segment == "." || segment == "..")
    {
        return Err("Skill script ID must be relative to scripts/".to_string());
    }
    if path
        .components()
        .any(|component| !matches!(component, Component::Normal(_)))
    {
        return Err("Skill script ID contains an unsafe path component".to_string());
    }
    Ok(())
}

fn validate_skill_root(
    app_handle: &AppHandle,
    skill_root: &Path,
    skill_id: &str,
) -> Result<(), String> {
    let app_data = app_handle
        .path()
        .app_data_dir()
        .map_err(|error| format!("Failed to resolve app data directory: {error}"))?;
    let known_roots = [
        app_data.join("skills").join(skill_id),
        app_data.join("article").join("skills").join(skill_id),
    ];
    if known_roots.iter().any(|root| {
        std::fs::canonicalize(root)
            .map(|root| root == skill_root)
            .unwrap_or(false)
    }) {
        return Ok(());
    }
    if skill_root.ends_with(Path::new("skills").join(skill_id)) {
        return Ok(());
    }
    Err("Skill root does not match the requested Skill ID".to_string())
}

fn validate_output_directory(output_dir: &Path, skill_id: &str) -> Result<(), String> {
    let base = Path::new("outputs").join(skill_id);
    let run_directory = output_dir.file_name().and_then(|name| name.to_str())
        .and_then(|name| Uuid::parse_str(name).ok()).is_some()
        && output_dir.parent().and_then(|path| path.file_name()).map(|name| name == "runs").unwrap_or(false)
        && output_dir.parent().and_then(Path::parent).map(|path| path.ends_with(&base)).unwrap_or(false);
    if output_dir.ends_with(&base) || run_directory {
        Ok(())
    } else {
        Err("Skill output directory must be outputs/<skill-id> or its runs/<task-id> directory".to_string())
    }
}

fn validate_runtime_directory(
    runtime_dir: &Path,
    skill_root: &Path,
    skill_id: &str,
) -> Result<(), String> {
    let scoped_runtime = runtime_dir.file_name().map(|name| name == skill_id).unwrap_or(false)
        && runtime_dir.parent().and_then(Path::parent)
            .and_then(Path::file_name).map(|name| name == "skill-runtimes").unwrap_or(false);
    let allowed = runtime_dir.starts_with(skill_root.join("runtime"))
        || runtime_dir.ends_with(Path::new("skill-runtimes").join(skill_id))
        || scoped_runtime;
    if allowed {
        Ok(())
    } else {
        Err("Skill runtime directory is outside the allowed Skill runtime roots".to_string())
    }
}

fn validate_managed_runtime_directory(
    app_handle: &AppHandle,
    runtime_dir: &Path,
    requested: &str,
    skill_root: &Path,
    skill_id: &str,
) -> Result<(), String> {
    validate_runtime_directory(runtime_dir, skill_root, skill_id)?;
    let requested_app_data = app_handle.path().app_data_dir()
        .map_err(|error| format!("Failed to resolve app data directory: {error}"))?;
    let app_data = std::fs::canonicalize(&requested_app_data)
        .map_err(|error| format!("Failed to resolve managed Skill runtime root: {error}"))?;
    let requested_relative = Path::new(requested).strip_prefix(&requested_app_data)
        .or_else(|_| Path::new(requested).strip_prefix(&app_data))
        .map_err(|_| "Skill runtime must be inside app data".to_string())?;
    if runtime_dir != app_data.join(requested_relative) {
        return Err("Skill runtime directory must not redirect into another scope or outside app data".to_string());
    }
    let managed_root = app_data.join("skill-runtimes");
    let relative = runtime_dir.strip_prefix(&managed_root)
        .map_err(|_| "Skill runtime directory must remain below app data/skill-runtimes".to_string())?;
    let parts: Vec<_> = relative.components().collect();
    if parts.len() != 2 || runtime_dir.starts_with(skill_root) {
        return Err("Skill runtime must use an isolated scope directory outside the installed package".to_string());
    }
    let scope = parts[0].as_os_str().to_str().ok_or("Invalid Skill runtime scope")?;
    let project_scope = scope.strip_prefix("project-")
        .map(|hash| hash.len() == 16 && hash.bytes().all(|byte| byte.is_ascii_hexdigit()))
        .unwrap_or(false);
    if scope != "global" && !project_scope {
        return Err("Skill runtime scope must be global or project-<workspace-hash>".to_string());
    }
    let global_skill = std::fs::canonicalize(app_data.join("skills").join(skill_id))
        .map(|root| root == skill_root).unwrap_or(false);
    if (scope == "global") != global_skill {
        return Err("Skill runtime scope does not match the installed Skill scope".to_string());
    }
    if parts[1].as_os_str() != std::ffi::OsStr::new(skill_id) {
        return Err("Managed Skill runtime does not match the requested Skill".to_string());
    }
    Ok(())
}

fn validate_absolute_path(path: &str, label: &str) -> Result<(), String> {
    let parsed = Path::new(path);
    if !parsed.is_absolute() || path.contains('\0')
        || parsed.components().any(|part| matches!(part, Component::ParentDir | Component::CurDir)) {
        return Err(format!("{label} must be an absolute path without traversal"));
    }
    Ok(())
}

fn canonical_directory(path: &str, label: &str) -> Result<PathBuf, String> {
    let path = std::fs::canonicalize(path)
        .map_err(|error| format!("Failed to resolve {label}: {error}"))?;
    if !path.is_dir() {
        return Err(format!("{label} is not a directory"));
    }
    Ok(path)
}

async fn ensure_canonical_directory(path: &str, label: &str) -> Result<PathBuf, String> {
    tokio::fs::create_dir_all(path)
        .await
        .map_err(|error| format!("Failed to create {label}: {error}"))?;
    canonical_directory(path, label)
}

async fn verify_hash(path: &Path, expected: &str) -> Result<(), String> {
    let bytes = tokio::fs::read(path)
        .await
        .map_err(|error| format!("Failed to read Skill script: {error}"))?;
    let actual = format!("{:x}", Sha256::digest(bytes));
    if actual.eq_ignore_ascii_case(expected) {
        Ok(())
    } else {
        Err("Skill script hash changed after approval".to_string())
    }
}

fn validate_python_request(
    app_handle: &AppHandle,
    request: &SkillPythonRequest,
) -> Result<(PathBuf, PathBuf), String> {
    if !is_safe_identifier(&request.skill_id, 64) {
        return Err("Invalid Skill ID".to_string());
    }
    validate_absolute_path(&request.runtime_dir, "Skill runtime directory")?;
    let skill_root = canonical_directory(&request.skill_root, "Skill root")?;
    validate_skill_root(app_handle, &skill_root, &request.skill_id)?;
    let runtime_dir = std::fs::create_dir_all(&request.runtime_dir)
        .map(|_| ())
        .and_then(|_| std::fs::canonicalize(&request.runtime_dir))
        .map_err(|error| format!("Failed to resolve Skill runtime directory: {error}"))?;
    validate_managed_runtime_directory(app_handle, &runtime_dir, &request.runtime_dir, &skill_root, &request.skill_id)?;
    Ok((skill_root, runtime_dir))
}

fn managed_python_path(runtime_dir: &Path) -> PathBuf {
    if cfg!(windows) {
        runtime_dir
            .join("python-env")
            .join("Scripts")
            .join("python.exe")
    } else {
        runtime_dir.join("python-env").join("bin").join("python")
    }
}

async fn ensure_managed_python(
    manager: &SkillProcessManager,
    execution_id: &str,
    runtime_dir: &Path,
) -> Result<PathBuf, String> {
    let managed = managed_python_path(runtime_dir);
    let env_dir = runtime_dir.join("python-env");
    if let Ok(metadata) = std::fs::symlink_metadata(&env_dir) {
        if metadata.file_type().is_symlink() || !metadata.is_dir() {
            return Err("The Skill Python environment must be a managed directory".to_string());
        }
    }
    if python_version(&managed).await.is_some() {
        return Ok(managed);
    }
    let (base, _) = resolve_python_interpreter().await?;
    let mut command = Command::new(base);
    command.args(["-I", "-m", "venv"]).arg(&env_dir)
        .current_dir(runtime_dir)
        .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped())
        .kill_on_drop(true);
    let output = execute_prepared_skill_process(
        manager, execution_id.to_string(), runtime_dir, command, 120_000, None,
    ).await?;
    if output.cancelled {
        return Err("Python environment initialization was cancelled".to_string());
    }
    if output.timed_out {
        return Err("Timed out while creating the isolated Python environment".to_string());
    }
    if output.exit_code != 0 {
        return Err(format!("Failed to create the isolated Python environment: {}", output.stderr));
    }
    if python_version(&managed).await.is_none() {
        return Err("The managed Python environment is not usable".to_string());
    }
    Ok(managed)
}

fn validate_node_package_spec(package: &str) -> Result<(), String> {
    let pattern = Regex::new(concat!(
        r"^(?:@[a-z0-9][a-z0-9._-]*/)?[a-z0-9][a-z0-9._-]*",
        r"(?:@(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)",
        r"(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?)?$"
    )).expect("valid Node.js registry package regex");
    if package.len() > 256 || !pattern.is_match(package) {
        return Err(format!("Unsafe Node.js package specification: {package}. Use a registry package name with an optional exact semantic version; URLs, paths, tags, ranges, aliases, and flags are not allowed."));
    }
    Ok(())
}

fn command_candidates(name: &str) -> Vec<PathBuf> {
    let mut directories: Vec<PathBuf> = std::env::var_os("PATH")
        .map(|path| std::env::split_paths(&path).collect()).unwrap_or_default();
    directories.extend(["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"]
        .into_iter().map(PathBuf::from));
    if let Some(home) = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")) {
        directories.push(PathBuf::from(&home).join(".local/bin"));
        directories.push(PathBuf::from(&home).join(".volta/bin"));
        directories.push(PathBuf::from(&home).join(".local/share/mise/shims"));
        directories.push(PathBuf::from(&home).join(".asdf/shims"));
        directories.push(PathBuf::from(&home).join("Applications/LibreOffice.app/Contents/MacOS"));
        if matches!(name, "node" | "npm") {
            let nvm = std::env::var_os("NVM_DIR").map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from(home).join(".nvm"));
            if let Ok(installs) = std::fs::read_dir(nvm.join("versions/node")) {
                let mut versions = installs.flatten().filter_map(|entry| {
                    let version = entry.file_name().to_str()?.strip_prefix('v')?
                        .split('.').map(str::parse::<u32>).collect::<Result<Vec<_>, _>>().ok()?;
                    Some((version, entry.path().join("bin")))
                }).collect::<Vec<_>>();
                versions.sort_unstable_by(|a, b| b.0.cmp(&a.0));
                directories.extend(versions.into_iter().map(|(_, bin)| bin));
            }
        }
    }
    directories.push(PathBuf::from("/Applications/LibreOffice.app/Contents/MacOS"));
    for variable in ["ProgramFiles", "ProgramFiles(x86)"] {
        if let Some(root) = std::env::var_os(variable) {
            let root = PathBuf::from(root);
            directories.extend([root.join("nodejs"), root.join("LibreOffice/program"),
                root.join("Tesseract-OCR")]);
        }
    }
    if let Some(app_data) = std::env::var_os("APPDATA") {
        directories.push(PathBuf::from(app_data).join("npm"));
    }
    if let Some(local_app_data) = std::env::var_os("LOCALAPPDATA") {
        let local_app_data = PathBuf::from(local_app_data);
        directories.extend([local_app_data.join("Volta/bin"), local_app_data.join("mise/shims"),
            local_app_data.join("Programs/nodejs")]);
    }
    let filenames = if cfg!(windows) {
        vec![format!("{name}.exe"), format!("{name}.cmd"), name.to_string()]
    } else { vec![name.to_string()] };
    let mut seen = HashSet::new();
    directories.into_iter().filter(|path| path.is_absolute())
        .flat_map(|directory| filenames.iter().map(move |file| directory.join(file)))
        .filter(|path| path.is_file() && seen.insert(path.clone())).collect()
}

async fn inspect_command(name: &str) -> SkillCommandStatus {
    let arguments: Vec<String> = match name {
        "node" | "npm" | "bash" | "pandoc" | "qpdf" | "tesseract" => vec!["--version".to_string()],
        "soffice" => vec!["--headless".to_string(), "--version".to_string()],
        "pdftoppm" | "pdftotext" => vec!["-v".to_string()],
        _ => return SkillCommandStatus { name: name.to_string(), available: false, path: None, version: None },
    };
    for path in command_candidates(name) {
        let mut command = if name == "npm" {
            match npm_command(&path, &arguments) { Ok(command) => command, Err(_) => continue }
        } else {
            let mut command = Command::new(&path);
            command.args(&arguments);
            command
        };
        command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped())
            .env("PATH", discovery_path()).kill_on_drop(true);
        let output = tokio::time::timeout(Duration::from_secs(5), command.output()).await;
        if let Ok(Ok(output)) = output {
            if output.status.success() {
                let stdout = String::from_utf8_lossy(&output.stdout);
                let stderr = String::from_utf8_lossy(&output.stderr);
                let version = stdout.lines().chain(stderr.lines()).find(|line| !line.trim().is_empty())
                    .map(|line| line.trim().chars().take(200).collect::<String>());
                return SkillCommandStatus {
                    name: name.to_string(), available: true,
                    path: Some(path.to_string_lossy().to_string()), version,
                };
            }
        }
    }
    SkillCommandStatus { name: name.to_string(), available: false, path: None, version: None }
}

fn discovery_path() -> std::ffi::OsString {
    let mut paths: Vec<PathBuf> = std::env::var_os("PATH")
        .map(|value| std::env::split_paths(&value).collect()).unwrap_or_default();
    for name in ["node", "npm", "soffice", "pandoc", "pdftoppm", "pdftotext", "qpdf", "tesseract"] {
        for candidate in command_candidates(name) {
            if let Some(parent) = candidate.parent() {
                paths.push(parent.to_path_buf());
            }
        }
    }
    std::env::join_paths(paths).unwrap_or_else(|_| std::env::var_os("PATH").unwrap_or_default())
}

fn skill_execution_path(runtime_dir: &Path) -> std::ffi::OsString {
    let mut paths = vec![
        managed_python_path(runtime_dir).parent().unwrap_or(runtime_dir).to_path_buf(),
        runtime_dir.join("node/node_modules/.bin"),
    ];
    paths.extend(std::env::split_paths(&discovery_path()));
    std::env::join_paths(paths).unwrap_or_else(|_| discovery_path())
}

fn inherit_platform_environment(command: &mut Command) {
    for name in ["HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "SystemRoot", "WINDIR", "COMSPEC", "LANG", "LC_ALL"] {
        if let Some(value) = std::env::var_os(name) {
            command.env(name, value);
        }
    }
}

#[cfg(not(windows))]
fn npm_command(path: &Path, args: &[String]) -> Result<Command, String> {
    let mut command = Command::new(path);
    command.args(args);
    Ok(command)
}

#[cfg(windows)]
fn npm_command(path: &Path, args: &[String]) -> Result<Command, String> {
    use std::os::windows::process::CommandExt;
    if path.extension().and_then(|value| value.to_str()) != Some("cmd") {
        let mut command = Command::new(path);
        command.args(args);
        return Ok(command);
    }
    let quote = |value: &str| -> Result<String, String> {
        if value.chars().any(|character| matches!(character, '"' | '%' | '\r' | '\n')) {
            return Err("npm paths or arguments contain unsupported Windows command characters".to_string());
        }
        Ok(format!("\"{value}\""))
    };
    let mut parts = vec![quote(&path.to_string_lossy())?];
    for argument in args { parts.push(quote(argument)?); }
    let comspec = std::env::var_os("COMSPEC").unwrap_or_else(|| "cmd.exe".into());
    let mut command = Command::new(comspec);
    command.args(["/d", "/s", "/v:off", "/c"]);
    command.as_std_mut().raw_arg(format!("\"{}\"", parts.join(" ")));
    Ok(command)
}

fn validate_python_package_spec(package: &str) -> Result<(), String> {
    let pattern = Regex::new(
        r"^[A-Za-z0-9][A-Za-z0-9._-]*(?:\[[A-Za-z0-9_,.-]+\])?(?:(?:==|!=|~=|>=|<=|>|<)[A-Za-z0-9][A-Za-z0-9.*+!_-]*)?(?:,(?:==|!=|~=|>=|<=|>|<)[A-Za-z0-9][A-Za-z0-9.*+!_-]*)*$",
    )
    .expect("valid Python package regex");
    if package.len() > 160
        || !pattern.is_match(package)
        || package.contains('@')
        || package.starts_with('-')
    {
        Err(format!(
            "Unsafe Python package specification: {package}. URLs, paths, flags, and environment markers are not allowed."
        ))
    } else {
        Ok(())
    }
}

fn parse_python_version(value: &str) -> Option<(u32, u32, u32)> {
    let mut parts = value.trim().split('.');
    Some((
        parts.next()?.parse().ok()?,
        parts.next()?.parse().ok()?,
        parts.next()?.parse().ok()?,
    ))
}

async fn python_version(candidate: &Path) -> Option<String> {
    let output = tokio::time::timeout(Duration::from_secs(5), Command::new(candidate)
        .args([
            "-I",
            "-c",
            "import sys; print('.'.join(map(str, sys.version_info[:3])))",
        ])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .output())
        .await
        .ok()?.ok()?;
    if !output.status.success() {
        return None;
    }
    let version = String::from_utf8(output.stdout).ok()?.trim().to_string();
    parse_python_version(&version).map(|_| version)
}

fn python_candidates() -> Vec<PathBuf> {
    let mut candidates = Vec::new();
    for name in [
        "python3.13",
        "python3.12",
        "python3.11",
        "python3.10",
        "python3",
        "python",
    ] {
        candidates.push(PathBuf::from(name));
    }
    if let Some(home) = std::env::var_os("HOME") {
        let home = PathBuf::from(home);
        for root in [
            home.join(".local/share/uv/python"),
            home.join(".pyenv/versions"),
        ] {
            if let Ok(entries) = std::fs::read_dir(root) {
                for entry in entries.flatten() {
                    let bin = entry.path().join("bin");
                    for name in [
                        "python3.13",
                        "python3.12",
                        "python3.11",
                        "python3.10",
                        "python3",
                    ] {
                        let candidate = bin.join(name);
                        if candidate.is_file() {
                            candidates.push(candidate);
                        }
                    }
                }
            }
        }
    }
    for prefix in ["/opt/homebrew/bin", "/usr/local/bin"] {
        for name in [
            "python3.13",
            "python3.12",
            "python3.11",
            "python3.10",
            "python3",
        ] {
            let candidate = Path::new(prefix).join(name);
            if candidate.is_file() {
                candidates.push(candidate);
            }
        }
    }
    let mut seen = HashSet::new();
    candidates
        .into_iter()
        .filter(|candidate| seen.insert(candidate.clone()))
        .collect()
}

async fn resolve_python_interpreter() -> Result<(String, String), String> {
    let mut available = Vec::new();
    for candidate in python_candidates() {
        if let Some(version) = python_version(&candidate).await {
            if let Some(parsed) = parse_python_version(&version) {
                available.push((parsed, candidate.to_string_lossy().to_string(), version));
            }
        }
    }
    available.sort_by(|left, right| right.0.cmp(&left.0));
    available
        .into_iter()
        .next()
        .map(|(_, interpreter, version)| (interpreter, version))
        .ok_or_else(|| "Required interpreter is unavailable for python".to_string())
}

struct SkillProgram {
    path: String,
    node_import_hook: bool,
}

impl SkillProgram {
    fn plain(path: String) -> Self {
        Self { path, node_import_hook: false }
    }
}

async fn resolve_interpreter(
    script_type: &str, manager: &SkillProcessManager, execution_id: &str, runtime_dir: &Path,
) -> Result<SkillProgram, String> {
    match script_type {
        "python" => {
            let managed = ensure_managed_python(manager, execution_id, runtime_dir).await?;
            Ok(SkillProgram::plain(managed.to_string_lossy().into_owned()))
        }
        "javascript" | "javascript-module" => {
            let node = inspect_command("node").await;
            let path = node.path.ok_or("Node.js is unavailable")?;
            let supports_register = node.version.as_deref()
                .and_then(|v| parse_python_version(v.trim_start_matches('v')))
                .is_some_and(|v| v >= (20, 6, 0) || (v.0 == 18 && v.1 >= 19));
            Ok(SkillProgram {
                path,
                node_import_hook: supports_register && runtime_dir.join("node/node_modules").is_dir(),
            })
        }
        "bash" | "shell" => {
            let bash = inspect_command("bash").await;
            Ok(SkillProgram::plain(bash.path.ok_or("Bash is unavailable")?))
        }
        _ => Err(format!("Unsupported Skill script type: {script_type}")),
    }
}

fn build_command_args(
    script_type: &str,
    script_path: &Path,
    scripts_root: &Path,
    args: &[String],
) -> Vec<String> {
    let script = script_path.to_string_lossy().to_string();
    let mut command_args = match script_type {
        "python" => vec![
            "-I".to_string(),
            "-B".to_string(),
            "-c".to_string(),
            concat!(
                "import os,runpy,sys;",
                "sys.stdout.reconfigure(line_buffering=True);",
                "root=sys.argv.pop(1);script=sys.argv.pop(1);",
                "sys.path[:0]=[os.path.dirname(script),root];",
                "sys.argv[0]=script;runpy.run_path(script,run_name='__main__')"
            )
            .to_string(),
            scripts_root.to_string_lossy().to_string(),
            script,
        ],
        "bash" | "shell" => vec!["--noprofile".to_string(), "--norc".to_string(), script],
        _ => vec![script],
    };
    command_args.extend(args.iter().cloned());
    command_args
}

fn node_import_hook() -> String {
    // NODE_PATH handles require(). For ESM bare imports, retry resolution
    // relative to the managed npm prefix, preserving package exports.
    let loader = r#"
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
export async function resolve(name, context, next) {
  try { return await next(name, context); }
  catch (error) {
    if (error.code !== 'ERR_MODULE_NOT_FOUND' || !/^[@a-zA-Z0-9_]/.test(name) || name.includes(':')) throw error;
    const parentURL = pathToFileURL(join(process.env.SKILL_RUNTIME_DIR, 'node', 'entry.mjs')).href;
    return next(name, { ...context, parentURL });
  }
}"#;
    let hook = format!("data:text/javascript,{}", urlencoding::encode(loader));
    let register = format!("import {{register}} from 'node:module'; register({hook:?});");
    format!("data:text/javascript,{}", urlencoding::encode(&register))
}

#[cfg(test)]
async fn capture_stream<R: AsyncRead + Unpin>(reader: R, log_path: PathBuf) -> Result<CaptureResult, String> {
    capture_progress(reader, log_path, None, "stdout").await
}

async fn capture_progress<R>(
    mut reader: R, log_path: PathBuf, on_output: Option<Channel<String>>, stream: &str,
) -> Result<CaptureResult, String>
where
    R: AsyncRead + Unpin,
{
    let mut log = tokio::fs::File::create(&log_path)
        .await
        .map_err(|error| format!("Failed to create Skill execution log: {error}"))?;
    let mut buffer = [0_u8; 8192];
    let mut tail = Vec::new();
    let mut last_update: Option<Instant> = None;
    let mut logged = 0_usize;
    let mut truncated = false;
    loop {
        let read = reader
            .read(&mut buffer)
            .await
            .map_err(|error| format!("Failed to read Skill process output: {error}"))?;
        if read == 0 {
            break;
        }
        if let Some(channel) = &on_output {
            if last_update.is_none_or(|at| at.elapsed() >= Duration::from_millis(350)) {
                let sample = String::from_utf8_lossy(&buffer[read.saturating_sub(512)..read]);
                let _ = channel.send(format!("{stream} · {}", sample.trim()));
                last_update = Some(Instant::now());
            }
        }
        if logged < MAX_LOG_BYTES {
            let writable = read.min(MAX_LOG_BYTES - logged);
            log.write_all(&buffer[..writable])
                .await
                .map_err(|error| format!("Failed to write Skill execution log: {error}"))?;
            logged += writable;
            truncated |= writable < read;
        } else {
            truncated = true
        }
        tail.extend_from_slice(&buffer[..read]);
        if tail.len() > MAX_CAPTURE_BYTES {
            tail.drain(..tail.len() - MAX_CAPTURE_BYTES);
            truncated = true;
        }
    }
    log.flush()
        .await
        .map_err(|error| format!("Failed to flush Skill execution log: {error}"))?;
    let text = String::from_utf8_lossy(&tail).to_string();
    let lines: Vec<&str> = text.lines().collect();
    let tail = if lines.len() > MAX_CAPTURE_LINES {
        truncated = true;
        lines[lines.len() - MAX_CAPTURE_LINES..].join("\n")
    } else {
        text
    };
    Ok(CaptureResult { tail, truncated })
}

async fn finish_capture(
    mut task: tokio::task::JoinHandle<Result<CaptureResult, String>>,
    log_path: &Path,
) -> Result<CaptureResult, String> {
    match tokio::time::timeout(Duration::from_secs(3), &mut task).await {
        Ok(result) => result.map_err(|error| format!("Skill output task failed: {error}"))?,
        Err(_) => {
            task.abort();
            let _ = task.await;
            let mut log = tokio::fs::File::open(log_path).await
                .map_err(|error| format!("Failed to read captured Skill output: {error}"))?;
            let length = log.metadata().await.map(|metadata| metadata.len()).unwrap_or(0);
            if length > MAX_CAPTURE_BYTES as u64 {
                log.seek(SeekFrom::End(-(MAX_CAPTURE_BYTES as i64))).await
                    .map_err(|error| format!("Failed to read Skill output tail: {error}"))?;
            }
            let mut bytes = Vec::new();
            log.take(MAX_CAPTURE_BYTES as u64).read_to_end(&mut bytes).await
                .map_err(|error| format!("Failed to read Skill output tail: {error}"))?;
            let text = String::from_utf8_lossy(&bytes).to_string();
            let lines: Vec<_> = text.lines().collect();
            Ok(CaptureResult {
                tail: lines[lines.len().saturating_sub(MAX_CAPTURE_LINES)..].join("\n"),
                truncated: true,
            })
        }
    }
}

fn is_safe_identifier(value: &str, max_len: usize) -> bool {
    !value.is_empty()
        && value.len() <= max_len
        && !value.starts_with('-')
        && !value.ends_with('-')
        && value
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
}

#[cfg(unix)]
fn configure_process_group(command: &mut Command) {
    command.process_group(0);
}
#[cfg(not(unix))]
fn configure_process_group(_command: &mut Command) {}

#[cfg(unix)]
async fn terminate_process_tree(pid: u32, force: bool) -> Result<(), String> {
    let signal = if force { "-KILL" } else { "-TERM" };
    let status = Command::new("kill")
        .args([signal, &format!("-{pid}")])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .await
        .map_err(|error| format!("Failed to stop Skill process group: {error}"))?;
    if status.success() {
        Ok(())
    } else {
        Err("Failed to stop Skill process group".to_string())
    }
}

#[cfg(windows)]
async fn terminate_process_tree(pid: u32, _force: bool) -> Result<(), String> {
    let status = Command::new("taskkill")
        .args(["/PID", &pid.to_string(), "/T", "/F"])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .await
        .map_err(|error| format!("Failed to stop Skill process tree: {error}"))?;
    if status.success() {
        Ok(())
    } else {
        Err("Failed to stop Skill process tree".to_string())
    }
}

#[cfg(not(any(unix, windows)))]
async fn terminate_process_tree(_pid: u32, _force: bool) -> Result<(), String> {
    Err("Skill process cancellation is unavailable on this platform".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_script_identifiers() {
        assert!(validate_relative_script_id("convert.py").is_ok());
        assert!(validate_relative_script_id("office/unpack.py").is_ok());
        assert!(validate_relative_script_id("../escape.py").is_err());
        assert!(validate_relative_script_id("/tmp/escape.py").is_err());
        assert!(validate_relative_script_id("office//unpack.py").is_err());
    }

    #[test]
    fn validates_skill_identifiers() {
        assert!(is_safe_identifier("pdf-tools", 64));
        assert!(!is_safe_identifier("PDF-Tools", 64));
        assert!(!is_safe_identifier("-pdf", 64));
        assert!(!is_safe_identifier("pdf_unsafe", 64));
    }

    #[test]
    fn validates_output_suffix() {
        assert!(validate_output_directory(Path::new("/tmp/article/outputs/pdf"), "pdf").is_ok());
        assert!(validate_output_directory(Path::new("/tmp/article/outputs/other"), "pdf").is_err());
    }

    #[test]
    fn validates_runtime_roots() {
        let skill = Path::new("/tmp/skills/pdf");
        assert!(
            validate_runtime_directory(Path::new("/tmp/skills/pdf/runtime/run"), skill, "pdf")
                .is_ok()
        );
        assert!(
            validate_runtime_directory(Path::new("/tmp/skill-runtimes/pdf"), skill, "pdf").is_ok()
        );
        assert!(validate_runtime_directory(Path::new("/tmp/private"), skill, "pdf").is_err());
    }

    #[test]
    fn python_launcher_keeps_isolation_and_allows_skill_local_imports() {
        let args = build_command_args(
            "python",
            Path::new("/tmp/skills/xlsx/scripts/recalc.py"),
            Path::new("/tmp/skills/xlsx/scripts"),
            &["book.xlsx".to_string()],
        );
        assert_eq!(&args[..3], ["-I", "-B", "-c"]);
        assert!(args[3].contains("sys.path[:0]"));
        assert_eq!(args[4], "/tmp/skills/xlsx/scripts");
        assert_eq!(args[5], "/tmp/skills/xlsx/scripts/recalc.py");
        assert_eq!(args[6], "book.xlsx");
    }

    #[test]
    fn validates_python_package_specs() {
        assert!(validate_python_package_spec("pypdf>=5").is_ok());
        assert!(validate_python_package_spec("Pillow").is_ok());
        assert!(validate_python_package_spec("openpyxl>=3.1,<4").is_ok());
        assert!(validate_python_package_spec("requests[socks]==2.32.4").is_ok());
        assert!(validate_python_package_spec("https://example.com/pkg.whl").is_err());
        assert!(validate_python_package_spec("../local-package").is_err());
        assert!(validate_python_package_spec("--index-url").is_err());
        assert!(validate_python_package_spec("package; os_name == 'posix'").is_err());
        assert!(validate_python_package_spec("owner/package@main").is_err());
    }

    #[test]
    fn parses_python_versions_for_ordering() {
        assert_eq!(parse_python_version("3.12.10\n"), Some((3, 12, 10)));
        assert_eq!(parse_python_version("3.9.6"), Some((3, 9, 6)));
        assert_eq!(parse_python_version("Python 3.12.1"), None);
    }

    #[test]
    fn managed_python_stays_below_the_skill_runtime() {
        let runtime = Path::new("/tmp/skill-runtimes/pdf");
        let interpreter = managed_python_path(runtime);
        assert!(interpreter.starts_with(runtime.join("python-env")));
    }

    #[tokio::test]
    async fn truncates_large_process_output_and_keeps_a_log() {
        let directory = std::env::temp_dir().join(format!("notegen-output-{}", Uuid::new_v4()));
        tokio::fs::create_dir_all(&directory).await.unwrap();
        let log_path = directory.join("stdout.log");
        let (mut writer, reader) = tokio::io::duplex(MAX_CAPTURE_BYTES * 2);
        let payload = vec![b'x'; MAX_CAPTURE_BYTES + 1024];
        let write_task = tokio::spawn(async move {
            writer.write_all(&payload).await.unwrap();
        });
        let captured = capture_stream(reader, log_path.clone()).await.unwrap();
        write_task.await.unwrap();
        assert!(captured.truncated);
        assert!(captured.tail.len() <= MAX_CAPTURE_BYTES);
        assert_eq!(
            tokio::fs::metadata(log_path).await.unwrap().len(),
            (MAX_CAPTURE_BYTES + 1024) as u64
        );
        tokio::fs::remove_dir_all(directory).await.unwrap();
    }
}
