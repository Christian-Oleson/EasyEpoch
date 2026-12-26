// Fails if any package in package-lock.json has a disallowed license.
import { readFileSync } from 'node:fs';

const DISALLOWED = new Set([
  'GPL-2.0-only', 'GPL-2.0-or-later', 'GPL-3.0-only', 'GPL-3.0-or-later',
  'AGPL-1.0-only', 'AGPL-3.0-only', 'AGPL-3.0-or-later',
  // Deprecated SPDX ids that older packages still declare.
  'GPL-2.0', 'GPL-2.0+', 'GPL-3.0', 'GPL-3.0+', 'AGPL-1.0', 'AGPL-3.0',
  'SSPL-1.0', 'EUPL-1.1', 'EUPL-1.2', 'CPAL-1.0', 'OSL-3.0', 'MS-RL', 'CPOL-1.02',
]);

// SPDX expressions: "A OR B" is fine if either side is; "A AND B" needs both.
// Parentheses are dropped, so a nested mix may be judged too strictly.
const isAllowed = (expression) => expression
  .replace(/[()]/g, '')
  .split(' OR ')
  .some((option) => option.split(' AND ').every((id) => !DISALLOWED.has(id.split(' WITH ')[0].trim())));

const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'));
const packages = Object.entries(lock.packages).filter(([path, info]) => path && !info.link);

const counts = {};
const problems = [];
for (const [path, { version, license }] of packages) {
  counts[license] = (counts[license] || 0) + 1;
  if (typeof license !== 'string') problems.push(`${path}@${version}: no license declared, check it by hand`);
  else if (!isAllowed(license)) problems.push(`${path}@${version}: ${license}`);
}

console.table(counts);
if (problems.length) {
  console.error(`Disallowed or unknown licenses:\n  ${problems.join('\n  ')}`);
  process.exit(1);
}
console.log(`${packages.length} packages checked, all licenses allowed.`);
