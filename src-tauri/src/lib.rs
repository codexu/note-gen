mod ai;
mod analytics;
mod article_search;
// Activity history uses the same scoped, paginated workspace reads on desktop.
mod mobile_directory;
#[cfg(target_os = "android")]
mod android_cloud_folder;
#[cfg(target_os = "android")]
mod android_ocr;
mod backup;
mod backup_manager;
mod bm25_index;
mod cloud_folder_sync;
mod database_recovery;
#[cfg(any(target_os = "android", target_os = "ios"))]
mod record_file;
mod record_transaction;
mod vector_search;
mod device;
mod document_parser;
mod fonts;
mod initial_setup;
#[cfg(target_os = "ios")]
mod ios_ocr;
mod mcp;
mod mcp_http;
mod mcp_runtime;
#[cfg(any(target_os = "android", target_os = "ios"))]
mod microsoft_oauth;
mod mobile_system_bars;
mod notion_import;
mod ocr_packages;
mod printing;
mod plugins;
#[cfg(not(any(target_os = "android", target_os = "ios")))]
mod plugin_terminal;
mod remote_skills;
#[cfg(not(target_os = "ios"))]
mod self_hosted_crypto;
mod self_hosted_files;
mod sync_upload;
#[cfg(not(target_os = "ios"))]
mod self_hosted_security;
#[cfg(any(target_os = "macos", target_os = "ios"))]
mod apple_sync_credentials;
#[cfg(not(any(target_os = "android", target_os = "ios")))]
mod skill_runtime;
mod skills;
mod storefront;
mod system_trash;
mod system_permissions;

use ai::{
    ai_binary_request, ai_speech_stream, ai_chat_completion_stream, ai_json_request, ai_multipart_request,
    ai_transcribe_stream, ai_transcribe_append, cancel_ai_request, AiRequestManager,
};
use backup::{export_app_data, import_app_data, import_app_data_from_file};
use backup_manager::{create_managed_backup, list_managed_backups, restore_managed_backup};
use cloud_folder_sync::{
    delete_cloud_folder_sync_file, get_icloud_sync_folder, list_cloud_folder_sync_files,
    migrate_workspace_to_cloud_folder, read_cloud_folder_sync_file, test_cloud_folder_sync,
    write_cloud_folder_sync_file,
};
use device::get_device_id;
use fonts::list_system_fonts;
use mcp::{
    send_mcp_message, send_mcp_notification, start_mcp_stdio_server, stop_mcp_server,
    McpServerManager,
};
use mcp_runtime::{
    cancel_mcp_runtime_install, inspect_mcp_runtime, install_mcp_runtime, RuntimeInstallManager,
};
use notion_import::import_notion_zip;
use ocr_packages::{list_ocr_providers, run_ocr_provider};
use plugins::{
    plugin_commit_host_state, plugin_delete_workspace_note, plugin_list_workspace_notes,
    plugin_move_workspace_note, plugin_network_fetch, plugin_open_or_create_note,
    plugin_read_host_state, plugin_read_workspace_note, plugin_write_workspace_note, PluginManager,
    plugin_storage_get, plugin_storage_set, plugin_storage_remove, plugin_vector_storage,
};
#[cfg(not(any(target_os = "android", target_os = "ios")))]
use plugins::{
    plugin_confirm_activation, plugin_fetch_market, plugin_fetch_market_statistics,
    plugin_import_local, plugin_install_market, plugin_list_installed, plugin_read_entry,
    plugin_read_locale, plugin_read_usage, plugin_rollback, plugin_uninstall,
};
use remote_skills::{
    cancel_remote_skill_download, inspect_remote_skill, install_remote_skill, search_remote_skills,
    RemoteSkillManager,
};
#[cfg(not(any(target_os = "android", target_os = "ios")))]
use skill_runtime::{
    cancel_skill_script, inspect_skill_environment, inspect_skill_python,
    install_skill_node_dependencies, install_skill_program, install_skill_python_dependencies, run_skill_command,
    SkillProcessManager,
};
use skills::{
    import_skill, import_skill_zip, install_skill_package, uninstall_skill, validate_skill_package,
};

