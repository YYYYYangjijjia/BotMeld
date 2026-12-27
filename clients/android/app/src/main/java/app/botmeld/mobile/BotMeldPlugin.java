package app.botmeld.mobile;

import android.Manifest;
import android.app.*;
import android.content.*;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.view.HapticFeedbackConstants;
import androidx.activity.OnBackPressedCallback;
import androidx.activity.result.ActivityResult;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.graphics.ColorUtils;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import com.getcapacitor.*;
import com.getcapacitor.annotation.*;
import java.io.IOException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;

@CapacitorPlugin(name="BotMeld", permissions={
    @Permission(alias="notifications", strings={Manifest.permission.POST_NOTIFICATIONS})
})
public class BotMeldPlugin extends Plugin {
    private static final String CHANNEL = "messages";
    private static final String OPEN = "app.botmeld.mobile.OPEN_INBOX";
    // Cache reads, preview exports and Keystore I/O must not queue ahead of PCM.
    private final ExecutorService voice = Executors.newSingleThreadExecutor();
    private final ExecutorService serial = Executors.newSingleThreadExecutor();
    private final ExecutorService requests = Executors.newFixedThreadPool(4);
    private Transport network;
    private final ExecutorService updater = Executors.newSingleThreadExecutor();
    private AppUpdates updates;
    private NativeStorage storage;
    private volatile JSONObject account;
    private volatile boolean stopped;
    private volatile boolean destroyed;

