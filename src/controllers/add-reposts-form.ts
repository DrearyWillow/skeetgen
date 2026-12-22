import { showSaveFilePicker, type FileSystemFileHandle } from 'native-file-system-adapter';

import type { DidDocument } from '@mary/bluesky-client';
import type { At } from '@mary/bluesky-client/lexicons';

import { APPVIEW_URL } from '../utils/constants.ts';
import { target } from '../utils/controller.ts';
import { Logger } from '../utils/logger.tsx';
import { create_iterable_reader, iterate_stream } from '../utils/misc.ts';
import { open_repo } from '../utils/repo.ts';
import {
	download_reposts_media,
	fetch_reposts,
	get_outside_post,
	get_reposts_media,
	get_reposts_media_path,
	merge_reposts,
	type SavedReposts,
} from '../utils/reposts.ts';
import { untar, write_tar_entry } from '../utils/tar.ts';

const decoder = new TextDecoder();

/** Adds reposts to an existing export, for accounts that can't be exported anymore. */
class AddRepostsForm extends HTMLElement {
	private form = target<HTMLFormElement>(this, 'form');
	private logger = target<HTMLDivElement>(this, 'logger');

	handle_before_unload = (ev: BeforeUnloadEvent) => {
		ev.preventDefault();
		ev.returnValue = true;
	};

	connectedCallback() {
		const $form = this.form.get()!;

		let controller: AbortController | undefined;

		$form.addEventListener('submit', async (ev) => {
			ev.preventDefault();

			controller?.abort();
			controller = new AbortController();

			const data = new FormData($form);
			const file = data.get('archive') as File;
			const with_media = !!data.get('with_media');

			const signal = controller.signal;
			const logger = new Logger(this.logger.get()!, signal);

			let fd: FileSystemFileHandle;
			try {
				fd = await showSaveFilePicker({
					suggestedName: `${file.name.replace(/\.tar$/, '')}-reposts.tar`,

					// @ts-expect-error - not sure why the polyfill isn't typed correctly.
					id: 'bluesky-export',
					startIn: 'downloads',
					types: [
						{
							description: 'Tarball archive',
							accept: { 'application/x-tar': ['.tar'] },
						},
					],
				});
			} catch (err) {
				console.warn(err);
				logger.warn(`No file was picked to save to`);
				return;
			}

			if (signal.aborted) {
				return;
			}

			window.addEventListener('beforeunload', this.handle_before_unload);

			try {
				await this.add_reposts(signal, logger, fd, file, with_media);
			} catch (err) {
				if (signal.aborted) {
					return;
				}

				console.error(err);
				logger.error((err as Error).message);
			}

			window.removeEventListener('beforeunload', this.handle_before_unload);
		});
	}

	async add_reposts(
		signal: AbortSignal,
		logger: Logger,
		fd: FileSystemFileHandle,
		file: File,
		with_media: boolean,
	) {
		// 1. Read what's in there already
		let did_buf: Uint8Array | undefined;
		let car_buf: Uint8Array | undefined;
		let existing: SavedReposts | undefined;
		const files = new Set<string>();

		{
			using _progress = logger.progress(`Reading export`);

			for await (const entry of untar(create_iterable_reader(iterate_stream(file.stream())))) {
				signal.throwIfAborted();
				files.add(entry.name);

				if (entry.name === 'did.json' || entry.name === 'repo.car' || entry.name === 'reposts.json') {
					const buf = new Uint8Array(entry.size);
					await entry.read(buf);

					if (entry.name === 'did.json') {
						did_buf = buf;
					} else if (entry.name === 'repo.car') {
						car_buf = buf;
					} else {
						existing = JSON.parse(decoder.decode(buf)) as SavedReposts;
					}
				}
			}
		}

		if (did_buf === undefined || car_buf === undefined) {
			throw new Error(`This doesn't look like a data export`);
		}

		// 2. Get the posts
		const did = (JSON.parse(decoder.decode(did_buf)) as DidDocument).id as At.DID;
		const uris = new Set<At.Uri>();

		for (const { collection, read } of (await open_repo(car_buf)).entries()) {
			const uri = collection === 'app.bsky.feed.repost' ? get_outside_post(read(), did) : undefined;

			if (uri !== undefined) {
				uris.add(uri);
			}
		}

		if (uris.size === 0) {
			throw new Error(`There are no reposts in this export`);
		}

		logger.log(`Found ${uris.size} reposts`);

		const fetched = await fetch_reposts(APPVIEW_URL, Array.from(uris), signal, logger);
		const reposts = merge_reposts(existing, fetched);

		// 3. Write everything back out
		const writable = await fd.createWritable({ keepExistingData: false });

		try {
			await writable.write(write_tar_entry({ filename: 'did.json', data: did_buf }));
			await writable.write(write_tar_entry({ filename: 'repo.car', data: car_buf }));
			await writable.write(write_tar_entry({ filename: 'reposts.json', data: JSON.stringify(reposts) }));

			{
				using _progress = logger.progress(`Copying the rest of the export`);

				for await (const entry of untar(create_iterable_reader(iterate_stream(file.stream())))) {
					signal.throwIfAborted();

					if (entry.name === 'did.json' || entry.name === 'repo.car' || entry.name === 'reposts.json') {
						continue;
					}

					const buf = new Uint8Array(entry.size);
					await entry.read(buf);

					await writable.write(
						write_tar_entry({ filename: entry.name, data: buf, attrs: { mtime: entry.mtime } }),
					);
				}
			}

			if (with_media) {
				const refs = get_reposts_media(reposts).filter((ref) => !files.has(get_reposts_media_path(ref)));

				await download_reposts_media(refs, signal, logger, async (ref, data) => {
					await writable.write(write_tar_entry({ filename: get_reposts_media_path(ref), data: data }));
				});
			}

			logger.log(`Finishing up`);
			await writable.close();
		} catch (err) {
			logger.log(`Aborting`);
			await writable.abort();

			throw err;
		}

		logger.log(`Reposts added`);
	}
}

customElements.define('add-reposts-form', AddRepostsForm);
