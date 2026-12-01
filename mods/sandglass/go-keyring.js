// Node only, for antigravity-tier.js. The Antigravity CLI stores its macOS
// Keychain login through go-keyring, which saves it as
// "go-keyring-base64:<base64>" (older builds: "go-keyring-encoded:<hex>").
const BASE64_PREFIX = 'go-keyring-base64:';
const HEX_PREFIX = 'go-keyring-encoded:';

export const decodeKeychainLogin = (text) => {
  const value = text.trim();
  if (value.startsWith(BASE64_PREFIX)) {
    // eslint-disable-next-line unicorn/prefer-uint8array-base64 -- Uint8Array.fromBase64 needs a newer Node than 24.
    return Buffer.from(value.slice(BASE64_PREFIX.length), 'base64').toString(
      'utf8',
    );
  }
  if (value.startsWith(HEX_PREFIX)) {
    return Buffer.from(value.slice(HEX_PREFIX.length), 'hex').toString('utf8');
  }
  return value;
};
