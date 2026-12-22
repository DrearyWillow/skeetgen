// Loaded before the page shows up, so that hidden posts don't flash by.
const root = document.documentElement;
const KEY = 'hide-outside';

let hidden = false;

try {
	hidden = localStorage.getItem(KEY) === '1';
} catch {}

root.classList.toggle('is-outside-hidden', hidden);

document.addEventListener('DOMContentLoaded', () => {
	const label = document.getElementById('outside-toggle');
	const input = label.querySelector('input');

	label.hidden = false;
	input.checked = !hidden;

	input.addEventListener('change', () => {
		root.classList.toggle('is-outside-hidden', !input.checked);

		try {
			localStorage.setItem(KEY, input.checked ? '0' : '1');
		} catch {}
	});
});
