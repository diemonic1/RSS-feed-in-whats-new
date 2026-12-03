import { DialogButton, DropdownItem, Field, PanelSection, TextField, Toggle } from '@steambrew/client';
import { ChangeEvent, useState } from 'react';
import { RerenderNews } from '../injection/news';
import { GetLanguageOptions, Localize } from '../services/localization';
import { getSettings, PluginSettings, RssSourceEntry, updateSettings } from '../services/settings';

interface Option {
	data: string;
	label: string;
}

const RSS_PRESETS: Option[] = [
	{ data: 'http://feeds.feedburner.com/ign/games-all', label: 'English (ign) - http://feeds.feedburner.com/ign/games-all' },
	{ data: 'https://kotaku.com/rss', label: 'English (kotaku) - https://kotaku.com/rss' },
	{ data: 'https://www.playground.ru/rss/news.xml', label: 'Русский (playground) - https://www.playground.ru/rss/news.xml' },
	{ data: 'https://rss.stopgame.ru/rss_news.xml', label: 'Русский (stopgame) - https://rss.stopgame.ru/rss_news.xml' },
	{ data: 'https://www.gamestar.de/news/rss/news.rss', label: 'Deutsch (gamestar) - https://www.gamestar.de/news/rss/news.rss' },
	{ data: 'https://de.ign.com/feed.xml', label: 'Deutsch (ign) - https://de.ign.com/feed.xml' },
	{ data: 'https://www.gameblog.fr/rssmap/rss_all.xml', label: 'Français (gameblog) - https://www.gameblog.fr/rssmap/rss_all.xml' },
	{ data: 'https://fr.ign.com/news.xml', label: 'Français (ign) - https://fr.ign.com/news.xml' },
	{ data: 'https://it.ign.com/news.xml', label: 'Italian (ign) - https://it.ign.com/news.xml' },
	{ data: 'https://br.ign.com/news.xml', label: 'Português (ign) - https://br.ign.com/news.xml' },
	{ data: 'https://jp.ign.com/news.xml', label: '日本語 (ign) - https://jp.ign.com/news.xml' },
	{ data: 'https://kr.ign.com/news.xml', label: '한국어 (ign) - https://kr.ign.com/news.xml' },
	{ data: 'https://nl.ign.com/news.xml', label: 'Nederlands (ign) - https://nl.ign.com/news.xml' },
];

const OTHER_RSS_OPTION = 'other';

type NumericKey = 'newsCount' | 'alternateEveryNblocks' | 'newsBlocksRange' | 'images_height' | 'scroll_speed';
type BooleanKey = 'override_base_text' | 'highlite_english_letters' | 'highlite_numbers' | 'highlite_quotes';
type ColorKey = 'override_base_text_color' | 'highlite_english_letters_color' | 'highlite_numbers_color' | 'highlite_quotes_color';

// Settings that only the auto scroll reads live - no re-render needed.
const LIVE_KEYS: ReadonlyArray<keyof PluginSettings> = ['scroll_speed', 'disable_news_section'];

function NewSourceId(): string {
	return Date.now().toString(36) + Math.random().toString(36).slice(2);
}

interface DropdownProps {
	options: Option[];
	selected: string;
	bottomSeparator: 'standard' | 'none';
	onChange: (value: string) => void;
}

const OptionDropdown = ({ options, selected, bottomSeparator, onChange }: DropdownProps) => {
	const option = options.find((o) => o.data === selected) ?? options[0];

	return (
		<DropdownItem
			label={option.label}
			bottomSeparator={bottomSeparator}
			rgOptions={options}
			selectedOption={option}
			menuLabel={option.label}
			strDefaultLabel={option.label}
			onChange={(picked) => onChange(String(picked.data))}
		/>
	);
};

interface NumericSettingProps {
	language: string;
	locKey: string;
	value: number;
	min: number;
	max: number;
	showValueInTitle?: boolean;
	onCommit: (value: number) => void;
}

// Keeps the raw text while typing; only values inside [min, max] are saved.
const NumericSetting = ({ language, locKey, value, min, max, showValueInTitle = true, onCommit }: NumericSettingProps) => {
	const [text, setText] = useState(String(value));
	const title = Localize(language, locKey);

	const onChange = (e: ChangeEvent<HTMLInputElement>) => {
		const raw = e.target.value;
		setText(raw);

		const parsed = parseInt(raw, 10);
		if (!Number.isNaN(parsed) && parsed >= min && parsed <= max) {
			onCommit(parsed);
		}
	};

	return (
		<PanelSection title={showValueInTitle ? `${title}: ${text}` : title}>
			<TextField
				description={Localize(language, `${locKey}Description`)}
				mustBeNumeric={true}
				rangeMin={min}
				rangeMax={max}
				value={text}
				onChange={onChange}
			/>
		</PanelSection>
	);
};

interface ToggleColorSettingProps {
	language: string;
	locKey: string;
	enabled: boolean;
	color: string;
	onToggle: (enabled: boolean) => void;
	onColor: (color: string) => void;
}

const ToggleColorSetting = ({ language, locKey, enabled, color, onToggle, onColor }: ToggleColorSettingProps) => (
	<PanelSection title={Localize(language, locKey)}>
		<Field label={Localize(language, locKey)} description={Localize(language, `${locKey}Description`)} bottomSeparator="standard">
			<Toggle value={enabled} onChange={onToggle} />
		</Field>
		<br />
		<TextField label={Localize(language, `${locKey}Color`)} value={color} onChange={(e) => onColor(e.target.value)} />
	</PanelSection>
);

