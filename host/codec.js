/**
 * Session share package codec.
 *
 * Container layout:
 *   - plaintext: "DSHCS1P" + gzip(JSON)
 *   - encrypted: "DSHCS1E" + salt(16) + iv(12) + tag(16) + AES-256-GCM(gzip(JSON))
 */
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto'
import { gzipSync, gunzipSync } from 'node:zlib'

export const PACKAGE_FORMAT = 'dsh-cloud-sync'
export const PACKAGE_VERSION = 1
const MAGIC_PLAIN = Buffer.from('DSHCS1P', 'ascii')
const MAGIC_ENC = Buffer.from('DSHCS1E', 'ascii')
const SALT_LEN = 16
const IV_LEN = 12
const TAG_LEN = 16
const HEADER_LEN = 7 + SALT_LEN + IV_LEN + TAG_LEN

/** @param {string} passphrase */
function deriveKey(passphrase, salt) {
  return scryptSync(passphrase, salt, 32, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 })
}

/**
 * @param {object} pkg
 * @param {string} [passphrase]
 * @returns {Buffer}
 */
export function encodePackage(pkg, passphrase) {
  const json = Buffer.from(JSON.stringify(pkg), 'utf8')
  const gz = gzipSync(json, { level: 6 })
  if (!passphrase) return Buffer.concat([MAGIC_PLAIN, gz])
  const salt = randomBytes(SALT_LEN)
  const iv = randomBytes(IV_LEN)
  const key = deriveKey(passphrase, salt)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const ciphertext = Buffer.concat([cipher.update(gz), cipher.final()])
  const tag = cipher.getAuthTag()
  return Buffer.concat([MAGIC_ENC, salt, iv, tag, ciphertext])
}

/**
 * @param {Buffer} buffer
 * @param {string} [passphrase]
 * @returns {object}
 */
export function decodePackage(buffer, passphrase) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 8) throw new Error('云端会话包不完整')
  const magic = buffer.subarray(0, 7)
  let gz
  if (magic.equals(MAGIC_PLAIN)) {
    gz = buffer.subarray(7)
  } else if (magic.equals(MAGIC_ENC)) {
    if (!passphrase) throw new Error('该云端会话包已加密，请先填写正确的加密口令')
    if (buffer.length < HEADER_LEN) throw new Error('加密的云端会话包不完整')
    const salt = buffer.subarray(7, 7 + SALT_LEN)
    const iv = buffer.subarray(7 + SALT_LEN, 7 + SALT_LEN + IV_LEN)
    const tag = buffer.subarray(7 + SALT_LEN + IV_LEN, HEADER_LEN)
    const ciphertext = buffer.subarray(HEADER_LEN)
    try {
      const key = deriveKey(passphrase, salt)
      const decipher = createDecipheriv('aes-256-gcm', key, iv)
      decipher.setAuthTag(tag)
      gz = Buffer.concat([decipher.update(ciphertext), decipher.final()])
    } catch {
      throw new Error('加密口令不正确，无法解密该云端会话包')
    }
  } else {
    throw new Error('不是受支持的 DSH 云端会话包')
  }
  let parsed
  try {
    parsed = JSON.parse(gunzipSync(gz).toString('utf8'))
  } catch {
    throw new Error('云端会话包已损坏或版本不兼容')
  }
  if (!parsed || typeof parsed !== 'object' || parsed.format !== PACKAGE_FORMAT) {
    throw new Error('不是受支持的 DSH 云端会话包')
  }
  if (parsed.version !== PACKAGE_VERSION) {
    throw new Error(`云端会话包版本 ${String(parsed.version)} 不受支持（当前支持 ${PACKAGE_VERSION}）`)
  }
  return parsed
}

export function isEncryptedContainer(buffer) {
  return Buffer.isBuffer(buffer) && buffer.length >= 7 && buffer.subarray(0, 7).equals(MAGIC_ENC)
}
