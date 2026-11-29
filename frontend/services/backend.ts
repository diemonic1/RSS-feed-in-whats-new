import { callable } from '@steambrew/client';

const getUrlData = callable<[{ url: string }], string>('get_url_data');
const printLog = callable<[{ text: string }], string>('print_log');

export function Log(text: string): void {
	printLog({ text }).catch(() => {
		// Logging must never break the caller.
	});
}

// Resolves to the response body, or null when the backend returned nothing usable.
export async function FetchUrl(url: string): Promise<string | null> {
	const body = await getUrlData({ url });
	return typeof body === 'string' && body.trim() !== '' ? body : null;
}