export const SettingsContent = () => {
	const [settings, setSettings] = useState<PluginSettings>(() => ({ ...getSettings() }));
	const { language } = settings;

	const update = (patch: Partial<PluginSettings>) => {
		setSettings((prev) => ({ ...prev, ...patch }));
		updateSettings(patch);

		const needsRerender = (Object.keys(patch) as (keyof PluginSettings)[]).some((key) => !LIVE_KEYS.includes(key));
		if (needsRerender) RerenderNews();
	};

	const setNumber = (key: NumericKey) => (value: number) => update({ [key]: value });
	const setBoolean = (key: BooleanKey) => (value: boolean) => update({ [key]: value });
	const setColor = (key: ColorKey) => (value: string) => update({ [key]: value });

	const updateSources = (sources: RssSourceEntry[]) => update({ extra_rss_sources: sources });
	const patchSource = (id: string, patch: Partial<RssSourceEntry>) =>
		updateSources(settings.extra_rss_sources.map((source) => (source.id === id ? { ...source, ...patch } : source)));

	const rssOptions: Option[] = [...RSS_PRESETS, { data: OTHER_RSS_OPTION, label: Localize(language, 'Other') }];

	const toggleColorSettings: { locKey: string; flag: BooleanKey; color: ColorKey }[] = [
		{ locKey: 'OverrideBaseTextColor', flag: 'override_base_text', color: 'override_base_text_color' },
		{ locKey: 'HighliteEnglishLetters', flag: 'highlite_english_letters', color: 'highlite_english_letters_color' },
		{ locKey: 'HighliteNumbers', flag: 'highlite_numbers', color: 'highlite_numbers_color' },
		{ locKey: 'HighliteQuotes', flag: 'highlite_quotes', color: 'highlite_quotes_color' },
	];

	return (
		<>
			<PanelSection title={Localize(language, 'LanguageOfPlugin')}>
				<OptionDropdown options={GetLanguageOptions()} selected={language} bottomSeparator="standard" onChange={(value) => update({ language: value })} />
			</PanelSection>

			<PanelSection title={Localize(language, 'DisableNewsSection')}>
				<Field label={Localize(language, 'DisableNewsSection')} description={Localize(language, 'DisableNewsSectionDescription')} bottomSeparator="standard">
					<Toggle value={settings.disable_news_section} onChange={(value) => update({ disable_news_section: value })} />
				</Field>
			</PanelSection>

			<NumericSetting language={language} locKey="NewsCount" value={settings.newsCount} min={1} max={20} onCommit={setNumber('newsCount')} />
			<NumericSetting
				language={language}
				locKey="AlternateEveryNBlocks"
				value={settings.alternateEveryNblocks}
				min={0}
				max={10}
				onCommit={setNumber('alternateEveryNblocks')}
			/>
			<NumericSetting language={language} locKey="NewsBlocksRange" value={settings.newsBlocksRange} min={1} max={20} onCommit={setNumber('newsBlocksRange')} />

			<br />

			{toggleColorSettings.map(({ locKey, flag, color }) => (
				<ToggleColorSetting
					key={locKey}
					language={language}
					locKey={locKey}
					enabled={settings[flag]}
					color={settings[color]}
					onToggle={setBoolean(flag)}
					onColor={setColor(color)}
				/>
			))}

			<NumericSetting
				language={language}
				locKey="ImagesHeight"
				value={settings.images_height}
				min={1}
				max={300}
				showValueInTitle={false}
				onCommit={setNumber('images_height')}
			/>
			<NumericSetting language={language} locKey="ScrollSpeed" value={settings.scroll_speed} min={0} max={10} onCommit={setNumber('scroll_speed')} />

			<PanelSection title={Localize(language, 'RSSFeedLink')}>
				<p>{Localize(language, 'RSSFeedLinkDescription')}</p>
				<OptionDropdown options={rssOptions} selected={settings.rss_link} bottomSeparator="standard" onChange={(value) => update({ rss_link: value })} />
			</PanelSection>

			{settings.rss_link === OTHER_RSS_OPTION && (
				<>
					<p>{Localize(language, 'CustomRSSLinkDescription')}</p>
					<TextField label={Localize(language, 'CustomRSSLink')} value={settings.custom_rss_link} onChange={(e) => update({ custom_rss_link: e.target.value })} />
				</>
			)}

			{settings.extra_rss_sources.map((source, index) => (
				<PanelSection key={source.id} title={`${Localize(language, 'AdditionalRssSources')} #${index + 1}`}>
					<OptionDropdown options={rssOptions} selected={source.value} bottomSeparator="none" onChange={(value) => patchSource(source.id, { value })} />
					{source.value === OTHER_RSS_OPTION && (
						<TextField
							label={Localize(language, 'CustomRSSLink')}
							value={source.custom_value}
							onChange={(e) => patchSource(source.id, { custom_value: e.target.value })}
						/>
					)}
					<DialogButton onClick={() => updateSources(settings.extra_rss_sources.filter((s) => s.id !== source.id))}>
						{Localize(language, 'RemoveRssSource')}
					</DialogButton>
				</PanelSection>
			))}

			<PanelSection title={settings.extra_rss_sources.length === 0 ? Localize(language, 'AdditionalRssSources') : undefined}>
				<DialogButton
					onClick={() =>
						updateSources([...settings.extra_rss_sources, { id: NewSourceId(), value: RSS_PRESETS[0].data, custom_value: RSS_PRESETS[0].data }])
					}
				>
					{Localize(language, 'AddRssSource')}
				</DialogButton>
			</PanelSection>
		</>
	);
};
