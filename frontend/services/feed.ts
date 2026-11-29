import { FetchUrl, Log } from './backend';
import { getSettings, RssSourceEntry } from './settings';
import { AsText, XmlToObject, XmlValue } from './xml';

export interface NewsItem {
	title: string;
	description: string;
	image: string;
	link: string;
	/** Publication time in ms, 0 when the feed gave no valid date. */
	timestamp: number;
	sourceUrl: string;
}

const DESCRIPTION_MAX_LENGTH = 125;

// Steam re-renders the library often, and every re-render that wipes our
// blocks triggers a respawn. The cache keeps those respawns from re-downloading
// every feed; an explicit refresh (button / settings change) drops it.
const FEED_CACHE_TTL_MS = 10 * 60 * 1000;
const FEED_EMPTY_RETRY_MS = 30 * 1000;

let feedCache: { key: string; items: NewsItem[]; fetchedAt: number } | null = null;
let feedCacheGeneration = 0;

export function BuildSourceUrlList(): string[] {
	const settings = getSettings();
	const primaryUrl = settings.rss_link === 'other' ? settings.custom_rss_link : settings.rss_link;
	const extraUrls = settings.extra_rss_sources.map((source: RssSourceEntry) => (source.value === 'other' ? source.custom_value : source.value));

	const allUrls = [primaryUrl, ...extraUrls].map((url) => (url ?? '').trim()).filter(Boolean);

	return Array.from(new Set(allUrls));
}

export function GetSourceLabel(url: string): string {
	try {
		const hostname = new URL(url).hostname;
		const parts = hostname.split('.').filter(Boolean);

		return parts.length >= 2 ? parts.slice(-2).join('.') : hostname || url;
	} catch {
		return url;
	}
}

// True for bodies that are plainly a web page rather than a feed: a blocked
// source (Cloudflare challenge, consent wall, error page) answers with HTML
// that would otherwise die in the XML parser.
function LooksLikeHtmlPage(body: string): boolean {
	const head = body.slice(0, 1000).toLowerCase();

	return head.includes('<!doctype html') || head.includes('<html') || head.includes('<head>') || head.includes('<body');
}

function ToNewsItem(raw: XmlValue, sourceUrl: string): NewsItem {
	const thumbnail = raw['media:thumbnail'];
	const image = thumbnail != null ? AsText(thumbnail) || AsText(thumbnail['@attributes']?.url) : AsText(raw.enclosure?.['@attributes']?.url);

	let description = raw.description != null ? AsText(raw.description).replace('[…]', '') : 'no description or error parsing';
	if (description.length > DESCRIPTION_MAX_LENGTH) {
		description = description.slice(0, DESCRIPTION_MAX_LENGTH) + '…';
	}

	const timestamp = new Date(AsText(raw.pubDate)).getTime();

	return {
		title: raw.title != null ? AsText(raw.title) : 'no title or error parsing',
		description,
		image,
		link: AsText(raw.link) || AsText(raw.link?.['@attributes']?.href),
		timestamp: Number.isNaN(timestamp) ? 0 : timestamp,
		sourceUrl,
	};
}

// Never throws: a source that cannot be downloaded or parsed simply
// contributes no items, so the remaining sources still render.
async function FetchSourceItems(url: string): Promise<NewsItem[]> {
	try {
		const body = await FetchUrl(url);

		if (!body) {
			Log(`source returned no data, skipping: ${url}`);
			return [];
		}

		if (LooksLikeHtmlPage(body)) {
			Log(`source returned an HTML page instead of a feed, skipping: ${url}`);
			return [];
		}

		const rawItems = XmlToObject(body)?.channel?.item;
		const items: XmlValue[] = Array.isArray(rawItems) ? rawItems : rawItems ? [rawItems] : [];

		if (items.length === 0) {
			Log(`source contains no news items, skipping: ${url}`);
		}

		return items.map((item) => ToNewsItem(item, url));
	} catch (error) {
		Log(`failed to read source ${url}: ${error}`);
		return [];
	}
}

export function InvalidateFeedCache(): void {
	feedCache = null;
	feedCacheGeneration++;
}

/** All items from every configured source, newest first. */
export async function GetFeedItems(): Promise<NewsItem[]> {
	const sourceUrls = BuildSourceUrlList();
	const key = JSON.stringify(sourceUrls);
	const now = Date.now();

	if (feedCache && feedCache.key === key) {
		const ttl = feedCache.items.length > 0 ? FEED_CACHE_TTL_MS : FEED_EMPTY_RETRY_MS;
		if (now - feedCache.fetchedAt < ttl) return feedCache.items;
	}

	const generation = feedCacheGeneration;
	const parsedSources = await Promise.all(sourceUrls.map(FetchSourceItems));
	const items = parsedSources.flat().sort((a, b) => b.timestamp - a.timestamp);

	// A refresh requested while we were downloading wins over this result.
	if (generation === feedCacheGeneration) {
		feedCache = { key, items, fetchedAt: now };
	}

	return items;
}
