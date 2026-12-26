package finsab.app;

import android.app.Notification;
import android.content.SharedPreferences;
import android.os.Bundle;
import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.HashSet;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * Listens ONLY for bank / UPI / fintech transaction notifications so FinSab
 * can auto-add entries. A notification is forwarded only when it comes from
 * a known money app AND reads like a completed transaction (amount +
 * debit/credit wording). Everything else — personal chats, OTPs, offers —
 * is dropped natively and never reaches JavaScript. Raw notification text
 * is never uploaded anywhere.
 */
public class FinNotifListener extends NotificationListenerService {

    private static final Set<String> MONEY_APPS = new HashSet<>();
    static {
        String[] pkgs = {
            // UPI / wallets
            "com.google.android.apps.nbu.paisa.user", // Google Pay
            "com.phonepe.app",                        // PhonePe
            "net.one97.paytm",                        // Paytm
            "in.org.npci.upiapp",                     // BHIM
            "com.mobikwik_new", "com.mobikwik.mobile",
            "com.freecharge.android",
            "com.dreamplug.androidapp",               // CRED
            "money.jupiter",                          // Jupiter
            "com.epifi.paisa",                        // Fi
            "indwin.c3.shareapp",                     // slice (legacy)
            "com.sliceit.app",
            "com.zerodha.kite3", "in.amazon.mShop.android.shopping",
            // Banks
            "com.sbi.lotusintouch", "com.sbi.SBIFreedomPlus", "com.sbi.yono",
            "com.snapwork.hdfc", "com.hdfcbank.payzapp",
            "com.csam.icici.bank.imobile", "com.icicibank.pockets",
            "com.axis.mobile", "com.axis.pingpay",
            "com.msf.kbank.mobile",                   // Kotak
            "com.pnb.one", "com.pnb.pnbmetlife",
            "com.bankofbaroda.mconnect", "com.bob.bobworld",
            "com.canarabank.mobility", "com.unionbank.ecommerce.mobile.android",
            "com.idfcfirstbank.optimus", "com.yesbank",
            "com.indusind.mobilebanking", "com.federalbank.mobilebanking",
            "com.rblbank.mobank", "com.aubank.mobilebanking",
            "com.hsbc.hsbcindia", "com.citibank.mobile.in",
            "com.sc.mobilebanking.in", "com.deutschebank.india",
            "com.bandhanbank.mobilebanking", "com.karnatakabank.mobile",
            "com.southindianbank.sibmirror", "com.kvb.mobilebanking",
            "com.tmb.mbanking", "com.dbs.in.digibank",
            "com.paytm.bank", "com.airtelbank.app", "com.jio.myjio",
            "com.niyo.global", "com.fampay.in", "com.razorpay.payments.app",
            "com.cashfree.pg", "com.phonepe.business",
        };
        for (String p : pkgs) MONEY_APPS.add(p);
    }

    private static final Pattern AMOUNT = Pattern.compile(
        "(?:rs\\.?|inr|₹)\\s*[0-9][0-9,]*\\.?[0-9]{0,2}", Pattern.CASE_INSENSITIVE);
    private static final Pattern TXN = Pattern.compile(
        "(debited|credited|debit|credit|spent|paid|payment|purchase|withdrawn|deposited|received|refund|sent|transferred|charged|successful)",
        Pattern.CASE_INSENSITIVE);
    private static final Pattern OTP = Pattern.compile(
        "\\b(otp|one[- ]time password|verification code|do not share|never share)\\b",
        Pattern.CASE_INSENSITIVE);
    private static final Pattern FAILED = Pattern.compile(
        "\\b(failed|declined|unsuccessful|rejected|insufficient|pending|processing)\\b",
        Pattern.CASE_INSENSITIVE);

    static boolean isTransactionLike(String pkg, String text) {
        if (text == null || text.trim().isEmpty()) return false;
        if (OTP.matcher(text).find() || FAILED.matcher(text).find()) return false;
        if (!AMOUNT.matcher(text).find() || !TXN.matcher(text).find()) return false;
        // Known money app, or unmistakable bank wording from any app.
        if (MONEY_APPS.contains(pkg)) return true;
        return Pattern.compile("(debited|credited)\\b.*(a/c|acct|account|card)|upi",
                Pattern.CASE_INSENSITIVE).matcher(text).find();
    }

    @Override
    public void onNotificationPosted(StatusBarNotification sbn) {
        try {
            if (sbn == null || sbn.getNotification() == null) return;
            String pkg = sbn.getPackageName() == null ? "" : sbn.getPackageName();
            if (pkg.equals(getPackageName())) return; // never read our own
            Bundle ex = sbn.getNotification().extras;
            if (ex == null) return;
            String title = str(ex.getCharSequence(Notification.EXTRA_TITLE));
            String text = str(ex.getCharSequence(Notification.EXTRA_TEXT));
            String big = str(ex.getCharSequence(Notification.EXTRA_BIG_TEXT));
            String sub = str(ex.getCharSequence(Notification.EXTRA_SUB_TEXT));
            String body = big.length() > text.length() ? big : text;
            String full = (title + " " + body + " " + sub).replaceAll("\\s+", " ").trim();
            if (!isTransactionLike(pkg, full)) return;
            FinNotifPlugin.onNotification(this, pkg, title, body, sbn.getPostTime());
        } catch (Exception ignored) {}
    }

    private static String str(CharSequence c) { return c == null ? "" : c.toString(); }

    /** Queue a transaction notification for JS to drain (covers app-closed). */
    static void queue(android.content.Context ctx, String sender, String body, long date) {
        try {
            JSONObject o = new JSONObject();
            o.put("sender", sender);
            o.put("body", body);
            o.put("date", date);
            SharedPreferences prefs = ctx.getSharedPreferences("finsab_notif_queue", 0);
            JSONArray q = new JSONArray(prefs.getString("queue", "[]"));
            q.put(o);
            while (q.length() > 100) q.remove(0);
            prefs.edit().putString("queue", q.toString()).apply();
        } catch (Exception ignored) {}
    }
}
