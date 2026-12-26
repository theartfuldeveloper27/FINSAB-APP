package finsab.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Bundle;
import android.telephony.SmsMessage;

public class FinSmsReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        Bundle bundle = intent.getExtras();
        if (bundle == null) return;
        Object[] pdus = (Object[]) bundle.get("pdus");
        if (pdus == null) return;
        String format = bundle.getString("format");
        StringBuilder body = new StringBuilder();
        String sender = "";
        long date = System.currentTimeMillis();
        for (Object pdu : pdus) {
            SmsMessage msg = SmsMessage.createFromPdu((byte[]) pdu, format);
            if (msg == null) continue;
            sender = msg.getOriginatingAddress() == null ? "" : msg.getOriginatingAddress();
            if (msg.getMessageBody() != null) body.append(msg.getMessageBody());
            date = msg.getTimestampMillis();
        }
        FinSmsPlugin.onSmsReceived(context, sender, body.toString(), date);
    }
}
