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
    @Test public void pairingPage() throws Exception {
        try (ActivityScenario<MainActivity> app = ActivityScenario.launch(MainActivity.class)) {
            String query = "!!(window.Capacitor?.getPlatform() === 'android' && " +
                    "window.Capacitor.isPluginAvailable('BotMeld') && " +
                    "document.querySelector('main.welcome button.primary.wide') && " +
                    "!document.querySelector('.connection-method'))";
            for (int i = 0; i < 60; i++) {
                ArrayBlockingQueue<String> result = new ArrayBlockingQueue<>(1);
                app.onActivity(a -> a.getBridge().getWebView().evaluateJavascript(query, result::offer));
                if ("true".equals(result.poll(2, TimeUnit.SECONDS))) return;
                Thread.sleep(500);
            }
            fail("Android WebView did not render the mobile pairing page with BotMeld available");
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
