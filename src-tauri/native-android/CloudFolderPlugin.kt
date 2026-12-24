package com.codexu.NoteGen

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.DocumentsContract
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import androidx.activity.result.ActivityResult
import androidx.documentfile.provider.DocumentFile
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import org.json.JSONArray
import org.json.JSONObject
import java.security.KeyStore
import java.security.MessageDigest
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

@InvokeArg
class AndroidCloudFolderRootArgs {
    lateinit var rootUri: String
    var scope: String = "sync"
}

@InvokeArg
class AndroidCloudFolderFileArgs {
    var expectedSha: String? = null
    lateinit var rootUri: String
    lateinit var key: String
    var scope: String = "sync"
}

@InvokeArg
class AndroidCloudFolderWriteArgs {
    var expectedSha: String? = null
    lateinit var rootUri: String
    lateinit var key: String
    lateinit var contentBase64: String
    var scope: String = "sync"
}

@InvokeArg
class AndroidCloudFolderListArgs {
    lateinit var rootUri: String
    var prefix: String? = null
    var scope: String = "sync"
}

@InvokeArg
class AndroidCloudFolderMoveArgs {
    lateinit var rootUri: String
    lateinit var source: String
    lateinit var target: String
    var expectedIdentity: String? = null
    var expectedSnapshotJson: String? = null
}

@InvokeArg
class AndroidSecureKeyArgs {
    lateinit var key: String
}

@InvokeArg
class AndroidSecureValueArgs {
    lateinit var key: String
    lateinit var value: String
}

@TauriPlugin
class CloudFolderPlugin(private val activity: Activity) : Plugin(activity) {
    private val resolver get() = activity.contentResolver
    private val folderOperationLocks = mutableMapOf<String, Any>()
    private val securePreferences by lazy {
        activity.getSharedPreferences("notegen_secure_storage", Activity.MODE_PRIVATE)
    }

    companion object {
        private const val KEYSTORE_PROVIDER = "AndroidKeyStore"
        private const val KEYSTORE_ALIAS = "NoteGenSecureStorageKey"
        private const val GCM_TAG_LENGTH = 128
        private val bm25CacheNames = setOf("bm25.db", "bm25.db-wal", "bm25.db-shm", "bm25.db-journal")
    }

    private fun folderOperationLock(rootUri: String, scope: String): Any {
        if (scope != "workspace" && scope != "sync") throw IllegalArgumentException("Unsupported cloud folder scope")
        return synchronized(folderOperationLocks) {
            folderOperationLocks.getOrPut("${rootUri.trim()}\u0000$scope") { Any() }
        }
    }

