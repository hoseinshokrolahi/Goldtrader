package com.creao.golddesk;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import org.json.JSONObject;

/**
 * Notification channels + the gated signal notification + de-duplication.
 *
 * DE-DUPLICATION RULE (v1.1)
 * ---------------------------
 * The desk is evaluated every 15 minutes. A persistent signal must not spam.
 * State is a single "active signal" (direction) stored in SharedPreferences.
 *
 *   gate PASS  and no active signal        -> notify "new"      (a)
 *   gate PASS  and direction != active     -> notify "flip"     (b)
 *   gate PASS  and same direction          -> SILENT (persistent signal)
 *   gate FAIL  and an active signal exists -> notify "expired"  (c), clear active
 *   gate FAIL  and no active signal        -> SILENT
 *
 * A global minimum gap of 10 minutes between ANY two notifications is enforced
 * on top of the above (the cycle itself is 15 minutes, so this only matters
 * for a flip right after a fresh notification).
 */
final class Notifier {
    static final String CH_SIGNALS = "signals";
    static final String CH_STATUS = "status";
    static final String CH_SERVICE = "service";
    static final int ID_SIGNAL = 2001;
    static final int ID_STATUS = 2003;
    static final int ID_SERVICE = 2002;
    static final long MIN_GAP_MS = 10L * 60L * 1000L;   // 10 minutes

    private Notifier() {}

    static void ensureChannels(Context c) {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;

        NotificationChannel sig = new NotificationChannel(CH_SIGNALS, "سیگنال معاملاتی",
                NotificationManager.IMPORTANCE_HIGH);
        sig.setDescription("سیگنال‌های XAUTUSDT — ساختار ۱h (شکست دانچیان ۲۴ + فیلتر ۴h)");
        sig.enableVibration(true);
        sig.setShowBadge(true);
        nm.createNotificationChannel(sig);

        NotificationChannel st = new NotificationChannel(CH_STATUS, "پایان اعتبار سیگنال",
                NotificationManager.IMPORTANCE_DEFAULT);
        st.setDescription("وقتی پوزیشن فعال بسته می‌شود (استاپ/تریل یا سقف ۷ روز)، یک‌بار اطلاع می‌دهد");
        st.setShowBadge(false);
        nm.createNotificationChannel(st);

        NotificationChannel svc = new NotificationChannel(CH_SERVICE, "اجرای پس‌زمینه",
                NotificationManager.IMPORTANCE_MIN);
        svc.setDescription("وضعیت اجرای تحلیل زمان‌بندی‌شده هر ۱۵ دقیقه");
        svc.setShowBadge(false);
        nm.createNotificationChannel(svc);
    }

    static Notification serviceNotification(Context c) {
        PendingIntent pi = mainIntent(c);
        Notification.Builder b = Build.VERSION.SDK_INT >= 26
                ? new Notification.Builder(c, CH_SERVICE)
                : new Notification.Builder(c);
        return b.setContentTitle("بررسی XAUTUSDT")
                .setContentText("بررسی ۱۵ دقیقه‌ای — تصمیم فقط روی کندل بستهٔ ۱ ساعته")
                .setSmallIcon(android.R.drawable.stat_notify_sync)
                .setOngoing(true)
                .setContentIntent(pi)
                .build();
    }

    /**
     * Apply the de-duplication rule to one analysis result.
     * Returns "new" | "flip" | "expired" | null and posts the matching notification.
     */
    /**
     * De-duplication for the 1h structure.
     * Input direction is LONG / SHORT / NONE (no open position).
     *   open position appears (was none)     -> "new"
     *   open position flips direction        -> "flip"
     *   open position persists, same side    -> silent
     *   position closes (was long/short)     -> "expired"
     */
    static String decide(boolean hasPosition, String active, String dir) {
        if (hasPosition && dir != null && dir.length() > 0 && !"NONE".equals(dir)) {
            if (active == null || active.length() == 0) return "new";
            if (!active.equals(dir)) return "flip";
            return null;
        }
        if (active != null && active.length() > 0) return "expired";
        return null;
    }

    static String process(Context c, JSONObject r) {
        String dir = r.optString("direction", "NONE");
        String active = Store.activeDir(c);
        long now = System.currentTimeMillis();
        long lastNotif = Store.lastNotifAt(c);

        String kind = decide(!"NONE".equals(dir), active, dir);
        if ("new".equals(kind) || "flip".equals(kind)) {
            if (now - lastNotif < MIN_GAP_MS) return null;
            boolean posted = postSignal(c, r, kind);
            if (posted) {
                Store.setActiveDir(c, dir);
                Store.setLastNotifAt(c, now);
                recordFired(c, r, dir, now);
            }
            return posted ? kind : null;
        }
        if ("expired".equals(kind)) {
            Store.setActiveDir(c, "");
            if (now - lastNotif < MIN_GAP_MS) return null;
            boolean posted = postClosed(c, active, r);
            if (posted) Store.setLastNotifAt(c, now);
            return posted ? "expired" : null;
        }
        return null;
    }

