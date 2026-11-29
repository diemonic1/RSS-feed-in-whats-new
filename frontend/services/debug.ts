import { Log } from './backend';

/**
 * Diagnostic logging switch. When true, the plugin writes very detailed logs
 * (through the Lua backend, see print_log) about everything it injects and
 * why. Set to false to silence them - the logging code stays in place and
 * costs nothing while disabled, because messages are built lazily.
 */
export const DEBUG_LOGS = false;

type LazyMessage = string | (() => string);

let sequence = 0;
const lastMessages = new Map<string, { message: string; repeats: number }>();

function Resolve(message: LazyMessage): string {
	try {
		return typeof message === 'function' ? message() : message;
	} catch (error) {
		return `<failed to build log message: ${error}>`;
	}
}

function Timestamp(): string {
	const now = new Date();
	return `${now.toLocaleTimeString('en-GB')}.${now.getMilliseconds().toString().padStart(3, '0')}`;
}

/** Writes one debug line: sequence number, time, area and message. */
export function Debug(area: string, message: LazyMessage): void {
	if (!DEBUG_LOGS) return;

	Log(`[debug #${++sequence} ${Timestamp()}] [${area}] ${Resolve(message)}`);
}

/**
 * Logs only when the message differs from the previous one with the same key,
 * so state snapshots taken every second don't flood the log. The number of
 * suppressed identical messages is reported with the next change.
 */
export function DebugOnChange(area: string, key: string, message: LazyMessage): void {
	if (!DEBUG_LOGS) return;

	const text = Resolve(message);
	const last = lastMessages.get(key);

	if (last && last.message === text) {
		last.repeats++;
		return;
	}

	const suffix = last && last.repeats > 0 ? ` (previous state held for ${last.repeats} more checks)` : '';
	lastMessages.set(key, { message: text, repeats: 0 });
	Debug(area, text + suffix);
}

function Round(value: number): number {
	return Math.round(value);
}

/** Short one-element description: tag#id.classes [plugin marker] {layout state}. */
export function DescribeElement(el: Element | null | undefined): string {
	if (!el) return '<null>';

	const id = el.id ? `#${el.id}` : '';
	const classes = Array.from(el.classList)
		.slice(0, 4)
		.map((cls) => `.${cls}`)
		.join('');
	const role = el.getAttribute('role') ? `[role=${el.getAttribute('role')}]` : '';
	const marker = el.getAttribute('data-rss-feed-whats-new') ? `[rss=${el.getAttribute('data-rss-feed-whats-new')}]` : '';

	const rects = el.getClientRects().length;
	const box = el.getBoundingClientRect();
	const layout = `{connected=${el.isConnected} rects=${rects} box=${Round(box.width)}x${Round(box.height)}@${Round(box.x)},${Round(box.y)}}`;

	return `${el.tagName.toLowerCase()}${id}${classes}${role}${marker} ${layout}`;
}

/** The element and its ancestors (up to `depth`), innermost first. */
export function DescribePath(el: Element | null | undefined, depth = 6): string {
	const parts: string[] = [];
	let current: Element | null | undefined = el;

	while (current && parts.length < depth) {
		parts.push(DescribeElement(current));
		current = current.parentElement;
	}

	if (current) parts.push('...');
	return parts.join(' < ');
}
