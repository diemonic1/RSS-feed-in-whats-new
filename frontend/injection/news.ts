import { Debug, DEBUG_LOGS, DebugOnChange, DescribeElement, DescribePath, DescribeTree } from '../services/debug';
import { ClearError, ReportError, ReportIfPersists } from '../services/errors';
import { GetFeedItems, GetSourceLabel, InvalidateFeedCache, NewsItem } from '../services/feed';
import { Localize } from '../services/localization';
import { getSettings, PluginSettings, reloadSettings } from '../services/settings';
import { RenderTitleHtml } from '../services/text';
import { StartAutoScroll } from './autoscroll';
import {
	FindNewsList,
	FindVisibleLibraryHome,
	FindVisibleSection,
	FindWhatsNewSections,
	GetPopupDocument,
	IsRendered,
	MAIN_WINDOW_NAME,
	SteamPopup,
	WaitForElement,
	WhatsNewSection,
} from './dom';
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

// Why the last news render produced nothing; goes into the error log.
let lastSpawnFailure = 'the feeds are still loading';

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
// Now both the placement and the check are tied to the gear itself (see
// FindVisibleSection for how the section and its gear are recognised).

// Exactly one button, placed immediately after the gear's wrapper. Anything
// else (no button, duplicates, a button anywhere else) means "not in place".
function GetButtonProblem(doc: Document, anchor: SVGElement): string | null {
	const buttons = doc.querySelectorAll(UPDATE_BUTTON_SELECTOR);
	if (buttons.length === 0) return 'no button in the document';
	if (buttons.length > 1) return `${buttons.length} buttons in the document`;

	if (buttons[0].previousElementSibling !== anchor.parentElement) return 'the button is not next to the gear';

	return null;
}

// Where the button is about to go. The position is relative - it follows from
// the gear svg, not from a class name - so every step of that rule is spelled
// out and marked in the section's markup.
function DescribePlacement({ root, gear: anchor }: WhatsNewSection): string {
	const wrapper = anchor.parentElement;
	const row = wrapper?.parentElement ?? null;

	const marks = new Map<Element, string>([[anchor, 'GEAR']]);
	if (row) marks.set(row, 'ROW: the button becomes a child of this element (gets display:flex)');
	if (wrapper) marks.set(wrapper, 'WRAPPER: parent of the gear, gets cloned; THE BUTTON GOES RIGHT AFTER IT');

	const children = row ? Array.from(row.children).map((child, i) => `    child[${i}]${child === wrapper ? ' (WRAPPER, button goes after it)' : ''} ${DescribeElement(child)}`) : [];

	return [
		'placement plan: section -> gear -> its parent -> insert after it',
		`  gear:    ${DescribeElement(anchor)}`,
		`  wrapper: ${DescribeElement(wrapper)} (${wrapper?.children.length ?? 0} children; the clone drops only the first one)`,
		`  row:     ${DescribeElement(row)}, children:`,
		...children,
		'  section markup:',
		DescribeTree(root, marks),
	].join('\n');
}

