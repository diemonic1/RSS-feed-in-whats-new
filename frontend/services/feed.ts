import { FetchUrl } from './backend';
import { ClearError, ReportError } from './errors';
import { getSettings, RssSourceEntry } from './settings';
import { DecodeHtmlEntities } from './text';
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

// Users often paste a link without its scheme ("kotaku.com/rss"). The backend
// only accepts absolute http(s) URLs, so such a link would never be fetched.
function NormalizeSourceUrl(rawUrl: string): string {
	const url = rawUrl.trim();

	if (url === '' || /^[a-z][a-z0-9+.-]*:\/\//i.test(url)) return url;

	return 'https://' + url.replace(/^\/+/, '');
}

export function BuildSourceUrlList(): string[] {
	const settings = getSettings();
	const primaryUrl = settings.rss_link === 'other' ? settings.custom_rss_link : settings.rss_link;
	const extraUrls = settings.extra_rss_sources.map((source: RssSourceEntry) => (source.value === 'other' ? source.custom_value : source.value));

	const allUrls = [primaryUrl, ...extraUrls].map((url) => NormalizeSourceUrl(url ?? '')).filter(Boolean);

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

function AsArray(value: XmlValue): XmlValue[] {
	if (value == null) return [];
	return Array.isArray(value) ? value : [value];
}

function Attr(node: XmlValue, name: string): string {
	return node && typeof node === 'object' && !Array.isArray(node) ? AsText(node['@attributes']?.[name]) : '';
}

// RSS: <link>url</link>. Atom: <link href="url" rel="alternate"/>, possibly
// several links per entry (self, enclosure, replies...) - the article one wins.
function ExtractLink(value: XmlValue): string {
	const links = AsArray(value);
	const article = links.find((link) => {
		const rel = Attr(link, 'rel');
		return rel === '' || rel === 'alternate';
	});

	for (const link of article != null ? [article, ...links] : links) {
		const url = AsText(link) || Attr(link, 'href');
		if (url) return url.trim();
	}

	return '';
}

const IMG_SRC_REGEX = /<img[^>]+src\s*=\s*["']([^"']+)["']/i;

// RSS: media:thumbnail / media:content / enclosure. Atom: <link rel="enclosure"
// type="image/...">. Fallback for both: the first <img> of the HTML body.
function ExtractImage(raw: XmlValue, htmlBody: string): string {
	for (const thumbnail of AsArray(raw['media:thumbnail'])) {
		const url = AsText(thumbnail) || Attr(thumbnail, 'url');
		if (url) return url;
	}

	const mediaContent = [...AsArray(raw['media:content']), ...AsArray(raw['media:group']?.['media:content'])];
	for (const media of mediaContent) {
		const type = Attr(media, 'type') || Attr(media, 'medium');
		const url = Attr(media, 'url');
		if (url && (type === '' || type.startsWith('image'))) return url;
	}

	for (const enclosure of AsArray(raw.enclosure)) {
		const url = Attr(enclosure, 'url');
		const type = Attr(enclosure, 'type');
		if (url && (type === '' || type.startsWith('image'))) return url;
	}

	for (const link of AsArray(raw.link)) {
		if (Attr(link, 'rel') === 'enclosure' && Attr(link, 'type').startsWith('image')) return Attr(link, 'href');
	}

	return IMG_SRC_REGEX.exec(htmlBody)?.[1] ?? '';
}

// Descriptions often carry HTML (CDATA in RSS, type="html" in Atom); the card
// shows plain text.
function HtmlToPlainText(html: string): string {
	return DecodeHtmlEntities(html.replace(/<[^>]*>/g, ' '))
		.replace(/\s+/g, ' ')
		.trim();
}

function ToNewsItem(raw: XmlValue, sourceUrl: string): NewsItem {
	// RSS <description>, Atom <summary> / <content>.
	const bodyNode = raw.description ?? raw.summary ?? raw.content;
	const htmlBody = AsText(bodyNode);

	let description = bodyNode != null ? HtmlToPlainText(htmlBody).replace('[…]', '') : 'no description or error parsing';
	if (description.length > DESCRIPTION_MAX_LENGTH) {
		description = description.slice(0, DESCRIPTION_MAX_LENGTH) + '…';
	}

	// RSS <pubDate> / <dc:date>, Atom <published> / <updated>.
	const dateText = AsText(raw.pubDate) || AsText(raw['dc:date']) || AsText(raw.published) || AsText(raw.updated);
	const timestamp = new Date(dateText).getTime();

	return {
		title: raw.title != null ? AsText(raw.title) : 'no title or error parsing',
		description,
		image: ExtractImage(raw, htmlBody),
		link: ExtractLink(raw.link),
		timestamp: Number.isNaN(timestamp) ? 0 : timestamp,
		sourceUrl,
	};
}

// RSS 2.0: <rss><channel><item>. RSS 1.0 (RDF): <rdf:RDF><item>. Atom: <feed><entry>.
function ExtractRawItems(parsed: XmlValue): XmlValue[] {
	if (!parsed || typeof parsed !== 'object') return [];

	return AsArray(parsed.channel?.item ?? parsed.item ?? parsed.entry);
}

// Never throws: a source that cannot be downloaded or parsed simply
// contributes no items, so the remaining sources still render.
async function FetchSourceItems(url: string): Promise<NewsItem[]> {
	try {
		const body = await FetchUrl(url);

		if (!body) {
			ReportError(`source:${url}`, `source returned no data, skipping: ${url}`);
			return [];
		}

		if (LooksLikeHtmlPage(body)) {
			ReportError(`source:${url}`, `source returned an HTML page instead of a feed, skipping: ${url}`);
			return [];
		}

		const items = ExtractRawItems(XmlToObject(body));

		if (items.length === 0) {
			ReportError(`source:${url}`, `source contains no news items, skipping: ${url}`);
		} else {
			ClearError(`source:${url}`);
		}

		return items.map((item) => ToNewsItem(item, url));
	} catch (error) {
		ReportError(`source:${url}`, `failed to read source ${url}: ${error}`);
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
