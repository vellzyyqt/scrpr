import { spawn } from 'node:child_process';
import { statSync, writeFileSync } from 'node:fs';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const MIRRORS = ['https://redlib.hbubli.cc', 'https://redlib.tiekoetter.com', 'https://redlib.privadency.com', 'https://redlib.utilibre.org', 'https://safereddit.com'];

let input = '', out = '', info = false;
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--out') out = argv[++i];
  else if (argv[i] === '--info') info = true;
  else if (!argv[i].startsWith('--') && !input) input = argv[i];
}

const decode = (s) => s.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&');

function parse(raw) {
  if (!raw) throw new Error('usage: reddit <url | id> [--out file] [--info]');
  const s = raw.trim();
  let m = s.match(/\/comments\/([a-z0-9]+)/i);
  if (m) return { id: m[1] };
  m = s.match(/\/(r\/[^/]+)\/s\/([A-Za-z0-9]+)/);
  if (m) return { sub: m[1], share: m[2] };
  m = s.match(/redd\.it\/([a-z0-9]+)/i) || s.match(/^([a-z0-9]{5,8})$/i);
  if (m) return { id: m[1] };
  throw new Error(`bad reddit url/id: ${raw}`);
}

async function resolveShare(sub, code) {
  const pick = (t) => t.match(/comments\/([a-z0-9]+)/i)?.[1];
  try {
    const r = await fetch(`https://www.reddit.com/${sub}/s/${code}`, { headers: { 'user-agent': UA } });
    const id = pick(r.url) || (r.ok ? pick(await r.text()) : null);
    if (id) return id;
  } catch {}
  for (const m of MIRRORS) {
    try {
      const r = await fetch(`${m}/${sub}/s/${code}`, { headers: { 'user-agent': UA } });
      if (!r.ok) continue;
      const id = pick(r.url) || pick(await r.text());
      if (id) return id;
    } catch {}
  }
  throw new Error('could not resolve share link');
}

async function meta(id) {
  try {
    const r = await fetch(`https://www.reddit.com/comments/${id}.json?raw_json=1`, { headers: { 'user-agent': UA } });
    if (r.ok) {
      const p = (await r.json())[0].data.children[0].data;
      const v = p.secure_media?.reddit_video || p.media?.reddit_video;
      return {
        id, title: p.title, author: p.author, sub: p.subreddit,
        score: p.score, comments: p.num_comments,
        kind: v ? 'video' : p.is_gallery ? 'gallery' : 'image',
        duration: v?.duration ?? null,
        res: v ? `${v.width}x${v.height}` : null,
        url: v ? decode(v.hls_url) : null,
        img: v ? null : p.is_gallery ? null : decode(p.url_overridden_by_dest || p.url),
      };
    }
  } catch {}
  for (const m of MIRRORS) {
    try {
      const r = await fetch(`${m}/comments/${id}/`, { headers: { 'user-agent': UA } });
      if (!r.ok) continue;
      const t = await r.text();
      const grab = (re) => t.match(re)?.[1] || null;
      const title = grab(/property="og:title" content="([^"]+?) - r\//);
      if (!title) continue;
      const hash = grab(/og:video" content="[^"]*?(?:v\.redd\.it\/|\/packaged\/)([a-z0-9]+)/);
      const img = hash ? null : grab(/og:image" content="([^"]+)"/);
      return {
        id, title: decode(title), author: grab(/property="author" content="u\/([^"]+)"/),
        sub: grab(/og:url" content="\/r\/([^/]+)\//),
        kind: hash ? 'video' : 'image',
        url: hash ? `https://v.redd.it/${hash}/HLSPlaylist.m3u8` : null,
        img: img ? decode(img.startsWith('http') ? img : m + img) : null,
      };
    } catch {}
  }
  throw new Error(`no metadata for ${id}`);
}

function run(cmd, args) {
  return new Promise((res, rej) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (c) => { err += c; });
    p.on('close', (code) => code === 0 ? res() : rej(new Error(`${cmd} exited ${code}: ${err.slice(-300)}`)));
  });
}

async function main() {
  const t = parse(input);
  const id = t.id || await resolveShare(t.sub, t.share);
  const m = await meta(id);
  if (info) { console.log(JSON.stringify(m, null, 2)); process.exit(0); }
  if (m.kind === 'gallery') throw new Error(`gallery post (${id}): not handled`);

  const file = out || `${(m.title || id).replace(/[^\w\-. ]+/g, '').trim().slice(0, 80) || id}.${m.kind === 'video' ? 'mp4' : 'jpg'}`;
  if (m.kind === 'video') {
    await run('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', '-user_agent', UA, '-i', m.url, '-c', 'copy', '-movflags', '+faststart', file]);
  } else {
    const r = await fetch(m.img, { headers: { 'user-agent': UA } });
    if (!r.ok) throw new Error(`image fetch -> HTTP ${r.status}`);
    writeFileSync(file, Buffer.from(await r.arrayBuffer()));
  }

  console.log(JSON.stringify({ ...m, file, bytes: statSync(file).size }, null, 2));
  process.exit(0);
}

main().catch((e) => { console.error('error:', e.message); process.exit(1); });
