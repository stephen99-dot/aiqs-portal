// ═══════════════════════════════════════════════════════════════════════════════
// Apple's signed App Store data — server/appleJws.js
//
// Every StoreKit 2 transaction, renewal info and App Store Server Notification
// arrives as a JWS (compact JSON Web Signature) signed by Apple. Its header
// carries the certificate chain that signed it (x5c: leaf, Apple's WWDR
// intermediate, Apple Root CA - G3). It is genuine when:
//
//   1. the last certificate in the chain IS Apple Root CA - G3, pinned here by
//      its SHA-256 fingerprint (the same pin Apple's own libraries trust),
//   2. each certificate was issued and signed by the next one up,
//   3. the leaf and the intermediate carry the extensions Apple marks its App
//      Store signing certificates with,
//   4. every certificate was in date when the data was signed, and
//   5. the ES256 signature over header.payload checks out against the leaf.
//
// Only Node's own crypto is used. verifyJws() returns the decoded payload or
// throws an Error whose message says which check failed.
// ═══════════════════════════════════════════════════════════════════════════════

const crypto = require('crypto');

// Apple Root CA - G3 (https://www.apple.com/certificateauthority/).
const APPLE_ROOT_CA_G3_SHA256 = '63:34:3A:BF:B8:9A:6A:03:EB:B5:7E:9B:3F:5F:A7:BE:7C:4F:5C:75:6F:30:17:B3:A8:C4:88:C3:65:3E:91:79';

// The DER encodings of Apple's marker OIDs, as they appear inside the
// certificate: 1.2.840.113635.100.6.11.1 on the leaf (App Store receipt
// signing) and 1.2.840.113635.100.6.2.1 on the intermediate (WWDR).
const LEAF_OID = Buffer.from('060a2a864886f76364060b01', 'hex');
const INTERMEDIATE_OID = Buffer.from('060a2a864886f76364060201', 'hex');

const b64url = (s) => Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64');
const norm = (fp) => String(fp || '').replace(/[^0-9a-f]/gi, '').toUpperCase();

// The root this server trusts: Apple's, unless APPLE_ROOT_CA_SHA256 says
// otherwise (only ever for a test environment). Tests pass their own.
function trustedRoot() {
  return process.env.APPLE_ROOT_CA_SHA256 || APPLE_ROOT_CA_G3_SHA256;
}

function decodeUnverified(jws) {
  const parts = String(jws || '').split('.');
  if (parts.length !== 3) throw new Error('not a compact JWS');
  let header; let payload;
  try { header = JSON.parse(b64url(parts[0]).toString('utf8')); } catch (e) { throw new Error('unreadable JWS header'); }
  try { payload = JSON.parse(b64url(parts[1]).toString('utf8')); } catch (e) { throw new Error('unreadable JWS payload'); }
  return { header, payload, parts };
}

function verifyJws(jws, { rootFingerprint = trustedRoot(), now = Date.now() } = {}) {
  const { header, payload, parts } = decodeUnverified(jws);
  if (header.alg !== 'ES256') throw new Error('unexpected JWS algorithm ' + header.alg);
  if (!Array.isArray(header.x5c) || header.x5c.length !== 3) throw new Error('JWS must carry a three-certificate chain');

  let certs;
  try { certs = header.x5c.map((c) => new crypto.X509Certificate(Buffer.from(c, 'base64'))); } catch (e) { throw new Error('unreadable certificate in the chain'); }
  const [leaf, intermediate, root] = certs;

  if (norm(root.fingerprint256) !== norm(rootFingerprint)) throw new Error('chain does not end at the trusted Apple root');
  if (!intermediate.checkIssued(root) || !intermediate.verify(root.publicKey)) throw new Error('intermediate certificate not signed by the root');
  if (!leaf.checkIssued(intermediate) || !leaf.verify(intermediate.publicKey)) throw new Error('leaf certificate not signed by the intermediate');
  if (!leaf.raw.includes(LEAF_OID)) throw new Error('leaf certificate is not an App Store signing certificate');
  if (!intermediate.raw.includes(INTERMEDIATE_OID)) throw new Error('intermediate certificate is not Apple WWDR');

  // In date when signed (Apple's own libraries check at signedDate too, so a
  // notification retried after a certificate rolls over still verifies).
  const at = Number(payload.signedDate) > 0 ? Number(payload.signedDate) : now;
  for (const c of certs) {
    if (at < Date.parse(c.validFrom) || at > Date.parse(c.validTo)) throw new Error('certificate out of date at signing time');
  }

  const ok = crypto.verify('sha256', Buffer.from(parts[0] + '.' + parts[1]), { key: leaf.publicKey, dsaEncoding: 'ieee-p1363' }, b64url(parts[2]));
  if (!ok) throw new Error('JWS signature does not verify');
  return payload;
}

module.exports = { verifyJws, decodeUnverified, APPLE_ROOT_CA_G3_SHA256, trustedRoot };
