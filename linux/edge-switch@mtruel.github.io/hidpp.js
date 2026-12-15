// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Mathias Truel
//
// Minimal Logitech HID++ 2.0 client over Linux hidraw, used by the extension and its
// preferences. It only does what Edge Switch needs: find the mouse and change its
// Easy-Switch channel (feature CHANGE_HOST 0x1814), like the button under the mouse.
//
// Everything is asynchronous: nothing here blocks the GNOME Shell main loop.
// This module must not import GNOME Shell modules (it is also loaded by prefs.js).

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';

const LOGI_VID = 0x046d;
const RECEIVER_PIDS = new Set([0xc548, 0xc52b, 0xc532, 0xc534, 0xc539, 0xc53f, 0xc547]);
const BUS_BLUETOOTH = 0x0005;

const REPORT_SHORT = 0x10;
const REPORT_LONG = 0x11;
const SW_ID = 0x0a;
const FEAT_NAME = 0x0005;
const FEAT_CHANGE_HOST = 0x1814;
const BT_DEVIDX = 0xff;

// Device types reported by DEVICE NAME (0x0005) getDeviceType: mouse, touchpad, trackball.
const POINTING_TYPES = new Set([3, 4, 5]);

export const PERMISSION_HELP =
    'No permission to talk to the Logitech device. Install Solaar (it adds the needed ' +
    'udev rule), or add the rule from the README ("Linux permissions"), then reconnect the mouse.';

export class HidppError extends Error {}

export class PermissionError extends Error {
    constructor(path) {
        super(`${PERMISSION_HELP} (${path})`);
        this.path = path;
    }
}

const nowMs = () => GLib.get_monotonic_time() / 1000;

function readFile(path) {
    try {
        const [ok, data] = GLib.file_get_contents(path);
        return ok ? data : null;
    } catch {
        return null;
    }
}

function containsSeq(bytes, seq) {
    outer: for (let i = 0; i + seq.length <= bytes.length; i++) {
        for (let j = 0; j < seq.length; j++) {
            if (bytes[i + j] !== seq[j])
                continue outer;
        }
        return true;
    }
    return false;
}

// Logitech hidraw interfaces that speak HID++: [{path, indices}].
function listCandidates() {
    const out = [];
    let dir;
    try {
        dir = GLib.Dir.open('/sys/class/hidraw', 0);
    } catch {
        return out;
    }
    const names = [];
    for (let n = dir.read_name(); n !== null; n = dir.read_name())
        names.push(n);
    dir.close();
    names.sort();

    for (const name of names) {
        const base = `/sys/class/hidraw/${name}/device`;
        const uevent = readFile(`${base}/uevent`);
        if (!uevent)
            continue;
        const m = new TextDecoder().decode(uevent).match(/^HID_ID=([0-9A-Fa-f]+):([0-9A-Fa-f]+):([0-9A-Fa-f]+)$/m);
        if (!m)
            continue;
        const [bus, vid, pid] = m.slice(1).map(v => parseInt(v, 16));
        if (vid !== LOGI_VID)
            continue;
        const path = `/dev/${name}`;
        if (RECEIVER_PIDS.has(pid)) {
            // Only the receiver interface with the vendor usage page 0xFF00 speaks HID++.
            const desc = readFile(`${base}/report_descriptor`);
            if (desc && containsSeq(desc, [0x06, 0x00, 0xff]))
                out.push({path, indices: [1, 2, 3, 4, 5, 6]});
        } else if (bus === BUS_BLUETOOTH) {
            out.push({path, indices: [BT_DEVIDX]});
        }
    }
    return out;
}

class HidrawDevice {
    constructor(path) {
        this.path = path;
        try {
            this._io = Gio.File.new_for_path(path).open_readwrite(null);
        } catch (e) {
            if (e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.PERMISSION_DENIED))
                throw new PermissionError(path);
            throw e;
        }
        const fd = this._io.get_input_stream().get_fd();
        this._in = GioUnix.InputStream.new(fd, false);
        this._out = GioUnix.OutputStream.new(fd, false);
    }

    write(bytes) {
        this._out.write_all(bytes, null);
    }

    // Next input report, or null after timeoutMs.
    read(timeoutMs) {
        return new Promise(resolve => {
            let done = false;
            let timer = 0;
            let source = this._in.create_source(null);
            const finish = value => {
                if (done)
                    return;
                done = true;
                if (timer)
                    GLib.source_remove(timer);
                timer = 0;
                source?.destroy();
                source = null;
                resolve(value);
            };
            source.set_callback(() => {
                let report = null;
                try {
                    report = this._in.read_bytes(64, null).toArray();
                } catch {
                    report = null;
                }
                source = null;
                finish(report);
                return GLib.SOURCE_REMOVE;
            });
            source.attach(null);
            timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.max(1, Math.round(timeoutMs)), () => {
                timer = 0;
                finish(null);
                return GLib.SOURCE_REMOVE;
            });
        });
    }

    async request(devidx, featIdx, fn, params = [], timeoutMs = 400) {
        const func = (fn << 4) | SW_ID;
        const msg = new Uint8Array(20);
        msg.set([REPORT_LONG, devidx, featIdx, func, ...params]);
        this.write(msg);
        const deadline = nowMs() + timeoutMs;
        for (;;) {
            const left = deadline - nowMs();
            if (left <= 0)
                throw new HidppError('no response');
            // eslint-disable-next-line no-await-in-loop
            const r = await this.read(left);
            if (!r || r.length < 6 || (r[0] !== REPORT_SHORT && r[0] !== REPORT_LONG) || r[1] !== devidx)
                continue;
            if (r[2] === 0xff && r[3] === featIdx && r[4] === func)
                throw new HidppError(`HID++ error 0x${r[5].toString(16)}`);
            if (r[0] === REPORT_SHORT && r[2] === 0x8f && r[3] === featIdx)
                throw new HidppError(`receiver error 0x${r[5].toString(16)}`);
            if (r[2] === featIdx && r[3] === func)
                return r.slice(4);
        }
    }

    async featureIndex(devidx, feature, timeoutMs = 400) {
        const r = await this.request(devidx, 0x00, 0, [feature >> 8, feature & 0xff], timeoutMs);
        if (r[0] === 0)
            throw new HidppError(`feature 0x${feature.toString(16)} not supported`);
        return r[0];
    }

    async deviceName(devidx, timeoutMs = 400) {
        const idx = await this.featureIndex(devidx, FEAT_NAME, timeoutMs);
        const length = (await this.request(devidx, idx, 0))[0];
        let name = [];
        while (name.length < length) {
            // eslint-disable-next-line no-await-in-loop
            const chunk = await this.request(devidx, idx, 1, [name.length]);
            name = name.concat(Array.from(chunk.slice(0, length - name.length)));
        }
        return new TextDecoder().decode(new Uint8Array(name));
    }

    async deviceType(devidx) {
        const idx = await this.featureIndex(devidx, FEAT_NAME);
        return (await this.request(devidx, idx, 2))[0];
    }

    close() {
        try {
            this._io?.close(null);
        } catch {}
        this._io = null;
    }
}

