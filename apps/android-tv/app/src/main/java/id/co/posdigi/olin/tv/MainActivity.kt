package id.co.posdigi.olin.tv

import android.Manifest
import android.app.PictureInPictureParams
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.util.Rational
import android.view.KeyEvent
import android.view.WindowManager
import android.webkit.WebView
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat

class MainActivity : AppCompatActivity() {
    private lateinit var webView: WebView

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)

        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO)
            != PackageManager.PERMISSION_GRANTED
        ) {
            ActivityCompat.requestPermissions(this, arrayOf(Manifest.permission.RECORD_AUDIO), 101)
        }

        webView = WebView(this)
        setContentView(webView)
        WebViewFactory.configure(webView, this)
    }

    override fun onResume() {
        super.onResume()
        stopService(Intent(this, OlinOverlayService::class.java))
    }

    override fun onKeyDown(keyCode: Int, event: KeyEvent?): Boolean {
        return when (keyCode) {
            KeyEvent.KEYCODE_MENU, KeyEvent.KEYCODE_SETTINGS -> {
                startActivity(Intent(this, SettingsActivity::class.java))
                true
            }
            KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE, KeyEvent.KEYCODE_VOICE_ASSIST -> {
                webView.evaluateJavascript("window.dispatchEvent(new KeyboardEvent('keydown',{key:'MediaPlayPause'}))", null)
                true
            }
            KeyEvent.KEYCODE_PROG_BLUE -> {
                if (CompanionPrefs.isFloatingEnabled(this) && Settings.canDrawOverlays(this)) {
                    startFloatingOverlayAndGoHome()
                } else {
                    enterPipMode()
                }
                true
            }
            else -> super.onKeyDown(keyCode, event)
        }
    }

    override fun onUserLeaveHint() {
        super.onUserLeaveHint()
        if (CompanionPrefs.isFloatingEnabled(this) && Settings.canDrawOverlays(this)) {
            startFloatingOverlay()
        } else if (CompanionPrefs.isFloatingEnabled(this)) {
            enterPipMode()
        }
    }

    override fun onBackPressed() {
        if (CompanionPrefs.isFloatingEnabled(this) && Settings.canDrawOverlays(this)) {
            startFloatingOverlayAndGoHome()
        } else {
            super.onBackPressed()
        }
    }

    private fun startFloatingOverlay() {
        val svc = Intent(this, OlinOverlayService::class.java)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            startForegroundService(svc)
        } else {
            startService(svc)
        }
    }

    private fun startFloatingOverlayAndGoHome() {
        startFloatingOverlay()
        val home = Intent(Intent.ACTION_MAIN).apply {
            addCategory(Intent.CATEGORY_HOME)
            flags = Intent.FLAG_ACTIVITY_NEW_TASK
        }
        startActivity(home)
    }

    private fun enterPipMode() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
            packageManager.hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE)
        ) {
            val params = PictureInPictureParams.Builder()
                .setAspectRatio(Rational(16, 9))
                .build()
            enterPictureInPictureMode(params)
        }
    }

    override fun onDestroy() {
        webView.destroy()
        super.onDestroy()
    }
}
