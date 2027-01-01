// TOTP MFA for dashboard accounts.
//
// The TOTP secret never rests in D1 in plain form. It is sealed with
// AES 256 GCM under a key derived from the MFA_ENCRYPTION_KEY Worker
// secret, with the account id as additional authenticated data, so a
// row copied to another account will not open. Recovery codes and
// login challenge tokens rest as SHA 256 hashes only.

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(text: string): Uint8Array | null {
  const clean = text.toUpperCase().replace(/[\s=-]/g, "");
  if (!clean || /[^A-Z2-7]/.test(clean)) return null;
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const char of clean) {
    value = (value << 5) | BASE32.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return new Uint8Array(out);
}

export function generateTotpSecret(): { bytes: Uint8Array; base32: string } {
  const bytes = new Uint8Array(20);
  crypto.getRandomValues(bytes);
  return { bytes, base32: base32Encode(bytes) };
}

export function otpauthUri(email: string, secretBase32: string): string {
  const label = encodeURIComponent(`Rizzbase Cloud:${email}`);
  const params = new URLSearchParams({
    secret: secretBase32,
    issuer: "Rizzbase Cloud",
    algorithm: "SHA1",
    digits: "6",
    period: "30",
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}

export async function totpCode(
  secret: Uint8Array,
  step: number
): Promise<string> {
  const counter = new Uint8Array(8);
  let remaining = BigInt(step);
  for (let i = 7; i >= 0; i--) {
    counter[i] = Number(remaining & 0xffn);
    remaining >>= 8n;
  }
  const key = await crypto.subtle.importKey(
    "raw", secret, { name: "HMAC", hash: "SHA-1" }, false, ["sign"]
  );
  const digest = new Uint8Array(
    await crypto.subtle.sign("HMAC", key, counter)
  );
  const offset = digest[digest.length - 1] & 0x0f;
  const binary =
    ((digest[offset] & 0x7f) << 24) |
    ((digest[offset + 1] & 0xff) << 16) |
    ((digest[offset + 2] & 0xff) << 8) |
    (digest[offset + 3] & 0xff);
  return String(binary % 1_000_000).padStart(6, "0");
}

// Returns the matched time step, or null. One step of clock drift is
// allowed each way. The caller stores the step and refuses any step
// at or below the last one used, so a code cannot be replayed.
export async function verifyTotp(
  secret: Uint8Array,
  code: string,
  nowMs = Date.now()
): Promise<number | null> {
  if (!/^\d{6}$/.test(code)) return null;
  const step = Math.floor(nowMs / 30_000);
  for (const candidate of [step, step - 1, step + 1]) {
    if (candidate < 0) continue;
    const expected = await totpCode(secret, candidate);
    let diff = 0;
    for (let i = 0; i < 6; i++) {
      diff |= expected.charCodeAt(i) ^ code.charCodeAt(i);
    }
    if (diff === 0) return candidate;
  }
  return null;
}

export function mfaConfigured(secret: string | undefined): boolean {
  return typeof secret === "string" && secret.trim().length >= 32;
}

async function sealingKey(secret: string): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret), "HKDF", false, ["deriveKey"]
  );
  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: new TextEncoder().encode("rizzbase-cloud-mfa-v1"),
      info: new TextEncoder().encode("totp-secret-sealing"),
    },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function base64ToBytes(text: string): Uint8Array {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export async function sealTotpSecret(
  encryptionSecret: string,
  userId: string,
  secretBytes: Uint8Array
): Promise<{ ciphertext: string; iv: string }> {
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const sealed = await crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv,
      additionalData: new TextEncoder().encode(userId),
    },
    await sealingKey(encryptionSecret),
    secretBytes
  );
  return {
    ciphertext: bytesToBase64(new Uint8Array(sealed)),
    iv: bytesToBase64(iv),
  };
}

export async function openTotpSecret(
  encryptionSecret: string,
  userId: string,
  ciphertext: string,
  iv: string
): Promise<Uint8Array | null> {
  try {
    const opened = await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: base64ToBytes(iv),
        additionalData: new TextEncoder().encode(userId),
      },
      await sealingKey(encryptionSecret),
      base64ToBytes(ciphertext)
    );
    return new Uint8Array(opened);
  } catch {
    return null;
  }
}

export function generateRecoveryCodes(count = 10): string[] {
  const codes: string[] = [];
  for (let i = 0; i < count; i++) {
    const bytes = new Uint8Array(10);
    crypto.getRandomValues(bytes);
    const raw = base32Encode(bytes);
    codes.push(`${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}-${raw.slice(12, 16)}`);
  }
  return codes;
}

export function cleanRecoveryCode(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const clean = value.toUpperCase().replace(/[\s-]/g, "");
  return /^[A-Z2-7]{16}$/.test(clean) ? clean : null;
}

export function cleanTotpCode(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const clean = value.replace(/\s/g, "");
  return /^\d{6}$/.test(clean) ? clean : null;
}
