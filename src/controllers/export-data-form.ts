import { showSaveFilePicker, type FileSystemFileHandle } from 'native-file-system-adapter';
import map_promises from 'p-map';

import { BskyXRPC, getPdsEndpoint, type DidDocument } from '@mary/bluesky-client';
import { ResponseType, XRPCError, type XRPCResponse } from '@mary/bluesky-client/xrpc';

import { Logger } from '../utils/logger.tsx';

import { APPVIEW_URL } from '../utils/constants.ts';
import { target } from '../utils/controller.ts';
import { get_did_document } from '../utils/did.ts';
import {
	download_extras_media,
	fetch_extras,
	get_extras_media,
	get_extras_media_path,
	get_picked_extras,
	type ExtraType,
	type SavedExtras,
} from '../utils/extras.ts';
import { format_bytes } from '../utils/format-bytes.ts';
import { any_signal, iterate_stream } from '../utils/misc.ts';
import { open_repo } from '../utils/repo.ts';
import { with_retries } from '../utils/retry.ts';
import { write_tar_entry } from '../utils/tar.ts';

type DID = `did:${string}`;

const is_did = (str: string): str is DID => {
	return str.startsWith('did:');
};

const supports_fsa = 'showDirectoryPicker' in globalThis;

class ExportDataForm extends HTMLElement {
	private form = target<HTMLFormElement>(this, 'form');
	private logger = target<HTMLDivElement>(this, 'logger');

	private fsa_warning = target<HTMLDivElement>(this, 'fsa_warning');

	private object_url: string | undefined;

	handle_before_unload = (ev: BeforeUnloadEvent) => {
		ev.preventDefault();
		ev.returnValue = true;
	};

