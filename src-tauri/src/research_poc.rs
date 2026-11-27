// Fork（almanac ALMNC-96.4）：研究 PoC 隔離。
//
// PoC 模式的唯一判定來源是實際的 bundle identifier（R6），由 main.rs 在 Builder 初始化前
// 從 `generate_context!()` 的設定讀出；`--config src-tauri/tauri.research-poc.conf.json`
// 只是改 identifier 的手段，沒有另一個 cfg／feature 旗標。
//
// guard 的原則是「無法確認隔離就拒絕啟動」，而且整段只讀不寫。
use std::collections::BTreeSet;
use std::ffi::OsStr;
use std::fs;
use std::io::ErrorKind;
use std::path::{Component, Path, PathBuf};

pub const POC_IDENTIFIER: &str = "tw.scottchen.NoteGen.research-poc";
pub const PRODUCTION_IDENTIFIER: &str = "tw.scottchen.NoteGen";

const ERROR_PREFIX: &str = "RESEARCH_POC_ISOLATION";
const STORE_FILE: &str = "store.json";
/// 即使不是 symlink，也可能用 hard link 指到正式資料的檔案。
const IDENTITY_CHECKED_FILES: [&str; 4] = ["note.db", "note.db-wal", "note.db-shm", STORE_FILE];
const MAX_LINK_DEPTH: usize = 128;

/// Tauri 路徑解析器用的三個系統根目錄；appDataDir 等於 `data/<identifier>`。
#[derive(Debug, Clone)]
pub struct BaseDirs {
    pub data: PathBuf,
    pub config: PathBuf,
    pub local_data: PathBuf,
}

impl BaseDirs {
    /// 與 Tauri 的 `app_data_dir()`／`app_config_dir()`／`app_local_data_dir()` 同一組來源。
    pub fn system() -> Result<Self, String> {
        let missing = || refusal("無法取得系統資料目錄");
        Ok(Self {
            data: dirs::data_dir().ok_or_else(missing)?,
            config: dirs::config_dir().ok_or_else(missing)?,
            local_data: dirs::data_local_dir().ok_or_else(missing)?,
        })
    }

    fn app_dirs(&self, identifier: &str) -> BTreeSet<PathBuf> {
        [&self.data, &self.config, &self.local_data]
            .into_iter()
            .map(|base| base.join(identifier))
            .collect()
    }
}

/// 受保護的正式版位置：正式 identifier 的 App 目錄，以及正式版開過的每個 vault。
struct ProductionRoot {
    label: &'static str,
    resolved: PathBuf,
}

pub fn is_research_poc(identifier: &str) -> bool {
    identifier == POC_IDENTIFIER
}

/// 啟動前的 guard。非 PoC identifier 直接回 Ok，不讀任何檔案（正式版走原路徑）。
pub fn check_startup(identifier: &str, dirs: &BaseDirs) -> Result<(), String> {
    if !is_research_poc(identifier) {
        return Ok(());
    }
    let roots = production_roots(dirs)?;

    for app_dir in dirs.app_dirs(POC_IDENTIFIER) {
        ensure_separate("PoC App 目錄", &app_dir, &roots)?;
        check_links_inside(&app_dir, &roots)?;
        check_shared_files(&app_dir, dirs)?;
    }

    let poc_app_data = dirs.data.join(POC_IDENTIFIER);
    for workspace in stored_workspaces(&poc_app_data.join(STORE_FILE))? {
        ensure_separate("PoC 設定裡的工作區", &poc_app_data.join(workspace), &roots)?;
    }
    Ok(())
}

/// web clipper server 固定用 37421 且預設啟用；研究 PoC 不啟動它，避免搶走正式版的瀏覽器 extension 連線。
pub fn start_web_clipper(identifier: &str, start_server: impl FnOnce()) {
    if is_research_poc(identifier) {
        // 原生檢查的證據：即使正式版佔著埠，也能分辨 PoC 是「沒啟動」而不是「綁定失敗」。
        eprintln!("[research-poc] web clipper server skipped");
        return;
    }
    start_server();
}

