#!/bin/sh
# Mac で手書きの文字を読み取る小さなプログラム（native/ink-ocr）を作る（v0.33.0）。
# Apple シリコンと Intel の両方で動く 1 つのファイル（universal）にして build/ink-ocr/ink-ocr に置く。
# electron-builder が Resources/ink-ocr に入れる（electron-builder.yml の mac.extraResources）。Mac でだけ動く
set -eu
cd "$(dirname "$0")/.."
out=build/ink-ocr
mkdir -p "$out"
src="native/ink-ocr/main.swift ipad/ios/App/App/InkText.swift"
for arch in arm64 x86_64; do
  # shellcheck disable=SC2086
  swiftc -O -target "$arch-apple-macos11" -o "$out/ink-ocr-$arch" $src
done
lipo -create -output "$out/ink-ocr" "$out/ink-ocr-arm64" "$out/ink-ocr-x86_64"
rm -f "$out/ink-ocr-arm64" "$out/ink-ocr-x86_64"
echo "作りました：$out/ink-ocr（$(lipo -archs "$out/ink-ocr")）"