function EnsureUpdateButton(doc: Document, source: string) {
	const section = FindVisibleSection(doc);

	if (!section) {
		// Nothing to anchor to yet; a later check retries. Buttons outside
		// any What's New section are misplaced for sure - drop them.
		const sections = FindWhatsNewSections(doc);
		doc.querySelectorAll(UPDATE_BUTTON_SELECTOR).forEach((el) => {
			if (!sections.some(({ root }) => root.contains(el))) {
				Debug('button', () => `removing button outside the What's New section: ${DescribePath(el)}`);
				el.remove();
			}
		});

		DebugOnChange('button', 'button-problem', () => `button state (${source}): no visible What's New section`);
		return;
	}

	const anchor = section.gear;
	const problem = GetButtonProblem(doc, anchor);

	DebugOnChange('button', 'button-problem', () => `button state (${source}): ${problem ?? 'OK - next to the gear'}`);

	if (problem == null) return;

	const stale = Array.from(doc.querySelectorAll(UPDATE_BUTTON_SELECTOR));

	Debug('button', () => `respawning (${source}) because: ${problem}; stale buttons: ${stale.length}`);

	stale.forEach((el) => {
		Debug('button', () => `removing stale button: ${DescribePath(el)}`);
		el.remove();
	});

	Debug('button', () => DescribePlacement(section));
	SpawnUpdateNewsButton(anchor);
	Debug('button', () => `section markup after the insertion:\n${DescribeTree(section.root)}`);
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
		lastSpawnFailure = 'news list not found';
		Debug('news', `spawn aborted: ${lastSpawnFailure}`);
		return;
	}

	// Drop whatever is left from previous renders (partially wiped by Steam,
	// or an outdated render) before inserting a fresh, complete set.
	RemoveSpawnedNews(doc);

	// Cloning one of our own already-rewritten blocks would produce broken
	// copies, so the template is always a genuine Steam block.
	const template = Array.from(list.children).find((child) => !IsInjectedNode(child));
	if (!template) {
		lastSpawnFailure = `no Steam news card to copy the look from (${list.children.length} cards in the list)`;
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
		lastSpawnFailure = items.length === 0 ? 'no source returned any news' : `none of the ${items.length} news items could be turned into a card`;
		Debug('news', `spawn aborted: ${lastSpawnFailure}`);
		return;
	}

	// Recorded before insertion: the insertions themselves fire the
	// observer, and the check must already see this render as the target.
	currentRenderId = renderId;
	renderedBlockCount = blocks.length;

	InsertBlocks(list, blocks, settings);
	lastSpawnFailure = 'the news were inserted, but Steam removed them';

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
		ClearError('spawn');
	} catch (error) {
		lastSpawnFailure = String(error);
		ReportError('spawn', `failed to show the news: ${error}`);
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
	const sections = FindWhatsNewSections(doc);
	const chosen = sections.findIndex(({ root }) => IsRendered(root));
	const anchor = sections[chosen]?.gear ?? null;
	const buttons = Array.from(doc.querySelectorAll(UPDATE_BUTTON_SELECTOR));
	const list = FindNewsList(doc);

	const sectionLines = sections.map(
		({ root }, i) => `  section[${i}]${i === chosen ? ' (CHOSEN)' : ''} rendered=${IsRendered(root)} :: ${DescribePath(root, 3)}`,
	);

	const buttonLines = buttons.map(
		(button, i) =>
			`  button[${i}] rendered=${IsRendered(button)} nextToGear=${anchor != null && button.previousElementSibling === anchor.parentElement} inSection=${sections.findIndex(({ root }) => root.contains(button))} :: ${DescribePath(button, 5)}`,
	);

	return [
		`sections=${sections.length} chosen=${chosen} buttons=${buttons.length} newsList=${list ? `found (${list.children.length} children)` : 'none'} render=${currentRenderId} blocks=${doc.querySelectorAll(NEWS_BLOCK_SELECTOR).length}/${renderedBlockCount} spawnInProgress=${spawnInProgress}`,
		...sectionLines,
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

// ===== Hiding the section =====
const HIDDEN_ATTR = 'data-rss-feed-whats-new-hidden';

// Applied on every check: Steam may render a new copy of the section, and the
// setting can be switched at any moment.
function ApplySectionVisibility(doc: Document, hide: boolean) {
	if (!hide) {
		doc.querySelectorAll<HTMLElement>(`[${HIDDEN_ATTR}]`).forEach((el) => {
			el.style.removeProperty('display');
			el.removeAttribute(HIDDEN_ATTR);
		});
		return;
	}

	FindWhatsNewSections(doc).forEach(({ root }) => {
		root.style.setProperty('display', 'none', 'important');
		root.setAttribute(HIDDEN_ATTR, '');
	});
}

// ===== Error checks =====
const LAYOUT_ERROR_DELAY_MS = 15000;
// Longer than the backend's request timeout: slow feeds are not a failure yet.
const NEWS_ERROR_DELAY_MS = 60000;

// Verifies the result rather than the steps: if the library is on screen but
// something of ours is still missing after a while, the log gets the reason
// and, for layout problems, the markup needed to fix the lookup.
function ReportMissingParts(doc: Document) {
	const section = FindVisibleSection(doc);
	const home = section ? null : FindVisibleLibraryHome(doc);

	ReportIfPersists(
		'section',
		home != null,
		LAYOUT_ERROR_DELAY_MS,
		() =>
			`the library is open, but its What's New section (a [role="list"] with svg.SVGIcon_Settings before it) was not found, so there is no place for the news and the update button. Steam may have changed its layout. Library markup:\n${DescribeTree(home)}`,
	);

	const button = doc.querySelector(UPDATE_BUTTON_SELECTOR);
	const buttonProblem = section ? (GetButtonProblem(doc, section.gear) ?? (button && !IsRendered(button) ? 'the button is in place, but not visible' : null)) : null;

	ReportIfPersists(
		'button',
		buttonProblem != null,
		LAYOUT_ERROR_DELAY_MS,
		() => `the update button is not shown: ${buttonProblem}. Section markup:\n${DescribeTree(section?.root)}`,
	);

	ReportIfPersists(
		'news',
		section != null && getSettings().newsCount > 0 && !IsNewsSpawned(doc, section.list),
		NEWS_ERROR_DELAY_MS,
		() => `the news are not shown: ${lastSpawnFailure}`,
	);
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

		const doc = GetPopupDocument(mainPopup);
		if (!doc) {
			DebugOnChange('check', 'check-skip', `check skipped (${source}): main window document unavailable (closed?)`);
			return;
		}

		const hidden = getSettings().disable_news_section;
		ApplySectionVisibility(doc, hidden);

		if (hidden) {
			DebugOnChange('check', 'check-skip', `check skipped (${source}): news section disabled in settings`);
			return;
		}

		DebugOnChange('check', 'check-skip', 'check running');
		DebugOnChange('state', 'state', () => `state (${source}):\n${DescribeInjectionState(doc)}`);

		EnsureUpdateButton(doc, source);

		// Nothing to spawn into yet - a later mutation will bring the list.
		const list = FindNewsList(doc);

		if (list && !spawnInProgress && !IsNewsSpawned(doc, list)) {
			Debug('news', () => `news not in place (${source}): render=${currentRenderId} expected=${renderedBlockCount} found=${doc.querySelectorAll(NEWS_BLOCK_SELECTOR).length}`);
			SpawnNews(mainPopup);
		}

		ReportMissingParts(doc);
		ClearError('check');
	} catch (error) {
		ReportError('check', `spawn check failed: ${error}`);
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

const LIBRARY_PANEL_SELECTOR = '[class*="RightPanel"]';

// Reports every DOM change that adds or removes the button or a library
// panel, together with the node that was changed - this is what tells whether
// Steam (and which part of it) removes the button.
function LogRelevantMutations(mutations: MutationRecord[]) {
	for (const mutation of mutations) {
		mutation.removedNodes.forEach((node) => {
			if (ContainsSelector(node, UPDATE_BUTTON_SELECTOR)) {
				Debug('mutation', () => `BUTTON REMOVED: removed node ${DescribeElement(node as Element)} from parent ${DescribePath(mutation.target as Element, 6)}`);
			}
			if (ContainsSelector(node, LIBRARY_PANEL_SELECTOR)) {
				Debug('mutation', () => `panel removed: node ${DescribeElement(node as Element)} from ${DescribePath(mutation.target as Element, 4)}`);
			}
		});

		mutation.addedNodes.forEach((node) => {
			if (ContainsSelector(node, UPDATE_BUTTON_SELECTOR)) {
				Debug('mutation', () => `button added: node ${DescribeElement(node as Element)} into ${DescribePath(mutation.target as Element, 4)}`);
			}
			if (ContainsSelector(node, LIBRARY_PANEL_SELECTOR)) {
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

	// Only the window's root is awaited, not the library: its panel classes
	// depend on the window width, and the library may be opened much later. The
	// checks started below pick the section up whenever it appears.
	const timeout = popup.m_popup.setTimeout(() => {
		ReportError('window', 'the main Steam window has no #popup_target element, the plugin could not start');
	}, LAYOUT_ERROR_DELAY_MS);

	const root = await WaitForElement('#popup_target', doc);
	if (!root) return;

	popup.m_popup.clearTimeout(timeout);

	AttachNewsObserver(popup);
	EnsureRSSSpawned('main-window-ready');
	StartAutoScroll(popup);
}
