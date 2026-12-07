// Supabase Cloud Client & Real-Time Sync Manager
// Menyinkronkan Hasil Ujian, Pengaturan/Token, Jadwal, Bank Soal, Data Siswa & Guru lintas perangkat (Laptop & HP)

const LEGACY_DIRECT_SUPABASE_URL = "https://ibmsfedjcathditbedpt.supabase.co";
const LEGACY_CLOUDFLARE_PROXY_URL = "https://cbt-supabase-proxy.febrebellion-92.workers.dev";
function resolveDefaultCloudProxyUrl() {
  if (
    typeof window !== 'undefined' &&
    window.location &&
    /^https?:\/\//i.test(window.location.origin || '')
  ) {
    return `${String(window.location.origin).replace(/\/+$/, '')}/api/supabase-proxy`;
  }
  return "https://smpn2pacet.my.id/api/supabase-proxy";
}
const DEFAULT_SUPABASE_CONFIG = {
  supabaseUrl: resolveDefaultCloudProxyUrl(),
  supabaseKey: "sb_publishable_k_36nCyvisFcxpAN6okLHg_7076YXri",
  fallbackUrl: "",
  enabled: true
};

class SupabaseSyncManager {
  constructor() {
    this.config = this.loadConfig();
    this.client = null;
    this.isConnected = false;
    this.stateTableMissing = false;
    this.sessionTableMissing = false;
    this.questionTableMissing = false;
    this.securityRpcMissing = false;
    this.tokenRpcMissing = false;
    this.PUBLIC_STATE_KEYS = ['cbt_config', 'cbt_school_config', 'cbt_exam_schedules', 'cbt_questions_migrated_v1'];
    this.pendingQuestionsStorageKey = 'cbt_pending_question_sync';
    this.pendingQuestionIdsStorageKey = 'cbt_pending_question_ids_v1';
    this.localAuthoritativeQuestionsKey = 'cbt_questions_local_authoritative';
    this.questionsMigrationStorageKey = 'cbt_questions_migrated_v1';
    this._migrationPromise = null;
    this._flushPromise = null;
    this.inflightUpserts = new Map();
    this.inflightDeletes = new Set();
    this._lastQuestionsRemoteStamp = '';
    this._lastCloudResultsStamp = '';
    this._hasAutoRepairedMislabeledResults = false;
    this._memoryCloudResults = null;
    this._resultsIdbHydratePromise = null;
    this._lastSessionsCache = { at: 0, res: null };
    this._fetchSessionsPromise = null;
    this._inflightSessionHeartbeats = new Map();
    this._recentlyRemovedSessionKeys = new Map();
    this._proxyBypassUntil = 0;
    this._failoverRoute = null;
    this._inMemoryAuthToken = '';
    this._realtimeEventSource = null;
    this.initClient();
    if (typeof indexedDB !== 'undefined') {
      this.hydrateCachedCloudResults().catch(() => {});
    }
  }

  setInMemoryAuthToken(token) {
    this._inMemoryAuthToken = String(token || '').trim();
  }

  getInMemoryAuthToken() {
    return this._inMemoryAuthToken || '';
  }

  async fetchAuthMe() {
    if (!this.isProxyUrl()) return { authenticated: false, role: null, actor: null };
    const proxyUrl = this._normalizeUrl(this.config?.supabaseUrl);
    if (!proxyUrl) return { authenticated: false, role: null, actor: null };
    try {
      const headers = {};
      if (this._inMemoryAuthToken) headers['x-cbt-session'] = this._inMemoryAuthToken;
      const resp = await fetch(`${proxyUrl}/__cbt-auth-me`, {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
        headers
      });
      if (!resp.ok) return { authenticated: false, role: null, actor: null };
      const data = await resp.json();
      return (data && typeof data === 'object') ? data : { authenticated: false, role: null, actor: null };
    } catch (e) {
      return { authenticated: false, role: null, actor: null };
    }
  }

  async logoutServerSession() {
    this._inMemoryAuthToken = '';
    this.unsubscribeRealtimeNotifications();
    if (!this.isProxyUrl()) return { ok: true };
    const proxyUrl = this._normalizeUrl(this.config?.supabaseUrl);
    if (!proxyUrl) return { ok: true };
    try {
      await fetch(`${proxyUrl}/__cbt-auth-logout`, {
        method: 'POST',
        credentials: 'include',
        cache: 'no-store'
      });
    } catch (e) {}
    return { ok: true };
  }

  _normalizeUrl(rawUrl) {
    return String(rawUrl || '').trim().replace(/\/+$/, '');
  }

  _isDeprecatedLegacyUrl(rawUrl) {
    const low = String(rawUrl || '').trim().toLowerCase();
    if (!low) return false;
    const curHost = (typeof window !== 'undefined' && window.location && window.location.hostname)
      ? String(window.location.hostname).trim().toLowerCase()
      : '';
    const isLegacyVercelUrl = low.includes('.vercel.app') && (!curHost || !curHost.endsWith('.vercel.app'));
    return (
      low.includes('.supabase.co') ||
      low.includes('.supabase.in') ||
      low.includes('workers.dev') ||
      low.includes('.hf.space') ||
      isLegacyVercelUrl ||
      low === LEGACY_DIRECT_SUPABASE_URL.toLowerCase() ||
      low === LEGACY_CLOUDFLARE_PROXY_URL.toLowerCase()
    );
  }

  _coerceCloudEndpointUrl(rawUrl) {
    const clean = this._normalizeUrl(rawUrl);
    if (!clean) return { url: '', isRawPgUri: false, normalizedFromBareOrigin: false, migratedFromLegacy: false };
    if (/^postgres(ql)?:\/\//i.test(clean)) {
      return { url: clean, isRawPgUri: true, normalizedFromBareOrigin: false, migratedFromLegacy: false };
    }
    if (this._isDeprecatedLegacyUrl(clean)) {
      return {
        url: resolveDefaultCloudProxyUrl(),
        isRawPgUri: false,
        normalizedFromBareOrigin: false,
        migratedFromLegacy: true
      };
    }
    try {
      const u = new URL(clean);
      const pathClean = String(u.pathname || '/').replace(/\/+$/, '');
      const curOrigin = (typeof window !== 'undefined' && window.location && window.location.origin)
        ? String(window.location.origin).replace(/\/+$/, '').toLowerCase()
        : '';
      const isBareRoot = pathClean === '';
      const isSameOrigin = Boolean(curOrigin && u.origin.toLowerCase() === curOrigin);
      const isVercelHost = /\.vercel\.app$/i.test(u.hostname);
      if (isBareRoot && (isSameOrigin || isVercelHost)) {
        return {
          url: `${u.origin}/api/supabase-proxy`,
          isRawPgUri: false,
          normalizedFromBareOrigin: true,
          migratedFromLegacy: false
        };
      }
    } catch (e) {}
    return { url: clean, isRawPgUri: false, normalizedFromBareOrigin: false, migratedFromLegacy: false };
  }

