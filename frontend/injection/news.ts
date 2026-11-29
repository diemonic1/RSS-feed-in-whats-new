import { Log } from '../services/backend';
import { Debug, DEBUG_LOGS, DebugOnChange, DescribeElement, DescribePath } from '../services/debug';
import { GetFeedItems, GetSourceLabel, InvalidateFeedCache, NewsItem } from '../services/feed';
import { Localize } from '../services/localization';
import { getSettings, PluginSettings, reloadSettings } from '../services/settings';
import { RenderTitleHtml } from '../services/text';
import { StartAutoScroll } from './autoscroll';
import { FindNewsList, GetPopupDocument, IsRendered, MAIN_WINDOW_NAME, SteamPopup, WaitForElement } from './dom';
import { UPDATE_ICON_PATH, UPDATE_ICON_VIEWBOX } from './icons';

const TITLE_MAX_LINES = 4;
const SVG_NS = 'http://www.w3.org/2000/svg';

// Faintly tinted 1x1 SVG shown while the real image preloads.
const IMAGE_LOADING_PLACEHOLDER =
	'data:image/svg+xml,' +
	encodeURIComponent(
		"<svg xmlns='http://www.w3.org/2000/svg' width='1' height='1'><rect width='1' height='1' fill='#222222' fill-opacity='0.06'/></svg>",
	);

// ===== Markers for everything the plugin injects =====
// Every injected node carries RSS_MARKER_ATTR with a fixed kind value, so the
// plugin can always tell its own nodes apart from Steam's with a plain
// attribute selector - no reliance on ids or DOM position. News blocks also
// carry the id of the render that produced them, which lets the check tell a
// complete render from a partial one.
const RSS_MARKER_ATTR = 'data-rss-feed-whats-new';
const RSS_RENDER_ATTR = 'data-rss-feed-whats-new-render';
const MARKER_NEWS_BLOCK = 'news-block';
const MARKER_UPDATE_BUTTON = 'update-button';

const NEWS_BLOCK_SELECTOR = `[${RSS_MARKER_ATTR}="${MARKER_NEWS_BLOCK}"]`;
const UPDATE_BUTTON_SELECTOR = `[${RSS_MARKER_ATTR}="${MARKER_UPDATE_BUTTON}"]`;

// ===== Module state =====
let mainPopup: SteamPopup | null = null;

// Id of the render whose blocks should currently be on the page, and how many
// blocks it inserted. Together with the markers this makes the "is it spawned?"
// question exact: the news list must hold exactly renderedBlockCount blocks of
// render currentRenderId, and no stray blocks of ours may exist anywhere else.
let currentRenderId: string | null = null;
let renderedBlockCount = 0;
let renderCounter = 0;

let spawnInProgress = false;
let respawnRequested = false;

// ===== Helpers =====
function IsInjectedNode(el: Element): boolean {
	return el.hasAttribute(RSS_MARKER_ATTR);
}

/** Walks `path` down through element children; null when any step is missing. */
function ChildAt(root: Element, ...path: number[]): HTMLElement | null {
	let el: Element | null = root;

	for (const index of path) {
		el = el?.children[index] ?? null;
	}

	return el as HTMLElement | null;
}

function Pad2(value: number): string {
	return value.toString().padStart(2, '0');
}

function FormatDate(timestamp: number): string {
	if (!timestamp) return '';

	const date = new Date(timestamp);
	return `${Pad2(date.getDate())}.${Pad2(date.getMonth() + 1)}.${date.getFullYear()} ${Pad2(date.getHours())}:${Pad2(date.getMinutes())}`;
}

function CountLines(el: HTMLElement): number {
	const range = el.ownerDocument.createRange();
	range.selectNodeContents(el);

	const tops = new Set(Array.from(range.getClientRects()).map((rect) => Math.round(rect.top)));

	return tops.size || 1;
}

// Shrinks the font until the text fits into maxLines.
function FitTextElement(el: HTMLElement, maxLines: number) {
	const win = el.ownerDocument.defaultView;
	if (!win) return;

	let fontSize = parseFloat(win.getComputedStyle(el).fontSize);

	while (CountLines(el) > maxLines && fontSize > 1) {
		fontSize -= 1;
		el.style.fontSize = `${fontSize}px`;
	}
}

