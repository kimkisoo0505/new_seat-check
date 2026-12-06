const loginView = document.getElementById('loginView');
const dashboardView = document.getElementById('dashboardView');
const userControls = document.getElementById('userControls');
const userIdBadge = document.getElementById('userIdBadge');
const loginForm = document.getElementById('loginForm');
const loginError = document.getElementById('loginError');
const logoutBtn = document.getElementById('logoutBtn');

const startDateInput = document.getElementById('startDateInput');
const endDateInput = document.getElementById('endDateInput');
const fetchScheduleBtn = document.getElementById('fetchScheduleBtn');
const fetchKindsBtn = document.getElementById('fetchKindsBtn');
const scheduleList = document.getElementById('scheduleList');
const rollbookList = document.getElementById('rollbookList');
const filterTodayBtn = document.getElementById('filterTodayBtn');
const filterAllBtn = document.getElementById('filterAllBtn');
const dclassInput = document.getElementById('dclassInput');
const fetchClassTimeBtn = document.getElementById('fetchClassTimeBtn');
const classTimeList = document.getElementById('classTimeList');

let currentUser = null;
let rollbookFilterToday = true;

const seatCheckForm = document.getElementById('seatCheckForm');
const seatDrnoInput = document.getElementById('seatDrnoInput');
const seatCheckResult = document.getElementById('seatCheckResult');

const attendSubmitForm = document.getElementById('attendSubmitForm');
const weekInfoInput = document.getElementById('weekInfoInput');
const atSiInput = document.getElementById('atSiInput');
const atWhInput = document.getElementById('atWhInput');
const attendKindSelect = document.getElementById('attendKindSelect');
const attendMethodSelect = document.getElementById('attendMethodSelect');

const apiLog = document.getElementById('apiLog');
const clearLogBtn = document.getElementById('clearLogBtn');

const studentPhotoImg = document.getElementById('studentPhotoImg');
const studentPhotoFallback = document.getElementById('studentPhotoFallback');
const studentQrCanvas = document.getElementById('studentQrCanvas');
const studentQrText = document.getElementById('studentQrText');
const cardQrTimer = document.getElementById('cardQrTimer');
const refreshCardBtn = document.getElementById('refreshCardBtn');
const cardRoleBadge = document.getElementById('cardRoleBadge');
const cardName = document.getElementById('cardName');
const cardDeptLabel = document.getElementById('cardDeptLabel');
const cardDept = document.getElementById('cardDept');
const cardNumLabel = document.getElementById('cardNumLabel');
const cardStudentId = document.getElementById('cardStudentId');
const cardGrade = document.getElementById('cardGrade');
const cardProofText = document.getElementById('cardProofText');
const cardTodayDate = document.getElementById('cardTodayDate');

let cardQrInterval = null;
let activeCardKeyPrefix = '';

function todayIso() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function appendLog(label, payload) {
  const ts = new Date().toLocaleTimeString('ko-KR');
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2);
  const entry = `[${ts}] ${label}\n${text}\n${'-'.repeat(48)}\n`;
  if (apiLog.textContent === '아직 요청 기록이 없습니다.') {
    apiLog.textContent = entry;
  } else {
    apiLog.textContent = entry + apiLog.textContent;
  }
}

async function apiPost(url, body = {}) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok || !data.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data;
}

