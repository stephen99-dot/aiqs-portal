// Apple's signed data: what verifies and what does not.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const { verifyJws, APPLE_ROOT_CA_G3_SHA256 } = require('./appleJws');
const { sign, ROOT_FINGERPRINT, CHAIN } = require('./fixtures/apple-test-chain/sign');

const opts = { rootFingerprint: ROOT_FINGERPRINT };
const payload = { transactionId: '2000000123', productId: 'uk.co.theaiqs.portal.boq5', bundleId: 'uk.co.theaiqs.portal', signedDate: Date.now() };

test('a JWS signed by the chain verifies and returns its payload', () => {
  const out = verifyJws(sign(payload), opts);
  assert.equal(out.transactionId, '2000000123');
  assert.equal(out.productId, 'uk.co.theaiqs.portal.boq5');
});

test('the default trust is Apple Root CA - G3, so the test chain is refused', () => {
  assert.equal(APPLE_ROOT_CA_G3_SHA256.split(':').length, 32);
  assert.throws(() => verifyJws(sign(payload)), /trusted Apple root/);
});

test('a changed payload does not verify', () => {
  const [h, , s] = sign(payload).split('.');
  const forged = Buffer.from(JSON.stringify({ ...payload, productId: 'uk.co.theaiqs.portal.boq20' })).toString('base64url');
  assert.throws(() => verifyJws(h + '.' + forged + '.' + s, opts), /signature/);
});

test('a signature from another key does not verify, even with the right chain', () => {
  const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  assert.throws(() => verifyJws(sign(payload, { key: privateKey }), opts), /signature/);
});

test('a chain in the wrong order, or short, is refused', () => {
  assert.throws(() => verifyJws(sign(payload, { x5c: [CHAIN[1], CHAIN[0], CHAIN[2]] }), opts));
  assert.throws(() => verifyJws(sign(payload, { x5c: CHAIN.slice(0, 2) }), opts), /three-certificate/);
});

test('a leaf without Apple\'s marker extension is refused', () => {
  // The intermediate in the leaf's place: right issuer chain shape, wrong marker.
  assert.throws(() => verifyJws(sign(payload, { x5c: [CHAIN[1], CHAIN[1], CHAIN[2]] }), opts));
});

test('rubbish is refused with a reason', () => {
  assert.throws(() => verifyJws('abc', opts), /compact JWS/);
  assert.throws(() => verifyJws('a.b.c', opts), /unreadable/);
});
