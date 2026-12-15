# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 Mathias Truel
# /// script
# requires-python = ">=3.9"
# dependencies = ["hidapi"]
# ///
"""Edge Switch (Windows): a screen edge sends the Logitech mouse to the other computer.

  edge_switch_windows.py              background service (started at login, no window)
  edge_switch_windows.py --settings   settings window

Settings: %LOCALAPPDATA%\\edge-switch\\config.json (reloaded automatically by the service).
Log     : %LOCALAPPDATA%\\edge-switch\\edge-switch.log
"""
import ctypes
import json
import logging
import os
import queue
import sys
import threading
import time
import tkinter as tk
from ctypes import wintypes
from tkinter import ttk

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import lift_switch  # noqa: E402

POLL_MS = 30
COOLDOWN_S = 2.0
WARP_PX = 150
MAX_DOTS = 30

DATA_DIR = os.path.join(os.environ.get("LOCALAPPDATA", "."), "edge-switch")
CONFIG_FILE = os.path.join(DATA_DIR, "config.json")
DEFAULTS = {
    "edge": "right",          # left / right / top / bottom
    "target_channel": 2,      # Easy-Switch channel of the other computer
    "dwell_ms": 250,          # time against the edge before switching
    "capture_keyboard": True, # typing goes to a small window while the mouse is away
    "mouse_name": "",         # part of the mouse name; empty = first Logitech mouse with Easy-Switch
}
EDGES = [("left", "Left"), ("right", "Right"), ("top", "Top"), ("bottom", "Bottom")]

os.makedirs(DATA_DIR, exist_ok=True)
logging.basicConfig(
    filename=os.path.join(DATA_DIR, "edge-switch.log"),
    level=logging.INFO,
    format="%(asctime)s %(message)s",
)

user32 = ctypes.windll.user32
try:
    ctypes.windll.shcore.SetProcessDpiAwareness(2)  # physical pixels, even with display scaling
except Exception:
    user32.SetProcessDPIAware()


def load_config():
    cfg = dict(DEFAULTS)
    try:
        with open(CONFIG_FILE, encoding="utf-8") as f:
            cfg.update({k: v for k, v in json.load(f).items() if k in DEFAULTS})
    except (OSError, ValueError):
        pass
    return cfg


def save_config(cfg):
    with open(CONFIG_FILE, "w", encoding="utf-8") as f:
        json.dump(cfg, f, indent=2)


def mtime(path):
    try:
        st = os.stat(path)
        return (st.st_mtime, st.st_size)
    except OSError:
        return None


# ---------------------------------------------------------------- monitors and pointer

MONITOR_DEFAULTTONULL = 0
MONITOR_DEFAULTTONEAREST = 2
MONITOR_DEFAULTTOPRIMARY = 1


class MONITORINFO(ctypes.Structure):
    _fields_ = [
        ("cbSize", wintypes.DWORD),
        ("rcMonitor", wintypes.RECT),
        ("rcWork", wintypes.RECT),
        ("dwFlags", wintypes.DWORD),
    ]


user32.MonitorFromPoint.argtypes = [wintypes.POINT, wintypes.DWORD]
user32.MonitorFromPoint.restype = ctypes.c_void_p
user32.GetMonitorInfoW.argtypes = [ctypes.c_void_p, ctypes.POINTER(MONITORINFO)]


def monitor_info(x, y, flag=MONITOR_DEFAULTTONEAREST):
    mi = MONITORINFO()
    mi.cbSize = ctypes.sizeof(MONITORINFO)
    hmon = user32.MonitorFromPoint(wintypes.POINT(x, y), flag)
    return mi if hmon and user32.GetMonitorInfoW(hmon, ctypes.byref(mi)) else None


def cursor_pos():
    pt = wintypes.POINT()
    if not user32.GetCursorPos(ctypes.byref(pt)):  # locked screen, etc.
        return None
    return pt.x, pt.y


def at_edge(x, y, edge):
    """True if the pointer is on the chosen edge of a monitor, with no other monitor beyond it."""
    mi = monitor_info(x, y)
    if not mi:
        return False
    r = mi.rcMonitor
    beyond = {
        "left": (x <= r.left, (x - 1, y)),
        "right": (x >= r.right - 1, (x + 1, y)),
        "top": (y <= r.top, (x, y - 1)),
        "bottom": (y >= r.bottom - 1, (x, y + 1)),
    }
    on_edge, (bx, by) = beyond.get(edge, (False, (x, y)))
    return on_edge and not user32.MonitorFromPoint(wintypes.POINT(bx, by), MONITOR_DEFAULTTONULL)


