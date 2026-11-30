export type ReaderTheme = 'paper' | 'parchment' | 'sage' | 'slate' | 'charcoal';
export type ReaderFontFamily = 'serif' | 'kaiti' | 'heiti' | 'system';
export type ReaderPageMode = 'scroll' | 'paginated';

export interface ReaderPreferences {
  theme: ReaderTheme;
  fontFamily: ReaderFontFamily;
  fontSize: number;
  lineHeight: number;
  paragraphSpacing: number;
  columnWidth: number;
  firstLineIndent: boolean;
  pageMode: ReaderPageMode;
}

export const DEFAULT_READER_PREFS: ReaderPreferences = {
  theme: 'paper',
  fontFamily: 'serif',
  fontSize: 19,
  lineHeight: 2.0,
  paragraphSpacing: 1.35,
  columnWidth: 680,
  firstLineIndent: true,
  pageMode: 'scroll',
};

export const READER_FONT_STACKS: Record<ReaderFontFamily, string> = {
  serif: "'Songti SC', 'Noto Serif SC', 'STSong', 'Source Han Serif SC', Georgia, serif",
  kaiti: "'Kaiti SC', 'STKaiti', 'KaiTi', 'LXGW WenKai', 'Songti SC', serif",
  heiti: "'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', -apple-system, sans-serif",
  system: "-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Helvetica Neue', sans-serif",
};

const STORAGE_KEY = 'sc_reader_prefs_v2';

export function loadReaderPreferences(): ReaderPreferences {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<ReaderPreferences>;
      return {
        ...DEFAULT_READER_PREFS,
        ...parsed,
        fontSize: Math.min(28, Math.max(14, Number(parsed.fontSize) || DEFAULT_READER_PREFS.fontSize)),
      };
    }

    // Seamless migration from legacy sc_theme / sc_font_size
    const legacyThemeRaw = window.localStorage.getItem('sc_theme');
    const legacySizeRaw = window.localStorage.getItem('sc_font_size');
    const legacyTheme = legacyThemeRaw ? (JSON.parse(legacyThemeRaw) as ReaderTheme) : undefined;
    const legacySize = legacySizeRaw ? Number(JSON.parse(legacySizeRaw)) : undefined;
    return {
      ...DEFAULT_READER_PREFS,
      ...(legacyTheme ? { theme: legacyTheme } : {}),
      ...(legacySize && !Number.isNaN(legacySize)
        ? { fontSize: Math.min(28, Math.max(14, legacySize)) }
        : {}),
    };
  } catch {
    return { ...DEFAULT_READER_PREFS };
  }
}

export function saveReaderPreferences(prefs: ReaderPreferences): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore private-mode storage quota issues
  }
}
