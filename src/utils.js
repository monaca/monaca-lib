
const path = require('path');
const fs = require('fs-extra');
const ignore = require('ignore');
const MIGRATION_FOLDER = 'migration';
const MIGRATION_TEMPLATES_FOLDER = MIGRATION_FOLDER + '/template';
const PROJECT_INFO_FOLDER = MIGRATION_FOLDER + '/project_info';
const CORDOVA_VERSION = '12.0.0';


let filterIgnoreFiles = function(files, ignoreList, removeBasePath = false) {
  let keys = Object.keys(files);
  let ignoreListInstance = ignore().add(ignoreList);
  if (removeBasePath === true) keys = keys.map(file => file.substr(1)); //remove '/'
  let allowedKeys = ignoreListInstance.filter(keys);
  let basePath = '';
  if (removeBasePath) basePath = '/'; //note: we don't use path.sep here, because we already changed the path in getLocalProjectFiles function
  let allowedFiles = allowedKeys
    .filter(key => allowedKeys.includes(key))
    .reduce((obj, key) => {
      obj[basePath + key] = files[basePath + key];
      return obj;
    }, {});
  return allowedFiles;
}

let filter = function(array, ignoreList) {
  if (!ignoreList) return array;
  if (!array || !array.length) return array;
  let ignoreListInstance = ignore().add(ignoreList);
  return ignoreListInstance.filter(array) || [];
}

let isDirectory = (path) => {
  if(fs.lstatSync(path).isDirectory()) return true;
  return false;
};

let info = function(msg, deferred, spinner) {
  if (deferred) deferred.notify(msg);
  if (spinner) {
    spinner.text = msg;
  } else {
    console.log(msg);
  }
}

let spinnerSuccess = function(spinner, msg) {
  if (spinner) spinner.succeed(msg);
}

let spinnerFail = function(spinner, msg) {
  if (spinner) spinner.fail(msg);
}

let spinnerLoading = function(spinner, msg) {
  if (spinner && spinner.isSpinning) spinner.text = msg;
}

let startSpinner = function(spinner, msg) {
  if (spinner) spinner.start(msg);
}

let filterObjectByKeys = function(files, selectedKeys) {
  if (!files || !Object.keys(files)) return {};
  if (!selectedKeys || !selectedKeys.length) return {};

  let keys = Object.keys(files);
  let filtered = keys
  .filter(key => selectedKeys.includes(key))
  .reduce((obj, key) => {
   obj[key] = files[key];
   return obj;
  }, {});
  
  return filtered;
};

/**
 * 
 * Checking if Cordova is already installed in the project and we need to install it
 * 
 * @param {String} Project's Directory
 * @return {Boolean}
 */
let needToInstallCordova = (projectDir) => {
  let dep;
  try { dep = require(path.resolve(projectDir, 'node_modules', 'cordova', 'package.json')); }
  catch (e) { return true }
  finally { if (!dep) return true; return false; }
};

/**
 * Read file and parse to JSON
 * @param {String} file path
 * @return {Object}
 */
let readJSONFile = (file, encoding = 'UTF8') => {
  let content = null;
  try {
    content = JSON.parse(fs.readFileSync(file, encoding));
  } catch(e) {
    content = null;
  };
  return content;
};

let isEmptyObject = (obj) => {
  if (!obj) return true;
  for (let key in obj) {
    if (obj.hasOwnProperty(key)) return false;
  }
  return true;
};

/**
 * @method
 * @description
 *  isCapacitorProject
 *
 * @param {String} projectDir Project directory
 * @return {String}
 */
const isCapacitorProject = (projectDir) => {
  try {
    const projectConfig = require(path.join(projectDir, 'package.json'));
    if (projectConfig && projectConfig.dependencies && projectConfig.dependencies['@capacitor/core']) {
      return true;
    }
  } catch (err) {}
  return false;
};

/**
 * Checks if a project is using Yarn as its package manager.
 *
 * @param {string} projectDir - The directory path of the project.
 * @returns {boolean} - Returns true if the project uses Yarn, false otherwise.
 */
const isUsingYarn = (projectDir) => {
  try {
    const projectConfig = require(path.join(projectDir, 'package.json'));
    const monacaPreviewScript = projectConfig.scripts && projectConfig.scripts['monaca:preview'];
    if (monacaPreviewScript && monacaPreviewScript.indexOf('yarn') >= 0) {
      return true;
    }
  } catch (err) {
    info(err);
  }
  return false;
};

/**
 * @method
 * @description
 *   return an executable global npm path.
 * @return {String}
 */
const getPackageManager = function (projectDir) {
  let command = 'npm';
  if (isUsingYarn(projectDir)) {
    command = 'yarn';
  }
  if (process.platform !== 'win32') return command;
  return command + '.cmd';
}

