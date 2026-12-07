'use strict';
/*
 * Toran server. No dependencies: run with `node server.js`.
 *
 * Environment:
 *   PORT        port to listen on (default 8080)
 *   TORAN_CODE  household passcode. If you do not set one, Toran makes one on
 *               first start, prints it, and keeps it in data/passcode.txt.
 *   TORAN_DATA  folder for data and photos (default ./data)
 *   TORAN_PROXY set to 1 when running behind a reverse proxy such as Caddy or nginx
 *   TORAN_MAX_PHOTOS  how many photos to keep (default 10000)
 *
 * Weather is off until someone turns it on in Settings. Then this server (never the screens) asks
 * Open-Meteo (free, no account or key) for the chosen place's forecast, at most every 15 minutes.
 *   TORAN_HOST  address to listen on (default: all). Use 127.0.0.1 behind a proxy,
 *               so the only way in is the proxy's https address.
 */
var http = require('http');
var fs = require('fs');
var path = require('path');
var crypto = require('crypto');
var execFile = require('child_process').execFile;
var https = require('https');

var PORT = parseInt(process.env.PORT, 10) || 8080;
var HOST = process.env.TORAN_HOST || '';   // set to 127.0.0.1 behind a reverse proxy
var DATA = process.env.TORAN_DATA || path.join(__dirname, 'data');
var CODE = process.env.TORAN_CODE || '';
var PUBLIC = path.join(__dirname, 'public');
var PHOTOS = path.join(DATA, 'photos');
var FILE = path.join(DATA, 'toran.json');

var COLLECTIONS = ['settings', 'members', 'events', 'tasks', 'chores', 'meals', 'recipes', 'grocery', 'notes'];
var ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
var MAX_ITEM = 20000;      // bytes of JSON per item
var MAX_OPS_BODY = 1e6;    // 1 MB
var MAX_PHOTO_BODY = 4e6;  // 4 MB (photos are shrunk on the device before upload)
var MAX_PHOTOS = parseInt(process.env.TORAN_MAX_PHOTOS, 10) || 10000;

fs.mkdirSync(PHOTOS, { recursive: true });

// Toran is always passcode protected. With no TORAN_CODE set, one is made on
// first start and kept in data/passcode.txt.
var CODE_MADE = false;
if (!CODE) {
  var codeFile = path.join(DATA, 'passcode.txt');
  try { CODE = fs.readFileSync(codeFile, 'utf8').trim(); } catch (e) {}
  if (!CODE) {
    var alphabet = 'abcdefghjkmnpqrstuvwxyz23456789', bytes = crypto.randomBytes(10);
    for (var ci = 0; ci < 10; ci++) CODE += alphabet[bytes[ci] % alphabet.length];
    fs.writeFileSync(codeFile, CODE + '\n', { mode: 0o600 });
    CODE_MADE = true;
  }
}

// ---------- state ----------
var state = { v: 1, items: {} };
try {
  state = JSON.parse(fs.readFileSync(FILE, 'utf8'));
} catch (e) {
  if (e.code !== 'ENOENT') {
    console.error('Could not read ' + FILE + ': ' + e.message);
    process.exit(1); // never start empty over a damaged file
  }
}
if (!state.items) state.items = {};
COLLECTIONS.forEach(function (c) { if (!state.items[c]) state.items[c] = {}; });
if (!state.v) state.v = 1;
delete state.items.photos;   // the photo list is no longer part of the synced data

var saveTimer = null;
function save() {
  if (saveTimer) return;
  saveTimer = setTimeout(function () {
    saveTimer = null;
    writeNow();
  }, 150);
}
function writeNow() {
  var tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(state));
  fs.renameSync(tmp, FILE);
  backup();
}
// one backup per day, newest seven kept
function backup() {
  var day = new Date().toISOString().slice(0, 10);
  var dest = path.join(DATA, 'backup-' + day + '.json');
  if (fs.existsSync(dest)) return;
  try {
    fs.copyFileSync(FILE, dest);
    var old = fs.readdirSync(DATA).filter(function (f) { return /^backup-\d{4}-\d\d-\d\d\.json$/.test(f); }).sort();
    while (old.length > 7) fs.unlinkSync(path.join(DATA, old.shift()));
  } catch (e) { console.error('Backup failed: ' + e.message); }
}

