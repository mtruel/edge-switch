// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Mathias Truel
// Fenêtre de réglages : Extensions > Edge Switch, ou `gnome-extensions prefs edge-switch@mtruel.github.io`.
import Adw from 'gi://Adw';
import Gtk from 'gi://Gtk';
import Gio from 'gi://Gio';
import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const EDGES = ['left', 'right', 'top', 'bottom'];
const EDGE_LABELS = ['Gauche', 'Droite', 'Haut', 'Bas'];

export default class EdgeSwitchPrefs extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        window._settings = settings;  // garde les réglages en vie tant que la fenêtre est ouverte
        const page = new Adw.PreferencesPage({title: 'Edge Switch', icon_name: 'input-mouse-symbolic'});

        // --- Bascule
        const switching = new Adw.PreferencesGroup({
            title: 'Bascule de la souris',
            description: 'Pousse le pointeur contre ce bord : la souris passe sur l\'autre PC.',
        });

        const edgeRow = new Adw.ComboRow({
            title: 'Bord de l\'écran',
            model: Gtk.StringList.new(EDGE_LABELS),
            selected: Math.max(0, EDGES.indexOf(settings.get_string('edge'))),
        });
        edgeRow.connect('notify::selected', () => settings.set_string('edge', EDGES[edgeRow.selected]));
        switching.add(edgeRow);

        const channelRow = new Adw.SpinRow({
            title: 'Canal de l\'autre PC',
            subtitle: 'Numéro Easy-Switch (1 à 3) sous la souris',
            adjustment: new Gtk.Adjustment({lower: 1, upper: 3, step_increment: 1}),
        });
        settings.bind('target-channel', channelRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        switching.add(channelRow);

        const dwellRow = new Adw.SpinRow({
            title: 'Délai avant bascule (ms)',
            subtitle: 'Temps à rester collé au bord',
            adjustment: new Gtk.Adjustment({lower: 50, upper: 2000, step_increment: 50}),
        });
        settings.bind('dwell-ms', dwellRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        switching.add(dwellRow);

        const nameRow = new Adw.EntryRow({
            title: 'Nom de la souris (laisser vide : détection automatique)',
        });
        settings.bind('mouse-name', nameRow, 'text', Gio.SettingsBindFlags.DEFAULT);
        switching.add(nameRow);
        page.add(switching);

        // --- Clavier
        const keyboard = new Adw.PreferencesGroup({title: 'Clavier'});
        const captureRow = new Adw.SwitchRow({
            title: 'Capturer la frappe quand la souris est partie',
            subtitle: 'Les touches vont dans une petite fenêtre (affichées •••) au lieu de ' +
                      'l\'application. Échap, un clic ou le retour de la souris rendent le clavier.',
        });
        settings.bind('capture-keyboard', captureRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        keyboard.add(captureRow);
        page.add(keyboard);

        // --- Test
        const test = new Adw.PreferencesGroup({title: 'Souris'});
        const probeRow = new Adw.ActionRow({title: 'Tester la souris', subtitle: 'Sans changer de canal'});
        const probeBtn = new Gtk.Button({label: 'Tester', valign: Gtk.Align.CENTER});
        probeBtn.connect('clicked', () => this._probe(probeRow, settings.get_string('mouse-name')));
        probeRow.add_suffix(probeBtn);
        test.add(probeRow);
        page.add(test);

        window.add(page);
    }

    _probe(row, name) {
        row.subtitle = 'Recherche…';
        const argv = ['python3', this.dir.get_child('lift_switch.py').get_path()];
        if (name.trim())
            argv.push('--name', name.trim());
        argv.push('--probe');
        try {
            const proc = Gio.Subprocess.new(argv,
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_MERGE);
            proc.communicate_utf8_async(null, null, (p, res) => {
                try {
                    const [, out] = p.communicate_utf8_finish(res);
                    row.subtitle = out.trim().split('\n')[0];
                } catch (e) {
                    row.subtitle = String(e);
                }
            });
        } catch (e) {
            row.subtitle = String(e);
        }
    }
}
