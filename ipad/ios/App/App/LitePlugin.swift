import Capacitor
import StoreKit
import UIKit

/// ライトの購入（docs/PLAN.md「ライト」）：App Store とのやりとり（StoreKit 2）。src/local/lite-ipad.js が呼ぶ。
/// 取引の番号だけを渡し、本物かどうかはサーバーが Apple に確かめる（server/plan-worker/src/apple.js）。
/// 取引は、サーバーに届いたあとの finish まで済ませない（届かなければ、次に開いたときに pending でまた出る）
@objc(LitePlugin)
public class LitePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "LitePlugin"
    public let jsName = "Lite"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "price", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "buy", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "restore", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "pending", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "finish", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "manage", returnType: CAPPluginReturnPromise)
    ]
    private var updates: Task<Void, Never>?

    /// 購入の画面の外で届いた取引（更新・保護者の承認）を知らせる
    override public func load() {
        updates = Task { [weak self] in
            for await _ in Transaction.updates {
                self?.notifyListeners("transaction", data: [:], retainUntilConsumed: true)
            }
        }
    }

    deinit { updates?.cancel() }

    private func product(_ call: CAPPluginCall) async throws -> Product? {
        guard let id = call.getString("product") else { return nil }
        return try await Product.products(for: [id]).first
    }

    /// price({product}) → {price}：App Store が返す値段（¥350 など）。商品がなければ null
    @objc func price(_ call: CAPPluginCall) {
        Task {
            do {
                let p = AppStore.canMakePayments ? try await product(call) : nil
                call.resolve(["price": p.map { $0.displayPrice as Any } ?? NSNull()])
            } catch {
                call.reject(error.localizedDescription)
            }
        }
    }

    /// buy({product, token}) → {state, transaction}。token：申し込むアカウントの番号（appAccountToken）
    @objc func buy(_ call: CAPPluginCall) {
        guard let token = UUID(uuidString: call.getString("token") ?? "") else {
            return call.reject("申し込むアカウントの番号がありません")
        }
        Task { @MainActor in
            do {
                guard let p = try await product(call) else { return call.reject("App Store につながりませんでした") }
                switch try await p.purchase(options: [.appAccountToken(token)]) {
                case .success(let result):
                    guard case .verified(let t) = result else { return call.reject("購入を確かめられませんでした") }
                    call.resolve(["state": "purchased", "transaction": String(t.id)])
                case .pending:
                    call.resolve(["state": "pending"])
                case .userCancelled:
                    call.resolve(["state": "cancelled"])
                @unknown default:
                    call.resolve(["state": "cancelled"])
                }
            } catch StoreKitError.userCancelled {
                call.resolve(["state": "cancelled"])
            } catch {
                call.reject(error.localizedDescription)
            }
        }
    }

    /// restore({product}) → {transactions}：App Store に聞き直して、いま有効な購入を返す
    @objc func restore(_ call: CAPPluginCall) {
        let id = call.getString("product")
        Task {
            do {
                try await AppStore.sync()
                var ids: [String] = []
                for await result in Transaction.currentEntitlements {
                    if case .verified(let t) = result, t.productID == id { ids.append(String(t.id)) }
                }
                call.resolve(["transactions": ids])
            } catch StoreKitError.userCancelled {
                call.resolve(["transactions": [String]()])
            } catch {
                call.reject(error.localizedDescription)
            }
        }
    }

    /// pending({product}) → {transactions}：まだ済ませていない取引
    @objc func pending(_ call: CAPPluginCall) {
        let id = call.getString("product")
        Task {
            var ids: [String] = []
            for await result in Transaction.unfinished {
                if case .verified(let t) = result, t.productID == id { ids.append(String(t.id)) }
            }
            call.resolve(["transactions": ids])
        }
    }

    /// finish({transaction})：サーバーに届いたので済ませる
    @objc func finish(_ call: CAPPluginCall) {
        let id = call.getString("transaction")
        Task {
            for await result in Transaction.unfinished {
                if case .verified(let t) = result, String(t.id) == id { await t.finish() }
            }
            call.resolve(["ok": true])
        }
    }

    /// manage()：Apple のサブスクリプションの管理画面（解約もここ）。閉じるまで待つ
    @objc func manage(_ call: CAPPluginCall) {
        Task { @MainActor in
            guard let scene = self.bridge?.viewController?.view.window?.windowScene else {
                return call.reject("画面を開けませんでした")
            }
            do {
                try await AppStore.showManageSubscriptions(in: scene)
                call.resolve(["ok": true])
            } catch {
                call.reject(error.localizedDescription)
            }
        }
    }
}
