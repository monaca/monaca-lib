(function() {
  'use strict';

  // Runs offline: unlike localkit.spec.js it does not log in to Monaca.
  var path = require('path'),
    fs = require('fs'),
    os = require('os'),
    fse = require('fs-extra');

  var Localkit = require(path.join(__dirname, '..', 'src', 'localkit')),
    Monaca = require(path.join(__dirname, '..', 'src', 'monaca')),
    Api = require(path.join(__dirname, '..', 'src', 'localkit', 'api')),
    ProjectEvents = require(path.join(__dirname, '..', 'src', 'localkit', 'projectEvents')),
    rc4 = require(path.join(__dirname, '..', 'src', 'localkit', 'rc4'));

  var credentialFor = function(pairingKey) {
    return rc4.encrypt(String(pairingKey), Buffer.from(String(pairingKey), 'utf8'));
  };

  var requestWith = function(clientIdHash, credential) {
    return {
      headers: {
        'x-monaca-client-id-hash': clientIdHash,
        'x-monaca-client-credential': credential
      }
    };
  };

  describe('Localkit pairing check', function() {
    var api;

    beforeEach(function() {
      api = new Api({ monaca: {}, pairingKeys: { pairedClient: 'abcdef0123456789' } });
    });

    it('accepts a paired client with the right credential', function() {
      expect(api.validatePairing(requestWith('pairedClient', credentialFor('abcdef0123456789')))).toBe(true);
    });

    it('rejects a paired client with a wrong credential', function() {
      expect(api.validatePairing(requestWith('pairedClient', credentialFor('wrong')))).toBe(false);
    });

    ['constructor', 'toString', 'valueOf', 'hasOwnProperty', '__proto__'].forEach(function(name) {
      it('does not treat inherited "' + name + '" as a pairing key', function() {
        expect(api.getPairingKey(requestWith(name))).toBeUndefined();
        expect(api.validatePairing(requestWith(name, credentialFor(Object.prototype[name])))).toBe(false);
      });
    });

    it('rejects a request without a client id', function() {
      expect(api.getPairingKey({ headers: {} })).toBeUndefined();
    });
  });

  describe('Localkit#readProjectFile()', function() {
    var root, projectPath, localkit;

    beforeAll(function() {
      root = fs.mkdtempSync(path.join(os.tmpdir(), 'localkit-security-'));
      projectPath = path.join(root, 'app');

      var files = {
        'app/www/index.html': 'index',
        'app/www/.hidden': 'hidden',
        'app/config.xml': 'config',
        'app/.env': 'API_TOKEN=secret',
        'app/.git/config': 'remote',
        'app/.monacaignore': 'node_modules\n',
        'app/www/node_modules/lib.js': 'ignored',
        'app/www/assets/real.js': 'real',
        'app-backup/secret.txt': 'sibling',
        'outside/secret.txt': 'outside'
      };

      Object.keys(files).forEach(function(name) {
        var file = path.join(root, name);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, files[name]);
      });

      var links = {
        'app/www/link-outside.txt': '../../outside/secret.txt',
        'app/www/link-env.txt': '../.env',
        'app/www/linkdir': '../../outside',
        'app/www/link-inside.js': 'assets/real.js'
      };

      Object.keys(links).forEach(function(name) {
        fs.symlinkSync(links[name], path.join(root, name));
      });

      localkit = Object.create(Localkit.prototype);
      localkit.monaca = new Monaca({ clientType: 'cli' });
      localkit.projects = {
        hasOwnProperty: function(id) { return id === 'app'; },
        getProjectById: function() { return { path: projectPath }; }
      };
    });

    afterAll(function() {
      fse.removeSync(root);
    });

    ['www/index.html', '/www/index.html', 'config.xml', 'www/link-inside.js'].forEach(function(filePath) {
      it('reads ' + filePath, function(done) {
        localkit.readProjectFile('app', filePath).then(
          function(buf) {
            expect(buf.length).toBeGreaterThan(0);
            done();
          },
          function(error) { done.fail(String(error)); }
        );
      });
    });

    describe('live reload', function() {
      var sendFileSave = function(relativePath) {
        var sent = [],
          events = Object.create(ProjectEvents.prototype);

        events.localkit = localkit;
        events.sendMessage = function(message) { sent.push(message); };

        return events.sendFileEvent('app', 'update', path.join(projectPath, relativePath)).then(
          function() { return sent; }
        );
      };

      it('sends a served file', function(done) {
        sendFileSave('www/index.html').then(function(sent) {
          expect(sent.length).toBe(1);
          expect(sent[0].path).toBe('/www/index.html');
          done();
        }, done.fail);
      });

      ['www/node_modules/lib.js', 'www/link-outside.txt', 'www/link-env.txt'].forEach(function(filePath) {
        it('does not send "' + filePath + '"', function(done) {
          sendFileSave(filePath).then(function(sent) {
            expect(sent.length).toBe(0);
            done();
          }, done.fail);
        });
      });
    });

    ['.env', '.git/config', 'www/.hidden', '../app-backup/secret.txt', '../../../../etc/hosts', '',
      'www/link-outside.txt', 'www/link-env.txt', 'www/linkdir/secret.txt', 'www/node_modules/lib.js', 'www', 'www/missing.js'].forEach(function(filePath) {
      it('refuses "' + filePath + '"', function(done) {
        localkit.readProjectFile('app', filePath).then(
          function() { done.fail('should not be readable'); },
          function() { done(); }
        );
      });
    });
  });
})();
