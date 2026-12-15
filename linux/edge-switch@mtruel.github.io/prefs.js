// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Mathias Truel
//
// Settings window: Extensions app > Edge Switch, or
// `gnome-extensions prefs edge-switch@mtruel.github.io`.

import Adw from 'gi://Adw';
import Gtk from 'gi://Gtk';
import Gio from 'gi://Gio';
import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import * as Hidpp from './hidpp.js';

const EDGES = ['left', 'right', 'top', 'bottom'];
const EDGE_LABELS = ['Left', 'Right', 'Top', 'Bottom'];

export default class EdgeSwitchPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        window._settings = settings;  // keep the settings alive while the window is open
        const page = new Adw.PreferencesPage({title: 'Edge Switch', icon_name: 'input-mouse-symbolic'});

        // --- Switching
        const switching = new Adw.PreferencesGroup({
            title: 'Mouse switching',
            description: 'Push the pointer against this edge to send the mouse to the other computer.',
        });

        const edgeRow = new Adw.ComboRow({
            title: 'Screen edge',
            model: Gtk.StringList.new(EDGE_LABELS),
            selected: Math.max(0, EDGES.indexOf(settings.get_string('edge'))),
        });
        edgeRow.connect('notify::selected', () => settings.set_string('edge', EDGES[edgeRow.selected]));
        switching.add(edgeRow);

        const channelRow = new Adw.SpinRow({
            title: 'Other computer\'s channel',
            subtitle: 'Easy-Switch number (1 to 3) under the mouse',
            adjustment: new Gtk.Adjustment({lower: 1, upper: 3, step_increment: 1}),
        });
        settings.bind('target-channel', channelRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        switching.add(channelRow);

        const dwellRow = new Adw.SpinRow({
            title: 'Delay before switching (ms)',
            subtitle: 'How long the pointer must stay against the edge',
            adjustment: new Gtk.Adjustment({lower: 50, upper: 2000, step_increment: 50}),
        });
        settings.bind('dwell-ms', dwellRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        switching.add(dwellRow);

        const nameRow = new Adw.EntryRow({
            title: 'Mouse name (leave empty to detect it automatically)',
        });
        settings.bind('mouse-name', nameRow, 'text', Gio.SettingsBindFlags.DEFAULT);
        switching.add(nameRow);
        page.add(switching);

        // --- Keyboard
        const keyboard = new Adw.PreferencesGroup({title: 'Keyboard'});
        const captureRow = new Adw.SwitchRow({
            title: 'Capture typing while the mouse is away',
            subtitle: 'Keystrokes go to a small panel (shown as •••) instead of the app. ' +
                      'Esc, a click or moving the pointer give the keyboard back.',
        });
        settings.bind('capture-keyboard', captureRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        keyboard.add(captureRow);
        page.add(keyboard);

        // --- Test
        const test = new Adw.PreferencesGroup({title: 'Mouse'});
        const probeRow = new Adw.ActionRow({
            title: 'Test the mouse',
            subtitle: 'Finds the mouse without switching it',
            subtitle_lines: 0,
        });
        const probeBtn = new Gtk.Button({label: 'Test', valign: Gtk.Align.CENTER});
        probeBtn.connect('clicked', () => {
            probeRow.subtitle = 'Looking for the mouse…';
            Hidpp.probe(settings.get_string('mouse-name'))
                .then(text => {
                    probeRow.subtitle = text;
                })
                .catch(e => {
                    probeRow.subtitle = e.message.split('\n')[0];
                });
        });
        probeRow.add_suffix(probeBtn);
        test.add(probeRow);
        page.add(test);

        window.add(page);
    }
}
