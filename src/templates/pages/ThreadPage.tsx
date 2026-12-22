// page: posts/:rkey.html

import { repeat, type JSXNode } from '@intrnl/jsx-to-string';

import type { AppBskyFeedPost, At } from '@mary/bluesky-client/lexicons';
import type { ContextData } from '../context.ts';

import { get_page_context, get_blob_str } from '../context.ts';
import {
	get_blob_url,
	get_bsky_app_url,
	get_collection_ns,
	get_post_url,
	get_relative_url,
	get_repo_id,
	uri_to_postref,
} from '../utils/url.ts';

import type { EmbeddedImage, EmbeddedRecord, EmbeddedVideo, ExtendedEmbed } from '../utils/embed.ts';

import type { PostTuple } from '../utils/timeline.ts';

import FeedPost from '../components/FeedPost.tsx';
import MissingReply from '../components/MissingReply.tsx';
import Page from '../components/Page.tsx';
import PermalinkPost from '../components/PermalinkPost.tsx';
import ReplyTree from '../components/ReplyTree.tsx';
import { format_long } from '../intl/number.ts';

const MAX_ANCESTORS = 6;

type Ancestor =
	| { type: 'post'; uri: At.Uri; post: AppBskyFeedPost.Record }
	// We don't have this post
	| { type: 'missing'; uri: At.Uri; is_guess?: boolean }
	// There's more in-between, but we're not showing all of it
	| { type: 'more'; uri: At.Uri };

export interface ThreadPageProps {
	uri: At.Uri;
	post: AppBskyFeedPost.Record;
}

export function ThreadPage({ uri, post }: ThreadPageProps) {
	const { archives, gaps, graph, posts, quotes } = get_page_context();
	const did = get_repo_id(uri) as At.DID;
	const archive = archives.get(did) as ContextData;
	const uri_quotes = quotes.get(uri) || [];
	const uri_gaps = [...(gaps.get(uri) || [])];
	const later_gaps = post.reply !== undefined ? get_later_gaps(uri) : [];

	const ancestors = get_ancestors(uri, post);
	const children: PostTuple[] = [];

	for (const child_uri of graph.get(uri)?.descendants ?? []) {
		const child_post = posts.get(child_uri);

		if (child_post !== undefined) {
			children.push([child_uri, child_post]);
		}
	}

	return (
		<Page
			title={`${archive.profile.displayName || `@${archive.profile.handle}`}: "${post.text}"`}
			head={get_embed_head(archive, post)}
		>
			{ancestors.length > 0 ? (
				<details class="ThreadAncestors" open>
					<summary class="Interactive ThreadAncestors__header">
						<svg class="ThreadAncestors__accordionIcon" viewBox="0 0 24 24">
							<path fill="currentColor" d="M10 6L8.59 7.41L13.17 12l-4.58 4.59L10 18l6-6z" />
						</svg>

						<span class="ThreadAncestors__accordionText">Show parent replies</span>
					</summary>

					<div class="ThreadAncestors__list">{repeat(ancestors, render_ancestor)}</div>
				</details>
			) : null}

			<PermalinkPost post={post} archive={archive} />

			{uri_quotes.length > 0 ? (
				<div class="ThreadPage__quoteContainer">
					<hr />
					<a href={get_relative_url(`/quotes/${uri_to_postref(uri)}/1.html`)} class="ThreadPage__quoteInfo">
						<span class="ThreadPage__quoteCount">{format_long(uri_quotes.length)}</span>
						<span>{uri_quotes.length === 1 ? `quote` : `quotes`}</span>
					</a>
				</div>
			) : null}

			<hr />

			<div class="ThreadPage__descendants">
				{repeat(children, ([child_uri, child_post]) => (
					<ReplyTree uri={child_uri} post={child_post} depth={0} has_next={false} archive={archive} />
				))}
				{repeat(uri_gaps, ([missing_uri, replies]) => (
					<MissingReply uri={missing_uri} replies={replies} archive={archive} />
				))}
			</div>

			{later_gaps.length > 0 ? (
				<>
					<hr />
					<p class="ThreadPage__laterHeader">Later in this thread</p>
					<div class="ThreadPage__descendants">
						{repeat(later_gaps, ([missing_uri, replies]) => (
							<MissingReply uri={missing_uri} replies={replies} archive={archive} />
						))}
					</div>
				</>
			) : null}
		</Page>
	);
}

/** Collects what a post is replying to, starting from the root of the thread */
function get_ancestors(uri: At.Uri, post: AppBskyFeedPost.Record): Ancestor[] {
	const { posts, earlier } = get_page_context();

	const ancestors: Ancestor[] = [];
	const root_uri = post.reply?.root.uri;

	let child_uri = uri;
	let parent_uri = post.reply?.parent.uri;
	let count = 0;

	while (parent_uri !== undefined) {
		const parent_post = posts.get(parent_uri);

		if (parent_post === undefined) {
			const earlier_uri = count < MAX_ANCESTORS ? earlier.get(child_uri) : undefined;
			ancestors.unshift({ type: 'missing', uri: parent_uri, is_guess: earlier_uri !== undefined });

			parent_uri = earlier_uri;
			continue;
		}

		if (count++ >= MAX_ANCESTORS && parent_uri !== root_uri) {
			ancestors.unshift({ type: 'more', uri: parent_uri });
			break;
		}

		ancestors.unshift({ type: 'post', uri: parent_uri, post: parent_post });
		child_uri = parent_uri;
		parent_uri = parent_post.reply?.parent.uri;
	}

	// Always show where the thread started, even if we can't get all the way up to it
	if (root_uri !== undefined && !ancestors.some((ancestor) => ancestor.uri === root_uri)) {
		const root_post = posts.get(root_uri);

		ancestors.unshift(
			root_post !== undefined
				? { type: 'post', uri: root_uri, post: root_post }
				: { type: 'missing', uri: root_uri },
		);
	}

	return ancestors;
}

