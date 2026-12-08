function splitBirthPlaceDate(raw) {
  const txt = String(raw || "").trim();
  if (!txt) return { birthPlace: "Mojokerto", birthDate: "10 Mei 2011" };
  const idx = txt.indexOf(",");
  if (idx > -1) {
    return {
      birthPlace: txt.slice(0, idx).trim() || "Mojokerto",
      birthDate: txt.slice(idx + 1).trim() || "10 Mei 2011"
    };
  }
  return { birthPlace: txt, birthDate: "-" };
}
function buildBirthPlaceDate(birthPlace, birthDate, fallbackRaw = "") {
  const p = String(birthPlace || "").trim();
  const d = String(birthDate || "").trim();
  if (p && d && d !== "-") return `${p}, ${d}`;
  if (p) return p;
  if (d) return d;
  return String(fallbackRaw || "").trim() || "-";
}
function cleanNisnString(raw) {
  return String(raw == null ? "" : raw)
    .replace(/[\u200B-\u200D\uFEFF\u00A0]/g, "")
    .trim()
    .replace(/^'+/, "")
    .replace(/\.0+$/, "")
    .replace(/[^A-Za-z0-9]/g, "");
}
function cleanPasswordString(raw) {
  return String(raw == null ? "" : raw)
    .replace(/[\u200B-\u200D\uFEFF\u00A0]/g, "")
    .trim();
}
function normalizeExamRoomDisplay(raw) {
  const txt = String(raw == null ? "" : raw).replace(/\s+/g, " ").trim();
  if (!txt || txt === "-" || /^belum\s+diatur$/i.test(txt)) return "";
  return txt;
}
function normalizeExamRoomKey(raw) {
  const s = normalizeExamRoomDisplay(raw).toUpperCase();
  if (!s) return "";
  return s.replace(/^RUANGAN?\b/i, "RUANG").replace(/[\s._-]+/g, "").replace(/([A-Z])0+(\d+)/g, "$1$2");
}
const SAMPLE_INITIAL_STUDENTS = [
  { nisn: "0081234501", name: "Ahmad Fauzan Pratama", class: "9A", birthPlace: "Mojokerto", birthDate: "12 Januari 2011", birthPlaceDate: "Mojokerto, 12 Januari 2011", gender: "Laki-laki", address: "Ds. Pacet RT 02 RW 01, Kec. Pacet", password: "123" },
  { nisn: "0081234502", name: "Aisyah Putri Maharani", class: "9A", birthPlace: "Mojokerto", birthDate: "24 Maret 2011", birthPlaceDate: "Mojokerto, 24 Maret 2011", gender: "Perempuan", address: "Ds. Claket RT 01 RW 03, Kec. Pacet", password: "123" },
  { nisn: "0081234503", name: "Bagus Setiawan", class: "9A", birthPlace: "Mojokerto", birthDate: "05 Juli 2011", birthPlaceDate: "Mojokerto, 05 Juli 2011", gender: "Laki-laki", address: "Ds. Padusan RT 04 RW 02, Kec. Pacet", password: "123" },
  { nisn: "0081234504", name: "Cantika Dewi Anggraini", class: "9A", birthPlace: "Mojokerto", birthDate: "18 Agustus 2011", birthPlaceDate: "Mojokerto, 18 Agustus 2011", gender: "Perempuan", address: "Ds. Cembor RT 03 RW 01, Kec. Pacet", password: "123" },
  { nisn: "0081234505", name: "Dimas Arya Pangestu", class: "9A", birthPlace: "Mojokerto", birthDate: "09 Februari 2011", birthPlaceDate: "Mojokerto, 09 Februari 2011", gender: "Laki-laki", address: "Ds. Kembangbelor RT 02 RW 02, Kec. Pacet", password: "123" },
  { nisn: "0081234506", name: "Eka Nur Safitri", class: "9B", birthPlace: "Mojokerto", birthDate: "15 September 2011", birthPlaceDate: "Mojokerto, 15 September 2011", gender: "Perempuan", address: "Ds. Nogosari RT 01 RW 01, Kec. Pacet", password: "123" },
  { nisn: "0081234507", name: "Farhan Maulana", class: "9B", birthPlace: "Mojokerto", birthDate: "30 Mei 2011", birthPlaceDate: "Mojokerto, 30 Mei 2011", gender: "Laki-laki", address: "Ds. Sajen RT 05 RW 02, Kec. Pacet", password: "123" },
  { nisn: "0081234508", name: "Gita Permatasari", class: "9B", birthPlace: "Mojokerto", birthDate: "11 Oktober 2011", birthPlaceDate: "Mojokerto, 11 Oktober 2011", gender: "Perempuan", address: "Ds. Petak RT 02 RW 03, Kec. Pacet", password: "123" },
  { nisn: "0081234509", name: "Hafizh Al-Rasyid", class: "9B", birthPlace: "Mojokerto", birthDate: "22 April 2011", birthPlaceDate: "Mojokerto, 22 April 2011", gender: "Laki-laki", address: "Ds. Pacet Selatan RT 03 RW 04, Kec. Pacet", password: "123" },
  { nisn: "0081234510", name: "Intan Berlian", class: "9C", birthPlace: "Mojokerto", birthDate: "03 Juni 2011", birthPlaceDate: "Mojokerto, 03 Juni 2011", gender: "Perempuan", address: "Ds. Bendunganjati RT 01 RW 02, Kec. Pacet", password: "123" },
  { nisn: "0081234511", name: "Joko Supriyanto", class: "9C", birthPlace: "Mojokerto", birthDate: "19 November 2010", birthPlaceDate: "Mojokerto, 19 November 2010", gender: "Laki-laki", address: "Ds. Wotanmas Jedong RT 03 RW 01, Kec. Ngoro", password: "123" },
  { nisn: "0081234512", name: "Khansa Nabila", class: "9C", birthPlace: "Mojokerto", birthDate: "28 Desember 2011", birthPlaceDate: "Mojokerto, 28 Desember 2011", gender: "Perempuan", address: "Ds. Kesimantengah RT 02 RW 01, Kec. Pacet", password: "123" }
];
const CBT_OFFLINE_VAULT_KEY = "cbt_offline_vault_v1";
const CBT_OFFLINE_VAULT_PREFIX = "CBT_VAULT_V1:";
function decodeOfflineVaultSafe() {
  try {
    const raw = localStorage.getItem(CBT_OFFLINE_VAULT_KEY);
    if (!raw || !raw.startsWith(CBT_OFFLINE_VAULT_PREFIX)) return null;
    const b64 = raw.slice(CBT_OFFLINE_VAULT_PREFIX.length);
    const bin = atob(b64);
    const salt = "SMPN2PACET_CBT_V338";
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i) ^ salt.charCodeAt(i % salt.length);
    }
    let jsonStr = "";
    if (typeof TextDecoder !== "undefined") {
      jsonStr = new TextDecoder().decode(bytes);
    } else {
      jsonStr = decodeURIComponent(escape(Array.from(bytes).map((b) => String.fromCharCode(b)).join("")));
    }
    const parsed = JSON.parse(jsonStr);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch (e) {
    return null;
  }
}
function isSampleStudentRoster(list) {
  if (!Array.isArray(list) || list.length === 0) return true;
  if (list.length > 15) return false;
  const sampleNisns = new Set(SAMPLE_INITIAL_STUDENTS.map((s) => String(s.nisn || "").trim()));
  let matchCount = 0;
  list.forEach((s) => {
    const nisn = String(s && s.nisn || "").trim();
    if (sampleNisns.has(nisn) || /^00812345\d{2}$/.test(nisn)) {
      matchCount++;
    }
  });
  return matchCount >= list.length;
}
const PENDING_STUDENTS_SYNC_KEY = "cbt_pending_students_sync_v1";
function isDemoOrSampleStudent(student) {
  const nisn = cleanNisnString(student && student.nisn).toUpperCase();
  if (!nisn) return false;
  if (/^0081234\d{2,3}$/.test(nisn)) return true;
  return SAMPLE_INITIAL_STUDENTS.some((s) => cleanNisnString(s.nisn).toUpperCase() === nisn);
}
if (typeof window !== "undefined") {
  window.SAMPLE_INITIAL_STUDENTS = SAMPLE_INITIAL_STUDENTS;
  window.isSampleStudentRoster = isSampleStudentRoster;
}
class StudentManager {
  constructor() {
    this._hintMemoryList = null;
    this._lastCloudPushPromise = null;
    this._lastCloudSyncResult = null;
    this.students = this.loadStudents();
  }
  hasPendingStudentsSync() {
    try {
      return localStorage.getItem(PENDING_STUDENTS_SYNC_KEY) === "1";
    } catch (e) {
      return false;
    }
  }
  markPendingStudentsSync(pending = true) {
    try {
      if (pending) {
        localStorage.setItem(PENDING_STUDENTS_SYNC_KEY, "1");
      } else {
        localStorage.removeItem(PENDING_STUDENTS_SYNC_KEY);
      }
    } catch (e) {
    }
  }
  getLastCloudSyncResult() {
    return this._lastCloudSyncResult;
  }
  async waitLastCloudPush() {
    if (!this._lastCloudPushPromise) return this._lastCloudSyncResult;
    try {
      return await this._lastCloudPushPromise;
    } catch (e) {
      return this._lastCloudSyncResult || { success: false, message: e && e.message ? e.message : String(e) };
    }
  }
  async syncStudentsToCloudNow(listOverride = null) {
    if (!this._hasSuperAdminSession()) {
      return { success: false, authRequired: true, message: "Hanya Super Admin yang dapat mengirim data siswa ke server." };
    }
    const targetList = Array.isArray(listOverride) ? listOverride.map((s, idx) => this.normalizeStudent(s, idx)) : this.students;
    if (Array.isArray(listOverride)) {
      this.students = targetList;
      try {
        localStorage.setItem("cbt_students_list", JSON.stringify(this.students));
      } catch (e) {
      }
      if (!isSampleStudentRoster(this.students) && typeof window !== "undefined" && window.cbtAdmin && typeof window.cbtAdmin.persistOfflineVaultSnapshot === "function") {
        window.cbtAdmin.persistOfflineVaultSnapshot();
      }
    }
    if (typeof window === "undefined" || !window.supabaseSync || !window.supabaseSync.isCloudConfigured()) {
      const offlineRes = { success: false, offline: true, message: "Koneksi server database belum aktif." };
      this._lastCloudSyncResult = offlineRes;
      this.markPendingStudentsSync(true);
      return offlineRes;
    }
    if (!window.supabaseSync.client || !window.supabaseSync.isConnected) {
      try {
        window.supabaseSync.initClient();
      } catch (e) {
      }
    }
    this.markPendingStudentsSync(true);
    const pushPromise = Promise.resolve(
      window.supabaseSync.pushStateKey("cbt_students_list", this.students)
    ).then((res) => {
      const normalized = res && typeof res === "object" ? res : { success: false, message: "Respon server tidak valid." };
      if (normalized.success) {
        this.markPendingStudentsSync(false);
      }
      this._lastCloudSyncResult = normalized;
      if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
        window.dispatchEvent(new CustomEvent("cbt-students-sync-status", { detail: normalized }));
      }
      return normalized;
    }).catch((err) => {
      const failed = { success: false, networkError: true, message: err && err.message ? err.message : String(err) };
      this._lastCloudSyncResult = failed;
      if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
        window.dispatchEvent(new CustomEvent("cbt-students-sync-status", { detail: failed }));
      }
      return failed;
    });
    this._lastCloudPushPromise = pushPromise;
    return pushPromise;
  }
  _getBestLocalAdminRoster() {
    if (Array.isArray(this.students) && this.students.length > 0 && !isSampleStudentRoster(this.students)) {
      return this.students.map((s, idx) => this.normalizeStudent(s, idx));
    }
    try {
      const saved = localStorage.getItem("cbt_students_list");
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) {
          const norm = parsed.map((s, idx) => this.normalizeStudent(s, idx));
          if (!isSampleStudentRoster(norm)) return norm;
        }
      }
    } catch (e) {
    }
    const vault = decodeOfflineVaultSafe();
    if (vault && Array.isArray(vault.students) && vault.students.length > 0) {
      const norm = vault.students.map((s, idx) => this.normalizeStudent(s, idx));
      if (!isSampleStudentRoster(norm)) return norm;
    }
    return Array.isArray(this.students) ? this.students.map((s, idx) => this.normalizeStudent(s, idx)) : [];
  }
  reconcileWithCloudStudents(cloudStudents, options = {}) {
    const cloudArr = Array.isArray(cloudStudents) ? cloudStudents.map((s, idx) => this.normalizeStudent(s, idx)) : [];
    const localArr = this._getBestLocalAdminRoster();
    const hasPendingLocal = Boolean(options && options.hasPendingLocal) || this.hasPendingStudentsSync();
    const localIsSample = isSampleStudentRoster(localArr);
    const cloudIsSample = isSampleStudentRoster(cloudArr);
    if (hasPendingLocal) {
      const explicitLocal = Array.isArray(this.students) ? this.students.map((s, idx) => this.normalizeStudent(s, idx)) : localArr;
      if (explicitLocal.length > 0 || localArr.length === 0) {
        return {
          mergedStudents: explicitLocal,
          shouldPushToCloud: true,
          recoveredStudents: [],
          reason: "pending_local_changes"
        };
      }
      return {
        mergedStudents: localArr,
        shouldPushToCloud: true,
        recoveredStudents: [],
        reason: "pending_local_vault"
      };
    }
    if (!localIsSample && localArr.length > 0 && (cloudArr.length === 0 || cloudIsSample)) {
      return {
        mergedStudents: localArr,
        shouldPushToCloud: true,
        recoveredStudents: localArr.filter((s) => !isDemoOrSampleStudent(s)),
        reason: "local_real_over_empty_or_sample_cloud"
      };
    }
    if (!localIsSample && localArr.length >= cloudArr.length && cloudArr.length > 0) {
      const missingInCloud = localArr.filter((s) => !isDemoOrSampleStudent(s) && !this._findStudentByNormalizedNisn(cloudArr, s.nisn));
      if (missingInCloud.length > 0) {
        return {
          mergedStudents: [...cloudArr, ...missingInCloud],
          shouldPushToCloud: true,
          recoveredStudents: missingInCloud,
          reason: "recovered_unpushed_local_students"
        };
      }
    }
    return {
      mergedStudents: cloudArr,
      shouldPushToCloud: false,
      recoveredStudents: [],
      reason: "cloud_authoritative"
    };
  }
  _getCurrentStaffSessionRaw() {
    try {
      if (typeof window !== "undefined" && window.cbtAdmin && typeof window.cbtAdmin.getCurrentTeacher === "function") {
        if (window.cbtAdmin.isAuthenticated) {
          return window.cbtAdmin.getCurrentTeacher();
        }
        return null;
      }
      const raw = localStorage.getItem("cbt_logged_teacher_session") || sessionStorage.getItem("cbt_logged_teacher");
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && parsed.id ? parsed : null;
    } catch (e) {
      return null;
    }
  }
  _hasStaffSession() {
    return Boolean(this._getCurrentStaffSessionRaw());
  }
  _hasSuperAdminSession() {
    const s = this._getCurrentStaffSessionRaw();
    return Boolean(s && (s.role === "admin" || s.id === "admin"));
  }
  _getOfflineCandidateStudents() {
    const vault = decodeOfflineVaultSafe();
    if (vault && Array.isArray(vault.students) && vault.students.length > 0) {
      return vault.students.map((s, idx) => this.normalizeStudent(s, idx));
    }
    return SAMPLE_INITIAL_STUDENTS.map((s, idx) => this.normalizeStudent(s, idx));
  }
  normalizeStudent(s, idx = 0) {
    const split = splitBirthPlaceDate(s.birthPlaceDate);
    const birthPlace = s.birthPlace ? String(s.birthPlace).trim() : split.birthPlace;
    const birthDate = s.birthDate ? String(s.birthDate).trim() : split.birthDate;
    const birthPlaceDate = buildBirthPlaceDate(birthPlace, birthDate, s.birthPlaceDate);
    const examRoom = normalizeExamRoomDisplay(s.examRoom !== void 0 ? s.examRoom : s.room !== void 0 ? s.room : s.ruang);
    const rawSeat = s.seatOrder !== void 0 ? s.seatOrder : s.seatNo !== void 0 ? s.seatNo : s.noKursi;
    const seatNum = parseInt(rawSeat, 10);
    const seatOrder = Number.isFinite(seatNum) && seatNum > 0 ? seatNum : 0;
    return {
      nisn: cleanNisnString(s.nisn) || String(s.nisn || "").trim(),
      name: String(s.name || "").trim(),
      class: String(s.class || "9A").trim(),
      examRoom,
      seatOrder,
      birthPlace,
      birthDate,
      birthPlaceDate,
      gender: s.gender || (idx % 2 === 0 ? "Laki-laki" : "Perempuan"),
      address: s.address || "Ds. Pacet, Kec. Pacet, Mojokerto",
      password: cleanPasswordString(s.password) || "123"
    };
  }
  loadStudents() {
    if (this._hasSuperAdminSession()) {
      const saved = localStorage.getItem("cbt_students_list");
      if (saved) {
        try {
          const parsed = JSON.parse(saved);
          if (Array.isArray(parsed) && parsed.length > 0) {
            return parsed.map((s, idx) => this.normalizeStudent(s, idx));
          }
        } catch (e) {
          console.error("Gagal load students:", e);
        }
      }
      const candidates = this._getOfflineCandidateStudents();
      try {
        localStorage.setItem("cbt_students_list", JSON.stringify(candidates));
      } catch (e) {
      }
      return candidates;
    }
    try {
      localStorage.removeItem("cbt_students_list");
    } catch (e) {
    }
    if (this._hasStaffSession()) {
      try {
        const cachedRoster = sessionStorage.getItem("cbt_guru_roster_cache");
        if (cachedRoster) {
          const parsed = JSON.parse(cachedRoster);
          if (Array.isArray(parsed)) {
            return parsed.map((s) => {
              const rawSeat = s.seatOrder !== void 0 ? s.seatOrder : s.seatNo !== void 0 ? s.seatNo : s.noKursi;
              const seatNum = parseInt(rawSeat, 10);
              return {
                nisn: String(s.nisn || "").trim(),
                name: String(s.name || "").trim(),
                class: String(s.class || "Umum").trim(),
                examRoom: normalizeExamRoomDisplay(s.examRoom !== void 0 ? s.examRoom : s.room !== void 0 ? s.room : s.ruang),
                seatOrder: Number.isFinite(seatNum) && seatNum > 0 ? seatNum : 0
              };
            });
          }
        }
      } catch (e) {
      }
      return [];
    }
    try {
      sessionStorage.removeItem("cbt_guru_roster_cache");
    } catch (e) {
    }
    return [];
  }
  isSampleRoster(list = null) {
    return isSampleStudentRoster(list !== null ? list : this.students);
  }
  saveStudents(studentsList, skipCloudPush = false) {
    const list = Array.isArray(studentsList) ? studentsList : [];
    if (this._hasSuperAdminSession()) {
      this.students = list.map((s, idx) => this.normalizeStudent(s, idx));
      try {
        localStorage.setItem("cbt_students_list", JSON.stringify(this.students));
      } catch (e) {
      }
      if (!isSampleStudentRoster(this.students) && typeof window !== "undefined" && window.cbtAdmin && typeof window.cbtAdmin.persistOfflineVaultSnapshot === "function") {
        window.cbtAdmin.persistOfflineVaultSnapshot();
      }
      if (!skipCloudPush) {
        this.markPendingStudentsSync(true);
        if (typeof window !== "undefined" && window.supabaseSync) {
          const pushPromise = Promise.resolve(
            window.supabaseSync.pushStateKey("cbt_students_list", this.students)
          ).then((r) => {
            const normalized = r && typeof r === "object" ? r : { success: false, message: "Respon server tidak valid." };
            if (normalized.success) {
              this.markPendingStudentsSync(false);
            } else {
              console.warn("Gagal sinkron data siswa ke server:", normalized.message || normalized);
            }
            this._lastCloudSyncResult = normalized;
            if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
              window.dispatchEvent(new CustomEvent("cbt-students-sync-status", { detail: normalized }));
            }
            return normalized;
          }).catch((err) => {
            const failed = { success: false, networkError: true, message: err && err.message ? err.message : String(err) };
            this._lastCloudSyncResult = failed;
            if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
              window.dispatchEvent(new CustomEvent("cbt-students-sync-status", { detail: failed }));
            }
            return failed;
          });
          this._lastCloudPushPromise = pushPromise;
        } else {
          this._lastCloudSyncResult = { success: false, offline: true, message: "Koneksi server database belum aktif." };
        }
      }
      return;
    }
    try {
      localStorage.removeItem("cbt_students_list");
    } catch (e) {
    }
    if (this._hasStaffSession()) {
      this.students = list.map((s) => {
        const rawSeat = s.seatOrder !== void 0 ? s.seatOrder : s.seatNo !== void 0 ? s.seatNo : s.noKursi;
        const seatNum = parseInt(rawSeat, 10);
        return {
          nisn: String(s.nisn || "").trim(),
          name: String(s.name || "").trim(),
          class: String(s.class || "Umum").trim(),
          examRoom: normalizeExamRoomDisplay(s.examRoom !== void 0 ? s.examRoom : s.room !== void 0 ? s.room : s.ruang),
          seatOrder: Number.isFinite(seatNum) && seatNum > 0 ? seatNum : 0
        };
      });
      try {
        sessionStorage.setItem("cbt_guru_roster_cache", JSON.stringify(this.students));
      } catch (e) {
      }
      return;
    }
    this.students = [];
    try {
      sessionStorage.removeItem("cbt_guru_roster_cache");
    } catch (e) {
    }
  }
  scrubSensitiveDataForStudentMode() {
    this.students = [];
    this._hintMemoryList = null;
    try {
      localStorage.removeItem("cbt_students_list");
      sessionStorage.removeItem("cbt_guru_roster_cache");
    } catch (e) {
    }
  }
  getAllStudents() {
    return this.students;
  }
  getStudentCount() {
    return this.students.length;
  }
  _findStudentByNormalizedNisn(pool, nisn, password = null) {
    const cleanNisn = cleanNisnString(nisn);
    if (!cleanNisn || !Array.isArray(pool) || pool.length === 0) return null;
    const upperNisn = cleanNisn.toUpperCase();
    const exactMatches = pool.filter((s) => cleanNisnString(s == null ? void 0 : s.nisn).toUpperCase() === upperNisn);
    if (exactMatches.length === 1) return exactMatches[0];
    if (exactMatches.length > 1) {
      if (password !== null && password !== void 0) {
        const cp = cleanPasswordString(password);
        const byPass = exactMatches.find((s) => (cleanPasswordString(s == null ? void 0 : s.password) || "123") === cp);
        if (byPass) return byPass;
      }
      return exactMatches[0];
    }
    const strippedNisn = upperNisn.replace(/^0+/, "");
    if (!strippedNisn) return null;
    const fuzzyMatches = pool.filter((s) => cleanNisnString(s == null ? void 0 : s.nisn).toUpperCase().replace(/^0+/, "") === strippedNisn);
    if (fuzzyMatches.length === 1) return fuzzyMatches[0];
    if (fuzzyMatches.length > 1 && password !== null && password !== void 0) {
      const cp = cleanPasswordString(password);
      const passMatches = fuzzyMatches.filter((s) => (cleanPasswordString(s == null ? void 0 : s.password) || "123") === cp);
      if (passMatches.length === 1) return passMatches[0];
    }
    return null;
  }
  getStudentByNisn(nisn) {
    return this._findStudentByNormalizedNisn(this.students, nisn);
  }
  compareClassNames(a, b) {
    const parseCls = (val) => {
      const s = String(val || "").trim();
      const m = s.match(/^(VIII|VII|IX|[0-9]+)\s*[-\s_]*([A-Za-z0-9]*)$/i);
      if (!m) return { grade: 99, suffix: s.toUpperCase() };
      const rawGrade = m[1].toUpperCase();
      const romanMap = { VII: 7, VIII: 8, IX: 9 };
      const grade = romanMap[rawGrade] !== void 0 ? romanMap[rawGrade] : parseInt(rawGrade, 10) || 99;
      return { grade, suffix: String(m[2] || "").toUpperCase() };
    };
    const pa = parseCls(a);
    const pb = parseCls(b);
    if (pa.grade !== pb.grade) return pa.grade - pb.grade;
    return pa.suffix.localeCompare(pb.suffix, "id", { numeric: true });
  }
  getAllClasses() {
    const classSet = /* @__PURE__ */ new Set();
    this.students.forEach((s) => {
      if (s.class) classSet.add(String(s.class).trim());
    });
    return Array.from(classSet).sort((a, b) => this.compareClassNames(a, b));
  }
  normalizeRoomDisplay(raw) {
    return normalizeExamRoomDisplay(raw);
  }
  normalizeRoomKey(raw) {
    return normalizeExamRoomKey(raw);
  }
  compareRoomNames(a, b) {
    return String(a || "").localeCompare(String(b || ""), "id", { numeric: true, sensitivity: "base" });
  }
  getAllRooms() {
    const roomMap = /* @__PURE__ */ new Map();
    this.students.forEach((s) => {
      const disp = normalizeExamRoomDisplay(s && (s.examRoom || s.room || s.ruang));
      const key = normalizeExamRoomKey(disp);
      if (disp && key && !roomMap.has(key)) {
        roomMap.set(key, disp);
      }
    });
    return Array.from(roomMap.values()).sort((a, b) => this.compareRoomNames(a, b));
  }
  matchesRoom(studentRoom, targetRoom) {
    const k1 = normalizeExamRoomKey(studentRoom);
    const k2 = normalizeExamRoomKey(targetRoom);
    return Boolean(k1 && k2 && k1 === k2);
  }
  isKnownRoom(token) {
    const k = normalizeExamRoomKey(token);
    if (!k) return false;
    return this.getAllRooms().some((r) => normalizeExamRoomKey(r) === k);
  }
  sortRoomStudents(list = []) {
    const items = Array.isArray(list) ? [...list] : [];
    if (items.length <= 1) return items;
    const hasSeatOrder = items.some((s) => Number(s && s.seatOrder) > 0);
    if (hasSeatOrder) {
      return items.sort((a, b) => {
        const sa = Number(a && a.seatOrder) > 0 ? Number(a.seatOrder) : 999999;
        const sb = Number(b && b.seatOrder) > 0 ? Number(b.seatOrder) : 999999;
        if (sa !== sb) return sa - sb;
        return String(a && a.name || "").localeCompare(String(b && b.name || ""), "id");
      });
    }
    return this._interleaveRoomMembers(items, { randomize: false });
  }
  getStudentsByRoom(roomName) {
    const key = normalizeExamRoomKey(roomName);
    if (!key) return [];
    const members = this.students.filter((s) => normalizeExamRoomKey(s.examRoom) === key);
    return this.sortRoomStudents(members);
  }
  getClassesInRoom(roomName) {
    const inRoom = this.getStudentsByRoom(roomName);
    const clsSet = /* @__PURE__ */ new Set();
    inRoom.forEach((s) => {
      if (s.class) clsSet.add(String(s.class).trim());
    });
    return Array.from(clsSet).sort((a, b) => this.compareClassNames(a, b));
  }
  authenticateStudent(nisn, password, directoryOverride = null) {
    const cleanNisn = cleanNisnString(nisn);
    const cleanPass = cleanPasswordString(password);
    const pool = Array.isArray(directoryOverride) && directoryOverride.length > 0 ? directoryOverride : this.students && this.students.length > 0 ? this.students : this._getOfflineCandidateStudents();
    const student = this._findStudentByNormalizedNisn(pool, cleanNisn, cleanPass);
    if (!student) {
      return { success: false, message: "NISN tidak terdaftar di pangkalan data SMP NEGERI 2 PACET!" };
    }
    const expectedPass = cleanPasswordString(student.password) || "123";
    if (expectedPass !== cleanPass) {
      return { success: false, message: "Password akun siswa salah! Silakan periksa kartu peserta ujian Anda." };
    }
    return {
      success: true,
      student: {
        nisn: cleanNisnString(student.nisn) || String(student.nisn || "").trim(),
        name: String(student.name || "-").trim(),
        class: String(student.class || "Umum").trim(),
        examRoom: normalizeExamRoomDisplay(student.examRoom || student.room || student.ruang || "")
      }
    };
  }
  async authenticateStudentWithCloud(nisn, password) {
    const cleanNisn = cleanNisnString(nisn);
    const cleanPass = cleanPasswordString(password);
    if (!cleanNisn || !cleanPass) {
      return { success: false, message: "Harap lengkapi NISN dan kata sandi!" };
    }
    if (typeof window !== "undefined" && window.supabaseSync && window.supabaseSync.isCloudConfigured()) {
      try {
        const rpcRes = await window.supabaseSync.verifyStudentLoginRpc(cleanNisn, cleanPass);
        if (rpcRes && rpcRes.success && rpcRes.student) {
          return {
            success: true,
            student: {
              nisn: String(rpcRes.student.nisn || cleanNisn).trim(),
              name: String(rpcRes.student.name || "-").trim(),
              class: String(rpcRes.student.class || "Umum").trim(),
              examRoom: normalizeExamRoomDisplay(rpcRes.student.examRoom || rpcRes.student.room || "")
            }
          };
        }
        if (rpcRes && rpcRes.cloudRestricted) {
          return {
            success: false,
            cloudRestricted: true,
            message: "Server database ujian sedang dibatasi sementara (kuota habis). Segera hubungi Admin sekolah."
          };
        }
        if (rpcRes && rpcRes.networkError) {
          const offlineFallback = this.authenticateStudent(cleanNisn, cleanPass, this._getOfflineCandidateStudents());
          if (offlineFallback && offlineFallback.success) {
            return offlineFallback;
          }
          const friendlyMsg = typeof window.supabaseSync.formatUserFriendlyError === "function" ? window.supabaseSync.formatUserFriendlyError(rpcRes.message) : "Koneksi ke server ujian terganggu / terputus. Periksa sinyal Wi-Fi atau Data Seluler Anda lalu klik Masuk ke Sistem lagi.";
          return {
            success: false,
            networkError: true,
            message: friendlyMsg
          };
        }
        if (rpcRes && !rpcRes.rpcUnavailable && !rpcRes.not_seeded) {
          return {
            success: false,
            message: rpcRes.message || "NISN atau Password akun siswa salah!"
          };
        }
        if (typeof window.supabaseSync.pullAuthDirectoryFallback === "function") {
          const dirRes = await window.supabaseSync.pullAuthDirectoryFallback();
          const cloudStudents = dirRes && dirRes.state && Array.isArray(dirRes.state.cbt_students_list) ? dirRes.state.cbt_students_list : null;
          if (cloudStudents && cloudStudents.length > 0) {
            this._hintMemoryList = cloudStudents.map((s) => ({
              nisn: String(s.nisn || "").trim(),
              name: String(s.name || "").trim(),
              class: String(s.class || "Umum").trim(),
              examRoom: normalizeExamRoomDisplay(s.examRoom || s.room || s.ruang || "")
            }));
            return this.authenticateStudent(cleanNisn, cleanPass, cloudStudents);
          }
        }
      } catch (err) {
        const offlineFallback = this.authenticateStudent(cleanNisn, cleanPass, this._getOfflineCandidateStudents());
        if (offlineFallback && offlineFallback.success) {
          return offlineFallback;
        }
        const friendlyMsg = window.supabaseSync && typeof window.supabaseSync.formatUserFriendlyError === "function" ? window.supabaseSync.formatUserFriendlyError(err) : "Koneksi ke server ujian terganggu. Periksa sinyal Wi-Fi atau Data Seluler lalu coba masuk lagi.";
        return { success: false, networkError: true, message: friendlyMsg };
      }
    }
    return this.authenticateStudent(cleanNisn, cleanPass, this._getOfflineCandidateStudents());
  }
  async lookupStudentHintWithCloud(nisn) {
    const cleanNisn = cleanNisnString(nisn);
    if (cleanNisn.length < 4) return { found: false };
    const localMatch = this.getStudentByNisn(cleanNisn);
    if (localMatch) {
      return { found: true, name: localMatch.name, class: localMatch.class, examRoom: localMatch.examRoom || "" };
    }
    if (typeof window !== "undefined" && window.supabaseSync && window.supabaseSync.isCloudConfigured()) {
      try {
        if (typeof window.supabaseSync.lookupStudentHintRpc === "function" && !window.supabaseSync.securityRpcMissing) {
          const res = await window.supabaseSync.lookupStudentHintRpc(cleanNisn);
          if (res && res.found) {
            return { found: true, name: res.name, class: res.class, examRoom: normalizeExamRoomDisplay(res.examRoom || res.room || "") };
          }
          if (res && !res.rpcUnavailable) {
            return { found: false };
          }
        }
        if (Array.isArray(this._hintMemoryList)) {
          const cached = this._findStudentByNormalizedNisn(this._hintMemoryList, cleanNisn);
          return cached ? { found: true, name: cached.name, class: cached.class, examRoom: cached.examRoom || "" } : { found: false };
        }
        if (typeof window.supabaseSync.pullAuthDirectoryFallback === "function") {
          const dirRes = await window.supabaseSync.pullAuthDirectoryFallback();
          const cloudStudents = dirRes && dirRes.state && Array.isArray(dirRes.state.cbt_students_list) ? dirRes.state.cbt_students_list : [];
          if (cloudStudents.length > 0) {
            this._hintMemoryList = cloudStudents.map((s) => ({
              nisn: cleanNisnString(s.nisn) || String(s.nisn || "").trim(),
              name: String(s.name || "").trim(),
              class: String(s.class || "Umum").trim(),
              examRoom: normalizeExamRoomDisplay(s.examRoom || s.room || s.ruang || "")
            }));
            const found = this._findStudentByNormalizedNisn(this._hintMemoryList, cleanNisn);
            return found ? { found: true, name: found.name, class: found.class, examRoom: found.examRoom || "" } : { found: false };
          }
        }
      } catch (e) {
        return { found: false };
      }
    }
    const offlineMatch = this._findStudentByNormalizedNisn(this._getOfflineCandidateStudents(), cleanNisn);
    return offlineMatch ? { found: true, name: offlineMatch.name, class: offlineMatch.class, examRoom: offlineMatch.examRoom || "" } : { found: false };
  }
  addStudent(studentData) {
    const cleanNisn = cleanNisnString(studentData.nisn) || String(studentData.nisn || "").trim();
    if (!cleanNisn) return { success: false, message: "NISN wajib diisi!" };
    const exists = Boolean(this._findStudentByNormalizedNisn(this.students, cleanNisn));
    if (exists) {
      return { success: false, message: `Siswa dengan NISN ${cleanNisn} sudah terdaftar!` };
    }
    const birthPlace = studentData.birthPlace ? String(studentData.birthPlace).trim() : splitBirthPlaceDate(studentData.birthPlaceDate).birthPlace;
    const birthDate = studentData.birthDate ? String(studentData.birthDate).trim() : splitBirthPlaceDate(studentData.birthPlaceDate).birthDate;
    const examRoom = normalizeExamRoomDisplay(studentData.examRoom !== void 0 ? studentData.examRoom : studentData.room || "");
    const rawSeat = parseInt(studentData.seatOrder, 10);
    let seatOrder = Number.isFinite(rawSeat) && rawSeat > 0 ? rawSeat : 0;
    if (examRoom && seatOrder === 0) {
      const existingInRoom = this.getStudentsByRoom(examRoom);
      const maxSeat = existingInRoom.reduce((m, s) => Math.max(m, Number(s.seatOrder) || 0), 0);
      seatOrder = Math.max(existingInRoom.length, maxSeat) + 1;
    }
    this.students.push({
      nisn: cleanNisn,
      name: String(studentData.name || "").trim(),
      class: studentData.class ? String(studentData.class).trim() : "7A",
      examRoom,
      seatOrder,
      birthPlace: birthPlace || "-",
      birthDate: birthDate || "-",
      birthPlaceDate: birthPlace || birthDate ? buildBirthPlaceDate(birthPlace, birthDate) : "-",
      gender: studentData.gender ? String(studentData.gender).trim() : "Laki-laki",
      address: studentData.address ? String(studentData.address).trim() : "-",
      password: studentData.password ? String(studentData.password).trim() : "123"
    });
    this.saveStudents(this.students);
    return { success: true };
  }
  _matchesTargetStudent(student, targetNisn) {
    if (!student) return false;
    const targetClean = cleanNisnString(targetNisn).toUpperCase();
    const stuClean = cleanNisnString(student.nisn).toUpperCase();
    if (!targetClean || !stuClean) return String(student.nisn || "").trim() === String(targetNisn || "").trim();
    if (stuClean === targetClean) return true;
    const found = this._findStudentByNormalizedNisn(this.students, targetClean);
    return Boolean(found && found === student);
  }
  deleteStudent(nisn) {
    const target = this._findStudentByNormalizedNisn(this.students, nisn);
    this.students = this.students.filter((s) => (target ? s !== target : String(s.nisn).trim() !== String(nisn).trim()));
    this.saveStudents(this.students);
  }
  resetAllStudentPasswords(defaultPass = "123") {
    let count = 0;
    this.students = this.students.map((s) => {
      count++;
      return { ...s, password: defaultPass };
    });
    this.saveStudents(this.students);
    return { success: true, count };
  }
  updateStudentProfile(nisn, updatedData) {
    const target = this._findStudentByNormalizedNisn(this.students, nisn);
    const nextNisnClean = updatedData && updatedData.nisn !== void 0 ? cleanNisnString(updatedData.nisn) || String(updatedData.nisn || "").trim() : "";
    if (nextNisnClean && target && cleanNisnString(target.nisn).toUpperCase() !== nextNisnClean.toUpperCase()) {
      const collision = this._findStudentByNormalizedNisn(this.students, nextNisnClean);
      if (collision && collision !== target) {
        return { success: false, message: `Siswa dengan NISN ${nextNisnClean} sudah terdaftar!` };
      }
    }
    this.students = this.students.map((s) => {
      const isMatch = target ? s === target : String(s.nisn).trim() === String(nisn).trim();
      if (isMatch) {
        const nextPlace = updatedData.birthPlace !== void 0 ? String(updatedData.birthPlace).trim() : s.birthPlace;
        const nextDate = updatedData.birthDate !== void 0 ? String(updatedData.birthDate).trim() : s.birthDate;
        const nextRoom = updatedData.examRoom !== void 0 ? normalizeExamRoomDisplay(updatedData.examRoom) : s.examRoom || "";
        const rawSeat = updatedData.seatOrder !== void 0 ? parseInt(updatedData.seatOrder, 10) : Number(s.seatOrder || 0);
        let nextSeat = Number.isFinite(rawSeat) && rawSeat > 0 ? rawSeat : 0;
        if (!nextRoom) {
          nextSeat = 0;
        } else if (updatedData.examRoom !== void 0 && normalizeExamRoomKey(nextRoom) !== normalizeExamRoomKey(s.examRoom) && nextSeat === 0) {
          const existingInRoom = this.getStudentsByRoom(nextRoom);
          const maxSeat = existingInRoom.reduce((m, item) => Math.max(m, Number(item.seatOrder) || 0), 0);
          nextSeat = Math.max(existingInRoom.length, maxSeat) + 1;
        }
        return {
          ...s,
          nisn: nextNisnClean || s.nisn,
          name: updatedData.name ? String(updatedData.name).trim() : s.name,
          class: updatedData.class ? String(updatedData.class).trim() : s.class,
          examRoom: nextRoom,
          seatOrder: nextSeat,
          birthPlace: nextPlace || "-",
          birthDate: nextDate || "-",
          birthPlaceDate: buildBirthPlaceDate(nextPlace, nextDate, updatedData.birthPlaceDate || s.birthPlaceDate),
          gender: updatedData.gender ? String(updatedData.gender).trim() : s.gender,
          address: updatedData.address !== void 0 ? String(updatedData.address).trim() || "-" : s.address,
          password: updatedData.password ? cleanPasswordString(updatedData.password) || String(updatedData.password).trim() : s.password
        };
      }
      return s;
    });
    this.saveStudents(this.students);
    return { success: true };
  }
  _getGradeBucket(clsStr) {
    const m = String(clsStr || "").trim().match(/^(VIII|VII|IX|[0-9]+)/i);
    if (!m) return "LAIN";
    const tok = m[1].toUpperCase();
    if (tok === "VII") return "7";
    if (tok === "VIII") return "8";
    if (tok === "IX") return "9";
    return tok;
  }
  _interleaveRoomMembers(members = [], { randomize = true } = {}) {
    const list = Array.isArray(members) ? [...members] : [];
    if (list.length <= 1) return list;
    const fisherYates = (arr) => {
      const copy = [...arr];
      for (let i = copy.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [copy[i], copy[j]] = [copy[j], copy[i]];
      }
      return copy;
    };
    const classBucketMap = /* @__PURE__ */ new Map();
    list.forEach((stu) => {
      const clsKey = String(stu && stu.class || "Umum").trim().toUpperCase();
      if (!classBucketMap.has(clsKey)) {
        classBucketMap.set(clsKey, {
          clsKey,
          grade: this._getGradeBucket(stu && stu.class),
          items: []
        });
      }
      classBucketMap.get(clsKey).items.push(stu);
    });
    const buckets = Array.from(classBucketMap.values()).map((b) => {
      const ordered = randomize ? fisherYates(b.items) : [...b.items].sort((a, c) => String(a && a.name || "").localeCompare(String(c && c.name || ""), "id"));
      return {
        clsKey: b.clsKey,
        grade: b.grade,
        items: ordered,
        initialLen: ordered.length
      };
    });
    const result = [];
    let prevCls = "";
    let prevGrade = "";
    for (let step = 0; step < list.length; step++) {
      let bestBucket = null;
      let bestScore = -Infinity;
      buckets.forEach((b, idx) => {
        if (b.items.length === 0) return;
        let score = b.items.length / b.initialLen;
        if (b.clsKey === prevCls) {
          score -= 10;
        } else if (b.grade === prevGrade) {
          score -= 0.35;
        }
        if (randomize) {
          score += Math.random() * 0.08;
        } else {
          score += (idx + step) % buckets.length * 1e-3;
        }
        if (score > bestScore) {
          bestScore = score;
          bestBucket = b;
        }
      });
      if (!bestBucket) break;
      const picked = bestBucket.items.shift();
      result.push(picked);
      prevCls = bestBucket.clsKey;
      prevGrade = bestBucket.grade;
    }
    return result;
  }
  _resolveEffectiveCapacities(totalStudents, safeCount, roomCapacities = null) {
    const count = Math.max(1, safeCount);
    const total = Math.max(0, totalStudents);
    if (!Array.isArray(roomCapacities) || roomCapacities.length === 0) {
      const base = Math.floor(total / count);
      const rem = total % count;
      return Array.from({ length: count }, (_, idx) => base + (idx < rem ? 1 : 0));
    }
    const raw = Array.from({ length: count }, (_, idx) => {
      const n = parseInt(roomCapacities[idx], 10);
      return Number.isFinite(n) && n >= 0 ? n : 0;
    });
    const sum = raw.reduce((a, b) => a + b, 0);
    if (sum === total) return raw;
    const caps = [...raw];
    if (sum === 0) {
      const base = Math.floor(total / count);
      const rem = total % count;
      return Array.from({ length: count }, (_, idx) => base + (idx < rem ? 1 : 0));
    }
    if (sum < total) {
      let diff = total - sum;
      let step = 0;
      while (diff > 0) {
        const idx = count - 1 - step % count;
        caps[idx] += 1;
        diff--;
        step++;
      }
    } else {
      let diff = sum - total;
      for (let idx = count - 1; idx >= 0 && diff > 0; idx--) {
        const take = Math.min(caps[idx], diff);
        caps[idx] -= take;
        diff -= take;
      }
    }
    return caps;
  }
  _buildRoomAllocationMap({ mode = "mixed_random", roomCount = 8, roomPrefix = "Ruang", roomCapacities = null, randomize = true } = {}) {
    const hasCustomCaps = Array.isArray(roomCapacities) && roomCapacities.length > 0;
    const safeCount = hasCustomCaps ? Math.max(1, Math.min(50, roomCapacities.length)) : Math.max(1, Math.min(50, parseInt(roomCount, 10) || 8));
    const safePrefix = normalizeExamRoomDisplay(roomPrefix || "Ruang") || "Ruang";
    const roomLabels = Array.from({ length: safeCount }, (_, i) => `${safePrefix} ${i + 1}`);
    const fisherYatesShuffle = (arr) => {
      const copy = [...arr];
      for (let i = copy.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [copy[i], copy[j]] = [copy[j], copy[i]];
      }
      return copy;
    };
    const assignedRoomByNisn = /* @__PURE__ */ new Map();
    const assignedSeatByNisn = /* @__PURE__ */ new Map();
    if (mode === "clear") {
      return { roomCount: 0, roomPrefix: safePrefix, roomLabels: [], assignedRoomByNisn, assignedSeatByNisn, effectiveCapacities: [] };
    }
    const effectiveCapacities = this._resolveEffectiveCapacities(this.students.length, safeCount, roomCapacities);
    if (mode === "by_class_sequential") {
      const sorted = [...this.students].sort((a, b) => {
        const cmp = this.compareClassNames(a.class, b.class);
        if (cmp !== 0) return cmp;
        return String(a.name || "").localeCompare(String(b.name || ""), "id");
      });
      let cursor = 0;
      for (let rIdx = 0; rIdx < safeCount; rIdx++) {
        const cap = effectiveCapacities[rIdx] || 0;
        for (let k = 0; k < cap && cursor < sorted.length; k++) {
          const nisnKey = String(sorted[cursor].nisn).trim();
          assignedRoomByNisn.set(nisnKey, roomLabels[rIdx]);
          assignedSeatByNisn.set(nisnKey, k + 1);
          cursor++;
        }
      }
    } else {
      const gradeMap = /* @__PURE__ */ new Map();
      this.students.forEach((s) => {
        const g = this._getGradeBucket(s.class);
        if (!gradeMap.has(g)) gradeMap.set(g, []);
        gradeMap.get(g).push(s);
      });
      const gradeKeys = Array.from(gradeMap.keys()).sort((a, b) => String(a).localeCompare(String(b), "id", { numeric: true }));
      const totalAll = Math.max(1, this.students.length);
      const matrix = gradeKeys.map((g) => {
        const gLen = gradeMap.get(g).length;
        const raw = effectiveCapacities.map((cap, rIdx) => {
          const exact = gLen * cap / totalAll;
          return { rIdx, floorVal: Math.floor(exact), frac: exact - Math.floor(exact) };
        });
        const row = raw.map((item) => item.floorVal);
        let rem = gLen - row.reduce((a, b) => a + b, 0);
        const byFrac = [...raw].sort((a, b) => b.frac - a.frac || a.rIdx - b.rIdx);
        for (let k = 0; k < rem; k++) {
          row[byFrac[k % safeCount].rIdx] += 1;
        }
        return row;
      });
      const colSum = (rIdx) => matrix.reduce((sum, row) => sum + (row[rIdx] || 0), 0);
      let guard = 0;
      while (guard < totalAll * 4 + 100) {
        const overIdx = effectiveCapacities.findIndex((cap, rIdx) => colSum(rIdx) > cap);
        const underIdx = effectiveCapacities.findIndex((cap, rIdx) => colSum(rIdx) < cap);
        if (overIdx === -1 || underIdx === -1) break;
        let bestG = -1;
        let bestVal = 0;
        for (let gIdx = 0; gIdx < matrix.length; gIdx++) {
          if (matrix[gIdx][overIdx] > bestVal) {
            bestVal = matrix[gIdx][overIdx];
            bestG = gIdx;
          }
        }
        if (bestG === -1) break;
        matrix[bestG][overIdx] -= 1;
        matrix[bestG][underIdx] += 1;
        guard++;
      }
      const roomMembersMap = new Map(roomLabels.map((lbl) => [lbl, []]));
      gradeKeys.forEach((g, gIdx) => {
        const list = randomize ? fisherYatesShuffle(gradeMap.get(g)) : [...gradeMap.get(g)].sort((a, b) => this.compareClassNames(a.class, b.class));
        let cursor = 0;
        for (let rIdx = 0; rIdx < safeCount; rIdx++) {
          const take = matrix[gIdx][rIdx] || 0;
          const targetRoom = roomLabels[rIdx];
          for (let t = 0; t < take && cursor < list.length; t++) {
            const stu = list[cursor++];
            assignedRoomByNisn.set(String(stu.nisn).trim(), targetRoom);
            roomMembersMap.get(targetRoom).push(stu);
          }
        }
      });
      roomLabels.forEach((lbl) => {
        const orderedMembers = this._interleaveRoomMembers(roomMembersMap.get(lbl) || [], { randomize });
        orderedMembers.forEach((stu, idx) => {
          assignedSeatByNisn.set(String(stu.nisn).trim(), idx + 1);
        });
      });
    }
    return { roomCount: safeCount, roomPrefix: safePrefix, roomLabels, assignedRoomByNisn, assignedSeatByNisn, effectiveCapacities };
  }
  _summarizeRoomAllocations(studentsList, roomLabels = null) {
    const labels = Array.isArray(roomLabels) && roomLabels.length > 0 ? roomLabels : (() => {
      const map = /* @__PURE__ */ new Map();
      (studentsList || []).forEach((s) => {
        const disp = normalizeExamRoomDisplay(s && (s.examRoom || s.room || s.ruang));
        const key = normalizeExamRoomKey(disp);
        if (disp && key && !map.has(key)) map.set(key, disp);
      });
      return Array.from(map.values()).sort((a, b) => this.compareRoomNames(a, b));
    })();
    return labels.map((lbl) => {
      const members = this.sortRoomStudents((studentsList || []).filter((s) => this.matchesRoom(s.examRoom, lbl)));
      const gradeCounts = {};
      members.forEach((m) => {
        const g = `Kls ${this._getGradeBucket(m.class)}`;
        gradeCounts[g] = (gradeCounts[g] || 0) + 1;
      });
      const sampleSeats = members.slice(0, 6).map((m, idx) => ({
        seatOrder: Number(m.seatOrder) > 0 ? Number(m.seatOrder) : idx + 1,
        class: String(m.class || "").trim(),
        name: String(m.name || "").trim()
      }));
      return { room: lbl, total: members.length, gradeCounts, sampleSeats };
    });
  }
  previewExamRoomsAllocation(options = {}) {
    if (!Array.isArray(this.students) || this.students.length === 0) {
      return { totalStudents: 0, mode: String(options.mode || "mixed_random"), roomCount: 0, roomPrefix: "Ruang", roomsSummary: [], effectiveCapacities: [] };
    }
    const mode = String(options.mode || "mixed_random").trim();
    const { roomCount, roomPrefix, roomLabels, assignedRoomByNisn, assignedSeatByNisn, effectiveCapacities } = this._buildRoomAllocationMap({
      mode,
      roomCount: options.roomCount,
      roomPrefix: options.roomPrefix,
      roomCapacities: options.roomCapacities,
      randomize: false
    });
    if (mode === "clear") {
      return { totalStudents: this.students.length, mode, roomCount: 0, roomPrefix, roomsSummary: [], effectiveCapacities: [] };
    }
    const simulated = this.students.map((s) => {
      const k = String(s.nisn).trim();
      return {
        ...s,
        examRoom: assignedRoomByNisn.get(k) || roomLabels[0],
        seatOrder: assignedSeatByNisn.get(k) || 0
      };
    });
    return {
      totalStudents: this.students.length,
      mode,
      roomCount,
      roomPrefix,
      effectiveCapacities,
      roomsSummary: this._summarizeRoomAllocations(simulated, roomLabels)
    };
  }
  assignExamRooms(options = {}) {
    if (!Array.isArray(this.students) || this.students.length === 0) {
      return { success: false, message: "Belum ada data siswa untuk dibagi ruang ujian." };
    }
    const mode = String(options.mode || "mixed_random").trim();
    if (mode === "clear") {
      const next = this.students.map((s) => ({ ...s, examRoom: "", seatOrder: 0 }));
      this.saveStudents(next);
      return { success: true, mode: "clear", assignedCount: next.length, roomCount: 0, roomsSummary: [] };
    }
    const { roomCount, roomPrefix, roomLabels, assignedRoomByNisn, assignedSeatByNisn, effectiveCapacities } = this._buildRoomAllocationMap({
      mode,
      roomCount: options.roomCount,
      roomPrefix: options.roomPrefix,
      roomCapacities: options.roomCapacities,
      randomize: true
    });
    const nextStudents = this.students.map((s) => {
      const k = String(s.nisn).trim();
      return {
        ...s,
        examRoom: assignedRoomByNisn.get(k) || roomLabels[0],
        seatOrder: assignedSeatByNisn.get(k) || 0
      };
    });
    this.saveStudents(nextStudents);
    return {
      success: true,
      mode,
      roomCount,
      roomPrefix,
      effectiveCapacities,
      assignedCount: nextStudents.length,
      roomsSummary: this._summarizeRoomAllocations(nextStudents, roomLabels)
    };
  }
  assignStudentsManualToRoom({ roomName, nisns = [], interleave = true } = {}) {
    const targetRoom = normalizeExamRoomDisplay(roomName);
    if (!targetRoom) {
      return { success: false, message: "Nama Ruang Ujian tujuan wajib diisi." };
    }
    const targetKey = normalizeExamRoomKey(targetRoom);
    const nisnSet = new Set((Array.isArray(nisns) ? nisns : []).map((n) => String(n || "").trim()).filter(Boolean));
    if (nisnSet.size === 0) {
      return { success: false, message: "Pilih minimal 1 peserta untuk dimasukkan ke ruang." };
    }
    const touchedRoomKeys = /* @__PURE__ */ new Set([targetKey]);
    let movedCount = 0;
    let nextStudents = this.students.map((s) => {
      const k = String(s.nisn || "").trim();
      if (nisnSet.has(k)) {
        const prevKey = normalizeExamRoomKey(s.examRoom);
        if (prevKey) touchedRoomKeys.add(prevKey);
        movedCount++;
        return { ...s, examRoom: targetRoom, seatOrder: 0 };
      }
      return { ...s };
    });
    touchedRoomKeys.forEach((rKey) => {
      const members = nextStudents.filter((s) => normalizeExamRoomKey(s.examRoom) === rKey);
      const ordered = interleave ? this._interleaveRoomMembers(members, { randomize: false }) : this.sortRoomStudents(members);
      const seatMap = new Map(ordered.map((m, idx) => [String(m.nisn).trim(), idx + 1]));
      nextStudents = nextStudents.map((s) => {
        const sk = String(s.nisn || "").trim();
        return seatMap.has(sk) ? { ...s, seatOrder: seatMap.get(sk) } : s;
      });
    });
    this.saveStudents(nextStudents);
    return {
      success: true,
      roomName: targetRoom,
      movedCount,
      roomTotal: nextStudents.filter((s) => normalizeExamRoomKey(s.examRoom) === targetKey).length
    };
  }
  removeStudentsFromRoom(nisns = []) {
    const nisnSet = new Set((Array.isArray(nisns) ? nisns : []).map((n) => String(n || "").trim()).filter(Boolean));
    if (nisnSet.size === 0) return { success: false, removedCount: 0 };
    const touchedRoomKeys = /* @__PURE__ */ new Set();
    let removedCount = 0;
    let nextStudents = this.students.map((s) => {
      const k = String(s.nisn || "").trim();
      if (nisnSet.has(k) && s.examRoom) {
        const prevKey = normalizeExamRoomKey(s.examRoom);
        if (prevKey) touchedRoomKeys.add(prevKey);
        removedCount++;
        return { ...s, examRoom: "", seatOrder: 0 };
      }
      return { ...s };
    });
    touchedRoomKeys.forEach((rKey) => {
      const members = this.sortRoomStudents(nextStudents.filter((s) => normalizeExamRoomKey(s.examRoom) === rKey));
      const seatMap = new Map(members.map((m, idx) => [String(m.nisn).trim(), idx + 1]));
      nextStudents = nextStudents.map((s) => {
        const sk = String(s.nisn || "").trim();
        return seatMap.has(sk) ? { ...s, seatOrder: seatMap.get(sk) } : s;
      });
    });
    this.saveStudents(nextStudents);
    return { success: true, removedCount };
  }
  clearAllStudents() {
    this.students = [];
    this.saveStudents([]);
  }
  searchStudents(query = "") {
    const q = String(query || "").trim().toLowerCase();
    if (!q) return this.students;
    return this.students.filter(
      (s) => s.name && s.name.toLowerCase().includes(q) || s.nisn && s.nisn.toLowerCase().includes(q) || s.class && s.class.toLowerCase().includes(q) || s.examRoom && s.examRoom.toLowerCase().includes(q) || s.birthPlace && s.birthPlace.toLowerCase().includes(q) || s.birthDate && s.birthDate.toLowerCase().includes(q) || s.address && s.address.toLowerCase().includes(q)
    );
  }
  generate250DemoStudents() {
    const classes = ["7A", "7B", "7C", "8A", "8B", "8C", "9A", "9B", "9C"];
    const maleFirstNames = ["Ahmad", "Budi", "Bagus", "Dimas", "Eko", "Farhan", "Hafizh", "Joko", "Muhammad", "Rian", "Wahyu", "Yusuf", "Fajar", "Aditya", "Rizky", "Bambang", "Danu"];
    const femaleFirstNames = ["Aisyah", "Cantika", "Dewi", "Eka", "Gita", "Intan", "Khansa", "Lestari", "Nurul", "Putri", "Siti", "Tri", "Zahra", "Nabila", "Dini", "Rina", "Anisa"];
    const lastNames = ["Pratama", "Saputra", "Wijaya", "Kusuma", "Santoso", "Hidayat", "Lestari", "Rahmawati", "Firmansyah", "Nugroho", "Wulandari", "Maulana", "Setiawan", "Utami", "Pangestu", "Kurniawan", "Suharto"];
    const villages = [
      "Ds. Pacet RT 01 RW 01, Kec. Pacet",
      "Ds. Claket RT 02 RW 03, Kec. Pacet",
      "Ds. Padusan RT 03 RW 02, Kec. Pacet",
      "Ds. Cembor RT 01 RW 02, Kec. Pacet",
      "Ds. Kembangbelor RT 04 RW 01, Kec. Pacet",
      "Ds. Nogosari RT 02 RW 01, Kec. Pacet",
      "Ds. Sajen RT 03 RW 03, Kec. Pacet",
      "Ds. Petak RT 01 RW 04, Kec. Pacet",
      "Ds. Bendunganjati RT 02 RW 02, Kec. Pacet",
      "Ds. Kesimantengah RT 01 RW 01, Kec. Pacet"
    ];
    const months = ["Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November", "Desember"];
    const generated = [];
    for (let i = 1; i <= 250; i++) {
      const padNum = String(i).padStart(3, "0");
      const isMale = i % 2 !== 0;
      const gender = isMale ? "Laki-laki" : "Perempuan";
      const fName = isMale ? maleFirstNames[Math.floor(Math.random() * maleFirstNames.length)] : femaleFirstNames[Math.floor(Math.random() * femaleFirstNames.length)];
      const lName = lastNames[Math.floor(Math.random() * lastNames.length)];
      const assignedClass = classes[Math.floor((i - 1) / (250 / classes.length)) % classes.length];
      const birthDay = String(i % 28 + 1).padStart(2, "0");
      const birthMonth = months[i % 12];
      const birthYear = assignedClass.startsWith("7") ? 2013 : assignedClass.startsWith("8") ? 2012 : 2011;
      const birthPlace = "Mojokerto";
      const birthDate = `${birthDay} ${birthMonth} ${birthYear}`;
      const address = villages[i % villages.length];
      generated.push({
        nisn: `0081234${padNum}`,
        name: `${fName} ${lName} (${padNum})`,
        class: assignedClass,
        birthPlace,
        birthDate,
        birthPlaceDate: `${birthPlace}, ${birthDate}`,
        gender,
        address,
        password: "123"
      });
    }
    this.saveStudents(generated);
    return { success: true, count: generated.length };
  }
  downloadRoomExcelTemplate(options = {}) {
    if (typeof XLSX === "undefined") {
      alert("Pustaka SheetJS belum termuat. Pastikan ada koneksi internet.");
      return { success: false, message: "Pustaka SheetJS belum termuat." };
    }
    const preShuffleRandom = Boolean(options.preShuffleRandom);
    const roomCount = Math.max(1, Math.min(50, parseInt(options.roomCount, 10) || 8));
    const roomPrefix = normalizeExamRoomDisplay(options.roomPrefix || "Ruang") || "Ruang";
    const hasRealStudents = Array.isArray(this.students) && this.students.length > 0;
    let sourceStudents = hasRealStudents ? [...this.students] : [
      { nisn: "0081234501", name: "Contoh Siswa Kelas 7A", class: "7A", gender: "Laki-laki", examRoom: "Ruang 1", seatOrder: 1 },
      { nisn: "0081234503", name: "Contoh Siswa Kelas 8A", class: "8A", gender: "Laki-laki", examRoom: "Ruang 1", seatOrder: 2 },
      { nisn: "0081234505", name: "Contoh Siswa Kelas 9A", class: "9A", gender: "Laki-laki", examRoom: "Ruang 1", seatOrder: 3 },
      { nisn: "0081234502", name: "Contoh Siswa Kelas 7B", class: "7B", gender: "Perempuan", examRoom: "Ruang 2", seatOrder: 1 },
      { nisn: "0081234504", name: "Contoh Siswa Kelas 8B", class: "8B", gender: "Perempuan", examRoom: "Ruang 2", seatOrder: 2 },
      { nisn: "0081234506", name: "Contoh Siswa Kelas 9B", class: "9B", gender: "Perempuan", examRoom: "Ruang 2", seatOrder: 3 }
    ];
    let shuffledAlloc = null;
    if (preShuffleRandom && hasRealStudents) {
      shuffledAlloc = this._buildRoomAllocationMap({
        mode: "mixed_random",
        roomCount,
        roomPrefix,
        roomCapacities: options.roomCapacities,
        randomize: true
      });
      sourceStudents = sourceStudents.map((s) => {
        const k = String(s.nisn || "").trim();
        return {
          ...s,
          _exportRoom: shuffledAlloc.assignedRoomByNisn.get(k) || `${roomPrefix} 1`,
          _exportSeat: shuffledAlloc.assignedSeatByNisn.get(k) || 0
        };
      });
      sourceStudents.sort((a, b) => {
        const rCmp = this.compareRoomNames(a._exportRoom, b._exportRoom);
        if (rCmp !== 0) return rCmp;
        return (a._exportSeat || 999999) - (b._exportSeat || 999999);
      });
    } else if (hasRealStudents) {
      sourceStudents = sourceStudents.map((s) => ({
        ...s,
        _exportRoom: normalizeExamRoomDisplay(s.examRoom || ""),
        _exportSeat: Number(s.seatOrder) > 0 ? Number(s.seatOrder) : ""
      }));
      sourceStudents.sort((a, b) => {
        if (a._exportRoom && b._exportRoom) {
          const rCmp = this.compareRoomNames(a._exportRoom, b._exportRoom);
          if (rCmp !== 0) return rCmp;
          if (a._exportSeat && b._exportSeat) return a._exportSeat - b._exportSeat;
        } else if (a._exportRoom !== b._exportRoom) {
          return a._exportRoom ? -1 : 1;
        }
        const cmp = this.compareClassNames(a.class, b.class);
        if (cmp !== 0) return cmp;
        return String(a.name || "").localeCompare(String(b.name || ""), "id");
      });
    } else {
      sourceStudents = sourceStudents.map((s) => ({
        ...s,
        _exportRoom: s.examRoom || "",
        _exportSeat: s.seatOrder || ""
      }));
    }
    const rows = [
      ["TEMPLATE PEMBAGIAN RUANG UJIAN SISWA (CBT) - SMP NEGERI 2 PACET"],
      ["Petunjuk: Isi/ubah kolom 'Ruang Ujian' (misal: Ruang 1). Kolom 'No. Urut Duduk' mengatur urutan di Daftar Hadir & Kartu Ujian (jika dikosongkan, sistem menyeling acak kelas 7-8-9 otomatis)."],
      ["No", "NISN", "Nama Lengkap Siswa", "Kelas Asli", "Jenis Kelamin", "Ruang Ujian", "No. Urut Duduk"]
    ];
    sourceStudents.forEach((s, idx) => {
      const nisnStr = String(s.nisn || "").trim();
      const safeCell = (v) => typeof v === "string" && /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
      rows.push([
        idx + 1,
        safeCell(nisnStr),
        safeCell(String(s.name || "").trim()),
        safeCell(String(s.class || "").trim()),
        safeCell(String(s.gender || "").trim()),
        safeCell(s._exportRoom || ""),
        safeCell(s._exportSeat || "")
      ]);
    });
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet(rows);
    for (let r = 3; r < rows.length; r++) {
      const cellRef = XLSX.utils.encode_cell({ r, c: 1 });
      if (ws[cellRef]) {
        ws[cellRef].t = "s";
        ws[cellRef].v = String(ws[cellRef].v || "");
        ws[cellRef].z = "@";
      }
    }
    ws["!cols"] = [
      { wch: 6 },
      { wch: 16 },
      { wch: 30 },
      { wch: 13 },
      { wch: 15 },
      { wch: 20 },
      { wch: 16 }
    ];
    const guideRows = [
      ["PANDUAN SINGKAT PENGISIAN RUANG UJIAN & URUTAN DUDUK"],
      [""],
      ["1. Jangan mengubah kolom NISN dan baris judul kolom (baris ke-3 pada sheet 'Atur Ruang Ujian')."],
      ["2. Kolom 'Kelas Asli' (misal 7A, 8B, 9C) dibiarkan apa adanya agar siswa tetap mendapat soal sesuai tingkat kelasnya."],
      ["3. Isi atau edit kolom 'Ruang Ujian', contoh: Ruang 1, Ruang 2, Ruang 3, atau Lab IPA."],
      ["4. Kolom 'No. Urut Duduk' (opsional) menentukan urutan peserta di Daftar Hadir & Kartu Ujian. Jika Anda memakai 'Unduh Sudah Diacak di Excel', urutannya sudah terseling acak (7-8-9 tidak berurutan per kelas)."],
      ["5. Jika kolom 'No. Urut Duduk' dikosongkan, Daftar Hadir otomatis menyeling kelas 7, 8, dan 9 agar 7A tidak berurutan."],
      ["6. Setelah selesai disimpan (.xlsx), buka menu Data Siswa -> Atur / Acak Ruang -> tab Template & Import Excel -> Upload file ini."]
    ];
    const wsGuide = XLSX.utils.aoa_to_sheet(guideRows);
    wsGuide["!cols"] = [{ wch: 105 }];
    XLSX.utils.book_append_sheet(wb, ws, "Atur Ruang Ujian");
    XLSX.utils.book_append_sheet(wb, wsGuide, "Panduan Singkat");
    const fileName = preShuffleRandom && hasRealStudents ? `Template_Ruang_Ujian_Teracak_${roomCount}Ruang.xlsx` : "Template_Atur_Ruang_Ujian_Siswa.xlsx";
    XLSX.writeFile(wb, fileName);
    return { success: true, count: sourceStudents.length, preShuffleRandom, fileName };
  }
  importRoomAssignmentsFromExcel(arrayBuffer) {
    if (typeof XLSX === "undefined") {
      return { success: false, message: "Pustaka SheetJS tidak tersedia." };
    }
    if (!Array.isArray(this.students) || this.students.length === 0) {
      return {
        success: false,
        message: "Belum ada data siswa di aplikasi. Silakan impor data siswa lengkap terlebih dahulu."
      };
    }
    try {
      const data = new Uint8Array(arrayBuffer);
      const workbook = XLSX.read(data, { type: "array" });
      const firstSheetName = workbook.SheetNames[0];
      const worksheet = workbook.Sheets[firstSheetName];
      const rows = XLSX.utils.sheet_to_json(worksheet, { header: 1, raw: false });
      if (!rows || rows.length < 2) {
        return { success: false, message: "File Excel kosong atau tidak memiliki baris data." };
      }
      let headerRowIndex = -1;
      for (let i = 0; i < Math.min(12, rows.length); i++) {
        const rowCells = (rows[i] || []).map((c) => String(c || "").toLowerCase().trim());
        const hasNisnCol = rowCells.some((c) => c.includes("nisn"));
        const hasNameAndRoom = rowCells.some((c) => c.includes("nama")) && rowCells.some((c) => c.includes("ruang") || c.includes("room"));
        if (hasNisnCol || hasNameAndRoom) {
          headerRowIndex = i;
          break;
        }
      }
      if (headerRowIndex === -1) {
        return {
          success: false,
          message: "Baris judul kolom tidak ditemukan. Pastikan menggunakan Template Excel Ruang Ujian (memiliki kolom NISN dan Ruang Ujian)."
        };
      }
      const headerRow = (rows[headerRowIndex] || []).map((c) => String(c || "").toLowerCase().trim());
      const nisnIdx = headerRow.findIndex((h) => h.includes("nisn"));
      const nameIdx = headerRow.findIndex((h) => h.includes("nama"));
      const classIdx = headerRow.findIndex((h) => h.includes("kelas"));
      const roomIdx = headerRow.findIndex((h) => h.includes("ruang") || h.includes("room"));
      const seatIdx = (() => {
        const direct = headerRow.findIndex((h) => h.includes("kursi") || h.includes("duduk") || h.includes("seat"));
        if (direct >= 0) return direct;
        return headerRow.findIndex((h, idx) => idx > 0 && h.includes("urut") && h !== "no" && h !== "no.");
      })();
      if (roomIdx === -1) {
        return {
          success: false,
          message: "Kolom 'Ruang Ujian' tidak ditemukan di file Excel. Gunakan Template Ruang Ujian agar kolomnya sesuai."
        };
      }
      if (nisnIdx === -1 && nameIdx === -1) {
        return {
          success: false,
          message: "Kolom 'NISN' atau 'Nama' tidak ditemukan untuk mencocokkan siswa."
        };
      }
      const normalizeName = (val) => String(val || "").replace(/\s+/g, " ").trim().toLowerCase();
      const normalizeClass = (val) => String(val || "").replace(/[\s_-]+/g, "").trim().toUpperCase();
      const stripZero = (val) => String(val || "").trim().replace(/^0+/, "");
      const exactNisnMap = /* @__PURE__ */ new Map();
      const noZeroNisnMap = /* @__PURE__ */ new Map();
      const noZeroDupes = /* @__PURE__ */ new Set();
      const nameClassMap = /* @__PURE__ */ new Map();
      const nameOnlyMap = /* @__PURE__ */ new Map();
      const nameDupes = /* @__PURE__ */ new Set();
      this.students.forEach((s, idx) => {
        const nisn = String(s.nisn || "").trim();
        if (nisn) {
          exactNisnMap.set(nisn, idx);
          const nz = stripZero(nisn);
          if (nz) {
            if (noZeroNisnMap.has(nz)) noZeroDupes.add(nz);
            else noZeroNisnMap.set(nz, idx);
          }
        }
        const nKey = normalizeName(s.name);
        const cKey = normalizeClass(s.class);
        if (nKey) {
          if (cKey) nameClassMap.set(`${nKey}__${cKey}`, idx);
          if (nameOnlyMap.has(nKey)) nameDupes.add(nKey);
          else nameOnlyMap.set(nKey, idx);
        }
      });
      noZeroDupes.forEach((k) => noZeroNisnMap.delete(k));
      nameDupes.forEach((k) => nameOnlyMap.delete(k));
      const nextStudents = this.students.map((s) => ({ ...s }));
      const matchedIndices = /* @__PURE__ */ new Set();
      let matchedCount = 0;
      let assignedRoomCount = 0;
      let clearedCount = 0;
      let unmatchedCount = 0;
      const unmatchedSamples = [];
      const dataRows = rows.slice(headerRowIndex + 1);
      dataRows.forEach((row) => {
        if (!row || row.length === 0) return;
        const rawNisn = nisnIdx >= 0 ? String(row[nisnIdx] == null ? "" : row[nisnIdx]).trim() : "";
        const rawName = nameIdx >= 0 ? String(row[nameIdx] == null ? "" : row[nameIdx]).trim() : "";
        const rawClass = classIdx >= 0 ? String(row[classIdx] == null ? "" : row[classIdx]).trim() : "";
        const rawRoom = row[roomIdx];
        const rawSeat = seatIdx >= 0 ? parseInt(row[seatIdx], 10) : NaN;
        if (!rawNisn && !rawName) return;
        let targetIdx = -1;
        if (rawNisn && exactNisnMap.has(rawNisn)) {
          targetIdx = exactNisnMap.get(rawNisn);
        } else if (rawNisn && noZeroNisnMap.has(stripZero(rawNisn))) {
          targetIdx = noZeroNisnMap.get(stripZero(rawNisn));
        } else if (rawName) {
          const nKey = normalizeName(rawName);
          const cKey = normalizeClass(rawClass);
          if (cKey && nameClassMap.has(`${nKey}__${cKey}`)) {
            targetIdx = nameClassMap.get(`${nKey}__${cKey}`);
          } else if (nameOnlyMap.has(nKey)) {
            targetIdx = nameOnlyMap.get(nKey);
          }
        }
        if (targetIdx === -1) {
          unmatchedCount++;
          if (unmatchedSamples.length < 5) {
            unmatchedSamples.push(rawName || rawNisn);
          }
          return;
        }
        const normalizedRoom = normalizeExamRoomDisplay(rawRoom);
        nextStudents[targetIdx].examRoom = normalizedRoom;
        nextStudents[targetIdx].seatOrder = normalizedRoom && Number.isFinite(rawSeat) && rawSeat > 0 ? rawSeat : 0;
        matchedIndices.add(targetIdx);
        matchedCount++;
        if (normalizedRoom) assignedRoomCount++;
        else clearedCount++;
      });
      if (matchedIndices.size === 0) {
        return {
          success: false,
          message: "Tidak ada baris siswa di Excel yang cocok dengan NISN atau Nama siswa yang terdaftar."
        };
      }
      this.saveStudents(nextStudents);
      return {
        success: true,
        matchedCount: matchedIndices.size,
        updatedCount: matchedIndices.size,
        assignedRoomCount,
        clearedCount,
        unmatchedCount,
        unmatchedSamples,
        roomsSummary: this._summarizeRoomAllocations(nextStudents)
      };
    } catch (err) {
      console.error("Gagal impor ruang ujian Excel:", err);
      return { success: false, message: "Format file Excel tidak dapat dibaca: " + err.message };
    }
  }
  downloadExcelTemplate() {
    if (typeof XLSX === "undefined") {
      alert("Pustaka SheetJS belum termuat. Pastikan ada koneksi internet.");
      return;
    }
    const headers = [
      ["TEMPLATE PANGKALAN DATA PESERTA UJIAN SEKOLAH (CBT) - SMP NEGERI 2 PACET"],
      ["Petunjuk: Jangan ubah baris judul kolom di baris ke-3. Kolom Ruang Ujian bersifat opsional (isi misal: Ruang 1 jika siswa diacak lintas kelas 7-8-9)."],
      [
        "NISN (Wajib)",
        "Nama Lengkap Siswa (Wajib)",
        "Kelas / Rombel (Wajib)",
        "Tempat Lahir (Wajib)",
        "Tanggal Lahir (Wajib)",
        "Jenis Kelamin (Laki-laki / Perempuan)",
        "Alamat Lengkap Siswa (Wajib)",
        "Password Login Siswa (Bawaan: 123)",
        "Ruang Ujian (Opsional, misal: Ruang 1)"
      ],
      ["0081234501", "Ahmad Fauzan Pratama", "9A", "Mojokerto", "12 Januari 2011", "Laki-laki", "Ds. Pacet RT 02 RW 01, Kec. Pacet", "123", "Ruang 1"],
      ["0081234502", "Aisyah Putri Maharani", "9A", "Mojokerto", "24 Maret 2011", "Perempuan", "Ds. Claket RT 01 RW 03, Kec. Pacet", "123", "Ruang 2"],
      ["0081234503", "Bagus Setiawan", "8A", "Mojokerto", "05 Juli 2012", "Laki-laki", "Ds. Padusan RT 04 RW 02, Kec. Pacet", "123", "Ruang 1"],
      ["0081234504", "Cantika Dewi Anggraini", "8B", "Mojokerto", "18 Agustus 2012", "Perempuan", "Ds. Cembor RT 03 RW 01, Kec. Pacet", "123", "Ruang 2"],
      ["0081234505", "Dimas Arya Pangestu", "7A", "Mojokerto", "09 Februari 2013", "Laki-laki", "Ds. Kembangbelor RT 02 RW 02, Kec. Pacet", "123", "Ruang 1"]
    ];
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet(headers);
    for (let r = 3; r < headers.length; r++) {
      const cellRef = XLSX.utils.encode_cell({ r, c: 0 });
      if (ws[cellRef]) {
        ws[cellRef].t = "s";
        ws[cellRef].v = String(ws[cellRef].v || "");
        ws[cellRef].z = "@";
      }
    }
    ws["!cols"] = [
      { wch: 18 },
      { wch: 28 },
      { wch: 14 },
      { wch: 18 },
      { wch: 20 },
      { wch: 18 },
      { wch: 36 },
      { wch: 18 },
      { wch: 22 }
    ];
    XLSX.utils.book_append_sheet(wb, ws, "Daftar Siswa");
    XLSX.writeFile(wb, "Template_Daftar_Siswa_CBT_SMPN2Pacet.xlsx");
  }
  importFromExcel(arrayBuffer) {
    if (typeof XLSX === "undefined") {
      return { success: false, message: "Pustaka SheetJS tidak tersedia." };
    }
    try {
      const data = new Uint8Array(arrayBuffer);
      const workbook = XLSX.read(data, { type: "array" });
      const firstSheetName = workbook.SheetNames[0];
      const worksheet = workbook.Sheets[firstSheetName];
      const rows = XLSX.utils.sheet_to_json(worksheet, { header: 1, raw: false });
      const rawRows = XLSX.utils.sheet_to_json(worksheet, { header: 1, raw: true });
      if (!rows || rows.length < 3) {
        return { success: false, message: "File Excel kosong atau format tidak sesuai." };
      }
      let headerRowIndex = -1;
      for (let i = 0; i < Math.min(10, rows.length); i++) {
        const rowStr = (rows[i] || []).join(" ").toLowerCase();
        if (rowStr.includes("nisn") || rowStr.includes("nomor peserta") || rowStr.includes("no peserta")) {
          headerRowIndex = i;
          break;
        }
      }
      if (headerRowIndex === -1) {
        return { success: false, message: "Kolom 'NISN' tidak ditemukan pada file Excel!" };
      }
      const headerRow = (rows[headerRowIndex] || []).map((c) => String(c || "").toLowerCase().trim());
      const findCol = (matcherFn, fallbackIdx) => {
        const found = headerRow.findIndex((h) => matcherFn(h));
        return found >= 0 ? found : fallbackIdx;
      };
      const hasNoCol = headerRow[0] === "no" || headerRow[0] === "no." || /^no\b/.test(headerRow[0] || "") && !headerRow[0].includes("nomor") && !headerRow[0].includes("nisn");
      const offset = hasNoCol ? 1 : 0;
      const nisnColIdx = findCol((h) => h.includes("nisn") || h.includes("nomor peserta") || h.includes("no peserta") || h.includes("username"), offset);
      const nameColIdx = findCol((h) => h.includes("nama"), offset + 1);
      const classColIdx = findCol((h) => h.includes("kelas") || h.includes("rombel"), offset + 2);
      const birthPlaceColIdx = findCol((h) => h.includes("tempat") && !h.includes("tanggal") && !h.includes("tgl"), -1);
      const birthDateColIdx = findCol((h) => h.includes("tanggal lahir") || h.includes("tgl lahir") || h === "tanggal", -1);
      const ttlColIdx = findCol((h) => h === "ttl" || h.includes("tempat, tanggal") || h.includes("tempat/tanggal"), -1);
      const hasSplitColumns = birthPlaceColIdx >= 0 || birthDateColIdx >= 0 || ttlColIdx < 0 && headerRow.length >= offset + 8;
      const resolvedBirthPlaceIdx = birthPlaceColIdx >= 0 ? birthPlaceColIdx : offset + 3;
      const resolvedBirthDateIdx = birthDateColIdx >= 0 ? birthDateColIdx : offset + 4;
      const resolvedTtlIdx = ttlColIdx >= 0 ? ttlColIdx : offset + 3;
      const jkColIdx = findCol((h) => h.includes("kelamin") || h === "jk" || h === "gender" || h.includes("l/p"), hasSplitColumns ? offset + 5 : offset + 4);
      const addrColIdx = findCol((h) => h.includes("alamat"), hasSplitColumns ? offset + 6 : offset + 5);
      const passColIdx = findCol((h) => h.includes("sandi") || h.includes("password") || h === "pass", hasSplitColumns ? offset + 7 : offset + 6);
      const roomColIdx = findCol((h) => h.includes("ruang") || h === "room", hasSplitColumns ? offset + 8 : offset + 7);
      const resolveExcelNisn = (formattedCell, rawCell) => {
        const txt = String(formattedCell == null ? "" : formattedCell).trim();
        const isSciTxt = /^[+-]?\d+(?:[.,]\d+)?e[+-]?\d+$/i.test(txt);
        if (typeof rawCell === "number" && Number.isFinite(rawCell) && (isSciTxt || !txt || /e[+-]?\d+/i.test(txt))) {
          const rounded = Math.round(rawCell);
          if (Number.isSafeInteger(rounded)) return String(rounded);
          return rawCell.toLocaleString("en-US", { useGrouping: false, maximumFractionDigits: 0 });
        }
        if (isSciTxt) {
          const numVal = Number(txt.replace(",", "."));
          if (Number.isFinite(numVal)) {
            const rounded = Math.round(numVal);
            return Number.isSafeInteger(rounded) ? String(rounded) : numVal.toLocaleString("en-US", { useGrouping: false, maximumFractionDigits: 0 });
          }
        }
        return cleanNisnString(txt || rawCell) || String(txt || rawCell || "").trim();
      };
      const importedByKey = /* @__PURE__ */ new Map();
      for (let rIdx = headerRowIndex + 1; rIdx < rows.length; rIdx++) {
        const row = rows[rIdx] || [];
        const rawRow = rawRows[rIdx] || [];
        if (!row || row.length === 0) continue;
        const rawNisn = row[nisnColIdx];
        const rawNisnOrig = rawRow[nisnColIdx];
        const rawName = row[nameColIdx];
        const rawClass = row[classColIdx];
        const cleanNisn = resolveExcelNisn(rawNisn, rawNisnOrig);
        const cleanName = String(rawName || "").trim();
        if (!cleanNisn || !cleanName) continue;
        let birthPlace = "Mojokerto";
        let birthDate = "15 Januari 2011";
        if (hasSplitColumns) {
          birthPlace = row[resolvedBirthPlaceIdx] ? String(row[resolvedBirthPlaceIdx]).trim() : "Mojokerto";
          birthDate = row[resolvedBirthDateIdx] ? String(row[resolvedBirthDateIdx]).trim() : "15 Januari 2011";
        } else {
          const parsedTtl = splitBirthPlaceDate(row[resolvedTtlIdx]);
          birthPlace = parsedTtl.birthPlace;
          birthDate = parsedTtl.birthDate;
        }
        const rawJk = row[jkColIdx];
        const rawAddress = row[addrColIdx];
        const rawPass = row[passColIdx] !== void 0 && row[passColIdx] !== null && String(row[passColIdx]).trim() !== "" ? row[passColIdx] : rawRow[passColIdx];
        const rawRoom = roomColIdx >= 0 ? row[roomColIdx] : "";
        const nextStudent = {
          nisn: cleanNisn,
          name: cleanName,
          class: rawClass ? String(rawClass).trim() : "9A",
          examRoom: normalizeExamRoomDisplay(rawRoom || ""),
          birthPlace,
          birthDate,
          birthPlaceDate: buildBirthPlaceDate(birthPlace, birthDate),
          gender: rawJk ? String(rawJk).trim() : "Laki-laki",
          address: rawAddress ? String(rawAddress).trim() : "Ds. Pacet, Kec. Pacet",
          password: cleanPasswordString(rawPass) || "123"
        };
        const dedupeKey = cleanNisnString(cleanNisn).toUpperCase() || cleanNisn.toUpperCase();
        const prev = importedByKey.get(dedupeKey);
        if (!prev) {
          importedByKey.set(dedupeKey, nextStudent);
        } else {
          importedByKey.set(dedupeKey, {
            ...prev,
            ...nextStudent,
            examRoom: nextStudent.examRoom || prev.examRoom || "",
            password: nextStudent.password && nextStudent.password !== "123" ? nextStudent.password : prev.password || nextStudent.password || "123"
          });
        }
      }
      const importedStudents = Array.from(importedByKey.values());
      if (importedStudents.length === 0) {
        return { success: false, message: "Tidak ada baris data siswa yang valid ditemukan." };
      }
      this.saveStudents(importedStudents);
      return { success: true, count: importedStudents.length };
    } catch (err) {
      console.error("Gagal parse Excel:", err);
      return { success: false, message: "Format Excel tidak dapat dibaca: " + err.message };
    }
  }
  _sanitizeSignatureDataUrl(raw) {
    const s = String(raw || "").trim();
    if (!s) return "";
    return /^data:image\/(?:png|jpe?g|webp);base64,[A-Za-z0-9+/=\s]+$/i.test(s) ? s : "";
  }
  getSchoolConfig() {
    try {
      const saved = localStorage.getItem("cbt_school_config");
      if (saved) {
        const parsed = JSON.parse(saved);
        return {
          schoolName: parsed.schoolName || "SMP NEGERI 2 PACET",
          schoolSubtitle: parsed.schoolSubtitle || "PEMERINTAH KABUPATEN MOJOKERTO \u2014 DINAS PENDIDIKAN",
          schoolAddress: parsed.schoolAddress || "Jl. Raya Pacet, Kec. Pacet, Kab. Mojokerto, Jawa Timur",
          city: parsed.city || "Pacet",
          date: parsed.date || (/* @__PURE__ */ new Date()).toLocaleDateString("id-ID", { day: "numeric", month: "long", year: "numeric" }),
          headmasterName: parsed.headmasterName || "Drs. H. Mulyono, M.Pd.",
          headmasterNip: parsed.headmasterNip || "19680512 199403 1 004",
          headmasterSignature: this._sanitizeSignatureDataUrl(parsed.headmasterSignature || ""),
          logoLeft: parsed.logoLeft || "",
          logoRight: parsed.logoRight || "",
          logoCbt: parsed.logoCbt || ""
        };
      }
    } catch (e) {
    }
    return {
      schoolName: "SMP NEGERI 2 PACET",
      schoolSubtitle: "PEMERINTAH KABUPATEN MOJOKERTO \u2014 DINAS PENDIDIKAN",
      schoolAddress: "Jl. Raya Pacet, Kec. Pacet, Kab. Mojokerto, Jawa Timur",
      city: "Pacet",
      date: (/* @__PURE__ */ new Date()).toLocaleDateString("id-ID", { day: "numeric", month: "long", year: "numeric" }),
      headmasterName: "Drs. H. Mulyono, M.Pd.",
      headmasterNip: "19680512 199403 1 004",
      headmasterSignature: "",
      logoLeft: "",
      logoRight: "",
      logoCbt: ""
    };
  }
  escapeHtml(str) {
    return String(str == null ? "" : str).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }
  generateCardsHtml(list = this.students, examTitle = "UJIAN SEKOLAH BERBASIS KOMPUTER", startIndex = 0) {
    if (!list || list.length === 0) {
      return '<div class="p-8 text-center text-slate-400 font-semibold">Belum ada data siswa untuk ditampilkan.</div>';
    }
    const cfg = this.getSchoolConfig();
    const logoLeftHtml = cfg.logoLeft ? `<img src="${cfg.logoLeft}" alt="Logo Kiri" style="width:24px; height:24px; object-fit:contain; flex-shrink:0;">` : `<div style="width:23px; height:23px; border-radius:4px; background:#1e3a8a; color:#fff; display:flex; align-items:center; justify-content:center; font-weight:900; font-size:7.5px; flex-shrink:0;">DINAS</div>`;
    const logoRightHtml = cfg.logoRight ? `<img src="${cfg.logoRight}" alt="Logo Kanan" style="width:24px; height:24px; object-fit:contain; flex-shrink:0;">` : `<div style="width:23px; height:23px; border-radius:50%; background:#059669; color:#fff; display:flex; align-items:center; justify-content:center; font-weight:900; font-size:7.5px; flex-shrink:0;">SMP</div>`;
    const safeSubtitle = this.escapeHtml(cfg.schoolSubtitle || "PEMERINTAH KABUPATEN MOJOKERTO \u2014 DINAS PENDIDIKAN");
    const safeSchoolName = this.escapeHtml(cfg.schoolName || "SMP NEGERI 2 PACET");
    const safeExamTitle = this.escapeHtml(examTitle || "UJIAN SEKOLAH BERBASIS KOMPUTER");
    const safeCity = this.escapeHtml(cfg.city || "Pacet");
    const safeDate = this.escapeHtml(cfg.date || "");
    const safeHeadmaster = this.escapeHtml(cfg.headmasterName || "");
    const safeHeadmasterNip = this.escapeHtml(cfg.headmasterNip || "");
    const hmSigCardSrc = this._sanitizeSignatureDataUrl(cfg.headmasterSignature);
    const hmSigStudentCardHtml = hmSigCardSrc ? `<div style="height:30px; box-sizing:border-box; text-align:center; overflow:visible; position:relative;"><img src="${hmSigCardSrc}" alt="TTD Kepala Sekolah" data-sig-max-w="112" data-sig-max-h="35" style="max-height:35px; max-width:112px; width:auto; height:35px; object-fit:contain; display:block; margin:0 auto; position:relative; top:-2px;"></div>` : `<div style="height:30px;"></div>`;
    return list.map((s, idx) => {
      const ttlDisplay = this.escapeHtml(buildBirthPlaceDate(s.birthPlace, s.birthDate, s.birthPlaceDate));
      const safeNisn = this.escapeHtml(s.nisn || "-");
      const safeName = this.escapeHtml(s.name || "-");
      const safeGender = this.escapeHtml(s.gender || "Laki-laki");
      const safeClass = this.escapeHtml(s.class || "9A");
      const safeExamRoom = this.escapeHtml(normalizeExamRoomDisplay(s.examRoom || ""));
      const safeAddress = this.escapeHtml(s.address || "Pacet, Mojokerto");
      const safePassword = this.escapeHtml(s.password || "123");
      const roomFooterHtml = safeExamRoom ? `<span style="color:#4338ca; font-weight:800;">Ruang: ${safeExamRoom}</span>` : `<span></span>`;
      return `
      <div class="exam-card-9x5" style="width:9.0cm; height:5.3cm; max-width:9.0cm; max-height:5.3cm; border:1.6px solid #0f172a; border-radius:8px; padding:5px 7px; background:#ffffff; box-sizing:border-box; display:flex; flex-direction:column; justify-content:space-between; font-family:'Plus Jakarta Sans', Arial, sans-serif; overflow:hidden; position:relative; page-break-inside:avoid; break-inside:avoid;">
        
        <!-- KOP SURAT KARTU UJIAN -->
        <div style="border-bottom:1.5px solid #0f172a; padding-bottom:2.5px; display:flex; align-items:center; justify-content:space-between; gap:5px;">
          ${logoLeftHtml}
          <div style="flex:1; text-align:center; min-width:0;">
            <div style="font-size:6.4px; font-weight:700; color:#475569; text-transform:uppercase; letter-spacing:0.2px; line-height:1.1; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${safeSubtitle}</div>
            <div style="font-size:8.8px; font-weight:900; color:#0f172a; text-transform:uppercase; letter-spacing:0.2px; line-height:1.15; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${safeSchoolName}</div>
            <div style="font-size:6.6px; font-weight:800; color:#2563eb; text-transform:uppercase; letter-spacing:0.2px; line-height:1.1; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">KARTU PESERTA ${safeExamTitle}</div>
          </div>
          ${logoRightHtml}
        </div>

        <!-- ISI DATA KARTU SISWA: NISN, NAMA, TTL, JENIS KELAMIN, ALAMAT -->
        <div style="display:flex; gap:5px; align-items:stretch; margin-top:2px; flex:1; min-height:0;">
          
          <div style="flex:1; min-width:0; color:#0f172a;">
            <table style="width:100%; border-collapse:collapse; font-size:7.4px; line-height:1.22;">
              <tr>
                <td style="width:52px; color:#475569; font-weight:600; padding:0.5px 0; white-space:nowrap;">NISN</td>
                <td style="width:6px; font-weight:700; padding:0.5px 0;">:</td>
                <td style="font-weight:900; color:#1d4ed8; font-family:monospace; font-size:8px; padding:0.5px 0; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; max-width:146px;">${safeNisn}</td>
              </tr>
              <tr>
                <td style="color:#475569; font-weight:600; padding:0.5px 0; white-space:nowrap;">Nama</td>
                <td style="font-weight:700; padding:0.5px 0;">:</td>
                <td style="font-weight:800; color:#0f172a; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; max-width:146px; padding:0.5px 0;">${safeName}</td>
              </tr>
              <tr>
                <td style="color:#475569; font-weight:600; padding:0.5px 0; white-space:nowrap;">TTL</td>
                <td style="font-weight:700; padding:0.5px 0;">:</td>
                <td style="color:#1e293b; font-weight:700; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; max-width:146px; padding:0.5px 0;">${ttlDisplay}</td>
              </tr>
              <tr>
                <td style="color:#475569; font-weight:600; padding:0.5px 0; white-space:nowrap;">J. Kelamin</td>
                <td style="font-weight:700; padding:0.5px 0;">:</td>
                <td style="color:#1e293b; font-weight:700; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; max-width:146px; padding:0.5px 0;">${safeGender}</td>
              </tr>
              <tr>
                <td style="color:#475569; font-weight:600; padding:0.5px 0; white-space:nowrap;">Kelas</td>
                <td style="font-weight:700; padding:0.5px 0;">:</td>
                <td style="font-weight:800; color:#4338ca; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; max-width:146px; padding:0.5px 0;">Kelas ${safeClass}</td>
              </tr>
              <tr>
                <td style="color:#475569; font-weight:600; padding:0.5px 0; white-space:nowrap;">Alamat</td>
                <td style="font-weight:700; padding:0.5px 0;">:</td>
                <td style="color:#334155; font-weight:600; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; max-width:146px; padding:0.5px 0;">${safeAddress}</td>
              </tr>
              <tr>
                <td style="color:#475569; font-weight:600; padding:0.5px 0; white-space:nowrap;">Password</td>
                <td style="font-weight:700; padding:0.5px 0;">:</td>
                <td style="font-weight:900; color:#047857; font-family:monospace; font-size:7.8px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; max-width:146px; padding:0.5px 0;">${safePassword}</td>
              </tr>
            </table>
          </div>

          <div style="width:112px; display:flex; flex-direction:column; align-items:center; justify-content:space-between; flex-shrink:0;">
            <div style="width:40px; height:44px; border:1px dashed #64748b; border-radius:4px; display:flex; flex-direction:column; align-items:center; justify-content:center; background:#f8fafc; color:#94a3b8; font-size:6.8px; font-weight:700; text-align:center;">
              <span>FOTO</span>
              <span style="font-size:6px;">2 x 3</span>
            </div>
            
            <div style="text-align:center; font-size:7.4px; line-height:1.18; margin-top:2px; width:100%;">
              <div style="color:#475569; word-break:normal;">${safeCity}, ${safeDate}</div>
              <div style="font-weight:700; color:#0f172a;">Kepala Sekolah,</div>
              ${hmSigStudentCardHtml}
              <div><span style="display:inline-block; font-weight:800; color:#0f172a; border-bottom:0.8px solid #0f172a; padding-bottom:0.5px; line-height:1.2; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; max-width:112px;">${safeHeadmaster}</span></div>
              <div style="color:#64748b; font-size:6.6px; margin-top:1.5px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; max-width:112px;">NIP. ${safeHeadmasterNip}</div>
            </div>
          </div>

        </div>

        <!-- FOOTER KARTU -->
        <div style="border-top:0.8px dashed #cbd5e1; padding-top:2px; display:flex; justify-content:space-between; align-items:center; font-size:6.1px; color:#64748b; font-weight:600;">
          ${roomFooterHtml}
          <span>No. Urut: ${startIndex + idx + 1}</span>
        </div>

      </div>
    `;
    }).join("");
  }
  getCardsFooterNote() {
    if (typeof window !== "undefined" && window.cbtAdmin && typeof window.cbtAdmin.getPrintStampText === "function") {
      return window.cbtAdmin.getPrintStampText();
    }
    const now = /* @__PURE__ */ new Date();
    const months = ["Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November", "Desember"];
    const d = now.getDate();
    const m = months[now.getMonth()];
    const y = now.getFullYear();
    const hh = String(now.getHours()).padStart(2, "0");
    const mm = String(now.getMinutes()).padStart(2, "0");
    return `Dokumen ini dicetak secara otomatis melalui sistem aplikasi CBT - Computer Based Test. pada ${d} ${m} ${y} pukul ${hh}:${mm} WIB.`;
  }
  buildPaginatedCardsPagesHtml(list, examTitle = "UJIAN SEKOLAH BERBASIS KOMPUTER", options = {}) {
    const items = Array.isArray(list) ? list : [];
    const perPage = 8;
    const cfg = this.getSchoolConfig();
    const safeSchoolName = this.escapeHtml(cfg.schoolName || "SMP NEGERI 2 PACET");
    const safeStamp = this.escapeHtml(this.getCardsFooterNote());
    const explicitClass = options && options.classLabel ? String(options.classLabel).trim() : "";
    const explicitRoom = options && options.roomLabel ? String(options.roomLabel).trim() : "";
    const shouldGroupByRoom = Boolean(!explicitClass && !explicitRoom && options && options.groupByRoom && items.length > 0);
    const shouldGroupByClass = Boolean(!explicitClass && !explicitRoom && !shouldGroupByRoom && options && options.groupByClass !== false && items.length > 0);
    let sections = [];
    if (shouldGroupByRoom) {
      const grouped = /* @__PURE__ */ new Map();
      items.forEach((s) => {
        const rm = normalizeExamRoomDisplay(s.examRoom) || "Belum Diatur Ruang";
        if (!grouped.has(rm)) grouped.set(rm, []);
        grouped.get(rm).push(s);
      });
      const sortedRoomKeys = Array.from(grouped.keys()).sort((a, b) => this.compareRoomNames(a, b));
      sections = sortedRoomKeys.map((rm) => ({
        sectionPrefix: `${this.escapeHtml(rm)} &bull; `,
        students: this.sortRoomStudents(grouped.get(rm))
      }));
    } else if (shouldGroupByClass) {
      const grouped = /* @__PURE__ */ new Map();
      items.forEach((s) => {
        const cls = String(s.class || "Umum").trim() || "Umum";
        if (!grouped.has(cls)) grouped.set(cls, []);
        grouped.get(cls).push(s);
      });
      const sortedClassKeys = Array.from(grouped.keys()).sort((a, b) => this.compareClassNames(a, b));
      sections = sortedClassKeys.map((cls) => ({
        sectionPrefix: `Kelas ${this.escapeHtml(cls)} &bull; `,
        students: grouped.get(cls)
      }));
    } else {
      const lbl = explicitRoom ? `${this.escapeHtml(explicitRoom)} &bull; ` : explicitClass ? `Kelas ${this.escapeHtml(explicitClass)} &bull; ` : "";
      sections = [{
        sectionPrefix: lbl,
        students: items
      }];
    }
    const totalPagesAll = sections.reduce((sum, sec) => sum + Math.max(1, Math.ceil(sec.students.length / perPage)), 0);
    const pages = [];
    let globalPageIndex = 0;
    sections.forEach((sec) => {
      const secItems = sec.students;
      const secPages = Math.max(1, Math.ceil(secItems.length / perPage));
      const classPrefix = sec.sectionPrefix || "";
      for (let p = 0; p < secPages; p++) {
        const startIndex = p * perPage;
        const chunk = secItems.slice(startIndex, startIndex + perPage);
        const cardsHtml = this.generateCardsHtml(chunk, examTitle, startIndex);
        const pageBadge = secPages > 1 ? ` &bull; Halaman ${p + 1} dari ${secPages}` : "";
        const isLastPageOverall = globalPageIndex === totalPagesAll - 1;
        const breakStyle = !isLastPageOverall ? "page-break-after:always; break-after:page;" : "";
        pages.push(`
          <div class="cbt-cards-page-sheet" style="width:210mm; margin:0 auto; padding:6mm 10mm; box-sizing:border-box; font-family:'Plus Jakarta Sans', Arial, sans-serif; background:#ffffff; color:#0f172a; ${breakStyle}">
            <div style="text-align:center; border-bottom:1.8px solid #0f172a; padding-bottom:4px; margin-bottom:7px;">
              <h2 style="font-size:12px; font-weight:900; margin:0; text-transform:uppercase; color:#0f172a;">${safeSchoolName} &mdash; KARTU PESERTA UJIAN SEKOLAH (CBT)</h2>
              <p style="font-size:8.5px; color:#64748b; margin:2px 0 0 0;">${classPrefix}Total: ${secItems.length} Peserta${pageBadge}</p>
            </div>
            <div class="cards-grid-print" style="display:grid; grid-template-columns: repeat(2, 9.0cm); justify-content:center; gap:4.5mm 6mm;">
              ${cardsHtml}
            </div>
            <div class="cbt-print-footer-note" style="margin-top:8px; padding-top:3px; border-top:0.5px solid #cbd5e1; font-size:8px; color:#1d4ed8; font-style:italic; text-align:center; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${safeStamp}</div>
          </div>
        `);
        globalPageIndex++;
      }
    });
    return pages;
  }
  printExamCards(studentsToPrint, examTitle = "UJIAN SEKOLAH BERBASIS KOMPUTER", options = {}) {
    const printArea = document.getElementById("printableCardsArea");
    if (!printArea) return;
    const list = studentsToPrint || this.students;
    if (list.length === 0) {
      alert("Belum ada data siswa untuk dicetak kartu ujiannya.");
      return;
    }
    const pagesHtml = this.buildPaginatedCardsPagesHtml(list, examTitle, options);
    printArea.innerHTML = pagesHtml.join("");
    document.body.classList.add("printing-cards");
    printArea.classList.remove("hidden");
    setTimeout(() => {
      window.print();
      setTimeout(() => {
        document.body.classList.remove("printing-cards");
        printArea.classList.add("hidden");
      }, 1e3);
    }, 250);
  }
  _ignoreNonPdfElement(el) {
    if (!el || !el.tagName) return false;
    const tag = el.tagName.toUpperCase();
    if (tag === "SCRIPT" || tag === "NOSCRIPT") return true;
    const doc = el.ownerDocument;
    if (doc && el.parentElement === doc.body) {
      const cls = typeof el.className === "string" ? el.className : "";
      return !cls.includes("html2pdf__");
    }
    return false;
  }
  _getBulkPdfRenderProfile(totalPages) {
    const count = Number(totalPages) || 1;
    if (count > 35) return { scale: 1.35, quality: 0.84 };
    if (count > 15) return { scale: 1.6, quality: 0.88 };
    return { scale: 1.85, quality: 0.92 };
  }
  async downloadCardsPdf(studentsToPrint, examTitle = "UJIAN SEKOLAH BERBASIS KOMPUTER", options = {}) {
    const list = studentsToPrint || this.students;
    if (list.length === 0) {
      alert("Belum ada data siswa untuk di-download kartu ujiannya.");
      return;
    }
    if (typeof html2pdf === "undefined" && typeof window !== "undefined" && typeof window.cbtEnsureLib === "function") {
      await window.cbtEnsureLib("html2pdf").catch(() => null);
    }
    if (typeof html2pdf === "undefined") {
      this.printExamCards(list, examTitle, options);
      return;
    }
    const cfg = this.getSchoolConfig();
    const pagesHtml = this.buildPaginatedCardsPagesHtml(list, examTitle, options);
    const pdfProfile = this._getBulkPdfRenderProfile(pagesHtml.length);
    const onPageProgress = typeof options.onPageProgress === "function" ? options.onPageProgress : null;
    const schoolSlug = (cfg.schoolName || "SMPN2Pacet").replace(/\s+/g, "_");
    const classLabel = options && options.classLabel ? String(options.classLabel).trim() : "";
    const roomLabel = options && options.roomLabel ? String(options.roomLabel).trim() : "";
    const scopeSlug = roomLabel ? `Ruang_${roomLabel.replace(/[^a-zA-Z0-9_-]+/g, "_")}` : classLabel ? `Kelas_${classLabel.replace(/[^a-zA-Z0-9_-]+/g, "_")}` : "Semua_Peserta";
    const filename = `Kartu_Peserta_CBT_${scopeSlug}_${schoolSlug}_${Date.now()}.pdf`;
    const prevScrollX = window.scrollX || window.pageXOffset || 0;
    const prevScrollY = window.scrollY || window.pageYOffset || 0;
    try {
      const sheetOpt = {
        margin: [0, 0, 0, 0],
        filename,
        image: { type: "jpeg", quality: pdfProfile.quality },
        html2canvas: {
          scale: pdfProfile.scale,
          useCORS: true,
          logging: false,
          scrollX: 0,
          scrollY: 0,
          backgroundColor: "#ffffff",
          ignoreElements: (el) => this._ignoreNonPdfElement(el),
          onclone: (clonedDoc) => {
            clonedDoc.documentElement.classList.remove("dark");
            if (clonedDoc.body) {
              clonedDoc.body.classList.remove("dark");
              clonedDoc.body.style.background = "#ffffff";
              clonedDoc.body.style.backgroundImage = "none";
            }
            clonedDoc.querySelectorAll('img[alt="TTD Kepala Sekolah"]').forEach((img) => {
              const maxW = parseFloat(img.getAttribute("data-sig-max-w") || "112") || 112;
              const maxH = parseFloat(img.getAttribute("data-sig-max-h") || "35") || 35;
              const natW = img.naturalWidth || 0;
              const natH = img.naturalHeight || 0;
              if (natW > 0 && natH > 0) {
                const ratio = Math.min(maxW / natW, maxH / natH);
                const targetW = Math.max(1, Math.round(natW * ratio));
                const targetH = Math.max(1, Math.round(natH * ratio));
                img.setAttribute("width", String(targetW));
                img.setAttribute("height", String(targetH));
                img.style.width = `${targetW}px`;
                img.style.height = `${targetH}px`;
                img.style.maxWidth = `${targetW}px`;
                img.style.maxHeight = `${targetH}px`;
                img.style.objectFit = "fill";
              }
            });
            const container = clonedDoc.querySelector(".html2pdf__container");
            if (container) {
              container.style.left = "0px";
              container.style.right = "auto";
              container.style.top = "0px";
              container.style.margin = "0px";
            }
          }
        },
        jsPDF: { unit: "mm", format: "a4", orientation: "portrait" }
      };
      const seedHtml = '<div style="width:10px;height:10px;background:#ffffff;"></div>';
      const pdfDoc = await html2pdf().set(sheetOpt).from(seedHtml).toPdf().get("pdf");
      for (let i = 0; i < pagesHtml.length; i++) {
        if (onPageProgress) onPageProgress(i + 1, pagesHtml.length);
        await new Promise((resolve) => setTimeout(resolve, 0));
        const cleanPageHtml = pagesHtml[i].replace(/page-break-after:\s*always;\s*/gi, "").replace(/break-after:\s*page;\s*/gi, "");
        const canvas = await html2pdf().set(sheetOpt).from(cleanPageHtml).toCanvas().get("canvas");
        const imgData = canvas.toDataURL("image/jpeg", pdfProfile.quality);
        if (i > 0) {
          pdfDoc.addPage("a4", "portrait");
        }
        const pageW = 210;
        const maxPageH = 295;
        const naturalH = canvas.height * pageW / canvas.width;
        if (naturalH > maxPageH) {
          const ratio = maxPageH / naturalH;
          const fitW = pageW * ratio;
          const offsetX = (pageW - fitW) / 2;
          pdfDoc.addImage(imgData, "JPEG", offsetX, 0, fitW, maxPageH, void 0, "FAST");
        } else {
          pdfDoc.addImage(imgData, "JPEG", 0, 0, pageW, naturalH, void 0, "FAST");
        }
      }
      pdfDoc.save(filename);
    } catch (err) {
      console.error("Gagal download PDF kartu peserta:", err);
      this.printExamCards(list, examTitle, options);
    } finally {
      window.scrollTo(prevScrollX, prevScrollY);
    }
  }
  async downloadCardsPerClassSeparatePdfs(studentsList, examTitle = "UJIAN SEKOLAH BERBASIS KOMPUTER", onProgress) {
    const list = Array.isArray(studentsList) && studentsList.length > 0 ? studentsList : this.students;
    if (list.length === 0) {
      alert("Belum ada data siswa untuk di-download kartu ujiannya.");
      return;
    }
    const grouped = /* @__PURE__ */ new Map();
    list.forEach((s) => {
      const cls = String(s.class || "Umum").trim() || "Umum";
      if (!grouped.has(cls)) grouped.set(cls, []);
      grouped.get(cls).push(s);
    });
    const sortedClasses = Array.from(grouped.keys()).sort((a, b) => this.compareClassNames(a, b));
    for (let i = 0; i < sortedClasses.length; i++) {
      const cls = sortedClasses[i];
      if (typeof onProgress === "function") {
        onProgress(i + 1, sortedClasses.length, cls);
      }
      await this.downloadCardsPdf(grouped.get(cls), examTitle, { classLabel: cls, groupByClass: false });
      if (i < sortedClasses.length - 1) {
        await new Promise((resolve) => setTimeout(resolve, 450));
      }
    }
  }
  async downloadCardsPerRoomSeparatePdfs(studentsList, examTitle = "UJIAN SEKOLAH BERBASIS KOMPUTER", onProgress) {
    const list = Array.isArray(studentsList) && studentsList.length > 0 ? studentsList : this.students;
    if (list.length === 0) {
      alert("Belum ada data siswa untuk di-download kartu ujiannya.");
      return;
    }
    const grouped = /* @__PURE__ */ new Map();
    const displayMap = /* @__PURE__ */ new Map();
    list.forEach((s) => {
      const rm = normalizeExamRoomDisplay(s.examRoom) || "Belum_Diatur_Ruang";
      const k = normalizeExamRoomKey(rm) || rm;
      if (!grouped.has(k)) {
        grouped.set(k, []);
        displayMap.set(k, rm);
      }
      grouped.get(k).push(s);
    });
    const sortedKeys = Array.from(grouped.keys()).sort((a, b) => this.compareRoomNames(displayMap.get(a), displayMap.get(b)));
    for (let i = 0; i < sortedKeys.length; i++) {
      const key = sortedKeys[i];
      const disp = displayMap.get(key);
      if (typeof onProgress === "function") {
        onProgress(i + 1, sortedKeys.length, disp);
      }
      await this.downloadCardsPdf(grouped.get(key), examTitle, { roomLabel: disp, groupByClass: false });
      if (i < sortedKeys.length - 1) {
        await new Promise((resolve) => setTimeout(resolve, 450));
      }
    }
  }
  // ===================== KARTU PESERTA UJIAN TEMPEL MEJA (7,0 x 4,0 CM) =====================
  _formatDeskCardTtl(s) {
    const split = splitBirthPlaceDate(s && s.birthPlaceDate);
    const rawPlace = s && s.birthPlace && String(s.birthPlace).trim() !== "-" ? String(s.birthPlace).trim() : split.birthPlace && split.birthPlace !== "-" ? split.birthPlace : "";
    const rawDate = s && s.birthDate && String(s.birthDate).trim() !== "-" ? String(s.birthDate).trim() : split.birthDate && split.birthDate !== "-" ? split.birthDate : "";
    const placeUpper = rawPlace ? rawPlace.toUpperCase() : "";
    if (placeUpper && rawDate) return `${placeUpper}, ${rawDate}`;
    if (placeUpper) return placeUpper;
    if (rawDate) return rawDate;
    const fb = s && s.birthPlaceDate ? String(s.birthPlaceDate).trim() : "";
    return fb && fb !== "-" ? fb : "-";
  }
  _formatDeskCardRoom(s) {
    const rm = normalizeExamRoomDisplay(s && (s.examRoom || s.room || ""));
    if (!rm) return "-";
    const stripped = rm.replace(/^ruang(?:an)?\s+/i, "").trim();
    return stripped || rm;
  }
  _resolveDeskCardBackgroundConfig(options = {}) {
    const validStyles = ["school", "school_corner", "dinas", "custom", "none"];
    let rawStyle = options && options.bgStyle ? String(options.bgStyle).trim() : "";
    if (!rawStyle && typeof localStorage !== "undefined") {
      try {
        rawStyle = String(localStorage.getItem("cbt_desk_card_bg_style") || "").trim();
      } catch (e) {
      }
    }
    const bgStyle = validStyles.includes(rawStyle) ? rawStyle : "school";
    let rawOpacity = options && options.bgOpacity !== void 0 && options.bgOpacity !== null ? Number(options.bgOpacity) : NaN;
    if (!Number.isFinite(rawOpacity) && typeof localStorage !== "undefined") {
      try {
        const storedOp = Number(localStorage.getItem("cbt_desk_card_bg_opacity"));
        if (Number.isFinite(storedOp)) rawOpacity = storedOp;
      } catch (e) {
      }
    }
    const bgOpacity = Number.isFinite(rawOpacity) ? Math.min(0.45, Math.max(0.06, rawOpacity)) : 0.18;
    const cfg = this.getSchoolConfig();
    let customBg = options && options.customBg !== void 0 ? String(options.customBg || "").trim() : "";
    if (!customBg && bgStyle === "custom" && typeof localStorage !== "undefined") {
      try {
        customBg = String(localStorage.getItem("cbt_desk_card_custom_bg") || "").trim();
      } catch (e) {
      }
    }
    let bgSrc = "";
    if (bgStyle === "none") {
      bgSrc = "";
    } else if (bgStyle === "custom") {
      bgSrc = customBg;
    } else if (bgStyle === "dinas") {
      bgSrc = cfg.logoLeft || cfg.logoRight || cfg.logoCbt || "";
    } else {
      bgSrc = cfg.logoRight || cfg.logoLeft || cfg.logoCbt || "";
    }
    const cornerLogoSrc = bgStyle === "school_corner" ? cfg.logoRight || cfg.logoLeft || cfg.logoCbt || "" : "";
    return {
      bgStyle,
      bgOpacity,
      bgSrc,
      cornerLogoSrc
    };
  }
  _bakeFadedDeskCardWatermark(bgSrc, bgOpacity = 0.18, bgStyle = "school") {
    if (!bgSrc || typeof document === "undefined") return Promise.resolve("");
    return new Promise((resolve) => {
      try {
        const img = new Image();
        if (!/^data:/i.test(bgSrc)) {
          img.crossOrigin = "anonymous";
        }
        img.onload = () => {
          try {
            const w = 265;
            const h = 151;
            const canvas = document.createElement("canvas");
            canvas.width = w;
            canvas.height = h;
            const ctx = canvas.getContext("2d");
            if (!ctx) return resolve("");
            ctx.fillStyle = "#ffffff";
            ctx.fillRect(0, 0, w, h);
            const iw = img.naturalWidth || img.width || 100;
            const ih = img.naturalHeight || img.height || 100;
            ctx.save();
            ctx.globalAlpha = Math.min(0.45, Math.max(0.06, Number(bgOpacity) || 0.18));
            if (bgStyle === "custom") {
              const scale = Math.min((w - 8) / iw, (h - 8) / ih);
              const dw = iw * scale;
              const dh = ih * scale;
              ctx.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh);
            } else {
              const targetBox = 112;
              const scale = Math.min(targetBox / iw, targetBox / ih);
              const dw = iw * scale;
              const dh = ih * scale;
              ctx.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh);
            }
            ctx.restore();
            if (bgStyle === "school_corner") {
              ctx.fillStyle = "#1e3a8a";
              ctx.fillRect(0, 0, w, 3);
              ctx.save();
              ctx.globalAlpha = 0.88;
              const cBox = 30;
              const cScale = Math.min(cBox / iw, cBox / ih);
              const cw = iw * cScale;
              const ch = ih * cScale;
              ctx.drawImage(img, w - cw - 9, 8, cw, ch);
              ctx.restore();
            }
            resolve(canvas.toDataURL("image/png"));
          } catch (err) {
            resolve("");
          }
        };
        img.onerror = () => resolve("");
        img.src = bgSrc;
      } catch (e) {
        resolve("");
      }
    });
  }
  generateDeskCardsHtml(list = this.students, options = {}) {
    if (!list || list.length === 0) {
      return '<div class="p-8 text-center text-slate-400 font-semibold">Belum ada data siswa untuk ditampilkan.</div>';
    }
    const bgCfg = this._resolveDeskCardBackgroundConfig(options);
    const isWordDoc = Boolean(options && options.isWordDoc);
    const bakedBgSrc = options && options.bakedBgSrc ? String(options.bakedBgSrc) : "";
    const renderSingleCard = (s) => {
      const rawName = String((s == null ? void 0 : s.name) || "-").trim() || "-";
      const safeName = this.escapeHtml(rawName.toUpperCase());
      const safeTtl = this.escapeHtml(this._formatDeskCardTtl(s));
      const safeClass = this.escapeHtml(String((s == null ? void 0 : s.class) || "-").trim() || "-");
      const rawNum = String((s == null ? void 0 : s.examNumber) || (s == null ? void 0 : s.participantNumber) || (s == null ? void 0 : s.nisn) || "-").trim() || "-";
      const safeNumber = this.escapeHtml(rawNum);
      const rawRoom = this._formatDeskCardRoom(s);
      const safeRoom = this.escapeHtml(rawRoom);
      const nameFontSize = rawName.length > 28 ? "8.5px" : "9.5px";
      const numFontSize = rawNum.length > 17 ? "14px" : rawNum.length > 13 ? "16.5px" : "20px";
      const roomFontSize = rawRoom.length > 12 ? "11.5px" : "14px";
      let watermarkLayerHtml = "";
      let cornerAccentHtml = "";
      let cardBgStyleCss = "background:#ffffff;";
      let wordCardAttr = "";
      if (isWordDoc) {
        if (bakedBgSrc) {
          const safeBaked = this.escapeHtml(bakedBgSrc);
          cardBgStyleCss = `background:#ffffff url('${safeBaked}') center center no-repeat; background-size:100% 100%;`;
          wordCardAttr = ` background="${safeBaked}"`;
        }
      } else if (bgCfg.bgStyle !== "none") {
        if (bgCfg.bgSrc) {
          const safeBgSrc = this.escapeHtml(bgCfg.bgSrc);
          if (bgCfg.bgStyle === "custom") {
            watermarkLayerHtml = `<div style="position:absolute; inset:1mm; display:flex; align-items:center; justify-content:center; z-index:0; pointer-events:none; user-select:none;"><img src="${safeBgSrc}" alt="" style="max-width:100%; max-height:100%; width:auto; height:auto; object-fit:contain; opacity:${bgCfg.bgOpacity}; display:block;"></div>`;
          } else {
            watermarkLayerHtml = `<div style="position:absolute; inset:0; display:flex; align-items:center; justify-content:center; z-index:0; pointer-events:none; user-select:none;"><img src="${safeBgSrc}" alt="" style="width:2.95cm; height:2.95cm; object-fit:contain; opacity:${bgCfg.bgOpacity}; display:block;"></div>`;
          }
        }
        if (bgCfg.bgStyle === "school_corner") {
          cornerAccentHtml = `<div style="position:absolute; top:0; left:0; right:0; height:2.5px; background:#1e3a8a; z-index:1; pointer-events:none;"></div>`;
          if (bgCfg.cornerLogoSrc) {
            cornerAccentHtml += `<img src="${this.escapeHtml(bgCfg.cornerLogoSrc)}" alt="" style="position:absolute; top:2.2mm; right:2.5mm; width:0.8cm; height:0.8cm; object-fit:contain; opacity:0.88; z-index:1; pointer-events:none; user-select:none;">`;
          }
        }
      }
      const nameRightPadding = !isWordDoc && bgCfg.bgStyle === "school_corner" && bgCfg.cornerLogoSrc ? "padding:1.5px 0.9cm 1.5px 0;" : "padding:1.5px 0;";
      const ttlMaxWidth = !isWordDoc && bgCfg.bgStyle === "school_corner" && bgCfg.cornerLogoSrc ? "122px" : "148px";
      return `
        <div class="desk-card-7x4 cbt-light-paper"${wordCardAttr} style="position:relative; width:7.0cm; height:4.0cm; max-width:7.0cm; max-height:4.0cm; border:2px solid #000000; border-radius:0; padding:2.5mm 3.2mm; ${cardBgStyleCss} color:#000000; box-sizing:border-box; font-family:Arial, Helvetica, sans-serif; overflow:hidden; display:flex; align-items:center; page-break-inside:avoid; break-inside:avoid;">
          ${watermarkLayerHtml}
          ${cornerAccentHtml}
          <table class="desk-card-inner-table naskah-clean-table" style="position:relative; z-index:2; width:100%; border-collapse:collapse; background:transparent; color:#000000;">
            <tbody>
              <tr>
                <td style="width:82px; font-size:9.5px; font-weight:400; color:#000000; padding:1.5px 0; white-space:nowrap; vertical-align:top; line-height:1.2;">Nama Peserta</td>
                <td style="width:10px; font-size:9.5px; font-weight:700; color:#000000; padding:1.5px 2px; text-align:center; vertical-align:top; line-height:1.2;">:</td>
                <td style="font-size:${nameFontSize}; font-weight:700; color:#000000; ${nameRightPadding} vertical-align:top; line-height:1.2; word-break:break-word;">${safeName}</td>
              </tr>
              <tr>
                <td style="font-size:9.5px; font-weight:400; color:#000000; padding:1.5px 0; white-space:nowrap; vertical-align:top; line-height:1.2;">Tempat, Tgl. Lahir</td>
                <td style="font-size:9.5px; font-weight:700; color:#000000; padding:1.5px 2px; text-align:center; vertical-align:top; line-height:1.2;">:</td>
                <td style="font-size:9.5px; font-weight:400; color:#000000; padding:1.5px 0; vertical-align:top; line-height:1.2; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; max-width:${ttlMaxWidth};">${safeTtl}</td>
              </tr>
              <tr>
                <td style="font-size:9.5px; font-weight:400; color:#000000; padding:1.5px 0; white-space:nowrap; vertical-align:top; line-height:1.2;">Kelas</td>
                <td style="font-size:9.5px; font-weight:700; color:#000000; padding:1.5px 2px; text-align:center; vertical-align:top; line-height:1.2;">:</td>
                <td style="font-size:9.5px; font-weight:700; color:#000000; padding:1.5px 0; vertical-align:top; line-height:1.2;">${safeClass}</td>
              </tr>
              <tr>
                <td style="font-size:9.5px; font-weight:400; color:#000000; padding:3.5px 0 2px 0; white-space:nowrap; vertical-align:middle; line-height:1.1;">Nomor Peserta</td>
                <td style="font-size:11px; font-weight:700; color:#000000; padding:3.5px 2px 2px 2px; text-align:center; vertical-align:middle; line-height:1.1;">:</td>
                <td style="font-size:${numFontSize}; font-weight:900; color:#000000; padding:3.5px 0 2px 0; vertical-align:middle; line-height:1.05; letter-spacing:0.2px; white-space:nowrap;">${safeNumber}</td>
              </tr>
              <tr>
                <td style="font-size:10px; font-weight:700; color:#000000; padding:2px 0 0 0; white-space:nowrap; vertical-align:middle; line-height:1.15;">Ruang</td>
                <td style="font-size:11px; font-weight:700; color:#000000; padding:2px 2px 0 2px; text-align:center; vertical-align:middle; line-height:1.15;">:</td>
                <td style="font-size:${roomFontSize}; font-weight:800; color:#000000; padding:2px 0 0 0; vertical-align:middle; line-height:1.15; white-space:nowrap;">${safeRoom}</td>
              </tr>
            </tbody>
          </table>
        </div>
      `;
    };
    const rowsHtml = [];
    for (let i = 0; i < list.length; i += 2) {
      const leftCard = renderSingleCard(list[i]);
      const rightCard = list[i + 1] ? renderSingleCard(list[i + 1]) : '<div style="width:7.0cm; height:4.0cm; box-sizing:border-box;"></div>';
      rowsHtml.push(`
        <tr>
          <td class="desk-card-cell" style="width:7.0cm; height:4.0cm; padding:0; vertical-align:top; background:#ffffff;">${leftCard}</td>
          <td class="desk-card-cell" style="width:7.0cm; height:4.0cm; padding:0; vertical-align:top; background:#ffffff;">${rightCard}</td>
        </tr>
      `);
    }
    return `
      <table class="desk-cards-table-print cbt-light-paper" style="margin:0 auto; border-collapse:separate; border-spacing:6mm 3.5mm; table-layout:fixed; background:#ffffff;">
        <tbody>
          ${rowsHtml.join("")}
        </tbody>
      </table>
    `;
  }
  buildPaginatedDeskCardsPagesHtml(list, options = {}) {
    const items = Array.isArray(list) ? list : [];
    const paperSize = String(options.paperSize || "F4").toUpperCase() === "A4" ? "A4" : "F4";
    const perPage = paperSize === "A4" ? 12 : 14;
    const sheetMinH = paperSize === "A4" ? "297mm" : "330mm";
    const explicitClass = options && options.classLabel ? String(options.classLabel).trim() : "";
    const explicitRoom = options && options.roomLabel ? String(options.roomLabel).trim() : "";
    const shouldGroupByRoom = Boolean(!explicitClass && !explicitRoom && options && options.groupByRoom && items.length > 0);
    const shouldGroupByClass = Boolean(!explicitClass && !explicitRoom && !shouldGroupByRoom && options && options.groupByClass !== false && items.length > 0);
    let sections = [];
    if (shouldGroupByRoom) {
      const grouped = /* @__PURE__ */ new Map();
      items.forEach((s) => {
        const rm = normalizeExamRoomDisplay(s.examRoom) || "Belum Diatur Ruang";
        if (!grouped.has(rm)) grouped.set(rm, []);
        grouped.get(rm).push(s);
      });
      const sortedRoomKeys = Array.from(grouped.keys()).sort((a, b) => this.compareRoomNames(a, b));
      sections = sortedRoomKeys.map((rm) => ({
        students: this.sortRoomStudents(grouped.get(rm))
      }));
    } else if (shouldGroupByClass) {
      const grouped = /* @__PURE__ */ new Map();
      items.forEach((s) => {
        const cls = String(s.class || "Umum").trim() || "Umum";
        if (!grouped.has(cls)) grouped.set(cls, []);
        grouped.get(cls).push(s);
      });
      const sortedClassKeys = Array.from(grouped.keys()).sort((a, b) => this.compareClassNames(a, b));
      sections = sortedClassKeys.map((cls) => ({
        students: grouped.get(cls)
      }));
    } else {
      sections = [{
        students: explicitRoom ? this.sortRoomStudents(items) : items
      }];
    }
    const totalPagesAll = sections.reduce((sum, sec) => sum + Math.max(1, Math.ceil(sec.students.length / perPage)), 0);
    const pages = [];
    let globalPageIndex = 0;
    sections.forEach((sec) => {
      const secItems = sec.students;
      const secPages = Math.max(1, Math.ceil(secItems.length / perPage));
      for (let p = 0; p < secPages; p++) {
        const startIndex = p * perPage;
        const chunk = secItems.slice(startIndex, startIndex + perPage);
        const tableHtml = this.generateDeskCardsHtml(chunk, options);
        const isLastPageOverall = globalPageIndex === totalPagesAll - 1;
        const breakStyle = !isLastPageOverall ? "page-break-after:always; break-after:page;" : "";
        const paperClass = paperSize === "A4" ? "desk-paper-a4" : "desk-paper-f4";
        pages.push(`
          <div class="cbt-desk-cards-page-sheet ${paperClass} cbt-light-paper" style="width:210mm; min-height:${sheetMinH}; margin:0 auto 14px auto; padding:6mm 8mm; box-sizing:border-box; font-family:Arial, Helvetica, sans-serif; background:#ffffff; color:#000000; box-shadow:0 4px 16px rgba(15,23,42,0.12); ${breakStyle}">
            ${tableHtml}
          </div>
        `);
        globalPageIndex++;
      }
    });
    return pages;
  }
  printDeskCards(studentsToPrint, options = {}) {
    const printArea = document.getElementById("printableCardsArea");
    if (!printArea) return;
    const list = studentsToPrint || this.students;
    if (list.length === 0) {
      alert("Belum ada data siswa untuk dicetak kartu tempel mejanya.");
      return;
    }
    const paperSize = String(options.paperSize || "F4").toUpperCase() === "A4" ? "A4" : "F4";
    const pagesHtml = this.buildPaginatedDeskCardsPagesHtml(list, { ...options, paperSize });
    printArea.innerHTML = pagesHtml.join("");
    printArea.classList.remove("desk-paper-a4", "desk-paper-f4");
    printArea.classList.add(paperSize === "A4" ? "desk-paper-a4" : "desk-paper-f4");
    document.body.classList.add("printing-cards");
    printArea.classList.remove("hidden");
    setTimeout(() => {
      window.print();
      setTimeout(() => {
        document.body.classList.remove("printing-cards");
        printArea.classList.remove("desk-paper-a4", "desk-paper-f4");
        printArea.classList.add("hidden");
      }, 1e3);
    }, 250);
  }
  async downloadDeskCardsPdf(studentsToPrint, options = {}) {
    const list = studentsToPrint || this.students;
    if (list.length === 0) {
      alert("Belum ada data siswa untuk di-download kartu tempel mejanya.");
      return;
    }
    if (typeof html2pdf === "undefined" && typeof window !== "undefined" && typeof window.cbtEnsureLib === "function") {
      await window.cbtEnsureLib("html2pdf").catch(() => null);
    }
    if (typeof html2pdf === "undefined") {
      this.printDeskCards(list, options);
      return;
    }
    const cfg = this.getSchoolConfig();
    const paperSize = String(options.paperSize || "F4").toUpperCase() === "A4" ? "A4" : "F4";
    const pdfHeightMm = paperSize === "A4" ? 297 : 330;
    const pagesHtml = this.buildPaginatedDeskCardsPagesHtml(list, { ...options, paperSize });
    const pdfProfile = this._getBulkPdfRenderProfile(pagesHtml.length);
    const onPageProgress = typeof options.onPageProgress === "function" ? options.onPageProgress : null;
    const schoolSlug = (cfg.schoolName || "SMPN2Pacet").replace(/\s+/g, "_");
    const classLabel = options && options.classLabel ? String(options.classLabel).trim() : "";
    const roomLabel = options && options.roomLabel ? String(options.roomLabel).trim() : "";
    const scopeSlug = roomLabel ? `Ruang_${roomLabel.replace(/[^a-zA-Z0-9_-]+/g, "_")}` : classLabel ? `Kelas_${classLabel.replace(/[^a-zA-Z0-9_-]+/g, "_")}` : "Semua_Peserta";
    const filename = `Kartu_Tempel_Meja_7x4cm_${scopeSlug}_${schoolSlug}_${Date.now()}.pdf`;
    const prevScrollX = window.scrollX || window.pageXOffset || 0;
    const prevScrollY = window.scrollY || window.pageYOffset || 0;
    try {
      const sheetOpt = {
        margin: [0, 0, 0, 0],
        filename,
        image: { type: "jpeg", quality: pdfProfile.quality },
        html2canvas: {
          scale: pdfProfile.scale,
          useCORS: true,
          logging: false,
          scrollX: 0,
          scrollY: 0,
          backgroundColor: "#ffffff",
          ignoreElements: (el) => this._ignoreNonPdfElement(el),
          onclone: (clonedDoc) => {
            clonedDoc.documentElement.classList.remove("dark");
            if (clonedDoc.body) {
              clonedDoc.body.classList.remove("dark");
              clonedDoc.body.style.background = "#ffffff";
              clonedDoc.body.style.backgroundImage = "none";
            }
            const container = clonedDoc.querySelector(".html2pdf__container");
            if (container) {
              container.style.left = "0px";
              container.style.right = "auto";
              container.style.top = "0px";
              container.style.margin = "0px";
            }
          }
        },
        jsPDF: { unit: "mm", format: [210, pdfHeightMm], orientation: "portrait" }
      };
      const seedHtml = '<div style="width:10px;height:10px;background:#ffffff;"></div>';
      const pdfDoc = await html2pdf().set(sheetOpt).from(seedHtml).toPdf().get("pdf");
      for (let i = 0; i < pagesHtml.length; i++) {
        if (onPageProgress) onPageProgress(i + 1, pagesHtml.length);
        await new Promise((resolve) => setTimeout(resolve, 0));
        const cleanPageHtml = pagesHtml[i].replace(/page-break-after:\s*always;\s*/gi, "").replace(/break-after:\s*page;\s*/gi, "").replace(/box-shadow:[^;"]+;?/gi, "").replace(/min-height:[^;"]+;?/gi, "");
        const canvas = await html2pdf().set(sheetOpt).from(cleanPageHtml).toCanvas().get("canvas");
        const imgData = canvas.toDataURL("image/jpeg", pdfProfile.quality);
        if (i > 0) {
          pdfDoc.addPage([210, pdfHeightMm], "portrait");
        }
        const pageW = 210;
        const maxPageH = pdfHeightMm - 2;
        const naturalH = canvas.height * pageW / canvas.width;
        if (naturalH > maxPageH) {
          const ratio = maxPageH / naturalH;
          const fitW = pageW * ratio;
          const offsetX = (pageW - fitW) / 2;
          pdfDoc.addImage(imgData, "JPEG", offsetX, 0, fitW, maxPageH, void 0, "FAST");
        } else {
          pdfDoc.addImage(imgData, "JPEG", 0, 0, pageW, naturalH, void 0, "FAST");
        }
      }
      pdfDoc.save(filename);
    } catch (err) {
      console.error("Gagal download PDF kartu tempel meja:", err);
      this.printDeskCards(list, options);
    } finally {
      window.scrollTo(prevScrollX, prevScrollY);
    }
  }
  async downloadDeskCardsPerClassSeparatePdfs(studentsList, options = {}, onProgress) {
    const list = Array.isArray(studentsList) && studentsList.length > 0 ? studentsList : this.students;
    if (list.length === 0) {
      alert("Belum ada data siswa untuk di-download kartu tempel mejanya.");
      return;
    }
    const grouped = /* @__PURE__ */ new Map();
    list.forEach((s) => {
      const cls = String(s.class || "Umum").trim() || "Umum";
      if (!grouped.has(cls)) grouped.set(cls, []);
      grouped.get(cls).push(s);
    });
    const sortedClasses = Array.from(grouped.keys()).sort((a, b) => this.compareClassNames(a, b));
    for (let i = 0; i < sortedClasses.length; i++) {
      const cls = sortedClasses[i];
      if (typeof onProgress === "function") {
        onProgress(i + 1, sortedClasses.length, cls);
      }
      await this.downloadDeskCardsPdf(grouped.get(cls), { ...options, classLabel: cls, groupByClass: false, groupByRoom: false });
      if (i < sortedClasses.length - 1) {
        await new Promise((resolve) => setTimeout(resolve, 450));
      }
    }
  }
  async downloadDeskCardsPerRoomSeparatePdfs(studentsList, options = {}, onProgress) {
    const list = Array.isArray(studentsList) && studentsList.length > 0 ? studentsList : this.students;
    if (list.length === 0) {
      alert("Belum ada data siswa untuk di-download kartu tempel mejanya.");
      return;
    }
    const grouped = /* @__PURE__ */ new Map();
    const displayMap = /* @__PURE__ */ new Map();
    list.forEach((s) => {
      const rm = normalizeExamRoomDisplay(s.examRoom) || "Belum_Diatur_Ruang";
      const k = normalizeExamRoomKey(rm) || rm;
      if (!grouped.has(k)) {
        grouped.set(k, []);
        displayMap.set(k, rm);
      }
      grouped.get(k).push(s);
    });
    const sortedKeys = Array.from(grouped.keys()).sort((a, b) => this.compareRoomNames(displayMap.get(a), displayMap.get(b)));
    for (let i = 0; i < sortedKeys.length; i++) {
      const key = sortedKeys[i];
      const disp = displayMap.get(key);
      if (typeof onProgress === "function") {
        onProgress(i + 1, sortedKeys.length, disp);
      }
      await this.downloadDeskCardsPdf(grouped.get(key), { ...options, roomLabel: disp, groupByClass: false, groupByRoom: false });
      if (i < sortedKeys.length - 1) {
        await new Promise((resolve) => setTimeout(resolve, 450));
      }
    }
  }
  async downloadDeskCardsDoc(studentsToPrint, options = {}) {
    const list = studentsToPrint || this.students;
    if (list.length === 0) {
      alert("Belum ada data siswa untuk di-download kartu tempel mejanya.");
      return;
    }
    const cfg = this.getSchoolConfig();
    const paperSize = String(options.paperSize || "F4").toUpperCase() === "A4" ? "A4" : "F4";
    const sizeCss = paperSize === "A4" ? "21.0cm 29.7cm" : "21.0cm 33.0cm";
    const bgCfg = this._resolveDeskCardBackgroundConfig(options);
    const bakedBgSrc = bgCfg.bgSrc ? await this._bakeFadedDeskCardWatermark(bgCfg.bgSrc, bgCfg.bgOpacity, bgCfg.bgStyle) : "";
    const pagesHtml = this.buildPaginatedDeskCardsPagesHtml(list, {
      ...options,
      paperSize,
      isWordDoc: true,
      bakedBgSrc
    }).map((pageHtml, idx) => {
      let cleaned = pageHtml.replace(/box-shadow:[^;"]+;?/gi, "").replace(/min-height:[^;"]+;?/gi, "").replace(/width:210mm;/gi, "width:100%;").replace(/margin:0 auto 14px auto;/gi, "margin:0;").replace(/padding:6mm 10mm;/gi, "padding:0;");
      if (idx > 0) {
        cleaned = `<div style="page-break-before:always; break-before:page;"></div>${cleaned}`;
      }
      return cleaned;
    }).join("");
    const wordHtml = `
      <html xmlns:o="urn:schemas-microsoft-com:office:office"
            xmlns:w="urn:schemas-microsoft-com:office:word"
            xmlns="http://www.w3.org/TR/REC-html40">
      <head>
        <meta charset="utf-8">
        <title>Kartu Peserta Ujian (Tempel Meja 7x4 cm)</title>
        <style>
          @page Section1 {
            size: ${sizeCss};
            mso-page-orientation: portrait;
            margin: 0.8cm 1.0cm 0.8cm 1.0cm;
          }
          div.Section1 { page: Section1; }
          body { font-family: Arial, Helvetica, sans-serif; color: #000000; background: #ffffff !important; margin: 0; padding: 0; }
        </style>
      </head>
      <body><div class="Section1">${pagesHtml}</div></body>
      </html>
    `;
    const schoolSlug = (cfg.schoolName || "SMPN2Pacet").replace(/\s+/g, "_");
    const classLabel = options && options.classLabel ? String(options.classLabel).trim() : "";
    const roomLabel = options && options.roomLabel ? String(options.roomLabel).trim() : "";
    const scopeSlug = roomLabel ? `Ruang_${roomLabel.replace(/[^a-zA-Z0-9_-]+/g, "_")}` : classLabel ? `Kelas_${classLabel.replace(/[^a-zA-Z0-9_-]+/g, "_")}` : "Semua_Peserta";
    const blob = new Blob(["\uFEFF", wordHtml], { type: "application/msword;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `Kartu_Tempel_Meja_7x4cm_${scopeSlug}_${schoolSlug}_${Date.now()}.doc`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1e3);
  }
  // ===================== KARTU PESERTA RESMI 16 x 21 CM (FULL EDIT & OTOMATIS PER RUANG) =====================
  getDefaultParticipantCardDaysTemplate() {
    return [
      {
        dayDate: "Senin, 07 Desember 2026",
        sessions: [
          { time: "07.30 \u2013 08.50", subject: "PAIBP", sigNo: "1." },
          { time: "09.15 \u2013 10.35", subject: "Bahasa Indonesia", sigNo: "2." }
        ]
      },
      {
        dayDate: "Selasa, 08 Desember 2026",
        sessions: [
          { time: "07.30 \u2013 08.50", subject: "PPKn / Pendidikan Pancasila", sigNo: "3." },
          { time: "09.15 \u2013 10.35", subject: "Matematika", sigNo: "4." }
        ]
      },
      {
        dayDate: "Rabu, 09 Desember 2026",
        sessions: [
          { time: "07.30 \u2013 08.50", subject: "Informatika", sigNo: "5." },
          { time: "09.15 \u2013 10.35", subject: "Ilmu Pengetahuan Sosial (IPS)", sigNo: "6." }
        ]
      },
      {
        dayDate: "Kamis, 10 Desember 2026",
        sessions: [
          { time: "07.30 \u2013 08.30", subject: "Prakarya / Seni Budaya", sigNo: "7." },
          { time: "08.45 \u2013 09.45", subject: "Bahasa Inggris", sigNo: "8." },
          { time: "10.00 \u2013 11.00", subject: "PJOK", sigNo: "9." }
        ]
      },
      {
        dayDate: "Jum'at, 11 Desember 2026",
        sessions: [
          { time: "07.30 \u2013 08.50", subject: "Ilmu Pengetahuan Alam (IPA)", sigNo: "10." },
          { time: "09.15 \u2013 10.35", subject: "Bahasa Sunda", sigNo: "11." }
        ]
      }
    ];
  }
  _cloneParticipantCardDays(days) {
    if (!Array.isArray(days)) return [];
    let autoSigCounter = 1;
    return days.filter((d) => d && typeof d === "object").map((d) => {
      const rawSessions = Array.isArray(d.sessions) ? d.sessions : [];
      const sessions = rawSessions.map((s) => {
        const sigVal = s && s.sigNo !== void 0 && s.sigNo !== null && String(s.sigNo).trim() !== "" ? String(s.sigNo).trim() : `${autoSigCounter}.`;
        autoSigCounter++;
        return {
          time: String(s && s.time || "").trim(),
          subject: String(s && s.subject || "").trim(),
          sigNo: sigVal
        };
      });
      if (sessions.length === 0) {
        sessions.push({ time: "07.30 \u2013 09.00", subject: "Mata Pelajaran", sigNo: `${autoSigCounter++}.` });
      }
      return {
        dayDate: String(d.dayDate || "").trim(),
        sessions
      };
    });
  }
  getDefaultParticipantCard16x21Format(schoolCfg = null) {
    let rawSaved = {};
    try {
      const saved = localStorage.getItem("cbt_school_config");
      if (saved) rawSaved = JSON.parse(saved) || {};
    } catch (e) {
    }
    const cfg = { ...this.getSchoolConfig(), ...rawSaved, ...schoolCfg || {} };
    const savedFmt = cfg.participantCard16x21Format && typeof cfg.participantCard16x21Format === "object" ? cfg.participantCard16x21Format : {};
    let examTitleFromCbt = "";
    try {
      const rawCbtCfg = localStorage.getItem("cbt_config");
      if (rawCbtCfg) {
        const parsedCbt = JSON.parse(rawCbtCfg);
        if (parsedCbt && parsedCbt.examTitle) examTitleFromCbt = String(parsedCbt.examTitle).trim();
      }
    } catch (e) {
    }
    const att = cfg.attendanceIdentity && typeof cfg.attendanceIdentity === "object" ? cfg.attendanceIdentity : {};
    const rawSub = String(cfg.schoolSubtitle || "PEMERINTAH KABUPATEN CIANJUR \u2014 DINAS PENDIDIKAN PEMUDA DAN OLAHRAGA").trim();
    const subParts = rawSub.split(/\s*[—–\-|\/]\s*/).map((p) => p.trim()).filter(Boolean);
    const defaultKop1 = (subParts[0] || "PEMERINTAH KABUPATEN CIANJUR").toUpperCase();
    const defaultKop2 = (subParts.slice(1).join(" - ") || (att.cityRegency ? "DINAS PENDIDIKAN PEMUDA DAN OLAHRAGA" : "DINAS PENDIDIKAN")).toUpperCase();
    const cityText = String(cfg.city || "Pacet").trim() || "Pacet";
    const monthYearText = (/* @__PURE__ */ new Date()).toLocaleDateString("id-ID", { month: "long", year: "numeric" });
    const defaultEmail = String(cfg.schoolAddress || "").toLowerCase().includes("cianjur") || String(cfg.schoolName || "").toLowerCase().includes("pacet") ? "e-mail : smpn2pacet.cianjur@gmail.com" : "";
    const defaultDays = this.getDefaultParticipantCardDaysTemplate();
    const mergedDays = Array.isArray(savedFmt.days) && savedFmt.days.length > 0 ? this._cloneParticipantCardDays(savedFmt.days) : defaultDays;
    return {
      layoutMode: ["2up_f4_land", "1up_16x21", "2up_a4_land"].includes(savedFmt.layoutMode) ? savedFmt.layoutMode : "2up_f4_land",
      kopLine1: savedFmt.kopLine1 !== void 0 ? String(savedFmt.kopLine1) : defaultKop1,
      kopLine2: savedFmt.kopLine2 !== void 0 ? String(savedFmt.kopLine2) : defaultKop2,
      kopSchoolName: savedFmt.kopSchoolName !== void 0 ? String(savedFmt.kopSchoolName) : String(cfg.schoolName || "SMP NEGERI 2 PACET").toUpperCase(),
      kopAddress: savedFmt.kopAddress !== void 0 ? String(savedFmt.kopAddress) : String(cfg.schoolAddress || "Jl. Pasir Sarongge Desa Ciputri Kecamatan Pacet Kabupaten Cianjur 43253"),
      kopEmail: savedFmt.kopEmail !== void 0 ? String(savedFmt.kopEmail) : defaultEmail,
      showLogos: savedFmt.showLogos !== void 0 ? Boolean(savedFmt.showLogos) : true,
      useCustomKopBanner: savedFmt.useCustomKopBanner !== void 0 ? Boolean(savedFmt.useCustomKopBanner) : false,
      customKopImage: savedFmt.customKopImage !== void 0 ? String(savedFmt.customKopImage || "") : "",
      cardHeading: savedFmt.cardHeading !== void 0 ? String(savedFmt.cardHeading) : "KARTU PESERTA",
      examTitle: savedFmt.examTitle !== void 0 ? String(savedFmt.examTitle) : att.examTitle || examTitleFromCbt || "ASESMEN SUMATIF AKHIR SEMESTER (ASAS)",
      academicYear: savedFmt.academicYear !== void 0 ? String(savedFmt.academicYear) : att.academicYear || "TAHUN PELAJARAN 2026/2027",
      biodataFillMode: savedFmt.biodataFillMode === "blank_dots" ? "blank_dots" : "auto",
      roomClassFormat: ["room_class", "room_seat_class", "class_room"].includes(savedFmt.roomClassFormat) ? savedFmt.roomClassFormat : "room_class",
      showPasswordRow: Boolean(savedFmt.showPasswordRow),
      showPhotoBox: Boolean(savedFmt.showPhotoBox),
      scheduleSourceMode: savedFmt.scheduleSourceMode === "auto_class" ? "auto_class" : "manual",
      days: mergedDays,
      signCityDate: savedFmt.signCityDate !== void 0 ? String(savedFmt.signCityDate) : `${cityText}, ${monthYearText}`,
      signerTitle: savedFmt.signerTitle !== void 0 ? String(savedFmt.signerTitle) : "Kepala Sekolah",
      headmasterName: savedFmt.headmasterName !== void 0 ? String(savedFmt.headmasterName) : String(cfg.headmasterName || "Drs. H. Mulyono, M.Pd."),
      headmasterNip: savedFmt.headmasterNip !== void 0 ? String(savedFmt.headmasterNip) : String(cfg.headmasterNip || "19680512 199403 1 004"),
      showCutLine: savedFmt.showCutLine !== void 0 ? Boolean(savedFmt.showCutLine) : true,
      separatePagePerRoom: savedFmt.separatePagePerRoom !== void 0 ? Boolean(savedFmt.separatePagePerRoom) : true
    };
  }
  _matchesParticipantScheduleClass(schedClassLevel, studentClass) {
    const rawSched = String(schedClassLevel || "").trim();
    const rawStudent = String(studentClass || "").trim();
    if (!rawSched || /^(semua|all|semua\s*kelas|umum)$/i.test(rawSched)) return true;
    if (!rawStudent) return true;
    if (typeof window !== "undefined" && window.examEngine && typeof window.examEngine.matchesClassLevel === "function") {
      return window.examEngine.matchesClassLevel(rawSched, rawStudent);
    }
    const g1 = rawSched.match(/\b([789]|VII|VIII|IX)\b/i);
    const g2 = rawStudent.match(/^([789])\b/i) || rawStudent.match(/\b([789])\b/);
    if (g1 && g2) {
      const roman = { VII: "7", VIII: "8", IX: "9" };
      const k1 = roman[g1[1].toUpperCase()] || g1[1];
      return k1 === g2[1];
    }
    return rawSched.toUpperCase() === rawStudent.toUpperCase();
  }
  pullParticipantCardDaysFromSchedules(targetClassLevel = null) {
    let allSchedules = [];
    if (typeof window !== "undefined" && window.cbtAdmin && Array.isArray(window.cbtAdmin.schedules)) {
      allSchedules = window.cbtAdmin.schedules;
    } else {
      try {
        const raw = localStorage.getItem("cbt_exam_schedules");
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) allSchedules = parsed;
        }
      } catch (e) {
      }
    }
    if (!Array.isArray(allSchedules) || allSchedules.length === 0) {
      return this.getDefaultParticipantCardDaysTemplate();
    }
    let filtered = allSchedules.filter((s) => s && (s.subject || s.day || s.dateFormatted));
    if (targetClassLevel && String(targetClassLevel).trim() !== "" && String(targetClassLevel).trim().toUpperCase() !== "ALL") {
      const clsMatched = filtered.filter((s) => this._matchesParticipantScheduleClass(s.classLevel, targetClassLevel));
      if (clsMatched.length > 0) filtered = clsMatched;
    }
    if (filtered.length === 0) {
      return this.getDefaultParticipantCardDaysTemplate();
    }
    const sorted = [...filtered].sort((a, b) => {
      const dA = String(a.dateIso || "").trim();
      const dB = String(b.dateIso || "").trim();
      if (dA && dB && dA !== dB) return dA.localeCompare(dB);
      const tA = String(a.timeRange || "").trim();
      const tB = String(b.timeRange || "").trim();
      return tA.localeCompare(tB);
    });
    const groups = /* @__PURE__ */ new Map();
    sorted.forEach((item) => {
      const dayPart = typeof window !== "undefined" && window.cbtAdmin && typeof window.cbtAdmin.resolveScheduleDayName === "function" ? window.cbtAdmin.resolveScheduleDayName(item) : String(item.day || "").trim();
      const datePart = String(item.dateFormatted || item.dateIso || "").trim();
      const dayLabel = dayPart && datePart ? `${dayPart}, ${datePart}` : dayPart || datePart || "Hari Ujian";
      const groupKey = `${String(item.dateIso || "").trim()}::${dayLabel.toLowerCase()}`;
      if (!groups.has(groupKey)) {
        groups.set(groupKey, { dayDate: dayLabel, sessions: [] });
      }
      const rawTime = String(item.timeRange || "07:30 - 09:00").trim().replace(/:/g, ".").replace(/\s*[-–—]\s*/g, " \u2013 ");
      const subj = String(item.subject || "Mata Pelajaran").trim();
      const clsTag = !targetClassLevel && item.classLevel && !/^(semua|all|semua\s*kelas)$/i.test(String(item.classLevel).trim()) ? ` (${String(item.classLevel).replace(/^Kelas\s+/i, "Kls ")})` : "";
      const bucket = groups.get(groupKey).sessions;
      const alreadySame = bucket.some((b) => b.time === rawTime && b.subject === `${subj}${clsTag}`);
      if (!alreadySame) {
        bucket.push({
          time: rawTime,
          subject: `${subj}${clsTag}`,
          sigNo: ""
        });
      }
    });
    let sigCounter = 1;
    const result = Array.from(groups.values()).map((grp) => ({
      dayDate: grp.dayDate,
      sessions: grp.sessions.map((sess) => ({
        ...sess,
        sigNo: `${sigCounter++}.`
      }))
    }));
    return result.length > 0 ? result : this.getDefaultParticipantCardDaysTemplate();
  }
  _formatParticipantCardRoomClassText(student, formatMode = "room_class", seatNumberInRoom = 1) {
    const rawRoom = normalizeExamRoomDisplay(student && student.examRoom);
    const roomLabel = rawRoom || "Ruang \u2014";
    const classLabel = String(student && student.class || "").trim() || "-";
    if (formatMode === "class_room") {
      return rawRoom ? `${classLabel} / ${roomLabel}` : classLabel;
    }
    if (formatMode === "room_seat_class") {
      return rawRoom ? `${roomLabel} (No. ${seatNumberInRoom}) / ${classLabel}` : `${classLabel} (No. ${seatNumberInRoom})`;
    }
    return rawRoom ? `${roomLabel} / ${classLabel}` : classLabel;
  }
  buildSingleParticipantCard16x21Html(student, formatCfg = null, layoutMode = "2up_f4_land", seatNumberInRoom = 1) {
    const fmt = formatCfg || this.getDefaultParticipantCard16x21Format();
    const schoolCfg = this.getSchoolConfig();
    const mode = ["2up_f4_land", "1up_16x21", "2up_a4_land"].includes(layoutMode) ? layoutMode : fmt.layoutMode || "2up_f4_land";
    let cardW = "15.8cm";
    let cardH = "20.7cm";
    let cardPad = "6.5mm 8mm";
    let isCompactA4 = false;
    if (mode === "1up_16x21") {
      cardW = "16.0cm";
      cardH = "21.0cm";
      cardPad = "7mm 8.5mm";
    } else if (mode === "2up_a4_land") {
      cardW = "14.2cm";
      cardH = "20.1cm";
      cardPad = "5.5mm 6.5mm";
      isCompactA4 = true;
    }
    let daysToRender = this._cloneParticipantCardDays(fmt.days);
    if (fmt.scheduleSourceMode === "auto_class") {
      daysToRender = this.pullParticipantCardDaysFromSchedules(student && student.class ? student.class : null);
    }
    if (!daysToRender || daysToRender.length === 0) {
      daysToRender = this.getDefaultParticipantCardDaysTemplate();
    }
    const totalWeightedLines = daysToRender.reduce((sum, d) => {
      const sessList = Array.isArray(d.sessions) && d.sessions.length > 0 ? d.sessions : [{ subject: "" }];
      const dayLines = sessList.reduce((acc, s) => {
        const len = String(s && s.subject || "").trim().length;
        return acc + (len > 28 ? 2 : 1);
      }, 0);
      return sum + Math.max(1.5, dayLines);
    }, 0);
    const isDenseSchedule = totalWeightedLines > 12;
    const isExtraDense = totalWeightedLines > 16;
    const kopBaseFont = isCompactA4 ? 9.2 : 10;
    const bodyBaseFont = isExtraDense ? isCompactA4 ? 7.8 : 8.4 : isDenseSchedule ? isCompactA4 ? 8.3 : 9 : isCompactA4 ? 8.9 : 9.6;
    const tableCellPad = isExtraDense ? "2.5px 4px" : isDenseSchedule ? "3px 4px" : isCompactA4 ? "3.5px 4.5px" : "4px 5px";
    const subCellPad = isExtraDense ? "2.5px 4px" : isDenseSchedule ? "3px 4px" : isCompactA4 ? "3.5px 4.5px" : "4px 5px";
    const sigSpacerH = isExtraDense ? "46px" : isDenseSchedule ? "56px" : isCompactA4 ? "56px" : "64px";
    const logoLeftSrc = schoolCfg.logoLeft || "";
    const logoRightSrc = schoolCfg.logoRight || "";
    const logoSizePx = isCompactA4 ? 42 : 48;
    const leftLogoCell = fmt.showLogos ? logoLeftSrc ? `<img src="${logoLeftSrc}" alt="Logo Kiri" style="width:${logoSizePx}px; height:${logoSizePx}px; object-fit:contain; display:block; margin:0 auto;">` : `<div style="width:${logoSizePx - 4}px; height:${logoSizePx - 4}px; border:1px solid #1e3a8a; border-radius:4px; background:#1e3a8a; color:#ffffff; font-weight:800; font-size:7px; line-height:${logoSizePx - 6}px; text-align:center; margin:0 auto;">DINAS</div>` : "";
    const rightLogoCell = fmt.showLogos ? logoRightSrc ? `<img src="${logoRightSrc}" alt="Logo Kanan" style="width:${logoSizePx}px; height:${logoSizePx}px; object-fit:contain; display:block; margin:0 auto;">` : `<div style="width:${logoSizePx - 4}px; height:${logoSizePx - 4}px; border:1px solid #047857; border-radius:50%; background:#059669; color:#ffffff; font-weight:800; font-size:7.5px; line-height:${logoSizePx - 6}px; text-align:center; margin:0 auto;">SMP</div>` : "";
    let kopHtml = "";
    if (fmt.useCustomKopBanner && fmt.customKopImage) {
      kopHtml = `
        <div style="border-bottom:3px double #000000; padding-bottom:3px; margin-bottom:6px; text-align:center;">
          <img src="${fmt.customKopImage}" alt="Kop Kartu" style="width:100%; max-height:2.35cm; object-fit:contain; display:block; margin:0 auto;">
        </div>
      `;
    } else {
      const line1Html = fmt.kopLine1 ? `<div style="font-size:${kopBaseFont}px; line-height:1.22; letter-spacing:0.2px;">${this.escapeHtml(fmt.kopLine1)}</div>` : "";
      const line2Html = fmt.kopLine2 ? `<div style="font-size:${kopBaseFont + 0.4}px; line-height:1.22; letter-spacing:0.15px;">${this.escapeHtml(fmt.kopLine2)}</div>` : "";
      const line3Html = fmt.kopSchoolName ? `<div style="font-size:${kopBaseFont + 2.4}px; font-weight:800; line-height:1.22; letter-spacing:0.3px;">${this.escapeHtml(fmt.kopSchoolName)}</div>` : "";
      const line4Html = fmt.kopAddress ? `<div style="font-size:${kopBaseFont - 1.7}px; line-height:1.25;">${this.escapeHtml(fmt.kopAddress)}</div>` : "";
      const line5Html = fmt.kopEmail ? `<div style="font-size:${kopBaseFont - 1.7}px; line-height:1.25;">${this.escapeHtml(fmt.kopEmail)}</div>` : "";
      kopHtml = `
        <table style="width:100%; border-collapse:collapse; border-bottom:3px double #000000; margin-bottom:6px; background:#ffffff !important;">
          <tr>
            ${fmt.showLogos ? `<td style="width:${logoSizePx + 8}px; vertical-align:middle; text-align:center; padding:0 4px 4px 0; border:none !important;">${leftLogoCell}</td>` : ""}
            <td style="vertical-align:middle; text-align:center; padding:0 2px 4px 2px; border:none !important; color:#000000 !important;">
              ${line1Html}${line2Html}${line3Html}${line4Html}${line5Html}
            </td>
            ${fmt.showLogos ? `<td style="width:${logoSizePx + 8}px; vertical-align:middle; text-align:center; padding:0 0 4px 4px; border:none !important;">${rightLogoCell}</td>` : ""}
          </tr>
        </table>
      `;
    }
    const titleFont = isCompactA4 ? 9.8 : 10.6;
    const titleBlockHtml = `
      <div style="text-align:center; font-weight:800; font-size:${titleFont}px; line-height:1.32; margin:5px 0 8px 0; color:#000000 !important;">
        ${fmt.cardHeading ? `<div>${this.escapeHtml(fmt.cardHeading)}</div>` : ""}
        ${fmt.examTitle ? `<div>${this.escapeHtml(fmt.examTitle)}</div>` : ""}
        ${fmt.kopSchoolName ? `<div>${this.escapeHtml(fmt.kopSchoolName)}</div>` : ""}
        ${fmt.academicYear ? `<div>${this.escapeHtml(fmt.academicYear)}</div>` : ""}
      </div>
    `;
    const useDots = fmt.biodataFillMode === "blank_dots";
    const dotsLine = "..................................................";
    const nameVal = useDots ? dotsLine : this.escapeHtml(student && student.name || "-");
    const nisnVal = useDots ? dotsLine : this.escapeHtml(student && (student.nisn || student.username) || "-");
    const roomClassVal = useDots ? dotsLine : this.escapeHtml(this._formatParticipantCardRoomClassText(student, fmt.roomClassFormat, seatNumberInRoom));
    const passwordVal = useDots ? "................" : this.escapeHtml(student && student.password || "123");
    const bioFont = isCompactA4 ? 9.2 : 10;
    const photoBoxHtml = fmt.showPhotoBox ? `<td style="width:2.35cm; vertical-align:top; text-align:right; padding:0 0 0 6px; border:none !important;">
          <div style="width:2.1cm; height:2.65cm; border:1px solid #000000; display:flex; align-items:center; justify-content:center; text-align:center; font-size:8px; color:#334155; margin-left:auto; box-sizing:border-box;">
            Pas Foto<br>2 &times; 3
          </div>
        </td>` : "";
    const biodataHtml = `
      <table style="width:100%; border-collapse:collapse; margin-bottom:8px; background:#ffffff !important;">
        <tr>
          <td style="vertical-align:top; padding:0; border:none !important;">
            <table style="width:100%; border-collapse:collapse; font-size:${bioFont}px; font-weight:700; line-height:1.42; color:#000000 !important;">
              <tr>
                <td style="width:26%; padding:1px 2px; vertical-align:top; white-space:nowrap; border:none !important;">NAMA</td>
                <td style="width:3%; padding:1px 2px; vertical-align:top; text-align:center; border:none !important;">:</td>
                <td style="padding:1px 2px; vertical-align:top; border:none !important; word-break:break-word;">${nameVal}</td>
              </tr>
              <tr>
                <td style="padding:1px 2px; vertical-align:top; white-space:nowrap; border:none !important;">NISN</td>
                <td style="padding:1px 2px; vertical-align:top; text-align:center; border:none !important;">:</td>
                <td style="padding:1px 2px; vertical-align:top; border:none !important;">${nisnVal}</td>
              </tr>
              <tr>
                <td style="padding:1px 2px; vertical-align:top; white-space:nowrap; border:none !important;">RUANG/KELAS</td>
                <td style="padding:1px 2px; vertical-align:top; text-align:center; border:none !important;">:</td>
                <td style="padding:1px 2px; vertical-align:top; border:none !important;">${roomClassVal}</td>
              </tr>
              ${fmt.showPasswordRow ? `
              <tr>
                <td style="padding:1px 2px; vertical-align:top; white-space:nowrap; border:none !important;">PASSWORD</td>
                <td style="padding:1px 2px; vertical-align:top; text-align:center; border:none !important;">:</td>
                <td style="padding:1px 2px; vertical-align:top; border:none !important; font-family:monospace;">${passwordVal}</td>
              </tr>` : ""}
            </table>
          </td>
          ${photoBoxHtml}
        </tr>
      </table>
    `;
    let fallbackCounter = 1;
    let bodyRowsHtml = "";
    daysToRender.forEach((dayItem, dayIdx) => {
      const sessions = Array.isArray(dayItem.sessions) && dayItem.sessions.length > 0 ? dayItem.sessions : [{ time: "-", subject: "-", sigNo: `${fallbackCounter}.` }];
      const timesCombinedHtml = sessions.map((s, sIdx) => `<div style="line-height:1.38; ${sIdx > 0 ? "margin-top:2px;" : ""} white-space:nowrap; color:#000000 !important;">${this.escapeHtml(s.time || "-")}</div>`).join("");
      const nestedSessionRows = sessions.map((sess, sIdx) => {
        const sigIndex = fallbackCounter++;
        const sigLabel = String(sess.sigNo || "").trim() || `${sigIndex}.`;
        const isEven = sigIndex % 2 === 0;
        const topBorderCss = sIdx > 0 ? "border-top:1px solid #000000;" : "border-top:none;";
        const sigLayoutHtml = `
          <table style="width:100%; border-collapse:collapse; table-layout:fixed; background:#ffffff !important;">
            <tbody>
              <tr style="background:#ffffff !important;">
                <td style="width:50%; border:none !important; padding:0 2px 0 0; text-align:left; vertical-align:middle; font-size:${bodyBaseFont}px; line-height:1.25; color:#000000 !important; background:#ffffff !important;">${!isEven ? this.escapeHtml(sigLabel) : "&nbsp;"}</td>
                <td style="width:50%; border:none !important; padding:0 0 0 2px; text-align:left; vertical-align:middle; font-size:${bodyBaseFont}px; line-height:1.25; color:#000000 !important; background:#ffffff !important;">${isEven ? this.escapeHtml(sigLabel) : "&nbsp;"}</td>
              </tr>
            </tbody>
          </table>
        `;
        return `
          <tr style="background:#ffffff !important;">
            <td style="width:59.615%; padding:${subCellPad}; ${topBorderCss} border-left:none; border-bottom:none; border-right:1px solid #000000; text-align:center; vertical-align:middle; font-size:${bodyBaseFont}px; line-height:1.25; word-break:break-word; color:#000000 !important; background:#ffffff !important;">${this.escapeHtml(sess.subject || "-")}</td>
            <td style="width:40.385%; padding:${subCellPad}; ${topBorderCss} border-left:none; border-bottom:none; border-right:none; text-align:left; vertical-align:middle; font-size:${bodyBaseFont}px; line-height:1.25; color:#000000 !important; background:#ffffff !important;">${sigLayoutHtml}</td>
          </tr>
        `;
      }).join("");
      bodyRowsHtml += `
        <tr style="background:#ffffff !important;">
          <td style="padding:${tableCellPad}; border:1px solid #000000; text-align:center; vertical-align:middle; font-size:${bodyBaseFont}px; line-height:1.25; color:#000000 !important; background:#ffffff !important;">${dayIdx + 1}</td>
          <td style="padding:${tableCellPad}; border:1px solid #000000; text-align:center; vertical-align:middle; font-size:${bodyBaseFont}px; line-height:1.25; word-break:break-word; color:#000000 !important; background:#ffffff !important;">${this.escapeHtml(dayItem.dayDate || "")}</td>
          <td style="padding:${tableCellPad}; border:1px solid #000000; text-align:center; vertical-align:middle; font-size:${bodyBaseFont}px; color:#000000 !important; background:#ffffff !important;">${timesCombinedHtml}</td>
          <td colspan="2" style="padding:0; border:1px solid #000000; vertical-align:top; background:#ffffff !important;">
            <table style="width:100%; height:100%; border-collapse:collapse; table-layout:fixed; background:#ffffff !important;">
              <colgroup>
                <col style="width:59.615%;">
                <col style="width:40.385%;">
              </colgroup>
              <tbody>
                ${nestedSessionRows}
              </tbody>
            </table>
          </td>
        </tr>
      `;
    });
    const scheduleTableHtml = `
      <table class="full-card-schedule-table" style="width:100%; border-collapse:collapse; border:1px solid #000000; background:#ffffff !important; color:#000000 !important; table-layout:fixed;">
        <colgroup>
          <col style="width:6%;">
          <col style="width:23.5%;">
          <col style="width:18.5%;">
          <col style="width:31%;">
          <col style="width:21%;">
        </colgroup>
        <thead>
          <tr style="background:#ffffff !important;">
            <th style="width:6%; padding:${tableCellPad}; border:1px solid #000000; text-align:center; font-weight:800; font-size:${bodyBaseFont}px; color:#000000 !important; background:#ffffff !important;">No.</th>
            <th style="width:23.5%; padding:${tableCellPad}; border:1px solid #000000; text-align:center; font-weight:800; font-size:${bodyBaseFont}px; color:#000000 !important; background:#ffffff !important;">Hari/ Tanggal</th>
            <th style="width:18.5%; padding:${tableCellPad}; border:1px solid #000000; text-align:center; font-weight:800; font-size:${bodyBaseFont}px; color:#000000 !important; background:#ffffff !important;">WAKTU</th>
            <th style="width:31%; padding:${tableCellPad}; border:1px solid #000000; text-align:center; font-weight:800; font-size:${bodyBaseFont}px; color:#000000 !important; background:#ffffff !important;">Mata Pelajaran</th>
            <th style="width:21%; padding:${tableCellPad}; border:1px solid #000000; text-align:center; font-weight:800; font-size:${bodyBaseFont}px; color:#000000 !important; background:#ffffff !important;">Tanda Tangan</th>
          </tr>
        </thead>
        <tbody>
          ${bodyRowsHtml}
        </tbody>
      </table>
    `;
    const rawNip = String(fmt.headmasterNip || "").trim();
    const nipDisplay = rawNip ? /^NIP\b/i.test(rawNip) ? rawNip : `NIP. ${rawNip}` : "";
    const signFont = 11;
    const hmSigSrc = this._sanitizeSignatureDataUrl(schoolCfg.headmasterSignature);
    const sigSpacerPx = parseInt(sigSpacerH, 10) || 56;
    const sigImgMaxPx = sigSpacerPx + 10;
    const hmSignSlotHtml = hmSigSrc ? `<div style="height:${sigSpacerH}; box-sizing:border-box; text-align:left; overflow:visible; position:relative;"><img src="${hmSigSrc}" alt="TTD Kepala Sekolah" data-sig-max-w="220" data-sig-max-h="${sigImgMaxPx}" style="max-height:${sigImgMaxPx}px; max-width:220px; width:auto; height:${sigImgMaxPx}px; object-fit:contain; object-position:left center; display:block; position:relative; top:-4px;"></div>` : `<div style="height:${sigSpacerH}; line-height:${sigSpacerH};">&nbsp;</div>`;
    const signBlockHtml = `
      <table style="width:100%; border-collapse:collapse; margin-top:${isExtraDense ? 7 : 11}px; background:#ffffff !important;">
        <tr>
          <td style="width:54%; border:none !important;"></td>
          <td style="width:46%; border:none !important; text-align:left; vertical-align:top; font-size:${signFont}px; line-height:1.35; color:#000000 !important;">
            <div>${this.escapeHtml(fmt.signCityDate || "")}</div>
            <div>${this.escapeHtml(fmt.signerTitle || "Kepala Sekolah")}</div>
            ${hmSignSlotHtml}
            <div style="font-weight:800;">${this.escapeHtml(fmt.headmasterName || "")}</div>
            ${nipDisplay ? `<div>${this.escapeHtml(nipDisplay)}</div>` : ""}
          </td>
        </tr>
      </table>
    `;
    return `
      <div class="full-card-16x21 cbt-light-paper" style="width:${cardW}; height:${cardH}; box-sizing:border-box; padding:${cardPad}; background:#ffffff !important; color:#000000 !important; font-family:Tahoma, Arial, Helvetica, sans-serif; overflow:hidden; position:relative;">
        ${kopHtml}
        ${titleBlockHtml}
        ${biodataHtml}
        ${scheduleTableHtml}
        ${signBlockHtml}
      </div>
    `;
  }
  buildPaginatedParticipantCards16x21PagesHtml(studentsList, formatCfg = null, options = {}) {
    const items = Array.isArray(studentsList) ? studentsList : [];
    const fmt = formatCfg || this.getDefaultParticipantCard16x21Format();
    const layoutMode = ["2up_f4_land", "1up_16x21", "2up_a4_land"].includes(options.layoutMode || fmt.layoutMode) ? options.layoutMode || fmt.layoutMode : "2up_f4_land";
    const separateByRoom = options.separatePagePerRoom !== void 0 ? Boolean(options.separatePagePerRoom) : Boolean(fmt.separatePagePerRoom);
    const showCutLine = options.showCutLine !== void 0 ? Boolean(options.showCutLine) : Boolean(fmt.showCutLine);
    const explicitRoom = options.roomLabel ? String(options.roomLabel).trim() : "";
    let sections = [];
    if (separateByRoom && !explicitRoom && items.length > 0) {
      const grouped = /* @__PURE__ */ new Map();
      const displayMap = /* @__PURE__ */ new Map();
      items.forEach((s) => {
        const rmDisp = normalizeExamRoomDisplay(s.examRoom) || "Belum Diatur Ruang";
        const rmKey = normalizeExamRoomKey(rmDisp) || rmDisp;
        if (!grouped.has(rmKey)) {
          grouped.set(rmKey, []);
          displayMap.set(rmKey, rmDisp);
        }
        grouped.get(rmKey).push(s);
      });
      const sortedKeys = Array.from(grouped.keys()).sort((a, b) => this.compareRoomNames(displayMap.get(a), displayMap.get(b)));
      sections = sortedKeys.map((k) => ({
        roomLabel: displayMap.get(k),
        students: this.sortRoomStudents(grouped.get(k))
      }));
    } else {
      sections = [{
        roomLabel: explicitRoom || "",
        students: this.sortRoomStudents(items)
      }];
    }
    const perPage = layoutMode === "1up_16x21" ? 1 : 2;
    const totalPagesAll = sections.reduce((sum, sec) => sum + Math.max(1, Math.ceil(sec.students.length / perPage)), 0);
    const pages = [];
    let globalPageIdx = 0;
    sections.forEach((sec) => {
      const secItems = sec.students;
      if (secItems.length === 0) return;
      const secPages = Math.ceil(secItems.length / perPage);
      for (let p = 0; p < secPages; p++) {
        const startIdx = p * perPage;
        const isLastPageOverall = globalPageIdx === totalPagesAll - 1;
        const breakStyle = !isLastPageOverall ? "page-break-after:always; break-after:page;" : "";
        if (layoutMode === "1up_16x21") {
          const cardHtml = this.buildSingleParticipantCard16x21Html(secItems[startIdx], fmt, layoutMode, startIdx + 1);
          pages.push(`
            <div class="cbt-full-cards-page-sheet full-card-sheet-1up cbt-light-paper" style="width:16.0cm; height:21.0cm; margin:0 auto 16px auto; background:#ffffff; color:#000000; box-shadow:0 4px 16px rgba(15,23,42,0.14); box-sizing:border-box; ${breakStyle}">
              ${cardHtml}
            </div>
          `);
        } else {
          const isA4 = layoutMode === "2up_a4_land";
          const sheetW = isA4 ? "297mm" : "330mm";
          const sheetH = isA4 ? "210mm" : "215mm";
          const cellW = isA4 ? "14.2cm" : "15.8cm";
          const cellH = isA4 ? "20.1cm" : "20.7cm";
          const gutterW = isA4 ? "4mm" : "6mm";
          const leftCard = this.buildSingleParticipantCard16x21Html(secItems[startIdx], fmt, layoutMode, startIdx + 1);
          const rightCard = secItems[startIdx + 1] ? this.buildSingleParticipantCard16x21Html(secItems[startIdx + 1], fmt, layoutMode, startIdx + 2) : `<div style="width:${cellW}; height:${cellH}; box-sizing:border-box;"></div>`;
          const cutLineBorder = showCutLine ? "border-left:1.5px dashed #334155;" : "";
          pages.push(`
            <div class="cbt-full-cards-page-sheet full-card-sheet-${isA4 ? "a4land" : "f4land"} cbt-light-paper" style="width:${sheetW}; min-height:${sheetH}; padding:2.5mm 3mm; margin:0 auto 16px auto; background:#ffffff; color:#000000; box-shadow:0 4px 16px rgba(15,23,42,0.14); box-sizing:border-box; ${breakStyle}">
              <table style="margin:0 auto; border-collapse:collapse; table-layout:fixed; width:auto; background:#ffffff !important;">
                <tr>
                  <td style="width:${cellW}; padding:0; vertical-align:top; border:none !important;">${leftCard}</td>
                  <td style="width:${gutterW}; padding:0; vertical-align:stretch; border:none !important;">
                    <div style="width:50%; margin-left:50%; height:${cellH}; ${cutLineBorder}"></div>
                  </td>
                  <td style="width:${cellW}; padding:0; vertical-align:top; border:none !important;">${rightCard}</td>
                </tr>
              </table>
            </div>
          `);
        }
        globalPageIdx++;
      }
    });
    return pages;
  }
  printParticipantCards16x21(studentsToPrint, formatCfg = null, options = {}) {
    const printArea = document.getElementById("printableCardsArea");
    if (!printArea) return;
    const list = Array.isArray(studentsToPrint) && studentsToPrint.length > 0 ? studentsToPrint : this.students;
    if (!list || list.length === 0) {
      alert("Belum ada data siswa untuk dicetak kartu pesertanya.");
      return;
    }
    const fmt = formatCfg || this.getDefaultParticipantCard16x21Format();
    const layoutMode = ["2up_f4_land", "1up_16x21", "2up_a4_land"].includes(options.layoutMode || fmt.layoutMode) ? options.layoutMode || fmt.layoutMode : "2up_f4_land";
    const pagesHtml = this.buildPaginatedParticipantCards16x21PagesHtml(list, fmt, { ...options, layoutMode });
    printArea.innerHTML = pagesHtml.join("");
    printArea.classList.remove("desk-paper-a4", "desk-paper-f4", "full-card-2up_f4_land", "full-card-1up_16x21", "full-card-2up_a4_land");
    printArea.classList.add(`full-card-${layoutMode}`);
    document.body.classList.add("printing-cards");
    printArea.classList.remove("hidden");
    const cleanup = () => {
      document.body.classList.remove("printing-cards");
      printArea.classList.remove("full-card-2up_f4_land", "full-card-1up_16x21", "full-card-2up_a4_land");
      printArea.classList.add("hidden");
    };
    const onAfterPrint = () => {
      window.removeEventListener("afterprint", onAfterPrint);
      cleanup();
    };
    window.addEventListener("afterprint", onAfterPrint);
    setTimeout(() => {
      window.print();
      setTimeout(() => {
        window.removeEventListener("afterprint", onAfterPrint);
        cleanup();
      }, 1500);
    }, 250);
  }
  async downloadParticipantCards16x21Pdf(studentsToPrint, formatCfg = null, options = {}) {
    const list = Array.isArray(studentsToPrint) && studentsToPrint.length > 0 ? studentsToPrint : this.students;
    if (!list || list.length === 0) {
      alert("Belum ada data siswa untuk di-download PDF kartu pesertanya.");
      return;
    }
    const fmt = formatCfg || this.getDefaultParticipantCard16x21Format();
    const layoutMode = ["2up_f4_land", "1up_16x21", "2up_a4_land"].includes(options.layoutMode || fmt.layoutMode) ? options.layoutMode || fmt.layoutMode : "2up_f4_land";
    if (typeof html2pdf === "undefined" && typeof window !== "undefined" && typeof window.cbtEnsureLib === "function") {
      await window.cbtEnsureLib("html2pdf").catch(() => null);
    }
    if (typeof html2pdf === "undefined") {
      this.printParticipantCards16x21(list, fmt, { ...options, layoutMode });
      return;
    }
    const schoolCfg = this.getSchoolConfig();
    const isOneUp = layoutMode === "1up_16x21";
    const isA4 = layoutMode === "2up_a4_land";
    const pdfW = isOneUp ? 160 : isA4 ? 297 : 330;
    const pdfH = isOneUp ? 210 : isA4 ? 210 : 215;
    const pdfOrientation = isOneUp ? "portrait" : "landscape";
    const pagesHtml = this.buildPaginatedParticipantCards16x21PagesHtml(list, fmt, { ...options, layoutMode });
    const pdfProfile = this._getBulkPdfRenderProfile(pagesHtml.length);
    const onPageProgress = typeof options.onPageProgress === "function" ? options.onPageProgress : null;
    const schoolSlug = (schoolCfg.schoolName || "SMPN2Pacet").replace(/\s+/g, "_");
    const roomLabel = options && options.roomLabel ? String(options.roomLabel).trim() : "";
    const scopeSlug = roomLabel ? `Ruang_${roomLabel.replace(/[^a-zA-Z0-9_-]+/g, "_")}` : "Semua_Ruang";
    const filename = `Kartu_Peserta_16x21cm_${scopeSlug}_${schoolSlug}_${Date.now()}.pdf`;
    const prevScrollX = window.scrollX || window.pageXOffset || 0;
    const prevScrollY = window.scrollY || window.pageYOffset || 0;
    try {
      const sheetOpt = {
        margin: [0, 0, 0, 0],
        filename,
        image: { type: "jpeg", quality: pdfProfile.quality },
        html2canvas: {
          scale: pdfProfile.scale,
          useCORS: true,
          logging: false,
          scrollX: 0,
          scrollY: 0,
          backgroundColor: "#ffffff",
          ignoreElements: (el) => this._ignoreNonPdfElement(el),
          onclone: (clonedDoc) => {
            clonedDoc.documentElement.classList.remove("dark");
            if (clonedDoc.body) {
              clonedDoc.body.classList.remove("dark");
              clonedDoc.body.style.background = "#ffffff";
              clonedDoc.body.style.backgroundImage = "none";
            }
            const resetStyle = clonedDoc.createElement("style");
            resetStyle.textContent = `
              .full-card-16x21, .full-card-16x21 div, .full-card-16x21 table,
              .full-card-16x21 thead, .full-card-16x21 tbody, .full-card-16x21 tr,
              .full-card-16x21 th, .full-card-16x21 td {
                background: #ffffff !important;
                background-color: #ffffff !important;
                color: #000000 !important;
              }
              .full-card-16x21 * {
                box-sizing: border-box !important;
              }
            `;
            if (clonedDoc.head) clonedDoc.head.appendChild(resetStyle);
            clonedDoc.querySelectorAll('img[alt="TTD Kepala Sekolah"]').forEach((img) => {
              const maxW = parseFloat(img.getAttribute("data-sig-max-w") || "220") || 220;
              const maxH = parseFloat(img.getAttribute("data-sig-max-h") || "66") || 66;
              const natW = img.naturalWidth || 0;
              const natH = img.naturalHeight || 0;
              if (natW > 0 && natH > 0) {
                const ratio = Math.min(maxW / natW, maxH / natH);
                const targetW = Math.max(1, Math.round(natW * ratio));
                const targetH = Math.max(1, Math.round(natH * ratio));
                img.setAttribute("width", String(targetW));
                img.setAttribute("height", String(targetH));
                img.style.width = `${targetW}px`;
                img.style.height = `${targetH}px`;
                img.style.maxWidth = `${targetW}px`;
                img.style.maxHeight = `${targetH}px`;
                img.style.objectFit = "fill";
              }
            });
            const container = clonedDoc.querySelector(".html2pdf__container");
            if (container) {
              container.style.left = "0px";
              container.style.right = "auto";
              container.style.top = "0px";
              container.style.margin = "0px";
            }
          }
        },
        jsPDF: { unit: "mm", format: [pdfW, pdfH], orientation: pdfOrientation }
      };
      const seedHtml = '<div style="width:10px;height:10px;background:#ffffff;"></div>';
      const pdfDoc = await html2pdf().set(sheetOpt).from(seedHtml).toPdf().get("pdf");
      for (let i = 0; i < pagesHtml.length; i++) {
        if (onPageProgress) onPageProgress(i + 1, pagesHtml.length);
        await new Promise((resolve) => setTimeout(resolve, 0));
        const cleanPageHtml = pagesHtml[i].replace(/page-break-after:\s*always;\s*/gi, "").replace(/break-after:\s*page;\s*/gi, "").replace(/box-shadow:[^;"]+;?/gi, "").replace(/min-height:[^;"]+;?/gi, "");
        const canvas = await html2pdf().set(sheetOpt).from(cleanPageHtml).toCanvas().get("canvas");
        const imgData = canvas.toDataURL("image/jpeg", pdfProfile.quality);
        if (i > 0) {
          pdfDoc.addPage([pdfW, pdfH], pdfOrientation);
        }
        const maxPageH = pdfH;
        const naturalH = canvas.height * pdfW / canvas.width;
        if (naturalH > maxPageH) {
          const ratio = maxPageH / naturalH;
          const fitW = pdfW * ratio;
          const offsetX = (pdfW - fitW) / 2;
          pdfDoc.addImage(imgData, "JPEG", offsetX, 0, fitW, maxPageH, void 0, "FAST");
        } else {
          const offsetY = isOneUp ? 0 : Math.max(0, (pdfH - naturalH) / 2);
          pdfDoc.addImage(imgData, "JPEG", 0, offsetY, pdfW, naturalH, void 0, "FAST");
        }
      }
      pdfDoc.save(filename);
    } catch (err) {
      console.error("Gagal download PDF kartu peserta 16x21 cm:", err);
      this.printParticipantCards16x21(list, fmt, { ...options, layoutMode });
    } finally {
      window.scrollTo(prevScrollX, prevScrollY);
    }
  }
  async downloadParticipantCards16x21PerRoomSeparatePdfs(studentsList, formatCfg = null, options = {}, onProgress) {
    const list = Array.isArray(studentsList) && studentsList.length > 0 ? studentsList : this.students;
    if (!list || list.length === 0) {
      alert("Belum ada data siswa untuk di-download PDF kartu pesertanya.");
      return;
    }
    const grouped = /* @__PURE__ */ new Map();
    const displayMap = /* @__PURE__ */ new Map();
    list.forEach((s) => {
      const rm = normalizeExamRoomDisplay(s.examRoom) || "Belum_Diatur_Ruang";
      const k = normalizeExamRoomKey(rm) || rm;
      if (!grouped.has(k)) {
        grouped.set(k, []);
        displayMap.set(k, rm);
      }
      grouped.get(k).push(s);
    });
    const sortedKeys = Array.from(grouped.keys()).sort((a, b) => this.compareRoomNames(displayMap.get(a), displayMap.get(b)));
    for (let i = 0; i < sortedKeys.length; i++) {
      const key = sortedKeys[i];
      const disp = displayMap.get(key);
      if (typeof onProgress === "function") {
        onProgress(i + 1, sortedKeys.length, disp);
      }
      await this.downloadParticipantCards16x21Pdf(
        this.sortRoomStudents(grouped.get(key)),
        formatCfg,
        {
          ...options,
          roomLabel: disp,
          separatePagePerRoom: false,
          onPageProgress: (pageDone, pageTotal) => {
            if (typeof onProgress === "function") {
              onProgress(i + 1, sortedKeys.length, disp, pageDone, pageTotal);
            }
          }
        }
      );
      if (i < sortedKeys.length - 1) {
        await new Promise((resolve) => setTimeout(resolve, 450));
      }
    }
  }
  downloadParticipantCards16x21Doc(studentsToPrint, formatCfg = null, options = {}) {
    const list = Array.isArray(studentsToPrint) && studentsToPrint.length > 0 ? studentsToPrint : this.students;
    if (!list || list.length === 0) {
      alert("Belum ada data siswa untuk di-download file Word kartu pesertanya.");
      return;
    }
    const fmt = formatCfg || this.getDefaultParticipantCard16x21Format();
    const layoutMode = ["2up_f4_land", "1up_16x21", "2up_a4_land"].includes(options.layoutMode || fmt.layoutMode) ? options.layoutMode || fmt.layoutMode : "2up_f4_land";
    const isOneUp = layoutMode === "1up_16x21";
    const isA4 = layoutMode === "2up_a4_land";
    const pageSizeCss = isOneUp ? "16.0cm 21.0cm" : isA4 ? "29.7cm 21.0cm" : "33.0cm 21.5cm";
    const pageOrientCss = isOneUp ? "portrait" : "landscape";
    const marginCss = isOneUp ? "0cm 0cm 0cm 0cm" : "0.25cm 0.3cm 0.25cm 0.3cm";
    const pagesHtml = this.buildPaginatedParticipantCards16x21PagesHtml(list, fmt, { ...options, layoutMode }).map((pageHtml, idx) => {
      let cleaned = pageHtml.replace(/box-shadow:[^;"]+;?/gi, "").replace(/min-height:[^;"]+;?/gi, "").replace(/margin:0 auto 16px auto;/gi, "margin:0;").replace(/page-break-after:\s*always;\s*/gi, "").replace(/break-after:\s*page;\s*/gi, "");
      if (idx > 0) {
        cleaned = `<br clear="all" style="page-break-before:always; break-before:page;">${cleaned}`;
      }
      return cleaned;
    }).join("");
    const wordHtml = `
      <html xmlns:o="urn:schemas-microsoft-com:office:office"
            xmlns:w="urn:schemas-microsoft-com:office:word"
            xmlns="http://www.w3.org/TR/REC-html40">
      <head>
        <meta charset="utf-8">
        <title>Kartu Peserta Ujian 16 x 21 cm</title>
        <style>
          @page Section1 {
            size: ${pageSizeCss};
            mso-page-orientation: ${pageOrientCss};
            margin: ${marginCss};
          }
          div.Section1 { page: Section1; }
          body { font-family: Tahoma, Arial, Helvetica, sans-serif; color: #000000; background: #ffffff !important; margin: 0; padding: 0; }
        </style>
      </head>
      <body><div class="Section1">${pagesHtml}</div></body>
      </html>
    `;
    const schoolCfg = this.getSchoolConfig();
    const schoolSlug = (schoolCfg.schoolName || "SMPN2Pacet").replace(/\s+/g, "_");
    const roomLabel = options && options.roomLabel ? String(options.roomLabel).trim() : "";
    const scopeSlug = roomLabel ? `Ruang_${roomLabel.replace(/[^a-zA-Z0-9_-]+/g, "_")}` : "Semua_Ruang";
    const blob = new Blob(["\uFEFF", wordHtml], { type: "application/msword;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `Kartu_Peserta_16x21cm_${scopeSlug}_${schoolSlug}_${Date.now()}.doc`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1e3);
  }
}
if (typeof window !== "undefined") {
  window.studentManager = new StudentManager();
}