def inward(x, y, edge):
    return {
        "left": (x + WARP_PX, y),
        "right": (x - WARP_PX, y),
        "top": (x, y + WARP_PX),
        "bottom": (x, y - WARP_PX),
    }.get(edge, (x, y))


# ---------------------------------------------------------------- keystroke capture
#
# The keyboard is never disabled: while capturing, each key press goes to the small window
# instead (one dot per character, nothing is stored). Key releases always pass through,
# so no key can get "stuck".
# Safety: if the script crashes or hangs, Windows removes the hook and the keyboard comes back.

WH_KEYBOARD_LL = 13
WM_KEYDOWN, WM_SYSKEYDOWN = 0x0100, 0x0104
VK_BACK, VK_ESCAPE, VK_SPACE = 0x08, 0x1B, 0x20
PRINTABLE = set(range(0x30, 0x5B)) | set(range(0x60, 0x70)) | set(range(0xBA, 0xE3)) | {VK_SPACE}
LRESULT = ctypes.c_ssize_t


class KBDLLHOOKSTRUCT(ctypes.Structure):
    _fields_ = [
        ("vkCode", wintypes.DWORD),
        ("scanCode", wintypes.DWORD),
        ("flags", wintypes.DWORD),
        ("time", wintypes.DWORD),
        ("dwExtraInfo", ctypes.c_size_t),
    ]


HOOKPROC = ctypes.WINFUNCTYPE(LRESULT, ctypes.c_int, wintypes.WPARAM, wintypes.LPARAM)
user32.SetWindowsHookExW.argtypes = [ctypes.c_int, HOOKPROC, wintypes.HINSTANCE, wintypes.DWORD]
user32.SetWindowsHookExW.restype = ctypes.c_void_p
user32.CallNextHookEx.argtypes = [ctypes.c_void_p, ctypes.c_int, wintypes.WPARAM, wintypes.LPARAM]
user32.CallNextHookEx.restype = LRESULT


class KeyboardCapture:
    def __init__(self):
        self.capturing = False
        self.events = queue.Queue()  # "key", "back", "esc" -> read by the window
        self.available = True
        self._proc = HOOKPROC(self._hook)  # keep a reference, or the callback is freed

    def _hook(self, code, wparam, lparam):
        if code == 0 and self.capturing and wparam in (WM_KEYDOWN, WM_SYSKEYDOWN):
            vk = ctypes.cast(lparam, ctypes.POINTER(KBDLLHOOKSTRUCT)).contents.vkCode
            if vk == VK_ESCAPE:
                self.capturing = False
                self.events.put("esc")
            elif vk == VK_BACK:
                self.events.put("back")
            elif vk in PRINTABLE:
                self.events.put("key")
            return 1  # key sent to the capture window instead
        return user32.CallNextHookEx(None, code, wparam, lparam)

    def run(self):
        """Dedicated thread: the hook needs a message loop."""
        if not user32.SetWindowsHookExW(WH_KEYBOARD_LL, self._proc, None, 0):
            self.available = False
            logging.warning("keyboard hook refused by Windows: typing capture disabled")
            return
        msg = wintypes.MSG()
        while user32.GetMessageW(ctypes.byref(msg), None, 0, 0) > 0:
            user32.TranslateMessage(ctypes.byref(msg))
            user32.DispatchMessageW(ctypes.byref(msg))


