import type { TrustedHTML } from '@intrnl/jsx-to-string';

import type {
	AppBskyActorDefs,
	AppBskyActorProfile,
	AppBskyFeedGenerator,
	AppBskyFeedPost,
	AppBskyFeedThreadgate,
	AppBskyGraphList,
	At,
} from '@mary/bluesky-client/lexicons';

import { CID } from 'multiformats/cid';

import type { AllPostsMap, GapsMap, PostGraphMap, QuotesMap } from './utils/posts.ts';

export interface ContextData {
	blob_dir: string;

	records: {
		feeds: Map<string, AppBskyFeedGenerator.Record>;
		lists: Map<string, AppBskyGraphList.Record>;
		posts: Map<string, AppBskyFeedPost.Record>;
		threadgates: Map<string, AppBskyFeedThreadgate.Record>;
		profile?: AppBskyActorProfile.Record;
	};

	profile: AppBskyActorDefs.ProfileViewBasic;

	archives: Blob[];

	/** Repository revision of the newest export for this account, these sort chronologically */
	rev: string;
}

export type ContextMap = Map<At.DID, ContextData>;

export interface BaseContext {
	/** Every account in this archive */
	archives: ContextMap;
	/** Every post across all accounts */
	posts: AllPostsMap;
	/** Which posts reply to which, across all accounts */
	graph: PostGraphMap;
	/** Which posts quote which, across all accounts */
	quotes: QuotesMap;
	/** Which posts reply to a post that's missing, by thread */
	gaps: GapsMap;
	/** Best guess for which post came before a reply to a missing post */
	earlier: Map<At.Uri, At.Uri>;
	/** The other way around */
	later: Map<At.Uri, At.Uri[]>;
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
