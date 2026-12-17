import fs from 'node:fs';
import path from 'node:path';
import { FIXTURES_DIR } from '../src/config.js';

fs.mkdirSync(FIXTURES_DIR, { recursive: true });
const source = path.join(FIXTURES_DIR, 'inaccessible-checkout.html');
if (fs.existsSync(source)) {
  console.log(`Fixture ready: ${source}`);
} else {
  console.log('Fixture is missing. Create fixtures/inaccessible-checkout.html.');
}
