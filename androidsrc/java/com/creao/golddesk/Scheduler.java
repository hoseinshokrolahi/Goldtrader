package com.creao.golddesk;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Build;

/** 15-minute AlarmManager schedule with a graceful inexact fallback. */
public final class Scheduler {
    public static final String ACTION_RUN = "com.creao.golddesk.RUN_ANALYSIS";

    private Scheduler() {}

    public static boolean canExact(Context c) {
        if (Build.VERSION.SDK_INT >= 31) {
            AlarmManager am = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
            return am != null && am.canScheduleExactAlarms();
        }
        return true;
    }

    /** Arm the next run. If a future slot is already stored it is kept (idempotent). */
    public static long scheduleNext(Context c) {
        long now = System.currentTimeMillis();
        long next = Store.nextRunAt(c);
        if (next <= now + 60_000L) {
            long anchor = next > 0 ? next : now;
            do { anchor += Store.INTERVAL_MS; } while (anchor <= now + 60_000L);
            next = anchor;
        }
        arm(c, next);
        Store.setNextRunAt(c, next);
        return next;
    }

    /** Advance exactly one interval from the slot that just fired. */
    public static long scheduleAfterFire(Context c, long firedSlot) {
        long now = System.currentTimeMillis();
        long next = (firedSlot > 0 ? firedSlot : now) + Store.INTERVAL_MS;
        while (next <= now + 60_000L) next += Store.INTERVAL_MS;
        arm(c, next);
        Store.setNextRunAt(c, next);
        return next;
    }

    public static void arm(Context c, long triggerAt) {
        AlarmManager am = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        PendingIntent pi = pending(c);
        try {
            if (canExact(c)) {
                am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, pi);
            } else {
                // Android 12+/14+ without the exact-alarm grant: still runs, but the
                // OS may delay it (Doze batching). UI shows this state honestly.
                am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, pi);
            }
        } catch (SecurityException se) {
            am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, pi);
        }
    }

    public static void cancel(Context c) {
        AlarmManager am = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
        if (am != null) am.cancel(pending(c));
        Store.setNextRunAt(c, 0L);
    }

    private static PendingIntent pending(Context c) {
        Intent i = new Intent(c, ScheduleReceiver.class).setAction(ACTION_RUN);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getBroadcast(c, 1001, i, flags);
    }
}
