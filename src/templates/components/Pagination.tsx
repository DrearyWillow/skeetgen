import { repeat } from '@intrnl/jsx-to-string';

import { create_pagination } from '../utils/pagination.ts';
import { get_asset_url, get_relative_url } from '../utils/url.ts';

export interface PaginationProps {
	/** Directory containing the numbered pages */
	dir: string;
	current_page: number;
	total_pages: number;
	/** Leave out the page number form, for when there's another one on the page */
	compact?: boolean;
}

function Pagination({ dir, current_page, total_pages, compact }: PaginationProps) {
	const items = create_pagination(current_page, total_pages);
	const has_gaps = items.includes('dots_start') || items.includes('dots_end');

	return (
		<>
			<div class="Pagination">
				{repeat(items, (val) => {
					if (typeof val === 'number') {
						return (
							<a
								aria-label={`Go to page ${val}`}
								href={get_relative_url(`${dir}/${val}.html`)}
								class={
									'Interactive Pagination__page Interactive--primary' +
									(val === current_page ? ' Pagination__page--active' : '')
								}
							>
								{val}
							</a>
						);
					}

					if (val === 'prev') {
						return render_arrow('prev', current_page > 1 ? `${dir}/${current_page - 1}.html` : undefined);
					}

					if (val === 'next') {
						return render_arrow(
							'next',
							current_page < total_pages ? `${dir}/${current_page + 1}.html` : undefined,
						);
					}

					if (val === 'dots_start' || val === 'dots_end') {
						return (
							<span aria-hidden="true" class="Pagination__page Pagination__page--disabled">
								…
							</span>
						);
					}

					return null;
				})}
			</div>

			{has_gaps && !compact ? (
				<>
					<form class="Pagination__jump" hidden>
						<label>
							Go to page{' '}
							<input
								type="number"
								name="page"
								min="1"
								max={total_pages}
								step="1"
								required
								class="Pagination__jumpInput"
							/>
						</label>{' '}
						<button class="Interactive Interactive--primary Pagination__page">Go</button>
					</form>

					<script src={get_asset_url('page-input.js')}></script>
				</>
			) : null}
		</>
	);
}

export default Pagination;

function render_arrow(direction: 'prev' | 'next', url: string | undefined) {
	return (
		<a
			title={url ? `Go to ${direction === 'prev' ? 'previous' : 'next'} page` : undefined}
			href={url ? get_relative_url(url) : undefined}
			class={'Pagination__page' + (url ? ' Interactive Interactive--primary' : ' Pagination__page--disabled')}
		>
			<svg class={`Pagination__pageIcon Pagination__pageIcon--${direction}`} viewBox="0 0 24 24">
				<path fill="currentColor" d="M10 6L8.59 7.41L13.17 12l-4.58 4.59L10 18l6-6z" />
			</svg>
		</a>
	);
}
