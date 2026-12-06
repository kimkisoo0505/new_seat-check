const { encrypt, encryptHex, decrypt, decryptHex } = require('./kisaSeed');

const DEFAULT_BASE_URL = 'https://attend.kyonggi.ac.kr/attend/';
const COOKIE_NAME = 'kg_session';

function getKstDate(date = new Date()) {
  return new Date(date.getTime() + 9 * 60 * 60 * 1000);
}

function formatYmd(date = new Date()) {
  const kst = getKstDate(date);
  const y = kst.getUTCFullYear();
  const m = String(kst.getUTCMonth() + 1).padStart(2, '0');
  const d = String(kst.getUTCDate()).padStart(2, '0');
  return `${y}${m}${d}`;
}

function formatYmdHms(date = new Date()) {
  const kst = getKstDate(date);
  const y = kst.getUTCFullYear();
  const m = String(kst.getUTCMonth() + 1).padStart(2, '0');
  const d = String(kst.getUTCDate()).padStart(2, '0');
  const hh = String(kst.getUTCHours()).padStart(2, '0');
  const mm = String(kst.getUTCMinutes()).padStart(2, '0');
  const ss = String(kst.getUTCSeconds()).padStart(2, '0');
  return `${y}${m}${d}${hh}${mm}${ss}`;
}

