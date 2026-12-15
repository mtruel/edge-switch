#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 Mathias Truel
# Installe l'extension GNOME Edge Switch pour l'utilisateur courant.
set -euo pipefail
uuid="edge-switch@mtruel.github.io"
here="$(cd "$(dirname "$0")" && pwd)"
src="$here/$uuid"
exts="$HOME/.local/share/gnome-shell/extensions"
dest="$exts/$uuid"

# Ancienne installation (identifiant provisoire edge-switch@local) : remplacée par la nouvelle.
if [ -d "$exts/edge-switch@local" ]; then
    rm -rf "$exts/edge-switch@local"
    echo "Ancienne version (edge-switch@local) supprimée."
fi
rm -rf "$HOME/.cache/lift_switch.json"  # ancien emplacement du cache

mkdir -p "$dest/schemas"
cp "$src/metadata.json" "$src/extension.js" "$src/prefs.js" "$dest/"
cp "$src/schemas/"*.gschema.xml "$dest/schemas/"
glib-compile-schemas "$dest/schemas"
cp "$here/../lift_switch.py" "$dest/"

# Active l'extension pour la prochaine connexion (et retire l'ancien identifiant de la liste).
python3 - "$uuid" <<'PY'
import ast, subprocess, sys
uuid = sys.argv[1]
get = lambda: ast.literal_eval(subprocess.check_output(
    ["gsettings", "get", "org.gnome.shell", "enabled-extensions"], text=True).strip() or "[]")
cur = [e for e in get() if e != "edge-switch@local"]
if uuid not in cur:
    cur.append(uuid)
subprocess.check_call(["gsettings", "set", "org.gnome.shell", "enabled-extensions", str(cur)])
PY

echo "Test de la souris :"
python3 "$dest/lift_switch.py" --probe || true
echo
echo "Installé et activé dans $dest"
echo "GNOME charge la nouvelle version à la prochaine connexion (déconnexion puis reconnexion)."
echo "Réglages : application Extensions, ou : gnome-extensions prefs $uuid"
