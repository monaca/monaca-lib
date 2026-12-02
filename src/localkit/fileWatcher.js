(function() {
  'use strict';

  var watch = require('watch'),
    fs = require('fs'),
    path = require('path');

  // Events for one path within this window are reported once (an editor save can fire several).
  var SETTLE_MS = 100;

  var isDotPath = function(relativePath) {
    return relativePath.split(/[\\/]/).some(function(segment) {
      return segment.charAt(0) === '.';
    });
  };

  // Follows symlinks like the polling watcher did (fs.watchFile stats the target), so that editing the
  // target of an alias inside the project changes the alias as well.
  var signature = function(fullPath) {
    var stats;
    try {
      stats = fs.statSync(fullPath);
    } catch (e) {
      try {
        stats = fs.lstatSync(fullPath);
      } catch (e2) {
        return null;
      }
    }
    return stats.isDirectory() ? 'dir' : stats.mtimeMs + ':' + stats.size;
  };

  var FileWatcher = function() {
    this.callbacks = [];
    this._isRunning = false;
  };

  FileWatcher.prototype.run = function(filePath) {

    this.stop();

    this.filePath = filePath;

    if (!fs.existsSync(filePath)) {
      throw new Error(filePath + ' does not exist.');
    }

    if (!this._runNative(filePath)) {
      this._runPolling(filePath);
    }

    this._isRunning = true;
  };

  /**
   * Watches with fs.watch, which uses the OS file events instead of polling every file every 500 ms.
   * Returns false when recursive watching is not available (Linux before Node 20), and the caller falls
   * back to polling.
   */
  FileWatcher.prototype._runNative = function(filePath) {
    var watcher;
    try {
      watcher = fs.watch(filePath, { recursive: true }, function(eventType, filename) {
        if (filename) {
          this._schedule(path.join(filePath, filename.toString()));
        } else {
          // Some platforms omit the name. Compare the whole tree instead.
          this._scheduleRescan();
        }
      }.bind(this));
    } catch (e) {
      return false;
    }

    // fs.watch can fail after it started (e.g. EMFILE). Keep watching by polling, or stop if the
    // directory itself is gone, so that isRunning() stays true only while changes are delivered.
    watcher.on('error', function() {
      if (this._watcher !== watcher) {
        return;
      }
      var exists = fs.existsSync(filePath);
      // Windows with Node 18 and 20 reports the removal of the watched directory as an error
      if (!exists) {
        this._reportRootRemoved();
      }
      this._closeNative();
      if (exists) {
        this._runPolling(filePath);
      } else {
        this.filePath = null;
        this._isRunning = false;
      }
    }.bind(this));

    this._watcher = watcher;
    this._timers = {};
    this._known = this._scan(filePath);
    // Some platforms send no event when the watched directory itself is removed (Windows with Node 18
    // and 20). Check it here so that its files are reported as deleted, as the polling watcher did.
    this._rootTimer = setInterval(function() {
      if (this._watcher && !fs.existsSync(filePath)) {
        this._reportRootRemoved();
      }
    }.bind(this), 1000);
    if (this._rootTimer.unref) {
      this._rootTimer.unref();
    }
    this.mode = 'native';
    return true;
  };

  // The polling watcher reported the watched directory itself as deleted too
  FileWatcher.prototype._reportRootRemoved = function() {
    if (this._rootRemoved) {
      return;
    }
    this._rootRemoved = true;
    Array.from(this._known.keys()).sort().forEach(function(p) {
      this.doCallbacks('delete', p);
    }, this);
    this._known.clear();
    this.doCallbacks('delete', this.filePath);
  };

  FileWatcher.prototype._runPolling = function(filePath) {
    watch.watchTree(filePath, { ignoreDotFiles: true, ignoreUnreadableDir: true, interval: 500 }, function(f, curr, prev) {
      var changeType;

      if (typeof f === 'object' && prev === null && curr === null) {
        return; // Do nothing.
      } else if (prev === null) {
        changeType = 'create';
      } else if (curr.nlink === 0) {
        changeType = 'delete';
      } else {
        changeType = 'update';
      }

      this.doCallbacks(changeType,f);
    }.bind(this));

    this.mode = 'polling';
  };

  // Paths that exist now with their signature, so that a later event can tell a new file from a changed
  // one, and ignore events that change nothing (macOS replays events from just before the start).
  // Symlinks are kept in this._aliases (real target -> alias paths) to report changes under the alias.
  FileWatcher.prototype._scan = function(root) {
    var known = new Map(), aliases = new Map();
    var walk = function(dir) {
      var entries;
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch (e) {
        return;
      }
      entries.forEach(function(entry) {
        if (entry.name.charAt(0) === '.') {
          return;
        }
        var full = path.join(dir, entry.name);
        var sig = signature(full);
        if (sig === null) {
          return;
        }
        known.set(full, sig);
        if (entry.isSymbolicLink()) {
          try {
            var target = fs.realpathSync(full);
            if (!aliases.has(target)) {
              aliases.set(target, []);
            }
            aliases.get(target).push(full);
          } catch (e) {
            // Dangling link
          }
        } else if (entry.isDirectory()) {
          walk(full);
        }
      });
    };
    walk(root);
    this._aliases = aliases;
    this._realRoot = (function() {
      try {
        return fs.realpathSync(root);
      } catch (e) {
        return root;
      }
    })();
    return known;
  };

  FileWatcher.prototype._schedule = function(fullPath) {
    if (isDotPath(path.relative(this.filePath, fullPath))) {
      return;
    }
    clearTimeout(this._timers[fullPath]);
    this._timers[fullPath] = setTimeout(function() {
      delete this._timers[fullPath];
      this._report(fullPath);
      this._reportAliases(fullPath);
    }.bind(this), SETTLE_MS);
  };

  FileWatcher.prototype._scheduleRescan = function() {
    clearTimeout(this._rescanTimer);
    this._rescanTimer = setTimeout(function() {
      this._rescanTimer = null;
      if (!this._watcher) {
        return;
      }
      var previous = this._known, current = this._scan(this.filePath);
      current.forEach(function(sig, p) {
        if (!previous.has(p)) {
          this.doCallbacks('create', p);
        } else if (sig !== 'dir' && previous.get(p) !== sig) {
          this.doCallbacks('update', p);
        }
      }, this);
      previous.forEach(function(sig, p) {
        if (!current.has(p)) {
          this.doCallbacks('delete', p);
        }
      }, this);
      this._known = current;
    }.bind(this), SETTLE_MS);
  };

  // Same change types as the polling watcher: create, update (files only) and delete.
  FileWatcher.prototype._report = function(fullPath) {
    if (!this._watcher) {
      return;
    }
    // macOS reports the removal of the watched directory itself as one event under its own name, without
    // events for the files in it. Report them all as deleted, as the polling watcher did.
    if (!fs.existsSync(this.filePath)) {
      this._reportRootRemoved();
      return;
    }
    this._rootRemoved = false;
    var sig = signature(fullPath),
      previous = this._known.get(fullPath);

    if (sig !== null && previous === undefined) {
      this._known.set(fullPath, sig);
      this.doCallbacks('create', fullPath);
    } else if (sig === null && previous !== undefined) {
      this._known.delete(fullPath);
      this.doCallbacks('delete', fullPath);
      // A directory moved out or removed at once: the polling watcher reported every file in it too
      if (previous === 'dir') {
        var prefix = fullPath + path.sep;
        Array.from(this._known.keys()).filter(function(p) {
          return p.indexOf(prefix) === 0;
        }).sort().forEach(function(p) {
          this._known.delete(p);
          this.doCallbacks('delete', p);
        }, this);
      }
    } else if (sig !== null && sig !== 'dir' && previous !== sig) {
      this._known.set(fullPath, sig);
      this.doCallbacks('update', fullPath);
    }
  };

  // The OS reports a change under the real path only. Report it under each alias pointing to it, or to a
  // directory containing it.
  FileWatcher.prototype._reportAliases = function(fullPath) {
    if (!this._watcher || !this._aliases || this._aliases.size === 0) {
      return;
    }
    var real = path.join(this._realRoot, path.relative(this.filePath, fullPath));
    this._aliases.forEach(function(links, target) {
      var rest = null;
      if (real === target) {
        rest = '';
      } else if (real.indexOf(target + path.sep) === 0) {
        rest = real.slice(target.length);
      }
      if (rest === null) {
        return;
      }
      links.forEach(function(link) {
        if (link + rest !== fullPath) {
          this._report(link + rest);
        }
      }, this);
    }, this);
  };

  FileWatcher.prototype.doCallbacks = function(changeType,f) {
    for (var i = 0; i < this.callbacks.length; i++) {
      var cb = this.callbacks[i];
      cb(changeType, f);
    }
  }

  FileWatcher.prototype._closeNative = function() {
    if (this._watcher) {
      this._watcher.close();
      this._watcher = null;
    }
    Object.keys(this._timers || {}).forEach(function(key) {
      clearTimeout(this._timers[key]);
    }, this);
    clearTimeout(this._rescanTimer);
    this._rescanTimer = null;
    clearInterval(this._rootTimer);
    this._rootTimer = null;
    this._timers = {};
    this._known = null;
    this._aliases = null;
  };

  FileWatcher.prototype.stop = function() {
    this._closeNative();
    if (this.filePath) {
      if (this.mode === 'polling') {
        watch.unwatchTree(this.filePath);
      }
      this.filePath = null;
      this._isRunning = false;
    }
  };

  FileWatcher.prototype.isRunning = function() {
    return this._isRunning;
  };

  FileWatcher.prototype.onchange = function(callback) {
    this.callbacks.push(callback);
  };

  module.exports = FileWatcher;
})();
