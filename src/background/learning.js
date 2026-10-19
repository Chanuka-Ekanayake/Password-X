// What a hand-typed login means for the stored site. Pure; the caller persists.

const normalise = (u) => (u ?? '').trim().toLowerCase();

/**
 * @param {{credentials?: Array<{id: string, username: string, password: string}>}} site
 * @param {{username?: string, password?: string}} submitted
 * @returns {{kind:'none'} | {kind:'add', credential:{username: string, password: string}}
 *   | {kind:'update', credentialId: string, previousPassword: string, username: string}}
 */
export function diffCredentials(site, submitted) {
  const username = (submitted?.username ?? '').trim();
  // Passwords are compared and stored verbatim - trailing spaces can be real.
  const password = submitted?.password ?? '';
  if (!username || !password) return { kind: 'none' };

  const existing = (site?.credentials ?? []).find((c) => normalise(c.username) === normalise(username));
  if (!existing) return { kind: 'add', credential: { username, password } };
  if (existing.password === password) return { kind: 'none' };
  return { kind: 'update', credentialId: existing.id, previousPassword: existing.password, username };
}
