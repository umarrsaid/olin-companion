package id.co.posdigi.olin.tv

import android.os.Bundle
import android.widget.Button
import android.widget.CheckBox
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity

class SettingsActivity : AppCompatActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(64, 48, 64, 48)
        }

        val title = TextView(this).apply {
            val (_, vName) = AppUpdater.getCurrentVersion(this@SettingsActivity)
            text = "Pengaturan OLINe Assistant TV (v$vName)"
            textSize = 24f
        }

        val urlInput = EditText(this).apply {
            hint = "URL Gateway Bridge (contoh: http://192.168.1.10:8789/)"
            setText(CompanionPrefs.getWebUrl(this@SettingsActivity))
        }

        val autoStartCheck = CheckBox(this).apply {
            text = "Auto-start saat Smart TV menyala"
            isChecked = CompanionPrefs.isAutoStartEnabled(this@SettingsActivity)
        }

        val floatingCheck = CheckBox(this).apply {
            text = "Aktifkan Floating Overlay saat keluar aplikasi"
            isChecked = CompanionPrefs.isFloatingEnabled(this@SettingsActivity)
        }

        val saveBtn = Button(this).apply {
            text = "Simpan & Kembali"
            setOnClickListener {
                CompanionPrefs.save(
                    this@SettingsActivity,
                    urlInput.text.toString(),
                    autoStartCheck.isChecked
                )
                CompanionPrefs.setFloatingEnabled(this@SettingsActivity, floatingCheck.isChecked)
                if (!floatingCheck.isChecked) {
                    stopService(android.content.Intent(this@SettingsActivity, OlinOverlayService::class.java))
                }
                finish()
            }
        }

        val updateStatus = TextView(this).apply {
            text = ""
            textSize = 14f
        }

        val checkUpdateBtn = Button(this).apply {
            text = "Cek Update Aplikasi"
            setOnClickListener {
                AppUpdater.checkAndInstall(this@SettingsActivity) { msg ->
                    updateStatus.text = msg
                }
            }
        }

        root.addView(title)
        root.addView(urlInput)
        root.addView(autoStartCheck)
        root.addView(floatingCheck)
        root.addView(saveBtn)
        root.addView(checkUpdateBtn)
        root.addView(updateStatus)
        setContentView(root)
    }
}
