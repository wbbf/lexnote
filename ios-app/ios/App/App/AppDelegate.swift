import UIKit
import Capacitor
import LocalAuthentication
import Security
import UserNotifications

// 렉스노트 아이폰·아이패드 앱
// 화면은 휴대폰 웹앱(mobile/app)을 앱 안에 담은 것(public 폴더). 아이폰 기능은 아래 LexNativePlugin이 맡고,
// 웹 쪽 다리는 public/native.js(원본 mobile/ios/native.js)다. 둘을 같이 고친다.

@UIApplicationMain
class AppDelegate: UIResponder, UIApplicationDelegate {

    var window: UIWindow?
    private var shield: UIView?

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        return true
    }

    // 앱 전환 화면(최근 앱 목록)에 사건 내용이 비치지 않게 가린다
    func applicationWillResignActive(_ application: UIApplication) {
        guard let win = window, shield == nil else { return }
        let v = UIVisualEffectView(effect: UIBlurEffect(style: .systemMaterial))
        v.frame = win.bounds
        v.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        let label = UILabel()
        label.text = "렉스노트"
        label.font = .systemFont(ofSize: 28, weight: .bold)
        label.textColor = .secondaryLabel
        label.translatesAutoresizingMaskIntoConstraints = false
        v.contentView.addSubview(label)
        NSLayoutConstraint.activate([
            label.centerXAnchor.constraint(equalTo: v.contentView.centerXAnchor),
            label.centerYAnchor.constraint(equalTo: v.contentView.centerYAnchor),
        ])
        win.addSubview(v)
        shield = v
    }

    func applicationDidBecomeActive(_ application: UIApplication) {
        shield?.removeFromSuperview()
        shield = nil
    }

    func application(_ app: UIApplication, open url: URL, options: [UIApplication.OpenURLOptionsKey: Any] = [:]) -> Bool {
        return ApplicationDelegateProxy.shared.application(app, open: url, options: options)
    }

    func application(_ application: UIApplication, continue userActivity: NSUserActivity, restorationHandler: @escaping ([UIUserActivityRestoring]?) -> Void) -> Bool {
        return ApplicationDelegateProxy.shared.application(application, continue: userActivity, restorationHandler: restorationHandler)
    }
}

// Main.storyboard가 이 화면을 쓴다(앱 안 플러그인을 여기서 등록)
class LexBridgeViewController: CAPBridgeViewController {
    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(LexNativePlugin())
    }
}