	connectedCallback() {
		if (!supports_fsa) {
			const $fsa_warning = this.fsa_warning.get()!;
			$fsa_warning.style.display = '';
		}

		{
			const $form = this.form.get()!;

			let controller: AbortController | undefined;

			$form.addEventListener('submit', (ev) => {
				ev.preventDefault();

				controller?.abort();
				controller = new AbortController();

				const data = new FormData($form);
				const identifier = (data.get('identifier') as string).replace(/^@/, '');
				const with_media = !!data.get('with_media');
				const extra_types = get_picked_extras(data);
				const with_extra_media = !!data.get('with_extra_media');

				const signal = controller.signal;

				if (this.object_url) {
					URL.revokeObjectURL(this.object_url);
					this.object_url = undefined;
				}

				const date = new Date().toISOString();

				const logger = new Logger(this.logger.get()!, signal);

				const promise = showSaveFilePicker({
					suggestedName: `${date}-${identifier}.tar`,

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

				promise.then(
					(fd) => {
						if (signal.aborted) {
							return;
						}

						window.addEventListener('beforeunload', this.handle_before_unload);

						this.download_archive(
							signal,
							logger,
							fd,
							identifier,
							with_media,
							extra_types,
							with_extra_media,
						).then(
							() => {
								window.removeEventListener('beforeunload', this.handle_before_unload);
							},
							(err) => {
								if (signal.aborted) {
									return;
								}

								window.removeEventListener('beforeunload', this.handle_before_unload);

								console.error(err);
								logger.error(err.message);
							},
						);
					},
					(err) => {
						console.warn(err);

						if (err instanceof DOMException && err.name === 'AbortError') {
							logger.warn(`Opened the file picker, but it was aborted`);
						} else {
							logger.warn(`Something went wrong when opening the file picker`);
						}
					},
				);
			});
		}
	}

	async download_archive(
		signal: AbortSignal,
		logger: Logger,
		fd: FileSystemFileHandle,
		identifier: string,
		with_media: boolean,
		extra_types: ExtraType[],
		with_extra_media: boolean,
	) {
		logger.log(`Data export started`);

		// 1. Resolve DID if it's not one
		let did: DID;
		{
			if (is_did(identifier)) {
				did = identifier;
			} else {
				using _progress = logger.progress(`Resolving ${identifier}`);

				const rpc = new BskyXRPC({ service: APPVIEW_URL });

				const response = await rpc.get('com.atproto.identity.resolveHandle', {
					signal: signal,
					params: {
						handle: identifier,
					},
				});

				did = response.data.did;
				logger.log(`Resolved @${identifier} to ${did}`);
			}
		}

		// 2. Retrieve the DID document
		let doc: DidDocument;
		{
			using _progress = logger.progress(
				did.startsWith('did:web:') ? `Contacting ${did.slice(8)}` : `Contacting PLC directory`,
			);

			doc = await get_did_document(did, signal);
		}

		const pds = getPdsEndpoint(doc);

		if (!pds) {
			throw new Error(`This user is not registered to any Bluesky PDS.`);
		}

		logger.log(`User is located on ${new URL(pds).hostname}`);

		// 3. Download and write the files...
		const writable = await fd.createWritable({ keepExistingData: false });

		try {
			// DID document
			{
				const entry = write_tar_entry({
					filename: 'did.json',
					data: JSON.stringify(doc),
				});

				logger.log(`Writing DID document to archive`);
				await writable.write(entry);
			}

			// Data repository
			let repo: Uint8Array;
			{
				using progress = logger.progress(`Downloading repository`);

				const response = await fetch(`${pds}/xrpc/com.atproto.sync.getRepo?did=${did}`, { signal: signal });
				const body = response.body;

				if (!response.ok || !body) {
					throw new Error(`Failed to retrieve the export`);
				}

				const chunks: Uint8Array[] = [];

				let size = 0;

				for await (const chunk of iterate_stream(body)) {
					size += chunk.length;
					chunks.push(chunk);

					if (!progress.ratelimited) {
						progress.update(`Downloading repository (${format_bytes(size)})`);
					}
				}

				repo = new Uint8Array(size);
				let offset = 0;

				for (let i = 0, il = chunks.length; i < il; i++) {
					const chunk = chunks[i];

					repo.set(chunk, offset);
					offset += chunk.length;
				}

				const entry = write_tar_entry({
					filename: 'repo.car',
					data: repo,
				});

				logger.log(`Writing repository to archive (${format_bytes(size)})`);
				await writable.write(entry);

				signal.throwIfAborted();
			}

			// Posts from other people, these need to be written before any media so that the
			// generator doesn't have to read through all of it to know if they're there.
			let extras: SavedExtras | undefined;
			if (extra_types.length > 0) {
				try {
					extras = await fetch_extras(did, await open_repo(repo), extra_types, signal, logger);
				} catch (err) {
					signal.throwIfAborted();

					console.error(err);
					logger.warn(`Failed to retrieve posts from other people, continuing without them`);
				}

				if (extras !== undefined) {
					await writable.write(write_tar_entry({ filename: 'extras.json', data: JSON.stringify(extras) }));
				}
			}

			// Blobs
			if (with_media) {
				const rpc = new BskyXRPC({ service: pds });

				let done = 0;
				let cids: string[] = [];
				let cursor: string | undefined;

				{
					using progress = logger.progress(`Retrieving list of blobs`, null);
					do {
						const response = await rpc.get('com.atproto.sync.listBlobs', {
							signal: any_signal(signal, AbortSignal.timeout(90_000)),
							params: {
								did: did,
								cursor: cursor,
								limit: 1000,
							},
						});

						const data = response.data;

						cids = cids.concat(data.cids);
						cursor = data.cursor;

						progress.update(`Retrieving list of blobs (${cids.length} found)`);
					} while (cursor != null);
				}

				const total = cids.length;

				logger.log(`Found ${total} blobs to download`);

				{
					using progress = logger.progress(`Downloading blobs`);

					await map_promises(
						cids,
						async (cid) => {
							let response: XRPCResponse<unknown>;

							try {
								response = await with_retries(signal, logger, () =>
									rpc.get('com.atproto.sync.getBlob', {
										signal: signal,
										params: {
											did: did,
											cid: cid,
										},
									}),
								);
							} catch (err) {
								if (signal.aborted) {
									return;
								}

								if (
									err instanceof XRPCError &&
									err.status === ResponseType.InvalidRequest &&
									err.message === 'Blob not found'
								) {
									logger.warn(`Tried to download nonexistent blob\n${cid}`);
									return;
								}

								throw err;
							}

							const segment = get_cid_segment(cid);

							const entry = write_tar_entry({
								filename: `blobs/${segment}`,
								data: response.data as Uint8Array,
							});

							await writable.write(entry);

							progress.update(`Downloading blobs (${++done} of ${total})`);
						},
						{ concurrency: 2, signal: signal },
					);
				}
			}

			// Media from other people
			if (extras !== undefined) {
				const refs = get_extras_media(extras, with_extra_media);

				await download_extras_media(refs, signal, logger, async (ref, data) => {
					await writable.write(write_tar_entry({ filename: get_extras_media_path(ref), data: data }));
				});
			}

			logger.log(`Finishing up`);
			await writable.close();
		} catch (err) {
			logger.log(`Aborting`);
			await writable.abort();

			throw err;
		}

		logger.log(`Data export finished`);
	}
}

customElements.define('export-data-form', ExportDataForm);

function get_cid_segment(cid: string) {
	// Use the first 8 characters as the bucket
	// Bluesky CIDs always starts with bafkrei (7 chars)
	const split = 8;

	return `${cid.slice(0, split)}/${cid.slice(split)}`;
	// return [cid.slice(0, split), cid.slice(8)] as const;
}