// ---------- photos ----------
// Photos are files in the data folder. Their list is kept here and not in the synced data, so a
// library of thousands costs the screens nothing: each asks for a random photo when it wants one.
var photoIds = [];          // oldest first
var photoSet = {};
var photoN = Date.now();    // changes whenever the library does; screens compare it to notice
(function () {
  var found = [];
  fs.readdirSync(PHOTOS).forEach(function (f) {
    var m = /^([A-Za-z0-9_-]{1,40})\.jpg$/.exec(f), t = 0;
    if (!m) return;
    try { t = fs.statSync(path.join(PHOTOS, f)).mtimeMs; } catch (e) {}
    found.push({ id: m[1], t: t });
  });
  found.sort(function (a, b) { return a.t - b.t; });
  found.forEach(function (p) { photoIds.push(p.id); photoSet[p.id] = true; });
})();
function addPhoto(id) {
  if (!photoSet[id]) { photoSet[id] = true; photoIds.push(id); }
  photoN++;
}
function removePhoto(id) {
  if (!photoSet[id]) return;
  delete photoSet[id];
  photoIds.splice(photoIds.indexOf(id), 1);
  fs.unlink(path.join(PHOTOS, id + '.jpg'), function () {});
  fs.unlink(path.join(PHOTOS, id + '.t.jpg'), function () {});
  photoN++;
}
function randomPhotos(n, not) {
  var total = photoIds.length, out = [], seen = {}, id, tries = 0;
  if (!total) return out;
  n = Math.max(1, Math.min(n, 50, not && photoSet[not] && total > 1 ? total - 1 : total));
  while (out.length < n && tries++ < n * 30) {
    id = photoIds[Math.floor(Math.random() * total)];
    if (seen[id] || (id === not && total > 1)) continue;
    seen[id] = true;
    out.push(id);
  }
  return out;
}