function setLoggedIn(user) {
  if (user?.profile?.rollbook) {
    try {
      sessionStorage.setItem('kg_rollbook', JSON.stringify(user.profile.rollbook));
    } catch {
      // Ignore storage quota error
    }
  } else if (user && !user.profile?.rollbook) {
    try {
      const cached = sessionStorage.getItem('kg_rollbook');
      if (cached) {
        user.profile = { ...(user.profile || {}), rollbook: JSON.parse(cached) };
      }
    } catch {
      // Ignore parse error
    }
  } else if (!user) {
    try {
      sessionStorage.removeItem('kg_rollbook');
    } catch {
      // Ignore storage error
    }
  }

  currentUser = user;
  if (user) {
    loginView.classList.add('hidden');
    dashboardView.classList.remove('hidden');
    userControls.classList.remove('hidden');

    const xuser = user.profile?.xuser;
    const sang = user.profile?.rollbooksang;
    const parts = [];
    if (xuser?.USER_NM) {
      parts.push(`${xuser.USER_NM} (${user.duser_id})`);
    } else {
      parts.push(`학번: ${user.duser_id}`);
    }
    if (xuser?.DEPT_NM) {
      parts.push(`${xuser.DEPT_NM}${xuser.GRADE ? ` ${xuser.GRADE}학년` : ''}`);
    }
    if (sang?.sugang_year && sang?.sugang_classification) {
      parts.push(`${sang.sugang_year} ${sang.sugang_classification}`);
    }
    userIdBadge.textContent = parts.join(' · ');

    if (!startDateInput.value) startDateInput.value = todayIso();
    if (!endDateInput.value) endDateInput.value = todayIso();
    renderRollbook();
    startStudentCard(user);
  } else {
    stopStudentCard();
    loginView.classList.remove('hidden');
    dashboardView.classList.add('hidden');
    userControls.classList.add('hidden');
    rollbookList.innerHTML = '<p class="empty-state">로그인하면 수강 과목 목록이 표시됩니다.</p>';
  }
}

const WEEK_NAMES = {
  '1': '월요일',
  '2': '화요일',
  '3': '수요일',
  '4': '목요일',
  '5': '금요일',
  '6': '토요일',
  '7': '일요일',
};

function todayServerWeek() {
  const jsDay = new Date().getDay(); // 0=Sun, 1=Mon ... 6=Sat
  return String(jsDay === 0 ? 7 : jsDay);
}

function renderRollbook() {
  const list = currentUser?.profile?.rollbook;
  if (!Array.isArray(list) || list.length === 0) {
    rollbookList.innerHTML = '<p class="empty-state">수강 과목(rollbook) 정보가 없습니다.</p>';
    return;
  }

  const todayWeek = todayServerWeek();
  const filtered = rollbookFilterToday
    ? list.filter((item) => String(item.sugang_week) === todayWeek)
    : list;

  if (filtered.length === 0) {
    rollbookList.innerHTML = `<p class="empty-state">오늘(${WEEK_NAMES[todayWeek] || ''}) 예정된 수업이 없습니다. "전체 시간표"를 눌러 보세요.</p>`;
    return;
  }

  const sorted = [...filtered].sort((a, b) => {
    const wa = Number(a.sugang_week || 9);
    const wb = Number(b.sugang_week || 9);
    if (wa !== wb) return wa - wb;
    return String(a.sugang_starttime || '').localeCompare(String(b.sugang_starttime || ''));
  });

  rollbookList.innerHTML = '';
  for (const item of sorted) {
    const title = item.sugang_name || '과목명 미확인';
    const prof = item.professor_name ? `${item.professor_name} 교수` : '';
    const time = item.sugang_string_time || [item.sugang_starttime, item.sugang_endtime].filter(Boolean).join(' ~ ');
    const room = item.class_room || '-';
    const infoNum = item.sugang_info_num || '';
    const code = item.sugang_code || '';

    const card = document.createElement('div');
    card.className = 'course-card';
    card.innerHTML = `
      <div class="course-title">${escapeHtml(title)}</div>
      <div class="course-meta">${escapeHtml(time || '-')} · ${escapeHtml(prof || '-')}</div>
      <div class="course-meta">강의실: ${escapeHtml(room)}</div>
      <div class="course-meta">info_num: <code>${escapeHtml(String(infoNum || '-'))}</code> · <code>${escapeHtml(code)}</code></div>
      <div class="course-actions">
        <button type="button" class="btn btn-secondary btn-sm btn-fetch-weeks">주차/상태 조회</button>
        <button type="button" class="btn btn-primary btn-sm btn-fill-attend">출석 선택</button>
      </div>
    `;

    card.querySelector('.btn-fetch-weeks').addEventListener('click', () => {
      if (code) {
        dclassInput.value = code;
        loadClassTime(code);
      }
      if (infoNum) seatDrnoInput.value = infoNum;
    });
    card.querySelector('.btn-fill-attend').addEventListener('click', () => {
      if (code) {
        dclassInput.value = code;
        loadClassTime(code);
      }
      atSiInput.focus();
    });

    rollbookList.appendChild(card);
  }
}

