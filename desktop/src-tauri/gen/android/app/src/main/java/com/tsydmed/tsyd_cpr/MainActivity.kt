package com.tsydmed.tsyd_cpr

import android.os.Bundle
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import java.util.Locale

class MainActivity : TauriActivity() {
  private var appWebView: WebView? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
  }

  override fun onResume() {
    super.onResume()
    scheduleAndroidSafeArea()
  }

  override fun onWindowFocusChanged(hasFocus: Boolean) {
    super.onWindowFocusChanged(hasFocus)
    if (hasFocus) {
      scheduleAndroidSafeArea()
    }
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    appWebView = webView
    webView.clipToPadding = true

    ViewCompat.setOnApplyWindowInsetsListener(webView) { _, insets ->
      val systemBars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
      val cutout = insets.getInsets(WindowInsetsCompat.Type.displayCutout())
      applyAndroidSafeArea(
        webView,
        maxOf(systemBars.left, cutout.left),
        maxOf(systemBars.top, cutout.top),
        maxOf(systemBars.right, cutout.right),
        maxOf(systemBars.bottom, cutout.bottom),
      )
      insets
    }
    ViewCompat.requestApplyInsets(webView)
    scheduleAndroidSafeArea()
  }

  private fun scheduleAndroidSafeArea() {
    val webView = appWebView ?: return
    for (delay in longArrayOf(0L, 150L, 500L, 1200L, 2200L)) {
      webView.postDelayed({ applyCurrentAndroidInsets(webView) }, delay)
    }
  }

  private fun applyCurrentAndroidInsets(webView: WebView) {
    val insets = ViewCompat.getRootWindowInsets(webView) ?: return
    val systemBars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
    val cutout = insets.getInsets(WindowInsetsCompat.Type.displayCutout())
    applyAndroidSafeArea(
      webView,
      maxOf(systemBars.left, cutout.left),
      maxOf(systemBars.top, cutout.top),
      maxOf(systemBars.right, cutout.right),
      maxOf(systemBars.bottom, cutout.bottom),
    )
  }

  private fun applyAndroidSafeArea(
    webView: WebView,
    left: Int,
    top: Int,
    right: Int,
    bottom: Int,
  ) {
    val leftPx = cssPx(left)
    val topPx = cssPx(top)
    val rightPx = cssPx(right)
    val bottomPx = cssPx(bottom)
    val script = """
      (function() {
        const root = document.documentElement;
        const styleId = 'tauri-android-safe-area-style';
        root.classList.add('tauri-android-safe-area');
        root.style.setProperty('--android-safe-left', '$leftPx');
        root.style.setProperty('--android-safe-top', '$topPx');
        root.style.setProperty('--android-safe-right', '$rightPx');
        root.style.setProperty('--android-safe-bottom', '$bottomPx');

        let style = document.getElementById(styleId);
        if (!style) {
          style = document.createElement('style');
          style.id = styleId;
          document.head.appendChild(style);
        }

        style.textContent = [
          "html.tauri-android-safe-area body { box-sizing: border-box !important; margin: 0 !important; min-height: 100dvh !important; padding-top: var(--android-safe-top) !important; padding-right: var(--android-safe-right) !important; padding-bottom: var(--android-safe-bottom) !important; padding-left: var(--android-safe-left) !important; background: #eef6f5 !important; }",
          "html.tauri-android-safe-area body::before { content: '' !important; position: fixed !important; top: 0 !important; left: 0 !important; right: 0 !important; height: var(--android-safe-top) !important; background: #eef6f5 !important; z-index: 29 !important; pointer-events: none !important; }",
          "html.tauri-android-safe-area body > div:first-child { box-sizing: border-box !important; min-height: calc(100dvh - var(--android-safe-top) - var(--android-safe-bottom)) !important; }",
          "html.tauri-android-safe-area header.sticky { top: var(--android-safe-top) !important; }",
          "html.tauri-android-safe-area .dock { bottom: 0 !important; min-height: calc(4.5rem + var(--android-safe-bottom)) !important; padding-bottom: var(--android-safe-bottom) !important; }",
          "html.tauri-android-safe-area main { padding-bottom: calc(8.5rem + var(--android-safe-bottom)) !important; }",
          "html.tauri-android-safe-area .fixed.bottom-24 { bottom: calc(6rem + var(--android-safe-bottom)) !important; }",
          "html.tauri-android-safe-area .fixed[class*='top-[3.8rem]'] { top: calc(3.8rem + var(--android-safe-top)) !important; }"
        ].join("\n");
      })();
    """.trimIndent()

    for (delay in longArrayOf(0L, 100L, 400L, 1000L)) {
      webView.postDelayed({ webView.evaluateJavascript(script, null) }, delay)
    }
  }

  private fun cssPx(devicePx: Int): String {
    return String.format(Locale.US, "%.2fpx", devicePx / resources.displayMetrics.density)
  }
}