class CaptureWindow:
    """Small always-on-top window, bottom-right of the primary monitor."""

    def __init__(self, root, on_close):
        self.win = tk.Toplevel(root)
        self.win.withdraw()
        self.win.overrideredirect(True)
        self.win.attributes("-topmost", True)
        self.win.configure(bg="#1e1e1e", highlightthickness=1, highlightbackground="#444")
        header = tk.Frame(self.win, bg="#1e1e1e")
        header.pack(fill="x", padx=(16, 8), pady=(8, 0))
        tk.Label(header, text="🖱  Mouse is on the other computer: typing captured",
                 fg="white", bg="#1e1e1e", font=("Segoe UI", 11, "bold")).pack(side="left")
        close = tk.Label(header, text="✕", fg="white", bg="#3a3a3a", font=("Segoe UI", 12),
                         padx=8, cursor="hand2")
        close.pack(side="right")
        self.dots = tk.Label(self.win, text=" ", fg="#8ab4f8", bg="#1e1e1e",
                             font=("Consolas", 16), width=MAX_DOTS + 4, anchor="w")
        self.dots.pack(anchor="w", padx=16, pady=4)
        tk.Label(self.win, text="Esc, click, ✕ or move the pointer to get the keyboard back", fg="#999", bg="#1e1e1e",
                 font=("Segoe UI", 9)).pack(anchor="w", padx=16, pady=(0, 12))
        for w in [self.win, header, close, *self.win.winfo_children(), *header.winfo_children()]:
            w.bind("<Button-1>", lambda _e: on_close())
        self.count = 0

    def show(self):
        self.count = 0
        self._render()
        self.win.update_idletasks()
        mi = monitor_info(0, 0, MONITOR_DEFAULTTOPRIMARY)
        work = mi.rcWork if mi else wintypes.RECT(0, 0, self.win.winfo_screenwidth(), self.win.winfo_screenheight())
        x = work.right - self.win.winfo_reqwidth() - 24
        y = work.bottom - self.win.winfo_reqheight() - 24
        self.win.geometry(f"+{x}+{y}")
        self.win.deiconify()
        self.win.lift()

    def hide(self):
        self.win.withdraw()
        self.count = 0

    def key(self, ev):
        self.count = max(0, self.count - 1) if ev == "back" else self.count + 1
        self._render()

    def _render(self):
        n = self.count
        self.dots.config(text=("•" * min(n, MAX_DOTS) + (f" +{n - MAX_DOTS}" if n > MAX_DOTS else "")) or " ")


# ---------------------------------------------------------------- background service


class Service:
    def __init__(self):
        self.root = tk.Tk()
        self.root.withdraw()
        self.cfg = load_config()
        self.cfg_stamp = mtime(CONFIG_FILE)
        self.self_stamp = mtime(os.path.abspath(__file__))
        self.capture = KeyboardCapture()
        threading.Thread(target=self.capture.run, daemon=True).start()
        self.window = CaptureWindow(self.root, self.release)
        self.captured_at = None  # pointer position when capture started
        self.edge_since = 0.0
        self.blocked = False
        self.cooldown_until = 0.0
        self.last_check = 0.0
        logging.info("started: %s", self.cfg)

    def run(self):
        self.root.after(POLL_MS, self.tick)
        self.root.mainloop()

    def start_capture(self):
        if not self.capture.available:
            return
        time.sleep(0.05)
        self.captured_at = cursor_pos()
        self.capture.capturing = True
        self.window.show()
        logging.info("typing captured")

    def release(self):
        self.capture.capturing = False
        self.window.hide()
        self.captured_at = None

    def housekeeping(self, now):
        """Once a second: reload settings, and stop if the script was updated."""
        if now - self.last_check < 1.0:
            return
        self.last_check = now
        stamp = mtime(CONFIG_FILE)
        if stamp != self.cfg_stamp:
            self.cfg_stamp = stamp
            self.cfg = load_config()
            logging.info("settings reloaded: %s", self.cfg)
        if mtime(os.path.abspath(__file__)) != self.self_stamp:
            logging.info("script updated: stopping (the installer starts the new version)")
            self.release()
            self.root.destroy()

    def tick(self):
        try:
            self._tick()
        except Exception:
            logging.exception("error: keyboard released for safety")
            try:
                self.release()
            except Exception:
                self.capture.capturing = False
        if self.root.winfo_exists():
            self.root.after(POLL_MS, self.tick)

    def _tick(self):
        now = time.monotonic()
        self.housekeeping(now)

        while not self.capture.events.empty():
            ev = self.capture.events.get_nowait()
            if ev == "esc":
                self.release()
            elif self.capture.capturing:
                self.window.key(ev)

        pos = cursor_pos()
        if pos is None:
            return
        x, y = pos
        if self.capture.capturing:
            if pos != self.captured_at:  # the pointer moved: the mouse is back
                self.release()
            return

        edge = self.cfg["edge"]
        if not at_edge(x, y, edge):
            self.edge_since, self.blocked = 0.0, False  # re-armed as soon as the pointer leaves the edge
            return
        if self.blocked or now < self.cooldown_until:
            return
        if not self.edge_since:
            self.edge_since = now
            return
        if now - self.edge_since < self.cfg["dwell_ms"] / 1000:
            return
        self.blocked = True
        self.cooldown_until = now + COOLDOWN_S
        try:
            changed, result = lift_switch.switch(int(self.cfg["target_channel"]), self.cfg["mouse_name"] or None)
        except Exception as e:
            logging.warning("switch failed: %s", e)
            return
        logging.info(result)
        user32.SetCursorPos(*inward(x, y, edge))  # so it is not against the edge when the mouse comes back
        if self.cfg["capture_keyboard"] and changed:
            self.start_capture()


