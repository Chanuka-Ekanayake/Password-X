// Pure URL/credential policy. No browser globals, no storage - unit-testable as is.

/**
 * Glob -> anchored RegExp. Only '*' is a wildcard; everything else is literal.
 * The anchors are a security control: without them 'https://a.com/*' would match
 * 'https://evil.com/?x=https://a.com/' and leak credentials to the attacker's page.
 */
export function globToRegExp(pattern) {
  const body = pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\\*/g, '.*');
  return new RegExp(`^${body}$`);
}

/** 'https://a.com/x?y' -> 'https://a.com/*' (origin keeps any explicit port). */
export function defaultPatternFor(url) {
  return `${new URL(url).origin}/*`;
}

/** Best enabled site for a URL: the one whose pattern is most specific, else null. */
export function matchSite(sites, url) {
  let best = null;
  let bestLen = -1;
  for (const site of sites) {
    if (site.enabled === false || !site.urlPattern) continue;
    let re;
    try {
      re = globToRegExp(site.urlPattern);
    } catch {
      continue; // a hand-edited pattern must not take the whole match down
    }
    if (!re.test(url)) continue;
    // Specificity = how much of the pattern is literal before the first wildcard.
    const len = site.urlPattern.split('*')[0].length;
    if (len > bestLen) {
      best = site;
      bestLen = len;
    }
  }
  return best;
}

/** Sorted copy: credentials that worked most recently first, then by priority. */
export function orderCredentials(credentials) {
  return [...credentials].sort((a, b) => (b.lastSuccessAt ?? 0) - (a.lastSuccessAt ?? 0) || (a.priority ?? 0) - (b.priority ?? 0));
}
