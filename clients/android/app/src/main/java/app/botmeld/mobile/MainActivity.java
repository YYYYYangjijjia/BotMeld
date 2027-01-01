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
        // Subframe navigations must not launch Android intents via Capacitor.
        getBridge().setWebViewClient(new com.getcapacitor.BridgeWebViewClient(getBridge()) {
            @Override public boolean shouldOverrideUrlLoading(android.webkit.WebView view,
                    android.webkit.WebResourceRequest request) {
                if (request.isForMainFrame()) return super.shouldOverrideUrlLoading(view, request);
                android.net.Uri uri = request.getUrl();
                return !("https".equals(uri.getScheme()) && "localhost".equals(uri.getAuthority())
                    && ("/report.html".equals(uri.getPath()) || "/report-network.html".equals(uri.getPath())));
            }
        });
        getBridge().getWebView().setVerticalScrollBarEnabled(false);
        getBridge().getWebView().setHorizontalScrollBarEnabled(false);
        if (Build.VERSION.SDK_INT >= 30) animateKeyboard(getWindow().getDecorView());
    }

    // SystemBars sets the final decor padding before layout. Keep the
    // larger WebView throughout the transition: grow once before hiding,
    // shrink once after showing. Resizing it for each inset queues renderer
    // layouts that can continue long after the keyboard has stopped.
    @android.annotation.TargetApi(30)
    private void animateKeyboard(View decor) {
        var web = getBridge().getWebView();
        class Keyboard extends WindowInsetsAnimation.Callback implements View.OnApplyWindowInsetsListener {
            private WindowInsetsAnimation ime;
            private int start, current, target;
            private boolean sending, pending;
            Keyboard() { super(DISPATCH_MODE_CONTINUE_ON_SUBTREE); }

            private void apply(int bottom) {
                if (decor.getPaddingBottom() != bottom)
                    decor.setPadding(decor.getPaddingLeft(), decor.getPaddingTop(), decor.getPaddingRight(), bottom);
            }

            // Never enqueue a backlog across the Chromium process boundary.
            // If it is busy, its next callback sends only the latest position.
            private void frame() {
                if (sending) {
                    pending = true;
                    return;
                }
                int height = decor.getHeight() - decor.getPaddingTop() - current;
                if (height <= 0) return;
                sending = true;
                web.evaluateJavascript("dispatchEvent(new CustomEvent('botmeldAndroidIme',{detail:{height:" +
                    height + "/devicePixelRatio,done:" + (ime == null) + "}}))", ignored -> {
                    sending = false;
                    if (pending) {
                        pending = false;
                        frame();
                    }
                });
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
                if (ime == null) current = decor.getPaddingBottom();
                start = current;
                target = decor.getPaddingBottom();
                ime = animation;
                frame();
            }

            @Override public WindowInsets onApplyWindowInsets(View view, WindowInsets insets) {
                if (ime != null) {
                    target = decor.getPaddingBottom();
                    apply(Math.min(start, target));
                }
                return view.onApplyWindowInsets(consumed(insets));
            }

            @Override public WindowInsets onProgress(WindowInsets insets, List<WindowInsetsAnimation> running) {
                if (ime != null && running.contains(ime)) {
                    int bottom = insets.getInsets(WindowInsets.Type.ime()).bottom;
                    // Preserve the navigation bar floor on WebViews where
                    // SystemBars supplies native rather than CSS safe areas.
                    int next = Math.max(Math.min(start, target), Math.min(Math.max(start, target), bottom));
                    if (current != next) {
                        current = next;
                        frame();
                    }
                }
                return consumed(insets);
            }

            @Override public void onEnd(WindowInsetsAnimation animation) {
                if (animation != ime) return;
                ime = null;
                current = target;
                frame();
                apply(target);
            }
        }
        Keyboard keyboard = new Keyboard();
        web.setOnApplyWindowInsetsListener(keyboard);
        decor.setWindowInsetsAnimationCallback(keyboard);
    }
}