// ---------- weather ----------
// Off unless Settings has a place. The page may only talk to this server, so the server asks
// Open-Meteo and keeps each answer for 15 minutes. Screens get a small summary.
function getJson(url, cb) {
  var done = false;
  function finish(j) { if (!done) { done = true; cb(j); } }
  var req = https.get(url, { timeout: 10000, headers: { 'User-Agent': 'Toran household board' } }, function (res) {
    var chunks = [], size = 0;
    if (res.statusCode !== 200) { res.resume(); return finish(null); }
    res.on('data', function (c) { size += c.length; if (size < 300000) chunks.push(c); });
    res.on('end', function () { try { finish(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (e) { finish(null); } });
    res.on('error', function () { finish(null); });
  });
  req.on('timeout', function () { req.destroy(); });
  req.on('error', function () { finish(null); });
}
function wxPlace() {
  var s = state.items.settings && state.items.settings.main, lat, lon;
  if (!s || !s.wx) return null;
  lat = Number(s.wxLat); lon = Number(s.wxLon);
  if (!isFinite(lat) || !isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return { lat: Math.round(lat * 1000) / 1000, lon: Math.round(lon * 1000) / 1000, metric: s.wxUnits === 'c' };
}
function wxNum(n) { return typeof n === 'number' && isFinite(n) ? Math.round(n) : null; }
function wxParse(j) {
  var c = j && j.current, d = j && j.daily, days = [], i;
  if (!c || !d || !Array.isArray(d.time)) return null;
  for (i = 0; i < d.time.length && i < 4; i++) {
    if (!/^\d{4}-\d\d-\d\d$/.test(d.time[i])) continue;
    days.push({
      d: d.time[i], code: wxNum((d.weather_code || [])[i]),
      hi: wxNum((d.temperature_2m_max || [])[i]), lo: wxNum((d.temperature_2m_min || [])[i]),
      pop: wxNum((d.precipitation_probability_max || [])[i])
    });
  }
  return {
    t: wxNum(c.temperature_2m), code: wxNum(c.weather_code), day: c.is_day === 0 ? 0 : 1,
    ws: wxNum(c.wind_speed_10m), wd: wxNum(c.wind_direction_10m), wg: wxNum(c.wind_gusts_10m), days: days
  };
}
var wx = {};   // place and units -> { data, at, busy, waiting }
function wxGet(p, cb) {
  var key = p.lat + ',' + p.lon + ',' + (p.metric ? 'c' : 'f'), w, k;
  for (k in wx) if (k !== key && !wx[k].busy) delete wx[k];   // only the current place is kept
  w = wx[key] || (wx[key] = { data: null, at: 0, busy: false, waiting: [] });
  if (w.data && Date.now() - w.at < 900000) return cb(w.data);
  w.waiting.push(cb);
  if (w.busy) return;
  w.busy = true;
  getJson('https://api.open-meteo.com/v1/forecast?latitude=' + p.lat + '&longitude=' + p.lon +
    '&current=temperature_2m,weather_code,is_day,wind_speed_10m,wind_direction_10m,wind_gusts_10m' +
    '&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max' +
    (p.metric ? '&wind_speed_unit=kmh' : '&temperature_unit=fahrenheit&wind_speed_unit=mph') +
    '&timezone=auto&forecast_days=4', function (j) {
    var data = wxParse(j), waiting = w.waiting;
    if (data) { w.data = data; w.at = Date.now(); }
    w.busy = false; w.waiting = [];
    waiting.forEach(function (f) { f(w.data); });   // on a failure, the last good answer (or nothing)
  });
}
function placeSearch(q, cb) {
  getJson('https://geocoding-api.open-meteo.com/v1/search?count=6&language=en&format=json&name=' + encodeURIComponent(q), function (j) {
    var out = [];
    ((j && j.results) || []).forEach(function (r) {
      var lat = Number(r.latitude), lon = Number(r.longitude);
      if (typeof r.name !== 'string' || !isFinite(lat) || !isFinite(lon)) return;
      out.push({
        name: [r.name, r.admin1, r.country].filter(function (x) { return typeof x === 'string' && x; }).join(', ').slice(0, 120),
        lat: Math.round(lat * 1000) / 1000, lon: Math.round(lon * 1000) / 1000
      });
    });
    cb(j ? out : null);
  });
}

// ---------- folder import ----------
// Copy pictures into <data>/import. Each is shrunk to screen size, stripped of its hidden
// details (camera, date, location), added to the library, and removed from the import folder.
// Needs ImageMagick on the server. Files it cannot read are moved to import/failed.
var IMPORT = path.join(DATA, 'import');
var IMPORT_EXT = /\.(jpe?g|png|webp|heic|heif)$/i;
var imp = { tool: '', checked: false, waiting: 0, failed: 0, busy: false };
fs.mkdirSync(path.join(IMPORT, 'failed'), { recursive: true });
// a file left half done by a restart goes back in the queue
fs.readdirSync(IMPORT).forEach(function (f) {
  if (f.indexOf('.work-') === 0) { try { fs.renameSync(path.join(IMPORT, f), path.join(IMPORT, 'again-' + f.slice(6))); } catch (e) {} }
});
function findTool(cb) {
  execFile('magick', ['-version'], function (e, out) {
    if (!e && /ImageMagick/.test(out)) return cb('magick');
    execFile('convert', ['-version'], function (e2, out2) { cb(!e2 && /ImageMagick/.test(out2) ? 'convert' : ''); });
  });
}
function importList(dir, depth, out) {
  var names;
  try { names = fs.readdirSync(dir); } catch (e) { return out; }
  names.forEach(function (n) {
    var p = path.join(dir, n), st;
    if (n.charAt(0) === '.' || (depth === 0 && n === 'failed')) return;
    try { st = fs.lstatSync(p); } catch (e) { return; }
    if (st.isDirectory()) { if (depth < 6) importList(p, depth + 1, out); }
    else if (st.isFile() && IMPORT_EXT.test(n) && Date.now() - st.mtimeMs > 15000) out.push(p);   // leave files that are still arriving
  });
  return out;
}
function importScan() {
  if (imp.busy) return;
  var files = importList(IMPORT, 0, []);
  imp.waiting = files.length;
  if (!files.length) return;
  imp.busy = true;
  findTool(function (tool) {
    if (!tool && (imp.tool || !imp.checked)) console.log('Pictures are waiting in ' + IMPORT + ' but ImageMagick is not installed.');
    imp.tool = tool; imp.checked = true;
    if (!tool) { imp.busy = false; return; }
    (function next() {
      var src = files.shift();
      if (!src || photoIds.length >= MAX_PHOTOS) { imp.busy = false; imp.waiting = files.length + (src ? 1 : 0); return; }
      var id = 'i' + Date.now().toString(36) + crypto.randomBytes(4).toString('hex');
      var work = path.join(IMPORT, '.work-' + id + path.extname(src).toLowerCase());   // a plain name, whatever the file was called
      var full = path.join(PHOTOS, id + '.jpg'), thumb = path.join(PHOTOS, id + '.t.jpg');
      fs.rename(src, work, function (e) {
        if (e) { imp.waiting = files.length; return next(); }
        execFile(tool, [work + '[0]', '-auto-orient', '-strip', '-resize', '1600x1600>', '-quality', '82', full], { timeout: 180000 }, function (e1) {
          if (e1) {
            fs.unlink(full, function () {});
            return fs.rename(work, path.join(IMPORT, 'failed', id + '-' + path.basename(src)), function () { imp.failed++; imp.waiting = files.length; next(); });
          }
          execFile(tool, [full, '-resize', '240x240>', '-quality', '70', thumb], { timeout: 60000 }, function () {
            fs.unlink(work, function () {});
            addPhoto(id);
            imp.waiting = files.length;
            next();
          });
        });
      });
    })();
  });
}
setInterval(importScan, 30000).unref();
setTimeout(importScan, 1500).unref();

// ---------- passcode ----------
var secretFile = path.join(DATA, 'secret');
var secret;
try { secret = fs.readFileSync(secretFile, 'utf8'); }
catch (e) { secret = crypto.randomBytes(32).toString('hex'); fs.writeFileSync(secretFile, secret, { mode: 0o600 }); }
var TOKEN = crypto.createHmac('sha256', secret).update(CODE).digest('hex');

function safeEqual(a, b) {
  var x = crypto.createHash('sha256').update(String(a)).digest();
  var y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
}
function cookies(req) {
  var out = {};
  String(req.headers.cookie || '').split(';').forEach(function (p) {
    var i = p.indexOf('=');
    if (i > 0) out[p.slice(0, i).trim()] = p.slice(i + 1).trim();
  });
  return out;
}
function authed(req) {
  return safeEqual(cookies(req).toran || '', TOKEN);
}
// slow down passcode guessing: 8 wrong tries per address, then a 10 minute wait
var fails = {};
function tooManyFails(ip) {
  var f = fails[ip];
  if (!f) return false;
  if (Date.now() - f.t > 600000) { delete fails[ip]; return false; }
  return f.n >= 8;
}
function noteFail(ip) {
  var f = fails[ip];
  if (!f || Date.now() - f.t > 600000) f = fails[ip] = { n: 0, t: Date.now() };
  f.n++;
}
function forgiveFail(ip) {
  var f = fails[ip];
  if (f && f.n > 0) f.n--;
}

// forget old wrong-passcode counts so the list cannot grow without end
setInterval(function () {
  var now = Date.now(), k;
  for (k in fails) if (now - fails[k].t > 600000) delete fails[k];
}, 600000).unref();

// The page may only load its own files and talk to this server.
var CSP = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; " +
  "media-src 'self' blob: mediastream:; font-src 'self'; connect-src 'self'; manifest-src 'self'; object-src 'none'; " +
  "base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

// ---------- helpers ----------
function send(res, status, body, headers) {
  var h = {
    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex, nofollow', 'X-Frame-Options': 'DENY',
    'Content-Security-Policy': CSP, 'Permissions-Policy': 'camera=(self), microphone=(), geolocation=()'
  };
  for (var k in headers || {}) h[k] = headers[k];
  res.writeHead(status, h);
  res.end(body);
}
function json(res, status, obj, headers) {
  var h = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
  for (var k in headers || {}) h[k] = headers[k];
  send(res, status, JSON.stringify(obj), h);
}
function readBody(req, limit, cb) {
  var chunks = [], size = 0, done = false;
  req.on('data', function (c) {
    if (done) return;
    size += c.length;
    if (size > limit) { done = true; cb(new Error('too large')); req.destroy(); return; }
    chunks.push(c);
  });
  req.on('end', function () {
    if (done) return;
    done = true;
    try { cb(null, JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
    catch (e) { cb(new Error('bad json')); }
  });
  req.on('error', function () { if (!done) { done = true; cb(new Error('read error')); } });
}

var TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json',
  '.json': 'application/json', '.woff2': 'font/woff2', '.woff': 'font/woff'
};
function serveFile(res, file, cache) {
  fs.readFile(file, function (err, buf) {
    if (err) return send(res, 404, 'Not found', { 'Content-Type': 'text/plain' });
    send(res, 200, buf, {
      'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': cache || 'no-cache'
    });
  });
}

// ---------- changes ----------
function applyOps(ops) {
  var changed = false;
  ops.forEach(function (op) {
    if (!op || COLLECTIONS.indexOf(op.c) < 0 || typeof op.id !== 'string' || !ID_RE.test(op.id)) return;
    var col = state.items[op.c];
    if (op.del) {
      if (Object.prototype.hasOwnProperty.call(col, op.id)) {
        delete col[op.id];
        changed = true;
      }
      return;
    }
    if (!op.item || typeof op.item !== 'object' || Array.isArray(op.item)) return;
    if (JSON.stringify(op.item).length > MAX_ITEM) return;
    op.item.id = op.id;
    col[op.id] = op.item;
    changed = true;
  });
  if (changed) { state.v++; save(); }
}

// ---------- server ----------
var server = http.createServer(function (req, res) {
  var url = req.url.split('?')[0];
  var query = req.url.indexOf('?') >= 0 ? req.url.slice(req.url.indexOf('?') + 1) : '';
  // behind a reverse proxy (Caddy, nginx, tailscale serve), set TORAN_PROXY=1 so guesses are counted per visitor.
  // The last address is the one the proxy added; earlier ones come from the visitor and can be made up.
  var fwd = process.env.TORAN_PROXY ? String(req.headers['x-forwarded-for'] || '').split(',').pop().trim() : '';
  var ip = fwd || req.socket.remoteAddress || '';

  if (url === '/api/ping') {
    return json(res, 200, { toran: true, locked: !authed(req) });
  }

  if (url === '/api/login' && req.method === 'POST') {
    if (tooManyFails(ip)) return json(res, 429, { error: 'Too many tries. Wait ten minutes.' });
    // count the try as soon as it arrives, so many tries sent at once still meet the limit;
    // a right passcode takes its count back
    noteFail(ip);
    return readBody(req, 2000, function (err, body) {
      if (err) return json(res, 400, { error: 'Bad request' });
      if (safeEqual(String(body.code || '').trim(), CODE)) {
        forgiveFail(ip);
        var secure = req.headers['x-forwarded-proto'] === 'https' || req.socket.encrypted;
        return json(res, 200, { ok: true }, {
          'Set-Cookie': 'toran=' + TOKEN + '; Path=/; Max-Age=315360000; HttpOnly; SameSite=Lax' + (secure ? '; Secure' : '')
        });
      }
      setTimeout(function () { json(res, 401, { error: 'That passcode is not right.' }); }, 700);
    });
  }

  if (url.indexOf('/api/') === 0 || url.indexOf('/photos/') === 0) {
    if (!authed(req)) return json(res, 401, { error: 'locked' });
  }

  if (url === '/api/state' && req.method === 'GET') {
    var m = /(?:^|&)v=(\d+)/.exec(query);
    if (m && parseInt(m[1], 10) === state.v) return json(res, 200, { same: true, v: state.v, pn: photoN, pc: photoIds.length });
    return json(res, 200, { v: state.v, items: state.items, pn: photoN, pc: photoIds.length });
  }

  if (url === '/api/ops' && req.method === 'POST') {
    return readBody(req, MAX_OPS_BODY, function (err, body) {
      if (err) return json(res, err.message === 'too large' ? 413 : 400, { error: err.message });
      if (!Array.isArray(body.ops)) return json(res, 400, { error: 'ops missing' });
      applyOps(body.ops.slice(0, 500));
      json(res, 200, { ok: true, v: state.v });
    });
  }

  if (url === '/api/photo' && req.method === 'POST') {
    return readBody(req, MAX_PHOTO_BODY, function (err, body) {
      if (err) return json(res, err.message === 'too large' ? 413 : 400, { error: 'That photo is too large to store.' });
      var re = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/;
      var full = re.exec(body.data || ''), thumb = re.exec(body.thumb || '');
      if (!full || typeof body.id !== 'string' || !ID_RE.test(body.id)) return json(res, 400, { error: 'That file is not a photo Toran can store.' });
      if (photoIds.length >= MAX_PHOTOS) {
        return json(res, 409, { error: 'Toran keeps up to ' + MAX_PHOTOS + ' photos. Remove some first.' });
      }
      fs.writeFile(path.join(PHOTOS, body.id + '.jpg'), Buffer.from(full[1], 'base64'), function (e) {
        if (e) return json(res, 500, { error: 'The server could not save the photo.' });
        function done() {
          addPhoto(body.id);
          json(res, 200, { ok: true, pn: photoN, pc: photoIds.length });
        }
        if (!thumb) return done();
        fs.writeFile(path.join(PHOTOS, body.id + '.t.jpg'), Buffer.from(thumb[1], 'base64'), done);
      });
    });
  }

  if (url === '/api/weather' && req.method === 'GET') {
    var wp = wxPlace();
    if (!wp) return json(res, 404, { off: true });
    return wxGet(wp, function (data) {
      if (!data) return json(res, 503, { error: 'Weather is not available right now.' });
      json(res, 200, data);
    });
  }

  // find a place for the weather by name
  if (url === '/api/places' && req.method === 'GET') {
    var pq = '';
    try { pq = decodeURIComponent(((/(?:^|&)q=([^&]*)/.exec(query) || [])[1] || '').replace(/\+/g, ' ')).trim(); } catch (e) {}
    if (pq.length < 2 || pq.length > 80) return json(res, 400, { error: 'Type a town or city.' });
    return placeSearch(pq, function (places) {
      if (!places) return json(res, 503, { error: 'The place search is not available right now.' });
      json(res, 200, { places: places });
    });
  }

  // one page of the library, newest first, for the settings grid
  if (url === '/api/photos' && req.method === 'GET') {
    var off = parseInt((/(?:^|&)offset=(\d+)/.exec(query) || [])[1], 10) || 0;
    var lim = Math.min(100, Math.max(1, parseInt((/(?:^|&)limit=(\d+)/.exec(query) || [])[1], 10) || 60));
    var page = [], pi;
    for (pi = photoIds.length - 1 - off; pi >= 0 && page.length < lim; pi--) page.push(photoIds[pi]);
    return json(res, 200, {
      count: photoIds.length, max: MAX_PHOTOS, ids: page, pn: photoN,
      importing: imp.waiting, importFailed: imp.failed, tool: !imp.checked || !!imp.tool
    });
  }

  // random photos for the top of Home and the photo frame
  if (url === '/api/photos/random' && req.method === 'GET') {
    var rn = parseInt((/(?:^|&)n=(\d+)/.exec(query) || [])[1], 10) || 1;
    var not = (/(?:^|&)not=([A-Za-z0-9_-]{1,40})(?:&|$)/.exec(query) || [])[1] || '';
    var has = (/(?:^|&)has=([A-Za-z0-9_-]{1,40})(?:&|$)/.exec(query) || [])[1] || '';
    return json(res, 200, { ids: randomPhotos(rn, not), pc: photoIds.length, has: has ? !!photoSet[has] : undefined });
  }

  if (url === '/api/photos/delete' && req.method === 'POST') {
    return readBody(req, 100000, function (err, body) {
      if (err) return json(res, 400, { error: 'Bad request' });
      var gone = body.all === true ? photoIds.slice() : (Array.isArray(body.ids) ? body.ids : []);
      gone.forEach(function (id) { if (typeof id === 'string' && ID_RE.test(id)) removePhoto(id); });
      json(res, 200, { ok: true, pn: photoN, pc: photoIds.length });
    });
  }

  // photos, and their small versions (".t.jpg") for the settings grid
  var pm = /^\/photos\/([A-Za-z0-9_-]{1,40})(\.t)?\.jpg$/.exec(url);
  if (pm && req.method === 'GET') {
    var big = path.join(PHOTOS, pm[1] + '.jpg'), small = path.join(PHOTOS, pm[1] + '.t.jpg');
    if (!pm[2]) return serveFile(res, big, 'private, max-age=31536000');
    return fs.access(small, function (missing) { serveFile(res, missing ? big : small, 'private, max-age=31536000'); });
  }

  if (req.method !== 'GET') return send(res, 405, 'Method not allowed', { 'Content-Type': 'text/plain' });

  // static files from ./public
  var rel = url === '/' ? '/index.html' : url;
  if (!/^\/[A-Za-z0-9._-]+$/.test(rel)) return send(res, 404, 'Not found', { 'Content-Type': 'text/plain' });
  serveFile(res, path.join(PUBLIC, rel), /\.(woff2?|png)$/.test(rel) ? 'public, max-age=604800' : 'no-cache');
});

server.listen(PORT, HOST || undefined, function () {
  console.log('Toran is running on ' + (HOST || 'all addresses') + ', port ' + PORT + ', with ' + photoIds.length + ' photos.');
  if (CODE_MADE) console.log('Your household passcode is: ' + CODE + '\n(saved in ' + path.join(DATA, 'passcode.txt') + '; set TORAN_CODE to choose your own)');
});

function shutdown() {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; try { writeNow(); } catch (e) {} }
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
