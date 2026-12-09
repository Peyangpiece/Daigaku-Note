// Mac で手書きの文字を読み取る小さなプログラム（v0.33.0。src/main/ink-ocr.js が呼ぶ）。
// 標準入力：{"strokes": [{"w": 太さ, "p": [x, y, …]}]}（PDF の座標）。標準出力：{"text": "…"} か {"error": "…"}。
// 読み取りは iPad と同じ ipad/ios/App/App/InkText.swift（作り方は scripts/build-ink-ocr.sh）
import Foundation

func reply(_ obj: [String: String], code: Int32) -> Never {
    let data = (try? JSONSerialization.data(withJSONObject: obj)) ?? Data("{}".utf8)
    FileHandle.standardOutput.write(data)
    exit(code)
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
