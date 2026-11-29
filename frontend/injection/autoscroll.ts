import { getSettings } from '../services/settings';
import { FindNewsList, GetPopupDocument, SteamPopup } from './dom';

const SCROLL_SPEED_MULTIPLIER = 20; // px/sec per settings.scroll_speed unit (0-10)
const SCROLL_END_PAUSE_MS = 3000; // how long to hold on the last card before jumping back to the start
const MAX_FRAME_DELTA_MS = 50; // keeps a long frame (or a hidden window) from jumping the list

let scrollPopup: SteamPopup | null = null;
let scrollList: HTMLElement | null = null;
let scrollOffset = 0;
let lastFrameTime = 0;
let pausedUntil = 0;

function ApplyScrollStyles(list: HTMLElement) {
	// Steam may re-render the list's inline style; re-apply only when it did.
	if (list.style.getPropertyValue('overflow') !== 'visible') {
		list.style.setProperty('overflow', 'visible', 'important');
		list.style.setProperty('mask-image', 'none', 'important');
	}
}

function ResetScroll() {
	if (scrollList) {
		scrollList.style.removeProperty('overflow');
		scrollList.style.removeProperty('mask-image');
		scrollList.style.removeProperty('transform');
	}

	scrollList = null;
	scrollOffset = 0;
	pausedUntil = 0;
}

function StepScroll(list: HTMLElement, speed: number, time: number, delta: number) {
	const visibleWidth = list.parentElement?.clientWidth || 0;
	const maxScroll = Math.max(0, list.scrollWidth - visibleWidth);

	if (maxScroll <= 0 || time < pausedUntil) return;

	if (scrollOffset >= maxScroll) {
		scrollOffset = 0;
	} else {
		scrollOffset = Math.min(maxScroll, scrollOffset + (speed * SCROLL_SPEED_MULTIPLIER * delta) / 1000);

		if (scrollOffset >= maxScroll) {
			pausedUntil = time + SCROLL_END_PAUSE_MS;
		}
	}

	list.style.transform = `translateX(-${scrollOffset}px)`;
}

function Tick(popup: SteamPopup, time: number) {
	// A newer main window took over, or this one was closed: stop the loop.
	if (scrollPopup !== popup) return;

	const doc = GetPopupDocument(popup);
	if (!doc) {
		scrollPopup = null;
		return;
	}

	const delta = Math.min(MAX_FRAME_DELTA_MS, Math.max(0, time - lastFrameTime));
	lastFrameTime = time;

	const speed = getSettings().scroll_speed;

	if (speed > 0) {
		if (!scrollList || !scrollList.isConnected) {
			scrollList = FindNewsList(doc);
			scrollOffset = 0;
		}

		if (scrollList) {
			ApplyScrollStyles(scrollList);
			StepScroll(scrollList, speed, time, delta);
		}
	} else if (scrollList) {
		ResetScroll();
	}

	popup.m_popup.requestAnimationFrame((nextTime) => Tick(popup, nextTime));
}

export function StartAutoScroll(popup: SteamPopup) {
	if (scrollPopup === popup) return;

	ResetScroll();
	scrollPopup = popup;
	popup.m_popup.requestAnimationFrame((time) => Tick(popup, time));
}
