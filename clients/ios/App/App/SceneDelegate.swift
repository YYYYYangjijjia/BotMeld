import UIKit
import UserNotifications
import Capacitor
import WebKit

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    private var returning = false
    private var resumeCheck: DispatchWorkItem?
    private var reloadButton: UIButton?

    func sceneDidEnterBackground(_ scene: UIScene) {
        returning = true
        endResumeCheck()
    }

    func sceneDidBecomeActive(_ scene: UIScene) {
        guard returning, let controller = window?.rootViewController as? BotMeldController else { return }
        returning = false
        // Capacitor reloads a terminated process. A stalled page can instead
        // stop painting without terminating. Keep recovery outside that page.
        let check = DispatchWorkItem { [weak self, weak controller] in
            guard let self, let controller, self.window?.windowScene?.activationState == .foregroundActive else { return }
            let button = UIButton(type: .system)
            button.configuration = .filled()
            let chinese = Locale.preferredLanguages.first?.hasPrefix("zh") == true
            button.setTitle(chinese ? "重新载入 BotMeld" : "Reload BotMeld", for: .normal)
            button.addTarget(self, action: #selector(self.reloadPage), for: .touchUpInside)
            button.translatesAutoresizingMaskIntoConstraints = false
            controller.view.addSubview(button)
            let safe = controller.view.safeAreaLayoutGuide
            NSLayoutConstraint.activate([
                button.centerXAnchor.constraint(equalTo: safe.centerXAnchor),
                button.centerYAnchor.constraint(equalTo: safe.centerYAnchor),
                button.heightAnchor.constraint(greaterThanOrEqualToConstant: 44)
            ])
            self.reloadButton = button
            // The first probe can be interrupted by a WebView navigation.
            self.probePage()
        }
        resumeCheck = check
        DispatchQueue.main.asyncAfter(deadline: .now() + 6, execute: check)
        probePage()
    }

    private func probePage() {
        guard let check = resumeCheck,
              let webView = (window?.rootViewController as? BotMeldController)?.webView else { return }
        let probe = """
        if (document.readyState !== 'complete') await new Promise(done => window.addEventListener('load', done, { once: true }));
        await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
        const app = document.querySelector('#root .shell, #root .connect');
        return !!app && app.getBoundingClientRect().height > 0;
        """
        webView.callAsyncJavaScript(probe, arguments: [:], in: nil, in: WKContentWorld.page) { [weak self] result in
            guard let self, self.resumeCheck === check,
                  case .success(let visible) = result, visible as? Bool == true else { return }
            self.endResumeCheck()
        }
    }

    private func endResumeCheck() {
        resumeCheck?.cancel()
        resumeCheck = nil
        reloadButton?.removeFromSuperview()
        reloadButton = nil
    }

    @objc private func reloadPage() {
        endResumeCheck()
        (window?.rootViewController as? BotMeldController)?.loadWebView()
    }

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }

        window = UIWindow(windowScene: windowScene)
        window?.rootViewController = BotMeldController()
        window?.makeKeyAndVisible()

        if let response = connectionOptions.notificationResponse {
            BotMeldPlugin.tapped(response.notification)
        }
        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        SceneDelegateProxy.shared.scene(scene, openURLContexts: URLContexts)
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }
}
