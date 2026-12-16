use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::env;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Arc;
use tauri::State;
use tauri::{AppHandle, Emitter, Runtime};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command as TokioCommand;
use tokio::sync::Mutex;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RuntimeKind {
    Npx,
    Uvx,
    Python,
    Python3,
    Bunx,
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RuntimeRequirement {
    pub launcher: String,
    pub kind: RuntimeKind,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallRecipe {
    pub id: &'static str,
    pub title: &'static str,
    pub command_preview: &'static str,
    pub post_install_hint: Option<&'static str>,
    pub scope: &'static str,
    pub manual_only: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeCheckResult {
    pub command: String,
    pub installed: bool,
    pub resolved_path: Option<String>,
    pub version: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeInspection {
    pub launcher: String,
    pub kind: RuntimeKind,
    pub checks: Vec<RuntimeCheckResult>,
    pub candidates: Vec<String>,
    pub install_recipe: Option<InstallRecipe>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallExecutionResult {
    pub recipe_id: String,
    pub success: bool,
    pub stdout: String,
    pub stderr: String,
    pub exit_code: Option<i32>,
}

#[derive(Default)]
pub struct RuntimeInstallManager {
    active_installs: Arc<Mutex<HashMap<String, u32>>>,
    cancelled_installs: Arc<Mutex<HashSet<String>>>,
}

impl RuntimeInstallManager {
    pub fn new() -> Self {
        Self::default()
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum InstallProgressStage {
    Preparing,
    Running,
    Cancelled,
    Completed,
    Failed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallProgressEvent {
    pub recipe_id: String,
    pub stage: InstallProgressStage,
    pub stream: Option<String>,
    pub line: Option<String>,
    pub exit_code: Option<i32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CancelInstallResult {
    pub recipe_id: String,
    pub cancelled: bool,
}

fn normalize_launcher(command: &str, args: &[String]) -> String {
    let trimmed = command.trim();
    let candidate = if trimmed.is_empty() {
        args.first().map(String::as_str).unwrap_or("")
    } else if Path::new(trimmed).is_absolute() {
        trimmed
    } else {
        trimmed.split_whitespace().next().unwrap_or("")
    };

    let basename = Path::new(candidate)
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or(candidate)
        .to_lowercase();

    basename
        .trim_end_matches(".cmd")
        .trim_end_matches(".exe")
        .trim_end_matches(".bat")
        .to_string()
}

pub fn classify_runtime_requirement(command: &str, args: &[String]) -> RuntimeRequirement {
    let launcher = normalize_launcher(command, args);
    let kind = match launcher.as_str() {
        "npx" => RuntimeKind::Npx,
        "uvx" => RuntimeKind::Uvx,
        "python" => RuntimeKind::Python,
        "python3" => RuntimeKind::Python3,
        "bunx" => RuntimeKind::Bunx,
        _ => RuntimeKind::Unknown,
    };

    RuntimeRequirement { launcher, kind }
}

pub fn install_recipe_for(kind: &RuntimeKind, platform: &str) -> Option<InstallRecipe> {
    match (kind, platform) {
        (RuntimeKind::Uvx, "macos") => Some(InstallRecipe {
            id: "install-uv-macos",
            title: "Install uv",
            command_preview: "curl -LsSf https://astral.sh/uv/install.sh | sh",
            post_install_hint: Some("If uv is still unavailable after installation, restart NoteGen or open a new terminal session and re-check."),
            scope: "current_user",
            manual_only: false,
        }),
        (RuntimeKind::Uvx, "linux") => Some(InstallRecipe {
            id: "install-uv-linux",
            title: "Install uv",
            command_preview: "curl -LsSf https://astral.sh/uv/install.sh | sh",
            post_install_hint: Some("If uv is still unavailable after installation, restart NoteGen or open a new terminal session and re-check."),
            scope: "current_user",
            manual_only: false,
        }),
        (RuntimeKind::Uvx, "windows") => Some(InstallRecipe {
            id: "install-uv-windows",
            title: "Install uv",
            command_preview: "powershell -ExecutionPolicy Bypass -c \"irm https://astral.sh/uv/install.ps1 | iex\"",
            post_install_hint: Some("If uv is still unavailable after installation, restart NoteGen or open a new terminal session and re-check."),
            scope: "current_user",
            manual_only: false,
        }),
        (RuntimeKind::Bunx, "macos") => Some(InstallRecipe {
            id: "install-bun-macos",
            title: "Install Bun",
            command_preview: "curl -fsSL https://bun.com/install | bash",
            post_install_hint: Some("Bun installs into ~/.bun/bin. If bun is still unavailable after installation, add that directory to PATH, then restart NoteGen or open a new terminal session and re-check."),
            scope: "current_user",
            manual_only: false,
        }),
        (RuntimeKind::Bunx, "linux") => Some(InstallRecipe {
            id: "install-bun-linux",
            title: "Install Bun",
            command_preview: "curl -fsSL https://bun.com/install | bash",
            post_install_hint: Some("Bun installs into ~/.bun/bin and requires unzip on Linux. If bun is still unavailable after installation, add that directory to PATH, then restart NoteGen or open a new terminal session and re-check."),
            scope: "current_user",
            manual_only: false,
        }),
        (RuntimeKind::Bunx, "windows") => Some(InstallRecipe {
            id: "install-bun-windows",
            title: "Install Bun",
            command_preview: "powershell -c \"irm bun.com/install.ps1 | iex\"",
            post_install_hint: Some("If bun is still unavailable after installation, restart NoteGen or open a new terminal session and re-check your PATH."),
            scope: "current_user",
            manual_only: false,
        }),
        (RuntimeKind::Npx, "macos") | (RuntimeKind::Npx, "linux") => Some(InstallRecipe {
            id: "install-node-volta-unix",
            title: "Install Node.js via Volta",
            command_preview: "curl https://get.volta.sh | bash && export VOLTA_HOME=\"$HOME/.volta\" && export PATH=\"$VOLTA_HOME/bin:$PATH\" && volta install node",
            post_install_hint: Some("Volta updates shell configuration for future sessions. If npx is still unavailable after installation, restart NoteGen or open a new terminal session and re-check."),
            scope: "current_user",
            manual_only: false,
        }),
        (RuntimeKind::Npx, "windows") => Some(InstallRecipe {
            id: "install-node-volta-windows",
            title: "Install Node.js via Volta",
            command_preview: "winget install Volta.Volta && volta install node",
            post_install_hint: Some("Windows may not expose Volta in the current session immediately. If npx is still unavailable after installation, restart NoteGen or open a new terminal session and re-check."),
            scope: "current_user",
            manual_only: false,
        }),
        (RuntimeKind::Python, "macos")
        | (RuntimeKind::Python3, "macos")
        | (RuntimeKind::Python, "windows")
        | (RuntimeKind::Python3, "windows")
        | (RuntimeKind::Python, "linux")
        | (RuntimeKind::Python3, "linux") => Some(InstallRecipe {
            id: "install-python-manual",
            title: "Install Python",
            command_preview: "Install Python 3 in your user environment, then re-check in NoteGen.",
            post_install_hint: Some("Use the official Python installer for your platform, then restart NoteGen or open a new terminal session before re-checking."),
            scope: "current_user",
            manual_only: true,
        }),
        _ => None,
    }
}

fn current_platform() -> &'static str {
    if cfg!(target_os = "macos") {
        "macos"
    } else if cfg!(target_os = "windows") {
        "windows"
    } else {
        "linux"
    }
}

#[cfg(unix)]
fn nvm_bins(root: &Path) -> Vec<PathBuf> {
    let default = std::fs::read_to_string(root.join("alias/default")).unwrap_or_default();
    let preferred = default.trim().trim_start_matches('v');
    let mut versions = Vec::new();
    if let Ok(entries) = std::fs::read_dir(root.join("versions/node")) {
        for entry in entries.flatten() {
            let name = entry.file_name();
            let Some(number) = name.to_str().and_then(|name| name.strip_prefix('v')) else {
                continue;
            };
            if let Ok(version) = semver::Version::parse(number) {
                // NVM defaults can specify a major, minor or full version.
                let matches = number == preferred
                    || number
                        .strip_prefix(preferred)
                        .is_some_and(|rest| rest.starts_with('.'));
                versions.push((matches, version, entry.path().join("bin")));
            }
        }
    }
    versions.sort_unstable_by(|a, b| b.cmp(a));
    versions.into_iter().map(|(_, _, bin)| bin).collect()
}

fn runtime_dirs(path: &std::ffi::OsStr) -> Vec<PathBuf> {
    let mut dirs: Vec<_> = env::split_paths(path)
        .filter(|dir| dir.is_absolute())
        .collect();
    #[cfg(unix)]
    {
        if let Some(home) = env::var_os("HOME").map(PathBuf::from) {
            let nvm = env::var_os("NVM_DIR")
                .map(PathBuf::from)
                .unwrap_or_else(|| home.join(".nvm"));
            dirs.extend(nvm_bins(&nvm));
            dirs.extend([
                home.join(".volta/bin"),
                home.join(".bun/bin"),
                home.join(".local/bin"),
                home.join("bin"),
                home.join(".local/share/fnm/aliases/default/bin"),
                home.join("Library/Application Support/fnm/aliases/default/bin"),
            ]);
        }
        dirs.extend(["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"].map(PathBuf::from));
    }
    #[cfg(windows)]
    for (key, suffix) in [
        ("LOCALAPPDATA", "Volta/bin"),
        ("ProgramFiles", "nodejs"),
        ("APPDATA", "npm"),
        ("USERPROFILE", ".bun/bin"),
        ("USERPROFILE", ".local/bin"),
    ] {
        if let Some(root) = env::var_os(key) {
            dirs.push(PathBuf::from(root).join(suffix));
        }
    }
    dirs
}

fn is_executable(path: &Path) -> bool {
    let Ok(metadata) = path.metadata() else {
        return false;
    };
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if metadata.permissions().mode() & 0o111 == 0 {
            return false;
        }
    }
    metadata.is_file()
}

// Use the same executable and PATH for --version and the actual stdio process.
pub(crate) fn runtime_command(command: &str, custom_path: Option<&str>) -> Option<Command> {
    let dirs = match custom_path {
        Some(path) => env::split_paths(path).collect(),
        None => runtime_dirs(&env::var_os("PATH").unwrap_or_default()),
    };
    let program = if Path::new(command).components().count() > 1 {
        let file = PathBuf::from(command);
        if !is_executable(&file) {
            return None;
        }
        file
    } else {
        let suffixes: &[&str] = if cfg!(windows) {
            &["", ".cmd", ".exe", ".bat"]
        } else {
            &[""]
        };
        dirs.iter()
            .flat_map(|dir| {
                suffixes
                    .iter()
                    .map(move |suffix| dir.join(format!("{command}{suffix}")))
            })
            .find(|file| is_executable(file))?
    };
    let mut cmd = Command::new(&program);
    if custom_path.is_none() {
        // npx uses /usr/bin/env node. Prefer the Node.js installed alongside it.
        let mut paths = dirs;
        if program.file_stem().is_some_and(|name| name == "npx") {
            if let Some(parent) = program.parent().filter(|dir| dir.is_absolute()) {
                paths.insert(0, parent.to_path_buf());
            }
        }
        let mut seen = HashSet::new();
        paths.retain(|dir| seen.insert(dir.clone()));
        if let Ok(value) = env::join_paths(paths) {
            cmd.env("PATH", value);
        }
    }
    Some(cmd)
}

async fn check_runtime(name: &str, command: Option<Command>) -> RuntimeCheckResult {
    let mut check = RuntimeCheckResult {
        command: name.to_owned(),
        installed: false,
        resolved_path: None,
        version: None,
        error: None,
    };
    let Some(command) = command else { return check };
    check.resolved_path = Some(command.get_program().to_string_lossy().to_string());
    let mut child = TokioCommand::from(command);
    child
        .arg("--version")
        .kill_on_drop(true)
        .stdin(Stdio::null());
    configure_install_command(&mut child);
    match tokio::time::timeout(std::time::Duration::from_secs(6), child.output()).await {
        Ok(Ok(output)) if output.status.success() => {
            let bytes = if output.stdout.is_empty() {
                &output.stderr
            } else {
                &output.stdout
            };
            let version = String::from_utf8_lossy(bytes)
                .trim()
                .chars()
                .take(128)
                .collect::<String>();
            if name == "python3" && !version.starts_with("Python 3.") {
                check.error = Some("Expected Python 3".into());
                check.version = Some(version);
            } else if !version.is_empty() {
                check.version = Some(version);
                check.installed = true;
            } else {
                check.error = Some("Empty version response".into());
            }
        }
        Ok(Ok(output)) => check.error = Some(output.status.to_string()),
        Ok(Err(error)) => check.error = Some(error.to_string()),
        Err(_) => check.error = Some("Version check timed out".into()),
    }
    check
}

async fn inspect_requirement(requirement: &RuntimeRequirement, command: &str) -> RuntimeInspection {
    let mut seen = HashSet::new();
    let mut candidates = vec![];
    for dir in runtime_dirs(&env::var_os("PATH").unwrap_or_default()) {
        let Some(path) = dir.to_str() else { continue };
        if let Some(candidate) = runtime_command(&requirement.launcher, Some(path)) {
            let value = candidate.get_program().to_string_lossy().to_string();
            if seen.insert(value.clone()) {
                candidates.push(value);
            }
        }
    }
    let resolved = runtime_command(command, None);
    let node = resolved.as_ref().and_then(|cmd| {
        let path = cmd.get_envs().find(|(k, _)| *k == "PATH")?.1?.to_str()?;
        runtime_command("node", Some(path))
    });
    let mut checks = vec![check_runtime(&requirement.launcher, resolved).await];
    if requirement.kind == RuntimeKind::Npx {
        checks.push(check_runtime("node", node).await);
    }
    RuntimeInspection {
        launcher: requirement.launcher.clone(),
        kind: requirement.kind.clone(),
        checks,
        candidates,
        install_recipe: install_recipe_for(&requirement.kind, current_platform()),
    }
}

fn install_recipe_command(recipe_id: &str) -> Option<(&'static str, Vec<&'static str>)> {
    match recipe_id {
        "install-uv-macos" | "install-uv-linux" => Some((
            "sh",
            vec!["-lc", "curl -LsSf https://astral.sh/uv/install.sh | sh"],
        )),
        "install-uv-windows" => Some((
            "powershell",
            vec!["-ExecutionPolicy", "Bypass", "-c", "irm https://astral.sh/uv/install.ps1 | iex"],
        )),
        "install-bun-macos" | "install-bun-linux" => Some((
            "sh",
            vec!["-lc", "curl -fsSL https://bun.com/install | bash"],
        )),
        "install-bun-windows" => Some((
            "powershell",
            vec!["-c", "irm bun.com/install.ps1 | iex"],
        )),
        "install-node-volta-unix" => Some((
            "sh",
            vec![
                "-lc",
                "curl https://get.volta.sh | bash && export VOLTA_HOME=\"$HOME/.volta\" && export PATH=\"$VOLTA_HOME/bin:$PATH\" && volta install node",
            ],
        )),
        "install-node-volta-windows" => Some((
            "cmd",
            vec!["/C", "winget install Volta.Volta && volta install node"],
        )),
        _ => None,
    }
}

#[cfg(unix)]
fn configure_install_command(command: &mut TokioCommand) {
    command.process_group(0);
}

#[cfg(windows)]
fn configure_install_command(_command: &mut TokioCommand) {}

#[cfg(not(any(unix, windows)))]
fn configure_install_command(_command: &mut TokioCommand) {}

#[cfg(unix)]
async fn kill_install_process(pid: u32) -> Result<(), String> {
    let target = format!("-{pid}");
    TokioCommand::new("kill")
        .args(["-TERM", target.as_str()])
        .status()
        .await
        .map_err(|error| format!("Failed to send TERM to install process group: {error}"))?;
    Ok(())
}

#[cfg(windows)]
async fn kill_install_process(pid: u32) -> Result<(), String> {
    TokioCommand::new("taskkill")
        .args(["/PID", &pid.to_string(), "/T", "/F"])
        .status()
        .await
        .map_err(|error| format!("Failed to stop install process tree: {error}"))?;
    Ok(())
}

#[cfg(not(any(unix, windows)))]
async fn kill_install_process(_pid: u32) -> Result<(), String> {
    Err("Install cancellation is not supported on this platform".to_string())
}

fn final_install_stage(success: bool, cancelled: bool) -> InstallProgressStage {
    if cancelled {
        InstallProgressStage::Cancelled
    } else if success {
        InstallProgressStage::Completed
    } else {
        InstallProgressStage::Failed
    }
}

fn emit_install_event<R: Runtime>(
    app: &AppHandle<R>,
    recipe_id: &str,
    stage: InstallProgressStage,
    stream: Option<&str>,
    line: Option<String>,
    exit_code: Option<i32>,
) -> Result<(), String> {
    app.emit(
        "mcp-runtime-install",
        InstallProgressEvent {
            recipe_id: recipe_id.to_string(),
            stage,
            stream: stream.map(str::to_string),
            line,
            exit_code,
        },
    )
    .map_err(|error| format!("Failed to emit install progress: {error}"))
}

async fn collect_process_output<R: Runtime>(
    app: AppHandle<R>,
    recipe_id: String,
    stream_name: &'static str,
    reader: impl tokio::io::AsyncRead + Unpin,
    buffer: Arc<Mutex<String>>,
) -> Result<(), String> {
    let mut lines = BufReader::new(reader).lines();
    while let Some(line) = lines
        .next_line()
        .await
        .map_err(|error| format!("Failed to read install output: {error}"))?
    {
        {
            let mut locked = buffer.lock().await;
            locked.push_str(&line);
            locked.push('\n');
        }

        emit_install_event(
            &app,
            &recipe_id,
            InstallProgressStage::Running,
            Some(stream_name),
            Some(line),
            None,
        )?;
    }

    Ok(())
}

#[tauri::command]
pub async fn inspect_mcp_runtime(
    command: String,
    args: Vec<String>,
) -> Result<RuntimeInspection, String> {
    let requirement = classify_runtime_requirement(&command, &args);
    let launcher = if Path::new(command.trim()).is_absolute() {
        command.trim()
    } else {
        &requirement.launcher
    };
    Ok(inspect_requirement(&requirement, launcher).await)
}

#[tauri::command]
pub async fn install_mcp_runtime(
    app: AppHandle,
    manager: State<'_, RuntimeInstallManager>,
    recipe_id: String,
) -> Result<InstallExecutionResult, String> {
    let (shell, args) = install_recipe_command(&recipe_id)
        .ok_or_else(|| format!("Unsupported install recipe: {recipe_id}"))?;

    emit_install_event(
        &app,
        &recipe_id,
        InstallProgressStage::Preparing,
        None,
        Some(format!(
            "Starting install command: {shell} {}",
            args.join(" ")
        )),
        None,
    )?;

    let mut command = TokioCommand::new(shell);
    command
        .args(&args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    configure_install_command(&mut command);

    let mut child = command
        .spawn()
        .map_err(|error| format!("Failed to execute install recipe: {error}"))?;
    let pid = child
        .id()
        .ok_or_else(|| "Failed to determine install process id".to_string())?;
    {
        let mut active_installs = manager.active_installs.lock().await;
        active_installs.insert(recipe_id.clone(), pid);
    }

    emit_install_event(
        &app,
        &recipe_id,
        InstallProgressStage::Running,
        None,
        Some("Install command is running...".to_string()),
        None,
    )?;

    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "Failed to capture install stdout".to_string())?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| "Failed to capture install stderr".to_string())?;

    let stdout_buffer = Arc::new(Mutex::new(String::new()));
    let stderr_buffer = Arc::new(Mutex::new(String::new()));

    let stdout_task = tokio::spawn(collect_process_output(
        app.clone(),
        recipe_id.clone(),
        "stdout",
        stdout,
        stdout_buffer.clone(),
    ));
    let stderr_task = tokio::spawn(collect_process_output(
        app.clone(),
        recipe_id.clone(),
        "stderr",
        stderr,
        stderr_buffer.clone(),
    ));

    let status = child
        .wait()
        .await
        .map_err(|error| format!("Failed to wait for install recipe: {error}"))?;

    stdout_task
        .await
        .map_err(|error| format!("Failed to collect stdout task: {error}"))??;
    stderr_task
        .await
        .map_err(|error| format!("Failed to collect stderr task: {error}"))??;

    {
        let mut active_installs = manager.active_installs.lock().await;
        active_installs.remove(&recipe_id);
    }

    let cancelled = {
        let mut cancelled_installs = manager.cancelled_installs.lock().await;
        cancelled_installs.remove(&recipe_id)
    };

    let success = status.success() && !cancelled;
    let exit_code = status.code();
    emit_install_event(
        &app,
        &recipe_id,
        final_install_stage(success, cancelled),
        None,
        Some(if cancelled {
            "Install command was cancelled.".to_string()
        } else if success {
            "Install command completed successfully.".to_string()
        } else {
            "Install command failed.".to_string()
        }),
        exit_code,
    )?;

    let stdout = stdout_buffer.lock().await.clone();
    let stderr = stderr_buffer.lock().await.clone();

    Ok(InstallExecutionResult {
        recipe_id,
        success,
        stdout,
        stderr,
        exit_code,
    })
}

#[tauri::command]
pub async fn cancel_mcp_runtime_install(
    app: AppHandle,
    manager: State<'_, RuntimeInstallManager>,
    recipe_id: String,
) -> Result<CancelInstallResult, String> {
    let pid = {
        let active_installs = manager.active_installs.lock().await;
        active_installs.get(&recipe_id).copied()
    };

    let Some(pid) = pid else {
        return Ok(CancelInstallResult {
            recipe_id,
            cancelled: false,
        });
    };

    {
        let mut cancelled_installs = manager.cancelled_installs.lock().await;
        cancelled_installs.insert(recipe_id.clone());
    }

    kill_install_process(pid).await?;

    emit_install_event(
        &app,
        &recipe_id,
        InstallProgressStage::Cancelled,
        None,
        Some("Cancellation requested by user.".to_string()),
        None,
    )?;

    Ok(CancelInstallResult {
        recipe_id,
        cancelled: true,
    })
}

#[cfg(test)]
mod tests {
    use super::{
        classify_runtime_requirement, final_install_stage, install_recipe_for,
        InstallProgressStage, RuntimeInstallManager, RuntimeKind,
    };

    #[test]
    fn classifies_combined_npx_command() {
        let requirement =
            classify_runtime_requirement("npx @modelcontextprotocol/server-filesystem", &[]);

        assert_eq!(requirement.launcher, "npx");
        assert_eq!(requirement.kind, RuntimeKind::Npx);
    }

    #[test]
    fn classifies_python_command_with_args() {
        let requirement =
            classify_runtime_requirement("python3", &["-m".into(), "mcp_server".into()]);

        assert_eq!(requirement.launcher, "python3");
        assert_eq!(requirement.kind, RuntimeKind::Python3);
    }

    #[test]
    fn returns_macos_recipe_for_uvx() {
        let recipe = install_recipe_for(&RuntimeKind::Uvx, "macos")
            .expect("uvx should have a macOS install recipe");

        assert_eq!(recipe.id, "install-uv-macos");
    }

    #[test]
    fn uses_bun_dot_com_installer_for_bun() {
        let recipe = install_recipe_for(&RuntimeKind::Bunx, "macos")
            .expect("bunx should have a macOS install recipe");

        assert!(recipe.command_preview.contains("https://bun.com/install"));
    }

    #[test]
    fn returns_none_for_unknown_runtime() {
        let recipe = install_recipe_for(&RuntimeKind::Unknown, "macos");

        assert!(recipe.is_none());
    }

    #[test]
    fn final_install_stage_returns_completed_on_success() {
        assert_eq!(
            final_install_stage(true, false),
            InstallProgressStage::Completed
        );
    }

    #[test]
    fn final_install_stage_returns_failed_on_error() {
        assert_eq!(
            final_install_stage(false, false),
            InstallProgressStage::Failed
        );
    }

    #[test]
    fn final_install_stage_returns_cancelled_when_requested() {
        assert_eq!(
            final_install_stage(false, true),
            InstallProgressStage::Cancelled
        );
    }

    #[test]
    fn runtime_install_manager_starts_empty() {
        let manager = RuntimeInstallManager::new();

        assert!(manager.active_installs.try_lock().unwrap().is_empty());
        assert!(manager.cancelled_installs.try_lock().unwrap().is_empty());
    }
}