async function loadClassTime(dclass) {
  classTimeList.innerHTML = '<p class="empty-state">주차 정보를 불러오는 중...</p>';
  try {
    const res = await apiPost('/api/class-time', { dclass });
    appendLog('POST /api/class-time', res.upstream);
    renderClassTime(res.upstream);
  } catch (err) {
    appendLog('POST /api/class-time (ERROR)', err.message);
    classTimeList.innerHTML = `<p class="empty-state">오류: ${escapeHtml(err.message)}</p>`;
  }
}

function renderClassTime(upstream) {
  const d = upstream?.data;
  let items = [];
  if (Array.isArray(d)) items = d;
  else if (d && typeof d === 'object') {
    for (const key of ['classtime', 'classTimeList', 'list', 'result', 'data', 'rows']) {
      if (Array.isArray(d[key])) {
        items = d[key];
        break;
      }
      if (d.result && Array.isArray(d.result[key])) {
        items = d.result[key];
        break;
      }
    }
  }

  if (items.length === 0) {
    classTimeList.innerHTML =
      '<p class="empty-state">주차 목록을 찾지 못했습니다. 하단 응답 로그를 확인해 주세요.</p>';
    return;
  }

  classTimeList.innerHTML = '';
  for (const item of items) {
    const weekNum = item.sugang_week_info_num || item.week_info_num || '';
    const order = item.sugang_order || item.week || '';
    const rdate = item.rdate || item.sugang_date || '';
    const rtime = [item.rstime, item.retime].filter(Boolean).join(' ~ ');
    const kind = item.sugang_attend_kind ?? item.attend_kind ?? '';

    const card = document.createElement('div');
    card.className = 'course-card';
    card.innerHTML = `
      <div class="course-title">${escapeHtml(order ? `${order}주차` : '수업 회차')} (${escapeHtml(rdate || '-')})</div>
      <div class="course-meta">시간: ${escapeHtml(rtime || '-')} · 상태코드: <code>${escapeHtml(String(kind === '' ? '-' : kind))}</code></div>
      <div class="course-meta">week_info_num: <code>${escapeHtml(String(weekNum || '-'))}</code></div>
      <div class="course-actions">
        <button type="button" class="btn btn-secondary btn-sm btn-use-drno">상태 확인(classhk)</button>
        <button type="button" class="btn btn-primary btn-sm btn-use-week">출석 입력에 채우기</button>
      </div>
    `;

    card.querySelector('.btn-use-drno').addEventListener('click', () => {
      if (weekNum) seatDrnoInput.value = weekNum;
      seatDrnoInput.focus();
    });
    card.querySelector('.btn-use-week').addEventListener('click', () => {
      if (weekNum) weekInfoInput.value = weekNum;
      atSiInput.focus();
    });

    classTimeList.appendChild(card);
  }
}

function extractItems(upstream) {
  const d = upstream?.data;
  if (Array.isArray(d)) return d;
  if (d && typeof d === 'object') {
    if (Array.isArray(d.result?.scheduleList)) return d.result.scheduleList;
    if (Array.isArray(d.rollbook)) return d.rollbook;
    for (const key of ['list', 'attendList', 'scheduleList', 'data', 'result', 'rows']) {
      if (Array.isArray(d[key])) return d[key];
    }
  }
  return [];
}

