import Capacitor
import Foundation
import Security

/// 秘密の保存（v0.39.0）：Claude の API キーなどを iPad のキーチェーンに暗号化して置く（src/local/runtime.js の ctx.secrets が呼ぶ）。
/// この iPad だけで使い、iCloud のキーチェーンやバックアップでほかの端末へは移さない（ThisDeviceOnly）
@objc(SecretStorePlugin)
public class SecretStorePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "SecretStorePlugin"
    public let jsName = "SecretStore"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "get", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "set", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "remove", returnType: CAPPluginReturnPromise)
    ]
    private let service = "com.palettenote.secrets"

    private func query(_ key: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: key]
    }

    private func name(_ call: CAPPluginCall) -> String? {
        guard let key = call.getString("key"), !key.isEmpty, key.count <= 100 else {
            call.reject("鍵の名前が不正です")
            return nil
        }
        return key
    }

    /// get({key}) → {value}（なければ value は null）
    @objc func get(_ call: CAPPluginCall) {
        guard let key = name(call) else { return }
        var q = query(key)
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: AnyObject?
        let status = SecItemCopyMatching(q as CFDictionary, &out)
        if status == errSecItemNotFound { return call.resolve(["value": NSNull()]) }
        guard status == errSecSuccess, let data = out as? Data, let value = String(data: data, encoding: .utf8) else {
            return call.reject("キーチェーンを読めませんでした（\(status)）")
        }
        call.resolve(["value": value])
    }

    /// set({key, value})：同じ名前があれば置き換える
    @objc func set(_ call: CAPPluginCall) {
        guard let key = name(call) else { return }
        guard let value = call.getString("value"), value.utf8.count <= 64 * 1024 else {
            return call.reject("保存する中身が不正です")
        }
        SecItemDelete(query(key) as CFDictionary)
        var q = query(key)
        q[kSecValueData as String] = Data(value.utf8)
        q[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let status = SecItemAdd(q as CFDictionary, nil)
        if status != errSecSuccess { return call.reject("キーチェーンに保存できませんでした（\(status)）") }
        call.resolve(["ok": true])
    }

    /// remove({key})
    @objc func remove(_ call: CAPPluginCall) {
        guard let key = name(call) else { return }
        let status = SecItemDelete(query(key) as CFDictionary)
        if status != errSecSuccess && status != errSecItemNotFound {
            return call.reject("キーチェーンから消せませんでした（\(status)）")
        }
        call.resolve(["ok": true])
    }
}
