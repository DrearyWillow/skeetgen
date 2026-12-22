import { repeat } from '@intrnl/jsx-to-string';

import { get_relative_url } from '../utils/url.ts';

import { TIMELINE_LABELS, type TimelineSlice, type TimelineType } from '../utils/timeline.ts';

import FeedPost from '../components/FeedPost.tsx';
import Page from '../components/Page.tsx';
import Pagination from '../components/Pagination.tsx';

export interface TimelinePageProps {
	type: TimelineType;
	current_page: number;
	total_pages: number;
	items: TimelineSlice[];
}

export function TimelinePage({ type, current_page, total_pages, items }: TimelinePageProps) {
	const label = TIMELINE_LABELS[type];

	return (
		<Page title={`Timeline - ${label} (page ${current_page})`}>
			<div class="Filters">
				<FilterButton type="posts" active={type === 'posts'} />
				<FilterButton type="with_replies" active={type === 'with_replies'} />
				<FilterButton type="media" active={type === 'media'} />
				<FilterButton type="videos" active={type === 'videos'} />
			</div>

			<hr />

			{total_pages > 1 ? (
				<Pagination
					dir={`/timeline/${type}`}
					current_page={current_page}
					total_pages={total_pages}
					compact={true}
				/>
			) : null}

			<div class="TimelinePage__feed">
				{repeat(items, (slice, idx) => {
					return (
						<>
							{idx !== 0 ? <hr class="TimelinePage__feedSeparator" /> : null}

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

			<Pagination dir={`/timeline/${type}`} current_page={current_page} total_pages={total_pages} />
		</Page>
	);
}

interface FilterButtonProps {
	type: TimelineType;
	active: boolean;
}

function FilterButton({ active, type }: FilterButtonProps) {
	return (
		<a
			href={get_relative_url(`/timeline/${type}/1.html`)}
			class={'Interactive Interactive--primary Filter' + (active ? ' Filter--active' : '')}
		>
			{TIMELINE_LABELS[type]}
		</a>
	);
}
