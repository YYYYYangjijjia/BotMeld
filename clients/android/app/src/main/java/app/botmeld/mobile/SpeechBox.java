package app.botmeld.mobile;

import java.io.IOException;
import java.security.GeneralSecurityException;
import java.security.KeyFactory;
import java.security.PrivateKey;
import java.security.spec.MGF1ParameterSpec;
import java.security.spec.PKCS8EncodedKeySpec;
import java.util.Arrays;
import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.OAEPParameterSpec;
import javax.crypto.spec.PSource;
import javax.crypto.spec.SecretKeySpec;
import okio.ByteString;
import static java.nio.charset.StandardCharsets.UTF_8;

// A device-bound envelope. Sync validates only its wire format. The provider
// credential is opened exclusively to authorize a direct speech connection.
final class SpeechBox {
    private final byte[] wrapped, iv, sealed;

    private static byte[] decode(String text) throws IOException {
        ByteString bytes = ByteString.decodeBase64(text);
        if (bytes == null || !bytes.base64().equals(text)) throw new IOException("speech_invalid_settings");
        return bytes.toByteArray();
    }

    SpeechBox(String box) throws IOException {
        if (box.length() > 1100) throw new IOException("speech_invalid_settings");
        String[] parts = box.split("\\.",-1);
        if (parts.length != 4) throw new IOException("speech_invalid_settings");
        wrapped = decode(parts[0]);
        iv = decode(parts[1]);
        byte[] data = decode(parts[2]), tag = decode(parts[3]);
        if (wrapped.length != 256 || iv.length != 12 || data.length < 8 || data.length > 512 || tag.length != 16)
            throw new IOException("speech_invalid_settings");
        sealed = Arrays.copyOf(data,data.length + tag.length);
        System.arraycopy(tag,0,sealed,data.length,tag.length);
    }

    String open(String privateKey, String deviceId, String revision) throws GeneralSecurityException, IOException {
        byte[] encoded = decode(privateKey);
        byte[] aes = null, plain = null;
        try {
            PrivateKey key = KeyFactory.getInstance("RSA").generatePrivate(new PKCS8EncodedKeySpec(encoded));
            Cipher rsa = Cipher.getInstance("RSA/ECB/OAEPWithSHA-256AndMGF1Padding");
            rsa.init(Cipher.DECRYPT_MODE,key,new OAEPParameterSpec("SHA-256","MGF1",
                MGF1ParameterSpec.SHA256,PSource.PSpecified.DEFAULT));
            aes = rsa.doFinal(wrapped);
            if (aes.length != 32) throw new IOException("speech_invalid_settings");
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE,new SecretKeySpec(aes,"AES"),new GCMParameterSpec(128,iv));
            cipher.updateAAD(("botmeld-speech-v1:"+deviceId+":"+revision).getBytes(UTF_8));
            plain = cipher.doFinal(sealed);
            String secret = new String(plain,UTF_8);
            if (!secret.matches("[!-~]{8,512}")) throw new IOException("speech_invalid_settings");
            return secret;
        } finally {
            Arrays.fill(encoded,(byte)0);
            if (aes != null) Arrays.fill(aes,(byte)0);
            if (plain != null) Arrays.fill(plain,(byte)0);
        }
    }
}