/** Collects replies to missing posts that likely came after this one, or after any of its replies */
function get_later_gaps(uri: At.Uri): [uri: At.Uri, replies: At.Uri[]][] {
	const { graph, later, posts } = get_page_context();

	const found = new Map<At.Uri, At.Uri[]>();
	// Sets include what's added to them while they're being looped over, this also
	// keeps us from going in circles if there are posts with wrong dates.
	const queue = new Set([uri]);

	for (const curr_uri of queue) {
		graph.get(curr_uri)?.descendants.forEach((child_uri) => queue.add(child_uri));

		for (const reply_uri of later.get(curr_uri) ?? []) {
			const missing_uri = posts.get(reply_uri)!.reply!.parent.uri;
			const replies = found.get(missing_uri);

			replies !== undefined ? replies.push(reply_uri) : found.set(missing_uri, [reply_uri]);
			queue.add(reply_uri);
		}
	}

	return [...found];
}

function render_ancestor(ancestor: Ancestor, index: number) {
	const { uri, type } = ancestor;

	if (type === 'post') {
		return (
			<FeedPost uri={uri} post={ancestor.post} always_show_replies={false} has_prev={true} has_next={true} />
		);
	}

	const is_own = get_page_context().archives.has(get_repo_id(uri));
	const noun = index === 0 ? 'post' : 'reply';

	return (
		<div class="ThreadCut">
			<div class="ThreadCut__aside">
				<div class="ThreadCut__line"></div>
			</div>
			<div class="ThreadCut__main">
				{type === 'more' ? (
					<a href={get_post_url(uri)} class="Link">
						View more parent replies
					</a>
				) : is_own ? (
					`Deleted ${noun}`
				) : (
					<>
						{noun === 'post' ? 'Post' : 'Reply'} by another user{' '}
						<a href={get_bsky_app_url(uri)} target="_blank" class="Link">
							view in bsky.app
						</a>
					</>
				)}
				{type === 'missing' && ancestor.is_guess ? (
					<p class="ThreadCut__note">Posts above are from earlier in this thread</p>
				) : null}
			</div>
		</div>
	);
}

function get_embed_head(archive: ContextData, post: AppBskyFeedPost.Record): JSXNode {
	const nodes: JSXNode = [];

	const embed = post.embed as ExtendedEmbed;
	const reply = post.reply;

	const profile = archive.profile;
	const title = profile.displayName ? `${profile.displayName} (@${profile.handle})` : profile.handle;

	let header = '';
	let text = post.text;

	if (reply) {
		const parent_uri = reply.parent.uri;
		const repo = get_repo_id(parent_uri);

		if (repo === profile.did) {
			header += `[replying to self] `;
		} else {
			header += `[replying to ${repo}] `;
		}
	}

	if (embed) {
		const $type = embed.$type;

		let images: EmbeddedImage[] | undefined;
		let record: EmbeddedRecord | undefined;
		let video: EmbeddedVideo | undefined;

		if ($type === 'app.bsky.embed.images') {
			images = embed.images;
		} else if ($type === 'app.bsky.embed.video') {
			video = embed;
		} else if ($type === 'app.bsky.embed.record') {
			record = embed.record;
		} else if ($type === 'app.bsky.embed.recordWithMedia') {
			const media = embed.media as ExtendedEmbed;

			record = embed.record.record;

			if (media.$type === 'app.bsky.embed.images') {
				images = media.images;
			}

			if (media.$type === 'app.bsky.embed.video') {
				video = media;
			}
		}

		if (images !== undefined) {
			const img = images[0];
			const url = get_blob_url(get_blob_str(img.image), archive);

			nodes.push(
				<>
					<meta name="twitter:card" content="summary_large_image" />
					<meta property="og:image" content={url} />
				</>,
			);
		}

		if (video !== undefined) {
			const url = get_blob_url(get_blob_str(video.video), archive);

			nodes.push(
				<>
					<meta name="twitter:card" content="player" />
					<meta property="og:video" content={url} />
				</>,
			);
		}

		if (record !== undefined) {
			const uri = record.uri;

			const repo = get_repo_id(uri);
			const ns = get_collection_ns(uri);

			if (ns === 'app.bsky.feed.post') {
				if (repo === profile.did) {
					header += `[quoting self] `;
				} else {
					header += `[quoting ${repo}] `;
				}
			}
		}
	}

	if (header) {
		text = `${header}\n\n${text}`;
	}

	nodes.push(
		<>
			<meta property="og:title" content={title} />
			<meta property="og:description" content={text} />
		</>,
	);

	return nodes;
}
