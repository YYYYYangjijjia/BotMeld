package app.botmeld.mobile;

import static org.junit.Assert.*;
import android.content.Context;
import android.util.Base64;
import androidx.test.core.app.ActivityScenario;
import androidx.test.platform.app.InstrumentationRegistry;
import com.getcapacitor.JSObject;
import java.security.GeneralSecurityException;
import java.security.KeyFactory;
import java.security.SecureRandom;
import java.security.spec.MGF1ParameterSpec;
import java.security.spec.X509EncodedKeySpec;
import java.util.Arrays;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.TimeUnit;
import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.OAEPParameterSpec;
import javax.crypto.spec.PSource;
import javax.crypto.spec.SecretKeySpec;
import org.json.JSONObject;
import org.junit.Test;
import static java.nio.charset.StandardCharsets.UTF_8;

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
            awaitPage(app, "(window.restHeight=innerHeight,window.heights=[]," +
                "addEventListener('resize',()=>{heights.push(innerHeight);window.resized=performance.now()})," +
                "addEventListener('botmeldAndroidIme',e=>{window.imeEnd=e.detail.done ? performance.now() : 0}),true)",
                "Cannot sample keyboard frames");
            // A monotonic series can still lag by a second if Chromium has
            // to lay out every intermediate size after the keyboard settles.
            String singleResize = "new Set(heights).size===2 && !document.documentElement.style.getPropertyValue('--viewport-height')";
            // An unanimated resize has no IME callback. When the OS animates,
            // check the actual last resize against the end of that animation.
            String caughtUp = "imeEnd===null || (imeEnd>0 && resized-imeEnd<400)";
            for (int cycle=0; cycle<2; cycle++) {
                app.onActivity(a -> {
                    var web = a.getBridge().getWebView();
                    web.requestFocus();
                    web.evaluateJavascript("window.imeEnd=null;heights=[innerHeight];document.querySelector('main.welcome input[type=password]').focus()", ignored ->
                        a.getWindow().getInsetsController().show(android.view.WindowInsets.Type.ime()));
                });
                awaitPage(app, "innerHeight < window.restHeight - 90", "Keyboard did not resize WebView");
                Thread.sleep(500);
                awaitPage(app, "heights.every((h,i)=>!i || h<=heights[i-1]+2) && Math.abs(visualViewport.height-innerHeight)<2",
                    "Opening IME reversed direction or reduced viewport twice");
                awaitPage(app, singleResize, "Opening IME queued intermediate WebView layouts");
                awaitPage(app, caughtUp, "Opening WebView lagged behind the IME");
                app.onActivity(a -> a.getBridge().getWebView().evaluateJavascript("window.imeEnd=null;heights=[innerHeight]", ignored ->
                    a.getWindow().getInsetsController().hide(android.view.WindowInsets.Type.ime())));
                awaitPage(app, "Math.abs(innerHeight - window.restHeight) < 2", "Height did not recover after IME");
                Thread.sleep(300);
                awaitPage(app, "heights.every((h,i)=>!i || h>=heights[i-1]-2) && Math.abs(innerHeight-restHeight)<2",
                    "Closing IME reversed direction");
                awaitPage(app, singleResize, "Closing IME queued intermediate WebView layouts");
                awaitPage(app, caughtUp, "Closing WebView lagged behind the IME");
            }
        }
    }

    private static String b64(byte[] bytes) { return Base64.encodeToString(bytes,Base64.NO_WRAP); }

    private static String envelope(String publicKey, String device, String revision) throws Exception {
        var key = KeyFactory.getInstance("RSA").generatePublic(
            new X509EncodedKeySpec(Base64.decode(publicKey,Base64.NO_WRAP)));
        Cipher rsa = Cipher.getInstance("RSA/ECB/OAEPWithSHA-256AndMGF1Padding");
        rsa.init(Cipher.ENCRYPT_MODE,key,new OAEPParameterSpec("SHA-256","MGF1",
            MGF1ParameterSpec.SHA256,PSource.PSpecified.DEFAULT));
        byte[] aes = new byte[32], iv = new byte[12];
        SecureRandom random = new SecureRandom();
        random.nextBytes(aes);
        random.nextBytes(iv);
        Cipher gcm = Cipher.getInstance("AES/GCM/NoPadding");
        gcm.init(Cipher.ENCRYPT_MODE,new SecretKeySpec(aes,"AES"),new GCMParameterSpec(128,iv));
        gcm.updateAAD(("botmeld-speech-v1:"+device+":"+revision).getBytes(UTF_8));
        byte[] data = gcm.doFinal("synced-test-key".getBytes(UTF_8));
        return b64(rsa.doFinal(aes))+"."+b64(iv)+"."+b64(Arrays.copyOf(data,data.length-16))+"."+
            b64(Arrays.copyOfRange(data,data.length-16,data.length));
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
            String spki = storage.speechPublicKey(restored);
            String box = envelope(spki,"test-phone","v1");
            storage.saveSynced(restored,"v1",box);
            NativeStorage reopened = new NativeStorage(context.getNoBackupFilesDir(),context.getCacheDir());
            assertFalse(reopened.load().has("localSpeechKey"));
            assertFalse(reopened.load().has("syncedSpeech"));
            assertFalse(reopened.load().has("speechWrapping"));
            assertEquals(spki,reopened.speechPublicKey(restored));
            assertTrue(reopened.hasSynced(restored,"v1"));
            assertEquals("synced-test-key",reopened.syncedSpeechKey(restored,null));
            assertEquals("synced-test-key",reopened.syncedSpeechKey(restored,"v1"));
            reopened.clearSynced("another-pair");
            assertEquals("synced-test-key",storage.syncedSpeechKey(restored,"v1"));
            reopened.clearSynced(restored.optString("token"));
            assertNull(storage.syncedSpeechKey(restored,"v1"));
            assertEquals("voice-test-key",reopened.localSpeechKey(restored));
            assertEquals(spki,reopened.speechPublicKey(restored));
            reopened.saveSynced(restored,"v2",box);
            assertThrows(GeneralSecurityException.class, () -> reopened.syncedSpeechKey(restored,"v2"));
            reopened.saveSynced(restored,"v2",envelope(spki,"other-device","v2"));
            assertThrows(GeneralSecurityException.class, () -> reopened.syncedSpeechKey(restored,"v2"));
            reopened.saveSynced(restored,"v2",envelope(spki,"test-phone","v2"));
            assertFalse(reopened.speechKey(restored,new JSObject().put("op","clear")));
            assertEquals("",storage.localSpeechKey(restored));
            assertEquals("synced-test-key",storage.syncedSpeechKey(restored,"v2"));
            assertNull(storage.syncedSpeechKey(restored,"v3"));
            assertNull(storage.syncedSpeechKey(restored,"v2"));
            assertEquals("test-phone",storage.load().getString("deviceId"));
        }
    }
}
