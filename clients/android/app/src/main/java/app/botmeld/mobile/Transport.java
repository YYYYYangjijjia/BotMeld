package app.botmeld.mobile;

import android.util.Base64;
import com.getcapacitor.JSObject;
import java.io.IOException;
import java.net.*;
import java.util.HashMap;
import java.util.Map;
import java.util.Timer;
import java.util.TimerTask;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;
import javax.net.ssl.*;
import okhttp3.*;
import okio.ByteString;
import org.json.JSONArray;
import org.json.JSONObject;
import org.json.JSONTokener;

final class Transport {
    private static final int MAX = 32 * 1024 * 1024;
    private final OkHttpClient client = new OkHttpClient.Builder()
        .followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false)
        .connectTimeout(15, TimeUnit.SECONDS).readTimeout(60, TimeUnit.SECONDS)
        .writeTimeout(60, TimeUnit.SECONDS).pingInterval(10, TimeUnit.SECONDS).build();
    private final Map<String, Stream> streams = new HashMap<>();
    private final Consumer<JSObject> emit;
    Transport(Consumer<JSObject> emit) { this.emit = emit; }

    static String error(Throwable t) {
        if (t instanceof UnknownHostException) return "dns_failed";
        if (t instanceof SocketTimeoutException) return "timeout";
        if (t instanceof SSLPeerUnverifiedException || t instanceof SSLHandshakeException) return "certificate_invalid";
        if (t instanceof SSLException) return "handshake_failed";
        String code = t.getMessage();
        return t instanceof IOException && code != null && code.matches("[a-z_]{1,64}") ? code : "connection_lost";
    }

    static boolean validId(String id) {
        return id != null && id.matches("[a-zA-Z0-9_-]{1,100}");
    }

    static void validateOrigin(String origin) throws IOException {
        try {
            URI value = URI.create(origin);
            if (origin.startsWith("https://") && value.getHost() != null && value.getUserInfo() == null &&
                value.getRawQuery() == null && value.getRawFragment() == null &&
                value.getRawPath().matches("[/a-zA-Z0-9._-]*") && value.normalize().equals(value) &&
                !origin.endsWith("/") && value.getPort() != 0 && value.getPort() <= 65535) return;
        } catch (IllegalArgumentException ignored) { }
        throw new IOException("bad_address");
    }

    static boolean apiPath(String path) {
        String base = path.split("\\?",2)[0];
        return base.matches("[a-z-]+(/[a-z-]+)?") && !base.matches("identity|pair|events|speech-key") &&
            !path.contains("#") && !path.contains("\\") && !path.matches("(?s).*\\p{Cntrl}.*");
    }

    private Object fetch(String origin, String path, String token, String body) throws Exception {
        Request.Builder request = new Request.Builder().url(origin + "/v1/" + path);
        if (token != null) request.header("Authorization", "Bearer " + token);
        if ("speech-key".equals(path)) request.header("X-BotMeld-Speech-Key","sync");
        if (body != null) request.post(RequestBody.create(body, MediaType.get("application/json")));
        try (Response response = client.newCall(request.build()).execute()) {
            if (response.code() == 401) {
                forgetSynced();
                throw new IOException("unauthorized");
            }
            ResponseBody data = response.body();
            if (data == null || data.contentType() == null || !"application".equals(data.contentType().type())
                    || !"json".equals(data.contentType().subtype())) {
                throw new IOException(switch (response.code()) {
                    case 429, 502, 503, 504 -> "gateway_busy";
                    default -> "not_botmeld";
                });
            }
            if (data.contentLength() > MAX || data.source().request(MAX + 1L))
                throw new IOException("not_botmeld");
            Object result = new JSONTokener(data.string()).nextValue();
            if (!response.isSuccessful()) {
                String code = result instanceof JSONObject obj ? obj.optString("error") : "";
                if ("speech-key".equals(path) &&
                        !code.matches("device_admin_required|speech_disabled|speech_not_configured|not_found"))
                    throw new IOException("speech_open_failed");
                throw new IOException(validId(code) ? code : "connection_lost");
            }
            return result;
        }
    }

    Object api(JSONObject pair, JSObject args) throws Exception {
        String path = args.optString("path");
        if (!apiPath(path)) throw new IOException("invalid_route");
        Object reply = fetch(pair.getString("origin"), path, pair.getString("token"), args.getString("body", null));
        if (path.equals("speech") && reply instanceof JSONObject status &&
                (!status.optBoolean("manage") || !status.optBoolean("enabled"))) forgetSynced();
        return reply;
    }

    // Only this dedicated request can read the Server credential. A delayed
    // response cannot reinstate a key after disconnect, rotation or revocation.
    static final class Sync {
        final JSONObject pair;
        final String revision;
        private String apiKey;
        Sync(JSONObject pair, String revision) { this.pair = pair; this.revision = revision; }
    }
    private Sync sync;

    synchronized void forgetSynced() {
        sync = null;
        Stream speech = streams.get("speech");
        if (speech != null && speech.synced) {
            speech.frame("closed",null,"speech_cancelled");
            speech.socket.cancel();
        }
    }

    synchronized Sync beginSync(JSONObject pair, String revision) throws IOException {
        if (!validId(revision)) throw new IOException("speech_invalid_settings");
        if (sync == null || sync.pair != pair || !sync.revision.equals(revision)) {
            forgetSynced();
            sync = new Sync(pair,revision);
        }
        return sync.apiKey == null ? sync : null;
    }

    void completeSync(Sync pending) throws Exception {
        Object result = fetch(pending.pair.getString("origin"),"speech-key",pending.pair.getString("token"),null);
        synchronized (this) {
            if (sync != pending) throw new IOException("speech_cancelled");
            if (!(result instanceof JSONObject reply) || !pending.revision.equals(reply.optString("revision")) ||
                    !(reply.opt("apiKey") instanceof String key) || !key.matches("[!-~]{8,512}"))
                throw new IOException("speech_invalid_settings");
            sync.apiKey = key;
        }
    }

    // Never hold the socket lock during HTTP. A replaced watch invalidates
    // even a successful replay, including after a switch back to the same chat.
    Object replay(JSONObject pair, JSObject args) throws Exception {
        String after = args.optString("after");
        if (!after.matches("[0-9]{1,16}")) throw new IOException("invalid_cursor");
        Stream stream;
        synchronized (this) {
            stream = streams.get("events");
            if (stream == null || !stream.key.equals(args.optString("key"))) throw new IOException("stream_lost");
        }
        Object result = fetch(pair.getString("origin"), "events?after=" + after + "&limit=64",
            pair.getString("token"), null);
        synchronized (this) {
            if (streams.get("events") != stream) throw new IOException("stream_lost");
        }
        return result;
    }

    interface PairStore {
        JSONObject load() throws Exception;
        void save(JSONObject account) throws Exception;
    }

    JSObject connect(PairStore storage, JSObject args, boolean create) throws Exception {
        JSONObject pair = storage.load();
        if (create && pair != null) throw new IOException("already_paired");
        if (!create && pair == null) return null;
        JSONObject source = create ? args : pair;
        String origin = source.optString("origin"), instance = source.optString("instanceId");
        validateOrigin(origin);
        if (!validId(instance)) throw new IOException("bad_invitation");
        JSONObject identity = (JSONObject) fetch(origin, "identity", null, null);
        if (!instance.equals(identity.optString("instanceId"))) throw new IOException("different_server");
        if (identity.optInt("protocol") != 1) throw new IOException("unsupported_version");
        JSONObject device;
        if (create) {
            JSObject payload = new JSObject().put("instanceId",instance).put("protocol",1)
                .put("platform","android").put("name",args.optString("name"))
                .put("code",args.optString("code")).put("inviteId",args.optString("inviteId"));
            JSONObject reply = (JSONObject) fetch(origin, "pair", null, payload.toString());
            device = reply.getJSONObject("device");
            if (!instance.equals(reply.optString("instanceId")) || reply.optInt("protocol") != 1 ||
                    !validId(device.optString("id")) || !validId(reply.optString("token")))
                throw new IOException("invalid_pairing");
            pair = new JSObject().put("origin",origin).put("instanceId",instance)
                .put("deviceId",device.getString("id")).put("token",reply.getString("token"));
            storage.save(pair);
        } else {
            JSONObject result = (JSONObject) fetch(origin, "devices", pair.getString("token"), null);
            device = result.getJSONObject("self");
            String id = pair.getString("deviceId");
            if (!instance.equals(result.optString("instanceId")) || !id.equals(device.optString("id")))
                throw new IOException("different_server");
            JSONArray devices = result.optJSONArray("devices");
            if (devices != null) for (int i=0; i<devices.length(); i++) {
                if (id.equals(devices.getJSONObject(i).optString("id"))) device = devices.getJSONObject(i);
            }
        }
        return new JSObject().put("origin",origin).put("instanceId",instance)
            .put("deviceId",device.getString("id")).put("name",device.optString("name","Android"))
            .put("manage",device.optBoolean("manage")).put("persistent",true);
    }

    private boolean background;
    synchronized void background(boolean hidden) {
        background = hidden;
        Stream stream = streams.get("events");
        // Keep the same subscription key for the foreground cursor replay.
        // Resume a pending retry immediately, without replacing a healthy socket.
        if (!hidden && retryPending()) stream.reconnect();
    }

    synchronized boolean retryPending() {
        Stream stream = streams.get("events");
        return stream != null && stream.retry != null;
    }

    synchronized void stop(String name, String key) {
        Stream old = streams.get(name);
        if (old != null && (key.isEmpty() || old.key.equals(key))) {
            streams.remove(name);
            if (old.retry != null) old.retry.cancel();
            old.socket.cancel();
        }
    }

    synchronized void disconnect() {
        forgetSynced();
        stop("events","");
        stop("speech","");
        client.dispatcher().cancelAll();
    }

    synchronized void open(JSONObject pair, String name, JSObject args) throws Exception {
        String path = name, key = args.optString("key");
        if (!validId(key)) throw new IOException("invalid_cursor");
        if (name.equals("events")) {
            String after = args.optString("after"), session = args.optString("session");
            if (!after.matches("[0-9]{1,18}") || (!session.isEmpty() && !validId(session)))
                throw new IOException("invalid_cursor");
            path += "?after=" + after + (session.isEmpty() ? "" : "&watch=" + session);
        }
        Request request = new Request.Builder().url(pair.getString("origin") + "/v1/" + path)
            .header("Authorization", "Bearer " + pair.getString("token")).build();
        start(name,key,request,false,name.equals("events") ? Long.parseLong(args.optString("after")) : 0);
    }

    synchronized void direct(JSONObject pair, JSObject args, String local) throws IOException {
        String key = args.optString("key");
        if (!validId(key)) throw new IOException("invalid_cursor");
        boolean synced = "synced".equals(args.optString("route"));
        String secret = synced ? (sync != null && sync.pair == pair ? sync.apiKey : null) : local;
        if (secret == null || secret.isEmpty()) throw new IOException("speech_not_configured");
        start("speech",key,providerRequest(secret),synced,0);
    }

    static Request providerRequest(String secret) {
        return new Request.Builder()
            .url("wss://openspeech.bytedance.com/api/v3/speech-to-text/realtime")
            .header("X-Api-Key",secret).build();
    }

    private void start(String name, String key, Request request, boolean synced, long after) {
        stop(name,"");
        Stream stream = new Stream(name,key);
        stream.after = after;
        stream.synced = synced;
        stream.socket = client.newWebSocket(request,stream);
        streams.put(name,stream);
    }

    synchronized void audio(JSObject args) throws IOException {
        Stream stream = streams.get("speech");
        if (stream == null || !stream.key.equals(args.optString("key"))) throw new IOException("speech_cancelled");
        boolean sent;
        if (args.has("bytes")) {
            if (stream.socket.request().header("X-Api-Key") != null) throw new IOException("speech_protocol");
            byte[] data = Base64.decode(args.optString("bytes"),Base64.DEFAULT);
            if (data.length < 1 || data.length > 3200) throw new IOException("speech_protocol");
            sent = stream.socket.send(ByteString.of(data));
        } else {
            String line = args.optString("line");
            if (line.isEmpty() || line.length() > 131072) throw new IOException("speech_protocol");
            sent = stream.socket.send(line);
        }
        if (!sent) throw new IOException("speech_cancelled");
    }

    private final class Stream extends WebSocketListener {
        private final String name, key;
        private WebSocket socket;
        private Timer retry;
        private boolean synced;
        private long after;
        private int delay = 2;
        Stream(String name, String key) { this.name = name; this.key = key; }
        void frame(String state, String text, String failure) {
            synchronized (Transport.this) {
                if (streams.get(name) != this) return;
                if (state.equals("closed")) {
                    streams.remove(name);
                    if (name.equals("events")) forgetSynced();
                }
                JSObject data = new JSObject().put("kind","socket").put("name",name).put("key",key).put("state",state);
                if (text != null) data.put("text",text);
                if (failure != null) data.put("error",failure);
                emit.accept(data);
            }
        }
        // Called under the transport lock by either the timer or foreground resume.
        void reconnect() {
            retry.cancel();
            retry = null;
            Request request = socket.request().newBuilder().url(socket.request().url().newBuilder()
                .setQueryParameter("after",Long.toString(after)).build()).build();
            socket = client.newWebSocket(request,this);
        }
        @Override public void onOpen(WebSocket ws, Response response) { frame("ready",null,null); }
        @Override public void onMessage(WebSocket ws, String text) {
            String secret = ws.request().header("X-Api-Key");
            if (secret != null && (text.length() > 262144 || text.contains(secret))) {
                frame("closed",null,"speech_provider");
                ws.cancel();
                return;
            }
            if (text.length() > 8388608) { ws.cancel(); return; }
            synchronized (Transport.this) {
                if (name.equals("events")) {
                    // The native cursor limits traffic on background reconnect.
                    // It never advances the UI's authoritative replay cursor.
                    try { after = new JSONObject(text).optLong("seq", after); }
                    catch (org.json.JSONException malformed) { ws.cancel(); return; }
                    delay = 2;
                    if (background) return;
                }
            }
            frame("data",text,null);
        }
        @Override public void onMessage(WebSocket ws, ByteString bytes) { ws.cancel(); }
        @Override public void onClosing(WebSocket ws, int code, String reason) {
            ws.close(1000,null);
            frame("closed",null,null);
        }
        @Override public void onFailure(WebSocket ws, Throwable t, Response response) {
            String reason = error(t);
            synchronized (Transport.this) {
                if (streams.get(name) != this || ws != socket) return;
                if (name.equals("events")) forgetSynced();
                if (ws.request().header("X-Api-Key") != null)
                    reason = response != null && (response.code() == 401 || response.code() == 403)
                        ? "speech_auth" : "speech_open_failed";
                // A dropped network can leave idle HTTP sockets in the same pool.
                // Discard them before replay without retrying non-idempotent POSTs.
                if (name.equals("events") && response == null) client.connectionPool().evictAll();
                if (background && name.equals("events") && response == null && t instanceof IOException &&
                        !(t instanceof SSLException) && !(t instanceof ProtocolException)) {
                    Timer pending = retry = new Timer("BotMeld events reconnect",true);
                    retry.schedule(new TimerTask() {
                        @Override public void run() {
                            synchronized (Transport.this) {
                                if (!background || streams.get(name) != Stream.this || retry != pending) return;
                                reconnect();
                            }
                        }
                    },delay * 1000L);
                    delay = Math.min(delay * 2,60);
                    return;
                }
            }
            frame("closed",null,reason);
        }
    }
}
