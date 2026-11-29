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

// Steam can keep a hidden copy of the library (e.g. after a game page was
// opened) next to the one on screen, so the visible panel wins.
export function FindWideRightPanel(doc: Document): HTMLElement | null {
	const panels = Array.from(doc.querySelectorAll<HTMLElement>('div.WideRightPanel'));
	return panels.find(IsRendered) ?? null;
}

export function FindNewsList(doc: Document): HTMLElement | null {
	return doc.getElementById('popup_target')?.querySelector<HTMLElement>('[role="list"]') ?? null;
}
