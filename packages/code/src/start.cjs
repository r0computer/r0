#!/usr/bin/env node
// r0 code's npm entry (NIGHT-3ag). Old syntax on purpose: it must run on any Node a new user may have (Debian and
// Ubuntu install Node 12 or 18 from their own lists). It checks the version first and only then loads the program
// (r0-code.mjs next to it). On Node 18 the program started and then said 'Enclave check did not pass: Cannot read
// properties of undefined (reading getRandomValues)', on 16 'fetch is not defined', on 12 it stopped with a
// SyntaxError: each looked like an r0 fault and none named the fix.
'use strict';
var MIN = 20, TESTED = 22;
var have = process.versions.node;
var major = parseInt(have.split('.')[0], 10);
if (!(major >= MIN)) {
  process.stderr.write('r0 code needs Node.js ' + TESTED + ' or newer, and this computer has Node.js ' + have + '.\n' +
    'Install Node.js ' + TESTED + ' (LTS) from https://nodejs.org (or: nvm install ' + TESTED + '), then run the same command again.\n' +
    'Nothing was read or sent.\n');
  process.exit(1);
}
if (major < TESTED) process.stderr.write('Note: r0 code is tested on Node.js ' + TESTED + ' and newer; this is ' + have + '.\n');
var url = require('url').pathToFileURL(require('path').join(__dirname, 'r0-code.mjs')).href;
// import() written inside a string, so that a Node too old to know it still reads this file and prints the line above
new Function('u', 'return import(u)')(url).catch(function (e) { process.stderr.write(String(e && e.stack || e) + '\n'); process.exit(1); });
