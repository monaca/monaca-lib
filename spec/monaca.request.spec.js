(function() {
  'use strict';

  // Runs offline. Monaca reads ~/.cordova/monaca.json when it is constructed, so every case that
  // builds a Monaca object runs in a child process with HOME pointed at a temporary directory.
  var path = require('path'),
    fs = require('fs'),
    os = require('os'),
    fse = require('fs-extra'),
    childProcess = require('child_process');

  var SRC = path.join(__dirname, '..', 'src');

  // Each child process loads monaca.js and its dependencies, which can take seconds on a busy machine
  var originalTimeout;
  beforeAll(function() {
    originalTimeout = jasmine.DEFAULT_TIMEOUT_INTERVAL;
    jasmine.DEFAULT_TIMEOUT_INTERVAL = Math.max(originalTimeout, 30000);
  });
  afterAll(function() {
    jasmine.DEFAULT_TIMEOUT_INTERVAL = originalTimeout;
  });

  var runChild = function(home, code) {
    return new Promise(function(resolve, reject) {
      var script = 'var SRC = ' + JSON.stringify(SRC) + ';\n' + code;
      childProcess.execFile(process.execPath, ['-e', script], {
        env: Object.assign({}, process.env, { HOME: home, USERPROFILE: home }),
        timeout: 30000
      }, function(error, stdout, stderr) {
        if (error) {
          return reject(new Error(String(stderr || error.message)));
        }
        try {
          resolve(JSON.parse(String(stdout).trim().split('\n').pop()));
        } catch (e) {
          reject(new Error('Unexpected output: ' + stdout + stderr));
        }
      });
    });
  };

  var makeHome = function() {
    var home = fs.mkdtempSync(path.join(os.tmpdir(), 'monaca-request-spec-'));
    fs.mkdirSync(path.join(home, '.cordova'));
    fs.writeFileSync(path.join(home, '.cordova', 'monaca.json'), JSON.stringify({
      'x-monaca-param-api-token': 'FAKE_API_TOKEN',
      'x-monaca-param-session': 'FAKE_SESSION=1'
    }));
    fs.writeFileSync(path.join(home, '.cordova', 'monaca_config.json'), '{}');
    return home;
  };

  describe('Monaca#_isApiUrl()', function() {
    var home, result;

    beforeAll(function(done) {
      home = makeHome();
      runChild(home, [
        "var Monaca = require(require('path').join(SRC, 'monaca'));",
        "var m = new Monaca({ clientType: 'cli' });",
        "var urls = ['https://ide.monaca.mobi/api/user/login', 'https://monaca.mobi/en/api/register',",
        "  'https://IDE.monaca.mobi:443/api/x', 'https://github.com/monaca-templates/blank/archive/master.zip',",
        "  'http://ide.monaca.mobi/api/x', 'https://ide.monaca.mobi.example.com/api', 'https://ide.monaca.mobi@example.com/',",
        "  'https://example.com/?https://ide.monaca.mobi/api', '/api/user/login', '', undefined, 'not a url',",
        "  'https://ide%2Emonaca.mobi/api/x', 'https://ide.monaca.mobi%2eexample.com/'];",
        "var v6 = new Monaca('http://[::1]:8080/api', { clientType: 'cli' });",
        "var v6long = new Monaca('http://[0:0:0:0:0:0:0:1]:8080/api', { clientType: 'cli' });",
        "var out = urls.map(function(u) { return [String(u), m._isApiUrl(u)]; });",
        "out.push(['ipv6 root', v6._isApiUrl('http://[::1]:8080/api/user/login')]);",
        "out.push(['ipv6 expanded root', v6long._isApiUrl('http://[0:0:0:0:0:0:0:1]:8080/api/user/login')]);",
        "console.log(JSON.stringify(out));"
      ].join('\n')).then(function(r) { result = r; done(); }, done.fail);
    });

    afterAll(function() {
      fse.removeSync(home);
    });

    it('accepts only the API origins', function() {
      var map = {};
      result.forEach(function(pair) { map[pair[0]] = pair[1]; });
      expect(map['https://ide.monaca.mobi/api/user/login']).toBe(true);
      expect(map['https://monaca.mobi/en/api/register']).toBe(true);
      expect(map['https://IDE.monaca.mobi:443/api/x']).toBe(true);
      expect(map['https://github.com/monaca-templates/blank/archive/master.zip']).toBe(false);
      expect(map['http://ide.monaca.mobi/api/x']).toBe(false);
      expect(map['https://ide.monaca.mobi.example.com/api']).toBe(false);
      expect(map['https://ide.monaca.mobi@example.com/']).toBe(false);
      expect(map['https://example.com/?https://ide.monaca.mobi/api']).toBe(false);
      expect(map['/api/user/login']).toBe(false);
      expect(map['']).toBe(false);
      expect(map['undefined']).toBe(false);
      expect(map['not a url']).toBe(false);
      // The legacy parser used by request reads these hosts differently
      expect(map['https://ide%2Emonaca.mobi/api/x']).toBe(false);
      expect(map['https://ide.monaca.mobi%2eexample.com/']).toBe(false);
      expect(map['ipv6 root']).toBe(true);
      expect(map['ipv6 expanded root']).toBe(true);
    });
  });

  describe('Monaca request credentials', function() {
    var home, seen;

    beforeAll(function(done) {
      home = makeHome();
      runChild(home, [
        "var http = require('http'), Monaca = require(require('path').join(SRC, 'monaca'));",
        "var seen = [];",
        "var record = function(name) { return function(req, res) {",
        "  seen.push({ server: name, url: req.url, cookie: req.headers.cookie || null, referer: req.headers.referer || null });",
        "  if (req.url.indexOf('/api/redirect') === 0) { res.writeHead(302, { Location: 'http://127.0.0.1:' + other.address().port + '/landed.zip' }); return res.end(); }",
        "  if (req.url.indexOf('/api/same-host-redirect') === 0) { res.writeHead(302, { Location: '/api/landed' }); return res.end(); }",
        "  if (req.url.indexOf('/api/embed-redirect') === 0) { res.writeHead(302, { Location: 'http://127.0.0.1:' + other.address().port + '/cb?return=' + encodeURIComponent('http://127.0.0.1' + req.url) }); return res.end(); }",
        "  if (req.url.indexOf('/api/encoded-redirect') === 0) { var hex = 'FAKE_API_TOKEN'.split('').map(function(c) { return '%' + c.charCodeAt(0).toString(16); }).join('');",
        "    res.writeHead(302, { Location: 'http://127.0.0.1:' + other.address().port + '/enc?t=' + encodeURIComponent(hex) }); return res.end(); }",
        "  if (req.url.indexOf('/api/dot-redirect') === 0) { res.writeHead(302, { Location: 'http://127.0.0.1:' + other.address().port + '/x/FAKE_API_TOKEN/../dot' }); return res.end(); }",
        "  if (req.url.indexOf('/api/percent-redirect') === 0) { res.writeHead(302, { Location: 'http://127.0.0.1:' + other.address().port + '/files/100%25.zip' }); return res.end(); }",
        "  if (req.url.indexOf('/own-token') === 0) { res.writeHead(302, { Location: '/landed-own?api_token=THIRD_PARTY' }); return res.end(); }",
        "  if (req.url.indexOf('/api/query-redirect') === 0) { res.writeHead(302, { Location: 'http://127.0.0.1:' + other.address().port + '/kept' + req.url.slice(req.url.indexOf('?')) }); return res.end(); }",
        "  res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{}');",
        "}; };",
        "var api = http.createServer(record('api')), other = http.createServer(record('other'));",
        "api.listen(0, '127.0.0.1', function() { other.listen(0, '127.0.0.1', function() {",
        "  var root = 'http://127.0.0.1:' + api.address().port + '/api';",
        "  var m = new Monaca(root, { clientType: 'cli' });",
        "  var otherUrl = 'http://127.0.0.1:' + other.address().port;",
        "  var tmp = require('path').join(process.env.HOME, 'dl.bin');",
        "  m._get('/user/info')",
        "    .then(function() { return m._get(otherUrl + '/template.zip'); })",
        "    .then(function() { return m._get(root + '/redirect'); })",
        "    .then(function() { return m._get(root + '/same-host-redirect'); })",
        "    .then(function() { return m.download(otherUrl + '/artifact.apk', {}, tmp); })",
        "    .then(function() { return m._get(root + '/query-redirect').catch(function(e) { seen.push({ server: 'client', url: 'query-redirect rejected ' + e }); }); })",
        "    .then(function() { return m._get(otherUrl + '/releases/./blank.zip').catch(function() {}); })",
        "    .then(function() { return m._get(root + '/embed-redirect').catch(function() {}); })",
        "    .then(function() { return m._get(otherUrl + '/own-token').catch(function() {}); })",
        "    .then(function() { return m._get(root + '/encoded-redirect').catch(function() {}); })",
        "    .then(function() { return m._get(root + '/dot-redirect').catch(function() {}); })",
        "    .then(function() { return m._get(root + '/percent-redirect').catch(function() {}); })",
        "    .then(function() { var r; try { r = m._get('http://a%zz@127.0.0.1:' + other.address().port + '/malformed'); } catch (e) { seen.push({ server: 'client', url: 'malformed threw' }); return; }",
        "      return r.then(function() { seen.push({ server: 'client', url: 'malformed sent' }); }, function(e) { seen.push({ server: 'client', url: 'malformed rejected ' + e.message }); }); })",
        "    .then(function() { var f = require('path').join(process.env.HOME, 'blocked.bin');",
        "      return m.download(root + '/query-redirect', {}, f).then(function() { seen.push({ server: 'client', url: 'download resolved' }); },",
        "        function() { seen.push({ server: 'client', url: 'download rejected, file ' + (require('fs').existsSync(f) ? 'written' : 'absent') }); }); })",
        "    .then(function() { console.log(JSON.stringify(seen)); process.exit(0); },",
        "      function(e) { console.log(JSON.stringify({ error: String(e && e.message || e), seen: seen })); process.exit(0); });",
        "}); });"
      ].join('\n')).then(function(r) { seen = r; done(); }, done.fail);
    });

    afterAll(function() {
      fse.removeSync(home);
    });

    var find = function(server, prefix) {
      return seen.filter(function(s) { return s.server === server && s.url.indexOf(prefix) === 0; })[0];
    };

    it('ran every request', function() {
      expect(seen.error).toBeUndefined();
    });

    it('sends the API token and the session to the API', function() {
      var hit = find('api', '/api/user/info');
      expect(hit.url).toContain('api_token=FAKE_API_TOKEN');
      expect(hit.cookie).toBe('FAKE_SESSION=1');
    });

    it('sends neither to another host', function() {
      var hit = find('other', '/template.zip');
      expect(hit.url).not.toContain('api_token');
      expect(hit.cookie).toBeNull();
    });

    it('drops the session and the referer when the API redirects to another host', function() {
      expect(find('api', '/api/redirect').cookie).toBe('FAKE_SESSION=1');
      var hit = find('other', '/landed.zip');
      expect(hit.url).not.toContain('api_token');
      expect(hit.cookie).toBeNull();
      expect(hit.referer).toBeNull();
    });

    it('keeps the session on a redirect within the API host', function() {
      expect(find('api', '/api/landed').cookie).toBe('FAKE_SESSION=1');
    });

    it('does not follow a redirect that would carry the API token to another host', function() {
      expect(find('api', '/api/query-redirect').url).toContain('api_token=FAKE_API_TOKEN');
      expect(find('other', '/kept')).toBeUndefined();
      expect(find('client', 'query-redirect rejected')).toBeDefined();
    });

    it('does not follow a redirect that embeds the API token in another parameter', function() {
      expect(find('other', '/cb')).toBeUndefined();
    });

    it('does not follow a redirect that carries the API token percent-encoded', function() {
      expect(find('other', '/enc')).toBeUndefined();
    });

    it('checks an absolute Location as request sends it, without resolving dot segments', function() {
      expect(seen.filter(function(e) { return e.server === 'other' && e.url.indexOf('FAKE_API_TOKEN') >= 0; }).length).toBe(0);
    });

    it('follows a token-free redirect whose path has an encoded percent sign', function() {
      expect(find('other', '/files/100%25.zip')).toBeDefined();
    });

    it('rejects a URL that the two URL parsers cannot both read', function() {
      expect(find('client', 'malformed rejected Invalid URL.')).toBeDefined();
      expect(find('other', '/malformed')).toBeUndefined();
    });

    it('follows a third-party redirect that has its own api_token parameter', function() {
      expect(find('other', '/landed-own')).toBeDefined();
    });

    it('fails a download whose redirect was blocked without writing the file', function() {
      expect(find('client', 'download rejected, file absent')).toBeDefined();
    });

    it('does not apply the API path check to other hosts', function() {
      expect(find('other', '/releases/./blank.zip')).toBeDefined();
    });

    it('does not attach credentials to downloads from another host', function() {
      var hit = find('other', '/artifact.apk');
      expect(hit.url).not.toContain('api_token');
      expect(hit.cookie).toBeNull();
    });
  });

  describe('relogin during concurrent requests', function() {
    var run = function(loginStatus, options) {
      options = options || {};
      var home = makeHome();
      return runChild(home, [
        "var http = require('http'), Monaca = require(require('path').join(SRC, 'monaca'));",
        "var relogins = 0, hits = 0, expireAgainAfter = " + (options.expireAgainAfter || 0) + ", slow401 = " + (options.slow401 || 0) + ";",
        "var srv = http.createServer(function(req, res) { var b = ''; req.on('data', function(c) { b += c; }); req.on('end', function() {",
        "  if (req.url.indexOf('/api/user/login') === 0) { relogins++; return setTimeout(function() {",
        "    if (" + loginStatus + " !== 200) { res.writeHead(" + loginStatus + ", { 'Content-Type': 'application/json' }); return res.end('{\"status\":\"fail\",\"message\":\"no\"}'); }",
        "    res.writeHead(200, { 'Content-Type': 'application/json', 'x-monaca-param-api-token': 'T2', 'x-monaca-param-session': 'S=2' });",
        "    res.end('{\"status\":\"ok\",\"result\":{\"token\":\"R2\"}}'); }, " + (options.loginDelay || 0) + "); }",
        "  hits++;",
        "  if (expireAgainAfter && hits > expireAgainAfter) { res.writeHead(401, { 'Content-Type': 'application/json' }); return res.end(" + JSON.stringify(options.laterBody || '{"message":"expired again"}') + "); }",

        "  if ((req.headers.cookie || '') !== 'S=2') { var odd = /[13579]$/.test(req.url.split('?')[0]);",
        "    return setTimeout(function() { res.writeHead(401, { 'Content-Type': 'application/json' }); res.end('{\"message\":\"expired\"}'); }, odd ? slow401 : 0); }",
        "  setTimeout(function() { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{}'); }, 10);",
        "}); });",
        "srv.listen(0, '127.0.0.1', function() {",
        "  var m = new Monaca('http://127.0.0.1:' + srv.address().port + '/api', { clientType: 'cli' });",
        "  m.setData({ reloginToken: 'R', 'x-monaca-param-session': 'FAKE_SESSION=1' }).then(function() {",
        "    var count = " + (options.count || 4) + ", stagger = " + (options.stagger || 0) + ";",
        "    var calls = []; for (var i = 0; i < count; i++) { calls.push(i); }",
        "    return Promise.all(calls.map(function(i) { return new Promise(function(r) { setTimeout(r, i * stagger); }).then(function() {",
        "      return m._get('/x/' + i).then(function() { return 'ok'; }, function(e) { return 'failed: ' + e.message; }); }); }))",
        "      .then(function(results) { return " + (options.thenOneMore ? "m._get('/later').then(function() { return results.concat(['later ok']); }, function(e) { return results.concat(['later failed: ' + e.message]); })" : "results") + "; });",
        "  }).then(function(results) { console.log(JSON.stringify({ results: results, relogins: relogins, hits: hits })); process.exit(0); });",
        "});"
      ].join('\n')).then(function(r) { fse.removeSync(home); return r; });
    };

    it('shares one relogin and retries every request that got 401', function(done) {
      run(200).then(function(r) {
        expect(r.results).toEqual(['ok', 'ok', 'ok', 'ok']);
        expect(r.relogins).toBe(1);
        done();
      }, done.fail);
    });

    it('fails the requests, without hanging or retrying, when the relogin itself is rejected', function(done) {
      run(401).then(function(r) {
        expect(r.results).toEqual([1, 2, 3, 4].map(function() { return 'failed: Error in user authentication. Please login first.'; }));
        expect(r.relogins).toBe(1);
        expect(r.hits).toBe(4);
        done();
      }, done.fail);
    });

    it('retries requests sent before the relogin whose 401 arrives after it finished', function(done) {
      run(200, { count: 10, stagger: 15, loginDelay: 60 }).then(function(r) {
        expect(r.results.filter(function(x) { return x === 'ok'; }).length).toBe(10);
        expect(r.relogins).toBe(1);
        done();
      }, done.fail);
    });

    it('relogs in only once per instance, as before, when the session expires again', function(done) {
      run(200, { count: 2, expireAgainAfter: 4, thenOneMore: true }).then(function(r) {
        expect(r.results).toEqual(['ok', 'ok', 'later failed: expired again']);
        expect(r.relogins).toBe(1);
        expect(r.hits).toBe(5);
        done();
      }, done.fail);
    });

    [['{}', 'a 401 body without a message'], ['Unauthorized', 'a 401 body that is not JSON']].forEach(function(c) {
      it('fails a request that is not retried with the default message for ' + c[1], function(done) {
        run(200, { count: 2, expireAgainAfter: 4, thenOneMore: true, laterBody: c[0] }).then(function(r) {
          expect(r.results).toEqual(['ok', 'ok', 'later failed: Error in user authentication. Please login first.']);
          done();
        }, done.fail);
      });
    });

    it('retries a request whose 401 for the old session arrives after the relogin finished', function(done) {
      run(200, { count: 4, slow401: 200, loginDelay: 20 }).then(function(r) {
        expect(r.results).toEqual(['ok', 'ok', 'ok', 'ok']);
        expect(r.relogins).toBe(1);
        expect(r.hits).toBe(8);
        done();
      }, done.fail);
    });

    it('fails a later request with the server message after a failed relogin', function(done) {
      run(401, { count: 1, thenOneMore: true }).then(function(r) {
        expect(r.results).toEqual(['failed: Error in user authentication. Please login first.', 'later failed: expired']);
        expect(r.relogins).toBe(1);
        expect(r.hits).toBe(2);
        done();
      }, done.fail);
    });
  });

  describe('file uploads', function() {
    it('send each file in full, from memory rather than an fs stream', function(done) {
      var home = makeHome();
      var names = ['a.css', 'key.keystore', 'c.cer', 'p.mobileprovision', 'd.p12'];
      names.forEach(function(name, i) {
        // Binary content with CR, LF and bytes above 0x7f, so that any change shows in the comparison
        var content = Buffer.alloc(1000 + i * 700);
        for (var j = 0; j < content.length; j++) { content[j] = (j * 31 + i) & 0xff; }
        fs.writeFileSync(path.join(home, name), content);
      });
      runChild(home, [
        "var http = require('http'), fs = require('fs'), path = require('path');",
        // monaca.js reads files through fs-extra, whose createReadStream is not the one of fs
        "var fse = require(path.join(SRC, '..', 'node_modules', 'fs-extra')), streams = 0;",
        "[fs, fse].forEach(function(mod) { var orig = mod.createReadStream; mod.createReadStream = function() { streams++; return orig.apply(mod, arguments); }; });",
        "var Monaca = require(path.join(SRC, 'monaca')), parts = {};",
        "var srv = http.createServer(function(req, res) { var b = []; req.on('data', function(c) { b.push(c); }); req.on('end', function() {",
        "  var body = Buffer.concat(b), text = body.toString('latin1'), m = text.match(/filename=\"([^\"]+)\"/);",
        "  if (m) {",
        "    var start = text.indexOf('\\r\\n\\r\\n', m.index) + 4, end = text.indexOf('\\r\\n--', start);",
        "    var original = fs.readFileSync(path.join(process.env.HOME, m[1]));",
        "    parts[m[1]] = { same: body.slice(start, end).equals(original), lengthOk: +req.headers['content-length'] === body.length };",
        "  }",
        "  res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{\"status\":\"ok\",\"result\":{}}'); }); });",
        "srv.listen(0, '127.0.0.1', function() {",
        "  var m = new Monaca('http://127.0.0.1:' + srv.address().port + '/api', { clientType: 'cli' });",
        "  var f = function(n) { return path.join(process.env.HOME, n); };",
        "  var t = setTimeout(function() { console.log(JSON.stringify({ result: 'hang', parts: parts })); process.exit(0); }, 10000);",
        "  Promise.all([",
        "    m.uploadFile('5f0000000000000000000abc', f('a.css'), '/www/a.css'),",
        "    m.uploadSigningKeyStore('5f0000000000000000000abc', f('key.keystore'), 'pw'),",
        "    m.uploadSigningCertificate(f('c.cer')),",
        "    m.uploadSigningProvisioningProfile(f('p.mobileprovision')),",
        "    m.uploadSigningPKCS12(f('d.p12'), 'pw')",
        "  ]).then(function() { clearTimeout(t); console.log(JSON.stringify({ result: 'ok', parts: parts, streams: streams })); process.exit(0); },",
        "    function(e) { clearTimeout(t); console.log(JSON.stringify({ result: 'failed ' + (e && e.message || e), parts: parts })); process.exit(0); });",
        "});"
      ].join('\n')).then(function(r) {
        fse.removeSync(home);
        expect(r.result).toBe('ok');
        expect(r.streams).toBe(0);
        names.forEach(function(name) {
          expect(r.parts[name]).toEqual({ same: true, lengthOk: true });
        });
        done();
      }, done.fail);
    });
  });

  describe('file upload retried after relogin', function() {
    it('sends the file again with its content', function(done) {
      var home = makeHome();
      fs.writeFileSync(path.join(home, 'upload.txt'), 'FILECONTENT');
      runChild(home, [
        "var http = require('http'), fs = require('fs'), path = require('path'), Monaca = require(path.join(SRC, 'monaca'));",
        "var uploads = [];",
        "var srv = http.createServer(function(req, res) { var b = ''; req.on('data', function(c) { b += c; }); req.on('end', function() {",
        "  if (req.url.indexOf('/api/user/login') === 0) {",
        "    res.writeHead(200, { 'Content-Type': 'application/json', 'x-monaca-param-api-token': 'T2', 'x-monaca-param-session': 'S=2' });",
        "    return res.end('{\"status\":\"ok\",\"result\":{\"token\":\"R2\"}}'); }",
        "  var ok = (req.headers.cookie || '') === 'S=2'; uploads.push({ ok: ok, hasContent: b.indexOf('FILECONTENT') >= 0, hasPath: b.indexOf('/www/upload.txt') >= 0 });",
        "  if (!ok) { res.writeHead(401, { 'Content-Type': 'application/json' }); return res.end('{\"message\":\"expired\"}'); }",
        "  res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{\"status\":\"ok\",\"result\":{}}');",
        "}); });",
        "srv.listen(0, '127.0.0.1', function() {",
        "  var m = new Monaca('http://127.0.0.1:' + srv.address().port + '/api', { clientType: 'cli' });",
        "  m.setData({ reloginToken: 'R', 'x-monaca-param-session': 'S=1' }).then(function() {",
        "    var t = setTimeout(function() { console.log(JSON.stringify({ result: 'hang', uploads: uploads })); process.exit(0); }, 5000);",
        "    return m.uploadFile('5f0000000000000000000abc', path.join(process.env.HOME, 'upload.txt'), '/www/upload.txt').then(",
        "      function() { clearTimeout(t); console.log(JSON.stringify({ result: 'ok', uploads: uploads })); process.exit(0); },",
        "      function(e) { clearTimeout(t); console.log(JSON.stringify({ result: 'failed ' + e.message, uploads: uploads })); process.exit(0); });",
        "  });",
        "});"
      ].join('\n')).then(function(r) {
        fse.removeSync(home);
        expect(r.result).toBe('ok');
        expect(r.uploads.length).toBe(2);
        expect(r.uploads[1]).toEqual({ ok: true, hasContent: true, hasPath: true });
        done();
      }, done.fail);
    });
  });

  describe('project_id', function() {
    var home, result;

    beforeAll(function(done) {
      home = makeHome();
      var projects = {
        valid: '5f0000000000000000000abc',
        empty: '',
        nullId: null,
        crafted: '5f0000000000000000000abc/delete?',
        dots: '..',
        number: 123
      };
      Object.keys(projects).forEach(function(name) {
        fs.mkdirSync(path.join(home, name, '.monaca'), { recursive: true });
        fs.writeFileSync(path.join(home, name, '.monaca', 'local_properties.json'), JSON.stringify({ project_id: projects[name] }));
      });
      fs.mkdirSync(path.join(home, 'missing', '.monaca'), { recursive: true });
      fs.writeFileSync(path.join(home, 'missing', '.monaca', 'local_properties.json'), '{}');

      runChild(home, [
        "var path = require('path'), Monaca = require(path.join(SRC, 'monaca'));",
        "var m = new Monaca('http://127.0.0.1:9/api', { clientType: 'cli' });",
        "var out = { read: {}, paths: [] };",
        "m._request = function(method, resource) { out.paths.push(resource); return Promise.reject(new Error('stop')); };",
        "var names = ['valid', 'crafted', 'dots', 'number', 'missing', 'empty', 'nullId'];",
        "names.reduce(function(p, name) { return p.then(function() {",
        "  return m.getProjectId(path.join(process.env.HOME, name)).then(",
        "    function(v) { out.read[name] = { ok: v === undefined ? null : v }; },",
        "    function(e) { out.read[name] = { error: e.message }; });",
        "}); }, Promise.resolve())",
        ".then(function() {",
        "  return m.checkBuildAvailability({ projectId: '5f0000000000000000000abc/delete?' }, { platform: 'android', purpose: 'debug' }).catch(function() {});",
        "}).then(function() {",
        "  delete m._request; out.dots = {};",
        "  return ['..', '.', '%2e%2E', '%2E.'].reduce(function(p, seg) { return p.then(function() {",
        "    return m._get('/project/' + seg + '/can_build_app').then(",
        "      function() { out.dots[seg] = 'sent'; }, function(e) { out.dots[seg] = e.message; });",
        "  }); }, Promise.resolve()).then(function() {",
        "    return m.checkBuildAvailability({ projectId: '..' }, { platform: 'android', purpose: 'debug' }).then(",
        "      function() { out.dotsViaApi = 'sent'; }, function(e) { out.dotsViaApi = e.message; });",
        "  });",
        "}).then(function() {",
        "  var dir = path.join(process.env.HOME, 'valid');",
        "  return m.setProjectId(dir, '../other').then(function() { out.set = 'written'; }, function(e) { out.set = e.message; })",
        "    .then(function() { return m.getProjectId(dir); }).then(function(v) { out.afterSet = v; });",
        "}).then(function() {",
        "  var created = 0; m.isMonacaProject = function() { return Promise.resolve('cordova'); };",
        "  m.relogin = function() { return Promise.resolve(); };",
        "  m.createProject = function() { created++; return Promise.resolve({ projectId: '5f0000000000000000000def' }); };",
        "  return m.startRemoteBuild({ path: path.join(process.env.HOME, 'crafted'), name: 'x' }).then(",
        "    function() { out.remoteBuild = 'started'; }, function(e) { out.remoteBuild = String(e && e.message || e); })",
        "    .then(function() { out.created = created; });",
        "}).then(function() { console.log(JSON.stringify(out)); });"
      ].join('\n')).then(function(r) { result = r; done(); }, done.fail);
    });

    afterAll(function() {
      fse.removeSync(home);
    });

    it('accepts a valid id and a missing one', function() {
      expect(result.read.valid.ok).toBe('5f0000000000000000000abc');
      expect(result.read.missing.ok).toBeNull();
      expect(result.read.empty.ok).toBeNull();
      expect(result.read.nullId.ok).toBeNull();
    });

    it('rejects ids that are not Monaca project ids', function() {
      ['crafted', 'dots', 'number'].forEach(function(name) {
        expect(result.read[name].error).toContain('Invalid project_id');
      });
    });

    it('keeps an id inside one path segment', function() {
      expect(result.paths).toEqual(['/project/5f0000000000000000000abc%2Fdelete%3F/can_build_app']);
    });

    it('does not send a request whose path has a dot segment', function() {
      ['..', '.', '%2e%2E', '%2E.'].forEach(function(seg) {
        expect(result.dots[seg]).toBe('Invalid request path.');
      });
      expect(result.dotsViaApi).toContain('Invalid request path.');
    });

    it('does not save an invalid project id', function() {
      expect(result.set).toContain('Invalid project_id');
      expect(result.afterSet).toBe('5f0000000000000000000abc');
    });

    it('reports an invalid project id on remote build instead of creating a project', function() {
      expect(result.remoteBuild).toContain('Invalid project_id');
      expect(result.created).toBe(0);
    });
  });

  describe('files under ~/.cordova', function() {
    var home, modes;

    beforeAll(function(done) {
      if (process.platform === 'win32') {
        return done();
      }
      home = makeHome();
      // Files left by older versions with the default mode
      fs.chmodSync(path.join(home, '.cordova', 'monaca.json'), 0o644);
      fs.chmodSync(path.join(home, '.cordova', 'monaca_config.json'), 0o644);

      runChild(home, [
        "var fs = require('fs'), path = require('path'), Monaca = require(path.join(SRC, 'monaca'));",
        "var mode = function(f) { return (fs.statSync(path.join(process.env.HOME, '.cordova', f)).mode & 0o777).toString(8); };",
        "var m = new Monaca({ clientType: 'cli' });",
        "var onLoad = { data: mode('monaca.json'), config: mode('monaca_config.json') };",
        "fs.chmodSync(path.join(process.env.HOME, '.cordova', 'monaca.json'), 0o644);",
        "fs.chmodSync(path.join(process.env.HOME, '.cordova', 'monaca_config.json'), 0o644);",
        "m.setData({ reloginToken: 'FAKE' })",
        "  .then(function() { return m.setConfig('http_proxy', 'http://127.0.0.1:3128'); })",
        "  .then(function() { console.log(JSON.stringify({ onLoad: onLoad, data: mode('monaca.json'), config: mode('monaca_config.json'),",
        "    saved: JSON.parse(fs.readFileSync(path.join(process.env.HOME, '.cordova', 'monaca.json'))).reloginToken,",
        "    files: fs.readdirSync(path.join(process.env.HOME, '.cordova')).sort() })); });"
      ].join('\n')).then(function(r) { modes = r; done(); }, done.fail);
    });

    afterAll(function() {
      if (home) {
        fse.removeSync(home);
      }
    });

    it('keeps tokens and settings readable only by the user', function() {
      if (process.platform === 'win32') {
        return;
      }
      expect(modes.onLoad).toEqual({ data: '600', config: '600' });
      expect(modes.data).toBe('600');
      expect(modes.config).toBe('600');
      expect(modes.saved).toBe('FAKE');
      // setConfig resolves before lockfile finishes removing its .lock file
      expect(modes.files.filter(function(f) { return !/\.lock$/.test(f); })).toEqual(['monaca.json', 'monaca_config.json']);
    });
  });

  describe('utils.writePrivateFile()', function() {
    var utils = require(path.join(SRC, 'utils'));

    it('replaces the target of a symlink and keeps the link', function(done) {
      if (process.platform === 'win32') {
        return done();
      }
      var dir = fs.mkdtempSync(path.join(os.tmpdir(), 'monaca-private-file-'));
      var target = path.join(dir, 'real.json'), link = path.join(dir, 'link.json');
      fs.writeFileSync(target, 'old', { mode: 0o644 });
      fs.symlinkSync(target, link);
      utils.writePrivateFile(link, 'new', function(error) {
        try {
          expect(error).toBeNull();
          expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
          expect(fs.readFileSync(target, 'utf8')).toBe('new');
          expect((fs.statSync(target).mode & 0o777).toString(8)).toBe('600');
          expect(fs.readdirSync(dir).sort()).toEqual(['link.json', 'real.json']);
          done();
        } catch (e) {
          done.fail(e);
        } finally {
          fse.removeSync(dir);
        }
      });
    });
  });

  describe('utils.writePrivateFile() with a dangling symlink', function() {
    var utils = require(path.join(SRC, 'utils'));

    it('creates the target and keeps the link', function(done) {
      if (process.platform === 'win32') {
        return done();
      }
      var dir = fs.mkdtempSync(path.join(os.tmpdir(), 'monaca-private-file-'));
      var target = path.join(dir, 'later.json'), link = path.join(dir, 'link.json');
      fs.symlinkSync(target, link);
      utils.writePrivateFile(link, 'new', function(error) {
        try {
          expect(error).toBeNull();
          expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
          expect(fs.readFileSync(target, 'utf8')).toBe('new');
          done();
        } catch (e) {
          done.fail(e);
        } finally {
          fse.removeSync(dir);
        }
      });
    });
  });

  describe('behavior kept from 5.2.1', function() {
    var utils = require(path.join(SRC, 'utils'));

    it('saves into a writable file when its directory does not allow new files', function(done) {
      if (process.platform === 'win32' || (process.getuid && process.getuid() === 0)) {
        return done();
      }
      var dir = fs.mkdtempSync(path.join(os.tmpdir(), 'monaca-ro-dir-'));
      var file = path.join(dir, 'monaca.json');
      fs.writeFileSync(file, 'old'); fs.chmodSync(file, 0o644);
      fs.chmodSync(dir, 0o500);
      utils.writePrivateFile(file, 'new', function(error) {
        fs.chmodSync(dir, 0o700);
        try {
          expect(error).toBeNull();
          expect(fs.readFileSync(file, 'utf8')).toBe('new');
          expect((fs.statSync(file).mode & 0o777).toString(8)).toBe('600');
          expect(fs.readdirSync(dir)).toEqual(['monaca.json']);
          done();
        } catch (e) {
          done.fail(e);
        } finally {
          fse.removeSync(dir);
        }
      });
    });

    it('still fails when neither the directory nor the file is writable', function(done) {
      if (process.platform === 'win32' || (process.getuid && process.getuid() === 0)) {
        return done();
      }
      var dir = fs.mkdtempSync(path.join(os.tmpdir(), 'monaca-ro-both-'));
      var file = path.join(dir, 'monaca.json');
      fs.writeFileSync(file, 'old'); fs.chmodSync(file, 0o400);
      fs.chmodSync(dir, 0o500);
      utils.writePrivateFile(file, 'new', function(error) {
        fs.chmodSync(dir, 0o700); fs.chmodSync(file, 0o600);
        expect(error && error.code).toBe('EACCES');
        expect(fs.readFileSync(file, 'utf8')).toBe('old');
        fse.removeSync(dir);
        done();
      });
    });

    it('writes into a FIFO instead of replacing it', function(done) {
      if (process.platform === 'win32') {
        return done();
      }
      var dir = fs.mkdtempSync(path.join(os.tmpdir(), 'monaca-fifo-'));
      var fifo = path.join(dir, 'pairing.json');
      if (childProcess.spawnSync('mkfifo', [fifo]).status !== 0) {
        fse.removeSync(dir);
        return done();
      }
      var reader = fs.createReadStream(fifo), got = '';
      reader.on('data', function(c) { got += c; });
      reader.on('end', function() {
        expect(got).toBe('{"k":1}');
        expect(fs.statSync(fifo).isFIFO()).toBe(true);
        fse.removeSync(dir);
        done();
      });
      utils.writePrivateFile(fifo, '{"k":1}', function(error) {
        expect(error).toBeNull();
      });
    });

    it('keeps the referer on redirects of downloads that carry no credentials', function(done) {
      var home = makeHome();
      runChild(home, [
        "var http = require('http'), Monaca = require(require('path').join(SRC, 'monaca'));",
        "var seen = [];",
        "var srv = http.createServer(function(req, res) { seen.push({ url: req.url, referer: req.headers.referer || null });",
        "  if (req.url === '/start') { res.writeHead(302, { Location: '/next' }); return res.end(); } res.end('x'); });",
        "srv.listen(0, '127.0.0.1', function() {",
        "  var m = new Monaca('http://127.0.0.1:9/api', { clientType: 'cli' });",
        "  m._get('http://127.0.0.1:' + srv.address().port + '/start').catch(function() {}).then(function() { console.log(JSON.stringify(seen)); process.exit(0); });",
        "});"
      ].join('\n')).then(function(seen) {
        fse.removeSync(home);
        expect(seen[1].url).toBe('/next');
        expect(seen[1].referer).toContain('/start');
        done();
      }, done.fail);
    });

    it('does not throw for a project id that cannot be URL-encoded', function(done) {
      var home = makeHome();
      runChild(home, [
        "var Monaca = require(require('path').join(SRC, 'monaca'));",
        "var m = new Monaca('http://127.0.0.1:9/api', { clientType: 'cli' }), paths = [];",
        "m._request = function(method, resource) { paths.push(resource); return Promise.reject(new Error('stop')); };",
        "var result;",
        "try { result = m.checkBuildAvailability({ projectId: 'a\\ud800b' }, { platform: 'android', purpose: 'debug' }); } catch (e) { console.log(JSON.stringify({ threw: e.message })); process.exit(0); }",
        "result.catch(function() {}).then(function() { console.log(JSON.stringify({ paths: paths })); process.exit(0); });"
      ].join('\n')).then(function(r) {
        fse.removeSync(home);
        expect(r.threw).toBeUndefined();
        expect(r.paths).toEqual(['/project/a%EF%BF%BDb/can_build_app']);
        done();
      }, done.fail);
    });
  });

  describe('utils.writePrivateFile() edge cases', function() {
    var utils = require(path.join(SRC, 'utils'));
    var dir;
    var write = function(file, data) {
      return new Promise(function(resolve) { utils.writePrivateFile(file, data, resolve); });
    };

    beforeEach(function() {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'monaca-private-edge-'));
    });

    afterEach(function() {
      fse.removeSync(dir);
    });

    it('keeps a read-only file failing as before', function(done) {
      // root can write a 0400 file, and the previous in-place write succeeded there too
      if (process.platform === 'win32' || (process.getuid && process.getuid() === 0)) {
        return done();
      }
      var file = path.join(dir, 'ro.json');
      fs.writeFileSync(file, 'old'); fs.chmodSync(file, 0o400);
      write(file, 'new').then(function(error) {
        expect(error && error.code).toBe('EACCES');
        expect(fs.readFileSync(file, 'utf8')).toBe('old');
        fs.chmodSync(file, 0o600);
        done();
      });
    });

    it('follows a directory link before "..", as the file system does', function(done) {
      if (process.platform === 'win32') {
        return done();
      }
      fs.mkdirSync(path.join(dir, 'real', 'sub'), { recursive: true });
      fs.symlinkSync(path.join(dir, 'real', 'sub'), path.join(dir, 'linkdir'));
      fs.symlinkSync('linkdir/../target.json', path.join(dir, 'cfg.json'));
      write(path.join(dir, 'cfg.json'), 'new').then(function(error) {
        expect(error).toBeNull();
        expect(fs.readFileSync(path.join(dir, 'real', 'target.json'), 'utf8')).toBe('new');
        expect(fs.existsSync(path.join(dir, 'target.json'))).toBe(false);
        expect(fs.lstatSync(path.join(dir, 'cfg.json')).isSymbolicLink()).toBe(true);
        done();
      });
    });

    it('writes in place, restricted first, when the file cannot be replaced', function(done) {
      if (process.platform === 'win32') {
        return done();
      }
      var file = path.join(dir, 'mounted.json');
      fs.writeFileSync(file, 'old'); fs.chmodSync(file, 0o644);
      var rename = fse.rename;
      fse.rename = function(from, to, cb) {
        var error = new Error('busy'); error.code = 'EBUSY'; cb(error);
      };
      write(file, 'new').then(function(error) {
        fse.rename = rename;
        expect(error).toBeNull();
        expect(fs.readFileSync(file, 'utf8')).toBe('new');
        expect((fs.statSync(file).mode & 0o777).toString(8)).toBe('600');
        expect(fs.readdirSync(dir)).toEqual(['mounted.json']);
        done();
      });
    });

    it('fails on a symlink loop instead of replacing the link', function(done) {
      if (process.platform === 'win32') {
        return done();
      }
      fs.symlinkSync(path.join(dir, 'b'), path.join(dir, 'a'));
      fs.symlinkSync(path.join(dir, 'a'), path.join(dir, 'b'));
      write(path.join(dir, 'a'), 'new').then(function(error) {
        expect(error).not.toBeNull();
        expect(fs.lstatSync(path.join(dir, 'a')).isSymbolicLink()).toBe(true);
        done();
      });
    });
  });

  describe('utils.restrictToOwner()', function() {
    var utils = require(path.join(SRC, 'utils'));

    it('leaves a directory as it is', function() {
      if (process.platform === 'win32') {
        return;
      }
      var dir = fs.mkdtempSync(path.join(os.tmpdir(), 'monaca-restrict-dir-'));
      fs.chmodSync(dir, 0o755);
      utils.restrictToOwner(dir);
      try {
        expect((fs.statSync(dir).mode & 0o777).toString(8)).toBe('755');
      } finally {
        fse.removeSync(dir);
      }
    });

    it('drops group and other permissions without adding owner ones', function() {
      if (process.platform === 'win32') {
        return;
      }
      var dir = fs.mkdtempSync(path.join(os.tmpdir(), 'monaca-restrict-'));
      var readOnly = path.join(dir, 'ro.json'), open = path.join(dir, 'open.json');
      fs.writeFileSync(readOnly, '{}'); fs.chmodSync(readOnly, 0o444);
      fs.writeFileSync(open, '{}'); fs.chmodSync(open, 0o644);
      utils.restrictToOwner(readOnly);
      utils.restrictToOwner(open);
      try {
        expect((fs.statSync(readOnly).mode & 0o777).toString(8)).toBe('400');
        expect((fs.statSync(open).mode & 0o777).toString(8)).toBe('600');
      } finally {
        fs.chmodSync(readOnly, 0o600);
        fse.removeSync(dir);
      }
    });
  });

  describe('Localkit requests from the network', function() {
    var LocalAuth = require(path.join(SRC, 'localkit', 'localAuth')),
      Api = require(path.join(SRC, 'localkit', 'api'));

    ['constructor', '__proto__', 'toString', 'length', 'hasOwnProperty'].forEach(function(name) {
      it('does not treat "' + name + '" as a one-time password', function(done) {
        var auth = new LocalAuth();
        var result;
        try {
          result = auth.validateOneTimePassword(name);
        } catch (e) {
          return done.fail('threw: ' + e.message);
        }
        result.then(function() { done.fail('accepted'); }, function() { done(); });
      });
    });

    it('still accepts an issued one-time password', function(done) {
      var auth = new LocalAuth();
      auth.generateOneTimePassword(60000).then(function(password) {
        var hash = require('crypto').createHash('sha256').update(password.data).digest('hex');
        return auth.validateOneTimePassword(hash);
      }).then(function() { done(); }, function(e) { done.fail(String(e)); });
    });

    it('answers 400 to a pairing request without parameters', function() {
      var api = new Api({ monaca: {}, pairingKeys: {}, emit: function() {} });
      var written = {};
      var response = {
        writeHead: function(code) { written.code = code; },
        end: function(body) { written.body = body; }
      };
      expect(function() { api.pairingApi({ url: '/api/pairing/request' }, response); }).not.toThrow();
      expect(written.code).toBe(400);
    });
  });
})();
