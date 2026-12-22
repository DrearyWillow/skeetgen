import type { DidDocument } from '@mary/bluesky-client';

const HOST_RE = /^([a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*(?:\.[a-zA-Z]+))$/;

export async function get_did_document(did: string, signal: AbortSignal): Promise<DidDocument> {
	const [, type, ...rest] = did.split(':');
	const ident = rest.join(':');

	if (type === 'plc') {
		const response = await fetch(`https://plc.directory/${did}`, { signal: signal });

		if (response.status === 404) {
			throw new Error(`DID not registered`);
		} else if (!response.ok) {
			throw new Error(`Unable to contact PLC directory, response error ${response.status}`);
		}

		return await response.json();
	}

	if (type === 'web') {
		if (!HOST_RE.test(ident)) {
			throw new Error(`Invalid did:web identifier: ${ident}`);
		}

		let response: Response;
		try {
			response = await fetch(`https://${ident}/.well-known/did.json`, { signal: signal });
		} catch (err) {
			throw new Error(`Unable to retrieve DID document, is CORS set up properly?`);
		}

		if (response.status === 404) {
			throw new Error(`DID document not found`);
		} else if (!response.ok) {
			throw new Error(`Unable to retrieve DID document, response error ${response.status}`);
		}

		return await response.json();
	}

	throw new Error(`Unsupported DID type: ${type}`);
}
