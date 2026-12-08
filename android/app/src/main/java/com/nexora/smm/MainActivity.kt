package com.nexora.smm

import android.Manifest
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.View
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat

private const val HOME_URL = "https://nexora-smm.onrender.com/"
private const val TRUSTED_HOST = "nexora-smm.onrender.com"

class MainActivity : AppCompatActivity() {
    private lateinit var webView: WebView
    private lateinit var offlineView: LinearLayout
    private var lockChecked = false
    private val prefs by lazy { getSharedPreferences("nexora_app", MODE_PRIVATE) }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Match Android system bars to the NEXORA dark-neon theme.
        window.statusBarColor = Color.rgb(10, 8, 30)
        window.navigationBarColor = Color.rgb(10, 8, 30)
        // Keep Android's status bar visible so the phone time, network and battery remain on screen.
        // The WebView is laid out below the system bar; the small native top gap keeps
        // the NEXORA logo and three-dot menu comfortably away from the top edge.
        window.decorView.systemUiVisibility = View.SYSTEM_UI_FLAG_VISIBLE
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            window.isNavigationBarContrastEnforced = false
            window.isStatusBarContrastEnforced = false
        }
        createLayout()
        requestNotificationPermission()
        if (prefs.getBoolean("biometric_enabled", false)) {
            authenticateWithBiometrics()
        } else {
            lockChecked = true
            loadHome()
        }
    }

    private fun createLayout() {
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.rgb(8, 9, 26))
        }
        webView = WebView(this).apply {
            setBackgroundColor(Color.rgb(8, 9, 26))
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.loadsImagesAutomatically = true
            settings.javaScriptCanOpenWindowsAutomatically = false
            settings.setSupportMultipleWindows(false)
            settings.allowFileAccess = false
            settings.allowContentAccess = false
            settings.mixedContentMode = android.webkit.WebSettings.MIXED_CONTENT_NEVER_ALLOW
            webChromeClient = WebChromeClient()
            webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                    val uri = request.url
                    if (uri.scheme == "https" && uri.host == TRUSTED_HOST) return false
                    if (uri.scheme == "http" || uri.scheme == "https" || uri.scheme == "mailto" || uri.scheme == "tel") {
                        try { startActivity(Intent(Intent.ACTION_VIEW, uri)) } catch (_: ActivityNotFoundException) { }
                    }
                    return true
                }

                override fun onReceivedError(view: WebView, request: WebResourceRequest, error: android.webkit.WebResourceError) {
                    if (request.isForMainFrame) showOffline()
                }

                override fun onPageFinished(view: WebView, url: String?) {
                    offlineView.visibility = View.GONE
                    webView.visibility = View.VISIBLE
                    // App-only polish: straight header row and three-line hamburger.
                    view.evaluateJavascript("""
                        (function() {
                          if (location.hostname !== 'nexora-smm.onrender.com') return;
                          var style = document.getElementById('nexora-android-header-style');
                          if (!style) {
                            style = document.createElement('style');
                            style.id = 'nexora-android-header-style';
                            style.textContent = '.topbar{display:flex!important;align-items:center!important;justify-content:space-between!important;min-height:68px!important;border-bottom:1px solid rgba(177,125,255,.32)!important}.topbar>.brand,.topbar>.menu-toggle,.topbar>.nexora-notification-bell{transform:none!important;align-self:center!important}.topbar>.menu-toggle{width:42px!important;height:42px!important;padding:9px!important;display:flex!important;flex-direction:column!important;justify-content:center!important;align-items:center!important;gap:5px!important;border-radius:11px!important}.topbar>.menu-toggle span{display:flex!important;flex-direction:column!important;gap:5px!important;width:21px!important;height:auto!important;font-size:0!important;line-height:0!important;filter:drop-shadow(0 0 3px #a66bff)!important}.topbar>.menu-toggle span i{display:block!important;width:21px!important;height:2px!important;border-radius:3px!important;background:linear-gradient(90deg,#a855f7 0%,#22d3ee 100%)!important;box-shadow:0 0 7px rgba(34,211,238,.8),0 0 10px rgba(168,85,247,.65)!important}';
                            document.head.appendChild(style);
                          }
                          var menu=document.querySelector('.topbar>.menu-toggle');
                          var bars=menu&&menu.querySelector('span');
                          if(bars&&!bars.dataset.nexoraBars){
                            bars.textContent='';
                            bars.dataset.nexoraBars='1';
                            for(var i=0;i<3;i++){var line=document.createElement('i');bars.appendChild(line);}
                          }
                        })();
                    """.trimIndent(), null)
                }
            }
        }
        offlineView = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = android.view.Gravity.CENTER
            setPadding(32, 32, 32, 32)
            visibility = View.GONE
            addView(TextView(this@MainActivity).apply {
                text = "NEXORA SMM\n\nইন্টারনেট সংযোগ পাওয়া যাচ্ছে না। আবার চেষ্টা করুন।"
                setTextColor(Color.WHITE); textSize = 19f; gravity = android.view.Gravity.CENTER
            })
            addView(Button(this@MainActivity).apply {
                text = "আবার চেষ্টা করুন"
                setOnClickListener { loadHome() }
            })
        }
        // Add a small breathing space below the Android status bar so the
        // website header (NEXORA logo and three-dot menu) is not pressed
        // against the very top edge of the app.
        val headerTopGap = (36 * resources.displayMetrics.density).toInt()
        root.addView(View(this), LinearLayout.LayoutParams(-1, headerTopGap))
        root.addView(webView, LinearLayout.LayoutParams(-1, 0, 1f))
        root.addView(offlineView, LinearLayout.LayoutParams(-1, 0, 1f))
        setContentView(root)
    }

    private fun loadHome() {
        if (!isOnline()) { showOffline(); return }
        offlineView.visibility = View.GONE
        webView.visibility = View.VISIBLE
        if (webView.url.isNullOrBlank()) webView.loadUrl(HOME_URL) else webView.reload()
    }

    private fun showOffline() {
        webView.visibility = View.GONE
        offlineView.visibility = View.VISIBLE
    }

    private fun isOnline(): Boolean {
        val cm = getSystemService(CONNECTIVITY_SERVICE) as ConnectivityManager
        val network = cm.activeNetwork ?: return false
        val caps = cm.getNetworkCapabilities(network) ?: return false
        return caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
    }

    private fun showAppMenu(anchor: View) {
        val popup = android.widget.PopupMenu(this, anchor)
        popup.menu.add(0, 1, 0, if (prefs.getBoolean("biometric_enabled", false)) "Fingerprint lock: ON" else "Enable fingerprint lock")
        popup.menu.add(0, 2, 1, "Refresh")
        popup.setOnMenuItemClickListener { item ->
            when (item.itemId) {
                1 -> toggleBiometric()
                2 -> loadHome()
            }
            true
        }
        popup.show()
    }

    private fun toggleBiometric() {
        val enabled = prefs.getBoolean("biometric_enabled", false)
        if (enabled) {
            prefs.edit().putBoolean("biometric_enabled", false).apply()
            Toast.makeText(this, "Fingerprint lock disabled", Toast.LENGTH_SHORT).show()
            invalidateOptionsMenu()
            return
        }
        val manager = BiometricManager.from(this)
        if (manager.canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG) != BiometricManager.BIOMETRIC_SUCCESS) {
            Toast.makeText(this, "এই ফোনে Fingerprint/Biometric সেটআপ নেই", Toast.LENGTH_LONG).show()
            return
        }
        BiometricPrompt(this, ContextCompat.getMainExecutor(this), object : BiometricPrompt.AuthenticationCallback() {
            override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                prefs.edit().putBoolean("biometric_enabled", true).apply()
                invalidateOptionsMenu()
                Toast.makeText(this@MainActivity, "Fingerprint lock enabled", Toast.LENGTH_SHORT).show()
            }
        }).authenticate(BiometricPrompt.PromptInfo.Builder()
            .setTitle("Enable NEXORA SMM app lock")
            .setSubtitle("Confirm your identity")
            .setNegativeButtonText("Cancel")
            .build())
    }

    private fun authenticateWithBiometrics() {
        val manager = BiometricManager.from(this)
        if (manager.canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG) != BiometricManager.BIOMETRIC_SUCCESS) {
            prefs.edit().putBoolean("biometric_enabled", false).apply()
            lockChecked = true
            loadHome()
            return
        }
        BiometricPrompt(this, ContextCompat.getMainExecutor(this), object : BiometricPrompt.AuthenticationCallback() {
            override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                lockChecked = true
                loadHome()
            }
            override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                finish()
            }
        }).authenticate(BiometricPrompt.PromptInfo.Builder()
            .setTitle("NEXORA SMM")
            .setSubtitle("Unlock with fingerprint")
            .setNegativeButtonText("Exit")
            .build())
    }

    private fun requestNotificationPermission() {
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 2001)
        }
    }

    @Deprecated("Deprecated in Android API")
    override fun onBackPressed() {
        if (::webView.isInitialized && webView.visibility == View.VISIBLE && webView.canGoBack()) {
            webView.goBack()
        } else {
            super.onBackPressed()
        }
    }
}