/// PoC 執行中改選工作區時用同一套規則比對。
pub fn check_workspace(path: &Path, dirs: &BaseDirs) -> Result<(), String> {
    ensure_separate("工作區", path, &production_roots(dirs)?)
}

fn refusal(message: impl std::fmt::Display) -> String {
    format!("{ERROR_PREFIX}: {message}")
}

fn production_roots(dirs: &BaseDirs) -> Result<Vec<ProductionRoot>, String> {
    let mut roots = Vec::new();
    for app_dir in dirs.app_dirs(PRODUCTION_IDENTIFIER) {
        roots.push(ProductionRoot { label: "正式版 App 資料", resolved: resolve(&app_dir, 0)? });
    }
    let production_app_data = dirs.data.join(PRODUCTION_IDENTIFIER);
    for workspace in stored_workspaces(&production_app_data.join(STORE_FILE))? {
        roots.push(ProductionRoot {
            label: "正式版 vault",
            resolved: resolve(&production_app_data.join(workspace), 0)?,
        });
    }
    Ok(roots)
}

/// 讀 store.json 的 `workspacePath` 與 `workspaceHistory`。檔案不存在代表沒有；讀不懂就拒絕。
fn stored_workspaces(store: &Path) -> Result<Vec<String>, String> {
    let unreadable = |error: &dyn std::fmt::Display| {
        refusal(format!("無法讀取 {}，不能確認工作區是否隔離（{error}）", store.display()))
    };
    let bytes = match fs::read(store) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(unreadable(&error)),
    };
    let value: serde_json::Value = serde_json::from_slice(&bytes).map_err(|error| unreadable(&error))?;
    let active = value.get("workspacePath").into_iter();
    let history = value.get("workspaceHistory").and_then(|list| list.as_array()).into_iter().flatten();
    Ok(active
        .chain(history)
        .filter_map(|entry| entry.as_str())
        .filter(|entry| !entry.trim().is_empty())
        .map(ToOwned::to_owned)
        .collect())
}

/// 取得路徑實際指向的位置。路徑（或 symlink 目標）還不存在時，解析最近的既有上層再接回剩下的部分。
fn resolve(path: &Path, depth: usize) -> Result<PathBuf, String> {
    let unresolved = |error: &dyn std::fmt::Display| {
        refusal(format!("無法解析 {}（{error}）", path.display()))
    };
    if depth > MAX_LINK_DEPTH {
        return Err(unresolved(&"symlink 層數過多"));
    }
    match path.canonicalize() {
        Ok(resolved) => return Ok(resolved),
        Err(error) if error.kind() == ErrorKind::NotFound => {}
        Err(error) => return Err(unresolved(&error)),
    }
    let parent = path.parent().ok_or_else(|| unresolved(&"沒有上層目錄"))?;
    if let Ok(target) = fs::read_link(path) {
        return resolve(&parent.join(target), depth + 1);
    }
    let name = path.file_name().ok_or_else(|| unresolved(&"路徑含有無法解析的片段"))?;
    Ok(resolve(parent, depth + 1)?.join(name))
}

/// 拒絕候選路徑位於受保護位置之內，或反過來把它包在裡面。
fn ensure_separate(label: &str, candidate: &Path, roots: &[ProductionRoot]) -> Result<(), String> {
    let resolved = resolve(candidate, 0)?;
    match roots.iter().find(|root| contains(&root.resolved, &resolved) || contains(&resolved, &root.resolved)) {
        None => Ok(()),
        Some(root) => Err(refusal(format!(
            "{label} {} 實際指向 {}，與{} {} 重疊",
            candidate.display(),
            resolved.display(),
            root.label,
            root.resolved.display(),
        ))),
    }
}

