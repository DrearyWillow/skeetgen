import type { TrustedHTML } from '@intrnl/jsx-to-string';
import { showSaveFilePicker, type FileSystemFileHandle } from 'native-file-system-adapter';

import type { DidDocument } from '@mary/bluesky-client';
import type {
	AppBskyActorDefs,
	AppBskyActorProfile,
	AppBskyFeedGenerator,
	AppBskyFeedPost,
	AppBskyFeedRepost,
	AppBskyFeedThreadgate,
	AppBskyGraphList,
	At,
} from '@mary/bluesky-client/lexicons';

import { CarBlockIterator } from '@ipld/car';
import { decode as decode_cbor } from '@ipld/dag-cbor';
import { CID } from 'multiformats/cid';

import { target } from '../utils/controller.ts';
import { assert, create_iterable_reader, iterate_stream } from '../utils/misc.ts';
import type { SavedReposts } from '../utils/reposts.ts';
import { untar, write_tar_entry } from '../utils/tar.ts';

import {
	get_blob_str,
	render_page,
	type BaseContext,
	type ContextData,
	type RenderPageOptions,
} from '../templates/context.ts';
import { create_outsiders, create_repost_slices } from '../templates/utils/reposts.ts';
import { chunked } from '../templates/utils/misc.ts';
import { create_posts_graph } from '../templates/utils/posts.ts';
import {
	create_timeline_slices,
	create_timelines,
	paginate_slices,
	POST_TIMELINE_TYPES,
	type PostTuple,
	type TimelineSlice,
	type TimelineType,
} from '../templates/utils/timeline.ts';
import {
	get_tid_segment,
	make_bsky_post_aturi,
	sanitize_did,
	uri_to_postref,
} from '../templates/utils/url.ts';

import { SearchPage } from '../templates/pages/SearchPage.tsx';
import { ThreadPage } from '../templates/pages/ThreadPage.tsx';
import { TimelinePage } from '../templates/pages/TimelinePage.tsx';
import { WelcomePage } from '../templates/pages/WelcomePage.tsx';
import { ProfilePage } from '../templates/pages/ProfilePage.tsx';
import { QuotePage } from '../templates/pages/QuotePage.tsx';

const supports_fsa = 'showDirectoryPicker' in globalThis;

const POSTS_PER_PAGE = 50;

const decoder = new TextDecoder();

class GenerateArchiveForm extends HTMLElement {
	private form = target<HTMLFormElement>(this, 'form');
	private status = target<HTMLParagraphElement>(this, 'status');

	private picker_input = target<HTMLInputElement>(this, 'picker_input');
	private picker_label = target<HTMLSpanElement>(this, 'picker_label');

	private fsa_large_warning = target<HTMLDivElement>(this, 'fsa_large_warning');

	handle_before_unload = (ev: BeforeUnloadEvent) => {
		ev.preventDefault();
		ev.returnValue = true;
	};

	connectedCallback() {
		{
			const $picker_input = this.picker_input.get()!;
			const $picker_label = this.picker_label.get()!;

			const $fsa_large_warning = this.fsa_large_warning.get()!;

			$picker_input.addEventListener('input', () => {
				const files = Array.from($picker_input.files || []);
				$picker_label.textContent =
					files.length > 0 ? `${files.length} file(s) selected` : `No files selected.`;
				$fsa_large_warning.style.display = !supports_fsa && files.some((f) => f.size > 1e7) ? '' : 'none';
			});
		}

		{
			const $form = this.form.get()!;
			const $status = this.status.get()!;

			let controller: AbortController | undefined;

			$form.addEventListener('submit', (ev) => {
				ev.preventDefault();

				controller?.abort();
				controller = new AbortController();

				const data = new FormData($form);
				const archives = data.getAll('archive') as File[];
				const with_media = !!data.get('with_media');

				const signal = controller.signal;

				$status.textContent = '';
				$status.classList.remove('text-red-500');
				$status.classList.add('opacity-50');

				const date = new Date().toISOString();

				const promise = showSaveFilePicker({
					suggestedName: `${date}-archive.tar`,

					// @ts-expect-error - not sure why the polyfill isn't typed correctly.
					id: 'skeetgen-archive',
					startIn: 'downloads',
					types: [
						{
							description: 'Tarball archive',
							accept: { 'application/x-tar': ['.tar'] },
						},
					],
				});

				promise.then((fd: FileSystemFileHandle) => {
					if (signal.aborted) {
						return;
					}

					window.addEventListener('beforeunload', this.handle_before_unload);

					this.generate_archive(signal, fd, archives, with_media).then(
						() => {
							// If we got here, we're still dealing with our own controller.
							controller!.abort();

							window.removeEventListener('beforeunload', this.handle_before_unload);
						},
						(err) => {
							if (signal.aborted) {
								return;
							}

							console.error(err);

							window.removeEventListener('beforeunload', this.handle_before_unload);

							$status.textContent = err.message;
							$status.classList.add('text-red-500');
							$status.classList.remove('opacity-50');
						},
					);
				});
			});
		}
	}

