// Mac で手書きの文字を読み取る小さなプログラム（v0.33.0。src/main/ink-ocr.js が呼ぶ）。
// 標準入力：{"strokes": [{"w": 太さ, "p": [x, y, …]}]}（PDF の座標）。標準出力：{"text": "…"} か {"error": "…"}。
// 読み取りは iPad と同じ ipad/ios/App/App/InkText.swift（作り方は scripts/build-ink-ocr.sh）
import Foundation
import CoreGraphics
import CoreText

func reply(_ obj: [String: String], code: Int32) -> Never {
    let data = (try? JSONSerialization.data(withJSONObject: obj)) ?? Data("{}".utf8)
    FileHandle.standardOutput.write(data)
    exit(code)
}

// 確かめ（CI・配布物の確かめで使う）。どちらも「Hello 123」を読めれば {"text": "Hello 123"} のように返す
// --check：活字を描いて読む（文字認識そのものが動くか）
// --check-ink：活字の輪郭をペンの線にして、手書きと同じ描き方（InkText.render）で読む（線の座標・向き・倍率が正しいか）
let checkText = "Hello 123"
func checkLine() -> CTLine {
    let font = CTFontCreateWithName("Helvetica" as CFString, 72, nil)
    let str = NSAttributedString(string: checkText, attributes: [
        NSAttributedString.Key(kCTFontAttributeName as String): font,
        NSAttributedString.Key(kCTForegroundColorAttributeName as String): CGColor(gray: 0, alpha: 1)
    ])
    return CTLineCreateWithAttributedString(str)
}
func readOrFail(_ read: () throws -> String) -> Never {
    do {
        reply(["text": try read()], code: 0)
    } catch {
        reply(["error": error.localizedDescription], code: 1)
    }
}
if CommandLine.arguments.contains("--check") {
    let w = 600, h = 160
    guard let ctx = CGContext(
        data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0,
        space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue
    ) else { reply(["error": "画像を作れません"], code: 1) }
    ctx.setFillColor(gray: 1, alpha: 1)
    ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))
    ctx.textPosition = CGPoint(x: 30, y: 50)
    CTLineDraw(checkLine(), ctx)
    guard let image = ctx.makeImage() else { reply(["error": "画像を作れません"], code: 1) }
    readOrFail { try InkText.recognize(image) }
}
if CommandLine.arguments.contains("--check-ink") {
    // 字の輪郭を点の並びにする（曲線は細かく区切る）。PDF の座標と同じく左下が原点・上が +y
    var strokes: [InkText.Stroke] = []
    var cur: [Double] = [], start = CGPoint.zero, last = CGPoint.zero
    func add(_ p: CGPoint) { cur += [Double(p.x), Double(p.y)]; last = p }
    // 曲線の途中の点（2 次・3 次ベジエ）。型をはっきり書き、式を短く分ける（遅い作業機では、長い式の型を決めきれず
    // 「unable to type-check this expression in reasonable time」で作れなかった。v0.46.0 の Intel の作業機）
    func quad(_ a: CGPoint, _ c: CGPoint, _ b: CGPoint, _ u: CGFloat) -> CGPoint {
        let v: CGFloat = 1 - u
        let w0: CGFloat = v * v
        let w1: CGFloat = 2 * v * u
        let w2: CGFloat = u * u
        let x: CGFloat = w0 * a.x + w1 * c.x + w2 * b.x
        let y: CGFloat = w0 * a.y + w1 * c.y + w2 * b.y
        return CGPoint(x: x, y: y)
    }
    func cubic(_ a: CGPoint, _ c1: CGPoint, _ c2: CGPoint, _ b: CGPoint, _ u: CGFloat) -> CGPoint {
        let v: CGFloat = 1 - u
        let w0: CGFloat = v * v * v
        let w1: CGFloat = 3 * v * v * u
        let w2: CGFloat = 3 * v * u * u
        let w3: CGFloat = u * u * u
        let x: CGFloat = w0 * a.x + w1 * c1.x + w2 * c2.x + w3 * b.x
        let y: CGFloat = w0 * a.y + w1 * c1.y + w2 * c2.y + w3 * b.y
        return CGPoint(x: x, y: y)
    }
    func flush() { if cur.count >= 4 { strokes.append(InkText.Stroke(width: 1.5, points: cur)) }; cur = [] }
    let runs = CTLineGetGlyphRuns(checkLine()) as? [CTRun] ?? []
    for run in runs {
        let n = CTRunGetGlyphCount(run)
        var glyphs = [CGGlyph](repeating: 0, count: n), pos = [CGPoint](repeating: .zero, count: n)
        CTRunGetGlyphs(run, CFRange(location: 0, length: n), &glyphs)
        CTRunGetPositions(run, CFRange(location: 0, length: n), &pos)
        let attrs = CTRunGetAttributes(run) as NSDictionary
        let font = attrs[kCTFontAttributeName as String] as! CTFont // swiftlint:disable:this force_cast
        for i in 0..<n {
            var t = CGAffineTransform(translationX: pos[i].x + 20, y: pos[i].y + 20)
            guard let path = CTFontCreatePathForGlyph(font, glyphs[i], &t) else { continue }
            path.applyWithBlock { (el: UnsafePointer<CGPathElement>) in
                let e = el.pointee
                switch e.type {
                case .moveToPoint: flush(); start = e.points[0]; add(start)
                case .addLineToPoint: add(e.points[0])
                case .addQuadCurveToPoint:
                    let a = last, c = e.points[0], b = e.points[1]
                    for k in 1...8 { add(quad(a, c, b, CGFloat(k) / 8)) }
                case .addCurveToPoint:
                    let a = last, c1 = e.points[0], c2 = e.points[1], b = e.points[2]
                    for k in 1...10 { add(cubic(a, c1, c2, b, CGFloat(k) / 10)) }
                case .closeSubpath: add(start); flush()
                @unknown default: break
                }
            }
            flush()
        }
    }
    readOrFail { try InkText.read(strokes) }
}

let input = FileHandle.standardInput.readDataToEndOfFile()
guard let obj = (try? JSONSerialization.jsonObject(with: input)) as? [String: Any] else {
    reply(["error": "入力が JSON ではありません"], code: 2)
}
let strokes = InkText.strokes(from: (obj["strokes"] as? [[String: Any]]) ?? [])
do {
    reply(["text": try InkText.read(strokes)], code: 0)
} catch {
    reply(["error": error.localizedDescription], code: 1)
}
