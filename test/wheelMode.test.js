import test from 'node:test';
import assert from 'node:assert/strict';

import { switchWheelToFullMode, wheelFromModelReply } from '../web/lib/wheelMode.js';

const reply = (model) => Uint8Array.from([0, 0, 0, 0, 0, 0, model & 0xff, model >> 8]);

test('wheelFromModelReply finds the switch value for known bases', () => {
	assert.deepEqual(wheelFromModelReply(reply(0x0206)), { model: 0x0206, value: 0x0005, name: 'T300RS' });
	assert.equal(wheelFromModelReply(reply(0x0306)).value, 0x0006);
});

test('wheelFromModelReply reports unknown models and short replies', () => {
	assert.deepEqual(wheelFromModelReply(reply(0x1234)), { model: 0x1234, value: null, name: null });
	assert.equal(wheelFromModelReply(Uint8Array.from([1, 2, 3])), null);
});

const fakeUsb = ({ claimFails }) => {
	const calls = [];
	const device = {
		open: async () => {},
		close: async () => {},
		claimInterface: async () => {
			if (claimFails) throw new DOMException('protected class', 'SecurityError');
		},
		controlTransferIn: async (setup, length) => {
			calls.push(['in', setup.recipient, setup.request, length]);
			return { data: new DataView(reply(0x0206).buffer) };
		},
		controlTransferOut: async (setup) => {
			calls.push(['out', setup.recipient, setup.request, setup.value]);
			throw new DOMException('device gone', 'NetworkError'); // base re-enumerates
		},
	};
	return { calls, usb: { requestDevice: async () => device } };
};

test('switchWheelToFullMode reads the model, then sends the switch value', async () => {
	const { calls, usb } = fakeUsb({ claimFails: false });
	assert.match(await switchWheelToFullMode(usb), /Switched T300RS/);
	assert.deepEqual(calls, [
		['in', 'interface', 73, 16],
		['out', 'interface', 83, 0x0005],
		['out', 'device', 83, 0x0005],
	]);
});

test('switchWheelToFullMode falls back to device requests when the interface cannot be claimed', async () => {
	const { calls, usb } = fakeUsb({ claimFails: true });
	assert.match(await switchWheelToFullMode(usb), /Switched T300RS/);
	assert.deepEqual(calls[0], ['in', 'device', 73, 16]);
});
