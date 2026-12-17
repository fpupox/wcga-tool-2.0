import * as A from '@assistant-ui/react';
import fs from 'node:fs';
console.log(Object.keys(A).filter((key) => /Thread|Message|Composer|Assistant|Local|ActionBar|Aui|useLocal/.test(key)).sort().join('\n'));
const pkg = JSON.parse(fs.readFileSync('node_modules/@assistant-ui/react/package.json', 'utf8'));
console.log('version', pkg.version);
