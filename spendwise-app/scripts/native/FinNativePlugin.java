package finsab.app;

import android.appwidget.AppWidgetManager;
import android.content.ComponentName;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.view.WindowManager;
import android.util.Base64;

import androidx.biometric.BiometricManager;
import androidx.biometric.BiometricPrompt;
import androidx.core.content.ContextCompat;
import androidx.fragment.app.FragmentActivity;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.firebase.auth.FirebaseAuth;
import com.google.mlkit.vision.common.InputImage;
import com.google.mlkit.vision.text.TextRecognition;
import com.google.mlkit.vision.text.latin.TextRecognizerOptions;

import java.util.concurrent.Executor;

/** Biometric unlock, on-device receipt OCR (ML Kit), home-screen widget data. */
@CapacitorPlugin(name = "FinNative")
public class FinNativePlugin extends Plugin {

    @PluginMethod
    public void biometricAvailable(PluginCall call) {
        int r = BiometricManager.from(getContext())
            .canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_WEAK);
        JSObject ret = new JSObject();
        ret.put("available", r == BiometricManager.BIOMETRIC_SUCCESS);
        call.resolve(ret);
    }

    @PluginMethod
    public void biometricAuth(PluginCall call) {
        if (!(getActivity() instanceof FragmentActivity)) {
            call.reject("Biometric unavailable", "UNAVAILABLE");
            return;
        }
        FragmentActivity activity = (FragmentActivity) getActivity();
        Executor executor = ContextCompat.getMainExecutor(getContext());
        BiometricPrompt prompt = new BiometricPrompt(activity, executor,
            new BiometricPrompt.AuthenticationCallback() {
                @Override
                public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult result) {
                    JSObject ret = new JSObject();
                    ret.put("verified", true);
                    call.resolve(ret);
                }
                @Override
                public void onAuthenticationError(int code, CharSequence msg) {
                    call.reject(msg == null ? "Authentication failed" : msg.toString(),
                        code == BiometricPrompt.ERROR_NEGATIVE_BUTTON ? "USE_PIN" : "AUTH_ERROR");
                }
                @Override
                public void onAuthenticationFailed() { /* keep prompt open */ }
            });
        BiometricPrompt.PromptInfo info = new BiometricPrompt.PromptInfo.Builder()
            .setTitle("Unlock FinSab")
            .setSubtitle("Use your fingerprint or face")
            .setNegativeButtonText("Use PIN")
            .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_WEAK)
            .build();
        activity.runOnUiThread(() -> prompt.authenticate(info));
    }

    /** On-device OCR of a receipt photo (base64 JPEG/PNG, no data: prefix). */
    @PluginMethod
    public void ocrReceipt(PluginCall call) {
        String b64 = call.getString("base64", "");
        if (b64 == null || b64.isEmpty()) { call.reject("No image", "NO_IMAGE"); return; }
        try {
            byte[] bytes = Base64.decode(b64, Base64.DEFAULT);
            Bitmap bmp = BitmapFactory.decodeByteArray(bytes, 0, bytes.length);
            if (bmp == null) { call.reject("Could not read image", "BAD_IMAGE"); return; }
            InputImage image = InputImage.fromBitmap(bmp, 0);
            TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS)
                .process(image)
                .addOnSuccessListener(text -> {
                    JSObject ret = new JSObject();
                    ret.put("text", text.getText());
                    call.resolve(ret);
                })
                .addOnFailureListener(e -> call.reject("Could not read this receipt", e));
        } catch (Exception e) {
            call.reject("Could not read this receipt", e);
        }
    }

    /** FLAG_SECURE: block screenshots / screen recording when on. */
    @PluginMethod
    public void setSecure(PluginCall call) {
        final boolean on = Boolean.TRUE.equals(call.getBoolean("on", false));
        if (getActivity() != null) {
            getActivity().runOnUiThread(() -> {
                if (on) getActivity().getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
                else getActivity().getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
            });
        }
        call.resolve();
    }

    /** Force Firebase phone auth through the reCAPTCHA fallback flow.
        Used once as a retry when Play Integrity cannot verify a sideloaded
        build; turned off again immediately after the attempt. */
    @PluginMethod
    public void forceRecaptchaFlow(PluginCall call) {
        final boolean on = Boolean.TRUE.equals(call.getBoolean("on", false));
        try {
            FirebaseAuth.getInstance().getFirebaseAuthSettings()
                .forceRecaptchaFlowForTesting(on);
        } catch (Exception ignored) {}
        call.resolve();
    }

    /** Store widget figures and refresh all FinSab home-screen widgets. */
    @PluginMethod
    public void setWidgetData(PluginCall call) {
        SharedPreferences prefs = getContext().getSharedPreferences("finsab_widget", 0);
        prefs.edit()
            .putString("today", call.getString("today", ""))
            .putString("month", call.getString("month", ""))
            .putString("label", call.getString("label", "FinSab"))
            .apply();
        AppWidgetManager mgr = AppWidgetManager.getInstance(getContext());
        int[] ids = mgr.getAppWidgetIds(new ComponentName(getContext(), FinWidgetProvider.class));
        for (int id : ids) FinWidgetProvider.updateWidget(getContext(), mgr, id);
        call.resolve();
    }
}
