// Test helper: sign a payload as a JWS with the test chain in this folder, the
// way Apple signs StoreKit 2 transactions and server notifications.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const read = (f) => fs.readFileSync(path.join(__dirname, f), 'utf8');
const der = (pem) => pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
const ROOT = read('root.pem');
const CHAIN = [der(read('leaf.pem')), der(read('intermediate.pem')), der(ROOT)];
const KEY = crypto.createPrivateKey(read('leaf.pk8.pem'));
const ROOT_FINGERPRINT = new crypto.X509Certificate(ROOT).fingerprint256;

const enc = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');

function sign(payload, { x5c = CHAIN, key = KEY } = {}) {
  const head = enc({ alg: 'ES256', x5c });
  const body = enc(payload);
  const sig = crypto.sign('sha256', Buffer.from(head + '.' + body), { key, dsaEncoding: 'ieee-p1363' });
  return head + '.' + body + '.' + sig.toString('base64url');
}

module.exports = { sign, ROOT_FINGERPRINT, CHAIN };
