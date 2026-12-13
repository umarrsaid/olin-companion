package id.co.posdigi.olin.tv

import android.service.dreams.DreamService
import android.webkit.WebView

class OlinDreamService : DreamService() {
    private var webView: WebView? = null

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        isInteractive = true
        isFullscreen = true
        val wv = WebView(this)
        WebViewFactory.configure(wv, this)
        setContentView(wv)
        webView = wv
    }

    override fun onDetachedFromWindow() {
        webView?.destroy()
        webView = null
        super.onDetachedFromWindow()
    }
}
