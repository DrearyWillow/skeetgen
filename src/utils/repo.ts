import { CarBlockIterator } from '@ipld/car';
import { decode as decode_cbor } from '@ipld/dag-cbor';
import { CID } from 'multiformats/cid';

import { assert } from './misc.ts';

const decoder = new TextDecoder();

export type Repo = Awaited<ReturnType<typeof open_repo>>;

export interface RepoEntry {
	collection: string;
	rkey: string;
	/** Decodes the record */
	read: () => unknown;
}

/** Reads a repository out of a CAR file */
export async function open_repo(bytes: Uint8Array) {
	const car = await CarBlockIterator.fromBytes(bytes);

	const roots = await car.getRoots();
	assert(roots.length === 1, `expected 1 root commit`);

	const blockmap: BlockMap = new Map();

	for await (const { cid, bytes } of car) {
		// await verify_cid_for_bytes(cid, bytes);
		blockmap.set(cid.toString(), bytes);
	}

	const commit = read_obj(blockmap, roots[0]) as Commit;

	return {
		rev: commit.rev,
		*entries(): Generator<RepoEntry> {
			for (const { key, cid } of walk_entries(blockmap, commit.data)) {
				const [collection, rkey] = key.split('/');

				yield { collection: collection, rkey: rkey, read: () => read_obj(blockmap, cid) };
			}
		},
	};
}

type BlockMap = Map<string, Uint8Array>;

interface Commit {
	version: 3;
	did: string;
	data: CID;
	rev: string;
	prev: CID | null;
	sig: Uint8Array;
}

interface TreeEntry {
	/** count of bytes shared with previous TreeEntry in this Node (if any) */
	p: number;
	/** remainder of key for this TreeEntry, after "prefixlen" have been removed */
	k: Uint8Array;
	/** link to a sub-tree Node at a lower level which has keys sorting after this TreeEntry's key (to the "right"), but before the next TreeEntry's key in this Node (if any) */
	v: CID;
	/** next subtree (to the right of leaf) */
	t: CID | null;
}

interface MstNode {
	/** link to sub-tree Node on a lower level and with all keys sorting before keys at this node */
	l: CID | null;
	/** ordered list of TreeEntry objects */
	e: TreeEntry[];
}

interface NodeEntry {
	key: string;
	cid: CID;
}

function* walk_entries(map: BlockMap, pointer: CID): Generator<NodeEntry> {
	const data = read_obj(map, pointer) as MstNode;
	const entries = data.e;

	let last_key = '';

	if (data.l !== null) {
		yield* walk_entries(map, data.l);
	}

	for (let i = 0, il = entries.length; i < il; i++) {
		const entry = entries[i];

		const key_str = decoder.decode(entry.k);
		const key = last_key.slice(0, entry.p) + key_str;

		last_key = key;

		yield { key: key, cid: entry.v };

		if (entry.t !== null) {
			yield* walk_entries(map, entry.t);
		}
	}
}

// async function verify_cid_for_bytes(cid: CID, bytes: Uint8Array) {
// 	const digest = await mf_sha256.digest(bytes);
// 	const expected = CID.createV1(cid.code, digest);

// 	if (!cid.equals(expected)) {
// 		throw new Error(`Invalid CID, expected ${expected} but got ${cid}`);
// 	}
// }

function read_obj(map: Map<string, Uint8Array>, cid: CID) {
	const bytes = map.get(cid.toString());
	assert(bytes != null, `cid not found`);

	const data = decode_cbor(bytes);

	return data;
}
