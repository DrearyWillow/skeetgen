import { ResponseType, XRPCError } from '@mary/bluesky-client/xrpc';

import type { Logger } from './logger.tsx';
import { sleep } from './misc.ts';

/** Runs a request, waiting out ratelimits and retrying twice before giving up. */
export async function with_retries<T>(
	signal: AbortSignal,
	logger: Logger,
	request: () => Promise<T>,
): Promise<T> {
	let fails = 0;

	while (true) {
		try {
			return await request();
		} catch (err) {
			signal.throwIfAborted();

			if (err instanceof XRPCError) {
				// we got ratelimited, let's cool down
				if (err.status === ResponseType.RateLimitExceeded) {
					const rl_reset = err.headers?.['ratelimit-reset'];

					if (rl_reset !== undefined) {
						logger.warn(`Ratelimit exceeded, waiting`);

						// `ratelimit-reset` is in unix
						const reset_date = +rl_reset * 1_000;
						const now = Date.now();

						// add one second just to be sure
						const delta = reset_date - now + 1_000;

						await sleep(delta);
						continue;
					}
				} else if (err.status === ResponseType.InvalidRequest) {
					// Asking again won't change the answer
					throw err;
				}
			}

			// Retry 2 times before failing entirely.
			if (++fails < 3) {
				await sleep(fails * 1_000);
				continue;
			}

			throw err;
		}
	}
}
