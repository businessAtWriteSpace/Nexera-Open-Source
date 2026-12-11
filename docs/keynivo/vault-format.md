# Keynivo vault and backup format

## Versions and limits

| Field | Initial value | Purpose |
| --- | --- | --- |
| `schemaVersion` | 1 | Decrypted authenticator data shape |
| `formatVersion` | 1 | Snapshot, recovery envelope, or backup encoding |
| `keyGeneration` | 1 | Root key generation within a vault |
| `recoveryGeneration` | 1 | Recovery setup generation within the current root key generation |

Vault and entry IDs encode 16 independently sampled random bytes as 32 lowercase hex characters. Generations are positive JavaScript safe integers. Each vault supports up to 500 unique entry IDs and 1,048,576 UTF-8 bytes of plaintext. The complete backup file is limited to 1,500,000 bytes. Decoders enforce field shapes and encoded lengths before decryption. A future format requires its own decoder and an explicit migration path. Cloud sync revisions will use their own field.

## Snapshot encryption

Keynivo samples a 32-byte root key from the native cryptographic random source. For each encryption, it samples a fresh 12-byte nonce. The ciphertext field encodes ciphertext followed by the complete 16-byte AES-GCM authentication tag. The symmetric key algorithm is `AES-256-GCM`. Binary fields use canonical unpadded base64url, except for the hex IDs. Each derived key has a protocol ceiling of 2³² encryptions with random nonces. Version 1's single-device usage is expected to remain well below this ceiling. Any future shared-key protocol must account for the aggregate of writes across devices. [NIST SP 800-38D](https://csrc.nist.gov/pubs/sp/800/38/d/final)