@objc(LexNativePlugin)
public class LexNativePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "LexNativePlugin"
    public let jsName = "LexNative"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "http", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "bioSave", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "bioLoad", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "share", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "notifyPermission", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "notifySchedule", returnType: CAPPluginReturnPromise),
    ]

    private static let relayHost = "lexnote.co.kr"
    private static let bioService = "kr.co.lexnote.bio"
    private static let notePrefix = "lex."

    private lazy var session: URLSession = {
        let c = URLSessionConfiguration.ephemeral          // 쿠키·캐시를 남기지 않는다
        c.requestCachePolicy = .reloadIgnoringLocalCacheData
        c.timeoutIntervalForRequest = 30
        return URLSession(configuration: c)
    }()

    // MARK: 중계(https://lexnote.co.kr 만)
    @objc func http(_ call: CAPPluginCall) {
        guard let s = call.getString("url"), let url = URL(string: s), url.scheme == "https", url.host == Self.relayHost else {
            call.reject("허용하지 않는 주소", "BADURL")
            return
        }
        var req = URLRequest(url: url)
        req.httpMethod = call.getString("method") ?? "GET"
        if let headers = call.getObject("headers") {
            for (k, v) in headers {
                if let value = v as? String { req.setValue(value, forHTTPHeaderField: k) }
            }
        }
        if let body = call.getString("body") { req.httpBody = Data(body.utf8) }
        session.dataTask(with: req) { data, resp, err in
            if let err = err {
                call.reject(err.localizedDescription, "NETWORK")
                return
            }
            let status = (resp as? HTTPURLResponse)?.statusCode ?? 0
            let text = data.flatMap { String(data: $0, encoding: .utf8) } ?? ""
            call.resolve(["status": status, "body": text])
        }.resume()
    }

    // MARK: Face ID·Touch ID — 비밀 값을 생체 인증으로 잠근 키체인에 둔다(이 기기에서만, 생체 정보가 바뀌면 못 씀)
    private func bioQuery(_ id: String) -> [String: Any] {
        return [kSecClass as String: kSecClassGenericPassword,
                kSecAttrService as String: Self.bioService,
                kSecAttrAccount as String: id]
    }

    @objc func bioSave(_ call: CAPPluginCall) {
        guard let id = call.getString("id"), let secret = call.getString("secret"), !id.isEmpty, !secret.isEmpty else {
            call.reject("값이 없습니다", "ARG")
            return
        }
        let ctx = LAContext()
        var policyErr: NSError?
        guard ctx.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &policyErr) else {
            call.reject("생체 인증을 쓸 수 없습니다", "NOBIO")
            return
        }
        ctx.evaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, localizedReason: call.getString("reason") ?? "렉스노트 잠금") { ok, err in
            guard ok else {
                let code = (err as? LAError)?.code
                call.reject("취소", (code == .userCancel || code == .appCancel || code == .systemCancel || code == .userFallback) ? "CANCEL" : "FAIL")
                return
            }
            var acErr: Unmanaged<CFError>?
            guard let access = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly,
                                                               .biometryCurrentSet, &acErr) else {
                call.reject("키체인 설정 실패", "FAIL")
                return
            }
            let q = self.bioQuery(id)
            SecItemDelete(q as CFDictionary)
            var add = q
            add[kSecValueData as String] = Data(secret.utf8)
            add[kSecAttrAccessControl as String] = access
            add[kSecUseAuthenticationContext as String] = ctx
            let st = SecItemAdd(add as CFDictionary, nil)
            if st == errSecSuccess { call.resolve() } else { call.reject("키체인 저장 실패 \(st)", "FAIL") }
        }
    }

    @objc func bioLoad(_ call: CAPPluginCall) {
        guard let id = call.getString("id"), !id.isEmpty else {
            call.reject("값이 없습니다", "ARG")
            return
        }
        let ctx = LAContext()
        ctx.localizedReason = call.getString("reason") ?? "렉스노트 잠금 열기"
        var q = bioQuery(id)
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        q[kSecUseAuthenticationContext as String] = ctx
        DispatchQueue.global(qos: .userInitiated).async {
            var out: CFTypeRef?
            let st = SecItemCopyMatching(q as CFDictionary, &out)
            switch st {
            case errSecSuccess:
                if let d = out as? Data, let s = String(data: d, encoding: .utf8) { call.resolve(["secret": s]) } else { call.reject("값이 깨졌습니다", "FAIL") }
            case errSecUserCanceled:
                call.reject("취소", "CANCEL")
            case errSecItemNotFound:
                call.reject("열쇠 없음", "NOTFOUND")
            default:
                call.reject("Face ID 실패 \(st)", "FAIL")
            }
        }
    }

    // MARK: 공유 창(비용 안내 그림·글 → 카카오톡 등)
    @objc func share(_ call: CAPPluginCall) {
        var items: [Any] = []
        var tmp: URL?
        if let b64 = call.getString("data"), let data = Data(base64Encoded: b64) {
            let raw = call.getString("name") ?? "lexnote.jpg"
            let name = raw.components(separatedBy: CharacterSet(charactersIn: "/\\:")).joined(separator: "_")
            let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
            do {
                try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
                let url = dir.appendingPathComponent(name.isEmpty ? "lexnote.jpg" : name)
                try data.write(to: url, options: [.atomic, .completeFileProtection])
                items.append(url)
                tmp = dir
            } catch {
                call.reject("파일을 만들지 못했습니다", "FAIL")
                return
            }
        }
        if let text = call.getString("text"), !text.isEmpty { items.append(text) }
        if items.isEmpty {
            call.reject("보낼 것이 없습니다", "ARG")
            return
        }
        DispatchQueue.main.async {
            guard let vc = self.bridge?.viewController else {
                call.reject("화면이 없습니다", "FAIL")
                return
            }
            let av = UIActivityViewController(activityItems: items, applicationActivities: nil)
            if let pop = av.popoverPresentationController {           // 아이패드
                pop.sourceView = vc.view
                pop.sourceRect = CGRect(x: vc.view.bounds.midX, y: vc.view.bounds.maxY - 80, width: 1, height: 1)
                pop.permittedArrowDirections = []
            }
            av.completionWithItemsHandler = { _, completed, _, _ in
                if let dir = tmp { try? FileManager.default.removeItem(at: dir) }
                call.resolve(["completed": completed])
            }
            vc.present(av, animated: true)
        }
    }

    // MARK: 기일·기한 알림(이 기기 안에서만 예약 — 내용은 건수뿐)
    @objc func notifyPermission(_ call: CAPPluginCall) {
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) { granted, _ in
            call.resolve(["granted": granted])
        }
    }

    @objc func notifySchedule(_ call: CAPPluginCall) {
        let items = (call.getArray("items") ?? []).compactMap { $0 as? JSObject }
        let center = UNUserNotificationCenter.current()
        center.getPendingNotificationRequests { pending in
            let old = pending.map { $0.identifier }.filter { $0.hasPrefix(Self.notePrefix) }
            center.removePendingNotificationRequests(withIdentifiers: old)
            let now = Date()
            var added = 0
            for it in items.prefix(60) {
                guard let id = it["id"] as? String, id.hasPrefix(Self.notePrefix),
                      let ms = (it["at"] as? NSNumber)?.doubleValue else { continue }
                let when = Date(timeIntervalSince1970: ms / 1000)
                if when <= now { continue }
                let content = UNMutableNotificationContent()
                content.title = (it["title"] as? String) ?? "렉스노트"
                content.body = (it["body"] as? String) ?? ""
                content.sound = .default
                let comps = Calendar.current.dateComponents([.year, .month, .day, .hour, .minute], from: when)
                let trigger = UNCalendarNotificationTrigger(dateMatching: comps, repeats: false)
                center.add(UNNotificationRequest(identifier: id, content: content, trigger: trigger))
                added += 1
            }
            call.resolve(["scheduled": added])
        }
    }
}
