package app.botmeld.mobile;

import android.app.Activity;
import android.content.*;
import android.graphics.BitmapFactory;
import android.net.Uri;
import android.os.Build;
import android.provider.MediaStore;
import android.util.Base64;
import android.webkit.MimeTypeMap;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import java.io.*;
import java.util.Locale;
import java.util.UUID;

final class Exports {
    private static String name(JSObject args) throws IOException {
        String name = args.optString("name");
        if (name.isEmpty() || name.startsWith(".") || name.matches("(?s).*[\\\\/\\p{Cntrl}].*")
                || name.getBytes(java.nio.charset.StandardCharsets.UTF_8).length > 255)
            throw new IOException("save_failed");
        return name;
    }
    static byte[] bytes(JSObject args) throws IOException {
        String value = args.optString("content");
        if (value.length() > 44739244) throw new IOException("save_failed");
        byte[] bytes = Base64.decode(value,Base64.DEFAULT);
        if (bytes.length > 33554432) throw new IOException("save_failed");
        return bytes;
    }
    static Intent create(JSObject args) throws IOException {
        String name = name(args);
        String ext = name.substring(name.lastIndexOf('.')+1).toLowerCase(Locale.ROOT);
        String mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext);
        return new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
            .setType(mime != null ? mime : "application/octet-stream").putExtra(Intent.EXTRA_TITLE,name);
    }
    static void write(Context context, Uri uri, byte[] data) throws IOException {
        try (OutputStream stream = context.getContentResolver().openOutputStream(uri,"w")) {
            if (stream == null) throw new IOException("save_failed");
            stream.write(data);
        }
    }
    static boolean image(Activity activity, JSObject args, boolean share) throws Exception {
        String name = name(args);
        byte[] data = bytes(args);
        BitmapFactory.Options options = new BitmapFactory.Options();
        options.inJustDecodeBounds = true;
        BitmapFactory.decodeByteArray(data,0,data.length,options);
        String mime = options.outMimeType;
        if (mime == null || !mime.startsWith("image/")) throw new IOException("save_failed");
        if (share) {
            File dir = new File(activity.getCacheDir(),"exports");
            File[] old = dir.listFiles();
            if (old != null) for (File file : old) {
                if (file.lastModified() < System.currentTimeMillis()-86400000L) file.delete();
            }
            if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("save_failed");
            File file = new File(dir,UUID.randomUUID() + "." + MimeTypeMap.getSingleton().getExtensionFromMimeType(mime));
            try (FileOutputStream stream = new FileOutputStream(file)) { stream.write(data); }
            Uri uri = FileProvider.getUriForFile(activity,activity.getPackageName()+".fileprovider",file);
            Intent send = new Intent(Intent.ACTION_SEND).setType(mime).putExtra(Intent.EXTRA_STREAM,uri)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            activity.startActivity(Intent.createChooser(send,null));
            return true;
        }
        if (Build.VERSION.SDK_INT < 29) throw new IOException("photo_denied");
        ContentResolver resolver = activity.getContentResolver();
        ContentValues values = new ContentValues();
        values.put(MediaStore.Images.Media.DISPLAY_NAME,name);
        values.put(MediaStore.Images.Media.MIME_TYPE,mime);
        values.put(MediaStore.Images.Media.RELATIVE_PATH,"Pictures/BotMeld");
        values.put(MediaStore.Images.Media.IS_PENDING,1);
        Uri uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI,values);
        if (uri == null) throw new IOException("save_failed");
        try {
            write(activity,uri,data);
            values.clear();
            values.put(MediaStore.Images.Media.IS_PENDING,0);
            if (resolver.update(uri,values,null) != 1) throw new IOException("save_failed");
        } catch (Exception e) {
            resolver.delete(uri,null,null);
            throw e;
        }
        return true;
    }
}
