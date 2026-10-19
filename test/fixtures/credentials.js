// The one definition of "valid" for every fixture page and every E2E test.
// Imported as an ES module by the fixture pages (served over http) and by node.
export const GOOD = Object.freeze({ username: 'good@test.local', password: 'correct-horse' });

// Three distinct wrong pairs, for failover chains. None of them is ever accepted.
export const BAD = Object.freeze([
  Object.freeze({ username: 'wrong1@test.local', password: 'nope-one' }),
  Object.freeze({ username: 'wrong2@test.local', password: 'nope-two' }),
  Object.freeze({ username: 'wrong3@test.local', password: 'nope-three' }),
]);

// Matches AP_DEFAULTS.settings.errorPatterns ('invalid (username|password|...)').
export const ERROR_TEXT = 'Invalid username or password';

export function accepts(username, password) {
  return username === GOOD.username && password === GOOD.password;
}
