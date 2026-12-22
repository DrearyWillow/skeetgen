/**
 * @typedef {object} Author
 * @property {string} did
 * @property {string} handle
 * @property {string} displayName
 */

/**
 * @typedef {object} Post
 * @property {string} ref Path to the post, without the extension
 * @property {string} text
 * @property {number} ts
 * @property {number} flags
 * @property {string} alt
 * @property {Author} author
 * @property {string} reply_to DID of who the post is replying to, or an empty string
 * @property {string[]} links
 * @property {string} folded_text
 * @property {string} folded_alt
 */

/** @typedef {(post: Post) => boolean} Filter */

/**
 * @typedef {object} Query
 * @property {string[]} terms Folded words and phrases to look for
 * @property {Filter[]} filters
 */

/**
 * Makes text comparable regardless of its casing, accents, fancy lettering,
 * curly quotes, or how it's spaced.
 * @param {string} str
 */
export function fold(str) {
	return str
		.normalize('NFKD')
		.replace(/\p{M}+/gu, '')
		.replace(/[‘’]/g, "'")
		.replace(/[“”]/g, '"')
		.replace(/\s+/g, ' ')
		.trim()
		.toLowerCase();
}

/**
 * @param {string} raw
 * @param {Map<string, Author>} known_authors Accounts in the archive, by their DID
 * @returns {Query}
 */
export function parse_query(raw, known_authors) {
	// loosely based on palomar
	// https://github.com/bluesky-social/indigo/blob/main/search/parse_query.go

	/** @type {string[]} */
	const terms = [];
	/** @type {Filter[]} */
	const filters = [];

	/** Posts can only have one author, so having multiple of them means either of them. */
	const authors = [];

	// Either a quoted phrase, or anything up to the next space. An unfinished quote
	// runs to the end, so that results don't jump around while typing it out.
	for (const [part, negated, phrase] of raw.matchAll(/(-?)["“”]([^"“”]*)["“”]?|\S+/g)) {
		if (phrase !== undefined) {
			const term = fold(phrase);

			if (term) {
				negated ? filters.push(exclude(term)) : terms.push(term);
			}

			continue;
		}

		if (part.length > 1 && part[0] === '-') {
			const term = fold(part.slice(1));

			if (term) {
				filters.push(exclude(term));
			}

			continue;
		}

		// We treat this as the author, Bluesky treats it as a mention.
		if (part.length > 1 && part[0] === '@') {
			authors.push(part.slice(1));
			continue;
		}

		const colon = part.indexOf(':');
		const name = part.slice(0, colon).toLowerCase();
		const value = part.slice(colon + 1);

		if (colon > 0 && value) {
			if (name === 'did') {
				authors.push(part);
				continue;
			}

			if (name === 'from') {
				authors.push(value);
				continue;
			}

			if (name === 'replyto') {
				const matches = match_author(value);

				filters.push(({ reply_to }) => {
					// Handles are only known for accounts in the archive
					const author = known_authors.get(reply_to) ?? { did: reply_to, handle: '' };
					return reply_to !== '' && matches(author);
				});
				continue;
			}

			if (name === 'domain') {
				const domain = value.toLowerCase().replace(/^www\./, '');

				filters.push(({ links }) => links.some((link) => is_domain(link, domain)));
				continue;
			}

			if (name === 'http' || name === 'https') {
				const url = normalize_url(part);

				filters.push(({ links }) => links.some((link) => normalize_url(link).startsWith(url)));
				continue;
			}

			if (name === 'since' || name === 'until') {
				// Without a timezone, so it's in the user's local time
				const ts = new Date(`${value}T00:00:00`).getTime();

				if (!Number.isNaN(ts)) {
					filters.push(name === 'since' ? (post) => post.ts >= ts : (post) => post.ts < ts);
					continue;
				}
			}
		}

		const term = fold(part);

		if (term) {
			terms.push(term);
		}
	}

	if (authors.length > 0) {
		const matchers = authors.map(match_author);
		filters.push((post) => matchers.some((matches) => matches(post.author)));
	}

	return { terms, filters };
}

/**
 * @param {string} actor Handle or DID
 * @returns {(author: Author) => boolean}
 */
function match_author(actor) {
	const id = actor.replace(/^@/, '').toLowerCase();
	return (author) => author.handle.toLowerCase() === id || author.did.toLowerCase() === id;
}

/**
 * Also matches on subdomains
 * @param {string} link
 * @param {string} domain
 */
function is_domain(link, domain) {
	try {
		return `.${new URL(link).hostname}`.endsWith(`.${domain}`);
	} catch {
		return false;
	}
}

/** @param {string} url */
function normalize_url(url) {
	return url
		.toLowerCase()
		.replace(/^https?:\/\/(www\.)?/, '')
		.replace(/\/$/, '');
}

/**
 * Unlike what's being searched for, exclusions only match on whole words,
 * excluding `the` shouldn't be getting rid of `they` and `other` as well.
 * @param {string} term
 * @returns {Filter}
 */
function exclude(term) {
	const regex = whole_word_regex(term);
	return (post) => !regex.test(post.folded_text) && !regex.test(post.folded_alt);
}

/** @param {string} term */
function whole_word_regex(term) {
	const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'u');
}

/**
 * Finds every post matching the query, ordered by how well they match, and then
 * by newest-first.
 * @param {Post[]} posts
 * @param {Query} query
 * @returns {Post[]}
 */
export function search(posts, { terms, filters }) {
	if (terms.length === 0 && filters.length === 0) {
		return [];
	}

	const words = terms.map(whole_word_regex);

	/** @type {{ post: Post, score: number }[]} */
	const matches = [];

	loop: for (const post of posts) {
		let score = 0;

		for (let i = 0; i < terms.length; i++) {
			const in_text = post.folded_text.includes(terms[i]);

			if (!in_text && !post.folded_alt.includes(terms[i])) {
				continue loop;
			}

			// Whole words over parts of one, and then post text over anything else
			if (words[i].test(in_text ? post.folded_text : post.folded_alt)) {
				score += 2;
			}
			if (in_text) {
				score += 1;
			}
		}

		if (filters.every((filter) => filter(post))) {
			matches.push({ post, score });
		}
	}

	return matches.sort((a, b) => b.score - a.score || b.post.ts - a.post.ts).map(({ post }) => post);
}
