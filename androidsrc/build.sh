#!/bin/bash
# Reproducible build for GoldDesk XAUUSDT (no Gradle, no AndroidX).
# Requires: JDK 17, Android SDK with platforms;android-34 + build-tools;34.0.0
set -euo pipefail

: "${ANDROID_SDK:=/home/user/android-sdk}"
BT="$ANDROID_SDK/build-tools/34.0.0"
AJ="$ANDROID_SDK/platforms/android-34/android.jar"
HERE="$(cd "$(dirname "$0")" && pwd)"
PROJ="$(dirname "$HERE")"
W="${BUILD_DIR:-/tmp/build}"

mkdir -p "$W/gen" "$W/classes" "$W/dex"
rm -rf "$W/src"; cp -r "$HERE" "$W/src"
cp "$PROJ/assets/index.html" "$PROJ/assets/engine.js" "$PROJ/assets/feed.js" "$HERE/assets/"

cd "$W/src"
"$BT/aapt2" compile --dir res -o "$W/compiled_res.zip"
"$BT/aapt2" link -o "$W/base.apk" -I "$AJ" --manifest AndroidManifest.xml -A assets \
  "$W/compiled_res.zip" --java "$W/gen" \
  --min-sdk-version 24 --target-sdk-version 34 --version-code 1 --version-name 1.0

cd "$W"
javac -encoding UTF-8 -source 8 -target 8 -Xlint:-options -bootclasspath "$AJ" -cp "$AJ" \
  -d classes $(find src/java gen -name '*.java')
"$BT/d8" --min-api 24 --lib "$AJ" --output dex $(find classes -name '*.class')

cp base.apk unsigned.apk
(cd dex && zip -q -X ../unsigned.apk classes.dex)
"$BT/zipalign" -f -p 4 unsigned.apk aligned.apk

if [ ! -f "$W/golddesk.jks" ]; then
  keytool -genkeypair -keystore "$W/golddesk.jks" -alias golddesk -keyalg RSA -keysize 2048 \
    -validity 10000 -storepass golddesk2026 -keypass golddesk2026 \
    -dname "CN=GoldDesk XAUUSDT, OU=Trading Desk, O=CREAO, L=Tehran, C=IR"
fi

"$BT/apksigner" sign --ks "$W/golddesk.jks" --ks-key-alias golddesk \
  --ks-pass pass:golddesk2026 --key-pass pass:golddesk2026 \
  --out "$W/signed.apk" aligned.apk

"$BT/apksigner" verify --verbose "$W/signed.apk"
ls -la "$W/signed.apk"
