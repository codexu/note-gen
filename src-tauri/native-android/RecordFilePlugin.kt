package com.codexu.NoteGen

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ComponentName
import android.content.ContentResolver
import android.content.Intent
import android.content.ContentValues
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.pdf.PdfRenderer
import android.os.Build
import android.os.ParcelFileDescriptor
import android.provider.MediaStore
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Parcelable
import android.provider.OpenableColumns
import android.webkit.MimeTypeMap
import androidx.activity.result.ActivityResult
import androidx.core.content.FileProvider
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Channel
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import org.json.JSONObject
import java.io.File
import java.util.Locale
import java.util.UUID
import kotlin.concurrent.thread

private const val OPEN_RECORD_FILE_EXTRA = "com.codexu.NoteGen.extra.OPEN_RECORD_FILE"

@InvokeArg
class RecordFileOpenArgs {
    lateinit var path: String
}

@InvokeArg
class InboxListenerArgs {
    lateinit var handler: Channel
}

@InvokeArg
class ExportDocumentArgs {
    lateinit var name: String
    lateinit var text: String
    lateinit var action: String
    lateinit var mime: String
    var source: String? = null
    var page: Int = 0
}

@TauriPlugin
class RecordFilePlugin(private val activity: Activity) : Plugin(activity) {
    private val authority = activity.packageName + ".fileprovider"
    private val pending = linkedMapOf<Uri, String?>()
    private val texts = linkedSetOf<String>()
    private var skipped = 0
    @Volatile private var listener: Channel? = null

    init {
        activity.intent?.takeUnless { it.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0 }
            ?.let(::enqueue)
    }

    override fun onNewIntent(intent: Intent) = enqueue(intent)

    private fun enqueue(intent: Intent) {
        val uris = intentUris(intent)
        val shared = intent.action == Intent.ACTION_SEND || intent.action == Intent.ACTION_SEND_MULTIPLE
        if (!shared && uris.isEmpty()) return
        val text = if (!shared) null else runCatching {
            intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()
                ?: intent.clipData?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.text?.toString()
        }.getOrNull()
        val notify = synchronized(pending) {
            for (uri in uris) {
                if (!isContentUri(uri) || uri.authority == authority || pending.size >= 32) skipped++
                else pending[uri] = intent.type
            }
            if (text.isNullOrBlank()) {
                if (uris.isEmpty()) skipped++
            } else if (text.length <= 262144 && texts.size < 32) {
                texts.add(text)
            } else {
                skipped++
            }
            listener
        }
        notify?.send(JSObject())
    }

    @Command
    fun setInboxListener(invoke: Invoke) {
        listener = invoke.parseArgs(InboxListenerArgs::class.java).handler
        invoke.resolve()
    }

    @Command
    fun mobileInbox(invoke: Invoke) {
        val (uris, messages, dropped) = synchronized(pending) {
            Triple(pending.toMap(), texts.toList(), skipped).also {
                pending.clear()
                texts.clear()
                skipped = 0
            }
        }
        if (uris.isEmpty() && messages.isEmpty()) {
            invoke.resolve(JSObject().put("files", JSArray()).put("skipped", dropped))
            return
        }
        thread(name = "NoteGen inbox") {
            val files = JSArray()
            for ((uri, mime) in uris) {
                val raw = displayName(uri) ?: uri.lastPathSegment?.substringAfterLast('/') ?: "Document"
                val declared = runCatching { activity.contentResolver.getType(uri) }.getOrNull() ?: mime
                val name = when {
                    isMarkdownMimeType(declared) || isMarkdownMimeType(mime) ->
                        if (raw.endsWith(".md", true) || raw.endsWith(".markdown", true)) raw else "$raw.md"
                    '.' in raw || declared == null -> raw
                    else -> MimeTypeMap.getSingleton().getExtensionFromMimeType(declared)?.let { "$raw.$it" } ?: raw
                }
                files.put(JSObject().put("path", uri.toString()).put("name", name))
            }
            messages.forEach { files.put(JSObject().put("text", it)) }
            invoke.resolve(JSObject().put("files", files).put("skipped", dropped))
        }
    }

