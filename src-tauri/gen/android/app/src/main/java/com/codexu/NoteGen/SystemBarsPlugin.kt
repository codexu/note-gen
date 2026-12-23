package com.codexu.NoteGen

import android.app.Activity
import android.graphics.Color
import android.os.Build
import android.view.HapticFeedbackConstants
import android.view.View
import android.view.WindowInsetsController
import android.webkit.WebView
import androidx.activity.BackEventCompat
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin

@InvokeArg
class SystemBarsArgs {
    lateinit var statusBarColor: String
    lateinit var navigationBarColor: String
    var lightStatusBar: Boolean = false
    var lightNavigationBar: Boolean = false
}

@InvokeArg
class HapticArgs {
    lateinit var kind: String
}

@InvokeArg
class BackEnabledArgs {
    var enabled: Boolean = false
}

@TauriPlugin
class SystemBarsPlugin(private val activity: Activity) : Plugin(activity) {
    private var appHandlesBack = false
    private var browser: WebView? = null
    private var backStartX = 0f
    private val backCallback = object : OnBackPressedCallback(false) {
        override fun handleOnBackStarted(backEvent: BackEventCompat) = dispatchBack("start", backEvent)
        override fun handleOnBackProgressed(backEvent: BackEventCompat) = dispatchBack("progress", backEvent)
        override fun handleOnBackCancelled() = dispatchBack("cancel")
        override fun handleOnBackPressed() = dispatchBack("commit")
    }

    private fun dispatchBack(phase: String, event: BackEventCompat? = null) {
        // Android's progress has a non-linear curve. Share the finger travel
        // as a fraction of the WebView so the page tracks both screen edges.
        if (phase == "start") backStartX = event?.touchX ?: Float.NaN
        val width = browser?.width ?: 0
        val travel = event?.let { kotlin.math.abs(it.touchX - backStartX) } ?: 0f
        val progress = when {
            phase != "progress" -> 0f
            width > 0 && travel.isFinite() && travel > 0f -> (travel / width).coerceAtMost(1f)
            else -> event?.progress ?: 0f
        }
        val edge = event?.swipeEdge ?: 0
        browser?.evaluateJavascript(
            "window.dispatchEvent(new CustomEvent('notegen:android-back'," +
                "{detail:{phase:'$phase',progress:$progress,edge:$edge}}))",
            null
        )
    }

    // Prevent Tauri's WebView history handler from bypassing editor save guards.
    // At the root, leave back-to-home gestures to the system.
    private fun updateBackCallback() {
        backCallback.isEnabled = appHandlesBack || browser?.canGoBack() == true
    }

    override fun onWebViewHistoryChanged(webView: WebView) {
        activity.runOnUiThread { updateBackCallback() }
    }

    @Command
    fun setBackEnabled(invoke: Invoke) {
        val args = invoke.parseArgs(BackEnabledArgs::class.java)
        activity.runOnUiThread {
            appHandlesBack = args.enabled
            updateBackCallback()
            invoke.resolve(JSObject())
        }
    }

