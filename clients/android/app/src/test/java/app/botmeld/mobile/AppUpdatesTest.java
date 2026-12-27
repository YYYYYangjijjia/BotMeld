package app.botmeld.mobile;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;
import java.io.IOException;
import static org.junit.Assert.*;

public class AppUpdatesTest {
    JSONObject release(String version) throws Exception {
        String tag = "android-v"+version;
        String name = "BotMeld-"+version+"-android.apk";
        return new JSONObject().put("tag_name",tag).put("draft",false).put("prerelease",false)
            .put("assets",new JSONArray().put(new JSONObject().put("name",name).put("size",1024)
                .put("digest","sha256:"+"a".repeat(64)).put("state","uploaded")
                .put("browser_download_url","https://github.com/"+AppUpdates.REPO+"/releases/download/"+tag+"/"+name)));
    }
    @Test public void onlyNewerStableAndroidPackages() throws Exception {
        var releases = new JSONArray().put(release("0.6.37")).put(release("0.6.39").put("prerelease",true))
            .put(release("0.6.40").put("draft",true)).put(release("0.6.99").put("tag_name","ios-v0.6.99"));
        assertNull(AppUpdates.select(releases,603799));
        releases.put(release("0.7.0")).put(release("0.6.38"));
        assertEquals(700099,AppUpdates.select(releases,603799).code());
    }
    @Test public void rejectUnverifiedOrRedirectedAssets() throws Exception {
        for (String field : new String[]{"size","digest","browser_download_url","state"}) {
            var entry = release("0.6.38");
            entry.getJSONArray("assets").getJSONObject(0).put(field,field.equals("size") ? -1 : "other");
            assertThrows(IOException.class,()->AppUpdates.select(new JSONArray().put(entry),603799));
        }
    }
}
