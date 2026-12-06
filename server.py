#!/usr/bin/env python3
"""Python 3 KISA SEED proxy server & static web UI host for Kyonggi attendance/seat check."""

import http.cookiejar
import json
import mimetypes
import os
import secrets
import ssl
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime
from http import cookies
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from src.kisa_seed import decrypt_hex, encrypt

BASE_URL = os.environ.get('ATTEND_BASE_URL', 'https://attend.kyonggi.ac.kr/attend/')
PORT = int(os.environ.get('PORT', '3000'))
PUBLIC_DIR = Path(__file__).resolve().parent / 'public'

# In-memory session store: session_id -> dict(opener, user, device_id)
SESSIONS: dict[str, dict] = {}


def _create_ssl_context() -> ssl.SSLContext:
    if os.environ.get('STRICT_TLS', '').lower() == 'true':
        return ssl.create_default_context()
    ctx = ssl.create_default_context()
    ctx.check_hostname = False
    ctx.verify_mode = ssl.CERT_NONE
    return ctx


SSL_CTX = _create_ssl_context()


def post_encrypted(endpoint: str, payload: dict, session: dict, param_name: str = 'key') -> dict:
    url = urllib.parse.urljoin(BASE_URL, endpoint.lstrip('/'))
    plain_json = json.dumps(payload or {}, ensure_ascii=False, separators=(',', ':'))
    encrypted = encrypt(plain_json)
    body = urllib.parse.urlencode({param_name: encrypted}).encode('utf-8')

    req = urllib.request.Request(
        url,
        data=body,
        method='POST',
        headers={
            'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
            'User-Agent': 'androidv2.65',
        },
    )

    try:
        with session['opener'].open(req, timeout=15) as resp:
            raw_text = resp.read().decode('utf-8', errors='replace').strip()
            status = resp.status
    except urllib.error.HTTPError as e:
        raw_text = e.read().decode('utf-8', errors='replace').strip()
        status = e.code

    decrypted_text = None
    if raw_text and all(c in '0123456789abcdefABCDEF' for c in raw_text) and len(raw_text) % 32 == 0:
        try:
            decrypted_text = decrypt_hex(raw_text)
        except Exception:
            decrypted_text = None

    parsed = None
    target_text = decrypted_text if decrypted_text is not None else raw_text
    try:
        parsed = json.loads(target_text)
    except json.JSONDecodeError:
        pass

    return {'status': status, 'raw': raw_text, 'decrypted': decrypted_text, 'data': parsed}


