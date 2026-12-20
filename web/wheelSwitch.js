// "Wheel base" card on the pedal check page: switches a Thrustmaster base out of its generic mode.
import { hasWebUsb, switchWheelToFullMode } from './lib/wheelMode.js';

const button = document.getElementById('wheel-switch');
const status = document.getElementById('wheel-status');

if (!hasWebUsb()) {
	button.disabled = true;
	status.textContent = 'This browser has no WebUSB. Use Chrome or Edge, or run the local helper (npm start).';
}

button.addEventListener('click', async () => {
	button.disabled = true;
	status.textContent = 'Pick the "FFB Wheel" in the browser dialog…';
	try {
		status.textContent = await switchWheelToFullMode();
	} catch (err) {
		status.textContent =
			err?.name === 'NotFoundError'
				? 'No base picked. If none is listed, it is already in full mode or not plugged in.'
				: `Could not switch: ${err?.message ?? err}. The local helper (npm start on macOS) can do it instead.`;
	} finally {
		button.disabled = false;
	}
});
