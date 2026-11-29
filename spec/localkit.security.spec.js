(function() {
  'use strict';

  // Runs offline: unlike localkit.spec.js it does not log in to Monaca.
  var path = require('path'),
    fs = require('fs'),
    os = require('os');

  var Localkit = require(path.join(__dirname, '..', 'src', 'localkit')),
    Api = require(path.join(__dirname, '..', 'src', 'localkit', 'api')),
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
        'app-backup/secret.txt': 'sibling'
      };

      Object.keys(files).forEach(function(name) {
        var file = path.join(root, name);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, files[name]);
      });

      localkit = Object.create(Localkit.prototype);
      localkit.projects = {
        hasOwnProperty: function(id) { return id === 'app'; },
        getProjectById: function() { return { path: projectPath }; }
      };
    });

    afterAll(function() {
      fs.rmSync(root, { recursive: true, force: true });
    });

    ['www/index.html', '/www/index.html', 'config.xml'].forEach(function(filePath) {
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

    ['.env', '.git/config', 'www/.hidden', '../app-backup/secret.txt', '../../../../etc/hosts', ''].forEach(function(filePath) {
      it('refuses "' + filePath + '"', function(done) {
        localkit.readProjectFile('app', filePath).then(
          function() { done.fail('should not be readable'); },
          function() { done(); }
        );
      });
    });
  });
})();
