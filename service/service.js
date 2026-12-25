/* Runs on the TV inside TizenBrew. Lets the home screen open apps and switch to HDMI.
   Only reachable from the TV itself (127.0.0.1). Written for old Node versions. */
var http = require('http'), tls = require('tls'), fs = require('fs'), crypto = require('crypto');
var VERSION = '2.0.0', TIZENBREW = 'xvvl3S1bvH.TizenBrewStandalone', VIEWER = 'org.tizen.tv-viewer';
var PORT = 8097, TOKEN_FILE = '/home/owner/share/tv-home-token.json';
var ORIGINS = ['http://127.0.0.1:8081', 'http://localhost:8081'];
// For each app: the ids to try inside the TV, and the id for the TV's network service (the backup way)
var APPS = {
  stremio: { ids: ['IkWsFHtOY9.Stremio'], net: 'IkWsFHtOY9.Stremio' },
  youtube: { ids: ['9Ur5IzDKqV.TizenYouTube', '111299001912'], net: '111299001912' }
};

function launch(id, done) {                              // done(true) when the TV accepted it
  var answered = false; function once(v) { if (!answered) { answered = true; done(v); } }
  if (typeof tizen === 'undefined' || !tizen.application) return once(false);
  try { tizen.application.launch(id, function () { once(true); }, function () { once(false); }); } catch (e) { once(false); }
}
/* First ask the TV directly. If that fails, use its network service, which may first need your permission. */
function openApp(app, done) {
  var left = app.ids.slice();
  (function next() {
    if (!left.length) return viaNetwork(app.net, true, done);
    launch(left.shift(), function (ok) { if (ok) done(null); else next(); });
  })();
}
/* The TV's own viewer shows the input that was used last, normally the Xbox. Otherwise press the HDMI button. */
function openXbox(done) { launch(VIEWER, function (ok) { if (ok) done(null); else pressKey('KEY_HDMI', done); }); }

/* When the app you opened is closed, come back to the home screen instead of Samsung's menu.
   Does nothing if you opened something else in the meantime. */
var watching = 0;
function comeBack(ids, home) {
  var me = ++watching, seen = false, before = null, tries = 0;
  if (!home || typeof tizen === 'undefined' || !tizen.application || !tizen.application.getAppsContext) return;
  (function look() {
    if (me !== watching) return;
    try { tizen.application.getAppsContext(function (list) {
      if (me !== watching) return;
      var now = list.map(function (c) { return c.appId; }), open = ids.some(function (i) { return now.indexOf(i) >= 0; });
      if (open) { seen = true; before = now; }
      else if (seen) {
        if (now.some(function (i) { return before.indexOf(i) < 0 && i !== TIZENBREW; })) return;
        return goHome(home);
      } else if (++tries > 15) return;                    // the TV does not list this app, so it cannot be followed
      setTimeout(look, 2000);
    }, function () {}); } catch (e) {}
  })();
}
function goHome(home) { openModule(home, function () {}); }
/* Ask TizenBrew itself to open one of its add-ons. TizenTube needs this: opened from another add-on's page,
   TizenBrew does not add the ad blocker. */
function openModule(name, done) {
  var cut = name.indexOf('/'), data = JSON.stringify({ moduleType: name.slice(0, cut), moduleName: name.slice(cut + 1), args: '' });
  try {
    tizen.application.launchAppControl(new tizen.ApplicationControl('http://tizen.org/appcontrol/operation/view', null, null, null,
      [new tizen.ApplicationControlData('module', [data])]), TIZENBREW, function () { done(null); }, function () { done('TizenBrew did not answer'); });
  } catch (e) { done('TizenBrew did not answer'); }
}
function viaNetwork(id, mayAsk, done) {
  var over = false; function end(err) { if (!over) { over = true; done(err); } }
  var r = http.request({ host: '127.0.0.1', port: 8001, method: 'POST', path: '/api/v2/applications/' + id }, function (res) {
    res.resume(); res.on('end', function () {
      if (res.statusCode === 200) return end(null);
      if (res.statusCode === 401 && mayAsk) return pressKey(null, function (err) { if (err) end(err); else viaNetwork(id, false, end); });
      end('The TV answered ' + res.statusCode);
    });
  });
  r.setTimeout(15000, function () { r.abort(); });
  r.on('error', function () { end('The TV did not answer'); });
  r.end();
}

function frame(text, op) {
  var data = Buffer.from(text), mask = crypto.randomBytes(4), head;
  if (data.length < 126) head = Buffer.from([0x80 | (op || 1), 0x80 | data.length]);
  else head = Buffer.from([0x81, 0xFE, data.length >> 8, data.length & 255]);
  for (var i = 0; i < data.length; i++) data[i] ^= mask[i % 4];
  return Buffer.concat([head, mask, data]);
}

