import { PluginSettings } from './settings';

const MAX_DECODE_PASSES = 5;

const ENGLISH_WORDS_REGEX = /\b[A-Za-z]+(?:[^\w<>]{1,3}[A-Za-z]+)+\b|\b[A-Za-z]+\b/g;
const NUMBERS_REGEX = /\b\d+\b/g;
const QUOTES_REGEX = /(?<![A-Za-z0-9=])(["'`«»])(.*?)(\1)(?![A-Za-z0-9>])/g;
// Tags and entities - the parts of escaped HTML that must never be rewritten.
const HTML_MARKUP_SPLIT_REGEX = /(<[^>]*>|&[#a-zA-Z0-9]+;)/;

let decoder: HTMLTextAreaElement | null = null;

// Feeds sometimes double-encode entities (&amp;amp;), so decoding repeats
// until the text stops changing.
export function DecodeHtmlEntities(text: string): string {
	if (!decoder) decoder = document.createElement('textarea');

	let current = text;

	for (let pass = 0; pass < MAX_DECODE_PASSES; pass++) {
		decoder.innerHTML = current;
		const decoded = decoder.value;

		if (decoded === current) break;
		current = decoded;
	}

	return current;
}

function EscapeHtml(text: string): string {
	return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// User-entered colors end up inside a style attribute.
function SafeColor(color: string): string {
	return String(color).replace(/["'<>;]/g, '');
}

function Highlight(color: string): string {
	return `<span style="color:${SafeColor(color)}">$&</span>`;
}

// Applies the regex only to plain text, so highlighting never touches markup
// produced by an earlier pass (digits inside a color attribute) or an entity
// produced by escaping ("amp" inside &amp;).
function ReplaceInText(html: string, regex: RegExp, replacement: string): string {
	return html
		.split(HTML_MARKUP_SPLIT_REGEX)
		.map((part, index) => (index % 2 === 1 ? part : part.replace(regex, replacement)))
		.join('');
}

export function RenderTitleHtml(title: string, settings: PluginSettings): string {
	let result = EscapeHtml(DecodeHtmlEntities(title));

	// Quotes first: they may span several words, and the passes below then
	// nest their spans inside the quote span, so their colors take precedence.
	if (settings.highlite_quotes) {
		result = result.replace(QUOTES_REGEX, Highlight(settings.highlite_quotes_color));
	}

	if (settings.highlite_english_letters) {
		result = ReplaceInText(result, ENGLISH_WORDS_REGEX, Highlight(settings.highlite_english_letters_color));
	}

	if (settings.highlite_numbers) {
		result = ReplaceInText(result, NUMBERS_REGEX, Highlight(settings.highlite_numbers_color));
	}

	return result;
}
