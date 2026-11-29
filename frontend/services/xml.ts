// Feed XML is dynamic by nature: the parsed tree is a loose object whose shape
// depends on the feed, so it is typed as `any` on purpose.
export type XmlValue = any;

// XML predefines only &amp; &lt; &gt; &quot; &apos;, but feeds routinely use
// HTML entities on top of those. A strict XML parser rejects them outright, so
// the common ones are rewritten as numeric references it does understand.
const HTML_ENTITY_CODES: Record<string, number> = {
	nbsp: 160, iexcl: 161, cent: 162, pound: 163, curren: 164, yen: 165,
	sect: 167, uml: 168, copy: 169, laquo: 171, not: 172, reg: 174,
	deg: 176, plusmn: 177, sup2: 178, sup3: 179, micro: 181, para: 182,
	middot: 183, frac14: 188, frac12: 189, frac34: 190, iquest: 191,
	raquo: 187, times: 215, divide: 247, ndash: 8211, mdash: 8212,
	lsquo: 8216, rsquo: 8217, sbquo: 8218, ldquo: 8220, rdquo: 8221,
	bdquo: 8222, dagger: 8224, Dagger: 8225, bull: 8226, hellip: 8230,
	permil: 8240, prime: 8242, Prime: 8243, lsaquo: 8249, rsaquo: 8250,
	euro: 8364, trade: 8482,
};

const XML_BUILTIN_ENTITIES = new Set(['amp', 'lt', 'gt', 'quot', 'apos']);

const CDATA_OPEN = '<![CDATA[';
const CDATA_CLOSE = ']]>';

function SanitizeXmlTextSegment(segment: string): string {
	return (
		segment
			// Named entities: keep the five XML built-ins, translate known HTML
			// ones, and neutralise anything else so it survives as literal text.
			.replace(/&([a-zA-Z][a-zA-Z0-9]*);/g, (match, name: string) => {
				if (XML_BUILTIN_ENTITIES.has(name)) return match;

				const code = HTML_ENTITY_CODES[name];
				return code ? `&#${code};` : `&amp;${name};`;
			})
			// A bare '&' that starts no entity at all (e.g. in a raw query string).
			.replace(/&(?![a-zA-Z][a-zA-Z0-9]*;|#\d+;|#x[0-9a-fA-F]+;)/g, '&amp;')
			// A '<' that opens no tag, closing tag, comment/CDATA or instruction.
			.replace(/<(?![a-zA-Z\/!?])/g, '&lt;')
	);
}

// Escapes stray characters that would abort parsing ("invalid element name"),
// leaving real markup and CDATA payloads untouched.
function EscapeStrayXmlChars(xml: string): string {
	let result = '';
	let i = 0;

	while (i < xml.length) {
		const cdataStart = xml.indexOf(CDATA_OPEN, i);

		if (cdataStart === -1) {
			result += SanitizeXmlTextSegment(xml.slice(i));
			break;
		}

		result += SanitizeXmlTextSegment(xml.slice(i, cdataStart));

		const cdataContentEnd = xml.indexOf(CDATA_CLOSE, cdataStart + CDATA_OPEN.length);
		const cdataEndIndex = cdataContentEnd === -1 ? xml.length : cdataContentEnd + CDATA_CLOSE.length;

		result += xml.slice(cdataStart, cdataEndIndex);
		i = cdataEndIndex;
	}

	return result;
}

// The backend may hand the body over JSON-encoded (wrapped in quotes, with
// escaped quotes and newlines) and with junk before the first tag.
function NormalizeXmlString(raw: string): string {
	let value = (raw ?? '').trim().replace(/^﻿/, '');

	const hasWrappingQuotes = (value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"));

	if (hasWrappingQuotes) {
		try {
			value = JSON.parse(value);
		} catch {
			value = value.slice(1, -1);
		}
	}

	value = value.replace(/\\"/g, '"').replace(/\\n/g, '\n').replace(/\\r/g, '\r').trim();

	const firstTagIndex = value.indexOf('<');
	if (firstTagIndex > 0) {
		value = value.slice(firstTagIndex);
	}

	return EscapeStrayXmlChars(value);
}

function ParseNode(node: Element): XmlValue {
	const obj: Record<string, XmlValue> = {};

	if (node.attributes.length > 0) {
		const attributes: Record<string, string | null> = {};
		for (const attr of Array.from(node.attributes)) {
			attributes[attr.nodeName] = attr.nodeValue;
		}
		obj['@attributes'] = attributes;
	}

	for (const child of Array.from(node.childNodes)) {
		if (child.nodeType === Node.ELEMENT_NODE) {
			const name = child.nodeName;
			const childObj = ParseNode(child as Element);

			if (name in obj) {
				if (!Array.isArray(obj[name])) obj[name] = [obj[name]];
				obj[name].push(childObj);
			} else {
				obj[name] = childObj;
			}
		} else if (child.nodeType === Node.TEXT_NODE || child.nodeType === Node.CDATA_SECTION_NODE) {
			const text = (child.nodeValue ?? '').trim();
			if (text) obj['#text'] = text;
		}
	}

	const keys = Object.keys(obj);
	if (keys.length === 0) return null;
	if (keys.length === 1 && obj['#text'] !== undefined) return obj['#text'];

	return obj;
}

export function XmlToObject(xmlStr: string): XmlValue {
	const xmlDoc = new DOMParser().parseFromString(NormalizeXmlString(xmlStr), 'application/xml');

	const parseError = xmlDoc.querySelector('parsererror');
	if (parseError) {
		throw new Error(parseError.textContent || 'Invalid XML');
	}

	return ParseNode(xmlDoc.documentElement);
}

// XmlToObject returns a plain string for a simple text node, but an object when
// the node also carries attributes or children. This flattens both shapes so a
// feed's markup never reaches the rendering code as a non-string.
export function AsText(value: XmlValue): string {
	if (value == null) return '';
	if (typeof value === 'string') return value;
	if (typeof value === 'number' || typeof value === 'boolean') return String(value);
	if (Array.isArray(value)) return AsText(value[0]);
	if (typeof value === 'object') return AsText(value['#text']);

	return '';
}
