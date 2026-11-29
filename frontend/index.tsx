import { definePlugin, IconsModule, Millennium } from '@steambrew/client';
import { SettingsContent } from './components/SettingsContent';
import { EnsureRSSSpawned, OnWindowCreated } from './injection/news';
import { Log } from './services/backend';
import { reloadSettings } from './services/settings';

let windowHookRegistered = false;

export default definePlugin(() => {
	reloadSettings();

	// This entry point may run many times; register the window hook only once,
	// but re-verify the injected news and button on every call.
	if (!windowHookRegistered) {
		windowHookRegistered = true;
		Log('Plugin loaded');
		Millennium.AddWindowCreateHook?.(OnWindowCreated);
	}

	EnsureRSSSpawned('definePlugin');

	return {
		title: 'RSS feed in Whats New',
		icon: <IconsModule.Settings />,
		content: <SettingsContent />,
	};
});
