// Auto-record: start a session by itself on every page of the chosen sites, so
// browsing is captured without clicking Record on each tab. Off by default.

export type AutoRecordScope = 'all' | 'sites';

export interface AutoRecordSettings {
  enabled: boolean;
  /** 'all': every http(s) site except the excluded ones. 'sites': only the listed sites. */
  scope: AutoRecordScope;
  /** Site filters used when scope is 'sites'. */
  sites: string[];
  /** Site filters that are never auto-recorded (both scopes). */
  exclude: string[];
}

export const DEFAULT_AUTO_RECORD: AutoRecordSettings = {
  enabled: false,
  scope: 'sites',
  sites: [],
  exclude: [],
};

/**
 * One site filter.
 * - "example.com" or "*.example.com": that host and all of its subdomains, any scheme and port.
 * - "http://localhost:3000": exactly that origin.
 */
export interface SitePattern {
  host: string;
  /** Subdomains match as well (bare host or "*." form). */
  subdomains: boolean;
  /** Set only for the exact-origin form. */
  origin?: string;
}

const HOST_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;
const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;

const isIp = (host: string) => IPV4_RE.test(host) || host.startsWith('[');

export function parseSitePattern(input: string): SitePattern | null {
  const text = input.trim().toLowerCase();
  if (!text) return null;
  if (/^https?:\/\//.test(text)) {
    try {
      const u = new URL(text);
      return { host: u.hostname, subdomains: false, origin: u.origin };
    } catch {
      return null;
    }
  }
  const wildcard = text.startsWith('*.');
  const host = (wildcard ? text.slice(2) : text).replace(/\/+$/, '');
  if (IPV4_RE.test(host)) return { host, subdomains: false };
  if (!HOST_RE.test(host)) return null;
  return { host, subdomains: true };
}

export function siteMatches(pattern: SitePattern, url: URL): boolean {
  if (pattern.origin) return url.origin === pattern.origin;
  const host = url.hostname.toLowerCase();
  return host === pattern.host || (pattern.subdomains && host.endsWith(`.${pattern.host}`));
}

const patterns = (list: string[]) => list.map(parseSitePattern).filter((p): p is SitePattern => !!p);

/** Whether a page at this URL should be recorded automatically. */
export function autoRecordMatches(settings: AutoRecordSettings, url: string | undefined): boolean {
  if (!settings.enabled || !url) return false;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  if (patterns(settings.exclude).some((p) => siteMatches(p, u))) return false;
  if (settings.scope === 'all') return true;
  return patterns(settings.sites).some((p) => siteMatches(p, u));
}

/** Chrome match patterns for one site filter (they have no port, so a port-specific filter covers the host). */
export function sitePatternToMatches(pattern: SitePattern): string[] {
  if (pattern.origin) {
    const u = new URL(pattern.origin);
    return [`${u.protocol}//${u.hostname}/*`];
  }
  const host = pattern.subdomains && !isIp(pattern.host) ? `*.${pattern.host}` : pattern.host;
  return [`*://${host}/*`];
}

export const ALL_SITES_MATCHES = ['http://*/*', 'https://*/*'];

/**
 * Where the recorder must be registered for auto-record, and the host
 * permissions that needs. `excludeMatches` only holds filters Chrome can express
 * exactly (no port); the worker still checks every page against all filters.
 */
export function autoRecordMatchPatterns(settings: AutoRecordSettings): {
  matches: string[];
  excludeMatches: string[];
} {
  if (!settings.enabled) return { matches: [], excludeMatches: [] };
  const matches =
    settings.scope === 'all'
      ? ALL_SITES_MATCHES
      : [...new Set(patterns(settings.sites).flatMap(sitePatternToMatches))];
  const excludeMatches = [
    ...new Set(
      patterns(settings.exclude)
        .filter((p) => !p.origin || new URL(p.origin).port === '')
        .flatMap(sitePatternToMatches),
    ),
  ];
  return { matches, excludeMatches };
}

/**
 * The site filter for a page: the exact origin when the URL has a port
 * (a local dev server), otherwise the host with its subdomains.
 */
export function siteEntryForUrl(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u.port ? u.origin : u.hostname.toLowerCase();
  } catch {
    return null;
  }
}

/** Coerces stored or user-provided auto-record settings. */
export function normalizeAutoRecord(raw: unknown): AutoRecordSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const list = (v: unknown) =>
    Array.isArray(v)
      ? [
          ...new Set(
            v
              .filter((s): s is string => typeof s === 'string')
              .map((s) => s.trim().toLowerCase())
              .filter((s) => !!parseSitePattern(s)),
          ),
        ].slice(0, 200)
      : [];
  return {
    enabled: typeof r.enabled === 'boolean' ? r.enabled : DEFAULT_AUTO_RECORD.enabled,
    scope: r.scope === 'all' || r.scope === 'sites' ? r.scope : DEFAULT_AUTO_RECORD.scope,
    sites: list(r.sites),
    exclude: list(r.exclude),
  };
}