// ===== Update button =====
// The button lives right after the gear icon in the "What's New" header.
// It used to be placed after "the first visible svg of the library panel":
// whenever the gear was not rendered yet, that picked another icon - e.g. the
// "+" of "Add new section" - and the button ended up there (cloned together
// with that button's caption), while the check still considered it in place.
// Now both the placement and the check are tied to the gear itself.
const UPDATES_CONTAINER_SELECTOR = '[class*="UpdatesContainer"]';

// The "What's New" section on screen: Steam can keep hidden copies of the
// library (e.g. after a game page), so only a rendered one that actually
// holds the news list counts.
function FindUpdatesContainer(doc: Document): HTMLElement | null {
	const containers = Array.from(doc.querySelectorAll<HTMLElement>(UPDATES_CONTAINER_SELECTOR));
	return containers.find((container) => IsRendered(container) && container.querySelector('[role="list"]') != null) ?? null;
}

function GetAnchorRejection(svg: SVGElement, list: Element): string | null {
	if (svg.closest(`[${RSS_MARKER_ATTR}]`) != null) return 'inside a plugin element';
	if (list.contains(svg)) return 'inside the news list';
	if (!(svg.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING)) return 'after the news list (not in the header)';
	return null;
}

// The gear: the first Steam svg of the section header, i.e. inside the
// section but before the news list.
function FindButtonAnchor(container: HTMLElement): SVGElement | null {
	const list = container.querySelector('[role="list"]');
	if (!list) return null;

	const svgs = Array.from(container.querySelectorAll<SVGElement>('svg'));
	const anchor = svgs.find((svg) => GetAnchorRejection(svg, list) == null) ?? null;

	DebugOnChange('button', 'anchor-search', () => {
		const lines = svgs.map((svg, i) => `  svg[${i}] ${GetAnchorRejection(svg, list) ?? 'OK'} :: ${DescribePath(svg, 3)}`);
		return `anchor search: ${svgs.length} svg(s), chosen=${anchor ? svgs.indexOf(anchor) : 'none'}\n${lines.join('\n')}`;
	});

	return anchor;
}

// Exactly one button, placed immediately after the gear's wrapper. Anything
// else (no button, duplicates, a button anywhere else) means "not in place".
function GetButtonProblem(doc: Document, anchor: SVGElement): string | null {
	const buttons = doc.querySelectorAll(UPDATE_BUTTON_SELECTOR);
	if (buttons.length === 0) return 'no button in the document';
	if (buttons.length > 1) return `${buttons.length} buttons in the document`;

	if (buttons[0].previousElementSibling !== anchor.parentElement) return 'the button is not next to the gear';

	return null;
}

function EnsureUpdateButton(doc: Document, source: string) {
	const container = FindUpdatesContainer(doc);
	const anchor = container ? FindButtonAnchor(container) : null;

	if (!container || !anchor) {
		// Nothing to anchor to yet; a later check retries. Buttons outside
		// any What's New section are misplaced for sure - drop them.
		doc.querySelectorAll(UPDATE_BUTTON_SELECTOR).forEach((el) => {
			if (el.closest(UPDATES_CONTAINER_SELECTOR) == null) {
				Debug('button', () => `removing button outside the What's New section: ${DescribePath(el)}`);
				el.remove();
			}
		});

		DebugOnChange('button', 'button-problem', () => `button state (${source}): ${container ? 'gear icon not found yet' : "no visible What's New section"}`);
		return;
	}

	const problem = GetButtonProblem(doc, anchor);

	DebugOnChange('button', 'button-problem', () => `button state (${source}): ${problem ?? 'OK - next to the gear'}`);

	if (problem == null) return;

	const stale = Array.from(doc.querySelectorAll(UPDATE_BUTTON_SELECTOR));

	Debug('button', () => `respawning (${source}) because: ${problem}; stale buttons: ${stale.length}`);

	stale.forEach((el) => {
		Debug('button', () => `removing stale button: ${DescribePath(el)}`);
		el.remove();
	});

	SpawnUpdateNewsButton(anchor);
}

