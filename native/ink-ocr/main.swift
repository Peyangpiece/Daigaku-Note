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

// --check：活字の「Hello 123」を描いて読む（文字認識そのものが動くかを確かめる。CI・配布物の確かめで使う）
if CommandLine.arguments.contains("--check") {
    let w = 600, h = 160
    guard let ctx = CGContext(
        data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0,
        space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue
    ) else { reply(["error": "画像を作れません"], code: 1) }
    ctx.setFillColor(gray: 1, alpha: 1)
    ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))
    let font = CTFontCreateWithName("Helvetica" as CFString, 72, nil)
    let black = CGColor(gray: 0, alpha: 1)
    let str = NSAttributedString(string: "Hello 123", attributes: [
        NSAttributedString.Key(kCTFontAttributeName as String): font,
        NSAttributedString.Key(kCTForegroundColorAttributeName as String): black
    ])
    ctx.textPosition = CGPoint(x: 30, y: 50)
    CTLineDraw(CTLineCreateWithAttributedString(str), ctx)
    guard let image = ctx.makeImage() else { reply(["error": "画像を作れません"], code: 1) }
    do {
        reply(["text": try InkText.recognize(image)], code: 0)
    } catch {
        reply(["error": error.localizedDescription], code: 1)
    }
}

let input = FileHandle.standardInput.readDataToEndOfFile()
guard let obj = (try? JSONSerialization.jsonObject(with: input)) as? [String: Any] else {
    reply(["error": "入力が JSON ではありません"], code: 2)
}
let strokes = InkText.strokes(from: (obj["strokes"] as? [[String: Any]]) ?? [])
// --debug：描いた画像の大きさ・黒い点の割合と、余白を変えたときの読み取り（調べるとき用）
if CommandLine.arguments.contains("--debug") {
    var lines: [String] = []
    for m: CGFloat in [16, 40, 100, 200] {
        guard let img = InkText.render(strokes, margin: m) else { continue }
        var dark = 0
        if let data = img.dataProvider?.data, let ptr = CFDataGetBytePtr(data) {
            for y in 0..<img.height {
                for x in 0..<img.width where ptr[y * img.bytesPerRow + x] < 128 { dark += 1 }
            }
        }
        let text = (try? InkText.recognize(img)) ?? "(error)"
        lines.append("margin=\(m) size=\(img.width)x\(img.height) bpr=\(img.bytesPerRow) bpp=\(img.bitsPerPixel) dark=\(dark) text=\(text)")
    }
    reply(["text": lines.joined(separator: " | ")], code: 0)
}
do {
    reply(["text": try InkText.read(strokes)], code: 0)
} catch {
    reply(["error": error.localizedDescription], code: 1)
}