#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command]
fn open_developer_tools(window: tauri::WebviewWindow) {
    window.open_devtools();
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command]
fn close_developer_tools(window: tauri::WebviewWindow) {
    window.close_devtools();
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
#[tauri::command]
fn is_developer_tools_open(window: tauri::WebviewWindow) -> bool {
    window.is_devtools_open()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_store::Builder::new().build())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_os::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(backup_manager::startup_plugin())
        .plugin(tauri_plugin_sql::Builder::default().build())
        .manage(McpServerManager::new())
        .manage(mcp_http::Requests::default())
        .manage(RuntimeInstallManager::new())
        .manage(AiRequestManager::new())
        .manage(RemoteSkillManager::default())
        .manage(PluginManager::default());

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    let builder = builder.manage(SkillProcessManager::default()).manage(plugin_terminal::PluginTerminalManager::default());

    #[cfg(target_os = "android")]
    let builder = builder.plugin(android_cloud_folder::init());
    #[cfg(target_os = "android")]
    let builder = builder.plugin(android_ocr::init());
    #[cfg(any(target_os = "android", target_os = "ios"))]
    let builder = builder.plugin(mobile_system_bars::init());
    #[cfg(target_os = "android")]
    let builder = builder.plugin(record_file::init());
    #[cfg(target_os = "ios")]
    let builder = builder.plugin(ios_ocr::init());

    builder
        .invoke_handler(tauri::generate_handler![
            system_permissions::get_system_media_permissions,
            #[cfg(target_os = "macos")]
            system_permissions::request_screen_capture_permission,
            record_transaction::execute_record_transaction,
            bm25_index::replace_bm25_source,
            article_search::search_article_fuzzy,
            mobile_directory::read_mobile_directory,
            mobile_directory::read_mobile_metadata,
            vector_search::read_vector_documents,
            vector_search::write_vector_documents,
            vector_search::search_vector_documents,
            #[cfg(any(target_os = "android", target_os = "ios"))]
            record_file::open_record_file,
            #[cfg(target_os = "android")]
            record_file::pick_android_record_file,
            #[cfg(target_os = "android")]
            record_file::retain_android_file,
            #[cfg(target_os = "ios")]
            record_file::process_ios_share,
            #[cfg(any(target_os = "android", target_os = "ios"))]
            record_file::mobile_inbox,
            #[cfg(any(target_os = "android", target_os = "ios"))]
            record_file::export_mobile_document,
            #[cfg(any(target_os = "android", target_os = "ios"))]
            record_file::mobile_attachment,
            mcp_http::mcp_http,
            mcp_http::cancel_mcp_http,
            mcp::cancel_mcp_message,
            start_mcp_stdio_server,
            stop_mcp_server,
            send_mcp_message,
            send_mcp_notification,
            inspect_mcp_runtime,
            install_mcp_runtime,
            cancel_mcp_runtime_install,
            get_device_id,
            document_parser::parse_document,
            list_system_fonts,
            analytics::track_analytics_event,
            export_app_data,
            import_app_data,
            import_app_data_from_file,
            create_managed_backup,
            list_managed_backups,
            restore_managed_backup,
            get_icloud_sync_folder,
            test_cloud_folder_sync,
            write_cloud_folder_sync_file,
            read_cloud_folder_sync_file,
            delete_cloud_folder_sync_file,
            list_cloud_folder_sync_files,
            migrate_workspace_to_cloud_folder,
            database_recovery::delete_local_database,
            import_skill,
            import_skill_zip,
            import_notion_zip,
            validate_skill_package,
            install_skill_package,
            uninstall_skill,
            plugin_read_host_state,
            plugin_commit_host_state,
            plugin_storage_get,
            plugin_storage_set,
            plugin_storage_remove,
            plugin_vector_storage,
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            plugin_terminal::plugin_terminal_open,
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            plugin_terminal::plugin_terminal_write,
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            plugin_terminal::plugin_terminal_resize,
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            plugin_terminal::plugin_terminal_close,
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            plugin_list_installed,
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            plugin_fetch_market,
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            plugin_fetch_market_statistics,
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            plugin_install_market,
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            plugin_confirm_activation,
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            plugin_import_local,
            plugins::plugin_development_revision,
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            plugin_uninstall,
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            plugin_rollback,
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            plugin_read_entry,
            plugins::plugin_read_resource,
            plugins::plugin_read_preview_chunk,
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            plugin_read_locale,
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            plugin_read_usage,
            plugin_open_or_create_note,
            plugin_read_workspace_note,
            plugins::plugin_read_attachment,
            plugins::plugin_create_attachment,
            plugin_list_workspace_notes,
            plugin_write_workspace_note,
            plugin_delete_workspace_note,
            plugin_move_workspace_note,
            plugins::plugin_credential,
            plugin_network_fetch,
            search_remote_skills,
            inspect_remote_skill,
            install_remote_skill,
            cancel_remote_skill_download,
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            run_skill_command,
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            cancel_skill_script,
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            inspect_skill_python,
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            inspect_skill_environment,
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            install_skill_python_dependencies,
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            install_skill_program,
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            install_skill_node_dependencies,
            ai_json_request,
            ai_binary_request,
            ai_speech_stream,
            ai_transcribe_stream,
            ai_transcribe_append,
            ai_multipart_request,
            ai_chat_completion_stream,
            cancel_ai_request,
            list_ocr_providers,
            run_ocr_provider,
            #[cfg(target_os = "ios")]
            ios_ocr::pick_ios_sync_folder,
            #[cfg(target_os = "ios")]
            ios_ocr::restore_ios_sync_folder,
            #[cfg(target_os = "ios")]
            ios_ocr::release_ios_sync_folder,
            #[cfg(target_os = "ios")]
            microsoft_oauth::set_ios_one_drive_session,
            #[cfg(target_os = "ios")]
            microsoft_oauth::get_ios_one_drive_session,
            #[cfg(target_os = "android")]
            android_cloud_folder::set_android_secure_value,
            #[cfg(target_os = "android")]
            android_cloud_folder::get_android_secure_value,
            #[cfg(target_os = "android")]
            android_cloud_folder::delete_android_secure_value,
            #[cfg(any(target_os = "android", target_os = "ios"))]
            microsoft_oauth::microsoft_oauth_request,
            #[cfg(target_os = "android")]
            android_cloud_folder::pick_android_sync_folder,
            #[cfg(target_os = "android")]
            android_cloud_folder::release_android_sync_folder,
            #[cfg(target_os = "android")]
            android_cloud_folder::test_android_cloud_folder,
            #[cfg(target_os = "android")]
            android_cloud_folder::write_android_cloud_folder_file,
            #[cfg(target_os = "android")]
            android_cloud_folder::read_android_cloud_folder_file,
            #[cfg(target_os = "android")]
            android_cloud_folder::delete_android_cloud_folder_file,
            #[cfg(target_os = "android")]
            android_cloud_folder::list_android_cloud_folder_files,
            #[cfg(target_os = "android")]
            android_cloud_folder::snapshot_android_cloud_folder_path,
            #[cfg(target_os = "android")]
            android_cloud_folder::move_android_cloud_folder_path,
            storefront::get_app_storefront_country_code,
            printing::print_webview,
            mobile_system_bars::set_mobile_system_bars,
            #[cfg(any(target_os = "android", target_os = "ios"))]
            mobile_system_bars::mobile_haptic,
            #[cfg(target_os = "android")]
            mobile_system_bars::set_android_back_enabled,
            #[cfg(target_os = "android")]
            mobile_system_bars::background_android_task,
            system_trash::move_paths_to_trash,
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            open_developer_tools,
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            close_developer_tools,
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            is_developer_tools_open,
            #[cfg(not(target_os = "ios"))]
            self_hosted_crypto::self_hosted_generate_workspace_key,
            #[cfg(not(target_os = "ios"))]
            self_hosted_crypto::self_hosted_generate_device_key_pair,
            #[cfg(not(target_os = "ios"))]
            self_hosted_crypto::self_hosted_encrypt,
            #[cfg(not(target_os = "ios"))]
            self_hosted_crypto::self_hosted_encrypt_bytes,
            #[cfg(not(target_os = "ios"))]
            self_hosted_crypto::self_hosted_decrypt,
            #[cfg(not(target_os = "ios"))]
            self_hosted_crypto::self_hosted_decrypt_packed,
            #[cfg(not(target_os = "ios"))]
            self_hosted_crypto::self_hosted_decrypt_packed_bytes,
            #[cfg(not(target_os = "ios"))]
            self_hosted_crypto::self_hosted_sha256,
            #[cfg(not(target_os = "ios"))]
            self_hosted_crypto::self_hosted_derive_argon2id_key,
            #[cfg(not(target_os = "ios"))]
            self_hosted_crypto::self_hosted_wrap_workspace_key,
            #[cfg(not(target_os = "ios"))]
            self_hosted_crypto::self_hosted_unwrap_workspace_key,
            #[cfg(not(target_os = "ios"))]
            self_hosted_security::self_hosted_secure_set,
            #[cfg(not(target_os = "ios"))]
            self_hosted_security::self_hosted_secure_get,
            #[cfg(not(target_os = "ios"))]
            self_hosted_security::self_hosted_secure_delete,
            #[cfg(target_os = "macos")]
            self_hosted_security::self_hosted_secure_store_session,
            #[cfg(target_os = "macos")]
            self_hosted_security::self_hosted_secure_clear_session,
            #[cfg(not(target_os = "ios"))]
            self_hosted_security::self_hosted_secure_retry_access,
            self_hosted_files::self_hosted_portable_path,
            self_hosted_files::self_hosted_move_source_path,
            self_hosted_files::self_hosted_import_object_id,
            self_hosted_files::self_hosted_structured_object_id,
            self_hosted_files::self_hosted_atomic_write,
            self_hosted_files::self_hosted_delete_file,
            self_hosted_files::self_hosted_create_directory,
            self_hosted_files::self_hosted_delete_directory,
            self_hosted_files::self_hosted_move_path,
            self_hosted_files::move_local_workspace_entry,
            self_hosted_files::apply_remote_note_path_change,
            self_hosted_files::move_verified_note_folder,
            self_hosted_files::verified_git_move_hash,
            self_hosted_files::copy_sync_attachment,
            self_hosted_files::install_sync_download,
            sync_upload::begin_sync_upload,
            sync_upload::append_sync_upload,
            sync_upload::send_sync_upload,
            sync_upload::close_sync_upload,
            self_hosted_files::replace_local_note_links,
            self_hosted_files::self_hosted_pending_file_journal,
            self_hosted_files::self_hosted_flush_switch_data,
            self_hosted_files::self_hosted_recover_file_journal,
        ])
        .setup(|app| {
            if let Err(error) = initial_setup::initialize(app.handle()) {
                eprintln!("Failed to initialize first-use state: {error}");
            }
            plugins::cleanup_plugin_artifacts(app.handle());
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app_handle, event| {
            if let tauri::RunEvent::Exit = event { mcp::shutdown(app_handle); }
            if let tauri::RunEvent::Resumed = event {
                #[cfg(any(target_os = "android", target_os = "ios"))]
                let _ = tauri::Emitter::emit(app_handle, "mobile-inbox-ready", "resume");
                let _ = tauri::Emitter::emit(app_handle, "self-hosted-app-resumed", ());
            }
        });
}