// Open the mouse to drive: the first pointing device with Easy-Switch, or, with nameFilter,
// the first device whose name contains it. Returns {dev, devidx, name}; the caller closes dev.
async function findMouse(nameFilter = '') {
    const wanted = nameFilter.trim().toLowerCase();
    const candidates = listCandidates();
    if (!candidates.length)
        throw new HidppError('No Logitech device found. Is the mouse connected to this computer?');

    const errors = [];
    let permissionError = null;
    for (const {path, indices} of candidates) {
        let dev;
        try {
            dev = new HidrawDevice(path);
        } catch (e) {
            if (e instanceof PermissionError)
                permissionError = e;
            else
                errors.push(`${path}: ${e.message}`);
            continue;
        }
        // A Bluetooth mouse may be asleep: its first answer can take a while. A receiver has
        // six slots to try, mostly empty, so each gets a short timeout.
        const firstTimeout = indices.length === 1 ? 1000 : 300;
        for (const devidx of indices) {
            try {
                // eslint-disable-next-line no-await-in-loop
                const name = await dev.deviceName(devidx, firstTimeout);
                // eslint-disable-next-line no-await-in-loop
                const ok = wanted ? name.toLowerCase().includes(wanted) : POINTING_TYPES.has(await dev.deviceType(devidx));
                if (!ok) {
                    errors.push(`${path}#${devidx}: ${name} (${wanted ? 'name does not match' : 'not a mouse'})`);
                    continue;
                }
                // eslint-disable-next-line no-await-in-loop
                await dev.featureIndex(devidx, FEAT_CHANGE_HOST);  // Easy-Switch is required
                return {dev, devidx, name};
            } catch (e) {
                errors.push(`${path}#${devidx}: ${e.message}`);
            }
        }
        dev.close();
    }
    if (permissionError)
        throw permissionError;
    const what = wanted ? `"${nameFilter.trim()}"` : 'Logitech mouse with Easy-Switch';
    throw new HidppError(`No ${what} found.\n  ${errors.join('\n  ')}`);
}

async function hostInfo(dev, devidx) {
    const idx = await dev.featureIndex(devidx, FEAT_CHANGE_HOST);
    const r = await dev.request(devidx, idx, 0);  // getHostInfo -> nbHost, currHost
    return {idx, count: r[0], current: r[1] + 1};
}

// Switch the mouse to channel 1..3. Resolves to {changed, message}.
export async function switchChannel(channel, nameFilter = '') {
    const {dev, devidx, name} = await findMouse(nameFilter);
    try {
        const {idx, count, current} = await hostInfo(dev, devidx);
        if (channel < 1 || channel > count)
            throw new HidppError(`Invalid channel ${channel} (1 to ${count})`);
        if (current === channel)
            return {changed: false, message: `${name} is already on channel ${channel}`};
        // setCurrentHost: the mouse disconnects at once and does not answer.
        const msg = new Uint8Array(20);
        msg.set([REPORT_LONG, devidx, idx, (1 << 4) | SW_ID, channel - 1]);
        dev.write(msg);
        return {changed: true, message: `${name}: channel ${current} -> ${channel}`};
    } finally {
        dev.close();
    }
}

// Describe the mouse that would be used, without changing anything.
export async function probe(nameFilter = '') {
    const {dev, devidx, name} = await findMouse(nameFilter);
    try {
        const {count, current} = await hostInfo(dev, devidx);
        const via = devidx === BT_DEVIDX ? 'Bluetooth' : `receiver, slot ${devidx}`;
        return `${name} via ${via}: on channel ${current} of ${count}`;
    } finally {
        dev.close();
    }
}
