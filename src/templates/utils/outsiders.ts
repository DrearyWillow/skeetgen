import type { At } from '@mary/bluesky-client/lexicons';

import type { ContextData, ContextMap } from '../context.ts';

import { get_timestamp, type TimelineSlice } from './timeline.ts';
import { get_record_key, get_repo_id, sanitize_did } from './url.ts';

/** Collects everyone else whose posts were saved in the exports */
export function create_outsiders(archives: ContextMap): ContextMap {
	const outsiders: ContextMap = new Map();

	// Go from oldest to newest, so that names and avatars are the most recent ones.
	const saves = Array.from(archives.values(), (archive) => archive.saved_extras)
		.flat()
		.sort((a, b) => (a.saved_at < b.saved_at ? -1 : 1));

	for (const { authors, posts } of saves) {
		for (const uri in posts) {
			const did = get_repo_id(uri);
			const author = authors[did];

			// We might be archiving them ourselves
			if (author === undefined || archives.get(did)?.records.posts.has(get_record_key(uri))) {
				continue;
			}

			let outsider = outsiders.get(did);

			if (outsider === undefined) {
				outsider = {
					blob_dir: `/blobs/${sanitize_did(did)}`,
					records: {
						feeds: new Map(),
						lists: new Map(),
						posts: new Map(),
						reposts: new Map(),
						threadgates: new Map(),
					},
					profile: { did: did, handle: author.handle },
					archives: [],
					saved_extras: [],
					rev: '',
				};

				outsiders.set(did, outsider);
			}

			outsider.records.posts.set(get_record_key(uri), posts[uri]);

			outsider.profile.handle = author.handle;
			outsider.profile.displayName = author.displayName;
			outsider.profile.avatar = author.avatar;
		}
	}

	return outsiders;
}

/** Lists the reposts that we still have the post for, most recently reposted first */
export function create_repost_slices(
	reposters: Iterable<ContextData>,
	archives: ContextMap,
	outsiders: ContextMap,
): TimelineSlice[] {
	const reposts: { ts: number; slice: TimelineSlice }[] = [];

	for (const reposter of reposters) {
		// Left out of the export, so only the ones of other archived accounts would show up.
		if (!reposter.saved_extras.some(({ types }) => types.includes('reposts'))) {
			continue;
		}

		const seen = new Set<At.Uri>();

		for (const repost of reposter.records.reposts.values()) {
			const uri = repost.subject?.uri;

			if (!uri || seen.has(uri)) {
				continue;
			}

			const did = get_repo_id(uri);
			const rkey = get_record_key(uri);
			const post = archives.get(did)?.records.posts.get(rkey) ?? outsiders.get(did)?.records.posts.get(rkey);

			if (post !== undefined) {
				seen.add(uri);
				reposts.push({
					ts: get_timestamp(repost),
					slice: {
						items: [
							{
								uri: uri,
								post: post,
								reposted: { by: reposter.profile.handle, at: repost.createdAt },
							},
						],
					},
				});
			}
		}
	}

	return reposts.sort((a, b) => b.ts - a.ts).map(({ slice }) => slice);
}
