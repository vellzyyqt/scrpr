import { writeFileSync, statSync } from 'node:fs';

const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1';

let input = '', out = '', info = false;
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--out') out = argv[++i];
  else if (argv[i] === '--info') info = true;
  else if (!argv[i].startsWith('--') && !input) input = argv[i];
}

function parse(raw) {
  if (!raw) throw new Error('usage: weibo <url | id> [--out file] [--info]');
  const s = raw.trim();
  if (/^[A-Za-z0-9]{6,16}$/.test(s)) return s;
  if (!s.includes('weibo.')) throw new Error(`bad weibo url/id: ${raw}`);
  const id = s.match(/[?&]id=([A-Za-z0-9]+)/)?.[1] || s.replace(/[?#].*$/, '').replace(/\/+$/, '').split('/').pop();
  if (!/^[A-Za-z0-9]{6,16}$/.test(id)) throw new Error(`bad weibo url/id: ${raw}`);
  return id;
}

async function visitorCookies() {
  const fp = JSON.stringify({ os: '1', browser: 'Chrome81,0,4044,116', fonts: 'undefined', screenInfo: '1920*1080*24', plugins: '' });
  const r = await fetch('https://passport.weibo.com/visitor/genvisitor', {
    method: 'POST',
    headers: { 'user-agent': UA, 'content-type': 'application/x-www-form-urlencoded', referer: 'https://passport.weibo.com/visitor/visitor' },
    body: 'cb=gen_callback&fp=' + encodeURIComponent(fp),
  });
  const tid = (await r.text()).match(/"tid":"([^"]+)/)?.[1];
  if (!tid) throw new Error('no visitor tid');
  const g = await fetch(`https://passport.weibo.com/visitor/visitor?a=incarnate&t=${tid}&w=2&c=095&gc=&cb=cross_domain&from=weibo&_rand=${Math.random()}`, { headers: { 'user-agent': UA } });
  await g.text();
  return g.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
}

async function status(id) {
  const cookie = await visitorCookies();
  const r = await fetch(`https://weibo.com/ajax/statuses/show?id=${id}`, { headers: { 'user-agent': UA, referer: 'https://weibo.com/', cookie } });
  if (!r.ok) throw new Error(`weibo status -> HTTP ${r.status}`);
  return r.json();
}

async function save(url, file) {
  const r = await fetch(url, { headers: { 'user-agent': UA, referer: 'https://weibo.com/' } });
  if (!r.ok) throw new Error(`fetch media -> HTTP ${r.status}`);
  writeFileSync(file, Buffer.from(await r.arrayBuffer()));
  return statSync(file).size;
}

async function main() {
  const id = parse(input);
  const s = await status(id);
  const v = s.page_info?.media_info;
  const pics = (s.pic_ids || []).map((pid) => s.pic_infos?.[pid]).filter(Boolean).map((p) => (p.largest || p.original || p.large)?.url).filter(Boolean);
  const data = {
    id: s.idstr, mblogid: s.mblogid, author: s.user?.screen_name,
    created: s.created_at, text: (s.text_raw || '').trim().slice(0, 300),
    kind: v ? 'video' : pics.length ? 'image' : 'text',
    duration: v?.duration ?? null,
    pics: pics.length || null,
  };

  if (info || data.kind === 'text') return console.log(JSON.stringify(data, null, 2));

  const base = out || `${(s.mblogid || id)}.${data.kind === 'video' ? 'mp4' : 'jpg'}`;
  if (v) {
    const url = v.mp4_720p_mp4 || v.stream_url || v.stream_url_hd;
    if (!url) throw new Error('no video url in status');
    const bytes = await save(url, base);
    console.log(JSON.stringify({ ...data, file: base, bytes }, null, 2));
  } else {
    const files = [];
    for (let i = 0; i < pics.length; i++) {
      const f = pics.length === 1 ? base : base.replace(/\.jpg$/, `_${i + 1}.jpg`);
      files.push({ file: f, bytes: await save(pics[i], f) });
    }
    console.log(JSON.stringify({ ...data, files }, null, 2));
  }
}

main().catch((e) => { console.error('error:', e.message); process.exit(1); });
