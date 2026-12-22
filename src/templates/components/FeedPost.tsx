import { get_page_context, get_post_archive, is_outsider } from '../context.ts';
import type { AppBskyFeedPost, At } from '@mary/bluesky-client/lexicons';
import { format_abs_date, format_abs_date_time } from '../intl/time.ts';
import {
	get_blob_url,
	get_bsky_app_url,
	get_post_url,
	get_profile_url,
	get_record_key,
	get_repo_id,
} from '../utils/url.ts';

import Embed from './Embed.tsx';
import RichTextRenderer from './RichTextRenderer.tsx';
import type { RepostInfo } from '../utils/timeline.ts';
import type { ContextData } from '../context.ts';

export interface FeedPost {
	uri: At.Uri;
	post: AppBskyFeedPost.Record;
	/** Set if it's being shown because someone reposted it */
	reposted?: RepostInfo;
	/** Changes the condition for reply counter display from >1 to >0 */
	always_show_replies: boolean;
	/** Post is connected to a parent */
	has_prev: boolean;
	/** Draw a line connecting this post to the next */
	has_next: boolean;
}

function FeedPost({ uri, post, reposted, always_show_replies, has_prev, has_next }: FeedPost) {
	const ctx = get_page_context();
	const archive = get_post_archive(get_repo_id(uri), get_record_key(uri)) as ContextData;
	const did = archive.profile.did;

	const from_outside = is_outsider(archive);
	const href = from_outside ? get_bsky_app_url(uri) : get_post_url(uri);
	const profile_page_url = from_outside ? `https://bsky.app/profile/${did}` : get_profile_url(did);

	let reply_count = 0;
	{
		const entry = ctx.graph.get(uri);
		if (entry !== undefined) {
			reply_count = entry.descendants.length;
		}
	}

	return (
		<div class="FeedPost">
			<div class="FeedPost__context">
				{reposted !== undefined ? (
					<div class="FeedPost__contextItem">
						<span class="FeedPost__contextText">
							Reposted by @{reposted.by} · {format_abs_date(reposted.at)}
						</span>
					</div>
				) : null}
				{!has_prev && post.reply !== undefined ? (
					<div class="FeedPost__contextItem">
						<div class="FeedPost__contextLine"></div>
						<a href={href} class="FeedPost__contextText">
							Show full thread
						</a>
					</div>
				) : null}
			</div>

			<div class="FeedPost__content">
				<div class="FeedPost__aside">
					<a href={profile_page_url}>
						<div class="FeedPost__avatarContainer">
							{archive.profile.avatar ? (
								<img
									loading="lazy"
									src={get_blob_url(archive.profile.avatar, archive)}
									class="FeedPost__avatar"
								/>
							) : null}
						</div>
					</a>

					{has_next ? <div class="FeedPost__hasNextLine"></div> : null}
				</div>

				<div class="FeedPost__main">
					<div class="FeedPost__header">
						<span class="FeedPost__nameContainer">
							{archive.profile.displayName ? (
								<bdi class="FeedPost__displayNameContainer">
									<a href={profile_page_url}>
										<span class="FeedPost__displayName">{archive.profile.displayName}</span>
									</a>
								</bdi>
							) : (
								<a href={profile_page_url}>
									<span class="FeedPost__handle">@{archive.profile.handle}</span>
								</a>
							)}
						</span>

						<span aria-hidden="true" class="FeedPost__dot">
							·
						</span>

						<a href={href} aria-label={format_abs_date_time(post.createdAt)} class="FeedPost__date">
							<time datetime={post.createdAt}>{format_abs_date(post.createdAt)}</time>
						</a>
					</div>

					<div class="FeedPost__body">
						<RichTextRenderer text={post.text} facets={post.facets} />
					</div>

					{post.embed ? <Embed embed={post.embed} large={false} archive={archive} /> : null}

					{reply_count > (always_show_replies ? 0 : 1) && (
						<a href={href} class="Link FeedPost__replies">
							{reply_count} replies
						</a>
					)}
				</div>
			</div>
		</div>
	);
}

export default FeedPost;
