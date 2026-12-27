package app.botmeld.mobile;

import static org.junit.Assert.*;

import com.getcapacitor.JSObject;
import java.io.File;
import java.io.IOException;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class NativeStorageTest {
    @Rule public TemporaryFolder files = new TemporaryFolder(new File(System.getenv("BM_RUN"),"tmp"));

    @Test public void draftsSurviveReopenAndCacheIsScoped() throws Exception {
        File root = files.newFolder("private"), cache = files.newFolder("cache");
        NativeStorage first = new NativeStorage(root,cache);
        JSObject pair = new JSObject().put("deviceId","phone").put("instanceId","one");
        JSObject other = new JSObject().put("deviceId","phone").put("instanceId","two");
        JSObject draft = new JSObject().put("deviceId","phone").put("contents","中文草稿");
        first.access("drafts",pair,draft);
        NativeStorage next = new NativeStorage(root,cache);
        assertEquals("中文草稿",next.access("drafts",pair,new JSObject()));
        assertEquals("",next.access("drafts",other,new JSObject()));
        assertThrows(IOException.class,()->next.access("drafts",pair,draft.put("deviceId","wrong")));
        String key = "a".repeat(64);
        for (String action : new String[]{"previewCache","historyCache"}) {
            JSObject cmd = new JSObject(pair.toString()).put("key",key).put("content","aGk=");
            first.access(action,pair,cmd.put("kind","write"));
            assertEquals("aGk=",next.access(action,pair,cmd.put("kind","read")));
            assertThrows(IOException.class,()->next.access(action,other,cmd));
            JSONObject list = (JSONObject)next.access(action,pair,cmd.put("kind","list"));
            assertEquals(2,list.getJSONArray("items").getJSONObject(0).getInt("size"));
            next.access(action,pair,cmd.put("kind","remove").put("keys",new JSONArray().put(key)));
            assertThrows(IOException.class,()->next.access(action,pair,cmd.put("kind","read")));
            assertThrows(IOException.class,()->next.access(action,pair,cmd.put("kind","write").put("key","../outside")));
        }
    }
}
