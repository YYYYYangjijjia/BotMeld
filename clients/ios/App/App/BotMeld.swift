import UIKit
import CoreMotion
import Photos
import Foundation
import Security
import CryptoKit
import UserNotifications
import Capacitor
import WebKit

// iPhone's form bar covers the chat controls on some keyboards. Leave the
// input method (including its candidate row) and iPad assistant untouched.
private final class BotMeldWebView: WKWebView {
    override var inputAccessoryView: UIView? {
        traitCollection.userInterfaceIdiom == .phone ? nil : super.inputAccessoryView
    }

    var pageStyle: UIUserInterfaceStyle = .unspecified {
        didSet { applyPageStyle() }
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        applyPageStyle()
    }

    private func applyPageStyle() {
        guard let window, window.overrideUserInterfaceStyle != pageStyle else { return }
        let previous = window.traitCollection.userInterfaceStyle
        window.overrideUserInterfaceStyle = pageStyle
        guard previous != window.traitCollection.userInterfaceStyle else { return }
        // WebKit's editor may be a descendant. Keep its selection and first responder.
        func refreshInput(in view: UIView) {
            if view.isFirstResponder {
                view.reloadInputViews()
                return
            }
            for child in view.subviews { refreshInput(in: child) }
        }
        refreshInput(in: self)
    }
}

// Only the embedded, local app gets this plugin. Keep credentials and socket
// authentication entirely native. There is no arbitrary authenticated URL API.
final class BotMeldController: CAPBridgeViewController {
    private var keyboardPan: NSKeyValueObservation?

