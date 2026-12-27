package app.botmeld.mobile;

import static org.junit.Assert.*;

import com.getcapacitor.JSObject;
import java.io.*;
import java.nio.file.*;
import java.security.KeyStore;
import java.security.cert.CertificateFactory;
import java.util.concurrent.*;
import org.json.JSONObject;
import org.junit.Test;

public class TransportTest {
    private static class MemoryStore implements Transport.PairStore {
        JSONObject pair;
        String revision, box;
        public void save(JSONObject value) { pair = value; }
        public JSONObject load() { return pair; }
        public String speechPublicKey(JSONObject owner) { throw new AssertionError("unexpected key enrollment"); }
        public boolean hasSynced(JSONObject owner, String rev) {
            return owner == pair && rev.equals(revision) && box != null;
        }
        public String syncedSpeechKey(JSONObject owner, String rev) {
            throw new AssertionError("sync must never decrypt");
        }
        public void saveSynced(JSONObject owner, String rev, String ciphertext) {
            assertSame(pair,owner);
            revision = rev;
            box = ciphertext;
        }
        public void clearSynced(String token) {
            if (token.equals(pair.optString("token"))) box = null;
        }
    }

    private final BlockingQueue<JSObject> frames = new LinkedBlockingQueue<>();

    private JSObject next(String state) throws Exception {
        JSObject frame = frames.poll(8, TimeUnit.SECONDS);
        assertNotNull("missing " + state, frame);
        assertEquals(state, frame.getString("state"));
        return frame;
    }

    private void closed() throws Exception {
        while (true) {
            JSObject frame = frames.poll(8, TimeUnit.SECONDS);
            assertNotNull("missing close", frame);
            if ("closed".equals(frame.getString("state"))) return;
        }
    }

    @Test public void rejectsUnsafeRoutes() {
        for (String origin : new String[]{"http://example.org", "https://user@example.org", "https://example.org/a/../b"})
            assertThrows(IOException.class, () -> Transport.validateOrigin(origin));
        for (String path : new String[]{"pair","events?after=0","identity","../pair","/messages","a#b",
                "speech-key","speech-key?x=1","%73peech-key","speech-key/.."})
            assertFalse(Transport.apiPath(path));
    }

    @Test public void directSpeechSeparatesCredentials() throws Exception {
        var request = Transport.providerRequest("voice-test-key");
        assertEquals("https://openspeech.bytedance.com/api/v3/speech-to-text/realtime",request.url().toString());
        assertEquals("voice-test-key",request.header("X-Api-Key"));
        assertNull(request.header("Authorization"));
        MemoryStore saved = new MemoryStore();
        Transport network = new Transport(frames::add,saved);
        JSONObject pair = new JSONObject().put("token","test-token");
        saved.save(pair);
        JSObject args = new JSObject().put("route","synced").put("key","turn");
        var pending = network.beginSync(pair,"first");
        assertSame(pending,network.beginSync(pair,"first"));
        network.forgetSynced();
        assertNotSame(pending,network.beginSync(pair,"first"));
        assertThrows(IOException.class, () -> network.direct(pair,args,"local-test-key"));
        network.disconnect();
    }

    @Test public void persistedKeyNeedsFreshGrantAndExpiresOnRevoke() throws Exception {
        MemoryStore saved = new MemoryStore();
        Transport network = new Transport(frames::add,saved);
        JSONObject pair = new JSONObject().put("token","test-token");
        saved.save(pair);
        saved.saveSynced(pair,"first","cached-box");
        JSONObject status = new JSONObject().put("manage",true).put("enabled",true)
            .put("syncAvailable",true).put("revision","first");
        network.observeSpeech(pair,status);
        network.completeSync(network.beginSync(pair,"first"));
        assertNull(network.beginSync(pair,"first"));
        network.disconnect();
        assertEquals("cached-box",saved.box);
        JSObject start = new JSObject().put("route","synced").put("key","turn");
        assertThrows(IOException.class, () -> network.direct(pair,start,null));
        var pending = network.beginSync(pair,"first");
        assertNotNull(pending);
        network.observeSpeech(pair,status.put("manage",false));
        assertNull(saved.box);
        assertThrows(IOException.class, () -> network.completeSync(pending));
        saved.saveSynced(pair,"second","another-box");
        network.observeSpeech(pair,status.put("manage",true).put("syncAvailable",false));
        assertNull(saved.box);
    }