  loadConfig() {
    const saved = localStorage.getItem('cbt_supabase_config');
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (parsed && parsed.supabaseUrl && parsed.supabaseKey) {
          const coerced = this._coerceCloudEndpointUrl(parsed.supabaseUrl);
          const cleanUrl = coerced.isRawPgUri ? resolveDefaultCloudProxyUrl() : coerced.url;
          let cleanFallback = this._normalizeUrl(parsed.fallbackUrl);
          const hadDeprecatedFallback = Boolean(cleanFallback && this._isDeprecatedLegacyUrl(cleanFallback));
          if (hadDeprecatedFallback) {
            cleanFallback = '';
          }
          if (coerced.isRawPgUri || coerced.normalizedFromBareOrigin || coerced.migratedFromLegacy || hadDeprecatedFallback) {
            const fixed = { ...parsed, supabaseUrl: cleanUrl, fallbackUrl: cleanFallback };
            try {
              localStorage.setItem('cbt_supabase_config', JSON.stringify(fixed));
            } catch (e) {}
            return fixed;
          }
          return { ...parsed, supabaseUrl: cleanUrl, fallbackUrl: cleanFallback };
        }
      } catch (e) {
        console.error("Gagal load konfigurasi cloud:", e);
      }
    }
    const defaults = { ...DEFAULT_SUPABASE_CONFIG };
    try {
      localStorage.setItem('cbt_supabase_config', JSON.stringify(defaults));
    } catch (e) {}
    return defaults;
  }

  isCloudConfigured() {
    return Boolean(this.config && this.config.supabaseUrl && this.config.supabaseKey && this.isConnected);
  }

  isProxyUrl(customUrl = null) {
    const raw = String(customUrl || this.config?.supabaseUrl || '').trim().toLowerCase();
    if (!raw) return false;
    return !raw.includes('.supabase.co') && !raw.includes('.supabase.in');
  }

  getConfig() {
    return this.config || { ...DEFAULT_SUPABASE_CONFIG };
  }

  saveConfig(urlOrConfig, key, fallbackUrl) {
    if (typeof urlOrConfig === 'string') {
      const coerced = this._coerceCloudEndpointUrl(urlOrConfig);
      if (coerced.isRawPgUri) {
        return false;
      }
      const cleanUrl = coerced.url || resolveDefaultCloudProxyUrl();
      const cleanKey = (key || '').trim() || DEFAULT_SUPABASE_CONFIG.supabaseKey;
      let cleanFallback = fallbackUrl !== undefined
        ? this._normalizeUrl(fallbackUrl)
        : this._normalizeUrl(this.config?.fallbackUrl);
      if (this._isDeprecatedLegacyUrl(cleanFallback)) {
        cleanFallback = '';
      }
      this.config = {
        ...this.config,
        supabaseUrl: cleanUrl,
        supabaseKey: cleanKey,
        fallbackUrl: cleanFallback,
        enabled: Boolean(cleanUrl && cleanKey)
      };
    } else if (typeof urlOrConfig === 'object' && urlOrConfig !== null) {
      const coerced = urlOrConfig.supabaseUrl !== undefined
        ? this._coerceCloudEndpointUrl(urlOrConfig.supabaseUrl)
        : this._coerceCloudEndpointUrl(this.config?.supabaseUrl);
      if (coerced.isRawPgUri) {
        return false;
      }
      const nextUrl = coerced.url || resolveDefaultCloudProxyUrl();
      const nextKey = urlOrConfig.supabaseKey !== undefined
        ? (String(urlOrConfig.supabaseKey || '').trim() || DEFAULT_SUPABASE_CONFIG.supabaseKey)
        : (this.config?.supabaseKey || DEFAULT_SUPABASE_CONFIG.supabaseKey);
      let nextFallback = urlOrConfig.fallbackUrl !== undefined
        ? this._normalizeUrl(urlOrConfig.fallbackUrl)
        : this._normalizeUrl(this.config?.fallbackUrl);
      if (this._isDeprecatedLegacyUrl(nextFallback)) {
        nextFallback = '';
      }
      this.config = {
        ...this.config,
        ...urlOrConfig,
        supabaseUrl: nextUrl,
        supabaseKey: nextKey,
        fallbackUrl: nextFallback
      };
    }
    this.stateTableMissing = false;
    this.sessionTableMissing = false;
    this.questionTableMissing = false;
    this.securityRpcMissing = false;
    this.lastCloudRestrictionMessage = '';
    this._proxyBypassUntil = 0;
    this._failoverRoute = null;
    this._migrationPromise = null;
    this._flushPromise = null;
    localStorage.setItem('cbt_supabase_config', JSON.stringify(this.config));
    this.initClient();
    return true;
  }

  isMissingRpcError(error) {
    if (!error) return false;
    const msg = String(error.message || '').toLowerCase();
    return (
      error.code === 'PGRST202' ||
      error.code === '42883' ||
      error.status === 404 ||
      msg.includes('could not find the function') ||
      msg.includes('function public.cbt_') ||
      (msg.includes('does not exist') && msg.includes('function'))
    );
  }

  getPrivilegedCredentials() {
    if (
      typeof window !== 'undefined' &&
      window.cbtAdmin &&
      window.cbtAdmin.isAuthenticated &&
      typeof window.cbtAdmin.getAuthRpcCredentials === 'function'
    ) {
      return window.cbtAdmin.getAuthRpcCredentials();
    }
    return null;
  }

  stripQuestionKeys(q) {
    if (!q || typeof q !== 'object') return q;
    const clone = { ...q };
    delete clone.correctAnswer;
    if (Array.isArray(clone.statements)) {
      clone.statements = clone.statements.map(s => ({
        id: s && s.id !== undefined ? s.id : '',
        text: s && s.text !== undefined ? s.text : ''
      }));
    }
    return clone;
  }

  isNetworkLikeError(errorOrMsg) {
    if (!errorOrMsg) return false;
    const status = Number(errorOrMsg.status || errorOrMsg.statusCode || 0);
    if (status >= 500 || status === 429 || status === 408 || status === 0 && errorOrMsg.name === 'TypeError') {
      return true;
    }
    const msg = String(errorOrMsg.message || errorOrMsg || '').toLowerCase();
    return (
      msg.includes('failed to fetch') ||
      msg.includes('networkerror') ||
      msg.includes('network error') ||
      msg.includes('load failed') ||
      msg.includes('timeout') ||
      msg.includes('timed out') ||
      msg.includes('abort') ||
      msg.includes('unexpected token <') ||
      msg.includes('502') ||
      msg.includes('503') ||
      msg.includes('504') ||
      msg.includes('too many requests') ||
      msg.includes('connection')
    );
  }

  isCloudRestrictionError(errorOrMsg) {
    if (!errorOrMsg) return false;
    const status = Number(errorOrMsg.status || errorOrMsg.statusCode || 0);
    if (status === 402) return true;
    const msg = String(errorOrMsg.message || errorOrMsg || '').toLowerCase();
    return (
      msg.includes('exceed_egress_quota') ||
      msg.includes('exceed_cached_egress_quota') ||
      msg.includes('exceed_db_size_quota') ||
      msg.includes('service for this project is restricted') ||
      msg.includes('spend caps') ||
      msg.includes('project is paused') ||
      msg.includes('quota exceeded') ||
      msg.includes('exceeded quota') ||
      msg.includes('egress quota')
    );
  }

  formatUserFriendlyError(errorOrMsg, fallbackMsg = '') {
    if (this.isCloudRestrictionError(errorOrMsg)) {
      return 'Server database ujian sedang dibatasi sementara (kuota habis). Segera hubungi Admin sekolah.';
    }
    const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
    if (this.isNetworkLikeError(errorOrMsg) || isOffline) {
      if (isOffline) {
        return 'Perangkat sedang offline (tidak ada koneksi internet). Aktifkan Wi-Fi atau Data Seluler lalu coba masuk lagi.';
      }
      return 'Koneksi ke server ujian terganggu atau tidak stabil (banyak pengguna akses bersamaan / sinyal lemah). Pastikan Wi-Fi atau Data Seluler aktif lalu klik Masuk ke Sistem lagi.';
    }
    const raw = String((errorOrMsg && errorOrMsg.message) || errorOrMsg || '').trim();
    return raw || fallbackMsg || 'Terjadi gangguan saat menghubungi server ujian. Coba beberapa saat lagi.';
  }

  async callSecurityRpc(fnName, params = {}) {
    if (!this.client || !this.isConnected || this.securityRpcMissing || typeof this.client.rpc !== 'function') {
      return { rpcUnavailable: true };
    }
    try {
      const { data, error } = await this.client.rpc(fnName, params);
      if (error) {
        if (this.isMissingRpcError(error)) {
          this.securityRpcMissing = true;
          return { rpcUnavailable: true };
        }
        const restricted = this.isCloudRestrictionError(error);
        const netErr = !restricted && this.isNetworkLikeError(error);
        if (restricted) {
          this.lastCloudRestrictionMessage = String(error.message || 'Cloud database restricted (exceed_egress_quota)');
        }
        return {
          rpcUnavailable: false,
          cloudRestricted: restricted,
          networkError: netErr,
          success: false,
          rawMessage: error.message || '',
          message: (restricted || netErr)
            ? this.formatUserFriendlyError(error)
            : (error.message || 'Permintaan ditolak oleh server.')
        };
      }
      this.lastCloudRestrictionMessage = '';
      if (data && typeof data === 'object') {
        return data;
      }
      return {
        rpcUnavailable: false,
        networkError: true,
        success: false,
        message: this.formatUserFriendlyError('Respons server tidak valid.')
      };
    } catch (err) {
      const restricted = this.isCloudRestrictionError(err);
      if (restricted) {
        this.lastCloudRestrictionMessage = String((err && err.message) || 'Cloud database restricted');
      }
      return {
        rpcUnavailable: false,
        cloudRestricted: restricted,
        networkError: !restricted,
        success: false,
        rawMessage: (err && err.message) || '',
        message: this.formatUserFriendlyError(err, 'Gangguan koneksi ke server.')
      };
    }
  }

  async verifyTeacherLoginRpc(identifier, pin) {
    const res = await this.callSecurityRpc('cbt_verify_teacher_login', {
      p_identifier: String(identifier || '').trim(),
      p_pin: String(pin || '').trim()
    });
    if (res && typeof res === 'object' && res._authToken) {
      this._inMemoryAuthToken = String(res._authToken).trim();
      delete res._authToken;
    }
    return res;
  }

  async verifyStudentLoginRpc(nisn, password) {
    const res = await this.callSecurityRpc('cbt_verify_student_login', {
      p_nisn: String(nisn || '').trim(),
      p_password: String(password || '').trim()
    });
    if (res && typeof res === 'object' && res._authToken) {
      this._inMemoryAuthToken = String(res._authToken).trim();
      delete res._authToken;
    }
    return res;
  }

  async lookupStudentHintRpc(nisn) {
    return this.callSecurityRpc('cbt_lookup_student_hint', {
      p_nisn: String(nisn || '').trim()
    });
  }

  async fetchTeacherQuestionsRpc(identifier, pin) {
    return this.callSecurityRpc('cbt_sync_question_vault', {
      p_identifier: String(identifier || '').trim(),
      p_pin: String(pin || '').trim(),
      p_questions: null,
      p_delete_key: null,
      p_replace_all: false
    });
  }

  async upsertTeacherQuestionsRpc(identifier, pin, payloads, replaceAll = false) {
    return this.callSecurityRpc('cbt_sync_question_vault', {
      p_identifier: String(identifier || '').trim(),
      p_pin: String(pin || '').trim(),
      p_questions: payloads,
      p_delete_key: null,
      p_replace_all: Boolean(replaceAll)
    });
  }

  async deleteTeacherQuestionRpc(identifier, pin, questionKey) {
    return this.callSecurityRpc('cbt_sync_question_vault', {
      p_identifier: String(identifier || '').trim(),
      p_pin: String(pin || '').trim(),
      p_questions: null,
      p_delete_key: String(questionKey || '').trim(),
      p_replace_all: false
    });
  }

  async gradeAndSubmitExamRpc(payload) {
    return this.callSecurityRpc('cbt_grade_and_submit_exam', {
      p_payload: payload
    });
  }

  async migrateAndRemapQuestionKeysRpc(identifier, pin, dryRun = false) {
    if (!this.client || !this.isConnected || typeof this.client.rpc !== 'function') {
      return { rpcUnavailable: true, success: false };
    }
    try {
      const { data, error } = await this.client.rpc('cbt_migrate_and_remap_question_keys', {
        p_identifier: String(identifier || '').trim(),
        p_pin: String(pin || '').trim(),
        p_dry_run: Boolean(dryRun)
      });
      if (error) {
        if (this.isMissingRpcError(error)) {
          return { rpcUnavailable: true, success: false, message: 'Fungsi migrasi SQL belum terpasang di Supabase.' };
        }
        return {
          rpcUnavailable: false,
          cloudRestricted: this.isCloudRestrictionError(error),
          success: false,
          message: error.message
        };
      }
      return (data && typeof data === 'object') ? data : { success: false, message: 'Respons migrasi server tidak valid.' };
    } catch (err) {
      return { rpcUnavailable: false, networkError: true, success: false, message: err && err.message ? err.message : 'Gagal terhubung ke server.' };
    }
  }

  async runCloudKeyMigrationRpc(dryRun = false) {
    const creds = this.getPrivilegedCredentials();
    if (!creds) {
      return { success: false, unauthorized: true, message: 'Hanya Guru / Admin terautentikasi yang dapat menjalankan migrasi kunci di Cloud.' };
    }
    return this.migrateAndRemapQuestionKeysRpc(creds.identifier, creds.pin, dryRun);
  }

  async callTokenRpc(fnName, params = {}) {
    if (!this.client || !this.isConnected || this.tokenRpcMissing || typeof this.client.rpc !== 'function') {
      return { rpcUnavailable: true };
    }
    try {
      const { data, error } = await this.client.rpc(fnName, params);
      if (error) {
        if (this.isMissingRpcError(error)) {
          this.tokenRpcMissing = true;
          return { rpcUnavailable: true };
        }
        const restricted = this.isCloudRestrictionError(error);
        const netErr = !restricted && this.isNetworkLikeError(error);
        if (restricted) {
          this.lastCloudRestrictionMessage = String(error.message || 'Cloud database restricted');
        }
        return {
          rpcUnavailable: false,
          cloudRestricted: restricted,
          networkError: netErr,
          success: false,
          valid: false,
          rawMessage: error.message || '',
          message: (restricted || netErr)
            ? this.formatUserFriendlyError(error)
            : (error.message || 'Token ujian tidak valid.')
        };
      }
      if (data && typeof data === 'object') {
        return data;
      }
      return {
        rpcUnavailable: false,
        networkError: true,
        success: false,
        valid: false,
        message: this.formatUserFriendlyError('Respons server tidak valid.')
      };
    } catch (err) {
      const restricted = this.isCloudRestrictionError(err);
      return {
        rpcUnavailable: false,
        cloudRestricted: restricted,
        networkError: !restricted,
        success: false,
        valid: false,
        rawMessage: (err && err.message) || '',
        message: this.formatUserFriendlyError(err, 'Gangguan koneksi ke server.')
      };
    }
  }

  stripSensitiveStateFields(key, val) {
    if (key === 'cbt_school_config' && val && typeof val === 'object') {
      const { kopSuratImage, logoLeft, logoRight, ...restSchoolCfg } = val;
      return restSchoolCfg;
    }
    if (key === 'cbt_config' && val && typeof val === 'object') {
      const { adminPin, examToken, ...restCfg } = val;
      return restCfg;
    }
    if (key === 'cbt_exam_schedules' && Array.isArray(val)) {
      return val.map(item => {
        if (!item || typeof item !== 'object') return item;
        const { token, ...restItem } = item;
        return restItem;
      });
    }
    return val;
  }

  async getPublicExamConfigRpc() {
    return this.callTokenRpc('cbt_get_public_exam_config', {});
  }

  async verifyExamTokenRpc(token, scheduleId = null, studentClass = null) {
    return this.callTokenRpc('cbt_verify_exam_token', {
      p_token: String(token || '').trim().toUpperCase(),
      p_schedule_id: scheduleId ? String(scheduleId).trim() : null,
      p_student_class: studentClass ? String(studentClass).trim() : null
    });
  }

  async fetchTokenVaultRpc(identifier, pin) {
    return this.callTokenRpc('cbt_sync_token_vault', {
      p_identifier: String(identifier || '').trim(),
      p_pin: String(pin || '').trim(),
      p_config_token: null,
      p_schedule_tokens: null,
      p_mode: 'read'
    });
  }

  async saveTokenVaultRpc(identifier, pin, configToken = null, scheduleTokens = null) {
    return this.callTokenRpc('cbt_sync_token_vault', {
      p_identifier: String(identifier || '').trim(),
      p_pin: String(pin || '').trim(),
      p_config_token: configToken ? String(configToken).trim().toUpperCase() : null,
      p_schedule_tokens: Array.isArray(scheduleTokens) ? scheduleTokens : null,
      p_mode: 'write'
    });
  }

  _createResilientFetch() {
    const self = this;
    const baseFetch = (typeof window !== 'undefined' && typeof window.fetch === 'function')
      ? window.fetch.bind(window)
      : (typeof fetch === 'function' ? fetch : null);
    if (!baseFetch) return undefined;

    const retryDelays = [280, 750, 1450];
    const isRetryableStatus = (st) => st === 408 || st === 429 || st === 500 || st === 502 || st === 503 || st === 504 || (st >= 520 && st <= 529);
    const getCleanFallbackOrigin = () => {
      const fb = self._normalizeUrl(self.config && self.config.fallbackUrl);
      const primary = self._normalizeUrl(self.config && self.config.supabaseUrl);
      if (!fb || !/^https?:\/\//i.test(fb) || fb === primary || self._isDeprecatedLegacyUrl(fb)) return '';
      return fb;
    };
    const rewriteOrigin = (rawUrl, targetOrigin) => {
      try {
        const proxyOrigin = self._normalizeUrl(self.config && self.config.supabaseUrl);
        if (proxyOrigin && targetOrigin && rawUrl.startsWith(proxyOrigin)) {
          return targetOrigin + rawUrl.slice(proxyOrigin.length);
        }
      } catch (e) {}
      return rawUrl;
    };

    return async (input, init = {}) => {
      const originalUrl = typeof input === 'string'
        ? input
        : (typeof URL !== 'undefined' && input instanceof URL ? input.toString() : (input && input.url ? input.url : String(input || '')));
      const method = String((init && init.method) || (input && input.method) || 'GET').toUpperCase();
      const isRpcOrWrite = originalUrl.includes('/rpc/') || method !== 'GET';
      const timeoutMs = isRpcOrWrite ? 12000 : 18000;
      const callerSignal = (init && init.signal) || (input && typeof input === 'object' && input.signal) || null;

      const coercedPrimary = self._coerceCloudEndpointUrl(self.config && self.config.supabaseUrl);
      const primaryOrigin = coercedPrimary.isRawPgUri ? resolveDefaultCloudProxyUrl() : coercedPrimary.url;
      const fallbackOrigin = getCleanFallbackOrigin();
      const vercelOrigin = (
        typeof window !== 'undefined' &&
        window.location &&
        /^https?:\/\//i.test(window.location.origin || '')
      ) ? `${self._normalizeUrl(window.location.origin)}/api/supabase-proxy` : '';

      const orderedOrigins = [];
      const addCandidate = (orig) => {
        if (orig && !self._isDeprecatedLegacyUrl(orig) && !orderedOrigins.includes(orig)) orderedOrigins.push(orig);
      };

      addCandidate(primaryOrigin);
      if (fallbackOrigin) addCandidate(fallbackOrigin);
      if (vercelOrigin) addCandidate(vercelOrigin);
      if (orderedOrigins.length === 0) orderedOrigins.push('');

      let lastErr = null;
      let lastRes = null;
      const maxAttempts = retryDelays.length + 1;

      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        if (callerSignal && callerSignal.aborted) {
          throw new Error('Request aborted');
        }

        const routeIdx = Math.min(attempt, orderedOrigins.length - 1);
        const targetOrigin = orderedOrigins[routeIdx];
        const useAltOrigin = Boolean(targetOrigin && primaryOrigin && targetOrigin !== primaryOrigin);
        const attemptUrl = useAltOrigin ? rewriteOrigin(originalUrl, targetOrigin) : originalUrl;

        let ctrl = null;
        let timerId = null;
        let onCallerAbort = null;
        const attemptInit = { ...(init || {}) };
        if (!attemptInit.credentials) attemptInit.credentials = 'include';
        const isStaffLogged = Boolean(self.getPrivilegedCredentials());
        const wantsBypass =
          isStaffLogged ||
          originalUrl.includes('cbt_school_state') ||
          originalUrl.includes('cbt_exam_results') ||
          originalUrl.includes('cbt_student_sessions') ||
          originalUrl.includes('/rpc/');
        const hasMemToken = Boolean(self._inMemoryAuthToken);
        if ((wantsBypass || hasMemToken) && typeof Headers !== 'undefined') {
          try {
            const baseHeaders = attemptInit.headers || (typeof Request !== 'undefined' && input instanceof Request ? input.headers : undefined);
            const h = new Headers(baseHeaders || {});
            if (wantsBypass && !h.has('x-cbt-bypass-cache')) h.set('x-cbt-bypass-cache', '1');
            if (hasMemToken && !h.has('x-cbt-session')) h.set('x-cbt-session', self._inMemoryAuthToken);
            attemptInit.headers = h;
          } catch (eHdr) {}
        }

        if (typeof AbortController === 'function') {
          ctrl = new AbortController();
          if (callerSignal) {
            if (callerSignal.aborted) ctrl.abort();
            else {
              onCallerAbort = () => { try { ctrl.abort(); } catch (e) {} };
              callerSignal.addEventListener('abort', onCallerAbort, { once: true });
            }
          }
          attemptInit.signal = ctrl.signal;
          timerId = setTimeout(() => { try { ctrl.abort(); } catch (e) {} }, timeoutMs);
        }

        try {
          let reqTarget = attemptUrl;
          if (typeof Request !== 'undefined' && input instanceof Request) {
            const cloned = input.clone();
            reqTarget = useAltOrigin ? new Request(attemptUrl, cloned) : cloned;
          }
          const res = await baseFetch(reqTarget, attemptInit);
          if (timerId) clearTimeout(timerId);
          if (callerSignal && onCallerAbort) {
            try { callerSignal.removeEventListener('abort', onCallerAbort); } catch (e) {}
          }

          if (!isRetryableStatus(res.status) || attempt >= maxAttempts - 1) {
            return res;
          }
          lastRes = res;
        } catch (err) {
          if (timerId) clearTimeout(timerId);
          if (callerSignal && onCallerAbort) {
            try { callerSignal.removeEventListener('abort', onCallerAbort); } catch (e) {}
          }
          lastErr = err;
          if (callerSignal && callerSignal.aborted) throw err;
          if (typeof navigator !== 'undefined' && navigator.onLine === false && attempt >= 1) {
            throw err;
          }
        }

        if (attempt < maxAttempts - 1) {
          const nextOrigin = orderedOrigins[Math.min(attempt + 1, orderedOrigins.length - 1)];
          const isImmediateFailover = Boolean(nextOrigin && nextOrigin !== targetOrigin);
          const baseDelay = isImmediateFailover ? 80 : (retryDelays[attempt] || 1200);
          const jitter = isImmediateFailover ? 40 : Math.floor(Math.random() * 260);
          await new Promise(resolve => setTimeout(resolve, baseDelay + jitter));
        }
      }

      if (lastRes) return lastRes;
      throw lastErr || new TypeError('Failed to fetch');
    };
  }

  initClient() {
    if (this.config.supabaseUrl && this.config.supabaseKey && typeof window.supabase !== 'undefined') {
      try {
        const resilientFetch = this._createResilientFetch();
        const clientOptions = resilientFetch ? { global: { fetch: resilientFetch } } : undefined;
        this.client = window.supabase.createClient(this.config.supabaseUrl, this.config.supabaseKey, clientOptions);
        this.isConnected = true;
      } catch (err) {
        console.error("Gagal inisialisasi Supabase:", err);
        this.client = null;
        this.isConnected = false;
      }
    } else {
      this.client = null;
      this.isConnected = false;
    }
  }

  isTableMissingErr(error, tableName = '') {
    if (!error) return false;
    if (error.code === '42703') return false;
    const msg = String(error.message || '').toLowerCase();
    const t = String(tableName || '').toLowerCase();
    if (error.code === '42P01' || error.code === 'PGRST205') return true;
    if (msg.includes('column ') && msg.includes('does not exist')) return false;
    if (msg.includes('relation ') && msg.includes('does not exist')) {
      return !t || msg.includes(t);
    }
    if (msg.includes('not find the table') || msg.includes('schema cache')) {
      return !t || msg.includes(t);
    }
    return false;
  }

  async checkTablesHealth(customUrl = null, customKey = null) {
    if (typeof window.supabase === 'undefined') {
      return { success: false, message: "Pustaka Supabase JS belum siap dimuat.", tables: [] };
    }
    const coerced = this._coerceCloudEndpointUrl(customUrl || this.config?.supabaseUrl || '');
    if (coerced.isRawPgUri) {
      return {
        success: false,
        message: "Connection String postgresql://... dipasang di Vercel Environment Variables (CBT_DATABASE_URL), bukan di kolom URL ini. Gunakan URL /api/supabase-proxy.",
        tables: []
      };
    }
    const targetUrl = coerced.url;
    const targetKey = String(customKey || this.config?.supabaseKey || '').trim();
    if (!targetUrl || !targetKey) {
      return { success: false, message: "URL atau Key Supabase belum diisi.", tables: [] };
    }

    try {
      const client = (customUrl || customKey || coerced.normalizedFromBareOrigin || !this.client)
        ? window.supabase.createClient(targetUrl, targetKey)
        : this.client;

      const specs = [
        { name: 'cbt_exam_results', label: 'Hasil Ujian (Utama)', purpose: 'Menyimpan rekap nilai akhir seluruh siswa', countReadable: true },
        { name: 'cbt_school_state', label: 'Pengaturan & Jadwal', purpose: 'Sinkronisasi pengaturan, jadwal, siswa & guru', countReadable: true },
        { name: 'cbt_questions', label: 'Bank Soal Per-Baris', purpose: 'Akses cepat soal tanpa kunci jawaban di browser siswa', countReadable: true },
        { name: 'cbt_student_sessions', label: 'Sesi Live Siswa', purpose: 'Pantau 250 siswa login, mengerjakan & selesai real-time', countReadable: true },
        { name: 'cbt_question_keys', label: 'Brankas Kunci Server', purpose: 'Menjaga kunci jawaban tersembunyi & koreksi di Postgres', countReadable: false, keyCol: 'question_key' },
        { name: 'cbt_exam_tokens', label: 'Brankas Token Server', purpose: 'Menjaga token ujian tersembunyi & validasi di Postgres', countReadable: false, keyCol: 'token_key' }
      ];

      const results = [];
      for (const sp of specs) {
        const resp = sp.countReadable
          ? await client.from(sp.name).select('*', { count: 'exact', head: true })
          : await client.from(sp.name).select(sp.keyCol || 'question_key').limit(1);
        const { count, error, status } = resp;
        let ready = false;
        let note = '';
        const errMsgLower = String(error?.message || '').toLowerCase();
        const isPermDenied = Boolean(error) && (
          error.code === '42501' ||
          error.code === 'PGRST301' ||
          status === 401 ||
          status === 403 ||
          errMsgLower.includes('permission denied') ||
          errMsgLower.includes('insufficient_privilege') ||
          errMsgLower.includes('row-level security') ||
          errMsgLower.includes('autentikasi') ||
          errMsgLower.includes('login')
        );

        const protectedLockTables = new Set([
          'cbt_question_keys',
          'cbt_exam_tokens',
          'cbt_exam_results',
          'cbt_questions',
          'cbt_student_sessions'
        ]);
        if (!error) {
          ready = true;
          note = typeof count === 'number' ? `${count} baris` : 'Aktif';
        } else if (protectedLockTables.has(sp.name) && isPermDenied) {
          // Tabel dilindungi RBAC/RLS ketat agar data/kunci/token/hasil ujian tidak bocor ke publik
          ready = true;
          note = 'Aktif & Terkunci Aman';
        } else if (this.isTableMissingErr(error, sp.name)) {
          ready = false;
          note = 'Belum dibuat (Mode Fallback)';
        } else if (error.code === 'PGRST116') {
          ready = true;
          note = 'Aktif';
        } else {
          ready = false;
          note = error.message || `Gagal akses (HTTP ${status || '?'})`;
        }
        results.push({ ...sp, ready, count: typeof count === 'number' ? count : null, note });
      }

      // Cek apakah RPC server-side (keamanan, validasi token & koreksi Postgres) sudah terpasang
      let rpcReady = false;
      let tokenRpcReady = false;
      let classMatcherFixed = true;
      try {
        const [rpcTest, tokRpcTest, clsMatchTest] = await Promise.all([
          client.rpc('cbt_lookup_student_hint', { p_nisn: '__HEALTH_CHECK__' }),
          client.rpc('cbt_verify_exam_token', { p_token: '', p_schedule_id: null, p_student_class: null }),
          client.rpc('cbt_matches_class_level', { p_sched_class: 'Kelas 7', p_student_class: 'VII-a' })
        ]);
        if (!rpcTest.error) {
          rpcReady = true;
        } else {
          const rMsg = String(rpcTest.error.message || '').toLowerCase();
          rpcReady = !(rpcTest.error.code === 'PGRST202' || rMsg.includes('could not find the function'));
        }
        if (!tokRpcTest.error || tokRpcTest.status === 401 || tokRpcTest.status === 403 || tokRpcTest.status === 429) {
          tokenRpcReady = true;
        } else {
          const tMsg = String(tokRpcTest.error.message || '').toLowerCase();
          tokenRpcReady = !(tokRpcTest.error.code === 'PGRST202' || tMsg.includes('could not find the function'));
        }
        if (!clsMatchTest.error && clsMatchTest.data === false) {
          classMatcherFixed = false;
        }
      } catch (e) {
        rpcReady = false;
        tokenRpcReady = false;
      }

      const missingTables = results.filter(r => !r.ready).map(r => r.name);
      if (!customUrl && !customKey) {
        this.stateTableMissing = missingTables.includes('cbt_school_state');
        this.questionTableMissing = missingTables.includes('cbt_questions');
        this.sessionTableMissing = missingTables.includes('cbt_student_sessions');
        this.securityRpcMissing = !rpcReady;
        this.tokenRpcMissing = !tokenRpcReady;
      }

      return {
        success: true,
        allOptimal: missingTables.length === 0 && rpcReady && tokenRpcReady && classMatcherFixed,
        allDedicatedTablesReady: missingTables.length === 0,
        missingTables,
        rpcReady,
        tokenRpcReady,
        classMatcherFixed,
        tables: results
      };
    } catch (err) {
      return { success: false, message: err.message, tables: [] };
    }
  }

  async migrateFallbackToDedicatedTables(options = {}) {
    if (!this.client || !this.isConnected) {
      return { success: false, message: "Supabase Cloud belum terhubung." };
    }
    const health = await this.checkTablesHealth();
    if (!health.success) {
      return { success: false, message: health.message || "Gagal memeriksa tabel Supabase." };
    }
    if (!health.allDedicatedTablesReady) {
      return {
        success: false,
        message: `Masih ada tabel yang belum dibuat di Supabase: ${health.missingTables.join(', ')}.\n\nSilakan salin Script SQL lalu jalankan (Run) di menu SQL Editor Supabase terlebih dahulu.`
      };
    }

    this.stateTableMissing = false;
    this.questionTableMissing = false;
    this.sessionTableMissing = false;
    this.securityRpcMissing = !health.rpcReady;

    const pushRes = await this.pushAllSchoolState(options);
    if (pushRes && pushRes.blockedBySafetyGuard) {
      return pushRes;
    }
    const qRes = await this.fetchAllQuestionRows();
    const finalHealth = await this.checkTablesHealth();

    return {
      success: Boolean(pushRes && pushRes.success),
      pushedCount: pushRes?.count || 0,
      questionsCount: Array.isArray(qRes?.rows) ? qRes.rows.length : 0,
      health: finalHealth,
      message: pushRes?.success
        ? `Migrasi & sinkronisasi berhasil!\n• ${pushRes.count} kelompok data sekolah tersimpan di cbt_school_state\n• ${Array.isArray(qRes?.rows) ? qRes.rows.length : 0} butir soal aktif di tabel khusus cbt_questions\n• Database kini siap optimal untuk 250 siswa serentak!`
        : (pushRes?.message || "Gagal memindahkan data ke tabel khusus.")
    };
  }

  async testConnection(url, key, fallbackUrl = null) {
    if (typeof window.supabase === 'undefined') {
      return { success: false, message: "Pustaka Supabase JS belum siap dimuat. Cek koneksi internet Anda." };
    }

    const coerced = this._coerceCloudEndpointUrl(url || resolveDefaultCloudProxyUrl());
    if (coerced.isRawPgUri) {
      return {
        success: false,
        message:
          "Gagal: Alamat postgresql://... (Connection String VPSMurah) BUKAN dimasukkan ke kolom URL browser ini.\n\n" +
          "Cara yang benar:\n" +
          "1. URI postgresql://... dipasang di file /var/www/cbt/.env (variabel CBT_DATABASE_URL) pada server VPSMurah Anda.\n" +
          "2. Di kolom URL halaman ini, klik tombol '🐘 Pakai Jalur Server VPSMurah' (akan terisi https://.../api/supabase-proxy), lalu klik '⚡ Uji Koneksi Database'."
      };
    }

    const cleanUrl = coerced.url || resolveDefaultCloudProxyUrl();
    const cleanKey = String(key || DEFAULT_SUPABASE_CONFIG.supabaseKey).trim();
    const urlChanged = Boolean(coerced.normalizedFromBareOrigin || coerced.migratedFromLegacy);

    const isVercelProxyUrl = cleanUrl.toLowerCase().includes('/api/supabase-proxy');
    let proxyHealthInfo = null;
    let missingPgEnvVar = false;
    let healthHttpErrorNote = '';
    if (isVercelProxyUrl) {
      try {
        const hResp = await fetch(`${cleanUrl}/__cbt-health`, { method: 'GET', cache: 'no-store' });
        const rawHealthText = await hResp.text();
        try {
          proxyHealthInfo = rawHealthText ? JSON.parse(rawHealthText) : null;
        } catch (parseErr) {
          proxyHealthInfo = null;
        }
        if (proxyHealthInfo && proxyHealthInfo.hasDatabaseUrl === false) {
          missingPgEnvVar = true;
        }
        if (!hResp.ok) {
          const hMsg =
            (proxyHealthInfo && proxyHealthInfo.message) ||
            (rawHealthText && !rawHealthText.trim().startsWith('<') ? rawHealthText.trim().slice(0, 220) : '') ||
            `Endpoint server /api/supabase-proxy mengembalikan HTTP ${hResp.status} ${hResp.statusText || ''}`.trim();
          return {
            success: false,
            normalizedUrl: urlChanged ? cleanUrl : null,
            message: `Gagal: ${hMsg}`
          };
        }
      } catch (hErr) {
        healthHttpErrorNote = hErr && hErr.message ? hErr.message : 'Tidak dapat menjangkau endpoint /api/supabase-proxy/__cbt-health';
      }
    }

    try {
      const testClient = window.supabase.createClient(cleanUrl, cleanKey);
      let { error, status, statusText } = await testClient
        .from('cbt_exam_results')
        .select('id')
        .limit(1);

      if (error && error.code !== 'PGRST116' && isVercelProxyUrl && this.isTableMissingErr(error, 'cbt_exam_results')) {
        try {
          const initResp = await fetch(`${cleanUrl}/__cbt-pg-init`, { method: 'POST', cache: 'no-store' });
          const rawInitText = await initResp.text();
          let initJson = null;
          try { initJson = rawInitText ? JSON.parse(rawInitText) : null; } catch (e) {}
          if (!initResp.ok || (initJson && initJson.ok === false)) {
            const initErrMsg =
              (initJson && initJson.message) ||
              (rawInitText && !rawInitText.trim().startsWith('<') ? rawInitText.trim().slice(0, 220) : '') ||
              `HTTP ${initResp.status} ${initResp.statusText || ''}`.trim();
            return {
              success: false,
              normalizedUrl: urlChanged ? cleanUrl : null,
              message: `Koneksi PostgreSQL berhasil, namun gagal membuat tabel otomatis: ${initErrMsg}`
            };
          }
          const retryRes = await testClient.from('cbt_exam_results').select('id').limit(1);
          error = retryRes.error;
          status = retryRes.status;
          statusText = retryRes.statusText;
        } catch (initCallErr) {
          // Biarkan ditangani oleh pemeriksaan error di bawah
        }
      }

      const isProtectedConnOk = Boolean(
        error && (
          status === 401 ||
          status === 403 ||
          error.code === 'PGRST301' ||
          error.code === '42501' ||
          String(error.message || '').toLowerCase().includes('autentikasi')
        )
      );

      if (error && error.code !== 'PGRST116' && !isProtectedConnOk) {
        if (this.isTableMissingErr(error, 'cbt_exam_results')) {
          const detailNote = [error.code, error.message].filter(Boolean).join(': ');
          return {
            success: true,
            warning: true,
            normalizedUrl: urlChanged ? cleanUrl : null,
            message: detailNote
              ? `Koneksi PostgreSQL berhasil, namun tabel 'cbt_exam_results' belum siap (${detailNote}).`
              : "Koneksi PostgreSQL berhasil! Namun tabel 'cbt_exam_results' belum dibuat."
          };
        }
        const errMsgText = String(error.message || '').trim();
        if (missingPgEnvVar || status === 503 && errMsgText.toLowerCase().includes('cbt_database_url')) {
          return {
            success: false,
            normalizedUrl: urlChanged ? cleanUrl : null,
            message:
              errMsgText ||
              "Gagal: Variabel CBT_DATABASE_URL belum aktif di server VPS (/var/www/cbt/.env). Periksa .env lalu jalankan pm2 restart cbt-app."
          };
        }

        const httpLabel = status ? `HTTP ${status}${statusText ? ' ' + statusText : ''}` : '';
        const rawErr =
          errMsgText ||
          (proxyHealthInfo && proxyHealthInfo.message) ||
          healthHttpErrorNote ||
          httpLabel ||
          'Koneksi ditolak oleh server PostgreSQL (periksa CBT_DATABASE_URL di /var/www/cbt/.env).';
        return {
          success: false,
          normalizedUrl: urlChanged ? cleanUrl : null,
          message: `Gagal: ${rawErr}${httpLabel && errMsgText ? ` (${httpLabel})` : ''}`
        };
      }

      const health = await this.checkTablesHealth(cleanUrl, cleanKey);
      if (health.success && health.missingTables.length > 0) {
        return {
          success: true,
          warning: true,
          normalizedUrl: urlChanged ? cleanUrl : null,
          health,
          message: `Koneksi berhasil, namun tabel berikut belum siap:\n• ${health.missingTables.join('\n• ')}`
        };
      }

      const isPostgresBackend = Boolean(proxyHealthInfo && proxyHealthInfo.engine === 'postgresql');
      const pgNote = isPostgresBackend
        ? '\n• Mode PostgreSQL v18 VPSMurah aktif penuh.'
        : '';

      if (health.success && (!health.rpcReady || !health.tokenRpcReady || health.classMatcherFixed === false)) {
        return {
          success: true,
          warning: true,
          normalizedUrl: urlChanged ? cleanUrl : null,
          health,
          message: `Semua 6 tabel utama sudah aktif! Namun fungsi keamanan server (SQL RPC) perlu diperbarui.${pgNote}`
        };
      }

      return {
        success: true,
        normalizedUrl: urlChanged ? cleanUrl : null,
        health,
        message: `Koneksi ke Database PostgreSQL v18 Berhasil! Semua 6 tabel khusus & fungsi keamanan server sudah AKTIF dan OPTIMAL untuk 250 siswa serentak.${pgNote}`
      };
    } catch (err) {
      return {
        success: false,
        normalizedUrl: urlChanged ? cleanUrl : null,
        message: "Error: " + (err && err.message ? err.message : String(err))
      };
    }
  }

  isMissingTableError(error) {
    if (!error) return false;
    const msg = String(error.message || '').toLowerCase();
    return (
      error.code === '42P01' ||
      error.code === 'PGRST205' ||
      msg.includes('cbt_school_state') && (msg.includes('does not exist') || msg.includes('not find the table') || msg.includes('schema cache'))
    );
  }

  // Simpan 1 bagian state aplikasi (config, jadwal, soal, siswa, guru) ke Supabase
  async pushStateKey(key, value) {
    if (!this.client || !this.isConnected || !key) return { success: false };
    let payloadValue = value;
    if (key === 'cbt_config' && payloadValue && typeof payloadValue === 'object') {
      const { adminPin, ...restCfg } = payloadValue;
      const isSuperAdmin = Boolean(
        typeof window !== 'undefined' &&
        window.cbtAdmin &&
        typeof window.cbtAdmin.isSuperAdminUser === 'function' &&
        window.cbtAdmin.isSuperAdminUser()
      );
      payloadValue = isSuperAdmin
        ? { ...restCfg, fallbackProxyUrl: this._normalizeUrl(this.config?.fallbackUrl) }
        : restCfg;
      const creds = this.getPrivilegedCredentials();
      if (creds && restCfg.examToken && !this.tokenRpcMissing) {
        const tokRes = await this.saveTokenVaultRpc(creds.identifier, creds.pin, restCfg.examToken, null);
        if (tokRes && tokRes.success && !tokRes.rpcUnavailable) {
          payloadValue = this.stripSensitiveStateFields('cbt_config', payloadValue);
        }
      }
    } else if (key === 'cbt_exam_schedules' && Array.isArray(payloadValue)) {
      const creds = this.getPrivilegedCredentials();
      if (creds && !this.tokenRpcMissing) {
        const schedTokens = payloadValue
          .filter(s => s && s.id && s.token)
          .map(s => ({ id: String(s.id), token: String(s.token).trim().toUpperCase() }));
        const tokRes = await this.saveTokenVaultRpc(creds.identifier, creds.pin, null, schedTokens);
        if (tokRes && tokRes.success && !tokRes.rpcUnavailable) {
          payloadValue = this.stripSensitiveStateFields('cbt_exam_schedules', payloadValue);
        }
      }
    }

    try {
      if (!this.stateTableMissing) {
        const { error } = await this.client
          .from('cbt_school_state')
          .upsert({ key, value: payloadValue, updated_at: new Date().toISOString() }, { onConflict: 'key' });

        if (!error) return { success: true };
        if (this.isMissingTableError(error)) {
          this.stateTableMissing = true;
        } else {
          console.warn(`Gagal upsert cbt_school_state[${key}]:`, error.message);
        }
      }

      // Fallback otomatis via tabel cbt_exam_results jika cbt_school_state belum dibuat
      await this.client
        .from('cbt_exam_results')
        .delete()
        .eq('student_nisn', '__CBT_STATE__')
        .eq('student_name', key);

      const { error: fallbackErr } = await this.client
        .from('cbt_exam_results')
        .insert([{
          student_name: key,
          student_nisn: '__CBT_STATE__',
          student_class: 'STATE',
          exam_title: 'CBT_STATE_SYNC',
          subject: key,
          final_score: 0,
          correct_count: 0,
          incorrect_count: 0,
          unattempted_count: 0,
          total_questions: 0,
          cheat_count: 0,
          completed_at: new Date().toISOString(),
          finish_reason: 'STATE',
          raw_data: payloadValue
        }]);

      if (fallbackErr) {
        console.warn(`Gagal sinkron cloud state[${key}]:`, fallbackErr.message);
        return { success: false, message: fallbackErr.message };
      }
      return { success: true };
    } catch (err) {
      console.warn(`Error pushStateKey[${key}]:`, err);
      return { success: false, message: err.message };
    }
  }

  isMissingQuestionsTableError(error) {
    if (!error) return false;
    const msg = String(error.message || '').toLowerCase();
    return (
      error.code === '42P01' ||
      error.code === 'PGRST205' ||
      (msg.includes('cbt_questions') && (msg.includes('does not exist') || msg.includes('not find the table') || msg.includes('schema cache')))
    );
  }

  // ================= ANTREAN OFFLINE & PENYIMPANAN SOAL PER-BARIS =================
  isLocalQuestionsAuthoritative() {
    try {
      return localStorage.getItem(this.localAuthoritativeQuestionsKey) === '1';
    } catch (e) {
      return false;
    }
  }

  setLocalQuestionsAuthoritative(flag) {
    try {
      if (flag) {
        localStorage.setItem(this.localAuthoritativeQuestionsKey, '1');
      } else {
        localStorage.removeItem(this.localAuthoritativeQuestionsKey);
      }
    } catch (e) {}
  }

  hasPendingQuestionUpserts() {
    if (this.inflightUpserts && this.inflightUpserts.size > 0) return true;
    const ops = this.loadPendingQuestionOps();
    return Object.keys(ops.upserts || {}).length > 0;
  }

  loadPendingQuestionOps() {
    let upserts = {};
    let deletes = {};
    try {
      const raw = JSON.parse(localStorage.getItem(this.pendingQuestionsStorageKey) || '{}');
      if (raw && typeof raw.upserts === 'object' && raw.upserts) upserts = raw.upserts;
      if (raw && typeof raw.deletes === 'object' && raw.deletes) deletes = raw.deletes;
    } catch (e) {}

    // Pulihkan juga daftar ID antrean ringan (tahan kuota localStorage) dari window.examEngine.questions
    try {
      const idsRaw = JSON.parse(localStorage.getItem(this.pendingQuestionIdsStorageKey) || '[]');
      if (Array.isArray(idsRaw) && idsRaw.length > 0 && typeof window !== 'undefined' && window.examEngine && Array.isArray(window.examEngine.questions)) {
        const localById = new Map();
        window.examEngine.questions.forEach(q => {
          if (q && q.id !== undefined && q.id !== null) localById.set(String(q.id), q);
        });
        idsRaw.forEach(id => {
          const sk = String(id);
          if (!deletes[sk] && !upserts[sk] && localById.has(sk)) {
            upserts[sk] = localById.get(sk);
          }
        });
      }
    } catch (e) {}

    return { upserts, deletes };
  }

  savePendingQuestionOps(ops) {
    const upserts = ops && typeof ops.upserts === 'object' && ops.upserts ? ops.upserts : {};
    const deletes = ops && typeof ops.deletes === 'object' && ops.deletes ? ops.deletes : {};
    const upKeys = Object.keys(upserts);
    const delCount = Object.keys(deletes).length;

    try {
      if (upKeys.length === 0) {
        localStorage.removeItem(this.pendingQuestionIdsStorageKey);
      } else {
        localStorage.setItem(this.pendingQuestionIdsStorageKey, JSON.stringify(upKeys));
      }
    } catch (e) {}

    try {
      if (upKeys.length === 0 && delCount === 0) {
        localStorage.removeItem(this.pendingQuestionsStorageKey);
      } else {
        localStorage.setItem(this.pendingQuestionsStorageKey, JSON.stringify({ upserts, deletes }));
      }
    } catch (e) {
      // Jika kuota localStorage penuh karena gambar soal besar, simpan deletes & IDs saja (isi soal sudah ada di cbt_questions)
      try {
        if (delCount === 0) {
          localStorage.removeItem(this.pendingQuestionsStorageKey);
        } else {
          localStorage.setItem(this.pendingQuestionsStorageKey, JSON.stringify({ upserts: {}, deletes }));
        }
      } catch (e2) {}
    }
  }

  markQuestionsPendingUpsert(questionsArray) {
    const ops = this.loadPendingQuestionOps();
    (questionsArray || []).forEach(q => {
      if (!q || q.id === undefined || q.id === null) return;
      const k = String(q.id);
      ops.upserts[k] = q;
      delete ops.deletes[k];
    });
    this.savePendingQuestionOps(ops);
  }

  markQuestionPendingDelete(questionId) {
    if (questionId === undefined || questionId === null) return;
    const k = String(questionId);
    const ops = this.loadPendingQuestionOps();
    delete ops.upserts[k];
    ops.deletes[k] = true;
    this.savePendingQuestionOps(ops);
  }

  clearQuestionsPendingKeys(keys, type = 'both') {
    const ops = this.loadPendingQuestionOps();
    (keys || []).forEach(k => {
      const sk = String(k);
      if (type === 'upsert' || type === 'both') delete ops.upserts[sk];
      if (type === 'delete' || type === 'both') delete ops.deletes[sk];
    });
    this.savePendingQuestionOps(ops);
  }

  buildQuestionRowPayload(q) {
    const key = String(q.id);
    const updatedAt = q.updatedAt || new Date().toISOString();
    const enriched = { ...q, updatedAt };
    return {
      question_key: key,
      subject: String(q.subject || 'Umum').trim() || 'Umum',
      class_level: String(q.classLevel || 'Semua Kelas').trim() || 'Semua Kelas',
      created_by: String(q.createdBy || ''),
      q_type: String(q.type || 'single'),
      updated_at: updatedAt,
      raw_data: enriched
    };
  }

  sortQuestionsList(list) {
    const parseOrder = (q) => {
      if (!q || typeof q !== 'object' || q.sortOrder === undefined || q.sortOrder === null || String(q.sortOrder).trim() === '') return NaN;
      const n = Math.floor(Number(q.sortOrder));
      return (Number.isFinite(n) && n >= 1) ? n : NaN;
    };
    return [...(Array.isArray(list) ? list : [])].sort((a, b) => {
      const sa = parseOrder(a);
      const sb = parseOrder(b);
      const hasSa = Number.isFinite(sa);
      const hasSb = Number.isFinite(sb);
      if (hasSa && hasSb && sa !== sb) {
        return sa - sb;
      }
      if (hasSa !== hasSb) {
        return hasSa ? -1 : 1;
      }
      const na = Number(a && a.id);
      const nb = Number(b && b.id);
      if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) {
        return na - nb;
      }
      return String(a && a.id || '').localeCompare(String(b && b.id || ''));
    });
  }

  _hasQuestionKeyMaterial(q) {
    if (!q || typeof q !== 'object') return false;
    const t = String(q.type || 'single').trim().toLowerCase();
    if (t === 'passage') return true;
    if (t === 'true_false') {
      const stmts = Array.isArray(q.statements) ? q.statements : [];
      return stmts.length > 0 && stmts.every(s => s && ['B', 'S'].includes(String(s.correct || '').trim().toUpperCase()));
    }
    if (q.correctAnswer !== undefined && q.correctAnswer !== null) {
      if (Array.isArray(q.correctAnswer)) {
        return q.correctAnswer.filter(v => v !== undefined && v !== null && String(v).trim() !== '').length > 0;
      }
      if (String(q.correctAnswer).trim() !== '') return true;
    }
    return false;
  }

  _normalizeMatchText(txt) {
    return String(txt || '')
      .replace(/<[^>]*>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase()
      .replace(/^\d{1,3}[\.\)\-]\s+/, '')
      .trim();
  }

  _buildOptionsSignature(q) {
    if (!q || typeof q !== 'object') return '';
    if (Array.isArray(q.options) && q.options.length > 0) {
      return q.options
        .map(o => this._normalizeMatchText(o && (o.text !== undefined ? o.text : o)))
        .join('||')
        .trim();
    }
    if (Array.isArray(q.statements) && q.statements.length > 0) {
      return q.statements
        .map(s => this._normalizeMatchText(s && s.text))
        .join('||')
        .trim();
    }
    return '';
  }

  _preserveQuestionKeys(targetQ, donorQ) {
    if (!targetQ || !donorQ || this._hasQuestionKeyMaterial(targetQ) || !this._hasQuestionKeyMaterial(donorQ)) {
      return targetQ;
    }
    const merged = { ...targetQ };
    if (donorQ.correctAnswer !== undefined && donorQ.correctAnswer !== null) {
      merged.correctAnswer = Array.isArray(donorQ.correctAnswer) ? [...donorQ.correctAnswer] : donorQ.correctAnswer;
    }
    if (Array.isArray(merged.statements) && Array.isArray(donorQ.statements)) {
      const donorStmtById = new Map();
      const donorStmtByText = new Map();
      donorQ.statements.forEach(s => {
        if (!s || s.correct === undefined || s.correct === null || String(s.correct).trim() === '') return;
        const sid = String(s.id || '').trim();
        if (sid) donorStmtById.set(sid, s.correct);
        const stxt = this._normalizeMatchText(s.text);
        if (stxt && !donorStmtByText.has(stxt)) donorStmtByText.set(stxt, s.correct);
      });
      merged.statements = merged.statements.map((s, idx) => {
        if (s && s.correct !== undefined && s.correct !== null && String(s.correct).trim() !== '') {
          return s;
        }
        const sid = String(s && s.id || '').trim();
        const stxt = this._normalizeMatchText(s && s.text);
        const sameLen = donorQ.statements.length === merged.statements.length;
        const donorCorr = (sid && donorStmtById.has(sid) ? donorStmtById.get(sid) : undefined)
          ?? (stxt && donorStmtByText.has(stxt) ? donorStmtByText.get(stxt) : undefined)
          ?? (sameLen && donorQ.statements[idx] ? donorQ.statements[idx].correct : undefined);
        return donorCorr !== undefined ? { ...s, correct: donorCorr } : s;
      });
    }
    return merged;
  }

  remapMissingQuestionKeys(targetList, donorSources = []) {
    const targets = Array.isArray(targetList) ? targetList.map(q => (q && typeof q === 'object' ? { ...q } : q)) : [];
    const donorsRaw = [
      ...(Array.isArray(donorSources) ? donorSources : []),
      ...targets
    ].filter(d => d && typeof d === 'object' && this._hasQuestionKeyMaterial(d) && String(d.type || 'single').trim().toLowerCase() !== 'passage');

    const normSub = (q) => String(q && q.subject || 'umum').trim().toLowerCase();
    const normType = (q) => String(q && q.type || 'single').trim().toLowerCase();
    const parseOrder = (q, fallbackIdx) => {
      const n = Number(q && q.sortOrder);
      return Number.isFinite(n) && n >= 1 ? n : (fallbackIdx + 1);
    };

    const donorById = new Map();
    const donorByText = new Map();
    const donorByOpts = new Map();
    const donorsWithMeta = [];

    donorsRaw.forEach((d, idx) => {
      const sid = d.id !== undefined && d.id !== null ? String(d.id) : '';
      if (sid && !donorById.has(sid)) donorById.set(sid, d);

      const sub = normSub(d);
      const typ = normType(d);
      const txt = this._normalizeMatchText(d.question);
      const opts = this._buildOptionsSignature(d);
      const ord = parseOrder(d, idx);

      donorsWithMeta.push({ d, sid, sub, typ, txt, opts, ord });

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
      remainingMissing: 0,
      changedQuestions: []
    };

    const unmappedTargets = [];
    const mappedList = targets.map((tq, tIdx) => {
      if (!tq || typeof tq !== 'object' || String(tq.type || 'single').trim().toLowerCase() === 'passage') {
        return tq;
      }
      if (this._hasQuestionKeyMaterial(tq)) {
        return tq;
      }
      stats.totalMissingBefore++;

      const tid = tq.id !== undefined && tq.id !== null ? String(tq.id) : '';
      const sub = normSub(tq);
      const typ = normType(tq);
      const txt = this._normalizeMatchText(tq.question);
      const opts = this._buildOptionsSignature(tq);
      const ord = parseOrder(tq, tIdx);

      let donor = null;
      let tier = '';

      if (tid && donorById.has(tid)) {
        donor = donorById.get(tid);
        tier = 'byId';
      }
      if (!donor && txt.length >= 6) {
        const list = donorByText.get(`${sub}__${typ}__${txt}`);
        if (Array.isArray(list) && list.length > 0) {
          const sorted = [...list].sort((a, b) => {
            const optA = opts && a.opts === opts ? 0 : 1;
            const optB = opts && b.opts === opts ? 0 : 1;
            if (optA !== optB) return optA - optB;
            return Math.abs(a.ord - ord) - Math.abs(b.ord - ord);
          });
          donor = sorted[0].d;
          tier = 'byText';
        }
      }
      if (!donor && opts.length >= 8) {
        const list = donorByOpts.get(`${sub}__${typ}__${opts}`);
        if (Array.isArray(list) && list.length > 0) {
          const sorted = [...list].sort((a, b) => Math.abs(a.ord - ord) - Math.abs(b.ord - ord));
          donor = sorted[0].d;
          tier = 'byOptions';
        }
      }

      if (donor) {
        const patched = this._preserveQuestionKeys(tq, donor);
        if (this._hasQuestionKeyMaterial(patched)) {
          if (donor.id !== undefined && donor.id !== null) usedOrphanIds.add(String(donor.id));
          stats[tier]++;
          stats.changedQuestions.push(patched);
          return patched;
        }
      }

      unmappedTargets.push({ idx: tIdx, sub, typ, txt, ord });
      return tq;
    });

    // Tier 4: Pemetaan pergeseran indeks / urutan (ketika ID soal berubah atau urutan soal bergeser dalam mapel yang sama)
    if (unmappedTargets.length > 0) {
      const orphanDonorsByGroup = new Map();
      donorsWithMeta.forEach(item => {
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

        groupTargets.forEach((tItem, posIdx) => {
          const tq = mappedList[tItem.idx];
          if (!tq || this._hasQuestionKeyMaterial(tq)) return;

          // Prioritaskan kecocokan sortOrder sama atau posisi ordinal yang sama di dalam grup mapel+tipe
          let candidate = groupDonors.find(d => !usedOrphanIds.has(d.sid) && d.ord === tItem.ord && stemsCompatible(tItem.txt, d.txt));
          if (!candidate && groupDonors[posIdx] && !usedOrphanIds.has(groupDonors[posIdx].sid) && stemsCompatible(tItem.txt, groupDonors[posIdx].txt)) {
            candidate = groupDonors[posIdx];
          }
          if (candidate) {
            const patched = this._preserveQuestionKeys(tq, candidate.d);
            if (this._hasQuestionKeyMaterial(patched)) {
              usedOrphanIds.add(candidate.sid);
              mappedList[tItem.idx] = patched;
              stats.byIndexShift++;
              stats.changedQuestions.push(patched);
            }
          }
        });
      });
    }

    stats.remainingMissing = mappedList.filter(q => q && typeof q === 'object' && String(q.type || 'single').trim().toLowerCase() !== 'passage' && !this._hasQuestionKeyMaterial(q)).length;
    return { list: mappedList, stats };
  }

  mergeQuestionListsById(baseList, overlayList) {
    const map = new Map();
    const baseArr = Array.isArray(baseList) ? baseList : [];
    const overArr = Array.isArray(overlayList) ? overlayList : [];
    baseArr.forEach(q => {
      if (q && q.id !== undefined && q.id !== null) {
        map.set(String(q.id), q);
      }
    });
    overArr.forEach(q => {
      if (!q || q.id === undefined || q.id === null) return;
      const key = String(q.id);
      const prev = map.get(key);
      if (!prev) {
        map.set(key, q);
      } else {
        const prevTs = String(prev.updatedAt || '');
        const nextTs = String(q.updatedAt || '');
        if (!prevTs || (nextTs && nextTs >= prevTs)) {
          map.set(key, this._preserveQuestionKeys(q, prev));
        } else {
          map.set(key, this._preserveQuestionKeys(prev, q));
        }
      }
    });
    const combined = Array.from(map.values());
    const remapped = this.remapMissingQuestionKeys(combined, [...baseArr, ...overArr]);
    return this.sortQuestionsList(remapped.list);
  }

  applyPendingQuestionOverlay(remoteQuestions) {
    const ops = this.loadPendingQuestionOps();
    const deleteSet = new Set([
      ...Object.keys(ops.deletes || {}),
      ...Array.from(this.inflightDeletes || [])
    ]);

    const baseFiltered = (Array.isArray(remoteQuestions) ? remoteQuestions : [])
      .filter(q => q && q.id !== undefined && q.id !== null && !deleteSet.has(String(q.id)));

    const overlayList = [
      ...Object.values(ops.upserts || {}),
      ...Array.from((this.inflightUpserts && this.inflightUpserts.values()) || [])
    ];

    return this.mergeQuestionListsById(baseFiltered, overlayList);
  }

  async hasAnyPerRowQuestionsRemote() {
    if (!this.client || !this.isConnected) return false;
    try {
      if (!this.questionTableMissing) {
        const { data, error } = await this.client
          .from('cbt_questions')
          .select('question_key')
          .limit(1);

        if (!error) {
          if (Array.isArray(data) && data.length > 0) return true;
        } else if (this.isMissingQuestionsTableError(error)) {
          this.questionTableMissing = true;
        }
      }

      const { data: fbData, error: fbErr } = await this.client
        .from('cbt_exam_results')
        .select('id')
        .eq('student_nisn', '__CBT_QUESTION_ROW__')
        .limit(1);

      return !fbErr && Array.isArray(fbData) && fbData.length > 0;
    } catch (e) {
      return false;
    }
  }

  markQuestionsMigrationDoneLocal() {
    try {
      localStorage.setItem(this.questionsMigrationStorageKey, '1');
    } catch (e) {}
  }

  async markQuestionsMigrationDoneRemote() {
    this.markQuestionsMigrationDoneLocal();
    if (!this.client || !this.isConnected) return false;
    try {
      await this.pushStateKey('cbt_questions_migrated_v1', {
        migrated: true,
        updatedAt: new Date().toISOString()
      });
      return true;
    } catch (e) {
      return false;
    }
  }

  async isQuestionsMigrationCompleted() {
    try {
      if (localStorage.getItem(this.questionsMigrationStorageKey) === '1') {
        return true;
      }
    } catch (e) {}

    if (!this.client || !this.isConnected) return false;

    const hasRows = await this.hasAnyPerRowQuestionsRemote();
    if (hasRows) {
      this.markQuestionsMigrationDoneLocal();
      return true;
    }

    try {
      if (!this.stateTableMissing) {
        const { data, error } = await this.client
          .from('cbt_school_state')
          .select('value')
          .eq('key', 'cbt_questions_migrated_v1')
          .limit(1);
        if (!error && Array.isArray(data) && data.length > 0 && data[0].value) {
          this.markQuestionsMigrationDoneLocal();
          return true;
        } else if (this.isMissingTableError(error)) {
          this.stateTableMissing = true;
        }
      }

      const { data: fbMarker, error: fbErr } = await this.client
        .from('cbt_exam_results')
        .select('id')
        .eq('student_nisn', '__CBT_STATE__')
        .eq('student_name', 'cbt_questions_migrated_v1')
        .limit(1);
      if (!fbErr && Array.isArray(fbMarker) && fbMarker.length > 0) {
        this.markQuestionsMigrationDoneLocal();
        return true;
      }
    } catch (e) {}

    return false;
  }

  async ensureQuestionsMigratedToRows(fallbackLocalQuestions = []) {
    if (!this.client || !this.isConnected) return false;
    if (this._migrationPromise) return this._migrationPromise;

    this._migrationPromise = (async () => {
      try {
        const alreadyMigrated = await this.isQuestionsMigrationCompleted();
        if (alreadyMigrated) return true;

        let legacyQuestions = [];
        if (!this.stateTableMissing) {
          const { data, error } = await this.client
            .from('cbt_school_state')
            .select('value')
            .eq('key', 'cbt_questions')
            .limit(1);
          if (!error && Array.isArray(data) && data[0] && Array.isArray(data[0].value)) {
            legacyQuestions = data[0].value;
          } else if (this.isMissingTableError(error)) {
            this.stateTableMissing = true;
          }
        }

        if (legacyQuestions.length === 0) {
          const { data: fbState } = await this.client
            .from('cbt_exam_results')
            .select('raw_data, id')
            .eq('student_nisn', '__CBT_STATE__')
            .eq('student_name', 'cbt_questions')
            .order('id', { ascending: false })
            .limit(1);
          if (Array.isArray(fbState) && fbState[0] && Array.isArray(fbState[0].raw_data)) {
            legacyQuestions = fbState[0].raw_data;
          }
        }

        const seedList = legacyQuestions.length > 0
          ? legacyQuestions
          : (Array.isArray(fallbackLocalQuestions) ? fallbackLocalQuestions : []);

        if (seedList.length > 0) {
          await this.upsertQuestionRows(seedList, { skipMigrationCheck: true, skipPendingMark: true });
          await this.markQuestionsMigrationDoneRemote();
          return true;
        }
        return false;
      } catch (e) {
        return false;
      } finally {
        this._migrationPromise = null;
      }
    })();

    return this._migrationPromise;
  }

  async upsertQuestionRow(questionObj, seedFallback = []) {
    if (!questionObj || questionObj.id === undefined || questionObj.id === null) {
      return { success: false, message: 'ID soal tidak valid.' };
    }
    return this.upsertQuestionRows([questionObj], { seedFallback });
  }

  async upsertQuestionRows(questionsArray, options = {}) {
    const validList = (Array.isArray(questionsArray) ? questionsArray : [])
      .filter(q => q && q.id !== undefined && q.id !== null);

    if (validList.length === 0) return { success: true, count: 0 };

    // Catat ke antrean pending SECARA SINKRON sebelum request jaringan agar tidak hilang jika browser direfresh/ditutup mendadak
    if (!options.skipPendingMark) {
      this.markQuestionsPendingUpsert(validList);
    }

    if (!this.client || !this.isConnected) {
      return { success: false, queued: true, count: 0 };
    }

    const trackedKeys = [];
    if (!options.skipInflightTrack) {
      validList.forEach(q => {
        const k = String(q.id);
        trackedKeys.push(k);
        this.inflightDeletes.delete(k);
        this.inflightUpserts.set(k, q);
      });
    }

    try {
      if (!options.skipMigrationCheck) {
        await this.ensureQuestionsMigratedToRows(options.seedFallback || []);
      }

      const CHUNK_SIZE = 20;
      let syncedCount = 0;
      let failedChunks = 0;
      let lastErrorMsg = '';
      let creds = this.getPrivilegedCredentials();
      let teachersSeedAttempted = false;

      for (let i = 0; i < validList.length; i += CHUNK_SIZE) {
        const chunk = validList.slice(i, i + CHUNK_SIZE);
        const payloads = chunk.map(q => this.buildQuestionRowPayload(q));
        const chunkKeys = payloads.map(p => p.question_key);
        let chunkSaved = false;

        if (creds && !this.securityRpcMissing) {
          let rpcRes = await this.upsertTeacherQuestionsRpc(creds.identifier, creds.pin, payloads, false);
          if (
            rpcRes &&
            !rpcRes.success &&
            rpcRes.not_seeded &&
            !teachersSeedAttempted &&
            typeof window !== 'undefined' &&
            window.cbtAdmin &&
            typeof window.cbtAdmin.isSuperAdminUser === 'function' &&
            window.cbtAdmin.isSuperAdminUser()
          ) {
            teachersSeedAttempted = true;
            await this.pushStateKey('cbt_teachers_list', window.cbtAdmin.getAllTeachers());
            rpcRes = await this.upsertTeacherQuestionsRpc(creds.identifier, creds.pin, payloads, false);
          }
          if (rpcRes && rpcRes.success) {
            chunkSaved = true;
          } else {
            if (rpcRes && rpcRes.message) {
              lastErrorMsg = rpcRes.message;
            }
            if (rpcRes && !rpcRes.rpcUnavailable) {
              failedChunks++;
              this.markQuestionsPendingUpsert(chunk);
              continue;
            }
          }
        }

        if (!chunkSaved && !this.questionTableMissing) {
          const { error } = await this.client
            .from('cbt_questions')
            .upsert(payloads, { onConflict: 'question_key' });

          if (!error) {
            chunkSaved = true;
          } else if (this.isMissingQuestionsTableError(error)) {
            this.questionTableMissing = true;
          } else {
            lastErrorMsg = error.message || lastErrorMsg;
            console.warn('Gagal upsert cbt_questions:', error.message);
          }
        }

        if (!chunkSaved) {
          await this.client
            .from('cbt_exam_results')
            .delete()
            .eq('student_nisn', '__CBT_QUESTION_ROW__')
            .in('exam_title', chunkKeys);

          const fbRows = payloads.map(p => ({
            student_name: p.created_by || 'Guru',
            student_nisn: '__CBT_QUESTION_ROW__',
            student_class: p.class_level,
            exam_title: p.question_key,
            subject: p.subject,
            final_score: 0,
            correct_count: 0,
            incorrect_count: 0,
            unattempted_count: 0,
            total_questions: 1,
            cheat_count: 0,
            completed_at: p.updated_at,
            finish_reason: p.q_type,
            raw_data: p.raw_data
          }));

          const { error: fbErr } = await this.client
            .from('cbt_exam_results')
            .insert(fbRows);

          if (fbErr) {
            failedChunks++;
            lastErrorMsg = fbErr.message || lastErrorMsg;
            this.markQuestionsPendingUpsert(chunk);
            continue;
          }
          chunkSaved = true;
        }

        if (chunkSaved) {
          this.clearQuestionsPendingKeys(chunkKeys, 'upsert');
          syncedCount += chunk.length;
        }
      }

      if (syncedCount > 0) {
        this.markQuestionsMigrationDoneLocal();
      }
      if (failedChunks === 0 && syncedCount === validList.length) {
        if (!this.hasPendingQuestionUpserts()) {
          this.setLocalQuestionsAuthoritative(false);
        }
        return { success: true, count: syncedCount };
      }

      return {
        success: false,
        queued: true,
        count: syncedCount,
        message: lastErrorMsg || `Sebagian soal (${syncedCount}/${validList.length}) baru tersimpan di Cloud.`
      };
    } catch (err) {
      this.markQuestionsPendingUpsert(validList);
      return { success: false, queued: true, message: err.message };
    } finally {
      trackedKeys.forEach(k => this.inflightUpserts.delete(k));
    }
  }

  async deleteQuestionRow(questionId, seedFallback = []) {
    if (questionId === undefined || questionId === null) return { success: false };
    const key = String(questionId);

    // Catat penghapusan secara sinkron sebelum request jaringan agar tidak muncul kembali jika browser direfresh
    this.markQuestionPendingDelete(key);

    if (!this.client || !this.isConnected) {
      return { success: false, queued: true };
    }

    this.inflightUpserts.delete(key);
    this.inflightDeletes.add(key);

    try {
      await this.ensureQuestionsMigratedToRows(seedFallback);

      let deletedOk = false;
      const creds = this.getPrivilegedCredentials();
      if (creds && !this.securityRpcMissing) {
        const rpcRes = await this.deleteTeacherQuestionRpc(creds.identifier, creds.pin, key);
        if (rpcRes && rpcRes.success) {
          deletedOk = true;
        }
      }

      if (!deletedOk && !this.questionTableMissing) {
        const { error } = await this.client
          .from('cbt_questions')
          .delete()
          .eq('question_key', key);

        if (!error) {
          deletedOk = true;
        } else if (this.isMissingQuestionsTableError(error)) {
          this.questionTableMissing = true;
        } else {
          console.warn(`Gagal hapus cbt_questions[${key}]:`, error.message);
        }
      }

      const { error: fbErr } = await this.client
        .from('cbt_exam_results')
        .delete()
        .eq('student_nisn', '__CBT_QUESTION_ROW__')
        .eq('exam_title', key);

      if (deletedOk || !fbErr) {
        this.clearQuestionsPendingKeys([key], 'both');
        this.markQuestionsMigrationDoneLocal();
        return { success: true };
      }

      return { success: false, queued: true, message: fbErr ? fbErr.message : 'Gagal menghapus soal di cloud.' };
    } catch (err) {
      return { success: false, queued: true, message: err.message };
    } finally {
      this.inflightDeletes.delete(key);
    }
  }

  async deleteQuestionRows(questionIds = [], seedFallback = []) {
    const keys = [...new Set(
      (Array.isArray(questionIds) ? questionIds : [])
        .filter(id => id !== undefined && id !== null && String(id).trim() !== '')
        .map(id => String(id))
    )];
    if (keys.length === 0) return { success: true, count: 0 };

    keys.forEach(k => {
      this.markQuestionPendingDelete(k);
      this.inflightUpserts.delete(k);
      this.inflightDeletes.add(k);
    });

    if (!this.client || !this.isConnected) {
      keys.forEach(k => this.inflightDeletes.delete(k));
      return { success: false, queued: true, count: 0 };
    }

    try {
      await this.ensureQuestionsMigratedToRows(seedFallback);

      const creds = this.getPrivilegedCredentials();
      const deletedKeys = [];
      const failedKeys = [];

      if (creds && !this.securityRpcMissing) {
        const RPC_BATCH = 6;
        for (let i = 0; i < keys.length; i += RPC_BATCH) {
          const slice = keys.slice(i, i + RPC_BATCH);
          const results = await Promise.all(slice.map(async (k) => {
            try {
              const rpcRes = await this.deleteTeacherQuestionRpc(creds.identifier, creds.pin, k);
              return { k, ok: Boolean(rpcRes && rpcRes.success) };
            } catch (e) {
              return { k, ok: false };
            }
          }));
          results.forEach(r => (r.ok ? deletedKeys.push(r.k) : failedKeys.push(r.k)));
        }
      } else {
        const CHUNK_SIZE = 50;
        for (let i = 0; i < keys.length; i += CHUNK_SIZE) {
          const chunk = keys.slice(i, i + CHUNK_SIZE);
          let chunkOk = false;

          if (!this.questionTableMissing) {
            const { error } = await this.client
              .from('cbt_questions')
              .delete()
              .in('question_key', chunk);
            if (!error) {
              chunkOk = true;
            } else if (this.isMissingQuestionsTableError(error)) {
              this.questionTableMissing = true;
            }
          }

          const { error: fbErr } = await this.client
            .from('cbt_exam_results')
            .delete()
            .eq('student_nisn', '__CBT_QUESTION_ROW__')
            .in('exam_title', chunk);

          if (chunkOk || !fbErr) {
            deletedKeys.push(...chunk);
          } else {
            failedKeys.push(...chunk);
          }
        }
      }

      if (deletedKeys.length > 0) {
        this.clearQuestionsPendingKeys(deletedKeys, 'both');
        this.markQuestionsMigrationDoneLocal();
      }

      return {
        success: failedKeys.length === 0,
        count: deletedKeys.length,
        queued: failedKeys.length > 0
      };
    } catch (err) {
      return { success: false, queued: true, message: err.message };
    } finally {
      keys.forEach(k => this.inflightDeletes.delete(k));
    }
  }

  async replaceAllQuestionRows(questionsArray) {
    let validList = (Array.isArray(questionsArray) ? questionsArray : [])
      .filter(q => q && q.id !== undefined && q.id !== null);

    if (validList.length > 0 && typeof window !== 'undefined' && window.examEngine && typeof window.examEngine.ensureQuestionsSortOrder === 'function') {
      validList = window.examEngine.ensureQuestionsSortOrder(validList, { preserveExisting: true });
    }

    this.savePendingQuestionOps({ upserts: {}, deletes: {} });
    if (validList.length > 0) {
      this.setLocalQuestionsAuthoritative(true);
      this.markQuestionsPendingUpsert(validList);
    }

    if (!this.client || !this.isConnected) {
      return { success: false, queued: true, count: 0 };
    }

    try {
      if (validList.length === 0) {
        const creds = this.getPrivilegedCredentials();
        if (creds && !this.securityRpcMissing) {
          await this.upsertTeacherQuestionsRpc(creds.identifier, creds.pin, [], true);
        } else if (!this.questionTableMissing) {
          await this.client.from('cbt_questions').delete().neq('question_key', '__NEVER_MATCH__');
        }
        await this.client.from('cbt_exam_results').delete().eq('student_nisn', '__CBT_QUESTION_ROW__');
        await this.pushStateKey('cbt_questions', []);
        await this.markQuestionsMigrationDoneRemote();
        this.setLocalQuestionsAuthoritative(false);
        return { success: true, count: 0 };
      }

      // PERLINDUNGAN KUNCI JAWABAN: Sebelum mengunggah daftar soal pengganti, selamatkan & petakan ulang kunci yang masih ada di Cloud/lokal bila ID/indeks bergeser
      if (validList.some(q => !this._hasQuestionKeyMaterial(q))) {
        try {
          const donorPool = [];
          if (typeof window !== 'undefined' && window.examEngine && Array.isArray(window.examEngine.questions)) {
            donorPool.push(...window.examEngine.questions);
          }
          if (this.getPrivilegedCredentials()) {
            const remoteExisting = await this.fetchAllQuestionRows();
            if (remoteExisting && remoteExisting.success && Array.isArray(remoteExisting.rows)) {
              donorPool.push(...remoteExisting.rows);
            }
          }
          if (donorPool.length > 0) {
            const remapped = this.remapMissingQuestionKeys(validList, donorPool);
            validList = remapped.list;
          }
        } catch (remapErr) {}
      }

      // LANGKAH AMAN: Unggah per-batch (20 soal) TERLEBIH DAHULU tanpa menghapus data lama di Cloud sebelum selesai!
      const upsertRes = await this.upsertQuestionRows(validList, { skipMigrationCheck: true, skipPendingMark: true });
      if (!upsertRes || !upsertRes.success || upsertRes.count !== validList.length) {
        return {
          success: false,
          queued: true,
          count: upsertRes ? upsertRes.count : 0,
          message: (upsertRes && upsertRes.message) || 'Sebagian soal gagal diunggah ke Cloud.'
        };
      }

      // Setelah SEMUA soal baru dipastikan aman di Cloud, bersihkan hanya kunci soal usang yang tidak ada di validList
      const keepKeySet = new Set(validList.map(q => String(q.id)));
      try {
        const remoteKeys = new Set();
        if (!this.questionTableMissing) {
          let from = 0;
          const PAGE = 1000;
          while (true) {
            const { data, error } = await this.client
              .from('cbt_questions')
              .select('question_key')
              .range(from, from + PAGE - 1);
            if (error || !Array.isArray(data)) break;
            data.forEach(r => { if (r && r.question_key) remoteKeys.add(String(r.question_key)); });
            if (data.length < PAGE) break;
            from += PAGE;
          }
        }
        const obsoleteKeys = Array.from(remoteKeys).filter(k => !keepKeySet.has(k));
        if (obsoleteKeys.length > 0) {
          await this.deleteQuestionRows(obsoleteKeys, validList);
        }
      } catch (cleanupErr) {
        console.warn('Lewati pembersihan kunci usang:', cleanupErr);
      }

      this.savePendingQuestionOps({ upserts: {}, deletes: {} });
      this.setLocalQuestionsAuthoritative(false);

      // Cerminan legacy di cbt_school_state (hanya jika ukuran ringkas < 700KB agar hemat egress & tidak melebihi batas baris D1)
      try {
        const legacyMirror = !this.securityRpcMissing
          ? validList.map(q => this.stripQuestionKeys(q))
          : validList;
        if (JSON.stringify(legacyMirror).length < 700000) {
          await this.pushStateKey('cbt_questions', legacyMirror);
        } else {
          await this.pushStateKey('cbt_questions', []);
        }
      } catch (mirrorErr) {}

      await this.markQuestionsMigrationDoneRemote();
      this._lastQuestionsRemoteStamp = '';
      return { success: true, count: validList.length };
    } catch (err) {
      return { success: false, queued: true, message: err.message };
    }
  }

  async flushPendingQuestionOps() {
    if (!this.client || !this.isConnected) return false;
    if (this._flushPromise) return this._flushPromise;

    this._flushPromise = (async () => {
      try {
        const ops = this.loadPendingQuestionOps();
        const pendingUpserts = Object.values(ops.upserts || {});
        const pendingDeletes = Object.keys(ops.deletes || {});

        if (pendingUpserts.length === 0 && pendingDeletes.length === 0) return true;

        if (pendingUpserts.length > 0) {
          await this.upsertQuestionRows(pendingUpserts, { skipPendingMark: true });
        }
        for (const delKey of pendingDeletes) {
          await this.deleteQuestionRow(delKey);
        }
        return true;
      } finally {
        this._flushPromise = null;
      }
    })();

    return this._flushPromise;
  }

  _canonicalSubjectGroup(rawSub) {
    const clean = String(rawSub || '')
      .trim()
      .toLowerCase()
      .replace(/&/g, ' dan ')
      .replace(/[.,:/()\-]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!clean || clean === 'umum') return '';
    if (
      clean === 'paibp' ||
      clean === 'pai' ||
      clean === 'agama' ||
      clean === 'agama islam' ||
      /^pendidikan agama(\s+islam)?(\s+dan|\s+budi|\s*$)/.test(clean)
    ) {
      return 'paibp';
    }
    if (
      clean === 'ppkn' ||
      clean === 'pkn' ||
      /^pendidikan pancasila(\s+dan)?(\s+kewarganegaraan)?$/.test(clean) ||
      clean === 'pendidikan kewarganegaraan'
    ) {
      return 'ppkn';
    }
    if (
      clean === 'pjok' ||
      clean === 'penjas' ||
      clean === 'penjasorkes' ||
      clean.startsWith('pendidikan jasmani')
    ) {
      return 'pjok';
    }
    if (clean === 'ipa' || clean.includes('ilmu pengetahuan alam')) return 'ipa';
    if (clean === 'ips' || clean.includes('ilmu pengetahuan sosial')) return 'ips';
    if (
      clean === 'bahasa indonesia' ||
      clean === 'b indonesia' ||
      clean === 'b indo' ||
      clean === 'bindo' ||
      clean === 'bin'
    ) {
      return 'bindo';
    }
    if (clean === 'bahasa inggris' || clean === 'b inggris' || clean === 'bing') return 'bing';
    if (clean === 'bahasa jawa' || clean === 'b jawa' || clean === 'basa jawa') return 'bjawa';
    if (clean === 'matematika' || clean === 'mtk') return 'mtk';
    if (clean === 'informatika' || clean === 'tik') return 'informatika';
    if (clean === 'seni budaya' || clean === 'sbk') return 'seni_budaya';
    return '';
  }

  _defaultMatchesSubject(qSub, targetSub) {
    const a = String(qSub || '').trim().toLowerCase();
    const b = String(targetSub || '').trim().toLowerCase();
    if (!a || !b || a === '-' || b === '-') return false;
    if (a === b) return true;
    const grpA = this._canonicalSubjectGroup(a);
    const grpB = this._canonicalSubjectGroup(b);
    if (grpA && grpB && grpA === grpB) return true;
    const acA = (a.match(/\(([^)]+)\)/) || [])[1] || '';
    const acB = (b.match(/\(([^)]+)\)/) || [])[1] || '';
    if (acA && acA.trim() === b) return true;
    if (acB && acB.trim() === a) return true;
    const baseA = a.replace(/\s*\([^)]*\)/g, '').trim();
    const baseB = b.replace(/\s*\([^)]*\)/g, '').trim();
    return Boolean(baseA && baseB && baseA === baseB);
  }

  async fetchQuestionRowsForSubject(subject, options = {}) {
    const cleanSub = String(subject || '').trim();
    if (!cleanSub) return this.fetchAllQuestionRows(options);
    if (!this.client || !this.isConnected) {
      return { success: false, rows: [] };
    }
    if (this.questionTableMissing || this.getPrivilegedCredentials()) {
      return this.fetchAllQuestionRows(options);
    }

    const matchFn = typeof options.subjectMatcher === 'function'
      ? options.subjectMatcher
      : ((qSub, tSub) => this._defaultMatchesSubject(qSub, tSub));

    try {
      const metaRows = [];
      let from = 0;
      const PAGE = 1000;
      while (true) {
        const { data, error } = await this.client
          .from('cbt_questions')
          .select('question_key, subject, updated_at')
          .range(from, from + PAGE - 1);

        if (error) {
          if (this.isMissingQuestionsTableError(error)) {
            this.questionTableMissing = true;
          }
          return this.fetchAllQuestionRows(options);
        }
        if (Array.isArray(data)) metaRows.push(...data);
        if (!Array.isArray(data) || data.length < PAGE) break;
        from += PAGE;
      }

      if (metaRows.length === 0) {
        return this.fetchAllQuestionRows(options);
      }

      const targetKeys = metaRows
        .filter(r => r && r.question_key && matchFn(r.subject, cleanSub))
        .map(r => String(r.question_key));

      if (targetKeys.length === 0) {
        this.markQuestionsMigrationDoneLocal();
        return {
          success: true,
          rows: [],
          partialSubject: cleanSub,
          source: 'cbt_questions_subject'
        };
      }

      const rowMap = new Map();
      const CHUNK = 100;
      for (let i = 0; i < targetKeys.length; i += CHUNK) {
        const keySlice = targetKeys.slice(i, i + CHUNK);
        const { data, error } = await this.client
          .from('cbt_questions')
          .select('question_key, updated_at, raw_data')
          .in('question_key', keySlice);
        if (error) {
          return this.fetchAllQuestionRows(options);
        }
        if (Array.isArray(data)) {
          data.forEach(r => {
            if (r && r.raw_data && typeof r.raw_data === 'object' && r.raw_data.id !== undefined) {
              const obj = (!r.raw_data.updatedAt && r.updated_at)
                ? { ...r.raw_data, updatedAt: r.updated_at }
                : r.raw_data;
              rowMap.set(String(obj.id), options.stripKeys ? this.stripQuestionKeys(obj) : obj);
            }
          });
        }
      }

      this.markQuestionsMigrationDoneLocal();
      return {
        success: true,
        rows: this.sortQuestionsList(Array.from(rowMap.values())),
        partialSubject: cleanSub,
        source: 'cbt_questions_subject'
      };
    } catch (err) {
      console.warn('Gagal fetchQuestionRowsForSubject:', err);
      return this.fetchAllQuestionRows(options);
    }
  }

  async fetchAllQuestionRows(options = {}) {
    if (!this.client || !this.isConnected) {
      return { success: false, rows: [] };
    }

    const rowMap = new Map();
    const putRow = (qObj, updatedAtFallback = '') => {
      if (!qObj || typeof qObj !== 'object' || qObj.id === undefined || qObj.id === null) return false;
      const k = String(qObj.id);
      const prev = rowMap.get(k);
      const nextTs = String(qObj.updatedAt || updatedAtFallback || '');
      const prevTs = prev ? String(prev.updatedAt || '') : '';
      if (!prev || (!prevTs && nextTs) || (nextTs && nextTs >= prevTs)) {
        rowMap.set(k, updatedAtFallback && !qObj.updatedAt ? { ...qObj, updatedAt: updatedAtFallback } : qObj);
        return true;
      }
      return false;
    };

    try {
      const creds = this.getPrivilegedCredentials();
      if (creds && !this.securityRpcMissing) {
        let vaultRes = await this.fetchTeacherQuestionsRpc(creds.identifier, creds.pin);
        if (
          vaultRes &&
          !vaultRes.success &&
          vaultRes.not_seeded &&
          typeof window !== 'undefined' &&
          window.cbtAdmin &&
          typeof window.cbtAdmin.isSuperAdminUser === 'function' &&
          window.cbtAdmin.isSuperAdminUser()
        ) {
          await this.pushStateKey('cbt_teachers_list', window.cbtAdmin.getAllTeachers());
          vaultRes = await this.fetchTeacherQuestionsRpc(creds.identifier, creds.pin);
        }
        if (vaultRes && vaultRes.success && Array.isArray(vaultRes.rows)) {
          vaultRes.rows.forEach(q => putRow(q));
          if (rowMap.size > 0) {
            this.markQuestionsMigrationDoneLocal();
          }
          return {
            success: true,
            rows: this.sortQuestionsList(Array.from(rowMap.values())),
            source: 'cbt_question_vault'
          };
        }
        if (vaultRes && !vaultRes.rpcUnavailable && !options.allowStrippedFallback) {
          return {
            success: false,
            vaultError: true,
            unauthorized: Boolean(vaultRes.unauthorized),
            cloudRestricted: Boolean(vaultRes.cloudRestricted),
            message: vaultRes.message || 'Gagal membaca brankas kunci soal dari server.',
            rows: []
          };
        }
      }

      let primaryOk = false;
      if (!this.questionTableMissing) {
        let from = 0;
        const PAGE = 1000;
        primaryOk = true;

        while (true) {
          const { data, error } = await this.client
            .from('cbt_questions')
            .select('question_key, updated_at, raw_data')
            .range(from, from + PAGE - 1);

          if (error) {
            if (this.isMissingQuestionsTableError(error)) {
              this.questionTableMissing = true;
            }
            primaryOk = false;
            break;
          }

          if (Array.isArray(data)) {
            data.forEach(r => {
              if (r && r.raw_data && typeof r.raw_data === 'object') {
                putRow(r.raw_data, r.updated_at || '');
              }
            });
          }
          if (!Array.isArray(data) || data.length < PAGE) break;
          from += PAGE;
        }
      }

      let migrationDoneLocal = false;
      try {
        migrationDoneLocal = localStorage.getItem(this.questionsMigrationStorageKey) === '1';
      } catch (e) {}

      const skipFallbackScan = Boolean(
        primaryOk &&
        !this.questionTableMissing &&
        rowMap.size > 0 &&
        migrationDoneLocal &&
        !options.includeFallbackRows
      );

      const fallbackToPromote = [];
      let fbOk = true;
      if (!skipFallbackScan) {
        let fbFrom = 0;
        const FB_PAGE = 1000;
        while (true) {
          const { data: fbData, error: fbErr } = await this.client
            .from('cbt_exam_results')
            .select('exam_title, completed_at, raw_data, id')
            .eq('student_nisn', '__CBT_QUESTION_ROW__')
            .order('id', { ascending: false })
            .range(fbFrom, fbFrom + FB_PAGE - 1);

          if (fbErr || !Array.isArray(fbData)) {
            if (fbErr) fbOk = false;
            break;
          }
          fbData.forEach(r => {
            if (r && r.raw_data && typeof r.raw_data === 'object') {
              const updated = putRow(r.raw_data, r.completed_at || '');
              if (primaryOk && updated) {
                fallbackToPromote.push(rowMap.get(String(r.raw_data.id)));
              }
            }
          });
          if (fbData.length < FB_PAGE) break;
          fbFrom += FB_PAGE;
        }
      }

      if (!primaryOk && !fbOk) {
        return { success: false, rows: [] };
      }

      // Jika tabel cbt_questions sudah aktif dan ada sisa soal di fallback, promosikan otomatis ke cbt_questions
      if (primaryOk && !this.questionTableMissing && fallbackToPromote.length > 0 && creds) {
        try {
          const promotePayloads = fallbackToPromote.map(q => this.buildQuestionRowPayload(q));
          const { error: promErr } = await this.client
            .from('cbt_questions')
            .upsert(promotePayloads, { onConflict: 'question_key' });
          if (!promErr) {
            await this.client
              .from('cbt_exam_results')
              .delete()
              .eq('student_nisn', '__CBT_QUESTION_ROW__')
              .in('exam_title', promotePayloads.map(p => p.question_key));
          }
        } catch (e) {}
      }

      if (rowMap.size > 0) {
        this.markQuestionsMigrationDoneLocal();
      }

      let rows = this.sortQuestionsList(Array.from(rowMap.values()));
      if (!creds && options.stripKeys) {
        rows = rows.map(q => this.stripQuestionKeys(q));
      }

      return {
        success: true,
        rows,
        source: this.questionTableMissing ? 'fallback_rows' : 'cbt_questions'
      };
    } catch (err) {
      console.warn('Gagal fetchAllQuestionRows:', err);
      return { success: false, rows: [] };
    }
  }

  // Ambil daftar guru/siswa ke memori sementara HANYA saat fallback login (ketika RPC v3.38 belum aktif)
  async pullAuthDirectoryFallback() {
    if (!this.client || !this.isConnected) {
      return { success: false, state: {} };
    }
    const dirMap = {};
    const targetKeys = ['cbt_teachers_list', 'cbt_students_list', 'cbt_config'];
    try {
      if (!this.stateTableMissing) {
        const { data, error } = await this.client
          .from('cbt_school_state')
          .select('key, value')
          .in('key', targetKeys);
        if (!error && Array.isArray(data)) {
          data.forEach(row => {
            if (row && row.key && row.value !== undefined && row.value !== null) {
              dirMap[row.key] = row.value;
            }
          });
        } else if (error) {
          if (this.isCloudRestrictionError(error)) {
            this.lastCloudRestrictionMessage = String(error.message || 'Cloud database restricted');
            return { success: false, cloudRestricted: true, message: error.message, state: {} };
          }
          if (this.isMissingTableError(error)) {
            this.stateTableMissing = true;
          }
        }
      }

      if (Object.keys(dirMap).length === 0) {
        const { data: fbData, error: fbError } = await this.client
          .from('cbt_exam_results')
          .select('student_name, raw_data, id')
          .eq('student_nisn', '__CBT_STATE__')
          .in('student_name', targetKeys)
          .order('id', { ascending: false });
        if (!fbError && Array.isArray(fbData)) {
          fbData.forEach(row => {
            if (row && row.student_name && row.raw_data !== undefined && dirMap[row.student_name] === undefined) {
              dirMap[row.student_name] = row.raw_data;
            }
          });
        } else if (fbError && this.isCloudRestrictionError(fbError)) {
          this.lastCloudRestrictionMessage = String(fbError.message || 'Cloud database restricted');
          return { success: false, cloudRestricted: true, message: fbError.message, state: {} };
        }
      }
      return { success: true, state: dirMap };
    } catch (e) {
      return { success: false, cloudRestricted: this.isCloudRestrictionError(e), state: {} };
    }
  }

  async checkActiveDeviceSessionConflict(nisn, subject, deviceId) {
    if (!this.client || !this.isConnected || !nisn || !subject) {
      return { conflict: false };
    }
    const sessionKey = this.buildSessionKey(nisn, subject);
    const maxStaleMs = 120000;
    try {
      let rowObj = null;
      if (!this.sessionTableMissing) {
        const { data, error } = await this.client
          .from('cbt_student_sessions')
          .select('*')
          .eq('session_key', sessionKey)
          .limit(1);
        if (!error && Array.isArray(data) && data[0]) {
          rowObj = data[0].raw_data && typeof data[0].raw_data === 'object'
            ? { ...data[0].raw_data, status: data[0].status, updatedAt: data[0].updated_at || data[0].raw_data.updatedAt }
            : { status: data[0].status, updatedAt: data[0].updated_at };
        } else if (this.isMissingSessionTableError(error)) {
          this.sessionTableMissing = true;
        }
      }

      if (!rowObj && this.sessionTableMissing) {
        const { data: fbData } = await this.client
          .from('cbt_exam_results')
          .select('finish_reason, completed_at, raw_data')
          .eq('exam_title', '__CBT_LIVE_SESSION__')
          .eq('student_nisn', String(nisn).trim())
          .eq('subject', String(subject).trim())
          .order('id', { ascending: false })
          .limit(1);
        if (Array.isArray(fbData) && fbData[0]) {
          rowObj = fbData[0].raw_data && typeof fbData[0].raw_data === 'object'
            ? fbData[0].raw_data
            : { status: fbData[0].finish_reason, updatedAt: fbData[0].completed_at };
        }
      }

      if (!rowObj || rowObj.status !== 'in_progress') return { conflict: false };
      const remoteDevice = String(rowObj.deviceId || '').trim();
      const updatedMs = Date.parse(rowObj.updatedAt || '');
      if (remoteDevice && deviceId && remoteDevice !== String(deviceId).trim() && Number.isFinite(updatedMs)) {
        if ((Date.now() - updatedMs) < maxStaleMs) {
          return { conflict: true, session: rowObj };
        }
      }
      return { conflict: false };
    } catch (e) {
      return { conflict: false };
    }
  }

  async inspectCloudStateSnapshot() {
    if (!this.client || !this.isConnected) {
      return { success: false, stateMap: {}, questionsCount: 0 };
    }
    const stateMap = {};
    let questionsCount = 0;
    try {
      if (!this.stateTableMissing) {
        const { data, error } = await this.client
          .from('cbt_school_state')
          .select('key, value')
          .in('key', ['cbt_teachers_list', 'cbt_students_list', 'cbt_exam_schedules', 'cbt_school_config', 'cbt_questions']);
        if (!error && Array.isArray(data)) {
          data.forEach(r => {
            if (r && r.key && r.value !== undefined) stateMap[r.key] = r.value;
          });
        }
      }
      if (!this.questionTableMissing) {
        const { count, error } = await this.client
          .from('cbt_questions')
          .select('question_key', { count: 'exact', head: true });
        if (!error && typeof count === 'number') {
          questionsCount = count;
        }
      }
      if (questionsCount === 0 && Array.isArray(stateMap.cbt_questions)) {
        questionsCount = stateMap.cbt_questions.length;
      }
      return { success: true, stateMap, questionsCount };
    } catch (e) {
      return { success: false, stateMap, questionsCount: 0 };
    }
  }

  async callPgRescue(action = 'inspect', credOverride = null) {
    const creds = credOverride && credOverride.identifier && credOverride.pin
      ? credOverride
      : this.getPrivilegedCredentials();
    if (!creds || !creds.identifier || !creds.pin) {
      return { ok: false, message: 'Kredensial Super Admin tidak ditemukan di sesi aktif.' };
    }
    const candidates = [
      this._normalizeUrl(this.config?.supabaseUrl),
      this._normalizeUrl(this.config?.fallbackUrl),
      resolveDefaultCloudProxyUrl()
    ].filter((u, idx, arr) => u && arr.indexOf(u) === idx && this.isProxyUrl(u));

    if (candidates.length === 0) {
      return { ok: false, message: 'Endpoint PostgreSQL Proxy (/api/supabase-proxy) tidak aktif.' };
    }

    let lastMsg = 'Gagal menghubungi server PostgreSQL.';
    for (const baseUrl of candidates) {
      try {
        const resp = await fetch(`${baseUrl}/__cbt-pg-rescue`, {
          method: 'POST',
          cache: 'no-store',
          headers: {
            'Content-Type': 'application/json',
            ...(this.config?.supabaseKey ? { apikey: this.config.supabaseKey } : {})
          },
          body: JSON.stringify({
            action,
            identifier: creds.identifier,
            pin: creds.pin
          })
        });
        const data = await resp.json().catch(() => ({}));
        if (resp.ok && data && data.ok) {
          return { ...data, sourceUrl: baseUrl };
        }
        if (data && data.message) lastMsg = data.message;
        if (resp.status === 403 || resp.status === 400) {
          return { ok: false, status: resp.status, message: lastMsg };
        }
      } catch (e) {
        lastMsg = e && e.message ? e.message : lastMsg;
      }
    }
    return { ok: false, message: lastMsg };
  }

  // Kirim seluruh data sekolah dari perangkat saat ini ke Cloud Supabase (dengan pengaman anti-timpa data contoh/kosong)
  async pushAllSchoolState(options = {}) {
    if (!this.client || !this.isConnected) {
      return { success: false, message: "Supabase Cloud belum terhubung." };
    }

    const isSuperAdmin = Boolean(
      typeof window !== 'undefined' &&
      window.cbtAdmin &&
      typeof window.cbtAdmin.isSuperAdminUser === 'function' &&
      window.cbtAdmin.isSuperAdminUser()
    );

    const localTeachers = (isSuperAdmin && typeof window !== 'undefined' && window.cbtAdmin && typeof window.cbtAdmin.getAllTeachers === 'function')
      ? (window.cbtAdmin.getAllTeachers() || [])
      : [];
    const localStudents = (isSuperAdmin && typeof window !== 'undefined' && window.studentManager && typeof window.studentManager.getAllStudents === 'function')
      ? (window.studentManager.getAllStudents() || [])
      : [];
    const localSchedules = (typeof window !== 'undefined' && window.cbtAdmin && Array.isArray(window.cbtAdmin.schedules))
      ? window.cbtAdmin.schedules
      : [];
    const localQuestionsSnapshot = (typeof window !== 'undefined' && window.examEngine && Array.isArray(window.examEngine.questions))
      ? window.examEngine.questions
      : [];

    const localIsSampleStudents = (typeof window !== 'undefined' && typeof window.isSampleStudentRoster === 'function')
      ? window.isSampleStudentRoster(localStudents)
      : (localStudents.length <= 15);
    const localIsDefaultTeachers = (typeof window !== 'undefined' && window.cbtAdmin && typeof window.cbtAdmin.isDefaultTeachersOnly === 'function')
      ? window.cbtAdmin.isDefaultTeachersOnly(localTeachers)
      : false;
    const localIsDefaultQuestions = (typeof window !== 'undefined' && window.examEngine && typeof window.examEngine.isDefaultQuestionsOnly === 'function')
      ? window.examEngine.isDefaultQuestionsOnly(localQuestionsSnapshot)
      : false;

    const forceOverwriteSample = Boolean(options && options.forceOverwriteSample);
    const bypassOverwriteGuard = Boolean(options && options.bypassOverwriteGuard);

    let cloudCheck = { success: false, stateMap: {}, questionsCount: 0 };
    if (isSuperAdmin) {
      cloudCheck = await this.inspectCloudStateSnapshot();
    }
    const cloudStateMap = cloudCheck.stateMap || {};
    const cloudTeachers = Array.isArray(cloudStateMap.cbt_teachers_list) ? cloudStateMap.cbt_teachers_list : [];
    const cloudStudents = Array.isArray(cloudStateMap.cbt_students_list) ? cloudStateMap.cbt_students_list : [];
    const cloudSchedules = Array.isArray(cloudStateMap.cbt_exam_schedules) ? cloudStateMap.cbt_exam_schedules : [];
    const cloudQuestionsCount = Number(cloudCheck.questionsCount || 0);

    const cloudIsSampleStudents = (typeof window !== 'undefined' && typeof window.isSampleStudentRoster === 'function')
      ? window.isSampleStudentRoster(cloudStudents)
      : (cloudStudents.length <= 15);
    const cloudIsDefaultTeachers = (typeof window !== 'undefined' && window.cbtAdmin && typeof window.cbtAdmin.isDefaultTeachersOnly === 'function')
      ? window.cbtAdmin.isDefaultTeachersOnly(cloudTeachers)
      : false;

    if (isSuperAdmin && cloudCheck.success && !bypassOverwriteGuard) {
      const sampleOverRealStudents = !forceOverwriteSample && localIsSampleStudents && cloudStudents.length > 0 && !cloudIsSampleStudents;
      const defaultOverCustomTeachers = !forceOverwriteSample && localIsDefaultTeachers && cloudTeachers.length > 0 && !cloudIsDefaultTeachers;
      const shrinkingStudents = cloudStudents.length > localStudents.length;
      const shrinkingQuestions = cloudQuestionsCount > Math.max(localQuestionsSnapshot.length + 3, 15) && !this.isLocalQuestionsAuthoritative();
      const emptySchedulesOverReal = !forceOverwriteSample && localSchedules.length === 0 && cloudSchedules.length > 0;

      if (sampleOverRealStudents || defaultOverCustomTeachers || shrinkingStudents || shrinkingQuestions || emptySchedulesOverReal) {
        return {
          success: false,
          blockedBySafetyGuard: true,
          cloudCounts: {
            teachers: cloudTeachers.length,
            students: cloudStudents.length,
            schedules: cloudSchedules.length,
            questions: cloudQuestionsCount
          },
          localCounts: {
            teachers: localTeachers.length,
            students: localStudents.length,
            schedules: localSchedules.length,
            questions: localQuestionsSnapshot.length
          },
          localFlags: {
            sampleStudents: localIsSampleStudents,
            defaultTeachers: localIsDefaultTeachers,
            defaultQuestions: localIsDefaultQuestions
          },
          message:
            `PENGAMAN ANTI-TIMPA AKTIF: Data di Cloud PostgreSQL masih berisi data lebih banyak/asli ` +
            `(Siswa: ${cloudStudents.length}, Guru: ${cloudTeachers.length}, Soal: ${cloudQuestionsCount}), ` +
            `sedangkan di browser ini hanya (${localStudents.length} siswa${localIsSampleStudents ? ' bawaan/contoh' : ''}, ${localTeachers.length} guru${localIsDefaultTeachers ? ' bawaan' : ''}, ${localQuestionsSnapshot.length} soal). ` +
            `Pengiriman otomatis dibatalkan agar data Cloud tidak hilang.`
        };
      }
    }

    // Pastikan cbt_teachers_list & identitas dikirim PALING PERTAMA agar RPC cbt_sync_token_vault & cbt_sync_question_vault
    // langsung mengenali kredensial Admin saat migrasi ke database Cloud baru yang masih kosong!
    const entries = [];
    if (isSuperAdmin) {
      if (window.cbtAdmin && (forceOverwriteSample || !localIsDefaultTeachers || cloudTeachers.length === 0 || cloudIsDefaultTeachers)) {
        entries.push(['cbt_teachers_list', localTeachers]);
      }
      if (window.studentManager && (forceOverwriteSample || !localIsSampleStudents || cloudStudents.length === 0 || cloudIsSampleStudents)) {
        entries.push(['cbt_students_list', localStudents]);
      }
    }
    entries.push(
      ['cbt_school_config', window.cbtAdmin ? window.cbtAdmin.getSchoolConfig() : null],
      ['cbt_config', window.examEngine ? window.examEngine.config : null]
    );
    if (localSchedules.length > 0 || cloudSchedules.length === 0 || forceOverwriteSample) {
      entries.push(['cbt_exam_schedules', window.cbtAdmin ? window.cbtAdmin.schedules : null]);
    }

    const validEntries = entries.filter(([, val]) => val !== null && val !== undefined);

    let pushed = 0;
    let lastErrorMsg = '';
    for (const [k, v] of validEntries) {
      const res = await this.pushStateKey(k, v);
      if (res && res.success) {
        pushed++;
      } else if (res && res.message && !lastErrorMsg) {
        lastErrorMsg = res.message;
      }
    }

    await this.flushPendingQuestionOps();

    const localQuestions = window.examEngine && Array.isArray(window.examEngine.questions)
      ? [...window.examEngine.questions]
      : [];
    let mergedQuestions = [...localQuestions];
    const remoteQ = await this.fetchAllQuestionRows();
    const remoteRows = (remoteQ && remoteQ.success && Array.isArray(remoteQ.rows)) ? remoteQ.rows : [];
    const alreadyMigrated = remoteQ && remoteQ.success && (remoteRows.length > 0 || await this.isQuestionsMigrationCompleted());

    // Hanya gabungkan dari Cloud jika Cloud MEMILIKI soal (> 0) dan bukan mode otoritatif lokal (mis. baru pulihkan backup)
    if (alreadyMigrated && remoteRows.length > 0 && !this.isLocalQuestionsAuthoritative()) {
      const localById = new Map(localQuestions.filter(q => q && q.id !== undefined && q.id !== null).map(q => [String(q.id), q]));
      mergedQuestions = this.applyPendingQuestionOverlay(remoteRows).map(q => {
        const donor = q && q.id !== undefined && q.id !== null ? localById.get(String(q.id)) : null;
        return donor ? this._preserveQuestionKeys(q, donor) : q;
      });
      if (window.examEngine) {
        const sigOf = (arr) => JSON.stringify(arr.map(q => [q.id, q.updatedAt || '', q.correctAnswer ?? '', Array.isArray(q.statements) ? q.statements.map(s => s && s.correct || '') : '']));
        if (sigOf(localQuestions) !== sigOf(mergedQuestions)) {
          window.examEngine.saveQuestions(mergedQuestions, true);
        }
      }
    } else if (remoteRows.length > 0 && this.isLocalQuestionsAuthoritative()) {
      mergedQuestions = this.mergeQuestionListsById(remoteRows, localQuestions);
    }

    if (mergedQuestions.length > 0) {
      // Pastikan tidak ada kunci jawaban yang hilang atau terlepas akibat pergeseran ID/indeks sebelum dikirim ke Cloud
      const prePushRemap = this.remapMissingQuestionKeys(mergedQuestions, [...remoteRows, ...localQuestions]);
      mergedQuestions = prePushRemap.list;

      if (typeof window !== 'undefined' && window.examEngine) {
        if (typeof window.examEngine.ensureQuestionsSortOrder === 'function') {
          mergedQuestions = window.examEngine.ensureQuestionsSortOrder(mergedQuestions, { preserveExisting: true });
        }
        if (typeof window.examEngine.bindImplicitPassagesInOrder === 'function') {
          const bound = window.examEngine.bindImplicitPassagesInOrder(mergedQuestions);
          if (bound && Array.isArray(bound.list)) {
            mergedQuestions = bound.list;
          }
        }
        window.examEngine.saveQuestions(mergedQuestions, true);
      }
      const qPush = await this.upsertQuestionRows(mergedQuestions, { skipMigrationCheck: true, skipPendingMark: true });
      if (qPush && !qPush.success && qPush.message && !lastErrorMsg) {
        lastErrorMsg = qPush.message;
      }
      try {
        const legacyMirror = !this.securityRpcMissing
          ? mergedQuestions.map(q => this.stripQuestionKeys(q))
          : mergedQuestions;
        if (JSON.stringify(legacyMirror).length < 700000) {
          await this.pushStateKey('cbt_questions', legacyMirror);
        } else {
          await this.pushStateKey('cbt_questions', []);
        }
      } catch (mirrorErr) {}
      await this.markQuestionsMigrationDoneRemote();
      if (this.getPrivilegedCredentials() && !this.securityRpcMissing && mergedQuestions.some(q => !this._hasQuestionKeyMaterial(q))) {
        try {
          await this.runCloudKeyMigrationRpc(false);
        } catch (migErr) {}
      }
      if (qPush && qPush.success) {
        this.setLocalQuestionsAuthoritative(false);
        pushed++;
      }
    } else if (alreadyMigrated && remoteRows.length === 0 && localQuestions.length === 0) {
      await this.pushStateKey('cbt_questions', []);
      pushed++;
    }

    return {
      success: pushed > 0,
      count: pushed,
      message: pushed > 0 ? '' : (lastErrorMsg || 'Database PostgreSQL belum merespons. Klik Uji Koneksi Cloud untuk cek CBT_DATABASE_URL.')
    };
  }

  // Cek watermark ringan (~120 byte) untuk memastikan apakah ada perubahan pada bank soal sebelum menarik payload penuh
  async getQuestionsRemoteStamp(scopeKey = 'public') {
    if (!this.client || !this.isConnected || this.questionTableMissing) return null;
    try {
      const { data, count, error } = await this.client
        .from('cbt_questions')
        .select('updated_at', { count: 'exact' })
        .order('updated_at', { ascending: false })
        .limit(1);
      if (error) {
        if (this.isMissingQuestionsTableError(error)) this.questionTableMissing = true;
        return null;
      }
      const maxTs = Array.isArray(data) && data[0] ? String(data[0].updated_at || '') : '';
      return `${scopeKey}|${typeof count === 'number' ? count : -1}|${maxTs}`;
    } catch (e) {
      return null;
    }
  }

  async getCloudResultsRemoteStamp() {
    if (!this.client || !this.isConnected) return null;
    try {
      const { data, count, error } = await this.client
        .from('cbt_exam_results')
        .select('id, completed_at', { count: 'exact' })
        .neq('student_nisn', '__CBT_STATE__')
        .neq('student_nisn', '__CBT_QUESTION_ROW__')
        .neq('exam_title', '__CBT_LIVE_SESSION__')
        .order('id', { ascending: false })
        .limit(1);
      if (error) return null;
      const topId = Array.isArray(data) && data[0] ? String(data[0].id || '') : '';
      const topAt = Array.isArray(data) && data[0] ? String(data[0].completed_at || '') : '';
      return `${typeof count === 'number' ? count : -1}|${topId}|${topAt}`;
    } catch (e) {
      return null;
    }
  }

  // Ambil seluruh pengaturan, jadwal, soal, data siswa & guru terbaru dari Cloud Supabase
  // options.publicOnly = true: khusus layar login / siswa agar PIN guru, password 250 siswa & kunci soal tidak terbaca di browser siswa
  // options.includeQuestions: default false saat publicOnly=true agar halaman login/pengawas tidak mengunduh semua soal berulang kali
  async pullAllSchoolState(options = {}) {
    if (!this.client || !this.isConnected) {
      return { success: false, state: {} };
    }

    const publicOnly = Boolean(options && options.publicOnly);
    const includeQuestions = options && options.includeQuestions !== undefined
      ? Boolean(options.includeQuestions)
      : !publicOnly;
    const stateMap = {};

    try {
      await this.flushPendingQuestionOps();

      if (publicOnly && !this.tokenRpcMissing) {
        const pubRes = await this.getPublicExamConfigRpc();
        if (pubRes && pubRes.success && pubRes.state && typeof pubRes.state === 'object') {
          Object.entries(pubRes.state).forEach(([k, v]) => {
            if (v !== undefined && v !== null) {
              stateMap[k] = this.stripSensitiveStateFields(k, v);
            }
          });
        }
      }

      if (Object.keys(stateMap).length === 0 && !this.stateTableMissing) {
        let query = this.client.from('cbt_school_state').select('key, value');
        if (publicOnly) {
          query = query.in('key', this.PUBLIC_STATE_KEYS);
        }
        const { data, error } = await query;

        if (!error && Array.isArray(data)) {
          data.forEach(row => {
            if (row && row.key && row.value !== undefined && row.value !== null) {
              stateMap[row.key] = publicOnly ? this.stripSensitiveStateFields(row.key, row.value) : row.value;
            }
          });
        } else if (this.isMissingTableError(error)) {
          this.stateTableMissing = true;
        }
      }

      if (Object.keys(stateMap).length === 0) {
        // Fallback otomatis dari tabel cbt_exam_results
        let fbQuery = this.client
          .from('cbt_exam_results')
          .select('student_name, raw_data, id')
          .eq('student_nisn', '__CBT_STATE__')
          .neq('exam_title', '__CBT_LIVE_SESSION__');
        if (publicOnly) {
          fbQuery = fbQuery.in('student_name', this.PUBLIC_STATE_KEYS);
        }
        const { data: fbData, error: fbError } = await fbQuery.order('id', { ascending: false });

        if (!fbError && Array.isArray(fbData)) {
          fbData.forEach(row => {
            if (row && row.student_name && row.raw_data !== undefined && stateMap[row.student_name] === undefined) {
              stateMap[row.student_name] = publicOnly
                ? this.stripSensitiveStateFields(row.student_name, row.raw_data)
                : row.raw_data;
            }
          });
        }
      }

      // Jika Admin/Guru/Pengawas terautentikasi (publicOnly = false), isi token dari Brankas Server
      if (!publicOnly) {
        const creds = this.getPrivilegedCredentials();
        if (creds && !this.tokenRpcMissing) {
          const vaultTok = await this.fetchTokenVaultRpc(creds.identifier, creds.pin);
          if (vaultTok && vaultTok.success && !vaultTok.rpcUnavailable) {
            if (vaultTok.configToken && stateMap.cbt_config && typeof stateMap.cbt_config === 'object') {
              stateMap.cbt_config = { ...stateMap.cbt_config, examToken: vaultTok.configToken };
            }
            if (vaultTok.scheduleTokens && typeof vaultTok.scheduleTokens === 'object' && Array.isArray(stateMap.cbt_exam_schedules)) {
              stateMap.cbt_exam_schedules = stateMap.cbt_exam_schedules.map(sch => {
                if (!sch || typeof sch !== 'object') return sch;
                const serverTok = vaultTok.scheduleTokens[String(sch.id || '')];
                return serverTok ? { ...sch, token: serverTok } : sch;
              });
            }
          }
        }
      } else {
        // Sabuk pengaman ekstra: pastikan mode publik/siswa tidak pernah membawa token ke browser
        if (stateMap.cbt_config) stateMap.cbt_config = this.stripSensitiveStateFields('cbt_config', stateMap.cbt_config);
        if (stateMap.cbt_exam_schedules) stateMap.cbt_exam_schedules = this.stripSensitiveStateFields('cbt_exam_schedules', stateMap.cbt_exam_schedules);
      }

      // Sinkronkan URL Proxy Cadangan (mis. Hugging Face Space) dari config pusat ke semua perangkat siswa/guru
      if (stateMap.cbt_config && typeof stateMap.cbt_config.fallbackProxyUrl === 'string') {
        const syncedFb = this._normalizeUrl(stateMap.cbt_config.fallbackProxyUrl);
        if ((!syncedFb || /^https?:\/\//i.test(syncedFb)) && syncedFb !== this._normalizeUrl(this.config?.fallbackUrl)) {
          this.config = { ...this.config, fallbackUrl: syncedFb };
          try {
            localStorage.setItem('cbt_supabase_config', JSON.stringify(this.config));
          } catch (e) {}
        }
      }

      let hadQuestionVaultError = false;
      let remoteQuestionsCount = 0;

      // Ambil soal per-baris dari cbt_questions / brankas soal guru HANYA jika diminta (hemat Egress Supabase!)
      if (includeQuestions) {
        const creds = this.getPrivilegedCredentials();
        const scopeKey = creds && creds.identifier ? `staff:${creds.identifier}` : 'public';
        const qRes = await this.fetchAllQuestionRows();
        hadQuestionVaultError = Boolean(qRes && !qRes.success);
        const remoteRows = (qRes && qRes.success && Array.isArray(qRes.rows)) ? qRes.rows : [];
        remoteQuestionsCount = remoteRows.length;
        const localQuestions = (typeof window !== 'undefined' && window.examEngine && Array.isArray(window.examEngine.questions))
          ? window.examEngine.questions
          : [];

        if (remoteRows.length > 0) {
          stateMap.cbt_questions = remoteRows;
          stateMap.cbt_questions_migrated = true;
          const stamp = await this.getQuestionsRemoteStamp(scopeKey);
          if (stamp) this._lastQuestionsRemoteStamp = stamp;
        } else if (Array.isArray(stateMap.cbt_questions) && stateMap.cbt_questions.length > 0) {
          // Pulihkan dari cerminan legacy cbt_school_state bila tabel cbt_questions masih 0 baris
          if (!publicOnly) {
            await this.upsertQuestionRows(stateMap.cbt_questions, { skipMigrationCheck: true, skipPendingMark: true });
            await this.markQuestionsMigrationDoneRemote();
          }
          stateMap.cbt_questions_migrated = true;
          remoteQuestionsCount = stateMap.cbt_questions.length;
        } else if (qRes && qRes.success && remoteRows.length === 0 && localQuestions.length > 0) {
          // PERLINDUNGAN ANTI-HAPUS: Cloud cbt_questions kosong (0 baris), JANGAN timpa soal lokal yang masih ada!
          const isLocalDefaultQ = typeof window !== 'undefined' && window.examEngine && typeof window.examEngine.isDefaultQuestionsOnly === 'function'
            ? window.examEngine.isDefaultQuestionsOnly(localQuestions)
            : false;
          if (!publicOnly && !isLocalDefaultQ && (this.isLocalQuestionsAuthoritative() || this.hasPendingQuestionUpserts())) {
            await this.upsertQuestionRows(localQuestions, { skipMigrationCheck: true, skipPendingMark: true });
          }
        }
      }

      return { success: true, state: stateMap, hadQuestionVaultError, remoteQuestionsCount };
    } catch (err) {
      console.warn("Gagal pullAllSchoolState:", err);
      return { success: false, state: stateMap, hadQuestionVaultError: true, remoteQuestionsCount: 0 };
    }
  }

  isMissingSessionTableError(error) {
    if (!error) return false;
    const msg = String(error.message || '').toLowerCase();
    return (
      error.code === '42P01' ||
      error.code === 'PGRST205' ||
      (msg.includes('cbt_student_sessions') && (msg.includes('does not exist') || msg.includes('not find the table') || msg.includes('schema cache')))
    );
  }

  buildSessionKey(nisn, subject) {
    const n = String(nisn || '').trim().toUpperCase();
    const s = String(subject || '').trim().toLowerCase();
    return `${n}__${s}`;
  }

  _getSessionStatusRank(status) {
    const st = String(status || '').trim().toLowerCase();
    if (st === 'completed') return 3;
    if (st === 'in_progress') return 2;
    if (st === 'logged_in') return 1;
    return 0;
  }

  _parseSessionTimeMs(rawTs) {
    if (!rawTs) return 0;
    if (typeof rawTs === 'number' && Number.isFinite(rawTs)) return rawTs;
    const s = String(rawTs).trim();
    if (!s) return 0;
    const direct = Date.parse(s);
    if (Number.isFinite(direct)) return direct;
    // Format lokal Indonesia: DD/MM/YYYY, HH.MM.SS atau DD/MM/YYYY HH:MM:SS
    const m = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})(?:[,\s]+(\d{1,2})[\.:](\d{1,2})(?:[\.:](\d{1,2}))?)?/);
    if (m) {
      const dt = new Date(
        parseInt(m[3], 10),
        parseInt(m[2], 10) - 1,
        parseInt(m[1], 10),
        parseInt(m[4] || '0', 10),
        parseInt(m[5] || '0', 10),
        parseInt(m[6] || '0', 10)
      );
      if (!isNaN(dt.getTime())) return dt.getTime();
    }
    return 0;
  }

  _shouldSessionOverride(prev, next) {
    if (!prev) return true;
    const prevAtt = Math.max(1, parseInt(prev.attemptNumber, 10) || 1);
    const nextAtt = Math.max(1, parseInt(next.attemptNumber, 10) || 1);
    if (nextAtt !== prevAtt) return nextAtt > prevAtt;

    const prevRank = this._getSessionStatusRank(prev.status);
    const nextRank = this._getSessionStatusRank(next.status);
    if (prevRank === 3 && nextRank < 3) return false;
    if (nextRank === 3 && prevRank < 3) return true;
    if (nextRank !== prevRank) return nextRank > prevRank;

    const prevMs = this._parseSessionTimeMs(prev.updatedAt || prev.completedAt || prev.startedAt || prev.loginAt);
    const nextMs = this._parseSessionTimeMs(next.updatedAt || next.completedAt || next.startedAt || next.loginAt);
    if (nextMs && prevMs && nextMs !== prevMs) return nextMs > prevMs;
    return String(next.updatedAt || '') >= String(prev.updatedAt || '');
  }

  saveLocalStudentSession(sessionObj) {
    if (!sessionObj || !sessionObj.nisn) return;
    try {
      const key = this.buildSessionKey(sessionObj.nisn, sessionObj.subject);
      this._recentlyRemovedSessionKeys.delete(key);
      const list = JSON.parse(localStorage.getItem('cbt_local_student_sessions') || '[]');
      const arr = Array.isArray(list) ? list : [];
      const prev = arr.find(x => this.buildSessionKey(x.nisn, x.subject) === key);
      const nextItem = { ...sessionObj, sessionKey: key };
      if (prev && !this._shouldSessionOverride(prev, nextItem)) {
        return;
      }
      const filtered = arr.filter(x => this.buildSessionKey(x.nisn, x.subject) !== key);
      filtered.unshift(nextItem);
      localStorage.setItem('cbt_local_student_sessions', JSON.stringify(filtered.slice(0, 500)));
    } catch (e) {}
  }

  removeLocalStudentSession(nisn, subject) {
    try {
      const cleanNisn = String(nisn || '').trim().toUpperCase();
      const cleanSub = String(subject || '').trim().toLowerCase();
      const key = this.buildSessionKey(nisn, subject);
      this._recentlyRemovedSessionKeys.set(key, Date.now());
      const list = JSON.parse(localStorage.getItem('cbt_local_student_sessions') || '[]');
      const filtered = Array.isArray(list)
        ? list.filter(x => {
            const xNisn = String(x?.nisn || '').trim().toUpperCase();
            if (xNisn !== cleanNisn) return true;
            if (!cleanSub) return false;
            return !this._defaultMatchesSubject(x?.subject, cleanSub) && String(x?.subject || '').trim().toLowerCase() !== cleanSub;
          })
        : [];
      localStorage.setItem('cbt_local_student_sessions', JSON.stringify(filtered));
    } catch (e) {}
  }

  getLocalStudentSessions() {
    try {
      const list = JSON.parse(localStorage.getItem('cbt_local_student_sessions') || '[]');
      return Array.isArray(list) ? list : [];
    } catch (e) {
      return [];
    }
  }

  // Kirim status login / sedang mengerjakan / selesai siswa secara real-time
  async upsertStudentSession(sessionObj) {
    if (!sessionObj || !sessionObj.nisn) return { success: false };
    const sessionKey = this.buildSessionKey(sessionObj.nisn, sessionObj.subject);
    const cappedViolationLogs = Array.isArray(sessionObj.violationLogs) ? sessionObj.violationLogs.slice(-10) : undefined;
    const cappedCheatLogs = Array.isArray(sessionObj.cheatLogs) ? sessionObj.cheatLogs.slice(-10) : undefined;
    const enriched = {
      ...sessionObj,
      ...(cappedViolationLogs ? { violationLogs: cappedViolationLogs } : {}),
      ...(cappedCheatLogs ? { cheatLogs: cappedCheatLogs } : {}),
      sessionKey,
      updatedAt: sessionObj.updatedAt || new Date().toISOString()
    };
    this.saveLocalStudentSession(enriched);
    this._lastSessionsCache = { at: 0, res: null };

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return {
        success: !this.isCloudConfigured(),
        localOnly: true,
        networkError: Boolean(this.isCloudConfigured()),
        message: 'Perangkat sedang offline.'
      };
    }

    if (!this.client || !this.isConnected) return { success: true, localOnly: true };

    const statusRank = this._getSessionStatusRank(enriched.status);
    const isFinalStatus = statusRank >= 3;
    const inflightRank = this._inflightSessionHeartbeats.get(sessionKey) || 0;
    if (!isFinalStatus && inflightRank >= statusRank) {
      return { success: true, deduplicated: true };
    }

    this._inflightSessionHeartbeats.set(sessionKey, Math.max(inflightRank, statusRank));
    try {
      if (!this.sessionTableMissing) {
        const { error } = await this.client
          .from('cbt_student_sessions')
          .upsert({
            session_key: sessionKey,
            student_nisn: String(enriched.nisn || ''),
            student_name: String(enriched.name || '-'),
            student_class: String(enriched.class || 'Umum'),
            subject: String(enriched.subject || ''),
            status: String(enriched.status || 'logged_in'),
            attempt_number: parseInt(enriched.attemptNumber, 10) || 1,
            answered_count: parseInt(enriched.answeredCount, 10) || 0,
            total_questions: parseInt(enriched.totalQuestions, 10) || 0,
            remaining_seconds: parseInt(enriched.remainingSeconds, 10) || 0,
            cheat_count: parseInt(enriched.cheatCount, 10) || 0,
            final_score: enriched.finalScore !== undefined ? enriched.finalScore : null,
            login_at: enriched.loginAt || enriched.updatedAt,
            started_at: enriched.startedAt || null,
            completed_at: enriched.completedAt || null,
            updated_at: enriched.updatedAt,
            raw_data: enriched
          }, { onConflict: 'session_key' });

        if (!error) return { success: true };
        if (this.isMissingSessionTableError(error)) {
          this.sessionTableMissing = true;
        } else if (this.isNetworkLikeError && this.isNetworkLikeError(error)) {
          return { success: false, networkError: true, message: error.message || 'Gangguan jaringan.' };
        }
      }

      // Fallback otomatis via cbt_exam_results (tidak perlu buat tabel tambahan)
      await this.client
        .from('cbt_exam_results')
        .delete()
        .eq('exam_title', '__CBT_LIVE_SESSION__')
        .eq('student_nisn', String(enriched.nisn || ''))
        .eq('subject', String(enriched.subject || ''));

      const { error: fbErr } = await this.client
        .from('cbt_exam_results')
        .insert([{
          student_name: String(enriched.name || '-'),
          student_nisn: String(enriched.nisn || ''),
          student_class: String(enriched.class || 'Umum'),
          exam_title: '__CBT_LIVE_SESSION__',
          subject: String(enriched.subject || ''),
          final_score: enriched.finalScore !== undefined && enriched.finalScore !== null ? enriched.finalScore : 0,
          correct_count: parseInt(enriched.answeredCount, 10) || 0,
          incorrect_count: 0,
          unattempted_count: 0,
          total_questions: parseInt(enriched.totalQuestions, 10) || 0,
          cheat_count: parseInt(enriched.cheatCount, 10) || 0,
          completed_at: String(enriched.updatedAt || new Date().toISOString()),
          finish_reason: String(enriched.status || 'logged_in'),
          raw_data: enriched
        }]);

      return {
        success: !fbErr,
        networkError: Boolean(fbErr && (!this.isNetworkLikeError || this.isNetworkLikeError(fbErr))),
        message: fbErr ? fbErr.message : undefined
      };
    } catch (err) {
      return {
        success: false,
        networkError: Boolean(!this.isCloudRestrictionError || !this.isCloudRestrictionError(err)),
        message: err && err.message ? err.message : 'Gagal mengirim status sesi.'
      };
    } finally {
      if ((this._inflightSessionHeartbeats.get(sessionKey) || 0) <= statusRank) {
        this._inflightSessionHeartbeats.delete(sessionKey);
      }
    }
  }

  async removeStudentSession(nisn, subject) {
    if (!nisn) return { success: false };
    this.removeLocalStudentSession(nisn, subject);
    this._lastSessionsCache = { at: 0, res: null };
    if (!this.client || !this.isConnected) return { success: true, localOnly: true };

    const cleanNisn = String(nisn || '').trim();
    const cleanSub = String(subject || '').trim();
    const sessionKey = this.buildSessionKey(cleanNisn, cleanSub);
    this._recentlyRemovedSessionKeys.set(sessionKey, Date.now());
    try {
      if (!this.sessionTableMissing) {
        if (cleanSub) {
          await this.client
            .from('cbt_student_sessions')
            .delete()
            .eq('session_key', sessionKey);
          const { data: extraSess } = await this.client
            .from('cbt_student_sessions')
            .select('session_key, subject')
            .eq('student_nisn', cleanNisn);
          if (Array.isArray(extraSess) && extraSess.length > 0) {
            const extraKeys = extraSess
              .filter(r => this._defaultMatchesSubject(r.subject, cleanSub) || String(r.subject || '').trim().toLowerCase() === cleanSub.toLowerCase())
              .map(r => r.session_key)
              .filter(Boolean);
            if (extraKeys.length > 0) {
              extraKeys.forEach(k => this._recentlyRemovedSessionKeys.set(k, Date.now()));
              await this.client.from('cbt_student_sessions').delete().in('session_key', extraKeys);
            }
          }
        } else {
          await this.client
            .from('cbt_student_sessions')
            .delete()
            .eq('student_nisn', cleanNisn);
        }
      }
      let fbDel = this.client
        .from('cbt_exam_results')
        .delete()
        .eq('exam_title', '__CBT_LIVE_SESSION__')
        .eq('student_nisn', cleanNisn);
      if (cleanSub) fbDel = fbDel.eq('subject', cleanSub);
      await fbDel;
      return { success: true };
    } catch (err) {
      return { success: false, message: err.message };
    }
  }

  async fetchStudentSessions(options = {}) {
    const localList = this.getLocalStudentSessions();
    if (!this.client || !this.isConnected) {
      return { success: false, data: localList };
    }

    const forceFresh = Boolean(options && options.force);
    const cacheMaxAgeMs = 3500;
    if (!forceFresh && this._lastSessionsCache.res && (Date.now() - this._lastSessionsCache.at) < cacheMaxAgeMs) {
      return this._lastSessionsCache.res;
    }

    if (this._fetchSessionsPromise) {
      return this._fetchSessionsPromise;
    }

    const myPromise = (async () => {
      const sessionMap = new Map();
      const putSession = (item) => {
        if (!item || !item.nisn) return;
        const k = this.buildSessionKey(item.nisn, item.subject);
        const prev = sessionMap.get(k);
        if (this._shouldSessionOverride(prev, item)) {
          sessionMap.set(k, { ...item, sessionKey: k });
        }
      };

      try {
        let fetchedFromPrimary = false;
        if (!this.sessionTableMissing) {
          let queryRes = await this.client
            .from('cbt_student_sessions')
            .select('session_key, student_nisn, student_name, student_class, subject, status, attempt_number, answered_count, total_questions, remaining_seconds, cheat_count, final_score, login_at, started_at, completed_at, updated_at, exam_room:raw_data->>examRoom, last_violation_reason:raw_data->>lastViolationReason, last_violation_at:raw_data->>lastViolationAt, finish_reason:raw_data->>finishReason')
            .order('updated_at', { ascending: false });

          if (queryRes.error && !this.isMissingSessionTableError(queryRes.error)) {
            queryRes = await this.client
              .from('cbt_student_sessions')
              .select('*')
              .order('updated_at', { ascending: false });
          }

          const { data, error } = queryRes;
          if (!error && Array.isArray(data)) {
            fetchedFromPrimary = true;
            data.forEach(row => {
              const rawObj = row.raw_data && typeof row.raw_data === 'object' ? row.raw_data : null;
              const obj = rawObj ? {
                ...rawObj,
                nisn: rawObj.nisn || row.student_nisn,
                name: rawObj.name || row.student_name,
                class: rawObj.class || row.student_class,
                examRoom: rawObj.examRoom || row.exam_room || '',
                subject: rawObj.subject || row.subject,
                status: row.status || rawObj.status,
                attemptNumber: row.attempt_number || rawObj.attemptNumber || 1,
                answeredCount: row.answered_count ?? rawObj.answeredCount ?? 0,
                totalQuestions: row.total_questions ?? rawObj.totalQuestions ?? 0,
                remainingSeconds: row.remaining_seconds ?? rawObj.remainingSeconds ?? 0,
                cheatCount: row.cheat_count ?? rawObj.cheatCount ?? 0,
                finalScore: row.final_score ?? rawObj.finalScore,
                completedAt: row.completed_at || rawObj.completedAt || '',
                updatedAt: row.updated_at || rawObj.updatedAt || ''
              } : {
                nisn: row.student_nisn,
                name: row.student_name,
                class: row.student_class,
                examRoom: row.exam_room || '',
                subject: row.subject,
                status: row.status,
                attemptNumber: row.attempt_number,
                answeredCount: row.answered_count,
                totalQuestions: row.total_questions,
                remainingSeconds: row.remaining_seconds,
                cheatCount: row.cheat_count,
                finalScore: row.final_score,
                lastViolationReason: row.last_violation_reason || '',
                lastViolationAt: row.last_violation_at || '',
                finishReason: row.finish_reason || '',
                loginAt: row.login_at,
                startedAt: row.started_at,
                completedAt: row.completed_at,
                updatedAt: row.updated_at
              };
              putSession(obj);
            });
          } else if (this.isMissingSessionTableError(error)) {
            this.sessionTableMissing = true;
          }
        }

        if (!fetchedFromPrimary) {
          const { data: fbData, error: fbErr } = await this.client
            .from('cbt_exam_results')
            .select('student_nisn, student_name, student_class, subject, finish_reason, correct_count, total_questions, cheat_count, final_score, completed_at, raw_data')
            .eq('exam_title', '__CBT_LIVE_SESSION__')
            .order('id', { ascending: false });

          if (!fbErr && Array.isArray(fbData)) {
            fbData.forEach(row => {
              const rawObj = row.raw_data && typeof row.raw_data === 'object' ? row.raw_data : {};
              putSession({
                ...rawObj,
                nisn: row.student_nisn,
                name: row.student_name,
                class: row.student_class,
                examRoom: rawObj.examRoom || '',
                subject: row.subject,
                status: row.finish_reason || rawObj.status || 'logged_in',
                answeredCount: row.correct_count || 0,
                totalQuestions: row.total_questions || 0,
                cheatCount: row.cheat_count || 0,
                finalScore: row.final_score,
                updatedAt: row.completed_at
              });
            });
          }
        }

        const nowMs = Date.now();
        localList.forEach(loc => {
          if (!loc || !loc.nisn) return;
          const k = this.buildSessionKey(loc.nisn, loc.subject);
          const removedAt = this._recentlyRemovedSessionKeys.get(k);
          if (removedAt && (nowMs - removedAt) < 120000) return;
          if (fetchedFromPrimary) {
            // Saat server berhasil dibaca, hanya izinkan cache lokal menyempurnakan sesi yang sangat baru (< 60 detik) atau status completed
            const locMs = this._parseSessionTimeMs(loc.updatedAt || loc.completedAt || loc.loginAt);
            const isFreshLocal = locMs > 0 && (nowMs - locMs) < 60000;
            if (!sessionMap.has(k) && !isFreshLocal) return;
          }
          putSession(loc);
        });
        const outRes = { success: true, data: Array.from(sessionMap.values()) };
        this._lastSessionsCache = { at: Date.now(), res: outRes };
        return outRes;
      } catch (err) {
        return { success: false, data: localList, message: err.message };
      }
    })();

    this._fetchSessionsPromise = myPromise;
    try {
      return await myPromise;
    } finally {
      if (this._fetchSessionsPromise === myPromise) {
        this._fetchSessionsPromise = null;
      }
    }
  }

  _getDeletedResultSignatures() {
    try {
      const raw = JSON.parse(localStorage.getItem('cbt_deleted_result_sigs') || '[]');
      return new Set(Array.isArray(raw) ? raw.map(String) : []);
    } catch (e) {
      return new Set();
    }
  }

  _addDeletedResultSignatures(sigs = []) {
    try {
      const set = this._getDeletedResultSignatures();
      sigs.forEach(s => { if (s) set.add(String(s)); });
      localStorage.setItem('cbt_deleted_result_sigs', JSON.stringify(Array.from(set).slice(-500)));
    } catch (e) {}
  }

  _buildResultSignature(rec) {
    if (!rec) return '';
    if (rec._cloudRowId !== undefined && rec._cloudRowId !== null) return `ROW:${rec._cloudRowId}`;
    const nisn = String(rec.student?.nisn || rec.student_nisn || '').trim().toUpperCase();
    const subj = String(rec.subject || '').trim().toLowerCase();
    const comp = String(rec.completedAt || rec.completed_at || '').trim();
    const idStr = String(rec.id || '').trim();
    return `${idStr}__${nisn}__${subj}__${comp}`;
  }

  async deleteSingleResultFromCloud(resultRecord) {
    if (!resultRecord) return { success: false };
    const sig = this._buildResultSignature(resultRecord);
    if (sig) this._addDeletedResultSignatures([sig]);

    if (!this.client || !this.isConnected) {
      return { success: true, offlineQueued: true };
    }

    try {
      let deletedCount = 0;
      if (resultRecord._cloudRowId !== undefined && resultRecord._cloudRowId !== null) {
        const { error } = await this.client
          .from('cbt_exam_results')
          .delete()
          .eq('id', resultRecord._cloudRowId);
        if (!error) deletedCount += 1;
      }

      const nisn = String(resultRecord.student?.nisn || resultRecord.student_nisn || '').trim();
      const subj = String(resultRecord.subject || '').trim();
      const compAt = String(resultRecord.completedAt || resultRecord.completed_at || '').trim();

      if (nisn && nisn !== '__CBT_STATE__' && nisn !== '__CBT_QUESTION_ROW__') {
        let q = this.client
          .from('cbt_exam_results')
          .delete()
          .eq('student_nisn', nisn)
          .neq('exam_title', '__CBT_LIVE_SESSION__');
        if (subj) q = q.eq('subject', subj);
        if (compAt) q = q.eq('completed_at', compAt);
        const { error: qErr } = await q;
        if (!qErr) deletedCount += 1;
      }

      if (nisn && subj) {
        const sessKey = `${nisn.toUpperCase()}__${subj.toLowerCase()}`;
        await this.client
          .from('cbt_student_sessions')
          .delete()
          .eq('session_key', sessKey)
          .eq('status', 'completed');
      }

      this._lastCloudResultsStamp = '';
      return { success: true, deletedCount };
    } catch (err) {
      console.warn('Gagal hapus hasil tunggal di cloud:', err);
      return { success: false, message: err.message };
    }
  }

  async deleteAllResultsFromCloud(targetRecords = null) {
    if (Array.isArray(targetRecords) && targetRecords.length > 0) {
      const sigs = targetRecords.map(r => this._buildResultSignature(r)).filter(Boolean);
      this._addDeletedResultSignatures(sigs);
    }

    if (!this.client || !this.isConnected) {
      return { success: true, offlineOnly: true };
    }

    try {
      if (Array.isArray(targetRecords) && targetRecords.length > 0) {
        const rowIds = targetRecords
          .map(r => r._cloudRowId)
          .filter(id => id !== undefined && id !== null && id !== '');
        if (rowIds.length > 0) {
          for (let i = 0; i < rowIds.length; i += 100) {
            const chunk = rowIds.slice(i, i + 100);
            await this.client.from('cbt_exam_results').delete().in('id', chunk);
          }
        }
        // Fallback hapus berdasarkan NISN + Subject + CompletedAt jika _cloudRowId belum ada
        const withoutRowId = targetRecords.filter(r => r._cloudRowId === undefined || r._cloudRowId === null);
        for (const rec of withoutRowId) {
          const nisn = String(rec.student?.nisn || rec.student_nisn || '').trim();
          const subj = String(rec.subject || '').trim();
          const compAt = String(rec.completedAt || rec.completed_at || '').trim();
          if (nisn && nisn !== '__CBT_STATE__' && nisn !== '__CBT_QUESTION_ROW__') {
            let q = this.client
              .from('cbt_exam_results')
              .delete()
              .eq('student_nisn', nisn)
              .neq('exam_title', '__CBT_LIVE_SESSION__');
            if (subj) q = q.eq('subject', subj);
            if (compAt) q = q.eq('completed_at', compAt);
            await q;
          }
        }
        // Bersihkan sesi completed yang terkait agar siswa dapat ikut ulang bila diperlukan & monitoring bersih
        const sessKeys = [...new Set(targetRecords.map(r => {
          const n = String(r.student?.nisn || r.student_nisn || '').trim().toUpperCase();
          const s = String(r.subject || '').trim().toLowerCase();
          return (n && s) ? `${n}__${s}` : '';
        }).filter(Boolean))];
        for (let i = 0; i < sessKeys.length; i += 100) {
          const chunk = sessKeys.slice(i, i + 100);
          await this.client
            .from('cbt_student_sessions')
            .delete()
            .in('session_key', chunk)
            .eq('status', 'completed');
        }
      } else {
        // Hapus seluruh hasil ujian asli di cbt_exam_results (pertahankan row __CBT_STATE__, __CBT_QUESTION_ROW__, __CBT_LIVE_SESSION__)
        await this.client
          .from('cbt_exam_results')
          .delete()
          .neq('student_nisn', '__CBT_STATE__')
          .neq('student_nisn', '__CBT_QUESTION_ROW__')
          .neq('exam_title', '__CBT_LIVE_SESSION__');

        await this.client
          .from('cbt_student_sessions')
          .delete()
          .eq('status', 'completed');
      }
      this._lastCloudResultsStamp = '';
      return { success: true };
    } catch (err) {
      console.warn('Gagal hapus hasil di cloud:', err);
      return { success: false, message: err.message };
    }
  }

  async fetchStudentAttemptsStatusFromCloud(nisn) {
    if (!this.client || !this.isConnected || !nisn) return { success: false, records: [] };
    try {
      const deletedSigs = this._getDeletedResultSignatures();
      if (this.isProxyUrl()) {
        const proxyUrl = this._normalizeUrl(this.config?.supabaseUrl);
        if (proxyUrl) {
          const hdrs = {};
          if (this._inMemoryAuthToken) hdrs['x-cbt-session'] = this._inMemoryAuthToken;
          const resp = await fetch(`${proxyUrl}/__cbt-student-attempts?nisn=${encodeURIComponent(String(nisn).trim())}`, {
            method: 'GET',
            credentials: 'include',
            cache: 'no-store',
            headers: hdrs
          });
          if (resp.ok) {
            const payload = await resp.json();
            if (payload && payload.success && Array.isArray(payload.records)) {
              const filtered = payload.records.filter(r => !deletedSigs.has(`ROW:${r._cloudRowId || r.id}`));
              return { success: true, records: filtered };
            }
          }
        }
      }
      const { data, error } = await this.client
        .from('cbt_exam_results')
        .select('id, student_name, student_nisn, student_class, exam_title, subject, completed_at')
        .eq('student_nisn', String(nisn).trim())
        .neq('exam_title', '__CBT_LIVE_SESSION__');

      if (error || !Array.isArray(data)) return { success: false, records: [] };
      const records = data
        .filter(row => row.student_nisn !== '__CBT_STATE__' && row.student_nisn !== '__CBT_QUESTION_ROW__' && row.exam_title !== '__CBT_LIVE_SESSION__')
        .filter(row => !deletedSigs.has(`ROW:${row.id}`))
        .map(row => ({
          _cloudRowId: row.id,
          id: row.id,
          student: { name: row.student_name, nisn: row.student_nisn, class: row.student_class },
          subject: row.subject,
          completedAt: row.completed_at
        }));
      return { success: true, records };
    } catch (e) {
      return { success: false, records: [] };
    }
  }

  async fetchMonitoringSnapshot() {
    if (!this.isProxyUrl()) return null;
    const proxyUrl = this._normalizeUrl(this.config?.supabaseUrl);
    if (!proxyUrl) return null;
    try {
      const hdrs = {};
      if (this._inMemoryAuthToken) hdrs['x-cbt-session'] = this._inMemoryAuthToken;
      const resp = await fetch(`${proxyUrl}/__cbt-monitoring-snapshot`, {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
        headers: hdrs
      });
      if (!resp.ok) return null;
      const data = await resp.json();
      if (!data || !data.ok) return null;
      if (Array.isArray(data.sessions)) {
        this._lastSessionsCache = { at: Date.now(), res: { success: true, data: data.sessions } };
      }
      return data;
    } catch (e) {
      return null;
    }
  }

  async cleanupStaleSessions(mode = 'cleanup') {
    if (!this.isProxyUrl()) return { ok: false, message: 'Hanya tersedia di mode backend server.' };
    const proxyUrl = this._normalizeUrl(this.config?.supabaseUrl);
    if (!proxyUrl) return { ok: false };
    try {
      const hdrs = { 'Content-Type': 'application/json' };
      if (this._inMemoryAuthToken) hdrs['x-cbt-session'] = this._inMemoryAuthToken;
      const resp = await fetch(`${proxyUrl}/__cbt-cleanup-stale-sessions`, {
        method: 'POST',
        credentials: 'include',
        cache: 'no-store',
        headers: hdrs,
        body: JSON.stringify({ mode })
      });
      const data = await resp.json().catch(() => ({ ok: false }));
      this._lastSessionsCache = { at: 0, res: null };
      return data;
    } catch (e) {
      return { ok: false, message: e?.message || 'Gagal membersihkan sesi kedaluwarsa.' };
    }
  }

  async clearMonitoringHistory(options = {}) {
    const rawSub = String(options?.subject || '').trim();
    const targetSub = !rawSub || rawSub.toUpperCase() === 'ALL' ? null : rawSub;
    const includeResults = Boolean(options?.includeResults);

    try {
      const localSessions = this.getLocalStudentSessions();
      const remaining = targetSub
        ? localSessions.filter(s => String(s.subject || '').trim().toLowerCase() !== targetSub.toLowerCase())
        : [];
      localStorage.setItem('cbt_local_student_sessions', JSON.stringify(remaining));
    } catch (e) {}

    this._lastSessionsCache = { at: 0, res: null };
    if (includeResults) {
      this._lastResultsCache = { at: 0, res: null };
      this._lastCloudResultsStamp = '';
      const currentCached = this.getCachedCloudResults();
      const nextCached = targetSub
        ? currentCached.filter(r => String(r?.subject || '').trim().toLowerCase() !== targetSub.toLowerCase())
        : [];
      this.setCachedCloudResults(nextCached);
    }

    if (!this.isProxyUrl()) {
      let deletedSessions = 0;
      if (this.client && this.isConnected) {
        try {
          let q = this.client.from('cbt_student_sessions').delete();
          q = targetSub ? q.eq('subject', targetSub) : q.neq('session_key', '__never__');
          await q;
        } catch (e) {}
      }
      return { ok: true, deletedSessions, deletedResults: 0, localOnly: !this.isConnected };
    }

    const proxyUrl = this._normalizeUrl(this.config?.supabaseUrl);
    if (!proxyUrl) return { ok: false, message: 'Server backend belum terhubung.' };
    try {
      const hdrs = { 'Content-Type': 'application/json' };
      if (this._inMemoryAuthToken) hdrs['x-cbt-session'] = this._inMemoryAuthToken;
      const resp = await fetch(`${proxyUrl}/__cbt-clear-monitoring-history`, {
        method: 'POST',
        credentials: 'include',
        cache: 'no-store',
        headers: hdrs,
        body: JSON.stringify({ subject: targetSub || 'ALL', includeResults })
      });
      const data = await resp.json().catch(() => ({ ok: false }));
      if (!resp.ok && data && !data.ok) {
        return { ok: false, message: data.message || 'Gagal menghapus riwayat monitoring.' };
      }
      return data;
    } catch (e) {
      return { ok: false, message: e?.message || 'Gagal menghapus riwayat monitoring.' };
    }
  }

  async cancelStudentConfirmSession(nisn, subject) {
    this.removeLocalStudentSession(nisn, subject);
    this._lastSessionsCache = { at: 0, res: null };
    if (!this.isProxyUrl()) {
      return this.removeStudentSession(nisn, subject);
    }
    const proxyUrl = this._normalizeUrl(this.config?.supabaseUrl);
    if (!proxyUrl) return { ok: false };
    try {
      const hdrs = { 'Content-Type': 'application/json' };
      if (this._inMemoryAuthToken) hdrs['x-cbt-session'] = this._inMemoryAuthToken;
      await fetch(`${proxyUrl}/__cbt-student-cancel-confirm`, {
        method: 'POST',
        credentials: 'include',
        keepalive: true,
        cache: 'no-store',
        headers: hdrs,
        body: JSON.stringify({ nisn: String(nisn || '').trim(), subject: String(subject || '').trim() })
      });
      return { ok: true };
    } catch (e) {
      return { ok: false };
    }
  }

  async resetStudentAttemptRpc(nisn, subject) {
    this.removeLocalStudentSession(nisn, subject);
    this._lastSessionsCache = { at: 0, res: null };
    if (!this.isProxyUrl()) return null;
    const proxyUrl = this._normalizeUrl(this.config?.supabaseUrl);
    if (!proxyUrl) return null;
    try {
      const hdrs = { 'Content-Type': 'application/json' };
      if (this._inMemoryAuthToken) hdrs['x-cbt-session'] = this._inMemoryAuthToken;
      const resp = await fetch(`${proxyUrl}/__cbt-reset-student-attempt`, {
        method: 'POST',
        credentials: 'include',
        cache: 'no-store',
        headers: hdrs,
        body: JSON.stringify({ nisn: String(nisn || '').trim(), subject: subject ? String(subject).trim() : null })
      });
      const data = await resp.json().catch(() => null);
      if (resp.ok && data) {
        this._lastCloudResultsStamp = '';
        const sessionKey = this.buildSessionKey(String(nisn || '').trim(), String(subject || '').trim());
        this._recentlyRemovedSessionKeys.set(sessionKey, Date.now());
        return data;
      }
      return data;
    } catch (e) {
      return null;
    }
  }

  async fetchStudentAttemptsFromCloud(nisn) {
    const res = await this.fetchStudentAttemptsStatusFromCloud(nisn);
    return Array.isArray(res?.records) ? res.records : [];
  }

  async deleteStudentResultsFromCloud(nisn, subject = null) {
    if (!this.client || !this.isConnected || !nisn) return { success: false };
    const cleanNisn = String(nisn).trim();
    const cleanSub = subject ? String(subject).trim() : '';
    try {
      const existing = await this.fetchStudentAttemptsFromCloud(cleanNisn);
      const matched = (Array.isArray(existing) ? existing : []).filter(rec => {
        if (!cleanSub) return true;
        return this._defaultMatchesSubject(rec.subject, cleanSub) || String(rec.subject || '').trim().toLowerCase() === cleanSub.toLowerCase();
      });
      if (matched.length > 0) {
        const sigs = matched.map(r => this._buildResultSignature(r)).filter(Boolean);
        this._addDeletedResultSignatures(sigs);
        const ids = matched.map(r => r._cloudRowId).filter(id => id !== undefined && id !== null && id !== '');
        if (ids.length > 0) {
          for (let i = 0; i < ids.length; i += 100) {
            await this.client.from('cbt_exam_results').delete().in('id', ids.slice(i, i + 100));
          }
        }
      }

      let query = this.client
        .from('cbt_exam_results')
        .delete()
        .eq('student_nisn', cleanNisn)
        .neq('exam_title', '__CBT_LIVE_SESSION__');
      if (cleanSub) {
        query = query.eq('subject', cleanSub);
      }
      await query;
      this._lastCloudResultsStamp = '';
      this._lastSessionsCache = { at: 0, res: null };
      return { success: true };
    } catch (err) {
      return { success: false, message: err.message };
    }
  }

  // Kirim Hasil Ujian Siswa ke Supabase Cloud
  async submitExamResult(resultRecord) {
    if (this.client && this.isConnected) {
      try {
        const payload = {
          student_name: resultRecord.student?.name || '-',
          student_nisn: resultRecord.student?.nisn || '-',
          student_class: resultRecord.student?.class || 'Umum',
          exam_title: resultRecord.examTitle,
          subject: resultRecord.subject,
          final_score: resultRecord.finalScore,
          correct_count: resultRecord.correctCount,
          incorrect_count: resultRecord.incorrectCount,
          unattempted_count: resultRecord.unattemptedCount,
          total_questions: resultRecord.totalQuestions,
          cheat_count: resultRecord.cheatCount || 0,
          completed_at: resultRecord.completedAt,
          finish_reason: resultRecord.finishReason,
          raw_data: resultRecord
        };

        const { error } = await this.client.from('cbt_exam_results').insert([payload]);
        if (error) {
          console.warn("Gagal simpan ke Supabase cloud (data tetap aman di lokal):", error);
        }
      } catch (err) {
        console.warn("Error kirim ke Supabase:", err);
      }
    }
  }

  _openResultsCacheIdb() {
    return new Promise((resolve) => {
      try {
        if (typeof indexedDB === 'undefined') {
          resolve(null);
          return;
        }
        const req = indexedDB.open('cbt_local_cache_v1', 1);
        req.onupgradeneeded = () => {
          try {
            const db = req.result;
            if (!db.objectStoreNames.contains('kv')) {
              db.createObjectStore('kv');
            }
          } catch (e) {}
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch (e) {
        resolve(null);
      }
    });
  }

  _idbPutResultsCache(val) {
    return this._openResultsCacheIdb().then((db) => {
      if (!db) return false;
      return new Promise((resolve) => {
        try {
          const tx = db.transaction('kv', 'readwrite');
          const store = tx.objectStore('kv');
          store.put(val, 'cbt_exam_results_full');
          tx.oncomplete = () => { try { db.close(); } catch (e) {} resolve(true); };
          tx.onerror = () => { try { db.close(); } catch (e) {} resolve(false); };
          tx.onabort = () => { try { db.close(); } catch (e) {} resolve(false); };
        } catch (e) {
          try { db.close(); } catch (e2) {}
          resolve(false);
        }
      });
    });
  }

  _idbGetResultsCache() {
    return this._openResultsCacheIdb().then((db) => {
      if (!db) return null;
      return new Promise((resolve) => {
        try {
          const tx = db.transaction('kv', 'readonly');
          const store = tx.objectStore('kv');
          const req = store.get('cbt_exam_results_full');
          req.onsuccess = () => { try { db.close(); } catch (e) {} resolve(req.result ?? null); };
          req.onerror = () => { try { db.close(); } catch (e) {} resolve(null); };
        } catch (e) {
          try { db.close(); } catch (e2) {}
          resolve(null);
        }
      });
    });
  }

  _idbDeleteResultsCache() {
    return this._openResultsCacheIdb().then((db) => {
      if (!db) return false;
      return new Promise((resolve) => {
        try {
          const tx = db.transaction('kv', 'readwrite');
          const store = tx.objectStore('kv');
          store.delete('cbt_exam_results_full');
          tx.oncomplete = () => { try { db.close(); } catch (e) {} resolve(true); };
          tx.onerror = () => { try { db.close(); } catch (e) {} resolve(false); };
          tx.onabort = () => { try { db.close(); } catch (e) {} resolve(false); };
        } catch (e) {
          try { db.close(); } catch (e2) {}
          resolve(false);
        }
      });
    });
  }

  _compactResultsForLocalStorage(results) {
    if (!Array.isArray(results)) return [];
    return results.map(rec => {
      if (!rec || typeof rec !== 'object') return rec;
      const copy = { ...rec };
      if (Array.isArray(copy.detailedAnswers)) {
        copy.detailedAnswers = copy.detailedAnswers.map(d => {
          if (!d || typeof d !== 'object') return d;
          const { questionText, ...rest } = d;
          return rest;
        });
      }
      return copy;
    });
  }

  _writeCompactResultsToLocalStorage(results) {
    const arr = Array.isArray(results) ? results : [];
    const compact = this._compactResultsForLocalStorage(arr);
    try {
      localStorage.setItem('cbt_exam_results', JSON.stringify(compact));
      return true;
    } catch (err) {
      try {
        const slimOnly = compact.map(rec => {
          if (!rec || typeof rec !== 'object') return rec;
          const { detailedAnswers, cheatLogs, ...summaryRest } = rec;
          return summaryRest;
        });
        localStorage.setItem('cbt_exam_results', JSON.stringify(slimOnly));
        return true;
      } catch (err2) {
        return false;
      }
    }
  }

  getCachedCloudResults() {
    if (Array.isArray(this._memoryCloudResults)) {
      return this._memoryCloudResults;
    }
    try {
      const parsed = JSON.parse(localStorage.getItem('cbt_exam_results') || '[]');
      return Array.isArray(parsed) ? parsed : [];
    } catch (e) {
      return [];
    }
  }

  setCachedCloudResults(results, options = {}) {
    const arr = Array.isArray(results) ? results : [];
    this._memoryCloudResults = arr;
    if (options.backupIdb !== false) {
      this._idbPutResultsCache(arr).catch(() => false);
    }
    if (options.syncLocalStorage !== false) {
      this._writeCompactResultsToLocalStorage(arr);
    }
    return arr;
  }

  clearCachedCloudResults(options = {}) {
    this._memoryCloudResults = null;
    this._lastCloudResultsStamp = '';
    this._hasAutoRepairedMislabeledResults = false;
    this._idbDeleteResultsCache().catch(() => false);
    if (options.removeLocalStorage !== false) {
      try { localStorage.removeItem('cbt_exam_results'); } catch (e) {}
    }
  }

  async hydrateCachedCloudResults() {
    if (Array.isArray(this._memoryCloudResults)) {
      return this._memoryCloudResults;
    }
    if (this._resultsIdbHydratePromise) {
      return this._resultsIdbHydratePromise;
    }
    this._resultsIdbHydratePromise = (async () => {
      try {
        const idbRows = await this._idbGetResultsCache();
        if (Array.isArray(idbRows) && this._memoryCloudResults === null) {
          this._memoryCloudResults = idbRows;
          if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
            window.dispatchEvent(new CustomEvent('cbt-cloud-results-hydrated', { detail: { count: idbRows.length } }));
          }
          return idbRows;
        }
      } catch (e) {}
      return Array.isArray(this._memoryCloudResults) ? this._memoryCloudResults : [];
    })();
    try {
      return await this._resultsIdbHydratePromise;
    } finally {
      this._resultsIdbHydratePromise = null;
    }
  }

  async repairMislabeledResultsInCloud() {
    if (!this.client || !this.isConnected || !this.isProxyUrl()) {
      return { ok: false, skipped: true };
    }
    const candidates = [
      this._normalizeUrl(this.config?.supabaseUrl),
      this._normalizeUrl(this.config?.fallbackUrl),
      resolveDefaultCloudProxyUrl()
    ].filter((u, idx, arr) => u && arr.indexOf(u) === idx && this.isProxyUrl(u));
    if (candidates.length === 0) {
      return { ok: false, skipped: true };
    }
    const creds = typeof this.getPrivilegedCredentials === 'function'
      ? this.getPrivilegedCredentials()
      : null;
    const headers = {
      'Content-Type': 'application/json',
      ...(this.config?.supabaseKey ? { apikey: this.config.supabaseKey } : {}),
      ...(this._inMemoryAuthToken ? { 'x-cbt-session': this._inMemoryAuthToken } : {})
    };
    const payload = {
      action: 'repair_mislabeled_results',
      ...(creds && creds.identifier && creds.pin
        ? { identifier: creds.identifier, pin: creds.pin }
        : {})
    };

    let lastMsg = 'Network error';
    for (const baseUrl of candidates) {
      try {
        const resp = await fetch(`${baseUrl}/__cbt-pg-rescue`, {
          method: 'POST',
          credentials: 'include',
          cache: 'no-store',
          headers,
          body: JSON.stringify(payload)
        });
        const json = await resp.json().catch(() => null);
        if (resp.ok && json && json.ok) {
          this._lastCloudResultsStamp = '';
          this._hasAutoRepairedMislabeledResults = true;
          return json;
        }
        if (json && json.message) lastMsg = json.message;
        if (resp.status === 403 || resp.status === 400) {
          return { ok: false, status: resp.status, message: lastMsg };
        }
      } catch (err) {
        lastMsg = err && err.message ? err.message : lastMsg;
      }
    }
    return { ok: false, message: lastMsg };
  }

  async fetchCloudResults(options = {}) {
    await this.hydrateCachedCloudResults();
    const localCached = this.getCachedCloudResults();

    if (!this.client || !this.isConnected) {
      return { success: false, message: "Klien Supabase belum terhubung.", data: localCached };
    }

    try {
      const isSuperAdmin = Boolean(
        typeof window !== 'undefined' &&
        window.cbtAdmin &&
        window.cbtAdmin.isAuthenticated &&
        typeof window.cbtAdmin.isSuperAdminUser === 'function' &&
        window.cbtAdmin.isSuperAdminUser()
      );
      if (isSuperAdmin && (!this._hasAutoRepairedMislabeledResults || (options && options.forceRepair))) {
        const repRes = await this.repairMislabeledResultsInCloud().catch(() => null);
        if (repRes && repRes.ok && Number(repRes.repairedCount || 0) > 0) {
          this._lastCloudResultsStamp = '';
        }
      }

      let cacheVerOk = false;
      try {
        cacheVerOk = localStorage.getItem('cbt_results_cache_ver') === 'v4.60';
      } catch (e) {}
      const skipIfUnchanged = Boolean(options && options.skipIfUnchanged) && cacheVerOk;
      const stamp = await this.getCloudResultsRemoteStamp();
      if (skipIfUnchanged && stamp && stamp === this._lastCloudResultsStamp && Array.isArray(this._memoryCloudResults) && this._memoryCloudResults.length > 0) {
        return { success: true, count: this._memoryCloudResults.length, data: this._memoryCloudResults, cached: true };
      }

      const data = [];
      const PAGE = 1000;
      let from = 0;
      while (true) {
        const { data: pageRows, error } = await this.client
          .from('cbt_exam_results')
          .select('*')
          .neq('student_nisn', '__CBT_STATE__')
          .neq('student_nisn', '__CBT_QUESTION_ROW__')
          .neq('exam_title', '__CBT_LIVE_SESSION__')
          .order('final_score', { ascending: false })
          .order('id', { ascending: false })
          .range(from, from + PAGE - 1);

        if (error) {
          return { success: false, message: error.message, data: localCached };
        }
        if (Array.isArray(pageRows) && pageRows.length > 0) {
          data.push(...pageRows);
        }
        if (!Array.isArray(pageRows) || pageRows.length < PAGE) break;
        from += PAGE;
      }

      const deletedSigs = this._getDeletedResultSignatures();
      const formatted = data
        .filter(row => row.student_nisn !== '__CBT_STATE__' && row.student_nisn !== '__CBT_QUESTION_ROW__' && row.exam_title !== '__CBT_LIVE_SESSION__')
        .map(row => {
          const base = row.raw_data && typeof row.raw_data === 'object'
            ? { ...row.raw_data }
            : {
                id: row.id,
                student: {
                  name: row.student_name,
                  nisn: row.student_nisn,
                  class: row.student_class
                },
                examTitle: row.exam_title,
                subject: row.subject,
                finalScore: row.final_score,
                correctCount: row.correct_count,
                incorrectCount: row.incorrect_count,
                unattemptedCount: row.unattempted_count,
                totalQuestions: row.total_questions,
                cheatCount: row.cheat_count,
                completedAt: row.completed_at,
                finishReason: row.finish_reason,
                detailedAnswers: []
              };
          if (!base.student || typeof base.student !== 'object') {
            base.student = {
              name: row.student_name,
              nisn: row.student_nisn,
              class: row.student_class
            };
          }
          const colSubject = String(row.subject || '').trim();
          if (colSubject) {
            base.subject = colSubject;
          }
          base._cloudRowId = row.id;
          return base;
        })
        .filter(rec => {
          const sig = this._buildResultSignature(rec);
          return !deletedSigs.has(`ROW:${rec._cloudRowId}`) && (!sig || !deletedSigs.has(sig));
        });

      this._memoryCloudResults = formatted;
      this._idbPutResultsCache(formatted).catch(() => false);
      this._writeCompactResultsToLocalStorage(formatted);
      try { localStorage.setItem('cbt_results_cache_ver', 'v4.60'); } catch (e) {}
      if (stamp) this._lastCloudResultsStamp = stamp;
      return { success: true, count: formatted.length, data: formatted };
    } catch (err) {
      return { success: false, message: err.message, data: localCached };
    }
  }

  // Subscribe ke Realtime (SSE pada Backend Server VPSMurah atau postgres_changes Supabase)
  subscribeToRealtimeNotifications(onSessionEvent, onResultEvent, onQuestionEvent, onRawUpdate = null) {
    this.unsubscribeRealtimeNotifications();
    if (!this.client || !this.isConnected) {
      return null;
    }
    if (this.isProxyUrl()) {
      const proxyUrl = this._normalizeUrl(this.config?.supabaseUrl);
      if (proxyUrl && typeof EventSource !== 'undefined') {
        try {
          const es = new EventSource(`${proxyUrl}/__cbt-realtime-stream`, { withCredentials: true });
          es.addEventListener('cbt_update', (ev) => {
            let parsed = {};
            try { parsed = ev && ev.data ? JSON.parse(ev.data) : {}; } catch (e) {}
            if (typeof onRawUpdate === 'function') {
              onRawUpdate(parsed);
            } else if (parsed.table === 'cbt_questions' && typeof onQuestionEvent === 'function') {
              onQuestionEvent(parsed);
            }
          });
          es.addEventListener('error', () => {
            // EventSource otomatis reconnect + fallback polling tetap aktif
          });
          this._realtimeEventSource = es;
          return es;
        } catch (e) {
          return null;
        }
      }
      return null;
    }
    if (typeof this.client.channel !== 'function') {
      return null;
    }

    try {
      const channel = this.client
        .channel('cbt-admin-realtime-alerts-' + Date.now())
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'cbt_student_sessions' },
          (payload) => {
            const row = payload && (payload.new || payload.record);
            if (!row || !row.student_nisn) return;
            const sessionObj = row.raw_data && typeof row.raw_data === 'object' ? row.raw_data : {
              nisn: row.student_nisn,
              name: row.student_name,
              class: row.student_class,
              subject: row.subject,
              status: row.status,
              attemptNumber: row.attempt_number,
              answeredCount: row.answered_count,
              totalQuestions: row.total_questions,
              remainingSeconds: row.remaining_seconds,
              cheatCount: row.cheat_count,
              finalScore: row.final_score,
              completedAt: row.completed_at,
              updatedAt: row.updated_at
            };
            if (typeof onSessionEvent === 'function') {
              onSessionEvent(sessionObj);
            }
          }
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'cbt_questions' },
          (payload) => {
            if (typeof onQuestionEvent === 'function') {
              onQuestionEvent(payload);
            }
          }
        )
        .on(
          'postgres_changes',
          { event: 'INSERT', schema: 'public', table: 'cbt_exam_results' },
          (payload) => {
            const row = payload && payload.new;
            if (!row || row.student_nisn === '__CBT_STATE__') return;

            if (row.student_nisn === '__CBT_QUESTION_ROW__') {
              if (typeof onQuestionEvent === 'function') {
                onQuestionEvent(payload);
              }
              return;
            }

            if (row.exam_title === '__CBT_LIVE_SESSION__') {
              const sessionObj = row.raw_data && typeof row.raw_data === 'object' ? row.raw_data : {
                nisn: row.student_nisn,
                name: row.student_name,
                class: row.student_class,
                subject: row.subject,
                status: row.finish_reason || 'logged_in',
                answeredCount: row.correct_count || 0,
                totalQuestions: row.total_questions || 0,
                cheatCount: row.cheat_count || 0,
                finalScore: row.final_score,
                updatedAt: row.completed_at
              };
              if (typeof onSessionEvent === 'function') {
                onSessionEvent(sessionObj);
              }
              return;
            }

            const resultObj = row.raw_data && typeof row.raw_data === 'object' ? row.raw_data : {
              id: row.id,
              student: {
                name: row.student_name,
                nisn: row.student_nisn,
                class: row.student_class
              },
              examTitle: row.exam_title,
              subject: row.subject,
              finalScore: row.final_score,
              cheatCount: row.cheat_count || 0,
              completedAt: row.completed_at,
              finishReason: row.finish_reason
            };
            if (typeof onResultEvent === 'function') {
              onResultEvent(resultObj);
            }
          }
        );

      channel.subscribe();
      this.realtimeChannel = channel;
      return channel;
    } catch (err) {
      console.warn('Supabase Realtime channel tidak tersedia, menggunakan polling sinkronisasi:', err);
      return null;
    }
  }

  unsubscribeRealtimeNotifications() {
    if (this._realtimeEventSource) {
      try {
        this._realtimeEventSource.close();
      } catch (e) {}
      this._realtimeEventSource = null;
    }
    if (this.realtimeChannel && this.client && typeof this.client.removeChannel === 'function') {
      try {
        this.client.removeChannel(this.realtimeChannel);
      } catch (e) {}
    }
    this.realtimeChannel = null;
  }

  async fetchWorkerEgressStats(customUrl = null, fallbackUrl = null) {
    const candidates = [
      this._normalizeUrl(customUrl || this.config?.supabaseUrl),
      this._normalizeUrl(fallbackUrl || this.config?.fallbackUrl)
    ].filter((u, idx, arr) => u && arr.indexOf(u) === idx && this.isProxyUrl(u));

    if (candidates.length === 0) {
      return { supported: false, reason: 'not_proxy' };
    }

    let lastFail = { supported: false };
    for (const rawUrl of candidates) {
      try {
        const resp = await fetch(`${rawUrl}/__cbt-egress-stats`, {
          method: 'GET',
          cache: 'no-store'
        });
        if (!resp.ok) {
          lastFail = { supported: false, status: resp.status };
          continue;
        }
        const data = await resp.json();
        if (!data || typeof data !== 'object' || data.quotaMB === undefined) {
          lastFail = { supported: false };
          continue;
        }
        return { supported: true, statsSourceUrl: rawUrl, ...data };
      } catch (e) {
        lastFail = { supported: false, message: e && e.message ? e.message : 'Network error' };
      }
    }
    return lastFail;
  }

  async calibrateWorkerEgress(action = 'set_initial_mb', mb = 0, customUrl = null, fallbackUrl = null) {
    const candidates = [
      this._normalizeUrl(customUrl || this.config?.supabaseUrl),
      this._normalizeUrl(fallbackUrl || this.config?.fallbackUrl)
    ].filter((u, idx, arr) => u && arr.indexOf(u) === idx && this.isProxyUrl(u));

    if (candidates.length === 0) {
      return { supported: false };
    }

    for (const rawUrl of candidates) {
      try {
        const resp = await fetch(`${rawUrl}/__cbt-egress-stats`, {
          method: 'POST',
          cache: 'no-store',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action, mb: Number(mb) || 0 })
        });
        if (!resp.ok) continue;
        const data = await resp.json();
        if (data && typeof data === 'object' && data.quotaMB !== undefined) {
          return { supported: true, statsSourceUrl: rawUrl, ...data };
        }
      } catch (e) {}
    }
    return { supported: false, message: 'Endpoint /__cbt-egress-stats tidak tersedia.' };
  }
}

if (typeof window !== 'undefined') {
  window.supabaseSync = new SupabaseSyncManager();
}
