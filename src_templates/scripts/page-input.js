// The page box only works with JavaScript, so it's hidden until we get here.
document.querySelectorAll('.Pagination__jump').forEach((form) => {
	form.hidden = false;

	form.addEventListener('submit', (ev) => {
		ev.preventDefault();

		// The browser has already checked that this is a whole number within range,
		// and will tell the user about it if it isn't.
		const page = form.elements.page.valueAsNumber;

		window.location.href = new URL(`${page}.html`, window.location.href).href;
	});
});
