# Edge Switch

Move your Logitech mouse between two computers by pushing the pointer against the edge of the screen. Think Logitech Flow, but it also works on Linux.

It uses the mouse's own Easy-Switch channels: the mouse really disconnects from one computer and connects to the other. The two computers don't talk to each other, and you don't need Logi Options+.

## How it works

Each computer watches one edge of its screen. If you hold the pointer against that edge for about ¼ second, the mouse switches to the other computer's channel.

Default setup (you can change it in the settings):

| Computer | Edge | Switches to |
|---|---|---|
| Linux | left | channel 1 |
| Windows | right | channel 2 |

## Requirements

- A Logitech mouse with Easy-Switch (mouse, trackball or touchpad), connected over Bluetooth or through a Bolt/Unifying receiver. Tested with a Lift.
- **Linux:** GNOME Shell 50, and permission to talk to the mouse: see [Linux permissions](#linux-permissions). Nothing else to install.
  Older GNOME versions (45 and later) may work but are untested.
- **Windows:** [uv](https://docs.astral.sh/uv/) (recommended, no admin rights needed) or Python 3.

## Install

**Linux**

```bash
./linux/install.sh
```

It builds the extension, installs and enables it, and checks the permissions. Log out and back in to load it.

**Windows**

Connect the mouse to the Windows PC and double-click `windows\install_windows.bat`. The installer uses uv, `py` or `python`, whichever it finds first. It also sets the script to start when you log in.

To check that the mouse is detected, without switching anything, use the **Test** button in the settings, or the command-line tool:

```bash
python3 lift_switch.py --probe          # Windows: uv run lift_switch.py --probe
python3 lift_switch.py --name MX --probe # only a mouse whose name contains "MX"
```

## Settings

- **Linux:** in the Extensions app, open Edge Switch > ⚙. Or run `gnome-extensions prefs edge-switch@mtruel.github.io`.
- **Windows:** in the Start menu, open *Edge Switch Settings*. If the shortcut isn't there, run `%LOCALAPPDATA%\edge-switch\settings.cmd`.

You can set the edge (left, right, top or bottom), the other computer's channel, the delay before switching, and keystroke capture.

By default, the first Logitech mouse with Easy-Switch is used. Keyboards are ignored, even on the same receiver. If you have several Logitech mice, enter part of the right one's name in **Mouse name** (for example `MX`). The **Test** button shows which mouse is found.

## Keystroke capture

This stops you typing into the wrong computer. When the mouse leaves through the screen edge, a small window appears in the bottom-right corner and takes the keystrokes. Each character shows as a dot (•••), so a password doesn't appear on screen. Nothing is recorded.

You get the keyboard back when you:
- press **Esc**;
- click, or click the **✕**;
- move the pointer, for example when the mouse comes back.

The keyboard is never disabled. If something goes wrong, it comes back on its own.

Capture is on by default. You can turn it off in the settings.

> On Windows, capture uses a low-level keyboard hook. Some corporate antivirus software flags this. If the hook is blocked, mouse switching still works.

## Linux permissions

To talk to the mouse, your user needs read and write access to its `/dev/hidraw*` device. By default, only root has it.

- **If you use [Solaar](https://github.com/pwr-Solaar/Solaar)**, you already have it: Solaar installs the needed udev rule.
- **Otherwise**, install Solaar (`sudo apt install solaar`), or add only the rule, then reconnect the mouse:

  ```bash
  sudo tee /etc/udev/rules.d/42-edge-switch-logitech.rules <<'RULE'
  SUBSYSTEM=="hidraw", ATTRS{idVendor}=="046d", TAG+="uaccess"
  SUBSYSTEM=="hidraw", KERNELS=="0005:046D:*", TAG+="uaccess"
  RULE
  sudo udevadm control --reload-rules && sudo udevadm trigger
  ```

  The rule only gives access to Logitech devices, and only to the user logged in at the screen. It is the same rule Solaar uses.

Without it, the extension shows a notification explaining what to do, and so do `install.sh` and the **Test** button.

## Troubleshooting

| Problem | Fix |
|---|---|
| Linux: "No permission to talk to the Logitech device" | See [Linux permissions](#linux-permissions). |
| "No Logitech device found" | The mouse is connected to the other computer, or turned off. |
| Windows: `--probe` fails | Quit Logi Options+ and turn off Logitech Flow. |
| Switching is too sensitive or too slow | Change the delay in the settings. |
| Logs | Linux: `journalctl -f -o cat /usr/bin/gnome-shell \| grep "Edge Switch"`<br>Windows: `%LOCALAPPDATA%\edge-switch\edge-switch.log` |

## Building the GNOME extension package

```bash
./linux/pack.sh
```

It creates `dist/edge-switch@mtruel.github.io.shell-extension.zip`, the file to upload to [extensions.gnome.org](https://extensions.gnome.org/upload/). The Linux extension is pure GJS: it talks to the mouse itself (`hidpp.js`), with no Python.

## License

[GPL-3.0-or-later](LICENSE): you can use, modify and share this code, as long as modified versions you distribute stay under the GPL and keep their source available.

This is an independent project, not affiliated with Logitech. Logitech, Lift, Logi Bolt, Easy-Switch and Logi Options+ are trademarks of Logitech.
