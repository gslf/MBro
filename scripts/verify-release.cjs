// Run on each native builder, then on the merged set of assets before publishing.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { load } = require('js-yaml');
const { version } = require('../package.json');
const lock = require('../package-lock.json');

assert.match(version, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
assert.equal(lock.version, version);
assert.equal(lock.packages[''].version, version);
if (process.env.GITHUB_REF_TYPE === 'tag') assert.equal(process.env.GITHUB_REF_NAME, 'v' + version);
if (process.argv[2] === 'version') process.exit(0);

const targets = {
  win32: ['latest.yml', ['win-x64.exe']],
  darwin: ['latest-mac.yml', ['mac-universal.zip', 'mac-universal.dmg']],
  linux: ['latest-linux.yml', ['linux-x86_64.AppImage', 'linux-amd64.deb']],
};
const platforms = process.argv[2] === 'all' ? Object.keys(targets) : [process.platform];
for (const platform of platforms) {
  const [manifest, suffixes] = targets[platform];
  const info = load(fs.readFileSync('release/' + manifest, 'utf8'));
  assert.equal(info.version, version, manifest);
  const names = suffixes.map(suffix => 'MBro-' + version + '-' + suffix);
  assert.deepEqual(info.files.map(file => file.url).sort(), names.sort(), manifest);
  for (const { url, size, sha512 } of info.files) {
    const file = 'release/' + url;
    if (size != null) assert.equal(fs.statSync(file).size, size, url);
    assert.equal(createHash('sha512').update(fs.readFileSync(file)).digest('base64'), sha512, url);
    if (/\.(exe|zip)$/.test(url)) assert.ok(fs.statSync(file + '.blockmap').size > 0);
    console.log('Verified', url);
  }
}
