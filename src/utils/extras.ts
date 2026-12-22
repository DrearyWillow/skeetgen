import map_promises from 'p-map';

import { BskyXRPC, getPdsEndpoint } from '@mary/bluesky-client';
import { XRPCError } from '@mary/bluesky-client/xrpc';
import type { AppBskyFeedPost, AppBskyFeedRepost, At } from '@mary/bluesky-client/lexicons';

import { chunked } from '../templates/utils/misc.ts';
import { APPVIEW_URL, BACKLINKS_URL } from './constants.ts';
import { get_did_document } from './did.ts';
import type { Logger } from './logger.tsx';
import { any_signal } from './misc.ts';
import type { Repo } from './repo.ts';
import { with_retries } from './retry.ts';

export const EXTRA_TYPES = ['reposts', 'context', 'replies'] as const;

/**
 * - `reposts`: posts that they've reposted
 * - `context`: posts that they've replied to or quoted, all the way up to the start of the thread
 * - `replies`: replies from other people in the threads they've started
 */
export type ExtraType = (typeof EXTRA_TYPES)[number];

/** `extras.json` in an export, these are posts by other people. */
export interface SavedExtras {
	version: 1;
	saved_at: string;
	types: ExtraType[];
	authors: Record<At.DID, SavedAuthor>;
	posts: Record<At.Uri, AppBskyFeedPost.Record>;
}

export interface SavedAuthor {
	handle: string;
	displayName?: string;
	/** CID of the avatar */
	avatar?: string;
}

export interface MediaRef {
	did: At.DID;
	cid: string;
}

/** Most posts that `getPosts` can return at once */
const BATCH_SIZE = 25;

const POST_URI_RE = /^at:\/\/(did:[a-z]+:[a-zA-Z0-9._-]+)\/app\.bsky\.feed\.post\/([a-zA-Z0-9._~:-]+)$/;

// Long enough for any actual conversation, there are threads made for counting
// upwards that go on for thousands of posts.
const MAX_THREAD_ROUNDS = 100;

const MAX_BACKLINK_FAILURES = 10;

/** Which extras were picked in a form */
export function get_picked_extras(data: FormData): ExtraType[] {
	return EXTRA_TYPES.filter((type) => data.has(`with_${type}`));
}

export async function fetch_extras(
	did: At.DID,
	repo: Repo,
	types: ExtraType[],
	signal: AbortSignal,
	logger: Logger,
): Promise<SavedExtras> {
	const saved: SavedExtras = {
		version: 1,
		saved_at: new Date().toISOString(),
		types: types,
		authors: {},
		posts: {},
	};

	const reposts = new Set<At.Uri>();
	const context = new Set<At.Uri>();
	const threads: At.Uri[] = [];

	// Their own posts are already in the export
	const add_to = (set: Set<At.Uri>, uri: At.Uri | undefined) => {
		const match = uri && POST_URI_RE.exec(uri);

		if (match && match[1] !== did) {
			set.add(uri);
		}
	};

	for (const { collection, rkey, read } of repo.entries()) {
		if (collection === 'app.bsky.feed.repost') {
			add_to(reposts, (read() as Partial<AppBskyFeedRepost.Record>).subject?.uri);
		} else if (collection === 'app.bsky.feed.post') {
			const post = read() as AppBskyFeedPost.Record;

			add_to(context, post.reply?.parent.uri);
			add_to(context, post.reply?.root.uri);
			add_to(context, get_quoted_uri(post));

			if (post.reply === undefined) {
				threads.push(`at://${did}/app.bsky.feed.post/${rkey}`);
			}
		}
	}

	if (types.includes('reposts')) {
		if (types.includes('context')) {
			await fetch_threads(saved, did, reposts, `reposts`, signal, logger);
		} else {
			await fetch_posts(saved, reposts, `reposts`, signal, logger);
		}
	}

	if (types.includes('context')) {
		await fetch_threads(saved, did, context, `posts they've replied to or quoted`, signal, logger);
	}

	if (types.includes('replies')) {
		const replies = await find_replies(threads, signal, logger);
		const wanted = new Set<At.Uri>();

		replies.forEach((uri) => add_to(wanted, uri));
		await fetch_threads(saved, did, wanted, `replies from other people`, signal, logger);
	}

	return saved;
}

