package app.botmeld.mobile;

import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import androidx.core.util.AtomicFile;
import okio.ByteString;
import com.getcapacitor.JSObject;
import java.io.*;
import java.security.KeyPairGenerator;
import java.security.KeyStore;
import javax.crypto.*;
import javax.crypto.spec.GCMParameterSpec;
import org.json.JSONArray;
import org.json.JSONObject;
import static java.nio.charset.StandardCharsets.UTF_8;

// Called on the plugin's serial storage queue. The device credential is never
// returned to the WebView. Android may evict previews/history, but not drafts.
final class NativeStorage implements Transport.PairStore {
    private static final String ALIAS = "BotMeld.device.v1";
    private final File root, cache;
    NativeStorage(File root, File cache) {
        this.root = root;
        this.cache = cache;
    }

    private SecretKey secret(boolean create) throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        SecretKey existing = (SecretKey) store.getKey(ALIAS, null);
        if (existing != null) return existing;
        if (!create) throw new IOException("keyring_unavailable");
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
        return generator.generateKey();
    }

    private interface Writer { void write(OutputStream output) throws IOException; }

    private static void write(File file, Writer writer) throws IOException {
        AtomicFile target = new AtomicFile(file);
        FileOutputStream stream = target.startWrite();
        try {
            writer.write(stream);
            target.finishWrite(stream);
        } catch (IOException e) {
            target.failWrite(stream);
            throw e;
        }
    }

    @Override public synchronized void save(JSONObject account) throws Exception {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, secret(true));
        if (cipher.getIV().length != 12) throw new IOException("keyring_unavailable");
        ByteArrayOutputStream record = new ByteArrayOutputStream();
        record.write(cipher.getIV());
        record.write(cipher.doFinal(account.toString().getBytes(UTF_8)));
        write(new File(root, "device"), record::writeTo);
    }

    private JSONObject readDevice() throws Exception {
        byte[] record;
        try {
            record = new AtomicFile(new File(root, "device")).readFully();
        } catch (FileNotFoundException absent) { return null; }
        if (record.length < 28) throw new IOException("keyring_unavailable");
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, secret(false), new GCMParameterSpec(128, record, 0, 12));
        return new JSONObject(new String(cipher.doFinal(record, 12, record.length - 12), UTF_8));
    }

    @Override public synchronized JSONObject load() throws Exception {
        JSONObject pair = readDevice();
        if (pair != null) {
            pair.remove("localSpeechKey");
            pair.remove("syncedSpeech");
            pair.remove("speechWrapping");
        }
        return pair;
    }

    // Keep the local key, the Server envelope and the wrapping identity
    // inside the encrypted, non-backed-up pairing, outside bridge replies.
    private JSONObject speechDevice(JSONObject pair) throws Exception {
        JSONObject stored = readDevice();
        if (stored == null || !pair.getString("deviceId").equals(stored.optString("deviceId")) ||
                !pair.getString("instanceId").equals(stored.optString("instanceId")) ||
                !pair.optString("token").equals(stored.optString("token")))
            throw new IOException("not_paired");
        return stored;
    }

    // Older AndroidKeyStore RSA providers fix MGF1 to SHA-1. Use ordinary
    // JCA RSA for SHA-256 interoperability and wrap PKCS#8 with our existing
    // Keystore-protected AES record. Persist before Server binds the SPKI.
    @Override public synchronized String speechPublicKey(JSONObject pair) throws Exception {
        JSONObject stored = speechDevice(pair);
        if (!stored.has("speechWrapping") && !stored.has("syncedSpeech")) {
            KeyPairGenerator generator = KeyPairGenerator.getInstance("RSA");
            generator.initialize(2048);
            var keys = generator.generateKeyPair();
            stored.put("speechWrapping",new JSONObject()
                .put("public",ByteString.of(keys.getPublic().getEncoded()).base64())
                .put("private",ByteString.of(keys.getPrivate().getEncoded()).base64()));
            save(stored);
        }
        return wrapping(stored).getString("public");
    }

    private static JSONObject wrapping(JSONObject stored) throws IOException {
        JSONObject identity = stored.optJSONObject("speechWrapping");
        if (identity == null || identity.optString("public").isEmpty() || identity.optString("private").isEmpty())
            throw new IOException("speech_key_mismatch");
        return identity;
    }

    private JSONObject envelope(JSONObject stored, String revision) throws Exception {
        JSONObject cached = stored.optJSONObject("syncedSpeech");
        if (cached == null) return null;
        if ((revision == null || revision.equals(cached.optString("revision"))) &&
                Transport.validId(cached.optString("revision")) && cached.opt("box") instanceof String) {
            wrapping(stored);
            return cached;
        }
        stored.remove("syncedSpeech");
        save(stored);
        return null;
    }

    @Override public synchronized boolean hasSynced(JSONObject pair, String revision) throws Exception {
        return envelope(speechDevice(pair),revision) != null;
    }

    @Override public synchronized String syncedSpeechKey(JSONObject pair, String revision) throws Exception {
        JSONObject stored = speechDevice(pair);
        JSONObject cached = envelope(stored,revision);
        if (cached == null) return null;
        SpeechBox box = new SpeechBox(cached.getString("box"));
        return box.open(wrapping(stored).getString("private"),pair.getString("deviceId"),cached.getString("revision"));
    }

    @Override public synchronized void saveSynced(JSONObject pair, String revision, String box) throws Exception {
        JSONObject stored = speechDevice(pair);
        wrapping(stored);
        new SpeechBox(box); // Check canonical encoding and sizes, without decrypting.
        stored.put("syncedSpeech", new JSONObject().put("revision",revision).put("box",box));
        save(stored);
    }

    @Override public synchronized void clearSynced(String token) throws Exception {
        JSONObject stored = readDevice();
        if (stored != null && token.equals(stored.optString("token")) && stored.remove("syncedSpeech") != null)
            save(stored);
    }

    synchronized String localSpeechKey(JSONObject pair) throws Exception {
        return speechDevice(pair).optString("localSpeechKey", "");
    }

    synchronized boolean speechKey(JSONObject pair, JSObject args) throws Exception {
        JSONObject stored = speechDevice(pair);
        switch (args.optString("op")) {
            case "has": return stored.has("localSpeechKey");
            case "hasSynced": {
                // A status read must never evict a newer credential on a revision mismatch.
                JSONObject cached = stored.optJSONObject("syncedSpeech");
                String revision = args.optString("revision");
                if (cached == null || !Transport.validId(revision) || !revision.equals(cached.optString("revision")))
                    return false;
                wrapping(stored);
                new SpeechBox(cached.getString("box"));
                return true;
            }
            case "save":
                if (!(args.opt("apiKey") instanceof String key) || !key.matches("[!-~]{8,512}"))
                    throw new IOException("speech_invalid_settings");
                stored.put("localSpeechKey",key);
                break;
            case "clear": stored.remove("localSpeechKey"); break;
            default: throw new IOException("invalid_route");
        }
        save(stored);
        return stored.has("localSpeechKey");
    }

    synchronized void forget() throws Exception {
        new AtomicFile(new File(root, "device")).delete();
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        store.deleteEntry(ALIAS);
        for (File folder : new File[]{new File(root,"drafts"), new File(cache,"historyCache"),
                new File(cache,"previewCache"), new File(cache,"exports")}) {
            File[] children = folder.listFiles();
            if (children == null) continue;
            for (File child : children) {
                if (child.isDirectory()) {
                    File[] items = child.listFiles();
                    if (items != null) for (File item : items) delete(item);
                }
                delete(child);
            }
        }
    }

    private static void delete(File file) throws IOException {
        if (!file.delete() && file.exists()) throw new IOException("storage_unavailable");
    }

    Object access(String action, JSONObject account, JSObject args) throws Exception {
        String device = account.getString("deviceId"), server = account.getString("instanceId");
        String scope = server.length() + "-" + server + "-" + device;
        if ("drafts".equals(action)) {
            File file = new File(new File(root, "drafts"), scope);
            if (!args.has("contents")) {
                try { return new String(new AtomicFile(file).readFully(), UTF_8); }
                catch (FileNotFoundException absent) { return ""; }
            }
            byte[] bytes = args.getString("contents").getBytes(UTF_8);
            if (!device.equals(args.optString("deviceId")) || bytes.length > 16000000)
                throw new IOException("invalid_drafts");
            write(file, out -> out.write(bytes));
            return JSONObject.NULL;
        }
        boolean history = action.equals("historyCache");
        if (history && (!device.equals(args.optString("deviceId")) ||
                !server.equals(args.optString("instanceId")))) throw new IOException("not_paired");
        File folder = new File(new File(cache, action), scope);
        int limit = 33554432 + 1024;
        switch (args.optString("kind")) {
            case "list": {
                JSONArray items = new JSONArray();
                File[] files = folder.listFiles();
                if (files != null) for (File f : files) {
                    if (!f.isFile() || !f.getName().matches("[0-9a-f]{64}")) continue;
                    JSObject item = new JSObject().put("key", f.getName()).put("size", f.length()).put("at", f.lastModified());
                    if (!history && args.optBoolean("details")) {
                        try (InputStream input = new FileInputStream(f)) {
                            byte[] header = new byte[1024];
                            int count = input.read(header);
                            item.put("header", new String(header, 0, Math.max(0,count), UTF_8).split("\n",2)[0]);
                        }
                    }
                    items.put(item);
                }
                return new JSObject().put("directory", folder.getPath()).put("items", items);
            }
            case "remove": {
                JSONArray keys = args.getJSONArray("keys");
                for (int i=0; i<keys.length(); i++) delete(entry(folder, keys.getString(i)));
                return JSONObject.NULL;
            }
            case "read": {
                File file = entry(folder, args.optString("key"));
                if (!file.isFile() || file.length() > limit) throw new IOException("invalid_cache");
                try (FileInputStream input = new AtomicFile(file).openRead()) {
                    return ByteString.read(input, (int)file.length()).base64();
                }
            }
            case "write": {
                String content = args.optString("content");
                if (content.length() > 4*((limit+2)/3)) throw new IOException("invalid_cache");
                ByteString bytes = ByteString.decodeBase64(content);
                if (bytes == null || bytes.size() > limit) throw new IOException("invalid_cache");
                write(entry(folder, args.optString("key")), bytes::write);
                return JSONObject.NULL;
            }
            default: throw new IOException("invalid_cache");
        }
    }

    private static File entry(File folder, String key) throws IOException {
        if (!key.matches("[0-9a-f]{64}")) throw new IOException("invalid_cache");
        return new File(folder, key);
    }
}