    override func webView(with frame: CGRect, configuration: WKWebViewConfiguration) -> WKWebView {
        BotMeldWebView(frame: frame, configuration: configuration)
    }

    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(BotMeldPlugin())
        let events = NotificationCenter.default
        events.addObserver(self, selector: #selector(keyboardChanging(_:)), name: UIResponder.keyboardWillChangeFrameNotification, object: nil)
        events.addObserver(self, selector: #selector(keyboardClosed(_:)), name: UIResponder.keyboardDidHideNotification, object: nil)
        events.addObserver(self, selector: #selector(keyboardClosed(_:)), name: UIApplication.didEnterBackgroundNotification, object: nil)
        for name in [UIResponder.keyboardDidShowNotification, UIResponder.keyboardDidChangeFrameNotification,
                     UIScene.didActivateNotification, UIApplication.userDidTakeScreenshotNotification] {
            events.addObserver(self, selector: #selector(reconcileViewport(_:)), name: name, object: nil)
        }
    }

    // WebKit can pan the entire page to the field's pre-keyboard position.
    // Only the inner DOM scrollers own vertical scrolling in the fixed shell.
    // Correct that native pan before it paints, including when changing fields.
    @objc private func keyboardChanging(_ notification: Notification) {
        // Release the previous settled height for both directions of travel.
        bridge?.triggerWindowJSEvent(eventName: "botmeldKeyboardChanging")
        guard keyboardPan == nil, let scroll = webView?.scrollView else { return }
        keyboardPan = scroll.observe(\.contentOffset) { scroll, _ in
            guard !scroll.isTracking, !scroll.isDragging, !scroll.isDecelerating,
                  !scroll.isZooming, abs(scroll.zoomScale - 1) < 0.01,
                  scroll.contentSize.height <= scroll.bounds.height + 1 else { return }
            let top = -scroll.adjustedContentInset.top
            if abs(scroll.contentOffset.y - top) > 0.5 {
                scroll.contentOffset.y = top
            }
        }
    }

    @objc private func keyboardClosed(_ notification: Notification) {
        keyboardPan?.invalidate()
        keyboardPan = nil
        if notification.name == UIResponder.keyboardDidHideNotification { reconcileViewport(notification) }
    }

    // System overlays can interrupt the final visualViewport resize. Read the
    // layout guide after UIKit lays out, without blurring or refocusing a field.
    @objc private func reconcileViewport(_ notification: Notification) {
        let end = notification.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect
        let hidden = notification.name == UIResponder.keyboardDidHideNotification
        DispatchQueue.main.async { [weak self] in
            guard let self, let web = self.webView, let window = web.window,
                  window.windowScene?.activationState == .foregroundActive else { return }
            let keyboard = self.view.keyboardLayoutGuide
            self.view.layoutIfNeeded()
            let scroll = web.scrollView
            // The shell has no page zoom. Photos and charts zoom inside it.
            if !scroll.isZooming && !scroll.isDragging && scroll.zoomScale > 1.01 {
                scroll.setZoomScale(1, animated: false)
            }
            // Compare top edges in WebView coordinates. The input accessory
            // can extend above the keyboard. Ignore undocked iPad keyboards.
            let bounds = web.bounds
            var available = bounds.height
            if !hidden {
                let guide = keyboard.layoutFrame
                if !guide.isEmpty && guide.minY < self.view.safeAreaLayoutGuide.layoutFrame.maxY - 1 {
                    available = min(available, web.convert(guide, from: self.view).minY - bounds.minY)
                }
                if let end {
                    let frame = web.convert(end, from: window.screen.coordinateSpace)
                    if frame.maxY >= bounds.maxY - 1 && frame.width >= bounds.width - 1 {
                        available = min(available, frame.minY - bounds.minY)
                    }
                }
            }
            guard available > 0, bounds.width > 0 else { return }
            self.bridge?.triggerWindowJSEvent(eventName: "botmeldKeyboardFrame",
                data: "{\"width\":\(Int(bounds.width.rounded())),\"height\":\(Int(bounds.height.rounded())),\"available\":\(Int(available.rounded(.down)))}")
        }
    }
}

private struct Failure: Error {
    let code: String
    init(_ code: String) { self.code = code }
}

private enum SpeechIdentity {
    static func generate() throws -> Data {
        let options: [String: Any] = [
            kSecAttrKeyType as String: kSecAttrKeyTypeRSA,
            kSecAttrKeySizeInBits as String: 2048,
            kSecPrivateKeyAttrs as String: [kSecAttrIsPermanent as String: false]
        ]
        guard let key = SecKeyCreateRandomKey(options as CFDictionary, nil),
              let bytes = SecKeyCopyExternalRepresentation(key, nil) else { throw Failure("keyring_unavailable") }
        return bytes as Data
    }
    static func load(_ data: Data) throws -> SecKey {
        let options: [String: Any] = [
            kSecAttrKeyType as String: kSecAttrKeyTypeRSA,
            kSecAttrKeyClass as String: kSecAttrKeyClassPrivate,
            kSecAttrKeySizeInBits as String: 2048
        ]
        guard let key = SecKeyCreateWithData(data as CFData, options as CFDictionary, nil),
              SecKeyGetBlockSize(key) == 256 else { throw Failure("speech_key_mismatch") }
        return key
    }
    @MainActor
    static func publicKey(_ device: String) async throws -> String {
        guard let pair = try Pair.load(), pair.deviceId == device else { throw Failure("not_paired") }
        var data = pair.speechPrivateKey
        if data == nil {
            guard pair.syncedSpeech == nil else { throw Failure("speech_key_mismatch") }
            // Generation is the only expensive operation; commit before sending
            // the public key so a lost response can safely retry the same binding.
            let generated = try await Task.detached { try SpeechIdentity.generate() }.value
            try Task.checkCancellation()
            try Pair.editSpeech(device) {
                if $0.speechPrivateKey == nil { $0.speechPrivateKey = generated }
                data = $0.speechPrivateKey
            }
        }
        guard let bytes = data, let key = SecKeyCopyPublicKey(try load(bytes)),
              let encoded = SecKeyCopyExternalRepresentation(key, nil) else { throw Failure("speech_key_mismatch") }
        return (encoded as Data).base64EncodedString() // PKCS#1 RSA public key DER
    }
}

private struct SyncedSpeech: Codable, Equatable {
    let revision: String
    let box: String

    static func parts(_ value: String) throws -> [Data] {
        guard value.utf8.count <= 1071 else { throw Failure("speech_invalid_settings") }
        let fields = try value.split(separator: ".", omittingEmptySubsequences: false).map { field -> Data in
            guard let data = Data(base64Encoded: String(field)), data.base64EncodedString() == String(field)
            else { throw Failure("speech_invalid_settings") }
            return data
        }
        guard fields.count == 4, fields[0].count == 256, fields[1].count == 12,
              (8...512).contains(fields[2].count), fields[3].count == 16 else { throw Failure("speech_invalid_settings") }
        return fields
    }

    // Only the provider handshake may open a box. Keep the original envelope
    // in both the active session and the pairing record.
    func open(_ device: String) throws -> String {
        guard let stored = try Pair.load(), stored.deviceId == device, stored.syncedSpeech == self,
              let privateData = stored.speechPrivateKey else { throw Failure("speech_key_mismatch") }
        let key = try SpeechIdentity.load(privateData)
        let parts = try Self.parts(box)
        guard let unwrapped = SecKeyCreateDecryptedData(key, .rsaEncryptionOAEPSHA256, parts[0] as CFData, nil),
              CFDataGetLength(unwrapped) == 32 else { throw Failure("speech_key_mismatch") }
        let aad = Data(("botmeld-speech-v1:" + device + ":" + revision).utf8)
        let symmetric = SymmetricKey(data: unwrapped as Data)
        guard let nonce = try? AES.GCM.Nonce(data: parts[1]),
              let sealed = try? AES.GCM.SealedBox(nonce: nonce, ciphertext: parts[2], tag: parts[3]),
              let clear = try? AES.GCM.open(sealed, using: symmetric, authenticating: aad),
              let secret = String(data: clear, encoding: .utf8), validSpeechKey(secret)
        else { throw Failure("speech_key_mismatch") }
        return secret
    }
}

private struct Pair: Codable {
    let origin: String
    let instanceId: String
    let deviceId: String
    let token: String
    // The private key stays bound to this pairing even when a user switches
    // routes and removes the encrypted copy. Unpairing deletes the whole record.
    var localSpeechKey: String?
    var speechPrivateKey: Data?
    var syncedSpeech: SyncedSpeech?

    static var key: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: Bundle.main.bundleIdentifier! + ".pairing",
         kSecAttrAccount as String: "current"]
    }
    static func load() throws -> Pair? {
        var query = key
        query[kSecReturnData as String] = true
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = item as? Data,
              let pair = try? JSONDecoder().decode(Pair.self, from: data)
        else { throw Failure("keyring_unavailable") }
        return pair
    }
    func save() throws {
        var query = Self.key
        query[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        query[kSecValueData as String] = try JSONEncoder().encode(self)
        guard SecItemAdd(query as CFDictionary, nil) == errSecSuccess else { throw Failure("keyring_unavailable") }
    }
    // Re-read before each mutation. An in-flight sync cannot overwrite a
    // newly entered local key, and a local edit cannot resurrect a revoked key.
    static func editSpeech(_ device: String, _ change: (inout Pair) -> Void) throws {
        guard var stored = try load(), stored.deviceId == device else { throw Failure("not_paired") }
        let previous = (stored.localSpeechKey, stored.speechPrivateKey, stored.syncedSpeech)
        change(&stored)
        if previous == (stored.localSpeechKey, stored.speechPrivateKey, stored.syncedSpeech) { return }
        let update = [kSecValueData as String: try JSONEncoder().encode(stored)]
        guard SecItemUpdate(Self.key as CFDictionary, update as CFDictionary) == errSecSuccess
        else { throw Failure("keyring_unavailable") }
    }
    static func clear() throws {
        let status = SecItemDelete(key as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw Failure("keyring_unavailable") }
    }
    func draftURL() throws -> URL {
        var folder = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                                  appropriateFor: nil, create: true)
        folder.appendPathComponent("BotMeld", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        var flags = URLResourceValues()
        flags.isExcludedFromBackup = true
        try folder.setResourceValues(flags)
        return folder.appendingPathComponent(deviceId + ".draft")
    }
    func publicInfo(_ device: [String: Any]) -> [String: Any] {
        ["origin": origin, "instanceId": instanceId, "deviceId": deviceId,
         "name": device["name"] as? String ?? "iPhone", "manage": device["manage"] as? Bool ?? false,
         "persistent": true]
    }
}

private typealias ObjectMap = [String: Any]

// Keep preview I/O and base64 conversion off the main actor, including eviction.
private actor PreviewCache {
    static let shared = PreviewCache()

    func perform(_ pair: Pair, kind: String, key: String = "", keys: [String] = [],
                 content: String = "", details: Bool = false, history: Bool = false) throws -> Any {
        let fm = FileManager.default
        let scope = SHA256.hash(data: Data((pair.instanceId + ":" + pair.deviceId).utf8))
            .prefix(12).map { String(format: "%02x", $0) }.joined()
        let root = try fm.url(for: .cachesDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
            .appendingPathComponent(history ? "BotMeldHistory" : "BotMeldPreviews", isDirectory: true)
            .appendingPathComponent(scope, isDirectory: true)
        func valid(_ name: String) -> Bool {
            name.utf8.count == 64 && name.range(of: "^[0-9a-f]{64}$", options: .regularExpression) != nil
        }
        if kind == "write" { try fm.createDirectory(at: root, withIntermediateDirectories: true) }
        let exists = fm.fileExists(atPath: root.path)
        if exists {
            let info = try root.resourceValues(forKeys: [.isDirectoryKey, .isSymbolicLinkKey])
            guard info.isDirectory == true, info.isSymbolicLink != true else { throw Failure("invalid_cache") }
        }
        let limit = 33554432 + 1024
        switch kind {
        case "list":
            var items = [ObjectMap]()
            if exists {
                for child in try fm.contentsOfDirectory(at: root, includingPropertiesForKeys: nil)
                    where valid(child.lastPathComponent) {
                    let info = try child.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey, .contentModificationDateKey])
                    guard info.isRegularFile == true, info.isSymbolicLink != true else { continue }
                    var item: ObjectMap = ["key": child.lastPathComponent, "size": info.fileSize ?? 0,
                                           "at": (info.contentModificationDate?.timeIntervalSince1970 ?? 0) * 1000]
                    if details {
                        let handle = try FileHandle(forReadingFrom: child)
                        defer { try? handle.close() }
                        let prefix = try handle.read(upToCount: 1024) ?? Data()
                        item["header"] = String(decoding: prefix.prefix { $0 != 10 }, as: UTF8.self)
                    }
                    items.append(item)
                }
            }
            return ["directory": root.path, "items": items] as ObjectMap
        case "remove", "forget":
            guard exists else { return NSNull() }
            let names: [String]
            if kind == "forget" {
                names = try fm.contentsOfDirectory(atPath: root.path).filter(valid)
            } else {
                names = keys
            }
            guard names.allSatisfy(valid) else { throw Failure("invalid_cache") }
            for name in names {
                let file = root.appendingPathComponent(name)
                if fm.fileExists(atPath: file.path) {
                    guard try file.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile == true
                    else { throw Failure("invalid_cache") }
                    try fm.removeItem(at: file)
                }
            }
            return NSNull()
        case "write":
            guard valid(key), content.utf8.count <= 44740608,
                  let data = Data(base64Encoded: content), data.count <= limit else { throw Failure("invalid_cache") }
            try data.write(to: root.appendingPathComponent(key), options: [.atomic, .completeFileProtection])
            return NSNull()
        case "read":
            guard valid(key) else { throw Failure("invalid_cache") }
            let file = root.appendingPathComponent(key)
            guard fm.fileExists(atPath: file.path) else { return NSNull() }
            let info = try file.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey])
            guard info.isRegularFile == true, info.isSymbolicLink != true, let size = info.fileSize, size <= limit
            else { return NSNull() }
            let bytes = try Data(contentsOf: file, options: .mappedIfSafe)
            try fm.setAttributes([.modificationDate: Date()], ofItemAtPath: file.path)
            return bytes.base64EncodedString()
        default: throw Failure("invalid_cache")
        }
    }
}
private func validID(_ value: String) -> Bool {
    value.range(of: "^[a-zA-Z0-9_-]{1,100}$", options: .regularExpression) != nil
}
private func validSpeechKey(_ value: String) -> Bool {
    (8...512).contains(value.utf8.count) && value.utf8.allSatisfy { (33...126).contains($0) }
}
private func failureCode(_ error: Error) -> String {
    if let failure = error as? Failure { return failure.code }
    if let urlError = error as? URLError {
        switch urlError.code {
        case .timedOut: return "timeout"
        case .cannotFindHost, .dnsLookupFailed: return "dns_failed"
        case .secureConnectionFailed: return "handshake_failed"
        case .serverCertificateHasBadDate, .serverCertificateUntrusted,
             .serverCertificateHasUnknownRoot, .serverCertificateNotYetValid,
             .clientCertificateRejected, .clientCertificateRequired: return "certificate_invalid"
        default: break
        }
    }
    return "connection_lost"
}

