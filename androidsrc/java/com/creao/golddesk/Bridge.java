package com.creao.golddesk;

import android.app.AlarmManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.webkit.JavascriptInterface;
import org.json.JSONObject;

/**
 * Bridge exposed to the WebView as window.AndroidBridge / window.AndroidFeed.
 * Every method is called on the WebView's JavaBridge thread, never the UI thread,
 * so the synchronous HTTP call below is safe.
 */
class Bridge {
    interface Host {
        void onResult(String json);
        void onDone(boolean gatePass, String error);
        void requestNotifPermission();
        void openExactAlarm();
    }

    private final Context ctx;
    private final Host host;

    Bridge(Context ctx, Host host) {
        this.ctx = ctx.getApplicationContext();
        this.host = host;
    }

    /** window.AndroidFeed.fetchJson(url, timeout) -> raw JSON text or "" */
    @JavascriptInterface
    public String fetchJson(String url, int timeoutMs) {
        try {
            return Net.get(url, timeoutMs > 0 ? timeoutMs : 9000);
        } catch (Exception e) {
            return "";
        }
    }

    /** Full analysis result from the JS engine. */
    @JavascriptInterface
    public void onResult(String json) {
        try {
            JSONObject o = new JSONObject(json);
            Store.setLastResult(ctx, json);
            Store.setLastConfidence(ctx, String.valueOf(o.optDouble("confidence", 0)));
            String src = o.optString("source", "");
            String sym = o.optString("resolvedSymbol", "");
            if (src.length() > 0) Store.setLastSource(ctx, src + " • " + sym);
            Store.setLastRunAt(ctx, System.currentTimeMillis());
        } catch (Exception ignored) {
        }
        if (host != null) host.onResult(json);
    }

    @JavascriptInterface
    public void onAnalysisDone(String json) {
        boolean pass = false;
        String err = null;
        try {
            JSONObject o = new JSONObject(json);
            pass = o.optBoolean("gatePass", false);
            err = o.optString("error", null);
        } catch (Exception ignored) {
        }
        if (host != null) host.onDone(pass, err);
    }

    @JavascriptInterface
    public void requestNotificationPermission() {
        if (host != null) host.requestNotifPermission();
    }

    @JavascriptInterface
    public void openExactAlarmSettings() {
        if (host != null) host.openExactAlarm();
    }

    // ---------------- signal journal ----------------
    /** Journal document (app-private file). Returns "" when the file is absent. */
    @JavascriptInterface
    public String loadJournal() {
        java.io.File f = new java.io.File(ctx.getFilesDir(), "journal.json");
        if (!f.exists()) return "";
        try (java.io.FileInputStream in = new java.io.FileInputStream(f)) {
            java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            return out.toString("UTF-8");
        } catch (Exception e) {
            return "";
        }
    }

    /** Atomic write: temp file, fsync, rename over the real file. */
    @JavascriptInterface
    public boolean saveJournal(String json) {
        java.io.File dir = ctx.getFilesDir();
        java.io.File tmp = new java.io.File(dir, "journal.json.tmp");
        java.io.File dst = new java.io.File(dir, "journal.json");
        try {
            java.io.FileOutputStream out = new java.io.FileOutputStream(tmp);
            out.write(json.getBytes("UTF-8"));
            out.flush();
            out.getFD().sync();
            out.close();
            return tmp.renameTo(dst);
        } catch (Exception e) {
            return false;
        }
    }

    /** Write the CSV to cache and share it through JournalProvider. */
    @JavascriptInterface
    public void shareCsv(String filename, String csv) {
        try {
            String name = filename == null ? "journal.csv" : filename.replaceAll("[^A-Za-z0-9._-]", "_");
            java.io.File f = new java.io.File(ctx.getCacheDir(), name);
            java.io.FileOutputStream out = new java.io.FileOutputStream(f);
            out.write(csv.getBytes("UTF-8"));
            out.close();

            android.net.Uri uri = android.net.Uri.parse("content://" + JournalProvider.AUTHORITY + "/" + name);
            android.content.Intent send = new android.content.Intent(android.content.Intent.ACTION_SEND);
            send.setType("text/csv");
            send.putExtra(android.content.Intent.EXTRA_STREAM, uri);
            send.putExtra(android.content.Intent.EXTRA_SUBJECT, "GoldDesk journal");
            send.addFlags(android.content.Intent.FLAG_GRANT_READ_URI_PERMISSION);
            android.content.Intent chooser = android.content.Intent.createChooser(send, "اشتراک‌گذاری ژورنال");
            chooser.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(chooser);
        } catch (Exception ignored) {
        }
    }

    @JavascriptInterface
    public void copyText(String text) {
        try {
            android.content.ClipboardManager cm = (android.content.ClipboardManager)
                    ctx.getSystemService(android.content.Context.CLIPBOARD_SERVICE);
            if (cm != null) cm.setPrimaryClip(android.content.ClipData.newPlainText("journal.csv", text));
        } catch (Exception ignored) {
        }
    }

    @JavascriptInterface
    public String appVersion() {
        try {
            return ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0).versionName;
        } catch (Exception e) {
            return "2.1";
        }
    }

    /** Signals actually notified in the last 24h, for the chart overlay. */
    @JavascriptInterface
    public String getFiredSignals() {
        return Store.getFiredSignals(ctx);
    }

    @JavascriptInterface
    public String getScheduleState() {
        JSONObject o = new JSONObject();
        try {
            o.put("nextRunAt", Store.nextRunAt(ctx));
            o.put("lastRunAt", Store.lastRunAt(ctx));
            o.put("lastSource", Store.lastSource(ctx));
            o.put("lastConfidence", Store.lastConfidence(ctx));
            o.put("notifPermission", notificationsAllowed(ctx));
            o.put("canAskNotif", Build.VERSION.SDK_INT >= 33);
            o.put("exactAlarm", Scheduler.canExact(ctx));
            o.put("intervalMinutes", 15);
            String vn = "1.0";
            try {
                vn = ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0).versionName;
            } catch (Exception ignored) {
            }
            o.put("versionName", vn);
            o.put("sdk", Build.VERSION.SDK_INT);
        } catch (Exception ignored) {
        }
        return o.toString();
    }

    static boolean notificationsAllowed(Context c) {
        if (Build.VERSION.SDK_INT >= 33) {
            return c.checkSelfPermission("android.permission.POST_NOTIFICATIONS")
                    == PackageManager.PERMISSION_GRANTED;
        }
        return true;
    }

    static void jumpToExactAlarmSettings(Context c) {
        if (Build.VERSION.SDK_INT < 31) return;
        try {
            Intent i = new Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM,
                    Uri.parse("package:" + c.getPackageName()));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            c.startActivity(i);
        } catch (Exception e) {
            try {
                Intent i2 = new Intent(Settings.ACTION_SETTINGS);
                i2.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                c.startActivity(i2);
            } catch (Exception ignored) {
            }
        }
    }

    @SuppressWarnings("unused")
    static boolean exactAlarmGranted(Context c) {
        if (Build.VERSION.SDK_INT >= 31) {
            AlarmManager am = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
            return am != null && am.canScheduleExactAlarms();
        }
        return true;
    }
}