	async copy_all_blobs(signal: AbortSignal, writable: FileSystemWritableFileStream, ctx: BaseContext) {
		const $status = this.status.get()!;
		signal.throwIfAborted();
		$status.textContent = `Copying media files`;

		let log = true;
		let count = 0;

		// The same file can come up more than once, in several exports of an account
		// or if more than one person reposted it.
		const copied = new Set<string>();

		for (const [did, archive] of ctx.archives) {
			for (const blob of archive.archives) {
				const stream = blob.stream();
				const reader = create_iterable_reader(iterate_stream(stream));

				for await (const entry of untar(reader)) {
					signal.throwIfAborted();

					// Files from reposts are already grouped by who they belong to
					const filename = entry.name.startsWith('blobs/')
						? entry.name.replace('blobs/', `blobs/${sanitize_did(did)}/`)
						: entry.name.startsWith('repost_blobs/')
							? entry.name.replace('repost_blobs/', 'blobs/')
							: undefined;

					if (filename !== undefined && !copied.has(filename)) {
						const buffer = new Uint8Array(entry.size);

						copied.add(filename);
						await entry.read(buffer);
						await writable.write(write_tar_entry({ filename: filename, data: buffer }));

						count++;

						if (log) {
							log = false;
							$status.textContent = `Copying media files (${count} copied)`;

							setTimeout(() => (log = true), 500);
						}
					}
				}
			}
		}
	}

	async render_profile_pages(signal: AbortSignal, writable: FileSystemWritableFileStream, ctx: BaseContext) {
		for (const [did, archive] of ctx.archives) {
			signal.throwIfAborted();

			const posts = Array.from(
				archive.records.posts,
				([rkey, post]): PostTuple => [make_bsky_post_aturi(did, rkey), post],
			);

			const timelines = create_timelines(posts);

			const reposts = create_repost_slices([archive], ctx.archives, ctx.outsiders);

			const post_counts: Record<TimelineType, number> = {
				posts: timelines.posts.length,
				with_replies: timelines.with_replies.length,
				media: timelines.media.length,
				videos: timelines.videos.length,
				reposts: reposts.length,
			};

			const slices: [TimelineType, TimelineSlice[]][] = POST_TIMELINE_TYPES.map((type) => [
				type,
				create_timeline_slices(timelines[type]),
			]);

			if (reposts.length > 0) {
				slices.push(['reposts', reposts]);
			}

			for (const [type, items] of slices) {
				const dir = `profile/${sanitize_did(did)}/${type}`;
				const pages = paginate_slices(items, POSTS_PER_PAGE);

				await write_paginated(writable, ctx, dir, pages, (page) =>
					ProfilePage({ ...page, type: type, profile_archive: archive, post_counts: post_counts }),
				);
			}
		}
	}

	async render_timeline_pages(signal: AbortSignal, writable: FileSystemWritableFileStream, ctx: BaseContext) {
		signal.throwIfAborted();

		const timelines = create_timelines(ctx.posts);

		const reposts = create_repost_slices(ctx.archives.values(), ctx.archives, ctx.outsiders);

		const slices: [TimelineType, TimelineSlice[]][] = POST_TIMELINE_TYPES.map((type) => [
			type,
			create_timeline_slices(timelines[type]),
		]);

		if (reposts.length > 0) {
			slices.push(['reposts', reposts]);
		}

		for (const [type, items] of slices) {
			const pages = paginate_slices(items, POSTS_PER_PAGE);

			await write_paginated(writable, ctx, `timeline/${type}`, pages, (page) =>
				TimelinePage({ ...page, type: type, has_reposts: reposts.length > 0 }),
			);
		}
	}

