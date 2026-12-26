package finsab.app;

import android.Manifest;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.net.Uri;
import android.provider.Telephony;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.regex.Pattern;

/**
 * Reads ONLY bank/UPI transaction-like SMS so FinSab can auto-add entries.
 * Personal messages are filtered out natively and never reach JavaScript.
 * Raw SMS is never uploaded anywhere.
 */
@CapacitorPlugin(
    name = "FinSms",
    permissions = {
        @Permission(strings = { Manifest.permission.READ_SMS, Manifest.permission.RECEIVE_SMS }, alias = "sms")
    }
)
public class FinSmsPlugin extends Plugin {

    static FinSmsPlugin instance;

    private static final Pattern TXN = Pattern.compile(
        "(debited|credited|debit|credit|spent|paid|payment|purchase|withdrawn|deposited|received|refund|upi|imps|neft|txn)",
        Pattern.CASE_INSENSITIVE);
    private static final Pattern OTP = Pattern.compile(
        "\\b(otp|one[- ]time password|verification code|do not share|never share)\\b",
        Pattern.CASE_INSENSITIVE);

    static boolean isTransactionLike(String body) {
        return body != null && TXN.matcher(body).find() && !OTP.matcher(body).find();
    }

    @Override
    public void load() {
        instance = this;
    }

    @PluginMethod
    public void checkPermission(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("granted", getPermissionState("sms") == PermissionState.GRANTED);
        call.resolve(ret);
    }

    @PluginMethod
    public void requestPermission(PluginCall call) {
        if (getPermissionState("sms") == PermissionState.GRANTED) {
            JSObject ret = new JSObject();
            ret.put("granted", true);
            call.resolve(ret);
            return;
        }
        requestPermissionForAlias("sms", call, "smsPermCallback");
    }

    @PermissionCallback
    private void smsPermCallback(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("granted", getPermissionState("sms") == PermissionState.GRANTED);
        call.resolve(ret);
    }

    /** Scan inbox (last 90 days, max 500) for transaction-like SMS only. */
    @PluginMethod
    public void scanInbox(PluginCall call) {
        if (getPermissionState("sms") != PermissionState.GRANTED) {
            call.reject("SMS permission not granted", "PERMISSION_DENIED");
            return;
        }
        JSArray out = new JSArray();
        long since = System.currentTimeMillis() - 90L * 24 * 60 * 60 * 1000;
        Uri uri = Telephony.Sms.Inbox.CONTENT_URI;
        String[] cols = { Telephony.Sms._ID, Telephony.Sms.ADDRESS, Telephony.Sms.BODY, Telephony.Sms.DATE };
        try (Cursor c = getContext().getContentResolver().query(
                uri, cols, Telephony.Sms.DATE + " > ?", new String[]{ String.valueOf(since) },
                Telephony.Sms.DATE + " DESC")) {
            int count = 0;
            while (c != null && c.moveToNext() && count < 500) {
                String body = c.getString(2);
                if (!isTransactionLike(body)) continue;
                JSObject o = new JSObject();
                o.put("id", c.getLong(0));
                o.put("sender", c.getString(1) == null ? "" : c.getString(1));
                o.put("body", body);
                o.put("date", c.getLong(3));
                out.put(o);
                count++;
            }
        } catch (Exception e) {
            call.reject("Could not read SMS inbox", e);
            return;
        }
        JSObject ret = new JSObject();
        ret.put("messages", out);
        call.resolve(ret);
    }

    /** Drain transaction SMS queued by the receiver while app was closed. */
    @PluginMethod
    public void drainQueue(PluginCall call) {
        SharedPreferences prefs = getContext().getSharedPreferences("finsab_sms_queue", 0);
        String raw = prefs.getString("queue", "[]");
        prefs.edit().putString("queue", "[]").apply();
        JSObject ret = new JSObject();
        try { ret.put("messages", new JSArray(raw)); }
        catch (Exception e) { ret.put("messages", new JSArray()); }
        call.resolve(ret);
    }

    static void onSmsReceived(android.content.Context ctx, String sender, String body, long date) {
        if (!isTransactionLike(body)) return;
        try {
            JSONObject o = new JSONObject();
            o.put("sender", sender == null ? "" : sender);
            o.put("body", body);
            o.put("date", date);
            if (instance != null && instance.getBridge() != null) {
                JSObject data = new JSObject();
                data.put("sender", o.getString("sender"));
                data.put("body", body);
                data.put("date", date);
                instance.notifyListeners("smsReceived", data);
            }
            // Always queue too: JS dedupes by hash, and this covers app-killed case.
            SharedPreferences prefs = ctx.getSharedPreferences("finsab_sms_queue", 0);
            JSONArray q = new JSONArray(prefs.getString("queue", "[]"));
            q.put(o);
            while (q.length() > 100) q.remove(0);
            prefs.edit().putString("queue", q.toString()).apply();
        } catch (Exception ignored) {}
    }
}
