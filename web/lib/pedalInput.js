// Reads pedals through the browser Gamepad API. The T-LCM (and most pedal sets) enumerate
// as a USB HID game controller, so Chrome and Safari on macOS see them without any driver.
//
// The browser does not push gamepad changes: we poll navigator.getGamepads(). Polling runs on
// a short interval instead of requestAnimationFrame so sampling does not drop to the display
// refresh rate, and every sample carries the device's own timestamp so the measured update
// rate reflects the hardware path, not our polling loop.

import { rateStats } from './calibration.js';

const POLL_INTERVAL_MS = 2; // browsers clamp this to about 4 ms, i.e. up to ~250 polls/s
const RATE_WINDOW_MS = 2000;

/** @typedef {{ index: number, id: string, axes: number[], buttons: number }} TPadInfo */

export class PedalInput {
	constructor() {
		/** @type {Set<(sample: { t: number, padIndex: number, axes: readonly number[] }) => void>} */
		this.listeners = new Set();
		this.timer = null;
		this.lastTimestamp = new Map();
		/** Pad whose update rate is measured (the one the pedals are assigned to). */
		this.primaryPad = 0;
		this.deviceTimes = [];
		this.pollTimes = [];
		this.supported = typeof navigator !== 'undefined' && typeof navigator.getGamepads === 'function';
	}

	start() {
		if (!this.supported || this.timer !== null) return;
		this.timer = setInterval(() => this.poll(), POLL_INTERVAL_MS);
	}

	stop() {
		if (this.timer !== null) clearInterval(this.timer);
		this.timer = null;
	}

	onSample(listener) {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	/** @returns {TPadInfo[]} */
	pads() {
		if (!this.supported) return [];
		return Array.from(navigator.getGamepads())
			.filter(Boolean)
			.map((pad) => ({ index: pad.index, id: pad.id, axes: Array.from(pad.axes), buttons: pad.buttons.length }));
	}

	pad(index) {
		if (!this.supported) return null;
		return navigator.getGamepads()[index] ?? null;
	}

	poll() {
		const now = performance.now();
		this.pollTimes.push(now);
		for (const pad of navigator.getGamepads()) {
			if (!pad) continue;
			// Only report new device data: an unchanged timestamp means the same report again.
			// Some browsers leave timestamp at 0; then every poll counts as a sample.
			if (pad.timestamp && this.lastTimestamp.get(pad.index) === pad.timestamp) continue;
			this.lastTimestamp.set(pad.index, pad.timestamp);
			const t = pad.timestamp || now;
			if (pad.index === this.primaryPad) this.deviceTimes.push(t);
			const sample = { t, padIndex: pad.index, axes: pad.axes };
			for (const listener of this.listeners) listener(sample);
		}
		const cutoff = now - RATE_WINDOW_MS;
		while (this.pollTimes.length && this.pollTimes[0] < cutoff) this.pollTimes.shift();
		while (this.deviceTimes.length && this.deviceTimes[0] < cutoff) this.deviceTimes.shift();
	}

	setPrimaryPad(index) {
		this.primaryPad = index;
		this.deviceTimes = [];
	}

	/** Device update rate and polling rate over the last couple of seconds. */
	stats() {
		return { device: rateStats(this.deviceTimes), pollHz: rateStats(this.pollTimes).hz };
	}
}

/** Thrustmaster's USB vendor id is 044f; browsers include it in the gamepad id string. */
export const isThrustmaster = (id) => /044f|thrustmaster/i.test(id);