# ---------------------------------------------------------------- settings window


def settings_window():
    cfg = load_config()
    root = tk.Tk()
    root.title("Edge Switch settings")
    root.resizable(False, False)
    frm = ttk.Frame(root, padding=16)
    frm.grid()

    ttk.Label(frm, text="Mouse switching", font=("Segoe UI", 10, "bold")).grid(column=0, row=0, columnspan=4, sticky="w")
    ttk.Label(frm, text="Screen edge:").grid(column=0, row=1, sticky="w", pady=(8, 0))
    edge = tk.StringVar(value=cfg["edge"])
    for i, (val, label) in enumerate(EDGES):
        ttk.Radiobutton(frm, text=label, value=val, variable=edge).grid(column=i, row=2, sticky="w", padx=(0, 12))

    ttk.Label(frm, text="Other computer's channel:").grid(column=0, row=3, sticky="w", pady=(10, 0))
    channel = tk.IntVar(value=cfg["target_channel"])
    ttk.Spinbox(frm, from_=1, to=3, width=5, textvariable=channel, state="readonly").grid(column=1, row=3, sticky="w", pady=(10, 0))

    ttk.Label(frm, text="Delay before switching (ms):").grid(column=0, row=4, sticky="w", pady=(6, 0))
    dwell = tk.IntVar(value=cfg["dwell_ms"])
    ttk.Spinbox(frm, from_=50, to=2000, increment=50, width=7, textvariable=dwell).grid(column=1, row=4, sticky="w", pady=(6, 0))

    ttk.Label(frm, text="Mouse name:").grid(column=0, row=5, sticky="w", pady=(6, 0))
    mouse_name = tk.StringVar(value=cfg["mouse_name"])
    ttk.Entry(frm, width=24, textvariable=mouse_name).grid(column=1, row=5, columnspan=3, sticky="w", pady=(6, 0))
    ttk.Label(frm, foreground="#666", text="Leave empty to detect it automatically.").grid(
        column=1, row=6, columnspan=3, sticky="w")

    ttk.Separator(frm).grid(column=0, row=7, columnspan=4, sticky="ew", pady=12)
    ttk.Label(frm, text="Keyboard", font=("Segoe UI", 10, "bold")).grid(column=0, row=8, columnspan=4, sticky="w")
    capture = tk.BooleanVar(value=cfg["capture_keyboard"])
    ttk.Checkbutton(frm, text="Capture typing while the mouse is on the other computer", variable=capture).grid(
        column=0, row=9, columnspan=4, sticky="w", pady=(6, 0))
    ttk.Label(frm, foreground="#666", wraplength=420, text=(
        "Keystrokes go to a small window in the bottom-right corner (shown as •••) instead "
        "of the app. Esc, a click or moving the pointer give the keyboard back.")).grid(
        column=0, row=10, columnspan=4, sticky="w")

    ttk.Separator(frm).grid(column=0, row=11, columnspan=4, sticky="ew", pady=12)
    status = tk.StringVar(value="")
    ttk.Label(frm, textvariable=status, wraplength=420).grid(column=0, row=12, columnspan=4, sticky="w")

    def probe():
        status.set("Looking for the mouse…")
        root.update_idletasks()
        try:
            status.set(lift_switch.probe(mouse_name.get().strip() or None))
        except Exception as e:
            status.set(str(e).splitlines()[0])

    def save():
        try:
            new = {
                "edge": edge.get(),
                "target_channel": min(3, max(1, int(channel.get()))),
                "dwell_ms": min(2000, max(50, int(dwell.get()))),
                "capture_keyboard": bool(capture.get()),
                "mouse_name": mouse_name.get().strip(),
            }
        except (tk.TclError, ValueError):
            status.set("Invalid value.")
            return
        save_config(new)
        status.set("Saved. The service applies the settings within a second.")

    btns = ttk.Frame(frm)
    btns.grid(column=0, row=13, columnspan=4, sticky="e", pady=(12, 0))
    ttk.Button(btns, text="Test the mouse", command=probe).pack(side="left", padx=4)
    ttk.Button(btns, text="Save", command=save).pack(side="left", padx=4)
    ttk.Button(btns, text="Close", command=root.destroy).pack(side="left", padx=4)
    root.mainloop()


def main():
    if "--settings" in sys.argv:
        settings_window()
        return
    # Only one instance of the service at a time.
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.CreateMutexW(None, False, "Local\\edge-switch-logitech")
    if ctypes.get_last_error() == 183:  # ERROR_ALREADY_EXISTS
        return
    Service().run()


if __name__ == "__main__":
    main()
