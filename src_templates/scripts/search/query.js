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
 * @typedef {object} Term
 * @property {RegExp} regex What posts have to match
 * @property {RegExp} whole Same, but without the wildcards around it, for ranking
 * whole words over parts of one
 */

/**
 * @typedef {object} Query
 * @property {Term[]} terms Words and phrases to look for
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

	/** @type {Term[]} */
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
				const regex = whole_word_regex(term);
				negated ? filters.push(exclude(regex)) : terms.push({ regex, whole: regex });
			}

			continue;
		}

		if (part.length > 1 && part[0] === '-') {
			const term = fold(part.slice(1));

			if (term) {
				filters.push(exclude(word_regex(term)));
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
			terms.push({ regex: word_regex(term), whole: whole_word_regex(trim_wildcards(term)) });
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
 * @param {RegExp} regex
 * @returns {Filter}
 */
function exclude(regex) {
	return (post) => !regex.test(post.folded_text) && !regex.test(post.folded_alt);
}

// These are written without spaces between words, or with particles attached to
// them, so there's no telling where a word ends.
const UNSPACED = ['Han', 'Hiragana', 'Katakana', 'Hangul', 'Thai', 'Lao', 'Khmer', 'Myanmar']
	.map((script) => `\\p{Script_Extensions=${script}}`)
	.join('');

const WORD_CHAR = `(?![${UNSPACED}])[\\p{L}\\p{N}]`;

const STARTS_WITH_WORD_CHAR = new RegExp(`^${WORD_CHAR}`, 'u');
const ENDS_WITH_WORD_CHAR = new RegExp(`${WORD_CHAR}$`, 'u');

/** @param {string} str */
function escape_regex(str) {
	return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Matches the term as long as it isn't a part of a longer word. Sides that aren't
 * a letter or number can be next to anything, like the end of `c++`, or emojis.
 * @param {string} term
 */
function whole_word_regex(term) {
	const start = STARTS_WITH_WORD_CHAR.test(term) ? `(?<!${WORD_CHAR})` : '';
	const end = ENDS_WITH_WORD_CHAR.test(term) ? `(?!${WORD_CHAR})` : '';

	return new RegExp(start + escape_regex(term) + end, 'u');
}

/**
 * Leaves terms that are nothing but asterisks alone
 * @param {string} term
 */
function trim_wildcards(term) {
	return term.replace(/^\*+(?=[^*])|(?<=[^*])\*+$/g, '');
}

/**
 * Same as `whole_word_regex`, but with `*` standing in for the rest of a word:
 * `ren*` finds `render`, `*ren` finds `children`, and `*ren*` finds `parents`.
 * @param {string} term
 */
function word_regex(term) {
	if (/^\*+$/.test(term)) {
		return whole_word_regex(term);
	}

	const start = STARTS_WITH_WORD_CHAR.test(term) ? `(?<!${WORD_CHAR})` : '';
	const end = ENDS_WITH_WORD_CHAR.test(term) ? `(?!${WORD_CHAR})` : '';

	// Asterisks in the post are fine too, so that `f*ck` also finds itself
	const inner = trim_wildcards(term).split(/\*+/).map(escape_regex).join('[\\p{L}\\p{N}*]*');

	return new RegExp(start + inner + end, 'u');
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

	/** @type {{ post: Post, score: number }[]} */
	const matches = [];

	loop: for (const post of posts) {
		let score = 0;

		for (const { regex, whole } of terms) {
			const in_text = regex.test(post.folded_text);

			if (!in_text && !regex.test(post.folded_alt)) {
				continue loop;
			}

			// Whole words over parts of one, and then post text over alt text
			if (whole.test(post.folded_text)) {
				score += 3;
			} else if (whole.test(post.folded_alt)) {
				score += 2;
			} else if (in_text) {
				score += 1;
			}
		}

		if (filters.every((filter) => filter(post))) {
			matches.push({ post, score });
		}
	}

	return matches.sort((a, b) => b.score - a.score || b.post.ts - a.post.ts).map(({ post }) => post);
}
