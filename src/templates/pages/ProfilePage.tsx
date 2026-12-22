import { repeat } from '@intrnl/jsx-to-string';

import { get_blob_url, get_relative_url, sanitize_did } from '../utils/url.ts';

import { TIMELINE_LABELS, type TimelineSlice, type TimelineType } from '../utils/timeline.ts';

import FeedPost from '../components/FeedPost.tsx';
import Page from '../components/Page.tsx';
import Pagination from '../components/Pagination.tsx';
import { get_blob_str, type ContextData } from '../context.ts';
import { format_long } from '../intl/number.ts';

export interface ProfilePageProps {
	type: TimelineType;
	current_page: number;
	total_pages: number;
	items: TimelineSlice[];
	profile_archive: ContextData;
	post_counts: Record<TimelineType, number>;
}

export function ProfilePage({
	type,
	current_page,
	total_pages,
	items,
	profile_archive,
	post_counts,
}: ProfilePageProps) {
	const label = TIMELINE_LABELS[type];

	const prefix = `profile/${sanitize_did(profile_archive.profile.did)}`;
	const profile = profile_archive.records.profile;
	const banner = profile?.banner ? get_blob_str(profile.banner) : undefined;
	const pfp = profile?.avatar ? get_blob_str(profile.avatar) : undefined;

	return (
		<Page title={`@${profile_archive.profile.handle} - ${label} (page ${current_page})`}>
			<div class="ProfilePage__profileHeader">
				<div class={'ProfilePage__bannerContainer'}>
					{banner ? (
						<img loading="lazy" src={get_blob_url(banner, profile_archive)} class="ProfilePage__banner" />
					) : null}
					<div class={'ProfilePage__pfpContainer'}>
						{pfp ? (
							<img loading="lazy" src={get_blob_url(pfp, profile_archive)} class="ProfilePage__pfp" />
						) : null}
					</div>
				</div>
				<div class={'ProfilePage__nameContainer'}>
					<p class={'ProfilePage__displayName'}>{profile_archive.profile.displayName}</p>
					<p class={'ProfilePage__handle'}>{profile_archive.profile.handle}</p>
					<p class={'ProfilePage__did'}>{profile_archive.profile.did}</p>
					<p class={'ProfilePage__description'}>{profile?.description}</p>
				</div>
			</div>

			<form action={get_relative_url('/search.html')} class="ProfilePage__search">
				<input type="hidden" name="from" value={profile_archive.profile.did} />
				<input
					type="search"
					name="q"
					placeholder="Search this account's posts"
					aria-label="Search this account's posts"
					class="SearchPage__input"
				/>
			</form>

			<div class="Filters">
				<FilterButton type="posts" active={type === 'posts'} count={post_counts.posts} prefix={prefix} />
				<FilterButton
					type="with_replies"
					active={type === 'with_replies'}
					count={post_counts.with_replies}
					prefix={prefix}
				/>
				<FilterButton type="media" active={type === 'media'} count={post_counts.media} prefix={prefix} />
				<FilterButton type="videos" active={type === 'videos'} count={post_counts.videos} prefix={prefix} />
			</div>

			<hr />

			{total_pages > 1 ? (
				<Pagination
					dir={`/${prefix}/${type}`}
					current_page={current_page}
					total_pages={total_pages}
					compact={true}
				/>
			) : null}

			<div class="ProfilePage__feed">
				{repeat(items, (slice, idx) => {
					return (
						<>
							{idx !== 0 ? <hr class="ProfilePage__feedSeparator" /> : null}

							{repeat(slice.items, (item, idx, arr) => {
								return (
									<FeedPost
										uri={item.uri}
										post={item.post}
										has_prev={idx !== 0}
										has_next={idx !== arr.length - 1}
										always_show_replies={true}
									/>
								);
							})}
						</>
					);
				})}
			</div>

			<Pagination dir={`/${prefix}/${type}`} current_page={current_page} total_pages={total_pages} />
		</Page>
	);
}

interface FilterButtonProps {
	type: TimelineType;
	active: boolean;
	prefix: string;
	count: number;
}

function FilterButton({ active, type, prefix, count }: FilterButtonProps) {
	return (
		<a
			href={get_relative_url(`/${prefix}/${type}/1.html`)}
			class={'Interactive Interactive--primary Filter' + (active ? ' Filter--active' : '')}
		>
			{`${TIMELINE_LABELS[type]} (${format_long(count || 0)})`}
		</a>
	);
}
