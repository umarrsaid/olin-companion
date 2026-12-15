package id.co.posdigi.olin.tv

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.os.Build
import android.provider.Settings
import android.view.View
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.WebChromeClient
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient

object WebViewFactory {
    @SuppressLint("SetJavaScriptEnabled")
    fun configure(
        webView: WebView,
        context: Context,
        transparent: Boolean = false,
        urlOverride: String? = null
    ) {
        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
            mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
            useWideViewPort = true
            loadWithOverviewMode = true
        }
        if (transparent) {
            webView.clearCache(true)
            webView.settings.cacheMode = WebSettings.LOAD_NO_CACHE
            webView.setBackgroundColor(Color.TRANSPARENT)
            webView.setLayerType(View.LAYER_TYPE_HARDWARE, null)
        }
        webView.webViewClient = WebViewClient()
        webView.webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(request: PermissionRequest?) {
                request?.grant(request.resources)
            }
        }
        webView.addJavascriptInterface(
            object {
                @JavascriptInterface
                fun moveOverlay(dxDp: Int, dyDp: Int) {
                    CompanionPrefs.adjustOverlayPos(context, dxDp, dyDp)
                    triggerOverlayPreview(context)
                }

                @JavascriptInterface
                fun resizeOverlay(deltaDp: Int) {
                    CompanionPrefs.adjustOverlaySize(context, deltaDp)
                    triggerOverlayPreview(context)
                }

                @JavascriptInterface
                fun resetOverlay() {
                    CompanionPrefs.resetOverlayLayout(context)
                    triggerOverlayPreview(context)
                }

                @JavascriptInterface
                fun isFloatingEnabled(): Boolean =
                    CompanionPrefs.isFloatingEnabled(context)

                @JavascriptInterface
                fun setFloatingEnabled(enabled: Boolean) {
                    CompanionPrefs.setFloatingEnabled(context, enabled)
                    if (!enabled) {
                        context.stopService(Intent(context, OlinOverlayService::class.java))
                    }
                }

                @JavascriptInterface
                fun executeTvAction(action: String, query: String?): Boolean =
                    TvActionExecutor.execute(context, action, query)

                @JavascriptInterface
                fun checkAppUpdate() {
                    AppUpdater.checkAndInstall(context)
                }
            },
            "OlinTvBridge"
        )
        webView.loadUrl(urlOverride ?: CompanionPrefs.getWebUrl(context))
    }

    private fun triggerOverlayPreview(context: Context) {
        if (!Settings.canDrawOverlays(context)) return
        val intent = Intent(context, OlinOverlayService::class.java).apply {
            action = OlinOverlayService.ACTION_PREVIEW_LAYOUT
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            context.startForegroundService(intent)
        } else {
            context.startService(intent)
        }
    }
}