	async create_context_map(signal: AbortSignal, archives: Blob[]) {
		let total_posts: number = 0;

		const ctx = new Map<At.DID, ContextData>();

		for (const archive of archives) {
			let did: DidDocument;
			let profile: AppBskyActorProfile.Record | undefined;
			const feeds = new Map<string, AppBskyFeedGenerator.Record>();
			const lists = new Map<string, AppBskyGraphList.Record>();
			const posts = new Map<string, AppBskyFeedPost.Record>();
			const reposts = new Map<string, AppBskyFeedRepost.Record>();
			const threadgates = new Map<string, AppBskyFeedThreadgate.Record>();
			let saved_reposts: SavedReposts | undefined;
			let car_buf: Uint8Array | undefined;
			let did_buf: Uint8Array | undefined;
			let rev: string;

			// Grab the DID document and repository CAR from the archive.
			{
				const stream = archive.stream();
				const reader = create_iterable_reader(iterate_stream(stream));

				for await (const entry of untar(reader)) {
					if (entry.name === 'repo.car') {
						car_buf = new Uint8Array(entry.size);
						await entry.read(car_buf);
					}

					if (entry.name === 'did.json') {
						did_buf = new Uint8Array(entry.size);
						await entry.read(did_buf);
					}

					if (entry.name === 'reposts.json') {
						const buf = new Uint8Array(entry.size);
						await entry.read(buf);

						saved_reposts = JSON.parse(decoder.decode(buf)) as SavedReposts;
					}

					// Everything else comes before the media files, there's no need to
					// continue traversing if we've made it there.
					if (car_buf !== undefined && did_buf !== undefined && entry.name.startsWith('blobs/')) {
						break;
					}
				}

				if (did_buf === undefined) {
					throw new Error(`did.json not found inside the archive`);
				}
				if (car_buf === undefined) {
					throw new Error(`repo.car not found inside the archive`);
				}
			}

			// Read the DID file
			{
				const doc_str = decoder.decode(did_buf);

				try {
					did = JSON.parse(doc_str) as DidDocument;
				} catch (err) {
					throw new Error(`failed to read did document`, { cause: err });
				}
			}

			// Read the car file
			{
				const car = await CarBlockIterator.fromBytes(car_buf);

				const roots = await car.getRoots();
				assert(roots.length === 1, `expected 1 root commit`);

				const root_cid = roots[0];
				const blockmap: BlockMap = new Map();

				for await (const { cid, bytes } of car) {
					// await verify_cid_for_bytes(cid, bytes);
					blockmap.set(cid.toString(), bytes);
				}

				signal.throwIfAborted();

				const commit = read_obj(blockmap, root_cid) as Commit;
				rev = commit.rev;

				for (const { key, cid } of walk_entries(blockmap, commit.data)) {
					const [collection, rkey] = key.split('/');

					if (collection === 'app.bsky.feed.post') {
						const record = read_obj(blockmap, cid) as AppBskyFeedPost.Record;
						posts.set(rkey, record);
					} else if (collection === 'app.bsky.feed.repost') {
						const record = read_obj(blockmap, cid) as AppBskyFeedRepost.Record;
						reposts.set(rkey, record);
					} else if (collection === 'app.bsky.actor.profile') {
						const record = read_obj(blockmap, cid) as AppBskyActorProfile.Record;
						profile = record;
					} else if (collection === 'app.bsky.feed.generator') {
						const record = read_obj(blockmap, cid) as AppBskyFeedGenerator.Record;
						feeds.set(rkey, record);
					} else if (collection === 'app.bsky.graph.list') {
						const record = read_obj(blockmap, cid) as AppBskyGraphList.Record;
						lists.set(rkey, record);
					} else if (collection === 'app.bsky.feed.threadgate') {
						const record = read_obj(blockmap, cid) as AppBskyFeedThreadgate.Record;
						threadgates.set(rkey, record);
					}
				}
			}

			const handles = did.alsoKnownAs?.filter((uri) => uri.startsWith('at://')).map((uri) => uri.slice(5));

			const basic_profile: AppBskyActorDefs.ProfileViewBasic = {
				did: did.id as At.DID,
				handle: handles && handles.length > 0 ? handles[0] : 'handle.invalid',
				displayName: profile?.displayName?.trim(),
				avatar: profile?.avatar && get_blob_str(profile?.avatar),
			};

			const existing = ctx.get(did.id as At.DID);

			if (existing !== undefined) {
				// Multiple exports of the same account, the newest one wins no matter
				// which order they were picked in.
				const is_newer = rev > existing.rev;

				merge_records(existing.records.posts, posts, is_newer);
				merge_records(existing.records.reposts, reposts, is_newer);
				merge_records(existing.records.feeds, feeds, is_newer);
				merge_records(existing.records.lists, lists, is_newer);
				merge_records(existing.records.threadgates, threadgates, is_newer);

				if (is_newer) {
					existing.rev = rev;
					existing.profile.handle = basic_profile.handle;
				}

				if (profile !== undefined && (is_newer || existing.records.profile === undefined)) {
					existing.records.profile = profile;
					existing.profile.displayName = basic_profile.displayName;
					existing.profile.avatar = basic_profile.avatar;
				}

				existing.archives.push(archive);

				if (saved_reposts !== undefined) {
					existing.saved_reposts.push(saved_reposts);
				}
			} else {
				ctx.set(did.id as At.DID, {
					blob_dir: `/blobs/${sanitize_did(did.id as At.DID)}`,
					records: {
						feeds: feeds,
						lists: lists,
						posts: posts,
						reposts: reposts,
						threadgates: threadgates,
						profile: profile,
					},
					archives: [archive],
					saved_reposts: saved_reposts !== undefined ? [saved_reposts] : [],
					rev: rev,
					profile: basic_profile,
				});
			}

			total_posts += posts.size;
		}

		const $status = this.status.get()!;
		$status.textContent = `Retrieved ${total_posts} posts`;

		return ctx;
	}

