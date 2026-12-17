import { ReportError } from './errors';

export interface RssSourceEntry {
	id: string;
	value: string;
	custom_value: string;
}

export interface PluginSettings {
	language: string;
	newsCount: number;
	alternateEveryNblocks: number;
	newsBlocksRange: number;
	disable_news_section: boolean;
	override_base_text: boolean;
	override_base_text_color: string;
	highlite_english_letters: boolean;
	highlite_english_letters_color: string;
	highlite_numbers: boolean;
	highlite_numbers_color: string;
	highlite_quotes: boolean;
	highlite_quotes_color: string;
	rss_link: string;
	custom_rss_link: string;
	extra_rss_sources: RssSourceEntry[];
	images_height: number;
	scroll_speed: number;
}

const STORAGE_KEY = 'RSS-feed-in-whats-new-settings';

const DEFAULT_SETTINGS: PluginSettings = {
	language: 'English',
	newsCount: 10,
	alternateEveryNblocks: 1,
	newsBlocksRange: 2,
	disable_news_section: false,
	override_base_text: false,
	override_base_text_color: '#ffffff80',
	highlite_english_letters: false,
	highlite_english_letters_color: '#ffffff',
	highlite_numbers: true,
	highlite_numbers_color: '#ffffff',
	highlite_quotes: true,
	highlite_quotes_color: '#ffffff',
	rss_link: 'http://feeds.feedburner.com/ign/games-all',
	custom_rss_link: 'http://feeds.feedburner.com/ign/games-all',
	extra_rss_sources: [],
	images_height: 135,
	scroll_speed: 0,
};

const NUMERIC_KEYS = ['newsCount', 'alternateEveryNblocks', 'newsBlocksRange', 'images_height', 'scroll_speed'] as const;

// Older versions could store numbers as strings; coerce them back so the rest
// of the code can rely on the declared types.
function Normalize(raw: Partial<PluginSettings>): PluginSettings {
	const result: PluginSettings = { ...DEFAULT_SETTINGS, ...raw };

	for (const key of NUMERIC_KEYS) {
		const value = Number(result[key]);
		result[key] = Number.isFinite(value) ? value : DEFAULT_SETTINGS[key];
	}

	if (!Array.isArray(result.extra_rss_sources)) {
		result.extra_rss_sources = [];
	}

	return result;
}

function Load(): PluginSettings {
	try {
		const stored = localStorage.getItem(STORAGE_KEY);
		return stored ? Normalize(JSON.parse(stored)) : { ...DEFAULT_SETTINGS };
	} catch (error) {
		ReportError('settings-load', `failed to read the settings, using the defaults: ${error}`);
		return { ...DEFAULT_SETTINGS };
	}
}

// Settings are read on hot paths (every animation frame of the auto scroll),
// so they are kept in memory and only touch localStorage on load and save.
let current: PluginSettings | null = null;

export function getSettings(): PluginSettings {
	if (!current) current = Load();
	return current;
}

export function reloadSettings(): PluginSettings {
	current = Load();
	return current;
}

export function updateSettings(patch: Partial<PluginSettings>): PluginSettings {
	current = { ...getSettings(), ...patch };

	try {
		localStorage.setItem(STORAGE_KEY, JSON.stringify(current));
	} catch (error) {
		// The change still applies for this session.
		ReportError('settings-save', `failed to save the settings: ${error}`);
	}

	return current;
}