function renderSchedule(upstream) {
  const items = extractItems(upstream);
  if (items.length === 0) {
    scheduleList.innerHTML =
      '<p class="empty-state">해당 기간에 조회된 출석 스케줄(scheduleList)이 비어 있습니다. 위 "내 시간표 · 수강 과목" 또는 하단 응답 로그를 확인해 주세요.</p>';
    return;
  }

  scheduleList.innerHTML = '';
  for (const item of items) {
    const title = item.sname || item.sugang_name || item.sugang_sub_name || item.subject_name || '과목명 미확인';
    const time =
      item.sugang_string_time ||
      [item.sstarttime || item.start_time || item.sugang_starttime, item.sendtime || item.end_time || item.sugang_endtime]
        .filter(Boolean)
        .join(' ~ ');
    const room = item.sclass || item.class_room || item.room || item.sugang_class || '';
    const drno = item.drno || item.scode || item.sdcode || item.sugang_info_num || '';
    const weekNum = item.sugang_week_info_num || item.week_info_num || item.sugang_info_num || '';

    const card = document.createElement('div');
    card.className = 'course-card';
    card.innerHTML = `
      <div class="course-title">${escapeHtml(title)}</div>
      <div class="course-meta">시간: ${escapeHtml(time || '-')} / 강의실: ${escapeHtml(room || '-')}</div>
      <div class="course-meta">drno: <code>${escapeHtml(String(drno || '-'))}</code> · week: <code>${escapeHtml(String(weekNum || '-'))}</code></div>
      <div class="course-actions">
        <button type="button" class="btn btn-secondary btn-sm btn-fill-seat">좌석/상태 확인</button>
        <button type="button" class="btn btn-primary btn-sm btn-fill-attend">출석 선택</button>
      </div>
    `;

    card.querySelector('.btn-fill-seat').addEventListener('click', () => {
      if (drno) seatDrnoInput.value = drno;
      seatDrnoInput.focus();
    });
    card.querySelector('.btn-fill-attend').addEventListener('click', () => {
      if (weekNum) weekInfoInput.value = weekNum;
      atSiInput.focus();
    });

    scheduleList.appendChild(card);
  }
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

loginForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  loginError.classList.add('hidden');
  const userId = document.getElementById('userIdInput').value.trim();
  const password = document.getElementById('passwordInput').value;

  try {
    const res = await apiPost('/api/login', { userId, password });
    setLoggedIn(res.user);
    appendLog('POST /api/login', res.upstream);
  } catch (err) {
    loginError.textContent = err.message;
    loginError.classList.remove('hidden');
  }
});

logoutBtn.addEventListener('click', async () => {
  await apiPost('/api/logout').catch(() => {});
  setLoggedIn(null);
});

fetchScheduleBtn.addEventListener('click', async () => {
  try {
    const res = await apiPost('/api/schedule', {
      startDate: startDateInput.value,
      endDate: endDateInput.value,
    });
    appendLog('POST /api/schedule', res.upstream);
    renderSchedule(res.upstream);
  } catch (err) {
    appendLog('POST /api/schedule (ERROR)', err.message);
  }
});

fetchKindsBtn.addEventListener('click', async () => {
  try {
    const res = await apiPost('/api/attend-kinds');
    appendLog('POST /api/attend-kinds', res.upstream);
  } catch (err) {
    appendLog('POST /api/attend-kinds (ERROR)', err.message);
  }
});

seatCheckForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  seatCheckResult.classList.remove('hidden');
  seatCheckResult.textContent = '조회 중...';
  try {
    const res = await apiPost('/api/seat-check', { drno: seatDrnoInput.value.trim() });
    appendLog('POST /api/seat-check', res.upstream);
    seatCheckResult.textContent = JSON.stringify(res.upstream.data ?? res.upstream.raw, null, 2);
  } catch (err) {
    seatCheckResult.textContent = `오류: ${err.message}`;
  }
});

attendSubmitForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const res = await apiPost('/api/attend-submit', {
      sugang_week_info_num: weekInfoInput.value.trim(),
      sugang_attend_kind: attendKindSelect.value,
      at_si: atSiInput.value.trim(),
      at_wh: atWhInput.value.trim(),
      method: attendMethodSelect.value,
    });
    appendLog('POST /api/attend-submit', res.upstream);
  } catch (err) {
    appendLog('POST /api/attend-submit (ERROR)', err.message);
  }
});

clearLogBtn.addEventListener('click', () => {
  apiLog.textContent = '아직 요청 기록이 없습니다.';
});

filterTodayBtn.addEventListener('click', () => {
  rollbookFilterToday = true;
  filterTodayBtn.className = 'btn btn-primary btn-sm';
  filterAllBtn.className = 'btn btn-secondary btn-sm';
  renderRollbook();
});

filterAllBtn.addEventListener('click', () => {
  rollbookFilterToday = false;
  filterTodayBtn.className = 'btn btn-secondary btn-sm';
  filterAllBtn.className = 'btn btn-primary btn-sm';
  renderRollbook();
});

