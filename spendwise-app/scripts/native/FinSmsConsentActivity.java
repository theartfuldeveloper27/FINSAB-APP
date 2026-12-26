package finsab.app;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;

import com.google.android.gms.auth.api.phone.SmsRetriever;

/**
 * Transparent trampoline activity: launches Google's SMS consent prompt
 * and, only if the user approves, queues that one message for FinSab to
 * parse and auto-add. Then re-arms consent listening and closes.
 */
public class FinSmsConsentActivity extends Activity {

    private static final int REQ_CONSENT = 4101;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        Intent consent = getIntent() == null ? null
                : (Intent) getIntent().getParcelableExtra("consent");
        if (consent == null) { finish(); return; }
        try {
            startActivityForResult(consent, REQ_CONSENT);
        } catch (Exception e) {
            finish();
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        try {
            if (requestCode == REQ_CONSENT && resultCode == RESULT_OK && data != null) {
                String sms = data.getStringExtra(SmsRetriever.EXTRA_SMS_MESSAGE);
                if (sms != null && !sms.trim().isEmpty()) {
                    FinAutoPlugin.onMessage(this, "Bank SMS", sms.trim(),
                            System.currentTimeMillis(), "sms-consent");
                }
            }
        } catch (Exception ignored) {}
        // Keep listening for the next transaction message.
        FinAutoPlugin.armConsent(this);
        finish();
    }
}