    // A SEND grant may disappear when the receiving task goes away. Only
    // request durable access (or copy the stream) after the user confirms.
    @Command
    fun retainFile(invoke: Invoke) {
        thread(name = "NoteGen retain document") {
            var temporary: File? = null
            try {
                val uri = Uri.parse(invoke.parseArgs(RecordFileOpenArgs::class.java).path)
                requireContentUri(uri)
                require(uri.authority != authority)
                val resolver = activity.contentResolver
                val retained = runCatching {
                    resolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
                }.isSuccess
                val result = if (retained) uri else {
                    val folder = File(activity.filesDir, "shared-documents/" + UUID.randomUUID())
                    temporary = folder
                    check(folder.mkdirs())
                    val name = displayName(uri)?.substringAfterLast('/')?.replace('\\', '_')
                        ?.takeUnless { it.isBlank() || it == "." || it == ".." } ?: "Document"
                    val file = File(folder, name)
                    checkNotNull(resolver.openInputStream(uri)).use { input ->
                        file.outputStream().use { output ->
                            val buffer = ByteArray(65536)
                            var total = 0L
                            while (true) {
                                val count = input.read(buffer)
                                if (count < 0) break
                                total += count
                                check(total <= 64L * 1024 * 1024) { "64 MB limit" }
                                output.write(buffer, 0, count)
                            }
                        }
                    }
                    FileProvider.getUriForFile(activity, authority, file)
                }
                invoke.resolve(JSObject().put("path", result.toString()))
            } catch (error: Exception) {
                temporary?.deleteRecursively()
                invoke.reject(error.message ?: "Failed to retain file", error)
            }
        }
    }