/// `inner` 是否就是 `outer` 或在它底下。兩者都必須是解析過的路徑。
fn contains(outer: &Path, inner: &Path) -> bool {
    // 字面比對涵蓋還不存在的路徑；macOS／Windows 預設不分大小寫，寧可多拒絕。
    if comparable(inner).starts_with(comparable(outer)) {
        return true;
    }
    // 檔案系統身分比對涵蓋字面不同但同一個目錄的情況（例如 firmlink、Unicode 正規化差異）。
    file_identity(outer).is_some_and(|outer_id| {
        inner.ancestors().any(|ancestor| file_identity(ancestor) == Some(outer_id))
    })
}

fn comparable(path: &Path) -> PathBuf {
    if !cfg!(any(target_os = "macos", target_os = "windows")) {
        return path.to_path_buf();
    }
    path.components()
        .map(|part| match part {
            Component::Normal(name) => PathBuf::from(name.to_string_lossy().to_lowercase()),
            other => PathBuf::from(other.as_os_str()),
        })
        .collect()
}

#[cfg(unix)]
fn file_identity(path: &Path) -> Option<(u64, u64)> {
    use std::os::unix::fs::MetadataExt;
    fs::metadata(path).ok().map(|meta| (meta.dev(), meta.ino()))
}

#[cfg(not(unix))]
fn file_identity(_path: &Path) -> Option<(u64, u64)> {
    None
}

/// PoC App 目錄裡的任何 symlink（article、skills、note.db…）都不能指向受保護位置。不跟進 symlink 走訪。
fn check_links_inside(app_dir: &Path, roots: &[ProductionRoot]) -> Result<(), String> {
    let mut pending = vec![app_dir.to_path_buf()];
    while let Some(directory) = pending.pop() {
        let entries = match fs::read_dir(&directory) {
            Ok(entries) => entries,
            Err(error) if error.kind() == ErrorKind::NotFound => continue,
            Err(error) => return Err(refusal(format!("無法檢查 {}（{error}）", directory.display()))),
        };
        for entry in entries {
            let entry = entry.map_err(|error| refusal(format!("無法檢查 {}（{error}）", directory.display())))?;
            let kind = entry
                .file_type()
                .map_err(|error| refusal(format!("無法檢查 {}（{error}）", entry.path().display())))?;
            if kind.is_symlink() {
                ensure_separate("PoC 資料裡的 symlink", &entry.path(), roots)?;
            } else if kind.is_dir() {
                pending.push(entry.path());
            }
        }
    }
    Ok(())
}

fn check_shared_files(app_dir: &Path, dirs: &BaseDirs) -> Result<(), String> {
    for name in IDENTITY_CHECKED_FILES.map(OsStr::new) {
        let poc_file = app_dir.join(name);
        let Some(identity) = file_identity(&poc_file) else { continue };
        for production in dirs.app_dirs(PRODUCTION_IDENTIFIER) {
            if file_identity(&production.join(name)) == Some(identity) {
                return Err(refusal(format!("{} 與正式版是同一個檔案", poc_file.display())));
            }
        }
    }
    Ok(())
}

/// 執行中改選工作區的授權判定，判定不了就拒絕。非 PoC 的 identifier 直接放行，不讀任何檔案。
pub fn authorize_workspace(
    identifier: &str,
    path: &Path,
    dirs: impl FnOnce() -> Result<BaseDirs, String>,
) -> Result<(), String> {
    if identifier.trim().is_empty() {
        return Err(refusal("無法判定 App identifier，不放行工作區切換"));
    }
    if !is_research_poc(identifier) {
        return Ok(());
    }
    check_workspace(path, &dirs()?)
}

/// Builder 初始化前的拒絕：此時還沒有任何 Tauri 視窗或外掛，用系統對話框說明原因後結束。
pub fn refuse_to_start(error: &str) -> ! {
    eprintln!("[research-poc] 拒絕啟動：{error}");
    #[cfg(target_os = "macos")]
    {
        // 路徑經由 argv 傳入，不會被當成 AppleScript 解讀。
        let _ = std::process::Command::new("/usr/bin/osascript")
            .args([
                "-e", "on run argv",
                "-e", "display alert (item 1 of argv) message (item 2 of argv) as critical giving up after 60",
                "-e", "end run",
                "Almanac Research PoC 拒絕啟動",
                error,
            ])
            .status();
    }
    std::process::exit(78);
}

