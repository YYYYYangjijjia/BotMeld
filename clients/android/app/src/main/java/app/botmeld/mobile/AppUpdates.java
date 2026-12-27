package app.botmeld.mobile;

import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.core.content.FileProvider;
import java.io.*;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.concurrent.TimeUnit;
import java.util.function.IntConsumer;
import java.util.regex.Pattern;
import okhttp3.*;
import okio.ByteString;
import org.json.JSONArray;

// No account data, WebView-provided URLs, paths, hashes or package names.
final class AppUpdates {
    static final String REPO = "YYYYYangjijjia/BotMeld";
    private static final String API = "https://api.github.com/repos/" + REPO + "/releases?per_page=50";
    private static final Pattern TAG = Pattern.compile("android-v(0|[1-9]\\d?)\\.(0|[1-9]\\d{0,2})\\.(0|[1-9]\\d{0,2})");
    private static final int MAX = 128 * 1024 * 1024;
    private final OkHttpClient http = new OkHttpClient.Builder().followRedirects(false)
        .connectTimeout(12,TimeUnit.SECONDS).callTimeout(180,TimeUnit.SECONDS).build();
    private final Context context;
    private final File apk;
    private Candidate next;
    AppUpdates(Context context) {
        this.context = context;
        apk = new File(context.getCacheDir(),"updates/client.apk");
    }

    record Candidate(String version, int code, String url, long size, String digest) {}
    static Candidate select(JSONArray list, int installed) throws Exception {
        Candidate best = null;
        for (int i=0;i<list.length();i++) {
            var entry = list.getJSONObject(i);
            var tag = entry.optString("tag_name");
            var m = TAG.matcher(tag);
            if (!m.matches() || entry.getBoolean("draft") || entry.getBoolean("prerelease")) continue;
            int major = Integer.parseInt(m.group(1));
            if (major > 19) continue;
            int code = ((major*1000+Integer.parseInt(m.group(2)))*1000+Integer.parseInt(m.group(3)))*100+99;
            if (code <= installed || (best != null && code <= best.code)) continue;
            var version = tag.substring("android-v".length());
            var name = "BotMeld-"+version+"-android.apk";
            var url = "https://github.com/"+REPO+"/releases/download/"+tag+"/"+name;
            var assets = entry.getJSONArray("assets");
            Candidate found = null;
            for (int j=0;j<assets.length();j++) {
                var item = assets.getJSONObject(j);
                if (!name.equals(item.optString("name"))) continue;
                long size = item.getLong("size");
                String digest = item.getString("digest");
                if (found != null || !url.equals(item.getString("browser_download_url")) ||
                    !"uploaded".equals(item.optString("state")) || size<=0 || size>MAX ||
                    !digest.matches("sha256:[a-f0-9]{64}")) throw new IOException("invalid_asset");
                found = new Candidate(version,code,url,size,digest.substring(7));
            }
            if (found == null) throw new IOException("missing_asset");
            best = found;
        }
        return best;
    }

    private Response get(String url) throws IOException {
        return http.newCall(new Request.Builder().url(url).header("User-Agent","BotMeld-Android").build()).execute();
    }
    private PackageInfo installed() throws Exception {
        return context.getPackageManager().getPackageInfo(context.getPackageName(),PackageManager.GET_SIGNATURES);
    }
    String version() throws Exception { return installed().versionName; }
    String check() throws Exception {
        try (Response r = get(API)) {
            if (r.code()!=200) throw new IOException("check_failed");
            var source = r.body().source();
            if (source.request(4*1024*1024L+1)) throw new IOException("catalog_too_large");
            next = select(new JSONArray(source.readUtf8()),installed().versionCode);
        }
        if (next==null && apk.isFile() && !apk.delete()) throw new IOException("cache_failed");
        return next == null ? "" : next.version;
    }

    static void validate(PackageInfo current, PackageInfo downloaded, Candidate c) throws IOException {
        if (downloaded == null || !current.packageName.equals(downloaded.packageName) ||
            !c.version.equals(downloaded.versionName) || c.code != downloaded.versionCode ||
            current.versionCode >= downloaded.versionCode || current.signatures == null ||
            current.signatures.length != 1 || !Arrays.equals(current.signatures,downloaded.signatures))
            throw new IOException("invalid_package");
    }

    private void verify(File file) throws Exception {
        if (next==null || file.length()!=next.size) throw new IOException("wrong_size");
        var hash = MessageDigest.getInstance("SHA-256");
        try (var in = new FileInputStream(file)) {
            var buf = new byte[65536];
            for (int n;(n=in.read(buf))!=-1;) hash.update(buf,0,n);
        }
        if (!ByteString.of(hash.digest()).hex().equals(next.digest)) throw new IOException("wrong_digest");
        validate(installed(),context.getPackageManager().getPackageArchiveInfo(
            file.getPath(),PackageManager.GET_SIGNATURES),next);
    }

    private Response asset() throws IOException {
        try (Response initial = get(next.url)) {
            if (!initial.isRedirect()) throw new IOException("missing_redirect");
            var destination = HttpUrl.parse(initial.header("Location",""));
            if (destination == null || !destination.isHttps() || destination.port()!=443 ||
                !destination.username().isEmpty() || !destination.password().isEmpty() ||
                !destination.host().equals("release-assets.githubusercontent.com"))
                throw new IOException("wrong_host");
            return get(destination.toString());
        }
    }
    void download(IntConsumer progress) throws Exception {
        if (next==null) throw new IOException("check_first");
        var dir = apk.getParentFile();
        if (!dir.isDirectory() && !dir.mkdir()) throw new IOException("cache_failed");
        if (apk.exists()) {
            try { verify(apk); return; }
            catch (IOException invalid) { if (!apk.delete()) throw invalid; }
        }
        File partial = new File(dir,"pending.apk");
        try {
            try (Response r = asset()) {
                if (r.code()!=200 || r.body().contentLength()!=next.size) throw new IOException("wrong_size");
                try (var out = new FileOutputStream(partial)) {
                    var in = r.body().byteStream();
                    var buf = new byte[65536];
                    long total=0;
                    int last=0;
                    for (int n;(n=in.read(buf))!=-1;) {
                        total+=n;
                        if (total>next.size) throw new IOException("wrong_size");
                        out.write(buf,0,n);
                        int percent = (int)(total*100/next.size);
                        if (percent>last) progress.accept(last=percent);
                    }
                }
            }
            verify(partial);
            if (!partial.renameTo(apk)) throw new IOException("cache_failed");
        } finally {
            if (partial.exists() && !partial.delete()) throw new IOException("cache_failed");
        }
    }

    Intent install() throws Exception {
        verify(apk);
        if (Build.VERSION.SDK_INT>=26 && !context.getPackageManager().canRequestPackageInstalls())
            return new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,Uri.parse("package:"+context.getPackageName()));
        Uri content = FileProvider.getUriForFile(context,context.getPackageName()+".fileprovider",apk);
        return new Intent(Intent.ACTION_VIEW).setDataAndType(content,"application/vnd.android.package-archive")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
    }
}
