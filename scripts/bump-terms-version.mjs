#!/usr/bin/env node
// Publish step for new Terms: bump TERMS_VERSION, the /terms "Last updated" date
// and the homepage clickwrap button together, in one command.
//
//   node scripts/bump-terms-version.mjs 2026-12-20            (dry run: shows the edits)
//   node scripts/bump-terms-version.mjs 2026-12-20 --write    (writes the three files)
//   add --privacy to also set the /privacy "Last updated" date to the same day.
//
// Then run npm test (test/terms-acceptance.test.js checks that all three match) and deploy.
// Every acceptance row records the version in effect, so keys created under the old
// version keep their old record; the API asks stale clients to send the new version.
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];

export function longDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) throw new Error('date must be YYYY-MM-DD');
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) throw new Error('bad date ' + iso);
  return MONTHS[month - 1] + ' ' + day + ', ' + m[1];
}

/** Pure function: takes the three file texts and returns the bumped texts. */
export function bumpTermsVersion({ terms, site, home }, iso, { privacy = false } = {}) {
  const long = longDate(iso);
  const rep = (text, re, to, label) => {
    if (!re.test(text)) throw new Error('could not find ' + label);
    return text.replace(re, to);
  };
  const out = {
    terms: rep(terms, /export const TERMS_VERSION = '\d{4}-\d{2}-\d{2}';/, "export const TERMS_VERSION = '" + iso + "';", 'TERMS_VERSION in src/terms.js'),
    site: rep(site, /Last updated \w+ \d{1,2}, \d{4}\. These terms/, 'Last updated ' + long + '. These terms', 'the /terms date in src/site.js'),
    home: rep(home, /data-terms-version="\d{4}-\d{2}-\d{2}"/, 'data-terms-version="' + iso + '"', 'data-terms-version in public/index.html'),
  };
  if (privacy) out.site = rep(out.site, /Last updated \w+ \d{1,2}, \d{4}\. ZapToll is a prepaid/, 'Last updated ' + long + '. ZapToll is a prepaid', 'the /privacy date in src/site.js');
  return out;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const iso = process.argv[2];
  const write = process.argv.includes('--write');
  const files = { terms: 'src/terms.js', site: 'src/site.js', home: 'public/index.html' };
  const before = Object.fromEntries(Object.entries(files).map(([k, f]) => [k, readFileSync(path.join(root, f), 'utf8')]));
  const after = bumpTermsVersion(before, iso, { privacy: process.argv.includes('--privacy') });
  for (const [k, f] of Object.entries(files)) {
    const changed = before[k] !== after[k];
    console.log((changed ? 'change ' : 'same   ') + f);
    if (write && changed) writeFileSync(path.join(root, f), after[k]);
  }
  console.log(write ? 'Written. Now run npm test, then deploy.' : 'Dry run only. Add --write to apply.');
}