function SpawnUpdateNewsButton(svgOriginal: SVGElement): boolean {
	const parent = svgOriginal.parentElement;

	if (!parent) {
		Debug('button', 'gear icon has no parent element');
		return false;
	}

	const doc = svgOriginal.ownerDocument;
	const button = parent.cloneNode(true) as HTMLElement;
	button.removeAttribute('id');
	button.setAttribute(RSS_MARKER_ATTR, MARKER_UPDATE_BUTTON);
	button.firstElementChild?.remove();

	const svg = doc.createElementNS(SVG_NS, 'svg');
	svgOriginal.classList.forEach((cls) => svg.classList.add(cls));
	svg.setAttribute('viewBox', UPDATE_ICON_VIEWBOX);

	const path = doc.createElementNS(SVG_NS, 'path');
	path.setAttribute('d', UPDATE_ICON_PATH);
	svg.appendChild(path);

	button.appendChild(svg);
	button.addEventListener('click', () => {
		Debug('button', 'update button clicked');
		RefreshNews();
	});
	button.style.marginLeft = '11px';
	button.title = Localize(getSettings().language, 'UpdateRSSNews');

	parent.insertAdjacentElement('afterend', button);

	if (parent.parentElement) {
		parent.parentElement.style.display = 'flex';
	}

	Debug('button', () => `button spawned after anchor parent; button path: ${DescribePath(button, 8)}`);

	// Layout right after insertion can differ from the settled one - report
	// what the button looks like a moment later too.
	if (DEBUG_LOGS) {
		doc.defaultView?.setTimeout(() => {
			Debug('button', () => `button 500 ms after spawn: ${DescribePath(button, 4)}`);
		}, 500);
	}

	return true;
}

// ===== News blocks =====
// Turns a clone of one of Steam's own news cards into an RSS card. The card
// layout is Steam's, so every node is looked up defensively: a layout change
// on Steam's side yields null (the item is skipped) instead of a crash.
function BuildNewsBlock(template: Element, item: NewsItem, settings: PluginSettings, renderId: string): HTMLElement | null {
	const block = template.cloneNode(true) as HTMLElement;

	// Never carry anything of ours (e.g. a misplaced button) into the copies.
	block.querySelectorAll(`[${RSS_MARKER_ATTR}]`).forEach((el) => el.remove());

	const header = ChildAt(block, 0);
	const caption = ChildAt(block, 1, 0, 0);
	const description = ChildAt(block, 1, 0, 1);
	const imageBox = ChildAt(block, 1, 1);
	const image = ChildAt(block, 1, 1, 0) as HTMLImageElement | null;
	const title = ChildAt(block, 2, 0, 0);

	if (!header || !caption || !description || !imageBox || !image || !title) return null;

	const sourceLabel = GetSourceLabel(item.sourceUrl);
	const formattedDate = FormatDate(item.timestamp);

	header.textContent = formattedDate ? `${formattedDate} | ${sourceLabel}` : sourceLabel;
	caption.textContent = Localize(settings.language, 'RSSNewsTitle');
	description.textContent = item.description;

	image.src = IMAGE_LOADING_PLACEHOLDER;
	image.style.cssText = `height: ${settings.images_height}px; object-fit: cover;`;

	if (item.image) {
		const preload = new Image();
		preload.onload = () => {
			image.src = item.image;
		};
		preload.src = item.image;
	}

	// Steam-only extras: the overlay next to the image, the third column and the footer.
	ChildAt(imageBox, 1)?.remove();
	if (block.children[1].children.length === 3) ChildAt(block, 1, 2)?.remove();
	ChildAt(block, 3)?.remove();

	title.innerHTML = RenderTitleHtml(item.title, settings);
	title.style.cssText =
		'max-height: 75px !important; -webkit-line-clamp: 4 !important;' +
		(settings.override_base_text ? ` color: ${settings.override_base_text_color} !important;` : '');

	if (item.link) {
		const open = () => SteamClient.System.OpenInSystemBrowser(item.link);
		title.addEventListener('click', open);
		description.addEventListener('click', open);
		imageBox.addEventListener('click', open);
	}

	block.removeAttribute('id');
	block.setAttribute(RSS_MARKER_ATTR, MARKER_NEWS_BLOCK);
	block.setAttribute(RSS_RENDER_ATTR, renderId);

	return block;
}

function InsertBlock(list: HTMLElement, block: HTMLElement, before: Node | null) {
	list.insertBefore(block, before);

	const title = ChildAt(block, 2);
	if (title) FitTextElement(title, TITLE_MAX_LINES);
}

