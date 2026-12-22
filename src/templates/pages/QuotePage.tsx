import { get_page_context } from '../context.ts';
import type { At } from '@mary/bluesky-client/lexicons';
import { repeat } from '@intrnl/jsx-to-string';

import Page from '../components/Page';
import Pagination from '../components/Pagination.tsx';
import { get_post_url, get_repo_id, uri_to_postref } from '../utils/url';
import FeedPost from '../components/FeedPost';
import { format_long } from '../intl/number';

export interface QuotePageProps {
	uri: At.Uri;
	items: At.Uri[];
	total_quotes: number;
	current_page: number;
	total_pages: number;
}

export function QuotePage({ uri, items, total_quotes, current_page, total_pages }: QuotePageProps) {
	const { archives, posts } = get_page_context();
	const archive = archives.get(get_repo_id(uri));

	const pathdir = `/quotes/${uri_to_postref(uri)}`;

	return (
		<Page title={`Quotes of @${archive?.profile.handle}`}>
			<div class="QuotePage__quoteHeader">
				<div class="QuotePage__quoteTitleRow">
					{posts.has(uri) ? (
						<a href={get_post_url(uri)} aria-label="Back">
							<svg class="QuotePage__backIcon" viewBox="0 0 24 24">
								<path fill="currentColor" d="M10 6L8.59 7.41L13.17 12l-4.58 4.59L10 18l6-6z" />
							</svg>
						</a>
					) : null}
					<div class="QuotePage__headerText">
						<p class="QuotePage__quoteTitle">Quotes</p>
						<p class="QuotePage__quoteCount">
							{format_long(total_quotes)} {total_quotes === 1 ? 'quote' : 'quotes'}
						</p>
					</div>
				</div>
				<hr />
			</div>

			<div class="QuotePage__feed">
				{repeat(items, (quote_uri, idx) => {
					return (
						<>
							{idx !== 0 ? <hr class="QuotePage__feedSeparator" /> : null}
							<FeedPost
								uri={quote_uri}
								post={posts.get(quote_uri)!}
								always_show_replies={false}
								has_prev={false}
								has_next={false}
							/>
						</>
					);
				})}
			</div>

			{total_pages > 1 ? (
				<Pagination dir={pathdir} current_page={current_page} total_pages={total_pages} />
			) : null}

			<hr />
		</Page>
	);
}
