#!/usr/bin/env bash
# Build the windowed Pi Web.app with the same Node.js and Pi Web payload as
# the menu-bar app. ARCH, PI_WEB_TARBALL, PI_WEB_VERSION, NODE_VERSION and
# NODE_DIR are described in ../macos/build-app.sh.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
PI_WEB_MACOS_VARIANT=client exec "$here/../macos/build-app.sh"