// Interleaves RSS blocks with Steam's: `range` RSS blocks, then `repeatEvery`
// Steam blocks, and so on. repeatEvery = 0 puts all RSS blocks first.
function InsertBlocks(list: HTMLElement, blocks: HTMLElement[], settings: PluginSettings) {
	const repeatEvery = Math.max(0, settings.alternateEveryNblocks);
	const range = Math.max(1, settings.newsBlocksRange);

	if (repeatEvery === 0) {
		const first = list.firstChild;
		blocks.forEach((block) => InsertBlock(list, block, first));
		return;
	}

	let index = 0;

	for (let i = 0; i < blocks.length; i += range) {
		for (const block of blocks.slice(i, i + range)) {
			InsertBlock(list, block, list.children[index] ?? null);
			index++;
		}

		index += repeatEvery;
	}
}

function RemoveSpawnedNews(doc: Document) {
	const blocks = doc.querySelectorAll(NEWS_BLOCK_SELECTOR);
	Debug('news', () => `removing ${blocks.length} news block(s) of render ${currentRenderId}`);

	blocks.forEach((el) => el.remove());
	currentRenderId = null;
	renderedBlockCount = 0;
}

async function SpawnNewsUnsafe(popup: SteamPopup) {
	Debug('news', 'spawn started, loading feed items');

	const items = await GetFeedItems();

	Debug('news', () => `feed items loaded: ${items.length}`);

	// Everything from here down is synchronous, so the DOM cannot change
	// between these lookups and the insertion below.
	const doc = GetPopupDocument(popup);
	if (!doc) {
		Debug('news', 'spawn aborted: main window document is gone');
		return;
	}

	EnsureUpdateButton(doc, 'news-spawn');

	const list = FindNewsList(doc);
	if (!list) {
		Debug('news', 'spawn aborted: news list not found');
		return;
	}

	// Drop whatever is left from previous renders (partially wiped by Steam,
	// or an outdated render) before inserting a fresh, complete set.
	RemoveSpawnedNews(doc);

	// Cloning one of our own already-rewritten blocks would produce broken
	// copies, so the template is always a genuine Steam block.
	const template = Array.from(list.children).find((child) => !IsInjectedNode(child));
	if (!template) {
		Debug('news', () => `spawn aborted: no Steam card to clone in ${DescribeElement(list)} (${list.children.length} children)`);
		return;
	}

	const settings = getSettings();
	const renderId = String(++renderCounter);

	const blocks = items
		.slice(0, settings.newsCount)
		.map((item) => BuildNewsBlock(template, item, settings, renderId))
		.filter((block): block is HTMLElement => block != null);

	if (blocks.length === 0) {
		Debug('news', 'spawn aborted: no blocks could be built');
		return;
	}

	// Recorded before insertion: the insertions themselves fire the
	// observer, and the check must already see this render as the target.
	currentRenderId = renderId;
	renderedBlockCount = blocks.length;

	InsertBlocks(list, blocks, settings);

	Debug('news', () => `render ${renderId}: inserted ${blocks.length} block(s) into ${DescribePath(list, 3)}`);
}

// Serialises renders: a request that arrives while one is running is folded
// into a single follow-up render. Failures stay contained - the feed simply
// keeps Steam's own news.
async function SpawnNews(popup: SteamPopup) {
	if (spawnInProgress) {
		respawnRequested = true;
		return;
	}

	spawnInProgress = true;

	try {
		await SpawnNewsUnsafe(popup);
	} catch (error) {
		Log(`failed to spawn news: ${error}`);
	} finally {
		spawnInProgress = false;
	}

	if (respawnRequested) {
		respawnRequested = false;
		Debug('news', 'running the respawn requested during the previous spawn');
		SpawnNews(popup);
	}
}

// Full picture of everything the button logic looks at. Logged whenever it
// changes, so the log shows exactly when sections appear, hide or lose the button.
function DescribeInjectionState(doc: Document): string {
	const containers = Array.from(doc.querySelectorAll<HTMLElement>(UPDATES_CONTAINER_SELECTOR));
	const chosen = FindUpdatesContainer(doc);
	const anchor = chosen ? FindButtonAnchor(chosen) : null;
	const buttons = Array.from(doc.querySelectorAll(UPDATE_BUTTON_SELECTOR));
	const list = FindNewsList(doc);

	const containerLines = containers.map(
		(container, i) =>
			`  section[${i}]${container === chosen ? ' (CHOSEN)' : ''} rendered=${IsRendered(container)} hasList=${container.querySelector('[role="list"]') != null} :: ${DescribePath(container, 3)}`,
	);

	const buttonLines = buttons.map(
		(button, i) =>
			`  button[${i}] rendered=${IsRendered(button)} nextToGear=${anchor != null && button.previousElementSibling === anchor.parentElement} inSection=${containers.findIndex((c) => c.contains(button))} :: ${DescribePath(button, 5)}`,
	);

	return [
		`sections=${containers.length} chosen=${chosen ? containers.indexOf(chosen) : 'none'} gear=${anchor ? 'found' : 'none'} buttons=${buttons.length} newsList=${list ? `found (${list.children.length} children)` : 'none'} render=${currentRenderId} blocks=${doc.querySelectorAll(NEWS_BLOCK_SELECTOR).length}/${renderedBlockCount} spawnInProgress=${spawnInProgress}`,
		...containerLines,
		...buttonLines,
	].join('\n');
}

