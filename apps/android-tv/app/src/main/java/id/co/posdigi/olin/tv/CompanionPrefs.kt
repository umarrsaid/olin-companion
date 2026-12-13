package id.co.posdigi.olin.tv

import android.content.Context

object CompanionPrefs {
    private const val PREFS = "oline_tv_prefs"
    private const val KEY_WEB_URL = "web_url"
    private const val KEY_AUTO_START = "auto_start"
    private const val KEY_FLOATING_ENABLED = "floating_enabled"
    private const val KEY_OVERLAY_W = "overlay_w_dp"
    private const val KEY_OVERLAY_H = "overlay_h_dp"
    private const val KEY_OVERLAY_X = "overlay_x_dp"
    private const val KEY_OVERLAY_Y = "overlay_y_dp"

    // Default points to production gateway-bridge serving web-tv + /ws
    const val DEFAULT_WEB_URL = "https://companion.asisten.umang.my.id/"
    const val DEFAULT_OVERLAY_W = 130
    const val DEFAULT_OVERLAY_H = 180
    const val DEFAULT_OVERLAY_X = 16
    const val DEFAULT_OVERLAY_Y = 16

    fun getWebUrl(context: Context): String {
        val sp = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        return sp.getString(KEY_WEB_URL, DEFAULT_WEB_URL) ?: DEFAULT_WEB_URL
    }

    fun isAutoStartEnabled(context: Context): Boolean {
        val sp = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        return sp.getBoolean(KEY_AUTO_START, true)
    }

    fun isFloatingEnabled(context: Context): Boolean {
        val sp = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        return sp.getBoolean(KEY_FLOATING_ENABLED, true)
    }

    fun setFloatingEnabled(context: Context, enabled: Boolean) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .edit()
            .putBoolean(KEY_FLOATING_ENABLED, enabled)
            .apply()
    }

    fun save(context: Context, webUrl: String, autoStart: Boolean) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .edit()
            .putString(KEY_WEB_URL, webUrl.trim().ifEmpty { DEFAULT_WEB_URL })
            .putBoolean(KEY_AUTO_START, autoStart)
            .apply()
    }

    fun getOverlayWidthDp(context: Context): Int =
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .getInt(KEY_OVERLAY_W, DEFAULT_OVERLAY_W)

    fun getOverlayHeightDp(context: Context): Int =
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .getInt(KEY_OVERLAY_H, DEFAULT_OVERLAY_H)

    fun getOverlayXDp(context: Context): Int =
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .getInt(KEY_OVERLAY_X, DEFAULT_OVERLAY_X)

    fun getOverlayYDp(context: Context): Int =
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .getInt(KEY_OVERLAY_Y, DEFAULT_OVERLAY_Y)

    fun adjustOverlaySize(context: Context, deltaW: Int) {
        val nextW = (getOverlayWidthDp(context) + deltaW).coerceIn(90, 360)
        val nextH = (nextW * DEFAULT_OVERLAY_H) / DEFAULT_OVERLAY_W
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .edit()
            .putInt(KEY_OVERLAY_W, nextW)
            .putInt(KEY_OVERLAY_H, nextH)
            .apply()
    }

    fun adjustOverlayPos(context: Context, dx: Int, dy: Int) {
        // Gravity.BOTTOM | Gravity.END: x grows leftward, y grows upward
        val nextX = (getOverlayXDp(context) - dx).coerceIn(0, 820)
        val nextY = (getOverlayYDp(context) - dy).coerceIn(0, 480)
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .edit()
            .putInt(KEY_OVERLAY_X, nextX)
            .putInt(KEY_OVERLAY_Y, nextY)
            .apply()
    }

    fun resetOverlayLayout(context: Context) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .edit()
            .putInt(KEY_OVERLAY_W, DEFAULT_OVERLAY_W)
            .putInt(KEY_OVERLAY_H, DEFAULT_OVERLAY_H)
            .putInt(KEY_OVERLAY_X, DEFAULT_OVERLAY_X)
            .putInt(KEY_OVERLAY_Y, DEFAULT_OVERLAY_Y)
            .apply()
    }
}
