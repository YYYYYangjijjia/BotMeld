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

    // SystemBars sets the final decor padding during dispatch, before layout.
    // Hold the current frame until the IME actually moves. Letting WebView
    // measure the endpoint then restoring the start in onStart causes a
    // full-height jump, particularly when the keyboard reverses mid-flight.
    @android.annotation.TargetApi(30)
    private void animateKeyboard(View decor) {
        class Keyboard extends WindowInsetsAnimation.Callback implements View.OnApplyWindowInsetsListener {
            private WindowInsetsAnimation ime;
            private int current, target;
            Keyboard() { super(DISPATCH_MODE_CONTINUE_ON_SUBTREE); }

            private void apply(int bottom) {
                current = bottom;
                if (decor.getPaddingBottom() != bottom)
                    decor.setPadding(decor.getPaddingLeft(), decor.getPaddingTop(), decor.getPaddingRight(), bottom);
            }

            private WindowInsets consumed(WindowInsets insets) {
                // The native container has already accounted for the IME.
                // Newer WebViews can otherwise also shrink visualViewport.
                return new WindowInsets.Builder(insets)
                    .setInsets(WindowInsets.Type.ime(), android.graphics.Insets.NONE)
                    .setVisible(WindowInsets.Type.ime(), false).build();
            }

            @Override public void onPrepare(WindowInsetsAnimation animation) {
                if ((animation.getTypeMask() & WindowInsets.Type.ime()) == 0) return;
                ime = animation;
                current = target = decor.getPaddingBottom();
            }

            @Override public WindowInsets onApplyWindowInsets(View view, WindowInsets insets) {
                if (ime != null) {
                    target = decor.getPaddingBottom();
                    apply(current);
                }
                return view.onApplyWindowInsets(consumed(insets));
            }

            @Override public WindowInsets onProgress(WindowInsets insets, List<WindowInsetsAnimation> running) {
                if (ime != null && running.contains(ime)) {
                    int bottom = insets.getInsets(WindowInsets.Type.ime()).bottom;
                    // Preserve the navigation bar floor on WebViews where
                    // SystemBars supplies native rather than CSS safe areas.
                    apply(Math.max(Math.min(current,target), Math.min(Math.max(current,target),bottom)));
                }
                return consumed(insets);
            }

            @Override public void onEnd(WindowInsetsAnimation animation) {
                if (animation != ime) return;
                ime = null;
                apply(target);
            }
        }
        Keyboard keyboard = new Keyboard();
        getBridge().getWebView().setOnApplyWindowInsetsListener(keyboard);
        decor.setWindowInsetsAnimationCallback(keyboard);
    }
}
