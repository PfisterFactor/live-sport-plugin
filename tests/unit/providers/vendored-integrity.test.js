const { describe, it, expect } = require('bun:test');
const { createHash } = require('crypto');
const fs = require('fs');
const path = require('path');

// Obfuscated scripts and WASM copied from embed sites. They execute in a child
// process, so any change to them must be a deliberate, reviewed update.
const PINNED = {
  'gasm_india.js':    '551a6bd338b032a0240977bfcad8b28fc4413cd15c0ada212d094f501c5eebce',
  'gasm.wasm':        '9f467ba46e9890b2c5855cda60ca331e769f5b76a0a6da7a07bff10f6f1c0401',
  'streamcorner/B4kw5X0h.js': 'c8ecb001c55d058ed463d33583d9981e6e4769acfcbbc4ba46923db4bd5203c6',
  'streamcorner/18KNWHfh.js': '20e9af1d57674374112f05d008c31e1e8dac3cdf2792bdb812fc4492d1a6cd7c',
  'streamcorner/CBVdutDr.js': '8fcd4768e25e9243c65562400e319d4f543962c414b8dfa6b5082ab75f5344bb',
  'streamcorner/BN8C5eDx.js': 'b8136a5165272983b1dbe763510efbc3c3095176812ce58f7943a42b4f10e682',
};

const dir = path.join(__dirname, '..', '..', '..', 'src', 'providers');

describe('vendored provider blobs', () => {
  for (const [file, sha256] of Object.entries(PINNED)) {
    it(`${file} matches its pinned sha256`, () => {
      const digest = createHash('sha256').update(fs.readFileSync(path.join(dir, file))).digest('hex');
      expect(digest).toBe(sha256);
    });
  }
});
