import type { AppBskyFeedPost, At } from '@mary/bluesky-client/lexicons';

import type { ExtendedEmbed } from './embed.ts';

export type PostTuple = [uri: At.Uri, post: AppBskyFeedPost.Record];

export interface TimelineItem {
	uri: At.Uri;
	post: AppBskyFeedPost.Record;
}

export interface TimelineSlice {
	items: TimelineItem[];
}

function is_next_in_slice(slice: TimelineSlice, item: TimelineItem) {
	const items = slice.items;
	const last = items[items.length - 1];

	const reply = item.post.reply;
	return reply !== undefined && last.uri === reply.parent.uri;
}
function is_first_in_slice(slice: TimelineSlice, item: TimelineItem) {
	const items = slice.items;
	const first = items[0];

	const reply = first.post.reply;
	return reply !== undefined && reply.parent.uri === item.uri;
}

export function create_timeline_slices(arr: PostTuple[]) {
	const slices: TimelineSlice[] = [];
	let jlen = 0;

	loop: for (let i = arr.length - 1; i >= 0; i--) {
		const [uri, post] = arr[i];

		const item: TimelineItem = {
			uri: uri,
			post: post,
		};

		// if we find a matching slice and it's currently not in front, then bump
		// it to the front. this is so that new reply don't get buried away because
		// there's multiple posts separating it and the parent post.
		for (let j = 0; j < jlen; j++) {
			const slice = slices[j];

			if (is_first_in_slice(slice, item)) {
				slice.items.unshift(item);

				if (j !== 0) {
					slices.splice(j, 1);
					slices.unshift(slice);
				}

				continue loop;
			} else if (is_next_in_slice(slice, item)) {
				slice.items.push(item);

				if (j !== 0) {
					slices.splice(j, 1);
					slices.unshift(slice);
				}

				continue loop;
			}
		}

		slices.unshift({ items: [item] });
		jlen++;
	}

	return slices;
}

export type TimelineType = 'posts' | 'with_replies' | 'media' | 'videos';

export const TIMELINE_LABELS: Record<TimelineType, string> = {
	posts: 'Posts',
	with_replies: 'Replies',
	media: 'Media',
	videos: 'Videos',
};

export const TIMELINE_TYPES = Object.keys(TIMELINE_LABELS) as TimelineType[];

/** Sorts posts newest-first, and picks out which ones belong to each timeline */
export function create_timelines(posts: Iterable<PostTuple>): Record<TimelineType, PostTuple[]> {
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

function get_timestamp(post: AppBskyFeedPost.Record) {
	const ts = new Date(post.createdAt).getTime();
	return Number.isNaN(ts) ? 0 : ts;
}

function get_media_type(post: AppBskyFeedPost.Record) {
	const embed = post.embed as ExtendedEmbed | undefined;
	return embed?.$type === 'app.bsky.embed.recordWithMedia' ? embed.media.$type : embed?.$type;
}
