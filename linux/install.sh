#!/usr/bin/env bash
# Installe l'extension GNOME Edge Switch pour l'utilisateur courant.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
src="$here/edge-switch@local"
dest="$HOME/.local/share/gnome-shell/extensions/edge-switch@local"
mkdir -p "$dest/schemas"
cp "$src/metadata.json" "$src/extension.js" "$src/prefs.js" "$dest/"
cp "$src/schemas/"*.gschema.xml "$dest/schemas/"
glib-compile-schemas "$dest/schemas"
cp "$here/../lift_switch.py" "$dest/"
echo "Test de la souris :"
python3 "$dest/lift_switch.py" --probe || true
echo
echo "Installé dans $dest"
echo "GNOME charge la nouvelle version à la prochaine connexion (déconnexion puis reconnexion)."
echo "Réglages : application Extensions, ou : gnome-extensions prefs edge-switch@local"