    @androidx.annotation.RequiresApi(29)
    private fun savePhoto(file: File, mime: String) {
        require(mime.startsWith("image/"))
        val resolver = activity.contentResolver
        val values = ContentValues().apply {
            put(MediaStore.Images.Media.DISPLAY_NAME, file.name)
            put(MediaStore.Images.Media.MIME_TYPE, mime)
            put(MediaStore.Images.Media.RELATIVE_PATH, "Pictures/NoteGen")
            put(MediaStore.Images.Media.IS_PENDING, 1)
        }
        val uri = checkNotNull(resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values))
        try {
            checkNotNull(resolver.openOutputStream(uri)).use { output ->
                file.inputStream().use { it.copyTo(output) }
            }
            values.clear()
            values.put(MediaStore.Images.Media.IS_PENDING, 0)
            check(resolver.update(uri, values, null, null) == 1)
        } catch (error: Exception) {
            runCatching { resolver.delete(uri, null, null) }
            throw error
        }
    }

    private val renderLock = Any()

    @Command
    fun previewPdfPage(invoke: Invoke) {
        thread(name = "NoteGen PDF") {
            try {
                val args = invoke.parseArgs(ExportDocumentArgs::class.java)
                val source = File(checkNotNull(args.source))
                invoke.resolve(synchronized(renderLock) { renderPreviewPage(source, args.page) })
            } catch (error: Exception) {
                invoke.reject(error.message ?: "Cannot render PDF", error)
            }
        }
    }

    private fun renderPreviewPage(source: File, index: Int): JSObject {
        val descriptor = ParcelFileDescriptor.open(source, ParcelFileDescriptor.MODE_READ_ONLY)
        val renderer = try { PdfRenderer(descriptor) } catch (error: Exception) {
            descriptor.close()
            throw error
        }
        return renderer.use { pdf ->
            pdf.openPage(index).use { page ->
                val scale = 2048.0 / maxOf(page.width, page.height, 1)
                val bitmap = Bitmap.createBitmap(maxOf(1, (page.width * scale).toInt()),
                    maxOf(1, (page.height * scale).toInt()), Bitmap.Config.ARGB_8888)
                try {
                    bitmap.eraseColor(Color.WHITE)
                    page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
                    val file = File(source.parentFile, UUID.randomUUID().toString() + ".png")
                    file.outputStream().use { check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, it)) }
                    JSObject().put("count", pdf.pageCount).put("path", file.absolutePath)
                } finally {
                    bitmap.recycle()
                }
            }
        }
    }

    @Command
    fun exportDocument(invoke: Invoke) {
        thread(name = "NoteGen export") {
            try {
                val args = invoke.parseArgs(ExportDocumentArgs::class.java)
                val source = args.source?.let { File(it) }
                if (source != null) {
                    args.mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(source.extension.lowercase(Locale.ROOT))
                        ?: args.mime
                    when (args.action) {
                        "photos" -> {
                            if (Build.VERSION.SDK_INT >= 29) {
                                savePhoto(source, args.mime)
                                invoke.resolve(JSObject().put("status", "photos"))
                                return@thread
                            }
                            // Older Android versions use a user-selected destination.
                            args.action = "save"
                        }
                    }
                }
                val intent = when (args.action) {
                    "save" -> Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                        addCategory(Intent.CATEGORY_OPENABLE)
                        type = args.mime
                        putExtra(Intent.EXTRA_TITLE, args.name)
                    }
                    "text" -> Intent(Intent.ACTION_SEND).apply {
                        type = "text/plain"
                        putExtra(Intent.EXTRA_TEXT, args.text)
                    }
                    else -> Intent(if (args.action == "open") Intent.ACTION_VIEW else Intent.ACTION_SEND).apply {
                        val root = File(activity.cacheDir, "exports")
                        val cutoff = System.currentTimeMillis() - 86400000L
                        root.listFiles()?.filter { it.lastModified() < cutoff }?.forEach { it.deleteRecursively() }
                        val folder = File(root, UUID.randomUUID().toString())
                        check(folder.mkdirs())
                        val file = File(folder, args.name)
                        if (source != null) source.copyTo(file) else file.writeText(args.text)
                        val uri = FileProvider.getUriForFile(activity, authority, file)
                        if (args.action == "open") {
                            setDataAndType(uri, args.mime)
                            putExtra(OPEN_RECORD_FILE_EXTRA, true)
                        } else {
                            type = args.mime
                            putExtra(Intent.EXTRA_STREAM, uri)
                        }
                        clipData = ClipData.newUri(activity.contentResolver, args.name, uri)
                        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    }
                }
                activity.runOnUiThread {
                    try {
                        if (args.action == "save") startActivityForResult(invoke, intent, "saveDocumentResult")
                        else if (args.action == "open") {
                            activity.startActivity(externalViewerIntent(intent))
                            invoke.resolve(JSObject().put("status", "presented"))
                        } else {
                            val chooser = Intent.createChooser(intent, null).putExtra(
                                Intent.EXTRA_EXCLUDE_COMPONENTS, arrayOf(activity.componentName))
                            activity.startActivity(chooser)
                            invoke.resolve(JSObject().put("status", "presented"))
                        }
                    } catch (error: Exception) {
                        invoke.reject(error.message ?: "Cannot present export", error)
                    }
                }
            } catch (error: Exception) {
                invoke.reject(error.message ?: "Cannot prepare export", error)
            }
        }
    }

    @ActivityCallback
    fun saveDocumentResult(invoke: Invoke, result: ActivityResult) {
        if (result.resultCode == Activity.RESULT_CANCELED) {
            invoke.resolve(JSObject().put("status", "cancelled"))
            return
        }
        thread(name = "NoteGen save document") {
            try {
                check(result.resultCode == Activity.RESULT_OK)
                val uri = checkNotNull(result.data?.data)
                requireContentUri(uri)
                val args = invoke.parseArgs(ExportDocumentArgs::class.java)
                val source = args.source
                checkNotNull(activity.contentResolver.openOutputStream(uri, "wt")).use { output ->
                    if (source != null) File(source).inputStream().use { it.copyTo(output) }
                    else output.write(args.text.toByteArray(Charsets.UTF_8))
                }
                invoke.resolve(JSObject().put("status", "saved"))
            } catch (error: Exception) {
                invoke.reject(error.message ?: "Cannot save document", error)
            }
        }
    }

    @Suppress("DEPRECATION")
    private fun intentUris(intent: Intent): Set<Uri> = runCatching {
        when (intent.action) {
            Intent.ACTION_VIEW -> {
                if (intent.getBooleanExtra(OPEN_RECORD_FILE_EXTRA, false)) emptySet()
                else setOfNotNull(intent.data)
            }
            Intent.ACTION_SEND, Intent.ACTION_SEND_MULTIPLE -> buildSet {
                val clipData = intent.clipData
                if (clipData != null) {
                    for (index in 0 until clipData.itemCount) clipData.getItemAt(index).uri?.let(::add)
                }
                val streams = runCatching {
                    if (intent.action == Intent.ACTION_SEND) {
                        listOfNotNull(intent.getParcelableExtra<Parcelable>(Intent.EXTRA_STREAM) as? Uri)
                    } else {
                        intent.getParcelableArrayListExtra<Parcelable>(Intent.EXTRA_STREAM).orEmpty().filterIsInstance<Uri>()
                    }
                }.getOrDefault(emptyList())
                addAll(streams)
            }
            else -> emptySet()
        }
    }.getOrDefault(emptySet())

    private fun isMarkdownMimeType(type: String?): Boolean {
        val normalized = type?.let(Intent::normalizeMimeType)
        return normalized == "text/markdown" || normalized == "text/x-markdown"
    }

    @Command
    fun pickRecordFile(invoke: Invoke) {
        activity.runOnUiThread {
            try {
                val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "*/*"
                    putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)
                }
                startActivityForResult(invoke, intent, "pickRecordFileResult")
            } catch (error: Exception) {
                invoke.reject(error.message ?: "Failed to select a file", error)
            }
        }
    }

    @ActivityCallback
    fun pickRecordFileResult(invoke: Invoke, result: ActivityResult) {
        if (result.resultCode == Activity.RESULT_CANCELED) {
            invoke.resolve(JSObject().put("files", JSArray()).put("skipped", 0))
            return
        }
        if (result.resultCode != Activity.RESULT_OK) {
            invoke.reject("Failed to select a file")
            return
        }

        val intent = result.data
        val readGrant = (intent?.flags ?: 0) and Intent.FLAG_GRANT_READ_URI_PERMISSION
        if (intent == null || readGrant == 0) {
            invoke.reject("The selected files do not grant read access")
            return
        }
        val uris = linkedSetOf<Uri>()
        intent.data?.let(uris::add)
        intent.clipData?.let { clip ->
            for (index in 0 until clip.itemCount) clip.getItemAt(index).uri?.let(uris::add)
        }
        if (uris.isEmpty()) {
            invoke.reject("The file picker returned no URI")
            return
        }
        // Cloud providers may block while resolving names or granting access.
        thread(name = "NoteGen record files") {
            val files = JSArray()
            var skipped = 0
            for (uri in uris) {
                try {
                    requireContentUri(uri)
                    require(uri.authority != authority)
                    files.put(JSObject().apply {
                        put("path", uri.toString())
                        put("name", displayName(uri) ?: JSONObject.NULL)
                    })
                } catch (_: Exception) {
                    skipped++
                }
            }
            invoke.resolve(JSObject().put("files", files).put("skipped", skipped))
        }
    }

    @Command
    fun openRecordFile(invoke: Invoke) {
        activity.runOnUiThread {
            try {
                val uri = Uri.parse(invoke.parseArgs(RecordFileOpenArgs::class.java).path)
                requireContentUri(uri)

                val intent = Intent(Intent.ACTION_VIEW)
                    .setDataAndType(uri, mimeType(uri))
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    .putExtra(OPEN_RECORD_FILE_EXTRA, true)
                activity.startActivity(externalViewerIntent(intent))
                invoke.resolve()
            } catch (error: ActivityNotFoundException) {
                invoke.reject("No Android app can open this file", error)
            } catch (error: Exception) {
                invoke.reject(error.message ?: "Failed to open the file", error)
            }
        }
    }

    private fun externalViewerIntent(view: Intent): Intent {
        val packageManager = activity.packageManager
        val (own, external) = packageManager.queryIntentActivities(view, PackageManager.MATCH_DEFAULT_ONLY)
            .asSequence()
            .map { it.activityInfo }
            .filter { it.exported && it.enabled }
            .map { ComponentName(it.packageName, it.name) }
            .distinct()
            .partition { it.packageName == activity.packageName }
        if (external.isEmpty()) throw ActivityNotFoundException()

        val preferred = view.resolveActivity(packageManager)?.takeIf { it in external }
        val direct = preferred ?: external.singleOrNull()
        if (direct != null) return view.setComponent(direct)

        return Intent.createChooser(view, null)
            .putExtra(Intent.EXTRA_EXCLUDE_COMPONENTS, own.toTypedArray())
    }

    private fun isContentUri(uri: Uri): Boolean =
        uri.scheme == ContentResolver.SCHEME_CONTENT && !uri.authority.isNullOrBlank()

    private fun requireContentUri(uri: Uri) {
        require(isContentUri(uri)) {
            "The file must be an Android content URI"
        }
    }

    private fun mimeType(uri: Uri): String {
        val resolver = activity.contentResolver
        val declaredType = resolver.getType(uri)?.let(Intent::normalizeMimeType)
        if (!declaredType.isNullOrEmpty() && declaredType != "application/octet-stream") return declaredType

        val extension = (displayName(uri) ?: uri.lastPathSegment.orEmpty())
            .substringAfterLast('.', "")
            .lowercase(Locale.ROOT)
        return MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension) ?: "application/octet-stream"
    }

    private fun displayName(uri: Uri): String? = runCatching {
        activity.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
            if (cursor.moveToFirst()) cursor.getString(0)?.takeIf { it.isNotBlank() } else null
        }
    }.getOrNull()
}
