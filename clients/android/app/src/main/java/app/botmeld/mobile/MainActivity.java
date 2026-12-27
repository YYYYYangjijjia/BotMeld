package app.botmeld.mobile;

import android.os.Bundle;
import android.os.Build;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsAnimation;
import java.util.List;
import androidx.core.splashscreen.SplashScreen;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override protected void onCreate(Bundle state) {
        SplashScreen.installSplashScreen(this);
        registerPlugin(BotMeldPlugin.class);
        super.onCreate(state);
        getBridge().getWebView().setVerticalScrollBarEnabled(false);
        getBridge().getWebView().setHorizontalScrollBarEnabled(false);
        if (Build.VERSION.SDK_INT >= 30) animateKeyboard(getWindow().getDecorView());
    }

    // Capacitor SystemBars owns both endpoints (including navigation bar
    // insets). Android delivers the final padding before the first IME frame.
    // Interpolate only that delta, never add a second keyboard inset.
    @android.annotation.TargetApi(30)
    private void animateKeyboard(View decor) {
        decor.setWindowInsetsAnimationCallback(new WindowInsetsAnimation.Callback(
                WindowInsetsAnimation.Callback.DISPATCH_MODE_CONTINUE_ON_SUBTREE) {
            private WindowInsetsAnimation ime;
            private int start, end;
            private void padding(int value) {
                if (decor.getPaddingBottom() != value)
                    decor.setPadding(decor.getPaddingLeft(),decor.getPaddingTop(),decor.getPaddingRight(),value);
            }
            @Override public void onPrepare(WindowInsetsAnimation animation) {
                if ((animation.getTypeMask() & WindowInsets.Type.ime()) == 0) return;
                ime = animation;
                start = end = decor.getPaddingBottom();
            }
            @Override public WindowInsetsAnimation.Bounds onStart(WindowInsetsAnimation animation,
                    WindowInsetsAnimation.Bounds bounds) {
                if (animation == ime) {
                    end = decor.getPaddingBottom();
                    padding(start);
                }
                return bounds;
            }
            @Override public WindowInsets onProgress(WindowInsets insets, List<WindowInsetsAnimation> running) {
                if (ime != null && running.contains(ime))
                    padding(start + Math.round((end - start) * ime.getInterpolatedFraction()));
                return insets;
            }
            @Override public void onEnd(WindowInsetsAnimation animation) {
                if (animation != ime) return;
                ime = null;
                padding(end);
                decor.requestApplyInsets();
            }
        });
    }
}
