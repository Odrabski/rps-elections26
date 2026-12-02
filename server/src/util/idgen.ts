// Digits only — easier to type on a phone's numeric keypad and to read aloud than a mixed
// alphanumeric code was.
const CODE_CHARS = '0123456789';

export function generateRoomCode(length = 4): string {
  let code = '';
  for (let i = 0; i < length; i++) {
    code += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
  }
  return code;
}

export function generateToken(): string {
  // Web Crypto, not node:crypto: the same code runs on Node and on Cloudflare Workers.
  return crypto.randomUUID();
}
