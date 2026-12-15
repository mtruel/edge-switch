// Edge Switch : un bord de l'écran -> la souris Logitech passe sur un autre canal Easy-Switch.
// Réglages (bord, canal, délai, capture du clavier) : prefs.js.
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Clutter from 'gi://Clutter';
import St from 'gi://St';
import Shell from 'gi://Shell';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const POLL_MS = 40;                 // fréquence de lecture du pointeur
const COOLDOWN_MS = 2000;           // délai minimum entre deux bascules
const WARP_PX = 150;                // le pointeur est écarté du bord après la bascule
const MOUSE_DEVICE_MATCH = 'LIFT';  // morceau du nom de la souris (cat /proc/bus/input/devices)
const MAX_DOTS = 30;

export default class EdgeSwitch extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._edgeSince = 0;
        this._blocked = false;
        this._cooldownUntil = 0;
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

    // ------------------------------------------------------------------ détection du bord

    // Vrai si le pointeur est sur le bord choisi d'un écran, sans autre écran au-delà.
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
            this._blocked = false;  // réarmé dès que le pointeur quitte le bord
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
        this._switch(x, y);
    }

    _switch(x, y) {
        const script = this.dir.get_child('lift_switch.py').get_path();
        const channel = this._settings.get_int('target-channel');
        try {
            const proc = Gio.Subprocess.new(
                ['python3', script, String(channel)],
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_MERGE);
            proc.communicate_utf8_async(null, null, (p, res) => {
                try {
                    const [, out] = p.communicate_utf8_finish(res);
                    if (!p.get_successful()) {
                        console.warn(`[edge-switch] échec : ${out.trim()}`);
                        return;
                    }
                    console.log(`[edge-switch] ${out.trim()}`);
                    this._warp(...this._inward(x, y));
                    if (this._settings?.get_boolean('capture-keyboard') && !out.includes('déjà'))
                        this._capture();
                } catch (e) {
                    console.error(`[edge-switch] ${e}`);
                }
            });
        } catch (e) {
            console.error(`[edge-switch] ${e}`);
        }
    }

    // Écarte le pointeur du bord, pour qu'au retour de la souris il ne soit pas déjà collé.
    _warp(x, y) {
        try {
            const seat = global.backend?.get_default_seat?.() ??
                Clutter.get_default_backend().get_default_seat();
            seat.warp_pointer(x, y);
        } catch (e) {
            console.warn(`[edge-switch] warp impossible : ${e}`);
        }
    }

    // ------------------------------------------------------------------ capture de la frappe
    //
    // Le clavier n'est pas désactivé : la frappe va dans une petite fenêtre en bas à droite,
    // qui n'affiche qu'un point par caractère. Rien n'est enregistré, seul le nombre est compté.
    // Échap, un clic, ou un mouvement de la souris revenue rendent le clavier aux applications.

    _capture() {
        if (this._panel)
            return;
        // Tout est fait sous try/catch : en cas d'erreur, le clavier est rendu aussitôt.
        try {
            this._buildPanel();
            this._grab = Main.pushModal(this._panel, {actionMode: Shell.ActionMode.NONE});
            // Branché juste après la prise du clavier, avant tout ce qui pourrait échouer.
            this._panel.connect('captured-event', (_actor, event) => {
                try {
                    return this._onCapturedEvent(event);
                } catch (e) {
                    console.error(`[edge-switch] ${e}`);
                    this._release();
                    return Clutter.EVENT_PROPAGATE;
                }
            });
            this._panel.grab_key_focus();
            // Point de référence pour détecter le retour de la souris (voir _watchCapture).
            this._capturedAt = null;
            this._captureStart = GLib.get_monotonic_time() / 1000;
            console.log('[edge-switch] frappe capturée');
        } catch (e) {
            console.error(`[edge-switch] capture impossible, clavier rendu : ${e}`);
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

        // Titre + croix de fermeture
        const header = new St.BoxLayout();
        header.add_child(new St.Label({
            text: '🖱  Souris sur l\'autre PC : frappe capturée',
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
            text: 'Échap, clic, ✕ ou bouger la souris : rendre le clavier',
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

    // Sécurité indépendante des événements : appelée à chaque tick pendant la capture.
    // Si le pointeur bouge (souris revenue, ou pavé tactile), le clavier est rendu.
    _watchCapture() {
        const [x, y] = global.get_pointer();
        const now = GLib.get_monotonic_time() / 1000;
        // Les 400 premières ms : on laisse le décalage du pointeur (warp) se terminer.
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
                const code = typeof u === 'string' ? (u.codePointAt(0) ?? 0) : u;
                if (code >= 32)
                    this._count++;
            }
            this._showDots();
            break;
        }
        case Clutter.EventType.MOTION: {
            // Seule la souris elle-même rend le clavier (pas le pavé tactile).
            const name = event.get_source_device()?.get_device_name() ?? '';
            if (name.toUpperCase().includes(MOUSE_DEVICE_MATCH.toUpperCase()))
                this._release();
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
            console.error(`[edge-switch] popModal : ${e}`);
        }
        try {
            panel?.destroy();
        } catch (e) {
            console.error(`[edge-switch] ${e}`);
        }
        if (grab)
            console.log('[edge-switch] clavier rendu');
    }
}