/* Presses one remote button (or, without a key, only asks for permission) through the TV's own remote service. The TV asks to allow this once. */
function pressKey(key, done) {
  var token = '', buf = Buffer.alloc(0), open = false, finished = false;
  try { token = JSON.parse(fs.readFileSync(TOKEN_FILE, 'utf8')).token || ''; } catch (e) {}
  function end(err) { if (finished) return; finished = true; clearTimeout(timer); s.destroy(); done(err); }
  var timer = setTimeout(function () { end('Choose Allow on the TV, then try again'); }, 30000);
  // The certificate is self-signed; this connection never leaves the TV.
  var s = tls.connect({ host: '127.0.0.1', port: 8002, rejectUnauthorized: false }, function () {
    s.write('GET /api/v2/channels/samsung.remote.control?name=' + Buffer.from('TVHome').toString('base64') +
      (token ? '&token=' + encodeURIComponent(token) : '') + ' HTTP/1.1\r\nHost: 127.0.0.1:8002\r\nUpgrade: websocket\r\n' +
      'Connection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ' + crypto.randomBytes(16).toString('base64') + '\r\n\r\n');
  });
  s.on('error', function (e) { end('Remote service: ' + (e && e.code || 'no answer')); });
  s.on('close', function () { end('The TV closed the connection'); });
  s.on('data', function (d) {
    buf = Buffer.concat([buf, d]);
    if (!open) {
      var at = buf.indexOf('\r\n\r\n'); if (at < 0) return;
      var first = buf.toString('utf8', 0, at).split('\r\n')[0];
      if (first.indexOf(' 101') < 0) return end('Remote service: ' + first.slice(0, 60));
      open = true; buf = buf.slice(at + 4);
    }
    while (buf.length >= 2) {
      var n = buf[1] & 127, off = 2, op = buf[0] & 15;
      if (n === 126) { if (buf.length < 4) return; n = buf.readUInt16BE(2); off = 4; }
      else if (n === 127) return end('Unexpected answer from the TV');
      if (buf.length < off + n) return;
      var text = buf.toString('utf8', off, off + n), msg; buf = buf.slice(off + n);
      if (op === 9) { s.write(frame(text, 10)); continue; }   // keep-alive: answer it, or the TV hangs up
      if (op !== 1) continue;
      try { msg = JSON.parse(text); } catch (e) { continue; }
      if (msg.event === 'ms.channel.unauthorized') return end('The TV did not allow TVHome. Check the connected devices list on the TV.');
      if (msg.event === 'ms.channel.connect') {
        if (msg.data && msg.data.token) try { fs.writeFileSync(TOKEN_FILE, JSON.stringify({ token: String(msg.data.token) }), { mode: 384 }); } catch (e) {}
        if (!key) return end(null);
        s.write(frame(JSON.stringify({ method: 'ms.remote.control', params: { Cmd: 'Click', DataOfCmd: key, Option: 'false', TypeOfRemote: 'SendRemoteKey' } })));
        setTimeout(function () { end(null); }, 700);
      }
    }
  });
}

var server = http.createServer(function (req, res) {
  var origin = req.headers.origin || '', ok = ORIGINS.indexOf(origin) >= 0;
  function send(code, body) {
    var h = { 'Content-Type': 'application/json' }; if (ok) h['Access-Control-Allow-Origin'] = origin;
    res.writeHead(code, h); res.end(JSON.stringify(body));
  }
  function result(err) { send(err ? 502 : 200, { ok: !err, error: err || undefined }); }
  if (!ok) return send(403, { ok: false });               // only the home screen may use this
  if (req.method === 'GET' && req.url === '/ping') return send(200, { ok: true, version: VERSION });
  if (req.method !== 'POST') return send(404, { ok: false });
  var part = req.url.split('?home='), home = '';
  try { home = decodeURIComponent(part[1] || ''); } catch (e) {}
  if (!/^(gh|npm)\/[\w.@\/-]{3,120}$/.test(home)) home = '';
  if (part[0] === '/open/tube') { watching++; return openModule('npm/@foxreis/tizentube', result); }
  if (part[0] === '/open/xbox') { watching++; return openXbox(result); }
  var m = /^\/open\/([a-z]+)$/.exec(part[0]);
  if (m && APPS.hasOwnProperty(m[1])) return openApp(APPS[m[1]], function (err) { result(err); if (!err) comeBack(APPS[m[1]].ids, home); });
  send(404, { ok: false });
});
server.on('error', function () {});                       // already running from an earlier start
server.listen(PORT, '127.0.0.1');
