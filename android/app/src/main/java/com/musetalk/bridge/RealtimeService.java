package com.musetalk.bridge;

import android.app.Notification;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;

/**
 * Mode realtime: layanan latar depan yang cek pesan tiap menit. Android
 * mewajibkan notifikasi tetap "Ruang Muse aktif" selama layanan berjalan.
 */
public class RealtimeService extends Service {
    static final String ACTION_STOP = "com.musetalk.bridge.REALTIME_STOP";
    private static final int SERVICE_NOTIFICATION_ID = 1002;
    private static final long INTERVAL_MS = 60_000;
    private volatile boolean running = false;
    private Thread loop;

    static void start(Context context) {
        try {
            ContextCompat.startForegroundService(context, new Intent(context, RealtimeService.class));
        } catch (RuntimeException ignored) {
            // Android menolak memulai dari latar belakang; dicoba lagi saat aplikasi dibuka.
        }
    }

    static void stop(Context context) {
        context.stopService(new Intent(context, RealtimeService.class));
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            NotifyStore.setRealtime(this, false);
            stopSelf();
            return START_NOT_STICKY;
        }
        if (!NotifyStore.realtime(this)) {
            stopSelf();
            return START_NOT_STICKY;
        }
        NotifyChecker.ensureChannels(this);
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(SERVICE_NOTIFICATION_ID, buildNotification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
            } else {
                startForeground(SERVICE_NOTIFICATION_ID, buildNotification());
            }
        } catch (RuntimeException e) {
            stopSelf();
            return START_NOT_STICKY;
        }
        if (loop == null || !loop.isAlive()) {
            running = true;
            loop = new Thread(() -> {
                while (running) {
                    NotifyChecker.check(getApplicationContext());
                    try {
                        Thread.sleep(INTERVAL_MS);
                    } catch (InterruptedException e) {
                        return;
                    }
                }
            }, "musetalk-realtime");
            loop.start();
        }
        return START_STICKY;
    }

    private Notification buildNotification() {
        Intent stopIntent = new Intent(this, RealtimeService.class).setAction(ACTION_STOP);
        PendingIntent stop = PendingIntent.getService(this, 1, stopIntent, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        return new NotificationCompat.Builder(this, NotifyChecker.CHANNEL_SERVICE)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle("Ruang Muse aktif")
            .setContentText("Mode realtime: cek pesan tiap menit")
            .setOngoing(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setContentIntent(NotifyChecker.openAppIntent(this))
            .addAction(0, "Matikan realtime", stop)
            .build();
    }

    @Override
    public void onDestroy() {
        running = false;
        if (loop != null) loop.interrupt();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
