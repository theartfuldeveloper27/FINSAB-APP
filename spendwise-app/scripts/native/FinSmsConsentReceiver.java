package finsab.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Bundle;

import com.google.android.gms.auth.api.phone.SmsRetriever;
import com.google.android.gms.common.api.CommonStatusCodes;
import com.google.android.gms.common.api.Status;

/**
 * Receives Google Play Services' SMS User Consent broadcast. This needs
 * no SMS permission: Play Services itself watches for the message and
 * only hands FinSab a consent intent. The user approves (or not) in
 * Google's own prompt; FinSab never sees messages the user rejects.
 */
public class FinSmsConsentReceiver extends BroadcastReceiver {

    @Override
    public void onReceive(Context context, Intent intent) {
        try {
            if (!SmsRetriever.SMS_RETRIEVED_ACTION.equals(intent.getAction())) return;
            Bundle extras = intent.getExtras();
            if (extras == null) return;
            Status status = (Status) extras.get(SmsRetriever.EXTRA_STATUS);
            if (status == null) return;
            if (status.getStatusCode() == CommonStatusCodes.SUCCESS) {
                Intent consent = extras.getParcelable(SmsRetriever.EXTRA_CONSENT_INTENT);
                if (consent == null) return;
                Intent act = new Intent(context, FinSmsConsentActivity.class);
                act.putExtra("consent", consent);
                act.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                context.startActivity(act);
            } else if (status.getStatusCode() == CommonStatusCodes.TIMEOUT) {
                // 5-minute window expired with no message: re-arm so the
                // next transaction SMS can still prompt (if still enabled).
                FinAutoPlugin.armConsent(context);
            }
        } catch (Exception ignored) {}
    }
}