// Network callbacks are serialized on the main queue. TLS uses the system
// trust store. A redirect cannot transfer an invite or a bearer to a new host.
private final class Transport: NSObject, URLSessionWebSocketDelegate, @unchecked Sendable {
    var opened: ((URLSessionWebSocketTask) -> Void)?
    lazy var session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.urlCache = nil
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        return URLSession(configuration: config, delegate: self, delegateQueue: .main)
    }()
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
    func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol proto: String?) {
        opened?(webSocketTask)
    }
    func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask,
                    didCloseWith closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) {}

    func fetch(_ origin: String, _ path: String, _ token: String? = nil, _ body: String? = nil,
               speechPublicKey: String? = nil) async throws -> Any {
        guard let url = URL(string: origin + "/v1/" + path), url.scheme == "https" else { throw Failure("bad_address") }
        var request = URLRequest(url: url, timeoutInterval: url.lastPathComponent == "engine" ? 45 : 30)
        if let token = token { request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization") }
        if let speechPublicKey {
            request.setValue("sync", forHTTPHeaderField: "X-BotMeld-Speech-Key")
            request.setValue(speechPublicKey, forHTTPHeaderField: "X-BotMeld-Speech-Public")
        }
        if let body = body {
            request.httpMethod = "POST"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = Data(body.utf8)
        }
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw Failure("not_botmeld") }
        if http.statusCode == 401 { throw Failure("unauthorized") }
        if http.mimeType != "application/json", [429,502,503,504].contains(http.statusCode) {
            throw Failure("gateway_busy")
        }
        guard http.mimeType == "application/json", data.count <= 32 * 1024 * 1024,
              let value = try? JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed]) else {
            throw Failure("not_botmeld")
        }
        guard (200..<300).contains(http.statusCode) else {
            let code = (value as? ObjectMap)?["error"] as? String ?? ""
            if speechPublicKey != nil {
                if http.statusCode == 403 { throw Failure("device_admin_required") }
                if http.statusCode == 409 && code == "speech_key_mismatch" { throw Failure(code) }
                if code == "speech_disabled" || code == "speech_not_configured" { throw Failure(code) }
                throw Failure("speech_open_failed")
            }
            throw Failure(validID(code) ? code : "connection_lost")
        }
        return value
    }
}

