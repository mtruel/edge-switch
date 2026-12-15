#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 Mathias Truel
# Installs the Edge Switch GNOME extension for the current user (from source).
set -euo pipefail
uuid="edge-switch@mtruel.github.io"
here="$(cd "$(dirname "$0")" && pwd)"
exts="$HOME/.local/share/gnome-shell/extensions"

# Older install (temporary id edge-switch@local): replaced by this one.
if [ -d "$exts/edge-switch@local" ]; then
    rm -rf "$exts/edge-switch@local"
    echo "Removed the old version (edge-switch@local)."
fi
rm -rf "$HOME/.cache/lift_switch.json" "$HOME/.cache/edge-switch"  # old cache files

zip="$("$here/pack.sh" | tail -n 1)"
gnome-extensions install --force "$zip"
glib-compile-schemas "$exts/$uuid/schemas"

# Enable it for the next login (and drop the old id from the list).
python3 - "$uuid" <<'PY'
import ast, subprocess, sys
uuid = sys.argv[1]
cur = ast.literal_eval(subprocess.check_output(
    ["gsettings", "get", "org.gnome.shell", "enabled-extensions"], text=True).strip() or "[]")
cur = [e for e in cur if e != "edge-switch@local"]
if uuid not in cur:
    cur.append(uuid)
subprocess.check_call(["gsettings", "set", "org.gnome.shell", "enabled-extensions", str(cur)])
PY
echo "Installed and enabled: $exts/$uuid"

# Can this user talk to the Logitech devices? (Solaar's udev rule grants it.)
found=0; allowed=0
for d in /sys/class/hidraw/hidraw*; do
    id=$(grep -h '^HID_ID=' "$d/device/uevent" 2>/dev/null | cut -d= -f2) || continue
    case "${id^^}" in *:0000046D:*) ;; *) continue ;; esac
    found=1
    dev="/dev/$(basename "$d")"
    if [ -r "$dev" ] && [ -w "$dev" ]; then allowed=1; fi
done
if [ $found = 0 ]; then
    echo "No Logitech device connected right now: connect the mouse to test it from the settings."
elif [ $allowed = 0 ]; then
    cat <<'MSG'

WARNING: no permission to talk to the Logitech mouse.
Install Solaar (sudo apt install solaar, or your distribution's package), which adds the
needed udev rule. Or add only the rule, then reconnect the mouse:

  sudo tee /etc/udev/rules.d/42-edge-switch-logitech.rules <<'RULE'
SUBSYSTEM=="hidraw", ATTRS{idVendor}=="046d", TAG+="uaccess"
SUBSYSTEM=="hidraw", KERNELS=="0005:046D:*", TAG+="uaccess"
RULE
  sudo udevadm control --reload-rules && sudo udevadm trigger

MSG
else
    echo "Permission to talk to the Logitech mouse: OK."
fi
echo
echo "Log out and back in to load the new version."
echo "Settings: Extensions app, or: gnome-extensions prefs $uuid"
