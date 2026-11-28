import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from 'node:crypto';
import { hash as argonHash, verify as argonVerify } from '@node-rs/argon2';
import { authenticator } from 'otplib';
import { config } from '../config.js';

authenticator.options = { window: 1 }; // accept the previous/next 30-second code (clock drift)

const key = scryptSync(config.APP_SECRET, 'ansam-secrets-v1', 32);

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

/** AES-256-GCM, used for 2FA secrets at rest. Output: iv.tag.ciphertext (base64url). */
export function encrypt(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), data].map((b) => b.toString('base64url')).join('.');
}

export function decrypt(payload: string): string {
  const [iv, tag, data] = payload.split('.').map((p) => Buffer.from(p, 'base64url'));
  if (!iv || !tag || !data) throw new Error('bad ciphertext');
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

export function hashPassword(password: string): Promise<string> {
  return argonHash(password);
}

export async function verifyPassword(hash: string | null, password: string): Promise<boolean> {
  if (!hash) return false;
  try {
    return await argonVerify(hash, password);
  } catch {
    return false;
  }
}

/** Password policy: 10+ characters with a letter and a digit. */
export function passwordProblem(password: string): string | null {
  if (password.length < 10) return 'password_too_short';
  if (!/[A-Za-z]/.test(password) || !/\d/.test(password)) return 'password_needs_letter_and_digit';
  return null;
}

/** Temporary password shown once to the person who created the account. */
export function temporaryPassword(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  const bytes = randomBytes(12);
  let out = '';
  for (const b of bytes) out += alphabet[b % alphabet.length];
  return `${out.slice(0, 4)}-${out.slice(4, 8)}-${out.slice(8)}7`;
}

export const totp = {
  newSecret: () => authenticator.generateSecret(),
  uri: (email: string, secret: string) => authenticator.keyuri(email, config.APP_NAME, secret),
  verify: (secret: string, code: string) => authenticator.verify({ token: code.replace(/\s/g, ''), secret }),
};
