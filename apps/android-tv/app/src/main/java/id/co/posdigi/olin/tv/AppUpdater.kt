package id.co.posdigi.olin.tv

import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.Looper
import android.widget.Toast
import androidx.core.content.FileProvider
import androidx.core.content.pm.PackageInfoCompat
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread

object AppUpdater {
    private const val VERSION_URL = "https://olin-ai.asisten.umang.my.id/version.json"

    fun getCurrentVersion(context: Context): Pair<Long, String> {
        return try {
            val pInfo = context.packageManager.getPackageInfo(context.packageName, 0)
            PackageInfoCompat.getLongVersionCode(pInfo) to (pInfo.versionName ?: "0.1.0")
        } catch (_: Exception) {
            1L to "0.1.0"
        }
    }

    fun checkAndInstall(context: Context, onStatus: ((String) -> Unit)? = null) {
        val mainHandler = Handler(Looper.getMainLooper())
        val notify = { msg: String ->
            mainHandler.post {
                onStatus?.invoke(msg)
                Toast.makeText(context, msg, Toast.LENGTH_SHORT).show()
            }
        }

        notify("Mengecek update OLINe Assistant...")
        thread(isDaemon = true) {
            try {
                val conn = (URL(VERSION_URL).openConnection() as HttpURLConnection).apply {
                    connectTimeout = 10000
                    readTimeout = 10000
                    setRequestProperty("Cache-Control", "no-cache")
                }
                if (conn.responseCode !in 200..299) {
                    notify("Gagal cek update (HTTP ${conn.responseCode}).")
                    return@thread
                }
                val raw = conn.inputStream.bufferedReader().use { it.readText() }
                val json = JSONObject(raw)
                val tv = json.optJSONObject("androidTv")
                val remoteCode = tv?.optLong("versionCode", 1L) ?: 1L
                val remoteName = tv?.optString("versionName", "")?.ifBlank { json.optString("version", "0.1.0") } ?: "0.1.0"
                val apkUrl = tv?.optString("apkUrl", "").orEmpty()

                val (currentCode, currentName) = getCurrentVersion(context)
                if (remoteCode <= currentCode || apkUrl.isBlank()) {
                    notify("OLINe Assistant sudah versi terbaru (v$currentName).")
                    return@thread
                }

                notify("Mengunduh v$remoteName...")
                val apkFile = File(context.cacheDir, "oline-assistant-update.apk")
                val dl = (URL(apkUrl).openConnection() as HttpURLConnection).apply {
                    connectTimeout = 15000
                    readTimeout = 60000
                    instanceFollowRedirects = true
                }
                if (dl.responseCode !in 200..299) {
                    notify("Gagal unduh APK (HTTP ${dl.responseCode}).")
                    return@thread
                }
                dl.inputStream.use { input ->
                    apkFile.outputStream().use { output ->
                        input.copyTo(output)
                    }
                }

                mainHandler.post {
                    onStatus?.invoke("Membuka installer v$remoteName...")
                    val uri = FileProvider.getUriForFile(
                        context,
                        "${context.packageName}.fileprovider",
                        apkFile
                    )
                    val installIntent = Intent(Intent.ACTION_VIEW).apply {
                        setDataAndType(uri, "application/vnd.android.package-archive")
                        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    }
                    context.startActivity(installIntent)
                }
            } catch (e: Exception) {
                notify("Gagal cek/pasang update: ${e.message ?: "error"}")
            }
        }
    }
}
