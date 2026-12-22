import type { AppBskyFeedPost, At } from '@mary/bluesky-client/lexicons';

import type { ExtendedEmbed } from './embed.ts';

export type PostTuple = [uri: At.Uri, post: AppBskyFeedPost.Record];

export interface TimelineItem {
	uri: At.Uri;
	post: AppBskyFeedPost.Record;
	reposted?: RepostInfo;
}

export interface RepostInfo {
	/** Handle of the account that reposted it */
	by: string;
	at: string;
}

export interface TimelineSlice {
	items: TimelineItem[];
}

/**
 * Groups replies with the posts they're replying to, with the most recently
 * active threads first. Expects posts to be sorted by newest-first.
 */
export function create_timeline_slices(arr: PostTuple[]) {
	// Slices by the URI of their last post, for posts continuing it.
	const by_last = new Map<At.Uri, TimelineSlice>();
	// Slices by the URI that their first post is replying to, in case the parent
	// comes up later on, this happens if they have wrong dates.
	const by_parent = new Map<At.Uri, TimelineSlice>();

	// Posts that we've gone through so far.
	const seen = new Map<At.Uri, TimelineItem>();

	// Deleting and readding a slice moves it to the end, so that a new reply
	// doesn't get buried by what was posted in-between it and the parent post.
	const slices = new Set<TimelineSlice>();

	for (let i = arr.length - 1; i >= 0; i--) {
		const [uri, post] = arr[i];

		const item: TimelineItem = { uri: uri, post: post };
		const parent_uri = post.reply?.parent.uri;

		seen.set(uri, item);

		let slice = by_parent.get(uri);

		if (slice !== undefined) {
			by_parent.delete(uri);
			slice.items.unshift(item);

			if (parent_uri !== undefined) {
				by_parent.set(parent_uri, slice);
			}
		} else if (parent_uri !== undefined && (slice = by_last.get(parent_uri)) !== undefined) {
			by_last.delete(parent_uri);
			slice.items.push(item);

			by_last.set(uri, slice);
		} else {
			// The parent might already have another reply following it, repeat it here
			// so that this one still has some context.
			const parent = parent_uri !== undefined ? seen.get(parent_uri) : undefined;

			slice = { items: parent !== undefined ? [parent, item] : [item] };
			by_last.set(uri, slice);

			if (parent_uri !== undefined && parent === undefined) {
				by_parent.set(parent_uri, slice);
			}
		}

		slices.delete(slice);
		slices.add(slice);
	}

	return Array.from(slices).reverse();
}

/** Splits slices into pages of roughly `size` posts, without cutting one in half. */
export function paginate_slices(slices: TimelineSlice[], size: number) {
	const pages: TimelineSlice[][] = [];

	let page: TimelineSlice[] = [];
	let count = 0;

	for (const slice of slices) {
		if (count > 0 && count + slice.items.length > size) {
			pages.push(page);
			page = [];
			count = 0;
		}

		page.push(slice);
		count += slice.items.length;
	}

	if (page.length > 0) {
		pages.push(page);
	}

	return pages;
}

/** Timelines made out of an account's own posts */
export const POST_TIMELINE_TYPES = ['posts', 'with_replies', 'media', 'videos'] as const;

export type PostTimelineType = (typeof POST_TIMELINE_TYPES)[number];
export type TimelineType = PostTimelineType | 'reposts';

export const TIMELINE_LABELS: Record<TimelineType, string> = {
	posts: 'Posts',
	with_replies: 'Replies',
	media: 'Media',
	videos: 'Videos',
	reposts: 'Reposts',
};

/** Sorts posts newest-first, and picks out which ones belong to each timeline */
export function create_timelines(posts: Iterable<PostTuple>): Record<PostTimelineType, PostTuple[]> {
	const sorted = Array.from(posts, (tuple) => ({ tuple: tuple, ts: get_timestamp(tuple[1]) }))
		.sort((a, b) => b.ts - a.ts)
		.map(({ tuple }) => tuple);

	return {
		posts: sorted.filter(([, post]) => post.reply === undefined),
		with_replies: sorted,
		media: sorted.filter(([, post]) => {
			const type = get_media_type(post);
			return type === 'app.bsky.embed.images' || type === 'app.bsky.embed.video';
		}),
		videos: sorted.filter(([, post]) => get_media_type(post) === 'app.bsky.embed.video'),
	};
}

export function get_timestamp(record: { createdAt: string }) {
	const ts = new Date(record.createdAt).getTime();
	return Number.isNaN(ts) ? 0 : ts;
}

function get_media_type(post: AppBskyFeedPost.Record) {
	const embed = post.embed as ExtendedEmbed | undefined;
	return embed?.$type === 'app.bsky.embed.recordWithMedia' ? embed.media.$type : embed?.$type;
}
