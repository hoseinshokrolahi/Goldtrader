package com.creao.golddesk;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.WindowManager;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

/** Single-screen WebView shell around assets/index.html. */
public class MainActivity extends Activity implements Bridge.Host {
    private WebView web;

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        getWindow().setBackgroundDrawableResource(android.R.color.black);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
        getWindow().setStatusBarColor(Color.parseColor("#0a0e13"));
        getWindow().setNavigationBarColor(Color.parseColor("#0a0e13"));

        Notifier.ensureChannels(this);

        web = new WebView(this);
        web.setBackgroundColor(Color.parseColor("#0a0e13"));
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(true);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setTextZoom(100);
        web.setWebViewClient(new WebViewClient());
        web.setWebChromeClient(new WebChromeClient());
        Bridge bridge = new Bridge(this, this);
        web.addJavascriptInterface(bridge, "AndroidBridge");
        web.addJavascriptInterface(bridge, "AndroidFeed");
        web.addJavascriptInterface(bridge, "AndroidJournal");
        web.loadUrl("file:///android_asset/index.html");
        setContentView(web);

        Scheduler.scheduleNext(this);
        maybeAskNotifications();
        if (Store.lastResult(this).length() > 0) {
            // keep the native cache in sync for background runs
        }
    }

    private void maybeAskNotifications() {
        if (Build.VERSION.SDK_INT >= 33 && !Bridge.notificationsAllowed(this)) {
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 101);
        }
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] perms, int[] res) {
        super.onRequestPermissionsResult(code, perms, res);
        if (code == 101 && web != null) web.reload();
    }

    @Override
    public void onBackPressed() {
        if (web != null && web.canGoBack()) web.goBack();
        else super.onBackPressed();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (web != null) {
            web.onResume();
            web.evaluateJavascript("try{refreshSchedule()}catch(e){}", null);
        }
    }

    @Override
    protected void onPause() {
        if (web != null) web.onPause();
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        if (web != null) {
            web.removeJavascriptInterface("AndroidBridge");
            web.destroy();
            web = null;
        }
        super.onDestroy();
    }

    // ---- Bridge.Host -------------------------------------------------------
    @Override
    public void onResult(String json) { /* rendered in-page already */ }

    @Override
    public void onDone(boolean gatePass, String error) { /* manual run only */ }

    @Override
    public void requestNotifPermission() {
        runOnUiThread(new Runnable() {
            public void run() { maybeAskNotifications(); }
        });
    }

    @Override
    public void openExactAlarm() {
        runOnUiThread(new Runnable() {
            public void run() { Bridge.jumpToExactAlarmSettings(MainActivity.this); }
        });
    }
}
