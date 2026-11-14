'use strict';
// Posts a folder of slide images to TikTok as a photo slideshow through Upload-Post (@countreesorg).
//   UPLOAD_POST_API_KEY=... node post-to-tiktok.js <folder> [--at 2026-11-05T17:00:00]   (--at = UK wall time, schedules instead of posting now)
// The folder holds slide-*.jpg (or .png) and a caption.txt: first line is the title, the rest (after a blank line) is the description.
const { uploadPhotos } = require('./output/upload-post');

const args = process.argv.slice(2);
const dir = args.find(a => !a.startsWith('--') && args[args.indexOf(a) - 1] !== '--at');
const at = args.includes('--at') ? args[args.indexOf('--at') + 1] : null;
if (!dir) { console.error('usage: node post-to-tiktok.js <folder> [--at YYYY-MM-DDTHH:mm:ss]'); process.exit(1); }

uploadPhotos(dir, { scheduledDate: at, timezone: 'Europe/London' }).then(r => {
  console.log(`${at ? 'scheduling' : 'posting'} ${r.count} images: "${r.title}"`);
  console.log(r.status, JSON.stringify(r.body));
  if (!r.ok) process.exitCode = 1;
}).catch(e => { console.error(e.message); process.exitCode = 1; });