    @Command
    fun setSecureValue(invoke: Invoke) {
        runAsync(invoke) {
            val args = invoke.parseArgs(AndroidSecureValueArgs::class.java)
            requireSecureKey(args.key)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.ENCRYPT_MODE, getOrCreateSecureKey())
            val encrypted = cipher.doFinal(args.value.toByteArray(Charsets.UTF_8))
            val payload = "${Base64.encodeToString(cipher.iv, Base64.NO_WRAP)}:${Base64.encodeToString(encrypted, Base64.NO_WRAP)}"
            if (!securePreferences.edit().putString(args.key, payload).commit()) {
                throw IllegalStateException("Failed to save the secure value")
            }
            null
        }
    }

    @Command
    fun getSecureValue(invoke: Invoke) {
        runAsync(invoke) {
            val args = invoke.parseArgs(AndroidSecureKeyArgs::class.java)
            requireSecureKey(args.key)
            val payload = securePreferences.getString(args.key, null) ?: return@runAsync null
            try {
                val parts = payload.split(':', limit = 2)
                if (parts.size != 2) throw IllegalStateException("Invalid secure value")
                val cipher = Cipher.getInstance("AES/GCM/NoPadding")
                cipher.init(
                    Cipher.DECRYPT_MODE,
                    getOrCreateSecureKey(),
                    GCMParameterSpec(GCM_TAG_LENGTH, Base64.decode(parts[0], Base64.NO_WRAP))
                )
                String(cipher.doFinal(Base64.decode(parts[1], Base64.NO_WRAP)), Charsets.UTF_8)
            } catch (error: Exception) {
                securePreferences.edit().remove(args.key).commit()
                throw IllegalStateException("The secure value can no longer be decrypted", error)
            }
        }
    }

    @Command
    fun deleteSecureValue(invoke: Invoke) {
        runAsync(invoke) {
            val args = invoke.parseArgs(AndroidSecureKeyArgs::class.java)
            requireSecureKey(args.key)
            if (!securePreferences.edit().remove(args.key).commit()) {
                throw IllegalStateException("Failed to delete the secure value")
            }
            null
        }
    }

    @Command
    fun pickFolder(invoke: Invoke) {
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).apply {
            addFlags(
                Intent.FLAG_GRANT_READ_URI_PERMISSION or
                    Intent.FLAG_GRANT_WRITE_URI_PERMISSION or
                    Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION or
                    Intent.FLAG_GRANT_PREFIX_URI_PERMISSION
            )
        }
        startActivityForResult(invoke, intent, "pickFolderResult")
    }

    @ActivityCallback
    fun pickFolderResult(invoke: Invoke, result: ActivityResult) {
        if (result.resultCode == Activity.RESULT_CANCELED) {
            invoke.resolve()
            return
        }
        if (result.resultCode != Activity.RESULT_OK) {
            invoke.reject("Failed to select the cloud folder")
            return
        }

        try {
            val intent = result.data ?: throw IllegalStateException("The folder picker returned no data")
            val uri = intent.data ?: throw IllegalStateException("The folder picker returned no URI")
            val grantedFlags = intent.flags and
                (Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
            if (grantedFlags and Intent.FLAG_GRANT_READ_URI_PERMISSION == 0 ||
                grantedFlags and Intent.FLAG_GRANT_WRITE_URI_PERMISSION == 0
            ) {
                throw SecurityException("The selected folder does not grant read and write access")
            }
            resolver.takePersistableUriPermission(uri, grantedFlags)
            val root = documentTree(uri)
            invoke.resolve(JSObject().apply {
                put("uri", uri.toString())
                put("displayName", root.name ?: uri.lastPathSegment ?: "Cloud folder")
            })
        } catch (error: Exception) {
            invoke.reject(error.message ?: "Failed to persist cloud folder access", error)
        }
    }

    @Command
    fun releaseFolder(invoke: Invoke) {
        runAsync(invoke) {
            val args = invoke.parseArgs(AndroidCloudFolderRootArgs::class.java)
            val uri = Uri.parse(args.rootUri)
            try {
                resolver.releasePersistableUriPermission(
                    uri,
                    Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                )
            } catch (_: SecurityException) {
                // The grant may already have been revoked by the provider or the user.
            }
            null
        }
    }

    @Command
    fun testFolder(invoke: Invoke) {
        runAsync(invoke) {
            val args = invoke.parseArgs(AndroidCloudFolderRootArgs::class.java)
            val base = resolveBase(args.rootUri, args.scope, true)
                ?: throw IllegalStateException("Unable to create the NoteGen sync directory")
            val manifest = findChild(base, "provider.json")
            if (manifest == null) {
                writeBytes(
                    base,
                    "provider.json",
                    "{\n  \"format\": \"notegen-cloud-folder-sync\",\n  \"version\": 1\n}\n".toByteArray()
                )
            } else if (!manifest.isFile) {
                throw IllegalStateException("The NoteGen sync manifest is not a file")
            }
            val probeName = ".notegen-probe-${UUID.randomUUID()}.tmp"
            val probeBytes = UUID.randomUUID().toString().toByteArray()
            val probe = writeBytes(base, probeName, probeBytes)
            val matches = readBytes(probe).contentEquals(probeBytes)
            if (!probe.delete()) throw IllegalStateException("Unable to delete files from the selected folder")
            matches
        }
    }

    @Command
    fun writeFile(invoke: Invoke) {
        runAsync(invoke) {
            val args = invoke.parseArgs(AndroidCloudFolderWriteArgs::class.java)
            synchronized(folderOperationLock(args.rootUri, args.scope)) {
                val segments = syncFileSegments(args.key, args.scope)
                val base = resolveBase(args.rootUri, args.scope, true)
                    ?: throw IllegalStateException("Unable to create the NoteGen sync directory")
                val parent = resolveDirectory(base, segments.dropLast(1), true)
                    ?: throw IllegalStateException("Unable to create the cloud folder path")
                val bytes = Base64.decode(args.contentBase64, Base64.DEFAULT)
                val file = writeBytes(parent, segments.last(), bytes, args.expectedSha)
                fileMetadata(args.key, file, sha256(bytes))
            }
        }
    }

    @Command
    fun readFile(invoke: Invoke) {
        runAsync(invoke) {
            val args = invoke.parseArgs(AndroidCloudFolderFileArgs::class.java)
            synchronized(folderOperationLock(args.rootUri, args.scope)) {
                val file = resolveFile(args.rootUri, args.scope, args.key) ?: return@synchronized null
                val bytes = readBytes(file)
                mapOf(
                    "contentBase64" to Base64.encodeToString(bytes, Base64.NO_WRAP),
                    "size" to bytes.size.toLong(),
                    "modifiedAt" to file.lastModified(),
                    "etag" to sha256(bytes)
                )
            }
        }
    }

    @Command
    fun deleteFile(invoke: Invoke) {
        runAsync(invoke) {
            val args = invoke.parseArgs(AndroidCloudFolderFileArgs::class.java)
            synchronized(folderOperationLock(args.rootUri, args.scope)) {
                val file = resolveFile(args.rootUri, args.scope, args.key) ?: return@synchronized true
                if (!file.isFile) throw IllegalStateException("Cloud sync target is not a file")
                val expected = args.expectedSha
                if (expected != null && sha256(file) != expected) throw IllegalStateException("SYNC_SWITCH_STALE")
                if (!file.delete()) throw IllegalStateException("Failed to delete the cloud sync file")
                true
            }
        }
    }

    @Command
    fun listFiles(invoke: Invoke) {
        runAsync(invoke) {
            val args = invoke.parseArgs(AndroidCloudFolderListArgs::class.java)
            val base = resolveBase(args.rootUri, args.scope, false) ?: return@runAsync emptyList<Map<String, Any>>()
            val prefix = args.prefix?.takeIf { it.isNotBlank() }
            val start = if (prefix == null) base else resolveEntry(base, normalizedSegments(prefix))
                ?: return@runAsync emptyList<Map<String, Any>>()
            val files = mutableListOf<Map<String, Any>>()
            if (start.isFile) {
                val key = prefix ?: start.name.orEmpty()
                if (args.scope != "workspace" || start.name.orEmpty().lowercase() !in bm25CacheNames) {
                    files.add(fileMetadata(key, start, sha256(start)))
                }
            } else {
                val initialPath = prefix?.trim('/') ?: ""
                collectFiles(start, initialPath, args.scope, files)
            }
            files.sortedBy { it["key"] as String }
        }
    }

    @Command
    fun snapshotPath(invoke: Invoke) {
        runAsync(invoke) {
            val args = invoke.parseArgs(AndroidCloudFolderMoveArgs::class.java)
            synchronized(folderOperationLock(args.rootUri, "workspace")) {
                val base = resolveBase(args.rootUri, "workspace", false) ?: return@synchronized null
                val source = resolveEntry(base, workspaceSegments(args.source)) ?: return@synchronized null
                pathSnapshot(source, args.source)
            }
        }
    }

    @Command
    fun movePath(invoke: Invoke) {
        runAsync(invoke) {
            val args = invoke.parseArgs(AndroidCloudFolderMoveArgs::class.java)
            synchronized(folderOperationLock(args.rootUri, "workspace")) {
                val from = workspaceSegments(args.source)
                val to = workspaceSegments(args.target)
                if (from == to || from.take(to.size) == to || to.take(from.size) == from) {
                    throw IllegalArgumentException("Invalid cloud folder move paths")
                }
                val expected = args.expectedIdentity?.takeIf { it.isNotBlank() }
                    ?: throw IllegalArgumentException("Cloud folder move requires a source identity")
                val base = resolveBase(args.rootUri, "workspace", false)
                    ?: throw IllegalStateException("The cloud workspace is unavailable")
                val source = resolveEntry(base, from)
                val target = resolveEntry(base, to)
                if (source == null) {
                    // Providers may change document IDs on rename. In that case
                    // an interrupted response stays pending rather than guessing.
                    if (target != null && target.uri.toString() == expected) {
                        return@synchronized pathSnapshot(target, args.target)
                    }
                    throw IllegalStateException("Cloud folder move source disappeared")
                }
                if (source.uri.toString() != expected) throw IllegalStateException("Cloud folder move source was replaced")
                if (target != null) throw IllegalStateException("Cloud folder move destination already exists")
                val recorded = args.expectedSnapshotJson?.let { JSONObject(it) }
                    ?: throw IllegalArgumentException("Cloud folder move requires its persisted snapshot")
                if (recorded.getString("identity") != expected) throw IllegalArgumentException("Invalid cloud folder source identity")
                val snapshot = pathSnapshot(source, args.source)
                val fingerprint = recorded.optString("fingerprint", "")
                if (fingerprint.isNotEmpty()) {
                    if (!fingerprint.matches(Regex("[a-f0-9]{64}")) || fingerprint != snapshot["fingerprint"]) {
                        throw IllegalStateException("Cloud folder move source changed; the original snapshot is preserved")
                    }
                } else {
                    // Older journals recorded the complete visible file list.
                    // Verify those original hashes instead of accepting a fresh baseline.
                    val current = JSONObject(snapshot).getJSONArray("files")
                    if (snapshotFileHashes(recorded.getJSONArray("files")) != snapshotFileHashes(current)) {
                        throw IllegalStateException("Cloud folder move source changed; the original snapshot is preserved")
                    }
                }
                val sameParent = from.dropLast(1) == to.dropLast(1)
                if (!sameParent && from.last() != to.last()) {
                    throw IllegalStateException("This provider cannot atomically move and rename an item together")
                }
                val flags = documentFlags(source.uri)
                if (sameParent) {
                    if (flags and DocumentsContract.Document.FLAG_SUPPORTS_RENAME == 0) {
                        throw IllegalStateException("The cloud folder provider does not support native rename")
                    }
                    if (DocumentsContract.renameDocument(resolver, source.uri, to.last()) == null) {
                        throw IllegalStateException("The cloud folder provider did not complete rename")
                    }
                } else {
                    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N ||
                        flags and DocumentsContract.Document.FLAG_SUPPORTS_MOVE == 0) {
                        throw IllegalStateException("The cloud folder provider does not support native move")
                    }
                    val oldParent = resolveDirectory(base, from.dropLast(1), false)
                        ?: throw IllegalStateException("Cloud folder source parent disappeared")
                    val newParent = resolveDirectory(base, to.dropLast(1), true)
                        ?: throw IllegalStateException("Cloud folder target parent could not be created")
                    if (DocumentsContract.moveDocument(resolver, source.uri, oldParent.uri, newParent.uri) == null) {
                        throw IllegalStateException("The cloud folder provider did not complete move")
                    }
                }
                val moved = resolveEntry(base, to)
                    ?: throw IllegalStateException("Cloud folder move destination could not be verified")
                if (resolveEntry(base, from) != null) throw IllegalStateException("Cloud folder move source still exists")
                pathSnapshot(moved, args.target)
            }
        }
    }

    private fun workspaceSegments(path: String): List<String> {
        val segments = normalizedSegments(path)
        if (segments.any { it.startsWith('.') }) throw IllegalArgumentException("Invalid cloud workspace path")
        return segments
    }

    private fun documentFlags(uri: Uri): Int {
        resolver.query(uri, arrayOf(DocumentsContract.Document.COLUMN_FLAGS), null, null, null).use { cursor ->
            if (cursor == null || !cursor.moveToFirst()) throw IllegalStateException("Cloud folder source is unavailable")
            return cursor.getInt(0)
        }
    }

    private fun pathSnapshot(entry: DocumentFile, key: String): Map<String, Any> {
        val files = mutableListOf<Map<String, Any>>()
        val entries = mutableListOf<List<String>>()
        fun visit(current: DocumentFile, path: String, visible: Boolean) {
            if (current.isDirectory) {
                entries.add(listOf("directory", path, current.uri.toString()))
                val children = current.listFiles().sortedBy { it.name.orEmpty() }
                val names = mutableSetOf<String>()
                for (child in children) {
                    val name = child.name ?: throw IllegalStateException("Cloud folder child has no name")
                    if (!names.add(name)) throw IllegalStateException("Cloud folder contains ambiguous child names")
                    visit(child, if (path.isEmpty()) name else "$path/$name", visible && !name.startsWith('.'))
                }
            } else if (current.isFile) {
                val hash = sha256(current)
                entries.add(listOf("file", path, current.uri.toString(), hash))
                if (visible) files.add(mapOf("path" to if (path.isEmpty()) key else "$key/$path", "hash" to hash))
            } else {
                throw IllegalStateException("Cloud folder source must contain ordinary files and directories")
            }
        }
        visit(entry, "", true)
        return mapOf(
            "identity" to entry.uri.toString(),
            "fingerprint" to sha256(JSONArray(entries).toString().toByteArray(Charsets.UTF_8)),
            "files" to files
        )
    }

    private fun snapshotFileHashes(files: JSONArray): List<Pair<String, String>> {
        val paths = mutableSetOf<String>()
        return (0 until files.length()).map { index ->
            val entry = files.getJSONObject(index)
            val path = entry.getString("path")
            val hash = entry.getString("hash")
            if (!paths.add(path) || !hash.matches(Regex("[a-f0-9]{64}"))) {
                throw IllegalArgumentException("Invalid cloud folder snapshot")
            }
            path to hash
        }.sortedBy { it.first }
    }

    private fun runAsync(invoke: Invoke, operation: () -> Any?) {
        Thread {
            try {
                val result = operation()
                if (result == null) invoke.resolve() else invoke.resolveObject(result)
            } catch (error: Exception) {
                invoke.reject(error.message ?: "Android cloud folder operation failed", error)
            }
        }.start()
    }

    private fun documentTree(uri: Uri): DocumentFile {
        if (uri.scheme != "content") throw IllegalArgumentException("Cloud folder URI must use the content scheme")
        return DocumentFile.fromTreeUri(activity, uri)
            ?: throw IllegalArgumentException("The selected folder is not available")
    }

    private fun resolveBase(rootUri: String, scope: String, create: Boolean): DocumentFile? {
        val root = documentTree(Uri.parse(rootUri))
        if (!root.exists() || !root.isDirectory || !root.canRead() || !root.canWrite()) {
            throw SecurityException("The selected cloud folder is no longer readable and writable")
        }
        if (scope == "workspace") return root
        if (scope != "sync") throw IllegalArgumentException("Unsupported cloud folder scope")
        return resolveDirectory(root, listOf(".notegen", "sync-v1"), create)
    }

    private fun normalizedSegments(key: String): List<String> {
        if (key.isBlank() || key.startsWith('/') || key.startsWith('\\')) {
            throw IllegalArgumentException("Cloud sync key must be a non-empty relative path")
        }
        val segments = key.replace('\\', '/').split('/')
        if (segments.any { it.isBlank() || it == "." || it == ".." || it.contains('\u0000') }) {
            throw IllegalArgumentException("Cloud sync key contains an unsafe path component")
        }
        return segments
    }

    private fun findChild(directory: DocumentFile, name: String): DocumentFile? {
        return directory.listFiles().firstOrNull { it.name == name }
    }

    private fun syncFileSegments(key: String, scope: String): List<String> {
        val segments = normalizedSegments(key)
        require(scope != "workspace" || segments.last().lowercase() !in bm25CacheNames) {
            "The local BM25 cache is excluded from synchronization"
        }
        return segments
    }

    private fun resolveDirectory(
        base: DocumentFile,
        segments: List<String>,
        create: Boolean
    ): DocumentFile? {
        var current = base
        for (segment in segments) {
            val existing = findChild(current, segment)
            if (existing != null) {
                if (!existing.isDirectory) throw IllegalStateException("Cloud sync path contains a non-directory entry")
                current = existing
                continue
            }
            if (!create) return null
            current = current.createDirectory(segment)
                ?: throw IllegalStateException("Failed to create cloud sync directory: $segment")
        }
        return current
    }

    private fun resolveEntry(base: DocumentFile, segments: List<String>): DocumentFile? {
        var current = base
        for (segment in segments) {
            current = findChild(current, segment) ?: return null
        }
        return current
    }

    private fun resolveFile(rootUri: String, scope: String, key: String): DocumentFile? {
        val segments = syncFileSegments(key, scope)
        val base = resolveBase(rootUri, scope, false) ?: return null
        val parent = resolveDirectory(base, segments.dropLast(1), false) ?: return null
        val file = recoverDocument(parent, segments.last()) ?: return null
        if (!file.isFile) throw IllegalStateException("Cloud sync target is not a file")
        return file
    }

    private fun backupPrefix(name: String) = ".notegen-backup-" + sha256(name.toByteArray()) + "-"

    private fun recoverDocument(parent: DocumentFile, name: String): DocumentFile? {
        findChild(parent, name)?.let { return it }
        val prefix = backupPrefix(name)
        val backups = parent.listFiles().filter { it.name?.startsWith(prefix) == true }
        if (backups.isEmpty()) return null
        val backup = backups.singleOrNull() ?: throw IllegalStateException("SYNC_SWITCH_STALE")
        // Interrupted between the two renames. Restore only a verified
        // original to an absent path. Never remove a concurrently created file.
        check(backup.isFile && backup.name == prefix + sha256(readBytes(backup)) &&
            findChild(parent, name) == null && backup.renameTo(name) &&
            backup.name == name && findChild(parent, name)?.uri == backup.uri) { "SYNC_SWITCH_STALE" }
        return backup
    }

    // SAF has no compare-and-swap operation. Only truncate a new staging
    // document. Providers may change names or URIs during renameTo().
    private fun writeBytes(
        parent: DocumentFile, name: String, bytes: ByteArray, expectedSha: String? = null
    ): DocumentFile {
        val existing = recoverDocument(parent, name)
        check(existing == null || existing.isFile) { "Cloud sync target is not a file" }
        val original = existing?.let { sha256(readBytes(it)) } ?: ""
        check(expectedSha == null || expectedSha == original) { "SYNC_SWITCH_STALE" }
        if (existing != null && original == sha256(bytes)) return existing

        val backupName = backupPrefix(name) + original
        val tempName = ".notegen-stage-" + UUID.randomUUID() + ".tmp"
        val stage = parent.createFile("application/octet-stream", tempName)
            ?: throw IllegalStateException("Failed to create cloud staging file")
        check(stage.name == tempName && stage.uri != existing?.uri) { "Unsafe cloud staging document" }
        var moved = false
        try {
            resolver.openOutputStream(stage.uri, "rwt").use { output ->
                checkNotNull(output) { "Failed to open cloud staging file" }
                output.write(bytes)
                output.flush()
            }
            check(readBytes(stage).contentEquals(bytes)) { "Incomplete cloud staging file" }
            if (existing != null) {
                check(findChild(parent, name)?.uri == existing.uri && sha256(readBytes(existing)) == original &&
                    findChild(parent, backupName) == null) { "SYNC_SWITCH_STALE" }
                check(existing.renameTo(backupName)) { "Cloud folder cannot safely replace files" }
                moved = true
                check(existing.name == backupName && sha256(readBytes(existing)) == original) { "SYNC_SWITCH_STALE" }
            }
            check(findChild(parent, name) == null && stage.renameTo(name)) { "SYNC_SWITCH_STALE" }
            check(stage.name == name && findChild(parent, name)?.uri == stage.uri &&
                readBytes(stage).contentEquals(bytes)) { "Cloud file verification failed" }
            if (existing != null) {
                check(sha256(readBytes(existing)) == original && existing.delete()) { "SYNC_SWITCH_STALE" }
            }
            return stage
        } catch (error: Exception) {
            // Never delete a renamed document: the provider might have
            // installed it despite reporting failure.
            if (moved && existing != null && existing.name == backupName && findChild(parent, name) == null) {
                runCatching { existing.renameTo(name) }
            }
            if (stage.name == tempName) runCatching { stage.delete() }
            throw error
        }
    }

    private fun readBytes(file: DocumentFile): ByteArray {
        return resolver.openInputStream(file.uri).use { input ->
            input?.readBytes() ?: throw IllegalStateException("Failed to open cloud sync file for reading")
        }
    }

    private fun collectFiles(
        directory: DocumentFile,
        relativePath: String,
        scope: String,
        files: MutableList<Map<String, Any>>
    ) {
        for (entry in directory.listFiles()) {
            val name = entry.name ?: continue
            if (name.startsWith(".notegen-stage-") || name.startsWith(".notegen-backup-")) continue
            if (scope == "workspace" && name.startsWith('.')) continue
            val key = if (relativePath.isEmpty()) name else "$relativePath/$name"
            if (entry.isDirectory) {
                collectFiles(entry, key, scope, files)
            } else if (entry.isFile && (scope != "workspace" || name.lowercase() !in bm25CacheNames)) {
                files.add(fileMetadata(key, entry, sha256(entry)))
            }
        }
    }

    private fun fileMetadata(key: String, file: DocumentFile, etag: String): Map<String, Any> {
        return mapOf(
            "key" to key.trim('/'),
            "size" to file.length(),
            "modifiedAt" to file.lastModified(),
            "etag" to etag
        )
    }

    private fun sha256(file: DocumentFile): String {
        val digest = MessageDigest.getInstance("SHA-256")
        val stream = resolver.openInputStream(file.uri)
            ?: throw IllegalStateException("Failed to open cloud sync file for reading")
        stream.use { input ->
            val buffer = ByteArray(128 * 1024)
            while (true) {
                val count = input.read(buffer)
                if (count < 0) break
                digest.update(buffer, 0, count)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }

    private fun sha256(bytes: ByteArray): String {
        return MessageDigest.getInstance("SHA-256")
            .digest(bytes)
            .joinToString("") { "%02x".format(it) }
    }

    private fun requireSecureKey(key: String) {
        if (!key.matches(Regex("[A-Za-z0-9._-]{1,64}"))) {
            throw IllegalArgumentException("Invalid secure storage key")
        }
    }

    private fun getOrCreateSecureKey(): SecretKey {
        val keyStore = KeyStore.getInstance(KEYSTORE_PROVIDER).apply { load(null) }
        (keyStore.getKey(KEYSTORE_ALIAS, null) as? SecretKey)?.let { return it }

        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE_PROVIDER)
        generator.init(
            KeyGenParameterSpec.Builder(
                KEYSTORE_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setUserAuthenticationRequired(false)
                .build()
        )
        return generator.generateKey()
    }
}
