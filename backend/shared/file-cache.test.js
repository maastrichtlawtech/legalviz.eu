const test = require('node:test');
const assert = require('node:assert/strict');

const { evictFromFileCache } = require('./file-cache');

function calls(paths, platform) {
  const seen = [];
  evictFromFileCache(paths, { platform, run: (command, args) => seen.push([command, args]) });
  return seen;
}

test('advises the kernel about the given paths on Linux', () => {
  const [[command, args], ...rest] = calls(['/data/a.sqlite', '/fonts'], 'linux');
  assert.equal(rest.length, 0);
  assert.equal(command, 'find');
  assert.deepEqual(args.slice(0, 2), ['/data/a.sqlite', '/fonts']);
  assert.ok(args.includes('iflag=nocache') && args.includes('count=0'));
});

test('does nothing elsewhere, or without paths', () => {
  // `find` without a path would search the working directory.
  assert.deepEqual(calls([], 'linux'), []);
  assert.deepEqual(calls(['/data/a.sqlite'], 'darwin'), []);
});
