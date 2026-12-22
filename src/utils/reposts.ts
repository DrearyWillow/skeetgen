import map_promises from 'p-map';

import { BskyXRPC, getPdsEndpoint } from '@mary/bluesky-client';
import { XRPCError } from '@mary/bluesky-client/xrpc';
import type { AppBskyFeedPost, AppBskyFeedRepost, At } from '@mary/bluesky-client/lexicons';

import { get_did_document } from './did.ts';
import type { Logger } from './logger.tsx';
import { any_signal } from './misc.ts';
import { with_retries } from './retry.ts';

/** `reposts.json` in an export, these are posts by other people that the account has reposted. */
export interface SavedReposts {
	version: 1;
	saved_at: string;
	authors: Record<At.DID, SavedAuthor>;
	/** Includes posts that were quoted by the reposted ones */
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

// Set by people who don't want their posts shown to logged-out visitors, which is
// anyone looking at a generated archive.
const LOGGED_IN_ONLY = '!no-unauthenticated';

/** Gets the URI of the post that was reposted, unless it's their own as that's already in the export */
export function get_outside_post(repost: unknown, did: At.DID): At.Uri | undefined {
	const uri = (repost as Partial<AppBskyFeedRepost.Record>).subject?.uri;
	const match = uri && POST_URI_RE.exec(uri);

	return match && match[1] !== did ? uri : undefined;
}

export async function list_reposts(pds: string, did: At.DID, signal: AbortSignal, logger: Logger) {
	using progress = logger.progress(`Retrieving list of reposts`, null);

	const rpc = new BskyXRPC({ service: pds });
	const uris = new Set<At.Uri>();
	let cursor: string | undefined;

	do {
		const { data } = await with_retries(signal, logger, () =>
			rpc.get('com.atproto.repo.listRecords', {
				signal: any_signal(signal, AbortSignal.timeout(90_000)),
				params: { repo: did, collection: 'app.bsky.feed.repost', limit: 100, cursor: cursor },
			}),
		);

		for (const { value } of data.records) {
			const uri = get_outside_post(value, did);

			if (uri !== undefined) {
				uris.add(uri);
			}
		}

		cursor = data.records.length > 0 ? data.cursor : undefined;
		progress.update(`Retrieving list of reposts (${uris.size} found)`);
	} while (cursor !== undefined);

	return Array.from(uris);
}

export async function fetch_reposts(appview: string, uris: At.Uri[], signal: AbortSignal, logger: Logger) {
	using progress = logger.progress(`Downloading reposts`);

	const rpc = new BskyXRPC({ service: appview });
	const batches: At.Uri[][] = [];

	for (let i = 0; i < uris.length; i += BATCH_SIZE) {
		batches.push(uris.slice(i, i + BATCH_SIZE));
	}

	const saved: SavedReposts = {
		version: 1,
		saved_at: new Date().toISOString(),
		authors: {},
		posts: {},
	};

	let found = 0;
	let hidden = 0;
	let failed = 0;
	let done = 0;

	const add_post = (uri: At.Uri, author: AuthorView, record: unknown) => {
		if (author.labels?.some((label) => label.val === LOGGED_IN_ONLY)) {
			return false;
		}

		saved.authors[author.did] = {
			handle: author.handle,
			displayName: author.displayName?.trim() || undefined,
			avatar: author.avatar && get_avatar_cid(author.avatar),
		};

		saved.posts[uri] = record as AppBskyFeedPost.Record;
		return true;
	};

	await map_promises(
		batches,
		async (batch) => {
			try {
				const { data } = await with_retries(signal, logger, () =>
					rpc.get('app.bsky.feed.getPosts', {
						signal: any_signal(signal, AbortSignal.timeout(90_000)),
						params: { uris: batch },
					}),
				);

				for (const post of data.posts) {
					if (!add_post(post.uri, post.author, post.record)) {
						hidden++;
						continue;
					}

					found++;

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
			progress.update(`Downloading reposts (${done} of ${uris.length})`);
		},
		{ concurrency: 4, signal: signal },
	);

	const gone = uris.length - found - hidden - failed;

	logger.log(`Saved ${found} of ${uris.length} reposts`);

	if (gone > 0) {
		logger.log(`${gone} reposted posts are no longer available`);
	}
	if (hidden > 0) {
		logger.log(`Skipped ${hidden} reposts from people who only show posts to logged-in users`);
	}
	if (failed > 0) {
		logger.warn(`Failed to download ${failed} reposts, try exporting again to get them`);
	}

	return saved;
}

/** Adds newly saved reposts to older ones, keeping posts that have been deleted since */
export function merge_reposts(older: SavedReposts | undefined, newer: SavedReposts): SavedReposts {
	return {
		version: 1,
		saved_at: newer.saved_at,
		authors: { ...older?.authors, ...newer.authors },
		posts: { ...older?.posts, ...newer.posts },
	};
}

export function get_reposts_media_path({ did, cid }: MediaRef) {
	return `repost_blobs/${did.replaceAll(':', '_')}/${cid.slice(0, 8)}/${cid.slice(8)}`;
}

/** Everything needed to display the saved reposts */
export function get_reposts_media(saved: SavedReposts): MediaRef[] {
	const refs = new Map<string, MediaRef>();

	const add = (did: At.DID, cid: string | undefined) => {
		if (cid) {
			refs.set(`${did}/${cid}`, { did: did, cid: cid });
		}
	};

	for (const did in saved.authors) {
		add(did as At.DID, saved.authors[did as At.DID].avatar);
	}

	for (const uri in saved.posts) {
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
export async function download_reposts_media(
	refs: MediaRef[],
	signal: AbortSignal,
	logger: Logger,
	write: (ref: MediaRef, data: Uint8Array) => Promise<void>,
) {
	using progress = logger.progress(`Downloading media from reposts`);

	const servers = new Map<At.DID, Promise<string | undefined>>();
	const reached = new Set<string>();
	const unreachable = new Set<string>();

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

	let done = 0;
	let failed = 0;

	await map_promises(
		refs,
		async (ref) => {
			const pds = await get_server(ref.did);
			let data: Uint8Array | undefined;

			if (pds !== undefined && !unreachable.has(pds)) {
				const rpc = new BskyXRPC({ service: pds });

				try {
					const response = await with_retries(signal, logger, () =>
						rpc.get('com.atproto.sync.getBlob', {
							signal: any_signal(signal, AbortSignal.timeout(60_000)),
							params: { did: ref.did, cid: ref.cid },
						}),
					);

					data = response.data as Uint8Array;
					reached.add(pds);
				} catch (err) {
					// Don't sit through a timeout for every file on a server that's gone
					if (!(err instanceof XRPCError) && !reached.has(pds)) {
						unreachable.add(pds);
					}
				}
			}

			signal.throwIfAborted();

			if (data !== undefined) {
				await write(ref, data);
			} else {
				failed++;
			}

			progress.update(`Downloading media from reposts (${++done} of ${refs.length})`);
		},
		{ concurrency: 4, signal: signal },
	);

	logger.log(`Saved ${refs.length - failed} media files from reposts`);

	if (failed > 0) {
		logger.warn(`${failed} media files from reposts couldn't be downloaded`);
	}
}

interface AuthorView {
	did: At.DID;
	handle: string;
	displayName?: string;
	avatar?: string;
	labels?: { val: string }[];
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
