package app.botmeld.mobile;

import static org.junit.Assert.*;
import androidx.test.platform.app.InstrumentationRegistry;
import org.junit.Test;

// Only load the update classes after replacing the baseline app.
public class UpdateIdentityTest {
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
}
