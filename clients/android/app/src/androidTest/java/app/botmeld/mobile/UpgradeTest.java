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

    private void shell(String command) throws Exception {
        var automation = InstrumentationRegistry.getInstrumentation().getUiAutomation();
        try (var output = new android.os.ParcelFileDescriptor.AutoCloseInputStream(
                automation.executeShellCommand(command))) {
            while (output.read() != -1) { /* wait for the emulator command */ }
        }
    }

    @Test public void screenOffAndResume() throws Exception {
        try (ActivityScenario<MainActivity> app = ActivityScenario.launch(MainActivity.class)) {
            awaitPage(app, "!!document.querySelector('main.welcome') && !document.hidden && document.hasFocus()",
                    "Pairing page did not reach the foreground before sleep");
            awaitPage(app, "(window.resumeEvents ??= [],window.resumeListener ??= window.botmeld.subscribe(" +
                    "e=>{if(e.kind==='lifecycle')window.resumeEvents.push(e.active)}),true)", "Listener missing");
            var context = InstrumentationRegistry.getInstrumentation().getTargetContext();
            var power = context.getSystemService(android.os.PowerManager.class);
            var lock = context.getSystemService(android.app.KeyguardManager.class);
            for (int cycle = 1; cycle <= 3; cycle++) {
                try {
                    shell("input keyevent KEYCODE_SLEEP");
                    for (int n=0; n<50 && power.isInteractive(); n++) Thread.sleep(100);
                    assertFalse("Screen did not sleep", power.isInteractive());
                    Thread.sleep(2500);
                } finally {
                    shell("input keyevent KEYCODE_WAKEUP");
                    for (int n=0; n<50 && !power.isInteractive(); n++) Thread.sleep(100);
                    assertTrue("Screen did not wake", power.isInteractive());
                    shell("wm dismiss-keyguard");
                    for (int n=0; n<50 && lock.isKeyguardLocked(); n++) Thread.sleep(100);
                    assertFalse("Emulator remained locked", lock.isKeyguardLocked());
                }
                awaitPage(app, "!!document.querySelector('main.welcome') && !document.hidden && document.hasFocus()",
                        "Pairing page did not return to the foreground in cycle " + cycle);
                awaitPage(app, "Array.isArray(window.resumeEvents)", "WebView document was replaced");
                awaitPage(app, "window.resumeEvents.includes(false)", "Missing background event in cycle " + cycle);
                awaitPage(app, "window.resumeEvents.at(-1) === true", "Missing resume event in cycle " + cycle);
                awaitPage(app, "JSON.stringify(window.resumeEvents) === '[false,true]'",
                        "Duplicate or out-of-order lifecycle events in cycle " + cycle);
                awaitPage(app, "(window.resumeEvents.length=0,true)", "Cannot reset event history");
            }
        }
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
        // Seed also runs against the previous APK, which has no local key API.
        if ("verify".equals(phase)) {
            JSObject input = new JSObject().put("op","save").put("apiKey","voice-test-key");
            assertTrue(storage.speechKey(restored,input));
            NativeStorage reopened = new NativeStorage(context.getNoBackupFilesDir(),context.getCacheDir());
            assertFalse(reopened.load().has("localSpeechKey"));
            assertEquals("voice-test-key",reopened.localSpeechKey(restored));
            assertFalse(reopened.speechKey(restored,new JSObject().put("op","clear")));
            assertEquals("",storage.localSpeechKey(restored));
            assertEquals("test-phone",storage.load().getString("deviceId"));
        }
    }
}