fetchClassTimeBtn.addEventListener('click', () => {
  const code = dclassInput.value.trim();
  if (code) loadClassTime(code);
});

function formatKoreanDate(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}년 ${m}월 ${d}일`;
}

function formatYmdHmsLocal(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  return `${y}${m}${d}${hh}${mm}${ss}`;
}

function renderStudentQr() {
  if (!currentUser) return;
  const prefix = activeCardKeyPrefix || currentUser.duser_id;
  const payload = `${prefix}:${formatYmdHmsLocal()}`;
  studentQrText.textContent = payload;
  cardQrTimer.textContent = `QR 갱신: ${new Date().toLocaleTimeString('ko-KR')}`;

  if (typeof window.qrcode === 'function') {
    const qr = window.qrcode(0, 'M');
    qr.addData(payload);
    qr.make();
    studentQrCanvas.innerHTML = qr.createSvgTag({ scalable: true, margin: 1 });
  } else {
    studentQrCanvas.textContent = payload;
  }
}

async function fetchCardKey() {
  if (!currentUser) return;
  try {
    const res = await apiPost('/api/student-card', {});
    appendLog('POST /api/student-card', res.upstream);
    const data = res.upstream?.data;
    const keyCandidate =
      data?.cardkey ||
      data?.card_key ||
      data?.kgu_cardkey ||
      data?.result?.cardkey ||
      data?.result?.card_key ||
      data?.key;
    if (keyCandidate && typeof keyCandidate === 'string') {
      activeCardKeyPrefix = keyCandidate;
      renderStudentQr();
    }
  } catch (err) {
    appendLog('POST /api/student-card (ERROR)', err.message);
  }
}

function stopStudentCard() {
  if (cardQrInterval) {
    clearInterval(cardQrInterval);
    cardQrInterval = null;
  }
  activeCardKeyPrefix = '';
}

function startStudentCard(user) {
  stopStudentCard();
  const xuser = user.profile?.xuser || {};
  const gubun = String(xuser.USER_GUBUN || '1');

  if (gubun === '2') {
    cardRoleBadge.textContent = 'MOBILE FACULTY ID';
    cardDeptLabel.textContent = '학과';
    cardNumLabel.textContent = '교번';
    cardProofText.textContent = '위 사람은 경기대학교 교원임을 증명합니다.';
  } else if (gubun === '3') {
    cardRoleBadge.textContent = 'MOBILE STAFF ID';
    cardDeptLabel.textContent = '소속';
    cardNumLabel.textContent = '사번';
    cardProofText.textContent = '위 사람은 경기대학교 직원임을 증명합니다.';
  } else {
    cardRoleBadge.textContent = 'MOBILE STUDENT ID';
    cardDeptLabel.textContent = '학과';
    cardNumLabel.textContent = '학번';
    cardProofText.textContent = '위 사람은 경기대학교 학생임을 증명합니다.';
  }

  cardName.textContent = xuser.USER_NM || '-';
  cardDept.textContent = xuser.DEPT_NM || '-';
  cardStudentId.textContent = user.duser_id || '-';
  cardGrade.textContent = xuser.GRADE ? `${xuser.GRADE}학년` : '-';
  cardTodayDate.textContent = formatKoreanDate();
  studentPhotoFallback.textContent = (xuser.USER_NM || 'KGU').slice(0, 3);

  studentPhotoImg.classList.add('hidden');
  studentPhotoFallback.classList.remove('hidden');
  studentPhotoImg.onload = () => {
    studentPhotoImg.classList.remove('hidden');
    studentPhotoFallback.classList.add('hidden');
  };
  studentPhotoImg.onerror = () => {
    studentPhotoImg.classList.add('hidden');
    studentPhotoFallback.classList.remove('hidden');
  };
  studentPhotoImg.src = `/api/student-photo?t=${Date.now()}`;

  renderStudentQr();
  cardQrInterval = setInterval(renderStudentQr, 1000);
  fetchCardKey();
}

refreshCardBtn.addEventListener('click', () => {
  fetchCardKey();
});

(async function init() {
  try {
    const res = await fetch('/api/session');
    const data = await res.json();
    if (data.loggedIn) {
      setLoggedIn(data.user);
    }
  } catch {
    // Ignore initial check error
  }
})();