	async copy_necessary_assets(signal: AbortSignal, writable: FileSystemWritableFileStream) {
		signal.throwIfAborted();

		async function get_asset(url: string, signal: AbortSignal) {
			const response = await fetch(import.meta.env.BASE_URL + url, { signal: signal });

			if (!response.ok) {
				throw new Error(`Failed to retrieve ${url}`);
			}

			const buffer = await response.arrayBuffer();

			return buffer;
		}

		await writable.write(
			write_tar_entry({
				filename: 'assets/style.css',
				data: await get_asset('archive_assets/style.css', signal),
			}),
		);

		await writable.write(
			write_tar_entry({
				filename: 'assets/search.js',
				data: await get_asset('archive_assets/search.js', signal),
			}),
		);

		await writable.write(
			write_tar_entry({
				filename: 'assets/alt-text-overlay.js',
				data: await get_asset('archive_assets/alt-text-overlay.js', signal),
			}),
		);

		await writable.write(
			write_tar_entry({
				filename: 'assets/page-input.js',
				data: await get_asset('archive_assets/page-input.js', signal),
			}),
		);
	}

	async render_other_pages(signal: AbortSignal, writable: FileSystemWritableFileStream, ctx: BaseContext) {
		signal.throwIfAborted();

		const path = `index.html`;
		await write_page(writable, ctx, path, () => WelcomePage());
	}

	async render_individual_threads(
		signal: AbortSignal,
		writable: FileSystemWritableFileStream,
		ctx: BaseContext,
	) {
		signal.throwIfAborted();

		for (const [did, archive] of ctx.archives) {
			const sanitized_did = sanitize_did(did);

			for (const [rkey, post] of archive.records.posts) {
				const segment = get_tid_segment(rkey);
				const uri = make_bsky_post_aturi(did, rkey);

				const path = `posts/${sanitized_did}/${segment}.html`;
				await write_page(writable, ctx, path, () =>
					ThreadPage({
						uri: uri,
						post: post,
					}),
				);
			}
		}
	}

	async render_quote_pages(signal: AbortSignal, writable: FileSystemWritableFileStream, ctx: BaseContext) {
		signal.throwIfAborted();

		for (const [uri, quote_uris] of ctx.quotes) {
			const pages = chunked(quote_uris, POSTS_PER_PAGE);

			await write_paginated(writable, ctx, `quotes/${uri_to_postref(uri)}`, pages, (page) =>
				QuotePage({ ...page, uri: uri, total_quotes: quote_uris.length }),
			);
		}
	}

	async render_search_page(signal: AbortSignal, writable: FileSystemWritableFileStream, ctx: BaseContext) {
		signal.throwIfAborted();

		const path = `search.html`;
		await write_page(writable, ctx, path, () => SearchPage());
	}