@objc(BotMeldPlugin)
public final class BotMeldPlugin: CAPPlugin, CAPBridgedPlugin, UNUserNotificationCenterDelegate {
    public let identifier = "BotMeldPlugin"
    public let jsName = "BotMeld"
    public let pluginMethods: [CAPPluginMethod] = [CAPPluginMethod(name: "invoke", returnType: CAPPluginReturnPromise)]
    private let network = Transport()
    private var account: Pair?
    private var epoch = 0
    private var pairing = false
    private var sockets = [String: URLSessionWebSocketTask]()
    private var probeRevision = 0
    private var backgrounded = false
    private var keys = [String: String]()
    private var speechSync: (revision: String, request: Task<String, Error>)?
    private var approvedSpeechRevision: String?
    private var speechEpoch = 0
    private var speechRoute = ""
    private var observers: [NSObjectProtocol] = []
    private var motion: CMMotionManager?
    private var gravityRequested = false

    // WKWebView orientation events can require a tap and arrive too late
    // on first launch. Only project the local gravity vector onto the screen.
    private func updateGravity(active: Bool) {
        guard gravityRequested, active else {
            motion?.stopDeviceMotionUpdates()
            return
        }
        let manager = motion ?? CMMotionManager()
        motion = manager
        guard manager.isDeviceMotionAvailable, !manager.isDeviceMotionActive else { return }
        manager.deviceMotionUpdateInterval = 1.0 / 30
        var last: (Double, Double)?
        manager.startDeviceMotionUpdates(to: .main) { [weak self] data, _ in
            guard let self, self.gravityRequested, self.motion?.isDeviceMotionActive == true,
                  let g = data?.gravity else { return }
            if let last, abs(last.0 - g.x) < 0.01, abs(last.1 - g.y) < 0.01 { return }
            last = (g.x, g.y)
            self.frame(["kind":"petGravity", "x":g.x, "y":-g.y])
        }
    }