/** Fetches posts along with everything that they're replying to */
async function fetch_threads(
	saved: SavedExtras,
	did: At.DID,
	uris: Set<At.Uri>,
	label: string,
	signal: AbortSignal,
	logger: Logger,
) {
	const asked = new Set(uris);

	let found = await fetch_posts(saved, uris, label, signal, logger);

	using progress = logger.progress(`Following threads upwards`);

	for (let round = 0; round < MAX_THREAD_ROUNDS; round++) {
		const parents = new Set<At.Uri>();

		for (const uri of found) {
			const parent_uri = saved.posts[uri].reply?.parent.uri;
			const match = parent_uri && POST_URI_RE.exec(parent_uri);

			if (match && match[1] !== did && !asked.has(parent_uri) && !(parent_uri in saved.posts)) {
				parents.add(parent_uri);
				asked.add(parent_uri);
			}
		}

		if (parents.size === 0) {
			break;
		}

		found = await fetch_posts(saved, parents, undefined, signal, logger);
		progress.update(`Following threads upwards (${asked.size - uris.size} posts)`);
	}
}

/** Fetches posts into `saved`, skipping what's already there. Returns the ones that were found. */
async function fetch_posts(
	saved: SavedExtras,
	uris: Iterable<At.Uri>,
	/** Leave out to not log anything */
	label: string | undefined,
	signal: AbortSignal,
	logger: Logger,
) {
	const all = Array.from(uris);
	const found = all.filter((uri) => uri in saved.posts);
	const missing = all.filter((uri) => !(uri in saved.posts));

	using progress = logger.progress(label && `Downloading ${label}`);

	const rpc = new BskyXRPC({ service: APPVIEW_URL });

	let failed = 0;
	let done = 0;

	const add_post = (uri: At.Uri, author: AuthorView, record: unknown) => {
		saved.authors[author.did] = {
			handle: author.handle,
			displayName: author.displayName?.trim() || undefined,
			avatar: author.avatar && get_avatar_cid(author.avatar),
		};

		saved.posts[uri] = record as AppBskyFeedPost.Record;
	};

	await map_promises(
		chunked(missing, BATCH_SIZE),
		async (batch) => {
			try {
				const { data } = await with_retries(signal, logger, () =>
					rpc.get('app.bsky.feed.getPosts', {
						signal: any_signal(signal, AbortSignal.timeout(30_000)),
						params: { uris: batch },
					}),
				);

				for (const post of data.posts) {
					add_post(post.uri, post.author, post.record);
					found.push(post.uri);

					const quoted = get_quoted_post(post.embed);
					if (quoted !== undefined) {
						add_post(quoted.uri, quoted.author, quoted.value);
					}
				}
			} catch (err) {
				signal.throwIfAborted();

				console.error(err);
				failed += batch.length;
			}

			done += batch.length;

			if (label !== undefined) {
				progress.update(`Downloading ${label} (${done} of ${missing.length})`);
			}
		},
		{ concurrency: 4, signal: signal },
	);

	if (label !== undefined) {
		const gone = all.length - found.length - failed;

		logger.log(
			`Saved ${found.length} of ${all.length} ${label}` +
				(gone > 0 ? `, ${gone} are no longer available` : ``),
		);
	}
	if (failed > 0) {
		logger.warn(`Failed to download ${failed} posts, try again later to get them`);
	}

	return found;
}

