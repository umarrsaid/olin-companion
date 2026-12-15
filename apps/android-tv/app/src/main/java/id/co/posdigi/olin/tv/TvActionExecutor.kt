package id.co.posdigi.olin.tv

import android.content.Context
import android.content.Intent
import android.media.AudioManager
import android.net.Uri
import android.os.SystemClock
import android.view.KeyEvent

object TvActionExecutor {
    private val KNOWN_PACKAGES = mapOf(
        "youtube" to listOf("com.google.android.youtube.tv", "com.google.android.youtube"),
        "netflix" to listOf("com.netflix.ninja", "com.netflix.mediaclient"),
        "spotify" to listOf("com.spotify.tv.android", "com.spotify.music"),
        "disney" to listOf("com.disney.disneyplus", "in.startv.hotstar.dplus"),
        "prime" to listOf("com.amazon.amazonvideo.livingroom", "com.amazon.avod.thirdpartyclient"),
        "vidio" to listOf("com.vidio.android.tv", "com.vidio.android"),
        "vision" to listOf("com.visionplus.androidtv"),
        "browser" to listOf("com.tcl.browser", "com.android.chrome", "com.brave.browser"),
        "settings" to listOf("com.android.tv.settings", "com.android.settings")
    )

    fun execute(context: Context, action: String, query: String?): Boolean {
        return when (action) {
            "open_app" -> openApp(context, query.orEmpty())
            "youtube_search" -> openYoutubeSearch(context, query.orEmpty())
            "volume_up" -> adjustVolume(context, AudioManager.ADJUST_RAISE)
            "volume_down" -> adjustVolume(context, AudioManager.ADJUST_LOWER)
            "mute" -> adjustVolume(context, AudioManager.ADJUST_TOGGLE_MUTE)
            "media_play_pause" -> dispatchMediaKey(context, KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE)
            "media_next" -> dispatchMediaKey(context, KeyEvent.KEYCODE_MEDIA_NEXT)
            "media_prev" -> dispatchMediaKey(context, KeyEvent.KEYCODE_MEDIA_PREVIOUS)
            else -> false
        }
    }

    private fun openApp(context: Context, rawName: String): Boolean {
        val pm = context.packageManager
        val q = rawName.trim().lowercase()
        if (q.isEmpty()) return false

        for ((key, pkgs) in KNOWN_PACKAGES) {
            if (q.contains(key)) {
                for (pkg in pkgs) {
                    val launch = pm.getLeanbackLaunchIntentForPackage(pkg) ?: pm.getLaunchIntentForPackage(pkg)
                    if (launch != null) {
                        launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                        context.startActivity(launch)
                        return true
                    }
                }
            }
        }

        // Fallback: search installed apps by label
        val apps = pm.getInstalledApplications(0)
        for (app in apps) {
            val label = pm.getApplicationLabel(app).toString().lowercase()
            if (label.contains(q)) {
                val launch = pm.getLeanbackLaunchIntentForPackage(app.packageName)
                    ?: pm.getLaunchIntentForPackage(app.packageName)
                if (launch != null) {
                    launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    context.startActivity(launch)
                    return true
                }
            }
        }
        return false
    }

    private fun openYoutubeSearch(context: Context, query: String): Boolean {
        val q = query.trim()
        val uri = if (q.isEmpty()) {
            Uri.parse("https://www.youtube.com")
        } else {
            Uri.parse("https://www.youtube.com/results?search_query=${Uri.encode(q)}")
        }
        val intent = Intent(Intent.ACTION_VIEW, uri).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        return try {
            context.startActivity(intent)
            true
        } catch (_: Exception) {
            false
        }
    }

    private fun adjustVolume(context: Context, direction: Int): Boolean {
        val am = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return false
        am.adjustStreamVolume(AudioManager.STREAM_MUSIC, direction, AudioManager.FLAG_SHOW_UI)
        return true
    }

    private fun dispatchMediaKey(context: Context, keyCode: Int): Boolean {
        val am = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return false
        val now = SystemClock.uptimeMillis()
        am.dispatchMediaKeyEvent(KeyEvent(now, now, KeyEvent.ACTION_DOWN, keyCode, 0))
        am.dispatchMediaKeyEvent(KeyEvent(now, now, KeyEvent.ACTION_UP, keyCode, 0))
        return true
    }
}
