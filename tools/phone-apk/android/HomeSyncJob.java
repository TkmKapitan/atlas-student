package dev.atlas.phone;

import android.app.PendingIntent;
import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.BroadcastReceiver;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.net.ConnectivityManager;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import android.os.Build;

/**
 * When the phone goes home by itself.
 *
 * Two ways in, both through the system's job scheduler, both only on an unmetered network:
 *   - the moment one is joined — the system calls {@link NetworkArrived} through a registered
 *     network callback, even with the app closed, and a one-off job runs straight away;
 *   - every fifteen minutes while on one (the shortest period Android allows), which is what
 *     catches the desk being switched on after the phone was already home.
 * The periodic job survives a reboot; the network callback is put back by {@link BootDone}.
 */
public class HomeSyncJob extends JobService {
    private static final int PERIODIC_ID = 4317;
    private static final int NOW_ID = 4318;

    @Override
    public boolean onStartJob(JobParameters params) {
        final Context context = getApplicationContext();
        new Thread(() -> {
            HomeSync.run(context, false);
            jobFinished(params, false);
        }, "atlas-home-sync").start();
        return true;
    }

    @Override
    public boolean onStopJob(JobParameters params) {
        // Cut off: what was sent is recorded, the rest is sent next time.
        return true;
    }

    /** Both ways in. Called whenever the app is paired or opened, and after a reboot. */
    static void schedule(Context context) {
        JobScheduler jobs = context.getSystemService(JobScheduler.class);
        if (jobs == null) return;
        ComponentName service = new ComponentName(context, HomeSyncJob.class);
        if (jobs.getPendingJob(PERIODIC_ID) == null) {
            jobs.schedule(new JobInfo.Builder(PERIODIC_ID, service)
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_UNMETERED)
                .setPeriodic(15 * 60 * 1000L)
                .setPersisted(true)
                .build());
        }
        watchNetwork(context);
    }

    static void cancel(Context context) {
        JobScheduler jobs = context.getSystemService(JobScheduler.class);
        if (jobs != null) {
            jobs.cancel(PERIODIC_ID);
            jobs.cancel(NOW_ID);
        }
        ConnectivityManager cm = context.getSystemService(ConnectivityManager.class);
        if (cm != null) {
            try {
                cm.unregisterNetworkCallback(arrivedIntent(context));
            } catch (Exception ignored) {
                // Not registered.
            }
        }
    }

    /** A one-off run now, on an unmetered network. */
    static void now(Context context) {
        JobScheduler jobs = context.getSystemService(JobScheduler.class);
        if (jobs == null) return;
        jobs.schedule(new JobInfo.Builder(NOW_ID, new ComponentName(context, HomeSyncJob.class))
            .setRequiredNetworkType(JobInfo.NETWORK_TYPE_UNMETERED)
            .build());
    }

    private static PendingIntent arrivedIntent(Context context) {
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
        Intent intent = new Intent(context, NetworkArrived.class);
        intent.setPackage(context.getPackageName());
        return PendingIntent.getBroadcast(context, 0, intent, flags);
    }

    private static void watchNetwork(Context context) {
        ConnectivityManager cm = context.getSystemService(ConnectivityManager.class);
        if (cm == null) return;
        NetworkRequest unmetered = new NetworkRequest.Builder()
            .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
            .addCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED)
            .build();
        try {
            cm.registerNetworkCallback(unmetered, arrivedIntent(context));
        } catch (Exception ignored) {
            // The periodic job still runs.
        }
    }

    /** The system saying an unmetered network has been joined. */
    public static class NetworkArrived extends BroadcastReceiver {
        @Override
        public void onReceive(Context context, Intent intent) {
            now(context);
        }
    }

    /** After a reboot: the network callback does not survive one. */
    public static class BootDone extends BroadcastReceiver {
        @Override
        public void onReceive(Context context, Intent intent) {
            if (!Intent.ACTION_BOOT_COMPLETED.equals(intent.getAction())) return;
            if (HomeSync.prefs(context).getString("token", null) != null) schedule(context);
        }
    }
}
