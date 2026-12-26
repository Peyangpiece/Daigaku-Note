import UIKit
import WebKit
import Capacitor

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }

        window = UIWindow(windowScene: windowScene)
        window?.rootViewController = ShellViewController() // 時計・電池の表示の下に、アプリの画面を置く
        window?.makeKeyAndVisible()

        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        SceneDelegateProxy.shared.scene(scene, openURLContexts: URLContexts)
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }
}

/// いちばん外側の画面（v0.46.5）：アプリの画面（MainViewController）を、時計・電池の表示の下から置く。
/// 前はアプリの画面を上の端まで広げていて、ロゴとポイントが時計・電池と重なっていた。上に張り付く部品（道具の並び・メニューなど）は
/// どれも画面の上の端から位置を決めているので、部品ごとによけずに、画面そのものを下げる
final class ShellViewController: UIViewController {
    private let main = MainViewController()
    private var pageColor: NSKeyValueObservation?
    private var barStyle: UIStatusBarStyle = .default

    override var preferredStatusBarStyle: UIStatusBarStyle { barStyle }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        addChild(main)
        let app: UIView = main.view
        app.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(app)
        NSLayoutConstraint.activate([
            app.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            app.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            app.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            app.bottomAnchor.constraint(equalTo: view.bottomAnchor)
        ])
        main.didMove(toParent: self)
        // 上の帯の色は、ページの地の色（着せ替え・暗い表示で変わる）に合わせる。暗い色なら時計などの文字を白くする
        pageColor = main.webView?.observe(\.underPageBackgroundColor, options: [.initial, .new]) { [weak self] web, _ in
            DispatchQueue.main.async { self?.paint(web.underPageBackgroundColor) }
        }
    }

    private func paint(_ color: UIColor?) {
        guard let color = color else { return }
        view.backgroundColor = color
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        guard color.resolvedColor(with: traitCollection).getRed(&r, green: &g, blue: &b, alpha: &a) else { return }
        barStyle = 0.299 * r + 0.587 * g + 0.114 * b < 0.5 ? .lightContent : .darkContent
        setNeedsStatusBarAppearanceUpdate()
    }
}
