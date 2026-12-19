import { writeFileSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

let input = '', out = '', info = false;
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--out') out = argv[++i];
  else if (argv[i] === '--info') info = true;
  else if (!argv[i].startsWith('--') && !input) input = argv[i];
}

const decode = (s) => s.replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

function meta(html, prop) {
  const tag = html.match(new RegExp(`<meta[^>]+(?:property|name)="${prop}"[^>]*>`))?.[0];
  const v = tag?.match(/content="([^"]*)"/)?.[1];
  return v ? decode(v) : null;
}

async function resolve(raw) {
  const s = raw.trim();
  if (/^\d{6,25}$/.test(s)) return s;
  const short = s.match(/pin\.it\/([A-Za-z0-9]+)/);
  if (short) {
    const r = await fetch(`https://api.pinterest.com/url_shortener/${short[1]}/redirect/`, { headers: { 'user-agent': UA }, redirect: 'manual' });
    const id = (r.headers.get('location') || '').match(/pin\/(\d+)/)?.[1];
    if (!id) throw new Error(`cannot resolve ${raw}`);
    return id;
  }
  const id = s.match(/pin\/(\d+)/)?.[1];
  if (!id) throw new Error(`bad pinterest url: ${raw}`);
  return id;
}

async function page(id) {
  const r = await fetch(`https://www.pinterest.com/pin/${id}/`, { headers: { 'user-agent': UA, 'accept-language': 'en-US,en;q=0.9' } });
  if (!r.ok) throw new Error(`pin page -> HTTP ${r.status}`);
  return r.text();
}

async function load(id) {
  let html = '';
  for (let i = 0; i < 5; i++) {
    html = await page(id);
    const block = html.match(/<script[^>]*id="__PWS_INITIAL_PROPS__"[^>]*>([\s\S]*?)<\/script>/)?.[1];
    const pins = block ? (JSON.parse(block).initialReduxState?.pins || {}) : {};
    if (pins[id]) return { id, html, pin: pins[id] };
    const real = meta(html, 'og:url')?.match(/pin\/(\d+)/)?.[1];
    if (real && real !== id) { id = real; continue; }
  }
  return { id, html, pin: {} };
}

async function main() {
  const id0 = await resolve(input);
  const { id, html, pin } = await load(id0);

  const variants = { ...(pin.videos?.video_list || {}) };
  for (const pg of pin.story_pin_data?.pages || []) for (const b of pg.blocks || []) Object.assign(variants, b.video?.video_list || {});
  const vs = Object.values(variants).filter((v) => v?.url);
  const mp4 = vs.filter((v) => /\.mp4(\?|$)/.test(v.url)).sort((a, b) => (b.width * b.height) - (a.width * a.height))[0];
  const hls = vs.find((v) => /\.m3u8/.test(v.url));
  const img = pin.images?.orig?.url || (meta(html, 'og:image') || '').replace(/\/(\d+x\d*|originals)\//, '/originals/');

  const data = {
    id,
    title: pin.title || (pin.story_pin_data?.metadata?.pin_title) || (meta(html, 'og:title') || '').split(' | ')[0],
    description: (pin.description || meta(html, 'og:description') || '').trim().slice(0, 300),
    author: pin.pinner?.username || null,
    kind: mp4 || hls ? 'video' : 'image',
    duration: vs.find((v) => v.duration)?.duration ? Math.round(vs.find((v) => v.duration).duration / 1000) : null,
  };

  if (info) return console.log(JSON.stringify(data, null, 2));

  const ext = data.kind === 'video' ? 'mp4' : ((img.match(/\.(\w+)(\?|$)/) || [])[1] || 'jpg');
  const file = out || `${id}.${ext}`;
  if (data.kind === 'video') {
    if (mp4) {
      const r = await fetch(mp4.url, { headers: { 'user-agent': UA } });
      if (!r.ok) throw new Error(`fetch video -> HTTP ${r.status}`);
      writeFileSync(file, Buffer.from(await r.arrayBuffer()));
    } else {
      const r = spawnSync('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', '-user_agent', UA, '-i', hls.url, '-c', 'copy', '-movflags', '+faststart', file], { stdio: 'inherit' });
      if (r.status !== 0) throw new Error(`ffmpeg exit ${r.status}`);
    }
  } else {
    if (!img) throw new Error('no media in pin');
    const r = await fetch(img, { headers: { 'user-agent': UA } });
    if (!r.ok) throw new Error(`fetch image -> HTTP ${r.status}`);
    writeFileSync(file, Buffer.from(await r.arrayBuffer()));
  }
  console.log(JSON.stringify({ ...data, file, bytes: statSync(file).size }, null, 2));
}

main().catch((e) => { console.error('error:', e.message); process.exit(1); });