	async generate_archive(
		signal: AbortSignal,
		fd: FileSystemFileHandle,
		archives: Blob[],
		with_media: boolean,
	) {
		const $status = this.status.get()!;

		// 1. Retrieve posts from the archive
		$status.textContent = `Reading archives...`;
		const accounts = await this.create_context_map(signal, archives);

		// 2. Generate pages
		const writable = await fd.createWritable({ keepExistingData: false });

		try {
			// set up context for rendering pages
			const ctx: BaseContext = {
				archives: accounts,
				outsiders: create_outsiders(accounts),
				...create_posts_graph(accounts),
			};

			// render individual threads (separate)
			$status.textContent = `Rendering threads`;
			await this.render_individual_threads(signal, writable, ctx);

			// render quotes (separate)
			$status.textContent = `Rendering quotes`;
			await this.render_quote_pages(signal, writable, ctx);

			// render individual profiles (separate)
			$status.textContent = `Rendering profiles`;
			await this.render_profile_pages(signal, writable, ctx);

			// render timelines (combined)
			$status.textContent = `Rendering timelines`;
			await this.render_timeline_pages(signal, writable, ctx);

			// render search page (combined)
			$status.textContent = `Writing search page`;
			await this.render_search_page(signal, writable, ctx);

			// render other pages (index summary)
			$status.textContent = `Writing remaining pages`;
			await this.render_other_pages(signal, writable, ctx);

			// copy necessary assets
			$status.textContent = `Downloading necessary assets`;
			await this.copy_necessary_assets(signal, writable);

			// copy all blobs if requested
			if (with_media) {
				await this.copy_all_blobs(signal, writable, ctx);
			}

			$status.textContent = `Waiting for writes to finish`;
			await writable.close();
		} catch (err) {
			$status.textContent = `Aborting`;
			await writable.abort(err);
			throw err;
		}

		$status.textContent = `Archive generation finished`;
	}
}

customElements.define('generate-archive-form', GenerateArchiveForm);

async function write_page(
	writable: FileSystemWritableFileStream,
	ctx: BaseContext,
	path: string,
	render: RenderPageOptions['render'],
) {
	const data = render_page({ context: { ...ctx, path: `/${path}` }, render: render });

	await writable.write(write_tar_entry({ filename: path, data: data }));
}

interface PaginatedPage<T> {
	current_page: number;
	total_pages: number;
	items: T[];
}

/** Writes `1.html`, `2.html`, and so on. There's always at least one page, even with nothing to show. */
async function write_paginated<T>(
	writable: FileSystemWritableFileStream,
	ctx: BaseContext,
	dir: string,
	pages: T[][],
	render: (page: PaginatedPage<T>) => TrustedHTML,
) {
	const ilen = Math.max(pages.length, 1);

	for (let i = 0; i < ilen; i++) {
		await write_page(writable, ctx, `${dir}/${i + 1}.html`, () =>
			render({ current_page: i + 1, total_pages: ilen, items: pages[i] ?? [] }),
		);
	}
}

function merge_records<T>(target: Map<string, T>, source: Map<string, T>, overwrite: boolean) {
	for (const [rkey, record] of source) {
		if (overwrite || !target.has(rkey)) {
			target.set(rkey, record);
		}
	}
}

type BlockMap = Map<string, Uint8Array>;

interface Commit {
	version: 3;
	did: string;
	data: CID;
	rev: string;
	prev: CID | null;
	sig: Uint8Array;
}

interface TreeEntry {
	/** count of bytes shared with previous TreeEntry in this Node (if any) */
	p: number;
	/** remainder of key for this TreeEntry, after "prefixlen" have been removed */
	k: Uint8Array;
	/** link to a sub-tree Node at a lower level which has keys sorting after this TreeEntry's key (to the "right"), but before the next TreeEntry's key in this Node (if any) */
	v: CID;
	/** next subtree (to the right of leaf) */
	t: CID | null;
}

interface MstNode {
	/** link to sub-tree Node on a lower level and with all keys sorting before keys at this node */
	l: CID | null;
	/** ordered list of TreeEntry objects */
	e: TreeEntry[];
}

interface NodeEntry {
	key: string;
	cid: CID;
}

function* walk_entries(map: BlockMap, pointer: CID): Generator<NodeEntry> {
	const data = read_obj(map, pointer) as MstNode;
	const entries = data.e;

	let last_key = '';

	if (data.l !== null) {
		yield* walk_entries(map, data.l);
	}

	for (let i = 0, il = entries.length; i < il; i++) {
		const entry = entries[i];

		const key_str = decoder.decode(entry.k);
		const key = last_key.slice(0, entry.p) + key_str;

		last_key = key;

		yield { key: key, cid: entry.v };

		if (entry.t !== null) {
			yield* walk_entries(map, entry.t);
		}
	}
}

// async function verify_cid_for_bytes(cid: CID, bytes: Uint8Array) {
// 	const digest = await mf_sha256.digest(bytes);
// 	const expected = CID.createV1(cid.code, digest);

// 	if (!cid.equals(expected)) {
// 		throw new Error(`Invalid CID, expected ${expected} but got ${cid}`);
// 	}
// }

function read_obj(map: Map<string, Uint8Array>, cid: CID) {
	const bytes = map.get(cid.toString());
	assert(bytes != null, `cid not found`);

	const data = decode_cbor(bytes);

	return data;
}