A snapshot has fields `formatVersion`, `algorithm`, `purpose`, `vaultId`, `keyGeneration`, `nonce`, and `ciphertext`. `purpose` is `local` or `backup`. Derive a separate 32-byte snapshot key per purpose and key generation with HKDF-SHA256 using the root key as input key material and the sixteen decoded vault ID bytes as salt. The HKDF info is the compact UTF-8 JSON encoding of the following ordered array. All arrays in this document use ECMAScript `JSON.stringify` with no spaces or newline. [RFC 5869](https://www.rfc-editor.org/rfc/rfc5869.html)

```text
["Keynivo snapshot key",1,purpose,keyGeneration]
```

The snapshot AAD is the compact UTF-8 JSON encoding of this ordered array.

```text
["Keynivo snapshot",formatVersion,algorithm,purpose,vaultId,keyGeneration,nonce,recoveryDigest]
```

`recoveryDigest` is JSON `null` for local snapshots. For backup snapshots it is unpadded base64url of SHA-256 over the compact UTF-8 JSON encoding of the ordered array below. This authenticates the pairing between the encrypted backup snapshot and its recovery envelope.

```text
[recovery.formatVersion,recovery.algorithm,recovery.vaultId,recovery.keyGeneration,
 recovery.recoveryGeneration,recovery.salt,recovery.nonce,recovery.ciphertext]
```

The plaintext is UTF-8 JSON with fields `schemaVersion`, `vaultId`, `keyGeneration`, and `entries`, serialized in that order. Each entry serializes `id`, `issuer`, `account`, `secret`, `algorithm`, `digits`, and `period` in that order. Entry order is preserved inside the ciphertext. The parser checks shared TOTP constraints and canonical entry values after authentication. The issuer and account are limited to 120 UTF-16 code units per field. Issuer may be empty. Secrets use uppercase unpadded Base32 and a maximum of 1,024 characters. Algorithms are `SHA1`, `SHA256`, and `SHA512`. Supported digit counts are 6 and 8. Periods are whole seconds from 1 to 86,400.

## Recovery wrapping

The setup screen generates 16 independent random bytes and renders them as a 12-word English BIP39 mnemonic with checksum. Recovery decodes the 12 words to the original 16 bytes. The wrapping key has the security of the 128-bit recovery entropy. Setup asks the user for one word from each of three four-word groups. Keep the matching backup and store the phrase separately. The BIP39 encoding carries the recovery entropy, while HKDF derives the wrapping key. [BIP39 specification](https://github.com/bitcoin/bips/blob/master/bip-0039.mediawiki)

The recovery envelope contains `formatVersion`, `algorithm`, `vaultId`, `keyGeneration`, `recoveryGeneration`, `salt`, `nonce`, and `ciphertext`. `salt` and `nonce` encode independently generated 32-byte and 12-byte values. Derive 32 bytes using HKDF-SHA256 with the decoded BIP39 entropy as input key material, the decoded envelope salt, and the compact UTF-8 JSON of this ordered info array.

```text
["Keynivo recovery wrapping key",1,vaultId,keyGeneration,recoveryGeneration]
```

The envelope encrypts the 32 root key bytes with the wrapping key. Its AAD is the compact UTF-8 JSON of this ordered array.

```text
["Keynivo recovery envelope",formatVersion,algorithm,vaultId,keyGeneration,recoveryGeneration,salt,nonce]
```

Replacing the phrase generates fresh entropy and increments `recoveryGeneration`. Backups already exported retain their original recovery envelopes and are still usable with the matching earlier phrase. Handle suspected compromise accordingly. The phrase recovers access to matching ciphertext and has no role in signing into a Nexera account.

## Backup and local restoration

A backup is a UTF-8 JSON object with `formatVersion`, `vault`, and `recovery`. Both nested records carry the same vault ID and key generation. Restore validates sizes, encodings and versions, opens the recovery envelope, authenticates the backup, and validates the decrypted schema before handing it to local persistence. The local database is updated after validation and successful device key setup. An invalid phrase, damaged snapshot, or unsupported version leaves the current vault available. The recovery phrase requires a surviving encrypted copy of the vault.

The application uses `@noble/ciphers` for AES-GCM, `@noble/hashes` for HKDF and SHA-256, and `@scure/bip39` for mnemonic encoding and checksum validation. Expo supplies native secure randomness and OS-protected device key storage. The app clears temporary byte arrays where practical and releases references when locked. JavaScript runtimes may retain copies of strings and object data until garbage collection. Test protected key access and memory-independent lifecycle behavior on both mobile platforms. [Expo Crypto](https://docs.expo.dev/versions/latest/sdk/crypto/) · [Expo SecureStore](https://docs.expo.dev/versions/latest/sdk/securestore/) · [OWASP MASVS](https://mas.owasp.org/MASVS/)

The app requires enrolled biometrics supported by SecureStore. On iOS, the device key uses passcode-set, device-only Keychain protection and the current biometric set. On Android, the key is protected through the Android Keystore with authentication required. A missing, canceled, locked out, or invalidated key read leaves the vault locked. Re-enroll supported biometrics and use the backup file and phrase if the original key is invalidated. Android backup is disabled in app configuration. An iOS system backup may include encrypted application files. The device-only key and a separately stored backup phrase have different recovery behavior.

SQLite stores the current sealed snapshot and the matching recovery envelope in one row. A restore stages a new key under an independent identifier, then replaces that row with a conditional write. If the application stops between writing the key and committing the row, the next startup can remove the unreferenced staged key. iOS Keychain items may survive reinstallation. A fresh installation uses a new random key slot and never selects a prior slot by guessing. [Expo SQLite](https://docs.expo.dev/versions/latest/sdk/sqlite/) · [Expo SecureStore](https://docs.expo.dev/versions/latest/sdk/securestore/)

The fixture in [vault-v1.json](../../mobile/keynivo-app/test/fixtures/vault-v1.json) uses synthetic recovery material and authenticator data. Its AES-GCM and HKDF bytes were generated independently with Node crypto. It can serve as a shared format check for Android and iOS. Physical-device verification remains part of the release checks.
