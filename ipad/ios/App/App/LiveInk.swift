// 書いている途中の線をすぐ出す（v0.38.0。src/renderer/views/viewer/ink.js の liveInk）。
// アプリの画面（WKWebView）でペンの線を描くと、ペンの動きがページに届くまでと、描いた線が画面に出るまでに、それぞれ何コマかかかり、
// 線がペン先から遅れて見える。そこで、ペン（Apple Pencil と互換のペン）の動きをアプリの側で直接受け取り、画面の上に重ねた透明な
// 板に、書いている途中の線だけを描く。Apple のメモと同じく、次の動きの予測（predictedTouches）も使って遅れを隠す。
// - 線を残す・形を決めるのは、これまでどおりページ（ink.js）。この板は見せるだけで、何も残さない
// - ページが「この線を書く」と決めたら confirm を呼ぶ（そのペンが触れたところから描き始める）。消しゴム・選ぶ・定規に沿わせる線などでは
//   呼ばないので、板には何も出ない
// - ページが線を描き終えたら done を呼ぶ（板の線を消す。ページの線と入れ替わる）
// - 板は触れを受けない（isUserInteractionEnabled = false）。ペンの動きは見るだけで、ページへの動きは止めない
import UIKit
import Capacitor

/// 画面に重ねる透明な板：書いている途中の線を描く
final class LiveInkView: UIView {
    final class Stroke {
        /// 触れた点（板の座標）と筆圧（0〜1）
        var points: [(CGPoint, CGFloat)] = []
        /// 予測の点（次の描き直しで捨てる。残さない）
        var predicted: [(CGPoint, CGFloat)] = []
        var color = UIColor.black
        var width: CGFloat = 2
        var thinning: CGFloat = 0
        /// 書き始めを細くする長さ（板の座標）・当たりの向きで細くなる割合・手ごたえ（太さのゆらぎ）。ページの線と同じ（v0.38.2）
        var taper: CGFloat = 0
        var sweet: CGFloat = 0
        var grain: CGFloat = 0
        var even = true
        /// 線の始まりから各点までの長さ
        var along: [CGFloat] = []

        func add(_ pt: (CGPoint, CGFloat)) {
            if let last = points.last, let l = along.last {
                along.append(l + hypot(pt.0.x - last.0.x, pt.0.y - last.0.y))
            } else {
                along.append(0)
            }
            points.append(pt)
        }
        /// ページが「書く」と決めた（描く）
        var shown = false
        /// 消した（ページの線と入れ替えた・ページが取りやめた）
        var hidden = false
        var ended = false
        var endedAt: CFTimeInterval = 0
    }

    /// いま触れているペンの線（まだ見せていないものも）
    private var active: Stroke?
    /// ページが confirm した順の線（done で前から消す。done と 1 対 1）
    private var queue: [Stroke] = []
    /// ペンが触れた・離れた（ページに知らせる。ページがペンを離したのを受け取りそこねたときに、線を分けるため。v0.38.3）
    var onTouch: ((String) -> Void)?

    override init(frame: CGRect) {
        super.init(frame: frame)
        isOpaque = false
        backgroundColor = .clear
        isUserInteractionEnabled = false
        contentMode = .redraw
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) は使わない") }

    // MARK: ペンの動き（LiveInkRecognizer から）

    private func sample(_ t: UITouch) -> (CGPoint, CGFloat) {
        let max = t.maximumPossibleForce
        let p: CGFloat = max > 0 && t.force > 0 ? min(1, t.force / max) : 0.5
        return (t.preciseLocation(in: self), p)
    }

    func began(_ t: UITouch) {
        superview?.bringSubviewToFront(self) // ページの上に重ねる（ほかの層が上に来ていても）
        let s = Stroke()
        s.add(sample(t))
        active = s
        onTouch?("began")
    }

    func moved(_ t: UITouch, _ event: UIEvent?) {
        guard let s = active else { return }
        // 描き直すのは、増えた所と予測の点のあたりだけ（長い線でも重くならない）
        let start = max(0, s.points.count - 1)
        let old = s.predicted
        for c in event?.coalescedTouches(for: t) ?? [t] { s.add(sample(c)) }
        s.predicted = (event?.predictedTouches(for: t) ?? []).map(sample)
        if s.shown && !s.hidden { setNeedsDisplay(area(Array(s.points[start...]) + old + s.predicted, s)) }
    }

