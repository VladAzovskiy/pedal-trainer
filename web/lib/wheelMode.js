// Switches a Thrustmaster wheel base from its generic "FFB Wheel" mode (044f:b65d) to its full
// mode, which carries the pedal axes, from the browser over WebUSB. Same two vendor requests as
// tools/tmwheel.c and Linux hid-thrustmaster: read the model, then send the switch value.

export const THRUSTMASTER = 0x044f;
export const GENERIC_MODE_PID = 0xb65d;

// Model (u16 at offset 6 of the model reply) -> switch value, from Linux hid-thrustmaster.c.
export const WHEELS = [
	{ model: 0x0306, value: 0x0006, name: 'T150RS' },
	{ model: 0x0200, value: 0x0005, name: 'T300RS (no attachment)' },
	{ model: 0x0206, value: 0x0005, name: 'T300RS' },
	{ model: 0x0209, value: 0x0005, name: 'T300RS (open wheel attachment)' },
	{ model: 0x020a, value: 0x0005, name: 'T300RS (Sparco R383 mod)' },
	{ model: 0x0204, value: 0x0005, name: 'T300 Ferrari Alcantara' },
	{ model: 0x0002, value: 0x0002, name: 'T500RS' },
];

/** Reads the model from the base's reply to request 73 and finds its switch value. */
export const wheelFromModelReply = (bytes) => {
	if (!bytes || bytes.length < 8) return null;
	const model = bytes[6] | (bytes[7] << 8);
	const wheel = WHEELS.find((w) => w.model === model);
	return wheel ? { ...wheel } : { model, value: null, name: null };
};

export const hasWebUsb = () => typeof navigator !== 'undefined' && 'usb' in navigator;

/**
 * The requests go to interface 0 (bmRequestType 0xc1 / 0x41). Chrome only allows interface
 * requests on a claimed interface, and it refuses to claim HID interfaces, so when that fails we
 * retry addressed to the device. Whether the base accepts that is not confirmed yet: this is the
 * experimental browser-only path; tools/tmwheel (run by `npm start` on macOS) is the proven one.
 */
async function vendorRequest(device, direction, setup, lengthOrData) {
	const call = (recipient) =>
		direction === 'in'
			? device.controlTransferIn({ ...setup, requestType: 'vendor', recipient }, lengthOrData)
			: device.controlTransferOut({ ...setup, requestType: 'vendor', recipient }, lengthOrData);
	try {
		await device.claimInterface(0);
		return await call('interface');
	} catch {
		return call('device');
	}
}

/**
 * Asks the user to pick the base, then switches it. Resolves with a short status line.
 * The base drops off the bus while switching, so an error on the switch request itself is expected.
 */
export async function switchWheelToFullMode(usb = navigator.usb) {
	const device = await usb.requestDevice({ filters: [{ vendorId: THRUSTMASTER, productId: GENERIC_MODE_PID }] });
	await device.open();
	try {
		const reply = await vendorRequest(device, 'in', { request: 73, value: 0, index: 0 }, 16);
		const bytes = new Uint8Array(reply.data?.buffer ?? new ArrayBuffer(0));
		const wheel = wheelFromModelReply(bytes);
		if (!wheel) return 'The base did not answer the model request.';
		if (wheel.value == null) return `Unknown wheel model 0x${wheel.model.toString(16).padStart(4, '0')}; not switching.`;
		try {
			await vendorRequest(device, 'out', { request: 83, value: wheel.value, index: 0 });
		} catch {
			// Expected: the base re-enumerates as it switches.
		}
		return `Switched ${wheel.name} to full mode. Press a pedal once it reconnects.`;
	} finally {
		await device.close().catch(() => {});
	}
}
