// Sets the admin panel password. Stores only a salted scrypt hash in data/admin.json.
//   npm run admin-password -- "new password"        (or: ADMIN_PASSWORD=... npm run admin-password)
// Restart the node afterwards so old sessions end.
import { writeFileSync, mkdirSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashPassword } from '../node/admin.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dir = resolve(root, process.env.DATA_DIR || 'data');
const password = process.argv[2] || process.env.ADMIN_PASSWORD;
if (!password || password.length < 8) { console.error('Give a password of at least 8 characters:  npm run admin-password -- "your password"'); process.exit(1); }
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, 'admin.json'), JSON.stringify(hashPassword(password), null, 2));
console.log(`Admin password saved as a scrypt hash in ${join(dir, 'admin.json')}. Restart the node.`);
