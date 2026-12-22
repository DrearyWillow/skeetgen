import { get_page_context, get_post_archive, is_outsider } from '../context.ts';
import type { At } from '@mary/bluesky-client/lexicons';
import { get_collection_ns, get_record_key, get_repo_id } from '../utils/url.ts';

import type {
	EmbeddedImage,
	EmbeddedLink,
	EmbeddedRecord,
	EmbeddedVideo,
	ExtendedEmbed,
} from '../utils/embed.ts';

import EmbedFeed from './embeds/EmbedFeed.tsx';
import EmbedImage from './embeds/EmbedImage.tsx';
import EmbedLink from './embeds/EmbedLink.tsx';
import EmbedList from './embeds/EmbedList.tsx';
import EmbedNotFound from './embeds/EmbedNotFound.tsx';
import EmbedPost from './embeds/EmbedPost.tsx';
// import EmbedAltText from './embeds/EmbedAltText.tsx'
import type { ContextData } from '../context.ts';
import EmbedVideo from './embeds/EmbedVideo.tsx';

export interface EmbedProps {
	// embed: NonNullable<AppBskyFeedPost.Record['embed']>;
	embed: ExtendedEmbed;
	large: boolean;
	archive: ContextData;
}

function Embed({ embed, large, archive }: EmbedProps) {
	let images: EmbeddedImage[] | undefined;
	let link: EmbeddedLink | undefined;
	let record: EmbeddedRecord | undefined;
	let video: EmbeddedVideo | undefined;

	{
		const $type = embed.$type;

		if ($type == 'app.bsky.embed.external') {
			link = embed.external;
		} else if ($type === 'app.bsky.embed.images') {
			images = embed.images;
		} else if ($type === 'app.bsky.embed.video') {
			video = embed;
		} else if ($type === 'app.bsky.embed.record') {
			record = embed.record;
		} else if ($type === 'app.bsky.embed.recordWithMedia') {
			const rec = embed.record.record;

			const media = embed.media;
			const mediatype = media.$type;

			record = rec;

			if (mediatype === 'app.bsky.embed.external') {
				link = media.external;
			} else if (mediatype === 'app.bsky.embed.images') {
				images = media.images;
			} else if (mediatype === 'app.bsky.embed.video') {
				video = media;
			}
		}
	}

	return (
		<div class="Embed">
			{link ? <EmbedLink link={link} archive={archive} /> : null}
			{images ? (
				<EmbedImage images={images} is_bordered={true} allow_standalone_ratio={true} archive={archive} />
			) : null}
			{video ? <EmbedVideo video={video} is_bordered={true} archive={archive} /> : null}
			{/* TODO: alt text link chips */}
			{/* {(images || video) && large ? <EmbedAltText video={video} images={images}  /> : null} */}
			{record ? render_record(record, large, archive) : null}
		</div>
	);
}

export default Embed;

function render_record(record: EmbeddedRecord, large: boolean, embedder: ContextData) {
	const ctx = get_page_context();
	const uri = record.uri;

	const ns = get_collection_ns(uri);
	const did = get_repo_id(uri) as At.DID;
	const rkey = get_record_key(uri);

	// Look up DID to see if this repo is archived
	const archive = ctx.archives.get(did);

	if (ns === 'app.bsky.feed.post') {
		const post_archive = get_post_archive(uri);

		if (post_archive !== undefined) {
			const quote = (
				<EmbedPost
					uri={uri}
					record={post_archive.records.posts.get(rkey)!}
					large={large}
					archive={post_archive}
				/>
			);

			if (is_outsider(post_archive) && !is_outsider(embedder)) {
				return (
					<>
						<div class="Outside">{quote}</div>
						<div class="OutsideHidden">
							<EmbedNotFound uri={uri} />
						</div>
					</>
				);
			}

			return quote;
		}

		return <EmbedNotFound uri={uri} />;
	}

	if (ns === 'app.bsky.feed.generator') {
		if (archive) {
			const feed = archive.records.feeds.get(rkey);

			if (feed !== undefined) {
				return <EmbedFeed record={feed} archive={archive} />;
			}
		}

		return <EmbedNotFound uri={uri} />;
	}

	if (ns === 'app.bsky.graph.list') {
		if (archive) {
			const list = archive.records.lists.get(rkey);

			if (list !== undefined) {
				return <EmbedList record={list} archive={archive} />;
			}
		}

		return <EmbedNotFound uri={uri} />;
	}

	return null;
}
