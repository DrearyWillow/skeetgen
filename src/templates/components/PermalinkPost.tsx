import { repeat } from '@intrnl/jsx-to-string';

import type { AppBskyFeedPost } from '@mary/bluesky-client/lexicons';
import { format_abs_date_time } from '../intl/time.ts';
import { get_blob_url, get_profile_url } from '../utils/url.ts';

import Embed from './Embed.tsx';
import RichTextRenderer from './RichTextRenderer.tsx';
import type { ContextData } from '../context.ts';

interface PermalinkPostProps {
	post: AppBskyFeedPost.Record;
	archive: ContextData;
}

function PermalinkPost({ post, archive }: PermalinkPostProps) {
	const profile_page_url = get_profile_url(archive.profile.did);

	return (
		<div class="PermalinkPost">
			<div class="PermalinkPost__header">
				<a href={profile_page_url}>
					<div class="PermalinkPost__avatarContainer">
						{archive.profile.avatar ? (
							<img
								loading="lazy"
								src={get_blob_url(archive.profile.avatar, archive)}
								class="PermalinkPost__avatar"
							/>
						) : null}
					</div>
				</a>

				<span class="PermalinkPost__nameContainer">
					<a href={profile_page_url}>
						<bdi class="PermalinkPost__displayNameContainer">
							<span class="PermalinkPost__displayName">{archive.profile.displayName}</span>
						</bdi>
					</a>
					<a href={profile_page_url}>
						<span class="PermalinkPost__handle">@{archive.profile.handle}</span>
					</a>
				</span>
			</div>

			<div class="PermalinkPost__body">
				<RichTextRenderer text={post.text} facets={post.facets} />
			</div>

			{post.embed ? <Embed embed={post.embed} large={true} archive={archive} /> : null}

			{post.tags ? (
				<div class="PermalinkPost__tags">
					{repeat(post.tags, (tag) => (
						<div class="PermalinkPost__tag">
							<span>#</span>
							<span class="PermalinkPost__tagText">{tag}</span>
						</div>
					))}
				</div>
			) : null}

			<div class="PermalinkPost__footer">
				<time datetime={post.createdAt} class="PermalinkPost__date">
					{format_abs_date_time(post.createdAt)}
				</time>
			</div>
		</div>
	);
}

export default PermalinkPost;
