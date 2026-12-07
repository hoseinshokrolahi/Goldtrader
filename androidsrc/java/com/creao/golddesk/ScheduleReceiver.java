package com.creao.golddesk;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Build;

/** Fires on the 15-minute alarm: advances the schedule, then runs the desk. */
public class ScheduleReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        long slot = Store.nextRunAt(context);
        Scheduler.scheduleAfterFire(context, slot);

        Intent svc = new Intent(context, AnalysisService.class);
        try {
            if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(svc);
            else context.startService(svc);
        } catch (Exception ignored) {
            // If the OS refuses (e.g. app force-stopped), the next alarm still stands.
        }
    }
}