function javaUrlEncode(str) {
  return encodeURIComponent(String(str))
    .replace(/%20/g, '+')
    .replace(/[!'()~]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
}

function parseCookies(cookieHeader = '') {
  const out = {};
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return out;
}

function randomHex(byteLen) {
  const bytes = new Uint8Array(byteLen);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function toBase64Url(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(str) {
  const pad = str.length % 4 === 0 ? '' : '='.repeat(4 - (str.length % 4));
  const b64 = str.replace(/-/g, '+').replace(/_/g, '/') + pad;
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

async function getSessionKey(secret) {
  const raw = new TextEncoder().encode(secret || 'kyonggi-attend-web-default-session-secret');
  const hash = await crypto.subtle.digest('SHA-256', raw);
  return crypto.subtle.importKey('raw', hash, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

async function encryptSession(sessionObj, secret) {
  const key = await getSessionKey(secret);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new TextEncoder().encode(JSON.stringify(sessionObj));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, data));
  const combined = new Uint8Array(iv.length + ct.length);
  combined.set(iv, 0);
  combined.set(ct, iv.length);
  return toBase64Url(combined);
}

async function decryptSession(token, secret) {
  try {
    const combined = fromBase64Url(token);
    if (combined.length <= 12) return null;
    const iv = combined.subarray(0, 12);
    const ct = combined.subarray(12);
    const key = await getSessionKey(secret);
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ct);
    return JSON.parse(new TextDecoder().decode(pt));
  } catch {
    return null;
  }
}

function createEmptySession() {
  return {
    cookies: {},
    duser_id: null,
    duser_pw: null,
    deviceId: `web-${randomHex(6)}`,
    encryptFormat: 'hex',
    xuser: null,
    rollbooksang: null,
  };
}

async function loadSession(request, env) {
  const cookies = parseCookies(request.headers.get('cookie') || '');
  const token = cookies[COOKIE_NAME];
  if (!token) return { session: createEmptySession(), isNew: true };
  const parsed = await decryptSession(token, env.SESSION_SECRET);
  if (!parsed || typeof parsed !== 'object') {
    return { session: createEmptySession(), isNew: true };
  }
  return {
    session: {
      cookies: parsed.cookies || {},
      duser_id: parsed.duser_id || null,
      duser_pw: parsed.duser_pw || null,
      deviceId: parsed.deviceId || `web-${randomHex(6)}`,
      encryptFormat: parsed.encryptFormat || 'hex',
      xuser: parsed.xuser || null,
      rollbooksang: parsed.rollbooksang || null,
    },
    isNew: false,
  };
}

async function makeSessionCookieHeader(session, requestUrl, env, clear = false) {
  const secure = requestUrl.protocol === 'https:' ? '; Secure' : '';
  if (clear) {
    return `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`;
  }
  const token = await encryptSession(session, env.SESSION_SECRET);
  return `${COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400${secure}`;
}

function collectSetCookies(headers, cookieMap) {
  let list = [];
  if (typeof headers.getSetCookie === 'function') {
    list = headers.getSetCookie();
  } else {
    const single = headers.get('set-cookie');
    if (single) list = [single];
  }
  for (const rawCookie of list) {
    const pair = rawCookie.split(';')[0];
    const eqIdx = pair.indexOf('=');
    if (eqIdx > 0) {
      const name = pair.slice(0, eqIdx).trim();
      const val = pair.slice(eqIdx + 1).trim();
      cookieMap[name] = val;
    }
  }
}

async function postEncrypted(endpoint, payloadObj, session, env, paramName = 'key', format = session.encryptFormat || 'hex') {
  const baseUrl = env.ATTEND_BASE_URL || DEFAULT_BASE_URL;
  const target = new URL(endpoint.replace(/^\//, ''), baseUrl);
  const plainJson = JSON.stringify(payloadObj ?? {});
  const encrypted = format === 'base64' ? encrypt(plainJson) : encryptHex(plainJson);
  const body = `${encodeURIComponent(paramName)}=${encodeURIComponent(encrypted)}`;

  const cookieHeader = Object.entries(session.cookies || {})
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');

  const headers = {
    'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
    'User-Agent': 'androidv2.65',
  };
  if (cookieHeader) {
    headers.Cookie = cookieHeader;
  }

  const res = await fetch(target.toString(), {
    method: 'POST',
    headers,
    body,
  });

  collectSetCookies(res.headers, session.cookies);

  const text = (await res.text()).trim();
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

  return {
    status: res.status,
    raw: text,
    decrypted,
    data: parsed,
  };
}

function isImagePayload(contentType, buf) {
  if (!buf || buf.length < 16) return false;
  if (contentType.startsWith('image/')) return true;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return true;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return true;
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) return true;
  return false;
}

function jsonResponse(payload, status = 200, setCookie = null) {
  const headers = { 'Content-Type': 'application/json; charset=utf-8' };
  if (setCookie) headers['Set-Cookie'] = setCookie;
  return new Response(JSON.stringify(payload), { status, headers });
}

async function readJsonBody(request) {
  try {
    return await request.json();
  } catch {
    return {};
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) {
      return env.ASSETS.fetch(request);
    }

    const baseUrl = env.ATTEND_BASE_URL || DEFAULT_BASE_URL;
    const { session } = await loadSession(request, env);

    if (url.pathname === '/api/session' && request.method === 'GET') {
      const user = session.duser_id
        ? {
            duser_id: session.duser_id,
            profile: {
              xuser: session.xuser,
              rollbooksang: session.rollbooksang,
            },
          }
        : null;
      return jsonResponse({ loggedIn: Boolean(user), user, upstream: baseUrl });
    }

    if (url.pathname === '/api/logout' && request.method === 'POST') {
      const clearCookie = await makeSessionCookieHeader(session, url, env, true);
      return jsonResponse({ ok: true }, 200, clearCookie);
    }

    if (url.pathname === '/api/login' && request.method === 'POST') {
      const { userId, password } = await readJsonBody(request);
      if (!userId || !password) {
        return jsonResponse({ ok: false, error: '학번(아이디)과 비밀번호를 입력해 주세요.' }, 400);
      }

      try {
        const cleanUserId = String(userId).replace(/\s+/g, '').replace(/"/g, '');
        const payload = {
          duser_id: cleanUserId,
          duser_pw: javaUrlEncode(String(password)),
          device_id: session.deviceId,
          device_gubun: 'Android',
          mac_id: 'Android',
          receive: '2.04-SM-S918N-14',
          mac_name: javaUrlEncode(cleanUserId),
        };

        let usedFormat = 'hex';
        let result = await postEncrypted('rb_login.php', payload, session, env, 'key', 'hex');
        let data = result.data;
        let rawStr = result.decrypted || result.raw || '';
        let xmsg = data && typeof data === 'object' ? data.xidedu?.xmsg : null;

        if (result.status < 400 && xmsg !== 'Ok') {
          const b64Result = await postEncrypted('rb_login.php', payload, session, env, 'key', 'base64');
          const b64Data = b64Result.data;
          const b64Xmsg = b64Data && typeof b64Data === 'object' ? b64Data.xidedu?.xmsg : null;
          if (b64Xmsg === 'Ok') {
            usedFormat = 'base64';
            result = b64Result;
            data = b64Data;
            rawStr = b64Result.decrypted || b64Result.raw || '';
            xmsg = b64Xmsg;
          }
        }

        const isFailure =
          ['NoIdPass', 'NoUser', 'NoLogin', 'ParamError'].includes(xmsg) ||
          (xmsg && xmsg !== 'Ok') ||
          (!data && (rawStr.includes('NoIdPass') || rawStr.includes('NoUser') || rawStr === ''));

        if (result.status >= 400 || isFailure) {
          return jsonResponse(
            {
              ok: false,
              error: `로그인 실패 (${xmsg || '아이디/비밀번호를 확인해 주세요'})`,
              upstream: result,
            },
            401,
          );
        }

        session.encryptFormat = usedFormat;
        session.duser_id = cleanUserId;
        session.duser_pw = javaUrlEncode(String(password));
        session.xuser = data?.xuser || null;
        session.rollbooksang = data?.rollbooksang || null;

        const user = {
          duser_id: cleanUserId,
          profile: data || { raw: rawStr },
        };
        const setCookie = await makeSessionCookieHeader(session, url, env);
        return jsonResponse({ ok: true, user, upstream: result }, 200, setCookie);
      } catch (err) {
        return jsonResponse({ ok: false, error: `학교 서버(${baseUrl}) 연결 실패: ${err.message}` }, 502);
      }
    }

    if (!session.duser_id) {
      return jsonResponse({ ok: false, error: '로그인이 필요합니다.' }, 401);
    }

    if (url.pathname === '/api/student-photo' && request.method === 'GET') {
      const userId = encodeURIComponent(session.duser_id);
      const photoUrl = `https://push.kyonggi.ac.kr/xidps/de_p_kgu_image?user_id=${userId}`;
      try {
        let res = await fetch(photoUrl, { method: 'POST', redirect: 'follow' });
        let buf = new Uint8Array(await res.arrayBuffer());
        let contentType = res.headers.get('content-type') || '';

        if (res.status !== 200 || !isImagePayload(contentType, buf)) {
          res = await fetch(photoUrl, { method: 'GET', redirect: 'follow' });
          buf = new Uint8Array(await res.arrayBuffer());
          contentType = res.headers.get('content-type') || '';
        }

        if (res.status !== 200 || !isImagePayload(contentType, buf)) {
          return new Response(null, { status: 404 });
        }

        return new Response(buf, {
          status: 200,
          headers: {
            'Content-Type': contentType.startsWith('image/') ? contentType : 'image/jpeg',
            'Cache-Control': 'private, max-age=300',
          },
        });
      } catch {
        return new Response(null, { status: 502 });
      }
    }

    if (request.method !== 'POST') {
      return jsonResponse({ ok: false, error: 'Method Not Allowed' }, 405);
    }

    try {
      const body = await readJsonBody(request);
      let result;

      if (url.pathname === '/api/schedule') {
        const startDate = (body.startDate || formatYmd()).replace(/-/g, '');
        const endDate = (body.endDate || formatYmd()).replace(/-/g, '');
        result = await postEncrypted('e_au_new/e_get_attend2_schedule', { startDate, endDate }, session, env);
      } else if (url.pathname === '/api/attend-kinds') {
        result = await postEncrypted('attendkind', {}, session, env);
      } else if (url.pathname === '/api/today-detail') {
        if (!body.sugang_week_info_num) {
          return jsonResponse({ ok: false, error: 'sugang_week_info_num 값이 필요합니다.' }, 400);
        }
        result = await postEncrypted(
          'today_week_attend_detail',
          { sugang_week_info_num: String(body.sugang_week_info_num) },
          session,
          env,
        );
      } else if (url.pathname === '/api/seat-check') {
        if (!body.drno) {
          return jsonResponse({ ok: false, error: '강의/강의실 번호(drno)를 입력해 주세요.' }, 400);
        }
        result = await postEncrypted('classhk', { drno: String(body.drno) }, session, env);
      } else if (url.pathname === '/api/class-time') {
        if (!body.dclass) {
          return jsonResponse({ ok: false, error: '강의 코드(dclass)가 필요합니다.' }, 400);
        }
        result = await postEncrypted('classtime', { dclass: String(body.dclass) }, session, env);
      } else if (url.pathname === '/api/attend-submit') {
        const {
          sugang_week_info_num,
          sugang_attend_kind = '2',
          at_si = 'KGU',
          at_wh = '',
          method = 'TEXT',
          sugang_student_id,
        } = body;
        if (!sugang_week_info_num) {
          return jsonResponse({ ok: false, error: '주차 정보 번호(sugang_week_info_num)가 필요합니다.' }, 400);
        }
        const payload = {
          sugang_student_id: String(sugang_student_id || session.duser_id),
          device_id: session.deviceId,
          attendResultList: [
            {
              sugang_week_info_num: String(sugang_week_info_num),
              sugang_attend_kind: String(sugang_attend_kind),
            },
          ],
          attendMethod: {
            at_si: String(at_si),
            at_wh: String(at_wh),
            ph_time: formatYmdHms(),
            method: String(method),
          },
        };
        result = await postEncrypted('stuchk', payload, session, env, 'stuchk');
      } else if (url.pathname === '/api/student-card') {
        result = await postEncrypted(
          'e_p_new/kgu_cardkey',
          { duser_id: session.duser_id, duser_pw: session.duser_pw || '' },
          session,
          env,
          'key',
        );
      } else {
        return jsonResponse({ ok: false, error: 'Not Found' }, 404);
      }

      const setCookie = await makeSessionCookieHeader(session, url, env);
      return jsonResponse({ ok: true, upstream: result }, 200, setCookie);
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message }, 502);
    }
  },
};
