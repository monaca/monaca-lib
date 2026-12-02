(function() {
  'use strict';

  // Runs offline. Each change must keep the results of the code it replaced.
  var path = require('path'),
    fs = require('fs'),
    os = require('os'),
    fse = require('fs-extra'),
    glob = require('glob');

  var SRC = path.join(__dirname, '..', 'src');
  var utils = require(path.join(SRC, 'utils'));

  describe('utils.listProjectEntries()', function() {
    var root;

    beforeAll(function() {
      root = fs.mkdtempSync(path.join(os.tmpdir(), 'monaca-listing-'));
      [
        'www/index.html', 'www/keep/k.js', 'www/keep/!bang.js', 'www/.DS_Store', 'www/x.swp',
        'www/node_modules/x/y.js', 'node_modules/pkg/i.js', 'node_modules/pkg/deep/d.js',
        'typings/a/t.d.ts', '.monaca/project_info.json', '.monaca/other.json', 'platforms/ios/p',
        'res/.hidden/h', 'res/icon.png', '.DS_Store', 'outside/o.txt', 'outside/inner/i.txt'
      ].forEach(function(name) {
        fse.outputFileSync(path.join(root, 'app', name), name);
      });
      fs.symlinkSync('../node_modules', path.join(root, 'app', 'www', 'nm-link'));
      fs.symlinkSync('../../www', path.join(root, 'app', 'www', 'keep', 'up'));
      fs.symlinkSync('../outside', path.join(root, 'app', 'linked'));
      fs.symlinkSync('nowhere', path.join(root, 'app', 'broken'));
    });

    afterAll(function() {
      fse.removeSync(root);
    });

    var defaultIgnore = ['/.monaca/*', '!/.monaca/project_info.json', '/platforms', '.DS_Store', '*.swp',
      '.vscode/', 'typings/', 'node_modules', '.git'];

    [
      defaultIgnore,
      defaultIgnore.concat(['!www/node_modules/x/y.js', 'res/.hidden/']),
      [],
      ['*'],
      ['www/', '!www/index.html'],
      ['/www/*', '!/www/keep'],
      ['**/*.js'],
      ['keep'],
      ['.*'],
      ['linked']
    ].forEach(function(ignoreList) {
      it('matches glob and the ignore filter for ' + JSON.stringify(ignoreList), function() {
        var dir = path.join(root, 'app');
        var expected = utils.filter(glob.sync('**/*', { cwd: dir, dot: true }), ignoreList);
        expect(utils.listProjectEntries(dir, ignoreList)).toEqual(expected);
      });
    });

    it('sorts like glob when names differ in case and symbols', function() {
      var dir = path.join(root, 'sort-app');
      ['B.js', 'a.js', '_x.js', 'Z', 'é.js', '10.js', '9.js', 'www/Beta.js', 'www/alpha.js'].forEach(function(name) {
        fse.outputFileSync(path.join(dir, name), name);
      });
      var expected = utils.filter(glob.sync('**/*', { cwd: dir, dot: true }), []);
      var listed = utils.listProjectEntries(dir, []);
      expect(listed).toEqual(expected);
      // readdir order is not the same as localeCompare for these names
      expect(listed.slice().sort()).not.toEqual(listed);
    });

    ['ENOENT', 'ENOTDIR', 'ENOTSUP', 'ELOOP', 'ENAMETOOLONG', 'UNKNOWN'].forEach(function(code) {
      it('lists the rest of the tree when a directory read fails with ' + code + ', as glob did', function() {
        var dir = path.join(root, 'gone-' + code);
        fse.outputFileSync(path.join(dir, 'www', 'gone', 'x.js'), 'x');
        fse.outputFileSync(path.join(dir, 'www', 'kept.js'), 'k');
        var readdirSync = fse.readdirSync;
        fse.readdirSync = function(target) {
          if (target === path.join(dir, 'www', 'gone')) {
            var error = new Error(code); error.code = code; throw error;
          }
          return readdirSync.apply(fse, arguments);
        };
        try {
          expect(utils.listProjectEntries(dir, [])).toEqual(['www', 'www/gone', 'www/kept.js']);
        } finally {
          fse.readdirSync = readdirSync;
        }
      });
    });

    it('is what Monaca#getLocalProjectFiles returns', function(done) {
      var Monaca = require(path.join(SRC, 'monaca'));
      var monaca = Object.create(Monaca.prototype);
      monaca._filterMonacaIgnore = function() { return defaultIgnore; };
      var dir = path.join(root, 'app');
      monaca.getLocalProjectFiles(dir).then(function(files) {
        var expected = utils.filter(glob.sync('**/*', { cwd: dir, dot: true }), defaultIgnore).map(function(e) { return '/' + e; });
        expect(Object.keys(files)).toEqual(expected);
        expect(files['/www/index.html'].type).toBe('file');
        expect(files['/www'].type).toBe('dir');
        done();
      }, done.fail);
    });

    it('does not read ignored directories', function() {
      // utils.js reads through fs-extra, which keeps its own reference to readdirSync
      var readdirSync = fse.readdirSync, read = [];
      fse.readdirSync = function(dir) {
        read.push(dir);
        return readdirSync.apply(fse, arguments);
      };
      try {
        utils.listProjectEntries(path.join(root, 'app'), defaultIgnore);
      } finally {
        fse.readdirSync = readdirSync;
      }
      expect(read).toContain(path.join(root, 'app', 'www'));
      expect(read.filter(function(dir) { return /node_modules/.test(dir); })).toEqual([]);
    });

    it('skips, as glob did, directories inside a directory without the execute bit', function() {
      if (process.platform === 'win32' || (process.getuid && process.getuid() === 0)) {
        return;
      }
      var dir = path.join(root, 'noexec-app');
      fse.outputFileSync(path.join(dir, 'ab', 'subdir', 'x.js'), 'x');
      fs.symlinkSync('subdir', path.join(dir, 'ab', 'link'));
      fs.chmodSync(path.join(dir, 'ab'), 0o644);
      try {
        var expected = utils.filter(glob.sync('**/*', { cwd: dir, dot: true }), []);
        expect(utils.listProjectEntries(dir, [])).toEqual(expected);
        expect(expected).toEqual(['ab', 'ab/link', 'ab/subdir']);
      } finally {
        fs.chmodSync(path.join(dir, 'ab'), 0o755);
      }
    });

    it('fails on an unreadable directory, as glob did, unless it is ignored', function() {
      if (process.platform === 'win32' || (process.getuid && process.getuid() === 0)) {
        return;
      }
      var dir = path.join(root, 'locked-app');
      fse.outputFileSync(path.join(dir, 'www', 'locked', 'secret.js'), 's');
      fse.outputFileSync(path.join(dir, 'node_modules', 'locked', 'x.js'), 'x');
      fs.chmodSync(path.join(dir, 'www', 'locked'), 0o000);
      fs.chmodSync(path.join(dir, 'node_modules', 'locked'), 0o000);
      try {
        expect(function() { utils.listProjectEntries(dir, ['node_modules']); }).toThrowError(/EACCES/);
        expect(function() { glob.sync('**/*', { cwd: dir, dot: true }); }).toThrowError(/EACCES/);
        expect(utils.listProjectEntries(dir, ['node_modules', 'www/locked/'])).toEqual(['www', 'www/locked']);
      } finally {
        fs.chmodSync(path.join(dir, 'www', 'locked'), 0o755);
        fs.chmodSync(path.join(dir, 'node_modules', 'locked'), 0o755);
      }
    });
  });

  describe('Monaca#getRemoteProjectFiles()', function() {
    var Monaca = require(path.join(SRC, 'monaca'));
    var tree = {
      '/': { '/www': { type: 'dir' }, '/config.xml': { type: 'file' }, '/node_modules': { type: 'dir' }, '/res': { type: 'dir' } },
      '/www': { '/www/a': { type: 'dir' }, '/www/b': { type: 'dir' }, '/www/index.html': { type: 'file' } },
      '/res': { '/res/c': { type: 'dir' }, '/res/d': { type: 'dir' }, '/res/e': { type: 'dir' } },
      '/www/a': { '/www/a/1.js': { type: 'file' } },
      '/www/b': {},
      '/res/c': { '/res/c/x': { type: 'dir' } },
      '/res/d': { '/res/d/y.png': { type: 'file' } },
      '/res/e': {},
      '/res/c/x': { '/res/c/x/z': { type: 'file' } },
      '/node_modules': { '/node_modules/should-not-be-read': { type: 'file' } }
    };

    var stub = function(monaca, log) {
      var active = 0;
      monaca.getRemoteProjectFilesByPath = function(projectId, dir) {
        active++;
        log.maxActive = Math.max(log.maxActive || 0, active);
        log.read.push(dir);
        return new Promise(function(resolve) {
          // Later directories answer first, to show that the order still follows the queue
          setTimeout(function() {
            active--;
            resolve(JSON.parse(JSON.stringify(tree[dir] || {})));
          }, 20 - Math.min(19, log.read.length));
        });
      };
    };

    // Same walk as before the change: one directory at a time, breadth first
    var sequential = function(ignoreList) {
      var list = {}, queue = ['/'];
      var next = function() {
        if (!queue.length) {
          return Promise.resolve(list);
        }
        var files = utils.filterIgnoreFiles(JSON.parse(JSON.stringify(tree[queue.shift()] || {})), ignoreList, true);
        Object.keys(files).forEach(function(key) {
          list[key] = files[key];
          if (files[key].type === 'dir') {
            queue.push(key);
          }
        });
        return next();
      };
      return next();
    };

    it('returns the same entries in the same order, reading a few directories at a time', function(done) {
      var monaca = Object.create(Monaca.prototype), log = { read: [] };
      monaca.clientType = 'cli';
      stub(monaca, log);
      Promise.all([monaca.getRemoteProjectFiles('p', ['node_modules']), sequential(['node_modules'])]).then(function(results) {
        expect(JSON.stringify(Object.entries(results[0]))).toBe(JSON.stringify(Object.entries(results[1])));
        expect(log.read).not.toContain('/node_modules');
        expect(log.maxActive).toBe(4);
        done();
      }, done.fail);
    });

    it('applies anchored ignore patterns the same way as before', function(done) {
      var monaca = Object.create(Monaca.prototype), log = { read: [] };
      monaca.clientType = 'cli';
      stub(monaca, log);
      Promise.all([monaca.getRemoteProjectFiles('p', ['/res', 'node_modules']), sequential(['/res', 'node_modules'])]).then(function(results) {
        expect(JSON.stringify(Object.entries(results[0]))).toBe(JSON.stringify(Object.entries(results[1])));
        expect(Object.keys(results[0])).not.toContain('/res');
        done();
      }, done.fail);
    });

    it('reports the first failure in queue order when several directories fail together', function(done) {
      var monaca = Object.create(Monaca.prototype);
      monaca.clientType = 'cli';
      monaca.getRemoteProjectFilesByPath = function(projectId, dir) {
        if (dir === '/www') {
          return new Promise(function(resolve, reject) { setTimeout(function() { reject({ code: 404, message: 'Not found' }); }, 40); });
        }
        if (dir === '/res') {
          return Promise.reject({ code: 500 });
        }
        return Promise.resolve(JSON.parse(JSON.stringify(tree[dir] || {})));
      };
      monaca.getRemoteProjectFiles('p', ['node_modules']).then(function() { done.fail('resolved'); }, function(error) {
        expect(error.code).toBe(404);
        done();
      });
    });

    it('rejects, rather than throws, when reading a directory throws', function(done) {
      var monaca = Object.create(Monaca.prototype);
      monaca.clientType = 'cli';
      monaca.getRemoteProjectFilesByPath = function() { throw new Error('sync'); };
      var result;
      expect(function() { result = monaca.getRemoteProjectFiles('p', []); }).not.toThrow();
      result.then(function() { done.fail('resolved'); }, function(error) {
        expect(error.message).toBe('sync');
        done();
      });
    });

    it('rejects when a directory cannot be read', function(done) {
      var monaca = Object.create(Monaca.prototype);
      monaca.clientType = 'cli';
      monaca.getRemoteProjectFilesByPath = function(projectId, dir) {
        return dir === '/res' ? Promise.reject({ code: 500 }) : Promise.resolve(JSON.parse(JSON.stringify(tree[dir] || {})));
      };
      monaca.getRemoteProjectFiles('p', ['node_modules']).then(function() { done.fail('resolved'); }, function(error) {
        expect(error.code).toBe(500);
        done();
      });
    });
  });

  describe('FileWatcher', function() {
    var FileWatcher = require(path.join(SRC, 'localkit', 'fileWatcher'));
    var root, www, watcher, events;
    var wait = function(ms) { return new Promise(function(resolve) { setTimeout(resolve, ms); }); };
    var rel = function(list) { return list.map(function(e) { return e[0] + ' ' + path.relative(www, e[1]).split(path.sep).join('/'); }); };

    var start = function() {
      watcher = new FileWatcher();
      events = [];
      watcher.onchange(function(type, file) { events.push([type, file]); });
      watcher.run(www);
      return wait(800);
    };

    beforeEach(function() {
      root = fs.mkdtempSync(path.join(os.tmpdir(), 'monaca-watch-'));
      www = path.join(root, 'www');
      fse.outputFileSync(path.join(www, 'a.js'), '1');
      fse.outputFileSync(path.join(www, 'del.js'), 'x');
      fse.outputFileSync(path.join(www, 'old', 'o.js'), 'o');
    });

    afterEach(function() {
      if (watcher) {
        watcher.stop();
      }
      fse.removeSync(root);
    });

    var scenario = function(done) {
      var step = function(fn) { fn(); return wait(watcher.mode === 'polling' ? 1500 : 600); };
      start()
        .then(function() { return step(function() { fs.writeFileSync(path.join(www, 'a.js'), '2'); }); })
        .then(function() { return step(function() { fs.writeFileSync(path.join(www, 'b.js'), 'b'); }); })
        .then(function() { return step(function() { fs.unlinkSync(path.join(www, 'del.js')); }); })
        .then(function() { return step(function() { fse.outputFileSync(path.join(www, '.git', 'x'), 'x'); fs.writeFileSync(path.join(www, '.hidden'), 'h'); }); })
        .then(function() { return step(function() { for (var i = 0; i < 5; i++) { fs.writeFileSync(path.join(www, 'a.js'), 'v' + i); } }); })
        .then(function() { watcher.stop(); fs.writeFileSync(path.join(www, 'after-stop.js'), 'z'); return wait(800); })
        .then(function() {
          var list = rel(events);
          expect(list.filter(function(e) { return e === 'update a.js'; }).length).toBe(2);
          expect(list).toContain('create b.js');
          expect(list).toContain('delete del.js');
          expect(list.some(function(e) { return /\.git|\.hidden/.test(e); })).toBe(false);
          expect(list).not.toContain('create after-stop.js');
          expect(list.some(function(e) { return /old\/o\.js/.test(e) && e.indexOf('update') === 0; })).toBe(false);
          expect(watcher.isRunning()).toBe(false);
          done();
        }, done.fail);
    };

    it('reports create, update and delete, and ignores dotfiles', function(done) {
      scenario(done);
    }, 20000);

    it('reports a change to the target of an alias under the alias as well', function(done) {
      if (process.platform === 'win32') {
        return done();
      }
      fse.outputFileSync(path.join(www, 'assets', 'real.js'), 'r');
      fs.symlinkSync('assets/real.js', path.join(www, 'link.js'));
      start().then(function() {
        fs.writeFileSync(path.join(www, 'assets', 'real.js'), 'changed');
        return wait(watcher.mode === 'polling' ? 1500 : 600);
      }).then(function() {
        var list = rel(events);
        expect(list).toContain('update assets/real.js');
        expect(list).toContain('update link.js');
        done();
      }, done.fail);
    }, 20000);

    it('reports the files of a directory moved out of the watched tree', function(done) {
      start().then(function() {
        fs.renameSync(path.join(www, 'old'), path.join(root, 'old-out'));
        return wait(watcher.mode === 'polling' ? 1500 : 600);
      }).then(function() {
        var list = rel(events);
        expect(list).toContain('delete old');
        expect(list).toContain('delete old/o.js');
        done();
      }, done.fail);
    }, 20000);

    it('reports the files of a removed watched directory even without an event for it', function(done) {
      var fsWatch = fs.watch, EventEmitter = require('events').EventEmitter;
      fs.watch = function() { var emitter = new EventEmitter(); emitter.close = function() {}; return emitter; };
      var started = start();
      fs.watch = fsWatch;
      started.then(function() {
        expect(watcher.mode).toBe('native');
        fse.removeSync(www);
        return wait(1500);
      }).then(function() {
        expect(rel(events).sort()).toEqual(['delete ', 'delete a.js', 'delete del.js', 'delete old', 'delete old/o.js']);
        done();
      }, done.fail);
    }, 20000);

    it('reports every file as deleted when the watched directory itself is removed', function(done) {
      start().then(function() {
        fse.removeSync(www);
        // Without an event for the removal, the watcher notices it within a second
        return wait(2000);
      }).then(function() {
        var list = rel(events);
        ['delete ', 'delete a.js', 'delete del.js', 'delete old/o.js'].forEach(function(e) {
          expect(list).toContain(e);
        });
        done();
      }, done.fail);
    }, 20000);

    it('switches to polling when the native watcher fails after starting', function(done) {
      start().then(function() {
        if (watcher.mode !== 'native') {
          return done();
        }
        watcher._watcher.emit('error', Object.assign(new Error('too many open files'), { code: 'EMFILE' }));
        expect(watcher.mode).toBe('polling');
        expect(watcher.isRunning()).toBe(true);
        return wait(800).then(function() {
          fs.writeFileSync(path.join(www, 'b.js'), 'b');
          return wait(1500);
        }).then(function() {
          expect(rel(events)).toContain('create b.js');
          done();
        });
      }).catch(done.fail);
    }, 20000);

    it('reports the files as deleted and stops when the watcher fails because the directory is gone', function(done) {
      start().then(function() {
        if (watcher.mode !== 'native') {
          return done();
        }
        var native = watcher._watcher;
        fse.removeSync(www);
        native.emit('error', Object.assign(new Error('gone'), { code: 'EPERM' }));
        expect(watcher.isRunning()).toBe(false);
        expect(rel(events).sort()).toEqual(['delete ', 'delete a.js', 'delete del.js', 'delete old', 'delete old/o.js']);
        done();
      }).catch(done.fail);
    });

    it('compares the whole tree when an event has no file name', function(done) {
      var fsWatch = fs.watch, listener = null, EventEmitter = require('events').EventEmitter;
      fs.watch = function(dir, options, cb) {
        listener = cb;
        var emitter = new EventEmitter();
        emitter.close = function() {};
        return emitter;
      };
      var started = start();
      fs.watch = fsWatch;
      started.then(function() {
        expect(watcher.mode).toBe('native');
        fs.writeFileSync(path.join(www, 'b.js'), 'b');
        fs.unlinkSync(path.join(www, 'del.js'));
        fs.writeFileSync(path.join(www, 'a.js'), 'changed-size');
        listener('rename', null);
        return wait(400);
      }).then(function() {
        var list = rel(events);
        expect(list).toContain('create b.js');
        expect(list).toContain('delete del.js');
        expect(list).toContain('update a.js');
        done();
      }, done.fail);
    });

    describe('with events delivered by the test', function() {
      var send, fsWatch;

      var startStub = function() {
        fsWatch = fs.watch;
        var EventEmitter = require('events').EventEmitter;
        fs.watch = function(dir, options, cb) {
          send = function(type, name) { cb(type, name); };
          var emitter = new EventEmitter();
          emitter.close = function() {};
          return emitter;
        };
        watcher = new FileWatcher();
        events = [];
        watcher.onchange(function(type, file) { events.push([type, file]); });
        watcher.run(www);
        fs.watch = fsWatch;
        expect(watcher.mode).toBe('native');
      };
      var settle = function() { return wait(250); };

      it('reports a burst of events for one file once', function(done) {
        startStub();
        fs.writeFileSync(path.join(www, 'a.js'), 'changed');
        for (var i = 0; i < 5; i++) { send('change', 'a.js'); }
        settle().then(function() {
          expect(rel(events)).toEqual(['update a.js']);
          done();
        }, done.fail);
      });

      it('reports a new file as created, then as updated', function(done) {
        startStub();
        fs.writeFileSync(path.join(www, 'b.js'), 'b');
        send('rename', 'b.js');
        settle().then(function() {
          fs.writeFileSync(path.join(www, 'b.js'), 'bb');
          send('change', 'b.js');
          return settle();
        }).then(function() {
          expect(rel(events)).toEqual(['create b.js', 'update b.js']);
          done();
        }, done.fail);
      });

      it('reports a file deleted and created again as delete, then create', function(done) {
        startStub();
        fs.unlinkSync(path.join(www, 'a.js'));
        send('rename', 'a.js');
        settle().then(function() {
          fs.writeFileSync(path.join(www, 'a.js'), 'again');
          send('rename', 'a.js');
          return settle();
        }).then(function() {
          expect(rel(events)).toEqual(['delete a.js', 'create a.js']);
          done();
        }, done.fail);
      });

      it('does not report an update again for an event that changes nothing', function(done) {
        startStub();
        fs.writeFileSync(path.join(www, 'a.js'), 'changed');
        send('change', 'a.js');
        settle().then(function() {
          send('change', 'a.js');
          return settle();
        }).then(function() {
          expect(rel(events)).toEqual(['update a.js']);
          done();
        }, done.fail);
      });

      it('reports a change to a file that was in a subdirectory at start as an update', function(done) {
        startStub();
        fs.writeFileSync(path.join(www, 'old', 'o.js'), 'changed');
        send('change', path.join('old', 'o.js'));
        settle().then(function() {
          expect(rel(events)).toEqual(['update old/o.js']);
          done();
        }, done.fail);
      });

      it('compares the whole tree exactly once per unnamed burst', function(done) {
        startStub();
        fs.writeFileSync(path.join(www, 'b.js'), 'b');
        fs.unlinkSync(path.join(www, 'del.js'));
        fs.writeFileSync(path.join(www, 'a.js'), 'changed-size');
        send('rename', null);
        send('rename', null);
        settle().then(function() {
          expect(rel(events).sort()).toEqual(['create b.js', 'delete del.js', 'update a.js']);
          send('rename', null);
          return settle();
        }).then(function() {
          expect(events.length).toBe(3);
          done();
        }, done.fail);
      });

      it('reports each file once when the watched directory is removed', function(done) {
        startStub();
        fse.removeSync(www);
        send('rename', 'www');
        send('rename', 'www');
        settle().then(function() {
          return wait(150).then(function() { send('rename', 'www'); return settle(); });
        }).then(function() {
          expect(rel(events).sort()).toEqual(['delete ', 'delete a.js', 'delete del.js', 'delete old', 'delete old/o.js']);
          done();
        }, done.fail);
      });

      it('reports a change under a directory alias', function(done) {
        if (process.platform === 'win32') {
          return done();
        }
        fse.outputFileSync(path.join(www, 'assets', 'real.js'), 'r');
        fs.symlinkSync('assets', path.join(www, 'linkdir'));
        startStub();
        fs.writeFileSync(path.join(www, 'assets', 'real.js'), 'changed');
        send('change', path.join('assets', 'real.js'));
        settle().then(function() {
          // Files under a directory alias are not scanned at start, so the first change is a create.
          // The debugger handles create and update the same way.
          expect(rel(events).sort()).toEqual(['create linkdir/real.js', 'update assets/real.js']);
          done();
        }, done.fail);
      });

      it('forgets the files of a directory moved out', function(done) {
        startStub();
        fs.renameSync(path.join(www, 'old'), path.join(root, 'old-out'));
        send('rename', 'old');
        settle().then(function() {
          fs.renameSync(path.join(root, 'old-out'), path.join(www, 'old'));
          send('rename', 'old');
          return settle();
        }).then(function() {
          fs.writeFileSync(path.join(www, 'old', 'o.js'), 'changed');
          send('change', path.join('old', 'o.js'));
          return settle();
        }).then(function() {
          expect(rel(events)).toEqual(['delete old', 'delete old/o.js', 'create old', 'create old/o.js']);
          done();
        }, done.fail);
      });

      it('closes the native watcher when it falls back to polling', function(done) {
        startStub();
        var native = watcher._watcher;
        var closed = false;
        native.close = function() { closed = true; };
        native.emit('error', Object.assign(new Error('too many open files'), { code: 'EMFILE' }));
        expect(closed).toBe(true);
        expect(watcher.mode).toBe('polling');
        // The polling module (watch) throws if its first directory walk ends after the tree is removed
        wait(800).then(done);
      });
    });

    it('stops polling when stopped', function(done) {
      var fsWatch = fs.watch;
      fs.watch = function() { var e = new TypeError('unavailable'); e.code = 'ERR_FEATURE_UNAVAILABLE_ON_PLATFORM'; throw e; };
      var started = start();
      fs.watch = fsWatch;
      started.then(function() {
        expect(watcher.mode).toBe('polling');
        watcher.stop();
        fs.writeFileSync(path.join(www, 'after-stop.js'), 'z');
        return wait(1500);
      }).then(function() {
        expect(events).toEqual([]);
        done();
      }, done.fail);
    }, 20000);

    it('falls back to polling when recursive fs.watch is unavailable', function(done) {
      var fsWatch = fs.watch;
      fs.watch = function() {
        var error = new TypeError('The feature watch recursively is unavailable on the current platform');
        error.code = 'ERR_FEATURE_UNAVAILABLE_ON_PLATFORM';
        throw error;
      };
      var started = start();
      fs.watch = fsWatch;
      started.then(function() {
        expect(watcher.mode).toBe('polling');
        fs.writeFileSync(path.join(www, 'b.js'), 'b');
        return wait(1500);
      }).then(function() {
        expect(rel(events)).toContain('create b.js');
        done();
      }, done.fail);
    }, 20000);
  });
})();