/** Asks for everything replying in these threads, no matter how deep */
async function find_replies(threads: At.Uri[], signal: AbortSignal, logger: Logger) {
	using progress = logger.progress(`Looking for replies`);

	const replies = new Set<At.Uri>();

	let done = 0;
	let failed = 0;
	let failed_in_a_row = 0;

	await map_promises(
		threads,
		async (uri) => {
			// Don't keep on trying if it's down
			if (failed_in_a_row >= MAX_BACKLINK_FAILURES) {
				failed++;
				return;
			}

			try {
				let cursor: string | undefined;

				do {
					const params = new URLSearchParams({
						subject: uri,
						source: 'app.bsky.feed.post:reply.root.uri',
						limit: '100',
					});

					if (cursor) {
						params.set('cursor', cursor);
					}

					const page = await with_retries(signal, logger, async () => {
						const response = await fetch(
							`${BACKLINKS_URL}/xrpc/blue.microcosm.links.getBacklinks?${params}`,
							{ signal: any_signal(signal, AbortSignal.timeout(30_000)) },
						);

						if (!response.ok) {
							throw new Error(`Response error ${response.status}`);
						}

						return (await response.json()) as BacklinksResponse;
					});

					for (const { did, collection, rkey } of page.records) {
						replies.add(`at://${did}/${collection}/${rkey}`);
					}

					cursor = page.records.length > 0 ? (page.cursor ?? undefined) : undefined;
				} while (cursor);

				failed_in_a_row = 0;
			} catch (err) {
				signal.throwIfAborted();

				console.error(err);
				failed++;
				failed_in_a_row++;
			}

			progress.update(`Looking for replies (${++done} of ${threads.length} threads)`);
		},
		{ concurrency: 4, signal: signal },
	);

	if (failed > 0) {
		logger.warn(`Couldn't look for replies in ${failed} of ${threads.length} threads`);
	}

	return replies;
}

/** Adds newly saved extras to older ones, keeping posts that have been deleted since */
export function merge_extras(older: SavedExtras | undefined, newer: SavedExtras): SavedExtras {
	return {
		version: 1,
		saved_at: newer.saved_at,
		types: EXTRA_TYPES.filter((type) => older?.types.includes(type) || newer.types.includes(type)),
		authors: { ...older?.authors, ...newer.authors },
		posts: { ...older?.posts, ...newer.posts },
	};
}

export function get_extras_media_path({ did, cid }: MediaRef) {
	return `extra_blobs/${did.replaceAll(':', '_')}/${cid.slice(0, 8)}/${cid.slice(8)}`;
}

/** Avatars, and optionally everything attached to the posts */
export function get_extras_media(saved: SavedExtras, with_attachments: boolean): MediaRef[] {
	const refs = new Map<string, MediaRef>();

	const add = (did: At.DID, cid: string | undefined) => {
		if (cid) {
			refs.set(`${did}/${cid}`, { did: did, cid: cid });
		}
	};

	for (const did in saved.authors) {
		add(did as At.DID, saved.authors[did as At.DID].avatar);
	}

	for (const uri in with_attachments ? saved.posts : {}) {
		const did = POST_URI_RE.exec(uri)?.[1] as At.DID | undefined;
		const embed = saved.posts[uri].embed as LooseEmbed | undefined;
		const media = embed?.media ?? embed;

		if (did !== undefined && media) {
			media.images?.forEach((image) => add(did, get_cid(image.image)));
			add(did, get_cid(media.video));
			add(did, get_cid(media.external?.thumb));
		}
	}

	return Array.from(refs.values());
}

