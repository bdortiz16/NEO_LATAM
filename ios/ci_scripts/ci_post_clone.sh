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

echo "→ Resolviendo dependencias SwiftPM (Package.resolved)..."
xcodebuild -resolvePackageDependencies \
  -project CuyPay.xcodeproj \
  -scheme CuyPay-Prod

echo "✓ Proyecto y dependencias listos para Xcode Cloud."
