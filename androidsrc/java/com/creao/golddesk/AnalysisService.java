package com.creao.golddesk;

import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.graphics.Color;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import org.json.JSONObject;

/**
 * Runs the SAME deterministic JS engine as the UI, headlessly, when the 15-minute
 * alarm fires. A WebView is used so the phone and the UI cannot drift apart:
 * one engine, one verdict. Posts a notification ONLY when gatePass is true.
 */
public class AnalysisService extends Service implements Bridge.Host {
    private static final long TIMEOUT_MS = 120_000L;
    private static volatile boolean running = false;

    private WebView web;
    private Handler handler;
    private PowerManager.WakeLock wake;
    private boolean finished = false;
    private String lastResultJson;

    @Override
    public void onCreate() {
        super.onCreate();
        handler = new Handler(Looper.getMainLooper());
        Notifier.ensureChannels(this);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (running) {
            stopSelf();
            return START_NOT_STICKY;
        }
        running = true;
        try {
            if (Build.VERSION.SDK_INT >= 26) {
                startForeground(Notifier.ID_SERVICE, Notifier.serviceNotification(this));
            }
        } catch (Exception ignored) {
        }

        PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
        if (pm != null) {
            wake = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "golddesk:analysis");
            try { wake.acquire(TIMEOUT_MS + 15_000L); } catch (Exception ignored) {}
        }

        try {
            web = new WebView(this);
            web.setBackgroundColor(Color.parseColor("#0a0e13"));
            WebSettings s = web.getSettings();
            s.setJavaScriptEnabled(true);
            s.setDomStorageEnabled(true);
            s.setAllowFileAccess(true);
            s.setCacheMode(WebSettings.LOAD_DEFAULT);
            web.setWebViewClient(new WebViewClient());
            Bridge bridge = new Bridge(this, this);
        web.addJavascriptInterface(bridge, "AndroidBridge");
        web.addJavascriptInterface(bridge, "AndroidFeed");
        web.addJavascriptInterface(bridge, "AndroidJournal");
            web.loadUrl("file:///android_asset/index.html?auto=1");
        } catch (Throwable t) {
            finish(false, "webview_init_failed");
            return START_NOT_STICKY;
        }

        handler.postDelayed(new Runnable() {
            public void run() { finish(false, "timeout"); }
        }, TIMEOUT_MS);
        return START_NOT_STICKY;
    }

    @Override
    public void onDestroy() {
        cleanup();
        running = false;
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent i) { return null; }

    private void cleanup() {
        if (handler != null) handler.removeCallbacksAndMessages(null);
        if (web != null) {
            try {
                web.removeJavascriptInterface("AndroidBridge");
                web.stopLoading();
                web.destroy();
            } catch (Throwable ignored) {}
            web = null;
        }
        if (wake != null && wake.isHeld()) {
            try { wake.release(); } catch (Throwable ignored) {}
        }
        wake = null;
    }

    private void finish(boolean posted, String reason) {
        if (finished) return;
        finished = true;
        cleanup();
        try {
            Store.setLastRunAt(this, System.currentTimeMillis());
            Scheduler.scheduleNext(this);
            if (Build.VERSION.SDK_INT >= 24) stopForeground(STOP_FOREGROUND_REMOVE);
            else stopForeground(true);
        } catch (Throwable ignored) {}
        stopSelf();
    }

    // ---- Bridge.Host -------------------------------------------------------
    @Override
    public void onResult(final String json) {
        lastResultJson = json;
        try {
            // v1.1: de-duplicated — only new / flipped / expired signals notify.
            Notifier.process(AnalysisService.this, new JSONObject(json));
        } catch (Exception ignored) {
        }
    }

    @Override
    public void onDone(boolean gatePass, String error) {
        finish(gatePass, error);
    }

    @Override
    public void requestNotifPermission() { /* no UI here */ }

    @Override
    public void openExactAlarm() { /* no UI here */ }
}
