import { get_page_context, get_post_archive, is_outsider } from '../context.ts';
import type { AppBskyFeedPost, At } from '@mary/bluesky-client/lexicons';
import { repeat } from '@intrnl/jsx-to-string';

import { get_replies } from '../utils/posts.ts';
import { get_bsky_app_url, get_post_url } from '../utils/url.ts';
import ReplyPlaceholder from './ReplyPlaceholder.tsx';
import ReplyPost from './ReplyPost.tsx';
import type { ContextData } from '../context.ts';

export interface ReplyTreeProps {
	uri: At.Uri;
	post: AppBskyFeedPost.Record;
	depth: number;
	has_next: boolean;
	archive: ContextData;
}

const MOBILE_DEPTH_LIMIT = 3;
const DESKTOP_DEPTH_LIMIT = 7;

function ReplyTree({ uri, post, depth, has_next, archive }: ReplyTreeProps) {
	const ctx = get_page_context();
	const children = get_replies(uri);

	const is_outside = is_outsider(get_post_archive(uri) as ContextData);
	// Still needed for the posts below it when posts from other people are hidden
	const is_connected = is_outside && ctx.connected.has(uri);

	const render_children = () => {
		return repeat(children, ([uri, child_post], index) => (
			<ReplyTree
				uri={uri}
				post={child_post}
				depth={depth + 1}
				has_next={index !== children.length - 1}
				archive={archive}
			/>
		));
	};

	const render_has_more_link = (count: number, class_name = '') => {
		return (
			<div class={'ReplyTree__hasMore' + class_name}>
				<div class="ReplyTree__hasMoreLine"></div>

				<a href={get_post_url(uri)} class="Link ReplyTree__hasMoreText">
					show {count} {count === 1 ? 'reply' : 'replies'}
				</a>
			</div>
		);
	};

	const render_has_more = () => {
		// How many are left when posts from other people are hidden
		const own_count = children.filter(([uri]) => ctx.posts.has(uri) || ctx.connected.has(uri)).length;

		if (own_count === children.length) {
			return render_has_more_link(own_count);
		}

		return (
			<>
				{render_has_more_link(children.length, ' Outside')}
				{own_count > 0 ? render_has_more_link(own_count, ' OutsideHidden') : null}
			</>
		);
	};

	return (
		<div class={'ReplyTree' + (is_outside && !is_connected ? ' Outside' : '')}>
			{has_next ? <div class="ReplyTree__hasSiblingLine"></div> : null}

			{is_connected ? (
				<>
					<div class="Outside">
						<ReplyPost uri={uri} post={post} has_children={true} has_parent={depth > 0} />
					</div>
					<div class="OutsideHidden">
						<ReplyPlaceholder has_parent={depth > 0}>
							Reply by another user{' '}
							<a href={get_bsky_app_url(uri)} target="_blank" class="Link">
								view in bsky.app
							</a>
						</ReplyPlaceholder>
					</div>
				</>
			) : (
				<ReplyPost uri={uri} post={post} has_children={children.length > 0} has_parent={depth > 0} />
			)}

			{children.length > 0 && (
				<div class="ReplyTree__children">
					{depth >= DESKTOP_DEPTH_LIMIT ? (
						render_has_more()
					) : depth === MOBILE_DEPTH_LIMIT ? (
						// match exactly so that we only render this once
						<>
							<div class="ReplyTree__mobileOnly">{render_has_more()}</div>
							<div class="ReplyTree__desktopOnly">{render_children()}</div>
						</>
					) : (
						render_children()
					)}
				</div>
			)}
		</div>
	);
}

export default ReplyTree;