const checkIfPackageManagerExists = function (npm, packageManager, emitter, exitCb) {
  if (!npm || !npm.pid) {
    let message = '';
    if (packageManager.indexOf('yarn') >= 0) {
      message = 'YARN_NOT_FOUND';
    } else {
      message = 'NPM_NOT_FOUND';
    }
    info(`>>> Could not spawn ${packageManager}. Please install/configure ${packageManager}.\n\r`);
    if (packageManager.indexOf('yarn') >= 0) {
      emitter.emit('output', { type: 'error', message: message });
    }
    exitCb(1);
  }
};

const relayErrorMessage = function (emitter, errorMessage) {
  if (!errorMessage) return;
  // 1. display to console
  info(errorMessage);
  // 2. display to emitter for localkit
  if (
    errorMessage.indexOf('npm: command not found') >= 0 ||
    errorMessage.indexOf('node: No such file or directory') >= 0 ||
    errorMessage.indexOf('\'node\' is not recognized as an internal or external command') >= 0
  ) {
    emitter.emit('output', { type: 'error', message: 'NPM_NOT_FOUND' });
  } else if (
    errorMessage.indexOf('Corepack must currently be enabled by running corepack enable in your terminal.') >= 0
  ) {
    emitter.emit('output', { type: 'error', message: 'YARN_COREPACK_IS_DISABLE' });
  } else {
    emitter.emit('output', { type: 'progress', message: errorMessage });
  }
};