    @Override public void load() {
        updates = new AppUpdates(getContext());
        storage = new NativeStorage(getContext().getNoBackupFilesDir(),getContext().getCacheDir());
        network = new Transport(this::frame,storage);
        getActivity().getOnBackPressedDispatcher().addCallback(getActivity(), new OnBackPressedCallback(true) {
            @Override public void handleOnBackPressed() {
                var view = bridge.getWebView();
                var insets = ViewCompat.getRootWindowInsets(view);
                if (insets != null && insets.isVisible(WindowInsetsCompat.Type.ime())) {
                    WindowCompat.getInsetsController(getActivity().getWindow(),view).hide(WindowInsetsCompat.Type.ime());
                    return;
                }
                frame(new JSObject().put("kind","back"));
            }
        });
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel channel = new NotificationChannel(CHANNEL,"BotMeld",NotificationManager.IMPORTANCE_DEFAULT);
            getContext().getSystemService(NotificationManager.class).createNotificationChannel(channel);
        }
    }

    private void frame(JSObject data) {
        getActivity().runOnUiThread(() -> {
            if (!destroyed) notifyListeners("frame",data,"openInbox".equals(data.optString("kind")));
        });
    }
    @Override protected void handleOnNewIntent(Intent intent) {
        if (intent == null || !OPEN.equals(intent.getAction())) return;
        String item = intent.getStringExtra("item");
        intent.removeExtra("item");
        if (item != null && !item.isEmpty() && item.length() <= 256)
            frame(new JSObject().put("kind","openInbox").put("item",item));
    }
    // A short screen-off may end after pause, before the Activity stops.
    // A permission dialog on an interactive display must not suspend the workspace.
    @Override protected void handleOnPause() {
        if (!getContext().getSystemService(android.os.PowerManager.class).isInteractive()) suspendWorkspace();
    }
    @Override protected void handleOnStop() { suspendWorkspace(); }
    private void suspendWorkspace() {
        if (stopped) return;
        stopped = true;
        network.background(true);
        network.stop("speech","");
        frame(new JSObject().put("kind","lifecycle").put("active",false));
    }
    @Override protected void handleOnStart() { resumeWorkspace(); }
    @Override protected void handleOnResume() { resumeWorkspace(); }
    private void resumeWorkspace() {
        if (!stopped) return;
        stopped = false;
        network.background(false);
        frame(new JSObject().put("kind","lifecycle").put("active",true));
    }
    @Override protected void handleOnDestroy() {
        destroyed = true;
        account = null;
        network.disconnect();
        voice.shutdownNow();
        serial.shutdown();
        requests.shutdownNow();
        updater.shutdownNow();
    }

    private static void resolve(PluginCall call, Object value) {
        call.resolve(new JSObject().put("data", value == null ? JSONObject.NULL : value));
    }

    @PluginMethod public void invoke(PluginCall call) {
        String action = call.getString("action","");
        JSObject args = call.getData();
        switch (action) {
            case "background": case "haptic": case "pageBackground": case "external": case "copy":
            case "permission": case "notify": case "dismiss": case "saveFile":
                getActivity().runOnUiThread(() -> ui(call,action));
                return;
            case "androidVersion": case "androidCheck": case "androidDownload": case "androidInstall":
                updater.execute(() -> {
                    if (destroyed) return;
                    try {
                        switch (action) {
                            case "androidVersion": resolve(call,updates.version()); break;
                            case "androidCheck": resolve(call,updates.check()); break;
                            case "androidDownload":
                                updates.download(p -> frame(new JSObject().put("kind","updateProgress").put("percent",p)));
                                resolve(call,true);
                                break;
                            case "androidInstall":
                                Intent intent = updates.install();
                                getActivity().runOnUiThread(() -> {
                                    if (stopped || destroyed) { call.reject("inactive"); return; }
                                    try {
                                        getActivity().startActivity(intent);
                                        resolve(call,Intent.ACTION_VIEW.equals(intent.getAction()));
                                    } catch (ActivityNotFoundException | SecurityException e) { call.reject("install_failed"); }
                                });
                                break;
                        }
                    } catch (Exception e) { call.reject("update_failed"); }
                });
                return;
            case "speechKey": {
                JSONObject pair = account;
                if (pair == null || !args.optString("deviceId").equals(pair.optString("deviceId"))) {
                    call.reject("not_paired");
                    return;
                }
                serial.execute(() -> {
                    if (pair != account) { call.reject("not_paired"); return; }
                    try {
                        switch (args.optString("op")) {
                            case "forget":
                                network.clearSynced(pair.getString("token"));
                                resolve(call,true);
                                break;
                            case "sync":
                                Transport.Sync pending = network.beginSync(pair,args.optString("revision"));
                                if (pending == null) { resolve(call,true); return; }
                                requests.execute(() -> {
                                    if (pair != account) { call.reject("not_paired"); return; }
                                    try {
                                        network.completeSync(pending);
                                        if (pair != account) call.reject("not_paired");
                                        else resolve(call,true);
                                    } catch (java.security.GeneralSecurityException e) { call.reject("keyring_unavailable"); }
                                    catch (Exception e) { call.reject(Transport.error(e)); }
                                });
                                break;
                            default: resolve(call,storage.speechKey(pair,args));
                        }
                    } catch (java.security.GeneralSecurityException e) { call.reject("keyring_unavailable"); }
                    catch (Exception e) { call.reject(Transport.error(e)); }
                });
                return;
            }
            case "api": case "replay":
                JSONObject pair = account;
                if (pair == null) { call.reject("not_paired"); return; }
                requests.execute(() -> {
                    if (pair != account) { call.reject("not_paired"); return; }
                    try {
                        Object result = action.equals("replay") ? network.replay(pair,args) : network.api(pair,args);
                        if (pair != account) call.reject("not_paired");
                        else resolve(call,result);
                    } catch (Exception e) { call.reject(Transport.error(e)); }
                });
                return;
            default:
                boolean dictation = action.equals("speech") || action.equals("audio") ||
                    (action.equals("stop") && args.optString("name").equals("speech"));
                (dictation ? voice : serial).execute(() -> {
                    if (destroyed) return;
                    try { resolve(call,handle(action,args)); }
                    catch (java.security.GeneralSecurityException e) { call.reject("keyring_unavailable"); }
                    catch (Exception e) { call.reject(Transport.error(e)); }
                });
        }
    }

    private Object handle(String action, JSObject args) throws Exception {
        switch (action) {
            case "pair": case "restore":
                JSObject info = network.connect(args,action.equals("pair"));
                if (info != null && (account == null || !account.optString("deviceId").equals(info.optString("deviceId"))))
                    account = storage.load();
                return info;
            case "forget":
                account = null;
                network.disconnect();
                NotificationManagerCompat.from(getContext()).cancelAll();
                storage.forget();
                return null;
            case "stop":
                network.stop(args.optString("name"),args.optString("key"));
                return null;
        }
        JSONObject pair = account;
        if (pair == null) throw new IOException("not_paired");
        switch (action) {
            case "watch": case "speech":
                if (stopped) throw new IOException("connection_lost");
                if (action.equals("watch")) network.open(pair,"events",args);
                else switch (args.optString("route","relay")) {
                    case "relay": network.open(pair,"speech",args); break;
                    case "synced": network.direct(pair,args,null); break;
                    case "local": network.direct(pair,args,storage.localSpeechKey(pair)); break;
                    default: throw new IOException("speech_invalid_settings");
                }
                if (destroyed || pair != account) network.stop(action.equals("watch") ? "events" : "speech",args.optString("key"));
                else if (stopped) network.stop("speech","");
                break;
            case "audio": network.audio(args); break;
            case "drafts": case "previewCache": case "historyCache":
                return storage.access(action,pair,args);
            case "savePhoto": case "shareImage":
                if (stopped) throw new IOException("save_failed");
                return Exports.image(getActivity(),args,action.equals("shareImage"));
            default: throw new IOException("invalid_route");
        }
        return null;
    }

    private void ui(PluginCall call, String action) {
        try {
            Activity activity = getActivity();
            switch (action) {
                case "background": activity.moveTaskToBack(true); break;
                case "haptic":
                    bridge.getWebView().performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY);
                    break;
                case "pageBackground":
                    int color = Color.parseColor(call.getString("color",""));
                    bridge.getWebView().setBackgroundColor(color);
                    activity.getWindow().getDecorView().setBackgroundColor(color);
                    var bars = WindowCompat.getInsetsController(activity.getWindow(),bridge.getWebView());
                    boolean light = ColorUtils.calculateLuminance(color) > 0.45;
                    bars.setAppearanceLightStatusBars(light);
                    bars.setAppearanceLightNavigationBars(light);
                    break;
                case "copy":
                    activity.getSystemService(ClipboardManager.class)
                        .setPrimaryClip(ClipData.newPlainText("BotMeld",call.getString("text","")));
                    break;
                case "external":
                    Uri url = Uri.parse(call.getString("url",""));
                    if (!("https".equals(url.getScheme()) || "http".equals(url.getScheme()))
                            || url.getHost() == null || url.getUserInfo() != null) {
                        call.reject("bad_address"); return;
                    }
                    activity.startActivity(new Intent(Intent.ACTION_VIEW,url).addCategory(Intent.CATEGORY_BROWSABLE));
                    break;
                case "saveFile":
                    if (account == null) { call.reject("not_paired"); return; }
                    startActivityForResult(call,Exports.create(call.getData()),"fileChosen");
                    return;
                case "permission": resolve(call,permission()); return;
                case "notify":
                    if (Build.VERSION.SDK_INT >= 33 && call.getBoolean("ask",false) &&
                            getPermissionState("notifications") != PermissionState.GRANTED) {
                        requestPermissionForAlias("notifications",call,"showNotice");
                    } else showNotice(call);
                    return;
                case "dismiss":
                    NotificationManagerCompat.from(activity).cancel(call.getString("item",""),1);
                    break;
            }
            resolve(call,null);
        } catch (Exception e) { call.reject(action.equals("saveFile") ? "save_failed" : "unavailable"); }
    }

    @ActivityCallback private void fileChosen(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
            resolve(call,false);
            return;
        }
        Uri target = result.getData().getData();
        serial.execute(() -> {
            try {
                if (account == null || target == null || !"content".equals(target.getScheme()))
                    throw new IOException();
                Exports.write(getContext(),target,Exports.bytes(call.getData()));
                resolve(call,true);
            } catch (Exception e) { call.reject("save_failed"); }
        });
    }

    private String permission() {
        if (Build.VERSION.SDK_INT >= 33 && getPermissionState("notifications") != PermissionState.GRANTED)
            return getPermissionState("notifications") == PermissionState.DENIED ? "denied" : "ask";
        if (Build.VERSION.SDK_INT >= 26 && getContext().getSystemService(NotificationManager.class)
            .getNotificationChannel(CHANNEL).getImportance() == NotificationManager.IMPORTANCE_NONE) return "denied";
        return NotificationManagerCompat.from(getContext()).areNotificationsEnabled() ? "granted" : "denied";
    }
    @PermissionCallback private void showNotice(PluginCall call) {
        if (!permission().equals("granted")) { resolve(call,false); return; }
        Context context = getContext();
        String item = call.getString("item","");
        Intent intent = new Intent(context,MainActivity.class).setAction(OPEN)
            .setData(new Uri.Builder().scheme("botmeld").authority("inbox").appendPath(item).build())
            .putExtra("item",item).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent tap = PendingIntent.getActivity(context,0,intent,
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        String body = call.getString("body","");
        Notification message = new NotificationCompat.Builder(context,CHANNEL).setSmallIcon(R.drawable.ic_alert)
            .setContentTitle("BotMeld").setContentText(body.substring(0,Math.min(220,body.length())))
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE).setContentIntent(tap).setAutoCancel(true).build();
        try {
            context.getSystemService(NotificationManager.class).notify(item,1,message);
            resolve(call,true);
        } catch (SecurityException denied) { resolve(call,false); }
    }
}
