package id.co.posdigi.olin.tv

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.PixelFormat
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.provider.Settings
import android.util.TypedValue
import android.view.Gravity
import android.view.WindowManager
import android.webkit.WebView

class OlinOverlayService : Service() {
    companion object {
        const val ACTION_PREVIEW_LAYOUT = "id.co.posdigi.olin.tv.ACTION_PREVIEW_LAYOUT"
        private const val PREVIEW_TIMEOUT_MS = 10_000L
    }

    private var windowManager: WindowManager? = null
    private var webView: WebView? = null
    private var layoutParams: WindowManager.LayoutParams? = null
    private val mainHandler = Handler(Looper.getMainLooper())
    private val hidePreviewRunnable = Runnable { stopSelf() }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        startForegroundNotification()
        if (Settings.canDrawOverlays(this)) {
            attachOverlay()
        } else {
            stopSelf()
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        mainHandler.removeCallbacks(hidePreviewRunnable)
        if (Settings.canDrawOverlays(this)) {
            if (webView == null) {
                attachOverlay()
            } else {
                refreshOverlayLayout()
            }
            if (intent?.action == ACTION_PREVIEW_LAYOUT) {
                mainHandler.postDelayed(hidePreviewRunnable, PREVIEW_TIMEOUT_MS)
            }
        }
        return START_STICKY
    }

    private fun startForegroundNotification() {
        val channelId = "oline_floating_overlay"
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val ch = NotificationChannel(
                channelId,
                "OLINe Floating Companion",
                NotificationManager.IMPORTANCE_LOW
            )
            nm.createNotificationChannel(ch)
        }
        val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(this, channelId)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(this)
        }
        val notification = builder
            .setContentTitle("OLINe Companion")
            .setContentText("OLINe aktif mengambang di layar TV")
            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .build()

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(
                1001,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
            )
        } else {
            startForeground(1001, notification)
        }
    }

    private fun dp(value: Int): Int =
        TypedValue.applyDimension(
            TypedValue.COMPLEX_UNIT_DIP,
            value.toFloat(),
            resources.displayMetrics
        ).toInt()

    private fun attachOverlay() {
        val wm = getSystemService(Context.WINDOW_SERVICE) as WindowManager
        windowManager = wm

        val baseUrl = CompanionPrefs.getWebUrl(this)
        val floatingUrl = Uri.parse(baseUrl)
            .buildUpon()
            .appendQueryParameter("floating", "1")
            .build()
            .toString()

        val wv = WebView(this).also {
            WebViewFactory.configure(it, this, transparent = true, urlOverride = floatingUrl)
        }
        webView = wv

        val type = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
        } else {
            @Suppress("DEPRECATION")
            WindowManager.LayoutParams.TYPE_PHONE
        }

        val params = WindowManager.LayoutParams(
            dp(CompanionPrefs.getOverlayWidthDp(this)),
            dp(CompanionPrefs.getOverlayHeightDp(this)),
            type,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.BOTTOM or Gravity.END
            x = dp(CompanionPrefs.getOverlayXDp(this@OlinOverlayService))
            y = dp(CompanionPrefs.getOverlayYDp(this@OlinOverlayService))
        }
        layoutParams = params

        wm.addView(wv, params)
    }

    private fun refreshOverlayLayout() {
        val wv = webView ?: return
        val params = layoutParams ?: return
        params.width = dp(CompanionPrefs.getOverlayWidthDp(this))
        params.height = dp(CompanionPrefs.getOverlayHeightDp(this))
        params.x = dp(CompanionPrefs.getOverlayXDp(this))
        params.y = dp(CompanionPrefs.getOverlayYDp(this))
        try {
            windowManager?.updateViewLayout(wv, params)
        } catch (_: Throwable) {
        }
    }

    override fun onDestroy() {
        mainHandler.removeCallbacks(hidePreviewRunnable)
        webView?.let { wv ->
            try {
                windowManager?.removeView(wv)
            } catch (_: Throwable) {
            }
            wv.destroy()
        }
        webView = null
        super.onDestroy()
    }
}