let sleep = (ms) => {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// Function to retrieve the value of a specific widget from XML data
const getXmlWidgetValue = (xml, widgetName, defaultValue = '') => {
  // Helper function to safely get the first value from an array
  const safeGetFirstValue = (values) => {
    if (!Array.isArray(values) || values.length === 0) {
      return undefined;
    }

    const firstValue = values[0];
    // If the first element is an object and has the '_' property, return its value
    if (firstValue && typeof firstValue === 'object' && '_' in firstValue) {
      return firstValue._;
    }

    return firstValue;
  };

  try {
    // Check if xml.widget is an object and contains the specified widget name
    if (xml.widget && typeof xml.widget === 'object' && widgetName in xml.widget) {
      const value = xml.widget[widgetName];
      const extractedValue = safeGetFirstValue(value);

      return extractedValue !== undefined ? extractedValue : value;
    }
  } catch (error) {
    console.error(`Error while getting widget value: ${error}`);
  }

  return typeof defaultValue === 'string' ? defaultValue : '';
};

// fs-extra 8 has no realpath.native. The native one resolves "link/.." the way the OS does.
const nodeFs = require('fs');
const nativeRealpath = nodeFs.realpath.native || nodeFs.realpath;

// Follows symlinks to the file they point at, also when that file does not exist yet. Directories are
// resolved by the file system (realpath), so "link/.." is not collapsed before the link is followed.
let resolveLinkTarget = function(file, callback, depth) {
  depth = depth || 0;
  if (depth > 40) {
    return callback(new Error('Too many symbolic links: ' + file));
  }
  fs.lstat(file, function(error, stats) {
    if (error) {
      return error.code === 'ENOENT' ? callback(null, file) : callback(error);
    }
    if (!stats.isSymbolicLink()) {
      return callback(null, file);
    }
    nativeRealpath(file, function(error, realFile) {
      if (!error) {
        return callback(null, realFile);
      }
      if (error.code !== 'ENOENT') {
        return callback(error);
      }
      // A dangling link: resolve the directory it points into, then follow the rest of the chain.
      fs.readlink(file, function(error, link) {
        if (error) {
          return callback(error);
        }
        let dir = path.isAbsolute(link) ? path.dirname(link) : path.dirname(file) + path.sep + path.dirname(link);
        nativeRealpath(dir, function(error, realDir) {
          if (error) {
            return callback(error);
          }
          resolveLinkTarget(path.join(realDir, path.basename(link)), callback, depth + 1);
        });
      });
    });
  });
};

// For login tokens and pairing keys under ~/.cordova. A new file is created with mode 0600 and then
// renamed over the old one, so the secret is never written into a file left readable by older versions
// (the mode of writeFile applies only when it creates the file). A symlinked file is replaced at its target.
// On Windows the mode does not restrict access and a renamed file would drop the existing ACL, so the file
// is written in place as before.
let writePrivateFile = function(file, data, callback) {
  if (process.platform === 'win32') {
    return fs.writeFile(file, data, callback);
  }

  resolveLinkTarget(file, function(error, target) {
    if (error) {
      return callback(error);
    }
    // rename only needs a writable directory, so keep a read-only file failing as an in-place write did
    fs.access(target, fs.constants.W_OK, function(error) {
      if (error && error.code !== 'ENOENT') {
        return callback(error);
      }
      replaceWithPrivateFile(target, data, callback);
    });
  });
};

// Writes into the existing file, as versions before 5.2.2 did, after making it private when it is a
// regular file. Used when a new file cannot be created next to it or renamed over it.
let writeInPlace = function(target, data, callback) {
  fs.stat(target, function(error, stats) {
    if (error) {
      return callback(error);
    }
    if (!stats.isFile()) {
      return fs.writeFile(target, data, callback);
    }
    fs.chmod(target, 0o600, function(chmodError) {
      if (chmodError) {
        return callback(chmodError);
      }
      fs.writeFile(target, data, callback);
    });
  });
};

let replaceWithPrivateFile = function(target, data, callback) {
  // A FIFO or device keeps receiving the data as before instead of being replaced by a file
  fs.stat(target, function(statError, stats) {
    if (!statError && !stats.isFile()) {
      return writeInPlace(target, data, callback);
    }

    let tmpFile = target + '.' + process.pid + '.' + require('crypto').randomBytes(6).toString('hex') + '.tmp';

    fs.writeFile(tmpFile, data, { mode: 0o600, flag: 'wx' }, function(error) {
      if (error) {
        if (error.code === 'EEXIST') {
          return callback(error);
        }
        return fs.unlink(tmpFile, function() {
          // The directory does not allow a new file (e.g. ~/.cordova is 0500), but the file itself may
          // be writable, as it was enough before 5.2.2
          if (!statError && ['EACCES', 'EPERM', 'EROFS'].indexOf(error.code) >= 0) {
            return writeInPlace(target, data, callback);
          }
          callback(error);
        });
      }
      fs.rename(tmpFile, target, function(error) {
        if (!error) {
          return callback(null);
        }
        fs.unlink(tmpFile, function() {
          // A file mounted on its own (e.g. a container bind mount) cannot be replaced
          if (['EBUSY', 'EXDEV', 'EPERM'].indexOf(error.code) < 0) {
            return callback(error);
          }
          writeInPlace(target, data, callback);
        });
      });
    });
  });
};

// For the same files when they are only read in this run. Drops group and other permissions and keeps
// the owner's as they are (a read-only file stays read-only).
let restrictToOwner = function(file) {
  if (process.platform === 'win32') {
    return;
  }
  try {
    let stats = fs.statSync(file);
    let mode = stats.mode & 0o777;
    if (stats.isFile() && (mode & 0o077)) {
      fs.chmodSync(file, mode & 0o700);
    }
  } catch (e) {
    // Missing file, or a file system without POSIX modes
  }
};

// Lists a project the way glob.sync('**/*', { dot: true }) followed by filter(list, ignoreList) did, without
// reading directories whose whole contents would be filtered out (node_modules and the like).
// - ignore 3.x drops "d/x" whenever "d/" is ignored, so such a directory is not read at all
// - glob does not crawl symlinked directories with "**", but lists their immediate children
// - results are sorted with localeCompare, as glob does
let listProjectEntries = function(rootDir, ignoreList) {
  let ig = ignore().add(ignoreList || []);
  let result = [];

  // Same as glob: these errors mean "nothing to list here", anything else (EACCES and the like) fails the
  // whole listing, so that a sync never treats an unreadable directory as empty.
  let IGNORED_READ_ERRORS = ['ENOTSUP', 'ENOTDIR', 'ENOENT', 'ELOOP', 'ENAMETOOLONG', 'UNKNOWN'];
  let readEntries = function(relDir) {
    try {
      return fs.readdirSync(relDir ? path.join(rootDir, relDir) : rootDir, { withFileTypes: true });
    } catch (e) {
      if (IGNORED_READ_ERRORS.indexOf(e.code) >= 0) {
        return [];
      }
      throw e;
    }
  };

  // glob lstats a child before descending and skips it silently when that fails (e.g. a parent without the
  // execute bit), then descends into a directory, or lists a symlinked directory one level deep.
  let descentOf = function(relPath) {
    let abs = path.join(rootDir, relPath), lstat;
    try {
      lstat = fs.lstatSync(abs);
    } catch (e) {
      return null;
    }
    if (lstat.isSymbolicLink()) {
      try {
        return fs.statSync(abs).isDirectory() ? 'link' : null;
      } catch (e) {
        return null;
      }
    }
    return lstat.isDirectory() ? 'dir' : null;
  };

  let walk = function(relDir, throughLink) {
    readEntries(relDir).forEach(function(entry) {
      let relPath = relDir ? relDir + '/' + entry.name : entry.name;

      if (!ig.ignores(relPath)) {
        result.push(relPath);
      }
      if (throughLink || ig.ignores(relPath + '/')) {
        return;
      }
      let descent = descentOf(relPath);
      if (descent) {
        walk(relPath, descent === 'link');
      }
    });
  };

  walk('', false);
  return result.sort(function(a, b) {
    return a.localeCompare(b);
  });
};

module.exports = {
  listProjectEntries,
  writePrivateFile,
  restrictToOwner,
  isCapacitorProject,
  filterIgnoreFiles,
  isDirectory,
  info,
  filterObjectByKeys,
  filter,
  needToInstallCordova,
  MIGRATION_FOLDER,
  MIGRATION_TEMPLATES_FOLDER,
  PROJECT_INFO_FOLDER,
  CORDOVA_VERSION,
  readJSONFile,
  isEmptyObject,
  spinnerFail,
  spinnerLoading,
  spinnerSuccess,
  isUsingYarn,
  getPackageManager,
  checkIfPackageManagerExists,
  relayErrorMessage,
  startSpinner,
  sleep,
  getXmlWidgetValue,
};
