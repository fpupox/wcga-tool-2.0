import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, ROOT } from '../src/config.js';
import { refreshAdaStandards } from '../src/ada-standards.js';

const source = path.join(DATA_DIR, 'ada-standards.json');
const targetDir = path.join(ROOT, 'resources');
const target = path.join(targetDir, 'ada-standards.json');

console.log('Importing the official U.S. Access Board ADA Standards…');
const status = await refreshAdaStandards();
fs.mkdirSync(targetDir, { recursive: true });
fs.copyFileSync(source, target);
console.log(`Bundled ${status.stats.sectionCount} sections across ${status.stats.chapterCount} chapters.`);
console.log(`Source: ${status.source.url}`);
console.log(`Seed: ${target}`);
