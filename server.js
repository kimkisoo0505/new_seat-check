const crypto = require('crypto');
const https = require('https');
const path = require('path');
const express = require('express');
const { postEncrypted, BASE_URL } = require('./src/attendClient');

const app = express();
const PORT = Number(process.env.PORT) || 3000;

// In-memory session store: sessionId -> { cookies: Map, user: object | null }
const sessions = new Map();

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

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

function getOrCreateSession(req, res) {
  const cookies = parseCookies(req.headers.cookie);
  let sid = cookies.kg_session;
  if (!sid || !sessions.has(sid)) {
    sid = crypto.randomBytes(24).toString('hex');
    sessions.set(sid, {
      cookies: new Map(),
      user: null,
      deviceId: `web-${crypto.randomBytes(6).toString('hex')}`,
    });
    res.setHeader('Set-Cookie', `kg_session=${sid}; Path=/; HttpOnly; SameSite=Lax`);
  }
  return sessions.get(sid);
}

function formatYmd(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}${m}${d}`;
}

function formatYmdHms(date = new Date()) {
  const ymd = formatYmd(date);
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  return `${ymd}${hh}${mm}${ss}`;
}

app.get('/api/session', (req, res) => {
  const session = getOrCreateSession(req, res);
  res.json({
    loggedIn: Boolean(session.user),
    user: session.user,
    upstream: BASE_URL,
  });
});

function javaUrlEncode(str) {
  return encodeURIComponent(String(str))
    .replace(/%20/g, '+')
    .replace(/[!'()~]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
}

app.post('/api/login', async (req, res) => {
  const session = getOrCreateSession(req, res);
  const { userId, password } = req.body || {};

  if (!userId || !password) {
    return res.status(400).json({ ok: false, error: '학번(아이디)과 비밀번호를 입력해 주세요.' });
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
    let result = await postEncrypted('rb_login.php', payload, session, 'key', 'hex');
    let data = result.data;
    let rawStr = result.decrypted || result.raw || '';
    let xmsg = data && typeof data === 'object' ? data.xidedu?.xmsg : null;

    if (result.status < 400 && xmsg !== 'Ok') {
      const b64Result = await postEncrypted('rb_login.php', payload, session, 'key', 'base64');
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

    // Check common failure markers observed in loginActivity / C1
    const isFailure =
      ['NoIdPass', 'NoUser', 'NoLogin', 'ParamError'].includes(xmsg) ||
      (xmsg && xmsg !== 'Ok') ||
      (!data && (rawStr.includes('NoIdPass') || rawStr.includes('NoUser') || rawStr === ''));

    if (result.status >= 400 || isFailure) {
      return res.status(401).json({
        ok: false,
        error: `로그인 실패 (${xmsg || '아이디/비밀번호를 확인해 주세요'})`,
        upstream: result,
      });
    }

    session.encryptFormat = usedFormat;
    session.credentials = {
      duser_id: cleanUserId,
      duser_pw: javaUrlEncode(String(password)),
    };
    session.user = {
      duser_id: cleanUserId,
      profile: data || { raw: rawStr },
    };

    res.json({
      ok: true,
      user: session.user,
      upstream: result,
    });
  } catch (err) {
    res.status(502).json({
      ok: false,
      error: `학교 서버(${BASE_URL}) 연결 실패: ${err.message}`,
    });
  }
});

app.post('/api/logout', (req, res) => {
  const cookies = parseCookies(req.headers.cookie);
  if (cookies.kg_session) {
    sessions.delete(cookies.kg_session);
  }
  res.setHeader('Set-Cookie', 'kg_session=; Path=/; HttpOnly; Max-Age=0');
  res.json({ ok: true });
});

app.post('/api/schedule', async (req, res) => {
  const session = getOrCreateSession(req, res);
  if (!session.user) {
    return res.status(401).json({ ok: false, error: '로그인이 필요합니다.' });
  }

  try {
    const today = formatYmd();
    const startDate = String(req.body?.startDate || today).replace(/-/g, '');
    const endDate = String(req.body?.endDate || today).replace(/-/g, '');

    const result = await postEncrypted(
      'e_au_new/e_get_attend2_schedule',
      { start_date: startDate, end_date: endDate },
      session
    );

    res.json({ ok: true, upstream: result });
  } catch (err) {
    res.status(502).json({ ok: false, error: err.message });
  }
});

app.post('/api/attend-kinds', async (req, res) => {
  const session = getOrCreateSession(req, res);
  if (!session.user) {
    return res.status(401).json({ ok: false, error: '로그인이 필요합니다.' });
  }

  try {
    const result = await postEncrypted('e_c_new/my_attend_kind_all', {}, session);
    res.json({ ok: true, upstream: result });
  } catch (err) {
    res.status(502).json({ ok: false, error: err.message });
  }
});

app.post('/api/today-detail', async (req, res) => {
  const session = getOrCreateSession(req, res);
  if (!session.user) {
    return res.status(401).json({ ok: false, error: '로그인이 필요합니다.' });
  }

  try {
    const result = await postEncrypted('today_week_attend_detail', req.body || {}, session);
    res.json({ ok: true, upstream: result });
  } catch (err) {
    res.status(502).json({ ok: false, error: err.message });
  }
});

app.post('/api/seat-check', async (req, res) => {
  const session = getOrCreateSession(req, res);
  if (!session.user) {
    return res.status(401).json({ ok: false, error: '로그인이 필요합니다.' });
  }

  const drno = req.body?.drno;
  if (!drno) {
    return res.status(400).json({ ok: false, error: '강의실/강의 번호(drno)가 필요합니다.' });
  }

  try {
    const result = await postEncrypted('classhk', { drno: String(drno) }, session);
    res.json({ ok: true, upstream: result });
  } catch (err) {
    res.status(502).json({ ok: false, error: err.message });
  }
});

app.post('/api/class-time', async (req, res) => {
  const session = getOrCreateSession(req, res);
  if (!session.user) {
    return res.status(401).json({ ok: false, error: '로그인이 필요합니다.' });
  }

  const dclass = req.body?.dclass;
  if (!dclass) {
    return res.status(400).json({ ok: false, error: '강의 코드(dclass)가 필요합니다.' });
  }

  try {
    const result = await postEncrypted('classtime', { dclass: String(dclass) }, session);
    res.json({ ok: true, upstream: result });
  } catch (err) {
    res.status(502).json({ ok: false, error: err.message });
  }
});

app.post('/api/attend-submit', async (req, res) => {
  const session = getOrCreateSession(req, res);
  if (!session.user) {
    return res.status(401).json({ ok: false, error: '로그인이 필요합니다.' });
  }

  const {
    sugang_week_info_num,
    sugang_attend_kind = '2',
    at_si = 'KGU',
    at_wh = '',
    method = 'TEXT',
    sugang_student_id,
  } = req.body || {};

  if (!sugang_week_info_num) {
    return res.status(400).json({ ok: false, error: '주차 정보 번호(sugang_week_info_num)가 필요합니다.' });
  }

  try {
    const payload = {
      sugang_student_id: String(sugang_student_id || session.user.duser_id),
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

    const result = await postEncrypted('stuchk', payload, session, 'stuchk');
    res.json({ ok: true, upstream: result });
  } catch (err) {
    res.status(502).json({ ok: false, error: err.message });
  }
});

app.post('/api/student-card', async (req, res) => {
  const session = getOrCreateSession(req, res);
  if (!session.user) {
    return res.status(401).json({ ok: false, error: '로그인이 필요합니다.' });
  }

  try {
    const payload = {
      duser_id: session.user.duser_id,
      duser_pw: session.credentials?.duser_pw || '',
    };
    const result = await postEncrypted('e_p_new/kgu_cardkey', payload, session, 'key');
    res.json({ ok: true, upstream: result });
  } catch (err) {
    res.status(502).json({ ok: false, error: err.message });
  }
});

function fetchPhotoBuffer(url, method = 'POST', redirectsLeft = 3) {
  return new Promise((resolve, reject) => {
    const req = https.request(
      url,
      {
        method,
        rejectUnauthorized: false,
        timeout: 10000,
        headers: method === 'POST' ? { 'Content-Length': '0' } : {},
      },
      (res) => {
        if (
          [301, 302, 303, 307, 308].includes(res.statusCode) &&
          res.headers.location &&
          redirectsLeft > 0
        ) {
          res.resume();
          const nextUrl = new URL(res.headers.location, url).toString();
          return fetchPhotoBuffer(nextUrl, 'GET', redirectsLeft - 1).then(resolve, reject);
        }

        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            statusCode: res.statusCode || 500,
            contentType: res.headers['content-type'] || '',
            body: Buffer.concat(chunks),
          });
        });
      },
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end();
  });
}

function isImagePayload(contentType, buf) {
  if (!buf || buf.length < 16) return false;
  if (contentType.startsWith('image/')) return true;
  // JPEG (FF D8 FF), PNG (89 50 4E 47), GIF (47 49 46 38)
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return true;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return true;
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) return true;
  return false;
}

app.get('/api/student-photo', async (req, res) => {
  const session = getOrCreateSession(req, res);
  if (!session.user) {
    return res.status(401).end();
  }

  const userId = encodeURIComponent(session.user.duser_id);
  const photoUrl = `https://push.kyonggi.ac.kr/xidps/de_p_kgu_image?user_id=${userId}`;

  try {
    let result = await fetchPhotoBuffer(photoUrl, 'POST');
    if (result.statusCode !== 200 || !isImagePayload(result.contentType, result.body)) {
      const getResult = await fetchPhotoBuffer(photoUrl, 'GET');
      if (getResult.statusCode === 200 && isImagePayload(getResult.contentType, getResult.body)) {
        result = getResult;
      }
    }

    if (result.statusCode !== 200 || !isImagePayload(result.contentType, result.body)) {
      console.log(
        `[student-photo] status=${result.statusCode}, type=${result.contentType}, len=${result.body.length}`,
      );
      return res.status(404).end();
    }

    const outType = result.contentType.startsWith('image/') ? result.contentType : 'image/jpeg';
    res.setHeader('Content-Type', outType);
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.send(result.body);
  } catch (err) {
    console.log(`[student-photo] error: ${err.message}`);
    if (!res.headersSent) res.status(502).end();
  }
});

app.listen(PORT, () => {
  console.log(`Kyonggi Attend Web Server running at http://localhost:${PORT}`);
  console.log(`Upstream server: ${BASE_URL}`);
});
