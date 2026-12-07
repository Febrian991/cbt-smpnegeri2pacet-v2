// CBT Admin & Guru: Manajemen 13 Guru, 250 Siswa, Rekap Nilai Otomatis, & Ekspor Excel/PDF

const DEFAULT_SCHEDULES = [
  {
    id: "sch_1",
    day: "Senin",
    dateIso: "2026-12-07",
    dateFormatted: "7 Desember 2026",
    subject: "Matematika",
    classLevel: "Kelas 7",
    timeRange: "07:30 - 08:50",
    durationMinutes: 80,
    token: "MTK7A",
    maxAttempts: 1,
    isActive: false
  },
  {
    id: "sch_2",
    day: "Senin",
    dateIso: "2026-12-07",
    dateFormatted: "7 Desember 2026",
    subject: "Bahasa Indonesia",
    classLevel: "Kelas 8",
    timeRange: "09:15 - 10:35",
    durationMinutes: 80,
    token: "BIN8A",
    maxAttempts: 1,
    isActive: false
  },
  {
    id: "sch_3",
    day: "Selasa",
    dateIso: "2026-12-08",
    dateFormatted: "8 Desember 2026",
    subject: "Ilmu Pengetahuan Alam (IPA)",
    classLevel: "Kelas 9",
    timeRange: "07:30 - 08:50",
    durationMinutes: 80,
    token: "IPA9A",
    maxAttempts: 1,
    isActive: false
  }
];

const CBT_OFFLINE_VAULT_STORAGE_KEY = 'cbt_offline_vault_v1';
const CBT_OFFLINE_VAULT_HDR = 'CBT_VAULT_V1:';
const CBT_OFFLINE_VAULT_SALT = 'SMPN2PACET_CBT_V338';

function encodeCbtOfflineVault(obj) {
  try {
    const jsonStr = JSON.stringify(obj || {});
    let rawBytes;
    if (typeof TextEncoder !== 'undefined') {
      rawBytes = new TextEncoder().encode(jsonStr);
    } else {
      const binStr = unescape(encodeURIComponent(jsonStr));
      rawBytes = new Uint8Array(binStr.length);
      for (let i = 0; i < binStr.length; i++) rawBytes[i] = binStr.charCodeAt(i);
    }
    let out = '';
    for (let i = 0; i < rawBytes.length; i++) {
      out += String.fromCharCode(rawBytes[i] ^ CBT_OFFLINE_VAULT_SALT.charCodeAt(i % CBT_OFFLINE_VAULT_SALT.length));
    }
    return CBT_OFFLINE_VAULT_HDR + btoa(out);
  } catch (e) {
    return null;
  }
}

function decodeCbtOfflineVault() {
  try {
    const raw = localStorage.getItem(CBT_OFFLINE_VAULT_STORAGE_KEY);
    if (!raw || !raw.startsWith(CBT_OFFLINE_VAULT_HDR)) return null;
    const bin = atob(raw.slice(CBT_OFFLINE_VAULT_HDR.length));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i) ^ CBT_OFFLINE_VAULT_SALT.charCodeAt(i % CBT_OFFLINE_VAULT_SALT.length);
    }
    let jsonStr = '';
    if (typeof TextDecoder !== 'undefined') {
      jsonStr = new TextDecoder().decode(bytes);
    } else {
      jsonStr = decodeURIComponent(escape(Array.from(bytes).map(b => String.fromCharCode(b)).join('')));
    }
    const parsed = JSON.parse(jsonStr);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (e) {
    return null;
  }
}

class CBTAdmin {
  constructor() {
    this.currentTeacher = this.restoreSession();
    this.isAuthenticated = Boolean(this.currentTeacher);
    this.teachers = this.loadTeachers();
    if (this.currentTeacher && this.currentTeacher.id && Array.isArray(this.teachers) && this.isSuperAdminUser()) {
      const fresh = this.teachers.find(t => t.id === this.currentTeacher.id);
      if (fresh) this.currentTeacher = fresh;
    }
    this.schedules = this.loadSchedules();
    this.selectedSubjectFilter = 'ALL';
    this.selectedClassFilter = 'ALL';
    this._inMemoryPin = '';
  }

  _stripTeacherSecretForStorage(t) {
    if (!t || typeof t !== 'object') return t;
    const { pin: _dropPin, ...clean } = t;
    return clean;
  }

  _safeExcelCell(val) {
    if (typeof val !== 'string') return val;
    return /^[=+\-@\t\r]/.test(val) ? `'${val}` : val;
  }

  _sanitizeTeachersListForGuru(list) {
    return (Array.isArray(list) ? list : []).map(t => ({
      id: t.id,
      nip: t.nip,
      name: t.name,
      subject: t.subject,
      classes: t.classes || '',
      role: t.role || 'guru'
    }));
  }

  _normalizeTeachersArray(list) {
    if (!Array.isArray(list) || list.length === 0) return [];
    let adminObj = null;
    const dedupMap = new Map();

    list.forEach(t => {
      if (!t || typeof t !== 'object') return;
      const isAdm = t.id === 'admin' || String(t.role || '').toLowerCase() === 'admin';
      if (isAdm) {
        const rawCandidateName = String(t.name || adminObj?.name || '').trim();
        const normalizedAdmName = (!rawCandidateName || /^proktor(\s+utama)?(\s*\/\s*admin)?$/i.test(rawCandidateName))
          ? "Admin Utama"
          : rawCandidateName;
        adminObj = {
          ...(adminObj || {}),
          ...t,
          id: "admin",
          nip: t.nip ? String(t.nip).trim() : (adminObj?.nip || "198501012010011001"),
          name: normalizedAdmName,
          subject: t.subject || adminObj?.subject || "Semua Mata Pelajaran (Super Admin)",
          role: "admin",
          pin: t.pin ? String(t.pin).trim() : (adminObj?.pin || "admin123")
        };
        return;
      }

      const cleanNip = String(t.nip || '').trim();
      const cleanOfficialNip = String(t.officialNip || '').trim();
      const cleanId = String(t.id || '').trim();
      const cleanName = String(t.name || '').trim();
      const cleanRole = String(t.role || '').trim().toLowerCase() === 'pengawas' ? 'pengawas' : 'guru';
      const dedupKey = cleanNip
        ? `NIP:${cleanNip.toLowerCase()}__${cleanRole}`
        : (cleanId ? `ID:${cleanId.toLowerCase()}` : `NAME:${cleanName.toLowerCase()}__${cleanRole}`);

      const prev = dedupMap.get(dedupKey);
      if (prev) {
        dedupMap.set(dedupKey, {
          ...prev,
          ...t,
          id: t.id || prev.id,
          nip: cleanNip || prev.nip,
          officialNip: cleanOfficialNip || prev.officialNip || '',
          name: cleanName || prev.name,
          subject: (cleanRole === 'pengawas' && (!t.subject || String(t.subject).trim() === ''))
            ? (prev.subject || "Semua Mapel Aktif (Pengawas Ruang)")
            : (String(t.subject || '').trim() || prev.subject || ''),
          classes: t.classes !== undefined && String(t.classes).trim() !== '' ? String(t.classes).trim().toUpperCase() : (prev.classes || ''),
          role: cleanRole,
          pin: t.pin ? String(t.pin).trim() : (prev.pin || (cleanRole === 'pengawas' ? 'pengawas123' : 'guru123'))
        });
      } else {
        dedupMap.set(dedupKey, {
          ...t,
          nip: cleanNip,
          officialNip: cleanOfficialNip,
          name: cleanName,
          classes: t.classes ? String(t.classes).trim().toUpperCase() : '',
          role: cleanRole
        });
      }
    });

    if (!adminObj) {
      adminObj = {
        id: "admin",
        nip: "198501012010011001",
        name: "Admin Utama",
        subject: "Semua Mata Pelajaran (Super Admin)",
        role: "admin",
        pin: "admin123"
      };
    }

    return [adminObj, ...Array.from(dedupMap.values())];
  }

  _getOfflineCandidateTeachers() {
    const vault = decodeCbtOfflineVault();
    if (vault && Array.isArray(vault.teachers) && vault.teachers.length > 0) {
      return this._normalizeTeachersArray(vault.teachers);
    }
    const defaults = typeof DEFAULT_TEACHERS !== 'undefined' ? DEFAULT_TEACHERS : [];
    return this._normalizeTeachersArray(defaults);
  }

  restoreSession() {
    try {
      const persistent = localStorage.getItem('cbt_logged_teacher_session') || sessionStorage.getItem('cbt_logged_teacher');
      if (persistent) {
        const parsed = JSON.parse(persistent);
        if (parsed && parsed.id) {
          if ((parsed.role === 'admin' || parsed.id === 'admin') && /^proktor(\s+utama)?(\s*\/\s*admin)?$/i.test(String(parsed.name || '').trim())) {
            parsed.name = 'Admin Utama';
          }
          return parsed;
        }
      }
    } catch (e) {
      console.warn("Gagal restore sesi login:", e);
    }
    return null;
  }

  loadTeachers() {
    if (!this.isAuthenticated || !this.currentTeacher) {
      try { localStorage.removeItem('cbt_teachers_list'); } catch (e) {}
      return [];
    }

    if (this.currentTeacher.role === 'admin' || this.currentTeacher.id === 'admin') {
      const saved = localStorage.getItem('cbt_teachers_list');
      if (saved) {
        try {
          const parsed = JSON.parse(saved);
          if (Array.isArray(parsed) && parsed.length > 0) {
            return this._normalizeTeachersArray(parsed);
          }
        } catch (e) {
          console.error("Gagal load teachers:", e);
        }
      }
      const candidates = this._getOfflineCandidateTeachers();
      try {
        localStorage.setItem('cbt_teachers_list', JSON.stringify(candidates));
      } catch (e) {}
      return candidates;
    }

    // Mode Guru Mapel: jangan menyimpan PIN seluruh guru ke localStorage
    try { localStorage.removeItem('cbt_teachers_list'); } catch (e) {}
    return [this.currentTeacher];
  }

  saveTeachers(teachersList, skipCloudPush = false) {
    const normalized = this._normalizeTeachersArray(teachersList);
    if (this.currentTeacher && this.currentTeacher.id) {
      const updatedSelf = normalized.find(t => t.id === this.currentTeacher.id);
      if (updatedSelf) {
        const cleanSelf = this._stripTeacherSecretForStorage(updatedSelf);
        this.currentTeacher = cleanSelf;
        try {
          localStorage.setItem('cbt_logged_teacher_session', JSON.stringify(cleanSelf));
          sessionStorage.setItem('cbt_logged_teacher', JSON.stringify(cleanSelf));
        } catch (e) {}
      }
    }

    if (this.isSuperAdminUser()) {
      this.teachers = normalized;
      try {
        localStorage.setItem('cbt_teachers_list', JSON.stringify(this.teachers));
      } catch (e) {}
      if (!skipCloudPush) {
        this.persistOfflineVaultSnapshot();
        if (typeof window !== 'undefined' && window.supabaseSync) {
          window.supabaseSync.pushStateKey('cbt_teachers_list', this.teachers);
        }
      }
      return;
    }

    try { localStorage.removeItem('cbt_teachers_list'); } catch (e) {}
    if (this.isAuthenticated) {
      this.teachers = this._sanitizeTeachersListForGuru(normalized);
    } else {
      this.teachers = [];
    }
  }

  getAuthRpcCredentials() {
    if (!this.isAuthenticated || !this.currentTeacher) return null;
    const identifier = String(this.currentTeacher.nip || this.currentTeacher.id || '').trim();
    const pin = String(this._inMemoryPin || this.currentTeacher.pin || '').trim();
    const isProxy = Boolean(typeof window !== 'undefined' && window.supabaseSync && typeof window.supabaseSync.isProxyUrl === 'function' && window.supabaseSync.isProxyUrl());
    if (!identifier || (!pin && !isProxy)) return null;
    return { identifier, pin };
  }

  getAllTeachers() {
    return this.teachers;
  }

  splitSubjectTokens(rawStr) {
    const raw = String(rawStr || '').trim();
    if (!raw || raw === '-' || raw === '—') return [];
    const protectedStr = raw.replace(/Pendidikan Jasmani,\s*Olahraga/gi, 'Pendidikan Jasmani__COMMA__Olahraga');
    return protectedStr
      .split(/[,/;]+/)
      .map(s => s.replace(/__COMMA__/g, ', ').trim())
      .filter(s => {
        if (!s) return false;
        const low = s.toLowerCase();
        return low !== '-' && low !== '—' && low !== 'umum' && !low.includes('semua') && !low.includes('super admin');
      });
  }

  _getCachedResults() {
    if (typeof window !== 'undefined' && window.supabaseSync && typeof window.supabaseSync.getCachedCloudResults === 'function') {
      const cached = window.supabaseSync.getCachedCloudResults();
      if (Array.isArray(cached)) return cached;
    }
    try {
      const parsed = JSON.parse(localStorage.getItem('cbt_exam_results') || '[]');
      return Array.isArray(parsed) ? parsed : [];
    } catch (e) {
      return [];
    }
  }

  _saveCachedResults(resultsList) {
    const arr = Array.isArray(resultsList) ? resultsList : [];
    if (typeof window !== 'undefined' && window.supabaseSync && typeof window.supabaseSync.setCachedCloudResults === 'function') {
      window.supabaseSync.setCachedCloudResults(arr);
      return;
    }
    try {
      localStorage.setItem('cbt_exam_results', JSON.stringify(arr));
    } catch (e) {}
  }

  getAllSubjects() {
    const subjectsSet = new Set();

    if (window.examEngine && window.examEngine.config && window.examEngine.config.subject) {
      this.splitSubjectTokens(window.examEngine.config.subject).forEach(p => subjectsSet.add(p));
    }

    if (Array.isArray(this.teachers)) {
      this.teachers.forEach(t => {
        if (t.role !== 'admin' && t.role !== 'pengawas' && t.id !== 'admin' && t.subject && !t.subject.toLowerCase().includes('semua') && !t.subject.toLowerCase().includes('pengawas')) {
          this.splitSubjectTokens(t.subject).forEach(p => subjectsSet.add(p));
        }
      });
    }

    if (Array.isArray(this.schedules)) {
      this.schedules.forEach(s => {
        if (s.subject) {
          this.splitSubjectTokens(s.subject).forEach(p => subjectsSet.add(p));
        }
      });
    }

    try {
      if (window.examEngine && Array.isArray(window.examEngine.questions)) {
        window.examEngine.questions.forEach(q => {
          if (q.subject) {
            this.splitSubjectTokens(q.subject).forEach(p => subjectsSet.add(p));
          }
        });
      }
    } catch (e) {}

    try {
      const rawResults = this._getCachedResults();
      rawResults.forEach(r => {
        if (r && r.subject) {
          this.splitSubjectTokens(r.subject).forEach(p => subjectsSet.add(p));
        }
      });
    } catch (e) {}

    return Array.from(subjectsSet).filter(Boolean);
  }

  getTeacherSubjectsList(teacher = null) {
    const t = teacher || this.getCurrentTeacher();
    if (!t || t.role === 'admin' || t.id === 'admin' || String(t.role || '').toLowerCase() === 'pengawas') return [];
    return this.splitSubjectTokens(t.subject);
  }

  parseTeacherClasses(classesStr) {
    const raw = String(classesStr || "").trim().toUpperCase();
    if (!raw || raw === "SEMUA" || raw === "SEMUA KELAS" || raw === "ALL") return [];
    const norm = (tok) => (window.examEngine && typeof window.examEngine.normalizeClassToken === 'function')
      ? window.examEngine.normalizeClassToken(tok)
      : String(tok || '').trim().replace(/^KELAS\s+/i, '').replace(/[\s\-_]+/g, '');
    const result = [];
    raw.split(/[,;/]+/).forEach(token => {
      const part = token.trim().replace(/^KELAS\s+/i, '');
      if (!part) return;
      const mRange = part.match(/^([0-9IVX]+)\s*[- ]*\s*([A-Z])\s*(?:S\/D|SD|-|TO)\s*(?:[0-9IVX]+\s*[- ]*\s*)?([A-Z])$/i);
      if (mRange) {
        const grade = norm(mRange[1]).match(/^\d+/) ? norm(mRange[1]) : mRange[1];
        const startCode = mRange[2].toUpperCase().charCodeAt(0);
        const endCode = mRange[3].toUpperCase().charCodeAt(0);
        if (startCode <= endCode && endCode - startCode <= 12) {
          for (let c = startCode; c <= endCode; c++) {
            result.push(grade + String.fromCharCode(c));
          }
          return;
        }
      }
      const cleaned = norm(part);
      if (cleaned) result.push(cleaned);
    });
    return [...new Set(result)];
  }

  normalizePengawasRoomSchedule(rawSchedule) {
    const validDays = ['Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
    const out = {};
    if (!rawSchedule || typeof rawSchedule !== 'object') return out;
    validDays.forEach(day => {
      const matchKey = Object.keys(rawSchedule).find(k => String(k).trim().toLowerCase() === day.toLowerCase());
      const val = matchKey ? String(rawSchedule[matchKey] || '').trim().toUpperCase() : '';
      if (val) out[day] = val;
    });
    return out;
  }

  hasPengawasWeeklySchedule(teacher = null) {
    const t = teacher || this.getCurrentTeacher();
    const norm = this.normalizePengawasRoomSchedule(t && t.roomSchedule);
    return Object.keys(norm).length > 0;
  }

  getLocalDateIso() {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  getPengawasSessionRoomKey(teacher = null) {
    const t = teacher || this.getCurrentTeacher();
    const tid = String((t && (t.id || t.nip)) || 'unknown').trim();
    return `cbt_pengawas_room_${tid}_${this.getLocalDateIso()}`;
  }

  getPengawasSessionRoom(teacher = null) {
    try {
      const key = this.getPengawasSessionRoomKey(teacher);
      return String(sessionStorage.getItem(key) || '').trim().toUpperCase();
    } catch (e) {
      return '';
    }
  }

  setPengawasSessionRoom(roomVal, teacher = null) {
    try {
      const key = this.getPengawasSessionRoomKey(teacher);
      const clean = String(roomVal || '').trim().toUpperCase();
      if (clean) sessionStorage.setItem(key, clean);
      else sessionStorage.removeItem(key);
    } catch (e) {}
  }

  normalizeRoomKey(raw) {
    const s = String(raw == null ? '' : raw).replace(/\s+/g, ' ').trim().toUpperCase();
    if (!s || s === '-') return '';
    return s
      .replace(/^RUANGAN?\b/i, 'RUANG')
      .replace(/[\s._-]+/g, '')
      .replace(/([A-Z])0+(\d+)/g, '$1$2');
  }

  partitionAssignedTargets(tokens = []) {
    const sm = (typeof window !== 'undefined' && window.studentManager) ? window.studentManager : null;
    const knownRooms = (sm && typeof sm.getAllRooms === 'function') ? sm.getAllRooms() : [];
    const knownRoomMap = new Map();
    knownRooms.forEach(r => {
      const k = this.normalizeRoomKey(r);
      if (k) knownRoomMap.set(k, r);
    });

    const assignedRooms = [];
    const assignedClassTokens = [];
    const seenRooms = new Set();
    const seenClasses = new Set();

    (Array.isArray(tokens) ? tokens : []).forEach(tok => {
      const cleanTok = String(tok || '').trim();
      if (!cleanTok) return;
      const rKey = this.normalizeRoomKey(cleanTok);
      const matchedKnown = rKey ? knownRoomMap.get(rKey) : null;
      const looksLikeRoomName = /^(RUANG|LAB|AULA|R\d+)/i.test(rKey);

      if (matchedKnown || (looksLikeRoomName && !/^\d+[A-Z]*$/i.test(cleanTok))) {
        const display = matchedKnown || cleanTok;
        if (rKey && !seenRooms.has(rKey)) {
          seenRooms.add(rKey);
          assignedRooms.push(display);
        }
      } else {
        const cKey = cleanTok.toUpperCase();
        if (!seenClasses.has(cKey)) {
          seenClasses.add(cKey);
          assignedClassTokens.push(cleanTok);
        }
      }
    });

    return { assignedRooms, assignedClassTokens };
  }

  getPengawasActiveDayName(teacher = null, activeSchedules = null) {
    const t = teacher || this.getCurrentTeacher();
    const normSched = this.normalizePengawasRoomSchedule(t && t.roomSchedule);
    const todayDay = this.getIndonesianDayName(this.getLocalDateIso()) || 'Senin';
    if (normSched[todayDay]) return todayDay;
    if (todayDay === 'Minggu') {
      const activeList = Array.isArray(activeSchedules)
        ? activeSchedules
        : (this.getActiveSchedules ? this.getActiveSchedules() : []);
      const matchedActiveDay = activeList
        .map(s => String(s && s.day || '').trim())
        .find(d => d && normSched[d]);
      if (matchedActiveDay) return matchedActiveDay;
      const firstActiveDay = activeList.map(s => String(s && s.day || '').trim()).find(Boolean);
      if (firstActiveDay) return firstActiveDay;
      const firstScheduledDay = ['Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'].find(d => Boolean(normSched[d]));
      if (firstScheduledDay) return firstScheduledDay;
    }
    return todayDay;
  }

  _normalizeIndoWeekdayName(rawDay) {
    const lower = String(rawDay || '').toLowerCase().replace(/['`’]/g, '').trim();
    if (!lower) return '';
    const map = [
      ['senin', 'Senin'],
      ['selasa', 'Selasa'],
      ['rabu', 'Rabu'],
      ['kamis', 'Kamis'],
      ['jumat', 'Jumat'],
      ['sabtu', 'Sabtu']
    ];
    for (const [needle, canonical] of map) {
      if (lower === needle || new RegExp(`\\b${needle}\\b`, 'i').test(lower)) {
        return canonical;
      }
    }
    return '';
  }

  resolvePengawasForRoomAndDay(targetFilterOrRoom, dayName = '') {
    const allTeachers = this.getAllTeachers() || [];
    const pengawasList = allTeachers.filter(t => t && this.isPengawasUser(t));
    if (pengawasList.length === 0) return null;

    const rawTarget = String(targetFilterOrRoom || '').trim();
    if (!rawTarget || rawTarget === 'ALL' || rawTarget === 'ALL_ROOMS') {
      return null;
    }

    const isExplicitRoom = rawTarget.startsWith('ROOM:');
    const cleanTarget = isExplicitRoom ? rawTarget.slice(5).trim() : rawTarget;
    if (!cleanTarget || cleanTarget === 'ALL') return null;

    const isRoomLike = isExplicitRoom || /^(ruang|ruangan|lab|aula|r\.?\s*\d)/i.test(cleanTarget);
    const normTargetRoomKey = this.normalizeRoomKey(cleanTarget);
    const extractRoomNumber = (val) => {
      const m = String(val || '').trim().match(/^(?:ruangan?|ruang\s*ujian|r\.?)?\s*0*(\d+)$/i);
      return m ? m[1] : null;
    };
    const targetRoomNum = isRoomLike ? extractRoomNumber(cleanTarget) : null;

    const matchesTargetStr = (rawAssigned) => {
      if (!rawAssigned) return false;
      const rawStr = String(rawAssigned).trim();
      if (!rawStr) return false;
      if (/^(semua|all|semua\s*ruang|semua\s*kelas)$/i.test(rawStr)) return true;

      if (isRoomLike && normTargetRoomKey) {
        const tokens = rawStr.split(/[,;/]+/).map(s => s.trim()).filter(Boolean);
        for (const tok of tokens) {
          const tokKey = this.normalizeRoomKey(tok);
          if (tokKey && tokKey === normTargetRoomKey) return true;
          if (targetRoomNum !== null) {
            const tokNum = extractRoomNumber(tok);
            if (tokNum !== null && tokNum === targetRoomNum) return true;
          }
        }
        return false;
      }

      if (typeof window !== 'undefined' && window.examEngine && typeof window.examEngine.matchesClassLevel === 'function') {
        return window.examEngine.matchesClassLevel(rawStr, cleanTarget);
      }
      return rawStr.toUpperCase() === cleanTarget.toUpperCase();
    };

    const canonicalDay = this._normalizeIndoWeekdayName(dayName);

    // 1) Jika hari diketahui (misal dari jadwal ujian / input Hari), cocokkan jadwal mingguan hari tersebut dulu
    if (canonicalDay) {
      const exactDayMatch = pengawasList.find(t => {
        const normSched = this.normalizePengawasRoomSchedule(t.roomSchedule);
        return Boolean(normSched[canonicalDay] && matchesTargetStr(normSched[canonicalDay]));
      });
      if (exactDayMatch) return exactDayMatch;
    }

    // 2) Cocokkan Ruang Tetap (kolom classes / ruang tetap pada akun Pengawas)
    const fixedMatch = pengawasList.find(t => t.classes && matchesTargetStr(t.classes));
    if (fixedMatch) return fixedMatch;

    // 3) Jika hari belum diisi sama sekali, cek hari aktif (hari ini) dulu, baru fallback ke hari mana saja
    if (!canonicalDay) {
      const activeDay = this._normalizeIndoWeekdayName(this.getPengawasActiveDayName(null));
      if (activeDay) {
        const todayMatch = pengawasList.find(t => {
          const normSched = this.normalizePengawasRoomSchedule(t.roomSchedule);
          return Boolean(normSched[activeDay] && matchesTargetStr(normSched[activeDay]));
        });
        if (todayMatch) return todayMatch;
      }
      const anyDayMatch = pengawasList.find(t => {
        const normSched = this.normalizePengawasRoomSchedule(t.roomSchedule);
        return Object.values(normSched).some(rm => rm && matchesTargetStr(rm));
      });
      if (anyDayMatch) return anyDayMatch;
    }

    // 4) Hanya fallback jika hanya ada 1 pengawas yang benar-benar fleksibel (tanpa ruang/jadwal khusus)
    if (pengawasList.length === 1) {
      const onlyP = pengawasList[0];
      const hasStatic = Boolean(String(onlyP.classes || '').trim());
      const hasWeekly = Object.keys(this.normalizePengawasRoomSchedule(onlyP.roomSchedule)).length > 0;
      if (!hasStatic && !hasWeekly) return onlyP;
    }

    return null;
  }

  _extractCleanNumericNip(rawVal) {
    let s = String(rawVal || '').trim();
    if (!s || s === '-') return '';
    s = s.replace(/^NIP\.?\s*[:\-]?\s*/i, '').trim();
    const digits = s.replace(/\D/g, '');
    if (digits.length >= 6 && /^[\d\s.\-]+$/.test(s)) {
      return s;
    }
    return '';
  }

  _normalizePersonBaseName(rawName) {
    return String(rawName || '')
      .toLowerCase()
      .split(',')[0]
      .replace(/^(drs?\.|h\.|hj\.|ir\.|prof\.)\s*/gi, '')
      .replace(/[^a-z0-9]/g, '')
      .trim();
  }

  resolveTeacherOfficialNip(teacher) {
    if (!teacher) return '';
    const directOfficial = String(teacher.officialNip || '').trim();
    if (directOfficial && directOfficial !== '-') {
      const cleanedOfficial = directOfficial.replace(/^NIP\.?\s*[:\-]?\s*/i, '').trim();
      if (cleanedOfficial && cleanedOfficial !== '-') return cleanedOfficial;
    }

    const fromOwnNip = this._extractCleanNumericNip(teacher.nip);
    if (fromOwnNip) return fromOwnNip;

    const allTeachers = this.getAllTeachers() || [];
    const targetExactName = String(teacher.name || '').trim().toLowerCase();
    const targetBaseName = this._normalizePersonBaseName(teacher.name);

    if (targetExactName) {
      const exactMatch = allTeachers.find(t =>
        t && t.id !== teacher.id &&
        String(t.name || '').trim().toLowerCase() === targetExactName &&
        (String(t.officialNip || '').trim() || this._extractCleanNumericNip(t.nip))
      );
      if (exactMatch) {
        const off = String(exactMatch.officialNip || '').replace(/^NIP\.?\s*[:\-]?\s*/i, '').trim();
        return (off && off !== '-') ? off : this._extractCleanNumericNip(exactMatch.nip);
      }
    }

    if (targetBaseName && targetBaseName.length >= 4) {
      const baseMatch = allTeachers.find(t =>
        t && t.id !== teacher.id &&
        this._normalizePersonBaseName(t.name) === targetBaseName &&
        (String(t.officialNip || '').trim() || this._extractCleanNumericNip(t.nip))
      );
      if (baseMatch) {
        const off = String(baseMatch.officialNip || '').replace(/^NIP\.?\s*[:\-]?\s*/i, '').trim();
        return (off && off !== '-') ? off : this._extractCleanNumericNip(baseMatch.nip);
      }
    }

    return '';
  }

  getAllConfiguredPengawasRooms() {
    const pengawasList = (this.getAllTeachers() || []).filter(t => t && this.isPengawasUser(t));
    const roomMap = new Map();
    const addToken = (rawTok) => {
      const tok = String(rawTok || '').trim();
      if (!tok || /^(semua|all|semua\s*ruang|semua\s*kelas|-)$/i.test(tok)) return;
      if (!/^(ruang|ruangan|lab|aula|r\.?\s*\d|\d{1,2}$)/i.test(tok)) return;
      let display = tok;
      if (/^\d{1,2}$/.test(tok)) {
        display = `Ruang ${parseInt(tok, 10)}`;
      } else if (/^r\.?\s*0*(\d+)$/i.test(tok)) {
        const m = tok.match(/^r\.?\s*0*(\d+)$/i);
        display = `Ruang ${parseInt(m[1], 10)}`;
      } else {
        display = tok.replace(/^ruang(?:an)?\s*/i, 'Ruang ').replace(/\s+/g, ' ').trim();
      }
      const key = this.normalizeRoomKey(display);
      if (key && !roomMap.has(key)) {
        roomMap.set(key, display);
      }
    };

    pengawasList.forEach(t => {
      if (t.classes) {
        String(t.classes).split(/[,;/]+/).forEach(addToken);
      }
      const sched = this.normalizePengawasRoomSchedule(t.roomSchedule);
      Object.values(sched).forEach(val => {
        String(val || '').split(/[,;/]+/).forEach(addToken);
      });
    });

    const list = Array.from(roomMap.values());
    if (typeof window !== 'undefined' && window.studentManager && typeof window.studentManager.compareRoomNames === 'function') {
      return list.sort((a, b) => window.studentManager.compareRoomNames(a, b));
    }
    return list.sort((a, b) => String(a).localeCompare(String(b), 'id', { numeric: true }));
  }

  searchTeachers(query = "", roleFilter = "ALL") {
    const q = String(query || "").trim().toLowerCase();
    const rf = String(roleFilter || "ALL").trim().toLowerCase();
    return this.teachers.filter(t => {
      if (!t) return false;
      const isAdm = t.role === 'admin' || t.id === 'admin';
      const roleVal = isAdm ? 'admin' : (String(t.role || '').toLowerCase() === 'pengawas' ? 'pengawas' : 'guru');
      if (rf !== 'all' && roleVal !== rf) return false;
      if (!q) return true;
      const roomSchedText = t.roomSchedule ? Object.values(t.roomSchedule).join(' ').toLowerCase() : '';
      return (t.name && t.name.toLowerCase().includes(q)) ||
        (t.nip && String(t.nip).toLowerCase().includes(q)) ||
        (t.subject && t.subject.toLowerCase().includes(q)) ||
        (t.classes && String(t.classes).toLowerCase().includes(q)) ||
        (roomSchedText && roomSchedText.includes(q));
    });
  }

  addTeacher({ name, nip, officialNip = "", subject, classes, pin, role = "guru", roomSchedule = null }) {
    const cleanName = String(name || "").trim();
    const cleanNip = String(nip || "").trim();
    const cleanOfficialNip = String(officialNip || "").trim();
    const cleanRole = String(role || "guru").trim().toLowerCase() === "pengawas" ? "pengawas" : "guru";
    let cleanSubject = String(subject || "").trim();
    if (cleanRole === "pengawas" && !cleanSubject) {
      cleanSubject = "Semua Mapel Aktif (Pengawas Ruang)";
    }
    const cleanClasses = String(classes || "").trim().toUpperCase();
    const cleanPin = String(pin || (cleanRole === "pengawas" ? "pengawas123" : "guru123")).trim();

    if (!cleanName || !cleanNip || (cleanRole !== "pengawas" && !cleanSubject)) {
      return { success: false, message: cleanRole === "pengawas" ? "Nama Pengawas dan NIP/ID Login wajib diisi!" : "Nama Guru, NIP, dan Mata Pelajaran wajib diisi!" };
    }

    const existingSameRole = this.teachers.find(t =>
      t.role !== 'admin' && t.id !== 'admin' &&
      String(t.nip || '').trim().toLowerCase() === cleanNip.toLowerCase() &&
      (String(t.role || 'guru').trim().toLowerCase() === 'pengawas' ? 'pengawas' : 'guru') === cleanRole
    );
    if (existingSameRole) {
      const roleLbl = cleanRole === 'pengawas' ? 'Pengawas Ruang' : 'Guru Mapel';
      return { success: false, message: `NIP/ID ${cleanNip} sudah terdaftar sebagai ${roleLbl} (${existingSameRole.name})!` };
    }

    const existingOtherRole = this.teachers.find(t =>
      t.role !== 'admin' && t.id !== 'admin' &&
      String(t.nip || '').trim().toLowerCase() === cleanNip.toLowerCase() &&
      (String(t.role || 'guru').trim().toLowerCase() === 'pengawas' ? 'pengawas' : 'guru') !== cleanRole
    );
    if (existingOtherRole && String(existingOtherRole.pin || '').trim() === cleanPin) {
      const otherLbl = cleanRole === 'pengawas' ? 'Guru Mapel' : 'Pengawas Ruang';
      const suggestedPin = cleanRole === 'pengawas' ? 'pengawas123' : 'guru123';
      return {
        success: false,
        message: `NIP ${cleanNip} juga digunakan akun ${otherLbl} dengan PIN yang sama. Gunakan PIN berbeda untuk akun baru ini (misal: ${suggestedPin}) agar akun Guru dan Pengawas tidak bentrok saat login!`
      };
    }

    const newId = (cleanRole === 'pengawas' ? 'pengawas_' : 'guru_') + Date.now();
    const cleanRoomSchedule = cleanRole === 'pengawas' ? this.normalizePengawasRoomSchedule(roomSchedule) : {};
    const newTeacher = {
      id: newId,
      nip: cleanNip,
      officialNip: cleanOfficialNip,
      name: cleanName,
      subject: cleanSubject,
      classes: cleanClasses,
      role: cleanRole,
      pin: cleanPin
    };
    if (Object.keys(cleanRoomSchedule).length > 0) {
      newTeacher.roomSchedule = cleanRoomSchedule;
    }

    this.teachers.push(newTeacher);
    this.saveTeachers(this.teachers);
    return { success: true, teacher: newTeacher };
  }

  deleteTeacher(teacherId) {
    const teacher = this.teachers.find(t => t.id === teacherId);
    if (!teacher) {
      return { success: false, message: "Data guru tidak ditemukan!" };
    }
    if (teacher.role === 'admin' || teacher.id === 'admin') {
      return { success: false, message: "Akun Admin Utama tidak boleh dihapus!" };
    }

    this.teachers = this.teachers.filter(t => t.id !== teacherId);
    this.saveTeachers(this.teachers);
    return { success: true, message: `Akun ${teacher.name} berhasil dihapus.` };
  }

  updateTeacherProfile(teacherId, { name, nip, officialNip, subject, classes, pin, role, roomSchedule }) {
    const target = this.teachers.find(t => t.id === teacherId);
    if (!target) {
      return { success: false, message: "Data guru tidak ditemukan!" };
    }

    const isSuperAdmin = target.role === 'admin' || target.id === 'admin';
    const nextRole = isSuperAdmin
      ? 'admin'
      : (role !== undefined ? (String(role).trim().toLowerCase() === 'pengawas' ? 'pengawas' : 'guru') : (String(target.role || 'guru').trim().toLowerCase() === 'pengawas' ? 'pengawas' : 'guru'));
    const nextNip = nip ? String(nip).trim() : String(target.nip || '').trim();
    const nextPin = pin ? String(pin).trim() : String(target.pin || '').trim();

    if (!isSuperAdmin && nextNip) {
      const sameRoleDup = this.teachers.find(t =>
        t.id !== teacherId &&
        t.role !== 'admin' && t.id !== 'admin' &&
        String(t.nip || '').trim().toLowerCase() === nextNip.toLowerCase() &&
        (String(t.role || 'guru').trim().toLowerCase() === 'pengawas' ? 'pengawas' : 'guru') === nextRole
      );
      if (sameRoleDup) {
        const roleLbl = nextRole === 'pengawas' ? 'Pengawas Ruang' : 'Guru Mapel';
        return { success: false, message: `NIP/ID ${nextNip} sudah dipakai akun ${roleLbl} lain (${sameRoleDup.name})!` };
      }

      const otherRoleDup = this.teachers.find(t =>
        t.id !== teacherId &&
        t.role !== 'admin' && t.id !== 'admin' &&
        String(t.nip || '').trim().toLowerCase() === nextNip.toLowerCase() &&
        (String(t.role || 'guru').trim().toLowerCase() === 'pengawas' ? 'pengawas' : 'guru') !== nextRole
      );
      if (otherRoleDup && String(otherRoleDup.pin || '').trim() === nextPin) {
        const otherLbl = nextRole === 'pengawas' ? 'Guru Mapel' : 'Pengawas Ruang';
        return {
          success: false,
          message: `NIP ${nextNip} juga memiliki akun ${otherLbl} dengan PIN yang sama. Gunakan PIN berbeda agar saat login Guru & Pengawas tidak tertukar!`
        };
      }
    }

    this.teachers = this.teachers.map(t => {
      if (t.id === teacherId) {
        let nextSubject = subject !== undefined ? String(subject).trim() : t.subject;
        if (nextRole === 'pengawas' && !nextSubject) {
          nextSubject = t.subject || "Semua Mapel Aktif (Pengawas Ruang)";
        }
        const nextOfficialNip = officialNip !== undefined ? String(officialNip).trim() : (t.officialNip || '');
        const nextTeacherObj = {
          ...t,
          name: name ? String(name).trim() : t.name,
          nip: nextNip,
          officialNip: nextOfficialNip,
          subject: nextSubject,
          classes: classes !== undefined ? String(classes).trim().toUpperCase() : (t.classes || ""),
          role: nextRole,
          pin: nextPin
        };
        if (nextRole === 'pengawas') {
          const nextSchedRaw = roomSchedule !== undefined ? roomSchedule : t.roomSchedule;
          const normSched = this.normalizePengawasRoomSchedule(nextSchedRaw);
          if (Object.keys(normSched).length > 0) nextTeacherObj.roomSchedule = normSched;
          else delete nextTeacherObj.roomSchedule;
        } else {
          delete nextTeacherObj.roomSchedule;
        }
        return nextTeacherObj;
      }
      return t;
    });

    this.saveTeachers(this.teachers);

    if (this.currentTeacher && this.currentTeacher.id === teacherId) {
      const freshSelf = this.teachers.find(t => t.id === teacherId);
      if (freshSelf) {
        this._inMemoryPin = String(newPin || freshSelf.pin || '').trim();
        this.currentTeacher = this._stripTeacherSecretForStorage(freshSelf);
        try {
          localStorage.setItem('cbt_logged_teacher_session', JSON.stringify(this.currentTeacher));
          sessionStorage.setItem('cbt_logged_teacher', JSON.stringify(this.currentTeacher));
        } catch (e) {}
      }
    }
    return { success: true };
  }

  resetAllTeacherPasswords(defaultPin = "guru123") {
    let count = 0;
    this.teachers = this.teachers.map(t => {
      if (t.role !== 'admin') {
        count++;
        return { ...t, pin: defaultPin };
      }
      return t;
    });
    this.saveTeachers(this.teachers);
    return { success: true, count };
  }

  _completeStaffLogin(teacher, directoryPool = null) {
    this.isAuthenticated = true;
    if (teacher && teacher.pin) {
      this._inMemoryPin = String(teacher.pin).trim();
    }
    this.currentTeacher = this._stripTeacherSecretForStorage({ ...teacher });
    this.selectedSubjectFilter = 'ALL';
    this.selectedClassFilter = 'ALL';

    try {
      localStorage.setItem('cbt_logged_teacher_session', JSON.stringify(this.currentTeacher));
      sessionStorage.setItem('cbt_logged_teacher', JSON.stringify(this.currentTeacher));
    } catch (e) {}

    const isSuperAdmin = this.currentTeacher.role === 'admin' || this.currentTeacher.id === 'admin';
    const vault = decodeCbtOfflineVault();
    const isOffline = !(typeof window !== 'undefined' && window.supabaseSync && window.supabaseSync.isCloudConfigured());

    if (isSuperAdmin) {
      const curLocalTeachers = Array.isArray(this.teachers) ? this.teachers : [];
      const vaultTeachers = (vault && Array.isArray(vault.teachers)) ? vault.teachers : [];
      const curTeachersDefault = this.isDefaultTeachersOnly(curLocalTeachers);
      const vaultTeachersCustom = vaultTeachers.length > 0 && !this.isDefaultTeachersOnly(vaultTeachers);
      const fullTeachers = (Array.isArray(directoryPool) && directoryPool.length > 0)
        ? this._normalizeTeachersArray(directoryPool)
        : ((vaultTeachersCustom && (curTeachersDefault || vaultTeachers.length >= curLocalTeachers.length)) || (!vaultTeachersCustom && vaultTeachers.length > curLocalTeachers.length)
          ? this._normalizeTeachersArray(vaultTeachers)
          : (curLocalTeachers.length > 1 ? this._normalizeTeachersArray(curLocalTeachers) : this._getOfflineCandidateTeachers()));
      this.teachers = fullTeachers;
      try {
        localStorage.setItem('cbt_teachers_list', JSON.stringify(this.teachers));
      } catch (e) {}

      if (typeof window !== 'undefined' && window.studentManager) {
        const loadedStudents = window.studentManager.loadStudents();
        const vaultStudents = (vault && Array.isArray(vault.students)) ? vault.students : [];
        const loadedIsSample = typeof window.isSampleStudentRoster === 'function' ? window.isSampleStudentRoster(loadedStudents) : loadedStudents.length <= 15;
        const vaultIsSample = typeof window.isSampleStudentRoster === 'function' ? window.isSampleStudentRoster(vaultStudents) : vaultStudents.length <= 15;
        if (vaultStudents.length > 0 && ((loadedIsSample && !vaultIsSample) || (vaultStudents.length > loadedStudents.length && (isOffline || loadedStudents.length <= 15)))) {
          window.studentManager.saveStudents(vaultStudents, true);
        } else {
          window.studentManager.students = loadedStudents;
        }
      }
    } else {
      try { localStorage.removeItem('cbt_teachers_list'); } catch (e) {}
      this.teachers = Array.isArray(directoryPool) && directoryPool.length > 0
        ? this._sanitizeTeachersListForGuru(directoryPool)
        : [this.currentTeacher];
    }

    if (vault) {
      if (Array.isArray(vault.results) && vault.results.length > 0) {
        try {
          const curArr = this._getCachedResults();
          if (isOffline || curArr.length === 0 || vault.results.length > curArr.length) {
            const mergedMap = new Map();
            [...curArr, ...vault.results].forEach(r => {
              if (!r || !r.id) return;
              const k = String(r.id);
              const prev = mergedMap.get(k);
              if (!prev || (prev.finalScore === undefined && r.finalScore !== undefined)) {
                mergedMap.set(k, r);
              }
            });
            this._saveCachedResults(Array.from(mergedMap.values()));
          }
        } catch (e) {}
      }
      if (Array.isArray(vault.questions) && vault.questions.length > 0 && typeof window !== 'undefined' && window.examEngine) {
        const curQs = Array.isArray(window.examEngine.questions) ? window.examEngine.questions : [];
        if (isOffline || curQs.length <= 10 || vault.questions.length > curQs.length) {
          window.examEngine.saveQuestions(vault.questions, true);
        }
      }
    }

    if (!this.isPengawasUser(this.currentTeacher) && typeof window !== 'undefined' && window.examEngine && typeof window.examEngine.restorePrivilegedQuestionsMode === 'function') {
      window.examEngine.restorePrivilegedQuestionsMode();
    }

    return { success: true, teacher: this.currentTeacher };
  }

  login(identifier, pinInput, directoryOverride = null) {
    const cleanId = String(identifier || "").trim().toLowerCase();
    const cleanPin = String(pinInput || "").trim();

    if (!cleanId) {
      return { success: false, message: "Harap masukkan Username / NIP!" };
    }
    if (!cleanPin) {
      return { success: false, message: "Harap masukkan PIN / Kata Sandi!" };
    }

    const pool = (Array.isArray(directoryOverride) && directoryOverride.length > 0)
      ? this._normalizeTeachersArray(directoryOverride)
      : (this.teachers && this.teachers.length > 0 ? this.teachers : this._getOfflineCandidateTeachers());

    let teacher = null;
    const matchBuckets = [
      pool.filter(t => String(t.nip || '').trim().toLowerCase() === cleanId),
      pool.filter(t => String(t.id || '').trim().toLowerCase() === cleanId),
      pool.filter(t => String(t.name || '').trim().toLowerCase() === cleanId)
    ];

    for (const candidates of matchBuckets) {
      if (candidates.length > 0) {
        const pinMatched = candidates.find(t => String(t.pin || '').trim() === cleanPin);
        if (pinMatched) {
          teacher = pinMatched;
          break;
        }
        if (!teacher) teacher = candidates[0];
      }
    }

    if (
      !teacher && (
        cleanId === 'admin' ||
        cleanId === 'proktor' ||
        cleanId === 'superadmin' ||
        cleanId === '198501012010011001'
      )
    ) {
      teacher = pool.find(t => t.id === 'admin' || t.role === 'admin');
    }

    if (!teacher) {
      return {
        success: false,
        message: "Username / NIP tidak terdaftar! Periksa kembali atau hubungi Admin."
      };
    }

    const expectedPin = String(teacher.pin || '').trim();
    if (!expectedPin || cleanPin !== expectedPin) {
      return { success: false, message: "PIN / Kata Sandi salah!" };
    }

    return this._completeStaffLogin(teacher, pool);
  }

  async loginWithCloud(identifier, pinInput) {
    const cleanId = String(identifier || "").trim();
    const cleanPin = String(pinInput || "").trim();
    if (!cleanId || !cleanPin) {
      return { success: false, message: "Harap masukkan Username / NIP dan PIN!" };
    }

    if (typeof window !== 'undefined' && window.supabaseSync && window.supabaseSync.isCloudConfigured()) {
      const rpcRes = await window.supabaseSync.verifyTeacherLoginRpc(cleanId, cleanPin);
      if (rpcRes && rpcRes.success && rpcRes.teacher) {
        this._inMemoryPin = cleanPin;
        const loggedTeacher = this._stripTeacherSecretForStorage({ ...rpcRes.teacher });
        return this._completeStaffLogin(loggedTeacher, null);
      }
      const allowCloudFallback = Boolean(
        !rpcRes || rpcRes.rpcUnavailable || rpcRes.not_seeded || rpcRes.cloudRestricted || rpcRes.networkError
      );
      if (!allowCloudFallback) {
        return {
          success: false,
          message: rpcRes.message || "Username / NIP atau Kata Sandi (PIN) tidak sesuai!"
        };
      }

      // Mode Kompatibilitas Pra-SQL / Belum Ter-seed: tarik direktori ke memori sementara tanpa menulis localStorage pada login gagal
      if (!rpcRes || (!rpcRes.cloudRestricted && !rpcRes.networkError)) {
        if (typeof window.supabaseSync.pullAuthDirectoryFallback === 'function') {
          const dirRes = await window.supabaseSync.pullAuthDirectoryFallback();
          const cloudTeachers = dirRes && dirRes.state && Array.isArray(dirRes.state.cbt_teachers_list)
            ? dirRes.state.cbt_teachers_list
            : null;
          if (cloudTeachers && cloudTeachers.length > 0) {
            return this.login(cleanId, cleanPin, cloudTeachers);
          }
        }
      }

      const localRes = this.login(cleanId, cleanPin, this._getOfflineCandidateTeachers());
      if (localRes && localRes.success && rpcRes && (rpcRes.cloudRestricted || rpcRes.networkError)) {
        localRes.offlineFallback = true;
        localRes.cloudRestricted = Boolean(rpcRes.cloudRestricted);
        localRes.cloudErrorMessage = rpcRes.message || '';
      }
      return localRes;
    }

    return this.login(cleanId, cleanPin, this._getOfflineCandidateTeachers());
  }

  getCurrentTeacher() {
    if (!this.isAuthenticated) return null;
    if (!this.currentTeacher) {
      this.currentTeacher = this.restoreSession();
    } else if (
      this.currentTeacher.id &&
      (this.currentTeacher.role === 'admin' || this.currentTeacher.id === 'admin') &&
      Array.isArray(this.teachers)
    ) {
      const fresh = this.teachers.find(t => t.id === this.currentTeacher.id);
      if (fresh) this.currentTeacher = fresh;
    }
    return this.currentTeacher;
  }

  isDefaultTeachersOnly(list = null) {
    const arr = Array.isArray(list) ? list : this.teachers;
    if (typeof window !== 'undefined' && typeof window.isDefaultTeachersList === 'function') {
      return window.isDefaultTeachersList(arr);
    }
    return !Array.isArray(arr) || arr.length === 0;
  }

  isDefaultQuestionsOnly(list = null) {
    const arr = Array.isArray(list)
      ? list
      : (typeof window !== 'undefined' && window.examEngine && Array.isArray(window.examEngine.questions) ? window.examEngine.questions : []);
    if (typeof window !== 'undefined' && window.examEngine && typeof window.examEngine.isDefaultQuestionsOnly === 'function') {
      return window.examEngine.isDefaultQuestionsOnly(arr);
    }
    return !Array.isArray(arr) || arr.length === 0;
  }

  persistOfflineVaultSnapshot() {
    try {
      const prevVault = decodeCbtOfflineVault() || {};
      const curResults = this._getCachedResults();
      const curTeachers = (this.isSuperAdminUser() && Array.isArray(this.teachers) && this.teachers.length > 0)
        ? this.teachers
        : [];
      const curStudents = (this.isSuperAdminUser() && typeof window !== 'undefined' && window.studentManager)
        ? window.studentManager.getAllStudents()
        : [];
      const curQuestions = (typeof window !== 'undefined' && window.examEngine && Array.isArray(window.examEngine.questions))
        ? window.examEngine.questions
        : [];
      const curSchedules = (this.isSuperAdminUser() && Array.isArray(this.schedules)) ? this.schedules : [];
      const curSchoolConfig = (this.isSuperAdminUser() && typeof this.getSchoolConfig === 'function') ? this.getSchoolConfig() : null;
      const curExamConfig = (this.isSuperAdminUser() && typeof window !== 'undefined' && window.examEngine) ? window.examEngine.config : null;

      const prevTeachers = Array.isArray(prevVault.teachers) ? prevVault.teachers : [];
      const prevStudents = Array.isArray(prevVault.students) ? prevVault.students : [];
      const prevQuestions = Array.isArray(prevVault.questions) ? prevVault.questions : [];
      const prevResults = Array.isArray(prevVault.results) ? prevVault.results : [];
      const prevSchedules = Array.isArray(prevVault.schedules) ? prevVault.schedules : [];

      const isSampleStudents = (arr) => (typeof window !== 'undefined' && typeof window.isSampleStudentRoster === 'function')
        ? window.isSampleStudentRoster(arr)
        : (!Array.isArray(arr) || arr.length <= 15);

      const pickBestTeachers = () => {
        if (curTeachers.length === 0) return prevTeachers;
        const curDef = this.isDefaultTeachersOnly(curTeachers);
        const prevDef = this.isDefaultTeachersOnly(prevTeachers);
        if (prevTeachers.length > 0 && !prevDef && curDef) return prevTeachers;
        if (!curDef && (prevDef || curTeachers.length >= prevTeachers.length)) return curTeachers;
        return curTeachers.length >= prevTeachers.length ? curTeachers : prevTeachers;
      };

      const pickBestStudents = () => {
        if (curStudents.length === 0) return prevStudents;
        const curSamp = isSampleStudents(curStudents);
        const prevSamp = isSampleStudents(prevStudents);
        if (prevStudents.length > 0 && !prevSamp && curSamp) return prevStudents;
        if (!curSamp && (prevSamp || curStudents.length >= prevStudents.length)) return curStudents;
        return curStudents.length >= prevStudents.length ? curStudents : prevStudents;
      };

      const pickBestQuestions = () => {
        if (curQuestions.length === 0) return prevQuestions;
        const curDefQ = this.isDefaultQuestionsOnly(curQuestions);
        const prevDefQ = this.isDefaultQuestionsOnly(prevQuestions);
        if (prevQuestions.length > 0 && !prevDefQ && curDefQ) return prevQuestions;
        if (!curDefQ && (prevDefQ || curQuestions.length >= prevQuestions.length)) return curQuestions;
        return curQuestions.length >= prevQuestions.length ? curQuestions : prevQuestions;
      };

      const vaultPayload = {
        savedAt: new Date().toISOString(),
        teachers: pickBestTeachers(),
        students: pickBestStudents(),
        questions: pickBestQuestions(),
        results: (Array.isArray(curResults) && curResults.length >= prevResults.length && curResults.length > 0) ? curResults : prevResults,
        schedules: (curSchedules.length >= prevSchedules.length && curSchedules.length > 0) ? curSchedules : prevSchedules,
        schoolConfig: (curSchoolConfig && (curSchoolConfig.kopSuratImage || curSchoolConfig.schoolName)) ? curSchoolConfig : (prevVault.schoolConfig || curSchoolConfig || null),
        examConfig: (curExamConfig && curExamConfig.examTitle) ? curExamConfig : (prevVault.examConfig || curExamConfig || null)
      };
      if (
        vaultPayload.teachers.length > 0 ||
        vaultPayload.students.length > 0 ||
        vaultPayload.questions.length > 0 ||
        vaultPayload.results.length > 0
      ) {
        const sealed = encodeCbtOfflineVault(vaultPayload);
        if (sealed) localStorage.setItem(CBT_OFFLINE_VAULT_STORAGE_KEY, sealed);
      }
    } catch (e) {}
  }

  async readOfflineRecoverySnapshot() {
    const vault = decodeCbtOfflineVault();
    let idbQuestions = [];
    if (typeof window !== 'undefined' && window.examEngine && typeof window.examEngine.readFullQuestionsFromIdb === 'function') {
      idbQuestions = await window.examEngine.readFullQuestionsFromIdb().catch(() => []);
    }
    const vaultTeachers = vault && Array.isArray(vault.teachers) ? vault.teachers : [];
    const vaultStudents = vault && Array.isArray(vault.students) ? vault.students : [];
    const vaultQuestions = vault && Array.isArray(vault.questions) ? vault.questions : [];
    const vaultResults = vault && Array.isArray(vault.results) ? vault.results : [];
    const vaultSchedules = vault && Array.isArray(vault.schedules) ? vault.schedules : [];

    const qMergedMap = new Map();
    [...vaultQuestions, ...idbQuestions].forEach(q => {
      if (!q || q.id === undefined || q.id === null) return;
      const k = String(q.id);
      const prev = qMergedMap.get(k);
      if (!prev) {
        qMergedMap.set(k, q);
      } else {
        const prevImgLen = String(prev.image || '').length + String(prev.passageImage || '').length;
        const nextImgLen = String(q.image || '').length + String(q.passageImage || '').length;
        const prevHasKey = this._hasQuestionKeyMaterial(prev);
        const nextHasKey = this._hasQuestionKeyMaterial(q);
        qMergedMap.set(k, {
          ...prev,
          ...q,
          image: nextImgLen >= prevImgLen ? (q.image || prev.image) : prev.image,
          passageImage: nextImgLen >= prevImgLen ? (q.passageImage || prev.passageImage) : prev.passageImage,
          correctAnswer: (nextHasKey && q.correctAnswer !== undefined) ? q.correctAnswer : prev.correctAnswer,
          statements: (Array.isArray(q.statements) && q.statements.some(s => s && s.correct)) ? q.statements : (prev.statements || q.statements)
        });
      }
    });
    const combinedQuestions = Array.from(qMergedMap.values());

    return {
      hasVault: Boolean(vault),
      savedAt: vault && vault.savedAt ? vault.savedAt : '',
      teachers: vaultTeachers,
      students: vaultStudents,
      questions: combinedQuestions,
      vaultQuestionsCount: vaultQuestions.length,
      idbQuestionsCount: idbQuestions.length,
      results: vaultResults,
      schedules: vaultSchedules,
      schoolConfig: vault && vault.schoolConfig ? vault.schoolConfig : null,
      examConfig: vault && vault.examConfig ? vault.examConfig : null,
      teachersIsDefault: this.isDefaultTeachersOnly(vaultTeachers),
      studentsIsSample: typeof window !== 'undefined' && typeof window.isSampleStudentRoster === 'function'
        ? window.isSampleStudentRoster(vaultStudents)
        : vaultStudents.length <= 15,
      questionsIsDefault: this.isDefaultQuestionsOnly(combinedQuestions)
    };
  }

  async restoreFromOfflineVault(options = {}) {
    if (!this.isSuperAdminUser()) {
      return { success: false, message: "Hanya Super Admin yang dapat memulihkan data dari brankas browser." };
    }
    const snap = await this.readOfflineRecoverySnapshot();
    const hasAnyReal =
      (snap.teachers.length > 0 && !snap.teachersIsDefault) ||
      (snap.students.length > 0 && !snap.studentsIsSample) ||
      (snap.questions.length > 0 && !snap.questionsIsDefault) ||
      snap.results.length > 0;

    if (!hasAnyReal && snap.students.length === 0 && snap.questions.length === 0) {
      return {
        success: false,
        message: "Brankas darurat (cbt_offline_vault_v1) dan cache IndexedDB di browser ini kosong atau hanya berisi data contoh."
      };
    }

    let restoredTeachers = 0;
    let restoredStudents = 0;
    let restoredQuestions = 0;
    let restoredResults = 0;
    let restoredSchedules = 0;

    if (snap.teachers.length > 0 && (!snap.teachersIsDefault || this.isDefaultTeachersOnly(this.teachers))) {
      this.saveTeachers(snap.teachers, true);
      restoredTeachers = this.teachers.length;
    }
    if (snap.students.length > 0 && window.studentManager && (!snap.studentsIsSample || (typeof window.isSampleStudentRoster === 'function' && window.isSampleStudentRoster(window.studentManager.getAllStudents())))) {
      window.studentManager.saveStudents(snap.students, true);
      restoredStudents = window.studentManager.getStudentCount();
    }
    if (snap.schedules.length > 0 && (this.schedules.length === 0 || options.overwriteSchedules)) {
      this.saveSchedules(snap.schedules, true);
      restoredSchedules = this.schedules.length;
    }
    if (snap.schoolConfig && typeof snap.schoolConfig === 'object' && options.restoreConfigs !== false) {
      const curCfg = this.getSchoolConfig();
      if (!curCfg.kopSuratImage && snap.schoolConfig.kopSuratImage) {
        this.saveSchoolConfig(snap.schoolConfig, true);
      }
    }
    if (snap.results.length > 0) {
      try {
        const curRes = this._getCachedResults();
        const mapRes = new Map();
        [...curRes, ...snap.results].forEach(r => {
          if (r && r.id) mapRes.set(String(r.id), r);
        });
        const mergedRes = Array.from(mapRes.values());
        this._saveCachedResults(mergedRes);
        restoredResults = mergedRes.length;
      } catch (e) {}
    }
    if (snap.questions.length > 0 && window.examEngine) {
      const curQs = Array.isArray(window.examEngine.questions) ? window.examEngine.questions : [];
      if (snap.questions.length >= curQs.length || !snap.questionsIsDefault) {
        let ordered = snap.questions;
        if (typeof window.examEngine.ensureQuestionsSortOrder === 'function') {
          ordered = window.examEngine.ensureQuestionsSortOrder(ordered, { preserveExisting: true });
        }
        if (typeof window.examEngine.sortQuestionsByOrder === 'function') {
          ordered = window.examEngine.sortQuestionsByOrder(ordered);
        }
        window.examEngine.saveQuestions(ordered, true);
        if (window.supabaseSync) {
          if (typeof window.supabaseSync.setLocalQuestionsAuthoritative === 'function') {
            window.supabaseSync.setLocalQuestionsAuthoritative(true);
          }
          if (typeof window.supabaseSync.markQuestionsPendingUpsert === 'function') {
            window.supabaseSync.markQuestionsPendingUpsert(window.examEngine.questions);
          }
        }
        restoredQuestions = window.examEngine.questions.length;
      }
    }

    this.persistOfflineVaultSnapshot();

    let cloudSync = null;
    if (options.syncToCloud && window.supabaseSync && window.supabaseSync.isCloudConfigured()) {
      cloudSync = await this.syncRestoredBackupToCloud(window.examEngine ? window.examEngine.questions : null);
    }

    return {
      success: true,
      restoredTeachers,
      restoredStudents,
      restoredQuestions,
      restoredResults,
      restoredSchedules,
      savedAt: snap.savedAt,
      cloudSync
    };
  }

  logout() {
    const syncMgr = (typeof window !== 'undefined' && window.supabaseSync) ? window.supabaseSync : null;
    const isCloud = Boolean(syncMgr && syncMgr.isCloudConfigured());
    this.persistOfflineVaultSnapshot();

    this.isAuthenticated = false;
    this.currentTeacher = null;
    this._inMemoryPin = '';
    this.teachers = [];
    this.selectedSubjectFilter = 'ALL';
    this.selectedClassFilter = 'ALL';
    if (syncMgr && typeof syncMgr.logoutServerSession === 'function') {
      syncMgr.logoutServerSession().catch(() => {});
    }
    if (syncMgr && typeof syncMgr.clearCachedCloudResults === 'function') {
      syncMgr.clearCachedCloudResults();
    }
    try {
      localStorage.removeItem('cbt_logged_teacher_session');
      localStorage.removeItem('cbt_active_admin_tab');
      localStorage.removeItem('cbt_teachers_list');
      localStorage.removeItem('cbt_students_list');
      localStorage.removeItem('cbt_exam_results');
      sessionStorage.removeItem('cbt_logged_teacher');
      sessionStorage.removeItem('cbt_guru_roster_cache');
    } catch (e) {}

    if (isCloud && Array.isArray(this.schedules)) {
      this.schedules = this.schedules.map(s => {
        if (!s || typeof s !== 'object') return s;
        const { token, ...rest } = s;
        return rest;
      });
    }

    if (typeof window !== 'undefined') {
      if (window.studentManager && typeof window.studentManager.scrubSensitiveDataForStudentMode === 'function') {
        window.studentManager.scrubSensitiveDataForStudentMode();
      }
      if (window.examEngine && typeof window.examEngine.enterStudentPrivacyMode === 'function') {
        window.examEngine.enterStudentPrivacyMode();
      }
    }
  }

  updateTeacherPin(teacherId, newPin) {
    this.teachers = this.teachers.map(t => {
      if (t.id === teacherId) {
        return { ...t, pin: String(newPin).trim() };
      }
      return t;
    });
    this.saveTeachers(this.teachers);

    if (this.currentTeacher && this.currentTeacher.id === teacherId) {
      this._inMemoryPin = String(newPin).trim();
      this.currentTeacher = this._stripTeacherSecretForStorage(this.currentTeacher);
      try {
        localStorage.setItem('cbt_logged_teacher_session', JSON.stringify(this.currentTeacher));
        sessionStorage.setItem('cbt_logged_teacher', JSON.stringify(this.currentTeacher));
      } catch (e) {}
    }
  }

  updateConfig(formData) {
    window.examEngine.saveConfig({ ...formData, showScoreToStudent: false });
  }

  generateRandomToken() {
    const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let token = "";
    for (let i = 0; i < 6; i++) {
      token += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    return token;
  }

  getAllQuestions() {
    return window.examEngine.questions;
  }

  isTrialQuestion(q) {
    if (!q || typeof q !== 'object') return false;
    if (q.isTrial === false || q.isTrial === 'false') return false;
    if (q.isTrial === true || q.isTrial === 'true') return true;
    return /^\[Soal\s+(?:Simulasi|Uji Coba)/i.test(String(q.question || '').trim());
  }

  _isQuestionOwnedByTeacher(q, teacher) {
    if (!q || !teacher) return false;
    if (teacher.role === 'admin' || teacher.id === 'admin') return true;
    const tId = String(teacher.id || '').trim();
    const tNip = String(teacher.nip || '').trim().toLowerCase();
    const tName = String(teacher.name || '').trim().toLowerCase();

    if (q.createdById && tId && String(q.createdById).trim() === tId) return true;
    if (q.createdByNip && tNip && String(q.createdByNip).trim().toLowerCase() === tNip) return true;
    if (q.createdBy && tName && String(q.createdBy).trim().toLowerCase() === tName) return true;

    // Jika soal eksplisit milik guru lain, tolak visibilitasnya di bank soal guru lain
    if (q.createdById || q.createdByNip) return false;
    const qCreator = String(q.createdBy || '').trim().toLowerCase();
    if (qCreator && qCreator !== 'proktor utama / admin' && !qCreator.includes('admin') && tName && qCreator !== tName) {
      return false;
    }

    // Soal simulasi/bawaan yang dibuat Admin/default (tanpa createdBy guru) tetap bisa dilihat jika mapel & kelas cocok
    const qCls = String(q.classLevel || '').trim().toLowerCase();
    const isAllClassQ = !qCls || qCls === 'semua' || qCls === 'semua kelas' || qCls === 'all';
    // Untuk soal ujian asli "Semua Kelas" yang dibuat admin/bawaan tanpa pemilik spesifik, tetap hanya jika bukan soal buatan guru lain
    if (isAllClassQ && qCreator && !qCreator.includes('admin')) return false;
    return true;
  }

  _normalizeRichQuestionFields(source = {}) {
    const cleanTable = (tbl) => {
      if (!tbl || typeof tbl !== 'object') return null;
      const headers = Array.isArray(tbl.headers) ? tbl.headers.map(h => String(h || '').trim()) : [];
      const rows = Array.isArray(tbl.rows)
        ? tbl.rows.map(r => Array.isArray(r) ? r.map(c => String(c || '').trim()) : [])
        : [];
      if (headers.length === 0 && rows.length === 0) return null;
      const hasContent = headers.some(Boolean) || rows.some(r => r.some(Boolean));
      return hasContent ? { headers, rows } : null;
    };

    const cleanChart = (ch) => {
      if (!ch || typeof ch !== 'object') return null;
      const layout = ['vertical', 'horizontal', 'hierarchy'].includes(String(ch.layout || '').toLowerCase())
        ? String(ch.layout).toLowerCase()
        : 'vertical';
      const nodes = Array.isArray(ch.nodes)
        ? ch.nodes
            .map((n, idx) => ({
              id: String(n?.id || `n${idx + 1}`).trim(),
              label: String(n?.label || '').trim(),
              sublabel: String(n?.sublabel || '').trim(),
              parentId: String(n?.parentId || '').trim(),
              tone: ['blue', 'emerald', 'amber', 'rose', 'violet', 'slate'].includes(String(n?.tone || '').toLowerCase())
                ? String(n.tone).toLowerCase()
                : 'blue'
            }))
            .filter(n => n.label || n.sublabel)
        : [];
      if (nodes.length === 0) return null;
      return {
        title: String(ch.title || '').trim(),
        layout,
        nodes
      };
    };

    let optionTables = null;
    if (source.optionTables && typeof source.optionTables === 'object') {
      const cleaned = {};
      ['A', 'B', 'C', 'D'].forEach(k => {
        const tbl = cleanTable(source.optionTables[k]);
        if (tbl) cleaned[k] = tbl;
      });
      if (Object.keys(cleaned).length > 0) optionTables = cleaned;
    }

    const passageGroupId = source.passageGroupId ? String(source.passageGroupId).trim() : '';
    const passageTitle = source.passageTitle ? String(source.passageTitle).trim() : '';
    const passageText = source.passageText ? String(source.passageText).trim() : '';
    const passageImage = source.passageImage ? String(source.passageImage).trim() : '';
    const passageTable = cleanTable(source.passageTable);
    const passageChart = cleanChart(source.passageChart);
    const passageOrder = source.passageOrder ? Math.max(1, parseInt(source.passageOrder, 10) || 1) : undefined;
    const passageGroupSize = source.passageGroupSize ? Math.max(1, parseInt(source.passageGroupSize, 10) || 1) : undefined;
    const passageSpan = source.passageSpan ? Math.max(1, parseInt(source.passageSpan, 10) || 1) : undefined;

    return {
      tableData: cleanTable(source.tableData),
      optionTables,
      chartData: cleanChart(source.chartData),
      ...(passageGroupId ? { passageGroupId } : {}),
      ...(passageTitle ? { passageTitle } : {}),
      ...(passageText ? { passageText } : {}),
      ...(passageImage ? { passageImage } : {}),
      ...(passageTable ? { passageTable } : {}),
      ...(passageChart ? { passageChart } : {}),
      ...(passageOrder ? { passageOrder } : {}),
      ...(passageGroupSize ? { passageGroupSize } : {}),
      ...(passageSpan ? { passageSpan } : {})
    };
  }

  getQuestionsFiltered(subjectFilter = 'ALL', classFilter = 'ALL', categoryFilter = 'ALL') {
    const all = window.examEngine ? window.examEngine.questions : [];
    const cur = this.getCurrentTeacher();
    const isAdmin = cur && (cur.role === 'admin' || cur.id === 'admin');
    const teacherSubjects = this.getTeacherSubjectsList(cur);
    const normalizedCat = String(categoryFilter || 'ALL').trim().toLowerCase();

    const matchesSub = (qSub, target) => (window.examEngine && window.examEngine.matchesSubject)
      ? window.examEngine.matchesSubject(qSub, target)
      : String(qSub || '').toLowerCase() === String(target || '').toLowerCase();

    const matchesCls = (qCls, target) => (window.examEngine && window.examEngine.matchesClassLevel)
      ? window.examEngine.matchesClassLevel(qCls, target)
      : true;

    const filtered = all.filter(q => {
      const qSub = String(q.subject || 'Umum').trim();
      const qCls = String(q.classLevel || 'Semua Kelas').trim();

      if (!isAdmin && cur) {
        if (teacherSubjects.length > 0) {
          if (!q.subject || qSub.toLowerCase() === 'umum') return false;
          const ownsSubject = teacherSubjects.some(ts => matchesSub(qSub, ts));
          if (!ownsSubject) return false;
        }
        // Enforsir kepemilikan pembuat soal: soal dari guru lain (termasuk yang memilih "Semua Kelas") tidak tampil di akun guru lain
        if (!this._isQuestionOwnedByTeacher(q, cur)) return false;

        const teacherClasses = cur.classes ? this.parseTeacherClasses(cur.classes) : [];
        if (teacherClasses.length > 0) {
          const matchesAssignedClass = matchesCls(qCls, teacherClasses.join(', '));
          if (!matchesAssignedClass) return false;
        }
      }

      if (subjectFilter && subjectFilter !== 'ALL') {
        if (subjectFilter === 'UMUM') {
          if (q.subject && qSub.toLowerCase() !== 'umum') return false;
        } else {
          if (!q.subject || qSub.toLowerCase() === 'umum') return false;
          if (!matchesSub(qSub, subjectFilter)) return false;
        }
      }

      if (classFilter && classFilter !== 'ALL') {
        if (!matchesCls(qCls, classFilter)) return false;
      }

      if (normalizedCat === 'trial') {
        if (!this.isTrialQuestion(q)) return false;
      } else if (normalizedCat === 'exam') {
        if (this.isTrialQuestion(q)) return false;
      }

      return true;
    });

    return (window.examEngine && typeof window.examEngine.groupPassageQuestionsOrder === 'function')
      ? window.examEngine.groupPassageQuestionsOrder(filtered)
      : filtered;
  }

  isPassageItem(q) {
    if (window.examEngine && typeof window.examEngine.isPassageItem === 'function') {
      return window.examEngine.isPassageItem(q);
    }
    return Boolean(q && String(q.type || '').trim().toLowerCase() === 'passage');
  }

  isEmptyOptionsQuestion(q) {
    if (window.examEngine && typeof window.examEngine.isEmptyOptionsQuestion === 'function') {
      return window.examEngine.isEmptyOptionsQuestion(q);
    }
    if (!q || typeof q !== 'object') return false;
    const type = String(q.type || 'single').trim().toLowerCase();
    if (type !== 'single' && type !== 'multiple') return false;
    const rawOpts = Array.isArray(q.options) ? q.options : [];
    const optTables = (q.optionTables && typeof q.optionTables === 'object') ? q.optionTables : {};
    const hasOpt = rawOpts.some(o => {
      if (!o) return false;
      const k = String(o.key || '').trim().toUpperCase();
      return String(o.text || '').trim() !== '' || Boolean(optTables[k] && Array.isArray(optTables[k].rows) && optTables[k].rows.length > 0);
    });
    return !hasOpt && String(q.question || q.passageText || '').trim().length > 0;
  }

  _buildQuestionEntity(questionData, id, cur, nowIso, existingQuestion = null) {
    const type = String(questionData.type || existingQuestion?.type || 'single').trim().toLowerCase() || 'single';
    const isPassage = type === 'passage';
    const richFields = this._normalizeRichQuestionFields(questionData);
    const createdBy = existingQuestion?.createdBy || questionData.createdBy || (cur ? cur.name : "Admin Utama");
    const createdById = existingQuestion?.createdById || questionData.createdById || (cur ? cur.id : "admin");
    const createdByNip = existingQuestion?.createdByNip || questionData.createdByNip || (cur ? cur.nip : "");

    const rawText = questionData.question !== undefined ? String(questionData.question) : (existingQuestion?.question || '');
    const pText = richFields.passageText || (isPassage ? String(rawText || '').trim() : '');
    const pTitle = richFields.passageTitle || '';

    const parseValidOrder = (v) => {
      if (v === undefined || v === null || String(v).trim() === '') return NaN;
      const n = Math.floor(Number(v));
      return (Number.isFinite(n) && n >= 1) ? n : NaN;
    };
    const incomingOrder = parseValidOrder(questionData.sortOrder);
    const existingOrder = parseValidOrder(existingQuestion?.sortOrder);
    const rawSortOrder = Number.isFinite(incomingOrder) ? incomingOrder : existingOrder;

    const qObj = {
      id,
      ...(Number.isFinite(rawSortOrder) ? { sortOrder: rawSortOrder } : {}),
      subject: String(questionData.subject || existingQuestion?.subject || "Umum").trim(),
      classLevel: String(questionData.classLevel || existingQuestion?.classLevel || "Semua Kelas").trim(),
      createdBy,
      createdById,
      createdByNip,
      type,
      isTrial: questionData.isTrial !== undefined
        ? Boolean(questionData.isTrial)
        : (existingQuestion ? this.isTrialQuestion(existingQuestion) : false),
      question: isPassage ? (pText || pTitle) : rawText,
      image: questionData.image !== undefined ? questionData.image : (existingQuestion?.image || ""),
      weight: isPassage ? 0 : Math.max(1, parseInt(questionData.weight, 10) || existingQuestion?.weight || 10),
      updatedAt: nowIso
    };

    if (richFields.tableData) qObj.tableData = richFields.tableData;
    if (!isPassage && richFields.optionTables) qObj.optionTables = richFields.optionTables;
    if (richFields.chartData) qObj.chartData = richFields.chartData;

    if (isPassage) {
      if (richFields.passageGroupId) qObj.passageGroupId = richFields.passageGroupId;
      if (pTitle) qObj.passageTitle = pTitle;
      if (pText) qObj.passageText = pText;
      qObj.passageSpan = richFields.passageSpan || richFields.passageGroupSize || existingQuestion?.passageSpan || 5;
    } else if (richFields.passageGroupId) {
      qObj.passageGroupId = richFields.passageGroupId;
      if (pTitle) qObj.passageTitle = pTitle;
      if (richFields.passageText) qObj.passageText = richFields.passageText;
      if (richFields.passageImage) qObj.passageImage = richFields.passageImage;
      if (richFields.passageTable) qObj.passageTable = richFields.passageTable;
      if (richFields.passageChart) qObj.passageChart = richFields.passageChart;
      if (richFields.passageOrder) qObj.passageOrder = richFields.passageOrder;
      if (richFields.passageGroupSize) qObj.passageGroupSize = richFields.passageGroupSize;
    }

    if (type === 'single') {
      qObj.options = questionData.options;
      qObj.correctAnswer = questionData.correctAnswer;
    } else if (type === 'multiple') {
      qObj.options = questionData.options;
      qObj.correctAnswer = Array.isArray(questionData.correctAnswer)
        ? questionData.correctAnswer
        : [questionData.correctAnswer];
    } else if (type === 'true_false') {
      qObj.statements = questionData.statements;
    }

    return qObj;
  }

  convertQuestionsBatchToPassage(questionIds = [], passageSpan = 5) {
    const idSet = new Set((Array.isArray(questionIds) ? questionIds : []).map(String));
    if (idSet.size === 0) return { success: false, count: 0, message: 'Tidak ada item dipilih.' };

    const cur = this.getCurrentTeacher();
    const isAdmin = cur && (cur.role === 'admin' || cur.id === 'admin');
    const nowIso = new Date().toISOString();
    const span = Math.max(1, parseInt(passageSpan, 10) || 5);
    const updatedRows = [];
    const updatedIdSet = new Set();
    let skippedCount = 0;

    const baseList = (window.examEngine && typeof window.examEngine.ensureQuestionsSortOrder === 'function')
      ? window.examEngine.ensureQuestionsSortOrder([...window.examEngine.questions], { preserveExisting: true })
      : [...window.examEngine.questions];

    const nextList = baseList.map(q => {
      if (!q || !idSet.has(String(q.id))) return q;
      if (!isAdmin && cur && !this._isQuestionOwnedByTeacher(q, cur)) {
        skippedCount += 1;
        return q;
      }
      const rawPassage = String(q.passageText || q.question || '').trim();
      const gid = q.passageGroupId ? String(q.passageGroupId).trim() : `WACANA-${q.id}`;
      const converted = this._buildQuestionEntity({
        ...q,
        type: 'passage',
        passageGroupId: gid,
        passageTitle: String(q.passageTitle || '').trim(),
        passageText: rawPassage,
        passageSpan: Math.max(1, parseInt(q.passageSpan || q.passageGroupSize || span, 10) || span),
        weight: 0
      }, q.id, cur, nowIso, q);
      delete converted.options;
      delete converted.correctAnswer;
      delete converted.statements;
      delete converted.optionTables;
      updatedRows.push(converted);
      updatedIdSet.add(String(converted.id));
      return converted;
    });

    if (updatedRows.length === 0) {
      return {
        success: false,
        count: 0,
        skippedCount,
        message: skippedCount > 0 ? 'Item milik guru lain tidak dapat diubah.' : 'Tidak ada item yang ditemukan.'
      };
    }

    const finalList = (window.examEngine && typeof window.examEngine.bindImplicitPassagesInOrder === 'function')
      ? (() => {
          const bound = window.examEngine.bindImplicitPassagesInOrder(nextList);
          if (bound && Array.isArray(bound.changedItems)) {
            bound.changedItems.forEach(item => {
              if (!item) return;
              const k = String(item.id);
              if (!updatedIdSet.has(k)) {
                updatedIdSet.add(k);
                updatedRows.push({ ...item, updatedAt: nowIso });
              } else {
                const idx = updatedRows.findIndex(r => String(r.id) === k);
                if (idx !== -1) updatedRows[idx] = { ...item, updatedAt: nowIso };
              }
            });
          }
          return bound && Array.isArray(bound.list) ? bound.list : nextList;
        })()
      : nextList;

    window.examEngine.saveQuestions(finalList, true);
    if (typeof window !== 'undefined' && window.supabaseSync) {
      if (typeof window.supabaseSync.upsertQuestionRows === 'function') {
        window.supabaseSync.upsertQuestionRows(updatedRows, { seedFallback: finalList });
      } else if (typeof window.supabaseSync.upsertQuestionRow === 'function') {
        updatedRows.forEach(row => window.supabaseSync.upsertQuestionRow(row, finalList));
      }
    }
    return { success: true, count: updatedRows.length, skippedCount, questions: updatedRows };
  }

  convertQuestionToPassage(id, options = {}) {
    return this.convertQuestionsBatchToPassage([id], options.passageSpan || 5);
  }

  _getNextQuestionSortOrder(existingList = []) {
    let maxOrder = 0;
    (Array.isArray(existingList) ? existingList : []).forEach((q, idx) => {
      const raw = q && q.sortOrder;
      const s = (raw !== undefined && raw !== null && String(raw).trim() !== '') ? Math.floor(Number(raw)) : NaN;
      if (Number.isFinite(s) && s >= 1) {
        if (s > maxOrder) maxOrder = s;
      } else if (idx + 1 > maxOrder) {
        maxOrder = idx + 1;
      }
    });
    return maxOrder + 1;
  }

  addQuestion(questionData) {
    const rawExisting = [...window.examEngine.questions];
    const existing = (typeof window.examEngine.ensureQuestionsSortOrder === 'function')
      ? window.examEngine.ensureQuestionsSortOrder(rawExisting, { preserveExisting: true })
      : rawExisting;
    const newId = typeof window.examEngine.generateUniqueQuestionId === 'function'
      ? window.examEngine.generateUniqueQuestionId(existing)
      : (Date.now() * 1000 + Math.floor(Math.random() * 1000));
    const cur = this.getCurrentTeacher();
    const nowIso = new Date().toISOString();
    const rawProvidedOrder = questionData && questionData.sortOrder !== undefined && questionData.sortOrder !== null && String(questionData.sortOrder).trim() !== ''
      ? Math.floor(Number(questionData.sortOrder))
      : NaN;
    const nextSortOrder = (Number.isFinite(rawProvidedOrder) && rawProvidedOrder >= 1)
      ? rawProvidedOrder
      : this._getNextQuestionSortOrder(existing);

    const newQ = this._buildQuestionEntity({ ...questionData, sortOrder: nextSortOrder }, newId, cur, nowIso, null);
    const questions = [...existing, newQ];
    window.examEngine.saveQuestions(questions, true);

    if (typeof window !== 'undefined' && window.supabaseSync && typeof window.supabaseSync.upsertQuestionRow === 'function') {
      window.supabaseSync.upsertQuestionRow(newQ, existing);
    }
    return newQ;
  }

  addQuestionsBatch(questionsDataList = []) {
    if (!Array.isArray(questionsDataList) || questionsDataList.length === 0) {
      return { success: false, count: 0, questions: [], message: 'Daftar soal masih kosong.' };
    }
    const rawExisting = [...window.examEngine.questions];
    const existing = (typeof window.examEngine.ensureQuestionsSortOrder === 'function')
      ? window.examEngine.ensureQuestionsSortOrder(rawExisting, { preserveExisting: true })
      : rawExisting;
    const usedIds = new Set(existing.map(q => (q && q.id !== undefined && q.id !== null ? String(q.id) : '')));
    let nextId = Date.now() * 1000 + Math.floor(Math.random() * 500);
    const allocId = () => {
      while (usedIds.has(String(nextId))) nextId += 1;
      const assigned = nextId;
      usedIds.add(String(assigned));
      nextId += 1;
      return assigned;
    };
    const cur = this.getCurrentTeacher();
    const nowIso = new Date().toISOString();
    let nextOrder = this._getNextQuestionSortOrder(existing);

    let createdList = questionsDataList.map(qd => {
      const assignedOrder = (qd && Number.isFinite(Number(qd.sortOrder)))
        ? Number(qd.sortOrder)
        : nextOrder++;
      if (assignedOrder >= nextOrder) nextOrder = assignedOrder + 1;
      return this._buildQuestionEntity({ ...qd, sortOrder: assignedOrder }, allocId(), cur, nowIso, null);
    });

    if (typeof window.examEngine.bindImplicitPassagesInOrder === 'function') {
      const bound = window.examEngine.bindImplicitPassagesInOrder(createdList);
      if (bound && Array.isArray(bound.list)) {
        createdList = bound.list;
      }
    }

    const merged = [...existing, ...createdList];
    window.examEngine.saveQuestions(merged, true);

    if (typeof window !== 'undefined' && window.supabaseSync) {
      if (typeof window.supabaseSync.upsertQuestionRows === 'function') {
        window.supabaseSync.upsertQuestionRows(createdList, { seedFallback: merged });
      } else if (typeof window.supabaseSync.upsertQuestionRow === 'function') {
        createdList.forEach(q => window.supabaseSync.upsertQuestionRow(q, merged));
      }
    }
    return { success: true, count: createdList.length, questions: createdList };
  }

  updateQuestionsWeightBatch(questionIds = [], newWeight = 25) {
    const idSet = new Set((Array.isArray(questionIds) ? questionIds : []).map(String));
    const w = Math.max(1, Math.min(100, parseInt(newWeight, 10) || 25));
    if (idSet.size === 0) return { success: false, count: 0 };

    const cur = this.getCurrentTeacher();
    const isAdmin = cur && (cur.role === 'admin' || cur.id === 'admin');
    const nowIso = new Date().toISOString();
    const updatedRows = [];
    const nextList = [...window.examEngine.questions].map(q => {
      if (!q || !idSet.has(String(q.id))) return q;
      if (this.isPassageItem(q)) return q;
      if (!isAdmin && cur && !this._isQuestionOwnedByTeacher(q, cur)) return q;
      const u = { ...q, weight: w, updatedAt: nowIso };
      updatedRows.push(u);
      return u;
    });

    if (updatedRows.length === 0) return { success: false, count: 0 };
    window.examEngine.saveQuestions(nextList, true);
    if (typeof window !== 'undefined' && window.supabaseSync && typeof window.supabaseSync.upsertQuestionRows === 'function') {
      window.supabaseSync.upsertQuestionRows(updatedRows, { seedFallback: nextList });
    }
    return { success: true, count: updatedRows.length, weight: w };
  }

  updateQuestionsBatch(questionUpdates = []) {
    if (!Array.isArray(questionUpdates) || questionUpdates.length === 0) {
      return { success: false, count: 0, skippedCount: 0, message: 'Tidak ada data pembaruan soal.' };
    }
    const rawExistingList = [...window.examEngine.questions];
    const existingList = (typeof window.examEngine.ensureQuestionsSortOrder === 'function')
      ? window.examEngine.ensureQuestionsSortOrder(rawExistingList, { preserveExisting: true })
      : rawExistingList;
    const indexById = new Map();
    existingList.forEach((q, idx) => {
      if (q && q.id !== undefined && q.id !== null) indexById.set(String(q.id), idx);
    });

    const cur = this.getCurrentTeacher();
    const isAdmin = cur && (cur.role === 'admin' || cur.id === 'admin');
    const nowIso = new Date().toISOString();
    const updatedRows = [];
    let skippedCount = 0;

    questionUpdates.forEach(upd => {
      if (!upd || upd.id === undefined || upd.id === null) return;
      const idx = indexById.get(String(upd.id));
      if (idx === undefined) {
        skippedCount += 1;
        return;
      }
      const existing = existingList[idx];
      if (!isAdmin && cur && !this._isQuestionOwnedByTeacher(existing, cur)) {
        skippedCount += 1;
        return;
      }
      const mergedInput = { ...existing, ...upd };
      if (upd.removeTable === true) delete mergedInput.tableData;
      if (upd.removeChart === true) delete mergedInput.chartData;
      if (upd.removePassage === true) {
        delete mergedInput.passageGroupId;
        delete mergedInput.passageTitle;
        delete mergedInput.passageText;
        delete mergedInput.passageTable;
        delete mergedInput.passageChart;
        delete mergedInput.passageOrder;
        delete mergedInput.passageGroupSize;
      }
      const rebuilt = this._buildQuestionEntity(mergedInput, existing.id, cur, nowIso, existing);
      existingList[idx] = rebuilt;
      updatedRows.push(rebuilt);
    });

    if (updatedRows.length === 0) {
      return {
        success: false,
        count: 0,
        skippedCount,
        message: skippedCount > 0
          ? 'Tidak ada soal yang dapat diperbarui (soal tidak ditemukan atau milik guru lain).'
          : 'Tidak ada perubahan soal.'
      };
    }

    window.examEngine.saveQuestions(existingList, true);
    if (typeof window !== 'undefined' && window.supabaseSync) {
      if (typeof window.supabaseSync.upsertQuestionRows === 'function') {
        window.supabaseSync.upsertQuestionRows(updatedRows, { seedFallback: existingList });
      } else if (typeof window.supabaseSync.upsertQuestionRow === 'function') {
        updatedRows.forEach(q => window.supabaseSync.upsertQuestionRow(q, existingList));
      }
    }
    return { success: true, count: updatedRows.length, skippedCount, questions: updatedRows };
  }

  bulkPatchQuestions(questionIds = [], patch = {}) {
    const idSet = new Set((Array.isArray(questionIds) ? questionIds : []).map(String));
    if (idSet.size === 0) {
      return { success: false, count: 0, skippedCount: 0, message: 'Belum ada soal yang dipilih.' };
    }
    const hasSubj = typeof patch.subject === 'string' && patch.subject.trim() !== '';
    const hasCls = typeof patch.classLevel === 'string' && patch.classLevel.trim() !== '';
    const hasTrial = patch.isTrial !== undefined;
    const hasWeight = patch.weight !== undefined && !Number.isNaN(parseInt(patch.weight, 10));
    const hasPassagePatch = patch.clearPassage === true || (typeof patch.passageGroupId === 'string' && patch.passageGroupId.trim() !== '');

    if (!hasSubj && !hasCls && !hasTrial && !hasWeight && !hasPassagePatch) {
      return { success: false, count: 0, skippedCount: 0, message: 'Tidak ada atribut yang diubah.' };
    }

    const cur = this.getCurrentTeacher();
    const isAdmin = cur && (cur.role === 'admin' || cur.id === 'admin');
    const nowIso = new Date().toISOString();
    const updatedRows = [];
    let skippedCount = 0;

    const nextList = [...window.examEngine.questions].map(q => {
      if (!q || !idSet.has(String(q.id))) return q;
      if (!isAdmin && cur && !this._isQuestionOwnedByTeacher(q, cur)) {
        skippedCount += 1;
        return q;
      }
      const u = { ...q, updatedAt: nowIso };
      if (hasSubj) u.subject = patch.subject.trim();
      if (hasCls) u.classLevel = patch.classLevel.trim();
      if (hasTrial) u.isTrial = Boolean(patch.isTrial);
      if (hasWeight && !this.isPassageItem(q)) u.weight = Math.max(1, Math.min(100, parseInt(patch.weight, 10) || 10));
      if (patch.clearPassage === true) {
        delete u.passageGroupId;
        delete u.passageTitle;
        delete u.passageText;
        delete u.passageTable;
        delete u.passageChart;
        delete u.passageOrder;
        delete u.passageGroupSize;
      } else if (patch.passageGroupId) {
        u.passageGroupId = String(patch.passageGroupId).trim();
        if (patch.passageTitle !== undefined) u.passageTitle = String(patch.passageTitle).trim();
        if (patch.passageText !== undefined) u.passageText = String(patch.passageText);
      }
      updatedRows.push(u);
      return u;
    });

    if (updatedRows.length === 0) {
      return {
        success: false,
        count: 0,
        skippedCount,
        message: skippedCount > 0 ? 'Soal milik guru lain tidak dapat diubah.' : 'Tidak ada soal yang cocok.'
      };
    }

    window.examEngine.saveQuestions(nextList, true);
    if (typeof window !== 'undefined' && window.supabaseSync) {
      if (typeof window.supabaseSync.upsertQuestionRows === 'function') {
        window.supabaseSync.upsertQuestionRows(updatedRows, { seedFallback: nextList });
      } else if (typeof window.supabaseSync.upsertQuestionRow === 'function') {
        updatedRows.forEach(q => window.supabaseSync.upsertQuestionRow(q, nextList));
      }
    }
    return { success: true, count: updatedRows.length, skippedCount, questions: updatedRows };
  }

  updateQuestion(id, questionData) {
    const rawExistingList = [...window.examEngine.questions];
    const existingList = (typeof window.examEngine.ensureQuestionsSortOrder === 'function')
      ? window.examEngine.ensureQuestionsSortOrder(rawExistingList, { preserveExisting: true })
      : rawExistingList;
    const targetIdx = existingList.findIndex(q => String(q.id) === String(id));
    if (targetIdx === -1) {
      return { success: false, message: "Butir soal tidak ditemukan di bank soal." };
    }

    const existing = existingList[targetIdx];
    const cur = this.getCurrentTeacher();
    const isAdmin = cur && (cur.role === 'admin' || cur.id === 'admin');
    if (!isAdmin && cur && !this._isQuestionOwnedByTeacher(existing, cur)) {
      return { success: false, message: "Anda tidak memiliki izin mengubah soal milik guru lain." };
    }
    const nowIso = new Date().toISOString();
    const updatedQ = this._buildQuestionEntity(questionData, existing.id, cur, nowIso, existing);

    existingList[targetIdx] = updatedQ;
    window.examEngine.saveQuestions(existingList, true);

    if (typeof window !== 'undefined' && window.supabaseSync && typeof window.supabaseSync.upsertQuestionRow === 'function') {
      window.supabaseSync.upsertQuestionRow(updatedQ, existingList);
    }
    return { success: true, question: updatedQ };
  }

  deleteQuestion(id) {
    const prevQuestions = [...window.examEngine.questions];
    const target = prevQuestions.find(q => String(q.id) === String(id));
    const cur = this.getCurrentTeacher();
    const isAdmin = cur && (cur.role === 'admin' || cur.id === 'admin');
    if (target && !isAdmin && cur && !this._isQuestionOwnedByTeacher(target, cur)) {
      return { success: false, message: "Anda tidak dapat menghapus soal milik guru lain." };
    }
    const questions = prevQuestions.filter(q => String(q.id) !== String(id));
    window.examEngine.saveQuestions(questions, true);

    if (typeof window !== 'undefined' && window.supabaseSync && typeof window.supabaseSync.deleteQuestionRow === 'function') {
      window.supabaseSync.deleteQuestionRow(id, prevQuestions);
    }
    return { success: true };
  }

  resetToDefaultQuestions() {
    const nowIso = new Date().toISOString();
    const defaults = (typeof DEFAULT_QUESTIONS !== 'undefined' && Array.isArray(DEFAULT_QUESTIONS) ? DEFAULT_QUESTIONS : []).map((q, idx) => ({
      ...q,
      sortOrder: idx + 1,
      options: Array.isArray(q.options) ? q.options.map(o => ({ ...o })) : undefined,
      correctAnswer: Array.isArray(q.correctAnswer) ? [...q.correctAnswer] : q.correctAnswer,
      statements: Array.isArray(q.statements) ? q.statements.map(s => ({ ...s })) : undefined,
      updatedAt: nowIso
    }));
    window.examEngine.saveQuestions(defaults, true);

    if (typeof window !== 'undefined' && window.supabaseSync && typeof window.supabaseSync.replaceAllQuestionRows === 'function') {
      window.supabaseSync.replaceAllQuestionRows(defaults);
    }
    return { success: true, count: defaults.length };
  }

  seedTrialQuestionsForTeachers(options = {}) {
    if (!window.examEngine) {
      return { success: false, addedCount: 0, affectedSubjects: [], message: 'Mesin ujian belum siap.' };
    }

    const onlyForCurrentTeacher = Boolean(options.onlyForCurrentTeacher);
    const onlyMissingSubjects = options.onlyMissingSubjects !== false;
    const targetSubjectFilter = options.targetSubject && options.targetSubject !== 'ALL' ? String(options.targetSubject).trim() : null;

    const rawExisting = Array.isArray(window.examEngine.questions) ? [...window.examEngine.questions] : [];
    const existing = typeof window.examEngine.ensureQuestionsSortOrder === 'function'
      ? window.examEngine.ensureQuestionsSortOrder(rawExisting, { preserveExisting: true })
      : rawExisting;
    const workingList = [...existing];
    let nextTrialSortOrder = this._getNextQuestionSortOrder(workingList);
    const usedIds = new Set(workingList.map(q => (q && q.id !== undefined && q.id !== null ? String(q.id) : '')));
    let nextId = Date.now() * 1000 + Math.floor(Math.random() * 500);
    const allocId = () => {
      while (usedIds.has(String(nextId))) nextId += 1;
      const id = nextId;
      usedIds.add(String(id));
      nextId += 1;
      return id;
    };

    const matchesSub = (qSub, target) => (window.examEngine && window.examEngine.matchesSubject)
      ? window.examEngine.matchesSubject(qSub, target)
      : String(qSub || '').toLowerCase() === String(target || '').toLowerCase();
    const matchesCls = (qCls, target) => (window.examEngine && window.examEngine.matchesClassLevel)
      ? window.examEngine.matchesClassLevel(qCls, target)
      : true;

    const cur = this.getCurrentTeacher();
    let teacherPool = [];
    if (onlyForCurrentTeacher && cur && cur.role !== 'admin' && cur.id !== 'admin') {
      teacherPool = [cur];
    } else {
      teacherPool = (Array.isArray(this.teachers) ? this.teachers : []).filter(t => t && t.role !== 'admin' && t.id !== 'admin');
      if (teacherPool.length === 0 && typeof DEFAULT_TEACHERS !== 'undefined' && Array.isArray(DEFAULT_TEACHERS)) {
        teacherPool = DEFAULT_TEACHERS.filter(t => t && t.role !== 'admin' && t.id !== 'admin');
      }
    }

    const defaultTemplates = (typeof DEFAULT_QUESTIONS !== 'undefined' && Array.isArray(DEFAULT_QUESTIONS)) ? DEFAULT_QUESTIONS : [];
    const nowIso = new Date().toISOString();
    const newQuestions = [];
    const affectedSubjectsSet = new Set();

    const buildFallbackTrialTemplates = (subjName) => [
      {
        type: 'single',
        question: `[Soal Simulasi - ${subjName}] Soal ini disediakan untuk menguji tampilan Pilihan Ganda Tunggal, navigasi nomor soal, serta perhitungan skor otomatis pada aplikasi CBT. Pilihlah pernyataan yang paling tepat mengenai fungsi soal simulasi:`,
        image: '',
        options: [
          { key: 'A', text: 'Memastikan soal tampil rapi, waktu berjalan akurat, dan nilai terekam di Rekap Nilai & Peringkat' },
          { key: 'B', text: 'Menghapus seluruh data siswa peserta ujian secara otomatis' },
          { key: 'C', text: 'Menonaktifkan fitur pengawasan dan penyimpanan hasil ujian' },
          { key: 'D', text: 'Mengubah token jadwal ujian tanpa persetujuan admin' }
        ],
        correctAnswer: 'A',
        weight: 30
      },
      {
        type: 'multiple',
        question: `[Soal Simulasi - ${subjName}] Pilihlah SEMUA hal yang dapat diperiksa melalui soal simulasi Pilihan Ganda Kompleks pada sistem CBT sebelum hari pelaksanaan ujian:`,
        image: '',
        options: [
          { key: 'A', text: 'Kemampuan mencentang lebih dari satu pilihan jawaban pada perangkat siswa' },
          { key: 'B', text: 'Kesesuaian tampilan butir soal dan opsi jawaban di layar laptop maupun HP' },
          { key: 'C', text: 'Mengabaikan kunci jawaban agar nilai siswa selalu nol' },
          { key: 'D', text: 'Ketepatan sinkronisasi hasil jawaban siswa ke panel guru dan admin' }
        ],
        correctAnswer: ['A', 'B', 'D'],
        weight: 35
      },
      {
        type: 'true_false',
        question: `[Soal Simulasi - ${subjName}] Tentukan kebenaran pernyataan mengenai alur pengerjaan ujian CBT oleh siswa berikut ini:`,
        image: '',
        statements: [
          { id: 's1', text: 'Siswa dapat meninjau kembali jawaban pada setiap nomor sebelum menekan tombol Selesai Ujian.', correct: 'B' },
          { id: 's2', text: 'Jawaban yang telah dikumpulkan oleh siswa otomatis masuk ke Rekap Nilai & Peringkat Guru Mata Pelajaran.', correct: 'B' },
          { id: 's3', text: 'Guru dapat mengedit atau mengganti soal simulasi ini dengan soal asli sebelum ujian dimulai.', correct: 'B' }
        ],
        weight: 35
      }
    ];

    teacherPool.forEach(t => {
      let subjects = this.getTeacherSubjectsList(t);
      if (targetSubjectFilter) {
        subjects = subjects.filter(s => matchesSub(s, targetSubjectFilter));
      }
      const teacherClasses = t.classes ? this.parseTeacherClasses(t.classes) : [];
      const classLevel = teacherClasses.length > 0 ? teacherClasses.join(', ') : 'Semua Kelas';
      const creatorName = t.name || 'Admin Utama';

      subjects.forEach(subj => {
        const hasMatch = workingList.some(q => {
          const qSub = String(q.subject || '').trim();
          if (!qSub || qSub.toLowerCase() === 'umum') return false;
          if (!matchesSub(qSub, subj)) return false;
          if (teacherClasses.length > 0) {
            return matchesCls(q.classLevel || 'Semua Kelas', teacherClasses.join(', '));
          }
          return true;
        });

        if (onlyMissingSubjects && hasMatch) return;

        let matchedTemplates = defaultTemplates.filter(dq => dq.subject && matchesSub(dq.subject, subj));
        if (matchedTemplates.length === 0) {
          matchedTemplates = buildFallbackTrialTemplates(subj);
        }

        matchedTemplates.forEach(tpl => {
          const clone = {
            id: allocId(),
            sortOrder: nextTrialSortOrder++,
            subject: subj,
            classLevel,
            createdBy: creatorName,
            createdById: t.id || '',
            createdByNip: t.nip || '',
            type: tpl.type || 'single',
            isTrial: true,
            question: tpl.question,
            image: tpl.image || '',
            weight: parseInt(tpl.weight, 10) || 10,
            updatedAt: nowIso
          };
          if (clone.type === 'single') {
            clone.options = Array.isArray(tpl.options) ? tpl.options.map(o => ({ ...o })) : [];
            clone.correctAnswer = tpl.correctAnswer;
          } else if (clone.type === 'multiple') {
            clone.options = Array.isArray(tpl.options) ? tpl.options.map(o => ({ ...o })) : [];
            clone.correctAnswer = Array.isArray(tpl.correctAnswer) ? [...tpl.correctAnswer] : [tpl.correctAnswer];
          } else if (clone.type === 'true_false') {
            clone.statements = Array.isArray(tpl.statements) ? tpl.statements.map(s => ({ ...s })) : [];
          }
          newQuestions.push(clone);
          workingList.push(clone);
        });

        affectedSubjectsSet.add(subj);
      });
    });

    if (newQuestions.length === 0) {
      return {
        success: true,
        addedCount: 0,
        affectedSubjects: [],
        message: 'Semua bank soal guru sudah memiliki minimal 1 soal.'
      };
    }

    window.examEngine.saveQuestions(workingList, true);
    if (typeof window !== 'undefined' && window.supabaseSync && typeof window.supabaseSync.upsertQuestionRows === 'function') {
      window.supabaseSync.upsertQuestionRows(newQuestions, { seedFallback: workingList });
    }

    return {
      success: true,
      addedCount: newQuestions.length,
      affectedSubjects: Array.from(affectedSubjectsSet)
    };
  }

  clearTrialQuestions(subjectFilter = 'ALL', classFilter = 'ALL') {
    if (!window.examEngine) {
      return { success: false, deletedCount: 0, message: 'Mesin ujian belum siap.' };
    }
    const prevQuestions = [...(window.examEngine.questions || [])];
    const targetTrials = this.getQuestionsFiltered(subjectFilter, classFilter, 'trial');
    if (targetTrials.length === 0) {
      return { success: true, deletedCount: 0, remainingExamCount: this.getQuestionsFiltered(subjectFilter, classFilter, 'exam').length };
    }

    const deleteIdSet = new Set(targetTrials.map(q => String(q.id)));
    const deletedIds = targetTrials.map(q => q.id).filter(id => id !== undefined && id !== null);
    const remaining = prevQuestions.filter(q => !deleteIdSet.has(String(q.id)));

    window.examEngine.saveQuestions(remaining, true);

    if (typeof window !== 'undefined' && window.supabaseSync) {
      if (typeof window.supabaseSync.deleteQuestionRows === 'function') {
        window.supabaseSync.deleteQuestionRows(deletedIds, prevQuestions);
      } else if (typeof window.supabaseSync.deleteQuestionRow === 'function') {
        deletedIds.forEach(id => window.supabaseSync.deleteQuestionRow(id, prevQuestions));
      }
    }

    return {
      success: true,
      deletedCount: targetTrials.length,
      remainingTotalCount: remaining.length,
      remainingExamCount: this.getQuestionsFiltered(subjectFilter, classFilter, 'exam').length
    };
  }

  exportQuestionsJSON(subjectFilter = 'ALL', classFilter = 'ALL', categoryFilter = 'ALL') {
    const rawExport = this.getQuestionsFiltered(subjectFilter, classFilter, categoryFilter);
    const toExport = (window.examEngine && typeof window.examEngine.ensureQuestionsSortOrder === 'function')
      ? window.examEngine.ensureQuestionsSortOrder(rawExport, { preserveExisting: true })
      : rawExport;
    if (!toExport || toExport.length === 0) {
      alert("Tidak ada butir soal yang cocok dengan filter untuk diekspor.");
      return;
    }
    const dataStr = "data:text/json;charset=utf-8," + encodeURIComponent(JSON.stringify(toExport, null, 2));
    const downloadAnchor = document.createElement('a');
    const subSlug = subjectFilter && subjectFilter !== 'ALL'
      ? '_' + String(subjectFilter).toLowerCase().replace(/[^a-z0-9]+/g, '_')
      : '';
    const clsSlug = classFilter && classFilter !== 'ALL'
      ? '_' + String(classFilter).toLowerCase().replace(/[^a-z0-9]+/g, '_')
      : '';
    downloadAnchor.setAttribute("href", dataStr);
    downloadAnchor.setAttribute("download", `bank_soal_ujian${subSlug}${clsSlug}_${Date.now()}.json`);
    document.body.appendChild(downloadAnchor);
    downloadAnchor.click();
    downloadAnchor.remove();
  }

  importQuestionsJSON(jsonString, defaultSubject = null, defaultClassLevel = null) {
    try {
      const parsed = JSON.parse(jsonString);
      if (Array.isArray(parsed) && parsed.length > 0) {
        const rawExisting = [...window.examEngine.questions];
        const existing = (typeof window.examEngine.ensureQuestionsSortOrder === 'function')
          ? window.examEngine.ensureQuestionsSortOrder(rawExisting, { preserveExisting: true })
          : rawExisting;
        const usedIds = new Set(existing.map(q => (q && q.id !== undefined && q.id !== null ? String(q.id) : '')));
        let nextId = Date.now() * 1000 + Math.floor(Math.random() * 500);
        const nowIso = new Date().toISOString();
        const fallbackSub = (defaultSubject && defaultSubject !== 'ALL' && defaultSubject !== 'UMUM') ? defaultSubject : 'Umum';
        const fallbackCls = (defaultClassLevel && defaultClassLevel !== 'ALL') ? defaultClassLevel : 'Semua Kelas';
        let nextSortOrder = this._getNextQuestionSortOrder(existing);

        const orderedParsed = parsed.every(it => it && Number.isFinite(Number(it.sortOrder)))
          ? [...parsed].sort((a, b) => Number(a.sortOrder) - Number(b.sortOrder))
          : parsed;

        const cur = this.getCurrentTeacher();
        let normalized = orderedParsed.map(item => {
          while (usedIds.has(String(nextId))) {
            nextId += 1;
          }
          const assignedId = nextId;
          usedIds.add(String(assignedId));
          nextId += 1;
          const itemSub = item.subject ? String(item.subject).trim() : fallbackSub;
          const matchedSubjQ = existing.find(eq => {
            const es = String(eq?.subject || '').trim();
            if (!es) return false;
            return (window.examEngine && typeof window.examEngine.matchesSubject === 'function')
              ? window.examEngine.matchesSubject(es, itemSub)
              : es.toLowerCase() === itemSub.toLowerCase();
          });
          const fallbackWeight = matchedSubjQ ? (parseInt(matchedSubjQ.weight, 10) || 25) : 25;
          const assignedSortOrder = nextSortOrder++;
          return {
            ...item,
            id: assignedId,
            sortOrder: assignedSortOrder,
            weight: Math.max(1, parseInt(item.weight, 10) || fallbackWeight),
            subject: itemSub,
            classLevel: item.classLevel ? String(item.classLevel).trim() : fallbackCls,
            createdBy: item.createdBy || (cur ? cur.name : "Admin Utama"),
            createdById: item.createdById || (cur ? cur.id : "admin"),
            createdByNip: item.createdByNip || (cur ? cur.nip : ""),
            updatedAt: nowIso
          };
        });

        if (typeof window.examEngine.bindImplicitPassagesInOrder === 'function') {
          const bound = window.examEngine.bindImplicitPassagesInOrder(normalized);
          if (bound && Array.isArray(bound.list)) {
            normalized = bound.list;
          }
        }

        window.examEngine.saveQuestions([...existing, ...normalized], true);
        if (typeof window !== 'undefined' && window.supabaseSync && typeof window.supabaseSync.upsertQuestionRows === 'function') {
          window.supabaseSync.upsertQuestionRows(normalized, { seedFallback: existing });
        }
        return { success: true, count: normalized.length };
      }
      return { success: false, message: "Format file JSON tidak valid." };
    } catch (e) {
      return { success: false, message: e.message };
    }
  }

  // Ambil detail jawaban per nomor soal (mendukung data lama maupun baru)
  getAnswerBreakdownItems(resultRecord) {
    const details = Array.isArray(resultRecord.detailedAnswers) ? resultRecord.detailedAnswers : [];
    const questions = this.getAllQuestions();

    return details.map((d, idx) => {
      const num = d.questionNumber || idx + 1;
      const qDef = questions.find(q => q.id === d.questionId) || questions[idx];
      const type = d.type || (qDef ? qDef.type : 'single');

      let studentVal = d.studentAnswerDisplay;
      let correctVal = d.correctAnswerDisplay;

      if (!studentVal) {
        if (type === 'multiple') {
          studentVal = Array.isArray(d.studentAnswer) && d.studentAnswer.length > 0 ? d.studentAnswer.join(',') : '-';
        } else if (type === 'true_false') {
          if (d.studentAnswer && typeof d.studentAnswer === 'object') {
            const vals = Object.values(d.studentAnswer);
            studentVal = vals.length > 0 ? vals.join(',') : '-';
          } else {
            studentVal = '-';
          }
        } else {
          studentVal = d.studentAnswer || '-';
        }
      }

      if (!correctVal) {
        if (type === 'multiple') {
          const ca = d.correctAnswer || (qDef ? qDef.correctAnswer : []);
          correctVal = Array.isArray(ca) ? ca.join(',') : String(ca || '-');
        } else if (type === 'true_false') {
          if (typeof d.correctAnswer === 'string' && d.correctAnswer) {
            correctVal = d.correctAnswer;
          } else if (qDef && Array.isArray(qDef.statements)) {
            correctVal = qDef.statements.map(s => s.correct).join(',');
          } else {
            correctVal = '-';
          }
        } else {
          correctVal = d.correctAnswer || (qDef ? qDef.correctAnswer : '-') || '-';
        }
      }

      let status = d.status;
      if (!status) {
        if (studentVal === '-') status = 'unattempted';
        else status = d.isFullyCorrect ? 'correct' : 'incorrect';
      }

      return {
        num,
        studentVal,
        correctVal,
        status
      };
    });
  }

  formatAnswersPlainText(resultRecord) {
    const items = this.getAnswerBreakdownItems(resultRecord);
    if (items.length === 0) return '-';
    return items.map(it => {
      if (it.status === 'correct') return `${it.num}:${it.studentVal}(Benar)`;
      if (it.status === 'unattempted') return `${it.num}:-(Kunci:${it.correctVal})`;
      return `${it.num}:${it.studentVal}(Salah|Kunci:${it.correctVal})`;
    }).join(' | ');
  }

  getAllResultsSorted(subjectFilter = null, classFilter = null) {
    const sf = subjectFilter || this.selectedSubjectFilter || null;
    const cf = classFilter || this.selectedClassFilter || null;
    const rawResults = this._getCachedResults();
    let filtered = rawResults;

    const cur = this.getCurrentTeacher();
    const isSuperAdmin = cur && (cur.role === 'admin' || cur.id === 'admin');
    const matchesSub = (a, b) => {
      const sa = String(a || '').trim().toLowerCase();
      const sb = String(b || '').trim().toLowerCase();
      if (!sa || !sb || sa === '-' || sb === '-' || sa === '—' || sb === '—') return false;
      if (window.examEngine && typeof window.examEngine.matchesSubject === 'function') {
        return window.examEngine.matchesSubject(sa, sb);
      }
      return sa === sb || sa.includes(sb) || sb.includes(sa);
    };

    if (!isSuperAdmin) {
      const ownedSubjects = this.getTeacherSubjectsList(cur);
      if (ownedSubjects.length === 0) return [];
      filtered = filtered.filter(r => r.subject && ownedSubjects.some(os => matchesSub(r.subject, os)));

      if (sf && sf !== 'ALL') {
        if (!ownedSubjects.some(os => matchesSub(sf, os))) return [];
        filtered = filtered.filter(r => r.subject && matchesSub(r.subject, sf));
      }
    } else if (sf && sf !== 'ALL') {
      filtered = filtered.filter(r => r.subject && matchesSub(r.subject, sf));
    }

    const teacherClasses = (!isSuperAdmin && cur && cur.classes) ? this.parseTeacherClasses(cur.classes) : [];
    const matchesCls = (a, b) => (window.examEngine && typeof window.examEngine.matchesClassLevel === 'function')
      ? window.examEngine.matchesClassLevel(a, b)
      : String(a || '').trim().toUpperCase() === String(b || '').trim().toUpperCase();

    if (cf && cf !== 'ALL') {
      filtered = filtered.filter(r => r.student?.class && matchesCls(cf, r.student.class));
    } else if (teacherClasses.length > 0) {
      filtered = filtered.filter(r => {
        const stuClass = String(r.student?.class || '').trim();
        return stuClass && matchesCls(teacherClasses.join(', '), stuClass);
      });
    }

    return filtered.sort((a, b) => (b.finalScore || 0) - (a.finalScore || 0));
  }

  setSubjectFilter(val) { this.selectedSubjectFilter = val; }
  setClassFilter(val) { this.selectedClassFilter = val; }

  getExamAnalytics(subjectFilter = null, classFilter = null) {
    const results = this.getAllResultsSorted(subjectFilter, classFilter);
    if (results.length === 0) {
      return {
        totalStudents: 0,
        averageScore: 0,
        highestScore: 0,
        lowestScore: 0,
        highestStudent: "-",
        lowestStudent: "-",
        passRatePercentage: 0
      };
    }

    const scores = results.map(r => r.finalScore || 0);
    const total = scores.reduce((sum, s) => sum + s, 0);
    const avg = Math.round((total / scores.length) * 10) / 10;
    const highest = Math.max(...scores);
    const lowest = Math.min(...scores);

    const highestStudent = results.find(r => r.finalScore === highest)?.student?.name || "-";
    const lowestStudent = results.find(r => r.finalScore === lowest)?.student?.name || "-";

    const passedCount = scores.filter(s => s >= 75).length;
    const passRate = Math.round((passedCount / scores.length) * 100);

    return {
      totalStudents: results.length,
      averageScore: avg,
      highestScore: highest,
      lowestScore: lowest,
      highestStudent,
      lowestStudent,
      passRatePercentage: passRate
    };
  }

  _removeResultsFromOfflineVault(predicateFn) {
    try {
      const vault = decodeCbtOfflineVault();
      if (!vault || !Array.isArray(vault.results)) return;
      vault.results = vault.results.filter(r => !predicateFn(r));
      const sealed = encodeCbtOfflineVault(vault);
      if (sealed) localStorage.setItem(CBT_OFFLINE_VAULT_STORAGE_KEY, sealed);
    } catch (e) {}
  }

  async deleteSingleResult(resultRecord) {
    if (!resultRecord) return { success: false };
    const targetId = String(resultRecord.id || '');
    const targetCloudId = resultRecord._cloudRowId !== undefined && resultRecord._cloudRowId !== null
      ? String(resultRecord._cloudRowId)
      : '';
    const targetNisn = String(resultRecord.student?.nisn || resultRecord.student_nisn || '').trim().toUpperCase();
    const targetSub = String(resultRecord.subject || '').trim().toLowerCase();
    const targetComp = String(resultRecord.completedAt || resultRecord.completed_at || '').trim();

    const isMatch = (r) => {
      if (!r) return false;
      if (targetCloudId && r._cloudRowId !== undefined && String(r._cloudRowId) === targetCloudId) return true;
      if (targetId && String(r.id || '') === targetId) {
        const rn = String(r.student?.nisn || r.student_nisn || '').trim().toUpperCase();
        if (!targetNisn || !rn || rn === targetNisn) return true;
      }
      const rn = String(r.student?.nisn || r.student_nisn || '').trim().toUpperCase();
      const rs = String(r.subject || '').trim().toLowerCase();
      const rc = String(r.completedAt || r.completed_at || '').trim();
      return Boolean(targetNisn && rn === targetNisn && rs === targetSub && rc === targetComp);
    };

    try {
      const localResults = this._getCachedResults();
      const remaining = (Array.isArray(localResults) ? localResults : []).filter(r => !isMatch(r));
      this._saveCachedResults(remaining);
    } catch (e) {}

    this._removeResultsFromOfflineVault(isMatch);

    if (typeof window !== 'undefined' && window.supabaseSync) {
      if (typeof window.supabaseSync.deleteSingleResultFromCloud === 'function') {
        await window.supabaseSync.deleteSingleResultFromCloud(resultRecord);
      } else {
        await window.supabaseSync.deleteStudentResultsFromCloud(targetNisn, resultRecord.subject || null);
      }
      if (targetNisn && resultRecord.subject && typeof window.supabaseSync.removeStudentSession === 'function') {
        await window.supabaseSync.removeStudentSession(resultRecord.student?.nisn || targetNisn, resultRecord.subject);
      }
    }
    return { success: true };
  }

  async clearAllResults(options = {}) {
    const scopeOnlyFiltered = Boolean(options.scopeOnlyFiltered);
    const cur = this.getCurrentTeacher();
    const isSuperAdmin = cur && (cur.role === 'admin' || cur.id === 'admin');
    const targetRecords = scopeOnlyFiltered || !isSuperAdmin
      ? this.getAllResultsSorted(options.subjectFilter || null, options.classFilter || null)
      : null;

    if (Array.isArray(targetRecords)) {
      const matchSet = new Set(targetRecords.map(r => {
        const cid = r._cloudRowId !== undefined && r._cloudRowId !== null ? `ROW:${r._cloudRowId}` : '';
        const nisn = String(r.student?.nisn || r.student_nisn || '').trim().toUpperCase();
        const sub = String(r.subject || '').trim().toLowerCase();
        const comp = String(r.completedAt || r.completed_at || '').trim();
        return cid || `${r.id || ''}__${nisn}__${sub}__${comp}`;
      }));
      const isInTarget = (r) => {
        if (!r) return false;
        const cid = r._cloudRowId !== undefined && r._cloudRowId !== null ? `ROW:${r._cloudRowId}` : '';
        const nisn = String(r.student?.nisn || r.student_nisn || '').trim().toUpperCase();
        const sub = String(r.subject || '').trim().toLowerCase();
        const comp = String(r.completedAt || r.completed_at || '').trim();
        return (cid && matchSet.has(cid)) || matchSet.has(`${r.id || ''}__${nisn}__${sub}__${comp}`);
      };
      try {
        const localResults = this._getCachedResults();
        const remaining = (Array.isArray(localResults) ? localResults : []).filter(r => !isInTarget(r));
        this._saveCachedResults(remaining);
      } catch (e) {}
      this._removeResultsFromOfflineVault(isInTarget);
      if (typeof window !== 'undefined' && window.supabaseSync && typeof window.supabaseSync.deleteAllResultsFromCloud === 'function') {
        await window.supabaseSync.deleteAllResultsFromCloud(targetRecords);
      }
      return { success: true, deletedCount: targetRecords.length };
    }

    this._saveCachedResults([]);
    this._removeResultsFromOfflineVault(() => true);
    if (typeof window !== 'undefined' && window.supabaseSync && typeof window.supabaseSync.deleteAllResultsFromCloud === 'function') {
      await window.supabaseSync.deleteAllResultsFromCloud(null);
    }
    return { success: true };
  }

  async resetStudentAttempts(nisn, subject) {
    const cleanNisn = String(nisn || '').trim().toUpperCase();
    const cleanSub = String(subject || '').trim().toLowerCase();
    if (!cleanNisn) return { success: false };

    const isMatch = (r) => {
      const rNisn = String(r?.student?.nisn || r?.student_nisn || '').trim().toUpperCase();
      const rSub = String(r?.subject || '').trim().toLowerCase();
      if (rNisn !== cleanNisn) return false;
      if (!cleanSub) return true;
      return rSub === cleanSub || Boolean(typeof window !== 'undefined' && window.examEngine && typeof window.examEngine.matchesSubject === 'function' && window.examEngine.matchesSubject(rSub, cleanSub));
    };

    try {
      const localResults = this._getCachedResults();
      const filtered = (Array.isArray(localResults) ? localResults : []).filter(r => !isMatch(r));
      this._saveCachedResults(filtered);
    } catch (e) {}
    this._removeResultsFromOfflineVault(isMatch);

    if (typeof window !== 'undefined' && window.supabaseSync) {
      if (typeof window.supabaseSync.removeLocalStudentSession === 'function') {
        window.supabaseSync.removeLocalStudentSession(nisn, subject);
      }
      if (typeof window.supabaseSync.resetStudentAttemptRpc === 'function' && window.supabaseSync.isProxyUrl()) {
        const rpcOut = await window.supabaseSync.resetStudentAttemptRpc(nisn, subject);
        if (rpcOut && rpcOut.success) {
          return { success: true, ...rpcOut };
        }
      }
      await window.supabaseSync.deleteStudentResultsFromCloud(nisn, subject);
      await window.supabaseSync.removeStudentSession(nisn, subject);
    }
    return { success: true };
  }

  formatResultPointsDisplay(resultRecord) {
    const maxPts = Number(resultRecord?.maxPossiblePoints || 0);
    if (!Number.isFinite(maxPts) || maxPts <= 0) return '-';
    const earnedPts = Number(resultRecord?.totalEarnedPoints ?? 0);
    return `${earnedPts.toLocaleString('id-ID')} / ${maxPts.toLocaleString('id-ID')}`;
  }

  // ===================== 1. EXPORT FORMAT EXCEL (.xlsx) =====================
  exportResultsExcel(subjectFilter = null, classFilter = null) {
    const results = this.getAllResultsSorted(subjectFilter, classFilter);
    if (results.length === 0) {
      alert("Belum ada data nilai siswa untuk di-export ke Excel.");
      return;
    }

    const analytics = this.getExamAnalytics(subjectFilter, classFilter);
    const cfg = this.getSchoolConfig();
    const cur = this.getCurrentTeacher();
    const currentSub = (subjectFilter && subjectFilter !== 'ALL')
      ? subjectFilter
      : (cur && cur.role !== 'admin' ? cur.subject : window.examEngine.config.subject);
    const fileName = `Rekap_Nilai_CBT_${(currentSub || 'Semua').replace(/[^a-zA-Z0-9_-]/g, '_')}_${Date.now()}`;

    if (typeof XLSX !== 'undefined') {
      const wb = XLSX.utils.book_new();

      const aoaData = [
        [this._safeExcelCell(`LAPORAN REKAPITULASI RESMI HASIL UJIAN SEKOLAH (CBT) - ${cfg.schoolName}`)],
        ["Guru Pengampu / Admin:", this._safeExcelCell(cur?.name || 'Panitia Ujian')],
        ["Mata Pelajaran:", this._safeExcelCell(currentSub)],
        ["Titi Mangsa:", this._safeExcelCell(`${cfg.city}, ${cfg.date}`)],
        [""],
        ["RINGKASAN STATISTIK:"],
        ["Total Peserta", "Rata-Rata Nilai", "Nilai Tertinggi", "Peraih Tertinggi", "Nilai Terendah", "Peraih Terendah", "Ketuntasan (>=75)"],
        [analytics.totalStudents, analytics.averageScore, analytics.highestScore, this._safeExcelCell(analytics.highestStudent), analytics.lowestScore, this._safeExcelCell(analytics.lowestStudent), `${analytics.passRatePercentage}%`],
        [""],
        ["DAFTAR PERINGKAT & EVALUASI JAWABAN SISWA:"],
        ["Rank", "Nama Siswa", "NISN", "Kelas", "Nilai Akhir", "Poin Bobot", "Status Remedial", "Jawaban Siswa (Benar & Salah per Nomor)", "Waktu Selesai", "B / S / K", "Keterangan Curang"]
      ];

      results.forEach((r, idx) => {
        const cheatLabel = (r.cheatCount || 0) > 0
          ? `${r.cheatCount}x Pindah Tab (${r.finishReason || 'Pelanggaran'})`
          : `Tertib (0) - ${r.finishReason || 'Selesai'}`;
        const remedialLabel = this.getRemedialStatusLabel(r.finalScore);

        aoaData.push([
          idx + 1,
          this._safeExcelCell(r.student?.name || '-'),
          this._safeExcelCell(r.student?.nisn || '-'),
          this._safeExcelCell(r.student?.class || 'Umum'),
          r.finalScore,
          this._safeExcelCell(this.formatResultPointsDisplay(r)),
          this._safeExcelCell(remedialLabel),
          this._safeExcelCell(this.formatAnswersPlainText(r)),
          this._safeExcelCell(r.completedAt),
          this._safeExcelCell(`${r.correctCount} / ${r.incorrectCount} / ${r.unattemptedCount}`),
          this._safeExcelCell(cheatLabel)
        ]);
      });

      aoaData.push([""]);
      const footerRowIdx = aoaData.length;
      aoaData.push([this._safeExcelCell(this.getPrintStampText())]);

      const ws = XLSX.utils.aoa_to_sheet(aoaData);
      ws['!merges'] = [{ s: { r: footerRowIdx, c: 0 }, e: { r: footerRowIdx, c: 10 } }];

      ws['!cols'] = [
        { wch: 7 },   // Rank
        { wch: 26 },  // Nama
        { wch: 16 },  // NISN
        { wch: 10 },  // Kelas
        { wch: 12 },  // Nilai
        { wch: 15 },  // Poin Bobot
        { wch: 16 },  // Status Remedial
        { wch: 55 },  // Jawaban Siswa per nomor
        { wch: 20 },  // Waktu Selesai
        { wch: 14 },  // B/S/K
        { wch: 28 }   // Keterangan Curang
      ];

      XLSX.utils.book_append_sheet(wb, ws, "Rekap Nilai Siswa");
      XLSX.writeFile(wb, `${fileName}.xlsx`);
    } else {
      this.exportFallbackExcel(results, analytics, fileName);
    }
  }

  exportFallbackExcel(results, analytics, fileName) {
    const stampText = this.getPrintStampText();
    let tableHtml = `
      <html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel" xmlns="http://www.w3.org/TR/REC-html40">
      <head><meta charset="utf-8"></head>
      <body>
        <h2>LAPORAN REKAPITULASI HASIL UJIAN SEKOLAH (CBT)</h2>
        <table border="1">
          <tr style="background:#f1f5f9;font-weight:bold;">
            <th>Rank</th><th>Nama Siswa</th><th>NISN</th><th>Kelas</th><th>Nilai Akhir</th><th>Poin Bobot</th><th>Status Remedial</th><th>Jawaban Siswa</th><th>Waktu Selesai</th><th>B/S/K</th><th>Keterangan Curang</th>
          </tr>
          ${results.map((r, i) => `
            <tr>
              <td>${i + 1}</td>
              <td>${this.escapePrintHtml(this._safeExcelCell(r.student?.name || '-'))}</td>
              <td>'${this.escapePrintHtml(String(r.student?.nisn || '-'))}</td>
              <td>${this.escapePrintHtml(this._safeExcelCell(r.student?.class || '-'))}</td>
              <td><b>${this.escapePrintHtml(String(r.finalScore ?? '-'))}</b></td>
              <td>${this.escapePrintHtml(this._safeExcelCell(this.formatResultPointsDisplay(r)))}</td>
              <td><b>${this.escapePrintHtml(this._safeExcelCell(this.getRemedialStatusLabel(r.finalScore)))}</b></td>
              <td>${this.escapePrintHtml(this._safeExcelCell(this.formatAnswersPlainText(r)))}</td>
              <td>${this.escapePrintHtml(this._safeExcelCell(r.completedAt || '-'))}</td>
              <td>${this.escapePrintHtml(`${r.correctCount} / ${r.incorrectCount} / ${r.unattemptedCount}`)}</td>
              <td>${this.escapePrintHtml((r.cheatCount || 0) > 0 ? `${r.cheatCount}x Tab` : 'Tertib (0)')}</td>
            </tr>
          `).join('')}
        </table>
        <p style="font-size:8.5px; color:#1d4ed8; font-style:italic; white-space:nowrap; margin-top:8px;">${this.escapePrintHtml(stampText)}</p>
      </body></html>
    `;

    const blob = new Blob([tableHtml], { type: 'application/vnd.ms-excel;charset=utf-8' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `${fileName}.xls`;
    document.body.appendChild(link);
    link.click();
    link.remove();
  }

  // ===================== 2. EXPORT FORMAT PDF (.pdf) =====================
  async exportResultsPDF(subjectFilter = null, classFilter = null) {
    const results = this.getAllResultsSorted(subjectFilter, classFilter);
    if (results.length === 0) {
      alert("Belum ada data nilai siswa untuk di-export ke PDF.");
      return;
    }

    const reportElement = document.getElementById('printableTeacherReport');
    if (reportElement) {
      this.populateReportHTML(reportElement, results, subjectFilter, classFilter);
    }

    if (typeof html2pdf === 'undefined' && typeof window !== 'undefined' && typeof window.cbtEnsureLib === 'function') {
      await window.cbtEnsureLib('html2pdf').catch(() => null);
    }

    if (typeof html2pdf === 'undefined') {
      if (reportElement) reportElement.classList.remove('hidden');
      document.body.classList.add('printing-report');
      setTimeout(() => {
        window.print();
        setTimeout(() => {
          if (reportElement) reportElement.classList.add('hidden');
          document.body.classList.remove('printing-report');
        }, 1000);
      }, 200);
      return;
    }

    const btnPdf = document.getElementById('btnExportPDF');
    const prevBtnHtml = btnPdf ? btnPdf.innerHTML : '';
    if (btnPdf) {
      btnPdf.disabled = true;
      btnPdf.innerHTML = '<span>⏳ Membuat PDF...</span>';
    }

    const prevScrollX = window.scrollX || window.pageXOffset || 0;
    const prevScrollY = window.scrollY || window.pageYOffset || 0;
    const filename = `Laporan_Rekap_Nilai_CBT_${Date.now()}.pdf`;

    try {
      window.scrollTo(0, 0);
      const data = this.buildReportRenderData(results, subjectFilter, classFilter);
      const sheets = this.paginateReportSheets(data);
      const isBulkResults = sheets.length > 20;
      const resScale = isBulkResults ? 1.45 : 1.85;
      const resQuality = isBulkResults ? 0.85 : 0.92;

      const sheetOpt = {
        margin: [0, 0, 0, 0],
        filename,
        image: { type: 'jpeg', quality: resQuality },
        html2canvas: {
          scale: resScale,
          useCORS: true,
          logging: false,
          scrollX: 0,
          scrollY: 0,
          backgroundColor: '#ffffff',
          ignoreElements: (el) => {
            if (!el || !el.tagName) return false;
            const tag = el.tagName.toUpperCase();
            if (tag === 'SCRIPT' || tag === 'NOSCRIPT') return true;
            const doc = el.ownerDocument;
            if (doc && el.parentElement === doc.body) {
              const cls = typeof el.className === 'string' ? el.className : '';
              return !cls.includes('html2pdf__');
            }
            return false;
          },
          onclone: (clonedDoc) => {
            clonedDoc.documentElement.classList.remove('dark');
            if (clonedDoc.body) {
              clonedDoc.body.classList.remove('dark');
              clonedDoc.body.style.background = '#ffffff';
              clonedDoc.body.style.backgroundImage = 'none';
              clonedDoc.body.style.color = '#0f172a';
            }
            const container = clonedDoc.querySelector('.html2pdf__container');
            if (container) {
              container.style.left = '0px';
              container.style.right = 'auto';
              container.style.top = '0px';
              container.style.margin = '0px';
              container.style.background = '#ffffff';
            }
          }
        },
        jsPDF: { unit: 'mm', format: 'a4', orientation: 'landscape' }
      };

      const seedHtml = '<div style="width:10px;height:10px;background:#ffffff;"></div>';
      const pdfDoc = await html2pdf().set(sheetOpt).from(seedHtml).toPdf().get('pdf');

      for (let i = 0; i < sheets.length; i++) {
        await new Promise(resolve => setTimeout(resolve, 0));
        const canvas = await html2pdf().set(sheetOpt).from(sheets[i]).toCanvas().get('canvas');
        const imgData = canvas.toDataURL('image/jpeg', resQuality);

        if (i > 0) {
          pdfDoc.addPage('a4', 'landscape');
        }

        const pageW = 297;
        const maxPageH = 208;
        const naturalH = (canvas.height * pageW) / canvas.width;
        if (naturalH > maxPageH) {
          const ratio = maxPageH / naturalH;
          const fitW = pageW * ratio;
          const offsetX = (pageW - fitW) / 2;
          pdfDoc.addImage(imgData, 'JPEG', offsetX, 0, fitW, maxPageH, undefined, 'FAST');
        } else {
          pdfDoc.addImage(imgData, 'JPEG', 0, 0, pageW, naturalH, undefined, 'FAST');
        }
      }

      pdfDoc.save(filename);
    } catch (err) {
      console.error("Gagal export PDF rekap:", err);
      if (reportElement) reportElement.classList.remove('hidden');
      document.body.classList.add('printing-report');
      window.print();
      setTimeout(() => {
        if (reportElement) reportElement.classList.add('hidden');
        document.body.classList.remove('printing-report');
      }, 1000);
    } finally {
      window.scrollTo(prevScrollX, prevScrollY);
      if (btnPdf) {
        btnPdf.disabled = false;
        btnPdf.innerHTML = prevBtnHtml;
      }
    }
  }

  buildReportRenderData(results, subjectFilter, classFilter = null) {
    const analytics = this.getExamAnalytics(subjectFilter, classFilter);
    const cur = this.getCurrentTeacher();
    const teacherName = cur ? cur.name : "Guru Mata Pelajaran";
    const teacherNip = cur ? (cur.nip || "—") : "—";
    const subjectName = (subjectFilter && subjectFilter !== 'ALL')
      ? subjectFilter
      : (cur && cur.role !== 'admin' ? cur.subject : window.examEngine.config.subject);
    const cf = classFilter || this.selectedClassFilter;
    const classLabel = (cf && cf !== 'ALL')
      ? ` • Kelas ${cf}`
      : (cur && cur.role !== 'admin' && cur.classes ? ` • Kelas ${this.parseTeacherClasses(cur.classes).join(', ')}` : '');
    const cfg = this.getSchoolConfig();

    const esc = (val) => this.escapePrintHtml(val);
    const safeSub = esc(cfg.schoolSubtitle || '');
    const safeSchool = esc(cfg.schoolName || '');
    const safeAddr = esc(cfg.schoolAddress || '');
    const safeTitle = esc(window.examEngine?.config?.examTitle || 'UJIAN SEKOLAH');
    const safeSubject = esc(subjectName || '-');
    const safeClassLabel = esc(classLabel);
    const safeTitiMangsa = esc(`${cfg.city || 'Pacet'}, ${cfg.date || ''}`);
    const safeHeadmaster = esc(cfg.headmasterName || 'Kepala Sekolah');
    const safeHeadmasterNip = esc(cfg.headmasterNip || '—');
    const safeTeacher = esc(teacherName);
    const safeTeacherNip = esc(teacherNip);
    const safeStamp = esc(this.getPrintStampText());

    const logoLeftHtml = cfg.logoLeft
      ? `<img src="${cfg.logoLeft}" alt="Logo Kiri" style="width:58px; height:58px; object-fit:contain; flex-shrink:0;">`
      : `<div style="width:56px; height:56px; border-radius:8px; background:#1e3a8a; color:#ffffff; display:flex; align-items:center; justify-content:center; font-weight:900; font-size:11px; flex-shrink:0;">DINAS</div>`;

    const logoRightHtml = cfg.logoRight
      ? `<img src="${cfg.logoRight}" alt="Logo Kanan" style="width:58px; height:58px; object-fit:contain; flex-shrink:0;">`
      : `<div style="width:56px; height:56px; border-radius:50%; background:#059669; color:#ffffff; display:flex; align-items:center; justify-content:center; font-weight:900; font-size:11px; flex-shrink:0;">SMP</div>`;

    const kopHtml = `
      <div style="display:flex; align-items:center; justify-content:space-between; border-bottom:3px solid #0f172a; padding-bottom:6px; margin-bottom:8px; gap:12px; background:#ffffff; color:#0f172a;">
        ${logoLeftHtml}
        <div style="text-align:center; flex:1; padding:0 12px;">
          <div style="font-size:10.5px; font-weight:700; color:#475569; text-transform:uppercase;">${safeSub}</div>
          <div style="font-size:17px; font-weight:900; color:#0f172a; text-transform:uppercase; letter-spacing:0.6px; line-height:1.15;">${safeSchool}</div>
          <div style="font-size:9.5px; color:#334155; font-weight:600;">${safeAddr}</div>
          <div style="font-size:12.5px; font-weight:900; text-transform:uppercase; margin-top:3px; color:#1e3a8a;">LEMBAR REKAPITULASI RESMI HASIL UJIAN SEKOLAH</div>
          <div style="font-size:10.5px; font-weight:700; color:#334155;">${safeTitle} • Mapel: ${safeSubject}${safeClassLabel}</div>
        </div>
        ${logoRightHtml}
      </div>
    `;

    const buildContHeaderHtml = (pageNum, totalPages) => `
      <div style="display:flex; align-items:center; justify-content:space-between; border-bottom:2px solid #0f172a; padding-bottom:4px; margin-bottom:8px; background:#ffffff; color:#0f172a; font-size:10.5px;">
        <div style="font-weight:900; color:#0f172a; text-transform:uppercase;">${safeSchool} — LEMBAR REKAPITULASI HASIL UJIAN</div>
        <div style="font-weight:700; color:#334155;">Mapel: ${safeSubject}${safeClassLabel} &bull; Halaman ${pageNum} / ${totalPages}</div>
      </div>
    `;

    const summaryHtml = `
      <div style="background:#f8fafc; border:1px solid #cbd5e1; border-radius:10px; padding:7px 9px; margin-bottom:8px; color:#0f172a;">
        <div style="font-size:10px; font-weight:800; text-transform:uppercase; color:#334155; margin-bottom:5px; border-bottom:1px solid #e2e8f0; padding-bottom:3px;">Ringkasan Statistik Rekapitulasi:</div>
        <table style="width:100%; border-collapse:separate; border-spacing:6px 0; text-align:center;">
          <tr>
            <td style="width:20%; background:#ffffff; border:1px solid #e2e8f0; border-radius:6px; padding:5px 4px;">
              <span style="display:block; font-size:9.5px; color:#64748b;">Rata-Rata Nilai</span>
              <span style="font-size:13px; font-weight:900; color:#1d4ed8;">${esc(analytics.averageScore)}</span>
            </td>
            <td style="width:20%; background:#ffffff; border:1px solid #e2e8f0; border-radius:6px; padding:5px 4px;">
              <span style="display:block; font-size:9.5px; color:#64748b;">Nilai Tertinggi</span>
              <span style="font-size:12px; font-weight:900; color:#047857;">${esc(analytics.highestScore)} (${esc(analytics.highestStudent)})</span>
            </td>
            <td style="width:20%; background:#ffffff; border:1px solid #e2e8f0; border-radius:6px; padding:5px 4px;">
              <span style="display:block; font-size:9.5px; color:#64748b;">Nilai Terendah</span>
              <span style="font-size:12px; font-weight:900; color:#b45309;">${esc(analytics.lowestScore)} (${esc(analytics.lowestStudent)})</span>
            </td>
            <td style="width:20%; background:#ffffff; border:1px solid #e2e8f0; border-radius:6px; padding:5px 4px;">
              <span style="display:block; font-size:9.5px; color:#64748b;">Total Peserta</span>
              <span style="font-size:13px; font-weight:900; color:#0f172a;">${esc(analytics.totalStudents)} Siswa</span>
            </td>
            <td style="width:20%; background:#ffffff; border:1px solid #e2e8f0; border-radius:6px; padding:5px 4px;">
              <span style="display:block; font-size:9.5px; color:#64748b;">Ketuntasan (&ge;75)</span>
              <span style="font-size:13px; font-weight:900; color:#7e22ce;">${esc(analytics.passRatePercentage)}%</span>
            </td>
          </tr>
        </table>
      </div>
    `;

    const theadHtml = `
      <thead>
        <tr style="background:#f1f5f9; border-bottom:1px solid #cbd5e1; font-weight:700; color:#334155; font-size:10px;">
          <th style="padding:5px 4px; border:1px solid #cbd5e1; text-align:center; width:34px; color:#334155;">Rank</th>
          <th style="padding:5px 5px; border:1px solid #cbd5e1; text-align:left; color:#334155;">Nama Siswa</th>
          <th style="padding:5px 5px; border:1px solid #cbd5e1; text-align:left; width:82px; color:#334155;">NISN</th>
          <th style="padding:5px 4px; border:1px solid #cbd5e1; text-align:center; width:46px; color:#334155;">Kelas</th>
          <th style="padding:5px 4px; border:1px solid #cbd5e1; text-align:center; width:50px; color:#334155;">Nilai Akhir</th>
          <th style="padding:5px 4px; border:1px solid #cbd5e1; text-align:center; width:76px; color:#334155;">Status Remedial</th>
          <th style="padding:5px 5px; border:1px solid #cbd5e1; text-align:left; color:#334155;">Jawaban Siswa (Per Nomor)</th>
          <th style="padding:5px 4px; border:1px solid #cbd5e1; text-align:center; width:96px; color:#334155;">Waktu Selesai</th>
          <th style="padding:5px 4px; border:1px solid #cbd5e1; text-align:center; width:54px; color:#334155;">B/S/K</th>
          <th style="padding:5px 4px; border:1px solid #cbd5e1; text-align:center; width:62px; color:#334155;">Ket. Curang</th>
        </tr>
      </thead>
    `;

    const rowsHtmlArray = results.map((r, idx) => {
      const items = this.getAnswerBreakdownItems(r);
      const ansHtml = items.length > 0
        ? items.map(it => {
            if (it.status === 'correct') {
              return `<span style="display:inline-block; margin:1px 2px; padding:1px 4px; border-radius:3px; background:#dcfce7; color:#166534; font-weight:700; font-size:8.5px;">${esc(it.num)}.${esc(it.studentVal)}&#10003;</span>`;
            }
            return `<span style="display:inline-block; margin:1px 2px; padding:1px 4px; border-radius:3px; background:#fee2e2; color:#991b1b; font-weight:700; font-size:8.5px;">${esc(it.num)}.${esc(it.studentVal)}&#10007;(${esc(it.correctVal)})</span>`;
          }).join('')
        : '<span style="color:#64748b; font-size:9px;">-</span>';

      const isRemedial = Number(r.finalScore || 0) < 75;
      const pointsText = this.formatResultPointsDisplay(r);
      const pointsSubHtml = pointsText !== '-'
        ? `<div style="font-size:7.5px; font-weight:600; color:#475569; margin-top:1px; white-space:nowrap;">(${esc(pointsText)})</div>`
        : '';
      const rowBg = idx % 2 === 1 ? '#f8fafc' : '#ffffff';
      return `
        <tr style="background:${rowBg}; color:#0f172a; border-bottom:1px solid #cbd5e1; font-size:9.5px; break-inside:avoid; page-break-inside:avoid;">
          <td style="padding:4px 4px; border:1px solid #cbd5e1; text-align:center; font-weight:700; color:#0f172a;">${idx + 1}</td>
          <td style="padding:4px 5px; border:1px solid #cbd5e1; font-weight:700; color:#0f172a;">${esc(r.student?.name || '-')}</td>
          <td style="padding:4px 5px; border:1px solid #cbd5e1; font-family:monospace; color:#0f172a;">${esc(r.student?.nisn || '-')}</td>
          <td style="padding:4px 4px; border:1px solid #cbd5e1; text-align:center; color:#0f172a;">${esc(r.student?.class || '-')}</td>
          <td style="padding:4px 4px; border:1px solid #cbd5e1; text-align:center; font-weight:900; font-size:11.5px; color:${isRemedial ? '#dc2626' : '#15803d'};">${esc(r.finalScore)}${pointsSubHtml}</td>
          <td style="padding:4px 4px; border:1px solid #cbd5e1; text-align:center; font-weight:800; font-size:9.5px; color:${isRemedial ? '#dc2626' : '#15803d'}; white-space:nowrap;">${isRemedial ? 'Remedial' : 'Tidak Remedial'}</td>
          <td style="padding:4px 5px; border:1px solid #cbd5e1; line-height:1.35; color:#0f172a;">${ansHtml}</td>
          <td style="padding:4px 4px; border:1px solid #cbd5e1; text-align:center; color:#0f172a;">${esc(r.completedAt || '-')}</td>
          <td style="padding:4px 4px; border:1px solid #cbd5e1; text-align:center; color:#0f172a;">${esc(r.correctCount)} / ${esc(r.incorrectCount)} / ${esc(r.unattemptedCount)}</td>
          <td style="padding:4px 4px; border:1px solid #cbd5e1; text-align:center; color:#0f172a;">${(r.cheatCount || 0) > 0 ? esc(r.cheatCount) + 'x Tab' : 'Tertib'}</td>
        </tr>
      `;
    });

    const signatureWrapHtml = `
      <div style="background:#ffffff; color:#0f172a; padding-top:4px; padding-bottom:4px; break-inside:avoid; page-break-inside:avoid;">
        <table style="width:100%; border-collapse:collapse; border-top:1px solid #cbd5e1; font-size:11px; line-height:1.35; color:#0f172a;">
          <tr>
            <td style="width:50%; text-align:center; vertical-align:top; padding:7px 12px 2px 12px;">
              <div style="visibility:hidden; font-weight:500;">${safeTitiMangsa}</div>
              <div style="color:#1e293b;">Mengetahui,</div>
              <div style="font-weight:700; color:#0f172a;">Kepala Sekolah</div>
              <div style="height:36px;"></div>
              <div><span style="display:inline-block; font-weight:700; color:#0f172a; border-bottom:1.2px solid #0f172a; padding-bottom:1.5px; line-height:1.25;">${safeHeadmaster}</span></div>
              <div style="font-size:10px; color:#475569; margin-top:3px;">NIP. ${safeHeadmasterNip}</div>
            </td>
            <td style="width:50%; text-align:center; vertical-align:top; padding:7px 12px 2px 12px;">
              <div style="font-weight:600; color:#1e293b;">${safeTitiMangsa}</div>
              <div style="color:#1e293b;">Dibuat Oleh,</div>
              <div style="font-weight:700; color:#0f172a;">Guru Mata Pelajaran</div>
              <div style="height:36px;"></div>
              <div><span style="display:inline-block; font-weight:700; color:#0f172a; border-bottom:1.2px solid #0f172a; padding-bottom:1.5px; line-height:1.25;">${safeTeacher}</span></div>
              <div style="font-size:10px; color:#475569; margin-top:3px;">NIP. ${safeTeacherNip}</div>
            </td>
          </tr>
        </table>
        <div class="cbt-print-footer-note" style="font-size:8.5px; color:#1d4ed8; font-style:italic; text-align:center; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; margin-top:5px; padding-top:4px; border-top:1px solid #e2e8f0;">${safeStamp}</div>
      </div>
    `;

    return {
      analytics,
      teacherName,
      teacherNip,
      subjectName,
      classLabel,
      cfg,
      kopHtml,
      buildContHeaderHtml,
      summaryHtml,
      theadHtml,
      rowsHtmlArray,
      signatureWrapHtml
    };
  }

  paginateReportSheets(data) {
    const measurer = document.createElement('div');
    measurer.className = 'cbt-light-paper';
    measurer.style.cssText = 'position:fixed; left:-99999px; top:0; width:297mm; padding:6mm 8mm 7mm 8mm; background:#ffffff; color:#0f172a; font-family:"Plus Jakarta Sans", Arial, sans-serif; box-sizing:border-box; visibility:hidden; pointer-events:none; z-index:-1;';
    document.body.appendChild(measurer);

    const wrapSheet = (innerHtml) => `
      <div class="cbt-report-paper-sheet cbt-light-paper" style="width:297mm; padding:6mm 8mm 7mm 8mm; background:#ffffff; color:#0f172a; font-family:'Plus Jakarta Sans', Arial, sans-serif; box-sizing:border-box;">
        ${innerHtml}
      </div>
    `;

    try {
      const sheetRectW = measurer.getBoundingClientRect().width || 1122;
      const pxPerMm = sheetRectW / 297;
      // Total tinggi A4 landscape = 210mm; padding atas+bawah = 13mm; sisakan 5mm ruang aman -> budget konten dalam 192mm
      const maxInnerPx = Math.floor(191 * pxPerMm);

      measurer.innerHTML = `
        <div class="_m_kop">${data.kopHtml}</div>
        <div class="_m_cont">${data.buildContHeaderHtml(2, 2)}</div>
        <div class="_m_sum">${data.summaryHtml}</div>
        <table style="width:100%; border-collapse:collapse; margin-bottom:6px;">
          ${data.theadHtml}
          <tbody class="_m_tbody">${data.rowsHtmlArray.join('')}</tbody>
        </table>
        <div class="_m_sig">${data.signatureWrapHtml}</div>
      `;

      const kopH = Math.ceil(measurer.querySelector('._m_kop')?.getBoundingClientRect().height || 95);
      const contH = Math.ceil(measurer.querySelector('._m_cont')?.getBoundingClientRect().height || 30);
      const sumH = Math.ceil(measurer.querySelector('._m_sum')?.getBoundingClientRect().height || 82);
      const theadH = Math.ceil(measurer.querySelector('thead')?.getBoundingClientRect().height || 28);
      const sigH = Math.ceil(measurer.querySelector('._m_sig')?.getBoundingClientRect().height || 135);
      const rowNodes = Array.from(measurer.querySelectorAll('._m_tbody tr'));
      const rowHeights = rowNodes.map(tr => Math.ceil(tr.getBoundingClientRect().height || 32));
      const tableMarginGap = 10;

      const pageGroups = [];
      let currentRows = [];
      let isFirstPage = true;
      let currentH = kopH + sumH + theadH + tableMarginGap;

      for (let i = 0; i < data.rowsHtmlArray.length; i++) {
        const rh = rowHeights[i] || 32;
        if (currentRows.length > 0 && currentH + rh > maxInnerPx) {
          pageGroups.push({ isFirst: isFirstPage, rows: currentRows, withSig: false });
          isFirstPage = false;
          currentRows = [];
          currentH = contH + theadH + tableMarginGap;
        }
        currentRows.push({ html: data.rowsHtmlArray[i], height: rh });
        currentH += rh;
      }

      if (currentH + sigH <= maxInnerPx) {
        pageGroups.push({ isFirst: isFirstPage, rows: currentRows, withSig: true });
      } else {
        // Jika titi mangsa tidak muat di halaman terakhir, pindahkan 1 baris terakhir (jika cukup & aman) agar halaman penutup tetap proporsional
        let carriedRows = [];
        if (currentRows.length > 1) {
          const lastItem = currentRows[currentRows.length - 1];
          if (contH + theadH + tableMarginGap + lastItem.height + sigH <= maxInnerPx) {
            carriedRows.push(currentRows.pop());
          }
        }
        pageGroups.push({ isFirst: isFirstPage, rows: currentRows, withSig: false });
        pageGroups.push({ isFirst: false, rows: carriedRows, withSig: true });
      }

      const totalPages = pageGroups.length;
      return pageGroups.map((pg, idx) => {
        const headerHtml = pg.isFirst
          ? `${data.kopHtml}${data.summaryHtml}`
          : data.buildContHeaderHtml(idx + 1, totalPages);
        const tableHtml = pg.rows.length > 0
          ? `<table style="width:100%; border-collapse:collapse; background:#ffffff; color:#0f172a; margin-bottom:6px;">${data.theadHtml}<tbody>${pg.rows.map(r => r.html).join('')}</tbody></table>`
          : '';
        const sigHtml = pg.withSig ? data.signatureWrapHtml : '';
        return wrapSheet(`${headerHtml}${tableHtml}${sigHtml}`);
      });
    } finally {
      measurer.remove();
    }
  }

  populateReportHTML(el, results, subjectFilter, classFilter = null) {
    const data = this.buildReportRenderData(results, subjectFilter, classFilter);
    const { analytics, teacherName, teacherNip, cfg, kopHtml, rowsHtmlArray } = data;

    const kopEl = document.getElementById('repKopSurat');
    if (kopEl) kopEl.innerHTML = kopHtml;

    const repAvgEl = document.getElementById('repAvg');
    if (repAvgEl) repAvgEl.innerText = analytics.averageScore;

    const repHighEl = document.getElementById('repHigh');
    if (repHighEl) repHighEl.innerText = `${analytics.highestScore} (${analytics.highestStudent})`;

    const repLowEl = document.getElementById('repLow');
    if (repLowEl) repLowEl.innerText = `${analytics.lowestScore} (${analytics.lowestStudent})`;

    const repTotalEl = document.getElementById('repTotal');
    if (repTotalEl) repTotalEl.innerText = `${analytics.totalStudents} Siswa`;

    const repPassEl = document.getElementById('repPass');
    if (repPassEl) repPassEl.innerText = `${analytics.passRatePercentage}%`;

    const repTeacherNameEl = document.getElementById('repTeacherName');
    if (repTeacherNameEl) repTeacherNameEl.innerText = teacherName;

    const repTeacherNipEl = document.getElementById('repTeacherNip');
    if (repTeacherNipEl) repTeacherNipEl.innerText = `NIP. ${teacherNip}`;

    const repHeadmasterEl = document.getElementById('repHeadmasterName');
    if (repHeadmasterEl) repHeadmasterEl.innerText = cfg.headmasterName;

    const repHeadmasterNipEl = document.getElementById('repHeadmasterNip');
    if (repHeadmasterNipEl) repHeadmasterNipEl.innerText = `NIP. ${cfg.headmasterNip}`;

    const repTitiMangsaEl = document.getElementById('repTitiMangsa');
    if (repTitiMangsaEl) repTitiMangsaEl.innerText = `${cfg.city}, ${cfg.date}`;

    const repTitiMangsaLeftEl = document.getElementById('repTitiMangsaLeft');
    if (repTitiMangsaLeftEl) repTitiMangsaLeftEl.innerText = `${cfg.city}, ${cfg.date}`;

    const tbody = document.getElementById('repTableBody');
    if (tbody) tbody.innerHTML = rowsHtmlArray.join('');

    const repAutoNoteEl = document.getElementById('repAutoPrintNote');
    if (repAutoNoteEl) repAutoNoteEl.innerText = this.getPrintStampText();
  }

  // ===================== STATUS REMEDIAL & HAK AKSES TOMBOL =====================
  getRemedialStatusLabel(score) {
    return Number(score || 0) < 75 ? 'Remedial' : 'Tidak Remedial';
  }

  getDefaultButtonPermissions() {
    return {
      mode: 'disable', // 'disable' = kunci abu-abu tidak bisa diklik, 'hide' = sembunyikan total
      disabled: {}
    };
  }

  normalizeButtonPermissions(raw) {
    const def = this.getDefaultButtonPermissions();
    if (!raw || typeof raw !== 'object') return def;
    const mode = raw.mode === 'hide' ? 'hide' : 'disable';
    const disabledMap = {};
    if (raw.disabled && typeof raw.disabled === 'object') {
      Object.keys(raw.disabled).forEach(k => {
        if (raw.disabled[k] === true) disabledMap[k] = true;
      });
    }
    return { mode, disabled: disabledMap };
  }

  getButtonPermissionCatalog() {
    return {
      guru: [
        { key: 'guru_tab_results', group: 'Menu Sidebar Guru', label: 'Menu: Rekap Nilai & Peringkat', selector: '#adminTabBtnResults', tabId: 'tabResults' },
        { key: 'guru_tab_monitoring', group: 'Menu Sidebar Guru', label: 'Menu: Monitoring Login Siswa', selector: '#adminTabBtnMonitoring', tabId: 'tabMonitoring' },
        { key: 'guru_tab_questions', group: 'Menu Sidebar Guru', label: 'Menu: Bank Soal', selector: '#adminTabBtnQuestions', tabId: 'tabQuestions' },
        { key: 'guru_btn_refresh_dashboard', group: 'Dashboard Guru', label: 'Tombol: 🔄 Segarkan Data Dashboard', selector: '#btnRefreshDashboardOverview' },
        { key: 'guru_btn_download_dashboard_pdf', group: 'Dashboard Guru', label: 'Tombol: 📄 Download PDF Dashboard', selector: '#btnDownloadDashboardPdf' },
        { key: 'guru_btn_dash_jumps', group: 'Dashboard Guru', label: 'Tombol Pintas Dashboard (Pantau / Rekap / Cek / Bank Soal)', selector: '.dash-jump-btn, #btnDashOpenPreExam' },
        { key: 'guru_btn_clear_results', group: 'Rekap Nilai Guru', label: 'Tombol: 🗑️ Hapus Rekap Nilai', selector: '#btnClearAllResults' },
        { key: 'guru_btn_export_excel', group: 'Rekap Nilai Guru', label: 'Tombol: Download Excel (.xlsx)', selector: '#btnExportExcel' },
        { key: 'guru_btn_export_pdf', group: 'Rekap Nilai Guru', label: 'Tombol: Download PDF (.pdf)', selector: '#btnExportPDF' },
        { key: 'guru_btn_save_attempt_rule', group: 'Monitoring Guru', label: 'Tombol: 💾 Simpan Batas Percobaan', selector: '#btnSaveAttemptRule' },
        { key: 'guru_btn_refresh_monitoring', group: 'Monitoring Guru', label: 'Tombol: 🔄 Refresh Pantauan', selector: '#btnRefreshMonitoring' },
        { key: 'guru_btn_reset_student_attempt', group: 'Monitoring Guru', label: 'Tombol Tabel: 🔄 Izinkan Ulang Siswa', selector: '.btn-reset-student-attempt' },
        { key: 'guru_btn_add_question', group: 'Bank Soal Guru', label: 'Tombol: + Tambah Soal', selector: '#btnOpenAddQuestion' },
        { key: 'guru_btn_edit_question', group: 'Bank Soal Guru', label: 'Tombol Kartu: ✏️ Edit Soal', selector: '.btn-edit-q' },
        { key: 'guru_btn_delete_question', group: 'Bank Soal Guru', label: 'Tombol Kartu: 🗑️ Hapus Soal', selector: '.btn-delete-q' },
        { key: 'guru_btn_seed_simulasi', group: 'Bank Soal Guru', label: 'Tombol: 🧪 Soal Simulasi', selector: '#btnSeedTrialQuestions' },
        { key: 'guru_btn_clear_simulasi', group: 'Bank Soal Guru', label: 'Tombol: 🗑️ Hapus Soal Simulasi', selector: '#btnClearTrialQuestions' },
        { key: 'guru_btn_print_questions', group: 'Bank Soal Guru', label: 'Tombol: 📄 Download Naskah Soal', selector: '#btnOpenPrintQuestions' },
        { key: 'guru_btn_item_analysis', group: 'Bank Soal Guru', label: 'Tombol: 📈 Analisis Butir Soal', selector: '#btnToggleItemAnalysis' },
        { key: 'guru_btn_pre_exam_audit', group: 'Bank Soal Guru', label: 'Tombol: 🛡️ Cek Pra-Ujian', selector: '#btnTogglePreExamAudit' },
        { key: 'guru_btn_refresh_questions', group: 'Bank Soal Guru', label: 'Tombol: 🔄 Segarkan Soal', selector: '#btnRefreshQuestionsCloud' }
      ],
      admin: [
        { key: 'admin_tab_results', group: 'Menu Sidebar Admin', label: 'Menu: Rekap Nilai & Peringkat', selector: '#adminTabBtnResults', tabId: 'tabResults' },
        { key: 'admin_tab_monitoring', group: 'Menu Sidebar Admin', label: 'Menu: Monitoring Login Siswa', selector: '#adminTabBtnMonitoring', tabId: 'tabMonitoring' },
        { key: 'admin_tab_schedules', group: 'Menu Sidebar Admin', label: 'Menu: Jadwal & Mata Pelajaran', selector: '#adminTabBtnSchedules', tabId: 'tabSchedules' },
        { key: 'admin_tab_questions', group: 'Menu Sidebar Admin', label: 'Menu: Bank Soal', selector: '#adminTabBtnQuestions', tabId: 'tabQuestions' },
        { key: 'admin_tab_students', group: 'Menu Sidebar Admin', label: 'Menu: Data Siswa', selector: '#adminTabBtnStudents', tabId: 'tabStudents' },
        { key: 'admin_tab_teachers', group: 'Menu Sidebar Admin', label: 'Menu: Data Guru', selector: '#adminTabBtnTeachers', tabId: 'tabTeachers' },
        { key: 'admin_tab_administration', group: 'Menu Sidebar Admin', label: 'Menu: Administrasi', selector: '#adminTabBtnAdministration', tabId: 'tabAdministration' },
        { key: 'admin_tab_database', group: 'Menu Sidebar Admin', label: 'Menu: Manajemen Database', selector: '#adminTabBtnDatabase', tabId: 'tabDatabase' },
        { key: 'admin_tab_backup', group: 'Menu Sidebar Admin', label: 'Menu: Backup & Restore', selector: '#adminTabBtnBackup', tabId: 'tabBackup' },
        { key: 'admin_btn_refresh_dashboard', group: 'Dashboard & Rekap Admin', label: 'Tombol: 🔄 Segarkan Data Dashboard', selector: '#btnRefreshDashboardOverview' },
        { key: 'admin_btn_download_dashboard_pdf', group: 'Dashboard & Rekap Admin', label: 'Tombol: 📄 Download PDF Dashboard', selector: '#btnDownloadDashboardPdf' },
        { key: 'admin_btn_clear_results', group: 'Dashboard & Rekap Admin', label: 'Tombol: 🗑️ Hapus Rekap Nilai', selector: '#btnClearAllResults' },
        { key: 'admin_btn_export_excel', group: 'Dashboard & Rekap Admin', label: 'Tombol: Download Excel (.xlsx)', selector: '#btnExportExcel' },
        { key: 'admin_btn_export_pdf', group: 'Dashboard & Rekap Admin', label: 'Tombol: Download PDF (.pdf)', selector: '#btnExportPDF' },
        { key: 'admin_btn_save_attempt_rule', group: 'Monitoring Admin', label: 'Tombol: 💾 Simpan Batas Percobaan', selector: '#btnSaveAttemptRule' },
        { key: 'admin_btn_refresh_monitoring', group: 'Monitoring Admin', label: 'Tombol: 🔄 Refresh Pantauan', selector: '#btnRefreshMonitoring' },
        { key: 'admin_btn_clear_monitoring_history', group: 'Monitoring Admin', label: 'Tombol: 🗑️ Hapus Riwayat Monitoring', selector: '#btnClearMonitoringHistory' },
        { key: 'admin_btn_reset_student_attempt', group: 'Monitoring Admin', label: 'Tombol Tabel: 🔄 Izinkan Ulang Siswa', selector: '.btn-reset-student-attempt' },
        { key: 'admin_btn_submit_schedule', group: 'Jadwal & Mapel Admin', label: 'Tombol: 💾 Simpan ke Daftar Jadwal', selector: '#btnSubmitSchedule' },
        { key: 'admin_btn_toggle_schedule', group: 'Jadwal & Mapel Admin', label: 'Tombol: ▶ Aktifkan / Nonaktifkan Mapel & Semua', selector: '#btnDeactivateAllSchedules, .btn-activate-schedule, .btn-deactivate-schedule' },
        { key: 'admin_btn_edit_schedule', group: 'Jadwal & Mapel Admin', label: 'Tombol Tabel: ✏️ Edit Jadwal', selector: '.btn-edit-schedule' },
        { key: 'admin_btn_delete_schedule', group: 'Jadwal & Mapel Admin', label: 'Tombol Tabel: 🗑️ Hapus Jadwal', selector: '.btn-delete-schedule' },
        { key: 'admin_btn_add_question', group: 'Bank Soal Admin', label: 'Tombol: + Tambah Soal', selector: '#btnOpenAddQuestion' },
        { key: 'admin_btn_edit_question', group: 'Bank Soal Admin', label: 'Tombol Kartu: ✏️ Edit Soal', selector: '.btn-edit-q' },
        { key: 'admin_btn_delete_question', group: 'Bank Soal Admin', label: 'Tombol Kartu: 🗑️ Hapus Soal', selector: '.btn-delete-q' },
        { key: 'admin_btn_seed_simulasi', group: 'Bank Soal Admin', label: 'Tombol: 🧪 Soal Simulasi', selector: '#btnSeedTrialQuestions' },
        { key: 'admin_btn_clear_simulasi', group: 'Bank Soal Admin', label: 'Tombol: 🗑️ Hapus Soal Simulasi', selector: '#btnClearTrialQuestions' },
        { key: 'admin_btn_reset_questions', group: 'Bank Soal Admin', label: 'Tombol: ↺ Reset Soal Bawaan', selector: '#btnResetDefaultQuestions' },
        { key: 'admin_btn_import_questions', group: 'Bank Soal Admin', label: 'Tombol: 📥 Impor JSON Soal', selector: '#btnImportQuestions' },
        { key: 'admin_btn_export_questions', group: 'Bank Soal Admin', label: 'Tombol: 📤 Ekspor JSON Soal', selector: '#btnExportQuestions' },
        { key: 'admin_btn_print_questions', group: 'Bank Soal Admin', label: 'Tombol: 📄 Download Naskah Soal', selector: '#btnOpenPrintQuestions' },
        { key: 'admin_btn_item_analysis', group: 'Bank Soal Admin', label: 'Tombol: 📈 Analisis Butir Soal', selector: '#btnToggleItemAnalysis' },
        { key: 'admin_btn_pre_exam_audit', group: 'Bank Soal Admin', label: 'Tombol: 🛡️ Cek Pra-Ujian', selector: '#btnTogglePreExamAudit' },
        { key: 'admin_btn_refresh_questions', group: 'Bank Soal Admin', label: 'Tombol: 🔄 Segarkan Soal', selector: '#btnRefreshQuestionsCloud' },
        { key: 'admin_btn_add_student', group: 'Data Siswa Admin', label: 'Tombol: + Tambah Siswa', selector: '#btnOpenAddStudent' },
        { key: 'admin_btn_edit_student', group: 'Data Siswa Admin', label: 'Tombol Tabel: ✏️ Edit Siswa', selector: '.btn-edit-student' },
        { key: 'admin_btn_delete_student', group: 'Data Siswa Admin', label: 'Tombol Tabel: 🗑️ Hapus Siswa', selector: '.btn-delete-student' },
        { key: 'admin_btn_assign_exam_rooms', group: 'Data Siswa Admin', label: 'Tombol: 🏫 Atur / Acak Ruang', selector: '#btnOpenAssignExamRooms, #btnAdminDocAssignRooms' },
        { key: 'admin_btn_import_export_students', group: 'Data Siswa Admin', label: 'Tombol: 📄 Template & 📥 Impor Excel Siswa', selector: '#btnDownloadStudentTemplate, #btnTriggerImportStudents' },
        { key: 'admin_btn_print_student_cards', group: 'Administrasi Ujian Admin', label: 'Tombol: 🪪 5. Kartu Peserta Siswa', selector: '#btnPrintStudentCards' },
        { key: 'admin_btn_print_attendance', group: 'Administrasi Ujian Admin', label: 'Tombol: 📋 1. Daftar Hadir', selector: '#btnOpenAttendanceSheet' },
        { key: 'admin_btn_print_room_docs', group: 'Administrasi Ujian Admin', label: 'Tombol: 👥 2. Daftar Peserta & 🗺️ 3. Denah', selector: '#btnOpenRoomDocsModal, #btnOpenDenahModal' },
        { key: 'admin_btn_print_berita_acara', group: 'Administrasi Ujian Admin', label: 'Tombol: 📝 4. Berita Acara', selector: '#btnOpenBeritaAcaraModal' },
        { key: 'admin_btn_reset_student_passwords', group: 'Data Siswa Admin', label: 'Tombol: 🔄 Reset Password Siswa (123)', selector: '#btnResetAllStudentPasswords' },
        { key: 'admin_btn_demo_students', group: 'Data Siswa Admin', label: 'Tombol: 🎲 Isi 250 Siswa Demo', selector: '#btnGenerate250Demo' },
        { key: 'admin_btn_clear_students', group: 'Data Siswa Admin', label: 'Tombol: 🗑️ Hapus Semua Siswa', selector: '#btnClearStudents' },
        { key: 'admin_btn_add_teacher', group: 'Data Guru Admin', label: 'Tombol: + Tambah Guru Baru', selector: '#btnOpenAddTeacher' },
        { key: 'admin_btn_edit_teacher', group: 'Data Guru Admin', label: 'Tombol Tabel: ✏️ Edit Guru', selector: '.btn-edit-teacher' },
        { key: 'admin_btn_delete_teacher', group: 'Data Guru Admin', label: 'Tombol Tabel: 🗑️ Hapus Guru', selector: '.btn-delete-teacher' },
        { key: 'admin_btn_import_export_teachers', group: 'Data Guru Admin', label: 'Tombol: 📄 Template Guru/Pengawas & 📥 Impor Excel', selector: '#btnDownloadTeacherTemplate, #btnDownloadPengawasTemplate, #btnTriggerImportTeachers' },
        { key: 'admin_btn_print_teacher_cards', group: 'Administrasi Ujian Admin', label: 'Tombol: 🪪 6. Kartu Login Guru & Pengawas', selector: '#btnPrintTeacherCards' },
        { key: 'admin_btn_print_desk_cards', group: 'Administrasi Ujian Admin', label: 'Tombol: 🏷️ 7. Kartu Peserta (Tempel Meja)', selector: '#btnPrintDeskCards' },
        { key: 'admin_btn_print_full_cards_16x21', group: 'Administrasi Ujian Admin', label: 'Tombol: 🪪 8. Kartu Peserta (16 x 21 cm)', selector: '#btnPrintFullCards16x21' },
        { key: 'admin_btn_reset_teacher_passwords', group: 'Data Guru Admin', label: 'Tombol: 🔄 Reset Password Guru (guru123)', selector: '#btnResetAllTeacherPasswords' },
        { key: 'admin_btn_pull_cloud', group: 'Database & Backup Admin', label: 'Tombol: ⬇️ Ambil Data dari Cloud', selector: '#btnPullFromCloud' },
        { key: 'admin_btn_push_cloud', group: 'Database & Backup Admin', label: 'Tombol: ☁️ Kirim Semua Data ke Cloud', selector: '#btnPushAllToCloud' },
        { key: 'admin_btn_save_supabase', group: 'Database & Backup Admin', label: 'Tombol: 💾 Simpan & Sinkron Cloud', selector: '#formSupabaseConfig button[type="submit"]' },
        { key: 'admin_btn_export_backup', group: 'Database & Backup Admin', label: 'Tombol: 📥 Download Backup (.json)', selector: '#btnExportFullBackup' },
        { key: 'admin_btn_import_backup', group: 'Database & Backup Admin', label: 'Tombol: 📤 Pulihkan Data Backup (.json)', selector: '#btnTriggerImportFullBackup' }
      ]
    };
  }

  getButtonPermissions() {
    const cfg = this.getSchoolConfig();
    return this.normalizeButtonPermissions(cfg.buttonPermissions);
  }

  saveButtonPermissions(nextPerms, skipCloudPush = false) {
    const cfg = this.getSchoolConfig();
    cfg.buttonPermissions = this.normalizeButtonPermissions(nextPerms);
    return this.saveSchoolConfig(cfg, skipCloudPush);
  }

  isTabDisabledForRole(tabId, isAdmin) {
    if (!tabId || tabId === 'tabDashboard' || (isAdmin && tabId === 'tabSettings')) return false;
    if (!isAdmin && this.isPengawasUser() && tabId === 'tabMonitoring') return false;
    const perms = this.getButtonPermissions();
    const list = isAdmin ? this.getButtonPermissionCatalog().admin : this.getButtonPermissionCatalog().guru;
    const matched = list.find(item => item.tabId === tabId);
    return Boolean(matched && perms.disabled && perms.disabled[matched.key] === true);
  }

  // ===================== KONFIGURASI SEKOLAH & TITI MANGSA =====================
  getDefaultAttendanceIdentity(schoolCfg = null) {
    const cfg = schoolCfg || {};
    const schoolSub = String(cfg.schoolSubtitle || '').toUpperCase();
    let inferredCity = 'KABUPATEN CIANJUR';
    if (schoolSub.includes('MOJOKERTO')) inferredCity = 'KABUPATEN MOJOKERTO';
    else if (cfg.city && String(cfg.city).trim()) {
      const c = String(cfg.city).trim().toUpperCase();
      inferredCity = c.startsWith('KABUPATEN') || c.startsWith('KOTA') ? c : `KABUPATEN ${c}`;
    }
    return {
      docTitle: 'DAFTAR HADIR PESERTA',
      examTitle: 'ASESMEN SUMATIF AKHIR SEMESTER (ASAS)',
      academicYear: 'TAHUN PELAJARAN 2026/2027',
      cityRegency: inferredCity,
      cityCode: '15',
      schoolName: String(cfg.schoolName || 'SMP NEGERI 2 PACET').toUpperCase(),
      schoolCode: '1031',
      serverRoom: '',
      session: '1',
      dayText: '',
      dateText: '',
      timeRange: '07.30 - 09.30',
      subjectName: '',
      headmasterName: cfg.headmasterName || 'Drs. H. Mulyono, M.Pd.',
      headmasterNip: cfg.headmasterNip || '19680512 199403 1 004',
      pengawasName: '',
      pengawasNip: '',
      notes: '1. Dibuat rangkap 2 (dua), masing-masing untuk arsip sekolah dan panitia ujian.\n2. Pengawas ruang menyilang Nama Peserta yang tidak hadir.\n3. Daftar hadir diserahkan kepada panitia ujian setelah sesi selesai.',
      autoTotalStudents: true,
      paperSize: 'F4',
      rowsPerPage: 25
    };
  }

  getDefaultRoomDocsFormat(schoolCfg = null) {
    const cfg = schoolCfg || {};
    const att = cfg.attendanceIdentity || {};
    const schoolSub = String(cfg.schoolSubtitle || '').toUpperCase();
    let inferredCity = att.cityRegency || 'KABUPATEN MOJOKERTO';
    if (!att.cityRegency && !schoolSub.includes('MOJOKERTO') && cfg.city) {
      const c = String(cfg.city).trim().toUpperCase();
      inferredCity = c.startsWith('KABUPATEN') || c.startsWith('KOTA') ? c : `KABUPATEN ${c}`;
    }
    let inferredProvince = 'JAWA TIMUR';
    if (inferredCity.includes('CIANJUR') || inferredCity.includes('BANDUNG') || inferredCity.includes('BOGOR')) {
      inferredProvince = 'JAWA BARAT';
    }
    return {
      paperSize: att.paperSize === 'A4' ? 'A4' : 'F4',
      provinceName: inferredProvince,
      cityRegency: inferredCity,
      schoolName: String(cfg.schoolName || 'SMP NEGERI 2 PACET').toUpperCase(),
      examSubtitle: att.examTitle || 'UJIAN SEKOLAH / ASESMEN SUMATIF AKHIR SEMESTER',
      academicYear: att.academicYear || 'TAHUN PELAJARAN 2026 – 2027',
      signCity: cfg.city || 'Pacet',
      signDate: cfg.date || '',
      signerRole: 'Kepala Sekolah,',
      headmasterName: cfg.headmasterName || 'Drs. H. Mulyono, M.Pd.',
      headmasterNip: cfg.headmasterNip || '19680512 199403 1 004',

      rosterTitle: 'DAFTAR NAMA PESERTA UJIAN SEKOLAH',
      rosterShowClassInName: true,
      rosterKetMode: 'class',
      rosterMinRows: 0,

      seatingTitle: 'DENAH POSISI DUDUK PESERTA UJIAN SEKOLAH',
      seatingCols: 4,
      seatingFlow: 'zigzag',
      proctorPos: 'left',
      seatingNumberMode: 'nisn',
      seatingBottomMode: 'seat_class',
      seatingAccentColor: '#b2a1c7',
      seatingProctorColor: '#c5be97',
      seatingShowLegend: true,

      baLogoMode: 'auto',
      baTitle1: 'BERITA ACARA PELAKSANAAN',
      baTitle2: 'ASESMEN NASIONAL SMP/MTS',
      baTitle3: `TAHUN ${new Date().getFullYear()}`,
      baDayName: att.dayText || new Date().toLocaleDateString('id-ID', { weekday: 'long' }),
      baDateNum: String(new Date().getDate()),
      baMonthName: new Date().toLocaleDateString('id-ID', { month: 'long' }),
      baYearNum: String(new Date().getFullYear()),
      baLocationText: `${String(cfg.schoolName || 'SMP NEGERI 2 PACET').toUpperCase()} ${inferredCity}`.trim(),
      baScheduleId: '',
      baSubjectName: '',
      baExamDesc: 'ASESMEN NASIONAL SMP/MTS',
      baTimeStart: '07:30',
      baTimeEnd: '09:30',
      baRoomOverride: '',
      baAutoCounts: true,
      baTotalExpected: '',
      baPresentCount: '',
      baAbsentCount: '0',
      baAbsentUsernames: '',
      baTestNotes: '',
      baIntroSignLabel: 'Yang membuat berita acara :',
      baAutoSyncPengawas: true,
      baRole2Label: 'Pengawas',
      baRole2Name: att.pengawasName || '',
      baRole2Nip: att.pengawasNip || '-',
      baRole3Label: 'Kepala Sekolah',
      baRole3Name: cfg.headmasterName || 'Drs. H. Mulyono, M.Pd.',
      baRole3Nip: cfg.headmasterNip || '19680512 199403 1 004',
      baBottomNotes: '- Berita acara dibuat rangkap 2 (dua), masing-masing untuk arsip sekolah dan panitia penyelenggara Ujian Sekolah.\n- Berita acara dan dokumen pendukung disimpan sebagai arsip sekolah dan dapat digunakan sebagai bahan pelaporan serta pertanggungjawaban pelaksanaan Ujian Sekolah.',
      baFooterText: ''
    };
  }

  _normalizeBeritaAcaraBottomNotes(rawNotes, fallbackNotes) {
    const str = rawNotes !== undefined && rawNotes !== null ? String(rawNotes) : '';
    if (/web ANBK/i.test(str) || /rangkap\s*3\s*\(tiga\)/i.test(str)) {
      return fallbackNotes;
    }
    return str;
  }

  _sanitizeSignatureDataUrl(raw) {
    const s = String(raw || '').trim();
    if (!s) return '';
    return /^data:image\/(?:png|jpe?g|webp);base64,[A-Za-z0-9+/=\s]+$/i.test(s) ? s : '';
  }

  _buildHeadmasterSignatureBoxHtml(cfg, boxHeightCss = '48px', maxImgWidthPx = 135, maxImgHeightPx = 46, align = 'center') {
    const sigSrc = this._sanitizeSignatureDataUrl(cfg && cfg.headmasterSignature);
    if (!sigSrc) {
      return `<div style="height:${boxHeightCss};"></div>`;
    }
    const justify = align === 'left' ? 'flex-start' : 'center';
    const marginCss = align === 'left' ? '0' : '0 auto';
    return `<div style="height:${boxHeightCss}; display:flex; align-items:center; justify-content:${justify}; text-align:${align}; overflow:hidden;"><img src="${sigSrc}" alt="TTD Kepala Sekolah" data-word-max-w="${maxImgWidthPx}" data-word-max-h="${maxImgHeightPx}" style="max-height:${maxImgHeightPx}px; max-width:${maxImgWidthPx}px; width:auto; height:auto; object-fit:contain; display:inline-block; margin:${marginCss};"></div>`;
  }

  getSchoolConfig() {
    try {
      const saved = localStorage.getItem('cbt_school_config');
      if (saved) {
        const parsed = JSON.parse(saved);
        const baseCfg = {
          schoolName: parsed.schoolName || "SMP NEGERI 2 PACET",
          schoolSubtitle: parsed.schoolSubtitle || "PEMERINTAH KABUPATEN MOJOKERTO — DINAS PENDIDIKAN",
          schoolAddress: parsed.schoolAddress || "Jl. Raya Pacet, Kec. Pacet, Kab. Mojokerto, Jawa Timur",
          city: parsed.city || "Pacet",
          date: parsed.date || new Date().toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' }),
          headmasterName: parsed.headmasterName || "Drs. H. Mulyono, M.Pd.",
          headmasterNip: parsed.headmasterNip || "19680512 199403 1 004",
          headmasterSignature: this._sanitizeSignatureDataUrl(parsed.headmasterSignature || ""),
          logoLeft: parsed.logoLeft || "",
          logoRight: parsed.logoRight || "",
          logoCbt: parsed.logoCbt || "",
          kopSuratImage: parsed.kopSuratImage || "",
          kopSuratIsBanner: Boolean(parsed.kopSuratIsBanner),
          buttonPermissions: this.normalizeButtonPermissions(parsed.buttonPermissions)
        };
        const defAtt = this.getDefaultAttendanceIdentity(baseCfg);
        baseCfg.attendanceIdentity = (parsed.attendanceIdentity && typeof parsed.attendanceIdentity === 'object')
          ? { ...defAtt, ...parsed.attendanceIdentity }
          : defAtt;
        const defRoomDocs = this.getDefaultRoomDocsFormat(baseCfg);
        if (parsed.roomDocsFormat && typeof parsed.roomDocsFormat === 'object') {
          const mergedRoomDocs = { ...defRoomDocs, ...parsed.roomDocsFormat };
          if (parsed.roomDocsFormat.baBottomNotes !== undefined) {
            mergedRoomDocs.baBottomNotes = this._normalizeBeritaAcaraBottomNotes(
              parsed.roomDocsFormat.baBottomNotes,
              defRoomDocs.baBottomNotes
            );
          }
          baseCfg.roomDocsFormat = mergedRoomDocs;
        } else {
          baseCfg.roomDocsFormat = defRoomDocs;
        }
        if (parsed.participantCard16x21Format && typeof parsed.participantCard16x21Format === 'object') {
          baseCfg.participantCard16x21Format = parsed.participantCard16x21Format;
        }
        return baseCfg;
      }
    } catch (e) {}
    const fallback = {
      schoolName: "SMP NEGERI 2 PACET",
      schoolSubtitle: "PEMERINTAH KABUPATEN MOJOKERTO — DINAS PENDIDIKAN",
      schoolAddress: "Jl. Raya Pacet, Kec. Pacet, Kab. Mojokerto, Jawa Timur",
      city: "Pacet",
      date: new Date().toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' }),
      headmasterName: "Drs. H. Mulyono, M.Pd.",
      headmasterNip: "19680512 199403 1 004",
      headmasterSignature: "",
      logoLeft: "",
      logoRight: "",
      logoCbt: "",
      kopSuratImage: "",
      kopSuratIsBanner: false,
      buttonPermissions: this.getDefaultButtonPermissions()
    };
    fallback.attendanceIdentity = this.getDefaultAttendanceIdentity(fallback);
    fallback.roomDocsFormat = this.getDefaultRoomDocsFormat(fallback);
    return fallback;
  }

  saveSchoolConfig(cfg, skipCloudPush = false) {
    try {
      const existing = this.getSchoolConfig();
      const incoming = (cfg && typeof cfg === 'object') ? cfg : {};
      const normalizedCfg = {
        ...incoming,
        headmasterSignature: incoming.headmasterSignature !== undefined
          ? this._sanitizeSignatureDataUrl(incoming.headmasterSignature)
          : this._sanitizeSignatureDataUrl(existing.headmasterSignature || ""),
        logoLeft: incoming.logoLeft !== undefined ? incoming.logoLeft : existing.logoLeft,
        logoRight: incoming.logoRight !== undefined ? incoming.logoRight : existing.logoRight,
        logoCbt: incoming.logoCbt !== undefined ? incoming.logoCbt : existing.logoCbt,
        kopSuratImage: incoming.kopSuratImage !== undefined ? incoming.kopSuratImage : existing.kopSuratImage,
        kopSuratIsBanner: incoming.kopSuratIsBanner !== undefined ? Boolean(incoming.kopSuratIsBanner) : Boolean(existing.kopSuratIsBanner),
        buttonPermissions: this.normalizeButtonPermissions(incoming.buttonPermissions || existing.buttonPermissions),
        attendanceIdentity: (incoming.attendanceIdentity && typeof incoming.attendanceIdentity === 'object')
          ? { ...this.getDefaultAttendanceIdentity(incoming), ...incoming.attendanceIdentity }
          : existing.attendanceIdentity,
        roomDocsFormat: (incoming.roomDocsFormat && typeof incoming.roomDocsFormat === 'object')
          ? { ...this.getDefaultRoomDocsFormat(incoming), ...incoming.roomDocsFormat }
          : existing.roomDocsFormat,
        participantCard16x21Format: (incoming.participantCard16x21Format && typeof incoming.participantCard16x21Format === 'object')
          ? incoming.participantCard16x21Format
          : (existing.participantCard16x21Format || null)
      };
      localStorage.setItem('cbt_school_config', JSON.stringify(normalizedCfg));
      if (!skipCloudPush) {
        if (this.isSuperAdminUser()) this.persistOfflineVaultSnapshot();
        if (typeof window !== 'undefined' && window.supabaseSync) {
          window.supabaseSync.pushStateKey('cbt_school_config', normalizedCfg);
        }
      }
      return { success: true };
    } catch (e) {
      return { success: false, message: e.message };
    }
  }

  // ===================== IMPORT/EXPORT TEMPLATE GURU & PENGAWAS EXCEL =====================
  downloadTeacherExcelTemplate() {
    if (typeof XLSX === 'undefined') {
      alert("Pustaka SheetJS belum termuat. Pastikan ada koneksi internet.");
      return;
    }
    const headers = [
      ["TEMPLATE PANGKALAN DATA GURU & PENGAWAS CBT - SMP NEGERI 2 PACET"],
      ["Petunjuk: Jangan ubah baris judul kolom di baris ke-3. Isi data mulai baris ke-4. Kolom Peran Akun diisi 'guru' atau 'pengawas' (kosong = guru)."],
      ["NIP / ID Pengguna (Wajib - Untuk Login)", "Nama Lengkap & Gelar (Wajib)", "Mata Pelajaran yang Diampu", "Password / PIN Login (Wajib)", "Kelas / Ruang Diampu (Opsional, misal: 7A atau 7B, 7C)", "Peran Akun (guru / pengawas)"],
      ["198003152006041002", "Budi Santoso, S.Pd.", "Bahasa Indonesia", "guru123", "", "guru"],
      ["197512022000032001", "Siti Rahmawati, M.Pd.", "Matematika", "guru123", "", "guru"],
      ["198506102010011003", "Rusi, S.Pd.", "Ilmu Pengetahuan Alam (IPA)", "guru123", "7B, 7C", "guru"],
      ["pengawas7a", "Pengawas Ruang Kelas 7A", "Semua Mapel Aktif (Pengawas Ruang)", "pengawas123", "7A", "pengawas"]
    ];

    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet(headers);
    ws['!cols'] = [
      { wch: 28 },
      { wch: 32 },
      { wch: 34 },
      { wch: 20 },
      { wch: 34 },
      { wch: 26 }
    ];
    XLSX.utils.book_append_sheet(wb, ws, "Daftar Guru");
    XLSX.writeFile(wb, "Template_Daftar_Guru_CBT_SMPN2Pacet.xlsx");
  }

  downloadPengawasExcelTemplate() {
    if (typeof XLSX === 'undefined') {
      alert("Pustaka SheetJS belum termuat. Pastikan ada koneksi internet.");
      return;
    }
    const sm = (typeof window !== 'undefined' && window.studentManager) ? window.studentManager : null;
    const schoolRooms = (sm && typeof sm.getAllRooms === 'function') ? sm.getAllRooms().filter(Boolean) : [];
    const schoolClasses = (sm && typeof sm.getAllClasses === 'function') ? sm.getAllClasses().filter(Boolean) : [];

    let exampleRows = [];
    if (schoolRooms.length > 0) {
      exampleRows = schoolRooms.slice(0, 12).map((rm, idx) => {
        const slug = String(rm).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
        const clsList = (sm && typeof sm.getClassesInRoom === 'function') ? sm.getClassesInRoom(rm) : [];
        const clsNote = clsList.length > 0 ? ` (${clsList.join('/')})` : '';
        return [
          `pengawas_${slug || String(idx + 1).padStart(2, '0')}`,
          `Pengawas ${rm}${clsNote}`,
          String(rm),
          "pengawas123",
          "pengawas"
        ];
      });
    } else {
      const sampleClasses = schoolClasses.length > 0
        ? schoolClasses.slice(0, 12)
        : ["Ruang 1", "Ruang 2", "Ruang 3", "7A", "7B", "8A", "9A"];
      exampleRows = sampleClasses.map((cls, idx) => {
        const slug = String(cls).toLowerCase().replace(/[^a-z0-9]+/g, '');
        const roomNo = String(idx + 1).padStart(2, '0');
        return [
          `pengawas_${slug || roomNo}`,
          `Pengawas Ruang ${idx + 1} (${cls})`,
          String(cls),
          "pengawas123",
          "pengawas"
        ];
      });
    }

    const headers = [
      ["TEMPLATE DATA PENGAWAS RUANG UJIAN CBT - SMP NEGERI 2 PACET"],
      ["Petunjuk: Jangan ubah judul kolom di baris ke-3. Isi daftar Pengawas mulai baris ke-4. Kolom ruang boleh diisi Ruang Ujian acak (misal: Ruang 1) ataupun Kelas (misal: 7A). Kosongkan kolom ruang jika Pengawas bebas memilih ruang saat hari-H."],
      [
        "ID / NIP Login Pengawas (Wajib)",
        "Nama Lengkap Pengawas / Ruang (Wajib)",
        "Ruang / Kelas yang Diawasi (contoh: Ruang 1 atau 7A)",
        "Password / PIN Login (Default: pengawas123)",
        "Peran Akun (Otomatis: pengawas)"
      ],
      ...exampleRows
    ];

    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet(headers);
    ws['!cols'] = [
      { wch: 30 },
      { wch: 36 },
      { wch: 38 },
      { wch: 30 },
      { wch: 24 }
    ];
    XLSX.utils.book_append_sheet(wb, ws, "Daftar Pengawas");
    XLSX.writeFile(wb, "Template_Daftar_Pengawas_CBT_SMPN2Pacet.xlsx");
  }

  importTeachersFromExcel(arrayBuffer) {
    if (typeof XLSX === 'undefined') {
      return { success: false, message: "Pustaka SheetJS tidak tersedia." };
    }
    try {
      const data = new Uint8Array(arrayBuffer);
      const workbook = XLSX.read(data, { type: 'array' });
      const firstSheetName = workbook.SheetNames[0];
      const worksheet = workbook.Sheets[firstSheetName];
      const rows = XLSX.utils.sheet_to_json(worksheet, { header: 1 });

      if (!rows || rows.length < 3) {
        return { success: false, message: "File Excel kosong atau format tidak sesuai." };
      }

      let headerRowIndex = -1;
      for (let i = 0; i < Math.min(10, rows.length); i++) {
        const rowStr = (rows[i] || []).join(' ').toLowerCase();
        if (rowStr.includes('nip') || rowStr.includes('nama') || rowStr.includes('id login')) {
          headerRowIndex = i;
          break;
        }
      }

      if (headerRowIndex === -1) {
        return { success: false, message: "Kolom 'NIP / ID' atau 'Nama' tidak ditemukan pada file Excel!" };
      }

      const headerCells = (rows[headerRowIndex] || []).map(c => String(c || '').trim().toLowerCase());
      const findColIdx = (patterns, fallbackIdx, excludedIndices = []) => {
        for (const p of patterns) {
          const found = headerCells.findIndex((h, idx) => !excludedIndices.includes(idx) && h.includes(p));
          if (found !== -1) return found;
        }
        return fallbackIdx;
      };

      const isPengawasSheet =
        String(firstSheetName || '').toLowerCase().includes('pengawas') ||
        String((rows[0] || []).join(' ')).toLowerCase().includes('pengawas ruang') ||
        (!headerCells.some(h => h.includes('mapel') || h.includes('pelajaran')) &&
          headerCells.some(h => h.includes('kelas') || h.includes('pengawas')));

      const nipIdx = findColIdx(['nip', 'id login', 'id pengguna', 'username'], 0);
      const nameIdx = findColIdx(['nama'], 1, [nipIdx]);
      const subjectIdx = isPengawasSheet ? -1 : findColIdx(['mapel', 'pelajaran'], 2, [nipIdx, nameIdx]);
      const pinIdx = findColIdx(['password', 'pin'], isPengawasSheet ? 3 : 3, [nipIdx, nameIdx]);
      const classIdx = findColIdx(['kelas / ruang', 'kelas', 'ruang'], isPengawasSheet ? 2 : 4, [nipIdx, nameIdx, pinIdx]);
      const roleIdx = findColIdx(['peran', 'role'], isPengawasSheet ? 4 : 5, [nipIdx, nameIdx, pinIdx, classIdx]);

      const dataRows = rows.slice(headerRowIndex + 1);
      let importedCount = 0;
      let guruCount = 0;
      let pengawasCount = 0;
      let pinAdjustedCount = 0;

      dataRows.forEach(row => {
        if (!row || row.length === 0) return;
        const rawNip = row[nipIdx];
        const rawName = row[nameIdx];
        const rawSubject = subjectIdx >= 0 ? row[subjectIdx] : undefined;
        const rawPin = pinIdx >= 0 ? row[pinIdx] : undefined;
        const rawClasses = classIdx >= 0 ? row[classIdx] : undefined;
        const rawRole = roleIdx >= 0 ? row[roleIdx] : undefined;

        const cleanRole = isPengawasSheet
          ? (String(rawRole || '').trim().toLowerCase() === 'guru' ? 'guru' : 'pengawas')
          : (String(rawRole || '').trim().toLowerCase().includes('pengawas') ? 'pengawas' : 'guru');

        if (rawNip && rawName && (rawSubject || cleanRole === 'pengawas')) {
          const cleanNip = String(rawNip).trim();
          const cleanName = String(rawName).trim();
          const cleanSubject = rawSubject && cleanRole !== 'pengawas'
            ? String(rawSubject).trim()
            : "Semua Mapel Aktif (Pengawas Ruang)";
          let cleanPin = rawPin ? String(rawPin).trim() : (cleanRole === 'pengawas' ? "pengawas123" : "guru123");
          const cleanClasses = rawClasses ? String(rawClasses).trim().toUpperCase() : "";

          // Cegah bentrok PIN jika 1 NIP yang sama memiliki akun Guru dan akun Pengawas sekaligus
          const otherRoleDup = this.teachers.find(t =>
            t.role !== 'admin' && t.id !== 'admin' &&
            String(t.nip || '').trim().toLowerCase() === cleanNip.toLowerCase() &&
            (String(t.role || 'guru').trim().toLowerCase() === 'pengawas' ? 'pengawas' : 'guru') !== cleanRole
          );
          if (otherRoleDup && String(otherRoleDup.pin || '').trim() === cleanPin) {
            const altPin = cleanRole === 'pengawas' ? 'pengawas123' : 'guru123';
            cleanPin = (altPin !== cleanPin) ? altPin : `${cleanPin}_2`;
            pinAdjustedCount++;
          }

          const dupSameRole = this.teachers.find(t =>
            t.role !== 'admin' && t.id !== 'admin' &&
            String(t.nip || '').trim().toLowerCase() === cleanNip.toLowerCase() &&
            (String(t.role || 'guru').trim().toLowerCase() === 'pengawas' ? 'pengawas' : 'guru') === cleanRole
          );
          if (dupSameRole) {
            dupSameRole.name = cleanName;
            dupSameRole.subject = cleanSubject;
            dupSameRole.pin = cleanPin;
            dupSameRole.role = cleanRole;
            if (rawClasses !== undefined) dupSameRole.classes = cleanClasses;
            importedCount++;
            if (cleanRole === 'pengawas') pengawasCount++;
            else guruCount++;
          } else if (cleanNip.toLowerCase() !== 'admin' && cleanNip !== '198501012010011001') {
            this.teachers.push({
              id: (cleanRole === 'pengawas' ? 'pengawas_' : 'guru_') + Date.now() + '_' + Math.random().toString(36).substr(2, 5),
              nip: cleanNip,
              name: cleanName,
              subject: cleanSubject,
              classes: cleanClasses,
              role: cleanRole,
              pin: cleanPin
            });
            importedCount++;
            if (cleanRole === 'pengawas') pengawasCount++;
            else guruCount++;
          }
        }
      });

      this.saveTeachers(this.teachers);
      return { success: true, count: importedCount, guruCount, pengawasCount, pinAdjustedCount };

    } catch (err) {
      console.error("Gagal parse Excel guru/pengawas:", err);
      return { success: false, message: "Format Excel tidak dapat dibaca: " + err.message };
    }
  }

  // ===================== IMPORT / EXPORT / DOWNLOAD JADWAL PENGAWAS =====================
  getPengawasScheduleRowsSnapshot(overrideRows = null) {
    if (Array.isArray(overrideRows) && overrideRows.length > 0) {
      return overrideRows.map(r => ({
        id: r.id || '',
        loginId: String(r.loginId || r.nip || '').trim(),
        name: String(r.name || '').trim(),
        officialNip: String(r.officialNip || '').trim(),
        classes: String(r.classes !== undefined ? r.classes : (r.fixedRoom || '')).trim().toUpperCase(),
        roomSchedule: this.normalizePengawasRoomSchedule(r.roomSchedule || r.schedule || r)
      }));
    }
    const pengawasList = (this.getAllTeachers() || []).filter(t => t && this.isPengawasUser(t));
    return pengawasList.map(t => ({
      id: t.id || '',
      loginId: String(t.nip || '').trim(),
      name: String(t.name || '').trim(),
      officialNip: this.resolveTeacherOfficialNip(t) || String(t.officialNip || '').trim(),
      classes: String(t.classes || '').trim().toUpperCase(),
      roomSchedule: this.normalizePengawasRoomSchedule(t.roomSchedule)
    }));
  }

  downloadPengawasScheduleTemplateExcel() {
    if (typeof XLSX === 'undefined') {
      alert("Pustaka SheetJS (Excel) belum dimuat. Periksa koneksi internet.");
      return;
    }
    const days = ['Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
    const currentRows = this.getPengawasScheduleRowsSnapshot();
    let dataRows = [];
    if (currentRows.length > 0) {
      dataRows = currentRows.map(r => [
        this._safeExcelCell(r.loginId),
        this._safeExcelCell(r.name),
        this._safeExcelCell(r.officialNip || ''),
        this._safeExcelCell(r.classes || ''),
        ...days.map(d => this._safeExcelCell((r.roomSchedule && r.roomSchedule[d]) ? r.roomSchedule[d] : ''))
      ]);
    } else {
      dataRows = [
        ['pengawas_1', 'Kurniawan, SST', '198501012010011001', '', 'Ruang 1', 'Ruang 2', 'Ruang 3', 'Ruang 4', 'Ruang 5', ''],
        ['pengawas_2', 'Siti Aminah, S.Pd.', '198704122011012003', '', 'Ruang 2', 'Ruang 3', 'Ruang 4', 'Ruang 5', 'Ruang 1', '']
      ];
    }

    const headers = [
      ["FORMAT JADWAL PENGAWAS RUANG UJIAN (SENIN – SABTU) - SMP NEGERI 2 PACET"],
      ["Petunjuk: Jangan ubah judul kolom di baris ke-3. Isi ID Login Pengawas (atau Nama) beserta NIP Resmi (otomatis masuk Berita Acara) dan Ruang tiap hari (misal: Ruang 1, Ruang 2, atau 7A)."],
      [
        "ID Login Pengawas (Wajib)",
        "Nama Lengkap Pengawas",
        "NIP Resmi (Untuk Berita Acara)",
        "Ruang Tetap (Opsional)",
        "Senin",
        "Selasa",
        "Rabu",
        "Kamis",
        "Jumat",
        "Sabtu"
      ],
      ...dataRows
    ];

    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet(headers);
    ws['!cols'] = [
      { wch: 24 }, { wch: 30 }, { wch: 26 }, { wch: 20 },
      { wch: 14 }, { wch: 14 }, { wch: 14 }, { wch: 14 }, { wch: 14 }, { wch: 14 }
    ];
    XLSX.utils.book_append_sheet(wb, ws, "Jadwal Pengawas");
    XLSX.writeFile(wb, "Format_Jadwal_Pengawas_CBT.xlsx");
  }

  exportPengawasScheduleExcel(overrideRows = null) {
    if (typeof XLSX === 'undefined') {
      alert("Pustaka SheetJS (Excel) belum dimuat. Periksa koneksi internet.");
      return;
    }
    const rows = this.getPengawasScheduleRowsSnapshot(overrideRows);
    if (rows.length === 0) {
      alert("Belum ada data Pengawas Ruang untuk diexport.");
      return;
    }
    const cfg = this.getSchoolConfig();
    const days = ['Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
    const aoa = [
      [this._safeExcelCell(`JADWAL PENGAWAS RUANG UJIAN - ${String(cfg.schoolName || 'SMP NEGERI 2 PACET').toUpperCase()}`)],
      [`Diekspor pada ${new Date().toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' })}`],
      ["ID Login Pengawas", "Nama Lengkap Pengawas", "NIP Resmi (Berita Acara)", "Ruang Tetap", ...days],
      ...rows.map(r => [
        this._safeExcelCell(r.loginId),
        this._safeExcelCell(r.name),
        this._safeExcelCell(r.officialNip || '-'),
        this._safeExcelCell(r.classes || ''),
        ...days.map(d => this._safeExcelCell((r.roomSchedule && r.roomSchedule[d]) ? r.roomSchedule[d] : ''))
      ])
    ];

    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws['!cols'] = [
      { wch: 24 }, { wch: 30 }, { wch: 26 }, { wch: 20 },
      { wch: 14 }, { wch: 14 }, { wch: 14 }, { wch: 14 }, { wch: 14 }, { wch: 14 }
    ];
    XLSX.utils.book_append_sheet(wb, ws, "Jadwal Pengawas");
    const slug = String(cfg.schoolName || 'SMPN2Pacet').replace(/[^a-z0-9]+/gi, '_');
    XLSX.writeFile(wb, `Jadwal_Pengawas_${slug}_${Date.now()}.xlsx`);
  }

  importPengawasScheduleFromExcel(arrayBuffer) {
    if (typeof XLSX === 'undefined') {
      return { success: false, message: "Pustaka SheetJS (Excel) tidak tersedia." };
    }
    try {
      const data = new Uint8Array(arrayBuffer);
      const workbook = XLSX.read(data, { type: 'array' });
      const firstSheet = workbook.SheetNames[0];
      const worksheet = workbook.Sheets[firstSheet];
      const rows = XLSX.utils.sheet_to_json(worksheet, { header: 1 });

      if (!rows || rows.length < 2) {
        return { success: false, message: "File Excel kosong atau format tidak sesuai." };
      }

      let headerIdx = -1;
      for (let i = 0; i < Math.min(10, rows.length); i++) {
        const line = (rows[i] || []).join(' ').toLowerCase();
        if (line.includes('senin') || line.includes('selasa') || line.includes('id login') || line.includes('nama')) {
          headerIdx = i;
          break;
        }
      }
      if (headerIdx === -1) {
        return { success: false, message: "Header kolom Jadwal Pengawas (ID Login / Nama / Senin–Sabtu) tidak ditemukan." };
      }

      const headerCells = (rows[headerIdx] || []).map(c => String(c || '').trim().toLowerCase());
      const findCol = (patterns, excluded = []) => {
        for (const p of patterns) {
          const idx = headerCells.findIndex((h, i) => !excluded.includes(i) && h.includes(p));
          if (idx !== -1) return idx;
        }
        return -1;
      };

      const loginIdx = findCol(['id login', 'username', 'id pengguna', 'id / nip']);
      const nameIdx = findCol(['nama'], loginIdx >= 0 ? [loginIdx] : []);
      const officialNipIdx = findCol(['nip resmi', 'berita acara', 'nip'], [loginIdx, nameIdx].filter(x => x >= 0));
      const effectiveLoginIdx = loginIdx >= 0 ? loginIdx : (officialNipIdx >= 0 ? -1 : 0);
      const fixedRoomIdx = findCol(['ruang tetap', 'ruang / kelas', 'tetap'], [effectiveLoginIdx, nameIdx, officialNipIdx].filter(x => x >= 0));
      const dayCols = {
        Senin: findCol(['senin']),
        Selasa: findCol(['selasa']),
        Rabu: findCol(['rabu']),
        Kamis: findCol(['kamis']),
        Jumat: findCol(['jumat', "jum'at"]),
        Sabtu: findCol(['sabtu'])
      };

      const dataRows = rows.slice(headerIdx + 1);
      let updatedCount = 0;
      let createdCount = 0;

      dataRows.forEach(row => {
        if (!row || row.length === 0) return;
        const rawLogin = effectiveLoginIdx >= 0 ? String(row[effectiveLoginIdx] || '').trim() : '';
        const rawName = nameIdx >= 0 ? String(row[nameIdx] || '').trim() : '';
        const rawOfficialNip = officialNipIdx >= 0 ? String(row[officialNipIdx] || '').trim() : '';
        const rawFixed = fixedRoomIdx >= 0 ? String(row[fixedRoomIdx] || '').trim().toUpperCase() : '';

        if (!rawLogin && !rawName && !rawOfficialNip) return;

        const nextSchedRaw = {};
        Object.entries(dayCols).forEach(([dayName, colIdx]) => {
          if (colIdx >= 0 && row[colIdx] !== undefined && row[colIdx] !== null) {
            const val = String(row[colIdx] || '').trim().toUpperCase();
            if (val && val !== '-') nextSchedRaw[dayName] = val;
          }
        });
        const normSched = this.normalizePengawasRoomSchedule(nextSchedRaw);

        const loginKey = (rawLogin || rawOfficialNip).toLowerCase();
        const nameKey = rawName.toLowerCase();
        let target = this.teachers.find(t =>
          this.isPengawasUser(t) && (
            (loginKey && String(t.nip || '').trim().toLowerCase() === loginKey) ||
            (nameKey && String(t.name || '').trim().toLowerCase() === nameKey)
          )
        );

        if (target) {
          if (rawName) target.name = rawName;
          if (officialNipIdx >= 0) {
            target.officialNip = (rawOfficialNip === '-') ? '' : rawOfficialNip;
          }
          if (fixedRoomIdx >= 0) {
            target.classes = (rawFixed === '-') ? '' : rawFixed;
          }
          if (Object.keys(normSched).length > 0) {
            target.roomSchedule = normSched;
          } else if (Object.values(dayCols).some(c => c >= 0)) {
            delete target.roomSchedule;
          }
          updatedCount++;
        } else if (rawName || loginKey) {
          const cleanLogin = rawLogin || rawOfficialNip || (`pengawas_${Date.now().toString().slice(-4)}_${createdCount + 1}`);
          const cleanName = rawName || cleanLogin;
          const cleanOfficial = (rawOfficialNip && rawOfficialNip !== '-') ? rawOfficialNip : this._extractCleanNumericNip(cleanLogin);
          const newObj = {
            id: `pengawas_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            nip: cleanLogin,
            officialNip: cleanOfficial,
            name: cleanName,
            subject: "Semua Mapel Aktif (Pengawas Ruang)",
            classes: rawFixed === '-' ? '' : rawFixed,
            role: 'pengawas',
            pin: 'pengawas123'
          };
          if (Object.keys(normSched).length > 0) {
            newObj.roomSchedule = normSched;
          }
          this.teachers.push(newObj);
          createdCount++;
        }
      });

      this.saveTeachers(this.teachers);
      return { success: true, updatedCount, createdCount, total: updatedCount + createdCount };
    } catch (err) {
      console.error("Gagal import jadwal pengawas:", err);
      return { success: false, message: "Format Excel tidak dapat dibaca: " + (err && err.message ? err.message : 'Error') };
    }
  }

  buildPengawasScheduleDocumentHtml(overrideRows = null) {
    const cfg = this.getSchoolConfig();
    const rows = this.getPengawasScheduleRowsSnapshot(overrideRows);
    const examCfg = (typeof window !== 'undefined' && window.examEngine && window.examEngine.config) ? window.examEngine.config : {};
    const examTitle = String(examCfg.examTitle || 'ASESMEN SUMATIF AKHIR SEMESTER').trim().toUpperCase();
    const days = ['Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];

    const customKopImg = String(cfg.kopSuratImage || '').trim();
    const logoLeftHtml = cfg.logoLeft
      ? `<img src="${cfg.logoLeft}" alt="Logo Kiri" style="width:58px; height:58px; object-fit:contain; display:block;">`
      : '';
    const logoRightHtml = cfg.logoRight
      ? `<img src="${cfg.logoRight}" alt="Logo Kanan" style="width:58px; height:58px; object-fit:contain; display:block;">`
      : '';

    const kopHtml = customKopImg
      ? `<div style="width:100%; margin:0 0 8px 0; text-align:center;"><img src="${customKopImg}" alt="Kop Surat Sekolah" style="width:100%; max-height:100px; height:auto; object-fit:contain; display:block; margin:0 auto;"></div>`
      : `
        <table style="width:100%; border-collapse:collapse; margin-bottom:6px;">
          <tbody>
            <tr>
              <td style="width:66px; vertical-align:middle; text-align:left;">${logoLeftHtml}</td>
              <td style="vertical-align:middle; text-align:center;">
                <div style="font-size:11px; font-weight:700; text-transform:uppercase; color:#1e293b;">${this.escapePrintHtml(cfg.schoolSubtitle || 'PEMERINTAH KABUPATEN CIANJUR')}</div>
                <div style="font-size:16px; font-weight:900; text-transform:uppercase; color:#000000;">${this.escapePrintHtml(cfg.schoolName || 'SMP NEGERI 2 PACET')}</div>
                <div style="font-size:9.5px; color:#334155;">${this.escapePrintHtml(cfg.schoolAddress || '')}</div>
              </td>
              <td style="width:66px; vertical-align:middle; text-align:right;">${logoRightHtml}</td>
            </tr>
          </tbody>
        </table>
        <div style="border-top:2.5px solid #000000; border-bottom:1px solid #000000; height:2px; margin-bottom:10px;"></div>
      `;

    const tableRowsHtml = rows.length > 0
      ? rows.map((r, idx) => `
          <tr>
            <td style="border:1px solid #000000; padding:5px 6px; text-align:center; font-size:10.5px;">${idx + 1}</td>
            <td style="border:1px solid #000000; padding:5px 7px; font-size:10.5px; font-weight:700;">${this.escapePrintHtml(r.name || '-')}</td>
            <td style="border:1px solid #000000; padding:5px 6px; font-size:10px; font-family:monospace;">${this.escapePrintHtml(r.officialNip || '-')}</td>
            <td style="border:1px solid #000000; padding:5px 6px; text-align:center; font-size:10px;">${this.escapePrintHtml(r.classes || '-')}</td>
            ${days.map(d => `<td style="border:1px solid #000000; padding:5px 4px; text-align:center; font-size:10px; font-weight:600;">${this.escapePrintHtml((r.roomSchedule && r.roomSchedule[d]) ? r.roomSchedule[d] : '-')}</td>`).join('')}
          </tr>
        `).join('')
      : `<tr><td colspan="10" style="border:1px solid #000000; padding:14px; text-align:center; font-size:11px;">Belum ada data pengawas ruang.</td></tr>`;

    const signCity = this.escapePrintHtml(cfg.city || 'Pacet');
    const signDate = this.escapePrintHtml(cfg.date || new Date().toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' }));
    const hmName = this.escapePrintHtml(cfg.headmasterName || '.........................');
    const hmNip = this.escapePrintHtml(cfg.headmasterNip || '-');
    const footerNote = this.getPrintFooterNoteHtml('margin-top:16px;');

    return `
      <div class="room-doc-paper-sheet" style="width:210mm; min-height:297mm; margin:0 auto; padding:10mm 12mm; background:#ffffff; color:#000000; font-family:Arial, Helvetica, sans-serif; box-sizing:border-box;">
        ${kopHtml}
        <div style="text-align:center; margin-bottom:12px;">
          <div style="font-size:13px; font-weight:800; text-transform:uppercase;">JADWAL PENGAWAS RUANG UJIAN (SENIN – SABTU)</div>
          <div style="font-size:11.5px; font-weight:700; text-transform:uppercase; margin-top:2px;">${this.escapePrintHtml(examTitle)}</div>
        </div>
        <table style="width:100%; border-collapse:collapse; margin-bottom:14px;">
          <thead>
            <tr style="background:#f1f5f9;">
              <th style="border:1px solid #000000; padding:6px 4px; font-size:10px; width:28px; text-align:center;">No</th>
              <th style="border:1px solid #000000; padding:6px 6px; font-size:10px; text-align:left;">Nama Pengawas</th>
              <th style="border:1px solid #000000; padding:6px 6px; font-size:10px; width:115px; text-align:left;">NIP</th>
              <th style="border:1px solid #000000; padding:6px 4px; font-size:10px; width:68px; text-align:center;">Ruang Tetap</th>
              ${days.map(d => `<th style="border:1px solid #000000; padding:6px 4px; font-size:10px; width:56px; text-align:center;">${d}</th>`).join('')}
            </tr>
          </thead>
          <tbody>${tableRowsHtml}</tbody>
        </table>
        <table style="width:100%; border-collapse:collapse; margin-top:14px;">
          <tbody>
            <tr>
              <td style="width:58%; vertical-align:top; font-size:9.5px; color:#334155;">
                <div><strong>Keterangan:</strong></div>
                <div>- Pengawas ruang wajib hadir 15 menit sebelum ujian dimulai.</div>
                <div>- Nama &amp; NIP pada jadwal ini otomatis tersinkron ke Berita Acara &amp; Daftar Hadir ruang terkait.</div>
              </td>
              <td style="width:42%; vertical-align:top; font-size:11px; text-align:left; padding-left:20px;">
                <div>${signCity}, ${signDate}</div>
                <div>Kepala Sekolah,</div>
                ${this._buildHeadmasterSignatureBoxHtml(cfg, '48px', 140, 46, 'left')}
                <div style="font-weight:700; text-decoration:underline;">${hmName}</div>
                <div>NIP. ${hmNip}</div>
              </td>
            </tr>
          </tbody>
        </table>
        ${footerNote}
      </div>
    `;
  }

  async downloadPengawasSchedulePdf(overrideRows = null) {
    const html = this.buildPengawasScheduleDocumentHtml(overrideRows);
    if (typeof html2pdf === 'undefined' && typeof window !== 'undefined' && typeof window.cbtEnsureLib === 'function') {
      await window.cbtEnsureLib('html2pdf').catch(() => null);
    }
    if (typeof html2pdf === 'undefined') {
      this.printPengawasSchedule(overrideRows);
      return;
    }
    const btnPdf = document.getElementById('btnDownloadPengawasSchedulePdf');
    const prevHtml = btnPdf ? btnPdf.innerHTML : '';
    if (btnPdf) {
      btnPdf.disabled = true;
      btnPdf.innerHTML = '<span>⏳ Membuat PDF...</span>';
    }
    const prevScrollX = window.scrollX || window.pageXOffset || 0;
    const prevScrollY = window.scrollY || window.pageYOffset || 0;
    try {
      const cfg = this.getSchoolConfig();
      const slug = String(cfg.schoolName || 'SMPN2Pacet').replace(/[^a-z0-9]+/gi, '_');
      const filename = `Jadwal_Pengawas_Ruang_${slug}_${Date.now()}.pdf`;
      const sheetOpt = {
        margin: [0, 0, 0, 0],
        filename,
        image: { type: 'png' },
        html2canvas: {
          scale: 2.2,
          useCORS: true,
          letterRendering: true,
          scrollX: 0,
          scrollY: 0,
          backgroundColor: '#ffffff',
          onclone: (clonedDoc) => {
            clonedDoc.documentElement.classList.remove('dark');
            if (clonedDoc.body) {
              clonedDoc.body.classList.remove('dark');
              clonedDoc.body.style.background = '#ffffff';
              clonedDoc.body.style.color = '#000000';
            }
            const container = clonedDoc.querySelector('.html2pdf__container');
            if (container) {
              container.style.left = '0px';
              container.style.top = '0px';
              container.style.margin = '0px';
            }
          }
        },
        jsPDF: { unit: 'mm', format: [210, 297], orientation: 'portrait' }
      };
      const canvas = await html2pdf().set(sheetOpt).from(html).toCanvas().get('canvas');
      const pdfDoc = await html2pdf().set(sheetOpt).from('<div style="width:10px;height:10px;background:#ffffff;"></div>').toPdf().get('pdf');
      const imgData = canvas.toDataURL('image/png');
      const pageW = 210;
      const maxPageH = 295;
      const naturalH = (canvas.height * pageW) / canvas.width;
      if (naturalH > maxPageH) {
        const ratio = maxPageH / naturalH;
        const fitW = pageW * ratio;
        pdfDoc.addImage(imgData, 'PNG', (pageW - fitW) / 2, 0, fitW, maxPageH, undefined, 'FAST');
      } else {
        pdfDoc.addImage(imgData, 'PNG', 0, 0, pageW, naturalH, undefined, 'FAST');
      }
      pdfDoc.save(filename);
    } catch (err) {
      console.error("Gagal export PDF Jadwal Pengawas:", err);
      alert("Gagal mengunduh PDF Jadwal Pengawas: " + (err && err.message ? err.message : 'Error'));
    } finally {
      window.scrollTo(prevScrollX, prevScrollY);
      if (btnPdf) {
        btnPdf.disabled = false;
        btnPdf.innerHTML = prevHtml;
      }
    }
  }

  async downloadPengawasScheduleWord(overrideRows = null) {
    const html = this.buildPengawasScheduleDocumentHtml(overrideRows);
    const btnWord = document.getElementById('btnDownloadPengawasScheduleWord');
    const prevHtml = btnWord ? btnWord.innerHTML : '';
    if (btnWord) {
      btnWord.disabled = true;
      btnWord.innerHTML = '<span>⏳ Membuat Word...</span>';
    }
    try {
      const tempDiv = document.createElement('div');
      tempDiv.innerHTML = html;
      const sheet = tempDiv.querySelector('.room-doc-paper-sheet');
      if (sheet) {
        sheet.style.width = '100%';
        sheet.style.padding = '0';
        sheet.style.margin = '0';
        sheet.style.minHeight = 'auto';
      }
      const buildWord = (innerHtml) => `
        <html xmlns:o="urn:schemas-microsoft-com:office:office"
              xmlns:w="urn:schemas-microsoft-com:office:word"
              xmlns="http://www.w3.org/TR/REC-html40">
        <head>
          <meta charset="utf-8">
          <title>Jadwal Pengawas Ruang Ujian</title>
          <style>
            @page Section1 { size: 21.0cm 29.7cm; mso-page-orientation: portrait; margin: 1.0cm 1.2cm; }
            div.Section1 { page: Section1; }
            body { font-family: Arial, Helvetica, sans-serif; color: #000000; background: #ffffff; }
          </style>
        </head>
        <body><div class="Section1">${innerHtml}</div></body>
        </html>
      `;
      const blob = await this._prepareWordImagesAndBuildBlob(tempDiv, buildWord, (img, dims) => {
        const alt = String(img.getAttribute('alt') || '');
        const natW = dims.width || 700;
        const natH = dims.height || 150;
        if (alt === 'Kop Surat Sekolah') {
          const ratio = Math.min(640 / natW, 95 / natH, 1);
          img.setAttribute('width', String(Math.round(natW * ratio)));
          img.setAttribute('height', String(Math.round(natH * ratio)));
        } else if (alt === 'TTD Kepala Sekolah') {
          const maxW = parseInt(img.getAttribute('data-word-max-w') || '140', 10) || 140;
          const maxH = parseInt(img.getAttribute('data-word-max-h') || '46', 10) || 46;
          const ratio = Math.min(maxW / natW, maxH / natH, 1);
          const targetW = Math.max(1, Math.round(natW * ratio));
          const targetH = Math.max(1, Math.round(natH * ratio));
          img.setAttribute('width', String(targetW));
          img.setAttribute('height', String(targetH));
          img.style.width = `${targetW}px`;
          img.style.height = `${targetH}px`;
        } else {
          img.setAttribute('width', '54');
          img.setAttribute('height', '54');
        }
      });
      const cfg = this.getSchoolConfig();
      const slug = String(cfg.schoolName || 'SMPN2Pacet').replace(/[^a-z0-9]+/gi, '_');
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Jadwal_Pengawas_Ruang_${slug}_${Date.now()}.doc`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      console.error("Gagal export Word Jadwal Pengawas:", err);
      alert("Gagal mengunduh file Word: " + (err && err.message ? err.message : 'Error'));
    } finally {
      if (btnWord) {
        btnWord.disabled = false;
        btnWord.innerHTML = prevHtml;
      }
    }
  }

  printPengawasSchedule(overrideRows = null) {
    const html = this.buildPengawasScheduleDocumentHtml(overrideRows);
    this.printRoomDocsDirect(html);
  }

  // ===================== JADWAL UJIAN & AKTIFKAN MAPEL (KHUSUS ADMIN) =====================
  isSuperAdminUser() {
    const cur = this.getCurrentTeacher();
    return Boolean(cur && (cur.role === 'admin' || cur.id === 'admin'));
  }

  isPengawasUser(teacher = null) {
    const cur = teacher || this.getCurrentTeacher();
    if (!cur) return false;
    if (cur.role === 'admin' || cur.id === 'admin') return false;
    return String(cur.role || '').trim().toLowerCase() === 'pengawas';
  }

  getPengawasScope(teacher = null) {
    const cur = teacher || this.getCurrentTeacher();
    const staticClasses = (cur && cur.classes) ? this.parseTeacherClasses(cur.classes) : [];
    const weeklySchedule = this.normalizePengawasRoomSchedule(cur && cur.roomSchedule);
    const hasWeekly = Object.keys(weeklySchedule).length > 0;
    const explicitSubjects = cur ? this.getTeacherSubjectsList(cur) : [];
    const activeSchedules = this.getActiveSchedules ? this.getActiveSchedules() : [];
    const activeDay = this.getPengawasActiveDayName(cur, activeSchedules);
    const cfg = (typeof window !== 'undefined' && window.examEngine && window.examEngine.config) ? window.examEngine.config : {};

    let mode = 'flexible';
    let assignedRawTokens = [];
    let sessionSelectedRoom = '';

    if (hasWeekly) {
      mode = 'weekly';
      assignedRawTokens = weeklySchedule[activeDay] ? this.parseTeacherClasses(weeklySchedule[activeDay]) : [];
      if (assignedRawTokens.length === 0) {
        sessionSelectedRoom = this.getPengawasSessionRoom(cur);
        if (sessionSelectedRoom) assignedRawTokens = this.parseTeacherClasses(sessionSelectedRoom);
      }
    } else if (staticClasses.length > 0) {
      mode = 'fixed';
      assignedRawTokens = staticClasses;
    } else {
      mode = 'flexible';
      sessionSelectedRoom = this.getPengawasSessionRoom(cur);
      assignedRawTokens = sessionSelectedRoom ? this.parseTeacherClasses(sessionSelectedRoom) : [];
    }

    const { assignedRooms, assignedClassTokens } = this.partitionAssignedTargets(assignedRawTokens);
    const isRoomScoped = assignedRooms.length > 0;
    const sm = (typeof window !== 'undefined' && window.studentManager) ? window.studentManager : null;

    // Kumpulkan kelas asli siswa yang duduk di ruang pengawasan (bisa campur Kelas 7, 8, 9!)
    const roomClassLevelSet = new Set();
    if (isRoomScoped && sm && typeof sm.getClassesInRoom === 'function') {
      assignedRooms.forEach(rm => {
        sm.getClassesInRoom(rm).forEach(cls => {
          if (cls) roomClassLevelSet.add(cls);
        });
      });
    }
    const roomClassLevels = Array.from(roomClassLevelSet);
    const effectiveScheduleClasses = [...new Set([...assignedClassTokens, ...roomClassLevels])];
    const displayScopeLabels = isRoomScoped
      ? [...assignedRooms, ...assignedClassTokens]
      : assignedClassTokens;

    const matchesRoom = (schedTargetClass) => {
      if (displayScopeLabels.length === 0) return false;
      const clsStr = String(schedTargetClass || '').trim();
      if (!clsStr || clsStr.toLowerCase().includes('semua')) return true;
      if (isRoomScoped && effectiveScheduleClasses.length === 0) {
        // Jika daftar siswa ruang belum sempat termuat, izinkan jadwal aktif tampil sementara
        return true;
      }
      if (typeof window !== 'undefined' && window.examEngine && typeof window.examEngine.matchesClassLevel === 'function') {
        return window.examEngine.matchesClassLevel(clsStr, effectiveScheduleClasses.join(', '));
      }
      return true;
    };

    const matchesExplicitSubject = (schedSubj) => {
      if (explicitSubjects.length === 0) return true;
      if (typeof window !== 'undefined' && window.examEngine && typeof window.examEngine.matchesSubject === 'function') {
        return explicitSubjects.some(es => window.examEngine.matchesSubject(schedSubj, es));
      }
      return explicitSubjects.some(es => String(es).toLowerCase() === String(schedSubj || '').toLowerCase());
    };

    const roomMatchedActiveSchedules = displayScopeLabels.length > 0
      ? activeSchedules.filter(s => matchesRoom(s.classLevel || s.targetClass) && matchesExplicitSubject(s.subject))
      : [];

    const subjectMap = new Map();
    if (displayScopeLabels.length > 0) {
      if (explicitSubjects.length > 0) {
        if (roomMatchedActiveSchedules.length > 0) {
          roomMatchedActiveSchedules.forEach(s => {
            const nm = String(s.subject || '').trim();
            if (nm && !subjectMap.has(nm.toLowerCase())) subjectMap.set(nm.toLowerCase(), nm);
          });
        } else {
          explicitSubjects.forEach(nm => {
            const clean = String(nm || '').trim();
            if (clean && !subjectMap.has(clean.toLowerCase())) subjectMap.set(clean.toLowerCase(), clean);
          });
        }
      } else if (roomMatchedActiveSchedules.length > 0) {
        roomMatchedActiveSchedules.forEach(s => {
          const nm = String(s.subject || '').trim();
          if (nm && !subjectMap.has(nm.toLowerCase())) subjectMap.set(nm.toLowerCase(), nm);
        });
      } else if (activeSchedules.length === 0 && cfg.subject) {
        const cfgSub = String(cfg.subject || '').trim();
        if (cfgSub && !cfgSub.toLowerCase().includes('semua') && matchesRoom(cfg.targetClass)) {
          subjectMap.set(cfgSub.toLowerCase(), cfgSub);
        }
      }
    }

    return {
      classes: displayScopeLabels,
      assignedRooms,
      assignedClassTokens,
      roomClassLevels,
      isRoomScoped,
      mode,
      activeDay,
      weeklySchedule,
      sessionSelectedRoom,
      subjects: Array.from(subjectMap.values()),
      explicitSubjects,
      matchedSchedules: roomMatchedActiveSchedules
    };
  }

  formatIndonesianDate(dateIso) {
    if (!dateIso) return "";
    const parts = String(dateIso).split('-');
    if (parts.length !== 3) return dateIso;
    const months = ["Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November", "Desember"];
    const y = parseInt(parts[0], 10);
    const m = parseInt(parts[1], 10) - 1;
    const d = parseInt(parts[2], 10);
    if (isNaN(y) || isNaN(m) || isNaN(d) || m < 0 || m > 11) return dateIso;
    return `${d} ${months[m]} ${y}`;
  }

  getIndonesianDayName(dateIso) {
    if (!dateIso) return "";
    const parts = String(dateIso).split('-');
    if (parts.length !== 3) return "";
    const dt = new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10));
    if (isNaN(dt.getTime())) return "";
    const days = ["Minggu", "Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu"];
    return days[dt.getDay()];
  }

  parseIndonesianDateToDayName(dateStr) {
    const raw = String(dateStr || '').trim();
    if (!raw) return "";
    if (/^\d{4}-\d{1,2}-\d{1,2}$/.test(raw)) {
      const [y, m, d] = raw.split('-').map(n => parseInt(n, 10));
      const dt = new Date(y, m - 1, d);
      if (!isNaN(dt.getTime()) && dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d) {
        return ["Minggu", "Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu"][dt.getDay()];
      }
    }
    const slashMatch = raw.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
    if (slashMatch) {
      const d = parseInt(slashMatch[1], 10);
      const m = parseInt(slashMatch[2], 10) - 1;
      const y = parseInt(slashMatch[3], 10);
      const dt = new Date(y, m, d);
      if (!isNaN(dt.getTime()) && dt.getFullYear() === y && dt.getMonth() === m && dt.getDate() === d) {
        return ["Minggu", "Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu"][dt.getDay()];
      }
    }
    const monthMap = {
      januari: 0, jan: 0,
      februari: 1, feb: 1, pebruari: 1,
      maret: 2, mar: 2,
      april: 3, apr: 3,
      mei: 4,
      juni: 5, jun: 5,
      juli: 6, jul: 6,
      agustus: 7, agu: 7, agt: 7, aug: 7,
      september: 8, sep: 8, sept: 8,
      oktober: 9, okt: 9, oct: 9,
      november: 10, nov: 10, nopember: 10, nop: 10,
      desember: 11, des: 11, dec: 11
    };
    const indoMatch = raw.toLowerCase().match(/(\d{1,2})\s+([a-z]+)\s+(\d{4})/);
    if (indoMatch) {
      const d = parseInt(indoMatch[1], 10);
      const m = monthMap[indoMatch[2]];
      const y = parseInt(indoMatch[3], 10);
      if (m !== undefined) {
        const dt = new Date(y, m, d);
        if (!isNaN(dt.getTime()) && dt.getFullYear() === y && dt.getMonth() === m && dt.getDate() === d) {
          return ["Minggu", "Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu"][dt.getDay()];
        }
      }
    }
    return "";
  }

  resolveScheduleDayName(sch) {
    if (!sch || typeof sch !== 'object') return "";
    const fromIso = sch.dateIso ? this.getIndonesianDayName(sch.dateIso) : "";
    const fromFormatted = (!fromIso && sch.dateFormatted) ? this.parseIndonesianDateToDayName(sch.dateFormatted) : "";
    const canonical = fromIso || fromFormatted;
    const rawDay = String(sch.day || '').trim();
    if (canonical) {
      if (canonical === 'Jumat' && /^jum'?at$/i.test(rawDay)) return rawDay;
      return canonical;
    }
    return rawDay;
  }

  loadSchedules() {
    const saved = localStorage.getItem('cbt_exam_schedules');
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) {
          const activeId = (typeof window !== 'undefined' && window.examEngine && window.examEngine.config)
            ? window.examEngine.config.activeScheduleId
            : '';
          const hasExplicitFlag = parsed.some(s => typeof s.isActive === 'boolean');
          return parsed.map(s => ({
            ...s,
            maxAttempts: Math.max(1, parseInt(s.maxAttempts, 10) || 1),
            questionCategory: this.normalizeQuestionCategory(s.questionCategory),
            isActive: hasExplicitFlag ? Boolean(s.isActive) : Boolean(activeId && s.id === activeId)
          }));
        }
      } catch (e) {
        console.error("Gagal load schedules:", e);
      }
    }
    localStorage.setItem('cbt_exam_schedules', JSON.stringify(DEFAULT_SCHEDULES));
    return DEFAULT_SCHEDULES.map(s => ({ ...s, questionCategory: this.normalizeQuestionCategory(s.questionCategory) }));
  }

  normalizeQuestionCategory(cat) {
    const val = String(cat || 'ALL').trim().toLowerCase();
    if (val === 'trial' || val === 'simulasi' || val === 'simulation' || val === 'ujicoba' || val === 'uji_coba') return 'trial';
    if (val === 'exam' || val === 'real' || val === 'asli') return 'exam';
    return 'ALL';
  }

  saveSchedules(list, skipCloudPush = false) {
    this.schedules = list;
    localStorage.setItem('cbt_exam_schedules', JSON.stringify(this.schedules));
    if (!skipCloudPush) {
      if (this.isSuperAdminUser()) this.persistOfflineVaultSnapshot();
      if (typeof window !== 'undefined' && window.supabaseSync) {
        window.supabaseSync.pushStateKey('cbt_exam_schedules', this.schedules);
      }
    }
  }

  getAllSchedules() {
    return [...this.schedules].sort((a, b) => String(a.dateIso || '').localeCompare(String(b.dateIso || '')));
  }

  getActiveSchedules() {
    return this.getAllSchedules().filter(s => Boolean(s.isActive));
  }

  addSchedule({ day, dateIso, subject, classLevel, timeRange, durationMinutes, token, maxAttempts, questionCategory }) {
    if (!this.isSuperAdminUser()) {
      return { success: false, message: "Hanya Admin yang dapat menambah jadwal ujian!" };
    }
    const cleanSubject = String(subject || "").trim();
    const cleanDateIso = String(dateIso || "").trim();
    const cleanDay = String(day || "").trim() || this.getIndonesianDayName(cleanDateIso) || "Senin";
    const cleanClass = String(classLevel || "").trim() || "Semua Kelas";
    const cleanTime = String(timeRange || "").trim() || "07:30 - 08:50";
    const cleanDuration = parseInt(durationMinutes, 10) || 80;
    const cleanToken = String(token || "").trim().toUpperCase() || this.generateRandomToken();
    const cleanAttempts = Math.max(1, Math.min(20, parseInt(maxAttempts, 10) || 1));
    const cleanCategory = this.normalizeQuestionCategory(questionCategory);

    if (!cleanSubject || !cleanDateIso) {
      return { success: false, message: "Tanggal Ujian dan Mata Pelajaran wajib diisi!" };
    }

    const newItem = {
      id: 'sch_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      day: cleanDay,
      dateIso: cleanDateIso,
      dateFormatted: this.formatIndonesianDate(cleanDateIso),
      subject: cleanSubject,
      classLevel: cleanClass,
      timeRange: cleanTime,
      durationMinutes: cleanDuration,
      token: cleanToken,
      maxAttempts: cleanAttempts,
      questionCategory: cleanCategory,
      isActive: false
    };

    this.schedules.push(newItem);
    this.saveSchedules(this.schedules);
    return { success: true, schedule: newItem };
  }

  updateSchedule(id, payload) {
    if (!this.isSuperAdminUser()) {
      return { success: false, message: "Hanya Admin yang dapat mengubah jadwal ujian!" };
    }
    let updatedItem = null;
    this.schedules = this.schedules.map(s => {
      if (s.id === id) {
        const nextDateIso = payload.dateIso ? String(payload.dateIso).trim() : s.dateIso;
        const nextDay = payload.day ? String(payload.day).trim() : (this.getIndonesianDayName(nextDateIso) || s.day);
        updatedItem = {
          ...s,
          day: nextDay,
          dateIso: nextDateIso,
          dateFormatted: this.formatIndonesianDate(nextDateIso),
          subject: payload.subject ? String(payload.subject).trim() : s.subject,
          classLevel: payload.classLevel ? String(payload.classLevel).trim() : s.classLevel,
          timeRange: payload.timeRange !== undefined ? String(payload.timeRange).trim() : s.timeRange,
          durationMinutes: parseInt(payload.durationMinutes, 10) || s.durationMinutes || 80,
          token: payload.token ? String(payload.token).trim().toUpperCase() : s.token,
          maxAttempts: payload.maxAttempts !== undefined
            ? Math.max(1, Math.min(20, parseInt(payload.maxAttempts, 10) || 1))
            : (s.maxAttempts || 1),
          questionCategory: payload.questionCategory !== undefined
            ? this.normalizeQuestionCategory(payload.questionCategory)
            : this.normalizeQuestionCategory(s.questionCategory),
          isActive: Boolean(s.isActive)
        };
        return updatedItem;
      }
      return s;
    });

    if (!updatedItem) return { success: false, message: "Jadwal tidak ditemukan!" };
    this.saveSchedules(this.schedules);

    if (updatedItem.isActive && window.examEngine && window.examEngine.config.activeScheduleId === id) {
      this.activateSchedule(id);
    }
    return { success: true, schedule: updatedItem };
  }

  deleteSchedule(id) {
    if (!this.isSuperAdminUser()) {
      return { success: false, message: "Hanya Admin yang dapat menghapus jadwal ujian!" };
    }
    this.schedules = this.schedules.filter(s => s.id !== id);
    this.saveSchedules(this.schedules);

    if (window.examEngine && window.examEngine.config.activeScheduleId === id) {
      const remaining = this.getActiveSchedules();
      if (remaining.length > 0) {
        this.activateSchedule(remaining[0].id);
      } else {
        this.deactivateSchedule(null);
      }
    }
    return { success: true };
  }

  activateSchedule(id) {
    if (!this.isSuperAdminUser()) {
      return { success: false, message: "Fitur Aktifkan Mapel hanya tersedia di Panel Admin!" };
    }
    let sched = null;
    this.schedules = this.schedules.map(s => {
      if (s.id === id) {
        sched = { ...s, isActive: true };
        return sched;
      }
      return s;
    });
    if (!sched) {
      return { success: false, message: "Jadwal ujian tidak ditemukan!" };
    }

    this.saveSchedules(this.schedules);

    if (window.examEngine) {
      window.examEngine.saveConfig({
        subject: sched.subject,
        targetClass: sched.classLevel || "Semua Kelas",
        scheduleDay: sched.day,
        scheduleDate: sched.dateFormatted || this.formatIndonesianDate(sched.dateIso),
        scheduleTime: sched.timeRange || "",
        durationMinutes: sched.durationMinutes || 80,
        examToken: sched.token || window.examEngine.config.examToken,
        activeScheduleId: sched.id,
        maxAttempts: sched.maxAttempts || window.examEngine.config.maxAttempts || 1,
        questionCategory: this.normalizeQuestionCategory(sched.questionCategory),
        showScoreToStudent: false
      });
    }
    return { success: true, schedule: sched };
  }

  deactivateSchedule(id = null) {
    if (!this.isSuperAdminUser()) {
      return { success: false, message: "Hanya Admin yang dapat menonaktifkan jadwal!" };
    }
    this.schedules = this.schedules.map(s => {
      if (id === null || s.id === id) {
        return { ...s, isActive: false };
      }
      return s;
    });
    this.saveSchedules(this.schedules);

    const remainingActive = this.getActiveSchedules();
    if (window.examEngine) {
      if (remainingActive.length > 0) {
        const next = remainingActive[0];
        window.examEngine.saveConfig({
          subject: next.subject,
          targetClass: next.classLevel || "Semua Kelas",
          scheduleDay: next.day,
          scheduleDate: next.dateFormatted || this.formatIndonesianDate(next.dateIso),
          scheduleTime: next.timeRange || "",
          durationMinutes: next.durationMinutes || 80,
          examToken: next.token || window.examEngine.config.examToken,
          activeScheduleId: next.id,
          questionCategory: this.normalizeQuestionCategory(next.questionCategory),
          showScoreToStudent: false
        });
      } else {
        window.examEngine.saveConfig({
          activeScheduleId: "",
          scheduleDay: "",
          scheduleDate: "",
          scheduleTime: "",
          targetClass: "Semua Kelas",
          questionCategory: "ALL",
          showScoreToStudent: false
        });
      }
    }
    return { success: true, activeCount: remainingActive.length };
  }

  _hasQuestionKeyMaterial(q) {
    if (!q || typeof q !== 'object') return false;
    if (this.isPassageItem(q)) return true;
    const t = q.type || 'single';
    if (t === 'true_false') {
      const stmts = Array.isArray(q.statements) ? q.statements : [];
      return stmts.length > 0 && stmts.every(s => s && ['B', 'S'].includes(String(s.correct || '').trim().toUpperCase()));
    }
    if (t === 'multiple') {
      const ans = Array.isArray(q.correctAnswer)
        ? q.correctAnswer.filter(v => v !== undefined && v !== null && String(v).trim() !== '')
        : ((q.correctAnswer !== undefined && q.correctAnswer !== null && String(q.correctAnswer).trim() !== '') ? [q.correctAnswer] : []);
      return ans.length > 0;
    }
    return q.correctAnswer !== undefined && q.correctAnswer !== null && String(q.correctAnswer).trim() !== '';
  }

  _countMissingKeysQuestions(list = []) {
    return (Array.isArray(list) ? list : []).filter(q => q && !this.isPassageItem(q) && !this._hasQuestionKeyMaterial(q)).length;
  }

  _normalizeKeyMatchText(txt) {
    return String(txt || '')
      .replace(/<[^>]*>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase()
      .replace(/^\d{1,3}[\.\)\-]\s+/, '')
      .trim();
  }

  _buildQuestionOptionsSignature(q) {
    if (!q || typeof q !== 'object') return '';
    if (Array.isArray(q.options) && q.options.length > 0) {
      return q.options
        .map(o => this._normalizeKeyMatchText(o && (o.text !== undefined ? o.text : o)))
        .join('||')
        .trim();
    }
    if (Array.isArray(q.statements) && q.statements.length > 0) {
      return q.statements
        .map(s => this._normalizeKeyMatchText(s && s.text))
        .join('||')
        .trim();
    }
    return '';
  }

  _extractKeyDonorsFromVaultPayload(keyVaultPayload) {
    if (!keyVaultPayload) return [];
    const list = [];
    if (Array.isArray(keyVaultPayload)) {
      keyVaultPayload.forEach(item => {
        if (!item || typeof item !== 'object') return;
        const id = item.id !== undefined ? item.id : item.question_key;
        if (id === undefined || id === null) return;
        list.push({
          id,
          subject: item.subject || 'umum',
          type: item.type || item.q_type || 'single',
          question: item.question || '',
          options: Array.isArray(item.options) ? item.options : undefined,
          sortOrder: item.sortOrder,
          correctAnswer: item.correctAnswer !== undefined ? item.correctAnswer : item.correct_answer,
          statements: item.statements
        });
      });
    } else if (typeof keyVaultPayload === 'object') {
      Object.entries(keyVaultPayload).forEach(([id, item]) => {
        if (!item || typeof item !== 'object') return;
        list.push({
          id,
          subject: item.subject || 'umum',
          type: item.type || item.q_type || 'single',
          question: item.question || '',
          options: Array.isArray(item.options) ? item.options : undefined,
          sortOrder: item.sortOrder,
          correctAnswer: item.correctAnswer !== undefined ? item.correctAnswer : item.correct_answer,
          statements: item.statements
        });
      });
    }
    return list.filter(d => !this.isPassageItem(d) && this._hasQuestionKeyMaterial(d));
  }

  _patchQuestionKeysFromDonor(targetQ, donorQ, stampIso = null) {
    if (!targetQ || !donorQ || this.isPassageItem(targetQ) || this._hasQuestionKeyMaterial(targetQ) || !this._hasQuestionKeyMaterial(donorQ)) {
      return { patched: targetQ, changed: false };
    }
    const patched = { ...targetQ };
    if (stampIso) patched.updatedAt = stampIso;

    if (donorQ.correctAnswer !== undefined && donorQ.correctAnswer !== null) {
      patched.correctAnswer = Array.isArray(donorQ.correctAnswer)
        ? [...donorQ.correctAnswer]
        : donorQ.correctAnswer;
    }

    if (Array.isArray(patched.statements) && Array.isArray(donorQ.statements)) {
      const donorById = new Map();
      const donorByText = new Map();
      donorQ.statements.forEach(s => {
        if (!s || s.correct === undefined || s.correct === null || String(s.correct).trim() === '') return;
        const sid = String(s.id || '').trim();
        if (sid) donorById.set(sid, s.correct);
        const stxt = this._normalizeKeyMatchText(s.text);
        if (stxt && !donorByText.has(stxt)) donorByText.set(stxt, s.correct);
      });
      const sameLen = patched.statements.length === donorQ.statements.length;
      patched.statements = patched.statements.map((s, sIdx) => {
        if (s && ['B', 'S'].includes(String(s.correct || '').trim().toUpperCase())) {
          return s;
        }
        const sid = String(s && s.id || '').trim();
        const stxt = this._normalizeKeyMatchText(s && s.text);
        const corr = (sid && donorById.has(sid) ? donorById.get(sid) : undefined)
          ?? (stxt && donorByText.has(stxt) ? donorByText.get(stxt) : undefined)
          ?? (sameLen && donorQ.statements[sIdx] ? donorQ.statements[sIdx].correct : undefined);
        return corr !== undefined ? { ...s, correct: corr } : s;
      });
    }

    const changed = this._hasQuestionKeyMaterial(patched);
    return { patched: changed ? patched : targetQ, changed };
  }

  // Migrasi & pemetaan ulang kunci jawaban: kebal pergantian ID soal, pergeseran indeks/sortOrder, & pergeseran ID pernyataan B/S
  migrateAndRemapQuestionKeys(targetQuestions = [], donorSources = [], options = {}) {
    const stampIso = options && options.stampUpdatedAt === false ? null : (options.nowIso || new Date().toISOString());
    const targets = (Array.isArray(targetQuestions) ? targetQuestions : []).map(q => (q && typeof q === 'object' ? { ...q } : q));
    const rawDonors = [
      ...(Array.isArray(donorSources) ? donorSources : []),
      ...targets
    ].filter(d => d && typeof d === 'object' && !this.isPassageItem(d) && this._hasQuestionKeyMaterial(d));

    const normSub = (q) => String(q && q.subject || 'umum').trim().toLowerCase();
    const normType = (q) => String(q && q.type || 'single').trim().toLowerCase();
    const parseOrder = (q, fallbackIdx) => {
      const n = Number(q && q.sortOrder);
      return Number.isFinite(n) && n >= 1 ? n : (fallbackIdx + 1);
    };

    const donorById = new Map();
    const donorByText = new Map();
    const donorByOpts = new Map();
    const donorsMeta = [];

    rawDonors.forEach((d, idx) => {
      const sid = d.id !== undefined && d.id !== null ? String(d.id) : '';
      if (sid && !donorById.has(sid)) donorById.set(sid, d);

      const sub = normSub(d);
      const typ = normType(d);
      const txt = this._normalizeKeyMatchText(d.question);
      const opts = this._buildQuestionOptionsSignature(d);
      const ord = parseOrder(d, idx);

      donorsMeta.push({ d, sid, sub, typ, txt, opts, ord });

      if (txt.length >= 6) {
        const tk = `${sub}__${typ}__${txt}`;
        if (!donorByText.has(tk)) donorByText.set(tk, []);
        donorByText.get(tk).push({ d, opts, ord });
      }
      if (opts.length >= 8) {
        const ok = `${sub}__${typ}__${opts}`;
        if (!donorByOpts.has(ok)) donorByOpts.set(ok, []);
        donorByOpts.get(ok).push({ d, ord });
      }
    });

    const targetIdSet = new Set(targets.filter(q => q && q.id !== undefined && q.id !== null).map(q => String(q.id)));
    const usedOrphanIds = new Set();
    const stats = {
      totalMissingBefore: 0,
      byId: 0,
      byText: 0,
      byOptions: 0,
      byIndexShift: 0,
      totalRemapped: 0,
      remainingMissing: 0,
      changedQuestions: []
    };

    const unmappedTargets = [];
    const mappedList = targets.map((tq, tIdx) => {
      if (!tq || typeof tq !== 'object' || this.isPassageItem(tq)) return tq;
      if (this._hasQuestionKeyMaterial(tq)) return tq;

      stats.totalMissingBefore++;
      const tid = tq.id !== undefined && tq.id !== null ? String(tq.id) : '';
      const sub = normSub(tq);
      const typ = normType(tq);
      const txt = this._normalizeKeyMatchText(tq.question);
      const opts = this._buildQuestionOptionsSignature(tq);
      const ord = parseOrder(tq, tIdx);

      let donor = null;
      let tier = '';

      if (tid && donorById.has(tid)) {
        donor = donorById.get(tid);
        tier = 'byId';
      }
      if (!donor && txt.length >= 6) {
        const candidates = donorByText.get(`${sub}__${typ}__${txt}`);
        if (Array.isArray(candidates) && candidates.length > 0) {
          const ranked = [...candidates].sort((a, b) => {
            const optA = opts && a.opts === opts ? 0 : 1;
            const optB = opts && b.opts === opts ? 0 : 1;
            if (optA !== optB) return optA - optB;
            return Math.abs(a.ord - ord) - Math.abs(b.ord - ord);
          });
          donor = ranked[0].d;
          tier = 'byText';
        }
      }
      if (!donor && opts.length >= 8) {
        const candidates = donorByOpts.get(`${sub}__${typ}__${opts}`);
        if (Array.isArray(candidates) && candidates.length > 0) {
          const ranked = [...candidates].sort((a, b) => Math.abs(a.ord - ord) - Math.abs(b.ord - ord));
          donor = ranked[0].d;
          tier = 'byOptions';
        }
      }

      if (donor) {
        const res = this._patchQuestionKeysFromDonor(tq, donor, stampIso);
        if (res.changed) {
          if (donor.id !== undefined && donor.id !== null) usedOrphanIds.add(String(donor.id));
          stats[tier]++;
          stats.totalRemapped++;
          stats.changedQuestions.push(res.patched);
          return res.patched;
        }
      }

      unmappedTargets.push({ idx: tIdx, sub, typ, txt, ord });
      return tq;
    });

    // Tier 4: Pemetaan ulang pergeseran indeks / urutan (ketika ID soal berubah atau nomor urut bergeser dalam mapel & tipe yang sama)
    if (unmappedTargets.length > 0) {
      const orphanDonorsByGroup = new Map();
      donorsMeta.forEach(item => {
        if (!item.sid || targetIdSet.has(item.sid) || usedOrphanIds.has(item.sid)) return;
        const gk = `${item.sub}__${item.typ}`;
        if (!orphanDonorsByGroup.has(gk)) orphanDonorsByGroup.set(gk, []);
        orphanDonorsByGroup.get(gk).push(item);
      });
      orphanDonorsByGroup.forEach(arr => arr.sort((a, b) => a.ord - b.ord));

      const targetsByGroup = new Map();
      unmappedTargets.forEach(item => {
        const gk = `${item.sub}__${item.typ}`;
        if (!targetsByGroup.has(gk)) targetsByGroup.set(gk, []);
        targetsByGroup.get(gk).push(item);
      });

      const stemsCompatible = (aTxt, bTxt) => {
        if (!aTxt || !bTxt || aTxt.length < 12 || bTxt.length < 12) return true;
        if (aTxt.slice(0, 18) === bTxt.slice(0, 18)) return true;
        const tokA = new Set(aTxt.split(' ').filter(w => w.length >= 3));
        const tokB = new Set(bTxt.split(' ').filter(w => w.length >= 3));
        if (tokA.size === 0 || tokB.size === 0) return true;
        let overlap = 0;
        tokA.forEach(w => { if (tokB.has(w)) overlap++; });
        return (overlap / Math.min(tokA.size, tokB.size)) >= 0.45;
      };

      targetsByGroup.forEach((groupTargets, gk) => {
        const groupDonors = orphanDonorsByGroup.get(gk);
        if (!groupDonors || groupDonors.length === 0) return;
        groupTargets.sort((a, b) => a.ord - b.ord);

        // Deteksi offset pergeseran indeks dominan (mis. semua soal tergeser +1 karena sisipan wacana)
        const deltaFreq = new Map();
        groupTargets.forEach((tItem, posIdx) => {
          const dItem = groupDonors[posIdx];
          if (dItem) {
            const delta = tItem.ord - dItem.ord;
            deltaFreq.set(delta, (deltaFreq.get(delta) || 0) + 1);
          }
        });
        let dominantDelta = 0;
        let maxFreq = 0;
        deltaFreq.forEach((cnt, delta) => {
          if (cnt > maxFreq) {
            maxFreq = cnt;
            dominantDelta = delta;
          }
        });

        groupTargets.forEach((tItem, posIdx) => {
          const tq = mappedList[tItem.idx];
          if (!tq || this._hasQuestionKeyMaterial(tq)) return;

          let candidate = groupDonors.find(d => !usedOrphanIds.has(d.sid) && (d.ord + dominantDelta) === tItem.ord && stemsCompatible(tItem.txt, d.txt));
          if (!candidate) {
            candidate = groupDonors.find(d => !usedOrphanIds.has(d.sid) && d.ord === tItem.ord && stemsCompatible(tItem.txt, d.txt));
          }
          if (!candidate && groupDonors[posIdx] && !usedOrphanIds.has(groupDonors[posIdx].sid) && stemsCompatible(tItem.txt, groupDonors[posIdx].txt)) {
            candidate = groupDonors[posIdx];
          }
          if (candidate) {
            const res = this._patchQuestionKeysFromDonor(tq, candidate.d, stampIso);
            if (res.changed) {
              usedOrphanIds.add(candidate.sid);
              mappedList[tItem.idx] = res.patched;
              stats.byIndexShift++;
              stats.totalRemapped++;
              stats.changedQuestions.push(res.patched);
            }
          }
        });
      });
    }

    stats.remainingMissing = this._countMissingKeysQuestions(mappedList);
    return { list: mappedList, stats };
  }

  runLocalAndVaultKeyMigration(extraDonors = []) {
    if (!this.isSuperAdminUser()) {
      return { success: false, message: "Hanya Admin yang dapat menjalankan migrasi kunci soal!" };
    }
    const currentQuestions = window.examEngine && Array.isArray(window.examEngine.questions)
      ? [...window.examEngine.questions]
      : [];
    const vault = typeof decodeCbtOfflineVault === 'function' ? decodeCbtOfflineVault() : null;
    const vaultQuestions = vault && Array.isArray(vault.questions) ? vault.questions : [];
    const donorPool = [
      ...(Array.isArray(extraDonors) ? extraDonors : []),
      ...vaultQuestions
    ];

    const { list, stats } = this.migrateAndRemapQuestionKeys(currentQuestions, donorPool);
    if (stats.totalRemapped > 0 && window.examEngine) {
      let finalized = list;
      if (typeof window.examEngine.ensureQuestionsSortOrder === 'function') {
        finalized = window.examEngine.ensureQuestionsSortOrder(finalized, { preserveExisting: true });
      }
      if (typeof window.examEngine.sortQuestionsByOrder === 'function') {
        finalized = window.examEngine.sortQuestionsByOrder(finalized);
      }
      window.examEngine.saveQuestions(finalized, true);
      if (typeof window !== 'undefined' && window.supabaseSync && typeof window.supabaseSync.markQuestionsPendingUpsert === 'function') {
        window.supabaseSync.markQuestionsPendingUpsert(stats.changedQuestions);
      }
    }

    return {
      success: true,
      totalQuestions: list.length,
      ...stats
    };
  }

  // ===================== BACKUP & PULIHKAN SELURUH DATA SEKOLAH =====================
  buildFullBackupPayload() {
    if (!this.isSuperAdminUser()) {
      return { success: false, message: "Hanya Admin yang dapat mengekspor backup penuh!" };
    }

    const exportedQuestions = window.examEngine
      ? (typeof window.examEngine.ensureQuestionsSortOrder === 'function'
          ? window.examEngine.ensureQuestionsSortOrder(window.examEngine.questions, { preserveExisting: true })
          : window.examEngine.questions)
      : [];
    const missingKeysCount = this._countMissingKeysQuestions(exportedQuestions);
    const exportedKeyVault = exportedQuestions
      .filter(q => q && q.id !== undefined && q.id !== null && !this.isPassageItem(q) && this._hasQuestionKeyMaterial(q))
      .map(q => ({
        question_key: String(q.id),
        subject: q.subject || 'Umum',
        q_type: q.type || 'single',
        sortOrder: q.sortOrder,
        question: q.question || '',
        correct_answer: Array.isArray(q.correctAnswer) ? [...q.correctAnswer] : q.correctAnswer,
        statements: Array.isArray(q.statements) ? q.statements : undefined
      }));

    const backup = {
      version: "3.2",
      exportedAt: new Date().toISOString(),
      appName: "CBT SMP NEGERI 2 PACET",
      data: {
        cbt_teachers_list: this.teachers,
        cbt_students_list: window.studentManager ? window.studentManager.getAllStudents() : [],
        cbt_exam_schedules: this.schedules,
        cbt_questions: exportedQuestions,
        cbt_question_keys: exportedKeyVault,
        cbt_config: window.examEngine ? window.examEngine.config : {},
        cbt_school_config: this.getSchoolConfig(),
        cbt_supabase_config: window.supabaseSync ? window.supabaseSync.getConfig() : {},
        cbt_exam_results: this._getCachedResults()
      }
    };

    return { success: true, backup, questionsCount: exportedQuestions.length, missingKeysCount };
  }

  exportAllAppData() {
    const built = this.buildFullBackupPayload();
    if (!built.success) {
      return built;
    }

    const jsonStr = JSON.stringify(built.backup, null, 2);
    const blob = new Blob([jsonStr], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const dateStamp = new Date().toISOString().slice(0, 10);
    a.href = url;
    a.download = `Backup_Lengkap_CBT_SMPN2Pacet_${dateStamp}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return { success: true, questionsCount: built.questionsCount, missingKeysCount: built.missingKeysCount };
  }

  importAllAppData(jsonString, options = {}) {
    if (!this.isSuperAdminUser()) {
      return { success: false, message: "Hanya Admin yang dapat memulihkan backup penuh!" };
    }

    try {
      const parsed = JSON.parse(jsonString);
      const d = (parsed && parsed.data) ? parsed.data : parsed;
      if (!d || typeof d !== 'object') {
        return { success: false, message: "Format file backup tidak valid." };
      }

      if (d.cbt_supabase_config && typeof d.cbt_supabase_config === 'object' && window.supabaseSync) {
        const curSyncCfg = typeof window.supabaseSync.getConfig === 'function' ? window.supabaseSync.getConfig() : null;
        const incomingUrl = String(d.cbt_supabase_config.supabaseUrl || '').trim();
        const isDeprecatedIncoming = typeof window.supabaseSync._isDeprecatedLegacyUrl === 'function'
          ? window.supabaseSync._isDeprecatedLegacyUrl(incomingUrl)
          : (incomingUrl.includes('.supabase.co') || incomingUrl.includes('.supabase.in') || incomingUrl.includes('workers.dev'));
        const curIsVercelProxy = Boolean(curSyncCfg && String(curSyncCfg.supabaseUrl || '').toLowerCase().includes('/api/supabase-proxy'));
        let preservedFallback = String(d.cbt_supabase_config.fallbackUrl || curSyncCfg?.fallbackUrl || '').trim();
        if (typeof window.supabaseSync._isDeprecatedLegacyUrl === 'function' && window.supabaseSync._isDeprecatedLegacyUrl(preservedFallback)) {
          preservedFallback = '';
        }
        if (curSyncCfg && (isDeprecatedIncoming || curIsVercelProxy)) {
          // Pertahankan jalur PostgreSQL (/api/supabase-proxy) agar restore backup tidak mengembalikan ke Supabase/Cloudflare
          window.supabaseSync.saveConfig({ ...d.cbt_supabase_config, supabaseUrl: curSyncCfg.supabaseUrl, supabaseKey: curSyncCfg.supabaseKey, fallbackUrl: preservedFallback });
        } else {
          window.supabaseSync.saveConfig({ ...d.cbt_supabase_config, fallbackUrl: preservedFallback });
        }
      }

      if (Array.isArray(d.cbt_teachers_list) && d.cbt_teachers_list.length > 0) {
        this.saveTeachers(d.cbt_teachers_list, true);
      }
      if (Array.isArray(d.cbt_students_list) && window.studentManager) {
        window.studentManager.saveStudents(d.cbt_students_list, true);
      }
      if (Array.isArray(d.cbt_exam_schedules)) {
        this.saveSchedules(d.cbt_exam_schedules, true);
      }
      if (d.cbt_config && typeof d.cbt_config === 'object' && window.examEngine) {
        window.examEngine.saveConfig(d.cbt_config, true);
      }
      if (d.cbt_school_config && typeof d.cbt_school_config === 'object') {
        this.saveSchoolConfig(d.cbt_school_config, true);
      }
      if (Array.isArray(d.cbt_exam_results)) {
        try {
          this._saveCachedResults(d.cbt_exam_results);
        } catch (eRes) {}
      }

      const prevExistingQuestions = Array.isArray(options.currentQuestionsOverride)
        ? options.currentQuestionsOverride
        : (window.examEngine && Array.isArray(window.examEngine.questions) ? [...window.examEngine.questions] : []);
      const vault = typeof decodeCbtOfflineVault === 'function' ? decodeCbtOfflineVault() : null;
      const vaultQuestions = vault && Array.isArray(vault.questions) ? vault.questions : [];
      const backupKeyVaultDonors = this._extractKeyDonorsFromVaultPayload(d.cbt_question_keys);

      let restoredQuestions = Array.isArray(d.cbt_questions) ? d.cbt_questions : [];
      let remappedKeysCount = 0;
      let remapBreakdown = { byId: 0, byText: 0, byOptions: 0, byIndexShift: 0 };
      let localQuestionsPersisted = true;
      if (restoredQuestions.length > 0 && window.examEngine) {
        const hasAnyOrder = restoredQuestions.some(q => q && q.sortOrder !== undefined && q.sortOrder !== null && String(q.sortOrder).trim() !== '' && Number.isFinite(Number(q.sortOrder)) && Number(q.sortOrder) >= 1);
        if (!hasAnyOrder && typeof window.examEngine.ensureQuestionsSortOrder === 'function') {
          // Backup lama tanpa sortOrder: kunci urutan persis sesuai posisi array di file backup (1, 2, 3...)
          restoredQuestions = window.examEngine.ensureQuestionsSortOrder(restoredQuestions, { resequence: true });
        } else {
          if (typeof window.examEngine.ensureQuestionsSortOrder === 'function') {
            restoredQuestions = window.examEngine.ensureQuestionsSortOrder(restoredQuestions, { preserveExisting: true });
          }
          if (typeof window.examEngine.sortQuestionsByOrder === 'function') {
            restoredQuestions = window.examEngine.sortQuestionsByOrder(restoredQuestions);
          }
        }

        // Petakan ulang kunci jawaban dari brankas backup / soal aktif / Cloud bila backup kehilangan sebagian kunci atau ID/indeks bergeser
        const donorPool = [
          ...backupKeyVaultDonors,
          ...(Array.isArray(options.remoteQuestions) ? options.remoteQuestions : []),
          ...prevExistingQuestions,
          ...vaultQuestions
        ];
        const remapRes = this.migrateAndRemapQuestionKeys(restoredQuestions, donorPool, { stampUpdatedAt: false });
        restoredQuestions = remapRes.list;
        remappedKeysCount = remapRes.stats.totalRemapped;
        remapBreakdown = {
          byId: remapRes.stats.byId,
          byText: remapRes.stats.byText,
          byOptions: remapRes.stats.byOptions,
          byIndexShift: remapRes.stats.byIndexShift
        };

        if (typeof window.examEngine.bindImplicitPassagesInOrder === 'function') {
          const bound = window.examEngine.bindImplicitPassagesInOrder(restoredQuestions);
          if (bound && Array.isArray(bound.list)) {
            restoredQuestions = bound.list;
          }
        }
        window.examEngine.saveQuestions(restoredQuestions, true);
        localQuestionsPersisted = window.examEngine.lastQuestionsPersistOk !== false;
        if (typeof window !== 'undefined' && window.supabaseSync) {
          if (typeof window.supabaseSync.setLocalQuestionsAuthoritative === 'function') {
            window.supabaseSync.setLocalQuestionsAuthoritative(true);
          }
          if (typeof window.supabaseSync.markQuestionsPendingUpsert === 'function') {
            window.supabaseSync.markQuestionsPendingUpsert(window.examEngine.questions);
          }
        }
      }

      this.persistOfflineVaultSnapshot();

      if (!options || !options.deferCloudSync) {
        this.syncRestoredBackupToCloud(window.examEngine ? window.examEngine.questions : restoredQuestions);
      }

      const activeQs = window.examEngine ? window.examEngine.questions : [];
      const missingKeysCount = this._countMissingKeysQuestions(restoredQuestions);
      return {
        success: true,
        teachersCount: this.teachers.length,
        studentsCount: window.studentManager ? window.studentManager.getStudentCount() : 0,
        schedulesCount: this.schedules.length,
        questionsCount: activeQs.length,
        restoredQuestionsCount: restoredQuestions.length,
        remappedKeysCount,
        remapBreakdown,
        missingKeysCount,
        localQuestionsPersisted
      };
    } catch (err) {
      return { success: false, message: "Gagal membaca file backup: " + err.message };
    }
  }

  // Gabung & pulihkan soal/kunci jawaban dari file backup TANPA menghapus soal terbaru yang baru diinput guru
  mergeAppDataFromBackup(jsonString, currentQuestionsOverride = null) {
    if (!this.isSuperAdminUser()) {
      return { success: false, message: "Hanya Admin yang dapat menggabungkan data backup!" };
    }

    try {
      const parsed = JSON.parse(jsonString);
      const isRawQuestionsArray = Array.isArray(parsed);
      const d = isRawQuestionsArray ? { cbt_questions: parsed } : ((parsed && parsed.data) ? parsed.data : parsed);
      if (!d || typeof d !== 'object') {
        return { success: false, message: "Format file backup tidak valid." };
      }

      const rawCurrent = Array.isArray(currentQuestionsOverride)
        ? currentQuestionsOverride
        : (window.examEngine && Array.isArray(window.examEngine.questions) ? window.examEngine.questions : []);
      const orderedCurrent = (window.examEngine && typeof window.examEngine.ensureQuestionsSortOrder === 'function')
        ? window.examEngine.ensureQuestionsSortOrder(rawCurrent, { preserveExisting: true })
        : [...rawCurrent];

      const backupQuestions = Array.isArray(d.cbt_questions) ? d.cbt_questions : [];
      const backupKeyVaultDonors = this._extractKeyDonorsFromVaultPayload(d.cbt_question_keys);
      const vault = typeof decodeCbtOfflineVault === 'function' ? decodeCbtOfflineVault() : null;
      const vaultQuestions = vault && Array.isArray(vault.questions) ? vault.questions : [];

      let backupKeyedCount = 0;
      const backupKeyVaultMap = new Map(backupKeyVaultDonors.map(kv => [String(kv.id), kv]));
      const enrichedBackupQuestions = backupQuestions.map(bq => {
        if (!bq || bq.id === undefined || bq.id === null) return bq;
        let resolvedBq = bq;
        if (!this.isPassageItem(bq) && !this._hasQuestionKeyMaterial(bq)) {
          const kvDonor = backupKeyVaultMap.get(String(bq.id));
          if (kvDonor) {
            const p = this._patchQuestionKeysFromDonor(bq, kvDonor, null);
            if (p.changed) resolvedBq = p.patched;
          }
        }
        if (!this.isPassageItem(resolvedBq) && this._hasQuestionKeyMaterial(resolvedBq)) {
          backupKeyedCount++;
        }
        return resolvedBq;
      });

      const nowIso = new Date().toISOString();
      const donorPool = [...enrichedBackupQuestions, ...backupKeyVaultDonors, ...vaultQuestions];
      const remapRes = this.migrateAndRemapQuestionKeys(orderedCurrent, donorPool, { nowIso });
      const mergedList = remapRes.list;
      const changedQuestions = [...remapRes.stats.changedQuestions];
      const restoredKeysCount = remapRes.stats.totalRemapped;
      const remappedBreakdown = {
        byId: remapRes.stats.byId,
        byText: remapRes.stats.byText,
        byOptions: remapRes.stats.byOptions,
        byIndexShift: remapRes.stats.byIndexShift
      };

      const buildTextKey = (q) => {
        if (!q || typeof q !== 'object') return '';
        const qt = this._normalizeKeyMatchText(q.question);
        if (qt.length < 6) return '';
        return `${String(q.subject || 'umum').trim().toLowerCase()}__${String(q.type || 'single').trim().toLowerCase()}__${qt}`;
      };

      const currentTextSet = new Set();
      mergedList.forEach(cq => {
        const tk = buildTextKey(cq);
        if (tk) currentTextSet.add(tk);
      });

      const mergedIdSet = new Set(mergedList.map(q => String(q.id)));
      let nextOrder = this._getNextQuestionSortOrder(mergedList);
      let addedOldQuestionsCount = 0;

      const orderedBackup = (window.examEngine && typeof window.examEngine.sortQuestionsByOrder === 'function')
        ? window.examEngine.sortQuestionsByOrder(enrichedBackupQuestions)
        : enrichedBackupQuestions;

      orderedBackup.forEach(bq => {
        if (!bq || bq.id === undefined || bq.id === null) return;
        const sid = String(bq.id);
        if (mergedIdSet.has(sid)) return;
        const tk = buildTextKey(bq);
        if (tk && currentTextSet.has(tk)) return;
        const added = {
          ...bq,
          sortOrder: nextOrder++,
          updatedAt: bq.updatedAt || nowIso
        };
        mergedIdSet.add(sid);
        if (tk) currentTextSet.add(tk);
        mergedList.push(added);
        changedQuestions.push(added);
        addedOldQuestionsCount++;
      });

      // Gabungkan guru & siswa yang belum ada tanpa menghapus data saat ini
      let addedTeachersCount = 0;
      if (Array.isArray(d.cbt_teachers_list) && d.cbt_teachers_list.length > 0) {
        const curTeacherKeys = new Set(this.teachers.map(t => String(t.nip || t.id || '').trim().toLowerCase()).filter(Boolean));
        const missingTeachers = d.cbt_teachers_list.filter(t => {
          const k = String(t && (t.nip || t.id) || '').trim().toLowerCase();
          return k && !curTeacherKeys.has(k);
        });
        if (missingTeachers.length > 0) {
          this.saveTeachers([...this.teachers, ...missingTeachers], true);
          addedTeachersCount = missingTeachers.length;
        }
      }

      let addedStudentsCount = 0;
      if (Array.isArray(d.cbt_students_list) && d.cbt_students_list.length > 0 && window.studentManager) {
        const curStudents = window.studentManager.getAllStudents();
        const curNisn = new Set(curStudents.map(s => String(s && s.nisn || '').trim().toUpperCase()).filter(Boolean));
        const missingStudents = d.cbt_students_list.filter(s => {
          const n = String(s && s.nisn || '').trim().toUpperCase();
          return n && !curNisn.has(n);
        });
        if (missingStudents.length > 0) {
          window.studentManager.saveStudents([...curStudents, ...missingStudents], true);
          addedStudentsCount = missingStudents.length;
        }
      }

      let finalMerged = mergedList;
      let localQuestionsPersisted = true;
      if (window.examEngine) {
        if (typeof window.examEngine.ensureQuestionsSortOrder === 'function') {
          finalMerged = window.examEngine.ensureQuestionsSortOrder(finalMerged, { preserveExisting: true });
        }
        if (typeof window.examEngine.sortQuestionsByOrder === 'function') {
          finalMerged = window.examEngine.sortQuestionsByOrder(finalMerged);
        }
        if (typeof window.examEngine.bindImplicitPassagesInOrder === 'function') {
          const bound = window.examEngine.bindImplicitPassagesInOrder(finalMerged);
          if (bound && Array.isArray(bound.list)) {
            finalMerged = bound.list;
          }
        }
        window.examEngine.saveQuestions(finalMerged, true);
        localQuestionsPersisted = window.examEngine.lastQuestionsPersistOk !== false;
        if (changedQuestions.length > 0 && typeof window !== 'undefined' && window.supabaseSync) {
          if (typeof window.supabaseSync.markQuestionsPendingUpsert === 'function') {
            window.supabaseSync.markQuestionsPendingUpsert(changedQuestions);
          }
        }
      }

      this.persistOfflineVaultSnapshot();
      const activeMissingKeys = this._countMissingKeysQuestions(finalMerged);
      return {
        success: true,
        preservedCurrentCount: orderedCurrent.length,
        backupQuestionsCount: backupQuestions.length,
        backupKeyedCount,
        restoredKeysCount,
        remappedBreakdown,
        addedOldQuestionsCount,
        addedTeachersCount,
        addedStudentsCount,
        totalQuestionsCount: finalMerged.length,
        changedQuestions,
        activeMissingKeys,
        localQuestionsPersisted
      };
    } catch (err) {
      return { success: false, message: "Gagal membaca file backup: " + err.message };
    }
  }

  async syncRestoredBackupToCloud(questionsOverride = null) {
    if (typeof window === 'undefined' || !window.supabaseSync || !window.supabaseSync.isCloudConfigured()) {
      return {
        cloudConnected: false,
        schoolDataSyncedCount: 0,
        questionsSynced: false,
        syncedQuestionsCount: 0,
        message: 'Cloud belum terhubung saat pemulihan.'
      };
    }

    const sync = window.supabaseSync;
    const orderedEntries = [
      ['cbt_teachers_list', this.teachers],
      ['cbt_students_list', window.studentManager ? window.studentManager.getAllStudents() : null],
      ['cbt_school_config', this.getSchoolConfig()],
      ['cbt_config', window.examEngine ? window.examEngine.config : null],
      ['cbt_exam_schedules', this.schedules]
    ].filter(([, val]) => val !== null && val !== undefined);

    let schoolDataSyncedCount = 0;
    for (const [k, v] of orderedEntries) {
      try {
        const res = await sync.pushStateKey(k, v);
        if (res && res.success) schoolDataSyncedCount++;
      } catch (e) {}
    }

    const qs = Array.isArray(questionsOverride)
      ? questionsOverride
      : (window.examEngine && Array.isArray(window.examEngine.questions) ? window.examEngine.questions : []);

    let questionsSynced = qs.length === 0;
    let syncedQuestionsCount = 0;
    let errMsg = '';

    if (qs.length > 0 && typeof sync.replaceAllQuestionRows === 'function') {
      const qRes = await sync.replaceAllQuestionRows(qs);
      questionsSynced = Boolean(qRes && qRes.success && qRes.count === qs.length);
      syncedQuestionsCount = qRes && typeof qRes.count === 'number' ? qRes.count : 0;
      if (!questionsSynced && qRes && qRes.message) {
        errMsg = qRes.message;
      }
    }

    return {
      cloudConnected: true,
      schoolDataSyncedCount,
      questionsSynced,
      syncedQuestionsCount,
      message: errMsg
    };
  }

  // ===================== EKSPOR NASKAH SOAL (SESUAI TEMPLATE PDF + SOAL BERGAMBAR) =====================
  getPrintStampText() {
    const now = new Date();
    const months = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
    try {
      const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Asia/Jakarta',
        day: 'numeric',
        month: 'numeric',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false
      }).formatToParts(now);
      const getP = (t) => (parts.find(p => p.type === t) || {}).value || '';
      const d = parseInt(getP('day'), 10);
      const m = parseInt(getP('month'), 10) - 1;
      const y = getP('year');
      const hh = getP('hour').padStart(2, '0');
      const mm = getP('minute').padStart(2, '0');
      if (d && m >= 0 && m <= 11 && y) {
        return `Dokumen ini dicetak secara otomatis melalui sistem aplikasi CBT - Computer Based Test. pada ${d} ${months[m]} ${y} pukul ${hh}:${mm} WIB.`;
      }
    } catch (e) {}
    const d = now.getDate();
    const m = months[now.getMonth()];
    const y = now.getFullYear();
    const hh = String(now.getHours()).padStart(2, '0');
    const mm = String(now.getMinutes()).padStart(2, '0');
    return `Dokumen ini dicetak secara otomatis melalui sistem aplikasi CBT - Computer Based Test. pada ${d} ${m} ${y} pukul ${hh}:${mm} WIB.`;
  }

  getPrintFooterNoteHtml(extraStyle = '') {
    return `<div class="cbt-print-footer-note" style="margin-top:10px; padding-top:4px; border-top:0.5px solid #cbd5e1; font-size:8.5px; color:#1d4ed8; font-style:italic; text-align:center; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; ${extraStyle}">${this.escapePrintHtml(this.getPrintStampText())}</div>`;
  }

  escapePrintHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  renderQuestionTableHtml(tableData, isPrint = false, extraClass = '', fontSizePt = 11) {
    if (!tableData || typeof tableData !== 'object') return '';
    const headers = Array.isArray(tableData.headers) ? tableData.headers : [];
    const rows = Array.isArray(tableData.rows) ? tableData.rows : [];
    if (headers.length === 0 && rows.length === 0) return '';

    const colCount = Math.max(headers.length, ...rows.map(r => (Array.isArray(r) ? r.length : 0)), 1);
    const padRow = (arr) => Array.from({ length: colCount }, (_, idx) => (arr && arr[idx] !== undefined ? String(arr[idx]) : ''));
    const tblPt = Math.max(10, (Number(fontSizePt) || 11) - 0.5);

    if (isPrint) {
      const theadHtml = headers.some(h => String(h || '').trim() !== '')
        ? `<thead class="cbt-rich-table-print"><tr>${padRow(headers).map(h => `<th style="border:1px solid #000000; padding:3px 5px; font-size:${tblPt}pt; font-weight:bold; text-align:left; background:#ffffff; background-color:#ffffff; color:#000000; word-break:normal; overflow-wrap:break-word;">${this._formatPrintInlineHtml(h)}</th>`).join('')}</tr></thead>`
        : '';
      const tbodyHtml = rows.map(r => `<tr>${padRow(r).map(c => `<td style="border:1px solid #000000; padding:3px 5px; font-size:${tblPt}pt; line-height:1.3; text-align:left; vertical-align:top; background:#ffffff; background-color:#ffffff; color:#000000; word-break:normal; overflow-wrap:break-word;">${this._formatPrintInlineHtml(c)}</td>`).join('')}</tr>`).join('');
      return `
        <div style="margin:4px 0 6px 0; background:#ffffff;">
          <table class="cbt-question-table cbt-rich-table-print" style="width:100%; border-collapse:collapse; border:1px solid #000000; table-layout:fixed; background:#ffffff; background-color:#ffffff;">
            ${theadHtml}
            <tbody>${tbodyHtml}</tbody>
          </table>
        </div>
      `;
    }

    const theadHtml = headers.some(h => String(h || '').trim() !== '')
      ? `<thead><tr>${padRow(headers).map(h => `<th>${this.escapePrintHtml(h)}</th>`).join('')}</tr></thead>`
      : '';
    const tbodyHtml = rows.map(r => `<tr>${padRow(r).map(c => `<td>${this.escapePrintHtml(c)}</td>`).join('')}</tr>`).join('');
    return `
      <div class="cbt-rich-table-wrap ${extraClass}">
        <table class="cbt-rich-table cbt-question-table">
          ${theadHtml}
          <tbody>${tbodyHtml}</tbody>
        </table>
      </div>
    `;
  }

  renderChartSvgHtml(chartData, opts = {}) {
    if (!chartData || typeof chartData !== 'object' || !Array.isArray(chartData.nodes) || chartData.nodes.length === 0) return '';
    const isPrint = Boolean(opts.isPrint);
    const compact = Boolean(opts.compact);
    const layout = ['vertical', 'horizontal', 'hierarchy'].includes(String(chartData.layout || '').toLowerCase())
      ? String(chartData.layout).toLowerCase()
      : 'vertical';
    const title = String(chartData.title || '').trim();
    const nodes = chartData.nodes.filter(n => n && (String(n.label || '').trim() || String(n.sublabel || '').trim()));
    if (nodes.length === 0) return '';

    const tonePalette = {
      blue: { fill: '#eff6ff', stroke: '#2563eb', text: '#1e3a8a', sub: '#3b82f6' },
      emerald: { fill: '#ecfdf5', stroke: '#059669', text: '#065f46', sub: '#10b981' },
      amber: { fill: '#fffbeb', stroke: '#d97706', text: '#92400e', sub: '#b45309' },
      rose: { fill: '#fff1f2', stroke: '#e11d48', text: '#881337', sub: '#be123c' },
      violet: { fill: '#f5f3ff', stroke: '#7c3aed', text: '#4c1d95', sub: '#6d28d9' },
      slate: { fill: '#f8fafc', stroke: '#475569', text: '#0f172a', sub: '#475569' }
    };

    const wrapLines = (txt, maxChars = 22) => {
      const words = String(txt || '').trim().split(/\s+/).filter(Boolean);
      if (words.length === 0) return [];
      const lines = [];
      let cur = '';
      words.forEach(w => {
        if ((cur + ' ' + w).trim().length <= maxChars) {
          cur = (cur + ' ' + w).trim();
        } else {
          if (cur) lines.push(cur);
          cur = w;
        }
      });
      if (cur) lines.push(cur);
      return lines.slice(0, 3);
    };

    const titleOffsetY = title ? 26 : 8;
    let svgW = 460;
    let svgH = 220;
    const boxes = [];
    const edges = [];

    if (layout === 'vertical') {
      const boxW = compact ? 220 : 280;
      const boxH = compact ? 46 : 54;
      const gapY = compact ? 22 : 28;
      svgW = boxW + 40;
      const centerX = svgW / 2;
      nodes.forEach((n, idx) => {
        const x = centerX - boxW / 2;
        const y = titleOffsetY + idx * (boxH + gapY);
        boxes.push({ node: n, x, y, w: boxW, h: boxH });
        if (idx > 0) {
          edges.push({ x1: centerX, y1: y - gapY, x2: centerX, y2: y });
        }
      });
      svgH = titleOffsetY + nodes.length * boxH + Math.max(0, nodes.length - 1) * gapY + 14;
    } else if (layout === 'horizontal') {
      const boxW = compact ? 115 : Math.max(115, Math.min(155, Math.floor(540 / Math.max(1, nodes.length))));
      const boxH = compact ? 54 : 62;
      const gapX = compact ? 22 : 28;
      svgW = 24 + nodes.length * boxW + Math.max(0, nodes.length - 1) * gapX;
      svgH = titleOffsetY + boxH + 20;
      nodes.forEach((n, idx) => {
        const x = 12 + idx * (boxW + gapX);
        const y = titleOffsetY + 6;
        boxes.push({ node: n, x, y, w: boxW, h: boxH });
        if (idx > 0) {
          edges.push({ x1: x - gapX, y1: y + boxH / 2, x2: x, y2: y + boxH / 2 });
        }
      });
    } else {
      // Hierarchy / Pohon
      const idSet = new Set(nodes.map(n => String(n.id)));
      const roots = nodes.filter((n, idx) => idx === 0 || !n.parentId || !idSet.has(String(n.parentId)));
      const rootNode = roots[0] || nodes[0];
      const depthMap = new Map([[String(rootNode.id), 0]]);
      let changed = true;
      let guard = 0;
      while (changed && guard < nodes.length + 2) {
        changed = false;
        guard += 1;
        nodes.forEach(n => {
          const nid = String(n.id);
          if (depthMap.has(nid)) return;
          const pid = String(n.parentId || '');
          if (pid && depthMap.has(pid)) {
            depthMap.set(nid, depthMap.get(pid) + 1);
            changed = true;
          }
        });
      }
      nodes.forEach(n => {
        if (!depthMap.has(String(n.id))) depthMap.set(String(n.id), n === rootNode ? 0 : 1);
      });

      const levels = new Map();
      nodes.forEach(n => {
        const lv = depthMap.get(String(n.id)) || 0;
        if (!levels.has(lv)) levels.set(lv, []);
        levels.get(lv).push(n);
      });
      const sortedLvKeys = Array.from(levels.keys()).sort((a, b) => a - b);
      const maxCols = Math.max(...sortedLvKeys.map(k => levels.get(k).length), 1);
      const boxW = compact ? 124 : 150;
      const boxH = compact ? 48 : 56;
      const gapX = 18;
      const gapY = 30;
      svgW = Math.max(340, 24 + maxCols * boxW + Math.max(0, maxCols - 1) * gapX);
      svgH = titleOffsetY + sortedLvKeys.length * boxH + Math.max(0, sortedLvKeys.length - 1) * gapY + 18;

      const posById = new Map();
      sortedLvKeys.forEach((lvKey, rowIdx) => {
        const lvNodes = levels.get(lvKey);
        const totalRowW = lvNodes.length * boxW + Math.max(0, lvNodes.length - 1) * gapX;
        const startX = (svgW - totalRowW) / 2;
        const y = titleOffsetY + rowIdx * (boxH + gapY);
        lvNodes.forEach((n, colIdx) => {
          const x = startX + colIdx * (boxW + gapX);
          const box = { node: n, x, y, w: boxW, h: boxH };
          boxes.push(box);
          posById.set(String(n.id), box);
        });
      });

      nodes.forEach(n => {
        if (String(n.id) === String(rootNode.id)) return;
        const childBox = posById.get(String(n.id));
        const parentBox = posById.get(String(n.parentId || '')) || posById.get(String(rootNode.id));
        if (childBox && parentBox && childBox !== parentBox) {
          edges.push({
            x1: parentBox.x + parentBox.w / 2,
            y1: parentBox.y + parentBox.h,
            x2: childBox.x + childBox.w / 2,
            y2: childBox.y,
            elbow: true
          });
        }
      });
    }

    const markerId = `cbtArrow_${Math.random().toString(36).slice(2, 8)}`;
    const edgePaths = edges.map(e => {
      if (e.elbow) {
        const midY = (e.y1 + e.y2) / 2;
        return `<path d="M ${e.x1} ${e.y1} L ${e.x1} ${midY} L ${e.x2} ${midY} L ${e.x2} ${e.y2 - 3}" fill="none" stroke="${isPrint ? '#1e293b' : '#64748b'}" stroke-width="1.8" marker-end="url(#${markerId})" />`;
      }
      return `<line x1="${e.x1}" y1="${e.y1}" x2="${e.x2}" y2="${e.y2}" stroke="${isPrint ? '#1e293b' : '#64748b'}" stroke-width="1.8" marker-end="url(#${markerId})" />`;
    }).join('');

    const boxesMarkup = boxes.map(b => {
      const pal = isPrint
        ? { fill: '#ffffff', stroke: '#0f172a', text: '#000000', sub: '#334155' }
        : (tonePalette[b.node.tone] || tonePalette.blue);
      const labelLines = wrapLines(b.node.label, layout === 'horizontal' ? 16 : 24);
      const subLines = wrapLines(b.node.sublabel, layout === 'horizontal' ? 18 : 26);
      const allLineCount = labelLines.length + subLines.length;
      const startTextY = b.y + (b.h / 2) - ((allLineCount - 1) * 6.5) + 3;
      let cursorY = startTextY;
      const labelSvg = labelLines.map(line => {
        const el = `<text x="${b.x + b.w / 2}" y="${cursorY}" text-anchor="middle" font-family="sans-serif" font-size="${compact ? 10.5 : 11.5}" font-weight="700" fill="${pal.text}">${this.escapePrintHtml(line)}</text>`;
        cursorY += 13;
        return el;
      }).join('');
      const subSvg = subLines.map(line => {
        const el = `<text x="${b.x + b.w / 2}" y="${cursorY}" text-anchor="middle" font-family="sans-serif" font-size="${compact ? 9 : 9.5}" font-weight="500" fill="${pal.sub}">${this.escapePrintHtml(line)}</text>`;
        cursorY += 11.5;
        return el;
      }).join('');

      return `
        <g>
          <rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="8" ry="8" fill="${pal.fill}" stroke="${pal.stroke}" stroke-width="1.6" />
          ${labelSvg}
          ${subSvg}
        </g>
      `;
    }).join('');

    const titleSvg = title
      ? `<text x="${svgW / 2}" y="16" text-anchor="middle" font-family="sans-serif" font-size="11.5" font-weight="800" fill="${isPrint ? '#000000' : '#0f172a'}">${this.escapePrintHtml(title)}</text>`
      : '';

    const svgMarkup = `
      <svg class="cbt-chart-svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${svgW} ${svgH}" width="${svgW}" height="${svgH}" style="max-width:100%; height:auto; display:block; margin:0 auto; background:#ffffff;">
        <defs>
          <marker id="${markerId}" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
            <path d="M0,1 L7,4 L0,7 Z" fill="${isPrint ? '#1e293b' : '#64748b'}" />
          </marker>
        </defs>
        ${titleSvg}
        ${edgePaths}
        ${boxesMarkup}
      </svg>
    `;

    if (isPrint) {
      return `<div style="margin:5px 0 6px 0; padding:4px; border:1px solid #cbd5e1; border-radius:4px; background:#ffffff; text-align:center;">${svgMarkup}</div>`;
    }
    return `<div class="cbt-bagan-wrap">${svgMarkup}</div>`;
  }

  _cleanPrintText(raw, keepParagraphGaps = false) {
    let text = String(raw || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    text = text.replace(/[ \t]+\n/g, '\n').replace(/\n[ \t]+/g, '\n');
    if (keepParagraphGaps) {
      text = text.replace(/\n{2,}/g, '\n');
    } else {
      text = text.replace(/\n{2,}/g, '\n');
    }
    return text.trim();
  }

  _buildPassageParagraphList(rawText) {
    const cleaned = this._cleanPrintText(rawText, true);
    if (!cleaned) return [];
    return cleaned.split('\n').map(l => l.trim()).filter(Boolean);
  }

  renderPassageStimulusHtml(q, rangeLabel = '', isPrint = false, opts = {}) {
    if (!q || (!q.passageText && !q.passageTable && !q.passageChart && !q.passageTitle && !q.passageImage)) return '';
    const titleStr = String(q.passageTitle || '').trim();
    const rawRange = String(rangeLabel || '').trim();
    const printHeaderNote = rawRange
      ? `Wacana untuk soal ${rawRange}.`
      : 'Wacana untuk soal berikut.';
    const screenHeaderNote = rawRange
      ? `Wacana untuk soal ${rawRange}`
      : 'Wacana / Stimulus Kelompok Soal';

    const skipHeader = Boolean(opts && opts.skipHeader);
    const customParagraphs = Array.isArray(opts && opts.customParagraphs) ? opts.customParagraphs : null;
    const includeExtras = !opts || opts.includeExtras !== false;
    const fontPt = Number(opts && opts.fontSizePt) === 11 ? 11 : 12;

    const formatPrintParagraphs = (lines) => {
      if (!lines || lines.length === 0) return '';
      return lines.map(line => {
        const isShortLine = String(line || '').trim().length < 62;
        return `<p${isShortLine ? '' : ' align="justify"'} class="${isShortLine ? '' : 'naskah-justify'}" style="margin:0 0 3px 0; ${isShortLine ? 'text-align:left;' : 'text-indent:16px; text-align:justify; text-justify:inter-word;'} line-height:1.3; font-size:${fontPt}pt; word-break:normal; overflow-wrap:break-word;">${this._formatPrintInlineHtml(line)}</p>`;
      }).join('');
    };

    const printLines = customParagraphs !== null ? customParagraphs : this._buildPassageParagraphList(q.passageText || '');
    const textHtml = isPrint
      ? (printLines.length > 0 ? formatPrintParagraphs(printLines) : '')
      : (q.passageText ? `<div style="white-space:pre-line; line-height:1.48; font-size:13px;">${this.escapePrintHtml(q.passageText)}</div>` : '');
    const imgHtml = (includeExtras && q.passageImage)
      ? (isPrint
        ? `<div style="margin:4px 0 5px 0; text-align:center;"><img src="${q.passageImage}" alt="Gambar Wacana" style="max-width:100%; width:92%; max-height:260px; height:auto; object-fit:contain; display:block; margin:0 auto; border-radius:4px; background:#ffffff;"></div>`
        : `<div class="mt-2"><img src="${q.passageImage}" alt="Gambar Wacana" class="rounded-xl max-h-48 object-contain border border-slate-200 bg-white p-1"></div>`)
      : '';
    const tblHtml = (includeExtras && q.passageTable) ? this.renderQuestionTableHtml(q.passageTable, isPrint, '', fontPt) : '';
    const chartHtml = (includeExtras && q.passageChart) ? this.renderChartSvgHtml(q.passageChart, { isPrint, compact: isPrint }) : '';

    if (isPrint) {
      return `
        <div class="naskah-stimulus-box" style="margin:${skipHeader ? '0 0 4px 0' : '1px 0 5px 0'}; padding:1px 0; background:#ffffff;">
          ${!skipHeader ? `<div style="font-size:${fontPt}pt; line-height:1.3; font-weight:normal; margin-bottom:3px; text-align:left; word-break:normal; overflow-wrap:break-word;">${this._formatPrintInlineHtml(printHeaderNote)}</div>` : ''}
          ${(!skipHeader && titleStr) ? `<div style="font-weight:bold; font-size:${fontPt + 0.5}pt; line-height:1.28; text-align:center; margin:2px 0 4px 0;">${this._formatPrintInlineHtml(titleStr)}</div>` : ''}
          ${textHtml}
          ${imgHtml}
          ${tblHtml}
          ${chartHtml}
        </div>
      `;
    }

    return `
      <div class="cbt-wacana-card">
        <div class="flex flex-wrap items-center justify-between gap-2 mb-1.5">
          <span class="text-[11px] font-extrabold text-blue-700 dark:text-blue-300 uppercase tracking-wide">📖 ${this.escapePrintHtml(screenHeaderNote)}</span>
          ${titleStr ? `<span class="text-xs font-bold text-slate-800 dark:text-slate-100">${this.escapePrintHtml(titleStr)}</span>` : ''}
        </div>
        <div class="text-slate-800 dark:text-slate-100 space-y-2">
          ${textHtml}
          ${imgHtml}
          ${tblHtml}
          ${chartHtml}
        </div>
      </div>
    `;
  }

  estimateQuestionHeightPx(q, layoutCols = 2, fontSizePt = 12) {
    const fontPt = Number(fontSizePt) === 11 ? 11 : 12;
    const scale = fontPt / 11;
    const charsPerLine = Math.round((layoutCols === 2 ? 46 : 96) / (fontPt / 11));
    const lineH = Math.ceil(fontPt * 1.333 * 1.42);
    const text = String(q.question || '');
    const explicitLines = text.split(/\r?\n/);
    let stemLines = 0;
    explicitLines.forEach(line => {
      stemLines += Math.max(1, Math.ceil(line.length / Math.max(24, charsPerLine)));
    });

    let h = 14 + stemLines * lineH;
    if (q.image && String(q.image).trim() !== '') {
      h += layoutCols === 2 ? 215 : 275;
    }
    if (q.tableData && Array.isArray(q.tableData.rows)) {
      h += 30 + q.tableData.rows.length * Math.round(24 * scale);
    }
    if (q.chartData && Array.isArray(q.chartData.nodes)) {
      h += q.chartData.layout === 'horizontal' ? 115 : Math.max(125, q.chartData.nodes.length * 64);
    }

    const type = q.type || 'single';
    if (type === 'true_false') {
      const stmts = Array.isArray(q.statements) ? q.statements : [];
      h += 32 + stmts.length * Math.round(28 * scale);
    } else {
      const rawOpts = Array.isArray(q.options) ? q.options : [];
      const nonEmptyOpts = rawOpts.filter(opt => String(opt && opt.text ? opt.text : '').trim() !== '' || (q.optionTables && q.optionTables[opt?.key]));
      const opts = nonEmptyOpts.length > 0 ? nonEmptyOpts : rawOpts;
      const optCharsPerLine = Math.max(22, charsPerLine - 5);
      opts.forEach(opt => {
        const oLen = String(opt.text || '').length;
        h += Math.max(1, Math.ceil(oLen / optCharsPerLine)) * lineH + 3;
        const optTbl = q.optionTables && q.optionTables[String(opt.key || '').toUpperCase()];
        if (optTbl && Array.isArray(optTbl.rows)) {
          h += 26 + optTbl.rows.length * Math.round(22 * scale);
        }
      });
    }
    return Math.ceil(h + 10);
  }

  _formatPrintInlineHtml(rawText) {
    let escaped = this.escapePrintHtml(rawText);
    escaped = escaped.replace(/\*\*([^\n*](?:[^\n]*?[^\n*])?)\*\*/g, '<strong>$1</strong>');
    return escaped;
  }

  _formatJustifiedLinesHtml(cleanText, opts = {}) {
    const hasOverride = Array.isArray(opts && opts.linesOverride);
    const str = String(cleanText || '');
    if (!hasOverride && !str) return '';
    const allowJustify = !opts || opts.allowJustify !== false;
    const lines = hasOverride ? opts.linesOverride : str.split(/\r?\n/);
    if (!lines || lines.length === 0) return '';
    return lines.map((line) => {
      const trimmed = String(line || '').trim();
      if (!trimmed) {
        return `<div style="margin:0;">&nbsp;</div>`;
      }
      const isListOrShort = !allowJustify || trimmed.length < 62 || /^\s*(\d+[.)]|[-•*☐]|[a-d][.)])\s+/i.test(trimmed) || /^\*\*.+\*\*$/.test(trimmed);
      if (isListOrShort) {
        return `<div style="margin:0; text-align:left; word-break:normal; overflow-wrap:break-word;">${this._formatPrintInlineHtml(line)}</div>`;
      }
      return `<div align="justify" class="naskah-justify" style="margin:0; text-align:justify; text-justify:inter-word; word-break:normal; overflow-wrap:break-word;">${this._formatPrintInlineHtml(line)}</div>`;
    }).join('');
  }

  renderSingleQuestionPrintHtml(q, displayNumber, layoutCols = 2, fontSizePt = 12, partOpts = null) {
    const fontPt = Number(fontSizePt) === 11 ? 11 : 12;
    const tblPt = Math.max(10, fontPt - 1);
    const type = q.type || 'single';
    const numColW = fontPt >= 12 ? '25px' : '23px';
    const cleanedQuestion = this._cleanPrintText(q.question || '', false);

    if (partOpts && partOpts.mode === 'head') {
      const headLines = Array.isArray(partOpts.linesSlice) ? partOpts.linesSlice : [];
      const headTextHtml = this._formatJustifiedLinesHtml('', { linesOverride: headLines, allowJustify: true });
      const headNumCellText = partOpts.isContinuation ? '&nbsp;' : `${displayNumber}.`;
      return `
        <div class="naskah-soal-item-part" style="margin-bottom:2px; background:transparent;">
          <table class="naskah-clean-table cbt-question-table" style="width:100%; border-collapse:collapse; table-layout:fixed; background:transparent;">
            <tbody>
              <tr style="background:transparent;">
                <td style="width:${numColW}; vertical-align:top; font-size:${fontPt}pt; line-height:1.3; font-weight:normal; white-space:nowrap; background:transparent;">${headNumCellText}</td>
                <td style="vertical-align:top; font-size:${fontPt}pt; line-height:1.3; word-break:normal; overflow-wrap:break-word; background:transparent;">
                  ${headTextHtml}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      `;
    }

    const linesToRender = (partOpts && partOpts.mode === 'tail' && Array.isArray(partOpts.linesSlice))
      ? partOpts.linesSlice
      : cleanedQuestion.split(/\r?\n/);
    const qTextHtml = this._formatJustifiedLinesHtml('', { linesOverride: linesToRender, allowJustify: true });
    const imgMaxH = layoutCols === 2 ? '260px' : '320px';
    const imgWidthPct = layoutCols === 2 ? '92%' : '72%';
    const imgHtml = (q.image && String(q.image).trim() !== '')
      ? `<div style="margin:5px 0 6px 0; text-align:center;"><img src="${q.image}" alt="Gambar Soal ${displayNumber}" style="max-width:100%; width:${imgWidthPct}; max-height:${imgMaxH}; height:auto; object-fit:contain; display:block; margin:0 auto; border-radius:4px; background:#ffffff;"></div>`
      : '';
    const stemTableHtml = q.tableData ? this.renderQuestionTableHtml(q.tableData, true, '', fontPt) : '';
    const stemChartHtml = q.chartData ? this.renderChartSvgHtml(q.chartData, { isPrint: true, compact: layoutCols === 2 }) : '';

    let bodyHtml = '';
    if (type === 'true_false') {
      const stmts = Array.isArray(q.statements) ? q.statements : [];
      const rows = stmts.map((st, idx) => `
        <tr>
          <td style="border:1px solid #000000; padding:3px 5px; font-size:${tblPt}pt; line-height:1.3; text-align:left; word-break:normal; overflow-wrap:break-word; background:#ffffff;">${idx + 1}. ${this._formatPrintInlineHtml(this._cleanPrintText(st.text || '', false))}</td>
          <td style="border:1px solid #000000; padding:3px 4px; width:26px; text-align:center; font-size:${tblPt}pt; background:#ffffff;"></td>
          <td style="border:1px solid #000000; padding:3px 4px; width:26px; text-align:center; font-size:${tblPt}pt; background:#ffffff;"></td>
        </tr>
      `).join('');
      bodyHtml = `
        <div style="padding:3px 1px 4px 1px;">
          <table class="cbt-question-table" style="width:100%; border-collapse:collapse; border:1px solid #000000; table-layout:fixed; background:#ffffff; background-color:#ffffff;">
            <thead class="cbt-tf-print-thead">
              <tr style="background:#ffffff; background-color:#ffffff;">
                <th style="border:1px solid #000000; padding:3px 5px; font-size:${tblPt}pt; text-align:left; background:#ffffff; background-color:#ffffff; color:#000000;">Pernyataan</th>
                <th style="border:1px solid #000000; padding:3px 4px; width:26px; font-size:${tblPt}pt; text-align:center; background:#ffffff; background-color:#ffffff; color:#000000;">B</th>
                <th style="border:1px solid #000000; padding:3px 4px; width:26px; font-size:${tblPt}pt; text-align:center; background:#ffffff; background-color:#ffffff; color:#000000;">S</th>
              </tr>
            </thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
      `;
    } else {
      const rawOpts = (Array.isArray(q.options) ? q.options : []).filter(opt => opt && String(opt.key || '').trim().toUpperCase() !== 'E');
      const nonEmptyOpts = rawOpts.filter(opt => String(opt.text || '').trim() !== '' || (q.optionTables && q.optionTables[String(opt.key || '').toUpperCase()]));
      const opts = nonEmptyOpts.length > 0 ? nonEmptyOpts : rawOpts;
      const optBulletW = type === 'multiple' ? (fontPt >= 12 ? '32px' : '29px') : (fontPt >= 12 ? '21px' : '19px');
      const optRows = opts.map(opt => {
        const upKey = String(opt.key || 'A').toUpperCase();
        const lowerKey = upKey.toLowerCase();
        const bullet = type === 'multiple' ? `☐ ${lowerKey}.` : `${lowerKey}.`;
        const optTbl = q.optionTables && q.optionTables[upKey] ? this.renderQuestionTableHtml(q.optionTables[upKey], true, '', fontPt) : '';
        const cleanOptText = this._cleanPrintText(opt.text || '', false);
        const optHtml = cleanOptText ? this._formatJustifiedLinesHtml(cleanOptText, { allowJustify: false }) : '';
        return `
          <tr style="background:transparent;">
            <td style="width:${optBulletW}; vertical-align:top; font-size:${fontPt}pt; line-height:1.3; padding:1px 0; white-space:nowrap; background:transparent;">${bullet}</td>
            <td style="vertical-align:top; font-size:${fontPt}pt; line-height:1.3; padding:1px 0; text-align:left; word-break:normal; overflow-wrap:break-word; background:transparent;">
              ${optHtml}${optTbl}
            </td>
          </tr>
        `;
      }).join('');
      bodyHtml = `<table class="naskah-clean-table cbt-question-table" style="width:100%; border-collapse:collapse; table-layout:fixed; margin-top:1px; background:transparent;"><tbody>${optRows}</tbody></table>`;
    }

    const numCellText = (partOpts && partOpts.mode === 'tail') ? '&nbsp;' : `${displayNumber}.`;
    const hasHeavyMedia = Boolean((q.image && String(q.image).trim() !== '') || q.tableData || q.chartData);
    const keepClass = hasHeavyMedia ? 'naskah-soal-item-media' : 'naskah-soal-item';
    const keepStyle = hasHeavyMedia ? '' : 'break-inside:avoid; page-break-inside:avoid;';

    return `
      <div class="${keepClass}" style="margin-bottom:4px; padding-bottom:1px; ${keepStyle} background:transparent;">
        <table class="naskah-clean-table cbt-question-table" style="width:100%; border-collapse:collapse; table-layout:fixed; background:transparent;">
          <tbody>
            <tr style="${keepStyle} background:transparent;">
              <td style="width:${numColW}; vertical-align:top; font-size:${fontPt}pt; line-height:1.3; font-weight:normal; white-space:nowrap; background:transparent;">${numCellText}</td>
              <td style="vertical-align:top; font-size:${fontPt}pt; line-height:1.3; word-break:normal; overflow-wrap:break-word; background:transparent;">
                ${qTextHtml}
                ${imgHtml}${stemTableHtml}${stemChartHtml}
                <div style="margin-top:1px;">${bodyHtml}</div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    `;
  }

  buildExamPaperData(questionsList, options = {}) {
    const cfg = this.getSchoolConfig();
    const examCfg = window.examEngine ? window.examEngine.config : {};
    const layoutCols = parseInt(options.layoutCols, 10) === 1 ? 1 : 2;
    const fontPt = Number(options.fontSizePt) === 11 ? 11 : 12;
    const examTitle = String(options.examTitle || examCfg.examTitle || 'ASESMEN SUMATIF AKHIR SEMESTER (ASAS)').trim().toUpperCase();
    const semester = String(options.semester || 'SEMESTER GANJIL').trim().toUpperCase();
    const academicYear = String(options.academicYear || '2025/2026').trim().toUpperCase();
    const subjectName = String(options.subject || examCfg.subject || 'Semua Mata Pelajaran').trim();
    const className = (options.classLevel && options.classLevel !== 'ALL')
      ? options.classLevel
      : '..............................';
    const durationText = String(options.duration || `${examCfg.durationMinutes || 80} Menit`).trim();
    const dateText = String(options.dateText || '').trim() || '......................................';
    const includeAnswerKey = Boolean(options.includeAnswerKey);

    const customKopImg = options.kopSuratImage !== undefined ? options.kopSuratImage : (cfg.kopSuratImage || '');
    const logoHtml = cfg.logoLeft
      ? `<img src="${cfg.logoLeft}" alt="Logo Sekolah" style="width:68px; height:68px; object-fit:contain; display:block;">`
      : (cfg.logoRight
        ? `<img src="${cfg.logoRight}" alt="Logo Sekolah" style="width:68px; height:68px; object-fit:contain; display:block;">`
        : `<div style="width:62px; height:62px; border:1.5px solid #000; display:flex; align-items:center; justify-content:center; font-weight:bold; font-size:10px;">LOGO</div>`);

    const kopBannerHtml = (customKopImg && String(customKopImg).trim() !== '')
      ? `
        <!-- KOP SURAT GAMBAR UPLOAD RESMI -->
        <div style="width:100%; margin:0 0 4px 0; padding:0; text-align:center;">
          <img src="${customKopImg}" alt="Kop Surat Sekolah" style="width:100%; max-height:92px; height:auto; object-fit:contain; display:block; margin:0 auto;">
        </div>
      `
      : `
        <!-- KOP SURAT OTOMATIS -->
        <table class="naskah-clean-table" style="width:100%; border-collapse:collapse; margin:0 0 2px 0;">
          <tbody>
            <tr>
              <td style="width:74px; vertical-align:middle; text-align:left; padding-bottom:4px;">
                ${logoHtml}
              </td>
              <td style="vertical-align:middle; text-align:center; padding-bottom:4px; padding-right:20px;">
                <div style="font-size:12.5px; font-weight:normal; letter-spacing:0.4px; text-transform:uppercase; line-height:1.18;">${this.escapePrintHtml(cfg.schoolSubtitle || 'PEMERINTAH KABUPATEN CIANJUR')}</div>
                <div style="font-size:17.5px; font-weight:bold; letter-spacing:0.6px; text-transform:uppercase; line-height:1.2; margin-top:1px;">${this.escapePrintHtml(cfg.schoolName || 'SMP NEGERI 2 PACET')}</div>
                <div style="font-size:10px; line-height:1.24; margin-top:1px;">${this.escapePrintHtml(cfg.schoolAddress || '')}</div>
              </td>
            </tr>
          </tbody>
        </table>
        <div style="border-top:2.5px solid #000000; border-bottom:1px solid #000000; height:2px; margin-bottom:4px;"></div>
      `;

    const kopAndMetaHtml = `
      ${kopBannerHtml}

      <!-- JUDUL UJIAN -->
      <div style="text-align:center; font-weight:bold; font-size:${fontPt + 1}pt; line-height:1.28; text-transform:uppercase; margin-bottom:4px;">
        <div>${this.escapePrintHtml(examTitle)}</div>
        <div>${this.escapePrintHtml(semester)}</div>
        <div>TAHUN PELAJARAN ${this.escapePrintHtml(academicYear)}</div>
      </div>

      <!-- IDENTITAS MAPEL & PESERTA -->
      <div style="border-top:1.5px solid #000000; border-bottom:1.5px solid #000000; padding:4px 2px; margin-bottom:5px;">
        <table class="naskah-clean-table" style="width:100%; border-collapse:collapse; font-size:${fontPt}pt; line-height:1.34;">
          <tbody>
            <tr>
              <td style="width:20%; vertical-align:top; white-space:nowrap;">Mata Pelajaran</td>
              <td style="width:39%; vertical-align:top;">: ${this.escapePrintHtml(subjectName)}</td>
              <td style="width:11%; vertical-align:top; white-space:nowrap;">Kelas</td>
              <td style="width:30%; vertical-align:top;">: ${this.escapePrintHtml(className)}</td>
            </tr>
            <tr>
              <td style="vertical-align:top; white-space:nowrap;">Nama Lengkap</td>
              <td style="vertical-align:top;">: ......................................</td>
              <td style="vertical-align:top; white-space:nowrap;">Waktu</td>
              <td style="vertical-align:top;">: ${this.escapePrintHtml(durationText)}</td>
            </tr>
            <tr>
              <td style="vertical-align:top; white-space:nowrap;">Hari/Tanggal</td>
              <td colspan="3" style="vertical-align:top;">: ${this.escapePrintHtml(dateText)}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <!-- PETUNJUK UMUM -->
      <div class="naskah-justify" style="font-size:${fontPt}pt; line-height:1.3; padding-bottom:4px; border-bottom:1.5px solid #000000; margin-bottom:6px; text-align:justify; text-justify:inter-word;">
        <div style="font-weight:bold; margin-bottom:1px; text-align:left;">Petunjuk Umum</div>
        <div align="justify" style="text-align:justify; text-justify:inter-word;">1. Berdoalah sebelum mengerjakan</div>
        <div align="justify" style="text-align:justify; text-justify:inter-word;">2. Bacalah soal dengan baik dan teliti</div>
        <div align="justify" style="text-align:justify; text-justify:inter-word;">3. Kerjakan dengan jujur, dan dilarang bekerjasama karena Allah Maha Mengetahui</div>
        <div align="justify" style="text-align:justify; text-justify:inter-word;">4. Periksa kembali jawaban sebelum diserahkan kepada pengawas</div>
      </div>
    `;

    const rawList = Array.isArray(questionsList) ? questionsList : [];
    const resolvedQuestions = (window.examEngine && typeof window.examEngine.resolvePassagesIntoQuestions === 'function')
      ? window.examEngine.resolvePassagesIntoQuestions(rawList, { keepUnattachedPassages: true })
      : rawList;

    const orphanPassages = resolvedQuestions.filter(q => this.isPassageItem(q));
    const singleQs = resolvedQuestions.filter(q => !this.isPassageItem(q) && (q.type || 'single') === 'single');
    const multiQs = resolvedQuestions.filter(q => !this.isPassageItem(q) && q.type === 'multiple');
    const tfQs = resolvedQuestions.filter(q => !this.isPassageItem(q) && q.type === 'true_false');
    const allScorableInOrder = [...singleQs, ...multiQs, ...tfQs];

    const blocks = [];
    let numCounter = 1;
    const emittedPassages = new Set();

    const buildStimulusBlocksForQuestion = (q) => {
      const gid = q && q.passageGroupId ? String(q.passageGroupId).trim() : '';
      if (!gid || emittedPassages.has(gid) || !(q.passageText || q.passageTable || q.passageChart || q.passageTitle || q.passageImage)) {
        return [];
      }
      emittedPassages.add(gid);
      const groupMembers = allScorableInOrder.filter(item => String(item.passageGroupId || '').trim() === gid);
      const spanLen = Math.max(1, groupMembers.length);
      const endNum = numCounter + spanLen - 1;
      const rangeLabel = spanLen > 1 ? `nomor ${numCounter} sampai dengan nomor ${endNum}` : `nomor ${numCounter}`;

      const paragraphs = this._buildPassageParagraphList(q.passageText || '');
      const hasExtras = Boolean(q.passageImage || q.passageTable || q.passageChart);
      const charsPerLine = Math.round((layoutCols === 2 ? 42 : 88) / (fontPt / 11));
      const estLinePx = Math.ceil(fontPt * 1.333 * 1.42);

      // Jika wacana memiliki lebih dari 1 paragraf, pecah per paragraf agar mengalir rapi di kolom tanpa meninggalkan space kosong besar
      if (paragraphs.length > 1) {
        const result = [];
        const firstP = paragraphs[0];
        result.push({
          isHeading: true,
          height: 44 + Math.ceil(firstP.length / charsPerLine) * estLinePx,
          html: this.renderPassageStimulusHtml(q, rangeLabel, true, {
            skipHeader: false,
            customParagraphs: [firstP],
            includeExtras: false,
            fontSizePt: fontPt
          })
        });
        for (let pi = 1; pi < paragraphs.length; pi++) {
          const isLastP = pi === paragraphs.length - 1;
          result.push({
            isHeading: false,
            height: 10 + Math.ceil(paragraphs[pi].length / charsPerLine) * estLinePx + (isLastP && hasExtras ? ((q.passageTable ? 90 : 0) + (q.passageChart ? 130 : 0) + (q.passageImage ? 150 : 0)) : 0),
            html: this.renderPassageStimulusHtml(q, rangeLabel, true, {
              skipHeader: true,
              customParagraphs: [paragraphs[pi]],
              includeExtras: isLastP,
              fontSizePt: fontPt
            })
          });
        }
        return result;
      }

      const stimHtml = this.renderPassageStimulusHtml(q, rangeLabel, true, { fontSizePt: fontPt });
      const estH = 44 + Math.ceil(String(q.passageText || '').length / charsPerLine) * estLinePx + (q.passageTable ? 90 : 0) + (q.passageChart ? 130 : 0) + (q.passageImage ? 150 : 0);
      return [{
        isHeading: estH <= 210,
        height: estH,
        html: stimHtml
      }];
    };

    const pushSectionQuestions = (sectionQs, getKeyText, skipFirstStimulus = false) => {
      sectionQs.forEach((q, localIdx) => {
        if (!(skipFirstStimulus && localIdx === 0)) {
          const stimBlocks = buildStimulusBlocksForQuestion(q);
          stimBlocks.forEach(sb => blocks.push(sb));
        }
        const cleanedQ = this._cleanPrintText(q.question || '', false);
        const stemLines = cleanedQ ? cleanedQ.split(/\r?\n/) : [];
        blocks.push({
          isHeading: false,
          height: this.estimateQuestionHeightPx(q, layoutCols, fontPt),
          html: this.renderSingleQuestionPrintHtml(q, numCounter, layoutCols, fontPt),
          questionObj: q,
          displayNumber: numCounter,
          stemLines,
          answerKeyNum: numCounter,
          answerKeyText: getKeyText(q, localIdx)
        });
        numCounter += 1;
      });
    };

    if (singleQs.length > 0) {
      const firstStimBlocks = buildStimulusBlocksForQuestion(singleQs[0]);
      firstStimBlocks.forEach(sb => blocks.push(sb));
      blocks.push({
        isHeading: true,
        height: 44,
        html: `
          <div style="margin:2px 0 6px 0; break-after:avoid; page-break-after:avoid;">
            <div style="font-weight:bold; font-size:${fontPt + 0.5}pt;">I. PILIHAN GANDA</div>
            <div align="justify" class="naskah-justify" style="font-size:${fontPt}pt; margin-top:2px; text-align:justify; text-justify:inter-word;">Pilihlah salah satu jawaban yang tepat dari huruf a, b, c, dan d!</div>
          </div>
        `
      });
      pushSectionQuestions(singleQs, (q) => q.correctAnswer || '-', firstStimBlocks.length > 0);
    }

    if (multiQs.length > 0) {
      const roman = singleQs.length > 0 ? 'II' : 'I';
      const firstMultiStims = singleQs.length === 0 ? buildStimulusBlocksForQuestion(multiQs[0]) : [];
      firstMultiStims.forEach(sb => blocks.push(sb));
      blocks.push({
        isHeading: true,
        height: 36,
        html: `<div align="justify" class="naskah-justify" style="font-weight:bold; font-size:${fontPt + 0.5}pt; margin:6px 0 5px 0; text-align:justify; text-justify:inter-word; break-after:avoid; page-break-after:avoid;">${roman}. PILIHAN GANDA KOMPLEKS (Pilihlah lebih dari satu jawaban yang benar!)</div>`
      });
      pushSectionQuestions(multiQs, (q) => {
        const rawAns = Array.isArray(q.correctAnswer)
          ? q.correctAnswer
          : (Array.isArray(q.correctAnswers) ? q.correctAnswers : (q.correctAnswer ? [q.correctAnswer] : []));
        return rawAns.length > 0 ? rawAns.join(', ') : '-';
      }, firstMultiStims.length > 0);
    }

    if (tfQs.length > 0) {
      const roman = (singleQs.length > 0 && multiQs.length > 0) ? 'III' : ((singleQs.length > 0 || multiQs.length > 0) ? 'II' : 'I');
      blocks.push({
        isHeading: true,
        height: 38,
        html: `<div style="font-weight:bold; font-size:${fontPt + 0.5}pt; margin:6px 0 6px 0; break-after:avoid; page-break-after:avoid;">${roman}. BENAR / SALAH (Tentukan Benar atau Salah pada pernyataan berikut!)</div>`
      });
      pushSectionQuestions(tfQs, (q) => (Array.isArray(q.statements) ? q.statements.map((s, idx) => `${idx + 1}:${s.correct || s.answer || '-'}`).join(', ') : '-'));
    }

    if (orphanPassages.length > 0) {
      orphanPassages.forEach(p => {
        const pSpan = Math.max(1, parseInt(p.passageSpan || p.passageGroupSize, 10) || 5);
        const orphanStim = this.renderPassageStimulusHtml({
          passageTitle: p.passageTitle || '',
          passageText: p.passageText || p.question || '',
          passageImage: p.image || p.passageImage || '',
          passageTable: p.tableData || p.passageTable || null,
          passageChart: p.chartData || p.passageChart || null
        }, pSpan > 1 ? `nomor 1 sampai dengan nomor ${pSpan}` : 'berikut', true, { fontSizePt: fontPt });
        if (orphanStim) {
          blocks.push({
            isHeading: true,
            height: 75 + Math.ceil(String(p.passageText || p.question || '').length / (layoutCols === 2 ? 42 : 88)) * Math.ceil(fontPt * 1.9),
            html: orphanStim
          });
        }
      });
    }

    return {
      layoutCols,
      fontSizePt: fontPt,
      examTitle,
      semester,
      academicYear,
      subjectName,
      classLevel: options.classLevel || 'ALL',
      includeAnswerKey,
      kopAndMetaHtml,
      blocks
    };
  }

  generateExamPaperHtml(questionsList, options = {}) {
    const paperData = this.buildExamPaperData(questionsList, options);
    const {
      layoutCols,
      fontSizePt,
      examTitle,
      semester,
      academicYear,
      subjectName,
      classLevel,
      includeAnswerKey,
      kopAndMetaHtml,
      blocks
    } = paperData;

    const footerNoteHtml = this.getPrintFooterNoteHtml('margin-top:auto; padding-top:4px; flex-shrink:0;');

    // Ukur tinggi aktual kop, setiap blok soal & footer di lebar konten F4 (190mm = 210mm - margin 20mm)
    const measured = this.measureExamPaperLayout(kopAndMetaHtml, blocks, layoutCols, fontSizePt, footerNoteHtml);
    const blockHeights = measured.blockHeights;
    // F4 height 330mm - margin/padding atas+bawah 16mm = 314mm (~1186px). Sisakan buffer footer + margin aman 14px agar soal padat rapi & bebas terpotong.
    const pageBudgetPx = Math.max(880, Math.floor(1186 - measured.footerHeight - 14));
    const firstPageColLimit = Math.max(220, pageBudgetPx - measured.kopHeight);
    const nextPageColLimit = pageBudgetPx;

    const blockQueue = blocks.map((b, i) => ({
      ...b,
      _measuredH: blockHeights[i] || b.height
    }));

    const pages = [];
    let pageNum = 0;

    const canConsiderSplit = (blk) => {
      if (!blk || !blk.questionObj || !Array.isArray(blk.stemLines)) return false;
      if (blk.stemLines.length >= 4) return true;
      const totalChars = blk.stemLines.join(' ').trim().length;
      return blk.stemLines.length >= 2 && totalChars >= 220;
    };

    while (blockQueue.length > 0) {
      const colLimit = pageNum === 0 ? firstPageColLimit : nextPageColLimit;
      if (layoutCols === 1) {
        let used = 0;
        const colItems = [];
        while (blockQueue.length > 0) {
          const b = blockQueue[0];
          const bh = b._measuredH;
          if (colItems.length > 0 && used + bh > colLimit) {
            const remPx = colLimit - used;
            if (remPx >= 115 && canConsiderSplit(b)) {
              const splitRes = this._trySplitQuestionBlockForColumn(b, remPx, layoutCols, fontSizePt);
              if (splitRes && splitRes.headH <= remPx) {
                colItems.push(splitRes.headHtml);
                used += splitRes.headH;
                blockQueue[0] = {
                  ...b,
                  html: splitRes.tailHtml,
                  _measuredH: splitRes.tailH,
                  stemLines: splitRes.tailLines,
                  isContinuation: true
                };
                break;
              }
            }
            break;
          }
          const nextBlk = blockQueue.length > 1 ? blockQueue[1] : null;
          const nextBh = nextBlk ? nextBlk._measuredH : 0;
          if (b.isHeading && bh < 160 && nextBlk && colItems.length > 0 && used + bh + nextBh > colLimit) {
            const remAfterHeading = colLimit - used - bh;
            if (remAfterHeading >= 115 && canConsiderSplit(nextBlk)) {
              const splitRes = this._trySplitQuestionBlockForColumn(nextBlk, remAfterHeading, layoutCols, fontSizePt);
              if (splitRes && splitRes.headH <= remAfterHeading) {
                colItems.push(b.html, splitRes.headHtml);
                used += bh + splitRes.headH;
                blockQueue.shift();
                blockQueue[0] = {
                  ...nextBlk,
                  html: splitRes.tailHtml,
                  _measuredH: splitRes.tailH,
                  stemLines: splitRes.tailLines,
                  isContinuation: true
                };
                break;
              }
            }
            break;
          }
          colItems.push(b.html);
          used += bh;
          blockQueue.shift();
        }
        pages.push({ pageNum, leftHtml: colItems.join(''), rightHtml: '' });
      } else {
        const fillColumn = () => {
          let used = 0;
          const items = [];
          while (blockQueue.length > 0) {
            const b = blockQueue[0];
            const bh = b._measuredH;
            if (items.length > 0 && used + bh > colLimit) {
              const remPx = colLimit - used;
              if (remPx >= 115 && canConsiderSplit(b)) {
                const splitRes = this._trySplitQuestionBlockForColumn(b, remPx, layoutCols, fontSizePt);
                if (splitRes && splitRes.headH <= remPx) {
                  items.push(splitRes.headHtml);
                  used += splitRes.headH;
                  blockQueue[0] = {
                    ...b,
                    html: splitRes.tailHtml,
                    _measuredH: splitRes.tailH,
                    stemLines: splitRes.tailLines,
                    isContinuation: true
                  };
                  break;
                }
              }
              break;
            }
            const nextBlk = blockQueue.length > 1 ? blockQueue[1] : null;
            const nextBh = nextBlk ? nextBlk._measuredH : 0;
            if (b.isHeading && bh < 160 && nextBlk && items.length > 0 && used + bh + nextBh > colLimit) {
              const remAfterHeading = colLimit - used - bh;
              if (remAfterHeading >= 115 && canConsiderSplit(nextBlk)) {
                const splitRes = this._trySplitQuestionBlockForColumn(nextBlk, remAfterHeading, layoutCols, fontSizePt);
                if (splitRes && splitRes.headH <= remAfterHeading) {
                  items.push(b.html, splitRes.headHtml);
                  used += bh + splitRes.headH;
                  blockQueue.shift();
                  blockQueue[0] = {
                    ...nextBlk,
                    html: splitRes.tailHtml,
                    _measuredH: splitRes.tailH,
                    stemLines: splitRes.tailLines,
                    isContinuation: true
                  };
                  break;
                }
              }
              break;
            }
            items.push(b.html);
            used += bh;
            blockQueue.shift();
          }
          return items.join('');
        };
        const leftHtml = fillColumn();
        const rightHtml = fillColumn();
        pages.push({ pageNum, leftHtml, rightHtml });
      }
      pageNum += 1;
    }

    const pagesHtml = pages.map((pg, pIndex) => {
      const breakStyle = pIndex > 0 ? 'page-break-before:always; break-before:page;' : '';
      const breakClass = pIndex > 0 ? 'naskah-page-break' : '';
      const bodyLayout = layoutCols === 1
        ? `<div style="padding-bottom:2px;">${pg.leftHtml}</div>`
        : `
          <table class="naskah-clean-table" style="width:100%; border-collapse:collapse; table-layout:fixed; background:transparent;">
            <tbody>
              <tr style="background:transparent;">
                <td style="width:48.5%; vertical-align:top; padding-right:8px; padding-bottom:2px; background:transparent;">${pg.leftHtml}</td>
                <td style="width:3%; background:transparent;"></td>
                <td style="width:48.5%; vertical-align:top; padding-left:8px; padding-bottom:2px; background:transparent;">${pg.rightHtml}</td>
              </tr>
            </tbody>
          </table>
        `;

      return `
        <div class="naskah-paper-sheet ${breakClass}" style="${breakStyle} display:flex; flex-direction:column; width:210mm; max-width:100%; min-height:327mm; margin:0 auto 14px auto; padding:8mm 10mm; font-size:${fontSizePt}pt; line-height:1.3; background:#ffffff; color:#000000; box-shadow:0 4px 18px rgba(15,23,42,0.12); box-sizing:border-box;">
          ${pIndex === 0 ? `<div style="flex-shrink:0;">${kopAndMetaHtml}</div>` : ''}
          <div style="flex:1 1 auto;">${bodyLayout}</div>
          ${footerNoteHtml}
        </div>
      `;
    }).join('');

    let keyHtml = '';
    if (includeAnswerKey) {
      const keyItems = blocks.filter(b => !b.isHeading && b.answerKeyNum !== undefined);
      const keyRows = keyItems.map(item => `
        <div style="border:1px solid #cbd5e1; padding:4px 8px; font-size:${Math.max(10, fontSizePt - 0.5)}pt; display:flex; justify-content:space-between; gap:8px;">
          <span style="font-weight:bold;">No. ${item.answerKeyNum}</span>
          <span style="font-weight:bold; color:#1d4ed8;">${this.escapePrintHtml(item.answerKeyText)}</span>
        </div>
      `).join('');
      const keyClassSuffix = (classLevel && classLevel !== 'ALL')
        ? ` • ${classLevel}`
        : '';
      keyHtml = `
        <div class="naskah-paper-sheet naskah-page-break" style="page-break-before:always; break-before:page; display:flex; flex-direction:column; width:210mm; max-width:100%; min-height:327mm; margin:0 auto 14px auto; padding:8mm 10mm; font-size:${fontSizePt}pt; line-height:1.3; background:#ffffff; color:#000000; box-shadow:0 4px 18px rgba(15,23,42,0.12); box-sizing:border-box;">
          <div style="flex:1 1 auto;">
            <div style="text-align:center; border-bottom:2px solid #000000; padding-bottom:6px; margin-bottom:12px;">
              <div style="font-size:${fontSizePt + 1.5}pt; font-weight:bold; text-transform:uppercase;">KUNCI JAWABAN • ${this.escapePrintHtml(subjectName)}${this.escapePrintHtml(keyClassSuffix)}</div>
              <div style="font-size:${fontSizePt}pt;">${this.escapePrintHtml(examTitle)} (${this.escapePrintHtml(semester)} ${this.escapePrintHtml(academicYear)})</div>
            </div>
            <div style="display:grid; grid-template-columns:repeat(4, 1fr); gap:6px;">
              ${keyRows}
            </div>
          </div>
          ${footerNoteHtml}
        </div>
      `;
    }

    return pagesHtml + keyHtml;
  }

  measureExamPaperLayout(kopAndMetaHtml, blocks, layoutCols = 2, fontSizePt = 12, footerNoteHtml = '') {
    if (typeof document === 'undefined' || !document.body) {
      return {
        kopHeight: 335,
        footerHeight: 28,
        blockHeights: blocks.map(b => b.height)
      };
    }

    const fontPt = Number(fontSizePt) === 11 ? 11 : 12;
    const measurer = document.createElement('div');
    measurer.style.cssText = `position:fixed; left:-99999px; top:0; width:190mm; padding:0; box-sizing:border-box; visibility:hidden; pointer-events:none; font-family:"Times New Roman", Times, Georgia, serif; font-size:${fontPt}pt; line-height:1.3; background:#ffffff; z-index:-1;`;

    const colInnerHtml = layoutCols === 1
      ? `<div class="_m_col" style="width:100%;"></div>`
      : `<table style="width:100%; border-collapse:collapse; table-layout:fixed;"><tbody><tr><td class="_m_col" style="width:48.5%; vertical-align:top; padding-right:8px;"></td><td style="width:3%;"></td><td style="width:48.5%; vertical-align:top; padding-left:8px;"></td></tr></tbody></table>`;

    const blocksMarkup = blocks.map((b, i) => `<div class="_m_blk" data-bidx="${i}" style="display:flow-root;">${b.html}</div>`).join('');

    measurer.innerHTML = `<div class="_m_kop" style="display:flow-root;">${kopAndMetaHtml}</div>${colInnerHtml}<div class="_m_ftr" style="display:flow-root;">${footerNoteHtml || ''}</div>`;
    const colEl = measurer.querySelector('._m_col');
    if (colEl) colEl.innerHTML = blocksMarkup;

    let kopHeight = 315;
    let footerHeight = 24;
    let blockHeights = blocks.map(b => b.height);

    try {
      document.body.appendChild(measurer);
      const kopEl = measurer.querySelector('._m_kop');
      if (kopEl) {
        let kh = kopEl.getBoundingClientRect().height || kopEl.offsetHeight || 315;
        const kopImg = kopEl.querySelector('img');
        if (kopImg && (kopImg.getBoundingClientRect().height || kopImg.offsetHeight) < 20) {
          kh += 92;
        }
        kopHeight = Math.max(220, Math.ceil(kh));
      }

      const ftrEl = measurer.querySelector('._m_ftr');
      if (ftrEl) {
        const fh = ftrEl.getBoundingClientRect().height || ftrEl.offsetHeight || 28;
        footerHeight = Math.max(20, Math.ceil(fh));
      }

      const blkEls = measurer.querySelectorAll('._m_blk');
      if (blkEls.length === blocks.length) {
        blockHeights = Array.from(blkEls).map((el, i) => {
          let h = el.getBoundingClientRect().height || el.offsetHeight || blocks[i].height;
          const imgs = el.querySelectorAll('img');
          imgs.forEach(img => {
            if ((img.getBoundingClientRect().height || img.offsetHeight) < 16) {
              h += (layoutCols === 2 ? 220 : 280);
            }
          });
          return Math.max(18, Math.ceil(h + 1));
        });
      }
    } catch (e) {
      // Gunakan fallback estimateQuestionHeightPx jika pengukuran DOM gagal
    } finally {
      if (measurer.parentNode) measurer.parentNode.removeChild(measurer);
    }

    return { kopHeight, footerHeight, blockHeights };
  }

  _expandStemLinesWithSentences(lines) {
    const out = [];
    (lines || []).forEach((line) => {
      const raw = String(line || '');
      const trimmed = raw.trim();
      if (trimmed.length < 180) {
        out.push(raw);
        return;
      }
      const parts = trimmed.split(/(?<=[.!?]["”']?)\s+(?=[A-Z0-9"“'(])/);
      if (parts.length <= 1) {
        out.push(raw);
        return;
      }
      parts.forEach((p) => {
        if (p && p.trim()) out.push(p.trim());
      });
    });
    return out;
  }

  _trySplitQuestionBlockForColumn(block, remainingPx, layoutCols = 2, fontSizePt = 12) {
    if (!block || !block.questionObj || !Array.isArray(block.stemLines) || block.stemLines.length < 2) {
      return null;
    }
    if (typeof document === 'undefined' || !document.body) {
      return null;
    }

    const fontPt = Number(fontSizePt) === 11 ? 11 : 12;
    const isCont = Boolean(block.isContinuation);

    const runSplitPass = (candidateLines) => {
      const total = candidateLines.length;
      if (total < 3) return null;
      const candidateKs = [];
      for (let k = 2; k <= total - 1; k++) {
        const headSlice = candidateLines.slice(0, k).filter(l => String(l || '').trim() !== '');
        const tailSlice = candidateLines.slice(k).filter(l => String(l || '').trim() !== '');
        if (headSlice.length >= 2 && tailSlice.length >= 1) {
          candidateKs.push(k);
        }
      }
      if (candidateKs.length === 0) return null;

    const measurer = document.createElement('div');
    measurer.style.cssText = `position:fixed; left:-99999px; top:0; width:190mm; padding:0; box-sizing:border-box; visibility:hidden; pointer-events:none; font-family:"Times New Roman", Times, Georgia, serif; font-size:${fontPt}pt; line-height:1.3; background:#ffffff; z-index:-1;`;

    const colInnerHtml = layoutCols === 1
      ? `<div class="_m_scol" style="width:100%;"></div>`
      : `<table style="width:100%; border-collapse:collapse; table-layout:fixed;"><tbody><tr><td class="_m_scol" style="width:48.5%; vertical-align:top; padding-right:8px;"></td><td style="width:3%;"></td><td style="width:48.5%; vertical-align:top; padding-left:8px;"></td></tr></tbody></table>`;

      const headsMarkup = candidateKs.map((k) => {
        const slice = candidateLines.slice(0, k);
        while (slice.length > 0 && !String(slice[slice.length - 1] || '').trim()) slice.pop();
        const html = this.renderSingleQuestionPrintHtml(block.questionObj, block.displayNumber, layoutCols, fontPt, {
          mode: 'head',
          isContinuation: isCont,
          linesSlice: slice
        });
        return `<div class="_m_head" data-k="${k}" style="display:flow-root;">${html}</div>`;
      }).join('');

      measurer.innerHTML = colInnerHtml;
      const colEl = measurer.querySelector('._m_scol');
      if (!colEl) return null;
      colEl.innerHTML = headsMarkup;

      let bestSplit = null;
      try {
        document.body.appendChild(measurer);
        const headEls = Array.from(measurer.querySelectorAll('._m_head'));
        let chosenK = null;
        let chosenHeadH = 0;

        headEls.forEach((el) => {
          const k = parseInt(el.getAttribute('data-k'), 10);
          const h = Math.ceil((el.getBoundingClientRect().height || el.offsetHeight || 0) + 1);
          if (h >= 54 && h <= remainingPx - 2) {
            chosenK = k;
            chosenHeadH = h;
          }
        });

        if (chosenK !== null) {
          const headLines = candidateLines.slice(0, chosenK);
          while (headLines.length > 0 && !String(headLines[headLines.length - 1] || '').trim()) headLines.pop();
          const tailLines = candidateLines.slice(chosenK);
          while (tailLines.length > 0 && !String(tailLines[0] || '').trim()) tailLines.shift();
          if (headLines.length === 0 || tailLines.length === 0) return null;

          const headHtml = this.renderSingleQuestionPrintHtml(block.questionObj, block.displayNumber, layoutCols, fontPt, {
            mode: 'head',
            isContinuation: isCont,
            linesSlice: headLines
          });
          const tailHtml = this.renderSingleQuestionPrintHtml(block.questionObj, block.displayNumber, layoutCols, fontPt, {
            mode: 'tail',
            linesSlice: tailLines
          });
          colEl.innerHTML = `<div class="_m_tail" style="display:flow-root;">${tailHtml}</div>`;
          const tailEl = colEl.querySelector('._m_tail');
          let tailH = tailEl ? Math.ceil((tailEl.getBoundingClientRect().height || tailEl.offsetHeight || 160) + 1) : 200;
          if (tailEl) {
            tailEl.querySelectorAll('img').forEach(img => {
              if ((img.getBoundingClientRect().height || img.offsetHeight) < 16) {
                tailH += (layoutCols === 2 ? 220 : 280);
              }
            });
          }
          bestSplit = {
            headHtml,
            headH: chosenHeadH,
            tailHtml,
            tailH,
            tailLines
          };
        }
      } catch (e) {
        bestSplit = null;
      } finally {
        if (measurer.parentNode) measurer.parentNode.removeChild(measurer);
      }

      return bestSplit;
    };

    if (block.stemLines.length >= 4) {
      const paragraphSplit = runSplitPass(block.stemLines);
      if (paragraphSplit) return paragraphSplit;
    }

    const expanded = this._expandStemLinesWithSentences(block.stemLines);
    if (expanded.length > block.stemLines.length) {
      return runSplitPass(expanded);
    }
    return null;
  }

  measureImageDimensions(src) {
    return new Promise((resolve) => {
      if (!src) {
        resolve({ width: 0, height: 0 });
        return;
      }
      const img = new Image();
      let settled = false;
      const done = (w, h) => {
        if (settled) return;
        settled = true;
        resolve({ width: w || 0, height: h || 0 });
      };
      const timer = setTimeout(() => done(img.naturalWidth || 0, img.naturalHeight || 0), 2500);
      img.onload = () => {
        clearTimeout(timer);
        done(img.naturalWidth || img.width || 0, img.naturalHeight || img.height || 0);
      };
      img.onerror = () => {
        clearTimeout(timer);
        done(0, 0);
      };
      img.src = src;
    });
  }

  async preloadPaperImages(questionsList, options = {}) {
    const cfg = this.getSchoolConfig();
    const urls = new Set();
    const customKop = options.kopSuratImage !== undefined ? options.kopSuratImage : (cfg.kopSuratImage || '');
    if (customKop) urls.add(customKop);
    if (cfg.logoLeft) urls.add(cfg.logoLeft);
    if (cfg.logoRight) urls.add(cfg.logoRight);
    (questionsList || []).forEach(q => {
      if (q && q.image && String(q.image).trim() !== '') urls.add(q.image);
      if (q && q.passageImage && String(q.passageImage).trim() !== '') urls.add(q.passageImage);
    });
    if (urls.size > 0) {
      await Promise.all(Array.from(urls).map(u => this.measureImageDimensions(u)));
    }
  }

  _encodeQuotedPrintableUtf8(str) {
    const input = String(str || '');
    let bytes;
    if (typeof TextEncoder !== 'undefined') {
      bytes = new TextEncoder().encode(input);
    } else {
      const utf8Str = unescape(encodeURIComponent(input));
      bytes = new Uint8Array(utf8Str.length);
      for (let i = 0; i < utf8Str.length; i++) bytes[i] = utf8Str.charCodeAt(i);
    }
    const out = [];
    let lineLen = 0;
    const emitToken = (tok) => {
      if (lineLen + tok.length > 75) {
        out.push('=\r\n');
        lineLen = 0;
      }
      out.push(tok);
      lineLen += tok.length;
    };
    for (let i = 0; i < bytes.length; i++) {
      const b = bytes[i];
      if (b === 13) continue;
      if (b === 10) {
        out.push('\r\n');
        lineLen = 0;
        continue;
      }
      const nextByte = i + 1 < bytes.length ? bytes[i + 1] : 10;
      const isLineEnd = nextByte === 10 || nextByte === 13;
      if ((b === 32 || b === 9) && !isLineEnd) {
        emitToken(String.fromCharCode(b));
      } else if ((b >= 33 && b <= 60) || (b >= 62 && b <= 126)) {
        emitToken(String.fromCharCode(b));
      } else {
        emitToken('=' + b.toString(16).toUpperCase().padStart(2, '0'));
      }
    }
    return out.join('');
  }

  _wrapBase64Lines(b64, lineLen = 76) {
    const clean = String(b64 || '').replace(/\s+/g, '');
    if (!clean) return '';
    const lines = [];
    for (let i = 0; i < clean.length; i += lineLen) {
      lines.push(clean.slice(i, i + lineLen));
    }
    return lines.join('\r\n');
  }

  async _rasterizeImageToPngForWord(src, useCors = false) {
    return new Promise((resolve) => {
      if (!src || typeof Image === 'undefined' || typeof document === 'undefined') {
        resolve(null);
        return;
      }
      const img = new Image();
      if (useCors) img.crossOrigin = 'anonymous';
      let settled = false;
      const finish = (val) => {
        if (settled) return;
        settled = true;
        resolve(val);
      };
      const timer = setTimeout(() => finish(null), 4000);
      img.onload = () => {
        clearTimeout(timer);
        try {
          const natW = img.naturalWidth || img.width || 0;
          const natH = img.naturalHeight || img.height || 0;
          if (!natW || !natH) {
            finish(null);
            return;
          }
          const canvas = document.createElement('canvas');
          canvas.width = natW;
          canvas.height = natH;
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, natW, natH);
          ctx.drawImage(img, 0, 0, natW, natH);
          const pngUrl = canvas.toDataURL('image/png');
          const b64 = pngUrl.split(',')[1] || '';
          finish(b64 ? { mime: 'image/png', ext: 'png', base64: b64, width: natW, height: natH } : null);
        } catch (err) {
          finish(null);
        }
      };
      img.onerror = () => {
        clearTimeout(timer);
        finish(null);
      };
      img.src = src;
    });
  }

  async _resolveImageAssetForWord(src, depth = 0) {
    const raw = String(src || '').trim();
    if (!raw || depth > 2) return null;

    if (/^data:image\//i.test(raw)) {
      const mB64 = raw.match(/^data:(image\/[a-z0-9.+-]+)(?:;[^,]*)?;base64,([\s\S]*)$/i);
      if (mB64) {
        const mimeRaw = mB64[1].toLowerCase();
        const payload = mB64[2] || '';
        const dims = await this.measureImageDimensions(raw);
        if (mimeRaw === 'image/png' || mimeRaw === 'image/jpeg' || mimeRaw === 'image/jpg' || mimeRaw === 'image/gif') {
          const normMime = mimeRaw === 'image/jpg' ? 'image/jpeg' : mimeRaw;
          const ext = normMime === 'image/jpeg' ? 'jpg' : (normMime === 'image/gif' ? 'gif' : 'png');
          return {
            mime: normMime,
            ext,
            base64: payload.replace(/\s+/g, ''),
            width: dims.width || 0,
            height: dims.height || 0
          };
        }
      }
      return await this._rasterizeImageToPngForWord(raw, false);
    }

    if (typeof fetch === 'function' && typeof FileReader !== 'undefined') {
      try {
        const resp = await fetch(raw);
        if (resp && resp.ok) {
          const blob = await resp.blob();
          const dataUrl = await new Promise((resolve) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result || ''));
            reader.onerror = () => resolve('');
            reader.readAsDataURL(blob);
          });
          if (dataUrl) {
            return await this._resolveImageAssetForWord(dataUrl, depth + 1);
          }
        }
      } catch (e) {}
    }

    return await this._rasterizeImageToPngForWord(raw, true);
  }

  async _prepareWordImagesAndBuildBlob(containerEl, buildWordHtmlFn, sizeRuleFn = null, extraParts = []) {
    const imgs = Array.from(containerEl.querySelectorAll('img'));
    const cacheBySrc = new Map();
    const attachments = [];
    let imgCounter = 0;

    for (const img of imgs) {
      const origSrc = String(img.getAttribute('src') || '').trim();
      if (!origSrc) continue;

      let cached = cacheBySrc.get(origSrc);
      if (cached === undefined) {
        const asset = await this._resolveImageAssetForWord(origSrc);
        if (asset && asset.base64) {
          const location = `file:///C:/cbt_word_assets/img_${imgCounter++}.${asset.ext}`;
          cached = { ...asset, location };
          attachments.push(cached);
        } else {
          const dims = await this.measureImageDimensions(origSrc);
          cached = { mime: '', ext: '', base64: '', width: dims.width || 0, height: dims.height || 0, location: '' };
        }
        cacheBySrc.set(origSrc, cached);
      }

      if (typeof sizeRuleFn === 'function') {
        sizeRuleFn(img, { width: cached.width || 0, height: cached.height || 0 });
      }

      if (cached.location) {
        img.setAttribute('src', cached.location);
      }
    }

    const fullHtml = buildWordHtmlFn(containerEl.innerHTML);
    const hasExtraParts = Array.isArray(extraParts) && extraParts.length > 0;
    if (attachments.length === 0 && !hasExtraParts) {
      return new Blob(['\ufeff', fullHtml], { type: 'application/msword;charset=utf-8' });
    }

    const boundary = '----=_NextPart_CBT_WORD_001';
    const parts = [
      'MIME-Version: 1.0',
      `Content-Type: multipart/related; type="text/html"; boundary="${boundary}"`,
      '',
      `--${boundary}`,
      'Content-Location: file:///C:/cbt_word_assets/document.htm',
      'Content-Transfer-Encoding: quoted-printable',
      'Content-Type: text/html; charset="utf-8"',
      '',
      this._encodeQuotedPrintableUtf8(fullHtml)
    ];

    if (hasExtraParts) {
      extraParts.forEach((part) => {
        if (!part || !part.location || !part.html) return;
        parts.push(
          '',
          `--${boundary}`,
          `Content-Location: ${part.location}`,
          'Content-Transfer-Encoding: quoted-printable',
          'Content-Type: text/html; charset="utf-8"',
          '',
          this._encodeQuotedPrintableUtf8(part.html)
        );
      });
    }

    attachments.forEach((att) => {
      parts.push(
        '',
        `--${boundary}`,
        `Content-Location: ${att.location}`,
        'Content-Transfer-Encoding: base64',
        `Content-Type: ${att.mime}`,
        '',
        this._wrapBase64Lines(att.base64, 76)
      );
    });

    parts.push('', `--${boundary}--`, '');
    return new Blob([parts.join('\r\n')], { type: 'application/msword;charset=utf-8' });
  }

  async downloadQuestionsPDF(questionsList, options = {}) {
    if (!questionsList || questionsList.length === 0) {
      alert("Tidak ada soal yang dipilih untuk didownload.");
      return;
    }

    if (typeof html2pdf === 'undefined' && typeof window !== 'undefined' && typeof window.cbtEnsureLib === 'function') {
      await window.cbtEnsureLib('html2pdf').catch(() => null);
    }

    if (typeof html2pdf === 'undefined') {
      alert("Library pembuat PDF belum termuat. Silakan muat ulang halaman dan coba lagi.");
      return;
    }

    const btnPdf = document.getElementById('btnDownloadQuestionsPdf');
    const prevBtnHtml = btnPdf ? btnPdf.innerHTML : '';
    if (btnPdf) {
      btnPdf.disabled = true;
      btnPdf.innerHTML = '<span>⏳ Membuat PDF...</span>';
    }

    const prevScrollY = window.scrollY || window.pageYOffset || 0;
    const prevScrollX = window.scrollX || window.pageXOffset || 0;
    const subSlug = String(options.subject || 'Naskah_Soal').replace(/[^a-z0-9]+/gi, '_').replace(/^_+|_+$/g, '') || 'Naskah_Soal';
    const clsSlug = (options.classLevel && options.classLevel !== 'ALL')
      ? '_' + String(options.classLevel).replace(/[^a-z0-9]+/gi, '_').replace(/^_+|_+$/g, '')
      : '';
    const filename = `Naskah_Soal_F4_${subSlug}${clsSlug}_${Date.now()}.pdf`;

    try {
      try { window.getSelection && window.getSelection().removeAllRanges(); } catch (e) {}
      window.scrollTo(0, 0);
      await this.preloadPaperImages(questionsList, options);
      const tempWrapper = document.createElement('div');
      tempWrapper.innerHTML = this.generateExamPaperHtml(questionsList, options);

      const sheets = Array.from(tempWrapper.querySelectorAll('.naskah-paper-sheet'));
      if (sheets.length === 0) {
        throw new Error('Tidak ada halaman naskah untuk diexport.');
      }

      const sheetOpt = {
        margin: [0, 0, 0, 0],
        filename,
        image: { type: 'png', quality: 1 },
        html2canvas: {
          scale: sheets.length > 20 ? 1.65 : 2.1,
          useCORS: true,
          logging: false,
          scrollX: 0,
          scrollY: 0,
          backgroundColor: '#ffffff',
          ignoreElements: (el) => {
            if (!el || !el.tagName) return false;
            const tag = el.tagName.toUpperCase();
            if (tag === 'SCRIPT' || tag === 'NOSCRIPT') return true;
            const doc = el.ownerDocument;
            if (doc && el.parentElement === doc.body) {
              const cls = typeof el.className === 'string' ? el.className : '';
              return !cls.includes('html2pdf__');
            }
            return false;
          },
          onclone: (clonedDoc) => {
            clonedDoc.documentElement.classList.remove('dark');
            if (clonedDoc.body) {
              clonedDoc.body.classList.remove('dark');
              clonedDoc.body.style.background = '#ffffff';
              clonedDoc.body.style.backgroundImage = 'none';
            }
            try { clonedDoc.getSelection && clonedDoc.getSelection().removeAllRanges(); } catch (e) {}
            const resetStyle = clonedDoc.createElement('style');
            resetStyle.textContent = `
              .naskah-paper-sheet, .naskah-paper-sheet div, .naskah-paper-sheet p, .naskah-paper-sheet span,
              .naskah-paper-sheet table, .naskah-paper-sheet thead, .naskah-paper-sheet tbody,
              .naskah-paper-sheet tr, .naskah-paper-sheet td, .naskah-paper-sheet th {
                background: transparent !important;
                background-color: transparent !important;
              }
              .naskah-paper-sheet { background: #ffffff !important; background-color: #ffffff !important; }
            `;
            if (clonedDoc.head) clonedDoc.head.appendChild(resetStyle);
            const container = clonedDoc.querySelector('.html2pdf__container');
            if (container) {
              container.style.left = '0px';
              container.style.right = 'auto';
              container.style.top = '0px';
              container.style.margin = '0px';
            }
          }
        },
        jsPDF: { unit: 'mm', format: [210, 330], orientation: 'portrait' }
      };

      // Inisialisasi dokumen jsPDF F4 (210mm x 330mm) tanpa menyembunyikan DOM body
      const seedHtml = '<div style="width:10px;height:10px;background:#ffffff;"></div>';
      const pdfDoc = await html2pdf().set(sheetOpt).from(seedHtml).toPdf().get('pdf');

      for (let i = 0; i < sheets.length; i++) {
        const sheet = sheets[i];
        sheet.classList.remove('naskah-page-break');
        sheet.style.margin = '0';
        sheet.style.boxShadow = 'none';
        sheet.style.pageBreakBefore = 'auto';
        sheet.style.breakBefore = 'auto';
        sheet.style.display = 'flex';
        sheet.style.flexDirection = 'column';
        sheet.style.width = '210mm';
        sheet.style.maxWidth = '210mm';
        sheet.style.minHeight = '327mm';
        sheet.style.padding = '8mm 10mm';
        sheet.style.background = '#ffffff';
        sheet.style.color = '#000000';

        const canvas = await html2pdf().set(sheetOpt).from(sheet.outerHTML).toCanvas().get('canvas');
        const imgData = canvas.toDataURL('image/png');

        if (i > 0) {
          pdfDoc.addPage([210, 330], 'portrait');
        }

        const pageW = 210;
        const maxPageH = 329;
        const naturalH = (canvas.height * pageW) / canvas.width;
        if (naturalH > maxPageH) {
          const ratio = maxPageH / naturalH;
          const fitW = pageW * ratio;
          const offsetX = (pageW - fitW) / 2;
          pdfDoc.addImage(imgData, 'PNG', offsetX, 0, fitW, maxPageH, undefined, 'FAST');
        } else {
          pdfDoc.addImage(imgData, 'PNG', 0, 0, pageW, naturalH, undefined, 'FAST');
        }
      }

      pdfDoc.save(filename);
    } catch (err) {
      console.error("Gagal export Naskah PDF:", err);
      alert("Gagal mengunduh file PDF: " + (err && err.message ? err.message : "Terjadi kesalahan saat memproses PDF."));
    } finally {
      window.scrollTo(prevScrollX, prevScrollY);
      if (btnPdf) {
        btnPdf.disabled = false;
        btnPdf.innerHTML = prevBtnHtml;
      }
    }
  }

  async downloadQuestionsDOC(questionsList, options = {}) {
    if (!questionsList || questionsList.length === 0) {
      alert("Tidak ada soal yang dipilih untuk didownload.");
      return;
    }

    const btnDoc = document.getElementById('btnDownloadQuestionsDoc');
    const prevBtnHtml = btnDoc ? btnDoc.innerHTML : '';
    if (btnDoc) {
      btnDoc.disabled = true;
      btnDoc.innerHTML = '<span>⏳ Membuat Word...</span>';
    }

    try {
      try { window.getSelection && window.getSelection().removeAllRanges(); } catch (e) {}
      await this.preloadPaperImages(questionsList, options);
      const paperData = this.buildExamPaperData(questionsList, options);
      const {
        layoutCols,
        fontSizePt,
        examTitle,
        semester,
        academicYear,
        subjectName,
        classLevel,
        includeAnswerKey,
        kopAndMetaHtml,
        blocks
      } = paperData;

      const bodyBlocksHtml = blocks.map(b => b.html).join('');
      let wordBodyHtml = '';
      if (layoutCols === 2) {
        wordBodyHtml = `
          <div class="WordSection1">
            ${kopAndMetaHtml}
          </div>
          <span style="font-size:1pt; line-height:1pt; mso-fareast-font-family:'Times New Roman';"><br clear="all" style="page-break-before:auto; mso-break-type:section-break"></span>
          <div class="WordSection2" style="column-count:2; column-gap:0.55cm;">
            ${bodyBlocksHtml}
          </div>
        `;
      } else {
        wordBodyHtml = `
          <div class="WordSection1">
            ${kopAndMetaHtml}
            ${bodyBlocksHtml}
          </div>
        `;
      }

      if (includeAnswerKey) {
        const keyItems = blocks.filter(b => !b.isHeading && b.answerKeyNum !== undefined);
        const keyRowsHtml = [];
        for (let i = 0; i < keyItems.length; i += 4) {
          const cells = [0, 1, 2, 3].map((offset) => {
            const item = keyItems[i + offset];
            if (!item) {
              return `<td style="width:25%; border:1px solid #cbd5e1; padding:4px 7px; font-size:9.5pt;">&nbsp;</td>`;
            }
            return `
              <td style="width:25%; border:1px solid #cbd5e1; padding:4px 7px; font-size:9.5pt;">
                <b>No. ${item.answerKeyNum}</b> : <b style="color:#1d4ed8;">${this.escapePrintHtml(item.answerKeyText)}</b>
              </td>
            `;
          }).join('');
          keyRowsHtml.push(`<tr>${cells}</tr>`);
        }
        const keyClassSuffix = (classLevel && classLevel !== 'ALL') ? ` • ${classLevel}` : '';
        wordBodyHtml += `
          <span style="font-size:1pt; line-height:1pt;"><br clear="all" style="page-break-before:always; mso-break-type:section-break"></span>
          <div class="WordSectionKey">
            <div style="text-align:center; border-bottom:2px solid #000000; padding-bottom:6px; margin-bottom:10px;">
              <div style="font-size:12pt; font-weight:bold; text-transform:uppercase;">KUNCI JAWABAN • ${this.escapePrintHtml(subjectName)}${this.escapePrintHtml(keyClassSuffix)}</div>
              <div style="font-size:10pt;">${this.escapePrintHtml(examTitle)} (${this.escapePrintHtml(semester)} ${this.escapePrintHtml(academicYear)})</div>
            </div>
            <table style="width:100%; border-collapse:collapse; table-layout:fixed;">
              <tbody>${keyRowsHtml.join('')}</tbody>
            </table>
          </div>
        `;
      }

      const tempDiv = document.createElement('div');
      tempDiv.innerHTML = wordBodyHtml;

      // Pastikan seluruh elemen teks/tabel di dokumen Word bersih dari latar belakang biru/shading
      tempDiv.querySelectorAll('div, p, span, table, thead, tbody, tr, th, td, mark').forEach(el => {
        if (el.tagName === 'MARK') {
          el.style.background = 'none';
          el.style.backgroundColor = 'transparent';
          el.style.color = '#000000';
        }
        const bg = (el.style && (el.style.backgroundColor || el.style.background)) || '';
        if (bg && bg !== 'transparent' && bg !== 'none' && bg !== '#ffffff' && bg !== 'rgb(255, 255, 255)') {
          el.style.background = '#ffffff';
          el.style.backgroundColor = '#ffffff';
        }
      });

      // Konversi SVG Bagan/Diagram menjadi gambar PNG agar tampil rapi di Microsoft Word (.doc)
      const svgCharts = Array.from(tempDiv.querySelectorAll('svg.cbt-chart-svg'));
      for (const svgEl of svgCharts) {
        try {
          const wAttr = parseInt(svgEl.getAttribute('width') || '420', 10) || 420;
          const hAttr = parseInt(svgEl.getAttribute('height') || '200', 10) || 200;
          const svgStr = new XMLSerializer().serializeToString(svgEl);
          const svgBlob = new Blob([svgStr], { type: 'image/svg+xml;charset=utf-8' });
          const blobUrl = URL.createObjectURL(svgBlob);
          const pngDataUrl = await new Promise((resolve) => {
            const img = new Image();
            img.onload = () => {
              try {
                const canvas = document.createElement('canvas');
                canvas.width = wAttr * 2;
                canvas.height = hAttr * 2;
                const ctx = canvas.getContext('2d');
                ctx.fillStyle = '#ffffff';
                ctx.fillRect(0, 0, canvas.width, canvas.height);
                ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
                resolve(canvas.toDataURL('image/png'));
              } catch (err) {
                resolve('');
              }
            };
            img.onerror = () => resolve('');
            img.src = blobUrl;
          });
          URL.revokeObjectURL(blobUrl);
          if (pngDataUrl) {
            const imgNode = document.createElement('img');
            imgNode.setAttribute('src', pngDataUrl);
            imgNode.setAttribute('alt', 'Bagan Soal');
            imgNode.setAttribute('width', String(Math.min(wAttr, layoutCols === 2 ? 305 : 600)));
            const ratio = Math.min((layoutCols === 2 ? 305 : 600) / wAttr, 1);
            imgNode.setAttribute('height', String(Math.round(hAttr * ratio)));
            svgEl.replaceWith(imgNode);
          }
        } catch (err) {}
      }

      const footerNotePlain = this.getPrintFooterNoteHtml('', 'font-size:8pt;');
      const headerDocLocation = 'file:///C:/cbt_word_assets/header.htm';
      const headerDocHtml = `
        <html xmlns:v="urn:schemas-microsoft-com:vml"
              xmlns:o="urn:schemas-microsoft-com:office:office"
              xmlns:w="urn:schemas-microsoft-com:office:word"
              xmlns="http://www.w3.org/TR/REC-html40">
        <head>
          <meta charset="utf-8">
          <style>
            p.MsoFooter, div.MsoFooter {
              margin: 0;
              font-family: "Times New Roman", Times, serif;
              font-size: 8pt;
              font-style: italic;
              color: #1d4ed8;
              text-align: center;
            }
          </style>
        </head>
        <body>
          <div style="mso-element:footer" id="f1">
            <div style="border-top:0.5pt solid #cbd5e1; padding-top:3pt; text-align:center;">
              ${footerNotePlain}
            </div>
          </div>
        </body>
        </html>
      `;

      // Microsoft Word membutuhkan atribut HTML width & height eksplisit pada <img>
      // serta aliran section Word (WordSection1 1-kolom kop -> Continuous Section Break -> WordSection2 2-kolom soal)
      // agar halaman F4 terisi penuh tanpa space kosong akibat page-break buatan.
      const buildQuestionsWordHtml = (cleanedHtml) => `
        <html xmlns:o="urn:schemas-microsoft-com:office:office"
              xmlns:w="urn:schemas-microsoft-com:office:word"
              xmlns="http://www.w3.org/TR/REC-html40">
        <head>
          <meta charset="utf-8">
          <title>Naskah Soal Ujian F4</title>
          <!--[if gte mso 9]>
          <xml>
            <w:WordDocument>
              <w:View>Print</w:View>
              <w:Zoom>100</w:Zoom>
              <w:DoNotOptimizeForBrowser/>
            </w:WordDocument>
          </xml>
          <![endif]-->
          <style>
            @page {
              size: 21.0cm 33.0cm;
              mso-page-orientation: portrait;
              margin: 0.7cm 1.0cm 1.05cm 1.0cm;
              mso-header-margin: 0.3cm;
              mso-footer-margin: 0.35cm;
              mso-footer: url("${headerDocLocation}") f1;
              mso-paper-source: 0;
            }
            @page WordSection1 {
              size: 21.0cm 33.0cm;
              mso-page-orientation: portrait;
              margin: 0.7cm 1.0cm 1.05cm 1.0cm;
              mso-header-margin: 0.3cm;
              mso-footer-margin: 0.35cm;
              mso-footer: url("${headerDocLocation}") f1;
              mso-paper-source: 0;
            }
            div.WordSection1 { page: WordSection1; }
            @page WordSection2 {
              size: 21.0cm 33.0cm;
              mso-page-orientation: portrait;
              margin: 0.7cm 1.0cm 1.05cm 1.0cm;
              mso-header-margin: 0.3cm;
              mso-footer-margin: 0.35cm;
              mso-columns: 2 even 0.55cm;
              mso-footer: url("${headerDocLocation}") f1;
              mso-paper-source: 0;
            }
            div.WordSection2 { page: WordSection2; }
            @page WordSectionKey {
              size: 21.0cm 33.0cm;
              mso-page-orientation: portrait;
              margin: 0.7cm 1.0cm 1.05cm 1.0cm;
              mso-header-margin: 0.3cm;
              mso-footer-margin: 0.35cm;
              mso-footer: url("${headerDocLocation}") f1;
              mso-paper-source: 0;
            }
            div.WordSectionKey { page: WordSectionKey; }
            html, body { font-family: "Times New Roman", Times, serif; font-size: ${fontSizePt || 12}pt; line-height: 1.38; color: #000000; background: #ffffff !important; background-color: #ffffff !important; margin: 0; padding: 0; }
            p { margin: 0; mso-margin-top-alt: 0pt; mso-margin-bottom-alt: 0pt; }
            .WordSection1, .WordSection2, .WordSectionKey,
            .WordSection1 div, .WordSection1 p, .WordSection1 span, .WordSection1 table, .WordSection1 td, .WordSection1 th,
            .WordSection2 div, .WordSection2 p, .WordSection2 span, .WordSection2 table, .WordSection2 td, .WordSection2 th {
              background: #ffffff !important;
              background-color: #ffffff !important;
              mso-highlight: none !important;
              mso-shading: white;
            }
            .naskah-justify, .naskah-justify p, .naskah-justify div {
              text-align: justify !important;
              text-justify: inter-word !important;
            }
            .naskah-soal-item, .naskah-soal-item-media {
              margin-bottom: 4px !important;
              padding-bottom: 1px !important;
            }
            a { color: #000000 !important; text-decoration: none !important; }
            .cbt-print-footer-note { color: #1d4ed8 !important; font-style: italic !important; font-size: 8pt !important; text-align: center !important; }
          </style>
        </head>
        <body>${cleanedHtml}</body>
        </html>
      `;

      const blob = await this._prepareWordImagesAndBuildBlob(tempDiv, buildQuestionsWordHtml, (img, dims) => {
        const alt = String(img.getAttribute('alt') || '');
        const natW = dims.width || 600;
        const natH = dims.height || 240;

        img.style.maxHeight = 'none';
        img.style.objectFit = '';

        if (alt === 'Kop Surat Sekolah') {
          const maxW = 665;
          const maxH = 105;
          const ratio = Math.min(maxW / natW, maxH / natH, 1);
          const targetW = Math.max(1, Math.round(natW * ratio));
          const targetH = Math.max(1, Math.round(natH * ratio));
          img.setAttribute('width', String(targetW));
          img.setAttribute('height', String(targetH));
          img.style.width = `${targetW}px`;
          img.style.height = `${targetH}px`;
          img.style.maxWidth = '100%';
        } else if (alt === 'Logo Sekolah') {
          img.setAttribute('width', '64');
          img.setAttribute('height', '64');
          img.style.width = '64px';
          img.style.height = '64px';
        } else {
          const maxW = layoutCols === 2 ? 305 : 600;
          const maxH = layoutCols === 2 ? 245 : 300;
          const maxScale = natW < 280 ? 1.55 : 1;
          const ratio = Math.min(maxW / natW, maxH / natH, maxScale);
          const targetW = Math.max(1, Math.round(natW * ratio));
          const targetH = Math.max(1, Math.round(natH * ratio));
          img.setAttribute('width', String(targetW));
          img.setAttribute('height', String(targetH));
          img.style.width = `${targetW}px`;
          img.style.height = `${targetH}px`;
        }
      }, [{ location: headerDocLocation, html: headerDocHtml }]);

      const subSlug = String(options.subject || 'Naskah_Soal').replace(/[^a-z0-9]+/gi, '_').replace(/^_+|_+$/g, '') || 'Naskah_Soal';
      const clsSlug = (options.classLevel && options.classLevel !== 'ALL')
        ? '_' + String(options.classLevel).replace(/[^a-z0-9]+/gi, '_').replace(/^_+|_+$/g, '')
        : '';
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Naskah_Soal_F4_${subSlug}${clsSlug}_${Date.now()}.doc`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      console.error("Gagal export Naskah Word:", err);
      alert("Gagal mengunduh file Word: " + (err && err.message ? err.message : "Terjadi kesalahan."));
    } finally {
      if (btnDoc) {
        btnDoc.disabled = false;
        btnDoc.innerHTML = prevBtnHtml;
      }
    }
  }

  printQuestionsDirect(questionsList, options = {}) {
    if (!questionsList || questionsList.length === 0) {
      alert("Tidak ada soal yang dipilih untuk dicetak.");
      return;
    }
    const printArea = document.getElementById('printableQuestionsArea');
    if (!printArea) {
      window.print();
      return;
    }
    try { window.getSelection && window.getSelection().removeAllRanges(); } catch (e) {}
    printArea.innerHTML = this.generateExamPaperHtml(questionsList, options);
    printArea.classList.remove('hidden');
    document.body.classList.add('printing-questions');
    setTimeout(() => {
      window.print();
      setTimeout(() => {
        printArea.classList.add('hidden');
        document.body.classList.remove('printing-questions');
      }, 1000);
    }, 250);
  }

  // ===================== ANALISIS BUTIR SOAL (TINGKAT KESUKARAN & DAYA PEMBEDA) =====================
  computeItemAnalysis(questionsList = []) {
    const rawResults = this._getCachedResults();
    const validResults = Array.isArray(rawResults)
      ? rawResults.filter(r => r && r.student?.nisn !== '__CBT_STATE__' && r.examTitle !== '__CBT_LIVE_SESSION__' && Array.isArray(r.detailedAnswers) && r.detailedAnswers.length > 0)
      : [];

    // Ambil 1 entri paling relevan (terbaru) per kombinasi siswa + mapel agar peserta pengulang tidak menggandakan bobot
    const uniqueResultMap = new Map();
    validResults.forEach(r => {
      const nisn = String(r.student?.nisn || r.student?.name || '').trim().toUpperCase();
      const subj = String(r.subject || '').trim().toLowerCase();
      const key = `${nisn}__${subj}`;
      if (!uniqueResultMap.has(key)) {
        uniqueResultMap.set(key, r);
      }
    });
    const dedupedResults = Array.from(uniqueResultMap.values());

    const normalizeText = (txt) => String(txt || '').replace(/\s+/g, ' ').trim().toLowerCase();

    const items = (questionsList || [])
      .filter(q => !this.isPassageItem(q))
      .map((q, idx) => {
      const qId = q.id;
      const qTextNorm = normalizeText(q.question);
      const qSubjNorm = String(q.subject || '').trim().toLowerCase();

      const observations = [];

      dedupedResults.forEach(res => {
        const resSubjNorm = String(res.subject || '').trim().toLowerCase();
        const details = res.detailedAnswers || [];
        let matchedDetail = details.find(d => d && d.questionId && qId && String(d.questionId) === String(qId));

        if (!matchedDetail && qTextNorm) {
          const sameSubject = !qSubjNorm || qSubjNorm === 'umum' || resSubjNorm === qSubjNorm || resSubjNorm.includes(qSubjNorm) || qSubjNorm.includes(resSubjNorm);
          if (sameSubject) {
            matchedDetail = details.find(d => d && normalizeText(d.questionText) === qTextNorm);
          }
        }

        if (!matchedDetail) return;

        const maxScore = Number(matchedDetail.maxScore || q.weight || 10);
        let itemScore = 0;
        if (maxScore > 0 && matchedDetail.earnedScore !== undefined && matchedDetail.earnedScore !== null) {
          itemScore = Math.min(1, Math.max(0, Number(matchedDetail.earnedScore) / maxScore));
        } else {
          itemScore = (matchedDetail.isFullyCorrect || matchedDetail.status === 'correct') ? 1 : 0;
        }

        observations.push({
          nisn: String(res.student?.nisn || ''),
          totalScore: Number(res.finalScore || 0),
          itemScore,
          status: matchedDetail.status || (itemScore >= 0.999 ? 'correct' : 'incorrect')
        });
      });

      const n = observations.length;
      const correctCount = observations.filter(o => o.itemScore >= 0.999 || o.status === 'correct').length;
      const partialCount = observations.filter(o => o.itemScore > 0 && o.itemScore < 0.999).length;
      const unattemptedCount = observations.filter(o => o.status === 'unattempted').length;
      const incorrectCount = Math.max(0, n - correctCount - partialCount - unattemptedCount);

      let difficulty = null;
      let difficultyLabel = 'Belum Ada Data';
      let difficultyTone = 'slate';

      if (n > 0) {
        const sumScore = observations.reduce((acc, o) => acc + o.itemScore, 0);
        difficulty = Math.round((sumScore / n) * 100) / 100;
        if (difficulty < 0.30) {
          difficultyLabel = 'Sukar';
          difficultyTone = 'rose';
        } else if (difficulty <= 0.70) {
          difficultyLabel = 'Sedang';
          difficultyTone = 'emerald';
        } else {
          difficultyLabel = 'Mudah';
          difficultyTone = 'sky';
        }
      }

      let discrimination = null;
      let discriminationLabel = n === 1 ? 'Min. 2 Siswa' : 'Belum Ada Data';
      let discriminationTone = 'slate';
      let upperRate = null;
      let lowerRate = null;
      let groupSize = 0;

      if (n >= 2) {
        const sorted = [...observations].sort((a, b) => {
          if (b.totalScore !== a.totalScore) return b.totalScore - a.totalScore;
          return b.itemScore - a.itemScore;
        });
        groupSize = n >= 20 ? Math.max(1, Math.round(n * 0.27)) : Math.max(1, Math.floor(n / 2));
        const upperGroup = sorted.slice(0, groupSize);
        const lowerGroup = sorted.slice(sorted.length - groupSize);

        upperRate = upperGroup.reduce((acc, o) => acc + o.itemScore, 0) / groupSize;
        lowerRate = lowerGroup.reduce((acc, o) => acc + o.itemScore, 0) / groupSize;
        discrimination = Math.round((upperRate - lowerRate) * 100) / 100;

        if (discrimination < 0) {
          discriminationLabel = 'Negatif';
          discriminationTone = 'red';
        } else if (discrimination < 0.20) {
          discriminationLabel = 'Jelek';
          discriminationTone = 'orange';
        } else if (discrimination < 0.30) {
          discriminationLabel = 'Cukup';
          discriminationTone = 'amber';
        } else if (discrimination < 0.40) {
          discriminationLabel = 'Baik';
          discriminationTone = 'blue';
        } else {
          discriminationLabel = 'Sangat Baik';
          discriminationTone = 'emerald';
        }
      }

      let qualityStatus = 'no_data';
      let qualityLabel = 'Belum Ada Data';
      let recommendation = 'Belum ada data hasil ujian siswa yang memuat butir soal ini.';

      if (n === 1) {
        qualityStatus = 'no_data';
        qualityLabel = 'Data Minim (1 Siswa)';
        recommendation = 'Butuh minimal 2 siswa menyelesaikan ujian untuk menghitung daya pembeda.';
      } else if (n >= 2) {
        if (discrimination < 0) {
          qualityStatus = 'bad';
          qualityLabel = 'Bermasalah (D < 0)';
          recommendation = 'Periksa kunci jawaban atau redaksi soal — kelompok nilai rendah justru lebih banyak benar.';
        } else if (discrimination < 0.20) {
          qualityStatus = 'bad';
          qualityLabel = 'Revisi / Ganti';
          recommendation = 'Daya pembeda rendah (< 0,20). Soal belum mampu membedakan siswa paham dan belum paham.';
        } else if (discrimination < 0.30 || difficulty < 0.15 || difficulty > 0.90) {
          qualityStatus = 'revise';
          qualityLabel = 'Perlu Revisi';
          if (difficulty > 0.90) {
            recommendation = 'Soal terlalu mudah (P > 0,90). Pertajam opsi pengecoh agar lebih menantang.';
          } else if (difficulty < 0.15) {
            recommendation = 'Soal terlalu sukar (P < 0,15). Periksa kejelasan kalimat soal atau kesesuaian materi.';
          } else {
            recommendation = 'Daya pembeda cukup (0,20–0,29). Perbaiki pengecoh agar mendekati ≥ 0,30.';
          }
        } else {
          qualityStatus = 'good';
          qualityLabel = 'Layak / Baik';
          recommendation = 'Kualitas butir soal baik: tingkat kesukaran dan daya pembeda sudah ideal.';
        }
      }

      return {
        index: idx + 1,
        questionId: qId,
        subject: q.subject || 'Umum',
        classLevel: q.classLevel || 'Semua Kelas',
        type: q.type || 'single',
        questionText: q.question || '',
        n,
        correctCount,
        partialCount,
        incorrectCount,
        unattemptedCount,
        difficulty,
        difficultyLabel,
        difficultyTone,
        discrimination,
        discriminationLabel,
        discriminationTone,
        groupSize,
        upperRate: upperRate !== null ? Math.round(upperRate * 100) / 100 : null,
        lowerRate: lowerRate !== null ? Math.round(lowerRate * 100) / 100 : null,
        qualityStatus,
        qualityLabel,
        recommendation
      };
    });

    const summary = {
      totalQuestions: items.length,
      analyzedCount: items.filter(it => it.n >= 2).length,
      goodCount: items.filter(it => it.qualityStatus === 'good').length,
      reviseCount: items.filter(it => it.qualityStatus === 'revise').length,
      badCount: items.filter(it => it.qualityStatus === 'bad').length,
      noDataCount: items.filter(it => it.qualityStatus === 'no_data').length,
      totalUniqueRespondents: dedupedResults.length
    };

    return { items, summary };
  }

  exportItemAnalysisExcel(analysisItems = [], meta = {}) {
    if (typeof XLSX === 'undefined') {
      alert("Library Excel belum dimuat. Pastikan koneksi internet aktif.");
      return;
    }
    if (!analysisItems || analysisItems.length === 0) {
      alert("Belum ada butir soal untuk diekspor.");
      return;
    }

    const schoolCfg = this.getSchoolConfig();
    const typeLabel = (t) => t === 'multiple' ? 'PG Kompleks' : (t === 'true_false' ? 'Benar/Salah' : 'PG Tunggal');

    const rows = analysisItems.map(it => ({
      'No': it.index,
      'Mata Pelajaran': this._safeExcelCell(it.subject),
      'Tingkat/Kelas': this._safeExcelCell(it.classLevel),
      'Tipe Soal': this._safeExcelCell(typeLabel(it.type)),
      'Ringkasan Soal': this._safeExcelCell(String(it.questionText || '').replace(/\s+/g, ' ').slice(0, 140)),
      'Responden (N)': it.n,
      'Benar': it.correctCount,
      'Parsial': it.partialCount,
      'Salah': it.incorrectCount,
      'Kosong': it.unattemptedCount,
      'Tingkat Kesukaran (P)': it.difficulty !== null ? it.difficulty.toFixed(2) : '-',
      'Kategori Kesukaran': this._safeExcelCell(it.difficultyLabel),
      'Proporsi Kelompok Atas (PA)': it.upperRate !== null ? it.upperRate.toFixed(2) : '-',
      'Proporsi Kelompok Bawah (PB)': it.lowerRate !== null ? it.lowerRate.toFixed(2) : '-',
      'Daya Pembeda (D)': it.discrimination !== null ? it.discrimination.toFixed(2) : '-',
      'Kategori Daya Pembeda': this._safeExcelCell(it.discriminationLabel),
      'Status Kualitas': this._safeExcelCell(it.qualityLabel),
      'Rekomendasi Evaluasi': this._safeExcelCell(it.recommendation)
    }));

    const ws = XLSX.utils.json_to_sheet(rows);
    ws['!cols'] = [
      { wch: 5 }, { wch: 20 }, { wch: 14 }, { wch: 14 }, { wch: 46 },
      { wch: 13 }, { wch: 8 }, { wch: 8 }, { wch: 8 }, { wch: 8 },
      { wch: 20 }, { wch: 18 }, { wch: 22 }, { wch: 22 }, { wch: 18 },
      { wch: 20 }, { wch: 20 }, { wch: 45 }
    ];

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Analisis Butir Soal');

    const slug = String(meta.subject || schoolCfg.schoolName || 'Bank_Soal').replace(/[^a-z0-9]+/gi, '_');
    XLSX.writeFile(wb, `Analisis_Butir_Soal_${slug}_${Date.now()}.xlsx`);
  }

  // ===================== CEK KELAYAKAN TEKNIS PRA-UJIAN =====================
  auditQuestionsPreExam(questionsList = []) {
    const normalizeText = (txt) => String(txt || '').replace(/\s+/g, ' ').trim().toLowerCase();

    // Deteksi duplikat teks soal pada mapel yang sama
    const questionTextCounts = new Map();
    (questionsList || []).forEach(q => {
      const qNorm = normalizeText(q.question);
      if (qNorm.length >= 15) {
        const key = `${normalizeText(q.subject || 'umum')}__${qNorm}`;
        questionTextCounts.set(key, (questionTextCounts.get(key) || 0) + 1);
      }
    });

    const scorableSource = (questionsList || []).filter(q => !this.isPassageItem(q));
    const items = scorableSource.map((q, idx) => {
      const errors = [];
      const warnings = [];
      const type = q.type || 'single';
      const qText = String(q.question || '').trim();
      const hasImage = Boolean(q.image && String(q.image).trim() !== '');
      const hasTable = Boolean(q.tableData && Array.isArray(q.tableData.rows) && q.tableData.rows.length > 0);
      const hasChart = Boolean(q.chartData && Array.isArray(q.chartData.nodes) && q.chartData.nodes.length > 0);
      const hasStimulus = Boolean(q.passageText || q.passageTable || q.passageChart);

      if (!qText && !hasImage && !hasTable && !hasChart && !hasStimulus) {
        errors.push('Teks pertanyaan, gambar, tabel, dan bagan sama-sama kosong.');
      } else if (qText && qText.length < 8 && !hasImage && !hasTable && !hasChart && !hasStimulus) {
        warnings.push('Teks pertanyaan terlalu singkat (< 8 karakter).');
      }

      const weight = Number(q.weight);
      if (!Number.isFinite(weight) || weight <= 0) {
        errors.push('Bobot nilai soal harus lebih dari 0.');
      }

      if (type === 'single' || type === 'multiple') {
        const opts = Array.isArray(q.options) ? q.options : [];
        if (opts.length < 2) {
          errors.push('Opsi pilihan jawaban kurang dari 2.');
        }

        const optTables = (q.optionTables && typeof q.optionTables === 'object') ? q.optionTables : {};
        const emptyKeys = opts
          .filter(o => {
            if (!o) return true;
            const k = String(o.key || '').trim().toUpperCase();
            const hasOptTxt = String(o.text || '').trim() !== '';
            const hasOptTbl = Boolean(optTables[k] && Array.isArray(optTables[k].rows) && optTables[k].rows.length > 0);
            return !hasOptTxt && !hasOptTbl;
          })
          .map(o => o?.key || '?');
        if (this.isEmptyOptionsQuestion(q)) {
          errors.push('Opsi A–D kosong! Jika ini teks Wacana, klik "Jadikan Wacana Tanpa Nomor".');
        } else if (emptyKeys.length > 0) {
          errors.push(`Teks/tabel opsi ${emptyKeys.join(', ')} masih kosong.`);
        }

        const seenOptTexts = new Map();
        const dupPairs = [];
        opts.forEach(o => {
          const k = String(o?.key || '').trim().toUpperCase();
          if (optTables[k] && Array.isArray(optTables[k].rows) && optTables[k].rows.length > 0) return;
          const t = normalizeText(o?.text);
          if (!t) return;
          if (seenOptTexts.has(t)) {
            dupPairs.push(`${seenOptTexts.get(t)} & ${o.key || '?'}`);
          } else {
            seenOptTexts.set(t, o.key || '?');
          }
        });
        if (dupPairs.length > 0) {
          errors.push(`Opsi jawaban kembar (${dupPairs.join(', ')}).`);
        }

        const validKeys = opts.map(o => String(o?.key || '').trim().toUpperCase()).filter(Boolean);
        if (type === 'single') {
          const ansKey = String(q.correctAnswer || '').trim().toUpperCase();
          if (!ansKey) {
            errors.push('Kunci jawaban PG Tunggal belum dipilih.');
          } else if (!validKeys.includes(ansKey)) {
            errors.push(`Kunci jawaban "${ansKey}" tidak cocok dengan opsi tersedia.`);
          }
        } else {
          const ansKeys = Array.isArray(q.correctAnswer)
            ? q.correctAnswer.map(k => String(k || '').trim().toUpperCase()).filter(Boolean)
            : (q.correctAnswer ? [String(q.correctAnswer).trim().toUpperCase()] : []);
          if (ansKeys.length === 0) {
            errors.push('Kunci jawaban PG Kompleks belum dipilih.');
          } else {
            const missingKeys = ansKeys.filter(k => !validKeys.includes(k));
            if (missingKeys.length > 0) {
              errors.push(`Kunci "${missingKeys.join(', ')}" tidak ditemukan di opsi.`);
            }
            if (ansKeys.length === 1) {
              warnings.push('PG Kompleks hanya memiliki 1 kunci benar (sebaiknya ≥ 2).');
            }
          }
        }
      } else if (type === 'true_false') {
        const stmts = Array.isArray(q.statements) ? q.statements : [];
        if (stmts.length === 0) {
          errors.push('Belum ada pernyataan Benar/Salah.');
        } else {
          if (stmts.length < 2) {
            warnings.push('Pernyataan Benar/Salah baru 1 (disarankan minimal 2).');
          }
          const emptyStmtCount = stmts.filter(s => !s || String(s.text || '').trim() === '').length;
          if (emptyStmtCount > 0) {
            errors.push(`Ada ${emptyStmtCount} pernyataan yang teksnya masih kosong.`);
          }
          const invalidCorrectCount = stmts.filter(s => !s || !['B', 'S'].includes(String(s.correct || '').trim().toUpperCase())).length;
          if (invalidCorrectCount > 0) {
            errors.push(`Ada ${invalidCorrectCount} pernyataan yang belum punya kunci B/S.`);
          }
          const stmtNormSet = new Set();
          let hasDupStmt = false;
          stmts.forEach(s => {
            const t = normalizeText(s?.text);
            if (!t) return;
            if (stmtNormSet.has(t)) hasDupStmt = true;
            stmtNormSet.add(t);
          });
          if (hasDupStmt) {
            warnings.push('Ada pernyataan Benar/Salah yang redaksinya kembar.');
          }
        }
      } else {
        errors.push(`Tipe soal "${type}" tidak dikenal.`);
      }

      const subjClean = String(q.subject || '').trim();
      if (!subjClean || subjClean.toLowerCase() === 'umum') {
        warnings.push('Mata pelajaran masih Umum/belum ditentukan.');
      }

      const qNorm = normalizeText(q.question);
      if (qNorm.length >= 15) {
        const dupKey = `${normalizeText(q.subject || 'umum')}__${qNorm}`;
        if ((questionTextCounts.get(dupKey) || 0) > 1) {
          warnings.push('Redaksi pertanyaan terindikasi duplikat dengan soal lain.');
        }
      }

      let status = 'ready';
      let statusLabel = 'Siap Diujikan';
      if (errors.length > 0) {
        status = 'error';
        statusLabel = 'Perlu Perbaikan';
      } else if (warnings.length > 0) {
        status = 'warning';
        statusLabel = 'Perlu Dicek';
      }

      return {
        index: idx + 1,
        questionId: q.id,
        subject: q.subject || 'Umum',
        classLevel: q.classLevel || 'Semua Kelas',
        type,
        weight: Number.isFinite(weight) ? weight : 0,
        questionText: q.question || '',
        hasImage,
        errors,
        warnings,
        status,
        statusLabel
      };
    });

    const totalQuestions = items.length;
    const readyCount = items.filter(it => it.status === 'ready').length;
    const warningCount = items.filter(it => it.status === 'warning').length;
    const errorCount = items.filter(it => it.status === 'error').length;
    const totalWeight = items.reduce((acc, it) => acc + (it.weight > 0 ? it.weight : 0), 0);
    const readyPercent = totalQuestions > 0 ? Math.round((readyCount / totalQuestions) * 100) : 0;

    return {
      items,
      summary: {
        totalQuestions,
        readyCount,
        warningCount,
        errorCount,
        totalWeight,
        readyPercent
      }
    };
  }

  exportPreExamAuditExcel(auditItems = [], meta = {}) {
    if (typeof XLSX === 'undefined') {
      alert("Library Excel belum dimuat. Pastikan koneksi internet aktif.");
      return;
    }
    if (!auditItems || auditItems.length === 0) {
      alert("Belum ada butir soal untuk diekspor.");
      return;
    }

    const schoolCfg = this.getSchoolConfig();
    const typeLabel = (t) => t === 'multiple' ? 'PG Kompleks' : (t === 'true_false' ? 'Benar/Salah' : 'PG Tunggal');

    const rows = auditItems.map(it => ({
      'No': it.index,
      'Mata Pelajaran': this._safeExcelCell(it.subject),
      'Tingkat/Kelas': this._safeExcelCell(it.classLevel),
      'Tipe Soal': this._safeExcelCell(typeLabel(it.type)),
      'Bobot': it.weight,
      'Ringkasan Soal': this._safeExcelCell(String(it.questionText || '').replace(/\s+/g, ' ').slice(0, 140)),
      'Status Kelayakan': this._safeExcelCell(it.statusLabel),
      'Temuan Kritis (Wajib Perbaiki)': this._safeExcelCell(it.errors.length > 0 ? it.errors.join(' | ') : '-'),
      'Catatan Tambahan': this._safeExcelCell(it.warnings.length > 0 ? it.warnings.join(' | ') : '-')
    }));

    const ws = XLSX.utils.json_to_sheet(rows);
    ws['!cols'] = [
      { wch: 5 }, { wch: 20 }, { wch: 14 }, { wch: 14 }, { wch: 8 },
      { wch: 46 }, { wch: 18 }, { wch: 42 }, { wch: 38 }
    ];

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Cek Kelayakan Pra-Ujian');

    const slug = String(meta.subject || schoolCfg.schoolName || 'Bank_Soal').replace(/[^a-z0-9]+/gi, '_');
    XLSX.writeFile(wb, `Cek_Pra_Ujian_${slug}_${Date.now()}.xlsx`);
  }

  getTeacherQuestionProgressList() {
    const allQuestions = window.examEngine && Array.isArray(window.examEngine.questions)
      ? window.examEngine.questions
      : [];
    const realQuestions = allQuestions.filter(q => q && !this.isPassageItem(q) && !this.isTrialQuestion(q));
    const trialQuestions = allQuestions.filter(q => q && !this.isPassageItem(q) && this.isTrialQuestion(q));

    const matchesSub = (qSub, target) => (window.examEngine && window.examEngine.matchesSubject)
      ? window.examEngine.matchesSubject(qSub, target)
      : String(qSub || '').toLowerCase() === String(target || '').toLowerCase();
    const matchesCls = (qCls, target) => (window.examEngine && window.examEngine.matchesClassLevel)
      ? window.examEngine.matchesClassLevel(qCls, target)
      : true;

    return (this.teachers || [])
      .filter(t => t && t.role !== 'admin' && t.role !== 'pengawas' && t.id !== 'admin')
      .map(t => {
        const subjects = this.getTeacherSubjectsList(t);
        const teacherClasses = t.classes ? this.parseTeacherClasses(t.classes) : [];
        const teacherNameLow = String(t.name || '').trim().toLowerCase();

        const isTeacherClassMatch = (q) => {
          if (teacherClasses.length === 0) return true;
          const qCls = String(q.classLevel || 'Semua Kelas').trim();
          return matchesCls(qCls, teacherClasses.join(', '));
        };

        const isCreatedByTeacher = (q) => {
          const cb = String(q.createdBy || '').trim().toLowerCase();
          return Boolean(teacherNameLow && cb && cb === teacherNameLow);
        };

        const subjectBreakdown = subjects.map(subj => {
          const qs = realQuestions.filter(q => {
            const qSub = String(q.subject || '').trim();
            if (!qSub || qSub.toLowerCase() === 'umum') return false;
            return matchesSub(qSub, subj) && isTeacherClassMatch(q);
          });
          return {
            subject: subj,
            total: qs.length,
            createdByMe: qs.filter(isCreatedByTeacher).length,
            single: qs.filter(q => (q.type || 'single') === 'single').length,
            multiple: qs.filter(q => q.type === 'multiple').length,
            trueFalse: qs.filter(q => q.type === 'true_false').length
          };
        });

        const uniqueMatchingIds = new Set();
        const matchingQuestions = [];
        realQuestions.forEach((q, idx) => {
          const qSub = String(q.subject || '').trim();
          if (!qSub || qSub.toLowerCase() === 'umum') return;
          if (!isTeacherClassMatch(q)) return;
          if (subjects.some(subj => matchesSub(qSub, subj))) {
            const key = q.id !== undefined ? String(q.id) : `idx_${idx}`;
            if (!uniqueMatchingIds.has(key)) {
              uniqueMatchingIds.add(key);
              matchingQuestions.push(q);
            }
          }
        });

        const uniqueTrialIds = new Set();
        trialQuestions.forEach((q, idx) => {
          const qSub = String(q.subject || '').trim();
          if (!qSub || qSub.toLowerCase() === 'umum') return;
          if (!isTeacherClassMatch(q)) return;
          if (subjects.some(subj => matchesSub(qSub, subj))) {
            const key = q.id !== undefined ? String(q.id) : `trial_${idx}`;
            uniqueTrialIds.add(key);
          }
        });

        const createdByCount = matchingQuestions.filter(isCreatedByTeacher).length;

        return {
          teacher: t,
          subjects,
          teacherClasses,
          totalQuestions: matchingQuestions.length,
          trialQuestionsCount: uniqueTrialIds.size,
          createdByCount,
          singleCount: matchingQuestions.filter(q => (q.type || 'single') === 'single').length,
          multipleCount: matchingQuestions.filter(q => q.type === 'multiple').length,
          trueFalseCount: matchingQuestions.filter(q => q.type === 'true_false').length,
          subjectBreakdown
        };
      })
      .sort((a, b) => String(a.teacher.name || '').localeCompare(String(b.teacher.name || ''), 'id'));
  }

  // ===================== CETAK & DOWNLOAD KARTU LOGIN GURU (9,0 x 5,3 CM) =====================
  generateTeacherCardsHtml(list = this.teachers, examTitle = "UJIAN SEKOLAH BERBASIS KOMPUTER", startIndex = 0) {
    const teachersList = Array.isArray(list) ? list : [];
    if (teachersList.length === 0) {
      return '<div class="p-8 text-center text-slate-400 font-semibold">Belum ada data guru untuk ditampilkan.</div>';
    }

    const cfg = this.getSchoolConfig();
    const logoLeftHtml = cfg.logoLeft
      ? `<img src="${cfg.logoLeft}" alt="Logo Kiri" style="width:24px; height:24px; object-fit:contain; flex-shrink:0;">`
      : `<div style="width:23px; height:23px; border-radius:4px; background:#1e3a8a; color:#fff; display:flex; align-items:center; justify-content:center; font-weight:900; font-size:7.5px; flex-shrink:0;">DINAS</div>`;

    const logoRightHtml = cfg.logoRight
      ? `<img src="${cfg.logoRight}" alt="Logo Kanan" style="width:24px; height:24px; object-fit:contain; flex-shrink:0;">`
      : `<div style="width:23px; height:23px; border-radius:50%; background:#059669; color:#fff; display:flex; align-items:center; justify-content:center; font-weight:900; font-size:7.5px; flex-shrink:0;">SMP</div>`;

    const safeSubtitle = this.escapePrintHtml(cfg.schoolSubtitle || 'PEMERINTAH KABUPATEN MOJOKERTO — DINAS PENDIDIKAN');
    const safeSchoolName = this.escapePrintHtml(cfg.schoolName || 'SMP NEGERI 2 PACET');
    const safeExamTitle = this.escapePrintHtml(examTitle || 'UJIAN SEKOLAH BERBASIS KOMPUTER');
    const safeCity = this.escapePrintHtml(cfg.city || 'Pacet');
    const safeDate = this.escapePrintHtml(cfg.date || '');
    const safeHeadmaster = this.escapePrintHtml(cfg.headmasterName || '');
    const safeHeadmasterNip = this.escapePrintHtml(cfg.headmasterNip || '');
    const hmSigCardSrc = this._sanitizeSignatureDataUrl(cfg.headmasterSignature);
    const hmSigTeacherCardHtml = hmSigCardSrc
      ? `<div style="height:14px; display:flex; align-items:center; justify-content:center; overflow:hidden;"><img src="${hmSigCardSrc}" alt="TTD Kepala Sekolah" style="max-height:14px; max-width:66px; width:auto; height:auto; object-fit:contain; display:block; margin:0 auto;"></div>`
      : `<div style="height:11px;"></div>`;

    return teachersList.map((t, idx) => {
      const isAdmin = t && (t.role === 'admin' || t.id === 'admin');
      const isPengawas = Boolean(t && !isAdmin && String(t.role || '').toLowerCase() === 'pengawas');
      const roleLabel = isAdmin ? 'ADMIN' : (isPengawas ? 'PENGAWAS RUANG' : 'GURU MAPEL');
      const roleDetail = isAdmin ? 'Admin Utama' : (isPengawas ? 'Pengawas Ruang Ujian' : 'Guru Mata Pelajaran');
      const badgeBg = isAdmin ? '#f3e8ff' : (isPengawas ? '#ccfbf1' : '#dbeafe');
      const badgeText = isAdmin ? '#6b21a8' : (isPengawas ? '#0f766e' : '#1d4ed8');
      const badgeBorder = isAdmin ? '#c084fc' : (isPengawas ? '#5eead4' : '#93c5fd');

      const nipText = this.escapePrintHtml(t?.nip || (isAdmin ? 'admin' : '-'));
      const nameText = this.escapePrintHtml(t?.name || '-');
      const subjectTokens = typeof this.splitSubjectTokens === 'function' ? this.splitSubjectTokens(t?.subject || '') : [];
      const subjectText = isPengawas
        ? 'Sesuai Jadwal Ruang Ujian'
        : this.escapePrintHtml(subjectTokens.length > 0 ? subjectTokens.join(', ') : (t?.subject || (isAdmin ? 'Semua Mapel' : '-')));
      const parsedClasses = t?.classes && typeof this.parseTeacherClasses === 'function' ? this.parseTeacherClasses(t.classes) : [];
      const weeklySched = isPengawas && typeof this.normalizePengawasRoomSchedule === 'function'
        ? this.normalizePengawasRoomSchedule(t?.roomSchedule)
        : {};
      const weeklyEntries = Object.entries(weeklySched);
      const shortDayMap = { Senin: 'Sen', Selasa: 'Sel', Rabu: 'Rab', Kamis: 'Kam', Jumat: 'Jum', Sabtu: 'Sab' };
      const pengawasRoomCardText = weeklyEntries.length > 0
        ? weeklyEntries.map(([d, rm]) => `${shortDayMap[d] || d}:${rm}`).join(' • ')
        : (parsedClasses.length > 0 ? parsedClasses.join(', ') : 'Fleksibel (Pilih di Ruang)');
      const classesText = this.escapePrintHtml(isAdmin ? 'Semua Kelas' : (isPengawas ? pengawasRoomCardText : (parsedClasses.length > 0 ? parsedClasses.join(', ') : (t?.classes || 'Semua Kelas'))));
      const pinText = this.escapePrintHtml(t?.pin || (isAdmin ? 'admin123' : (isPengawas ? 'pengawas123' : 'guru123')));

      return `
      <div class="exam-card-9x5" style="width:9.0cm; height:5.3cm; max-width:9.0cm; max-height:5.3cm; border:1.6px solid #0f172a; border-radius:8px; padding:5px 7px; background:#ffffff; box-sizing:border-box; display:flex; flex-direction:column; justify-content:space-between; font-family:'Plus Jakarta Sans', Arial, sans-serif; overflow:hidden; position:relative; page-break-inside:avoid; break-inside:avoid;">

        <!-- KOP SURAT KARTU LOGIN GURU / PENGAWAS -->
        <div style="border-bottom:1.5px solid #0f172a; padding-bottom:2.5px; display:flex; align-items:center; justify-content:space-between; gap:5px;">
          ${logoLeftHtml}
          <div style="flex:1; text-align:center; min-width:0;">
            <div style="font-size:6.4px; font-weight:700; color:#475569; text-transform:uppercase; letter-spacing:0.2px; line-height:1.1; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${safeSubtitle}</div>
            <div style="font-size:8.8px; font-weight:900; color:#0f172a; text-transform:uppercase; letter-spacing:0.2px; line-height:1.15; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${safeSchoolName}</div>
            <div style="font-size:6.6px; font-weight:800; color:${isAdmin ? '#6b21a8' : (isPengawas ? '#0f766e' : '#2563eb')}; text-transform:uppercase; letter-spacing:0.2px; line-height:1.1; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">KARTU LOGIN ${isAdmin ? 'ADMIN' : (isPengawas ? 'PENGAWAS RUANG' : 'GURU')} &bull; ${safeExamTitle}</div>
          </div>
          ${logoRightHtml}
        </div>

        <!-- ISI DATA AKUN LOGIN GURU -->
        <div style="display:flex; gap:5px; align-items:stretch; margin-top:2px; flex:1; min-height:0;">

          <div style="flex:1; min-width:0; color:#0f172a;">
            <table style="width:100%; border-collapse:collapse; font-size:7.4px; line-height:1.22;">
              <tr>
                <td style="width:52px; color:#475569; font-weight:600; padding:1px 0; white-space:nowrap; vertical-align:top;">NIP / ID</td>
                <td style="width:6px; font-weight:700; padding:1px 0; vertical-align:top;">:</td>
                <td style="font-weight:900; color:#1d4ed8; font-family:monospace; font-size:8px; padding:1px 0; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; max-width:170px;">${nipText}</td>
              </tr>
              <tr>
                <td style="color:#475569; font-weight:600; padding:1px 0; white-space:nowrap; vertical-align:top;">Nama Guru</td>
                <td style="font-weight:700; padding:1px 0; vertical-align:top;">:</td>
                <td style="font-weight:800; color:#0f172a; padding:1px 0; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; max-width:170px;">${nameText}</td>
              </tr>
              <tr>
                <td style="color:#475569; font-weight:600; padding:1px 0; white-space:nowrap; vertical-align:top;">Status</td>
                <td style="font-weight:700; padding:1px 0; vertical-align:top;">:</td>
                <td style="color:#1e293b; font-weight:700; padding:1px 0; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; max-width:170px;">${roleDetail}</td>
              </tr>
              <tr>
                <td style="color:#475569; font-weight:600; padding:1px 0; white-space:nowrap; vertical-align:top;">Mapel</td>
                <td style="font-weight:700; padding:1px 0; vertical-align:top;">:</td>
                <td style="color:#0f172a; font-weight:700; padding:1px 0; max-width:170px;">
                  <div style="font-size:7px; line-height:1.2; max-height:19px; overflow:hidden; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical;">${subjectText}</div>
                </td>
              </tr>
              <tr>
                <td style="color:#475569; font-weight:600; padding:1px 0; white-space:nowrap; vertical-align:top;">Kelas</td>
                <td style="font-weight:700; padding:1px 0; vertical-align:top;">:</td>
                <td style="font-weight:800; color:#4338ca; padding:1px 0; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; max-width:170px; font-size:7.1px;">${classesText}</td>
              </tr>
              <tr>
                <td style="color:#475569; font-weight:600; padding:1px 0; white-space:nowrap; vertical-align:top;">Password</td>
                <td style="font-weight:700; padding:1px 0; vertical-align:top;">:</td>
                <td style="font-weight:900; color:#047857; font-family:monospace; font-size:8px; padding:1px 0; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; max-width:170px;">${pinText}</td>
              </tr>
            </table>
          </div>

          <!-- KOLOM KANAN: BADGE ROLE + TANDA TANGAN KEPALA SEKOLAH -->
          <div style="width:74px; display:flex; flex-direction:column; align-items:center; justify-content:space-between; flex-shrink:0;">
            <div style="width:100%; border:1px solid ${badgeBorder}; background:${badgeBg}; color:${badgeText}; border-radius:5px; padding:3px 2px; text-align:center;">
              <div style="font-size:6.2px; font-weight:900; letter-spacing:0.2px; line-height:1.1;">${roleLabel}</div>
              <div style="font-size:5.5px; font-weight:700; color:#475569; margin-top:1.5px; line-height:1.1;">Tab Admin/Guru</div>
            </div>

            <div style="text-align:center; font-size:5.9px; line-height:1.12; margin-top:2px; width:100%;">
              <div style="color:#475569; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${safeCity}, ${safeDate}</div>
              <div style="font-weight:700; color:#0f172a;">Kepala Sekolah,</div>
              ${hmSigTeacherCardHtml}
              <div><span style="display:inline-block; font-weight:800; color:#0f172a; border-bottom:0.8px solid #0f172a; padding-bottom:0.5px; line-height:1.2; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; max-width:74px;">${safeHeadmaster}</span></div>
              <div style="color:#64748b; font-size:5.1px; margin-top:1.5px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; max-width:74px;">NIP. ${safeHeadmasterNip}</div>
            </div>
          </div>

        </div>

        <!-- FOOTER KARTU -->
        <div style="border-top:0.8px dashed #cbd5e1; padding-top:2px; display:flex; justify-content:flex-end; font-size:6.1px; color:#64748b; font-weight:600;">
          <span>No. Urut: ${startIndex + idx + 1}</span>
        </div>

      </div>
    `;
    }).join('');
  }

  buildPaginatedTeacherCardsPagesHtml(list, examTitle = "UJIAN SEKOLAH BERBASIS KOMPUTER") {
    const items = Array.isArray(list) ? list : [];
    const perPage = 8; // 2 kolom x 4 baris agar presisi di A4 dan tidak pernah terpotong
    const totalPages = Math.max(1, Math.ceil(items.length / perPage));
    const cfg = this.getSchoolConfig();
    const safeSchoolName = this.escapePrintHtml(cfg.schoolName || 'SMP NEGERI 2 PACET');
    const stampText = this.escapePrintHtml(this.getPrintStampText());
    const pages = [];

    for (let p = 0; p < totalPages; p++) {
      const startIndex = p * perPage;
      const chunk = items.slice(startIndex, startIndex + perPage);
      const cardsHtml = this.generateTeacherCardsHtml(chunk, examTitle, startIndex);
      const pageBadge = totalPages > 1 ? ` &bull; Halaman ${p + 1} dari ${totalPages}` : '';
      const breakStyle = p < totalPages - 1 ? 'page-break-after:always; break-after:page;' : '';

      pages.push(`
        <div class="cbt-cards-page-sheet" style="width:210mm; margin:0 auto; padding:6mm 10mm; box-sizing:border-box; font-family:'Plus Jakarta Sans', Arial, sans-serif; background:#ffffff; color:#0f172a; ${breakStyle}">
          <div style="text-align:center; border-bottom:1.8px solid #0f172a; padding-bottom:4px; margin-bottom:7px;">
            <h2 style="font-size:12px; font-weight:900; margin:0; text-transform:uppercase; color:#0f172a;">${safeSchoolName} &mdash; KARTU LOGIN AKUN GURU (CBT)</h2>
            <p style="font-size:8.5px; color:#64748b; margin:2px 0 0 0;">Total: ${items.length} Akun${pageBadge}</p>
          </div>
          <div class="cards-grid-print" style="display:grid; grid-template-columns: repeat(2, 9.0cm); justify-content:center; gap:4.5mm 6mm;">
            ${cardsHtml}
          </div>
          <div class="cbt-print-footer-note" style="margin-top:8px; padding-top:3px; border-top:0.5px solid #cbd5e1; font-size:8px; color:#1d4ed8; font-style:italic; text-align:center; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${stampText}</div>
        </div>
      `);
    }

    return pages;
  }

  printTeacherCards(teachersToPrint, examTitle = "UJIAN SEKOLAH BERBASIS KOMPUTER") {
    const printArea = document.getElementById('printableCardsArea');
    if (!printArea) return;

    const list = Array.isArray(teachersToPrint) ? teachersToPrint : this.getAllTeachers();
    if (list.length === 0) {
      alert("Belum ada data guru untuk dicetak kartu loginnya.");
      return;
    }

    const pagesHtml = this.buildPaginatedTeacherCardsPagesHtml(list, examTitle);
    printArea.innerHTML = pagesHtml.join('');

    document.body.classList.add('printing-cards');
    printArea.classList.remove('hidden');

    setTimeout(() => {
      window.print();
      setTimeout(() => {
        document.body.classList.remove('printing-cards');
        printArea.classList.add('hidden');
      }, 1000);
    }, 250);
  }

  async downloadTeacherCardsPdf(teachersToPrint, examTitle = "UJIAN SEKOLAH BERBASIS KOMPUTER") {
    const list = Array.isArray(teachersToPrint) ? teachersToPrint : this.getAllTeachers();
    if (list.length === 0) {
      alert("Belum ada data guru untuk di-download kartu loginnya.");
      return;
    }

    if (typeof html2pdf === 'undefined' && typeof window !== 'undefined' && typeof window.cbtEnsureLib === 'function') {
      await window.cbtEnsureLib('html2pdf').catch(() => null);
    }

    if (typeof html2pdf === 'undefined') {
      this.printTeacherCards(list, examTitle);
      return;
    }

    const cfg = this.getSchoolConfig();
    const pagesHtml = this.buildPaginatedTeacherCardsPagesHtml(list, examTitle);
    const filename = `Kartu_Login_Guru_CBT_${(cfg.schoolName || 'SMPN2Pacet').replace(/\s+/g, '_')}_${Date.now()}.pdf`;
    const prevScrollX = window.scrollX || window.pageXOffset || 0;
    const prevScrollY = window.scrollY || window.pageYOffset || 0;

    try {
      const sheetOpt = {
        margin: [0, 0, 0, 0],
        filename,
        image: { type: 'jpeg', quality: 0.98 },
        html2canvas: {
          scale: pagesHtml.length > 20 ? 1.5 : 1.85,
          useCORS: true,
          logging: false,
          scrollX: 0,
          scrollY: 0,
          backgroundColor: '#ffffff',
          ignoreElements: (el) => {
            if (!el || !el.tagName) return false;
            const tag = el.tagName.toUpperCase();
            if (tag === 'SCRIPT' || tag === 'NOSCRIPT') return true;
            const doc = el.ownerDocument;
            if (doc && el.parentElement === doc.body) {
              const cls = typeof el.className === 'string' ? el.className : '';
              return !cls.includes('html2pdf__');
            }
            return false;
          },
          onclone: (clonedDoc) => {
            clonedDoc.documentElement.classList.remove('dark');
            if (clonedDoc.body) {
              clonedDoc.body.classList.remove('dark');
              clonedDoc.body.style.background = '#ffffff';
              clonedDoc.body.style.backgroundImage = 'none';
            }
            const container = clonedDoc.querySelector('.html2pdf__container');
            if (container) {
              container.style.left = '0px';
              container.style.right = 'auto';
              container.style.top = '0px';
              container.style.margin = '0px';
            }
          }
        },
        jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' }
      };

      const seedHtml = '<div style="width:10px;height:10px;background:#ffffff;"></div>';
      const pdfDoc = await html2pdf().set(sheetOpt).from(seedHtml).toPdf().get('pdf');

      for (let i = 0; i < pagesHtml.length; i++) {
        await new Promise(resolve => setTimeout(resolve, 0));
        const cleanPageHtml = pagesHtml[i]
          .replace(/page-break-after:\s*always;\s*/gi, '')
          .replace(/break-after:\s*page;\s*/gi, '');
        const canvas = await html2pdf().set(sheetOpt).from(cleanPageHtml).toCanvas().get('canvas');
        const imgData = canvas.toDataURL('image/jpeg', pagesHtml.length > 20 ? 0.86 : 0.92);

        if (i > 0) {
          pdfDoc.addPage('a4', 'portrait');
        }

        const pageW = 210;
        const maxPageH = 295;
        const naturalH = (canvas.height * pageW) / canvas.width;
        if (naturalH > maxPageH) {
          const ratio = maxPageH / naturalH;
          const fitW = pageW * ratio;
          const offsetX = (pageW - fitW) / 2;
          pdfDoc.addImage(imgData, 'JPEG', offsetX, 0, fitW, maxPageH, undefined, 'FAST');
        } else {
          pdfDoc.addImage(imgData, 'JPEG', 0, 0, pageW, naturalH, undefined, 'FAST');
        }
      }

      pdfDoc.save(filename);
    } catch (err) {
      console.error("Gagal download PDF kartu guru:", err);
      this.printTeacherCards(list, examTitle);
    } finally {
      window.scrollTo(prevScrollX, prevScrollY);
    }
  }

  // ===================== CETAK & DOWNLOAD DAFTAR HADIR PESERTA RESMI =====================
  buildAttendanceSheetHtml(studentsList = [], options = {}) {
    if (Array.isArray(options.roomGroups) && options.roomGroups.length > 0) {
      const chunksHtml = options.roomGroups.map((grp, idx) => {
        const subHtml = this.buildAttendanceSheetHtml(grp.students || [], {
          ...options,
          roomGroups: null,
          roomLabel: grp.roomLabel || '',
          serverRoom: grp.serverRoom || grp.roomLabel || options.serverRoom,
          isMixedRoom: grp.isMixedRoom !== undefined ? grp.isMixedRoom : true,
          pengawasName: grp.pengawasName !== undefined ? grp.pengawasName : options.pengawasName,
          pengawasNip: grp.pengawasNip !== undefined ? grp.pengawasNip : options.pengawasNip
        });
        if (idx === 0) return subHtml;
        return subHtml.replace(
          'class="attendance-paper-sheet"',
          'class="attendance-paper-sheet attendance-page-break"'
        );
      });
      return chunksHtml.join('');
    }

    const cfg = this.getSchoolConfig();
    const savedAtt = cfg.attendanceIdentity || this.getDefaultAttendanceIdentity(cfg);
    const examCfg = (typeof window !== 'undefined' && window.examEngine && window.examEngine.config) ? window.examEngine.config : {};

    const list = Array.isArray(studentsList) ? studentsList : [];
    const docTitle = String(options.docTitle || savedAtt.docTitle || 'DAFTAR HADIR PESERTA').trim().toUpperCase();
    const examTitle = String(options.examTitle || savedAtt.examTitle || examCfg.examTitle || 'ASESMEN SUMATIF AKHIR SEMESTER (ASAS)').trim().toUpperCase();
    const academicYear = String(options.academicYear || savedAtt.academicYear || 'TAHUN PELAJARAN 2026/2027').trim().toUpperCase();

    const cityRegency = String(options.cityRegency || savedAtt.cityRegency || 'KABUPATEN CIANJUR').trim();
    const cityCode = String(options.cityCode !== undefined ? options.cityCode : (savedAtt.cityCode || '')).trim();
    const schoolName = String(options.schoolName || savedAtt.schoolName || cfg.schoolName || 'SMP NEGERI 2 PACET').trim();
    const schoolCode = String(options.schoolCode !== undefined ? options.schoolCode : (savedAtt.schoolCode || '')).trim();
    const classLabel = String(options.classLabel || '').trim();
    const roomLabel = String(options.roomLabel || '').trim();
    const serverRoom = String(options.serverRoom || savedAtt.serverRoom || (roomLabel || (classLabel ? `Ruang Ujian ${classLabel}` : 'Ruang Ujian 1'))).trim();
    const session = String(options.session !== undefined ? options.session : (savedAtt.session || '1')).trim();
    const dayText = String(options.dayText !== undefined ? options.dayText : (savedAtt.dayText || '')).trim() || '....................';
    const dateText = String(options.dateText !== undefined ? options.dateText : (savedAtt.dateText || '')).trim() || '..............................';
    const timeRange = String(options.timeRange !== undefined ? options.timeRange : (savedAtt.timeRange || '07.30 - 09.30')).trim();
    const subjectName = String(options.subjectName !== undefined ? options.subjectName : (savedAtt.subjectName || examCfg.subject || '')).trim() || 'Semua Mata Pelajaran';
    const uniqueClassSet = new Set(list.map(s => String(s && s.class || '').trim()).filter(Boolean));
    const isMixedClasses = Boolean(options.isMixedRoom || uniqueClassSet.size > 1);
    const resolveSubjectForStudent = typeof options.resolveSubjectForStudent === 'function' ? options.resolveSubjectForStudent : null;

    const headmasterName = String(options.headmasterName || savedAtt.headmasterName || cfg.headmasterName || 'Kepala Sekolah').trim();
    const headmasterNip = String(options.headmasterNip !== undefined ? options.headmasterNip : (savedAtt.headmasterNip || cfg.headmasterNip || '')).trim();
    const pengawasName = String(options.pengawasName !== undefined ? options.pengawasName : (savedAtt.pengawasName || '')).trim();
    const pengawasNip = String(options.pengawasNip !== undefined ? options.pengawasNip : (savedAtt.pengawasNip || '')).trim();

    const notesRaw = String(options.notes !== undefined ? options.notes : (savedAtt.notes || '')).trim();
    const notesLines = notesRaw
      ? notesRaw.split(/\r?\n/).map(l => l.trim()).filter(Boolean)
      : [
          '1. Dibuat rangkap 2 (dua), masing-masing untuk arsip sekolah dan panitia ujian.',
          '2. Pengawas ruang menyilang Nama Peserta yang tidak hadir.',
          '3. Daftar hadir diserahkan kepada panitia ujian setelah sesi selesai.'
        ];
    const autoTotalStudents = options.autoTotalStudents !== undefined ? Boolean(options.autoTotalStudents) : Boolean(savedAtt.autoTotalStudents);
    const paperSize = String(options.paperSize || savedAtt.paperSize || 'F4').toUpperCase() === 'A4' ? 'A4' : 'F4';
    const reqRowsPerPage = parseInt(options.rowsPerPage || savedAtt.rowsPerPage || 25, 10);
    const rowsPerPage = (!isNaN(reqRowsPerPage) && reqRowsPerPage > 0) ? reqRowsPerPage : Math.max(list.length, 15);

    const customKopImg = options.kopSuratImage !== undefined ? options.kopSuratImage : (cfg.kopSuratImage || '');
    const logoLeftHtml = cfg.logoLeft
      ? `<img src="${cfg.logoLeft}" alt="Logo Dinas" style="width:62px; height:62px; object-fit:contain; display:block;">`
      : '';
    const logoRightHtml = cfg.logoRight
      ? `<img src="${cfg.logoRight}" alt="Logo Sekolah" style="width:62px; height:62px; object-fit:contain; display:block; margin-left:auto;">`
      : '';

    const kopHtml = (customKopImg && String(customKopImg).trim() !== '')
      ? `
        <div style="width:100%; margin:0 0 6px 0; padding:0; text-align:center;">
          <img src="${customKopImg}" alt="Kop Surat Sekolah" style="width:100%; max-height:110px; height:auto; object-fit:contain; display:block; margin:0 auto;">
        </div>
      `
      : `
        <table style="width:100%; border-collapse:collapse; margin:0 0 2px 0;">
          <tbody>
            <tr>
              <td style="width:70px; vertical-align:middle; text-align:left; padding-bottom:4px;">
                ${logoLeftHtml || '<div style="width:56px;height:56px;"></div>'}
              </td>
              <td style="vertical-align:middle; text-align:center; padding-bottom:4px;">
                <div style="font-size:11.5px; font-weight:600; letter-spacing:0.4px; text-transform:uppercase; line-height:1.2;">${this.escapePrintHtml(cfg.schoolSubtitle || 'PEMERINTAH KABUPATEN CIANJUR — DINAS PENDIDIKAN')}</div>
                <div style="font-size:16.5px; font-weight:800; letter-spacing:0.6px; text-transform:uppercase; line-height:1.2; margin-top:1px;">${this.escapePrintHtml(schoolName)}</div>
                <div style="font-size:9.5px; line-height:1.25; margin-top:2px;">${this.escapePrintHtml(cfg.schoolAddress || '')}</div>
              </td>
              <td style="width:70px; vertical-align:middle; text-align:right; padding-bottom:4px;">
                ${logoRightHtml || '<div style="width:56px;height:56px;"></div>'}
              </td>
            </tr>
          </tbody>
        </table>
        <div style="border-top:2.2px solid #000000; border-bottom:1px solid #000000; height:2px; margin-bottom:7px;"></div>
      `;

    const buildHeaderAndMeta = () => `
      ${kopHtml}
      <div style="text-align:center; font-weight:700; font-size:12px; line-height:1.3; text-transform:uppercase; margin-bottom:8px;">
        <div>${this.escapePrintHtml(docTitle)}</div>
        <div>${this.escapePrintHtml(examTitle)}</div>
        <div>${this.escapePrintHtml(academicYear)}</div>
      </div>

      <table style="width:100%; border-collapse:collapse; font-size:10.5px; line-height:1.35; margin-bottom:7px;">
        <tbody>
          <tr>
            <td style="width:20%; padding:1.5px 4px 1.5px 0; font-weight:600; vertical-align:bottom;">KOTA/KABUPATEN</td>
            <td style="width:2%; padding:1.5px 3px; vertical-align:bottom;">:</td>
            <td colspan="5" style="width:78%; padding:1.5px 0; vertical-align:bottom;">
              <div style="border-bottom:1px solid #000000; padding-bottom:1px; font-weight:600;">${this.escapePrintHtml(cityRegency)}</div>
            </td>
          </tr>
          <tr>
            <td style="padding:2px 4px 2px 0; font-weight:600; vertical-align:bottom;">SEKOLAH/MADRASAH</td>
            <td style="padding:2px 3px; vertical-align:bottom;">:</td>
            <td colspan="5" style="padding:2px 0; vertical-align:bottom;">
              <div style="border-bottom:1px solid #000000; padding-bottom:1px; font-weight:600;">${this.escapePrintHtml(schoolName)}</div>
            </td>
          </tr>
          <tr>
            <td style="padding:2px 4px 2px 0; font-weight:600; vertical-align:bottom;">ID SERVER / RUANG</td>
            <td style="padding:2px 3px; vertical-align:bottom;">:</td>
            <td colspan="5" style="padding:2px 0; vertical-align:bottom;">
              <div style="border-bottom:1px solid #000000; padding-bottom:1px; font-weight:600;">${this.escapePrintHtml(serverRoom)}</div>
            </td>
          </tr>
          <tr>
            <td style="width:20%; padding:2px 4px 2px 0; font-weight:600; vertical-align:bottom;">HARI</td>
            <td style="width:2%; padding:2px 3px; vertical-align:bottom;">:</td>
            <td style="width:41%; padding:2px 8px 2px 0; vertical-align:bottom;">
              <table style="width:100%; border-collapse:collapse;">
                <tbody>
                  <tr>
                    <td style="width:36%; border-bottom:1px solid #000000; padding-bottom:1px; font-weight:600;">${this.escapePrintHtml(dayText)}</td>
                    <td style="width:24%; padding:0 4px 1px 8px; font-weight:600; white-space:nowrap;">TANGGAL :</td>
                    <td style="width:40%; border-bottom:1px solid #000000; padding-bottom:1px; font-weight:600;">${this.escapePrintHtml(dateText)}</td>
                  </tr>
                </tbody>
              </table>
            </td>
            <td style="width:4%;"></td>
            <td style="width:11%; padding:2px 4px 2px 0; font-weight:600; vertical-align:bottom;">PUKUL</td>
            <td style="width:2%; padding:2px 3px; vertical-align:bottom;">:</td>
            <td style="width:20%; padding:2px 0; vertical-align:bottom;">
              <div style="border-bottom:1px solid #000000; padding-bottom:1px; font-weight:600;">${this.escapePrintHtml(timeRange)}</div>
            </td>
          </tr>
        </tbody>
      </table>
    `;

    const totalExpectedText = autoTotalStudents ? String(list.length) : '_____';
    const pengawasDisplay = pengawasName ? `(${this.escapePrintHtml(pengawasName)})` : '(................................................)';
    const pengawasNipDisplay = pengawasNip ? `NIP. ${this.escapePrintHtml(pengawasNip)}` : 'NIP. ........................................';
    const headmasterDisplay = headmasterName ? `(${this.escapePrintHtml(headmasterName)})` : '(................................................)';
    const headmasterNipDisplay = headmasterNip ? `NIP. ${this.escapePrintHtml(headmasterNip)}` : 'NIP. ........................................';

    const footerHtml = `
      <div style="margin-top:6px; font-size:10px; line-height:1.35; break-inside:avoid; page-break-inside:avoid;">
        <div style="font-weight:700; font-style:italic; margin-bottom:2px;">Keterangan :</div>
        <div style="margin-bottom:8px;">
          ${notesLines.map(line => `<div>${this.escapePrintHtml(line)}</div>`).join('')}
        </div>

        <table style="width:100%; border-collapse:collapse; margin-top:4px;">
          <tbody>
            <tr>
              <td style="width:46%; vertical-align:top; padding-right:10px;">
                <table style="width:100%; border-collapse:collapse; border:1.2px solid #000000; font-size:10px;">
                  <tbody>
                    <tr>
                      <td style="padding:3px 5px; border-bottom:1px solid #000000;">Jumlah Peserta yang Seharusnya Hadir</td>
                      <td style="padding:3px 2px; border-bottom:1px solid #000000; width:10px; text-align:center;">:</td>
                      <td style="padding:3px 6px; border-bottom:1px solid #000000; width:78px; white-space:nowrap;"><strong>${this.escapePrintHtml(totalExpectedText)}</strong> peserta</td>
                    </tr>
                    <tr>
                      <td style="padding:3px 5px; border-bottom:1px solid #000000;">Jumlah Peserta yang Tidak Hadir</td>
                      <td style="padding:3px 2px; border-bottom:1px solid #000000; text-align:center;">:</td>
                      <td style="padding:3px 6px; border-bottom:1px solid #000000; white-space:nowrap;">_____ peserta</td>
                    </tr>
                    <tr>
                      <td style="padding:3px 5px;">Jumlah Peserta Hadir</td>
                      <td style="padding:3px 2px; text-align:center;">:</td>
                      <td style="padding:3px 6px; white-space:nowrap;">_____ peserta</td>
                    </tr>
                  </tbody>
                </table>
              </td>
              <td style="width:27%; vertical-align:top; text-align:center; padding:0 6px;">
                <div style="font-weight:600; font-size:10.5px;">Kepala Sekolah</div>
                ${this._buildHeadmasterSignatureBoxHtml(cfg, '44px', 120, 42, 'center')}
                <div style="font-weight:700; font-size:10.5px;">${headmasterDisplay}</div>
                <div style="font-size:10px; margin-top:2px;">${headmasterNipDisplay}</div>
              </td>
              <td style="width:27%; vertical-align:top; text-align:center; padding:0 4px;">
                <div style="font-weight:600; font-size:10.5px;">Pengawas</div>
                <div style="height:44px;"></div>
                <div style="font-weight:700; font-size:10.5px;">${pengawasDisplay}</div>
                <div style="font-size:10px; margin-top:2px;">${pengawasNipDisplay}</div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    `;

    // Bagi peserta ke beberapa halaman sesuai rowsPerPage
    const chunks = [];
    if (list.length === 0) {
      chunks.push([]);
    } else {
      for (let i = 0; i < list.length; i += rowsPerPage) {
        chunks.push(list.slice(i, i + rowsPerPage));
      }
    }

    const totalPages = chunks.length;
    const sheetMinH = paperSize === 'A4' ? '297mm' : '330mm';
    const isDense = rowsPerPage >= 30;
    const cellPad = isDense ? '3px 5px' : '4.5px 6px';
    const rowFontSize = isDense ? '10px' : '10.5px';

    let globalIndex = 0;
    const pagesHtml = chunks.map((chunk, pageIdx) => {
      const rowsHtml = chunk.length > 0
        ? chunk.map((st) => {
            globalIndex++;
            const no = globalIndex;
            const isEven = no % 2 === 0;
            const sigHtml = isEven
              ? `<div style="display:flex; width:100%; align-items:center;"><span style="display:inline-block; width:50%;"></span><span style="display:inline-block; width:50%; text-align:left; font-size:${rowFontSize};">${no}.</span></div>`
              : `<div style="display:flex; width:100%; align-items:center;"><span style="display:inline-block; width:50%; text-align:left; font-size:${rowFontSize};">${no}.</span><span style="display:inline-block; width:50%;"></span></div>`;
            const stuClassSuffix = isMixedClasses && st.class
              ? ` <span style="font-size:9px; font-weight:600; color:#334155;">(${this.escapePrintHtml(st.class)})</span>`
              : '';
            const stuSubjectText = (resolveSubjectForStudent ? resolveSubjectForStudent(st) : '') || subjectName;

            return `
              <tr>
                <td style="border:1px solid #000000; padding:${cellPad}; text-align:center; font-size:${rowFontSize};">${no}</td>
                <td style="border:1px solid #000000; padding:${cellPad}; font-size:${rowFontSize}; white-space:nowrap;">${this.escapePrintHtml(st.nisn || '-')}</td>
                <td style="border:1px solid #000000; padding:${cellPad}; font-size:${rowFontSize};">${this.escapePrintHtml(st.name || '-')}${stuClassSuffix}</td>
                <td style="border:1px solid #000000; padding:${cellPad}; vertical-align:middle;">${sigHtml}</td>
                <td style="border:1px solid #000000; padding:${cellPad}; font-size:${rowFontSize};">${this.escapePrintHtml(stuSubjectText)}</td>
              </tr>
            `;
          }).join('')
        : `
          <tr>
            <td colspan="5" style="border:1px solid #000000; padding:18px; text-align:center; font-size:11px; color:#475569;">
              Tidak ada data peserta pada filter kelas ini.
            </td>
          </tr>
        `;

      const pageBreakClass = pageIdx > 0 ? ' attendance-page-break' : '';
      const showFooter = pageIdx === totalPages - 1;

      return `
        <div class="attendance-paper-sheet${pageBreakClass}" style="width:210mm; min-height:${sheetMinH}; margin:0 auto 16px auto; padding:10mm 12mm; background:#ffffff; color:#000000; font-family:Arial, Helvetica, sans-serif; box-shadow:0 4px 16px rgba(15,23,42,0.12); box-sizing:border-box;">
          ${buildHeaderAndMeta()}
          <table style="width:100%; border-collapse:collapse; border:1.2px solid #000000;">
            <thead>
              <tr style="background:#ffffff;">
                <th style="border:1.2px solid #000000; padding:5px 4px; text-align:center; font-size:10.5px; font-weight:700; width:34px;">No.</th>
                <th style="border:1.2px solid #000000; padding:5px 6px; text-align:center; font-size:10.5px; font-weight:700; width:112px;">Username</th>
                <th style="border:1.2px solid #000000; padding:5px 6px; text-align:center; font-size:10.5px; font-weight:700;">Nama Peserta</th>
                <th style="border:1.2px solid #000000; padding:5px 6px; text-align:center; font-size:10.5px; font-weight:700; width:190px;">Tanda Tangan</th>
                <th style="border:1.2px solid #000000; padding:5px 6px; text-align:center; font-size:10.5px; font-weight:700; width:150px;">Mata Pelajaran</th>
              </tr>
            </thead>
            <tbody>
              ${rowsHtml}
            </tbody>
          </table>
          ${showFooter ? footerHtml : ''}
          ${totalPages > 1 ? `<div style="margin-top:8px; text-align:right; font-size:9.5px; font-weight:600; color:#334155;">(Hal. ${pageIdx + 1}/${totalPages})</div>` : ''}
          ${this.getPrintFooterNoteHtml('margin-top:6px; font-size:8px;')}
        </div>
      `;
    }).join('');

    return pagesHtml;
  }

  async downloadAttendancePDF(studentsList = [], options = {}) {
    if (!studentsList || studentsList.length === 0) {
      alert("Tidak ada data peserta untuk di-download daftar hadirnya.");
      return;
    }
    if (typeof html2pdf === 'undefined' && typeof window !== 'undefined' && typeof window.cbtEnsureLib === 'function') {
      await window.cbtEnsureLib('html2pdf').catch(() => null);
    }
    if (typeof html2pdf === 'undefined') {
      alert("Library pembuat PDF belum termuat. Silakan muat ulang halaman dan coba lagi.");
      return;
    }

    const btnPdf = document.getElementById('btnDownloadAttendancePdf');
    const prevBtnHtml = btnPdf ? btnPdf.innerHTML : '';
    if (btnPdf) {
      btnPdf.disabled = true;
      btnPdf.innerHTML = '<span>⏳ Membuat PDF...</span>';
    }

    const paperSize = String(options.paperSize || 'F4').toUpperCase() === 'A4' ? 'A4' : 'F4';
    const pdfHeightMm = paperSize === 'A4' ? 297 : 330;
    const prevScrollY = window.scrollY || window.pageYOffset || 0;
    const prevScrollX = window.scrollX || window.pageXOffset || 0;
    const roomSlug = String(options.roomLabel || options.classLabel || options.serverRoom || 'Semua_Kelas').replace(/[^a-z0-9]+/gi, '_');
    const filename = `Daftar_Hadir_${roomSlug}_${Date.now()}.pdf`;

    try {
      try { window.getSelection && window.getSelection().removeAllRanges(); } catch (e) {}
      window.scrollTo(0, 0);
      const tempWrapper = document.createElement('div');
      tempWrapper.innerHTML = this.buildAttendanceSheetHtml(studentsList, options);
      const sheets = Array.from(tempWrapper.querySelectorAll('.attendance-paper-sheet'));
      if (sheets.length === 0) {
        throw new Error('Tidak ada halaman daftar hadir untuk diekspor.');
      }

      const sheetOpt = {
        margin: [0, 0, 0, 0],
        filename,
        image: { type: 'jpeg', quality: 0.98 },
        html2canvas: {
          scale: sheets.length > 20 ? 1.5 : 1.85,
          useCORS: true,
          logging: false,
          scrollX: 0,
          scrollY: 0,
          backgroundColor: '#ffffff',
          ignoreElements: (el) => {
            if (!el || !el.tagName) return false;
            const tag = el.tagName.toUpperCase();
            if (tag === 'SCRIPT' || tag === 'NOSCRIPT') return true;
            const doc = el.ownerDocument;
            if (doc && el.parentElement === doc.body) {
              const cls = typeof el.className === 'string' ? el.className : '';
              return !cls.includes('html2pdf__');
            }
            return false;
          },
          onclone: (clonedDoc) => {
            clonedDoc.documentElement.classList.remove('dark');
            if (clonedDoc.body) {
              clonedDoc.body.classList.remove('dark');
              clonedDoc.body.style.background = '#ffffff';
              clonedDoc.body.style.backgroundImage = 'none';
            }
            try { clonedDoc.getSelection && clonedDoc.getSelection().removeAllRanges(); } catch (e) {}
            const resetStyle = clonedDoc.createElement('style');
            resetStyle.textContent = `
              .attendance-paper-sheet, .attendance-paper-sheet div, .attendance-paper-sheet p, .attendance-paper-sheet span,
              .attendance-paper-sheet table, .attendance-paper-sheet thead, .attendance-paper-sheet tbody,
              .attendance-paper-sheet tr, .attendance-paper-sheet td, .attendance-paper-sheet th {
                background: transparent !important;
                background-color: transparent !important;
              }
              .attendance-paper-sheet { background: #ffffff !important; background-color: #ffffff !important; }
            `;
            if (clonedDoc.head) clonedDoc.head.appendChild(resetStyle);
            const container = clonedDoc.querySelector('.html2pdf__container');
            if (container) {
              container.style.left = '0px';
              container.style.right = 'auto';
              container.style.top = '0px';
              container.style.margin = '0px';
            }
          }
        },
        jsPDF: { unit: 'mm', format: [210, pdfHeightMm], orientation: 'portrait' }
      };

      const seedHtml = '<div style="width:10px;height:10px;background:#ffffff;"></div>';
      const pdfDoc = await html2pdf().set(sheetOpt).from(seedHtml).toPdf().get('pdf');

      for (let i = 0; i < sheets.length; i++) {
        await new Promise(resolve => setTimeout(resolve, 0));
        const sheet = sheets[i];
        sheet.classList.remove('attendance-page-break');
        sheet.style.margin = '0';
        sheet.style.boxShadow = 'none';
        sheet.style.pageBreakBefore = 'auto';
        sheet.style.breakBefore = 'auto';
        sheet.style.width = '210mm';
        sheet.style.maxWidth = '210mm';
        sheet.style.minHeight = 'auto';
        sheet.style.padding = '8mm 12mm';
        sheet.style.background = '#ffffff';
        sheet.style.color = '#000000';

        const canvas = await html2pdf().set(sheetOpt).from(sheet.outerHTML).toCanvas().get('canvas');
        const imgData = canvas.toDataURL('image/jpeg', sheets.length > 20 ? 0.86 : 0.92);

        if (i > 0) {
          pdfDoc.addPage([210, pdfHeightMm], 'portrait');
        }

        const pageW = 210;
        const maxPageH = pdfHeightMm - 2;
        const naturalH = (canvas.height * pageW) / canvas.width;
        if (naturalH > maxPageH) {
          const ratio = maxPageH / naturalH;
          const fitW = pageW * ratio;
          const offsetX = (pageW - fitW) / 2;
          pdfDoc.addImage(imgData, 'JPEG', offsetX, 0, fitW, maxPageH, undefined, 'FAST');
        } else {
          pdfDoc.addImage(imgData, 'JPEG', 0, 0, pageW, naturalH, undefined, 'FAST');
        }
      }

      pdfDoc.save(filename);
    } catch (err) {
      console.error("Gagal export Daftar Hadir PDF:", err);
      alert("Gagal mengunduh file PDF: " + (err && err.message ? err.message : "Terjadi kesalahan saat memproses PDF."));
    } finally {
      window.scrollTo(prevScrollX, prevScrollY);
      if (btnPdf) {
        btnPdf.disabled = false;
        btnPdf.innerHTML = prevBtnHtml;
      }
    }
  }

  async downloadAttendanceDOC(studentsList = [], options = {}) {
    if (!studentsList || studentsList.length === 0) {
      alert("Tidak ada data peserta untuk di-download daftar hadirnya.");
      return;
    }

    const btnDoc = document.getElementById('btnDownloadAttendanceDoc');
    const prevBtnHtml = btnDoc ? btnDoc.innerHTML : '';
    if (btnDoc) {
      btnDoc.disabled = true;
      btnDoc.innerHTML = '<span>⏳ Membuat Word...</span>';
    }

    try {
      const tempDiv = document.createElement('div');
      tempDiv.innerHTML = this.buildAttendanceSheetHtml(studentsList, options);
      const sheets = Array.from(tempDiv.querySelectorAll('.attendance-paper-sheet'));
      sheets.forEach((sheet, idx) => {
        sheet.style.width = '100%';
        sheet.style.maxWidth = '100%';
        sheet.style.margin = '0';
        sheet.style.padding = '0';
        sheet.style.boxShadow = 'none';
        sheet.style.minHeight = 'auto';
        sheet.style.background = '#ffffff';
        if (idx > 0) {
          sheet.style.pageBreakBefore = 'always';
          sheet.style.breakBefore = 'page';
        }
      });

      const paperSize = String(options.paperSize || 'F4').toUpperCase() === 'A4' ? 'A4' : 'F4';
      const sizeCss = paperSize === 'A4' ? '21.0cm 29.7cm' : '21.0cm 33.0cm';
      const buildAttWordHtml = (innerHtml) => `
        <html xmlns:o="urn:schemas-microsoft-com:office:office"
              xmlns:w="urn:schemas-microsoft-com:office:word"
              xmlns="http://www.w3.org/TR/REC-html40">
        <head>
          <meta charset="utf-8">
          <title>Daftar Hadir Peserta</title>
          <style>
            @page Section1 {
              size: ${sizeCss};
              mso-page-orientation: portrait;
              margin: 0.9cm 1.2cm 0.9cm 1.2cm;
            }
            div.Section1 { page: Section1; }
            body { font-family: Arial, Helvetica, sans-serif; color: #000000; background: #ffffff !important; margin: 0; padding: 0; }
            .attendance-paper-sheet, .attendance-paper-sheet div, .attendance-paper-sheet p, .attendance-paper-sheet span, .attendance-paper-sheet table, .attendance-paper-sheet thead, .attendance-paper-sheet tbody, .attendance-paper-sheet tr, .attendance-paper-sheet th, .attendance-paper-sheet td {
              background: #ffffff !important;
              background-color: #ffffff !important;
              mso-highlight: none !important;
              mso-shading: white;
            }
            .attendance-paper-sheet { width: 100% !important; padding: 0 !important; margin: 0 !important; box-shadow: none !important; min-height: auto !important; }
            .attendance-page-break { page-break-before: always; break-before: page; }
          </style>
        </head>
        <body><div class="Section1">${innerHtml}</div></body>
        </html>
      `;

      const roomSlug = String(options.roomLabel || options.classLabel || options.serverRoom || 'Semua_Kelas').replace(/[^a-z0-9]+/gi, '_');
      const blob = await this._prepareWordImagesAndBuildBlob(tempDiv, buildAttWordHtml, (img, dims) => {
        const alt = String(img.getAttribute('alt') || '');
        const natW = dims.width || 800;
        const natH = dims.height || 200;
        img.style.maxHeight = 'none';
        img.style.objectFit = '';
        if (alt === 'Kop Surat Sekolah') {
          const ratio = Math.min(665 / natW, 105 / natH, 1);
          const targetW = Math.max(1, Math.round(natW * ratio));
          const targetH = Math.max(1, Math.round(natH * ratio));
          img.setAttribute('width', String(targetW));
          img.setAttribute('height', String(targetH));
          img.style.width = `${targetW}px`;
          img.style.height = `${targetH}px`;
        } else if (alt === 'TTD Kepala Sekolah') {
          const maxW = parseInt(img.getAttribute('data-word-max-w') || '120', 10) || 120;
          const maxH = parseInt(img.getAttribute('data-word-max-h') || '42', 10) || 42;
          const ratio = Math.min(maxW / natW, maxH / natH, 1);
          const targetW = Math.max(1, Math.round(natW * ratio));
          const targetH = Math.max(1, Math.round(natH * ratio));
          img.setAttribute('width', String(targetW));
          img.setAttribute('height', String(targetH));
          img.style.width = `${targetW}px`;
          img.style.height = `${targetH}px`;
        } else {
          img.setAttribute('width', '60');
          img.setAttribute('height', '60');
          img.style.width = '60px';
          img.style.height = '60px';
        }
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Daftar_Hadir_${roomSlug}_${Date.now()}.doc`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      console.error("Gagal export Daftar Hadir Word:", err);
      alert("Gagal mengunduh file Word: " + (err && err.message ? err.message : "Terjadi kesalahan."));
    } finally {
      if (btnDoc) {
        btnDoc.disabled = false;
        btnDoc.innerHTML = prevBtnHtml;
      }
    }
  }

  printAttendanceDirect(studentsList = [], options = {}) {
    if (!studentsList || studentsList.length === 0) {
      alert("Tidak ada data peserta untuk dicetak daftar hadirnya.");
      return;
    }
    const printArea = document.getElementById('printableAttendanceArea');
    if (!printArea) {
      window.print();
      return;
    }
    printArea.innerHTML = this.buildAttendanceSheetHtml(studentsList, options);
    printArea.classList.remove('hidden');
    document.body.classList.add('printing-attendance');
    setTimeout(() => {
      window.print();
      setTimeout(() => {
        printArea.classList.add('hidden');
        document.body.classList.remove('printing-attendance');
      }, 1000);
    }, 250);
  }

  // ===================== STUDIO DAFTAR PESERTA PER RUANGAN & DENAH POSISI DUDUK =====================
  _formatRoomBadgeNumber(roomLabel) {
    const txt = String(roomLabel || '').trim();
    if (!txt) return '01';
    const numMatch = txt.match(/(\d+)\s*$/);
    if (numMatch) {
      const n = parseInt(numMatch[1], 10);
      return Number.isFinite(n) && n < 10 ? `0${n}` : String(numMatch[1]);
    }
    return txt.toUpperCase();
  }

  _formatGenderShort(gender) {
    const g = String(gender || '').trim().toUpperCase();
    if (!g) return '-';
    if (g.startsWith('L') || g.startsWith('M') || g.includes('PRIA')) return 'L';
    if (g.startsWith('P') || g.startsWith('W') || g.startsWith('F')) return 'P';
    return g.slice(0, 1);
  }

  _buildRoomDocKopHtml(cfg, fmt) {
    const customKopImg = cfg.kopSuratImage || '';
    if (customKopImg && String(customKopImg).trim() !== '') {
      return `
        <div style="width:100%; margin:0 0 8px 0; padding:0; text-align:center;">
          <img src="${customKopImg}" alt="Kop Surat Sekolah" style="width:100%; max-height:110px; height:auto; object-fit:contain; display:block; margin:0 auto;">
        </div>
      `;
    }
    const logoLeftHtml = cfg.logoLeft
      ? `<img src="${cfg.logoLeft}" alt="Logo Dinas" style="width:58px; height:58px; object-fit:contain; display:block;">`
      : '';
    const logoRightHtml = cfg.logoRight
      ? `<img src="${cfg.logoRight}" alt="Logo Sekolah" style="width:58px; height:58px; object-fit:contain; display:block; margin-left:auto;">`
      : '';
    const schoolName = String(fmt.schoolName || cfg.schoolName || 'SMP NEGERI 2 PACET').trim();
    return `
      <table style="width:100%; border-collapse:collapse; margin:0 0 3px 0;">
        <tbody>
          <tr>
            <td style="width:68px; vertical-align:middle; text-align:left; padding-bottom:4px;">
              ${logoLeftHtml || '<div style="width:52px;height:52px;"></div>'}
            </td>
            <td style="vertical-align:middle; text-align:center; padding-bottom:4px;">
              <div style="font-size:11px; font-weight:700; letter-spacing:0.3px; text-transform:uppercase; line-height:1.2;">${this.escapePrintHtml(cfg.schoolSubtitle || 'PEMERINTAH KABUPATEN MOJOKERTO — DINAS PENDIDIKAN')}</div>
              <div style="font-size:16px; font-weight:800; letter-spacing:0.5px; text-transform:uppercase; line-height:1.2; margin-top:1px;">${this.escapePrintHtml(schoolName)}</div>
              <div style="font-size:9.5px; line-height:1.25; margin-top:2px;">${this.escapePrintHtml(cfg.schoolAddress || '')}</div>
            </td>
            <td style="width:68px; vertical-align:middle; text-align:right; padding-bottom:4px;">
              ${logoRightHtml || '<div style="width:52px;height:52px;"></div>'}
            </td>
          </tr>
        </tbody>
      </table>
      <div style="border-top:2.4px solid #000000; border-bottom:1px solid #000000; height:2px; margin-bottom:10px;"></div>
    `;
  }

  buildRoomRosterSheetHtml(roomGroups = [], formatOverride = {}) {
    const cfg = this.getSchoolConfig();
    const fmt = { ...(cfg.roomDocsFormat || this.getDefaultRoomDocsFormat(cfg)), ...(formatOverride || {}) };
    const groups = Array.isArray(roomGroups) && roomGroups.length > 0
      ? roomGroups
      : [{ roomLabel: 'RUANG 1', students: [] }];

    const paperSize = String(fmt.paperSize || 'F4').toUpperCase() === 'A4' ? 'A4' : 'F4';
    const sheetMinH = paperSize === 'A4' ? '297mm' : '330mm';
    const kopHtml = this._buildRoomDocKopHtml(cfg, fmt);

    const rosterTitle = String(fmt.rosterTitle || 'DAFTAR NAMA PESERTA UJIAN SEKOLAH').trim().toUpperCase();
    const provinceName = String(fmt.provinceName || 'JAWA TIMUR').trim().toUpperCase();
    const cityRegency = String(fmt.cityRegency || 'KABUPATEN MOJOKERTO').trim().toUpperCase();
    const schoolName = String(fmt.schoolName || cfg.schoolName || 'SMP NEGERI 2 PACET').trim().toUpperCase();
    const signCity = String(fmt.signCity || cfg.city || 'Pacet').trim();
    const signDate = String(fmt.signDate || cfg.date || '').trim();
    const signerRole = String(fmt.signerRole || 'Kepala Sekolah,').trim();
    const headmasterName = String(fmt.headmasterName || cfg.headmasterName || 'Kepala Sekolah').trim();
    const headmasterNip = String(fmt.headmasterNip || cfg.headmasterNip || '').trim();
    const showClassInName = fmt.rosterShowClassInName !== false;
    const ketMode = String(fmt.rosterKetMode || 'class');
    const minRows = Math.max(0, Math.min(60, parseInt(fmt.rosterMinRows, 10) || 0));

    const pagesHtml = groups.map((grp, gIdx) => {
      const students = Array.isArray(grp.students) ? grp.students : [];
      const roomTitle = String(grp.roomLabel || 'RUANG 1').trim().toUpperCase();
      const uniqueClasses = new Set(students.map(s => String((s && s.class) || '').trim()).filter(Boolean));
      const isMixed = uniqueClasses.size > 1;
      const totalRows = Math.max(students.length, minRows);

      const rowsHtml = totalRows > 0
        ? Array.from({ length: totalRows }, (_, i) => {
            const st = students[i] || null;
            const no = i + 1;
            if (!st) {
              return `
                <tr>
                  <td style="border:1px solid #000000; padding:3.5px 5px; text-align:center; font-size:10.5px;">${no}</td>
                  <td style="border:1px solid #000000; padding:3.5px 6px; text-align:center; font-size:10.5px;">......</td>
                  <td style="border:1px solid #000000; padding:3.5px 6px; font-size:10.5px;">............................................</td>
                  <td style="border:1px solid #000000; padding:3.5px 4px; text-align:center; font-size:10.5px;">&nbsp;</td>
                  <td style="border:1px solid #000000; padding:3.5px 6px; font-size:10.5px;">&nbsp;</td>
                </tr>
              `;
            }
            const clsTxt = String(st.class || '').trim();
            const nameSuffix = showClassInName && isMixed && clsTxt
              ? ` <span style="font-size:9px; font-weight:600;">(${this.escapePrintHtml(clsTxt)})</span>`
              : '';
            const seatNum = Number(st.seatOrder) > 0 ? Number(st.seatOrder) : no;
            let ketTxt = '';
            if (ketMode === 'class') {
              ketTxt = clsTxt ? `Kelas ${clsTxt}` : '';
            } else if (ketMode === 'seat') {
              ketTxt = `Kursi ${seatNum < 10 ? '0' + seatNum : seatNum}`;
            }
            return `
              <tr>
                <td style="border:1px solid #000000; padding:3.5px 5px; text-align:center; font-size:10.5px;">${no}</td>
                <td style="border:1px solid #000000; padding:3.5px 6px; font-size:10.5px; white-space:nowrap;">${this.escapePrintHtml(st.nisn || '-')}</td>
                <td style="border:1px solid #000000; padding:3.5px 6px; font-size:10.5px;">${this.escapePrintHtml(st.name || '-')}${nameSuffix}</td>
                <td style="border:1px solid #000000; padding:3.5px 4px; text-align:center; font-size:10.5px; font-weight:600;">${this.escapePrintHtml(this._formatGenderShort(st.gender))}</td>
                <td style="border:1px solid #000000; padding:3.5px 6px; font-size:10.5px;">${ketTxt ? this.escapePrintHtml(ketTxt) : '&nbsp;'}</td>
              </tr>
            `;
          }).join('')
        : `
          <tr>
            <td colspan="5" style="border:1px solid #000000; padding:16px; text-align:center; font-size:11px;">Belum ada data siswa pada ruang ini.</td>
          </tr>
        `;

      const pageBreakClass = gIdx > 0 ? ' room-doc-page-break' : '';
      const signLine = signDate ? `${signCity}, ${signDate}` : signCity;

      return `
        <div class="room-doc-paper-sheet${pageBreakClass}" style="width:210mm; min-height:${sheetMinH}; margin:0 auto 16px auto; padding:10mm 14mm; background:#ffffff; color:#000000; font-family:Arial, Helvetica, sans-serif; box-shadow:0 4px 16px rgba(15,23,42,0.12); box-sizing:border-box;">
          ${kopHtml}

          <div style="text-align:center; font-weight:700; text-transform:uppercase; margin-bottom:10px; line-height:1.35;">
            <div style="font-size:11.5px;">${this.escapePrintHtml(rosterTitle)}</div>
            <div style="font-size:13px; font-weight:800; margin-top:2px;">${this.escapePrintHtml(roomTitle)}</div>
          </div>

          <table style="width:100%; border-collapse:collapse; font-size:10.5px; line-height:1.4; margin-bottom:8px;">
            <tbody>
              <tr>
                <td style="width:118px; padding:1px 4px 1px 0;">Propinsi</td>
                <td style="width:10px; padding:1px 4px;">:</td>
                <td style="padding:1px 0; font-weight:600;">${this.escapePrintHtml(provinceName)}</td>
              </tr>
              <tr>
                <td style="padding:1px 4px 1px 0;">Kota/Kabupaten</td>
                <td style="padding:1px 4px;">:</td>
                <td style="padding:1px 0; font-weight:600;">${this.escapePrintHtml(cityRegency)}</td>
              </tr>
              <tr>
                <td style="padding:1px 4px 1px 0;">Sekolah</td>
                <td style="padding:1px 4px;">:</td>
                <td style="padding:1px 0; font-weight:600;">${this.escapePrintHtml(schoolName)}</td>
              </tr>
            </tbody>
          </table>

          <table style="width:100%; border-collapse:collapse; border:1.2px solid #000000;">
            <thead>
              <tr>
                <th style="border:1.2px solid #000000; padding:5px 4px; text-align:center; font-size:10.5px; font-weight:700; width:34px;">NO</th>
                <th style="border:1.2px solid #000000; padding:5px 6px; text-align:center; font-size:10.5px; font-weight:700; width:110px;">NISN</th>
                <th style="border:1.2px solid #000000; padding:5px 6px; text-align:center; font-size:10.5px; font-weight:700;">NAMA PESERTA</th>
                <th style="border:1.2px solid #000000; padding:5px 4px; text-align:center; font-size:10.5px; font-weight:700; width:44px;">L/P</th>
                <th style="border:1.2px solid #000000; padding:5px 6px; text-align:center; font-size:10.5px; font-weight:700; width:135px;">KETERANGAN</th>
              </tr>
            </thead>
            <tbody>
              ${rowsHtml}
            </tbody>
          </table>

          <table style="width:100%; border-collapse:collapse; margin-top:16px; break-inside:avoid; page-break-inside:avoid;">
            <tbody>
              <tr>
                <td style="width:62%;"></td>
                <td style="width:38%; text-align:left; font-size:10.5px; line-height:1.35;">
                  <div>${this.escapePrintHtml(signLine)}</div>
                  <div style="font-weight:600;">${this.escapePrintHtml(signerRole)}</div>
                  ${this._buildHeadmasterSignatureBoxHtml(cfg, '48px', 135, 46, 'left')}
                  <div><span style="display:inline-block; font-weight:700; color:#0f172a; border-bottom:1px solid #0f172a; padding-bottom:1.5px; line-height:1.25;">${this.escapePrintHtml(headmasterName)}</span></div>
                  <div style="font-size:10px; margin-top:3px;">${headmasterNip ? `NIP. ${this.escapePrintHtml(headmasterNip)}` : ''}</div>
                </td>
              </tr>
            </tbody>
          </table>
          ${this.getPrintFooterNoteHtml('margin-top:10px; font-size:8px;')}
        </div>
      `;
    }).join('');

    return pagesHtml;
  }

  buildRoomSeatingPlanHtml(roomGroups = [], formatOverride = {}) {
    const cfg = this.getSchoolConfig();
    const fmt = { ...(cfg.roomDocsFormat || this.getDefaultRoomDocsFormat(cfg)), ...(formatOverride || {}) };
    const groups = Array.isArray(roomGroups) && roomGroups.length > 0
      ? roomGroups
      : [{ roomLabel: 'RUANG 1', students: [] }];

    const paperSize = String(fmt.paperSize || 'F4').toUpperCase() === 'A4' ? 'A4' : 'F4';
    const sheetMinH = paperSize === 'A4' ? '297mm' : '330mm';

    const seatingTitle = String(fmt.seatingTitle || 'DENAH POSISI DUDUK PESERTA UJIAN SEKOLAH').trim().toUpperCase();
    const examSubtitle = String(fmt.examSubtitle || fmt.schoolName || cfg.schoolName || 'SMP NEGERI 2 PACET').trim().toUpperCase();
    const academicYear = String(fmt.academicYear || 'TAHUN PELAJARAN 2026 – 2027').trim().toUpperCase();
    const cols = Math.max(2, Math.min(6, parseInt(fmt.seatingCols, 10) || 4));
    const flow = String(fmt.seatingFlow || 'zigzag') === 'ltr' ? 'ltr' : 'zigzag';
    const proctorPos = ['left', 'center', 'right', 'none'].includes(String(fmt.proctorPos || 'left'))
      ? String(fmt.proctorPos || 'left')
      : 'left';
    const numMode = String(fmt.seatingNumberMode || 'nisn');
    const bottomMode = String(fmt.seatingBottomMode || 'seat_class');
    const accentColor = /^#[0-9a-f]{3,8}$/i.test(String(fmt.seatingAccentColor || ''))
      ? String(fmt.seatingAccentColor)
      : '#b2a1c7';
    const proctorColor = /^#[0-9a-f]{3,8}$/i.test(String(fmt.seatingProctorColor || ''))
      ? String(fmt.seatingProctorColor)
      : '#c5be97';
    const showLegend = fmt.seatingShowLegend !== false;

    const colWidthPct = (100 / cols).toFixed(2);
    const maxRowsPerPage = 10;
    const maxPerPage = cols * maxRowsPerPage;

    const buildDeskCellHtml = (entry, layoutOpts) => {
      if (!entry || !entry.student) {
        return `<td style="width:${colWidthPct}%; vertical-align:top; padding:0;"></td>`;
      }
      const st = entry.student;
      const seatNo = entry.seatNo;
      const seatPad = seatNo < 10 ? `0${seatNo}` : String(seatNo);
      const nisnTxt = String(st.nisn || '-').trim();
      const clsTxt = String(st.class || '').trim();
      const nameTxt = String(st.name || '-').trim();

      const participantNumberText = numMode === 'seat_nisn'
        ? `${seatPad} / ${nisnTxt}`
        : nisnTxt;

      const fontSizeNum = cols >= 5 ? '8.8px' : (participantNumberText.length > 12 ? '9.2px' : '10px');
      const fontSizeHdr = cols >= 5 ? '7.5px' : '8.5px';
      const bottomHeight = cols >= 5 ? '22px' : layoutOpts.bottomHeight;

      let leftBottomHtml = '&nbsp;';
      let rightBottomHtml = '&nbsp;';
      if (bottomMode === 'seat_class') {
        leftBottomHtml = `<div style="font-size:8px; font-weight:800; line-height:1.15;">${seatPad}</div><div style="font-size:8px; font-weight:700; line-height:1.15;">${this.escapePrintHtml(clsTxt || '-')}</div>`;
      } else if (bottomMode === 'seat_name') {
        leftBottomHtml = `<div style="font-size:8px; font-weight:800; line-height:1.15;">${seatPad}</div><div style="font-size:7.5px; font-weight:700; line-height:1.15;">${this.escapePrintHtml(clsTxt || '-')}</div>`;
        rightBottomHtml = `<div style="font-size:7px; font-weight:700; line-height:1.12; overflow:hidden; max-height:22px;">${this.escapePrintHtml(nameTxt)}</div>`;
      }

      return `
        <td style="width:${colWidthPct}%; vertical-align:top; padding:0;">
          <table style="width:100%; border-collapse:collapse; border:1.3px solid #000000; table-layout:fixed; break-inside:avoid; page-break-inside:avoid;">
            <tbody>
              <tr>
                <td colspan="2" style="border-bottom:1px solid #000000; padding:${layoutOpts.hdrPad}; text-align:center; font-size:${fontSizeHdr}; font-weight:800; letter-spacing:0.2px; background:#ffffff;" data-preserve-bg="1">NOMOR PESERTA</td>
              </tr>
              <tr>
                <td colspan="2" style="border-bottom:1px solid #000000; padding:${layoutOpts.numPad}; text-align:center; font-size:${fontSizeNum}; font-weight:800; font-family:'Courier New', monospace; background:#ffffff; white-space:nowrap; overflow:hidden;" data-preserve-bg="1">${this.escapePrintHtml(participantNumberText)}</td>
              </tr>
              <tr>
                <td style="width:50%; height:${bottomHeight}; border-right:1px solid #000000; text-align:center; vertical-align:middle; padding:2px; background:#ffffff;" data-preserve-bg="1">${leftBottomHtml}</td>
                <td style="width:50%; height:${bottomHeight}; text-align:center; vertical-align:middle; padding:2px; background:${accentColor}; background-color:${accentColor};" data-preserve-bg="1">${rightBottomHtml}</td>
              </tr>
            </tbody>
          </table>
        </td>
      `;
    };

    const allPages = [];
    groups.forEach((grp) => {
      const students = Array.isArray(grp.students) ? grp.students : [];
      const roomBadge = this._formatRoomBadgeNumber(grp.roomLabel);

      const gradeTotals = {};
      students.forEach(s => {
        const cls = String((s && s.class) || '').trim();
        const m = cls.match(/^(VIII|VII|IX|\d+)/i);
        const g = m ? `Kls ${m[1].toUpperCase()}` : (cls || 'Umum');
        gradeTotals[g] = (gradeTotals[g] || 0) + 1;
      });
      const legendParts = Object.entries(gradeTotals)
        .sort((a, b) => a[0].localeCompare(b[0], 'id', { numeric: true }))
        .map(([k, v]) => `${k}: ${v}`)
        .join(' • ');

      const indexed = students.map((st, idx) => ({
        student: st,
        seatNo: Number(st && st.seatOrder) > 0 ? Number(st.seatOrder) : (idx + 1)
      }));

      const chunks = [];
      if (indexed.length === 0) {
        chunks.push([]);
      } else {
        for (let i = 0; i < indexed.length; i += maxPerPage) {
          chunks.push(indexed.slice(i, i + maxPerPage));
        }
      }

      chunks.forEach((pageEntries, pageIdx) => {
        const pageRowCount = Math.ceil(pageEntries.length / cols);
        const isTight = pageRowCount >= 9;
        const isMedium = pageRowCount === 7 || pageRowCount === 8;
        const layoutOpts = isTight
          ? {
              sheetPad: '8mm 12mm',
              titlePad: '6px 10px',
              titleMb: '8px',
              badgePad: '4px 6px',
              badgeMb: '8px',
              badgeFontSize: roomBadge.length > 4 ? '13px' : '22px',
              proctorPad: '4px 14px',
              proctorMb: '4px',
              hdrPad: '2px 2px',
              numPad: '2.5px 2px',
              bottomHeight: '22px',
              colGap: '9px',
              rowGap: '6px',
              legendMt: '6px'
            }
          : (isMedium
            ? {
                sheetPad: '8mm 12mm',
                titlePad: '7px 10px',
                titleMb: '10px',
                badgePad: '5px 6px',
                badgeMb: '10px',
                badgeFontSize: roomBadge.length > 4 ? '14px' : '24px',
                proctorPad: '5px 14px',
                proctorMb: '5px',
                hdrPad: '2.5px 2px',
                numPad: '3.5px 2px',
                bottomHeight: '26px',
                colGap: '10px',
                rowGap: '8px',
                legendMt: '8px'
              }
            : {
                sheetPad: '10mm 13mm',
                titlePad: '8px 12px',
                titleMb: '14px',
                badgePad: '7px 6px',
                badgeMb: '16px',
                badgeFontSize: roomBadge.length > 4 ? '14px' : '26px',
                proctorPad: '7px 16px',
                proctorMb: '6px',
                hdrPad: '3px 2px',
                numPad: '4px 2px',
                bottomHeight: '30px',
                colGap: '10px',
                rowGap: '12px',
                legendMt: '12px'
              });

        const rows = [];
        for (let i = 0; i < pageEntries.length; i += cols) {
          const rowItems = pageEntries.slice(i, i + cols);
          const padded = Array.from({ length: cols }, (_, cIdx) => rowItems[cIdx] || null);
          const rowIndex = Math.floor(i / cols);
          const orderedRow = (flow === 'zigzag' && rowIndex % 2 === 1)
            ? padded.reverse()
            : padded;
          rows.push(`<tr>${orderedRow.map(entry => buildDeskCellHtml(entry, layoutOpts)).join('')}</tr>`);
        }

        const proctorTdHtml = `
          <div style="display:inline-block; border:1.3px solid #000000; background:${proctorColor}; background-color:${proctorColor}; padding:${layoutOpts.proctorPad}; font-size:10.5px; font-weight:700; text-transform:uppercase; letter-spacing:0.3px;" data-preserve-bg="1">MEJA PENGAWAS</div>
        `;
        const proctorRowHtml = proctorPos === 'none'
          ? ''
          : `
            <table style="width:100%; border-collapse:collapse; margin-bottom:${layoutOpts.proctorMb};">
              <tbody>
                <tr>
                  <td style="text-align:${proctorPos}; padding:0 5px;">${proctorTdHtml}</td>
                </tr>
              </tbody>
            </table>
          `;

        const pageBreakClass = allPages.length > 0 ? ' room-doc-page-break' : '';
        const pageSub = chunks.length > 1 ? ` (Bagian ${pageIdx + 1}/${chunks.length})` : '';

        allPages.push(`
          <div class="room-doc-paper-sheet${pageBreakClass}" style="width:210mm; min-height:${sheetMinH}; margin:0 auto 16px auto; padding:${layoutOpts.sheetPad}; background:#ffffff; color:#000000; font-family:Arial, Helvetica, sans-serif; box-shadow:0 4px 16px rgba(15,23,42,0.12); box-sizing:border-box;">
            <table style="width:94%; margin:0 auto ${layoutOpts.titleMb} auto; border-collapse:collapse; border:1.5px solid #000000;">
              <tbody>
                <tr>
                  <td style="padding:${layoutOpts.titlePad}; text-align:center; line-height:1.35;">
                    <div style="font-size:13.5px; font-weight:800; text-transform:uppercase;">${this.escapePrintHtml(seatingTitle)}</div>
                    <div style="font-size:11.5px; font-weight:700; text-transform:uppercase; margin-top:2px;">${this.escapePrintHtml(examSubtitle)}</div>
                    <div style="font-size:11px; font-weight:700; text-transform:uppercase; margin-top:2px;">${this.escapePrintHtml(academicYear)}</div>
                  </td>
                </tr>
              </tbody>
            </table>

            <table style="width:126px; margin:0 auto ${layoutOpts.badgeMb} auto; border-collapse:collapse; border:1.3px solid #000000;">
              <tbody>
                <tr>
                  <td style="border-bottom:1.2px solid #000000; padding:3px 6px; text-align:center; font-size:11px; font-weight:800; text-transform:uppercase;">RUANGAN</td>
                </tr>
                <tr>
                  <td style="padding:${layoutOpts.badgePad}; text-align:center; font-size:${layoutOpts.badgeFontSize}; font-weight:800; line-height:1.1;">${this.escapePrintHtml(roomBadge)}</td>
                </tr>
              </tbody>
            </table>

            ${pageIdx === 0 ? proctorRowHtml : ''}

            ${rows.length > 0
              ? `<table style="width:100%; border-collapse:separate; border-spacing:${layoutOpts.colGap} ${layoutOpts.rowGap}; table-layout:fixed;"><tbody>${rows.join('')}</tbody></table>`
              : `<div style="border:1px dashed #000000; padding:24px; text-align:center; font-size:11px;">Belum ada siswa di ruang ini.</div>`
            }

            ${showLegend
              ? `<div style="margin-top:${layoutOpts.legendMt}; padding-top:6px; border-top:1px solid #cbd5e1; font-size:9.5px; text-align:center;">
                  <strong>${this.escapePrintHtml(grp.roomLabel || 'Ruang')}</strong>${this.escapePrintHtml(pageSub)} &bull; Total: <strong>${students.length} Peserta</strong>${legendParts ? ` (${this.escapePrintHtml(legendParts)})` : ''} &bull; Nomor Peserta diambil dari NISN
                </div>`
              : ''
            }
            ${this.getPrintFooterNoteHtml(`margin-top:${isTight ? '4px' : '6px'}; font-size:8px;`)}
          </div>
        `);
      });
    });

    return allPages.join('');
  }

  _getTutWuriSvgDataUrl() {
    const svg = `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120" width="120" height="120">
  <defs>
    <path id="twTopArc" d="M 22,50 A 40,40 0 0,1 98,50" />
  </defs>
  <polygon points="60,5 112,42 92,108 28,108 8,42" fill="#ffffff" stroke="#000000" stroke-width="3.2" stroke-linejoin="round"/>
  <polygon points="60,11 106,44 88,102 32,102 14,44" fill="none" stroke="#000000" stroke-width="1.4" stroke-linejoin="round"/>
  <path d="M 19,45 A 43,43 0 0,1 101,45" fill="none" stroke="#000000" stroke-width="1"/>
  <text font-family="Arial, Helvetica, sans-serif" font-size="8.2" font-weight="700" fill="#000000" letter-spacing="0.4">
    <textPath href="#twTopArc" startOffset="50%" text-anchor="middle">TUT WURI HANDAYANI</textPath>
  </text>
  <path d="M 60,28 C 56,34 55,40 60,46 C 65,40 64,34 60,28 Z" fill="#000000"/>
  <path d="M 60,47 L 60,84" stroke="#000000" stroke-width="3" stroke-linecap="round"/>
  <path d="M 32,54 C 40,51 49,54 57,62 C 47,63 38,61 32,54 Z" fill="none" stroke="#000000" stroke-width="2" stroke-linejoin="round"/>
  <path d="M 88,54 C 80,51 71,54 63,62 C 73,63 82,61 88,54 Z" fill="none" stroke="#000000" stroke-width="2" stroke-linejoin="round"/>
  <path d="M 28,63 C 38,63 48,66 57,72 C 46,74 36,71 28,63 Z" fill="none" stroke="#000000" stroke-width="1.8" stroke-linejoin="round"/>
  <path d="M 92,63 C 82,63 72,66 63,72 C 74,74 84,71 92,63 Z" fill="none" stroke="#000000" stroke-width="1.8" stroke-linejoin="round"/>
  <path d="M 41,79 L 60,84 L 79,79 L 79,92 L 60,96 L 41,92 Z" fill="#ffffff" stroke="#000000" stroke-width="2" stroke-linejoin="round"/>
  <path d="M 46,84 L 57,87 M 46,88 L 57,91 M 74,84 L 63,87 M 74,88 L 63,91" stroke="#000000" stroke-width="1.3" stroke-linecap="round"/>
</svg>`.trim();
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  }

  buildRoomBeritaAcaraHtml(roomGroups = [], formatOverride = {}) {
    const cfg = this.getSchoolConfig();
    const fmt = { ...(cfg.roomDocsFormat || this.getDefaultRoomDocsFormat(cfg)), ...(formatOverride || {}) };
    const groups = Array.isArray(roomGroups) && roomGroups.length > 0
      ? roomGroups
      : [{ roomLabel: 'Ruang Ujian 1', students: [] }];

    const paperSize = String(fmt.paperSize || 'F4').toUpperCase() === 'A4' ? 'A4' : 'F4';
    const sheetMinH = paperSize === 'A4' ? '297mm' : '330mm';

    const logoMode = String(fmt.baLogoMode || 'auto').trim();
    const customKopImg = String(cfg.kopSuratImage || '').trim();
    const kopIsBanner = Boolean(fmt._kopIsBanner !== undefined ? fmt._kopIsBanner : cfg.kopSuratIsBanner);

    let useBannerKop = false;
    let logoImgSrc = '';
    let logoAlt = 'Logo Tut Wuri Handayani';

    if (logoMode === 'kopFull' && customKopImg) {
      useBannerKop = true;
    } else if (logoMode === 'kopLogo' && customKopImg) {
      logoImgSrc = customKopImg;
      logoAlt = 'Logo Berita Acara';
    } else if (logoMode === 'auto') {
      if (customKopImg) {
        if (kopIsBanner) {
          useBannerKop = true;
        } else {
          logoImgSrc = customKopImg;
          logoAlt = 'Logo Berita Acara';
        }
      } else {
        logoImgSrc = this._getTutWuriSvgDataUrl();
        logoAlt = 'Logo Tut Wuri Handayani';
      }
    } else if (logoMode === 'tutwuri') {
      logoImgSrc = this._getTutWuriSvgDataUrl();
      logoAlt = 'Logo Tut Wuri Handayani';
    } else if (logoMode === 'logoLeft' && cfg.logoLeft) {
      logoImgSrc = cfg.logoLeft;
      logoAlt = 'Logo Dinas';
    } else if (logoMode === 'logoRight' && cfg.logoRight) {
      logoImgSrc = cfg.logoRight;
      logoAlt = 'Logo Sekolah';
    } else if (logoMode === 'none') {
      logoImgSrc = '';
    } else {
      logoImgSrc = this._getTutWuriSvgDataUrl();
      logoAlt = 'Logo Tut Wuri Handayani';
    }

    const logoCellHtml = logoImgSrc
      ? `<img src="${logoImgSrc}" alt="${this.escapePrintHtml(logoAlt)}" style="width:64px; height:64px; object-fit:contain; display:block;">`
      : '<div style="width:64px; height:64px;"></div>';

    const title1 = String(fmt.baTitle1 || 'BERITA ACARA PELAKSANAAN').trim();
    const title2 = String(fmt.baTitle2 || 'ASESMEN NASIONAL SMP/MTS').trim();
    const title3 = String(fmt.baTitle3 || `TAHUN ${new Date().getFullYear()}`).trim();

    const dayName = String(fmt.baDayName || '').trim() || '..........';
    const dateNum = String(fmt.baDateNum || '').trim() || '....';
    const monthName = String(fmt.baMonthName || '').trim() || '..........';
    const yearNum = String(fmt.baYearNum || '').trim() || '......';
    const locationText = String(fmt.baLocationText || cfg.schoolName || 'SMP NEGERI 2 PACET').trim();
    const subjectName = String(fmt.baSubjectName || '').trim();
    const examDesc = String(fmt.baExamDesc || title2 || 'ASESMEN NASIONAL SMP/MTS').trim();
    const timeStart = String(fmt.baTimeStart || '07:30').trim();
    const timeEnd = String(fmt.baTimeEnd || '09:30').trim();

    const roomOverride = String(fmt.baRoomOverride || '').trim();

    const autoCounts = fmt.baAutoCounts !== false;
    const rawExpectedManual = String(fmt.baTotalExpected || '').trim();
    const rawPresentManual = String(fmt.baPresentCount || '').trim();
    const rawAbsent = String(fmt.baAbsentCount !== undefined ? fmt.baAbsentCount : '0').trim();
    const absentUsernames = String(fmt.baAbsentUsernames || '').trim();
    const testNotes = String(fmt.baTestNotes || '').trim();

    const introSignLabel = String(fmt.baIntroSignLabel || 'Yang membuat berita acara :').trim();
    const autoSyncPengawas = fmt.baAutoSyncPengawas !== false;
    const role2Label = String(fmt.baRole2Label || 'Pengawas').trim();
    const role2NameManual = String(fmt.baRole2Name || '').trim();
    const role2NipManual = String(fmt.baRole2Nip !== undefined ? fmt.baRole2Nip : '-').trim();
    const role3Label = String(fmt.baRole3Label || 'Kepala Sekolah').trim();
    const role3Name = String(fmt.baRole3Name || cfg.headmasterName || '').trim();
    const role3Nip = String(fmt.baRole3Nip !== undefined ? fmt.baRole3Nip : (cfg.headmasterNip || '-')).trim();

    const defRoomDocsForNotes = this.getDefaultRoomDocsFormat(cfg);
    const bottomNotesRaw = this._normalizeBeritaAcaraBottomNotes(
      fmt.baBottomNotes !== undefined ? fmt.baBottomNotes : defRoomDocsForNotes.baBottomNotes,
      defRoomDocsForNotes.baBottomNotes
    ).trim();

    const pagesHtml = groups.map((grp, gIdx) => {
      const students = Array.isArray(grp.students) ? grp.students : [];
      const roomLabel = roomOverride || String(grp.roomLabel || 'Ruang Ujian 1').trim();

      const expectedStr = autoCounts ? String(students.length) : (rawExpectedManual || String(students.length));
      const expectedNum = parseInt(expectedStr, 10);
      const absentNum = parseInt(rawAbsent, 10);
      let presentStr = rawPresentManual;
      if (!presentStr) {
        if (Number.isFinite(expectedNum)) {
          const absClean = Number.isFinite(absentNum) && absentNum >= 0 ? absentNum : 0;
          presentStr = String(Math.max(0, expectedNum - absClean));
        } else {
          presentStr = '';
        }
      }

      let resolvedRole2Name = role2NameManual;
      let resolvedRole2Nip = role2NipManual;
      if (autoSyncPengawas) {
        const matchedP = this.resolvePengawasForRoomAndDay(grp.roomLabel || roomLabel, dayName);
        if (matchedP) {
          resolvedRole2Name = matchedP.name || '';
          const syncedOfficialNip = this.resolveTeacherOfficialNip(matchedP);
          if (syncedOfficialNip) {
            resolvedRole2Nip = syncedOfficialNip;
          } else if (role2NipManual && role2NipManual !== '-') {
            resolvedRole2Nip = role2NipManual;
          } else {
            resolvedRole2Nip = '-';
          }
        }
      }

      const valOrNbsp = (v) => (v && String(v).trim() !== '' ? this.escapePrintHtml(v) : '&nbsp;');
      const pageBreakClass = gIdx > 0 ? ' room-doc-page-break' : '';
      const hmSigBaSrc = this._sanitizeSignatureDataUrl(cfg && cfg.headmasterSignature);

      const signRows = [
        { num: '1.', label: role2Label, name: resolvedRole2Name, nip: resolvedRole2Nip },
        { num: '2.', label: role3Label, name: role3Name, nip: role3Nip }
      ];

      const signTableRowsHtml = signRows.map((sr, sIdx) => `
        <tr>
          <td style="width:22px; padding:12px 4px 2px 0; vertical-align:bottom;">${sr.num}</td>
          <td style="width:140px; padding:12px 6px 2px 0; vertical-align:bottom;">${this.escapePrintHtml(sr.label)}</td>
          <td style="width:18px;"></td>
          <td style="width:205px; padding:12px 4px 2px 2px; border-bottom:1px solid #000000; vertical-align:bottom;">${valOrNbsp(sr.name)}</td>
          <td style="width:42px;"></td>
          <td rowspan="2" style="width:210px; vertical-align:bottom; padding:${sIdx === 0 ? '6px' : '12px'} 0 2px 0;">
            <table style="width:100%; border-collapse:collapse;">
              <tbody>
                <tr>
                  <td style="width:22px; padding:0 4px 1px 0; vertical-align:bottom;">${sr.num}</td>
                  ${(sIdx === 1 && hmSigBaSrc)
                    ? `<td style="border-bottom:1px solid #000000; height:28px; vertical-align:bottom; text-align:center; padding:0 0 2px 0;"><img src="${hmSigBaSrc}" alt="TTD Kepala Sekolah" data-word-max-w="130" data-word-max-h="30" style="max-height:30px; max-width:130px; width:auto; height:auto; object-fit:contain; display:inline-block; vertical-align:bottom;"></td>`
                    : `<td style="border-bottom:1px solid #000000; height:24px;">&nbsp;</td>`
                  }
                </tr>
              </tbody>
            </table>
          </td>
        </tr>
        <tr>
          <td style="padding:5px 4px 3px 0; vertical-align:bottom;">&nbsp;</td>
          <td style="padding:5px 6px 3px 0; vertical-align:bottom;">NIP</td>
          <td></td>
          <td style="padding:5px 4px 3px 2px; border-bottom:1px solid #000000; vertical-align:bottom;">${valOrNbsp(sr.nip)}</td>
          <td></td>
        </tr>
      `).join('');

      const headerHtml = useBannerKop
        ? `
          <div style="width:100%; margin:0 0 8px 0; padding:0; text-align:center;">
            <img src="${customKopImg}" alt="Kop Surat Sekolah" style="width:100%; max-height:105px; height:auto; object-fit:contain; display:block; margin:0 auto;">
          </div>
          <div style="text-align:center; line-height:1.32; margin-bottom:11px;">
            ${title1 ? `<div style="font-size:13px; font-weight:700; text-transform:uppercase;">${this.escapePrintHtml(title1)}</div>` : ''}
            ${title2 ? `<div style="font-size:13px; font-weight:700; text-transform:uppercase;">${this.escapePrintHtml(title2)}</div>` : ''}
            ${title3 ? `<div style="font-size:13px; font-weight:700; text-transform:uppercase;">${this.escapePrintHtml(title3)}</div>` : ''}
          </div>
        `
        : `
          <table style="width:100%; border-collapse:collapse; margin-bottom:11px;">
            <tbody>
              <tr>
                <td style="width:78px; vertical-align:top; text-align:left;">${logoCellHtml}</td>
                <td style="vertical-align:middle; text-align:center; line-height:1.32;">
                  ${title1 ? `<div style="font-size:13px; font-weight:700; text-transform:uppercase;">${this.escapePrintHtml(title1)}</div>` : ''}
                  ${title2 ? `<div style="font-size:13px; font-weight:700; text-transform:uppercase;">${this.escapePrintHtml(title2)}</div>` : ''}
                  ${title3 ? `<div style="font-size:13px; font-weight:700; text-transform:uppercase;">${this.escapePrintHtml(title3)}</div>` : ''}
                </td>
                <td style="width:78px;">&nbsp;</td>
              </tr>
            </tbody>
          </table>
        `;

      return `
        <div class="room-doc-paper-sheet${pageBreakClass}" style="width:210mm; min-height:${sheetMinH}; margin:0 auto 14px auto; padding:8mm 14mm; background:#ffffff; color:#000000; font-family:Arial, Helvetica, sans-serif; box-shadow:0 4px 16px rgba(15,23,42,0.12); box-sizing:border-box;">
          ${headerHtml}

          <p style="font-size:11px; line-height:1.5; margin:0 0 12px 0; text-align:justify;">
            Pada hari ini ${this.escapePrintHtml(dayName)} tanggal ${this.escapePrintHtml(dateNum)} bulan ${this.escapePrintHtml(monthName)} tahun ${this.escapePrintHtml(yearNum)}, di ${this.escapePrintHtml(locationText)} telah diselenggarakan ${this.escapePrintHtml(examDesc)}, dari pukul ${this.escapePrintHtml(timeStart)} sampai dengan pukul ${this.escapePrintHtml(timeEnd)}
          </p>

          <table style="width:100%; border-collapse:collapse; font-size:11px; margin-bottom:10px;">
            <tbody>
              <tr>
                <td style="width:24px; padding:4px 0 3px 0; vertical-align:bottom;">1.</td>
                <td style="width:170px; padding:4px 6px 3px 0; vertical-align:bottom;">Ruang</td>
                <td style="width:12px; padding:4px 3px 3px 3px; vertical-align:bottom; text-align:center;">:</td>
                <td style="padding:4px 4px 3px 4px; border-bottom:1px solid #000000; vertical-align:bottom;">${valOrNbsp(roomLabel)}</td>
              </tr>
              <tr>
                <td style="padding:4px 0 3px 0;">&nbsp;</td>
                <td style="padding:4px 6px 3px 0; vertical-align:bottom;">Mata Pelajaran</td>
                <td style="padding:4px 3px 3px 3px; vertical-align:bottom; text-align:center;">:</td>
                <td style="padding:4px 4px 3px 4px; border-bottom:1px solid #000000; vertical-align:bottom; font-weight:600;">${valOrNbsp(subjectName)}</td>
              </tr>
              <tr>
                <td style="padding:4px 0 3px 0;">&nbsp;</td>
                <td style="padding:4px 6px 3px 0; vertical-align:bottom;">Jumlah Peserta Seharusnya</td>
                <td style="padding:4px 3px 3px 3px; vertical-align:bottom; text-align:center;">:</td>
                <td style="padding:4px 4px 3px 4px; border-bottom:1px solid #000000; vertical-align:bottom;">${valOrNbsp(expectedStr)}</td>
              </tr>
              <tr>
                <td style="padding:4px 0 3px 0;">&nbsp;</td>
                <td style="padding:4px 6px 3px 0; vertical-align:bottom;">Jumlah Hadir (Ikut Ujian)</td>
                <td style="padding:4px 3px 3px 3px; vertical-align:bottom; text-align:center;">:</td>
                <td style="padding:4px 4px 3px 4px; border-bottom:1px solid #000000; vertical-align:bottom;">${valOrNbsp(presentStr)}</td>
              </tr>
              <tr>
                <td style="padding:4px 0 3px 0;">&nbsp;</td>
                <td style="padding:4px 6px 3px 0; vertical-align:bottom;">Jumlah Tidak Hadir</td>
                <td style="padding:4px 3px 3px 3px; vertical-align:bottom; text-align:center;">:</td>
                <td style="padding:4px 4px 3px 4px; border-bottom:1px solid #000000; vertical-align:bottom;">${valOrNbsp(rawAbsent)}</td>
              </tr>
              <tr>
                <td style="padding:4px 0 3px 0;">&nbsp;</td>
                <td style="padding:4px 6px 3px 0; vertical-align:bottom;">Username Tidak Hadir</td>
                <td style="padding:4px 3px 3px 3px; vertical-align:bottom; text-align:center;">:</td>
                <td style="padding:4px 4px 3px 4px; border-bottom:1px solid #000000; vertical-align:bottom;">${valOrNbsp(absentUsernames)}</td>
              </tr>
            </tbody>
          </table>

          <div style="font-size:11px; margin-bottom:16px;">
            <table style="width:100%; border-collapse:collapse; margin-bottom:5px;">
              <tbody>
                <tr>
                  <td style="width:24px; padding:2px 0;">2.</td>
                  <td style="padding:2px 0;">Catatan selama Tes :</td>
                </tr>
              </tbody>
            </table>
            <div style="margin-left:24px; border:1px solid #000000; min-height:76px; padding:8px 10px; font-size:11px; line-height:1.45; white-space:pre-line;">${testNotes ? this.escapePrintHtml(testNotes) : '&nbsp;'}</div>
          </div>

          <div style="font-size:11px; margin-bottom:10px;">${this.escapePrintHtml(introSignLabel)}</div>

          <table style="width:100%; border-collapse:collapse; font-size:11px; margin-bottom:22px; break-inside:avoid; page-break-inside:avoid;">
            <thead>
              <tr>
                <th colspan="5" style="text-align:left; font-weight:normal;">&nbsp;</th>
                <th style="width:210px; text-align:center; font-weight:700; font-size:11px; padding-bottom:2px;">TTD</th>
              </tr>
            </thead>
            <tbody>
              ${signTableRowsHtml}
            </tbody>
          </table>

          ${bottomNotesRaw
            ? `
              <table style="width:62%; border-collapse:collapse; border:1px solid #000000; margin-bottom:24px; break-inside:avoid; page-break-inside:avoid;">
                <tbody>
                  <tr>
                    <td style="padding:6px 8px; font-size:10px; line-height:1.4;">
                      <div style="font-weight:700; font-style:italic; margin-bottom:2px;">Catatan:</div>
                      <div style="white-space:pre-line;">${this.escapePrintHtml(bottomNotesRaw)}</div>
                    </td>
                  </tr>
                </tbody>
              </table>
            `
            : ''
          }

          ${this.getPrintFooterNoteHtml('margin-top:8px; font-size:8px;')}
        </div>
      `;
    }).join('');

    return pagesHtml;
  }

  async downloadRoomDocsPDF(sheetsHtml, options = {}) {
    if (!sheetsHtml || !String(sheetsHtml).trim()) {
      alert("Tidak ada dokumen untuk di-download.");
      return;
    }
    if (typeof html2pdf === 'undefined' && typeof window !== 'undefined' && typeof window.cbtEnsureLib === 'function') {
      await window.cbtEnsureLib('html2pdf').catch(() => null);
    }
    if (typeof html2pdf === 'undefined') {
      alert("Library pembuat PDF belum termuat. Silakan muat ulang halaman dan coba lagi.");
      return;
    }

    const btnPdf = document.getElementById('btnDownloadRoomDocPdf');
    const prevBtnHtml = btnPdf ? btnPdf.innerHTML : '';
    if (btnPdf) {
      btnPdf.disabled = true;
      btnPdf.innerHTML = '<span>⏳ Membuat PDF...</span>';
    }

    const paperSize = String(options.paperSize || 'F4').toUpperCase() === 'A4' ? 'A4' : 'F4';
    const pdfHeightMm = paperSize === 'A4' ? 297 : 330;
    const prevScrollY = window.scrollY || window.pageYOffset || 0;
    const prevScrollX = window.scrollX || window.pageXOffset || 0;
    const docSlug = options.docType === 'seating'
      ? 'Denah_Peserta'
      : (options.docType === 'berita_acara' ? 'Berita_Acara' : 'Daftar_Peserta');
    const subjectSlug = options.subjectLabel
      ? String(options.subjectLabel).trim().replace(/[^a-z0-9]+/gi, '_').replace(/^_+|_+$/g, '')
      : '';
    const scopeSlug = String(options.scopeLabel || 'Ruang').replace(/[^a-z0-9]+/gi, '_');
    const filename = `${docSlug}${subjectSlug ? '_' + subjectSlug : ''}_${scopeSlug}_${Date.now()}.pdf`;

    try {
      try { window.getSelection && window.getSelection().removeAllRanges(); } catch (e) {}
      window.scrollTo(0, 0);
      const tempWrapper = document.createElement('div');
      tempWrapper.innerHTML = sheetsHtml;
      const sheets = Array.from(tempWrapper.querySelectorAll('.room-doc-paper-sheet'));
      if (sheets.length === 0) {
        throw new Error('Tidak ada halaman dokumen untuk diekspor.');
      }

      const sheetOpt = {
        margin: [0, 0, 0, 0],
        filename,
        image: { type: 'jpeg', quality: 0.98 },
        html2canvas: {
          scale: sheets.length > 20 ? 1.5 : 1.85,
          useCORS: true,
          logging: false,
          scrollX: 0,
          scrollY: 0,
          backgroundColor: '#ffffff',
          ignoreElements: (el) => {
            if (!el || !el.tagName) return false;
            const tag = el.tagName.toUpperCase();
            if (tag === 'SCRIPT' || tag === 'NOSCRIPT') return true;
            const doc = el.ownerDocument;
            if (doc && el.parentElement === doc.body) {
              const cls = typeof el.className === 'string' ? el.className : '';
              return !cls.includes('html2pdf__');
            }
            return false;
          },
          onclone: (clonedDoc) => {
            clonedDoc.documentElement.classList.remove('dark');
            if (clonedDoc.body) {
              clonedDoc.body.classList.remove('dark');
              clonedDoc.body.style.background = '#ffffff';
              clonedDoc.body.style.backgroundImage = 'none';
            }
            try { clonedDoc.getSelection && clonedDoc.getSelection().removeAllRanges(); } catch (e) {}
            const resetStyle = clonedDoc.createElement('style');
            resetStyle.textContent = `
              .room-doc-paper-sheet { background: #ffffff !important; background-color: #ffffff !important; }
            `;
            if (clonedDoc.head) clonedDoc.head.appendChild(resetStyle);
            const container = clonedDoc.querySelector('.html2pdf__container');
            if (container) {
              container.style.left = '0px';
              container.style.right = 'auto';
              container.style.top = '0px';
              container.style.margin = '0px';
            }
          }
        },
        jsPDF: { unit: 'mm', format: [210, pdfHeightMm], orientation: 'portrait' }
      };

      const seedHtml = '<div style="width:10px;height:10px;background:#ffffff;"></div>';
      const pdfDoc = await html2pdf().set(sheetOpt).from(seedHtml).toPdf().get('pdf');

      for (let i = 0; i < sheets.length; i++) {
        await new Promise(resolve => setTimeout(resolve, 0));
        const sheet = sheets[i];
        sheet.classList.remove('room-doc-page-break');
        sheet.style.margin = '0';
        sheet.style.boxShadow = 'none';
        sheet.style.pageBreakBefore = 'auto';
        sheet.style.breakBefore = 'auto';
        sheet.style.width = '210mm';
        sheet.style.maxWidth = '210mm';
        sheet.style.minHeight = 'auto';
        sheet.style.padding = '8mm 12mm';
        sheet.style.background = '#ffffff';
        sheet.style.color = '#000000';

        const canvas = await html2pdf().set(sheetOpt).from(sheet.outerHTML).toCanvas().get('canvas');
        const imgData = canvas.toDataURL('image/jpeg', sheets.length > 20 ? 0.86 : 0.92);

        if (i > 0) {
          pdfDoc.addPage([210, pdfHeightMm], 'portrait');
        }

        const pageW = 210;
        const maxPageH = pdfHeightMm - 2;
        const naturalH = (canvas.height * pageW) / canvas.width;
        if (naturalH > maxPageH) {
          const ratio = maxPageH / naturalH;
          const fitW = pageW * ratio;
          const offsetX = (pageW - fitW) / 2;
          pdfDoc.addImage(imgData, 'JPEG', offsetX, 0, fitW, maxPageH, undefined, 'FAST');
        } else {
          pdfDoc.addImage(imgData, 'JPEG', 0, 0, pageW, naturalH, undefined, 'FAST');
        }
      }

      pdfDoc.save(filename);
    } catch (err) {
      console.error("Gagal export PDF Dokumen Ruang:", err);
      alert("Gagal mengunduh file PDF: " + (err && err.message ? err.message : "Terjadi kesalahan."));
    } finally {
      window.scrollTo(prevScrollX, prevScrollY);
      if (btnPdf) {
        btnPdf.disabled = false;
        btnPdf.innerHTML = prevBtnHtml;
      }
    }
  }

  async downloadRoomDocsDOC(sheetsHtml, options = {}) {
    if (!sheetsHtml || !String(sheetsHtml).trim()) {
      alert("Tidak ada dokumen untuk di-download.");
      return;
    }

    const btnDoc = document.getElementById('btnDownloadRoomDocWord');
    const prevBtnHtml = btnDoc ? btnDoc.innerHTML : '';
    if (btnDoc) {
      btnDoc.disabled = true;
      btnDoc.innerHTML = '<span>⏳ Membuat Word...</span>';
    }

    try {
      const tempDiv = document.createElement('div');
      tempDiv.innerHTML = sheetsHtml;
      const sheets = Array.from(tempDiv.querySelectorAll('.room-doc-paper-sheet'));
      sheets.forEach((sheet, idx) => {
        sheet.style.width = '100%';
        sheet.style.maxWidth = '100%';
        sheet.style.margin = '0';
        sheet.style.padding = '0';
        sheet.style.boxShadow = 'none';
        sheet.style.minHeight = 'auto';
        sheet.style.background = '#ffffff';
        if (idx > 0) {
          sheet.style.pageBreakBefore = 'always';
          sheet.style.breakBefore = 'page';
        }
      });

      const paperSize = String(options.paperSize || 'F4').toUpperCase() === 'A4' ? 'A4' : 'F4';
      const sizeCss = paperSize === 'A4' ? '21.0cm 29.7cm' : '21.0cm 33.0cm';
      const docTitle = options.docType === 'seating'
        ? 'Denah Posisi Duduk Peserta Ujian'
        : (options.docType === 'berita_acara' ? 'Berita Acara Pelaksanaan Ujian' : 'Daftar Nama Peserta Ujian');
      const buildRoomWordHtml = (innerHtml) => `
        <html xmlns:o="urn:schemas-microsoft-com:office:office"
              xmlns:w="urn:schemas-microsoft-com:office:word"
              xmlns="http://www.w3.org/TR/REC-html40">
        <head>
          <meta charset="utf-8">
          <title>${this.escapePrintHtml(docTitle)}</title>
          <style>
            @page Section1 {
              size: ${sizeCss};
              mso-page-orientation: portrait;
              margin: 0.9cm 1.2cm 0.9cm 1.2cm;
            }
            div.Section1 { page: Section1; }
            body { font-family: Arial, Helvetica, sans-serif; color: #000000; background: #ffffff !important; margin: 0; padding: 0; }
            .room-doc-paper-sheet { width: 100% !important; padding: 0 !important; margin: 0 !important; box-shadow: none !important; min-height: auto !important; }
            .room-doc-page-break { page-break-before: always; break-before: page; }
          </style>
        </head>
        <body><div class="Section1">${innerHtml}</div></body>
        </html>
      `;

      const docSlug = options.docType === 'seating'
        ? 'Denah_Peserta'
        : (options.docType === 'berita_acara' ? 'Berita_Acara' : 'Daftar_Peserta');
      const subjectSlug = options.subjectLabel
        ? String(options.subjectLabel).trim().replace(/[^a-z0-9]+/gi, '_').replace(/^_+|_+$/g, '')
        : '';
      const scopeSlug = String(options.scopeLabel || 'Ruang').replace(/[^a-z0-9]+/gi, '_');
      const blob = await this._prepareWordImagesAndBuildBlob(tempDiv, buildRoomWordHtml, (img, dims) => {
        const alt = String(img.getAttribute('alt') || '');
        const natW = dims.width || 800;
        const natH = dims.height || 200;
        img.style.maxHeight = 'none';
        img.style.objectFit = '';
        if (alt === 'Kop Surat Sekolah') {
          const ratio = Math.min(665 / natW, 105 / natH, 1);
          const targetW = Math.max(1, Math.round(natW * ratio));
          const targetH = Math.max(1, Math.round(natH * ratio));
          img.setAttribute('width', String(targetW));
          img.setAttribute('height', String(targetH));
          img.style.width = `${targetW}px`;
          img.style.height = `${targetH}px`;
        } else if (alt === 'TTD Kepala Sekolah') {
          const maxW = parseInt(img.getAttribute('data-word-max-w') || '135', 10) || 135;
          const maxH = parseInt(img.getAttribute('data-word-max-h') || '46', 10) || 46;
          const ratio = Math.min(maxW / natW, maxH / natH, 1);
          const targetW = Math.max(1, Math.round(natW * ratio));
          const targetH = Math.max(1, Math.round(natH * ratio));
          img.setAttribute('width', String(targetW));
          img.setAttribute('height', String(targetH));
          img.style.width = `${targetW}px`;
          img.style.height = `${targetH}px`;
        } else {
          img.setAttribute('width', '58');
          img.setAttribute('height', '58');
          img.style.width = '58px';
          img.style.height = '58px';
        }
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${docSlug}${subjectSlug ? '_' + subjectSlug : ''}_${scopeSlug}_${Date.now()}.doc`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      console.error("Gagal export Word Dokumen Ruang:", err);
      alert("Gagal mengunduh file Word: " + (err && err.message ? err.message : "Terjadi kesalahan."));
    } finally {
      if (btnDoc) {
        btnDoc.disabled = false;
        btnDoc.innerHTML = prevBtnHtml;
      }
    }
  }

  printRoomDocsDirect(sheetsHtml) {
    if (!sheetsHtml || !String(sheetsHtml).trim()) {
      alert("Tidak ada dokumen untuk dicetak.");
      return;
    }
    const printArea = document.getElementById('printableAttendanceArea');
    if (!printArea) {
      window.print();
      return;
    }
    printArea.innerHTML = sheetsHtml;
    printArea.classList.remove('hidden');
    document.body.classList.add('printing-attendance');
    setTimeout(() => {
      window.print();
      setTimeout(() => {
        printArea.classList.add('hidden');
        document.body.classList.remove('printing-attendance');
      }, 1000);
    }, 250);
  }

  buildDashboardDistributionData(results = []) {
    const list = Array.isArray(results) ? results : [];
    const brackets = [
      { label: '< 50', desc: 'Perlu Bimbingan', min: -Infinity, max: 49.999, color: '#e11d48' },
      { label: '50–64', desc: 'Cukup', min: 50, max: 64.999, color: '#f97316' },
      { label: '65–74', desc: 'Hampir Tuntas', min: 65, max: 74.999, color: '#f59e0b' },
      { label: '75–84', desc: 'Tuntas (Baik)', min: 75, max: 84.999, color: '#2563eb' },
      { label: '85–100', desc: 'Sangat Baik', min: 85, max: Infinity, color: '#10b981' }
    ];
    const total = list.length;
    return brackets.map(b => {
      const count = list.filter(r => {
        const s = Number(r && r.finalScore ? r.finalScore : 0);
        return s >= b.min && s <= b.max;
      }).length;
      return {
        ...b,
        count,
        pct: total > 0 ? Math.round((count / total) * 100) : 0
      };
    });
  }

  buildDashboardChartSvg(distData = []) {
    const data = Array.isArray(distData) && distData.length > 0 ? distData : this.buildDashboardDistributionData([]);
    const width = 640;
    const height = 225;
    const margin = { top: 26, right: 20, bottom: 40, left: 42 };
    const innerW = width - margin.left - margin.right;
    const innerH = height - margin.top - margin.bottom;
    const maxCount = Math.max(1, ...data.map(d => Number(d.count || 0)));
    const yMax = Math.ceil(maxCount * 1.15);
    const step = innerW / data.length;
    const barW = Math.min(68, step * 0.58);

    const gridLines = [];
    const tickCount = 4;
    for (let i = 0; i <= tickCount; i++) {
      const val = Math.round((yMax / tickCount) * i);
      const yPos = margin.top + innerH - (yMax > 0 ? (val / yMax) * innerH : 0);
      gridLines.push(`
        <line x1="${margin.left}" y1="${yPos.toFixed(1)}" x2="${width - margin.right}" y2="${yPos.toFixed(1)}" stroke="#e2e8f0" stroke-width="1" stroke-dasharray="3,3" />
        <text x="${margin.left - 8}" y="${(yPos + 3.5).toFixed(1)}" text-anchor="end" fill="#64748b" font-family="Arial, Helvetica, sans-serif" font-size="10.5" font-weight="600">${val}</text>
      `);
    }

    const kkmX = margin.left + step * 3;
    const kkmLine = `
      <line x1="${kkmX.toFixed(1)}" y1="${margin.top}" x2="${kkmX.toFixed(1)}" y2="${margin.top + innerH}" stroke="#10b981" stroke-width="1.6" stroke-dasharray="4,3" />
      <text x="${(kkmX + 5).toFixed(1)}" y="${margin.top + 11}" fill="#059669" font-family="Arial, Helvetica, sans-serif" font-size="10" font-weight="700">Batas Tuntas ≥75 →</text>
    `;

    const barsSvg = data.map((d, idx) => {
      const cx = margin.left + step * idx + step / 2;
      const bx = cx - barW / 2;
      const barH = yMax > 0 ? Math.max(0, (Number(d.count || 0) / yMax) * innerH) : 0;
      const by = margin.top + innerH - barH;
      const valLabel = d.count > 0 ? `${d.count} (${d.pct}%)` : '0';
      return `
        <rect x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${barW.toFixed(1)}" height="${barH.toFixed(1)}" rx="5" fill="${d.color}" />
        <text x="${cx.toFixed(1)}" y="${Math.max(margin.top + 10, by - 6).toFixed(1)}" text-anchor="middle" fill="#1e293b" font-family="Arial, Helvetica, sans-serif" font-size="10.5" font-weight="700">${this.escapePrintHtml(valLabel)}</text>
        <text x="${cx.toFixed(1)}" y="${margin.top + innerH + 17}" text-anchor="middle" fill="#334155" font-family="Arial, Helvetica, sans-serif" font-size="11" font-weight="700">${this.escapePrintHtml(d.label)}</text>
        <text x="${cx.toFixed(1)}" y="${margin.top + innerH + 30}" text-anchor="middle" fill="#64748b" font-family="Arial, Helvetica, sans-serif" font-size="9" font-weight="600">${this.escapePrintHtml(d.desc)}</text>
      `;
    }).join('');

    return `
      <svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
        <rect x="0" y="0" width="${width}" height="${height}" fill="#ffffff" />
        ${gridLines.join('')}
        <line x1="${margin.left}" y1="${margin.top}" x2="${margin.left}" y2="${margin.top + innerH}" stroke="#94a3b8" stroke-width="1.2" />
        <line x1="${margin.left}" y1="${margin.top + innerH}" x2="${width - margin.right}" y2="${margin.top + innerH}" stroke="#94a3b8" stroke-width="1.2" />
        ${kkmLine}
        ${barsSvg}
      </svg>
    `.trim();
  }

  async svgToPngDataUrl(svgString, width = 1280, height = 450) {
    const svgDataUri = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svgString);
    if (typeof document === 'undefined' || typeof Image === 'undefined') {
      return svgDataUri;
    }
    return new Promise((resolve) => {
      try {
        const img = new Image();
        img.onload = () => {
          try {
            const canvas = document.createElement('canvas');
            canvas.width = width;
            canvas.height = height;
            const ctx = canvas.getContext('2d');
            if (!ctx) {
              resolve(svgDataUri);
              return;
            }
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, width, height);
            ctx.drawImage(img, 0, 0, width, height);
            resolve(canvas.toDataURL('image/png'));
          } catch (e) {
            resolve(svgDataUri);
          }
        };
        img.onerror = () => resolve(svgDataUri);
        img.src = svgDataUri;
      } catch (e) {
        resolve(svgDataUri);
      }
    });
  }

  buildDashboardSummaryReportHtml(snapshot = {}, chartDataUrl = '') {
    const cfg = this.getSchoolConfig();
    const schoolName = String(cfg.schoolName || 'SMP NEGERI 2 PACET').trim();
    const logoSrc = cfg.logoBase64 && String(cfg.logoBase64).trim() ? cfg.logoBase64 : '';
    const scopeLabel = String(snapshot.scopeSubtitle || 'Ringkasan Penyelenggaraan Ujian (CBT)').trim();
    const printedBy = String(snapshot.printedBy || 'Administrator Sistem').trim();
    const printedAt = this.formatIndonesianDateTime ? this.formatIndonesianDateTime(new Date()) : new Date().toLocaleString('id-ID');

    const qSum = snapshot.questionSummary || { totalQuestions: 0, readyCount: 0, warningCount: 0, errorCount: 0, readyPercent: 0 };
    const studentCount = Number(snapshot.studentCount || 0);
    const classCount = Number(snapshot.classCount || 0);
    const resultsCount = Number(snapshot.resultsCount || 0);
    const activeLiveCount = Number(snapshot.activeLiveCount || 0);
    const analytics = snapshot.analytics || { averageScore: 0, highestScore: 0, lowestScore: 0, passRatePercentage: 0 };
    const passedTotal = Number(snapshot.passedTotal || 0);
    const distData = Array.isArray(snapshot.distData) ? snapshot.distData : this.buildDashboardDistributionData([]);
    const activeSchedules = Array.isArray(snapshot.activeSchedules) ? snapshot.activeSchedules : [];
    const manualConfig = snapshot.manualConfig || null;
    const recentResults = Array.isArray(snapshot.recentResults) ? snapshot.recentResults.slice(0, 5) : [];

    const totalQ = Math.max(1, Number(qSum.totalQuestions || 0));
    const readyPct = qSum.totalQuestions > 0 ? Math.round((Number(qSum.readyCount || 0) / totalQ) * 100) : 0;
    const warnPct = qSum.totalQuestions > 0 ? Math.round((Number(qSum.warningCount || 0) / totalQ) * 100) : 0;
    const errPct = qSum.totalQuestions > 0 ? Math.max(0, 100 - readyPct - warnPct) : 0;

    const chartBlockHtml = resultsCount > 0 && chartDataUrl
      ? `
        <div style="text-align:center; padding:4px 0 6px 0;">
          <img src="${chartDataUrl}" alt="Grafik Distribusi Nilai" style="width:100%; max-width:100%; height:auto; display:block; margin:0 auto;">
        </div>
      `
      : `
        <div style="padding:22px 12px; text-align:center; background:#f8fafc; border:1px dashed #cbd5e1; border-radius:8px; color:#64748b; font-size:10.5px;">
          Belum ada data nilai ujian masuk untuk ditampilkan pada grafik distribusi nilai.
        </div>
      `;

    const schedulesRowsHtml = activeSchedules.length > 0
      ? activeSchedules.slice(0, 5).map(sch => `
          <tr>
            <td style="padding:4px 6px; border-bottom:1px solid #e2e8f0; font-weight:700; color:#0f172a;">${this.escapePrintHtml(sch.subject || '-')}</td>
            <td style="padding:4px 6px; border-bottom:1px solid #e2e8f0; color:#475569;">${this.escapePrintHtml([sch.day, sch.date, sch.time].filter(Boolean).join(' • ') || '-')}</td>
            <td style="padding:4px 6px; border-bottom:1px solid #e2e8f0; text-align:center; font-family:monospace; font-weight:700; color:#1d4ed8;">${this.escapePrintHtml(sch.token || '-')}</td>
          </tr>
        `).join('')
      : `
          <tr>
            <td style="padding:5px 6px; font-weight:700; color:#0f172a;">${this.escapePrintHtml((manualConfig && manualConfig.subject) || 'Mode Manual')}</td>
            <td style="padding:5px 6px; color:#475569;">${this.escapePrintHtml(((manualConfig && manualConfig.targetClass) || 'Semua Kelas') + ' • ' + ((manualConfig && manualConfig.durationMinutes) || 80) + ' mnt')}</td>
            <td style="padding:5px 6px; text-align:center; font-family:monospace; font-weight:700; color:#1d4ed8;">${this.escapePrintHtml((manualConfig && manualConfig.examToken) || 'CBT80M')}</td>
          </tr>
        `;

    const recentRowsHtml = recentResults.length > 0
      ? recentResults.map((r, idx) => {
          const score = Number(r && r.finalScore ? r.finalScore : 0);
          const isRem = score < 75;
          return `
            <tr>
              <td style="padding:4.5px 6px; border-bottom:1px solid #e2e8f0; text-align:center; font-weight:700; color:#64748b;">${idx + 1}</td>
              <td style="padding:4.5px 6px; border-bottom:1px solid #e2e8f0; font-weight:700; color:#0f172a;">${this.escapePrintHtml((r && r.student && r.student.name) || '-')}</td>
              <td style="padding:4.5px 6px; border-bottom:1px solid #e2e8f0; color:#1d4ed8; font-weight:700;">${this.escapePrintHtml(r && r.student && r.student.class ? 'Kelas ' + r.student.class : '-')}</td>
              <td style="padding:4.5px 6px; border-bottom:1px solid #e2e8f0; color:#334155;">${this.escapePrintHtml((r && r.subject) || '-')}</td>
              <td style="padding:4.5px 6px; border-bottom:1px solid #e2e8f0; text-align:center; font-weight:700; white-space:nowrap;">✓${r.correctCount || 0} / ✗${r.incorrectCount || 0} / ?${r.unattemptedCount || 0}</td>
              <td style="padding:4.5px 6px; border-bottom:1px solid #e2e8f0; text-align:center; font-weight:800; color:${isRem ? '#b45309' : '#047857'};">${score}</td>
              <td style="padding:4.5px 6px; border-bottom:1px solid #e2e8f0; text-align:center; font-weight:700; font-size:9px; color:${isRem ? '#be123c' : '#059669'};">${isRem ? 'Remedial' : 'Tidak Remedial'}</td>
              <td style="padding:4.5px 6px; border-bottom:1px solid #e2e8f0; font-family:monospace; font-size:9px; color:#64748b; white-space:nowrap;">${this.escapePrintHtml((r && r.completedAt) || '-')}</td>
            </tr>
          `;
        }).join('')
      : `<tr><td colspan="8" style="padding:12px; text-align:center; color:#94a3b8; font-size:10px;">Belum ada peserta yang menyelesaikan ujian.</td></tr>`;

    return `
      <div class="dashboard-pdf-sheet" style="width:210mm; min-height:295mm; margin:0 auto; padding:10mm 13mm; background:#ffffff; color:#0f172a; font-family:Arial, Helvetica, sans-serif; box-sizing:border-box;">
        <!-- Header Laporan -->
        <table style="width:100%; border-collapse:collapse; border-bottom:2.5px solid #124196; padding-bottom:8px; margin-bottom:12px;">
          <tbody>
            <tr>
              ${logoSrc ? `<td style="width:52px; vertical-align:middle; padding-bottom:8px;"><img src="${logoSrc}" alt="Logo" style="width:44px; height:44px; object-fit:contain; display:block;"></td>` : ''}
              <td style="vertical-align:middle; padding-bottom:8px;">
                <div style="font-size:10px; font-weight:700; text-transform:uppercase; letter-spacing:0.06em; color:#124196;">${this.escapePrintHtml(schoolName)} • CBT COMPUTER BASED TEST</div>
                <div style="font-size:15px; font-weight:800; color:#0f172a; margin-top:2px;">LAPORAN RINGKASAN DASHBOARD UJIAN</div>
                <div style="font-size:10px; color:#475569; margin-top:2px;">${this.escapePrintHtml(scopeLabel)}</div>
              </td>
              <td style="text-align:right; vertical-align:bottom; padding-bottom:8px; font-size:9.5px; color:#64748b; white-space:nowrap;">
                <div>Dicetak oleh: <strong style="color:#0f172a;">${this.escapePrintHtml(printedBy)}</strong></div>
                <div style="margin-top:2px;">${this.escapePrintHtml(printedAt)}</div>
              </td>
            </tr>
          </tbody>
        </table>

        <!-- 4 Statistik Utama (KPI) -->
        <table style="width:100%; border-collapse:separate; border-spacing:6px 0; margin:0 -6px 12px -6px; table-layout:fixed;">
          <tbody>
            <tr>
              <td style="background:#eff6ff; border:1px solid #bfdbfe; border-radius:10px; padding:9px 10px; vertical-align:top;">
                <div style="font-size:8.5px; font-weight:800; text-transform:uppercase; color:#1d4ed8;">Bank Soal</div>
                <div style="font-size:16px; font-weight:800; color:#0f172a; margin-top:3px;">${qSum.totalQuestions} Soal</div>
                <div style="font-size:9px; color:#1e40af; margin-top:2px;">${qSum.readyCount} siap (${qSum.readyPercent}% lolos)</div>
              </td>
              <td style="background:#f5f3ff; border:1px solid #ddd6fe; border-radius:10px; padding:9px 10px; vertical-align:top;">
                <div style="font-size:8.5px; font-weight:800; text-transform:uppercase; color:#6d28d9;">Peserta</div>
                <div style="font-size:16px; font-weight:800; color:#0f172a; margin-top:3px;">${studentCount} Siswa</div>
                <div style="font-size:9px; color:#5b21b6; margin-top:2px;">${classCount} kelas terdaftar</div>
              </td>
              <td style="background:#ecfdf5; border:1px solid #a7f3d0; border-radius:10px; padding:9px 10px; vertical-align:top;">
                <div style="font-size:8.5px; font-weight:800; text-transform:uppercase; color:#047857;">Nilai Masuk</div>
                <div style="font-size:16px; font-weight:800; color:#0f172a; margin-top:3px;">${resultsCount} Hasil</div>
                <div style="font-size:9px; color:#065f46; margin-top:2px;">${activeLiveCount} siswa ujian live</div>
              </td>
              <td style="background:#fff7ed; border:1px solid #fed7aa; border-radius:10px; padding:9px 10px; vertical-align:top;">
                <div style="font-size:8.5px; font-weight:800; text-transform:uppercase; color:#c2410c;">Rata-Rata Nilai</div>
                <div style="font-size:16px; font-weight:800; color:#0f172a; margin-top:3px;">${analytics.averageScore ?? 0}</div>
                <div style="font-size:9px; color:#9a3412; margin-top:2px;">Ketuntasan (≥75): ${analytics.passRatePercentage ?? 0}%</div>
              </td>
            </tr>
          </tbody>
        </table>

        <!-- Grafik Distribusi Nilai Siswa & Ringkasan Rentang -->
        <div style="border:1px solid #cbd5e1; border-radius:10px; padding:10px 12px; margin-bottom:12px; background:#ffffff;">
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px;">
            <div>
              <div style="font-size:11.5px; font-weight:800; color:#0f172a;">Distribusi Nilai Siswa</div>
              <div style="font-size:9.5px; color:#64748b;">Sebaran nilai akhir per rentang skor dengan batas ketuntasan minimal (KKM) 75.</div>
            </div>
          </div>

          ${chartBlockHtml}

          <table style="width:100%; border-collapse:separate; border-spacing:6px 0; margin:6px -6px 8px -6px; table-layout:fixed; text-align:center;">
            <tbody>
              <tr>
                <td style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; padding:6px;">
                  <div style="font-size:8.5px; font-weight:700; color:#64748b; text-transform:uppercase;">Nilai Tertinggi</div>
                  <div style="font-size:13px; font-weight:800; color:#059669; margin-top:2px;">${resultsCount > 0 ? analytics.highestScore : '-'}</div>
                </td>
                <td style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; padding:6px;">
                  <div style="font-size:8.5px; font-weight:700; color:#64748b; text-transform:uppercase;">Nilai Terendah</div>
                  <div style="font-size:13px; font-weight:800; color:#e11d48; margin-top:2px;">${resultsCount > 0 ? analytics.lowestScore : '-'}</div>
                </td>
                <td style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; padding:6px;">
                  <div style="font-size:8.5px; font-weight:700; color:#64748b; text-transform:uppercase;">Peserta Tuntas (≥75)</div>
                  <div style="font-size:13px; font-weight:800; color:#1d4ed8; margin-top:2px;">${passedTotal} dari ${resultsCount}</div>
                </td>
              </tr>
            </tbody>
          </table>

          <table style="width:100%; border-collapse:collapse; font-size:9.5px; border:1px solid #e2e8f0;">
            <thead>
              <tr style="background:#f1f5f9; color:#334155;">
                <th style="padding:4.5px 6px; text-align:left; border-bottom:1px solid #cbd5e1;">Rentang Nilai</th>
                <th style="padding:4.5px 6px; text-align:left; border-bottom:1px solid #cbd5e1;">Kategori Capaian</th>
                <th style="padding:4.5px 6px; text-align:center; border-bottom:1px solid #cbd5e1;">Jumlah Siswa</th>
                <th style="padding:4.5px 6px; text-align:center; border-bottom:1px solid #cbd5e1;">Persentase</th>
              </tr>
            </thead>
            <tbody>
              ${distData.map(d => `
                <tr>
                  <td style="padding:4px 6px; border-bottom:1px solid #e2e8f0; font-weight:700;">
                    <span style="display:inline-block; width:8px; height:8px; border-radius:2px; background:${d.color}; margin-right:5px;"></span>${this.escapePrintHtml(d.label)}
                  </td>
                  <td style="padding:4px 6px; border-bottom:1px solid #e2e8f0; color:#475569;">${this.escapePrintHtml(d.desc)}</td>
                  <td style="padding:4px 6px; border-bottom:1px solid #e2e8f0; text-align:center; font-weight:700;">${d.count} Siswa</td>
                  <td style="padding:4px 6px; border-bottom:1px solid #e2e8f0; text-align:center; font-weight:700; color:#0f172a;">${d.pct}%</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>

        <!-- Kesiapan Teknis Bank Soal & Jadwal Aktif -->
        <table style="width:100%; border-collapse:separate; border-spacing:8px 0; margin:0 -8px 12px -8px; table-layout:fixed;">
          <tbody>
            <tr>
              <td style="width:46%; vertical-align:top; border:1px solid #cbd5e1; border-radius:10px; padding:9px 10px; background:#ffffff;">
                <div style="font-size:10.5px; font-weight:800; color:#0f172a; margin-bottom:6px;">Kesiapan Teknis Bank Soal</div>
                <table style="width:100%; border-collapse:collapse; height:8px; margin-bottom:8px; border-radius:4px; overflow:hidden; background:#e2e8f0;">
                  <tbody>
                    <tr>
                      ${readyPct > 0 ? `<td style="width:${readyPct}%; background:#10b981; height:8px;"></td>` : ''}
                      ${warnPct > 0 ? `<td style="width:${warnPct}%; background:#fbbf24; height:8px;"></td>` : ''}
                      ${errPct > 0 ? `<td style="width:${errPct}%; background:#f43f5e; height:8px;"></td>` : ''}
                    </tr>
                  </tbody>
                </table>
                <table style="width:100%; border-collapse:separate; border-spacing:4px 0; margin:0 -4px; table-layout:fixed; text-align:center; font-size:9px;">
                  <tbody>
                    <tr>
                      <td style="background:#ecfdf5; border:1px solid #a7f3d0; border-radius:6px; padding:5px;">
                        <div style="font-size:12px; font-weight:800; color:#047857;">${qSum.readyCount}</div>
                        <div style="font-weight:700; color:#065f46;">Siap</div>
                      </td>
                      <td style="background:#fffbeb; border:1px solid #fde68a; border-radius:6px; padding:5px;">
                        <div style="font-size:12px; font-weight:800; color:#b45309;">${qSum.warningCount}</div>
                        <div style="font-weight:700; color:#92400e;">Perlu Cek</div>
                      </td>
                      <td style="background:#fff1f2; border:1px solid #fecdd3; border-radius:6px; padding:5px;">
                        <div style="font-size:12px; font-weight:800; color:#be123c;">${qSum.errorCount}</div>
                        <div style="font-weight:700; color:#9f1239;">Perbaikan</div>
                      </td>
                    </tr>
                  </tbody>
                </table>
              </td>
              <td style="width:54%; vertical-align:top; border:1px solid #cbd5e1; border-radius:10px; padding:9px 10px; background:#ffffff;">
                <div style="font-size:10.5px; font-weight:800; color:#0f172a; margin-bottom:6px;">Jadwal &amp; Token Ujian Aktif</div>
                <table style="width:100%; border-collapse:collapse; font-size:9px;">
                  <thead>
                    <tr style="background:#f8fafc; color:#475569;">
                      <th style="padding:3.5px 6px; text-align:left; border-bottom:1px solid #cbd5e1;">Mata Pelajaran</th>
                      <th style="padding:3.5px 6px; text-align:left; border-bottom:1px solid #cbd5e1;">Waktu / Cakupan</th>
                      <th style="padding:3.5px 6px; text-align:center; border-bottom:1px solid #cbd5e1;">Token</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${schedulesRowsHtml}
                  </tbody>
                </table>
              </td>
            </tr>
          </tbody>
        </table>

        <!-- Ringkasan 5 Nilai Teratas / Terbaru -->
        <div style="border:1px solid #cbd5e1; border-radius:10px; padding:9px 10px; margin-bottom:10px; background:#ffffff;">
          <div style="font-size:10.5px; font-weight:800; color:#0f172a; margin-bottom:6px;">5 Nilai Teratas / Terbaru Masuk</div>
          <table style="width:100%; border-collapse:collapse; font-size:9.5px;">
            <thead>
              <tr style="background:#f1f5f9; color:#334155;">
                <th style="padding:4.5px 6px; text-align:center; border-bottom:1px solid #cbd5e1; width:24px;">#</th>
                <th style="padding:4.5px 6px; text-align:left; border-bottom:1px solid #cbd5e1;">Nama Siswa</th>
                <th style="padding:4.5px 6px; text-align:left; border-bottom:1px solid #cbd5e1;">Kelas</th>
                <th style="padding:4.5px 6px; text-align:left; border-bottom:1px solid #cbd5e1;">Mata Pelajaran</th>
                <th style="padding:4.5px 6px; text-align:center; border-bottom:1px solid #cbd5e1;">B / S / K</th>
                <th style="padding:4.5px 6px; text-align:center; border-bottom:1px solid #cbd5e1;">Nilai</th>
                <th style="padding:4.5px 6px; text-align:center; border-bottom:1px solid #cbd5e1;">Status</th>
                <th style="padding:4.5px 6px; text-align:left; border-bottom:1px solid #cbd5e1;">Selesai</th>
              </tr>
            </thead>
            <tbody>
              ${recentRowsHtml}
            </tbody>
          </table>
        </div>

        ${this.getPrintFooterNoteHtml('margin-top:6px; font-size:8px;')}
      </div>
    `;
  }

  async exportDashboardSummaryPDF(snapshot = {}) {
    const distData = this.buildDashboardDistributionData(snapshot.scopedResults || []);
    const svgString = this.buildDashboardChartSvg(distData);
    const chartDataUrl = await this.svgToPngDataUrl(svgString, 1280, 450);
    const reportHtml = this.buildDashboardSummaryReportHtml({
      ...snapshot,
      distData
    }, chartDataUrl);

    if (typeof html2pdf === 'undefined' && typeof window !== 'undefined' && typeof window.cbtEnsureLib === 'function') {
      await window.cbtEnsureLib('html2pdf').catch(() => null);
    }

    if (typeof html2pdf === 'undefined') {
      const printArea = document.getElementById('printableAttendanceArea');
      if (printArea) {
        printArea.innerHTML = reportHtml;
        printArea.classList.remove('hidden');
        document.body.classList.add('printing-attendance');
        setTimeout(() => {
          window.print();
          setTimeout(() => {
            printArea.classList.add('hidden');
            document.body.classList.remove('printing-attendance');
          }, 1000);
        }, 200);
      } else {
        window.print();
      }
      return;
    }

    const btnPdf = document.getElementById('btnDownloadDashboardPdf');
    const prevBtnHtml = btnPdf ? btnPdf.innerHTML : '';
    if (btnPdf) {
      btnPdf.disabled = true;
      btnPdf.innerHTML = '<span>⏳ Membuat PDF...</span>';
    }

    const prevScrollX = window.scrollX || window.pageXOffset || 0;
    const prevScrollY = window.scrollY || window.pageYOffset || 0;
    const filename = `Laporan_Ringkasan_Dashboard_CBT_${Date.now()}.pdf`;

    try {
      window.scrollTo(0, 0);
      const sheetOpt = {
        margin: [0, 0, 0, 0],
        filename,
        image: { type: 'jpeg', quality: 0.98 },
        html2canvas: {
          scale: 2,
          useCORS: true,
          logging: false,
          scrollX: 0,
          scrollY: 0,
          backgroundColor: '#ffffff',
          onclone: (clonedDoc) => {
            clonedDoc.documentElement.classList.remove('dark');
            if (clonedDoc.body) {
              clonedDoc.body.classList.remove('dark');
              clonedDoc.body.style.background = '#ffffff';
              clonedDoc.body.style.backgroundImage = 'none';
              clonedDoc.body.style.color = '#0f172a';
            }
            const container = clonedDoc.querySelector('.html2pdf__container');
            if (container) {
              container.style.left = '0px';
              container.style.right = 'auto';
              container.style.top = '0px';
              container.style.margin = '0px';
              container.style.background = '#ffffff';
            }
          }
        },
        jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' }
      };

      const seedHtml = '<div style="width:10px;height:10px;background:#ffffff;"></div>';
      const pdfDoc = await html2pdf().set(sheetOpt).from(seedHtml).toPdf().get('pdf');
      const canvas = await html2pdf().set(sheetOpt).from(reportHtml).toCanvas().get('canvas');
      const imgData = canvas.toDataURL('image/jpeg', 0.98);

      const pageW = 210;
      const maxPageH = 295;
      const naturalH = (canvas.height * pageW) / canvas.width;
      if (naturalH > maxPageH) {
        const ratio = maxPageH / naturalH;
        const fitW = pageW * ratio;
        const offsetX = (pageW - fitW) / 2;
        pdfDoc.addImage(imgData, 'JPEG', offsetX, 0, fitW, maxPageH);
      } else {
        pdfDoc.addImage(imgData, 'JPEG', 0, 0, pageW, naturalH);
      }

      pdfDoc.save(filename);
    } catch (err) {
      console.error('Gagal export PDF ringkasan dashboard:', err);
      alert('Gagal membuat PDF ringkasan dashboard: ' + (err && err.message ? err.message : 'Terjadi kesalahan.'));
    } finally {
      window.scrollTo(prevScrollX, prevScrollY);
      if (btnPdf) {
        btnPdf.disabled = false;
        btnPdf.innerHTML = prevBtnHtml;
      }
    }
  }
}

window.cbtAdmin = new CBTAdmin();
