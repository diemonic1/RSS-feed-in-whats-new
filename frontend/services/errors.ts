import { Log } from './backend';

// Error reporting. While everything works the plugin writes nothing; a problem
// is written once as a plain log line starting with "ERROR:" and is not
// repeated until it has been resolved and comes back.

const reported = new Map<string, string>();
const pendingSince = new Map<string, number>();

/** Logs the problem unless the same text was already logged under this key. */
export function ReportError(key: string, text: string): void {
	if (reported.get(key) === text) return;

	reported.set(key, text);
	Log(`ERROR: ${text}`);
}

/** The problem is gone: the next occurrence is logged again. */
export function ClearError(key: string): void {
	reported.delete(key);
	pendingSince.delete(key);
}

/**
 * For states that are normal for a moment (Steam is still rendering, feeds are
 * still loading) and only mean a failure when they last longer than `delayMs`.
 * Call it on every check with the current state.
 */
export function ReportIfPersists(key: string, failing: boolean, delayMs: number, message: () => string): void {
	if (!failing) {
		ClearError(key);
		return;
	}

	const now = Date.now();
	const since = pendingSince.get(key);

	if (since == null) {
		pendingSince.set(key, now);
	} else if (now - since >= delayMs && !reported.has(key)) {
		ReportError(key, message());
	}
}
