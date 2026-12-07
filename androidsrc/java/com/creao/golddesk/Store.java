package com.creao.golddesk;

import android.content.Context;
import android.content.SharedPreferences;

/** Small SharedPreferences wrapper shared by the UI, scheduler and service. */
public final class Store {
    private static final String FILE = "golddesk";
    public static final long INTERVAL_MS = 15L * 60L * 1000L;   // v1.1: every 15 minutes

    private Store() {}

    public static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences(FILE, Context.MODE_PRIVATE);
    }

    public static long nextRunAt(Context c) {
        return prefs(c).getLong("nextRunAt", 0L);
    }

    public static void setNextRunAt(Context c, long v) {
        prefs(c).edit().putLong("nextRunAt", v).apply();
    }

    public static long lastRunAt(Context c) {
        return prefs(c).getLong("lastRunAt", 0L);
    }

    public static void setLastRunAt(Context c, long v) {
        prefs(c).edit().putLong("lastRunAt", v).apply();
    }

    public static String lastSource(Context c) {
        return prefs(c).getString("lastSource", "");
    }

    public static void setLastSource(Context c, String v) {
        prefs(c).edit().putString("lastSource", v).apply();
    }

    public static String lastResult(Context c) {
        return prefs(c).getString("lastResult", "");
    }

    public static void setLastResult(Context c, String v) {
        prefs(c).edit().putString("lastResult", v).apply();
    }

    public static String lastConfidence(Context c) {
        return prefs(c).getString("lastConfidence", "");
    }

    public static void setLastConfidence(Context c, String v) {
        prefs(c).edit().putString("lastConfidence", v).apply();
    }

    // ---- alert de-duplication state -------------------------------------
    public static String activeDir(Context c) { return prefs(c).getString("activeDir", ""); }
    public static void setActiveDir(Context c, String v) { prefs(c).edit().putString("activeDir", v).apply(); }
    public static long lastNotifAt(Context c) { return prefs(c).getLong("lastNotifAt", 0L); }
    public static void setLastNotifAt(Context c, long v) { prefs(c).edit().putLong("lastNotifAt", v).apply(); }
    public static String activeKey(Context c) { return prefs(c).getString("activeKey", ""); }
    public static void setActiveKey(Context c, String v) { prefs(c).edit().putString("activeKey", v).apply(); }

    /** Fired (really notified) signals, newest first, for the chart overlay. */
    public static String getFiredSignals(Context c) {
        return prefs(c).getString("firedSignals", "[]");
    }

    public static void addFiredSignal(Context c, String jsonEntry) {
        try {
            org.json.JSONArray arr = new org.json.JSONArray(getFiredSignals(c));
            org.json.JSONArray out = new org.json.JSONArray();
            out.put(new org.json.JSONObject(jsonEntry));
            long cutoff = System.currentTimeMillis() - 24L * 3600L * 1000L;
            for (int i = 0; i < arr.length() && out.length() < 60; i++) {
                org.json.JSONObject o = arr.optJSONObject(i);
                if (o != null && o.optLong("t", 0) >= cutoff) out.put(o);
            }
            prefs(c).edit().putString("firedSignals", out.toString()).apply();
        } catch (Exception ignored) {
        }
    }
}
