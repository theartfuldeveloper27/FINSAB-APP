package finsab.app;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.gms.auth.api.phone.SmsRetriever;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Permission-free auto-add bridge.
 *
 * FinSab declares NO SMS or notification-access permission (Google's
 * enhanced fraud protection in India blocks sideloaded apps that ask for
 * those). Instead:
 *  1. SMS User Consent API — Google Play Services watches for a message
 *     and shows its own consent prompt; FinSab only receives the single
 *     message the user approves. Personal messages are never read.
 *  2. Share intent — the user can share a bank SMS / notification text
 *     to FinSab from any app; it is parsed and added.
 * Messages are queued in SharedPreferences so nothing is lost when the
 * app is closed; JS drains, parses, dedupes and adds entries.
 */
@CapacitorPlugin(name = "FinAuto")
public class FinAutoPlugin extends Plugin {

    static FinAutoPlugin instance;
    private static final String PREFS = "finsab_auto_queue";

    @Override
    public void load() {
        instance = this;
        // Cold start from a share intent.
        if (getActivity() != null) handleShare(getActivity().getIntent());
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        handleShare(intent);
    }

    private void handleShare(Intent intent) {
        try {
            if (intent == null) return;
            if (!Intent.ACTION_SEND.equals(intent.getAction())) return;
            if (!"text/plain".equals(intent.getType())) return;
            String text = intent.getStringExtra(Intent.EXTRA_TEXT);
            String subject = intent.getStringExtra(Intent.EXTRA_SUBJECT);
            if (text == null || text.trim().isEmpty()) return;
            String body = (subject != null && !subject.trim().isEmpty())
                    ? subject.trim() + " " + text.trim() : text.trim();
            onMessage(getContext(), "Shared message", body, System.currentTimeMillis(), "share");
            // Clear so a config change / relaunch does not re-add it.
            intent.removeExtra(Intent.EXTRA_TEXT);
            intent.setAction(Intent.ACTION_MAIN);
        } catch (Exception ignored) {}
    }

    static boolean isEnabled(Context ctx) {
        return ctx.getSharedPreferences(PREFS, 0).getBoolean("enabled", true);
    }

    /** Arm Google's SMS User Consent listener (5-minute window, re-armed
     *  after each message/timeout and whenever the app comes forward). */
    static void armConsent(Context ctx) {
        if (!isEnabled(ctx)) return;
        try {
            SmsRetriever.getClient(ctx).startSmsUserConsent(null);
        } catch (Exception ignored) {}
    }

    @PluginMethod
    public void startSmsConsent(PluginCall call) {
        armConsent(getContext());
        JSObject ret = new JSObject();
        ret.put("native", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void setEnabled(PluginCall call) {
        boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", true));
        getContext().getSharedPreferences(PREFS, 0).edit()
                .putBoolean("enabled", enabled).apply();
        if (enabled) armConsent(getContext());
        call.resolve();
    }

    /** Drain messages queued while the app was closed. */
    @PluginMethod
    public void drainQueue(PluginCall call) {
        SharedPreferences prefs = getContext().getSharedPreferences(PREFS, 0);
        String raw = prefs.getString("queue", "[]");
        prefs.edit().putString("queue", "[]").apply();
        JSObject ret = new JSObject();
        try { ret.put("messages", new JSArray(raw)); }
        catch (Exception e) { ret.put("messages", new JSArray()); }
        call.resolve(ret);
    }

    static void onMessage(Context ctx, String sender, String body, long date, String src) {
        queue(ctx, sender, body, date, src);
        if (instance != null && instance.getBridge() != null) {
            JSObject data = new JSObject();
            data.put("sender", sender);
            data.put("body", body);
            data.put("date", date);
            data.put("src", src);
            instance.notifyListeners("autoMessage", data);
        }
    }

    static void queue(Context ctx, String sender, String body, long date, String src) {
        try {
            JSONObject o = new JSONObject();
            o.put("sender", sender);
            o.put("body", body);
            o.put("date", date);
            o.put("src", src);
            SharedPreferences prefs = ctx.getSharedPreferences(PREFS, 0);
            JSONArray q = new JSONArray(prefs.getString("queue", "[]"));
            q.put(o);
            while (q.length() > 100) q.remove(0);
            prefs.edit().putString("queue", q.toString()).apply();
        } catch (Exception ignored) {}
    }
}
