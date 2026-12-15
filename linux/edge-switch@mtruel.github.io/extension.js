// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Mathias Truel
//
// Edge Switch: push the pointer against a screen edge and the Logitech mouse switches to
// another Easy-Switch channel (another computer). Settings are in prefs.js.

import GLib from 'gi://GLib';
import Clutter from 'gi://Clutter';
import St from 'gi://St';
import Shell from 'gi://Shell';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import * as Hidpp from './hidpp.js';

const POLL_MS = 40;             // how often the pointer position is read
const COOLDOWN_MS = 2000;       // minimum time between two switches
const WARP_PX = 150;            // the pointer is moved away from the edge after a switch
const NOTIFY_EVERY_MS = 60000;  // at most one error notification per minute
const MAX_DOTS = 30;

export default class EdgeSwitchExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._edgeSince = 0;
        this._blocked = false;
        this._cooldownUntil = 0;
        this._lastNotify = 0;
        this._timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, POLL_MS, () => {
            this._tick();
            return GLib.SOURCE_CONTINUE;
        });
    }

    disable() {
        this._release();
        if (this._timer)
            GLib.source_remove(this._timer);
        this._timer = 0;
        this._settings = null;
    }

    // ------------------------------------------------------------------ edge detection

    // True if the pointer is on the chosen edge of a monitor, with no other monitor beyond it.
    _atEdge(x, y) {
        const mons = Main.layoutManager.monitors;
        const inX = m => x >= m.x && x < m.x + m.width;
        const inY = m => y >= m.y && y < m.y + m.height;
        const c = mons.find(m => inX(m) && inY(m));
        if (!c)
            return false;
        switch (this._settings.get_string('edge')) {
        case 'left':
            return x <= c.x && !mons.some(m => m.x + m.width === c.x && inY(m));
        case 'right':
            return x >= c.x + c.width - 1 && !mons.some(m => m.x === c.x + c.width && inY(m));
        case 'top':
            return y <= c.y && !mons.some(m => m.y + m.height === c.y && inX(m));
        case 'bottom':
            return y >= c.y + c.height - 1 && !mons.some(m => m.y === c.y + c.height && inX(m));
        }
        return false;
    }

    _inward(x, y) {
        switch (this._settings.get_string('edge')) {
        case 'left': return [x + WARP_PX, y];
        case 'right': return [x - WARP_PX, y];
        case 'top': return [x, y + WARP_PX];
        default: return [x, y - WARP_PX];
        }
    }

    _tick() {
        if (this._grab || this._panel) {
            this._watchCapture();
            return;
        }
        const [x, y] = global.get_pointer();
        const now = GLib.get_monotonic_time() / 1000;
        if (!this._atEdge(x, y)) {
            this._edgeSince = 0;
            this._blocked = false;  // re-armed as soon as the pointer leaves the edge
            return;
        }
        if (this._blocked || now < this._cooldownUntil)
            return;
        if (!this._edgeSince) {
            this._edgeSince = now;
            return;
        }
        if (now - this._edgeSince < this._settings.get_int('dwell-ms'))
            return;
        this._blocked = true;
        this._cooldownUntil = now + COOLDOWN_MS;
        this._switch(x, y).catch(e => this._reportError(e));
    }

    async _switch(x, y) {
        const channel = this._settings.get_int('target-channel');
        const name = this._settings.get_string('mouse-name');
        const result = await Hidpp.switchChannel(channel, name);
        if (!this._settings || !result.changed)  // disabled meanwhile, or already there
            return;
        this._warp(...this._inward(x, y));
        if (this._settings.get_boolean('capture-keyboard'))
            this._capture();
    }

    _reportError(e) {
        console.warn(`Edge Switch: ${e.message}`);
        const now = GLib.get_monotonic_time() / 1000;
        if (!this._settings || now - this._lastNotify < NOTIFY_EVERY_MS)
            return;
        this._lastNotify = now;
        try {
            Main.notify('Edge Switch: could not switch the mouse', e.message.split('\n')[0]);
        } catch {}
    }

    // Move the pointer away from the edge, so it isn't already there when the mouse comes back.
    _warp(x, y) {
        try {
            const seat = global.backend?.get_default_seat?.() ??
                Clutter.get_default_backend().get_default_seat();
            seat.warp_pointer(x, y);
        } catch (e) {
            console.warn(`Edge Switch: cannot move the pointer: ${e.message}`);
        }
    }

    // ------------------------------------------------------------------ keystroke capture
    //
    // The keyboard is never disabled: keystrokes go to a small panel in the bottom-right
    // corner, which shows one dot per character. Nothing is stored, only a count is kept.
    // Esc, a click, the ✕ button or any pointer movement give the keyboard back.

    _capture() {
        if (this._panel)
            return;
        // On any error, the keyboard is given back at once.
        try {
            this._buildPanel();
            this._grab = Main.pushModal(this._panel, {actionMode: Shell.ActionMode.NONE});
            // Connected right after taking the keyboard, before anything else can fail.
            this._panel.connect('captured-event', (_actor, event) => {
                try {
                    return this._onCapturedEvent(event);
                } catch (e) {
                    console.error(`Edge Switch: ${e.message}`);
                    this._release();
                    return Clutter.EVENT_PROPAGATE;
                }
            });
            this._panel.grab_key_focus();
            // Reference point used to detect that the mouse is back (see _watchCapture).
            this._capturedAt = null;
            this._captureStart = GLib.get_monotonic_time() / 1000;
        } catch (e) {
            console.error(`Edge Switch: cannot capture keystrokes, keyboard released: ${e.message}`);
            this._release();
        }
    }

    _buildPanel() {
        const panel = new St.BoxLayout({
            reactive: true,
            can_focus: true,
            style: 'background-color: rgba(30,30,30,0.92); border-radius: 12px; padding: 10px 12px 12px 16px;' +
                   'border: 1px solid rgba(255,255,255,0.15); min-width: 340px;',
        });
        if ('orientation' in panel)
            panel.orientation = Clutter.Orientation.VERTICAL;
        else
            panel.vertical = true;
        this._panel = panel;

        // Title and close button
        const header = new St.BoxLayout();
        header.add_child(new St.Label({
            text: '🖱  Mouse is on the other computer: typing captured',
            style: 'color: white; font-weight: bold; font-size: 11pt;',
            y_align: Clutter.ActorAlign.CENTER,
            x_expand: true,
        }));
        const close = new St.Button({
            label: '✕',
            reactive: true,
            style: 'color: white; font-size: 13pt; padding: 2px 8px; border-radius: 6px;' +
                   'background-color: rgba(255,255,255,0.12);',
        });
        close.connect('clicked', () => this._release());
        header.add_child(close);
        panel.add_child(header);

        this._dots = new St.Label({
            text: ' ',
            style: 'color: #8ab4f8; font-size: 16pt; font-family: monospace; padding: 6px 0;',
        });
        panel.add_child(this._dots);
        panel.add_child(new St.Label({
            text: 'Esc, click, ✕ or move the pointer to get the keyboard back',
            style: 'color: rgba(255,255,255,0.6); font-size: 9pt;',
        }));

        Main.layoutManager.addTopChrome(panel);
        const place = () => {
            const mon = Main.layoutManager.primaryMonitor;
            if (!mon || !this._panel)
                return;
            panel.set_position(
                mon.x + mon.width - panel.width - 24,
                mon.y + mon.height - panel.height - 24);
        };
        panel.connect('notify::width', place);
        panel.connect('notify::height', place);
        place();
        this._count = 0;
    }

    // Safety net that doesn't rely on events, called on every tick while capturing:
    // if the pointer moves (mouse back, or touchpad), the keyboard is given back.
    _watchCapture() {
        const [x, y] = global.get_pointer();
        const now = GLib.get_monotonic_time() / 1000;
        // First 400 ms: let the pointer move away from the edge (warp) settle.
        if (now - this._captureStart < 400 || !this._capturedAt) {
            this._capturedAt = [x, y];
            return;
        }
        if (x !== this._capturedAt[0] || y !== this._capturedAt[1])
            this._release();
    }

    _onCapturedEvent(event) {
        switch (event.type()) {
        case Clutter.EventType.KEY_PRESS: {
            const sym = event.get_key_symbol();
            if (sym === Clutter.KEY_Escape) {
                this._release();
                break;
            }
            if (sym === Clutter.KEY_BackSpace) {
                this._count = Math.max(0, this._count - 1);
            } else {
                const u = event.get_key_unicode();
                const code = typeof u === 'string' ? u.codePointAt(0) ?? 0 : u;
                if (code >= 32)
                    this._count++;
            }
            this._showDots();
            break;
        }
        case Clutter.EventType.BUTTON_PRESS:
            this._release();
            break;
        }
        return Clutter.EVENT_STOP;
    }

    _showDots() {
        if (!this._dots)
            return;
        const n = this._count;
        const dots = '•'.repeat(Math.min(n, MAX_DOTS)) + (n > MAX_DOTS ? ` +${n - MAX_DOTS}` : '');
        this._dots.text = dots || ' ';
    }

    _release() {
        const grab = this._grab;
        const panel = this._panel;
        this._grab = null;
        this._panel = null;
        this._dots = null;
        this._count = 0;
        this._capturedAt = null;
        try {
            if (grab)
                Main.popModal(grab);
        } catch (e) {
            console.error(`Edge Switch: popModal: ${e.message}`);
        }
        try {
            panel?.destroy();
        } catch (e) {
            console.error(`Edge Switch: ${e.message}`);
        }
    }
}
