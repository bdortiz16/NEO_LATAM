#!/bin/sh
set -euo pipefail

# Xcode Cloud ejecuta este script justo después de clonar el repositorio.
# Genera CuyPay.xcodeproj a partir de ios/project.yml usando XcodeGen.

echo "→ Instalando XcodeGen para Xcode Cloud..."
if ! command -v xcodegen >/dev/null 2>&1; then
  brew install xcodegen
fi

cd "$CI_PRIMARY_REPOSITORY_PATH/ios"
echo "→ Generando CuyPay.xcodeproj..."
xcodegen generate

echo "→ Escribiendo Package.resolved para IdensicMobileSDK-iOS (1.47.1)..."
mkdir -p CuyPay.xcodeproj/project.xcworkspace/xcshareddata/swiftpm
cat <<'EOF' > CuyPay.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved
{
  "pins" : [
    {
      "identity" : "idensicmobilesdk-ios",
      "kind" : "remoteSourceControl",
      "location" : "https://github.com/sumsub/IdensicMobileSDK-iOS",
      "state" : {
        "revision" : "e2df68eba820a374b4313b99f0429ca0b1916172",
        "version" : "1.47.1"
      }
    }
  ],
  "version" : 2
}
EOF

echo "✓ Proyecto y Package.resolved listos para Xcode Cloud."
