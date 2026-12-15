#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 Mathias Truel
# /// script
# requires-python = ">=3.9"
# dependencies = ["hidapi; sys_platform == 'win32'"]
# ///
"""Bascule une souris Logitech vers un canal Easy-Switch (1, 2 ou 3).

Utilise le protocole HID++ 2.0 (feature CHANGE_HOST 0x1814), exactement comme le
bouton Easy-Switch sous la souris.

  Linux   : aucune dépendance (passe par /dev/hidraw*). Bluetooth ou récepteur.
  Windows : `uv run lift_switch.py ...` (hidapi installé tout seul), ou `pip install hidapi` puis `py`.

Usage :
  lift_switch.py 2                 bascule vers le canal 2
  lift_switch.py --probe           affiche la souris trouvée et le canal actuel, sans rien changer
  lift_switch.py --name MX 2       ne retient que la souris dont le nom contient « MX »

Sans --name, la première souris Logitech (ou trackball / pavé tactile) qui a Easy-Switch
est retenue. Les claviers sont ignorés, même branchés sur le même récepteur.
"""
import json
import os
import sys
import time

LOGI_VID = 0x046D
RECEIVER_PIDS = {0xC548, 0xC52B, 0xC532, 0xC534, 0xC539, 0xC53F, 0xC547}

REPORT_SHORT = 0x10
REPORT_LONG = 0x11
SW_ID = 0x0A
FEAT_NAME = 0x0005
FEAT_CHANGE_HOST = 0x1814
BT_DEVIDX = 0xFF

# Types renvoyés par la feature DEVICE NAME (0x0005), fonction getDeviceType.
POINTING_TYPES = {3: "souris", 4: "pavé tactile", 5: "trackball"}

if os.environ.get("LOCALAPPDATA"):  # Windows
    CACHE_FILE = os.path.join(os.environ["LOCALAPPDATA"], "edge-switch", "lift_switch.json")
else:
    CACHE_FILE = os.path.join(
        os.environ.get("XDG_CACHE_HOME") or os.path.expanduser("~/.cache"),
        "edge-switch", "lift_switch.json")


class HidppError(Exception):
    pass


# --------------------------------------------------------------------------- transports


class HidrawTransport:
    """Linux : lecture/écriture directe sur /dev/hidrawN."""

    def __init__(self, path):
        self.path = path
        self.fd = os.open(path, os.O_RDWR | os.O_NONBLOCK)

    def write(self, data):
        os.write(self.fd, data)

    def read(self, timeout_ms):
        import select

        r, _, _ = select.select([self.fd], [], [], max(timeout_ms, 0) / 1000)
        if not r:
            return None
        try:
            return os.read(self.fd, 64)
        except BlockingIOError:
            return None

    def close(self):
        os.close(self.fd)


class HidapiTransport:
    """Windows (ou autre) : via le module `hid` du paquet pip `hidapi`."""

    def __init__(self, path):
        import hid

        self.path = path
        self.dev = hid.device()
        self.dev.open_path(path)

    def write(self, data):
        if self.dev.write(bytes(data)) < 0:
            raise OSError("écriture HID refusée")

    def read(self, timeout_ms):
        d = self.dev.read(64, max(int(timeout_ms), 1))
        return bytes(d) if d else None

    def close(self):
        self.dev.close()


def _candidates_linux():
    """(chemin hidraw, [indices de périphérique]) pour chaque interface Logitech."""
    out = []
    base = "/sys/class/hidraw"
    for name in sorted(os.listdir(base)) if os.path.isdir(base) else []:
        try:
            with open(os.path.join(base, name, "device", "uevent")) as f:
                uevent = dict(l.strip().split("=", 1) for l in f if "=" in l)
            bus, vid, pid = (int(v, 16) for v in uevent["HID_ID"].split(":"))
        except (OSError, KeyError, ValueError):
            continue
        if vid != LOGI_VID:
            continue
        path = "/dev/" + name
        if pid in RECEIVER_PIDS:
            try:
                with open(os.path.join(base, name, "device", "report_descriptor"), "rb") as f:
                    desc = f.read()
            except OSError:
                desc = b""
            if b"\x06\x00\xff" in desc:  # interface HID++ (usage page 0xFF00)
                out.append((path, list(range(1, 7))))
        elif bus == 0x0005:  # Bluetooth direct
            out.append((path, [BT_DEVIDX]))
    return [(HidrawTransport, p, idx) for p, idx in out]


def _candidates_hidapi():
    import hid

    out = []
    for d in hid.enumerate(LOGI_VID, 0):
        up, u, pid = d.get("usage_page"), d.get("usage"), d.get("product_id")
        if pid in RECEIVER_PIDS and up == 0xFF00 and u == 0x0002:
            out.append((HidapiTransport, d["path"], list(range(1, 7))))
        elif pid not in RECEIVER_PIDS and up == 0xFF43 and u == 0x0602:
            out.append((HidapiTransport, d["path"], [BT_DEVIDX]))
    return out


def _candidates():
    return _candidates_linux() if sys.platform.startswith("linux") else _candidates_hidapi()


# --------------------------------------------------------------------------- HID++ 2.0


