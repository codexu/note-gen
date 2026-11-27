use serde::Serialize;
use std::path::Path;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResearchRootInfo {
    pub canonical_path: String,
    pub is_symlink_alias: bool,
}

pub fn inspect_root(path: &Path) -> Result<ResearchRootInfo, String> {
    let canonical = path
        .canonicalize()
        .map_err(|e| format!("RESEARCH_ROOT_UNAVAILABLE: {e}"))?;
    if !canonical.is_dir() {
        return Err("RESEARCH_ROOT_NOT_DIRECTORY".into());
    }
    // /tmp and /var can be ancestor aliases on macOS; compare the entire canonical path.
    let alias = path != canonical;
    Ok(ResearchRootInfo {
        canonical_path: canonical.to_string_lossy().into_owned(),
        is_symlink_alias: alias,
    })
}

#[tauri::command]
pub fn inspect_research_root(path: String) -> Result<ResearchRootInfo, String> {
    inspect_root(Path::new(&path))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn research_root_alias_is_rejected_without_changing_workspace() {
        let root = std::env::temp_dir().canonicalize().unwrap();
        let suffix = format!("research-scope-{}", std::process::id());
        let alias = root.join(format!("{suffix}-alias"));
        let target = root.join(format!("{suffix}-target"));
        std::fs::create_dir_all(&target).unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&target, &alias).unwrap();
        #[cfg(unix)]
        assert!(inspect_root(&alias).unwrap().is_symlink_alias);
        #[cfg(unix)]
        std::fs::remove_file(alias).unwrap();
        std::fs::remove_dir(target).unwrap();
    }
    #[test]
    fn canonical_tmp_fixture_does_not_fail_due_to_var_alias() {
        let root = std::env::temp_dir().canonicalize().unwrap();
        assert!(!inspect_root(&root).unwrap().is_symlink_alias);
    }
}
