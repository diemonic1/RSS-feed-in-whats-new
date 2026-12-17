import { Millennium } from '@steambrew/client';

/** The subset of Steam's popup wrapper the plugin relies on. */
export interface SteamPopup {
	m_strName: string;
	m_popup: Window;
}

export const MAIN_WINDOW_NAME = 'SP Desktop_uid0';

export async function WaitForElement(selector: string, doc: Document): Promise<HTMLElement | null> {
	const found = await Millennium.findElement(doc, selector);
	return (found[0] as HTMLElement | undefined) ?? null;
}

export function GetPopupDocument(popup: SteamPopup | null): Document | null {
	try {
		const win = popup?.m_popup;
		return win && !win.closed ? win.document : null;
	} catch {
		return null;
	}
}

/** True when the element takes part in layout (no display:none on it or an ancestor). */
export function IsRendered(el: Element): boolean {
	return el.isConnected && el.getClientRects().length > 0;
}

/** The "What's New" section: its root, the news list and the gear icon in its header. */
export interface WhatsNewSection {
	root: HTMLElement;
	list: HTMLElement;
	gear: SVGElement;
}

const NEWS_LIST_SELECTOR = '[role="list"]';
const GEAR_SELECTOR = 'svg.SVGIcon_Settings';
const PLUGIN_NODE_SELECTOR = '[data-rss-feed-whats-new]';

// How far above the list the section root may be (it is 3 levels up now).
// Keeps lists of other library shelves from reaching the What's New gear.
const SECTION_MAX_LEVELS = 6;

// Steam's own class names are generated and change between updates, so the
// section is recognised by what it consists of: a list with the settings gear
// in front of it. The update button copies the gear's classes, hence the
// plugin node check.
function GetSectionOfList(list: HTMLElement): WhatsNewSection | null {
	let root = list.parentElement;

	for (let level = 0; root && level < SECTION_MAX_LEVELS; level++, root = root.parentElement) {
		if (root.querySelector(NEWS_LIST_SELECTOR) !== list) return null;

		const gear = Array.from(root.querySelectorAll<SVGElement>(GEAR_SELECTOR)).find(
			(svg) => svg.closest(PLUGIN_NODE_SELECTOR) == null && (svg.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
		);

		if (gear) return { root, list, gear };
	}

	return null;
}

/** Every What's New section in the document, including hidden copies of the library. */
export function FindWhatsNewSections(doc: Document): WhatsNewSection[] {
	const lists: Iterable<HTMLElement> = doc.getElementById('popup_target')?.querySelectorAll<HTMLElement>(NEWS_LIST_SELECTOR) ?? [];

	return Array.from(lists)
		.map(GetSectionOfList)
		.filter((section): section is WhatsNewSection => section != null);
}

/** The section that is on screen right now. */
export function FindVisibleSection(doc: Document): WhatsNewSection | null {
	return FindWhatsNewSections(doc).find((section) => IsRendered(section.root)) ?? null;
}

export function FindNewsList(doc: Document): HTMLElement | null {
	const sections = FindWhatsNewSections(doc);
	return (sections.find((section) => IsRendered(section.root)) ?? sections[0])?.list ?? null;
}

/** The library home page, recognised by its "add shelf" plus icon and game grids. */
export function FindVisibleLibraryHome(doc: Document): HTMLElement | null {
	const panels = Array.from(doc.querySelectorAll<HTMLElement>('[class*="RightPanel"]'));
	const hasVisible = (panel: HTMLElement, selector: string) => Array.from(panel.querySelectorAll(selector)).some(IsRendered);

	return panels.find((panel) => hasVisible(panel, 'svg.SVGIcon_PlusCircle') && hasVisible(panel, '[role="grid"]')) ?? null;
}
