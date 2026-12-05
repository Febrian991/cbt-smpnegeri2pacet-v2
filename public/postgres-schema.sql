-- =========================================================================
-- SKRIP SQL POSTGRESQL STANDALONE (v15 - v18): APLIKASI CBT UJIAN SEKOLAH (VPSMurah / PostgreSQL)
-- Otomatis dijalankan oleh backend /api/supabase-proxy saat DATABASE_URL aktif, atau jalankan manual di PostgreSQL.
-- Versi v4.50: Penguatan Keamanan RLS, Anti-Fuzzy Auth, Batas Percobaan Server & Trigger Realtime LISTEN/NOTIFY
-- =========================================================================

CREATE TABLE IF NOT EXISTS cbt_exam_results (
  id BIGSERIAL PRIMARY KEY,
  student_name TEXT NOT NULL,
  student_nisn TEXT NOT NULL,
  student_class TEXT DEFAULT 'Umum',
  exam_title TEXT NOT NULL,
  subject TEXT NOT NULL,
  final_score INTEGER NOT NULL,
  correct_count INTEGER DEFAULT 0,
  incorrect_count INTEGER DEFAULT 0,
  unattempted_count INTEGER DEFAULT 0,
  total_questions INTEGER DEFAULT 0,
  cheat_count INTEGER DEFAULT 0,
  completed_at TEXT NOT NULL,
  finish_reason TEXT DEFAULT 'Selesai',
  raw_data JSONB,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE cbt_exam_results ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  DROP POLICY IF EXISTS "Allow public insert to exam results" ON cbt_exam_results;
  DROP POLICY IF EXISTS "Allow public select on exam results" ON cbt_exam_results;
  DROP POLICY IF EXISTS "Allow public delete on exam results" ON cbt_exam_results;
  BEGIN EXECUTE 'REVOKE ALL ON TABLE cbt_exam_results FROM anon, authenticated'; EXCEPTION WHEN undefined_object THEN NULL; END;
END $$;

CREATE INDEX IF NOT EXISTS idx_cbt_exam_results_nisn_subject ON cbt_exam_results(student_nisn, subject);
CREATE INDEX IF NOT EXISTS idx_cbt_exam_results_exam_title ON cbt_exam_results(exam_title);
CREATE INDEX IF NOT EXISTS idx_cbt_exam_results_raw_id ON cbt_exam_results((raw_data->>'id')) WHERE raw_data ? 'id';

-- Tabel sinkronisasi pengaturan ujian, jadwal, bank soal, data siswa & guru lintas perangkat
CREATE TABLE IF NOT EXISTS cbt_school_state (
  key TEXT PRIMARY KEY,
  value JSONB NOT NULL,
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE cbt_school_state ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  DROP POLICY IF EXISTS "Allow public all on school state" ON cbt_school_state;
  BEGIN EXECUTE 'REVOKE ALL ON TABLE cbt_school_state FROM anon, authenticated'; EXCEPTION WHEN undefined_object THEN NULL; END;
END $$;

-- Tabel pemantauan status login, sedang mengerjakan & selesai siswa secara real-time
CREATE TABLE IF NOT EXISTS cbt_student_sessions (
  session_key TEXT PRIMARY KEY,
  student_nisn TEXT NOT NULL,
  student_name TEXT NOT NULL,
  student_class TEXT DEFAULT 'Umum',
  subject TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'logged_in',
  attempt_number INTEGER DEFAULT 1,
  answered_count INTEGER DEFAULT 0,
  total_questions INTEGER DEFAULT 0,
  remaining_seconds INTEGER DEFAULT 0,
  cheat_count INTEGER DEFAULT 0,
  final_score INTEGER,
  login_at TIMESTAMPTZ DEFAULT NOW(),
  started_at TIMESTAMPTZ,
  completed_at TEXT,
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  raw_data JSONB
);

ALTER TABLE cbt_student_sessions ENABLE ROW LEVEL SECURITY;

CREATE INDEX IF NOT EXISTS idx_cbt_student_sessions_updated ON cbt_student_sessions(updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_cbt_student_sessions_nisn ON cbt_student_sessions(student_nisn);

DO $$
BEGIN
  DROP POLICY IF EXISTS "Allow public all on student sessions" ON cbt_student_sessions;
  BEGIN EXECUTE 'REVOKE ALL ON TABLE cbt_student_sessions FROM anon, authenticated'; EXCEPTION WHEN undefined_object THEN NULL; END;
END $$;

-- Tabel penyimpanan soal per-baris (1 baris = 1 butir soal, agar banyak guru bisa input serentak tanpa saling menimpa)
CREATE TABLE IF NOT EXISTS cbt_questions (
  question_key TEXT PRIMARY KEY,
  subject TEXT NOT NULL DEFAULT 'Umum',
  class_level TEXT DEFAULT 'Semua Kelas',
  created_by TEXT DEFAULT '',
  q_type TEXT DEFAULT 'single',
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  raw_data JSONB NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_cbt_questions_subject ON cbt_questions(subject);
CREATE INDEX IF NOT EXISTS idx_cbt_questions_class ON cbt_questions(class_level);

ALTER TABLE cbt_questions ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  DROP POLICY IF EXISTS "Allow public all on questions" ON cbt_questions;
  BEGIN EXECUTE 'REVOKE ALL ON TABLE cbt_questions FROM anon, authenticated'; EXCEPTION WHEN undefined_object THEN NULL; END;
END $$;

-- =========================================================================
-- LAPISAN KEAMANAN v3.38: BRANKAS KUNCI JAWABAN TERPISAH, AUTENTIKASI SERVER,
-- & KOREKSI NILAI OTOMATIS DI POSTGRES (ANTI BOCOR DI BROWSER SISWA)
-- =========================================================================

CREATE TABLE IF NOT EXISTS cbt_question_keys (
  question_key TEXT PRIMARY KEY,
  q_type TEXT NOT NULL DEFAULT 'single',
  correct_answer JSONB,
  statements JSONB,
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- RLS Aktif TANPA policy publik: Siswa/anon sama sekali tidak bisa SELECT kunci jawaban!
ALTER TABLE cbt_question_keys ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN EXECUTE 'REVOKE ALL ON TABLE cbt_question_keys FROM anon, authenticated'; EXCEPTION WHEN undefined_object THEN NULL; END $$;

-- Brankas Token Ujian Terpisah (v3.57): Token hanya di server & dibaca Admin/Guru/Pengawas via RPC terautentikasi!
CREATE TABLE IF NOT EXISTS cbt_exam_tokens (
  token_key TEXT PRIMARY KEY,
  token_value TEXT NOT NULL,
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE cbt_exam_tokens ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN EXECUTE 'REVOKE ALL ON TABLE cbt_exam_tokens FROM anon, authenticated'; EXCEPTION WHEN undefined_object THEN NULL; END $$;

-- Helper Internal: Hapus field sensitif (token / adminPin) dari cbt_exam_schedules / cbt_config
CREATE OR REPLACE FUNCTION cbt_strip_schedule_tokens(p_schedules JSONB)
RETURNS JSONB
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  v_res JSONB;
BEGIN
  IF p_schedules IS NULL OR jsonb_typeof(p_schedules) <> 'array' THEN
    RETURN '[]'::jsonb;
  END IF;
  SELECT COALESCE(jsonb_agg(elem - 'token'), '[]'::jsonb)
  INTO v_res
  FROM jsonb_array_elements(p_schedules) AS elem;
  RETURN v_res;
END;
$$;

-- Migrasi idempoten: pindahkan token dari cbt_school_state ke cbt_exam_tokens lalu bersihkan cbt_school_state
DO $$
DECLARE
  v_cfg JSONB;
  v_scheds JSONB;
  v_sch JSONB;
  v_tok TEXT;
BEGIN
  SELECT value INTO v_cfg FROM cbt_school_state WHERE key = 'cbt_config' LIMIT 1;
  IF v_cfg IS NOT NULL AND jsonb_typeof(v_cfg) = 'object' THEN
    v_tok := UPPER(BTRIM(COALESCE(v_cfg->>'examToken', '')));
    IF v_tok <> '' THEN
      INSERT INTO cbt_exam_tokens (token_key, token_value, updated_at)
      VALUES ('config', v_tok, NOW())
      ON CONFLICT (token_key) DO UPDATE SET
        token_value = EXCLUDED.token_value,
        updated_at = NOW();
    END IF;
    IF (v_cfg ? 'examToken') OR (v_cfg ? 'adminPin') THEN
      UPDATE cbt_school_state
      SET value = (v_cfg - 'examToken' - 'adminPin'), updated_at = NOW()
      WHERE key = 'cbt_config';
    END IF;
  END IF;

  SELECT value INTO v_scheds FROM cbt_school_state WHERE key = 'cbt_exam_schedules' LIMIT 1;
  IF v_scheds IS NOT NULL AND jsonb_typeof(v_scheds) = 'array' THEN
    FOR v_sch IN SELECT * FROM jsonb_array_elements(v_scheds) LOOP
      v_tok := UPPER(BTRIM(COALESCE(v_sch->>'token', '')));
      IF COALESCE(BTRIM(v_sch->>'id'), '') <> '' AND v_tok <> '' THEN
        INSERT INTO cbt_exam_tokens (token_key, token_value, updated_at)
        VALUES ('schedule:' || BTRIM(v_sch->>'id'), v_tok, NOW())
        ON CONFLICT (token_key) DO UPDATE SET
          token_value = EXCLUDED.token_value,
          updated_at = NOW();
      END IF;
    END LOOP;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_scheds) s WHERE s ? 'token') THEN
      UPDATE cbt_school_state
      SET value = cbt_strip_schedule_tokens(v_scheds), updated_at = NOW()
      WHERE key = 'cbt_exam_schedules';
    END IF;
  END IF;
END $$;

-- Helper Internal: Bersihkan kunci jawaban dari raw_data soal
CREATE OR REPLACE FUNCTION cbt_strip_question_keys(p_q JSONB)
RETURNS JSONB
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  v_clean JSONB;
  v_stmts JSONB;
BEGIN
  IF p_q IS NULL THEN
    RETURN NULL;
  END IF;
  v_clean := p_q - 'correctAnswer';
  IF jsonb_typeof(v_clean->'statements') = 'array' THEN
    SELECT COALESCE(
      jsonb_agg(
        jsonb_build_object('id', s->'id', 'text', s->'text')
      ),
      '[]'::jsonb
    ) INTO v_stmts
    FROM jsonb_array_elements(v_clean->'statements') AS s;
    v_clean := jsonb_set(v_clean, '{statements}', v_stmts, true);
  END IF;
  RETURN v_clean;
END;
$$;

-- Helper Internal: Normalisasi teks soal untuk pencocokan ulang kunci saat ID/indeks bergeser
CREATE OR REPLACE FUNCTION cbt_normalize_question_match_text(p_txt TEXT)
RETURNS TEXT
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  v_clean TEXT;
BEGIN
  v_clean := LOWER(BTRIM(regexp_replace(COALESCE(p_txt, ''), '\s+', ' ', 'g')));
  -- Hilangkan awalan nomor urut manual seperti "1. " atau "12) " agar pergeseran nomor tidak memutus kecocokan
  v_clean := regexp_replace(v_clean, '^\s*\d{1,3}[\.\)\-]\s+', '', 'g');
  RETURN BTRIM(v_clean);
END;
$$;

-- Helper Internal: Bangun signature teks opsi jawaban / pernyataan untuk soal bergambar atau teks pendek
CREATE OR REPLACE FUNCTION cbt_build_question_options_sig(p_raw JSONB)
RETURNS TEXT
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  v_sig TEXT := '';
BEGIN
  IF p_raw IS NULL THEN RETURN ''; END IF;
  IF jsonb_typeof(p_raw->'options') = 'array' THEN
    SELECT COALESCE(
      string_agg(LOWER(BTRIM(regexp_replace(COALESCE(o.elem->>'text', ''), '\s+', ' ', 'g'))), '||' ORDER BY o.ord),
      ''
    ) INTO v_sig
    FROM jsonb_array_elements(p_raw->'options') WITH ORDINALITY AS o(elem, ord);
  ELSIF jsonb_typeof(p_raw->'statements') = 'array' THEN
    SELECT COALESCE(
      string_agg(LOWER(BTRIM(regexp_replace(COALESCE(s.elem->>'text', ''), '\s+', ' ', 'g'))), '||' ORDER BY s.ord),
      ''
    ) INTO v_sig
    FROM jsonb_array_elements(p_raw->'statements') WITH ORDINALITY AS s(elem, ord);
  END IF;
  RETURN BTRIM(COALESCE(v_sig, ''));
END;
$$;

-- Helper Internal: Cek apakah material kunci jawaban terisi valid
CREATE OR REPLACE FUNCTION cbt_question_has_key(p_type TEXT, p_corr JSONB, p_stmts JSONB)
RETURNS BOOLEAN
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  v_t TEXT := LOWER(BTRIM(COALESCE(p_type, 'single')));
BEGIN
  IF v_t = 'passage' THEN RETURN true; END IF;
  IF v_t = 'true_false' THEN
    RETURN jsonb_typeof(p_stmts) = 'array' AND EXISTS (
      SELECT 1
      FROM jsonb_array_elements(p_stmts) s
      WHERE (s ? 'correct')
        AND jsonb_typeof(s->'correct') <> 'null'
        AND BTRIM(COALESCE(s->>'correct', '')) <> ''
    );
  END IF;
  IF p_corr IS NULL OR jsonb_typeof(p_corr) = 'null' THEN
    RETURN false;
  END IF;
  IF jsonb_typeof(p_corr) = 'array' THEN
    RETURN EXISTS (
      SELECT 1 FROM jsonb_array_elements(p_corr) x
      WHERE jsonb_typeof(x) <> 'null' AND BTRIM(COALESCE(x #>> '{}', '')) <> ''
    );
  END IF;
  RETURN BTRIM(COALESCE(p_corr #>> '{}', '')) <> '';
END;
$$;

-- Migrasi idempoten: pindahkan kunci dari cbt_questions ke cbt_question_keys lalu bersihkan cbt_questions
DO $$
DECLARE
  v_rec RECORD;
  v_stmts JSONB;
BEGIN
  FOR v_rec IN SELECT question_key, q_type, raw_data, updated_at FROM cbt_questions LOOP
    IF (v_rec.raw_data ? 'correctAnswer') OR (jsonb_typeof(v_rec.raw_data->'statements') = 'array' AND EXISTS (
      SELECT 1 FROM jsonb_array_elements(v_rec.raw_data->'statements') s WHERE s ? 'correct'
    )) THEN
      v_stmts := NULL;
      IF jsonb_typeof(v_rec.raw_data->'statements') = 'array' THEN
        SELECT COALESCE(
          jsonb_agg(jsonb_build_object('id', s->'id', 'text', s->'text', 'correct', s->'correct')),
          '[]'::jsonb
        ) INTO v_stmts
        FROM jsonb_array_elements(v_rec.raw_data->'statements') s;
      END IF;

      IF cbt_question_has_key(COALESCE(v_rec.raw_data->>'type', v_rec.q_type, 'single'), v_rec.raw_data->'correctAnswer', v_stmts) THEN
        INSERT INTO cbt_question_keys (question_key, q_type, correct_answer, statements, updated_at)
        VALUES (
          v_rec.question_key,
          COALESCE(v_rec.raw_data->>'type', v_rec.q_type, 'single'),
          v_rec.raw_data->'correctAnswer',
          v_stmts,
          COALESCE(v_rec.updated_at, NOW())
        )
        ON CONFLICT (question_key) DO UPDATE SET
          q_type = EXCLUDED.q_type,
          correct_answer = COALESCE(EXCLUDED.correct_answer, cbt_question_keys.correct_answer),
          statements = COALESCE(EXCLUDED.statements, cbt_question_keys.statements),
          updated_at = EXCLUDED.updated_at;
      END IF;

      UPDATE cbt_questions
      SET raw_data = cbt_strip_question_keys(v_rec.raw_data)
      WHERE question_key = v_rec.question_key;
    END IF;
  END LOOP;
END $$;

-- Helper Internal: Verifikasi Kredensial Guru / Admin dari cbt_school_state (Exact Match — tanpa LIKE wildcard)
CREATE OR REPLACE FUNCTION cbt_verify_teacher_pin_internal(p_identifier TEXT, p_pin TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id TEXT := LOWER(BTRIM(COALESCE(p_identifier, '')));
  v_pin TEXT := BTRIM(COALESCE(p_pin, ''));
  v_teachers JSONB;
  v_cfg JSONB;
  v_cfg_pin TEXT := '';
  v_found JSONB := NULL;
  v_is_admin BOOLEAN := false;
BEGIN
  IF v_id = '' OR v_pin = '' THEN
    RETURN jsonb_build_object('valid', false, 'message', 'Username/NIP dan PIN wajib diisi.');
  END IF;

  SELECT value INTO v_teachers FROM cbt_school_state WHERE key = 'cbt_teachers_list' LIMIT 1;
  IF v_teachers IS NULL THEN
    SELECT raw_data INTO v_teachers
    FROM cbt_exam_results
    WHERE student_nisn = '__CBT_STATE__' AND student_name = 'cbt_teachers_list'
    ORDER BY id DESC LIMIT 1;
  END IF;

  IF v_teachers IS NULL OR jsonb_typeof(v_teachers) <> 'array' OR jsonb_array_length(v_teachers) = 0 THEN
    RETURN jsonb_build_object('valid', false, 'not_seeded', true);
  END IF;

  SELECT value INTO v_cfg FROM cbt_school_state WHERE key = 'cbt_config' LIMIT 1;
  IF v_cfg IS NOT NULL AND (v_cfg ? 'adminPin') THEN
    v_cfg_pin := BTRIM(COALESCE(v_cfg->>'adminPin', ''));
  END IF;

  -- Prioritaskan kecocokan exact identifier + PIN di seluruh daftar akun (termasuk Guru & Pengawas NIP kembar)
  SELECT t INTO v_found
  FROM jsonb_array_elements(v_teachers) t
  WHERE LOWER(BTRIM(COALESCE(t->>'nip', ''))) = v_id
    AND BTRIM(COALESCE(t->>'pin', '')) = v_pin
  LIMIT 1;

  IF v_found IS NULL THEN
    SELECT t INTO v_found
    FROM jsonb_array_elements(v_teachers) t
    WHERE LOWER(BTRIM(COALESCE(t->>'id', ''))) = v_id
      AND BTRIM(COALESCE(t->>'pin', '')) = v_pin
    LIMIT 1;
  END IF;

  IF v_found IS NULL THEN
    SELECT t INTO v_found
    FROM jsonb_array_elements(v_teachers) t
    WHERE LOWER(BTRIM(COALESCE(t->>'name', ''))) = v_id
      AND BTRIM(COALESCE(t->>'pin', '')) = v_pin
    LIMIT 1;
  END IF;

  IF v_found IS NULL AND v_id IN ('admin', 'proktor', 'superadmin', '198501012010011001') THEN
    SELECT t INTO v_found
    FROM jsonb_array_elements(v_teachers) t
    WHERE (t->>'role' = 'admin' OR t->>'id' = 'admin')
    LIMIT 1;
    v_is_admin := true;
  END IF;

  -- Fallback: cek apakah exact identifier terdaftar (untuk pesan PIN salah)
  IF v_found IS NULL THEN
    SELECT t INTO v_found
    FROM jsonb_array_elements(v_teachers) t
    WHERE LOWER(BTRIM(COALESCE(t->>'nip', ''))) = v_id
       OR LOWER(BTRIM(COALESCE(t->>'id', ''))) = v_id
       OR LOWER(BTRIM(COALESCE(t->>'name', ''))) = v_id
    LIMIT 1;
  END IF;

  IF v_found IS NULL THEN
    RETURN jsonb_build_object('valid', false, 'message', 'Username / NIP tidak terdaftar.');
  END IF;

  IF COALESCE(v_found->>'role', '') = 'admin' OR COALESCE(v_found->>'id', '') = 'admin' THEN
    v_is_admin := true;
  END IF;

  IF v_pin = BTRIM(COALESCE(v_found->>'pin', '')) OR (v_is_admin AND v_cfg_pin <> '' AND v_pin = v_cfg_pin) THEN
    RETURN jsonb_build_object('valid', true, 'teacher', (v_found - 'pin'));
  END IF;

  RETURN jsonb_build_object('valid', false, 'message', 'PIN / Kata Sandi salah!');
END;
$$;

-- RPC 1: Verifikasi Login Guru / Proktor (tanpa mengembalikan PIN ke klien)
CREATE OR REPLACE FUNCTION cbt_verify_teacher_login(p_identifier TEXT, p_pin TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_res JSONB;
BEGIN
  v_res := cbt_verify_teacher_pin_internal(p_identifier, p_pin);
  IF COALESCE((v_res->>'valid')::boolean, false) THEN
    RETURN jsonb_build_object('success', true, 'teacher', ((v_res->'teacher') - 'pin'));
  END IF;
  RETURN jsonb_build_object(
    'success', false,
    'not_seeded', COALESCE((v_res->>'not_seeded')::boolean, false),
    'message', COALESCE(v_res->>'message', 'Username / NIP atau PIN salah.')
  );
END;
$$;

-- RPC 2: Verifikasi Login Siswa (hanya mengembalikan 1 profil siswa tanpa password & tanpa daftar 250 siswa lainnya)
CREATE OR REPLACE FUNCTION cbt_verify_student_login(p_nisn TEXT, p_password TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_nisn TEXT := regexp_replace(BTRIM(COALESCE(p_nisn, '')), '\s+', '', 'g');
  v_nisn_nozero TEXT := NULLIF(LTRIM(v_nisn, '0'), '');
  v_pass TEXT := BTRIM(COALESCE(p_password, ''));
  v_students JSONB;
  v_stu JSONB;
  v_nozero_cnt INTEGER := 0;
BEGIN
  IF v_nisn = '' OR v_pass = '' THEN
    RETURN jsonb_build_object('success', false, 'message', 'Harap lengkapi NISN dan kata sandi!');
  END IF;

  SELECT value INTO v_students FROM cbt_school_state WHERE key = 'cbt_students_list' LIMIT 1;
  IF v_students IS NULL THEN
    SELECT raw_data INTO v_students
    FROM cbt_exam_results
    WHERE student_nisn = '__CBT_STATE__' AND student_name = 'cbt_students_list'
    ORDER BY id DESC LIMIT 1;
  END IF;

  IF v_students IS NULL OR jsonb_typeof(v_students) <> 'array' OR jsonb_array_length(v_students) = 0 THEN
    RETURN jsonb_build_object('success', false, 'not_seeded', true);
  END IF;

  SELECT s INTO v_stu
  FROM jsonb_array_elements(v_students) s
  WHERE UPPER(regexp_replace(BTRIM(COALESCE(s->>'nisn', '')), '\s+', '', 'g')) = UPPER(v_nisn)
  LIMIT 1;

  IF v_stu IS NULL AND v_nisn_nozero IS NOT NULL THEN
    SELECT COUNT(*)::integer INTO v_nozero_cnt
    FROM jsonb_array_elements(v_students) s
    WHERE UPPER(NULLIF(LTRIM(regexp_replace(BTRIM(COALESCE(s->>'nisn', '')), '\s+', '', 'g'), '0'), '')) = UPPER(v_nisn_nozero);

    IF v_nozero_cnt = 1 THEN
      SELECT s INTO v_stu
      FROM jsonb_array_elements(v_students) s
      WHERE UPPER(NULLIF(LTRIM(regexp_replace(BTRIM(COALESCE(s->>'nisn', '')), '\s+', '', 'g'), '0'), '')) = UPPER(v_nisn_nozero)
      LIMIT 1;
    END IF;
  END IF;

  IF v_stu IS NULL THEN
    RETURN jsonb_build_object('success', false, 'message', 'NISN tidak terdaftar di pangkalan data SMP NEGERI 2 PACET!');
  END IF;

  IF BTRIM(COALESCE(NULLIF(v_stu->>'password', ''), '123')) <> v_pass THEN
    RETURN jsonb_build_object('success', false, 'message', 'Password akun siswa salah! Silakan periksa kartu peserta ujian Anda.');
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'student', jsonb_build_object(
      'nisn', BTRIM(v_stu->>'nisn'),
      'name', COALESCE(v_stu->>'name', '-'),
      'class', COALESCE(v_stu->>'class', 'Umum'),
      'examRoom', COALESCE(NULLIF(BTRIM(COALESCE(v_stu->>'examRoom', v_stu->>'room', v_stu->>'ruang', '')), ''), '')
    )
  );
END;
$$;

-- RPC 3: Lookup Nama & Kelas Siswa saat Mengetik NISN (tanpa membuka daftar siswa maupun password)
CREATE OR REPLACE FUNCTION cbt_lookup_student_hint(p_nisn TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_nisn TEXT := regexp_replace(BTRIM(COALESCE(p_nisn, '')), '\s+', '', 'g');
  v_nisn_nozero TEXT := NULLIF(LTRIM(v_nisn, '0'), '');
  v_students JSONB;
  v_stu JSONB;
  v_nozero_cnt INTEGER := 0;
BEGIN
  IF LENGTH(v_nisn) < 4 THEN
    RETURN jsonb_build_object('found', false);
  END IF;

  SELECT value INTO v_students FROM cbt_school_state WHERE key = 'cbt_students_list' LIMIT 1;
  IF v_students IS NULL THEN
    SELECT raw_data INTO v_students
    FROM cbt_exam_results
    WHERE student_nisn = '__CBT_STATE__' AND student_name = 'cbt_students_list'
    ORDER BY id DESC LIMIT 1;
  END IF;

  IF v_students IS NULL OR jsonb_typeof(v_students) <> 'array' THEN
    RETURN jsonb_build_object('found', false);
  END IF;

  SELECT s INTO v_stu
  FROM jsonb_array_elements(v_students) s
  WHERE UPPER(regexp_replace(BTRIM(COALESCE(s->>'nisn', '')), '\s+', '', 'g')) = UPPER(v_nisn)
  LIMIT 1;

  IF v_stu IS NULL AND v_nisn_nozero IS NOT NULL AND LENGTH(v_nisn_nozero) >= 4 THEN
    SELECT COUNT(*)::integer INTO v_nozero_cnt
    FROM jsonb_array_elements(v_students) s
    WHERE UPPER(NULLIF(LTRIM(regexp_replace(BTRIM(COALESCE(s->>'nisn', '')), '\s+', '', 'g'), '0'), '')) = UPPER(v_nisn_nozero);

    IF v_nozero_cnt = 1 THEN
      SELECT s INTO v_stu
      FROM jsonb_array_elements(v_students) s
      WHERE UPPER(NULLIF(LTRIM(regexp_replace(BTRIM(COALESCE(s->>'nisn', '')), '\s+', '', 'g'), '0'), '')) = UPPER(v_nisn_nozero)
      LIMIT 1;
    END IF;
  END IF;

  IF v_stu IS NULL THEN
    RETURN jsonb_build_object('found', false);
  END IF;

  RETURN jsonb_build_object(
    'found', true,
    'name', COALESCE(v_stu->>'name', '-'),
    'class', COALESCE(v_stu->>'class', 'Umum'),
    'examRoom', COALESCE(NULLIF(BTRIM(COALESCE(v_stu->>'examRoom', v_stu->>'room', v_stu->>'ruang', '')), ''), '')
  );
END;
$$;

-- Helper Internal: Eksekusi Brankas Soal tanpa re-check PIN (hanya dipanggil dari server backend terautentikasi atau cbt_sync_question_vault)
CREATE OR REPLACE FUNCTION cbt_sync_question_vault_internal(
  p_actor_role TEXT,
  p_questions JSONB DEFAULT NULL,
  p_delete_key TEXT DEFAULT NULL,
  p_replace_all BOOLEAN DEFAULT false
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role TEXT := LOWER(BTRIM(COALESCE(p_actor_role, 'guru')));
  v_q JSONB;
  v_qkey TEXT;
  v_qraw JSONB;
  v_qtype TEXT;
  v_qsub TEXT;
  v_norm_text TEXT;
  v_opts_sig TEXT;
  v_corr_ans JSONB;
  v_has_stmt_keys BOOLEAN := false;
  v_stmts_keys JSONB;
  v_donor_key RECORD;
  v_incoming_keys TEXT[] := ARRAY[]::text[];
  v_clean_raw JSONB;
  v_rows JSONB := '[]'::jsonb;
  v_count INTEGER := 0;
BEGIN
  IF v_role NOT IN ('admin', 'guru') THEN
    RETURN jsonb_build_object(
      'success', false,
      'unauthorized', true,
      'message', 'Akses brankas soal & kunci jawaban tertutup untuk peran ini.'
    );
  END IF;

  IF COALESCE(p_replace_all, false) AND (p_questions IS NULL OR jsonb_typeof(p_questions) <> 'array' OR jsonb_array_length(p_questions) = 0) THEN
    DELETE FROM cbt_question_keys;
    DELETE FROM cbt_questions;
    RETURN jsonb_build_object('success', true, 'count', 0, 'cleared', true);
  END IF;

  IF BTRIM(COALESCE(p_delete_key, '')) <> '' THEN
    DELETE FROM cbt_question_keys WHERE question_key = BTRIM(p_delete_key);
    DELETE FROM cbt_questions WHERE question_key = BTRIM(p_delete_key);
    RETURN jsonb_build_object('success', true, 'deleted', BTRIM(p_delete_key));
  END IF;

  IF p_questions IS NOT NULL AND jsonb_typeof(p_questions) = 'array' THEN
    FOR v_q IN SELECT * FROM jsonb_array_elements(p_questions) LOOP
      v_qraw := CASE WHEN (v_q ? 'raw_data') THEN v_q->'raw_data' ELSE v_q END;
      v_qkey := BTRIM(COALESCE(v_q->>'question_key', v_qraw->>'id', ''));
      IF v_qkey = '' THEN CONTINUE; END IF;

      v_incoming_keys := array_append(v_incoming_keys, v_qkey);
      v_qtype := COALESCE(NULLIF(BTRIM(v_qraw->>'type'), ''), 'single');
      v_qsub := COALESCE(NULLIF(BTRIM(v_qraw->>'subject'), ''), 'Umum');

      v_corr_ans := NULL;
      IF (v_qraw ? 'correctAnswer') AND jsonb_typeof(v_qraw->'correctAnswer') <> 'null' THEN
        IF jsonb_typeof(v_qraw->'correctAnswer') = 'array' THEN
          IF jsonb_array_length(v_qraw->'correctAnswer') > 0 THEN
            v_corr_ans := v_qraw->'correctAnswer';
          END IF;
        ELSIF BTRIM(COALESCE(v_qraw->>'correctAnswer', '')) <> '' THEN
          v_corr_ans := v_qraw->'correctAnswer';
        END IF;
      END IF;

      v_stmts_keys := NULL;
      v_has_stmt_keys := false;
      IF jsonb_typeof(v_qraw->'statements') = 'array' THEN
        SELECT EXISTS (
          SELECT 1
          FROM jsonb_array_elements(v_qraw->'statements') s
          WHERE (s ? 'correct')
            AND jsonb_typeof(s->'correct') <> 'null'
            AND BTRIM(COALESCE(s->>'correct', '')) <> ''
        ) INTO v_has_stmt_keys;

        IF v_has_stmt_keys THEN
          SELECT COALESCE(
            jsonb_agg(jsonb_build_object('id', s->'id', 'text', s->'text', 'correct', s->'correct')),
            '[]'::jsonb
          ) INTO v_stmts_keys
          FROM jsonb_array_elements(v_qraw->'statements') s;
        END IF;
      END IF;

      -- Jika payload masuk tanpa kunci (mis. dari backup parsial / pergeseran ID), cari & petakan ulang kunci lama di brankas server
      IF v_corr_ans IS NULL AND v_stmts_keys IS NULL AND LOWER(v_qtype) <> 'passage' THEN
        v_norm_text := cbt_normalize_question_match_text(v_qraw->>'question');
        v_opts_sig := cbt_build_question_options_sig(v_qraw);

        SELECT k.correct_answer, k.statements INTO v_donor_key
        FROM cbt_question_keys k
        WHERE k.question_key = v_qkey
          AND cbt_question_has_key(v_qtype, k.correct_answer, k.statements)
        LIMIT 1;

        IF NOT FOUND AND LENGTH(v_norm_text) >= 6 THEN
          SELECT k.correct_answer, k.statements INTO v_donor_key
          FROM cbt_questions q
          JOIN cbt_question_keys k ON k.question_key = q.question_key
          WHERE LOWER(BTRIM(q.subject)) = LOWER(v_qsub)
            AND LOWER(BTRIM(COALESCE(q.raw_data->>'type', q.q_type, 'single'))) = LOWER(v_qtype)
            AND cbt_normalize_question_match_text(q.raw_data->>'question') = v_norm_text
            AND cbt_question_has_key(v_qtype, k.correct_answer, k.statements)
          ORDER BY
            CASE WHEN v_opts_sig <> '' AND cbt_build_question_options_sig(q.raw_data) = v_opts_sig THEN 0 ELSE 1 END ASC,
            k.updated_at DESC
          LIMIT 1;
        END IF;

        IF NOT FOUND AND LENGTH(v_opts_sig) >= 8 THEN
          SELECT k.correct_answer, k.statements INTO v_donor_key
          FROM cbt_questions q
          JOIN cbt_question_keys k ON k.question_key = q.question_key
          WHERE LOWER(BTRIM(q.subject)) = LOWER(v_qsub)
            AND LOWER(BTRIM(COALESCE(q.raw_data->>'type', q.q_type, 'single'))) = LOWER(v_qtype)
            AND cbt_build_question_options_sig(q.raw_data) = v_opts_sig
            AND cbt_question_has_key(v_qtype, k.correct_answer, k.statements)
          ORDER BY k.updated_at DESC
          LIMIT 1;
        END IF;

        IF FOUND THEN
          v_corr_ans := v_donor_key.correct_answer;
          v_stmts_keys := v_donor_key.statements;
        END IF;
      END IF;

      -- Jangan pernah menimpa kunci jawaban yang sudah ada dengan NULL jika payload tidak membawa kunci
      IF v_corr_ans IS NOT NULL OR v_stmts_keys IS NOT NULL THEN
        INSERT INTO cbt_question_keys (question_key, q_type, correct_answer, statements, updated_at)
        VALUES (
          v_qkey,
          v_qtype,
          v_corr_ans,
          v_stmts_keys,
          NOW()
        )
        ON CONFLICT (question_key) DO UPDATE SET
          q_type = EXCLUDED.q_type,
          correct_answer = COALESCE(EXCLUDED.correct_answer, cbt_question_keys.correct_answer),
          statements = COALESCE(EXCLUDED.statements, cbt_question_keys.statements),
          updated_at = NOW();
      END IF;

      v_clean_raw := cbt_strip_question_keys(v_qraw);

      INSERT INTO cbt_questions (question_key, subject, class_level, created_by, q_type, updated_at, raw_data)
      VALUES (
        v_qkey,
        v_qsub,
        COALESCE(NULLIF(BTRIM(v_qraw->>'classLevel'), ''), 'Semua Kelas'),
        COALESCE(v_qraw->>'createdBy', ''),
        v_qtype,
        NOW(),
        v_clean_raw
      )
      ON CONFLICT (question_key) DO UPDATE SET
        subject = EXCLUDED.subject,
        class_level = EXCLUDED.class_level,
        created_by = EXCLUDED.created_by,
        q_type = EXCLUDED.q_type,
        updated_at = NOW(),
        raw_data = EXCLUDED.raw_data;

      v_count := v_count + 1;
    END LOOP;

    -- Pada mode replace_all, bersihkan soal usang HANYA SETELAH seluruh kunci selesai dipetakan & disimpan
    IF COALESCE(p_replace_all, false) AND COALESCE(array_length(v_incoming_keys, 1), 0) > 0 THEN
      DELETE FROM cbt_questions WHERE NOT (question_key = ANY(v_incoming_keys));
      DELETE FROM cbt_question_keys WHERE NOT (question_key = ANY(v_incoming_keys));
    END IF;

    RETURN jsonb_build_object('success', true, 'count', v_count);
  END IF;

  -- Mode Baca untuk Guru/Admin: gabungkan soal + kunci jawaban dari cbt_question_keys (termasuk remap statement jika ID pernyataan bergeser)
  SELECT COALESCE(
    jsonb_agg(
      (
        CASE
          WHEN k.question_key IS NULL THEN q.raw_data
          WHEN COALESCE(q.raw_data->>'type', q.q_type, 'single') = 'true_false' THEN
            jsonb_set(
              q.raw_data,
              '{statements}',
              COALESCE(
                (
                  SELECT jsonb_agg(
                    jsonb_build_object(
                      'id', qs.elem->'id',
                      'text', qs.elem->'text',
                      'correct', COALESCE(
                        (
                          SELECT ks.elem->'correct'
                          FROM jsonb_array_elements(COALESCE(k.statements, '[]'::jsonb)) WITH ORDINALITY AS ks(elem, k_idx)
                          WHERE (ks.elem->>'id' IS NOT NULL AND ks.elem->>'id' = qs.elem->>'id')
                             OR (
                               NULLIF(LOWER(BTRIM(COALESCE(ks.elem->>'text', ''))), '') IS NOT NULL
                               AND LOWER(BTRIM(COALESCE(ks.elem->>'text', ''))) = LOWER(BTRIM(COALESCE(qs.elem->>'text', '')))
                             )
                             OR (
                               jsonb_array_length(COALESCE(k.statements, '[]'::jsonb)) = jsonb_array_length(COALESCE(q.raw_data->'statements', '[]'::jsonb))
                               AND ks.k_idx = qs.idx
                             )
                          ORDER BY
                            CASE
                              WHEN ks.elem->>'id' = qs.elem->>'id' THEN 1
                              WHEN NULLIF(LOWER(BTRIM(COALESCE(ks.elem->>'text', ''))), '') = LOWER(BTRIM(COALESCE(qs.elem->>'text', ''))) THEN 2
                              ELSE 3
                            END ASC
                          LIMIT 1
                        ),
                        qs.elem->'correct'
                      )
                    )
                    ORDER BY qs.idx
                  )
                  FROM jsonb_array_elements(COALESCE(q.raw_data->'statements', '[]'::jsonb)) WITH ORDINALITY AS qs(elem, idx)
                ),
                COALESCE(q.raw_data->'statements', '[]'::jsonb)
              ),
              true
            )
          ELSE
            CASE
              WHEN k.correct_answer IS NOT NULL THEN jsonb_set(q.raw_data, '{correctAnswer}', k.correct_answer, true)
              ELSE q.raw_data
            END
        END
      )
      ORDER BY
        CASE
          WHEN (q.raw_data->>'sortOrder') ~ '^\d+(\.\d+)?$' THEN (q.raw_data->>'sortOrder')::numeric
          ELSE 999999999
        END ASC,
        q.question_key ASC
    ),
    '[]'::jsonb
  ) INTO v_rows
  FROM cbt_questions q
  LEFT JOIN cbt_question_keys k ON k.question_key = q.question_key;

  RETURN jsonb_build_object('success', true, 'rows', v_rows);
END;
$$;

-- RPC 4: Sinkronisasi Bank Soal Khusus Guru & Admin (verifikasi PIN saat dipanggil langsung via RPC SQL)
CREATE OR REPLACE FUNCTION cbt_sync_question_vault(
  p_identifier TEXT,
  p_pin TEXT,
  p_questions JSONB DEFAULT NULL,
  p_delete_key TEXT DEFAULT NULL,
  p_replace_all BOOLEAN DEFAULT false
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_auth JSONB;
  v_role TEXT;
BEGIN
  v_auth := cbt_verify_teacher_pin_internal(p_identifier, p_pin);
  IF NOT COALESCE((v_auth->>'valid')::boolean, false) THEN
    RETURN jsonb_build_object(
      'success', false,
      'unauthorized', NOT COALESCE((v_auth->>'not_seeded')::boolean, false),
      'not_seeded', COALESCE((v_auth->>'not_seeded')::boolean, false),
      'message', COALESCE(v_auth->>'message', 'Akses brankas soal ditolak.')
    );
  END IF;

  v_role := LOWER(COALESCE(v_auth->'teacher'->>'role', 'guru'));
  RETURN cbt_sync_question_vault_internal(v_role, p_questions, p_delete_key, p_replace_all);
END;
$$;

-- RPC 5: Koreksi Jawaban & Simpan Hasil Ujian Secara Aman di Server Postgres
CREATE OR REPLACE FUNCTION cbt_grade_and_submit_exam(p_payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_student JSONB := COALESCE(p_payload->'student', '{}'::jsonb);
  v_exam_title TEXT := COALESCE(p_payload->>'examTitle', 'Ujian CBT');
  v_subject TEXT := COALESCE(p_payload->>'subject', 'Umum');
  v_attempt INTEGER := GREATEST(1, COALESCE((p_payload->>'attemptNumber')::integer, 1));
  v_completed_at TEXT := COALESCE(NULLIF(BTRIM(p_payload->>'completedAt'), ''), TO_CHAR(NOW() AT TIME ZONE 'Asia/Jakarta', 'DD/MM/YYYY, HH24.MI.SS'));
  v_duration_used INTEGER := GREATEST(0, COALESCE((p_payload->>'durationUsedSeconds')::integer, 0));
  v_cheat_count INTEGER := GREATEST(0, COALESCE((p_payload->>'cheatCount')::integer, 0));
  v_cheat_logs JSONB := COALESCE(p_payload->'cheatLogs', '[]'::jsonb);
  v_finish_reason TEXT := COALESCE(p_payload->>'finishReason', 'Selesai mandiri oleh peserta');
  v_q_ids JSONB := COALESCE(p_payload->'questionIds', '[]'::jsonb);
  v_answers JSONB := COALESCE(p_payload->'answers', '{}'::jsonb);

  v_qid_elem JSONB;
  v_qid TEXT;
  v_idx INTEGER := 0;
  v_qraw JSONB;
  v_kraw RECORD;
  v_has_key BOOLEAN := false;
  v_type TEXT;
  v_weight NUMERIC;
  v_ans_obj JSONB;
  v_stu_ans JSONB;
  v_earned NUMERIC;
  v_is_fully_correct BOOLEAN;
  v_status TEXT;
  v_stu_display TEXT;
  v_cor_display TEXT;
  v_cor_val JSONB;
  v_cor_single TEXT;
  v_stu_single TEXT;
  v_cor_keys TEXT[];
  v_stu_keys TEXT[];
  v_cor_selected INTEGER;
  v_inc_selected INTEGER;
  v_stmts JSONB;
  v_stmt_len INTEGER;
  v_stmt_cor_cnt INTEGER;
  v_stmt JSONB;
  v_stmt_cor_val TEXT;
  v_stmt_given_val TEXT;
  v_has_any_tf BOOLEAN;
  v_all_tf_answered BOOLEAN;

  v_total_earned NUMERIC := 0;
  v_max_points NUMERIC := 0;
  v_correct_cnt INTEGER := 0;
  v_incorrect_cnt INTEGER := 0;
  v_unattempted_cnt INTEGER := 0;
  v_matched_cnt INTEGER := 0;
  v_final_score INTEGER := 0;
  v_details JSONB := '[]'::jsonb;
  v_res_id TEXT := COALESCE(
    NULLIF(BTRIM(p_payload->>'id'), ''),
    'RES_' || (EXTRACT(EPOCH FROM NOW()) * 1000)::bigint::text || '_' || SUBSTR(MD5(RANDOM()::text), 1, 4)
  );
  v_existing_rec RECORD;
  v_full_record JSONB;
  v_sess_key TEXT;
  v_nisn TEXT := BTRIM(COALESCE(v_student->>'nisn', ''));
  v_students_list JSONB;
  v_stu_found BOOLEAN := false;
  v_cfg JSONB;
  v_scheds JSONB;
  v_max_attempts INTEGER := 1;
  v_existing_attempts INTEGER := 0;
  v_sch_max INTEGER;
BEGIN
  IF v_nisn = '' OR LENGTH(v_nisn) > 64 THEN
    RETURN jsonb_build_object('success', false, 'message', 'Identitas NISN peserta tidak valid.');
  END IF;

  -- Validasi bahwa NISN terdaftar (jika roster siswa sudah terisi di server)
  SELECT value INTO v_students_list FROM cbt_school_state WHERE key = 'cbt_students_list' LIMIT 1;
  IF v_students_list IS NOT NULL AND jsonb_typeof(v_students_list) = 'array' AND jsonb_array_length(v_students_list) > 0 THEN
    SELECT EXISTS (
      SELECT 1 FROM jsonb_array_elements(v_students_list) s
      WHERE UPPER(regexp_replace(BTRIM(COALESCE(s->>'nisn', '')), '\s+', '', 'g')) = UPPER(regexp_replace(v_nisn, '\s+', '', 'g'))
         OR UPPER(NULLIF(LTRIM(regexp_replace(BTRIM(COALESCE(s->>'nisn', '')), '\s+', '', 'g'), '0'), '')) = UPPER(NULLIF(LTRIM(regexp_replace(v_nisn, '\s+', '', 'g'), '0'), ''))
    ) INTO v_stu_found;
    IF NOT v_stu_found THEN
      RETURN jsonb_build_object('success', false, 'message', 'Peserta tidak terdaftar di daftar siswa sekolah.');
    END IF;
  END IF;

  -- Idempotensi: jika submit ulang akibat gangguan jaringan mengirim ID yang sama, kembalikan bukti yang sudah tersimpan tanpa duplikasi
  SELECT final_score, total_questions, cheat_count, completed_at, finish_reason
  INTO v_existing_rec
  FROM cbt_exam_results
  WHERE student_nisn = v_nisn
    AND raw_data->>'id' = v_res_id
  LIMIT 1;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'success', true,
      'duplicate', true,
      'receipt', jsonb_build_object(
        'id', v_res_id,
        'student', v_student,
        'examTitle', v_exam_title,
        'subject', v_subject,
        'attemptNumber', v_attempt,
        'completedAt', COALESCE(v_existing_rec.completed_at, v_completed_at),
        'totalQuestions', COALESCE(v_existing_rec.total_questions, jsonb_array_length(v_q_ids)),
        'cheatCount', COALESCE(v_existing_rec.cheat_count, v_cheat_count),
        'finishReason', COALESCE(v_existing_rec.finish_reason, v_finish_reason),
        'isRemedial', (COALESCE(v_existing_rec.final_score, 0) < 75),
        'remedialStatus', CASE WHEN COALESCE(v_existing_rec.final_score, 0) < 75 THEN 'Remedial' ELSE 'Tidak Remedial' END
      )
    );
  END IF;

  -- Penegakan batas percobaan di sisi server (anti-bypass batas ulang)
  SELECT value INTO v_cfg FROM cbt_school_state WHERE key = 'cbt_config' LIMIT 1;
  SELECT value INTO v_scheds FROM cbt_school_state WHERE key = 'cbt_exam_schedules' LIMIT 1;
  IF v_cfg IS NOT NULL AND jsonb_typeof(v_cfg) = 'object' THEN
    IF jsonb_typeof(v_cfg->'subjectMaxAttempts') = 'object' THEN
      SELECT GREATEST(1, (kv.value #>> '{}')::integer) INTO v_max_attempts
      FROM jsonb_each(v_cfg->'subjectMaxAttempts') kv
      WHERE LOWER(BTRIM(kv.key)) = LOWER(BTRIM(v_subject))
        AND (kv.value #>> '{}') ~ '^\d+$'
      LIMIT 1;
    END IF;
    IF v_max_attempts IS NULL OR v_max_attempts < 1 THEN
      v_max_attempts := GREATEST(1, COALESCE(NULLIF(v_cfg->>'maxAttempts', '')::integer, 1));
    END IF;
  END IF;
  IF v_scheds IS NOT NULL AND jsonb_typeof(v_scheds) = 'array' THEN
    SELECT GREATEST(1, (sch->>'maxAttempts')::integer) INTO v_sch_max
    FROM jsonb_array_elements(v_scheds) sch
    WHERE LOWER(BTRIM(COALESCE(sch->>'subject', ''))) = LOWER(BTRIM(v_subject))
      AND COALESCE((sch->>'isActive')::boolean, (sch->>'active')::boolean, false) = true
      AND COALESCE(sch->>'maxAttempts', '') ~ '^\d+$'
    LIMIT 1;
    IF v_sch_max IS NOT NULL AND v_sch_max >= 1 THEN
      v_max_attempts := v_sch_max;
    END IF;
  END IF;
  v_max_attempts := GREATEST(1, COALESCE(v_max_attempts, 1));

  SELECT COUNT(*)::integer INTO v_existing_attempts
  FROM cbt_exam_results
  WHERE UPPER(BTRIM(student_nisn)) = UPPER(v_nisn)
    AND LOWER(BTRIM(subject)) = LOWER(BTRIM(v_subject))
    AND student_nisn NOT IN ('__CBT_STATE__', '__CBT_QUESTION_ROW__')
    AND exam_title <> '__CBT_LIVE_SESSION__';

  IF v_existing_attempts >= v_max_attempts THEN
    RETURN jsonb_build_object(
      'success', false,
      'maxAttemptsReached', true,
      'message', 'Batas percobaan ujian (' || v_max_attempts || 'x) untuk mata pelajaran "' || v_subject || '" telah tercapai.'
    );
  END IF;

  FOR v_qid_elem IN SELECT * FROM jsonb_array_elements(v_q_ids) LOOP
    v_idx := v_idx + 1;
    v_qid := BTRIM(v_qid_elem #>> '{}');

    SELECT raw_data INTO v_qraw FROM cbt_questions WHERE question_key = v_qid LIMIT 1;
    IF v_qraw IS NULL THEN
      CONTINUE;
    END IF;
    v_matched_cnt := v_matched_cnt + 1;

    SELECT * INTO v_kraw FROM cbt_question_keys WHERE question_key = v_qid LIMIT 1;
    v_has_key := FOUND;

    v_type := COALESCE(v_qraw->>'type', 'single');
    v_weight := GREATEST(1, COALESCE((v_qraw->>'weight')::numeric, 10));
    v_max_points := v_max_points + v_weight;

    v_ans_obj := v_answers->v_qid;
    v_stu_ans := CASE WHEN v_ans_obj IS NOT NULL THEN v_ans_obj->'answer' ELSE NULL END;

    v_earned := 0;
    v_is_fully_correct := false;
    v_status := 'unattempted';
    v_stu_display := '-';
    v_cor_display := '-';
    v_cor_val := NULL;

    IF v_type = 'single' THEN
      v_cor_single := COALESCE(v_kraw.correct_answer #>> '{}', v_qraw->>'correctAnswer', '-');
      v_cor_val := to_jsonb(v_cor_single);
      v_cor_display := COALESCE(NULLIF(v_cor_single, ''), '-');
      v_stu_single := CASE WHEN v_stu_ans IS NOT NULL AND jsonb_typeof(v_stu_ans) = 'string' THEN v_stu_ans #>> '{}' ELSE NULL END;
      v_stu_display := COALESCE(NULLIF(v_stu_single, ''), '-');

      IF v_stu_single IS NULL OR v_stu_single = '' THEN
        v_unattempted_cnt := v_unattempted_cnt + 1;
        v_status := 'unattempted';
      ELSIF v_stu_single = v_cor_single THEN
        v_earned := v_weight;
        v_is_fully_correct := true;
        v_correct_cnt := v_correct_cnt + 1;
        v_status := 'correct';
      ELSE
        v_incorrect_cnt := v_incorrect_cnt + 1;
        v_status := 'incorrect';
      END IF;

    ELSIF v_type = 'multiple' THEN
      v_cor_val := COALESCE(v_kraw.correct_answer, v_qraw->'correctAnswer', '[]'::jsonb);
      IF jsonb_typeof(v_cor_val) = 'array' THEN
        SELECT COALESCE(array_agg(x #>> '{}'), ARRAY[]::text[]) INTO v_cor_keys FROM jsonb_array_elements(v_cor_val) x;
      ELSIF jsonb_typeof(v_cor_val) = 'string' THEN
        v_cor_keys := ARRAY[v_cor_val #>> '{}'];
      ELSE
        v_cor_keys := ARRAY[]::text[];
      END IF;

      IF v_stu_ans IS NOT NULL AND jsonb_typeof(v_stu_ans) = 'array' THEN
        SELECT COALESCE(array_agg(x #>> '{}'), ARRAY[]::text[]) INTO v_stu_keys FROM jsonb_array_elements(v_stu_ans) x;
      ELSE
        v_stu_keys := ARRAY[]::text[];
      END IF;

      v_cor_display := COALESCE(NULLIF(array_to_string(v_cor_keys, ','), ''), '-');
      v_stu_display := CASE WHEN COALESCE(array_length(v_stu_keys, 1), 0) > 0 THEN array_to_string(v_stu_keys, ',') ELSE '-' END;

      IF COALESCE(array_length(v_stu_keys, 1), 0) = 0 THEN
        v_unattempted_cnt := v_unattempted_cnt + 1;
        v_status := 'unattempted';
      ELSE
        SELECT COUNT(*) INTO v_cor_selected FROM unnest(v_stu_keys) k WHERE k = ANY(v_cor_keys);
        SELECT COUNT(*) INTO v_inc_selected FROM unnest(v_stu_keys) k WHERE NOT (k = ANY(v_cor_keys));

        IF COALESCE(array_length(v_cor_keys, 1), 0) > 0 AND v_cor_selected = array_length(v_cor_keys, 1) AND v_inc_selected = 0 THEN
          v_earned := v_weight;
          v_is_fully_correct := true;
          v_correct_cnt := v_correct_cnt + 1;
          v_status := 'correct';
        ELSIF COALESCE(array_length(v_cor_keys, 1), 0) > 0 AND v_cor_selected > 0 AND v_inc_selected = 0 THEN
          v_earned := ROUND((v_cor_selected::numeric / array_length(v_cor_keys, 1)::numeric) * v_weight);
          IF v_earned > 0 THEN v_correct_cnt := v_correct_cnt + 1; ELSE v_incorrect_cnt := v_incorrect_cnt + 1; END IF;
          v_status := 'incorrect';
        ELSE
          v_incorrect_cnt := v_incorrect_cnt + 1;
          v_status := 'incorrect';
        END IF;
      END IF;

    ELSIF v_type = 'true_false' THEN
      v_stmts := COALESCE(v_kraw.statements, v_qraw->'statements', '[]'::jsonb);
      IF jsonb_typeof(v_stmts) <> 'array' THEN
        v_stmts := '[]'::jsonb;
      END IF;
      v_stmt_len := jsonb_array_length(v_stmts);
      v_stmt_cor_cnt := 0;
      v_has_any_tf := false;
      v_all_tf_answered := (v_stmt_len > 0);
      v_cor_display := '';
      v_stu_display := '';

      IF v_stmt_len > 0 THEN
        FOR v_stmt IN SELECT * FROM jsonb_array_elements(v_stmts) LOOP
          v_stmt_cor_val := COALESCE(v_stmt->>'correct', '');
          v_stmt_given_val := CASE
            WHEN v_stu_ans IS NOT NULL AND jsonb_typeof(v_stu_ans) = 'object' THEN COALESCE(v_stu_ans->>(v_stmt->>'id'), '')
            ELSE ''
          END;
          v_cor_display := CASE WHEN v_cor_display = '' THEN COALESCE(NULLIF(v_stmt_cor_val, ''), '-') ELSE v_cor_display || ',' || COALESCE(NULLIF(v_stmt_cor_val, ''), '-') END;
          v_stu_display := CASE WHEN v_stu_display = '' THEN COALESCE(NULLIF(v_stmt_given_val, ''), '-') ELSE v_stu_display || ',' || COALESCE(NULLIF(v_stmt_given_val, ''), '-') END;
          IF v_stmt_given_val <> '' THEN
            v_has_any_tf := true;
          ELSE
            v_all_tf_answered := false;
          END IF;
          IF v_stmt_given_val <> '' AND v_stmt_given_val = v_stmt_cor_val THEN
            v_stmt_cor_cnt := v_stmt_cor_cnt + 1;
          END IF;
        END LOOP;
      END IF;

      IF NOT v_has_any_tf THEN
        v_stu_display := '-';
      END IF;
      IF v_cor_display = '' THEN
        v_cor_display := '-';
      END IF;
      v_cor_val := to_jsonb(v_cor_display);

      IF NOT v_all_tf_answered THEN
        v_unattempted_cnt := v_unattempted_cnt + 1;
        v_status := 'unattempted';
      ELSE
        v_earned := ROUND((v_stmt_cor_cnt::numeric / v_stmt_len::numeric) * v_weight);
        IF v_stmt_cor_cnt = v_stmt_len THEN
          v_is_fully_correct := true;
          v_correct_cnt := v_correct_cnt + 1;
          v_status := 'correct';
        ELSE
          v_incorrect_cnt := v_incorrect_cnt + 1;
          v_status := 'incorrect';
        END IF;
      END IF;
    END IF;

    v_total_earned := v_total_earned + v_earned;

    v_details := v_details || jsonb_build_array(
      jsonb_build_object(
        'questionNumber', v_idx,
        'questionId', v_qraw->'id',
        'type', v_type,
        'questionText', v_qraw->>'question',
        'studentAnswer', v_stu_ans,
        'correctAnswer', v_cor_val,
        'studentAnswerDisplay', v_stu_display,
        'correctAnswerDisplay', v_cor_display,
        'status', v_status,
        'earnedScore', v_earned,
        'maxScore', v_weight,
        'isFullyCorrect', v_is_fully_correct
      )
    );
  END LOOP;

  IF jsonb_array_length(v_q_ids) > 0 AND v_matched_cnt = 0 THEN
    RETURN jsonb_build_object('success', false, 'not_seeded', true, 'message', 'Bank soal Cloud belum tersinkron.');
  END IF;

  IF v_max_points > 0 THEN
    v_final_score := ROUND((v_total_earned / v_max_points) * 100);
  ELSE
    v_final_score := 0;
  END IF;

  v_full_record := jsonb_build_object(
    'id', v_res_id,
    'student', v_student,
    'examTitle', v_exam_title,
    'subject', v_subject,
    'attemptNumber', v_attempt,
    'completedAt', v_completed_at,
    'durationUsedSeconds', v_duration_used,
    'correctCount', v_correct_cnt,
    'incorrectCount', v_incorrect_cnt,
    'unattemptedCount', v_unattempted_cnt,
    'totalQuestions', v_idx,
    'totalEarnedPoints', v_total_earned,
    'maxPossiblePoints', v_max_points,
    'finalScore', v_final_score,
    'cheatCount', v_cheat_count,
    'cheatLogs', v_cheat_logs,
    'finishReason', v_finish_reason,
    'detailedAnswers', v_details
  );

  INSERT INTO cbt_exam_results (
    student_name, student_nisn, student_class, exam_title, subject,
    final_score, correct_count, incorrect_count, unattempted_count,
    total_questions, cheat_count, completed_at, finish_reason, raw_data
  ) VALUES (
    COALESCE(v_student->>'name', '-'),
    v_nisn,
    COALESCE(v_student->>'class', 'Umum'),
    v_exam_title,
    v_subject,
    v_final_score,
    v_correct_cnt,
    v_incorrect_cnt,
    v_unattempted_cnt,
    v_idx,
    v_cheat_count,
    v_completed_at,
    v_finish_reason,
    v_full_record
  );

  v_sess_key := UPPER(v_nisn) || '__' || LOWER(BTRIM(v_subject));
  INSERT INTO cbt_student_sessions (
    session_key, student_nisn, student_name, student_class, subject,
    status, attempt_number, answered_count, total_questions, remaining_seconds,
    cheat_count, final_score, completed_at, updated_at, raw_data
  ) VALUES (
    v_sess_key,
    v_nisn,
    COALESCE(v_student->>'name', '-'),
    COALESCE(v_student->>'class', 'Umum'),
    v_subject,
    'completed',
    v_attempt,
    GREATEST(0, v_idx - v_unattempted_cnt),
    v_idx,
    0,
    v_cheat_count,
    v_final_score,
    v_completed_at,
    NOW(),
    jsonb_build_object(
      'nisn', v_nisn,
      'name', COALESCE(v_student->>'name', '-'),
      'class', COALESCE(v_student->>'class', 'Umum'),
      'examRoom', COALESCE(NULLIF(BTRIM(COALESCE(v_student->>'examRoom', v_student->>'room', '')), ''), ''),
      'subject', v_subject,
      'status', 'completed',
      'attemptNumber', v_attempt,
      'answeredCount', GREATEST(0, v_idx - v_unattempted_cnt),
      'totalQuestions', v_idx,
      'remainingSeconds', 0,
      'cheatCount', v_cheat_count,
      'finalScore', v_final_score,
      'finishReason', v_finish_reason,
      'completedAt', v_completed_at,
      'updatedAt', NOW()
    )
  )
  ON CONFLICT (session_key) DO UPDATE SET
    status = 'completed',
    attempt_number = EXCLUDED.attempt_number,
    answered_count = EXCLUDED.answered_count,
    total_questions = EXCLUDED.total_questions,
    remaining_seconds = 0,
    cheat_count = EXCLUDED.cheat_count,
    final_score = EXCLUDED.final_score,
    completed_at = EXCLUDED.completed_at,
    updated_at = NOW(),
    raw_data = EXCLUDED.raw_data;

  -- Hanya kembalikan bukti selesai ke siswa (TANPA nilai maupun kunci jawaban, hanya status Remedial/Tidak Remedial!)
  RETURN jsonb_build_object(
    'success', true,
    'receipt', jsonb_build_object(
      'id', v_res_id,
      'student', v_student,
      'examTitle', v_exam_title,
      'subject', v_subject,
      'attemptNumber', v_attempt,
      'completedAt', v_completed_at,
      'totalQuestions', v_idx,
      'cheatCount', v_cheat_count,
      'finishReason', v_finish_reason,
      'isRemedial', (v_final_score < 75),
      'remedialStatus', CASE WHEN v_final_score < 75 THEN 'Remedial' ELSE 'Tidak Remedial' END
    )
  );
END;
$$;

-- RPC 6: Ambil Konfigurasi Publik untuk Layar Login Siswa (TANPA token & TANPA PIN)
CREATE OR REPLACE FUNCTION cbt_get_public_exam_config()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_cfg JSONB;
  v_school_cfg JSONB;
  v_scheds JSONB;
  v_migrated JSONB;
  v_state JSONB := '{}'::jsonb;
BEGIN
  SELECT value INTO v_cfg FROM cbt_school_state WHERE key = 'cbt_config' LIMIT 1;
  IF v_cfg IS NULL THEN
    SELECT raw_data INTO v_cfg FROM cbt_exam_results
    WHERE student_nisn = '__CBT_STATE__' AND student_name = 'cbt_config'
    ORDER BY id DESC LIMIT 1;
  END IF;

  SELECT value INTO v_school_cfg FROM cbt_school_state WHERE key = 'cbt_school_config' LIMIT 1;
  IF v_school_cfg IS NULL THEN
    SELECT raw_data INTO v_school_cfg FROM cbt_exam_results
    WHERE student_nisn = '__CBT_STATE__' AND student_name = 'cbt_school_config'
    ORDER BY id DESC LIMIT 1;
  END IF;

  SELECT value INTO v_scheds FROM cbt_school_state WHERE key = 'cbt_exam_schedules' LIMIT 1;
  IF v_scheds IS NULL THEN
    SELECT raw_data INTO v_scheds FROM cbt_exam_results
    WHERE student_nisn = '__CBT_STATE__' AND student_name = 'cbt_exam_schedules'
    ORDER BY id DESC LIMIT 1;
  END IF;

  SELECT value INTO v_migrated FROM cbt_school_state WHERE key = 'cbt_questions_migrated_v1' LIMIT 1;

  IF v_school_cfg IS NOT NULL AND jsonb_typeof(v_school_cfg) = 'object' THEN
    v_state := jsonb_set(v_state, '{cbt_school_config}', (v_school_cfg - 'kopSuratImage' - 'logoLeft' - 'logoRight'), true);
  END IF;
  IF v_cfg IS NOT NULL AND jsonb_typeof(v_cfg) = 'object' THEN
    v_state := jsonb_set(v_state, '{cbt_config}', (v_cfg - 'examToken' - 'adminPin'), true);
  END IF;
  IF v_scheds IS NOT NULL AND jsonb_typeof(v_scheds) = 'array' THEN
    v_state := jsonb_set(v_state, '{cbt_exam_schedules}', cbt_strip_schedule_tokens(v_scheds), true);
  END IF;
  IF v_migrated IS NOT NULL THEN
    v_state := jsonb_set(v_state, '{cbt_questions_migrated_v1}', v_migrated, true);
  END IF;

  RETURN jsonb_build_object('success', true, 'state', v_state);
END;
$$;

-- Helper Internal: Baca / Simpan Token Ujian di Brankas Server berdasarkan role terverifikasi
CREATE OR REPLACE FUNCTION cbt_sync_token_vault_internal(
  p_actor_role TEXT,
  p_config_token TEXT DEFAULT NULL,
  p_schedule_tokens JSONB DEFAULT NULL,
  p_mode TEXT DEFAULT 'read'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role TEXT := LOWER(BTRIM(COALESCE(p_actor_role, 'guru')));
  v_item JSONB;
  v_sid TEXT;
  v_tok TEXT;
  v_cfg_token TEXT;
  v_sched_tokens JSONB := '{}'::jsonb;
  v_cfg JSONB;
  v_scheds JSONB;
  v_rec RECORD;
BEGIN
  IF v_role NOT IN ('admin', 'guru', 'pengawas') THEN
    RETURN jsonb_build_object('success', false, 'unauthorized', true, 'message', 'Autentikasi staf gagal.');
  END IF;

  IF LOWER(COALESCE(p_mode, 'read')) = 'write' THEN
    IF v_role <> 'admin' THEN
      RETURN jsonb_build_object('success', false, 'unauthorized', true, 'message', 'Hanya Admin yang dapat mengubah token ujian.');
    END IF;

    IF p_config_token IS NOT NULL AND BTRIM(p_config_token) <> '' THEN
      INSERT INTO cbt_exam_tokens (token_key, token_value, updated_at)
      VALUES ('config', UPPER(BTRIM(p_config_token)), NOW())
      ON CONFLICT (token_key) DO UPDATE SET
        token_value = EXCLUDED.token_value,
        updated_at = NOW();
    END IF;

    IF p_schedule_tokens IS NOT NULL AND jsonb_typeof(p_schedule_tokens) = 'array' THEN
      DELETE FROM cbt_exam_tokens WHERE token_key LIKE 'schedule:%';
      FOR v_item IN SELECT * FROM jsonb_array_elements(p_schedule_tokens) LOOP
        v_sid := BTRIM(COALESCE(v_item->>'id', ''));
        v_tok := UPPER(BTRIM(COALESCE(v_item->>'token', '')));
        IF v_sid <> '' AND v_tok <> '' THEN
          INSERT INTO cbt_exam_tokens (token_key, token_value, updated_at)
          VALUES ('schedule:' || v_sid, v_tok, NOW())
          ON CONFLICT (token_key) DO UPDATE SET
            token_value = EXCLUDED.token_value,
            updated_at = NOW();
        END IF;
      END LOOP;
    END IF;

    SELECT value INTO v_cfg FROM cbt_school_state WHERE key = 'cbt_config' LIMIT 1;
    IF v_cfg IS NOT NULL AND ((v_cfg ? 'examToken') OR (v_cfg ? 'adminPin')) THEN
      UPDATE cbt_school_state
      SET value = (v_cfg - 'examToken' - 'adminPin'), updated_at = NOW()
      WHERE key = 'cbt_config';
    END IF;

    SELECT value INTO v_scheds FROM cbt_school_state WHERE key = 'cbt_exam_schedules' LIMIT 1;
    IF v_scheds IS NOT NULL AND jsonb_typeof(v_scheds) = 'array' AND EXISTS (SELECT 1 FROM jsonb_array_elements(v_scheds) s WHERE s ? 'token') THEN
      UPDATE cbt_school_state
      SET value = cbt_strip_schedule_tokens(v_scheds), updated_at = NOW()
      WHERE key = 'cbt_exam_schedules';
    END IF;

    RETURN jsonb_build_object('success', true);
  END IF;

  SELECT token_value INTO v_cfg_token FROM cbt_exam_tokens WHERE token_key = 'config' LIMIT 1;
  IF COALESCE(v_cfg_token, '') = '' THEN
    SELECT UPPER(BTRIM(COALESCE(value->>'examToken', ''))) INTO v_cfg_token
    FROM cbt_school_state WHERE key = 'cbt_config' LIMIT 1;
  END IF;

  FOR v_rec IN SELECT token_key, token_value FROM cbt_exam_tokens WHERE token_key LIKE 'schedule:%' LOOP
    v_sid := SUBSTRING(v_rec.token_key FROM 10);
    IF v_sid <> '' THEN
      v_sched_tokens := jsonb_set(v_sched_tokens, ARRAY[v_sid], to_jsonb(v_rec.token_value), true);
    END IF;
  END LOOP;

  SELECT value INTO v_scheds FROM cbt_school_state WHERE key = 'cbt_exam_schedules' LIMIT 1;
  IF v_scheds IS NOT NULL AND jsonb_typeof(v_scheds) = 'array' THEN
    FOR v_item IN SELECT * FROM jsonb_array_elements(v_scheds) LOOP
      v_sid := BTRIM(COALESCE(v_item->>'id', ''));
      v_tok := UPPER(BTRIM(COALESCE(v_item->>'token', '')));
      IF v_sid <> '' AND v_tok <> '' AND NOT (v_sched_tokens ? v_sid) THEN
        v_sched_tokens := jsonb_set(v_sched_tokens, ARRAY[v_sid], to_jsonb(v_tok), true);
      END IF;
    END LOOP;
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'configToken', COALESCE(NULLIF(v_cfg_token, ''), 'CBT80M'),
    'scheduleTokens', v_sched_tokens
  );
END;
$$;

-- RPC 7: Baca / Simpan Token Ujian di Brankas Server (Hanya Admin/Guru/Pengawas Terautentikasi)
CREATE OR REPLACE FUNCTION cbt_sync_token_vault(
  p_identifier TEXT,
  p_pin TEXT,
  p_config_token TEXT DEFAULT NULL,
  p_schedule_tokens JSONB DEFAULT NULL,
  p_mode TEXT DEFAULT 'read'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_auth JSONB;
  v_role TEXT;
BEGIN
  v_auth := cbt_verify_teacher_pin_internal(p_identifier, p_pin);
  IF NOT COALESCE((v_auth->>'valid')::boolean, false) THEN
    RETURN jsonb_build_object(
      'success', false,
      'unauthorized', true,
      'message', COALESCE(v_auth->>'message', 'Autentikasi staf gagal.')
    );
  END IF;

  v_role := LOWER(COALESCE(v_auth->'teacher'->>'role', 'guru'));
  RETURN cbt_sync_token_vault_internal(v_role, p_config_token, p_schedule_tokens, p_mode);
END;
$$;

-- Helper Internal: Normalisasi token kelas (Romawi VII/VIII/IX + rentang 7-8-9 / 7-9)
CREATE OR REPLACE FUNCTION cbt_expand_class_tokens(p_raw TEXT)
RETURNS TEXT[]
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  v_clean TEXT := UPPER(BTRIM(COALESCE(p_raw, '')));
  v_parts TEXT[];
  v_part TEXT;
  v_res TEXT[] := ARRAY[]::text[];
  v_norm TEXT;
  v_match TEXT[];
  v_num_a INTEGER;
  v_num_b INTEGER;
  v_i INTEGER;
  v_seg TEXT;
  v_segs TEXT[];
BEGIN
  IF v_clean = '' THEN RETURN v_res; END IF;
  -- Gunakan \y (word boundary POSIX PostgreSQL — jangan \b karena di PostgreSQL \b bermakna backspace!)
  v_clean := regexp_replace(v_clean, '\y(KELAS|TINGKAT|KLS)\y', '', 'gi');
  v_clean := regexp_replace(v_clean, '\s+(DAN|&)\s+', ',', 'gi');
  v_clean := regexp_replace(v_clean, '\s*(S/D|SD|TO)\s*', '-', 'gi');
  v_parts := regexp_split_to_array(v_clean, '[,;/]+');

  FOREACH v_part IN ARRAY v_parts LOOP
    v_part := BTRIM(v_part);
    IF v_part = '' THEN CONTINUE; END IF;

    -- Konversi awalan Kelas/Tingkat jika menempel tanpa spasi (misal "Kelas7" -> "7")
    v_part := regexp_replace(v_part, '^(KELAS|TINGKAT|KLS)\s*', '', 'i');

    -- Konversi angka romawi pada setiap segmen (misal "VII-IX" -> "7-9", "VII-A" -> "7-A")
    v_part := regexp_replace(v_part, '\yXII\y', '12', 'gi');
    v_part := regexp_replace(v_part, '\yXI\y', '11', 'gi');
    v_part := regexp_replace(v_part, '\yVIII\y', '8', 'gi');
    v_part := regexp_replace(v_part, '\yVII\y', '7', 'gi');
    v_part := regexp_replace(v_part, '\yVI\y', '6', 'gi');
    v_part := regexp_replace(v_part, '\yIX\y', '9', 'gi');
    v_part := regexp_replace(v_part, '\yIV\y', '4', 'gi');
    v_part := regexp_replace(v_part, '\yX\y', '10', 'gi');

    -- Cek rentang / daftar tingkat dipisah strip: misal 7-8-9 atau 7-9 atau VII-IX
    v_norm := regexp_replace(v_part, '\s+', '', 'g');
    IF v_norm ~ '^\d+(-\d+)+$' THEN
      v_segs := regexp_split_to_array(v_norm, '-');
      IF array_length(v_segs, 1) = 2 THEN
        v_num_a := v_segs[1]::integer;
        v_num_b := v_segs[2]::integer;
        IF v_num_a <= v_num_b AND (v_num_b - v_num_a) <= 6 THEN
          FOR v_i IN v_num_a..v_num_b LOOP
            v_res := array_append(v_res, v_i::text);
          END LOOP;
          CONTINUE;
        END IF;
      END IF;
      FOREACH v_seg IN ARRAY v_segs LOOP
        v_res := array_append(v_res, v_seg);
      END LOOP;
      CONTINUE;
    END IF;

    -- Token tunggal seperti VII-a -> 7A, 8 B -> 8B, 9 -> 9, VIIA -> 7A
    v_norm := regexp_replace(v_part, '[\s\-_]+', '', 'g');
    v_norm := regexp_replace(v_norm, '^(KELAS|TINGKAT|KLS)', '', 'i');
    v_norm := regexp_replace(v_norm, '^XII', '12', 'i');
    v_norm := regexp_replace(v_norm, '^XI', '11', 'i');
    v_norm := regexp_replace(v_norm, '^VIII', '8', 'i');
    v_norm := regexp_replace(v_norm, '^VII', '7', 'i');
    v_norm := regexp_replace(v_norm, '^VI', '6', 'i');
    v_norm := regexp_replace(v_norm, '^IX', '9', 'i');
    v_norm := regexp_replace(v_norm, '^IV', '4', 'i');
    v_norm := regexp_replace(v_norm, '^X', '10', 'i');

    IF v_norm <> '' THEN
      v_res := array_append(v_res, v_norm);
    END IF;
  END LOOP;

  RETURN v_res;
END;
$$;

-- Helper Internal: Cek kesesuaian kelas siswa terhadap classLevel jadwal di server
CREATE OR REPLACE FUNCTION cbt_matches_class_level(p_sched_class TEXT, p_student_class TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  v_qc TEXT := UPPER(BTRIM(COALESCE(p_sched_class, '')));
  v_tc TEXT := UPPER(BTRIM(COALESCE(p_student_class, '')));
  v_q_parts TEXT[];
  v_t_parts TEXT[];
  v_q TEXT;
  v_t TEXT;
  v_q_grade TEXT;
  v_t_grade TEXT;
BEGIN
  IF v_qc = '' OR v_qc ~ '(SEMUA|ALL)' THEN RETURN true; END IF;
  IF v_tc = '' OR v_tc ~ '(SEMUA|ALL)' THEN RETURN true; END IF;

  v_q_parts := cbt_expand_class_tokens(v_qc);
  v_t_parts := cbt_expand_class_tokens(v_tc);

  IF COALESCE(array_length(v_q_parts, 1), 0) = 0 OR COALESCE(array_length(v_t_parts, 1), 0) = 0 THEN
    RETURN true;
  END IF;

  FOREACH v_q IN ARRAY v_q_parts LOOP
    IF v_q IN ('SEMUA', 'SEMUAKELAS', 'ALL') THEN RETURN true; END IF;
    v_q_grade := substring(v_q FROM '^(\d+)');

    FOREACH v_t IN ARRAY v_t_parts LOOP
      IF v_q = v_t THEN RETURN true; END IF;
      v_t_grade := substring(v_t FROM '^(\d+)');
      IF v_q_grade IS NOT NULL AND v_t_grade IS NOT NULL AND v_q_grade = v_t_grade THEN
        IF v_q = v_q_grade OR v_t = v_t_grade THEN RETURN true; END IF;
      END IF;
    END LOOP;
  END LOOP;

  RETURN false;
END;
$$;

-- RPC 8: Validasi Token Ujian Siswa di Sisi Server (tanpa mengirim token asli ke browser siswa!)
CREATE OR REPLACE FUNCTION cbt_verify_exam_token(
  p_token TEXT,
  p_schedule_id TEXT DEFAULT NULL,
  p_student_class TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_input_token TEXT := UPPER(BTRIM(COALESCE(p_token, '')));
  v_sched_id TEXT := BTRIM(COALESCE(p_schedule_id, ''));
  v_stu_class TEXT := BTRIM(COALESCE(p_student_class, ''));
  v_cfg JSONB;
  v_scheds JSONB;
  v_cfg_token TEXT;
  v_has_active BOOLEAN := false;
  v_selected JSONB := NULL;
  v_matched JSONB := NULL;
  v_matched_exact_id JSONB := NULL;
  v_matched_class JSONB := NULL;
  v_matched_any JSONB := NULL;
  v_sch JSONB;
  v_sch_tok TEXT;
  v_is_sched_active BOOLEAN;
  v_sched_class TEXT;
BEGIN
  IF v_input_token = '' THEN
    RETURN jsonb_build_object('success', false, 'valid', false, 'message', 'Harap masukkan Token Ujian!');
  END IF;

  SELECT value INTO v_cfg FROM cbt_school_state WHERE key = 'cbt_config' LIMIT 1;
  IF v_cfg IS NULL THEN
    SELECT raw_data INTO v_cfg FROM cbt_exam_results
    WHERE student_nisn = '__CBT_STATE__' AND student_name = 'cbt_config'
    ORDER BY id DESC LIMIT 1;
  END IF;

  SELECT value INTO v_scheds FROM cbt_school_state WHERE key = 'cbt_exam_schedules' LIMIT 1;
  IF v_scheds IS NULL THEN
    SELECT raw_data INTO v_scheds FROM cbt_exam_results
    WHERE student_nisn = '__CBT_STATE__' AND student_name = 'cbt_exam_schedules'
    ORDER BY id DESC LIMIT 1;
  END IF;

  SELECT token_value INTO v_cfg_token FROM cbt_exam_tokens WHERE token_key = 'config' LIMIT 1;
  IF COALESCE(v_cfg_token, '') = '' THEN
    v_cfg_token := UPPER(BTRIM(COALESCE(v_cfg->>'examToken', '')));
  END IF;
  IF COALESCE(v_cfg_token, '') = '' THEN
    v_cfg_token := 'CBT80M';
  END IF;

  IF v_scheds IS NOT NULL AND jsonb_typeof(v_scheds) = 'array' THEN
    FOR v_sch IN SELECT * FROM jsonb_array_elements(v_scheds) LOOP
      v_is_sched_active := COALESCE((v_sch->>'isActive')::boolean, (v_sch->>'active')::boolean, false);
      IF v_is_sched_active THEN
        v_has_active := true;
        v_sched_class := COALESCE(NULLIF(v_sch->>'classLevel', ''), NULLIF(v_sch->>'targetClass', ''), 'Semua Kelas');

        IF v_selected IS NULL
           OR (v_sched_id <> '' AND BTRIM(COALESCE(v_sch->>'id', '')) = v_sched_id)
           OR (v_stu_class <> '' AND cbt_matches_class_level(v_sched_class, v_stu_class) AND v_sched_id = '') THEN
          v_selected := v_sch;
        END IF;

        SELECT token_value INTO v_sch_tok
        FROM cbt_exam_tokens
        WHERE token_key = 'schedule:' || BTRIM(COALESCE(v_sch->>'id', ''))
        LIMIT 1;
        IF COALESCE(v_sch_tok, '') = '' THEN
          v_sch_tok := UPPER(BTRIM(COALESCE(v_sch->>'token', '')));
        END IF;
        IF COALESCE(v_sch_tok, '') = '' THEN
          v_sch_tok := v_cfg_token;
        END IF;

        IF UPPER(BTRIM(v_sch_tok)) = v_input_token THEN
          IF v_matched_any IS NULL THEN
            v_matched_any := v_sch;
          END IF;

          IF v_sched_id <> '' AND BTRIM(COALESCE(v_sch->>'id', '')) = v_sched_id THEN
            IF v_stu_class = '' OR cbt_matches_class_level(v_sched_class, v_stu_class) THEN
              v_matched_exact_id := v_sch;
            ELSIF v_matched_exact_id IS NULL THEN
              v_matched_exact_id := v_sch;
            END IF;
          END IF;

          IF v_stu_class <> '' AND cbt_matches_class_level(v_sched_class, v_stu_class) THEN
            IF v_matched_class IS NULL OR (v_sched_id <> '' AND BTRIM(COALESCE(v_sch->>'id', '')) = v_sched_id) THEN
              v_matched_class := v_sch;
            END IF;
          END IF;
        END IF;
      END IF;
    END LOOP;
  END IF;

  IF v_has_active THEN
    -- Prioritas: cocok kelas siswa (dan/atau schedule_id yang dipilih) -> exact schedule_id -> kecocokan pertama
    v_matched := COALESCE(v_matched_class, v_matched_exact_id, v_matched_any);

    IF v_matched IS NULL THEN
      RETURN jsonb_build_object(
        'success', false,
        'valid', false,
        'message', 'Token ujian "' || v_input_token || '" tidak cocok dengan jadwal ujian (' || COALESCE(v_selected->>'subject', '-') || '). Periksa kembali atau tanyakan kepada Pengawas Ruang!'
      );
    END IF;

    v_sched_class := COALESCE(NULLIF(v_matched->>'classLevel', ''), NULLIF(v_matched->>'targetClass', ''), '');
    IF v_stu_class <> '' AND v_sched_class <> '' AND NOT cbt_matches_class_level(v_sched_class, v_stu_class) THEN
      RETURN jsonb_build_object(
        'success', false,
        'valid', false,
        'message', '⛔ Ujian Ditolak: Jadwal "' || COALESCE(v_matched->>'subject', '-') || '" (' || v_sched_class || ') bukan untuk Kelas ' || v_stu_class || '. Pilih mata pelajaran lain yang sesuai kelas Anda.'
      );
    END IF;

    RETURN jsonb_build_object(
      'success', true,
      'valid', true,
      'mode', 'schedule',
      'schedule', (v_matched - 'token')
    );
  END IF;

  -- Mode Manual (belum ada jadwal aktif)
  IF v_input_token <> UPPER(BTRIM(v_cfg_token)) THEN
    RETURN jsonb_build_object(
      'success', false,
      'valid', false,
      'message', 'Token ujian salah! Periksa kembali atau tanyakan kepada Pengawas Ruang / Proktor.'
    );
  END IF;

  IF v_stu_class <> '' AND COALESCE(v_cfg->>'targetClass', '') <> '' AND NOT cbt_matches_class_level(v_cfg->>'targetClass', v_stu_class) THEN
    RETURN jsonb_build_object(
      'success', false,
      'valid', false,
      'message', '⛔ Ujian Ditolak: Ujian "' || COALESCE(v_cfg->>'subject', '-') || '" saat ini dikhususkan untuk ' || COALESCE(v_cfg->>'targetClass', '-') || '.'
    );
  END IF;

  RETURN jsonb_build_object('success', true, 'valid', true, 'mode', 'manual');
END;
$$;

-- =========================================================================
-- SKRIP MIGRASI & PEMETAAN ULANG KUNCI JAWABAN (ANTI HILANG & ANTI GESER INDEKS)
-- Mengumpulkan seluruh jejak kunci dari cbt_questions, cbt_question_keys,
-- cbt_school_state, & riwayat hasil ujian lalu memetakan ulang ke ID soal aktif.
-- =========================================================================

CREATE OR REPLACE FUNCTION cbt_migrate_and_remap_question_keys_internal(p_dry_run BOOLEAN DEFAULT false)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_total_q INTEGER := 0;
  v_already_keyed INTEGER := 0;
  v_migrated_embedded INTEGER := 0;
  v_remap_id INTEGER := 0;
  v_remap_text INTEGER := 0;
  v_remap_opts INTEGER := 0;
  v_remap_order INTEGER := 0;
  v_remaining_missing INTEGER := 0;
  v_target RECORD;
  v_donor RECORD;
  v_stmts JSONB;
  v_matched_tier TEXT;
  v_used_donor_keys TEXT[] := ARRAY[]::text[];
BEGIN
  CREATE TEMP TABLE IF NOT EXISTS _cbt_key_donors (
    source_rank INTEGER,
    donor_key TEXT,
    subject_norm TEXT,
    q_type_norm TEXT,
    text_norm TEXT,
    opts_sig TEXT,
    sort_order NUMERIC,
    subject_ordinal INTEGER,
    correct_answer JSONB,
    statements JSONB
  ) ON COMMIT DROP;

  TRUNCATE TABLE _cbt_key_donors;

  -- 0) Pastikan kunci yang masih tertanam di cbt_questions dipindahkan aman ke cbt_question_keys terlebih dahulu
  FOR v_target IN
    SELECT question_key, q_type, raw_data, updated_at
    FROM cbt_questions
    WHERE (raw_data ? 'correctAnswer')
       OR (jsonb_typeof(raw_data->'statements') = 'array' AND EXISTS (
         SELECT 1 FROM jsonb_array_elements(raw_data->'statements') s WHERE s ? 'correct'
       ))
  LOOP
    v_stmts := NULL;
    IF jsonb_typeof(v_target.raw_data->'statements') = 'array' THEN
      SELECT COALESCE(
        jsonb_agg(jsonb_build_object('id', s->'id', 'text', s->'text', 'correct', s->'correct')),
        '[]'::jsonb
      ) INTO v_stmts
      FROM jsonb_array_elements(v_target.raw_data->'statements') s;
    END IF;

    IF cbt_question_has_key(COALESCE(v_target.raw_data->>'type', v_target.q_type, 'single'), v_target.raw_data->'correctAnswer', v_stmts) THEN
      IF NOT p_dry_run THEN
        INSERT INTO cbt_question_keys (question_key, q_type, correct_answer, statements, updated_at)
        VALUES (
          v_target.question_key,
          COALESCE(v_target.raw_data->>'type', v_target.q_type, 'single'),
          v_target.raw_data->'correctAnswer',
          v_stmts,
          COALESCE(v_target.updated_at, NOW())
        )
        ON CONFLICT (question_key) DO UPDATE SET
          q_type = EXCLUDED.q_type,
          correct_answer = COALESCE(EXCLUDED.correct_answer, cbt_question_keys.correct_answer),
          statements = COALESCE(EXCLUDED.statements, cbt_question_keys.statements),
          updated_at = NOW();

        UPDATE cbt_questions
        SET raw_data = cbt_strip_question_keys(v_target.raw_data)
        WHERE question_key = v_target.question_key;
      END IF;
      v_migrated_embedded := v_migrated_embedded + 1;
    END IF;
  END LOOP;

  -- 1) Sumber Donor 1: cbt_question_keys (termasuk kunci yatim/lama yang ID soalnya pernah berubah)
  INSERT INTO _cbt_key_donors
  SELECT
    1,
    k.question_key,
    LOWER(BTRIM(COALESCE(q.subject, q.raw_data->>'subject', ''))),
    LOWER(BTRIM(COALESCE(q.raw_data->>'type', k.q_type, 'single'))),
    cbt_normalize_question_match_text(q.raw_data->>'question'),
    cbt_build_question_options_sig(q.raw_data),
    CASE WHEN (q.raw_data->>'sortOrder') ~ '^\d+(\.\d+)?$' THEN (q.raw_data->>'sortOrder')::numeric ELSE NULL END,
    NULL,
    k.correct_answer,
    k.statements
  FROM cbt_question_keys k
  LEFT JOIN cbt_questions q ON q.question_key = k.question_key
  WHERE cbt_question_has_key(COALESCE(q.raw_data->>'type', k.q_type, 'single'), k.correct_answer, k.statements);

  -- 2) Sumber Donor 2: cbt_school_state ('cbt_questions' legacy JSON array)
  INSERT INTO _cbt_key_donors
  SELECT
    2,
    BTRIM(COALESCE(elem->>'id', '')),
    LOWER(BTRIM(COALESCE(elem->>'subject', 'umum'))),
    LOWER(BTRIM(COALESCE(elem->>'type', 'single'))),
    cbt_normalize_question_match_text(elem->>'question'),
    cbt_build_question_options_sig(elem),
    CASE WHEN (elem->>'sortOrder') ~ '^\d+(\.\d+)?$' THEN (elem->>'sortOrder')::numeric ELSE ord::numeric END,
    ROW_NUMBER() OVER (
      PARTITION BY LOWER(BTRIM(COALESCE(elem->>'subject', 'umum'))), LOWER(BTRIM(COALESCE(elem->>'type', 'single')))
      ORDER BY CASE WHEN (elem->>'sortOrder') ~ '^\d+(\.\d+)?$' THEN (elem->>'sortOrder')::numeric ELSE ord::numeric END ASC
    )::integer,
    elem->'correctAnswer',
    elem->'statements'
  FROM cbt_school_state st,
       LATERAL jsonb_array_elements(st.value) WITH ORDINALITY AS arr(elem, ord)
  WHERE st.key = 'cbt_questions'
    AND jsonb_typeof(st.value) = 'array'
    AND cbt_question_has_key(COALESCE(elem->>'type', 'single'), elem->'correctAnswer', elem->'statements');

  -- 3) Sumber Donor 3: cbt_exam_results fallback rows (__CBT_QUESTION_ROW__ & __CBT_STATE__)
  INSERT INTO _cbt_key_donors
  SELECT
    3,
    BTRIM(COALESCE(r.raw_data->>'id', r.exam_title, '')),
    LOWER(BTRIM(COALESCE(r.raw_data->>'subject', r.subject, 'umum'))),
    LOWER(BTRIM(COALESCE(r.raw_data->>'type', r.finish_reason, 'single'))),
    cbt_normalize_question_match_text(r.raw_data->>'question'),
    cbt_build_question_options_sig(r.raw_data),
    CASE WHEN (r.raw_data->>'sortOrder') ~ '^\d+(\.\d+)?$' THEN (r.raw_data->>'sortOrder')::numeric ELSE NULL END,
    NULL,
    r.raw_data->'correctAnswer',
    r.raw_data->'statements'
  FROM cbt_exam_results r
  WHERE r.student_nisn = '__CBT_QUESTION_ROW__'
    AND r.raw_data IS NOT NULL
    AND cbt_question_has_key(COALESCE(r.raw_data->>'type', r.finish_reason, 'single'), r.raw_data->'correctAnswer', r.raw_data->'statements');

  INSERT INTO _cbt_key_donors
  SELECT
    3,
    BTRIM(COALESCE(elem->>'id', '')),
    LOWER(BTRIM(COALESCE(elem->>'subject', 'umum'))),
    LOWER(BTRIM(COALESCE(elem->>'type', 'single'))),
    cbt_normalize_question_match_text(elem->>'question'),
    cbt_build_question_options_sig(elem),
    CASE WHEN (elem->>'sortOrder') ~ '^\d+(\.\d+)?$' THEN (elem->>'sortOrder')::numeric ELSE ord::numeric END,
    ROW_NUMBER() OVER (
      PARTITION BY LOWER(BTRIM(COALESCE(elem->>'subject', 'umum'))), LOWER(BTRIM(COALESCE(elem->>'type', 'single')))
      ORDER BY CASE WHEN (elem->>'sortOrder') ~ '^\d+(\.\d+)?$' THEN (elem->>'sortOrder')::numeric ELSE ord::numeric END ASC
    )::integer,
    elem->'correctAnswer',
    elem->'statements'
  FROM cbt_exam_results r,
       LATERAL jsonb_array_elements(r.raw_data) WITH ORDINALITY AS arr(elem, ord)
  WHERE r.student_nisn = '__CBT_STATE__'
    AND r.student_name = 'cbt_questions'
    AND jsonb_typeof(r.raw_data) = 'array'
    AND cbt_question_has_key(COALESCE(elem->>'type', 'single'), elem->'correctAnswer', elem->'statements');

  -- 4) Sumber Donor 4: Riwayat detail jawaban ujian siswa yang sudah pernah dikoreksi server
  INSERT INTO _cbt_key_donors
  SELECT DISTINCT ON (
    BTRIM(COALESCE(d->>'questionId', '')),
    LOWER(BTRIM(COALESCE(r.subject, ''))),
    cbt_normalize_question_match_text(d->>'questionText')
  )
    4,
    BTRIM(COALESCE(d->>'questionId', '')),
    LOWER(BTRIM(COALESCE(r.subject, 'umum'))),
    LOWER(BTRIM(COALESCE(d->>'type', 'single'))),
    cbt_normalize_question_match_text(d->>'questionText'),
    '',
    CASE WHEN (d->>'questionNumber') ~ '^\d+$' THEN (d->>'questionNumber')::numeric ELSE NULL END,
    NULL,
    CASE
      WHEN COALESCE(d->>'type', 'single') = 'multiple' THEN
        CASE
          WHEN jsonb_typeof(d->'correctAnswer') = 'array' THEN d->'correctAnswer'
          WHEN NULLIF(BTRIM(COALESCE(d->>'correctAnswerDisplay', '')), '-') IS NOT NULL THEN
            to_jsonb(regexp_split_to_array(BTRIM(d->>'correctAnswerDisplay'), '\s*,\s*'))
          ELSE NULL
        END
      WHEN COALESCE(d->>'type', 'single') = 'single' THEN
        COALESCE(
          CASE WHEN jsonb_typeof(d->'correctAnswer') = 'string' AND NULLIF(BTRIM(d->>'correctAnswer'), '-') IS NOT NULL THEN d->'correctAnswer' ELSE NULL END,
          CASE WHEN NULLIF(BTRIM(COALESCE(d->>'correctAnswerDisplay', '')), '-') IS NOT NULL THEN to_jsonb(BTRIM(d->>'correctAnswerDisplay')) ELSE NULL END
        )
      ELSE NULL
    END,
    NULL
  FROM cbt_exam_results r,
       LATERAL jsonb_array_elements(COALESCE(r.raw_data->'detailedAnswers', '[]'::jsonb)) AS d
  WHERE r.student_nisn NOT IN ('__CBT_STATE__', '__CBT_QUESTION_ROW__')
    AND r.exam_title <> '__CBT_LIVE_SESSION__'
    AND jsonb_typeof(r.raw_data->'detailedAnswers') = 'array'
    AND COALESCE(d->>'type', 'single') IN ('single', 'multiple')
    AND NULLIF(BTRIM(COALESCE(d->>'correctAnswerDisplay', d->>'correctAnswer', '')), '-') IS NOT NULL
    AND BTRIM(COALESCE(d->>'correctAnswerDisplay', d->>'correctAnswer', '')) <> ''
  ORDER BY
    BTRIM(COALESCE(d->>'questionId', '')),
    LOWER(BTRIM(COALESCE(r.subject, ''))),
    cbt_normalize_question_match_text(d->>'questionText'),
    r.id DESC;

  -- Iterasi seluruh soal aktif di cbt_questions (kecuali wacana/passage) untuk audit & pemetaan ulang
  FOR v_target IN
    WITH numbered AS (
      SELECT
        q.question_key,
        LOWER(BTRIM(COALESCE(q.subject, q.raw_data->>'subject', 'umum'))) AS subject_norm,
        LOWER(BTRIM(COALESCE(q.raw_data->>'type', q.q_type, 'single'))) AS q_type_norm,
        cbt_normalize_question_match_text(q.raw_data->>'question') AS text_norm,
        cbt_build_question_options_sig(q.raw_data) AS opts_sig,
        CASE WHEN (q.raw_data->>'sortOrder') ~ '^\d+(\.\d+)?$' THEN (q.raw_data->>'sortOrder')::numeric ELSE NULL END AS sort_order,
        ROW_NUMBER() OVER (
          PARTITION BY LOWER(BTRIM(COALESCE(q.subject, q.raw_data->>'subject', 'umum'))), LOWER(BTRIM(COALESCE(q.raw_data->>'type', q.q_type, 'single')))
          ORDER BY
            CASE WHEN (q.raw_data->>'sortOrder') ~ '^\d+(\.\d+)?$' THEN (q.raw_data->>'sortOrder')::numeric ELSE 999999999 END ASC,
            q.question_key ASC
        )::integer AS subject_ordinal,
        k.correct_answer AS cur_corr,
        k.statements AS cur_stmts
      FROM cbt_questions q
      LEFT JOIN cbt_question_keys k ON k.question_key = q.question_key
    )
    SELECT * FROM numbered ORDER BY sort_order ASC NULLS LAST, question_key ASC
  LOOP
    IF v_target.q_type_norm = 'passage' THEN
      CONTINUE;
    END IF;
    v_total_q := v_total_q + 1;

    IF cbt_question_has_key(v_target.q_type_norm, v_target.cur_corr, v_target.cur_stmts) THEN
      v_already_keyed := v_already_keyed + 1;
      CONTINUE;
    END IF;

    v_matched_tier := NULL;

    -- Tier 1: Cocok exact ID soal
    SELECT * INTO v_donor
    FROM _cbt_key_donors d
    WHERE d.donor_key = v_target.question_key
      AND cbt_question_has_key(v_target.q_type_norm, d.correct_answer, d.statements)
    ORDER BY d.source_rank ASC
    LIMIT 1;
    IF FOUND THEN
      v_matched_tier := 'by_id';
    END IF;

    -- Tier 2: Cocok Subject + Type + Teks Soal Ternormalisasi (kebal perubahan ID & pergeseran nomor/indeks)
    IF v_matched_tier IS NULL AND LENGTH(v_target.text_norm) >= 6 THEN
      SELECT * INTO v_donor
      FROM _cbt_key_donors d
      WHERE d.subject_norm = v_target.subject_norm
        AND d.q_type_norm = v_target.q_type_norm
        AND d.text_norm = v_target.text_norm
        AND cbt_question_has_key(v_target.q_type_norm, d.correct_answer, d.statements)
      ORDER BY
        CASE WHEN v_target.opts_sig <> '' AND d.opts_sig = v_target.opts_sig THEN 0 ELSE 1 END ASC,
        ABS(COALESCE(d.sort_order, 0) - COALESCE(v_target.sort_order, 0)) ASC,
        d.source_rank ASC
      LIMIT 1;
      IF FOUND THEN
        v_matched_tier := 'by_text';
      END IF;
    END IF;

    -- Tier 3: Cocok Subject + Type + Signature Opsi Jawaban (untuk soal bergambar / teks pendek)
    IF v_matched_tier IS NULL AND LENGTH(v_target.opts_sig) >= 8 THEN
      SELECT * INTO v_donor
      FROM _cbt_key_donors d
      WHERE d.subject_norm = v_target.subject_norm
        AND d.q_type_norm = v_target.q_type_norm
        AND d.opts_sig = v_target.opts_sig
        AND cbt_question_has_key(v_target.q_type_norm, d.correct_answer, d.statements)
      ORDER BY
        ABS(COALESCE(d.sort_order, 0) - COALESCE(v_target.sort_order, 0)) ASC,
        d.source_rank ASC
      LIMIT 1;
      IF FOUND THEN
        v_matched_tier := 'by_options';
      END IF;
    END IF;

    -- Tier 4: Cocok Pergeseran Indeks / Nomor Urut dalam mapel & tipe yang sama (khusus donor yatim yang ID lamanya sudah tidak aktif)
    IF v_matched_tier IS NULL THEN
      SELECT * INTO v_donor
      FROM _cbt_key_donors d
      WHERE d.subject_norm = v_target.subject_norm
        AND d.q_type_norm = v_target.q_type_norm
        AND d.donor_key <> ''
        AND NOT (d.donor_key = ANY(v_used_donor_keys))
        AND NOT EXISTS (SELECT 1 FROM cbt_questions cq WHERE cq.question_key = d.donor_key)
        AND (
          (v_target.sort_order IS NOT NULL AND d.sort_order IS NOT NULL AND d.sort_order = v_target.sort_order)
          OR (d.subject_ordinal IS NOT NULL AND d.subject_ordinal = v_target.subject_ordinal)
        )
        AND (
          v_target.text_norm = '' OR d.text_norm = ''
          OR LEFT(v_target.text_norm, 20) = LEFT(d.text_norm, 20)
        )
        AND cbt_question_has_key(v_target.q_type_norm, d.correct_answer, d.statements)
      ORDER BY d.source_rank ASC
      LIMIT 1;
      IF FOUND THEN
        v_matched_tier := 'by_index_shift';
      END IF;
    END IF;

    IF v_matched_tier IS NOT NULL THEN
      IF v_donor.donor_key IS NOT NULL AND v_donor.donor_key <> '' THEN
        v_used_donor_keys := array_append(v_used_donor_keys, v_donor.donor_key);
      END IF;

      IF NOT p_dry_run THEN
        INSERT INTO cbt_question_keys (question_key, q_type, correct_answer, statements, updated_at)
        VALUES (
          v_target.question_key,
          v_target.q_type_norm,
          v_donor.correct_answer,
          v_donor.statements,
          NOW()
        )
        ON CONFLICT (question_key) DO UPDATE SET
          q_type = EXCLUDED.q_type,
          correct_answer = COALESCE(EXCLUDED.correct_answer, cbt_question_keys.correct_answer),
          statements = COALESCE(EXCLUDED.statements, cbt_question_keys.statements),
          updated_at = NOW();
      END IF;

      IF v_matched_tier = 'by_id' THEN v_remap_id := v_remap_id + 1;
      ELSIF v_matched_tier = 'by_text' THEN v_remap_text := v_remap_text + 1;
      ELSIF v_matched_tier = 'by_options' THEN v_remap_opts := v_remap_opts + 1;
      ELSIF v_matched_tier = 'by_index_shift' THEN v_remap_order := v_remap_order + 1;
      END IF;
    ELSE
      v_remaining_missing := v_remaining_missing + 1;
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'success', true,
    'dryRun', p_dry_run,
    'totalQuestions', v_total_q,
    'alreadyKeyed', v_already_keyed,
    'migratedEmbedded', v_migrated_embedded,
    'remappedById', v_remap_id,
    'remappedByText', v_remap_text,
    'remappedByOptions', v_remap_opts,
    'remappedByIndexShift', v_remap_order,
    'totalRecovered', (v_remap_id + v_remap_text + v_remap_opts + v_remap_order),
    'remainingMissingKeys', v_remaining_missing
  );
END;
$$;

-- RPC 9: Jalankan Migrasi & Pemetaan Ulang Kunci Jawaban oleh Admin/Guru Terautentikasi
CREATE OR REPLACE FUNCTION cbt_migrate_and_remap_question_keys(
  p_identifier TEXT,
  p_pin TEXT,
  p_dry_run BOOLEAN DEFAULT false
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_auth JSONB;
BEGIN
  v_auth := cbt_verify_teacher_pin_internal(p_identifier, p_pin);
  IF NOT COALESCE((v_auth->>'valid')::boolean, false) THEN
    RETURN jsonb_build_object(
      'success', false,
      'unauthorized', true,
      'message', COALESCE(v_auth->>'message', 'Akses migrasi kunci ditolak.')
    );
  END IF;

  IF LOWER(COALESCE(v_auth->'teacher'->>'role', 'guru')) = 'pengawas' THEN
    RETURN jsonb_build_object(
      'success', false,
      'unauthorized', true,
      'message', 'Akun Pengawas Ruang tidak dapat menjalankan migrasi kunci soal.'
    );
  END IF;

  RETURN cbt_migrate_and_remap_question_keys_internal(COALESCE(p_dry_run, false));
END;
$$;

-- RPC 10: Izinkan Ulang / Reset Percobaan Siswa secara atomik (hanya untuk backend terautentikasi)
CREATE OR REPLACE FUNCTION cbt_reset_student_attempt_by_staff(
  p_actor_role TEXT,
  p_nisn TEXT,
  p_subject TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role TEXT := LOWER(BTRIM(COALESCE(p_actor_role, '')));
  v_nisn TEXT := BTRIM(COALESCE(p_nisn, ''));
  v_sub TEXT := BTRIM(COALESCE(p_subject, ''));
  v_del_results INTEGER := 0;
  v_del_sessions INTEGER := 0;
BEGIN
  IF v_role NOT IN ('admin', 'guru', 'pengawas') THEN
    RETURN jsonb_build_object('success', false, 'unauthorized', true, 'message', 'Hanya staf terverifikasi yang dapat mereset percobaan siswa.');
  END IF;
  IF v_nisn = '' THEN
    RETURN jsonb_build_object('success', false, 'message', 'NISN siswa wajib diisi.');
  END IF;

  DELETE FROM cbt_exam_results
  WHERE UPPER(BTRIM(student_nisn)) = UPPER(v_nisn)
    AND student_nisn NOT IN ('__CBT_STATE__', '__CBT_QUESTION_ROW__')
    AND (v_sub = '' OR LOWER(BTRIM(subject)) = LOWER(v_sub));
  GET DIAGNOSTICS v_del_results = ROW_COUNT;

  DELETE FROM cbt_student_sessions
  WHERE UPPER(BTRIM(student_nisn)) = UPPER(v_nisn)
    AND (v_sub = '' OR LOWER(BTRIM(subject)) = LOWER(v_sub));
  GET DIAGNOSTICS v_del_sessions = ROW_COUNT;

  RETURN jsonb_build_object(
    'success', true,
    'deletedResults', v_del_results,
    'deletedSessions', v_del_sessions
  );
END;
$$;

-- Trigger Realtime PostgreSQL LISTEN/NOTIFY untuk dorongan pantauan instan ke Admin, Guru & Pengawas
CREATE OR REPLACE FUNCTION cbt_notify_realtime_event()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_payload JSONB;
BEGIN
  IF TG_TABLE_NAME = 'cbt_student_sessions' THEN
    IF TG_OP = 'DELETE' THEN
      v_payload := jsonb_build_object(
        'table', 'cbt_student_sessions',
        'op', 'DELETE',
        'sessionKey', COALESCE(OLD.session_key, ''),
        'nisn', COALESCE(OLD.student_nisn, ''),
        'subject', COALESCE(OLD.subject, ''),
        'at', NOW()
      );
    ELSE
      v_payload := jsonb_build_object(
        'table', 'cbt_student_sessions',
        'op', TG_OP,
        'sessionKey', COALESCE(NEW.session_key, ''),
        'nisn', COALESCE(NEW.student_nisn, ''),
        'name', LEFT(COALESCE(NEW.student_name, ''), 64),
        'status', COALESCE(NEW.status, ''),
        'cheatCount', COALESCE(NEW.cheat_count, 0),
        'subject', COALESCE(NEW.subject, ''),
        'at', COALESCE(NEW.updated_at, NOW())
      );
    END IF;
    PERFORM pg_notify('cbt_realtime_events', v_payload::text);
  ELSIF TG_TABLE_NAME = 'cbt_exam_results' THEN
    IF TG_OP = 'INSERT' THEN
      IF COALESCE(NEW.student_nisn, '') IN ('__CBT_STATE__', '__CBT_QUESTION_ROW__') OR COALESCE(NEW.exam_title, '') = '__CBT_LIVE_SESSION__' THEN
        RETURN COALESCE(NEW, OLD);
      END IF;
      v_payload := jsonb_build_object(
        'table', 'cbt_exam_results',
        'op', 'INSERT',
        'id', NEW.id,
        'nisn', COALESCE(NEW.student_nisn, ''),
        'name', LEFT(COALESCE(NEW.student_name, ''), 64),
        'class', LEFT(COALESCE(NEW.student_class, ''), 32),
        'subject', COALESCE(NEW.subject, ''),
        'cheatCount', COALESCE(NEW.cheat_count, 0),
        'completedAt', COALESCE(NEW.completed_at, ''),
        'at', NOW()
      );
      PERFORM pg_notify('cbt_realtime_events', v_payload::text);
    ELSIF TG_OP = 'DELETE' THEN
      IF COALESCE(OLD.student_nisn, '') NOT IN ('__CBT_STATE__', '__CBT_QUESTION_ROW__') AND COALESCE(OLD.exam_title, '') <> '__CBT_LIVE_SESSION__' THEN
        v_payload := jsonb_build_object(
          'table', 'cbt_exam_results',
          'op', 'DELETE',
          'nisn', COALESCE(OLD.student_nisn, ''),
          'subject', COALESCE(OLD.subject, ''),
          'at', NOW()
        );
        PERFORM pg_notify('cbt_realtime_events', v_payload::text);
      END IF;
    END IF;
  ELSIF TG_TABLE_NAME = 'cbt_questions' THEN
    v_payload := jsonb_build_object(
      'table', 'cbt_questions',
      'op', TG_OP,
      'questionKey', CASE WHEN TG_OP = 'DELETE' THEN COALESCE(OLD.question_key, '') ELSE COALESCE(NEW.question_key, '') END,
      'subject', CASE WHEN TG_OP = 'DELETE' THEN COALESCE(OLD.subject, '') ELSE COALESCE(NEW.subject, '') END,
      'at', NOW()
    );
    PERFORM pg_notify('cbt_realtime_events', v_payload::text);
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;

DROP TRIGGER IF EXISTS trg_cbt_notify_sessions ON cbt_student_sessions;
CREATE TRIGGER trg_cbt_notify_sessions
AFTER INSERT OR UPDATE OR DELETE ON cbt_student_sessions
FOR EACH ROW EXECUTE FUNCTION cbt_notify_realtime_event();

DROP TRIGGER IF EXISTS trg_cbt_notify_results ON cbt_exam_results;
CREATE TRIGGER trg_cbt_notify_results
AFTER INSERT OR DELETE ON cbt_exam_results
FOR EACH ROW EXECUTE FUNCTION cbt_notify_realtime_event();

DROP TRIGGER IF EXISTS trg_cbt_notify_questions ON cbt_questions;
CREATE TRIGGER trg_cbt_notify_questions
AFTER INSERT OR UPDATE OR DELETE ON cbt_questions
FOR EACH ROW EXECUTE FUNCTION cbt_notify_realtime_event();

-- Jalankan migrasi & pemetaan ulang otomatis secara idempoten saat script SQL ini dijalankan di PostgreSQL
DO $$
BEGIN
  PERFORM cbt_migrate_and_remap_question_keys_internal(false);
END $$;

DO $$
BEGIN
  BEGIN EXECUTE 'REVOKE ALL ON FUNCTION cbt_verify_teacher_pin_internal(TEXT, TEXT) FROM anon, authenticated'; EXCEPTION WHEN undefined_object THEN NULL; END;
  BEGIN EXECUTE 'REVOKE ALL ON FUNCTION cbt_sync_question_vault_internal(TEXT, JSONB, TEXT, BOOLEAN) FROM anon, authenticated'; EXCEPTION WHEN undefined_object THEN NULL; END;
  BEGIN EXECUTE 'REVOKE ALL ON FUNCTION cbt_sync_token_vault_internal(TEXT, TEXT, JSONB, TEXT) FROM anon, authenticated'; EXCEPTION WHEN undefined_object THEN NULL; END;
  BEGIN EXECUTE 'REVOKE ALL ON FUNCTION cbt_migrate_and_remap_question_keys_internal(BOOLEAN) FROM anon, authenticated'; EXCEPTION WHEN undefined_object THEN NULL; END;
  BEGIN EXECUTE 'REVOKE ALL ON FUNCTION cbt_reset_student_attempt_by_staff(TEXT, TEXT, TEXT) FROM anon, authenticated'; EXCEPTION WHEN undefined_object THEN NULL; END;
  BEGIN EXECUTE 'GRANT EXECUTE ON FUNCTION cbt_verify_teacher_login(TEXT, TEXT) TO anon, authenticated'; EXCEPTION WHEN undefined_object THEN NULL; END;
  BEGIN EXECUTE 'GRANT EXECUTE ON FUNCTION cbt_verify_student_login(TEXT, TEXT) TO anon, authenticated'; EXCEPTION WHEN undefined_object THEN NULL; END;
  BEGIN EXECUTE 'GRANT EXECUTE ON FUNCTION cbt_lookup_student_hint(TEXT) TO anon, authenticated'; EXCEPTION WHEN undefined_object THEN NULL; END;
  BEGIN EXECUTE 'GRANT EXECUTE ON FUNCTION cbt_sync_question_vault(TEXT, TEXT, JSONB, TEXT, BOOLEAN) TO anon, authenticated'; EXCEPTION WHEN undefined_object THEN NULL; END;
  BEGIN EXECUTE 'GRANT EXECUTE ON FUNCTION cbt_grade_and_submit_exam(JSONB) TO anon, authenticated'; EXCEPTION WHEN undefined_object THEN NULL; END;
  BEGIN EXECUTE 'GRANT EXECUTE ON FUNCTION cbt_get_public_exam_config() TO anon, authenticated'; EXCEPTION WHEN undefined_object THEN NULL; END;
  BEGIN EXECUTE 'GRANT EXECUTE ON FUNCTION cbt_sync_token_vault(TEXT, TEXT, TEXT, JSONB, TEXT) TO anon, authenticated'; EXCEPTION WHEN undefined_object THEN NULL; END;
  BEGIN EXECUTE 'GRANT EXECUTE ON FUNCTION cbt_verify_exam_token(TEXT, TEXT, TEXT) TO anon, authenticated'; EXCEPTION WHEN undefined_object THEN NULL; END;
  BEGIN EXECUTE 'GRANT EXECUTE ON FUNCTION cbt_matches_class_level(TEXT, TEXT) TO anon, authenticated'; EXCEPTION WHEN undefined_object THEN NULL; END;
  BEGIN EXECUTE 'GRANT EXECUTE ON FUNCTION cbt_expand_class_tokens(TEXT) TO anon, authenticated'; EXCEPTION WHEN undefined_object THEN NULL; END;
  BEGIN EXECUTE 'GRANT EXECUTE ON FUNCTION cbt_migrate_and_remap_question_keys(TEXT, TEXT, BOOLEAN) TO anon, authenticated'; EXCEPTION WHEN undefined_object THEN NULL; END;
END $$;

INSERT INTO cbt_school_state (key, value, updated_at)
VALUES ('__cbt_schema_version', '{"version":"v4.50"}'::jsonb, NOW())
ON CONFLICT (key) DO UPDATE SET
  value = EXCLUDED.value,
  updated_at = NOW();
