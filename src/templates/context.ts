import type { TrustedHTML } from '@intrnl/jsx-to-string';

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

import { CID } from 'multiformats/cid';

import type { SavedExtras } from '../utils/extras.ts';
import { get_record_key, get_repo_id } from './utils/url.ts';
import type { AllPostsMap, GapsMap, PostGraphMap, QuotesMap } from './utils/posts.ts';

export interface ContextData {
	blob_dir: string;

	records: {
		feeds: Map<string, AppBskyFeedGenerator.Record>;
		lists: Map<string, AppBskyGraphList.Record>;
		posts: Map<string, AppBskyFeedPost.Record>;
		reposts: Map<string, AppBskyFeedRepost.Record>;
		threadgates: Map<string, AppBskyFeedThreadgate.Record>;
		profile?: AppBskyActorProfile.Record;
	};

	profile: AppBskyActorDefs.ProfileViewBasic;

	archives: Blob[];

	/** Posts by other people that were saved with the exports, empty if they were left out */
	saved_extras: SavedExtras[];

	/** Repository revision of the newest export for this account, these sort chronologically */
	rev: string;
}

export type ContextMap = Map<At.DID, ContextData>;

export interface BaseContext {
	/** Every account in this archive */
	archives: ContextMap;
	/** People outside of this archive that we have some posts of */
	outsiders: ContextMap;
	/** Every post across all accounts */
	posts: AllPostsMap;
	/** Which posts reply to which, across all accounts */
	graph: PostGraphMap;
	/** Posts by outsiders that have posts from this archive somewhere below them */
	connected: Set<At.Uri>;
	/** Which posts are cut off from their thread by a missing reply */
	gaps: GapsMap;
	/** Which posts quote which, across all accounts */
	quotes: QuotesMap;
}

export interface PageContext extends BaseContext {
	/** Path of the page being rendered, links are made relative to this */
	path: string;
}

export interface RenderPageOptions {
	context: PageContext;
	render: () => TrustedHTML;
}

let curr_context: PageContext | undefined;

export function render_page({ context, render }: RenderPageOptions): string {
	const prev_context = curr_context;

	try {
		curr_context = context;
		return '<!doctype html>' + render().value;
	} finally {
		curr_context = prev_context;
	}
}

/** Only valid while a page is being rendered */
export function get_page_context(): PageContext {
	return curr_context!;
}

/** Finds who to show a post under, `undefined` if we don't have the post */
export function get_post_archive(uri: At.Uri): ContextData | undefined {
	const { archives, outsiders } = curr_context!;

	const did = get_repo_id(uri);
	const rkey = get_record_key(uri);

	return [archives.get(did), outsiders.get(did)].find((archive) => archive?.records.posts.has(rkey));
}

export function get_post(uri: At.Uri): AppBskyFeedPost.Record | undefined {
	return get_post_archive(uri)?.records.posts.get(get_record_key(uri));
}

export function is_outsider(archive: ContextData) {
	return curr_context!.outsiders.get(archive.profile.did) === archive;
}

/** Whether we tried to get the posts that this one is replying to, if they're missing then they're gone */
export function has_looked_up_parents(uri: At.Uri) {
	const archive = get_post_archive(uri);

	return (
		archive !== undefined &&
		(is_outsider(archive) || archive.saved_extras.some(({ types }) => types.includes('context')))
	);
}

export function get_blob_str(blob: At.Blob) {
	const ref = CID.asCID(blob.ref);

	if (ref !== null) {
		return ref.toString();
	}

	// Old blob interface
	if ('cid' in blob) {
		return blob.cid as string;
	}

	return blob.ref.$link;
}

export function is_did(str: At.DID): str is At.DID {
	return str.startsWith('did:');
}