// ===== Spawn check =====
function IsNewsSpawned(doc: Document, list: HTMLElement): boolean {
	if (currentRenderId == null || renderedBlockCount === 0) return false;

	let blocksInList = 0;

	for (const child of Array.from(list.children)) {
		if (child.getAttribute(RSS_RENDER_ATTR) === currentRenderId && child.getAttribute(RSS_MARKER_ATTR) === MARKER_NEWS_BLOCK) {
			blocksInList++;
		}
	}

	return blocksInList === renderedBlockCount && doc.querySelectorAll(NEWS_BLOCK_SELECTOR).length === blocksInList;
}

/**
 * Cheap, synchronous check that runs on every plugin entry and on DOM
 * mutations: whatever is missing (news blocks or the update button) gets
 * spawned again.
 */
export function EnsureRSSSpawned(source = 'external') {
	try {
		// Mutation and interval checks are frequent - for them only state
		// changes are logged (below); other entry points are logged each time.
		if (source !== 'mutation' && source !== 'interval') {
			Debug('check', () => `check requested by: ${source}`);
		}

		if (!mainPopup) {
			DebugOnChange('check', 'check-skip', `check skipped (${source}): main window not known yet`);
			return;
		}

		if (getSettings().disable_news_section) {
			DebugOnChange('check', 'check-skip', `check skipped (${source}): news section disabled in settings`);
			return;
		}

		const doc = GetPopupDocument(mainPopup);
		if (!doc) {
			DebugOnChange('check', 'check-skip', `check skipped (${source}): main window document unavailable (closed?)`);
			return;
		}

		DebugOnChange('check', 'check-skip', 'check running');
		DebugOnChange('state', 'state', () => `state (${source}):\n${DescribeInjectionState(doc)}`);

		EnsureUpdateButton(doc, source);

		// Nothing to spawn into yet - a later mutation will bring the list.
		const list = FindNewsList(doc);
		if (!list) return;

		if (!spawnInProgress && !IsNewsSpawned(doc, list)) {
			Debug('news', () => `news not in place (${source}): render=${currentRenderId} expected=${renderedBlockCount} found=${doc.querySelectorAll(NEWS_BLOCK_SELECTOR).length}`);
			SpawnNews(mainPopup);
		}
	} catch (error) {
		Log(`spawn check failed: ${error}`);
	}
}

/**
 * Renders the news again with the current settings. Feeds are re-downloaded
 * only when `refetch` is set or the list of sources changed (see GetFeedItems),
 * so purely visual settings don't hit the network.
 */
function RenderNews(refetch: boolean) {
	Debug('news', () => `render requested (refetch=${refetch}, spawnInProgress=${spawnInProgress})`);
	reloadSettings();
	if (refetch) InvalidateFeedCache();

	if (!mainPopup) return;

	const doc = GetPopupDocument(mainPopup);
	if (doc && !spawnInProgress) {
		RemoveSpawnedNews(doc);
	}

	SpawnNews(mainPopup);
}

/** Update button: downloads every feed again. */
export function RefreshNews() {
	RenderNews(true);
}

/** Settings change: re-renders from the cached feeds. */
export function RerenderNews() {
	RenderNews(false);
}

// ===== Observer =====
// One observer for the main window's whole body. Steam replaces large parts of
// the library tree when it re-renders; an observer attached to one of those
// inner nodes keeps watching a detached subtree and never fires again, which
// is how news and the button used to vanish for good.
let newsObserver: MutationObserver | null = null;
let observedDocument: Document | null = null;
let checkScheduled = false;

