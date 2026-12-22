import { app, h, memo, text } from './dependencies/hyperapp.js';
import { fold, parse_query, search } from './search/query.js';

/** @import { Author, Post } from './search/query.js' */

const RESULTS_PER_BATCH = 50;

/** @type {Post[]} */
const posts = [];
/** @type {Map<string, Author>} */
const authors = new Map();

// Grab the JSON that's been embedded into the page
{
	/** @type {HTMLScriptElement} */
	const node = document.getElementById('search-json');
	node.remove();

	for (const [ref, post_text, ts, flags, alt, author, reply_to, links] of JSON.parse(node.textContent)) {
		authors.set(author.did, author);

		posts.push({
			ref: ref,
			text: post_text,
			ts: ts,
			flags: flags,
			alt: alt,
			author: author,
			reply_to: reply_to,
			links: links,
			folded_text: fold(post_text),
			folded_alt: fold(alt),
		});
	}
}

// Render our UI
{
	const abs_with_time = new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeStyle: 'short' });
	const long_number = new Intl.NumberFormat('en-US');

	const HAS_EMBED_IMAGE = 1 << 0;
	const HAS_EMBED_VIDEO = 1 << 5;

	const SORT_RELEVANT = 'relevant';
	const SORT_NEW = 'new';
	const SORT_OLD = 'old';

	// The search is kept in the URL, so that it's still there after going back from
	// a post, and so it can be linked to.
	const params = new URLSearchParams(window.location.search);

	let query = params.get('q') ?? '';
	// Searches made from a profile come with the account they're for
	{
		const did = params.get('from');

		if (did !== null) {
			const handle = authors.get(did)?.handle;
			const actor = !handle || handle === 'handle.invalid' ? did : handle;

			query = `from:${actor} ${query}`.trim();
		}
	}

	let sort = [SORT_NEW, SORT_OLD].find((val) => val === params.get('sort')) ?? SORT_RELEVANT;

	/** @type {Post[]} */
	let results = [];
	let shown = RESULTS_PER_BATCH;

	update_results();
	shown = window.history.state?.shown ?? shown;

	if (params.has('from')) {
		update_url();
	}

	const rerender = app({
		node: document.getElementById('root'),
		view() {
			return h('div', {}, [
				h('div', { class: 'SearchPage__header' }, [
					h('input', {
						class: 'SearchPage__input',
						type: 'search',
						placeholder: 'Search posts',
						'aria-label': 'Search posts',
						value: query,
						oninput: handle_search_input,
					}),
				]),

				h('div', { class: 'Filters' }, [
					render_filter_btn(SORT_RELEVANT, 'Relevant'),
					render_filter_btn(SORT_NEW, 'New'),
					render_filter_btn(SORT_OLD, 'Old'),
				]),

				h('p', { class: 'SearchPage__count', role: 'status' }, text(get_count_label())),

				h(
					'div',
					{},
					results
						.slice(0, shown)
						.map((item) =>
							h('div', { class: 'SearchItem', key: item.ref }, [memo(render_search_item, { item: item })]),
						),
				),

				results.length > shown &&
					h(
						'button',
						{ class: 'Interactive Interactive--primary SearchPage__more', onclick: handle_show_more },
						text('Show more'),
					),
			]);
		},
	});

	function update_results() {
		results = search(posts, parse_query(query, authors));
		shown = RESULTS_PER_BATCH;

		if (sort === SORT_NEW) {
			results.sort((a, b) => b.ts - a.ts);
		} else if (sort === SORT_OLD) {
			results.sort((a, b) => a.ts - b.ts);
		}
	}

	function update_url() {
		const next = new URLSearchParams();

		if (query !== '') {
			next.set('q', query);
		}
		if (sort !== SORT_RELEVANT) {
			next.set('sort', sort);
		}

		try {
			window.history.replaceState({ shown: shown }, '', `?${next}`);
		} catch {
			// Browsers can refuse this if it's called too often, or if the archive is
			// opened directly from disk. Searching still works without it.
		}
	}

	function handle_filter_button(ev) {
		if (sort !== (sort = ev.target.value)) {
			update_results();
			update_url();
			rerender();
		}
	}

	function handle_search_input(ev) {
		query = ev.target.value;

		update_results();
		update_url();
		rerender();
	}

	function handle_show_more() {
		shown += RESULTS_PER_BATCH;
		update_url();
		rerender();
	}

	function get_count_label() {
		if (query.trim() === '') {
			return '';
		}

		return `${long_number.format(results.length)} ${results.length === 1 ? 'post' : 'posts'}`;
	}

	function render_filter_btn(val, label) {
		const active = sort === val;
		const cn = 'Interactive Interactive--primary Filter' + (active ? ' Filter--active' : '');

		return h('button', { value: val, class: cn, onclick: handle_filter_button }, text(label));
	}

	/** @param {{ item: Post }} props */
	function render_search_item({ item }) {
		const { ref, text: post_text, ts, flags, alt, author } = item;
		const profile_page_url = `profile/${author.did.replaceAll(':', '_')}/posts/1.html`;

		return h('div', { class: 'SearchItem__content' }, [
			h('a', { href: profile_page_url, class: 'SearchItem__displayName' }, [
				text(`@${author.handle || author.did}`),
			]),
			h('br', {}, []),
			h('a', { href: `posts/${ref}.html`, class: 'SearchItem__timestamp' }, [
				text(ts === 0 ? 'N/A' : abs_with_time.format(ts)),
			]),
			post_text !== '' && h('p', { class: 'SearchItem__body' }, [text(post_text)]),
			(flags & HAS_EMBED_IMAGE) !== 0 && h('p', { class: 'SearchItem__accessory' }, text('[image]')),
			(flags & HAS_EMBED_VIDEO) !== 0 && h('p', { class: 'SearchItem__accessory' }, text('[video]')),
			alt !== '' && h('p', { class: 'SearchItem__alt' }, text(`Alt: ${alt}`)),
		]);
	}
}
