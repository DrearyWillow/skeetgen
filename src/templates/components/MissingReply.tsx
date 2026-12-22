import { repeat } from '@intrnl/jsx-to-string';

import type { AppBskyFeedPost, At } from '@mary/bluesky-client/lexicons';

import { get_page_context, get_post, has_looked_up_parents, type ContextData } from '../context.ts';
import { get_bsky_app_url, get_repo_id } from '../utils/url.ts';

import ReplyPlaceholder from './ReplyPlaceholder.tsx';
import ReplyTree from './ReplyTree.tsx';

export interface MissingReplyProps {
	/** The post that's missing */
	uri: At.Uri;
	/** Posts replying to it */
	replies: At.Uri[];
	archive: ContextData;
}

/** Shows replies to a post that we don't have in the thread that they belong to */
function MissingReply({ uri, replies, archive }: MissingReplyProps) {
	const { archives, connected, posts } = get_page_context();

	const is_own = archives.has(get_repo_id(uri));
	const is_gone = !is_own && replies.some((reply_uri) => has_looked_up_parents(reply_uri));
	const is_outside = !replies.some((reply_uri) => posts.has(reply_uri) || connected.has(reply_uri));

	return (
		<div class={'ReplyTree' + (is_outside ? ' Outside' : '')}>
			<ReplyPlaceholder has_parent={false}>
				{is_own ? (
					'Deleted reply'
				) : is_gone ? (
					`Reply that's no longer available`
				) : (
					<>
						Reply by another user{' '}
						<a href={get_bsky_app_url(uri)} target="_blank" class="Link">
							view in bsky.app
						</a>
					</>
				)}
			</ReplyPlaceholder>

			<div class="ReplyTree__children">
				{repeat(replies, (reply_uri, index) => (
					<ReplyTree
						uri={reply_uri}
						post={get_post(reply_uri) as AppBskyFeedPost.Record}
						depth={1}
						has_next={index !== replies.length - 1}
						archive={archive}
					/>
				))}
			</div>
		</div>
	);
}

export default MissingReply;