    private static String keyOf(JSONObject r, String dir) {
        try {
            JSONObject p = r.optJSONObject("plan");
            return dir + "@" + p.optDouble("entry", 0);
        } catch (Exception e) {
            return dir;
        }
    }

    private static void recordFired(Context c, JSONObject r, String dir, long now) {
        try {
            JSONObject o = new JSONObject();
            o.put("t", now);
            o.put("dir", dir);
            o.put("entry", r.optDouble("entry", 0));
            o.put("stop", r.optDouble("stop", 0));
            o.put("trail", r.optDouble("trail", 0));
            Store.addFiredSignal(c, o.toString());
        } catch (Exception ignored) {
        }
    }

    /** Post the signal. Returns false when notifications are not permitted. */
    static boolean postSignal(Context c, JSONObject r, String kind) {
        if (!Bridge.notificationsAllowed(c)) return false;
        try {
            String dir = r.optString("direction", "LONG");
            boolean isLong = "LONG".equals(dir);
            String dirFa = isLong ? "خرید" : "فروش";
            String suffix = "flip".equals(kind) ? " (تغییر جهت)" : "";
            String title = "سیگنال " + dirFa + " XAUTUSDT" + suffix;
            String body = "ورود " + fmt(r.optDouble("entry")) +
                    " | استاپ " + fmt(r.optDouble("stop")) +
                    " | تریل " + fmt(r.optDouble("trail"));

            Notification.Builder b = Build.VERSION.SDK_INT >= 26
                    ? new Notification.Builder(c, CH_SIGNALS)
                    : new Notification.Builder(c);
            b.setContentTitle(title)
                    .setContentText(body)
                    .setStyle(new Notification.BigTextStyle().bigText(body +
                            "\nرژیم ۴h: " + ("above".equals(r.optString("regime")) ? "بالای EMA50" : "زیر EMA50") +
                            " · ATR ۱h " + fmt(r.optDouble("atr")) +
                            "\nتریگر ساختاری: شکست دانچیان ۲۴ کندل ۱ ساعته" +
                            "\nسیگنال قاعده‌محور است، نه توصیه مالی."))
                    .setSmallIcon(android.R.drawable.stat_sys_upload_done)
                    .setAutoCancel(true)
                    .setContentIntent(mainIntent(c))
                    .setPriority(Notification.PRIORITY_HIGH)
                    .setDefaults(Notification.DEFAULT_ALL);

            NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return false;
            nm.notify(ID_SIGNAL, b.build());
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    /** One "signal ended" notice when the gate closes on an active signal. */
    static boolean postClosed(Context c, String dir, JSONObject r) {
        if (!Bridge.notificationsAllowed(c)) return false;
        try {
            String dirFa = "LONG".equals(dir) ? "خرید" : "فروش";
            JSONObject lc = r.optJSONObject("lastClosed");
            String reason = lc == null ? "" : lc.optString("reason", "");
            String body = "پوزیشن " + dirFa + " بسته شد" +
                    (reason.length() > 0 ? " (" + reason + ")" : "") + "؛ اکنون سیگنال فعالی نیست.";
            Notification.Builder b = Build.VERSION.SDK_INT >= 26
                    ? new Notification.Builder(c, CH_STATUS)
                    : new Notification.Builder(c);
            b.setContentTitle("پایان سیگنال XAUTUSDT")
                    .setContentText(body)
                    .setStyle(new Notification.BigTextStyle().bigText(body +
                            "\nتا سیگنال ساختاری تازه (شکست ۲۴ کندل ۱h + فیلتر ۴h) اعلانی نمی‌آید."))
                    .setSmallIcon(android.R.drawable.stat_notify_error)
                    .setAutoCancel(true)
                    .setContentIntent(mainIntent(c))
                    .setPriority(Notification.PRIORITY_DEFAULT);
            NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return false;
            nm.notify(ID_STATUS, b.build());
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    private static String fmt(double v) {
        return String.format(java.util.Locale.US, "%,.2f", v);
    }

    private static PendingIntent mainIntent(Context c) {
        Intent i = new Intent(c, MainActivity.class);
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getActivity(c, 2001, i, flags);
    }
}
