// 手書きの文字の読み取り（v0.33.0。src/shared/ink-text.js）。ペンの線を白い紙に黒で描き、Apple の文字認識（Vision）で読む。
// iPad ではアプリの機能（InkTextPlugin。MainViewController が登録する）、Mac では小さなプログラム（native/ink-ocr/main.swift と
// 一緒に作る。src/main/ink-ocr.js が呼ぶ）。どちらも端末の中だけで読み、外へは送らない。
// 線は PDF の座標（pt・左下が原点）の点の並び。CoreGraphics も左下が原点なので、そのまま描ける
import Foundation
import CoreGraphics
import Vision
#if canImport(Capacitor)
import Capacitor
#endif

enum InkText {
    struct Stroke {
        let width: Double
        let points: [Double] // x, y, x, y, …
    }

    /// 描く倍率（1 pt を何 px にするか）。字が小さいと読めないので大きめに描く
    static let scale: CGFloat = 3
    /// 画像の一辺の上限（px）。大きすぎるときは倍率を下げる
    static let maxSide: CGFloat = 4096
    /// 線のまわりの余白（pt）
    static let pad: CGFloat = 16

    /// JSON（[{w: 太さ, p: [x, y, …]}]）から線を作る
    static func strokes(from list: [[String: Any]]) -> [Stroke] {
        list.compactMap { s in
            let pts = (s["p"] as? [Any])?.compactMap { ($0 as? NSNumber)?.doubleValue } ?? []
            guard pts.count >= 2 else { return nil }
            return Stroke(width: (s["w"] as? NSNumber)?.doubleValue ?? 1, points: pts)
        }
    }

    /// 線を描いた画像（白地に黒）。線がなければ nil
    static func render(_ strokes: [Stroke], margin: CGFloat? = nil) -> CGImage? {
        var minX = CGFloat.infinity, minY = CGFloat.infinity, maxX = -CGFloat.infinity, maxY = -CGFloat.infinity
        for s in strokes {
            var i = 0
            while i + 1 < s.points.count {
                let x = CGFloat(s.points[i]), y = CGFloat(s.points[i + 1])
                minX = min(minX, x); maxX = max(maxX, x); minY = min(minY, y); maxY = max(maxY, y)
                i += 2
            }
        }
        guard minX.isFinite, minY.isFinite else { return nil }
        let pad = margin ?? InkText.pad
        let w0 = maxX - minX + pad * 2, h0 = maxY - minY + pad * 2
        let k = min(scale, maxSide / max(w0, h0, 1))
        let width = max(Int(ceil(w0 * k)), 16), height = max(Int(ceil(h0 * k)), 16)
        guard let ctx = CGContext(
            data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
            space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue
        ) else { return nil }
        ctx.setFillColor(gray: 1, alpha: 1)
        ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
        ctx.setStrokeColor(gray: 0, alpha: 1)
        ctx.setLineCap(.round)
        ctx.setLineJoin(.round)
        for s in strokes {
            ctx.setLineWidth(max(CGFloat(s.width), 1.2) * k)
            let at = { (i: Int) in
                CGPoint(x: (CGFloat(s.points[i]) - minX + pad) * k, y: (CGFloat(s.points[i + 1]) - minY + pad) * k)
            }
            ctx.beginPath()
            ctx.move(to: at(0))
            if s.points.count < 4 {
                ctx.addLine(to: at(0).applying(CGAffineTransform(translationX: 0.5, y: 0))) // 点：少し伸ばして丸く描く
            } else {
                var i = 2
                while i + 1 < s.points.count {
                    ctx.addLine(to: at(i))
                    i += 2
                }
            }
            ctx.strokePath()
        }
        return ctx.makeImage()
    }

    /// 画像の文字を読む。行は上から、同じ行は左から並べ、改行でつなぐ
    static func recognize(_ image: CGImage) throws -> String {
        let req = VNRecognizeTextRequest()
        req.recognitionLevel = .accurate
        req.usesLanguageCorrection = true
        // 日本語は iOS 16・macOS 13 から（それより前は英語だけ読む）
        if #available(iOS 16.0, macOS 13.0, *) {
            req.revision = VNRecognizeTextRequestRevision3
            req.recognitionLanguages = ["ja-JP", "en-US"]
        } else {
            req.recognitionLanguages = ["en-US"]
        }
        try VNImageRequestHandler(cgImage: image, options: [:]).perform([req])
        let obs = (req.results ?? []).sorted { a, b in
            let ay = a.boundingBox.midY, by = b.boundingBox.midY
            if abs(ay - by) > min(a.boundingBox.height, b.boundingBox.height) / 2 { return ay > by }
            return a.boundingBox.minX < b.boundingBox.minX
        }
        return obs.compactMap { $0.topCandidates(1).first?.string }.joined(separator: "\n")
    }

    /// 線から文字まで（線がなければ空）
    static func read(_ strokes: [Stroke]) throws -> String {
        guard let image = render(strokes) else { return "" }
        return try recognize(image)
    }
}

#if canImport(Capacitor)
/// iPad のアプリの機能：InkText.recognize({strokes}) → {text}（src/local/runtime.js が呼ぶ）
@objc(InkTextPlugin)
public class InkTextPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "InkTextPlugin"
    public let jsName = "InkText"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "recognize", returnType: CAPPluginReturnPromise)
    ]

    @objc func recognize(_ call: CAPPluginCall) {
        let list = (call.getArray("strokes") as? [[String: Any]]) ?? []
        let strokes = InkText.strokes(from: list)
        // 読み取りは時間がかかるので、画面の動きを止めないように裏で
        DispatchQueue.global(qos: .utility).async {
            do {
                call.resolve(["text": try InkText.read(strokes)])
            } catch {
                call.reject("手書きを読み取れませんでした：\(error.localizedDescription)")
            }
        }
    }
}
#endif