    static weak var current: BotMeldPlugin?
    static var pending: String?
    static func tapped(_ notification: UNNotification) {
        guard let item = notification.request.content.userInfo["item"] as? String, !item.isEmpty else { return }
        DispatchQueue.main.async {
            if let plugin = current { plugin.frame(["kind":"openInbox", "item":item]) }
            else { pending = item }
        }
    }
    public override func load() {
        Self.current = self
        for state in [UIApplication.didBecomeActiveNotification, UIApplication.willResignActiveNotification] {
            observers.append(NotificationCenter.default.addObserver(forName: state, object: nil, queue: .main) { [weak self] _ in
                self?.updateGravity(active: state == UIApplication.didBecomeActiveNotification)
            })
        }
        UNUserNotificationCenter.current().delegate = self
        if let item = Self.pending { Self.pending = nil; frame(["kind":"openInbox", "item":item]) }
        network.opened = { [weak self] task in
            guard let self = self, let name = self.sockets.first(where: { $0.value === task })?.key,
                  let key = self.keys[name] else { return }
            self.frame(["kind":"socket", "state":"ready", "key":key, "name":name])
            if name == "events" { self.checkStream(task, key: key) }
        }
        observers.append(NotificationCenter.default.addObserver(forName: UIApplication.didReceiveMemoryWarningNotification,
            object: nil, queue: .main) { [weak self] _ in self?.frame(["kind":"memoryWarning"]) })
        for state in [UIScene.didEnterBackgroundNotification, UIScene.willEnterForegroundNotification] {
            observers.append(NotificationCenter.default.addObserver(forName: state, object: nil, queue: .main) { [weak self] _ in
                let active = state == UIScene.willEnterForegroundNotification
                guard let self = self else { return }
                self.backgrounded = !active
                self.probeRevision += 1
                self.frame(["kind":"lifecycle", "active":active])
                if !active {
                    self.stop("speech")
                } else if let task = self.sockets["events"], let key = self.keys["events"] {
                    self.checkStream(task, key: key, immediate: true)
                }
            })
        }
    }
    deinit {
        motion?.stopDeviceMotionUpdates()
        for observer in observers { NotificationCenter.default.removeObserver(observer) }
        network.session.invalidateAndCancel()
    }
    private func frame(_ data: ObjectMap) {
        notifyListeners("frame", data: data, retainUntilConsumed: data["kind"] as? String == "openInbox")
    }
    public func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                       withCompletionHandler completionHandler: @escaping () -> Void) {
        Self.tapped(response.notification)
        completionHandler()
    }
    public func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                       withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner, .sound, .list])
    }
    private func stop(_ name: String) {
        if name == "events" { probeRevision += 1 }
        if name == "speech" { speechRoute = "" }
        keys.removeValue(forKey: name)
        sockets.removeValue(forKey: name)?.cancel(with: .goingAway, reason: nil)
    }
    private func releaseSyncedSpeech() {
        speechEpoch += 1
        approvedSpeechRevision = nil
        speechSync?.request.cancel()
        speechSync = nil
        account?.syncedSpeech = nil
        if speechRoute == "synced", let key = keys["speech"] {
            closeStream("speech", key: key, error: Failure("speech_cancelled"))
        }
    }
    private func forgetSyncedSpeech() throws {
        releaseSyncedSpeech()
        if let device = account?.deviceId {
            try Pair.editSpeech(device) { $0.syncedSpeech = nil }
        } else if let stored = try Pair.load(), stored.syncedSpeech != nil {
            // The initial restore itself may have been rejected.
            try Pair.editSpeech(stored.deviceId) { $0.syncedSpeech = nil }
        }
    }
    // Prewarming and pressing the microphone may overlap. Only the request
    // for the current pairing, permission and settings revision can fill the cache.
    @MainActor
    private func syncSpeech(_ pair: Pair, revision: String) async throws -> Bool {
        guard validID(revision) else { throw Failure("speech_invalid_settings") }
        if account?.syncedSpeech?.revision == revision { return true }
        if speechSync?.revision != revision {
            let approved = approvedSpeechRevision == revision
            releaseSyncedSpeech()
            guard let stored = try Pair.load(), stored.deviceId == pair.deviceId else { throw Failure("not_paired") }
            if let cached = stored.syncedSpeech {
                guard stored.speechPrivateKey != nil else { throw Failure("speech_key_mismatch") }
                if approved && cached.revision == revision {
                    _ = try SyncedSpeech.parts(cached.box)
                    account?.syncedSpeech = cached
                    return true
                }
                if cached.revision != revision {
                    try Pair.editSpeech(pair.deviceId) { $0.syncedSpeech = nil }
                }
            }
            let request = Task { [network, origin = pair.origin, token = pair.token, device = pair.deviceId] () async throws -> String in
                let publicKey = try await SpeechIdentity.publicKey(device)
                try Task.checkCancellation()
                let response = try await network.fetch(origin, "speech-key", token, speechPublicKey: publicKey)
                guard let result = response as? ObjectMap, result.count == 2, let box = result["box"] as? String,
                      result["revision"] as? String == revision
                else { throw Failure("speech_invalid_settings") }
                _ = try SyncedSpeech.parts(box)
                return box
            }
            speechSync = (revision, request)
        }
        guard let request = speechSync?.request else { throw Failure("speech_cancelled") }
        let expected = speechEpoch
        defer { if expected == speechEpoch { speechSync = nil } }
        let box: String
        do { box = try await request.value }
        catch {
            if expected == speechEpoch && ["device_admin_required", "speech_disabled", "speech_not_configured",
                                           "speech_key_mismatch"].contains(failureCode(error)) {
                try forgetSyncedSpeech()
            }
            throw error
        }
        guard expected == speechEpoch, account?.deviceId == pair.deviceId else { throw Failure("speech_cancelled") }
        let current = SyncedSpeech(revision: revision, box: box)
        try Pair.editSpeech(pair.deviceId) { $0.syncedSpeech = current }
        account?.syncedSpeech = current
        return true
    }
    // A VPN route change may leave an old TCP stream open without a close frame.
    // A suspended timer or late pong cannot retire a newer foreground probe.
    private func checkStream(_ task: URLSessionWebSocketTask, key: String, immediate: Bool = false) {
        guard !backgrounded else { return }
        probeRevision += 1
        let revision = probeRevision
        DispatchQueue.main.asyncAfter(deadline: .now() + (immediate ? 0 : 20)) { [weak self, weak task] in
            guard let self = self, let task = task, self.probeRevision == revision,
                  self.sockets["events"] === task else { return }
            DispatchQueue.main.asyncAfter(deadline: .now() + (immediate ? 5 : 20)) { [weak self, weak task] in
                guard let self = self, let task = task, self.probeRevision == revision,
                      self.sockets["events"] === task else { return }
                self.closeStream("events", key: key, error: nil)
            }
            task.sendPing { [weak self, weak task] error in
                DispatchQueue.main.async {
                    guard let self = self, let task = task, self.probeRevision == revision,
                          self.sockets["events"] === task else { return }
                    if let error = error { self.closeStream("events", key: key, error: error) }
                    else { self.checkStream(task, key: key) }
                }
            }
        }
    }
    private func closeStream(_ name: String, key: String, error: Error?) {
        // A lost event stream does not revoke authorization or interrupt
        // dictation on the independent provider connection.
        stop(name)
        frame(["kind":"socket","state":"closed","key":key,"name":name,
               "error":error.map(failureCode) ?? "stream_lost"])
    }
    private func receive(_ task: URLSessionWebSocketTask, name: String, key: String) {
        task.receive { [weak self, weak task] result in
            DispatchQueue.main.async {
                guard let self = self, let task = task, self.sockets[name] === task else { return }
                if case .success(.string(let text)) = result {
                    // Never bridge an echoed credential, including in provider diagnostics.
                    if name == "speech", let secret = task.originalRequest?.value(forHTTPHeaderField: "X-Api-Key"),
                       text.contains(secret) {
                        self.closeStream(name, key: key, error: Failure("speech_provider"))
                        return
                    }
                    self.frame(["kind":"socket","state":"data","key":key,"name":name,"text":text])
                    self.receive(task, name: name, key: key)
                } else if case .failure(let error) = result {
                    self.closeStream(name, key: key, error: error)
                } else { self.closeStream(name, key: key, error: nil) }
            }
        }
    }
    private func socket(_ pair: Pair, name: String, path: String, key: String, route: String = "") throws {
        guard validID(key) else { throw Failure("invalid_cursor") }
        var request: URLRequest
        switch route {
        case "", "relay":
            guard let url = URL(string: "wss" + String(pair.origin.dropFirst(5)) + "/v1/" + path)
            else { throw Failure("invalid_cursor") }
            request = URLRequest(url: url, timeoutInterval: 15)
            request.setValue("Bearer " + pair.token, forHTTPHeaderField: "Authorization")
        case "synced", "local":
            guard name == "speech" else { throw Failure("invalid_route") }
            let value: String?
            if route == "local" { value = pair.localSpeechKey }
            else { value = try pair.syncedSpeech?.open(pair.deviceId) }
            guard let secret = value, validSpeechKey(secret) else { throw Failure("speech_not_configured") }
            let url = URL(string: "wss://openspeech.bytedance.com/api/v3/speech-to-text/realtime")!
            request = URLRequest(url: url, timeoutInterval: 10)
            request.setValue(secret, forHTTPHeaderField: "X-Api-Key")
        default: throw Failure("invalid_route")
        }
        stop(name)
        if name == "speech" { speechRoute = route }
        let task = network.session.webSocketTask(with: request)
        task.maximumMessageSize = route == "synced" || route == "local" ? 256 * 1024 : 8 * 1024 * 1024
        sockets[name] = task
        keys[name] = key
        task.resume()
        receive(task, name: name, key: key)
    }

    @objc public func invoke(_ call: CAPPluginCall) {
        Task { @MainActor in
            let generation = self.epoch
            do {
                let data = try await self.handle(call)
                call.resolve(["data":data])
            } catch {
                let code = failureCode(error)
                if generation == self.epoch && code == "unauthorized" {
                    do { try self.forgetSyncedSpeech() }
                    catch { call.reject(failureCode(error)); return }
                }
                call.reject(code)
            }
        }
    }

    @MainActor
    private func handle(_ call: CAPPluginCall) async throws -> Any {
        let action = call.getString("action") ?? ""
        let generation = epoch
        func text(_ key: String) -> String { call.getString(key) ?? "" }
        switch action {
        case "petGravity":
            gravityRequested = call.getBool("enabled") == true
            updateGravity(active: UIApplication.shared.applicationState == .active)
            return motion?.isDeviceMotionAvailable ?? true
        case "iosCatalog":
            // No account, credentials, redirect or client-selected destination.
            guard let installed = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String,
                  let url = URL(string: "https://raw.githubusercontent.com/YYYYYangjijjia/BotMeld/ios-catalog/source.json")
            else { throw Failure("invalid_catalog") }
            let request = URLRequest(url: url, timeoutInterval: 12)
            let (bytes, response) = try await network.session.bytes(for: request)
            guard let http = response as? HTTPURLResponse, http.statusCode == 200 else { throw Failure("invalid_catalog") }
            var body = Data()
            for try await byte in bytes {
                guard body.count < 4194304 else { throw Failure("invalid_catalog") }
                body.append(byte)
            }
            let catalog = try JSONSerialization.jsonObject(with: body)
            return ["installed": installed, "catalog": catalog] as ObjectMap
        case "pageBackground":
            // Keep the surface behind WebKit's tiles in sync with the in-app
            // palette, which can be different from the system appearance.
            guard let color = UIColor.capacitor.color(fromHex: text("color")),
                  let view = bridge?.webView as? BotMeldWebView else { throw Failure("invalid_background") }
            switch text("appearance") {
            case "dark": view.pageStyle = .dark
            case "light": view.pageStyle = .light
            default: view.pageStyle = .unspecified
            }
            view.backgroundColor = color
            view.scrollView.backgroundColor = color
            view.underPageBackgroundColor = color
            return NSNull()
        case "haptic":
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
            return NSNull()
        case "restore", "pair":
            guard !pairing else { throw Failure("pairing_busy") }
            let create = action == "pair"
            pairing = true
            defer { pairing = false }
            var old = try Pair.load()
            // Never activate a stored copy before fresh authorization.
            old?.speechPrivateKey = nil
            old?.syncedSpeech = nil
            if create && old != nil { throw Failure("already_paired") }
            if !create && old == nil { return NSNull() }
            let origin = old?.origin ?? text("origin")
            let instance = old?.instanceId ?? text("instanceId")
            guard let parts = URLComponents(string: origin), parts.scheme == "https", parts.host?.isEmpty == false,
                  parts.user == nil, parts.password == nil, parts.query == nil, parts.fragment == nil,
                  parts.percentEncodedPath.range(of: "^[/a-zA-Z0-9._-]*$", options: .regularExpression) != nil,
                  !origin.contains("\\") else { throw Failure("bad_address") }
            guard let who = try await network.fetch(origin, "identity") as? ObjectMap,
                  who["instanceId"] as? String == instance else { throw Failure("different_server") }
            guard who["protocol"] as? Int == 1 else { throw Failure("unsupported_version") }
            let pair: Pair
            let device: ObjectMap
            if let old = old {
                guard let result = try await network.fetch(origin, "devices", old.token) as? ObjectMap,
                      result["instanceId"] as? String == instance, let me = result["self"] as? ObjectMap,
                      me["id"] as? String == old.deviceId else { throw Failure("different_server") }
                pair = old
                device = (result["devices"] as? [ObjectMap])?.first { $0["id"] as? String == old.deviceId } ?? me
            } else {
                let entry: ObjectMap = ["instanceId":instance, "protocol":1, "inviteId":text("inviteId"),
                                        "code":text("code"), "name":text("name"), "platform":"ios"]
                let data = try JSONSerialization.data(withJSONObject: entry)
                guard let result = try await network.fetch(origin, "pair", nil, String(decoding:data, as:UTF8.self)) as? ObjectMap,
                      result["instanceId"] as? String == instance, result["protocol"] as? Int == 1,
                      let token = result["token"] as? String, validID(token),
                      let me = result["device"] as? ObjectMap, let id = me["id"] as? String, validID(id)
                else { throw Failure("invalid_pairing") }
                pair = Pair(origin: origin, instanceId: instance, deviceId: id, token: token)
                device = me
                try pair.save()
            }
            guard generation == epoch else { throw Failure("not_paired") }
            if account?.deviceId != pair.deviceId { releaseSyncedSpeech() }
            let active = account?.syncedSpeech
            account = pair
            account?.syncedSpeech = active
            if device["manage"] as? Bool != true { try forgetSyncedSpeech() }
            return pair.publicInfo(device)
        case "forget":
            guard !pairing else { throw Failure("pairing_busy") }
            pairing = true
            defer { pairing = false }
            epoch += 1
            stop("events"); stop("speech")
            releaseSyncedSpeech()
            account = nil
            if let pair = try Pair.load() {
                _ = try? await PreviewCache.shared.perform(pair, kind: "forget")
                _ = try? await PreviewCache.shared.perform(pair, kind: "forget", history: true)
                let path = try pair.draftURL()
                if FileManager.default.fileExists(atPath: path.path) { try FileManager.default.removeItem(at: path) }
            }
            try Pair.clear()
            UNUserNotificationCenter.current().removeAllDeliveredNotifications()
            return NSNull()
        case "permission", "notify":
            let center = UNUserNotificationCenter.current()
            if call.getBool("ask") == true { _ = try await center.requestAuthorization(options: [.alert,.sound]) }
            let settings = await center.notificationSettings()
            let status = settings.authorizationStatus
            if action == "permission" {
                if status == .notDetermined { return "ask" }
                return status == .denied ? "denied" : "granted"
            }
            guard status == .authorized || status == .provisional || status == .ephemeral else { return false }
            let content = UNMutableNotificationContent()
            content.title = "BotMeld"
            content.body = String(text("body").prefix(220))
            content.sound = .default
            let item = text("item")
            if !item.isEmpty { content.userInfo = ["item":item] }
            try await center.add(UNNotificationRequest(identifier:item.isEmpty ? UUID().uuidString : item, content:content, trigger:nil))
            return true
        case "dismiss":
            UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers:[text("item")])
            return NSNull()
        case "copy":
            UIPasteboard.general.string = text("text")
            return NSNull()
        case "external":
            guard let url = URL(string:text("url")), ["https","http"].contains(url.scheme ?? ""), url.host != nil,
                  url.user == nil, url.password == nil else { throw Failure("bad_address") }
            guard await UIApplication.shared.open(url) else { throw Failure("bad_address") }
            return NSNull()
        case "stop":
            let name = text("name")
            if text("key").isEmpty || keys[name] == text("key") { stop(name) }
            return NSNull()
        default: break
        }
        guard let pair = account else { throw Failure("not_paired") }
        switch action {
        case "previewCache", "historyCache":
            let history = action == "historyCache"
            if history && (pair.deviceId != text("deviceId") || pair.instanceId != text("instanceId")) {
                throw Failure("not_paired")
            }
            let output = try await PreviewCache.shared.perform(pair, kind: text("kind"), key: text("key"),
                keys: call.getArray("keys", String.self) ?? [], content: text("content"),
                details: !history && call.getBool("details") == true, history: history)
            guard generation == epoch else { throw Failure("not_paired") }
            return output
        case "savePhoto", "saveFile", "shareImage":
            let name = text("name"), content = text("content")
            guard !name.isEmpty, !name.hasPrefix("."), !name.contains("/"), !name.contains("\\"),
                  name.utf8.count <= 255, name.rangeOfCharacter(from: .controlCharacters) == nil,
                  content.utf8.count <= 44739244, let bytes = Data(base64Encoded: content),
                  bytes.count <= 33554432, UIApplication.shared.applicationState == .active
            else { throw Failure("save_failed") }
            if action == "savePhoto" {
                let access = await PHPhotoLibrary.requestAuthorization(for: .addOnly)
                guard access == .authorized || access == .limited else { throw Failure("photo_denied") }
                guard generation == epoch else { throw Failure("not_paired") }
                do {
                    try await PHPhotoLibrary.shared().performChanges {
                        let options = PHAssetResourceCreationOptions()
                        options.originalFilename = name
                        PHAssetCreationRequest.forAsset().addResource(with: .photo, data: bytes, options: options)
                    }
                } catch { throw Failure("save_failed") }
                return true
            }
            guard let controller = bridge?.viewController, controller.presentedViewController == nil
            else { throw Failure("save_failed") }
            var folder: URL?
            defer { if let folder = folder { try? FileManager.default.removeItem(at: folder) } }
            let item: Any
            if action == "shareImage" {
                // Advertise an image to messaging apps, not a generic file.
                guard let image = UIImage(data: bytes) else { throw Failure("save_failed") }
                item = image
            } else {
                let temp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
                try FileManager.default.createDirectory(at: temp, withIntermediateDirectories: false)
                folder = temp
                let file = temp.appendingPathComponent(name)
                try bytes.write(to: file, options: [.atomic, .completeFileProtection])
                item = file
            }
            let share = UIActivityViewController(activityItems: [item], applicationActivities: nil)
            if let popover = share.popoverPresentationController {
                popover.sourceView = controller.view
                popover.sourceRect = CGRect(x: controller.view.bounds.midX, y: controller.view.bounds.midY, width: 1, height: 1)
            }
            return try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Bool, Error>) in
                share.completionWithItemsHandler = { _, completed, _, error in
                    if error != nil { continuation.resume(throwing: Failure("save_failed")) }
                    else { continuation.resume(returning: completed) }
                }
                controller.present(share, animated: true)
            }
        case "drafts":
            let file = try pair.draftURL()
            if let data = call.getString("contents") {
                guard pair.deviceId == text("deviceId"), data.utf8.count <= 16000000 else { throw Failure("invalid_drafts") }
                try Data(data.utf8).write(to:file, options:[.atomic, .completeFileProtection])
                return NSNull()
            }
            if !FileManager.default.fileExists(atPath:file.path) { return "" }
            return try String(contentsOf:file, encoding:.utf8)
        case "api":
            let path = text("path")
            guard let base = path.split(separator:"?").first, !base.contains(".."),
                  String(base).range(of:"^[a-z-]+(/[a-z-]+)?$",options:.regularExpression) != nil,
                  !["pair","identity","events","speech-key"].contains(String(base)), !path.contains("#"), !path.contains("\\")
            else { throw Failure("invalid_route") }
            let speechGeneration = speechEpoch
            let response = try await network.fetch(pair.origin, path, pair.token, call.getString("body"))
            guard generation == epoch else { throw Failure("not_paired") }
            if let result = response as? ObjectMap {
                if base == "devices", let device = result["self"] as? ObjectMap, device["manage"] as? Bool == false {
                    try forgetSyncedSpeech()
                }
                if base == "speech" {
                    if result["manage"] as? Bool != true || result["enabled"] as? Bool != true ||
                       result["syncAvailable"] as? Bool != true {
                        try forgetSyncedSpeech()
                    } else if speechGeneration == speechEpoch, let revision = result["revision"] as? String {
                        if let active = account?.syncedSpeech?.revision ?? speechSync?.revision, active != revision {
                            try forgetSyncedSpeech()
                        }
                        approvedSpeechRevision = revision
                    }
                }
            }
            return response
        case "replay":
            guard let after = Int(text("after")), after >= 0,
                  let task = sockets["events"], keys["events"] == text("key") else { throw Failure("stream_lost") }
            let response = try await network.fetch(pair.origin, "events?after=" + String(after) + "&limit=64", pair.token)
            guard generation == epoch, sockets["events"] === task else { throw Failure("stream_lost") }
            return response
        case "watch":
            let after = text("after"), session = text("session")
            guard Int(after) != nil, session.isEmpty || validID(session) else { throw Failure("invalid_cursor") }
            try socket(pair, name:"events", path:"events?after=" + after + (session.isEmpty ? "" : "&watch=" + session), key:text("key"))
        case "speechKey":
            guard pair.deviceId == text("deviceId") else { throw Failure("not_paired") }
            switch text("op") {
            case "has": return pair.localSpeechKey != nil
            case "hasSynced":
                guard let stored = try Pair.load(), stored.deviceId == pair.deviceId,
                      stored.speechPrivateKey != nil, let cached = stored.syncedSpeech,
                      validID(cached.revision), cached.revision == text("revision") else { return false }
                _ = try SyncedSpeech.parts(cached.box)
                return true
            case "save", "clear":
                guard !pairing else { throw Failure("pairing_busy") }
                let value = text("op") == "save" ? text("apiKey") : nil
                if let value, !validSpeechKey(value) { throw Failure("speech_invalid_settings") }
                try Pair.editSpeech(pair.deviceId) { $0.localSpeechKey = value }
                account?.localSpeechKey = value
                if speechRoute == "local", let key = keys["speech"] {
                    closeStream("speech", key: key, error: Failure("speech_cancelled"))
                }
                return value != nil
            case "forget":
                try forgetSyncedSpeech()
                return true
            case "sync":
                return try await syncSpeech(pair, revision: text("revision"))
            default: throw Failure("invalid_route")
            }
        case "speech":
            try socket(pair, name:"speech", path:"speech", key:text("key"), route:text("route"))
        case "audio":
            guard let task = sockets["speech"], keys["speech"] == text("key") else { throw Failure("speech_cancelled") }
            if speechRoute != "local" && speechRoute != "synced",
               let data = Data(base64Encoded:text("bytes")), !data.isEmpty, data.count <= 3200 {
                try await task.send(.data(data))
            } else if let line = call.getString("line"), !line.isEmpty, line.utf8.count <= 131072 {
                try await task.send(.string(line))
            }
            else { throw Failure("speech_protocol") }
        default: throw Failure("invalid_route")
        }
        return NSNull()
    }
}