    @Command
    fun performHaptic(invoke: Invoke) {
        val kind = invoke.parseArgs(HapticArgs::class.java).kind
        val feedback = when (kind) {
            "pickup" -> HapticFeedbackConstants.LONG_PRESS
            "error" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                HapticFeedbackConstants.REJECT
            } else HapticFeedbackConstants.LONG_PRESS
            "success" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                HapticFeedbackConstants.CONFIRM
            } else HapticFeedbackConstants.VIRTUAL_KEY
            else -> HapticFeedbackConstants.CLOCK_TICK
        }
        activity.runOnUiThread {
            activity.window.decorView.performHapticFeedback(feedback)
            invoke.resolve(JSObject())
        }
    }

    override fun load(webView: WebView) {
        activity.runOnUiThread {
            browser = webView
            val owner = activity as ComponentActivity
            backCallback.remove()
            owner.onBackPressedDispatcher.addCallback(owner, backCallback)
            updateBackCallback()
            WindowCompat.setDecorFitsSystemWindows(activity.window, false)
            val content = activity.findViewById<View>(android.R.id.content)
            val initialLeft = content.paddingLeft
            val initialTop = content.paddingTop
            val initialRight = content.paddingRight
            val initialBottom = content.paddingBottom
            val systemTypes = WindowInsetsCompat.Type.systemBars() or
                WindowInsetsCompat.Type.displayCutout()
            val imeType = WindowInsetsCompat.Type.ime()
            var imeDocked = false

            // Size the container even on WebViews that ignore IME insets.
            // The keyboard and navigation bar overlap at the window bottom.
            ViewCompat.setOnApplyWindowInsetsListener(content) { view, windowInsets ->
                val insets = windowInsets.getInsets(systemTypes)
                val imeBottom = windowInsets.getInsets(imeType).bottom
                view.setPadding(
                    initialLeft + insets.left,
                    initialTop + insets.top,
                    initialRight + insets.right,
                    initialBottom + maxOf(insets.bottom, imeBottom)
                )

                // A zero initial IME inset can also mean unavailable on older devices.
                val docked = imeBottom > insets.bottom
                if (docked != imeDocked) {
                    imeDocked = docked
                    webView.evaluateJavascript(
                        "window.dispatchEvent(new CustomEvent('notegen:android-ime', {detail: $docked}))",
                        null
                    )
                }

                // Forward changes with handled insets zeroed to avoid a second resize.
                // Android does not support querying a visibility-independent IME size.
                WindowInsetsCompat.Builder(windowInsets)
                    .setInsets(systemTypes or imeType, Insets.NONE)
                    .setInsetsIgnoringVisibility(systemTypes, Insets.NONE)
                    .build()
            }
            ViewCompat.requestApplyInsets(content)
        }
    }

    @Command
    fun backgroundTask(invoke: Invoke) {
        activity.runOnUiThread {
            if (activity.moveTaskToBack(true)) {
                invoke.resolve(JSObject())
            } else {
                invoke.reject("Could not move the task to the background")
            }
        }
    }

    @Command
    fun setSystemBars(invoke: Invoke) {
        try {
            val args = invoke.parseArgs(SystemBarsArgs::class.java)

            activity.runOnUiThread {
                try {
                    // The content padding paints behind transparent edge-to-edge bars.
                    // We choose the icon colors ourselves, so avoid a second system tint.
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        activity.window.isStatusBarContrastEnforced = false
                        activity.window.isNavigationBarContrastEnforced = false
                    }
                    activity.findViewById<View>(android.R.id.content)
                        .setBackgroundColor(Color.parseColor(args.statusBarColor))
                    activity.window.statusBarColor = Color.parseColor(args.statusBarColor)
                    activity.window.navigationBarColor = Color.parseColor(args.navigationBarColor)
                    updateSystemBarIconAppearance(args.lightStatusBar, args.lightNavigationBar)

                    // Some WebViews already apply system text zoom. Only supply the remaining scale.
                    val appliedZoom = (browser?.settings?.textZoom ?: 100).coerceAtLeast(1) / 100.0
                    invoke.resolve(JSObject().apply {
                        put("fontScale", activity.resources.configuration.fontScale / appliedZoom)
                        put("success", true)
                    })
                } catch (ex: Exception) {
                    invoke.reject(ex.message ?: "Failed to update system bars", ex)
                }
            }
        } catch (ex: Exception) {
            invoke.reject(ex.message ?: "Invalid system bars arguments", ex)
        }
    }

    private fun updateSystemBarIconAppearance(lightStatusBar: Boolean, lightNavigationBar: Boolean) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            val statusAppearance = if (lightStatusBar) {
                WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
            } else {
                0
            }
            val navigationAppearance = if (lightNavigationBar) {
                WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS
            } else {
                0
            }

            activity.window.insetsController?.setSystemBarsAppearance(
                statusAppearance or navigationAppearance,
                WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or
                    WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS
            )
            return
        }

        var flags = activity.window.decorView.systemUiVisibility

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            flags = if (lightStatusBar) {
                flags or View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR
            } else {
                flags and View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR.inv()
            }
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            flags = if (lightNavigationBar) {
                flags or View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR
            } else {
                flags and View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR.inv()
            }
        }

        activity.window.decorView.systemUiVisibility = flags
    }
}
