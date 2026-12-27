package app.botmeld.mobile;

import static org.junit.Assert.*;
import android.content.Context;
import androidx.test.core.app.ActivityScenario;
import androidx.test.platform.app.InstrumentationRegistry;
import com.getcapacitor.JSObject;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.TimeUnit;
import org.json.JSONObject;
import org.junit.Test;

// Run in separate processes before and after Package Manager replaces the APK.
public class UpgradeTest {
    private void awaitPage(ActivityScenario<MainActivity> app, String query, String error) throws Exception {
        for (int i = 0; i < 60; i++) {
            ArrayBlockingQueue<String> result = new ArrayBlockingQueue<>(1);
            app.onActivity(a -> a.getBridge().getWebView().evaluateJavascript(query, result::offer));
            if ("true".equals(result.poll(2, TimeUnit.SECONDS))) return;
            Thread.sleep(500);
        }
        fail(error);
    }

    @Test public void verifyUpdateIdentity() throws Exception {
        var context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        var pm = context.getPackageManager();
        var current = pm.getPackageInfo(context.getPackageName(), android.content.pm.PackageManager.GET_SIGNATURES);
        var apk = pm.getPackageArchiveInfo(context.getApplicationInfo().sourceDir, android.content.pm.PackageManager.GET_SIGNATURES);
        var candidate = new AppUpdates.Candidate(apk.versionName,apk.versionCode,"",1,"");
        assertThrows(java.io.IOException.class,()->AppUpdates.validate(current,apk,candidate));
        current.versionCode--;
        AppUpdates.validate(current,apk,candidate);
        apk.signatures = null;
        assertThrows(java.io.IOException.class,()->AppUpdates.validate(current,apk,candidate));
    }

    @Test public void pairingPage() throws Exception {
        try (ActivityScenario<MainActivity> app = ActivityScenario.launch(MainActivity.class)) {
            String query = "!!(window.Capacitor?.getPlatform() === 'android' && " +
                    "window.Capacitor.isPluginAvailable('BotMeld') && " +
                    "document.querySelector('main.welcome button.primary.wide') && " +
                    "!document.querySelector('.connection-method'))";
            awaitPage(app, query, "Android WebView did not render the mobile pairing page with BotMeld available");
            awaitPage(app, "document.querySelector('main.welcome').clientWidth === innerWidth && " +
                    "!!document.querySelector('[data-pair-camera]')", "Pairing layout or camera entry missing");
            app.onActivity(a -> a.getBridge().getWebView().evaluateJavascript(
                    "document.querySelector('[data-pair-camera]').click()", null));
            awaitPage(app, "!!(document.querySelector('.pair-camera video')?.videoWidth > 0 && " +
                    "document.querySelector('.pair-camera video').readyState >= 2)", "No live camera frames");
            app.onActivity(a -> a.getBridge().getWebView().evaluateJavascript(
                    "window.track=document.querySelector('.pair-camera video').srcObject.getVideoTracks()[0];" +
                    "document.querySelector('.pair-camera button').click()", null));
            awaitPage(app, "window.track?.readyState === 'ended' && !document.querySelector('.pair-camera')",
                    "Camera still active after cancel");
            app.onActivity(a -> {
                var web = a.getBridge().getWebView();
                web.requestFocus();
                web.evaluateJavascript("window.restHeight=innerHeight;" +
                        "document.querySelector('main.welcome input[type=password]').focus()", ignored ->
                    a.getWindow().getInsetsController().show(android.view.WindowInsets.Type.ime()));
            });
            awaitPage(app, "innerHeight < window.restHeight - 90", "Keyboard did not resize WebView");
            app.onActivity(a -> a.getWindow().getInsetsController().hide(android.view.WindowInsets.Type.ime()));
            awaitPage(app, "Math.abs(innerHeight - window.restHeight) < 2", "Height did not recover after IME");
        }
    }

    @Test public void encryptedIdentityAndDraft() throws Exception {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        assertEquals("app.botmeld.mobile", context.getPackageName());
        NativeStorage storage = new NativeStorage(context.getNoBackupFilesDir(), context.getCacheDir());
        String phase = InstrumentationRegistry.getArguments().getString("phase");
        if ("seed".equals(phase)) {
            assertNull(storage.load());
            JSObject account = new JSObject().put("instanceId","local").put("deviceId","test-phone");
            storage.save(account);
            storage.access("drafts", account, new JSObject().put("deviceId","test-phone")
                    .put("contents","跨版本草稿"));
        } else {
            assertEquals("verify", phase);
        }
        JSONObject restored = storage.load();
        assertNotNull(restored);
        assertEquals("local", restored.getString("instanceId"));
        assertEquals("test-phone", restored.getString("deviceId"));
        assertEquals("跨版本草稿", storage.access("drafts", restored, new JSObject()));
    }
}
