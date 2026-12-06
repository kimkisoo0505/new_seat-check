const https = require('https');
const { URL } = require('url');
const { encrypt, encryptHex, decrypt, decryptHex } = require('./kisaSeed');

const BASE_URL = process.env.ATTEND_BASE_URL || 'https://attend.kyonggi.ac.kr/attend/';

const httpsAgent = new https.Agent({
  rejectUnauthorized: process.env.STRICT_TLS === 'true',
});

/**
 * Send an encrypted POST request (key=<KISA-SEED-Base64>) to the Kyonggi attend server.
 * Updates session.cookies from any Set-Cookie headers returned by the upstream server.
 */
function postEncrypted(endpoint, payloadObj, session, paramName = 'key', format = session?.encryptFormat || 'hex') {
  return new Promise((resolve, reject) => {
    const target = new URL(endpoint.replace(/^\//, ''), BASE_URL);
    const plainJson = JSON.stringify(payloadObj ?? {});
    const encrypted = format === 'base64' ? encrypt(plainJson) : encryptHex(plainJson);
    const body = `${encodeURIComponent(paramName)}=${encodeURIComponent(encrypted)}`;

    const cookieHeader = Array.from(session.cookies.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');

    const headers = {
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      'Content-Length': Buffer.byteLength(body),
      'User-Agent': 'androidv2.65',
    };
    if (cookieHeader) {
      headers.Cookie = cookieHeader;
    }

    const req = https.request(
      target,
      {
        method: 'POST',
        headers,
        agent: httpsAgent,
        timeout: 15000,
      },
      (res) => {
        const setCookies = res.headers['set-cookie'];
        if (Array.isArray(setCookies)) {
          for (const rawCookie of setCookies) {
            const pair = rawCookie.split(';')[0];
            const eqIdx = pair.indexOf('=');
            if (eqIdx > 0) {
              const name = pair.slice(0, eqIdx).trim();
              const val = pair.slice(eqIdx + 1).trim();
              session.cookies.set(name, val);
            }
          }
        }

        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8').trim();
          let decrypted = null;
          if (text && !text.startsWith('{') && !text.startsWith('[')) {
            if (/^[0-9a-fA-F]+$/.test(text) && text.length % 32 === 0) {
              try {
                decrypted = decryptHex(text);
              } catch {
                decrypted = null;
              }
            }
            if (!decrypted && /^[A-Za-z0-9+/=]+$/.test(text) && text.length >= 24) {
              try {
                decrypted = decrypt(text);
              } catch {
                decrypted = null;
              }
            }
          }
          let parsed = null;
          try {
            parsed = JSON.parse(decrypted ?? text);
          } catch {
            // Some legacy PHP endpoints may return plain text or HTML snippets
          }
          resolve({
            status: res.statusCode,
            raw: text,
            decrypted,
            data: parsed,
          });
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error('Upstream request timed out'));
    });
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

module.exports = {
  BASE_URL,
  postEncrypted,
};
