import { repeat } from '@intrnl/jsx-to-string';

import type { AppBskyFeedPost, At } from '@mary/bluesky-client/lexicons';

import { get_page_context, type ContextData } from '../context.ts';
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
	const { archives, posts } = get_page_context();

	return (
		<div class="ReplyTree">
			<ReplyPlaceholder>
				{archives.has(get_repo_id(uri)) ? (
					'Deleted reply'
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
						post={posts.get(reply_uri) as AppBskyFeedPost.Record}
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