/// 執行中改選工作區的檢查。JS 只有確定是一般版本時才不呼叫；放行與否由這裡用自己的 context identifier 決定。
#[tauri::command]
pub fn assert_research_poc_workspace(app: tauri::AppHandle, path: String) -> Result<(), String> {
    authorize_workspace(&app.config().identifier, Path::new(&path), BaseDirs::system)
}

/// 原生檢查的證據：從實際執行中的 App 讀 appDataDir 與兩個系統整合外掛是否存在。
pub fn log_isolation_state(app: &tauri::AppHandle) {
    use tauri::Manager;
    if !is_research_poc(&app.config().identifier) {
        return;
    }
    eprintln!(
        "[research-poc] identifier={} appDataDir={} autostartPluginLoaded={} globalShortcutPluginLoaded={}",
        app.config().identifier,
        app.path().app_data_dir().map(|dir| dir.display().to_string()).unwrap_or_else(|error| error.to_string()),
        app.try_state::<tauri_plugin_autostart::AutoLaunchManager>().is_some(),
        app.try_state::<tauri_plugin_global_shortcut::GlobalShortcut<tauri::Wry>>().is_some(),
    );
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use serde_json::json;
    use std::fs;
    use std::os::unix::fs::symlink;

    /// 完全在暫存目錄裡的假系統根目錄；測試不碰真實的 Application Support。
    struct Fixture {
        root: PathBuf,
        dirs: BaseDirs,
    }

    impl Fixture {
        fn new() -> Self {
            let root = std::env::temp_dir()
                .canonicalize()
                .unwrap()
                .join(format!("research-poc-{}", uuid::Uuid::new_v4()));
            let support = root.join("Application Support");
            fs::create_dir_all(&support).unwrap();
            let dirs = BaseDirs {
                data: support.clone(),
                config: support.clone(),
                local_data: support,
            };
            let fixture = Self { root, dirs };
            fs::create_dir_all(fixture.production().join("article")).unwrap();
            fs::write(fixture.production().join("note.db"), "production").unwrap();
            fs::create_dir_all(fixture.vault().join("notes")).unwrap();
            fs::create_dir_all(fixture.history_vault()).unwrap();
            fixture.write_store(
                &fixture.production(),
                json!({ "workspacePath": fixture.vault(), "workspaceHistory": [fixture.history_vault()] }),
            );
            fixture
        }

        fn production(&self) -> PathBuf {
            self.dirs.data.join(PRODUCTION_IDENTIFIER)
        }
        fn poc(&self) -> PathBuf {
            self.dirs.data.join(POC_IDENTIFIER)
        }
        fn vault(&self) -> PathBuf {
            self.root.join("Documents/Vault")
        }
        fn history_vault(&self) -> PathBuf {
            self.root.join("Documents/OldVault")
        }
        fn write_store(&self, app_data: &Path, value: serde_json::Value) {
            fs::create_dir_all(app_data).unwrap();
            fs::write(app_data.join("store.json"), value.to_string()).unwrap();
        }
        fn check(&self) -> Result<(), String> {
            check_startup(POC_IDENTIFIER, &self.dirs)
        }
        fn reset_poc(&self) {
            let poc = self.poc();
            if fs::symlink_metadata(&poc).is_ok_and(|meta| meta.is_symlink()) {
                fs::remove_file(&poc).unwrap();
            } else if poc.exists() {
                fs::remove_dir_all(&poc).unwrap();
            }
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.root);
        }
    }

    #[track_caller]
    fn assert_refused(result: Result<(), String>) {
        let error = result.expect_err("PoC 應該拒絕啟動");
        assert!(error.starts_with("RESEARCH_POC_ISOLATION"), "{error}");
    }

    #[test]
    fn poc_bundle_refuses_production_appdata_and_aliases() {
        let fixture = Fixture::new();

        // 全新與自有的 PoC 資料都可以啟動
        fixture.check().unwrap();
        let own_vault = fixture.root.join("Documents/PocVault");
        fs::create_dir_all(&own_vault).unwrap();
        fixture.write_store(&fixture.poc(), json!({ "workspacePath": own_vault, "workspaceHistory": [own_vault] }));
        fs::write(fixture.poc().join("note.db"), "poc").unwrap();
        fs::create_dir_all(fixture.poc().join("skill-runtimes")).unwrap();
        symlink("/usr/bin/true", fixture.poc().join("skill-runtimes/tool")).unwrap();
        fixture.check().unwrap();

        // PoC appDataDir 本身是正式 AppData 的 symlink alias
        fixture.reset_poc();
        symlink(fixture.production(), fixture.poc()).unwrap();
        assert_refused(fixture.check());

        // PoC appDataDir 指到正式 vault 裡面
        fixture.reset_poc();
        symlink(fixture.vault().join("notes"), fixture.poc()).unwrap();
        assert_refused(fixture.check());

        // PoC AppData 裡的項目是指向正式資料的 symlink（含巢狀與 alias 的 alias）
        for (entry, target) in [
            ("article", fixture.vault()),
            ("article", fixture.history_vault()),
            ("skills", fixture.production()),
            ("note.db", fixture.production().join("note.db")),
            ("nested/deeper/link", fixture.vault().join("notes")),
            // 目標還不存在的 dangling link：之後寫入會落在正式資料夾
            ("agent-memory", fixture.production().join("not-yet-created")),
        ] {
            fixture.reset_poc();
            let link = fixture.poc().join(entry);
            fs::create_dir_all(link.parent().unwrap()).unwrap();
            symlink(&target, &link).unwrap();
            assert_refused(fixture.check());
        }
        fixture.reset_poc();
        let hop = fixture.root.join("hop");
        symlink(fixture.vault(), &hop).unwrap();
        fs::create_dir_all(fixture.poc()).unwrap();
        symlink(&hop, fixture.poc().join("article")).unwrap();
        assert_refused(fixture.check());

        // hard link 到正式資料庫
        fixture.reset_poc();
        fs::create_dir_all(fixture.poc()).unwrap();
        fs::hard_link(fixture.production().join("note.db"), fixture.poc().join("note.db")).unwrap();
        assert_refused(fixture.check());

        // PoC 自己的 store.json 指向正式 vault：本體、alias、子資料夾、上層資料夾、歷史紀錄、正式 AppData
        let vault_alias = fixture.root.join("vault-alias");
        symlink(fixture.vault(), &vault_alias).unwrap();
        for store in [
            json!({ "workspacePath": fixture.vault() }),
            json!({ "workspacePath": vault_alias }),
            json!({ "workspacePath": vault_alias.join("notes") }),
            json!({ "workspacePath": fixture.vault().join("notes") }),
            json!({ "workspacePath": fixture.root.join("Documents") }),
            json!({ "workspacePath": "", "workspaceHistory": [fixture.history_vault()] }),
            json!({ "workspacePath": fixture.production().join("article") }),
        ] {
            fixture.reset_poc();
            fixture.write_store(&fixture.poc(), store);
            assert_refused(fixture.check());
        }

        // 無法確認隔離時一律拒絕：任一邊的 store.json 壞掉
        fixture.reset_poc();
        fs::create_dir_all(fixture.poc()).unwrap();
        fs::write(fixture.poc().join("store.json"), "{ broken").unwrap();
        assert_refused(fixture.check());
        fixture.reset_poc();
        fs::write(fixture.production().join("store.json"), "{ broken").unwrap();
        assert_refused(fixture.check());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn poc_refuses_case_variants_of_production_paths() {
        let fixture = Fixture::new();
        let upper = PathBuf::from(fixture.vault().to_string_lossy().replace("/Vault", "/VAULT"));
        fixture.write_store(&fixture.poc(), json!({ "workspacePath": upper }));
        assert_refused(fixture.check());
    }

    #[test]
    fn poc_runtime_workspace_check_refuses_production_roots() {
        let fixture = Fixture::new();
        let alias = fixture.root.join("alias");
        symlink(fixture.vault(), &alias).unwrap();
        for path in [fixture.vault(), alias, fixture.production(), fixture.root.clone()] {
            assert_refused(check_workspace(&path, &fixture.dirs));
        }
        check_workspace(&fixture.root.join("Documents/PocVault"), &fixture.dirs).unwrap();
        check_workspace(&fixture.poc().join("article"), &fixture.dirs).unwrap();
    }

    #[test]
    fn poc_bootstrap_skips_web_clipper_server() {
        let starts = |identifier: &str| {
            let mut calls = 0;
            start_web_clipper(identifier, || calls += 1);
            calls
        };
        assert_eq!(starts(POC_IDENTIFIER), 0, "PoC 不可啟動 web clipper server");
        for identifier in [PRODUCTION_IDENTIFIER, "tw.scottchen.NoteGen.dev", "tw.scottchen.NoteGen.accept"] {
            assert_eq!(starts(identifier), 1, "{identifier} 應照原流程啟動一次");
        }
    }

    #[test]
    fn poc_workspace_command_fails_closed() {
        let fixture = Fixture::new();
        let dirs = || Ok(fixture.dirs.clone());
        let own = fixture.root.join("Documents/PocVault");

        // 正式與其他非 PoC identifier 直接放行，連系統目錄都不用讀
        for identifier in [PRODUCTION_IDENTIFIER, "tw.scottchen.NoteGen.dev", "tw.scottchen.NoteGen.accept"] {
            authorize_workspace(identifier, &fixture.vault(), || panic!("非 PoC 不該讀系統目錄")).unwrap();
        }
        // PoC 照啟動 guard 的規則比對
        assert_refused(authorize_workspace(POC_IDENTIFIER, &fixture.vault(), dirs));
        authorize_workspace(POC_IDENTIFIER, &own, dirs).unwrap();
        // 判定不了就拒絕：identifier 是空的、拿不到系統目錄、讀不懂正式版設定
        for identifier in ["", "   "] {
            assert_refused(authorize_workspace(identifier, &own, dirs));
        }
        assert_refused(authorize_workspace(POC_IDENTIFIER, &own, || Err("RESEARCH_POC_ISOLATION: 無法取得系統資料目錄".into())));
        fs::write(fixture.production().join("store.json"), "{ broken").unwrap();
        assert_refused(authorize_workspace(POC_IDENTIFIER, &own, dirs));
    }

    #[test]
    fn production_identifier_takes_original_path() {
        let fixture = Fixture::new();
        // 同樣的壞佈局對正式版完全沒有影響：guard 不介入
        symlink(fixture.production(), fixture.poc()).unwrap();
        fs::write(fixture.production().join("store.json"), "{ broken").unwrap();

        let production: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert_eq!(production["identifier"], PRODUCTION_IDENTIFIER);
        for identifier in [PRODUCTION_IDENTIFIER, "tw.scottchen.NoteGen.dev", "tw.scottchen.NoteGen.accept"] {
            assert!(!is_research_poc(identifier), "{identifier}");
            check_startup(identifier, &fixture.dirs).unwrap();
        }
    }

    #[test]
    fn poc_identifier_matches_overlay_config() {
        let overlay: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.research-poc.conf.json")).unwrap();
        assert_eq!(overlay["identifier"], POC_IDENTIFIER);
        assert!(is_research_poc(POC_IDENTIFIER));
        assert_ne!(POC_IDENTIFIER, PRODUCTION_IDENTIFIER);
    }
}