function ScheduleSpawnCheck(win: Window) {
	if (checkScheduled) return;
	checkScheduled = true;

	// Coalesces a burst of mutations into a single check per frame.
	win.requestAnimationFrame(() => {
		checkScheduled = false;
		EnsureRSSSpawned('mutation');
	});
}

function ContainsSelector(node: Node, selector: string): boolean {
	return node instanceof Element && (node.matches(selector) || node.querySelector(selector) != null);
}

// Reports every DOM change that adds or removes the button or a library
// panel, together with the node that was changed - this is what tells whether
// Steam (and which part of it) removes the button.
function LogRelevantMutations(mutations: MutationRecord[]) {
	for (const mutation of mutations) {
		mutation.removedNodes.forEach((node) => {
			if (ContainsSelector(node, UPDATE_BUTTON_SELECTOR)) {
				Debug('mutation', () => `BUTTON REMOVED: removed node ${DescribeElement(node as Element)} from parent ${DescribePath(mutation.target as Element, 6)}`);
			}
			if (ContainsSelector(node, 'div.WideRightPanel')) {
				Debug('mutation', () => `panel removed: node ${DescribeElement(node as Element)} from ${DescribePath(mutation.target as Element, 4)}`);
			}
		});

		mutation.addedNodes.forEach((node) => {
			if (ContainsSelector(node, UPDATE_BUTTON_SELECTOR)) {
				Debug('mutation', () => `button added: node ${DescribeElement(node as Element)} into ${DescribePath(mutation.target as Element, 4)}`);
			}
			if (ContainsSelector(node, 'div.WideRightPanel')) {
				Debug('mutation', () => `panel added: node ${DescribeElement(node as Element)} into ${DescribePath(mutation.target as Element, 4)}`);
			}
		});
	}
}

// Safety net for changes the observer cannot see: Steam shows the library
// again after a game page by toggling classes/styles (attribute changes, not
// child-list ones), so the visible panel may appear without a single
// childList mutation. A cheap periodic check catches that.
const PERIODIC_CHECK_MS = 1000;
let periodicCheckTimer: number | null = null;
let periodicCheckWindow: Window | null = null;

function AttachNewsObserver(popup: SteamPopup) {
	const doc = GetPopupDocument(popup);
	if (!doc?.body || (observedDocument === doc && newsObserver)) return;

	Debug('observer', () => `attaching observer to ${DescribeElement(doc.body)} (previous observer: ${newsObserver != null})`);

	newsObserver?.disconnect();
	newsObserver = new MutationObserver((mutations) => {
		if (DEBUG_LOGS) LogRelevantMutations(mutations);
		ScheduleSpawnCheck(popup.m_popup);
	});
	newsObserver.observe(doc.body, { childList: true, subtree: true });
	observedDocument = doc;

	if (periodicCheckTimer != null) periodicCheckWindow?.clearInterval(periodicCheckTimer);
	periodicCheckWindow = popup.m_popup;
	periodicCheckTimer = popup.m_popup.setInterval(() => EnsureRSSSpawned('interval'), PERIODIC_CHECK_MS);
}

// ===== Window hook =====
/** Called by Millennium for every window Steam opens. */
export async function OnWindowCreated(context: object) {
	// Any new window is a good moment to verify that the main window still
	// has everything we injected.
	const popup = context as SteamPopup;

	Debug('window', () => `window created: "${popup?.m_strName}" (main window known: ${mainPopup != null}, same as main: ${popup === mainPopup})`);

	EnsureRSSSpawned(`window:${popup?.m_strName}`);

	if (popup?.m_strName !== MAIN_WINDOW_NAME) return;

	mainPopup = popup;
	const doc = popup.m_popup.document;

	if (getSettings().disable_news_section) {
		Debug('window', 'news section disabled - removing the What\'s New container');
		const updatesContainer = await WaitForElement('[class*="UpdatesContainer"]', doc);
		updatesContainer?.remove();
		return;
	}

	Debug('window', 'main window: waiting for div.WideRightPanel');
	const panel = await WaitForElement('div.WideRightPanel', doc);

	if (!panel) {
		Debug('window', 'main window: div.WideRightPanel never appeared');
		return;
	}

	Debug('window', () => `main window: panel found ${DescribePath(panel, 3)}`);

	AttachNewsObserver(popup);
	EnsureRSSSpawned('main-window-ready');
	StartAutoScroll(popup);
}