class AttendHandler(BaseHTTPRequestHandler):
    server_version = 'KyonggiAttendPython/1.0'

    def log_message(self, format: str, *args) -> None:
        print(f'[{datetime.now().strftime("%H:%M:%S")}] {self.address_string()} - {format % args}')

    def _get_or_create_session(self) -> tuple[dict, str | None]:
        cookie_header = self.headers.get('Cookie', '')
        jar = cookies.SimpleCookie()
        jar.load(cookie_header)
        sid = jar['kg_session'].value if 'kg_session' in jar else None

        if not sid or sid not in SESSIONS:
            sid = secrets.token_hex(24)
            cj = http.cookiejar.CookieJar()
            opener = urllib.request.build_opener(
                urllib.request.HTTPCookieProcessor(cj),
                urllib.request.HTTPSHandler(context=SSL_CTX),
            )
            SESSIONS[sid] = {
                'opener': opener,
                'user': None,
                'device_id': f'web-{secrets.token_hex(6)}',
            }
            return SESSIONS[sid], f'kg_session={sid}; Path=/; HttpOnly; SameSite=Lax'

        return SESSIONS[sid], None

    def _read_json(self) -> dict:
        length = int(self.headers.get('Content-Length', '0') or '0')
        if length <= 0:
            return {}
        raw = self.rfile.read(length).decode('utf-8', errors='replace')
        try:
            return json.loads(raw)
        except json.JSONDecodeError:
            return {}

    def _send_json(self, status: int, payload: dict, set_cookie: str | None = None) -> None:
        data = json.dumps(payload, ensure_ascii=False).encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(data)))
        if set_cookie:
            self.send_header('Set-Cookie', set_cookie)
        self.end_headers()
        self.wfile.write(data)

    def _serve_static(self, req_path: str) -> None:
        rel = 'index.html' if req_path in ('', '/') else req_path.lstrip('/')
        target = (PUBLIC_DIR / rel).resolve()
        if not str(target).startswith(str(PUBLIC_DIR)) or not target.is_file():
            self.send_error(404, 'Not Found')
            return

        ctype, _ = mimetypes.guess_type(str(target))
        content = target.read_bytes()
        self.send_response(200)
        self.send_header('Content-Type', f'{ctype or "application/octet-stream"}; charset=utf-8')
        self.send_header('Content-Length', str(len(content)))
        self.end_headers()
        self.wfile.write(content)

    def do_GET(self) -> None:
        path = urllib.parse.urlparse(self.path).path
        if path == '/api/session':
            session, set_cookie = self._get_or_create_session()
            self._send_json(
                200,
                {
                    'loggedIn': bool(session['user']),
                    'user': session['user'],
                    'upstream': BASE_URL,
                },
                set_cookie,
            )
            return
        self._serve_static(path)

    def do_POST(self) -> None:
        path = urllib.parse.urlparse(self.path).path
        session, set_cookie = self._get_or_create_session()
        body = self._read_json()

        if path == '/api/login':
            user_id = str(body.get('userId') or '').strip()
            password = str(body.get('password') or '')
            if not user_id or not password:
                self._send_json(400, {'ok': False, 'error': '학번(아이디)과 비밀번호를 입력해 주세요.'}, set_cookie)
                return

            try:
                result = post_encrypted(
                    'rb_login.php',
                    {
                        'mode': 'login',
                        'duser_id': user_id,
                        'duser_pw': password,
                        'device_gubun': 'pc',
                        'device_id': session['device_id'],
                        'mac_id': '02:00:00:00:00:00',
                        'mac_name': 'WebBrowser',
                        'receive': 'pc',
                    },
                    session,
                )
                raw_str = result['raw'] or ''
                data = result['data']
                xmsg = (data.get('xidedu') or {}).get('xmsg') if isinstance(data, dict) else None
                is_failure = (
                    xmsg in ('NoIdPass', 'NoUser', 'NoLogin', 'ParamError')
                    or (not data and ('NoIdPass' in raw_str or 'NoUser' in raw_str or raw_str == ''))
                )
                if result['status'] >= 400 or is_failure:
                    self._send_json(
                        401,
                        {
                            'ok': False,
                            'error': f'로그인 실패 ({xmsg or "아이디/비밀번호를 확인해 주세요"})',
                            'upstream': result,
                        },
                        set_cookie,
                    )
                    return

                session['user'] = {'duser_id': user_id, 'profile': result['data'] or {'raw': raw_str}}
                self._send_json(200, {'ok': True, 'user': session['user'], 'upstream': result}, set_cookie)
            except Exception as exc:
                self._send_json(502, {'ok': False, 'error': f'학교 서버({BASE_URL}) 연결 실패: {exc}'}, set_cookie)
            return

        if path == '/api/logout':
            cookie_header = self.headers.get('Cookie', '')
            jar = cookies.SimpleCookie()
            jar.load(cookie_header)
            if 'kg_session' in jar:
                SESSIONS.pop(jar['kg_session'].value, None)
            self._send_json(200, {'ok': True}, 'kg_session=; Path=/; HttpOnly; Max-Age=0')
            return

        if not session['user']:
            self._send_json(401, {'ok': False, 'error': '로그인이 필요합니다.'}, set_cookie)
            return

        try:
            if path == '/api/schedule':
                today = datetime.now().strftime('%Y%m%d')
                start_date = str(body.get('startDate') or today).replace('-', '')
                end_date = str(body.get('endDate') or today).replace('-', '')
                result = post_encrypted(
                    'e_au_new/e_get_attend2_schedule',
                    {'start_date': start_date, 'end_date': end_date},
                    session,
                )
                self._send_json(200, {'ok': True, 'upstream': result}, set_cookie)
                return

            if path == '/api/attend-kinds':
                result = post_encrypted('e_c_new/my_attend_kind_all', {}, session)
                self._send_json(200, {'ok': True, 'upstream': result}, set_cookie)
                return

            if path == '/api/today-detail':
                result = post_encrypted('today_week_attend_detail', body, session)
                self._send_json(200, {'ok': True, 'upstream': result}, set_cookie)
                return

            if path == '/api/seat-check':
                drno = body.get('drno')
                if not drno:
                    self._send_json(400, {'ok': False, 'error': '강의/강의실 번호(drno)가 필요합니다.'}, set_cookie)
                    return
                result = post_encrypted(
                    'nos/absentstudentcheck',
                    {'duser_id': body.get('duser_id') or session['user']['duser_id'], 'drno': str(drno)},
                    session,
                )
                self._send_json(200, {'ok': True, 'upstream': result}, set_cookie)
                return

            if path == '/api/attend-submit':
                week_num = body.get('sugang_week_info_num')
                if not week_num:
                    self._send_json(400, {'ok': False, 'error': '주차 정보 번호(sugang_week_info_num)가 필요합니다.'}, set_cookie)
                    return
                result = post_encrypted(
                    'stuchk',
                    {
                        'attendResultList': [
                            {
                                'sugang_week_info_num': str(week_num),
                                'sugang_attend_kind': str(body.get('sugang_attend_kind', '2')),
                            }
                        ],
                        'attendMethod': {
                            'at_si': str(body.get('at_si', '')),
                            'at_wh': str(body.get('at_wh', '')),
                            'ph_time': datetime.now().strftime('%Y%m%d%H%M%S'),
                            'method': str(body.get('method', 'TEXT')),
                            'sugang_student_id': str(body.get('sugang_student_id') or session['user']['duser_id']),
                            'device_id': session['device_id'],
                        },
                    },
                    session,
                )
                self._send_json(200, {'ok': True, 'upstream': result}, set_cookie)
                return

            self._send_json(404, {'ok': False, 'error': 'Unknown endpoint'}, set_cookie)
        except Exception as exc:
            self._send_json(502, {'ok': False, 'error': str(exc)}, set_cookie)


def main() -> None:
    server = ThreadingHTTPServer(('127.0.0.1', PORT), AttendHandler)
    print(f'Kyonggi Attend Python Server running at http://localhost:{PORT}')
    print(f'Upstream server: {BASE_URL}')
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print('\nShutting down...')
        server.server_close()


if __name__ == '__main__':
    main()