    func ended(_ t: UITouch?, cancelled: Bool) {
        guard let s = active else { return }
        active = nil
        let start = max(0, s.points.count - 1)
        let old = s.predicted
        if let t, !cancelled { s.add(sample(t)) }
        s.predicted = []
        s.ended = true
        s.endedAt = CACurrentMediaTime()
        onTouch?("ended")
        if s.shown && !s.hidden { setNeedsDisplay(area(Array(s.points[start...]) + old, s)) }
        // ページが done を呼ばないまま残らないように（ページが止まっていたときなど）。少し待っても残っていれば消す
        DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [weak self] in self?.hide(s) }
    }

    // MARK: ページから（LiveInkPlugin）

    /// ページが線を書き始めた：いま触れているペンの線を、この色・太さで見せる。at：ページが受けた触れの位置（違う触れには付けない）。
    /// 見せたら true。触れがもう離れていた・違う触れなら false（ページが描く）
    func confirm(color: UIColor, width: CGFloat, thinning: CGFloat, taper: CGFloat, sweet: CGFloat, grain: CGFloat,
                 even: Bool, at: CGPoint?) -> Bool {
        let s: Stroke
        // 板が画面に出ていない（大きさがない・隠れている）ときは見せない：ページが描く
        let visible = window != nil && !isHidden && bounds.width > 1 && bounds.height > 1
        if visible, let a = active, !a.shown, !a.ended, let first = a.points.first,
           at.map({ hypot($0.x - first.0.x, $0.y - first.0.y) < 24 }) ?? true {
            s = a
            s.color = color
            s.width = max(width, 0.5)
            s.thinning = thinning
            s.taper = taper
            s.sweet = sweet
            s.grain = grain
            s.even = even
            s.shown = true
            setNeedsDisplay(dirtyRect(s))
        } else {
            s = Stroke() // done と数を合わせる（見せない）
            s.hidden = true
        }
        queue.append(s)
        trim()
        return !s.hidden
    }

    /// ページが線を描き終えた（または取りやめた）：いちばん前の線を消す
    func done() {
        guard !queue.isEmpty else { return }
        hide(queue.removeFirst())
    }

    private func hide(_ s: Stroke) {
        guard !s.hidden else { return }
        s.hidden = true
        if s.shown { setNeedsDisplay(dirtyRect(s)) }
    }

    /// done が来ないまま古くなったものを捨てる（数が増え続けないように）
    private func trim() {
        let now = CACurrentMediaTime()
        while queue.count > 32 || (queue.first.map { $0.ended && now - $0.endedAt > 10 } ?? false) {
            hide(queue.removeFirst())
        }
    }

    // MARK: 描く

    /// i 番目の点の線の太さ（直径）。ページの線（src/shared/ink.js の strokeOutline）と同じ式（v0.38.2。0.38.1 までは筆圧だけで、
    /// 書き始めの細り・当たりの向き・手ごたえがなく、離してページの線と入れ替わると形が変わって見えた）。予測の点は最後の点と同じ太さ
    private func lineWidth(_ s: Stroke, _ i: Int) -> CGFloat {
        if s.even || s.points.isEmpty { return s.width }
        let n = s.points.count
        let k = min(i, n - 1)
        let along = k < s.along.count ? s.along[k] : 0
        var d = s.width * max(0.45, 1 + s.thinning * (s.points[k].1 - 0.5) * 2)
        if s.taper > 0 {
            let t = min(1, along / s.taper)
            d *= 0.35 + 0.65 * (1 - (1 - t) * (1 - t))
        }
        if s.sweet > 0 {
            let a = s.points[max(0, k - 2)].0, b = s.points[min(n - 1, k + 2)].0
            let len = hypot(b.x - a.x, b.y - a.y)
            d *= 1 - s.sweet * (1 - (len > 0 ? abs(b.y - a.y) / len : 1))
        }
        if s.grain > 0 {
            let t = along / s.width
            d *= 1 + s.grain * (sin(t * 1.7) + sin(t * 4.3 + 1.3) * 0.6) / 1.6
        }
        return s.sweet > 0 || s.grain > 0 ? max(s.width * 0.16, d) : d
    }

    /// 点の並びの描かれる範囲（太さの分だけ広げる）
    private func area(_ pts: [(CGPoint, CGFloat)], _ s: Stroke) -> CGRect {
        var r = CGRect.null
        for (pt, _) in pts { r = r.union(CGRect(origin: pt, size: .zero)) }
        return r.isNull ? .null : r.insetBy(dx: -(s.width * 2 + 4), dy: -(s.width * 2 + 4))
    }

    /// 線の全体の描かれる範囲
    private func dirtyRect(_ s: Stroke) -> CGRect { area(s.points + s.predicted, s) }

    override func draw(_ rect: CGRect) {
        guard let ctx = UIGraphicsGetCurrentContext() else { return }
        ctx.setLineCap(.round)
        ctx.setLineJoin(.round)
        for s in queue where s.shown && !s.hidden {
            let pts = s.points + s.predicted
            guard let first = pts.first else { continue }
            ctx.setStrokeColor(s.color.cgColor)
            ctx.setFillColor(s.color.cgColor)
            if pts.count == 1 {
                let w = lineWidth(s, 0)
                ctx.fillEllipse(in: CGRect(x: first.0.x - w / 2, y: first.0.y - w / 2, width: w, height: w))
                continue
            }
            // 太さが点ごとに違うので、区切りごとに描く（丸い端でつなぎ目を隠す）
            for i in 1..<pts.count {
                let a = pts[i - 1], b = pts[i]
                let w = (lineWidth(s, i - 1) + lineWidth(s, i)) / 2
                let seg = CGRect(x: min(a.0.x, b.0.x), y: min(a.0.y, b.0.y), width: abs(a.0.x - b.0.x), height: abs(a.0.y - b.0.y))
                    .insetBy(dx: -w, dy: -w)
                guard seg.intersects(rect) else { continue }
                ctx.setLineWidth(w)
                ctx.beginPath()
                ctx.move(to: a.0)
                ctx.addLine(to: b.0)
                ctx.strokePath()
            }
        }
    }
}

