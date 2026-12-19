import { spawn } from 'node:child_process';
import { statSync } from 'node:fs';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

let input = '', out = '', want = 0, info = false;
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--out') out = argv[++i];
  else if (argv[i] === '--quality') want = +argv[++i] || 0;
  else if (argv[i] === '--info') info = true;
  else if (!argv[i].startsWith('--') && !input) input = argv[i];
}

function parseTarget(raw) {
  if (!raw) throw new Error('usage: vimeo <url | id> [--quality 720] [--out file.mp4] [--info]');
  const s = raw.trim();
  const m = s.match(/vimeo\.com\/(?:video\/)?(\d+)(?:\/([a-f0-9]{6,}))?/i) || s.match(/^(\d+)$/);
  if (!m) throw new Error(`bad vimeo url/id: ${raw}`);
  const hash = (m[2] || s.match(/[?&]h=([a-f0-9]+)/i)?.[1]) || null;
  return { id: m[1], hash };
}

async function get(url) {
  const r = await fetch(url, { headers: { 'user-agent': UA, referer: 'https://vimeo.com/' } });
  if (!r.ok) throw new Error(`fetch ${url.slice(0, 60)} -> HTTP ${r.status}`);
  return r.text();
}

function readConfig(html) {
  const m = html.match(/window\.playerConfig\s*=\s*(\{[\s\S]*?\});?\s*<\/script>/);
  if (!m) return null;
  try { return JSON.parse(m[1]); } catch { return null; }
}

async function config(id, hash) {
  let html = await get(`https://vimeo.com/${id}${hash ? '/' + hash : ''}`);
  let cfg = readConfig(html);
  if (!cfg) {
    const p = html.match(/(?:name|property)="twitter:player"[^>]*content="([^"]+)"/);
    if (!p) throw new Error('no player link on page');
    html = await get(p[1].replace(/&amp;/g, '&'));
    cfg = readConfig(html);
  }
  if (!cfg) throw new Error('no playerConfig in page');
  return cfg;
}

function hlsUrl(cfg) {
  const h = cfg.request?.files?.hls;
  if (!h) throw new Error('no hls in config');
  const cdn = h.cdns?.[h.default_cdn] || Object.values(h.cdns || {})[0];
  const url = cdn?.avc_url;
  if (!url) throw new Error('no avc_url in config');
  return url;
}

async function playlist(url) {
  const txt = await get(url);
  const variants = [];
  let audio = null, pend = null;
  for (const line of txt.split('\n').map((l) => l.trim())) {
    if (line.startsWith('#EXT-X-MEDIA') && line.includes('TYPE=AUDIO')) {
      audio = line.match(/URI="([^"]+)"/)?.[1] || null;
    } else if (line.startsWith('#EXT-X-STREAM-INF')) {
      const res = line.match(/RESOLUTION=(\d+)x(\d+)/);
      pend = { bw: +(line.match(/BANDWIDTH=(\d+)/)?.[1] || 0), w: +(res?.[1] || 0), h: +(res?.[2] || 0) };
    } else if (line && !line.startsWith('#') && pend) {
      variants.push({ ...pend, url: new URL(line, url).href });
      pend = null;
    }
  }
  if (audio) audio = new URL(audio, url).href;
  return { variants, audio };
}

function run(cmd, args) {
  return new Promise((res, rej) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (c) => { err += c; });
    p.on('close', (code) => code === 0 ? res() : rej(new Error(`ffmpeg exited ${code}: ${err.slice(-300)}`)));
  });
}

async function main() {
  const { id, hash } = parseTarget(input);
  const cfg = await config(id, hash);
  const { variants, audio } = await playlist(hlsUrl(cfg));
  if (!variants.length) throw new Error('empty playlist');

  const sorted = variants.sort((a, b) => b.h - a.h);
  const pick = (want ? sorted.find((v) => v.h <= want) : null) || sorted[0];

  const v = cfg.video || {};
  const data = {
    id: v.id || +id, title: v.title, owner: v.owner?.name || null,
    duration: v.duration, fps: v.fps || null,
    quality: { res: `${pick.w}x${pick.h}`, bandwidth: pick.bw },
    variants: variants.map((x) => `${x.w}x${x.h}`),
    with_audio: !!audio,
  };

  if (info) return console.log(JSON.stringify(data, null, 2));

  const file = out || `${(v.title || id).replace(/[^\w\-. ]+/g, '').trim().slice(0, 80) || id}.mp4`;
  const args = ['-y', '-hide_banner', '-loglevel', 'error',
    '-user_agent', UA, '-headers', 'Referer: https://vimeo.com/\r\n', '-i', pick.url];
  if (audio) args.push('-i', audio, '-map', '0:v:0', '-map', '1:a:0');
  args.push('-c', 'copy', '-movflags', '+faststart', file);
  await run('ffmpeg', args);

  console.log(JSON.stringify({ ...data, file, bytes: statSync(file).size }, null, 2));
}

main().catch((e) => { console.error('error:', e.message); process.exit(1); });
