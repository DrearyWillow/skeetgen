import type { JSXNode } from '@intrnl/jsx-to-string';

import { get_page_context } from '../context.ts';
import { get_asset_url, get_relative_url } from '../utils/url.ts';

export interface PageProps {
	title?: string;
	children?: JSXNode;
	head?: JSXNode;
}

function Page({ title, children, head }: PageProps) {
	const has_thread_posts = Array.from(get_page_context().archives.values()).some((archive) =>
		archive.saved_extras.some(({ types }) => types.includes('context') || types.includes('replies')),
	);

	return (
		<html>
			<head>
				<meta charset="utf-8" />
				<meta name="viewport" content="width=device-width" />
				<title>{title}</title>
				<link rel="stylesheet" href={get_asset_url('style.css')} />
				{head}
				{has_thread_posts ? <script src={get_asset_url('outside-toggle.js')}></script> : null}
			</head>
			<body>
				<div class="Root">
					{alt_text_overlay()}
					<div class="Page">
						<div class="PageHeader">
							<a href={get_relative_url('/index.html')} class="Link">
								Home
							</a>
							<a href={get_relative_url('/timeline/posts/1.html')} class="Link">
								Timeline
							</a>
							<a href={get_relative_url('/search.html')} class="Link">
								Search
							</a>
							{has_thread_posts ? (
								<label id="outside-toggle" class="PageHeader__toggle" hidden>
									<input type="checkbox" /> Other people's posts
								</label>
							) : null}
						</div>
						{children}
					</div>
				</div>
			</body>
			<script src={get_asset_url('alt-text-overlay.js')} defer></script>
		</html>
	);
}

export default Page;

function alt_text_overlay() {
	return (
		<div id="alt-text-overlay" class="AltTextOverlay AltTextOverlay--hidden">
			<div class="AltTextOverlay__contentContainer">
				<h2 class="AltTextOverlay__header">Alt Text</h2>
				<p id="alt-text-content" class="AltTextOverlay__content"></p>
				<button class="AltTextOverlay__button" onclick="hideAltText()">
					Close
				</button>
			</div>
		</div>
	);
}
