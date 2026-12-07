import { describe, expect, it } from 'vitest';
import {
  autoRecordMatchPatterns,
  autoRecordMatches,
  normalizeAutoRecord,
  parseSitePattern,
  siteEntryForUrl,
} from '../../src/shared/auto-record';
import type { AutoRecordSettings } from '../../src/shared/auto-record';
import { normalizeSettings } from '../../src/shared/settings';

const auto = (patch: Partial<AutoRecordSettings>): AutoRecordSettings => ({
  enabled: true,
  scope: 'sites',
  sites: [],
  exclude: [],
  ...patch,
});

describe('site filters', () => {
  it('parses hosts, wildcards and exact origins; rejects junk', () => {
    expect(parseSitePattern('Example.com')).toEqual({ host: 'example.com', subdomains: true });
    expect(parseSitePattern('*.example.com')).toEqual({ host: 'example.com', subdomains: true });
    expect(parseSitePattern('http://localhost:3000/path')).toEqual({
      host: 'localhost',
      subdomains: false,
      origin: 'http://localhost:3000',
    });
    expect(parseSitePattern('127.0.0.1')).toEqual({ host: '127.0.0.1', subdomains: false });
    expect(parseSitePattern('not a host')).toBeNull();
    expect(parseSitePattern('ftp://x.com')).toBeNull();
    expect(parseSitePattern('')).toBeNull();
  });

  it('a host covers its subdomains; an origin covers exactly that origin', () => {
    const s = auto({ sites: ['example.com', 'http://localhost:3000'] });
    expect(autoRecordMatches(s, 'https://example.com/a')).toBe(true);
    expect(autoRecordMatches(s, 'https://api.example.com/a')).toBe(true);
    expect(autoRecordMatches(s, 'https://badexample.com/')).toBe(false);
    expect(autoRecordMatches(s, 'http://localhost:3000/x')).toBe(true);
    expect(autoRecordMatches(s, 'http://localhost:3001/x')).toBe(false);
    expect(autoRecordMatches(s, 'https://localhost:3000/x')).toBe(false);
  });

  it('all-sites scope records everything except exclusions and non-http pages', () => {
    const s = auto({ scope: 'all', exclude: ['mail.google.com', 'http://localhost:9000'] });
    expect(autoRecordMatches(s, 'https://news.site/')).toBe(true);
    expect(autoRecordMatches(s, 'https://mail.google.com/inbox')).toBe(false);
    expect(autoRecordMatches(s, 'http://localhost:9000/')).toBe(false);
    expect(autoRecordMatches(s, 'http://localhost:9001/')).toBe(true);
    expect(autoRecordMatches(s, 'chrome://settings')).toBe(false);
    expect(autoRecordMatches({ ...s, enabled: false }, 'https://news.site/')).toBe(false);
  });

  it('builds registration patterns; only portless exclusions become excludeMatches', () => {
    expect(
      autoRecordMatchPatterns(
        auto({ sites: ['example.com', 'http://localhost:3000', '10.0.0.5'], exclude: ['ads.example.com'] }),
      ),
    ).toEqual({
      matches: ['*://*.example.com/*', 'http://localhost/*', '*://10.0.0.5/*'],
      excludeMatches: ['*://*.ads.example.com/*'],
    });
    expect(
      autoRecordMatchPatterns(auto({ scope: 'all', exclude: ['http://localhost:9000', 'https://bank.com'] })),
    ).toEqual({ matches: ['http://*/*', 'https://*/*'], excludeMatches: ['https://bank.com/*'] });
    expect(autoRecordMatchPatterns(auto({ enabled: false, sites: ['x.com'] })).matches).toEqual([]);
  });

  it('normalizes stored settings and is off by default', () => {
    expect(normalizeSettings({}).autoRecord).toEqual({
      enabled: false,
      scope: 'sites',
      sites: [],
      exclude: [],
    });
    expect(
      normalizeAutoRecord({
        enabled: true,
        scope: 'weird',
        sites: ['A.com', 'a.com', '???', 4],
        exclude: 'x',
      }),
    ).toEqual({ enabled: true, scope: 'sites', sites: ['a.com'], exclude: [] });
  });

  it('suggests a site filter for a page', () => {
    expect(siteEntryForUrl('https://Dev.Azure.com/org')).toBe('dev.azure.com');
    expect(siteEntryForUrl('http://localhost:5173/x')).toBe('http://localhost:5173');
    expect(siteEntryForUrl('chrome://settings')).toBeNull();
  });
});
