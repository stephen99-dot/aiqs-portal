# Test certificate chain (not Apple's)

A throwaway root → intermediate → leaf chain shaped like the one Apple signs
App Store transactions with: the intermediate carries Apple's marker
extension 1.2.840.113635.100.6.2.1 and the leaf 1.2.840.113635.100.6.11.1.
`server/appleJws.test.js` and `server/appleIap.test.js` sign JWS with
`leaf.pk8.pem` and pass this root's fingerprint in place of Apple's, so the
verifier can be tested without Apple. Nothing here is trusted outside tests:
production pins Apple Root CA - G3 by its SHA-256 fingerprint.