/** Downloads media from everyone's own server, `write` is called for each one that's still there. */
export async function download_extras_media(
	refs: MediaRef[],
	signal: AbortSignal,
	logger: Logger,
	write: (ref: MediaRef, data: Uint8Array) => Promise<void>,
) {
	using progress = logger.progress(`Downloading media from other people`);

	const servers = new Map<At.DID, Promise<string | undefined>>();
	const reachable = new Map<string, Promise<boolean>>();

	const get_server = (did: At.DID) => {
		let promise = servers.get(did);

		if (promise === undefined) {
			promise = get_did_document(did, any_signal(signal, AbortSignal.timeout(15_000))).then(
				(doc) => getPdsEndpoint(doc),
				() => undefined,
			);
			servers.set(did, promise);
		}

		return promise;
	};

	// Some of these will be long gone, find that out once instead of sitting through
	// a timeout for every file that was on them.
	const is_reachable = (pds: string) => {
		let promise = reachable.get(pds);

		if (promise === undefined) {
			promise = fetch(`${pds}/xrpc/com.atproto.server.describeServer`, {
				signal: any_signal(signal, AbortSignal.timeout(10_000)),
			}).then(
				() => true,
				() => false,
			);
			reachable.set(pds, promise);
		}

		return promise;
	};

	let done = 0;
	let failed = 0;

	await map_promises(
		refs,
		async (ref) => {
			const pds = await get_server(ref.did);
			let data: Uint8Array | undefined;

			if (pds !== undefined && (await is_reachable(pds))) {
				const url = `${pds}/xrpc/com.atproto.sync.getBlob?did=${ref.did}&cid=${ref.cid}`;

				try {
					data = await with_retries(signal, logger, () => fetch_blob(url, signal));
				} catch {
					// Most likely deleted
				}
			}

			signal.throwIfAborted();

			if (data !== undefined) {
				await write(ref, data);
			} else {
				failed++;
			}

			progress.update(`Downloading media from other people (${++done} of ${refs.length})`);
		},
		{ concurrency: 12, signal: signal },
	);

	logger.log(`Saved ${refs.length - failed} media files from other people`);

	if (failed > 0) {
		logger.warn(`${failed} media files from other people couldn't be downloaded`);
	}
}

/** Returns `undefined` if the server takes too long to start responding, big files can take their time after that. */
async function fetch_blob(url: string, signal: AbortSignal): Promise<Uint8Array | undefined> {
	const timeout = new AbortController();
	const timer = setTimeout(() => timeout.abort(), 15_000);

	let response: Response;
	try {
		response = await fetch(url, { signal: any_signal(signal, timeout.signal) });
	} catch (err) {
		if (timeout.signal.aborted) {
			return undefined;
		}

		throw err;
	} finally {
		clearTimeout(timer);
	}

	if (!response.ok) {
		throw new XRPCError(response.status, { headers: Object.fromEntries(response.headers) });
	}

	return new Uint8Array(await response.arrayBuffer());
}

interface BacklinksResponse {
	records: { did: At.DID; collection: string; rkey: string }[];
	cursor?: string | null;
}

interface AuthorView {
	did: At.DID;
	handle: string;
	displayName?: string;
	avatar?: string;
}

interface QuotedPostView {
	uri: At.Uri;
	author: AuthorView;
	value: unknown;
}

interface LooseEmbed {
	images?: { image: unknown }[];
	video?: unknown;
	external?: { thumb?: unknown };
	media?: LooseEmbed;
}

function get_quoted_uri(post: AppBskyFeedPost.Record): At.Uri | undefined {
	const embed = post.embed as any;

	// Nested one level deeper if the post also has media
	return embed?.record?.record?.uri ?? embed?.record?.uri;
}

function get_quoted_post(embed: any): QuotedPostView | undefined {
	// Nested one level deeper if the post also has media
	const record = embed?.record?.record ?? embed?.record;

	if (record?.$type === 'app.bsky.embed.record#viewRecord' && POST_URI_RE.test(record.uri)) {
		return record;
	}
}

function get_avatar_cid(url: string) {
	return /\/(baf[a-z2-7]+)(?:@[a-z]+)?$/.exec(url)?.[1];
}

function get_cid(blob: any): string | undefined {
	const cid = blob?.ref?.$link ?? blob?.cid;

	// These end up as filenames
	return /^[a-zA-Z0-9]+$/.test(cid) ? cid : undefined;
}