    @Test(timeout=45000) public void pairRestoreWatchReplayAndRevoke() throws Exception {
        Path run = Path.of(System.getenv("BM_RUN"));
        Path cert = run.resolve("tmp/loopback.pem"), trust = run.resolve("tmp/loopback.jks");
        Process server = new ProcessBuilder("node",run.resolve("work/clients/test/android-server.ts").toString(),
            cert.toString()).redirectError(ProcessBuilder.Redirect.INHERIT).start();
        try (var output = new BufferedReader(new InputStreamReader(server.getInputStream()));
             var commands = new OutputStreamWriter(server.getOutputStream())) {
            String line;
            do { line = output.readLine(); assertNotNull("fixture startup failed", line); } while (!line.startsWith("{"));
            JSObject invitation = new JSObject(line);
            // Trust only this test's public certificate in the forked test JVM.
            KeyStore store = KeyStore.getInstance("JKS");
            store.load(null);
            try (var in = Files.newInputStream(cert); var out = Files.newOutputStream(trust)) {
                store.setCertificateEntry("loopback", CertificateFactory.getInstance("X.509").generateCertificate(in));
                store.store(out,new char[0]);
            }
            System.setProperty("javax.net.ssl.trustStore",trust.toString());
            System.setProperty("javax.net.ssl.trustStoreType","JKS");
            MemoryStore saved = new MemoryStore();
            Transport network = new Transport(frames::add,saved);
            try {
                JSObject first = network.connect(invitation,true);
                assertFalse(first.has("token"));
                JSObject restored = network.connect(new JSObject(),false);
                assertFalse(restored.has("token"));
                assertEquals(first.getString("deviceId"),restored.getString("deviceId"));
                assertFalse(restored.getBoolean("manage"));
                JSONObject pair = saved.load();
                JSONObject devices = (JSONObject) network.api(pair,new JSObject().put("path","devices"));
                int cursor = devices.getInt("cursor");
                JSObject watch = new JSObject().put("key","first").put("session","alice").put("after",""+cursor);
                network.open(pair,"events",watch);
                next("ready");
                JSObject message = new JSObject().put("path","messages").put("body",
                    new JSObject().put("sessionId","alice").put("id","android1").put("text","hello").toString());
                network.api(pair,message);
                network.api(pair,message);
                int seq = cursor;
                while (true) {
                    JSONObject row = new JSONObject(next("data").getString("text"));
                    assertEquals(++seq,row.getInt("seq"));
                    if (row.getJSONObject("event").getString("type").equals("message.completed")) break;
                }
                JSONObject replay = (JSONObject) network.replay(pair,watch);
                assertTrue(replay.getInt("latest") >= seq);
                assertEquals(cursor+1,replay.getJSONArray("entries").getJSONObject(0).getInt("seq"));
                JSONObject page = (JSONObject) network.api(pair,new JSObject().put("path","messages?sessionId=alice"));
                assertEquals(2,page.getJSONArray("messages").length());
                network.background(true);
                frames.clear();
                commands.write("drop\n");
                commands.flush();
                next("ready");
                network.background(false);
                assertTrue(((JSONObject) network.replay(pair,watch)).getInt("latest") >= seq);
                network.background(true);
                frames.clear();
                commands.write("drop\n");
                commands.flush();
                long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
                while (!network.retryPending() && System.nanoTime() < deadline) Thread.sleep(10);
                assertTrue(network.retryPending());
                network.background(false);
                assertFalse(network.retryPending());
                next("ready");
                assertTrue(((JSONObject) network.replay(pair,watch)).getInt("latest") >= seq);
                commands.write("permission\n");
                commands.flush();
                closed();
                assertEquals("stream_lost",assertThrows(IOException.class,() -> network.replay(pair,watch)).getMessage());
                assertTrue(network.connect(new JSObject(),false).getBoolean("manage"));
                network.open(pair,"events",new JSObject().put("key","second").put("after",""+seq));
                next("ready");
                assertThrows(IOException.class,() -> network.replay(pair,watch));
                commands.write("revoke\n");
                commands.flush();
                closed();
                assertEquals("unauthorized",assertThrows(IOException.class,
                    () -> network.connect(new JSObject(),false)).getMessage());
            } finally { network.disconnect(); }
        } finally {
            if (!server.waitFor(5,TimeUnit.SECONDS)) server.destroyForcibly();
        }
    }
}