def request(t, devidx, feat_idx, fn, params=b"", timeout_ms=400):
    func = (fn << 4) | SW_ID
    msg = bytes([REPORT_LONG, devidx, feat_idx, func]) + bytes(params)
    t.write(msg.ljust(20, b"\0"))
    deadline = time.monotonic() + timeout_ms / 1000
    while True:
        left = (deadline - time.monotonic()) * 1000
        if left <= 0:
            raise TimeoutError("pas de réponse")
        r = t.read(left)
        if not r or len(r) < 6 or r[0] not in (REPORT_SHORT, REPORT_LONG) or r[1] != devidx:
            continue
        if r[2] == 0xFF and r[3] == feat_idx and r[4] == func:  # erreur HID++ 2.0
            raise HidppError(f"erreur HID++ 0x{r[5]:02x}")
        if r[0] == REPORT_SHORT and r[2] == 0x8F and r[3] == feat_idx:  # erreur HID++ 1.0
            raise HidppError(f"erreur récepteur 0x{r[5]:02x}")
        if r[2] == feat_idx and r[3] == func:
            return r[4:]


def feature_index(t, devidx, feature, timeout_ms=400):
    idx = request(t, devidx, 0x00, 0, feature.to_bytes(2, "big"), timeout_ms)[0]
    if idx == 0:
        raise HidppError(f"feature 0x{feature:04x} non supportée")
    return idx


def device_name(t, devidx, timeout_ms=400):
    idx = feature_index(t, devidx, FEAT_NAME, timeout_ms)
    length = request(t, devidx, idx, 0)[0]
    name = b""
    while len(name) < length:
        chunk = request(t, devidx, idx, 1, bytes([len(name)]))
        name += chunk[: length - len(name)]
    return name.decode("utf-8", "replace")


def device_type(t, devidx):
    idx = feature_index(t, devidx, FEAT_NAME)
    return request(t, devidx, idx, 2)[0]  # getDeviceType


def _load_cached_idx():
    try:
        with open(CACHE_FILE) as f:
            return int(json.load(f)["devidx"])
    except Exception:
        return None


def _save_cached_idx(devidx):
    try:
        os.makedirs(os.path.dirname(CACHE_FILE), exist_ok=True)
        with open(CACHE_FILE, "w") as f:
            json.dump({"devidx": devidx}, f)
    except OSError:
        pass


def find_mouse(name_filter=None):
    """Retourne (transport ouvert, devidx, nom) de la souris à piloter.

    Avec name_filter : le premier périphérique dont le nom le contient.
    Sinon : le premier périphérique de pointage (souris, trackball, pavé) qui a Easy-Switch.
    """
    wanted = (name_filter or "").strip().lower()
    cached = _load_cached_idx()
    errors = []
    for cls, path, indices in _candidates():
        if cached in indices:
            indices = [cached] + [i for i in indices if i != cached]
        try:
            t = cls(path)
        except Exception as e:
            errors.append(f"{path}: {e}")
            continue
        for devidx in indices:
            try:
                name = device_name(t, devidx, timeout_ms=250)
                if wanted:
                    ok = wanted in name.lower()
                    why = "nom différent"
                else:
                    ok = device_type(t, devidx) in POINTING_TYPES
                    why = "pas une souris"
                if ok:
                    feature_index(t, devidx, FEAT_CHANGE_HOST)  # Easy-Switch obligatoire
            except Exception as e:
                errors.append(f"{path}#{devidx}: {e}")
                continue
            if ok:
                if devidx != BT_DEVIDX:
                    _save_cached_idx(devidx)
                return t, devidx, name
            errors.append(f"{path}#{devidx}: {name} ({why})")
        t.close()
    what = f"« {name_filter} »" if wanted else "Logitech avec Easy-Switch"
    detail = "\n  ".join(errors) or "aucune interface Logitech HID++ trouvée"
    raise RuntimeError(f"souris {what} introuvable :\n  {detail}")


def host_info(t, devidx):
    idx = feature_index(t, devidx, FEAT_CHANGE_HOST)
    r = request(t, devidx, idx, 0)  # getHostInfo -> nbHost, currHost
    return idx, r[0], r[1]


def switch(channel, name_filter=None):
    """Bascule vers le canal 1..3. Retourne un message."""
    t, devidx, name = find_mouse(name_filter)
    try:
        idx, nb, cur = host_info(t, devidx)
        if not 1 <= channel <= nb:
            raise ValueError(f"canal {channel} invalide (1 à {nb})")
        if cur == channel - 1:
            return f"{name} est déjà sur le canal {channel}"
        # setCurrentHost : la souris se déconnecte aussitôt, elle ne répond pas.
        t.write(bytes([REPORT_LONG, devidx, idx, (1 << 4) | SW_ID, channel - 1]).ljust(20, b"\0"))
        return f"{name} : canal {cur + 1} -> {channel}"
    finally:
        t.close()


def probe(name_filter=None):
    t, devidx, name = find_mouse(name_filter)
    try:
        idx, nb, cur = host_info(t, devidx)
        via = "Bluetooth" if devidx == BT_DEVIDX else f"récepteur, emplacement {devidx}"
        return f"{name} via {via} ({t.path}) : canal actuel {cur + 1} sur {nb}"
    finally:
        t.close()


def main(argv):
    args = argv[1:]
    name_filter = None
    if len(args) >= 2 and args[0] == "--name":
        name_filter, args = args[1], args[2:]
    if len(args) != 1 or args[0] in ("-h", "--help"):
        print(__doc__)
        return 2
    try:
        if args[0] == "--probe":
            print(probe(name_filter))
        else:
            print(switch(int(args[0]), name_filter))
        return 0
    except Exception as e:
        print(f"lift_switch : {e}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv))
