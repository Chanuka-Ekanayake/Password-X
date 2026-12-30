// Pure URL/credential policy. No browser globals, no storage - unit-testable as is.

/**
 * Glob -> anchored RegExp. Only '*' is a wildcard; everything else is literal.
 * The anchors are a security control: without them 'https://a.com/*' would match
 * 'https://evil.com/?x=https://a.com/' and leak credentials to the attacker's page.
 */
export function globToRegExp(pattern) {
  const body = pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\\*/g, '.*');
  // Case-insensitive: hosts are case-insensitive and URL() lower-cases them, so a
  // hand-typed 'http://MyServer/*' would otherwise never match anything.
  return new RegExp(`^${body}$`, 'i');
}

/** 'https://a.com/x?y' -> 'https://a.com/*' (origin keeps any explicit port). */
export function defaultPatternFor(url) {
  return `${new URL(url).origin}/*`;
}

/**
 * The best enabled match for a URL (most literal text before the first wildcard,
 * first stored on a tie) plus every other site with that exact pattern. More than
 * one is the same address stored as several instances - e.g. one app server pointed
 * at different databases - and the one picked most recently comes first.
 */
export function matchSites(sites, url) {
  const hits = [];
  for (const site of sites) {
    if (site.enabled === false || !site.urlPattern) continue;
    let re;
    try {
      re = globToRegExp(site.urlPattern);
    } catch {
      continue; // a hand-edited pattern must not take the whole match down
    }
    if (re.test(url)) hits.push({ site, len: site.urlPattern.split('*')[0].length });
  }
  if (!hits.length) return [];
  // Most specific, first stored on a tie - then its instances: the same pattern
  // saved again. A different pattern that merely ties on length is not an instance.
  const best = hits.reduce((a, b) => (b.len > a.len ? b : a));
  const key = best.site.urlPattern.toLowerCase();
  return hits
    .filter((h) => h.site.urlPattern.toLowerCase() === key)
    .sort((a, b) => (b.site.pickedAt ?? 0) - (a.site.pickedAt ?? 0))
    .map((h) => h.site);
}

/** Best enabled site for a URL, else null. */
export function matchSite(sites, url) {
  return matchSites(sites, url)[0] ?? null;
}

/** Sorted copy: credentials that worked most recently first, then by priority. */
export function orderCredentials(credentials) {
  return [...credentials].sort((a, b) => (b.lastSuccessAt ?? 0) - (a.lastSuccessAt ?? 0) || (a.priority ?? 0) - (b.priority ?? 0));
}
