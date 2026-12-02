(function() {
  'use strict';

  // A sync must not end as a success when files were not transferred intact. Runs offline against a
  // local server, in child processes with HOME pointed at a temporary directory (see monaca.request.spec.js).
  var path = require('path'),
    fs = require('fs'),
    os = require('os'),
    fse = require('fs-extra'),
    childProcess = require('child_process');

  var SRC = path.join(__dirname, '..', 'src');
  var PROJECT_ID = '5f0000000000000000000abc';

  var originalTimeout;
  beforeAll(function() {
    originalTimeout = jasmine.DEFAULT_TIMEOUT_INTERVAL;
    jasmine.DEFAULT_TIMEOUT_INTERVAL = Math.max(originalTimeout, 30000);
  });
  afterAll(function() {
    jasmine.DEFAULT_TIMEOUT_INTERVAL = originalTimeout;
  });

  var makeHome = function() {
    var home = fs.mkdtempSync(path.join(os.tmpdir(), 'monaca-integrity-spec-'));
    fs.mkdirSync(path.join(home, '.cordova'));
    fs.writeFileSync(path.join(home, '.cordova', 'monaca.json'), JSON.stringify({
      'x-monaca-param-api-token': 'FAKE_API_TOKEN',
      'x-monaca-param-session': 'FAKE_SESSION=1',
      reloginToken: 'FAKE_RELOGIN'
    }));
    fs.writeFileSync(path.join(home, '.cordova', 'monaca_config.json'), '{}');
    return home;
  };

  var makeProject = function(home, files) {
    var dir = path.join(home, 'project');
    fse.mkdirsSync(path.join(dir, '.monaca'));
    fs.writeFileSync(path.join(dir, '.monaca', 'local_properties.json'), JSON.stringify({ project_id: PROJECT_ID }));
    fs.writeFileSync(path.join(dir, '.monaca', 'project_info.json'), '{"cordova_version":"13.0.0"}');
    fs.writeFileSync(path.join(dir, '.monacaignore'), '');
    fs.writeFileSync(path.join(dir, 'config.xml'), '<?xml version="1.0"?><widget id="x" version="1.0.0"><name>x</name></widget>');
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'x', version: '1.0.0', dependencies: { 'cordova-android': '13.0.0' } }));
    Object.keys(files).forEach(function(name) {
      fse.outputFileSync(path.join(dir, name), files[name]);
    });
    return dir;
  };

  // Runs scenario(m, server, finish) in a child process. The server answers with respond(req, body, res).
  // Both functions are serialized, so they can only use what the child defines.
  var run = function(home, setup, respond, scenario) {
    var code = [
      'var http = require("http"), fs = require("fs"), path = require("path");',
      'var SRC = ' + JSON.stringify(SRC) + ', PROJECT_ID = ' + JSON.stringify(PROJECT_ID) + ';',
      'var crc = function(b) { return require(path.join(SRC, "..", "node_modules", "buffer-crc32"))(b).toString("hex"); };',
      '(' + setup.toString() + ')();',
      'var Monaca = require(path.join(SRC, "monaca"));',
      'require(path.join(SRC, "utils")).sleep = function() { return Promise.resolve(); };',
      'var respond = ' + respond.toString() + ';',
      'var seen = [];',
      'var srv = http.createServer(function(req, res) { var b = []; req.on("data", function(c) { b.push(c); });',
      '  req.on("end", function() { seen.push(req.url.split("?")[0]); respond(req, Buffer.concat(b), res); }); });',
      'srv.listen(0, "127.0.0.1", function() {',
      '  var m = new Monaca("http://127.0.0.1:" + srv.address().port + "/api", { clientType: "cli" });',
      '  var finish = function(result) { result.seen = seen; console.log(JSON.stringify(result)); process.exit(0); };',
      '  setTimeout(function() { finish({ result: "hang" }); }, 15000);',
      '  (' + scenario.toString() + ')(m, finish);',
      '});'
    ].join('\n');
    return new Promise(function(resolve, reject) {
      childProcess.execFile(process.execPath, ['-e', code], {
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

  var noSetup = function() {};

  var settle = function(promise, finish, extra) {
    promise.then(function() {
      finish(Object.assign({ result: 'ok' }, extra && extra()));
    }, function(e) {
      finish(Object.assign({ result: 'failed', message: String(e && e.message || JSON.stringify(e)) }, extra && extra()));
    });
  };

  describe('file/save response hash', function() {
    var cases = [
      ['the CRC32 of the content sent', 'ok', 'ok'],
      ['another CRC32', 'broken', 'failed'],
      ['no hash', 'none', 'ok'],
      ['false as the hash (it could not read the file it wrote)', 'false', 'failed'],
      ['status fail', 'status-fail', 'failed'],
      ['an HTML page', 'html', 'failed']
    ];
    cases.forEach(function(c) {
      it('ends as ' + c[2] + ' when the server answers with ' + c[0], function(done) {
        var home = makeHome();
        fs.writeFileSync(path.join(home, 'a.js'), 'console.log("a");');
        var respond = new Function('req', 'body', 'res', [
          'var mode = ' + JSON.stringify(c[1]) + ', start = body.indexOf("\\r\\n\\r\\n", body.indexOf("name=\\"file\\"")) + 4;',
          'var content = body.slice(start, body.lastIndexOf("\\r\\n--"));',
          'var hash = mode === "ok" ? { "/www/a.js": crc(content) } : mode === "broken" ? { "/www/a.js": crc(content.slice(1)) } : mode === "false" ? { "/www/a.js": false } : {};',
          'res.writeHead(200, { "Content-Type": mode === "html" ? "text/html" : "application/json" });',
          'if (mode === "html") { return res.end("<html><body>Service Unavailable</body></html>"); }',
          'res.end(JSON.stringify({ status: mode === "status-fail" ? "fail" : "ok", result: { path: "/www/a.js", hash: hash } }));'
        ].join('\n'));
        run(home, noSetup, respond, new Function('m', 'finish', [
          'var settle = ' + settle.toString() + ';',
          'settle(m.uploadFile(PROJECT_ID, path.join(process.env.HOME, "a.js"), "/www/a.js"), finish);'
        ].join('\n'))).then(function(r) {
          fse.removeSync(home);
          expect(r.result).toBe(c[2]);
          if (c[2] === 'failed') {
            expect(r.message).toContain('/www/a.js');
          }
          done();
        }, done.fail);
      });
    });
  });

  describe('file/read content hash', function() {
    var download = function(mode) {
      var home = makeHome();
      fs.writeFileSync(path.join(home, 'a.js'), 'OLD');
      var respond = new Function('req', 'body', 'res', [
        'var mode = ' + JSON.stringify(mode) + ', data = Buffer.from("console.log(\\"new\\");"), sent = Buffer.from(data);',
        'if (mode === "broken") { sent[0] ^= 0xff; }',
        'var headers = { "Content-Type": "application/octet-stream", "Content-Length": sent.length };',
        'if (mode !== "none") { headers["X-Monaca-Param-Content-Hash"] = crc(data).toUpperCase(); }',
        'res.writeHead(200, headers); res.end(sent);'
      ].join('\n'));
      return run(home, noSetup, respond, new Function('m', 'finish', [
        'var settle = ' + settle.toString() + ', local = path.join(process.env.HOME, "a.js");',
        'settle(m.downloadFile(PROJECT_ID, "/www/a.js", local), finish, function() { return { local: fs.readFileSync(local, "utf8") }; });'
      ].join('\n'))).then(function(r) {
        fse.removeSync(home);
        return r;
      });
    };

    it('writes a file whose content matches the hash', function(done) {
      download('ok').then(function(r) {
        expect(r.result).toBe('ok');
        expect(r.local).toBe('console.log("new");');
        done();
      }, done.fail);
    });

    it('retries a broken body, then fails without touching the local file', function(done) {
      download('broken').then(function(r) {
        expect(r.result).toBe('failed');
        expect(r.message).toContain('/www/a.js');
        expect(r.local).toBe('OLD');
        expect(r.seen.length).toBe(4);
        done();
      }, done.fail);
    });

    it('writes the file as before when the server sends no hash', function(done) {
      download('none').then(function(r) {
        expect(r.result).toBe('ok');
        expect(r.local).toBe('console.log("new");');
        done();
      }, done.fail);
    });
  });

  describe('401 that is not JSON', function() {
    it('fails the request retried after relogin instead of leaving it pending', function(done) {
      var home = makeHome();
      run(home, noSetup, function(req, body, res) {
        if (req.url.indexOf('/api/user/login') === 0) {
          res.writeHead(200, { 'Content-Type': 'application/json', 'X-Monaca-Param-Api-Token': 'T', 'X-Monaca-Param-Session': 'S=2' });
          return res.end('{"status":"ok","result":{"token":"R","clientId":"c","userId":"u","username":"u","email":"e@example.com"}}');
        }
        res.writeHead(401, { 'Content-Type': 'text/html' });
        res.end('<html><body>Unauthorized</body></html>');
      }, new Function('m', 'finish', [
        'var settle = ' + settle.toString() + ';',
        'settle(m.getRemoteProjectFilesByPath(PROJECT_ID, "/"), finish);'
      ].join('\n'))).then(function(r) {
        fse.removeSync(home);
        expect(r.result).toBe('failed');
        expect(r.message).toBe('Error in user authentication. Please login first.');
        expect(r.seen.filter(function(u) { return u.indexOf('/user/login') >= 0; }).length).toBe(1);
        done();
      }, done.fail);
    });
  });

  describe('file list without items', function() {
    it('fails download --delete and keeps the local files', function(done) {
      var home = makeHome();
      var project = makeProject(home, { 'www/js/main.js': 'main', 'www/index.html': 'index' });
      run(home, noSetup, function(req, body, res) {
        var dir = decodeURIComponent((req.url.split('/file/tree/byPath/')[1] || '').split('?')[0]);
        var items = dir === '/' ? { '/www': { type: 'dir' } } : dir === '/www' ? { '/www/js': { type: 'dir' } } : undefined;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'ok', result: items ? { items: items } : {} }));
      }, new Function('m', 'finish', [
        'var settle = ' + settle.toString() + ', dir = path.join(process.env.HOME, "project");',
        'settle(m.downloadProject(dir, { delete: true }), finish, function() {',
        '  return { main: fs.existsSync(path.join(dir, "www", "js", "main.js")), index: fs.existsSync(path.join(dir, "www", "index.html")) }; });'
      ].join('\n'))).then(function(r) {
        fse.removeSync(home);
        expect(r.result).toBe('failed');
        expect(r.message).toContain('/www/js');
        expect(r.main).toBe(true);
        expect(r.index).toBe(true);
        expect(project).toBeDefined();
        done();
      }, done.fail);
    });

    it('fails on a non-empty array, which the server never sends', function(done) {
      var home = makeHome();
      run(home, noSetup, function(req, body, res) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"status":"ok","result":{"items":[{"type":"file","hash":"12345678"}]}}');
      }, new Function('m', 'finish', [
        'm.getRemoteProjectFiles(PROJECT_ID, []).then(function(files) { finish({ result: "ok", files: files }); },',
        '  function(e) { finish({ result: "failed", message: String(e && e.message || e) }); });'
      ].join('\n'))).then(function(r) {
        fse.removeSync(home);
        expect(r.result).toBe('failed');
        done();
      }, done.fail);
    });

    it('still reads an empty directory as empty', function(done) {
      var home = makeHome();
      run(home, noSetup, function(req, body, res) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"status":"ok","result":{"items":[]}}');
      }, new Function('m', 'finish', [
        'm.getRemoteProjectFiles(PROJECT_ID, []).then(function(files) { finish({ result: "ok", files: files }); },',
        '  function(e) { finish({ result: "failed", message: String(e && e.message || e) }); });'
      ].join('\n'))).then(function(r) {
        fse.removeSync(home);
        expect(r.result).toBe('ok');
        expect(r.files).toEqual({});
        done();
      }, done.fail);
    });
  });

  describe('local file removed after listing', function() {
    it('fails the upload instead of leaving it pending', function(done) {
      var home = makeHome();
      makeProject(home, { 'www/index.html': 'index', 'www/main.js': 'main' });
      // The first lstat of index.html is the listing, the second one comes after it
      var setup = function() {
        var fs = require('fs'), lstatSync = fs.lstatSync, calls = 0;
        fs.lstatSync = function(p) {
          if (String(p).slice(-'index.html'.length) === 'index.html' && ++calls === 2) {
            var e = new Error('ENOENT: no such file or directory, lstat \'' + p + '\'');
            e.code = 'ENOENT';
            throw e;
          }
          return lstatSync.apply(this, arguments);
        };
      };
      run(home, setup, function(req, body, res) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"status":"ok","result":{"items":{}}}');
      }, new Function('m', 'finish', [
        'var settle = ' + settle.toString() + ';',
        'settle(m.uploadProject(path.join(process.env.HOME, "project"), {}), finish);'
      ].join('\n'))).then(function(r) {
        fse.removeSync(home);
        expect(r.result).toBe('failed');
        expect(r.message).toContain('ENOENT');
        expect(r.seen.filter(function(u) { return u.indexOf('/file/save/') >= 0; }).length).toBe(0);
        done();
      }, done.fail);
    });
  });

  describe('upload --delete', function() {
    var upload = function(removeStatus, remoteOnly) {
      var home = makeHome();
      makeProject(home, { 'www/index.html': 'index' });
      var respond = new Function('req', 'body', 'res', [
        'res.writeHead(req.url.indexOf("/file/remove") >= 0 ? ' + removeStatus + ' : 200, { "Content-Type": "application/json" });',
        'if (req.url.indexOf("/file/tree/byPath/") >= 0) {',
        '  var root = /\\/file\\/tree\\/byPath\\/(%2F)?(\\?|$)/.test(req.url);',
        '  var items = ' + JSON.stringify(remoteOnly === false ? {} : { '/old.js': { type: 'file', hash: '00000000' } }) + ';',
        '  return res.end(JSON.stringify({ status: "ok", result: { items: root ? items : {} } }));',
        '}',
        'res.end(\'{"status":"ok","result":{}}\');'
      ].join('\n'));
      return run(home, noSetup, respond, new Function('m', 'finish', [
        'var settle = ' + settle.toString() + ';',
        'settle(m.uploadProject(path.join(process.env.HOME, "project"), { delete: true }), finish);'
      ].join('\n'))).then(function(r) {
        fse.removeSync(home);
        return r;
      });
    };

    it('fails when the deletion fails', function(done) {
      upload(500).then(function(r) {
        expect(r.result).toBe('failed');
        expect(r.seen.filter(function(u) { return u.indexOf('/file/remove') >= 0; }).length).toBe(1);
        done();
      }, done.fail);
    });

    it('sends no deletion when nothing is to be deleted', function(done) {
      upload(500, false).then(function(r) {
        expect(r.result).toBe('ok');
        expect(r.seen.filter(function(u) { return u.indexOf('/file/remove') >= 0; }).length).toBe(0);
        done();
      }, done.fail);
    });

    it('succeeds when the deletion succeeds', function(done) {
      upload(200).then(function(r) {
        expect(r.result).toBe('ok');
        expect(r.seen.filter(function(u) { return u.indexOf('/file/remove') >= 0; }).length).toBe(1);
        done();
      }, done.fail);
    });
  });
  describe('download --delete', function() {
    it('fails when a local file could not be deleted', function(done) {
      if (process.platform === 'win32' || (process.getuid && process.getuid() === 0)) {
        return pending('needs a directory that this user cannot change');
      }
      var home = makeHome();
      var project = makeProject(home, { 'www/index.html': 'index', 'www/locked/old.js': 'old' });
      var tree = {
        '/': { '/www': { type: 'dir' }, '/config.xml': { type: 'file' }, '/package.json': { type: 'file' }, '/.monaca': { type: 'dir' }, '/.monacaignore': { type: 'file' } },
        '/www': { '/www/index.html': { type: 'file' }, '/www/locked': { type: 'dir' } },
        '/.monaca': { '/.monaca/local_properties.json': { type: 'file' }, '/.monaca/project_info.json': { type: 'file' } }
      };
      // Same hashes as the local files, so that only the deletion of /www/locked/old.js is left to do
      Object.keys(tree).forEach(function(dir) {
        Object.keys(tree[dir]).forEach(function(p) {
          if (tree[dir][p].type === 'file') {
            tree[dir][p].hash = require(path.join(SRC, '..', 'node_modules', 'buffer-crc32'))(fs.readFileSync(path.join(project, p))).toString('hex');
          }
        });
      });
      fs.chmodSync(path.join(project, 'www', 'locked'), 365); // 0555
      var respond = new Function('req', 'body', 'res', [
        'var tree = ' + JSON.stringify(tree) + ';',
        'var dir = decodeURIComponent((req.url.split("/file/tree/byPath/")[1] || "").split("?")[0]).replace(/\\/$/, "") || "/";',
        'res.writeHead(200, { "Content-Type": "application/json" });',
        'res.end(JSON.stringify({ status: "ok", result: { items: tree[dir] || {} } }));'
      ].join('\n'));
      run(home, noSetup, respond, new Function('m', 'finish', [
        'var settle = ' + settle.toString() + ', dir = path.join(process.env.HOME, "project");',
        'settle(m.downloadProject(dir, { delete: true }), finish, function() {',
        '  return { old: fs.existsSync(path.join(dir, "www", "locked", "old.js")) }; });'
      ].join('\n'))).then(function(r) {
        fs.chmodSync(path.join(project, 'www', 'locked'), 493); // 0755
        fse.removeSync(home);
        expect(r.result).toBe('failed');
        expect(r.message).toContain('EACCES');
        expect(r.old).toBe(true);
        done();
      }, done.fail);
    });
  });
})();