/// ペンの動きを見るだけの仕組み（ページへの動きは止めない・ほかの操作を邪魔しない）
final class LiveInkRecognizer: UIGestureRecognizer {
    weak var ink: LiveInkView?
    private weak var touch: UITouch?

    override init(target: Any?, action: Selector?) {
        super.init(target: target, action: action)
        cancelsTouchesInView = false
        delaysTouchesBegan = false
        delaysTouchesEnded = false
        allowedTouchTypes = [NSNumber(value: UITouch.TouchType.pencil.rawValue)]
    }

    override func canPrevent(_ preventedGestureRecognizer: UIGestureRecognizer) -> Bool { false }
    override func canBePrevented(by preventingGestureRecognizer: UIGestureRecognizer) -> Bool { false }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        guard touch == nil, let t = touches.first else { return }
        touch = t
        ink?.began(t)
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
        guard let t = touch, touches.contains(t) else { return }
        ink?.moved(t, event)
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
        guard let t = touch, touches.contains(t) else { return }
        ink?.ended(t, cancelled: false)
        touch = nil
        state = .failed // 何も認識しない（つぎの触れのために戻す）
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
        guard let t = touch, touches.contains(t) else { return }
        ink?.ended(t, cancelled: true)
        touch = nil
        state = .failed
    }

    override func reset() {
        super.reset()
        if touch != nil {
            ink?.ended(nil, cancelled: true)
            touch = nil
        }
    }
}

