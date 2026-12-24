/* Runs on the TV inside TizenBrew. Lets the home screen open apps and switch to HDMI.
   Only reachable from the TV itself (127.0.0.1). Written for old Node versions. */
var http = require('http'), tls = require('tls'), fs = require('fs'), crypto = require('crypto');
var PORT = 8097, TOKEN_FILE = '/home/owner/share/tv-home-token.json';
var ORIGINS = ['http://127.0.0.1:8081', 'http://localhost:8081'];
// For each app: the ids to try inside the TV, and the id for the TV's network service (the backup way)
var APPS = {
  stremio: { ids: ['IkWsFHtOY9.Stremio'], net: 'IkWsFHtOY9.Stremio' },
  youtube: { ids: ['9Ur5IzDKqV.TizenYouTube', '111299001912'], net: '111299001912' }
};

/* First ask the TV directly. If that fails, use its network service, which may first need your permission. */
function openApp(app, done) {
  var left = app.ids.slice();
  (function next() {
    if (typeof tizen === 'undefined' || !tizen.application || !left.length) return viaNetwork(app.net, true, done);
    var id = left.shift(), answered = false;
    function once(f) { return function () { if (!answered) { answered = true; f(); } }; }
    try { tizen.application.launch(id, once(function () { done(null); }), once(next)); } catch (e) { once(next)(); }
  })();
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
  if (req.method === 'GET' && req.url === '/ping') return send(200, { ok: true });
  if (req.method !== 'POST') return send(404, { ok: false });
  if (req.url === '/open/xbox') return pressKey('KEY_HDMI', result);
  var m = /^\/open\/([a-z]+)$/.exec(req.url);
  if (m && APPS.hasOwnProperty(m[1])) return openApp(APPS[m[1]], result);
  send(404, { ok: false });
});
server.on('error', function () {});                       // already running from an earlier start
server.listen(PORT, '127.0.0.1');
