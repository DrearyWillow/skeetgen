import type { AppBskyFeedPost, At } from '@mary/bluesky-client/lexicons';

import { get_repo_id, make_bsky_post_aturi } from './url.ts';
import { get_page_context, get_post, type ContextMap } from '../context.ts';
import { get_timestamp, type PostTuple } from './timeline.ts';

export interface PostGraphEntry {
	ancestor: At.Uri | null;
	descendants: At.Uri[];
	/** Replies from people outside of this archive */
	outside_descendants: At.Uri[];
}

export type PostGraphMap = Map<At.Uri, PostGraphEntry>;
export type AllPostsMap = Map<At.Uri, AppBskyFeedPost.Record>;
export type QuotesMap = Map<At.Uri, At.Uri[]>;
/** Replies by the post they're replying to, where that one is missing. Grouped by the root of the thread. */
export type GapsMap = Map<At.Uri, Map<At.Uri, At.Uri[]>>;

export function create_posts_graph(archives: ContextMap, outsiders: ContextMap) {
	const graph: PostGraphMap = new Map();
	const posts: AllPostsMap = new Map();
	const quotes: QuotesMap = new Map();
	const gaps: GapsMap = new Map();
	const connected = new Set<At.Uri>();

	const outside_posts: AllPostsMap = new Map();

	for (const [did, outsider] of outsiders) {
		for (const [rkey, post] of outsider.records.posts) {
			outside_posts.set(make_bsky_post_aturi(did, rkey), post);
		}
	}

	for (const [did, archive] of archives) {
		for (const [rkey, post] of archive.records.posts) {
			const uri = make_bsky_post_aturi(did, rkey);

			// always populate posts map
			posts.set(uri, post);

			// only add entry to the quotes map if also archiving the quoted repo
			const quoted_uri =
				post.embed?.$type === 'app.bsky.embed.record'
					? post.embed?.record?.uri
					: post.embed?.$type === 'app.bsky.embed.recordWithMedia'
						? post.embed?.record?.record?.uri
						: undefined;
			if (quoted_uri && archives.has(get_repo_id(quoted_uri))) {
				get_or_init_array(quotes, quoted_uri, () => []).push(uri);
			}

			add_reply(uri, post, 'descendants');
		}
	}

	for (const [uri, post] of outside_posts) {
		add_reply(uri, post, 'outside_descendants');
	}

	// These need every post to have been gone through already
	for (const [uri, post] of [...posts, ...outside_posts]) {
		const parent_uri = post.reply?.parent.uri;
		const root_uri = post.reply?.root.uri;

		if (parent_uri && root_uri && !has_post(parent_uri) && has_post(root_uri)) {
			const thread = get_or_init_array(gaps, root_uri, () => new Map<At.Uri, At.Uri[]>());
			get_or_init_array(thread, parent_uri, () => []).push(uri);
		}
	}

	for (const uri of posts.keys()) {
		let parent_uri = graph.get(uri)?.ancestor;

		while (parent_uri && !connected.has(parent_uri)) {
			connected.add(parent_uri);
			parent_uri = graph.get(parent_uri)?.ancestor;
		}
	}

	function has_post(uri: At.Uri) {
		return posts.has(uri) || outside_posts.has(uri);
	}

	function add_reply(uri: At.Uri, post: AppBskyFeedPost.Record, list: 'descendants' | 'outside_descendants') {
		// only add entries to the graph map if also archiving the parent repo, or if
		// we happen to have the parent post
		const parent_uri = post.reply?.parent.uri;
		if (parent_uri && (archives.has(get_repo_id(parent_uri)) || outside_posts.has(parent_uri))) {
			// add ourself to the parent entry
			retrieve_graph_entry(parent_uri)[list].push(uri);
			// now mark that down in our entry
			retrieve_graph_entry(uri).ancestor = parent_uri;
		}
	}

	function get_or_init_array<K, V>(map: Map<K, V>, key: K, init: () => V) {
		let array = map.get(key);
		if (!array) {
			array = init();
			map.set(key, array);
		}
		return array;
	}

	function retrieve_graph_entry(uri: At.Uri) {
		return get_or_init_array(graph, uri, () => ({
			ancestor: null,
			descendants: [],
			outside_descendants: [],
		}));
	}

	return {
		graph: graph,
		posts: posts,
		quotes: quotes,
		gaps: gaps,
		connected: connected,
	};
}

/** Lists the replies to a post that we have */
export function get_replies(uri: At.Uri): PostTuple[] {
	const entry = get_page_context().graph.get(uri);
	if (entry === undefined) {
		return [];
	}

	const replies: PostTuple[] = [];

	for (const reply_uri of [...entry.descendants, ...entry.outside_descendants]) {
		const post = get_post(reply_uri);

		if (post !== undefined) {
			replies.push([reply_uri, post]);
		}
	}

	if (entry.outside_descendants.length > 0) {
		replies.sort(([, a], [, b]) => get_timestamp(a) - get_timestamp(b));
	}

	return replies;
}
