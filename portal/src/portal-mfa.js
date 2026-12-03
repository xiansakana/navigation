import crypto from 'node:crypto';

const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const ENROLLMENT_MS = 10 * 60_000;
const CHALLENGE_MS = 5 * 60_000;

function encodeBase32(bytes) {
  let buffer = 0, bits = 0, text = '';
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      text += alphabet[(buffer >>> bits) & 31];
    }
  }
  if (bits) text += alphabet[(buffer << (5 - bits)) & 31];
  return text;
}

function key(secret, purpose) {
  return crypto.createHmac('sha256', secret).update('navigation:' + purpose).digest();
}

function equal(a, b) {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function seal(seed, userId, secret) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key(secret, 'mfa-encryption'), iv);
  cipher.setAAD(Buffer.from(userId));
  return Buffer.concat([iv, cipher.update(seed), cipher.final(), cipher.getAuthTag()]).toString('base64url');
}

function unseal(value, userId, secret) {
  const bytes = Buffer.from(value, 'base64url');
  const cipher = crypto.createDecipheriv('aes-256-gcm', key(secret, 'mfa-encryption'), bytes.subarray(0, 12));
  cipher.setAAD(Buffer.from(userId));
  cipher.setAuthTag(bytes.subarray(-16));
  return Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()]);
}

export function totpCode(seed, step, digits = 6) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const digest = crypto.createHmac('sha1', seed).update(counter).digest();
  const offset = digest.at(-1) & 15;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 10 ** digits).padStart(digits, '0');
}

function totpStep(user, factor, code, secret, now) {
  if (typeof code !== 'string' || !/^\d{6}$/.test(code)) return null;
  const seed = unseal(factor.seed, user.id, secret);
  const current = Math.floor(now / 30_000);
  return [current, current - 1, current + 1].find(step => step > (factor.lastStep ?? -1) &&
    step >= 0 && equal(totpCode(seed, step), code)) ?? null;
}

function recoveryHash(code, userId, secret) {
  return crypto.createHmac('sha256', key(secret, 'mfa-recovery')).update(userId + ':' + code).digest('base64url');
}

export function beginEnrollment(user, fingerprint, secret, now = Date.now()) {
  const seed = crypto.randomBytes(20);
  user.mfaEnrollment = { seed: seal(seed, user.id, secret), fingerprint, expires: now + ENROLLMENT_MS };
  return encodeBase32(seed);
}

export function finishEnrollment(user, fingerprint, code, secret, now = Date.now()) {
  const enrollment = user.mfaEnrollment;
  if (user.mfa || !enrollment || enrollment.fingerprint !== fingerprint || enrollment.expires <= now) return null;
  const lastStep = totpStep(user, enrollment, code, secret, now);
  if (lastStep === null) return null;
  const codes = Array.from({ length: 8 }, () => crypto.randomBytes(10).toString('hex').match(/.{5}/g).join('-'));
  user.mfa = { version: crypto.randomBytes(16).toString('hex'), seed: enrollment.seed, lastStep,
    recovery: codes.map(value => recoveryHash(value.replaceAll('-', ''), user.id, secret)), oauthChallenges: {} };
  delete user.mfaEnrollment;
  user.sessionsRevokedAt = now;
  return codes;
}

export function consumeFactor(user, input, secret, now = Date.now()) {
  const factor = user.mfa;
  if (!factor) return null;
  const code = typeof input === 'string' ? input.trim().toLowerCase().replaceAll('-', '') : '';
  const step = totpStep(user, factor, code, secret, now);
  if (step !== null) {
    factor.lastStep = step;
    return 'totp';
  }
  if (!/^[a-f0-9]{20}$/.test(code)) return null;
  const hash = recoveryHash(code, user.id, secret);
  const index = factor.recovery.findIndex(value => equal(value, hash));
  if (index < 0) return null;
  factor.recovery.splice(index, 1);
  return 'recovery';
}

export function mfaChallengeCookie(user, secret, options, now = Date.now()) {
  const payload = Buffer.from(JSON.stringify({ uid: user.id, version: user.mfa.version,
    nonce: crypto.randomBytes(16).toString('hex'), issued: now, expires: now + CHALLENGE_MS })).toString('base64url');
  const mac = crypto.createHmac('sha256', key(secret, 'mfa-oauth')).update(payload).digest('hex');
  return challengeCookie(`${payload}.${mac}`, options, CHALLENGE_MS / 1000);
}

function challengeCookie(value, options, age) {
  return `portal_mfa=${value}; Path=/api/login; HttpOnly; SameSite=Strict; Max-Age=${age}${options.secure ? '; Secure' : ''}`;
}

export function clearMfaChallenge(options) {
  return challengeCookie('', options, 0);
}

export function readMfaChallenge(value, secret, now = Date.now()) {
  if (typeof value !== 'string' || value.length > 1024) return null;
  const [payload, mac, extra] = value.split('.');
  if (!payload || !mac || extra !== undefined || !equal(mac, crypto.createHmac('sha256', key(secret, 'mfa-oauth')).update(payload).digest('hex'))) return null;
  const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  return data.issued <= now && data.expires > now ? data : null;
}

export function acceptMfaChallenge(user, challenge, input, secret, now = Date.now()) {
  if (!user.mfa || challenge.uid !== user.id || challenge.version !== user.mfa.version ||
    challenge.issued <= (user.sessionsRevokedAt || 0) || user.mfa.oauthChallenges[challenge.nonce]) return null;
  const method = consumeFactor(user, input, secret, now);
  if (!method) return null;
  user.mfa.oauthChallenges = Object.fromEntries(Object.entries(user.mfa.oauthChallenges).filter(([, until]) => until > now));
  user.mfa.oauthChallenges[challenge.nonce] = challenge.expires;
  return method;
}
