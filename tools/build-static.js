#!/usr/bin/env node
/* Đóng gói giao diện thành MỘT tệp HTML tĩnh để chạy ngoài Apps Script (Vercel).
 *   node tools/build-static.js <URL Web App /exec> [tệp đầu ra] [--same-origin]
 *   --same-origin: gọi /api/verify-file cùng tên miền (dùng khi tệp nằm trong chính dự án Vercel).
 * Mặc định ghi dist/index.html.                                                           */
const fs = require('fs'), path = require('path');
const args = process.argv.slice(2).filter(a => !a.startsWith('--'));
const sameOrigin = process.argv.includes('--same-origin');
const url = args[0];
if (!url || !/^https:\/\/script\.google\.com\/.+\/exec$/.test(url)) {
  console.error('Cách dùng: node tools/build-static.js <URL Web App https://script.google.com/macros/s/.../exec> [tệp đầu ra] [--same-origin]'); process.exit(1);
}
const src = path.join(__dirname, '..', 'gas');
const out = path.resolve(args[1] || path.join(__dirname, '..', 'dist', 'index.html'));
let html = fs.readFileSync(path.join(src, 'index.html'), 'utf8');
html = html.replace(/<\?!=\s*include\('(\w+)'\);\s*\?>/g, (_, n) => fs.readFileSync(path.join(src, n + '.html'), 'utf8'));
html = html.replace("const API_URL = '';", 'const API_URL = ' + JSON.stringify(url) + ';');
if (sameOrigin) html = html.replace("const VERIFY_URL = 'https://pms-esign.vercel.app/api/verify-file';", "const VERIFY_URL = '/api/verify-file';");
html = html.replace('<base target="_top">', '');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, html);
console.log('Đã tạo ' + out + ' (' + Math.round(html.length / 1024) + ' KB)');
