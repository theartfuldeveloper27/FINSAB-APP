package finsab.app;

import android.content.ComponentName;
import android.content.Intent;
import android.provider.Settings;
import android.service.notification.NotificationListenerService;

import androidx.core.app.NotificationManagerCompat;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Bridge for notification auto-add. Notification access is granted by the
 * user in Android Settings (there is no runtime permission dialog), so this
 * plugin only checks access, opens the settings screen, and drains the
 * queue filled by FinNotifListener.
 */
@CapacitorPlugin(name = "FinNotif")
public class FinNotifPlugin extends Plugin {

    static FinNotifPlugin instance;

    @Override
    public void load() { instance = this; }

    private boolean hasAccess() {
        try {
            return NotificationManagerCompat.getEnabledListenerPackages(getContext())
                    .contains(getContext().getPackageName());
        } catch (Exception e) { return false; }
    }

    @PluginMethod
    public void checkAccess(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("granted", hasAccess());
        call.resolve(ret);
    }

    /** Open Android's notification-access settings (FinSab's own page when possible). */
    @PluginMethod
    public void openAccessSettings(PluginCall call) {
        try {
            Intent i = new Intent(Settings.ACTION_NOTIFICATION_LISTENER_DETAIL_SETTINGS);
            i.putExtra(Settings.EXTRA_NOTIFICATION_LISTENER_COMPONENT_NAME,
                    new ComponentName(getContext(), FinNotifListener.class).flattenToString());
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(i);
        } catch (Exception e) {
            try {
                Intent i = new Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS);
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(i);
            } catch (Exception ignored) {}
        }
        JSObject ret = new JSObject();
        ret.put("granted", hasAccess());
        call.resolve(ret);
    }

    /** Drain transaction notifications queued while the app was closed. */
    @PluginMethod
    public void drainQueue(PluginCall call) {
        android.content.SharedPreferences prefs =
                getContext().getSharedPreferences("finsab_notif_queue", 0);
        String raw = prefs.getString("queue", "[]");
        prefs.edit().putString("queue", "[]").apply();
        JSObject ret = new JSObject();
        try { ret.put("messages", new JSArray(raw)); }
        catch (Exception e) { ret.put("messages", new JSArray()); }
        call.resolve(ret);
    }

    static void onNotification(android.content.Context ctx, String pkg,
                               String title, String body, long date) {
        String sender = appLabel(ctx, pkg);
        String full = ((title == null ? "" : title) + " " + (body == null ? "" : body))
                .replaceAll("\\s+", " ").trim();
        if (instance != null && instance.getBridge() != null) {
            JSObject data = new JSObject();
            data.put("sender", sender);
            data.put("body", full);
            data.put("date", date);
            instance.notifyListeners("notifReceived", data);
        }
        // Always queue too: JS dedupes by hash, covers app-killed case.
        FinNotifListener.queue(ctx, sender, full, date);
    }

    private static String appLabel(android.content.Context ctx, String pkg) {
        try {
            android.content.pm.PackageManager pm = ctx.getPackageManager();
            return pm.getApplicationLabel(pm.getApplicationInfo(pkg, 0)).toString();
        } catch (Exception e) { return pkg; }
    }
}