@objc(LiveInkPlugin)
public class LiveInkPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "LiveInkPlugin"
    public let jsName = "LiveInk"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "confirm", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "done", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "scribble", returnType: CAPPluginReturnPromise)
    ]
    private var ink: LiveInkView?
    /// 外したスクリブル（手書きを文字にする iPadOS の機能）の仕組み（戻すときに付け直す）
    private var scribbles: [(UIView, UIInteraction)] = []

    override public func load() {
        DispatchQueue.main.async { [weak self] in self?.install() }
    }

    /// アプリの画面（WKWebView）の上に板を重ね、ペンの動きを見る仕組みを付ける
    private func install() {
        guard ink == nil, let web = bridge?.webView else { return }
        // 画面のいちばん上（時計のあたり）に触れると、iOS がページの並びをいちばん上（1 ページ目）まで戻す。
        // ペンや手が上の端に触れただけで 1 ページ目へ飛んでいたので、この動きを止める（v0.38.5）
        web.scrollView.scrollsToTop = false
        // 大きさは制約で画面に合わせる（v0.38.1。0.38.0 は作ったときの大きさに合わせていた。アプリを開いた直後は画面の大きさが
        // まだ 0 で、板も 0 のまま広がらず、何も描けなかった。ページの下書きは隠したので、離すまで線が出なかった）
        let view = LiveInkView(frame: web.bounds)
        view.translatesAutoresizingMaskIntoConstraints = false
        web.addSubview(view)
        NSLayoutConstraint.activate([
            view.leadingAnchor.constraint(equalTo: web.leadingAnchor),
            view.trailingAnchor.constraint(equalTo: web.trailingAnchor),
            view.topAnchor.constraint(equalTo: web.topAnchor),
            view.bottomAnchor.constraint(equalTo: web.bottomAnchor)
        ])
        let r = LiveInkRecognizer(target: nil, action: nil)
        r.ink = view
        web.addGestureRecognizer(r)
        view.onTouch = { [weak self] phase in self?.notifyListeners(phase, data: [:]) }
        ink = view
        setScribble(false)
    }

    /// スクリブルを外す・戻す（v0.38.3）。スクリブルは、ペンの動きが手書きの文字かどうかを見きわめる間、ページへの動きを止めて
    /// あとからまとめて渡し、すぐ離した触れ（点を打つ）の「離した」が届かないことがある。そのため、点のあとの線が点とつながり、
    /// 書いている途中の線も出なかった。ペンで書く道具のときは外し、それ以外（文字を打つ欄など）では戻す
    private func setScribble(_ on: Bool) {
        guard let web = bridge?.webView else { return }
        if on {
            for (v, i) in scribbles where !v.interactions.contains(where: { $0.isEqual(i) }) { v.addInteraction(i) }
            scribbles = []
            return
        }
        // UIIndirectScribbleInteraction は Swift では型の引数を持つので is で調べられない。Objective-C のクラスで調べる
        let indirect: AnyClass? = NSClassFromString("UIIndirectScribbleInteraction")
        var views: [UIView] = [web]
        while let v = views.popLast() {
            for i in v.interactions
            where i is UIScribbleInteraction || indirect.map({ (i as AnyObject).isKind(of: $0) }) == true {
                v.removeInteraction(i)
                scribbles.append((v, i))
            }
            views.append(contentsOf: v.subviews)
        }
    }

    @objc func scribble(_ call: CAPPluginCall) {
        let on = call.getBool("on") ?? true
        DispatchQueue.main.async { [weak self] in
            self?.setScribble(on)
            call.resolve()
        }
    }

    @objc func confirm(_ call: CAPPluginCall) {
        let color = LiveInkPlugin.color(call.getString("color") ?? "#000")
        let width = CGFloat(call.getDouble("width") ?? 2)
        let thinning = CGFloat(call.getDouble("thinning") ?? 0)
        let taper = CGFloat(call.getDouble("taper") ?? 0)
        let sweet = CGFloat(call.getDouble("sweet") ?? 0)
        let grain = CGFloat(call.getDouble("grain") ?? 0)
        let even = call.getBool("even") ?? true
        let at: CGPoint? = {
            guard let x = call.getDouble("x"), let y = call.getDouble("y") else { return nil }
            return CGPoint(x: x, y: y)
        }()
        DispatchQueue.main.async { [weak self] in
            let shown = self?.ink?.confirm(
                color: color, width: width, thinning: thinning, taper: taper, sweet: sweet, grain: grain, even: even, at: at
            ) ?? false
            call.resolve(["shown": shown])
        }
    }

    @objc func done(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            self?.ink?.done()
            call.resolve()
        }
    }

    /// ペンの色（#rgb・#rrggbb・#rrggbbaa）。読めなければ黒
    static func color(_ s: String) -> UIColor {
        var hex = s.trimmingCharacters(in: .whitespaces)
        guard hex.hasPrefix("#") else { return .black }
        hex.removeFirst()
        if hex.count == 3 { hex = hex.map { "\($0)\($0)" }.joined() }
        guard hex.count == 6 || hex.count == 8, let v = UInt64(hex, radix: 16) else { return .black }
        let n = hex.count == 8 ? v : (v << 8) | 0xff
        return UIColor(
            red: CGFloat((n >> 24) & 0xff) / 255, green: CGFloat((n >> 16) & 0xff) / 255,
            blue: CGFloat((n >> 8) & 0xff) / 255, alpha: CGFloat(n & 0xff) / 255
        )
    }
}
