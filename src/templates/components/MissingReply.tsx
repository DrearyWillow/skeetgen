import { repeat } from '@intrnl/jsx-to-string';

import type { AppBskyFeedPost, At } from '@mary/bluesky-client/lexicons';

import { get_page_context, type ContextData } from '../context.ts';
import { get_bsky_app_url, get_repo_id } from '../utils/url.ts';

import ReplyTree from './ReplyTree.tsx';

export interface MissingReplyProps {
	/** The post that's missing */
	uri: At.Uri;
	/** Posts replying to it */
	replies: At.Uri[];
	archive: ContextData;
}

/** Stands in for a reply that we don't have, so that the ones below it can still be shown in the thread. */
function MissingReply({ uri, replies, archive }: MissingReplyProps) {
	const { archives, posts } = get_page_context();
	const is_deleted = archives.has(get_repo_id(uri));

	return (
		<div class="ReplyTree">
			<div class="ReplyPost MissingReply">
				<div class="ReplyPost__aside">
					<div class="MissingReply__avatar"></div>
					<div class="ReplyPost__hasChildrenLine"></div>
				</div>

				<div class="ReplyPost__main MissingReply__text">
					{is_deleted ? (
						'Deleted reply'
					) : (
						<>
							Reply by another user{' '}
							<a href={get_bsky_app_url(uri)} target="_blank" class="Link">
								view in bsky.app
							</a>
						</>
					)}
				</div>
			</div>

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
