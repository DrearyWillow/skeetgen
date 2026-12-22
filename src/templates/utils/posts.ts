import type { AppBskyFeedPost, At } from '@mary/bluesky-client/lexicons';

import { get_record_key, get_repo_id, make_bsky_post_aturi } from './url.ts';
import type { ContextMap } from '../context.ts';
import { get_timestamp, type PostTuple } from './timeline.ts';

export interface PostGraphEntry {
	ancestor: At.Uri | null;
	descendants: At.Uri[];
}

export type PostGraphMap = Map<At.Uri, PostGraphEntry>;
export type AllPostsMap = Map<At.Uri, AppBskyFeedPost.Record>;
export type QuotesMap = Map<At.Uri, At.Uri[]>;

/** Replies by the post they're replying to, where that one is missing. Grouped by the root of the thread. */
export type GapsMap = Map<At.Uri, Map<At.Uri, At.Uri[]>>;

export function create_posts_graph(ctx: ContextMap) {
	const graph: PostGraphMap = new Map();
	const posts: AllPostsMap = new Map();
	const quotes: QuotesMap = new Map();
	const gaps: GapsMap = new Map();

	for (const [did, archive] of ctx) {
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
			if (quoted_uri && ctx.has(get_repo_id(quoted_uri))) {
				get_or_init_array(quotes, quoted_uri, () => []).push(uri);
			}

			// only add entries to the graph map if also archiving the parent repo
			const parent_uri = post.reply?.parent.uri;
			if (parent_uri && ctx.has(get_repo_id(parent_uri))) {
				// add ourself to the parent entry
				retrieve_graph_entry(parent_uri).descendants.push(uri);
				// now mark that down in our entry
				retrieve_graph_entry(uri).ancestor = parent_uri;
			}
		}
	}

	// This needs every post to have been gone through already
	for (const [uri, post] of posts) {
		const reply = post.reply;

		if (reply && !posts.has(reply.parent.uri)) {
			const thread = get_or_init_array(gaps, reply.root.uri, () => new Map<At.Uri, At.Uri[]>());
			get_or_init_array(thread, reply.parent.uri, () => []).push(uri);
		}
	}

	const { earlier, later } = link_gaps(posts, gaps);

	function get_or_init_array<K, V>(map: Map<K, V>, key: K, init: () => V) {
		let array = map.get(key);
		if (!array) {
			array = init();
			map.set(key, array);
		}
		return array;
	}

	function retrieve_graph_entry(uri: At.Uri) {
		return get_or_init_array(graph, uri, () => ({ ancestor: null, descendants: [] }));
	}

	return {
		graph: graph,
		posts: posts,
		quotes: quotes,
		gaps: gaps,
		earlier: earlier,
		later: later,
	};
}

/**
 * We can't tell what a missing post was replying to, so find the post that most
 * likely came before it in the same thread. This can end up being from another
 * branch of the thread, don't present these as if they're certain.
 */
function link_gaps(posts: AllPostsMap, gaps: GapsMap) {
	const earlier = new Map<At.Uri, At.Uri>();
	const later = new Map<At.Uri, At.Uri[]>();

	const threads = new Map<At.Uri, PostTuple[]>();

	for (const [uri, post] of posts) {
		const root_uri = post.reply?.root.uri;

		if (root_uri !== undefined && gaps.has(root_uri)) {
			const thread = threads.get(root_uri);
			thread !== undefined ? thread.push([uri, post]) : threads.set(root_uri, [[uri, post]]);
		}
	}

	for (const [root_uri, thread] of threads) {
		const is_root_missing = !posts.has(root_uri);

		thread.sort(([, a], [, b]) => get_timestamp(a) - get_timestamp(b));

		for (const [missing_uri, replies] of gaps.get(root_uri)!) {
			// There's nothing above the root
			if (missing_uri === root_uri) {
				continue;
			}

			const missing_did = get_repo_id(missing_uri);

			for (const uri of replies) {
				const did = get_repo_id(uri);
				const time = get_timestamp(posts.get(uri)!);

				const found = thread.findLast(([other_uri, other]) => {
					return (
						get_repo_id(other_uri) === did &&
						get_timestamp(other) < time &&
						is_before(other_uri, missing_uri) &&
						// Threads that we have the root of tend to have a lot of branches, so
						// only go for conversations with the same person.
						(is_root_missing || get_repo_id(other.reply!.parent.uri) === missing_did)
					);
				});

				if (found !== undefined) {
					const [found_uri] = found;
					const list = later.get(found_uri);

					earlier.set(uri, found_uri);
					list !== undefined ? list.push(uri) : later.set(found_uri, [uri]);
				}
			}
		}
	}

	return { earlier, later };
}

const TID_RE = /^[2-7a-z]{13}$/;

/** Record keys are usually timestamps, it's all we know about when a missing post was made */
function is_before(a: At.Uri, b: At.Uri) {
	const a_rkey = get_record_key(a);
	const b_rkey = get_record_key(b);

	return !TID_RE.test(a_rkey) || !TID_RE.test(b_rkey) || a_rkey < b_rkey;
}
