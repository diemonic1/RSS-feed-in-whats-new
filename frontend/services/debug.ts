import { Log } from './backend';

/**
 * Diagnostic logging switch. When true, the plugin writes very detailed logs
 * (through the Lua backend, see print_log) about everything it injects and
 * why. Set to false to silence them (errors are still logged, see errors.ts) -
 * the logging code stays in place and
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

/**
 * Indented outline of the subtree: tags, all classes and identifying
 * attributes. Leaves out sizes and positions, so it only changes when the
 * markup does. Lists are not expanded (news cards would drown the rest).
 * `marks` labels specific elements in the output.
 */
export function DescribeTree(root: Element | null | undefined, marks = new Map<Element, string>(), maxDepth = 12, maxLines = 200): string {
	if (!root) return '  <null>';

	const lines: string[] = [];
	let skipped = 0;

	const visit = (el: Element, depth: number) => {
		if (lines.length >= maxLines) {
			skipped++;
			return;
		}

		const attributes = ['id', 'class', 'role', 'aria-label', 'title', 'data-rss-feed-whats-new']
			.filter((name) => el.getAttribute(name))
			.map((name) => ` ${name}="${el.getAttribute(name)}"`)
			.join('');
		const hidden = el.getClientRects().length === 0 ? ' (not rendered)' : '';
		const isList = el.getAttribute('role') === 'list';
		const collapsed = el.children.length > 0 && (isList || depth >= maxDepth || el.tagName.toLowerCase() === 'svg');

		lines.push(`${'  '.repeat(depth + 1)}<${el.tagName.toLowerCase()}${attributes}>${hidden}${collapsed ? ` [${el.children.length} children not shown]` : ''}${marks.has(el) ? `   <=== ${marks.get(el)}` : ''}`);

		if (!collapsed) Array.from(el.children).forEach((child) => visit(child, depth + 1));
	};

	visit(root, 0);
	if (skipped > 0) lines.push(`  ... output limit reached, ${skipped} more subtree(s) not shown`);
	return lines.join('\n');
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
