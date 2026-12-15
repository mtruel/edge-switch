#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 Mathias Truel
# Builds dist/edge-switch@mtruel.github.io.shell-extension.zip, ready to upload to
# https://extensions.gnome.org/upload/ (or to install with install.sh).
set -euo pipefail
uuid="edge-switch@mtruel.github.io"
here="$(cd "$(dirname "$0")" && pwd)"
out="$here/../dist"
mkdir -p "$out"
gnome-extensions pack "$here/$uuid" --force --out-dir "$out" \
    --extra-source=hidpp.js \
    --schema=schemas/org.gnome.shell.extensions.edge-switch.gschema.xml
echo "$out/$uuid.shell-extension.zip"
