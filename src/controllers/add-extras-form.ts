import { showSaveFilePicker, type FileSystemFileHandle } from 'native-file-system-adapter';

import type { DidDocument } from '@mary/bluesky-client';
import type { At } from '@mary/bluesky-client/lexicons';

import { target } from '../utils/controller.ts';
import {
	download_extras_media,
	fetch_extras,
	get_extras_media,
	get_extras_media_path,
	get_picked_extras,
	merge_extras,
	type ExtraType,
	type SavedExtras,
} from '../utils/extras.ts';
import { Logger } from '../utils/logger.tsx';
import { create_iterable_reader, iterate_stream } from '../utils/misc.ts';
import { open_repo } from '../utils/repo.ts';
import { untar, write_tar_entry } from '../utils/tar.ts';

const decoder = new TextDecoder();

/** Adds posts from other people to an existing export, for accounts that can't be exported anymore. */
class AddExtrasForm extends HTMLElement {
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
			const extra_types = get_picked_extras(data);
			const with_extra_media = !!data.get('with_extra_media');

			const signal = controller.signal;
			const logger = new Logger(this.logger.get()!, signal);

			if (extra_types.length === 0) {
				logger.warn(`Pick something to add first`);
				return;
			}

			let fd: FileSystemFileHandle;
			try {
				fd = await showSaveFilePicker({
					suggestedName: `${file.name.replace(/\.tar$/, '')}-extras.tar`,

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
				await this.add_extras(signal, logger, fd, file, extra_types, with_extra_media);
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

	async add_extras(
		signal: AbortSignal,
		logger: Logger,
		fd: FileSystemFileHandle,
		file: File,
		extra_types: ExtraType[],
		with_extra_media: boolean,
	) {
		// 1. Read what's in there already
		let did_buf: Uint8Array | undefined;
		let car_buf: Uint8Array | undefined;
		let existing: SavedExtras | undefined;
		const files = new Set<string>();

		{
			using _progress = logger.progress(`Reading export`);

			for await (const entry of untar(create_iterable_reader(iterate_stream(file.stream())))) {
				signal.throwIfAborted();
				files.add(entry.name);

				if (entry.name === 'did.json' || entry.name === 'repo.car' || entry.name === 'extras.json') {
					const buf = new Uint8Array(entry.size);
					await entry.read(buf);

					if (entry.name === 'did.json') {
						did_buf = buf;
					} else if (entry.name === 'repo.car') {
						car_buf = buf;
					} else {
						existing = JSON.parse(decoder.decode(buf)) as SavedExtras;
					}
				}
			}
		}

		if (did_buf === undefined || car_buf === undefined) {
			throw new Error(`This doesn't look like a data export`);
		}

		// 2. Get the posts
		const did = (JSON.parse(decoder.decode(did_buf)) as DidDocument).id as At.DID;
		const fetched = await fetch_extras(did, await open_repo(car_buf), extra_types, signal, logger);
		const extras = merge_extras(existing, fetched);

		// 3. Write everything back out
		const writable = await fd.createWritable({ keepExistingData: false });

		try {
			await writable.write(write_tar_entry({ filename: 'did.json', data: did_buf }));
			await writable.write(write_tar_entry({ filename: 'repo.car', data: car_buf }));
			await writable.write(write_tar_entry({ filename: 'extras.json', data: JSON.stringify(extras) }));

			{
				using _progress = logger.progress(`Copying the rest of the export`);

				for await (const entry of untar(create_iterable_reader(iterate_stream(file.stream())))) {
					signal.throwIfAborted();

					if (entry.name === 'did.json' || entry.name === 'repo.car' || entry.name === 'extras.json') {
						continue;
					}

					const buf = new Uint8Array(entry.size);
					await entry.read(buf);

					await writable.write(
						write_tar_entry({ filename: entry.name, data: buf, attrs: { mtime: entry.mtime } }),
					);
				}
			}

			const refs = get_extras_media(extras, with_extra_media).filter(
				(ref) => !files.has(get_extras_media_path(ref)),
			);

			await download_extras_media(refs, signal, logger, async (ref, data) => {
				await writable.write(write_tar_entry({ filename: get_extras_media_path(ref), data: data }));
			});

			logger.log(`Finishing up`);
			await writable.close();
		} catch (err) {
			logger.log(`Aborting`);
			await writable.abort();

			throw err;
		}

		logger.log(`Posts added`);
	}
}

customElements.define('add-extras-form', AddExtrasForm);
