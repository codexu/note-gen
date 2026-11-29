use glob::{MatchOptions, Pattern};
use serde_json::Value;

const CAPABILITY: &str = include_str!("../capabilities/default.json");

fn scope_paths(identifier: &str) -> Vec<String> {
    let capability: Value = serde_json::from_str(CAPABILITY).unwrap();
    capability["permissions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|permission| permission["identifier"] == identifier)
        .unwrap()["allow"]
        .as_array()
        .unwrap()
        .iter()
        .map(|entry| entry["path"].as_str().unwrap().to_owned())
        .collect()
}

fn allows(paths: &[String], path: &str) -> bool {
    paths.iter().any(|pattern| {
        Pattern::new(pattern).unwrap().matches_with(
            path,
            MatchOptions {
                require_literal_separator: true,
                require_literal_leading_dot: cfg!(unix),
                ..Default::default()
            },
        )
    })
}

#[test]
fn trash_directory_and_contents_are_in_fs_scope() {
    let scope = scope_paths("fs:scope");
    for path in [
        "/Users/scott/Documents/vault/.almanac-trash",
        "/Users/scott/Documents/vault/.almanac-trash/item/note.md",
    ] {
        assert!(allows(&scope, path), "fs:scope does not allow {path}");
    }
    assert!(allows(&scope, "/Users/scott/Documents/vault/note.md"));
    #[cfg(unix)]
    assert!(!allows(&scope, "/Users/scott/Documents/vault/.other-private/note.md"));
}
