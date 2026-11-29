use serde::Deserialize;
use serde_json::Value;
use tauri::State;
use tauri_plugin_sql::{DbInstances, DbPool};

// Stable code for an `expected_rows` mismatch. Mirrored in src/db/record-errors.ts.
// The sentence after it stays unchanged: existing callers still match on it.
const RECORD_EXPECTED_ROWS_MISMATCH: &str = "RECORD_EXPECTED_ROWS_MISMATCH";

fn check_expected_rows(expected: Option<u64>, affected: u64) -> Result<(), String> {
    if expected.is_some_and(|expected| expected != affected) {
        return Err(format!(
            "{RECORD_EXPECTED_ROWS_MISMATCH}: Record tags changed. Reopen the tag editor and try again."
        ));
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordStatement {
    sql: String,
    values: Vec<Value>,
    expected_rows: Option<u64>,
}

pub(crate) async fn record_database_pool(
    databases: &DbInstances,
) -> Result<sqlx::SqlitePool, String> {
    let instances = databases.0.read().await;
    match instances.get("sqlite:note.db") {
        Some(DbPool::Sqlite(pool)) => Ok(pool.clone()),
        _ => Err("Record database is not loaded".into()),
    }
}

// The SQL plugin otherwise acquires a new pooled connection for each invoke.
// Keep every statement, including trigger effects, on one real transaction.
#[tauri::command]
pub async fn execute_record_transaction(
    databases: State<'_, DbInstances>,
    statements: Vec<RecordStatement>,
) -> Result<(), String> {
    let pool = record_database_pool(&databases).await?;
    let mut transaction = pool.begin().await.map_err(|error| error.to_string())?;
    for statement in statements {
        let mut query = sqlx::query(&statement.sql);
        for value in statement.values {
            query = match value {
                Value::Null => query.bind(None::<String>),
                Value::String(value) => query.bind(value),
                Value::Bool(value) => query.bind(value),
                Value::Number(value) => {
                    if let Some(integer) = value.as_i64() {
                        query.bind(integer)
                    } else {
                        query.bind(value.as_f64().ok_or("Invalid numeric value")?)
                    }
                }
                _ => return Err("Record SQL parameters must be scalar values".into()),
            };
        }
        let result = query.execute(&mut *transaction).await.map_err(|error| error.to_string())?;
        check_expected_rows(statement.expected_rows, result.rows_affected())?;
    }
    transaction
        .commit()
        .await
        .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mismatch_error_keeps_the_original_sentence_behind_a_stable_prefix() {
        assert_eq!(RECORD_EXPECTED_ROWS_MISMATCH, "RECORD_EXPECTED_ROWS_MISMATCH");
        assert_eq!(
            check_expected_rows(Some(1), 0),
            Err("RECORD_EXPECTED_ROWS_MISMATCH: Record tags changed. Reopen the tag editor and try again.".to_string()),
        );
    }

    #[test]
    fn matching_or_unchecked_row_counts_pass() {
        assert_eq!(check_expected_rows(Some(2), 2), Ok(()));
        assert_eq!(check_expected_rows(None, 0), Ok(()));
    }
}
