-- ============================================================================
-- SUITE DE TESTES DE CONTRATO, VÍNCULOS, COMPATIBILIDADE E IDEMPOTÊNCIA (STAGING)
-- Migration alvo: supabase/migrations/20261211_notifica_s2s_consultas_e_solicitacoes.sql
--
-- IMPORTANTE:
--   * DESTINADO EXCLUSIVAMENTE A AMBIENTE DE HOMOLOGAÇÃO / STAGING COM BANCO REAL.
--   * NÃO EXECUTAR EM PRODUÇÃO.
--   * Todos os blocos rodam em transações revertidas (ROLLBACK) ao final.
--   * Para testes reais de concorrência multi-sessão (dois clientes simultâneos),
--     utilizar o script complementar:
--       supabase/tests/20261211_pg_staging_concurrency.sh
-- ============================================================================

\set ON_ERROR_STOP on

-- ----------------------------------------------------------------------------
-- TESTE 1: Gate de compatibilidade (Seção 0.4) valida definições reais via
--          pg_get_constraintdef na primeira aplicação, na reexecução com histórico
--          existente, em formas equivalentes e rejeita CASCADE / CHECK incorretas
-- ----------------------------------------------------------------------------
BEGIN;
DO $$
DECLARE
  v_has_fk_cascade boolean := false;
  v_chk_rec record;
  v_col_re text;
  v_chk_compact text;
  v_chk_or_body text;
  v_chk_match text[];
  v_chk_vals text[];
  v_has_chk_evento boolean := false;
  v_has_chk_status_novo boolean := false;
  v_has_chk_ator_tipo boolean := false;
  v_has_chk_detalhes boolean := false;
  v_rel regclass;
  v_solic_id uuid := gen_random_uuid();
  v_rejected_count integer := 0;
BEGIN
  -- Helper inline reproduzindo exatamente a validação de Seção 0.4 em tabelas temporárias reais (PostgreSQL pg_get_constraintdef)
  -- 1A. Cenário de primeira aplicação + reexecução com registro preexistente em tabela válida
  CREATE TEMP TABLE tmp_hist_valid (
    id uuid PRIMARY KEY,
    solicitacao_id uuid NOT NULL,
    evento text NOT NULL CHECK (evento IN ('CRIADA', 'APROVADA', 'REJEITADA', 'CANCELADA')),
    status_anterior text,
    status_novo text NOT NULL CHECK (status_novo IN ('Pendente', 'Aprovada', 'Rejeitada', 'Cancelada')),
    ator_tipo text NOT NULL CHECK (ator_tipo IN ('s2s', 'admin')),
    ator_login text NOT NULL,
    detalhes jsonb NOT NULL CHECK (jsonb_typeof(detalhes) = 'object'),
    created_at timestamptz NOT NULL DEFAULT now()
  ) ON COMMIT DROP;

  -- Simula histórico já existente antes de uma reexecução da migration
  INSERT INTO tmp_hist_valid (id, solicitacao_id, evento, status_anterior, status_novo, ator_tipo, ator_login, detalhes)
  VALUES (gen_random_uuid(), v_solic_id, 'CRIADA', NULL, 'Pendente', 's2s', 'analista.notifica', '{"origem":"teste"}'::jsonb);

  -- 1B. Cenário com formas equivalentes geradas pelo PostgreSQL (OR aninhado, = ANY ('{...}'::text[]), 'object' = jsonb_typeof)
  CREATE TEMP TABLE tmp_hist_equiv (
    id uuid PRIMARY KEY,
    solicitacao_id uuid NOT NULL,
    evento text NOT NULL CHECK (((evento = 'CRIADA') OR (evento = 'APROVADA')) OR ((evento = 'REJEITADA') OR (evento = 'CANCELADA'))),
    status_novo text NOT NULL CHECK (status_novo = ANY ('{Pendente,Aprovada,Rejeitada,Cancelada}'::text[])),
    ator_tipo text NOT NULL CHECK (ator_tipo = 's2s' OR ator_tipo = 'admin'),
    detalhes jsonb NOT NULL CHECK ('object' = jsonb_typeof(detalhes))
  ) ON COMMIT DROP;

  -- Valida as 3 tabelas reais: tmp_hist_valid (reexecução), tmp_hist_equiv (equivalentes) e public.integracao_s2s_solicitacoes_historico (aplicada)
  FOREACH v_rel IN ARRAY ARRAY[
    'tmp_hist_valid'::regclass,
    'tmp_hist_equiv'::regclass,
    'public.integracao_s2s_solicitacoes_historico'::regclass
  ]
  LOOP
    v_has_chk_evento := false;
    v_has_chk_status_novo := false;
    v_has_chk_ator_tipo := false;
    v_has_chk_detalhes := false;

    FOR v_chk_rec IN
      SELECT
        a.attname::text AS col_name,
        c.convalidated,
        pg_get_constraintdef(c.oid) AS con_def
      FROM pg_constraint c
      JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
      WHERE c.conrelid = v_rel
        AND c.contype = 'c'
        AND array_length(c.conkey, 1) = 1
        AND a.attname IN ('evento', 'status_novo', 'ator_tipo', 'detalhes')
    LOOP
      IF NOT COALESCE(v_chk_rec.convalidated, false) THEN
        RAISE EXCEPTION 'TEST_FAILED: CHECK NOT VALID inesperada em %.% (%).', v_rel, v_chk_rec.col_name, v_chk_rec.con_def;
      END IF;

      v_col_re := '"?' || v_chk_rec.col_name || '"?';
      v_chk_compact := replace(
        replace(
          replace(regexp_replace(COALESCE(v_chk_rec.con_def, ''), '\s+', '', 'g'), '::text[]', '::__TEXT_ARR__'),
          '::text',
          ''
        ),
        '::__TEXT_ARR__',
        '::text[]'
      );

      IF v_chk_rec.col_name IN ('evento', 'status_novo', 'ator_tipo') THEN
        v_chk_vals := NULL;
        v_chk_match := regexp_match(
          v_chk_compact,
          format('^CHECK\({1,3}\(?%s\)?=ANY\(ARRAY\[(''[^'']+''(?:,''[^'']+'')*)\]\)\){1,3}$', v_col_re)
        );
        IF v_chk_match IS NOT NULL THEN
          SELECT array_agg(DISTINCT val ORDER BY val) INTO v_chk_vals
          FROM unnest(string_to_array(v_chk_match[1], ',')) AS val;
        ELSE
          v_chk_match := regexp_match(
            v_chk_compact,
            format('^CHECK\({1,3}\(?%s\)?=ANY\(''\{([^}]+)\}''::text\[\]\)\){1,3}$', v_col_re)
          );
          IF v_chk_match IS NOT NULL THEN
            SELECT array_agg(DISTINCT ('''' || trim(both '"' from elem) || '''') ORDER BY ('''' || trim(both '"' from elem) || ''''))
            INTO v_chk_vals
            FROM unnest(string_to_array(v_chk_match[1], ',')) AS elem;
          ELSIF v_chk_compact ~ '^CHECK\(.+\)$' THEN
            v_chk_or_body := regexp_replace(substring(v_chk_compact FROM 6), '[()]', '', 'g');
            IF v_chk_or_body ~ format(
              '^(?:(?:%s=''[^'']+''|''[^'']+''=%s)(?:OR(?:%s=''[^'']+''|''[^'']+''=%s))+)$',
              v_col_re, v_col_re, v_col_re, v_col_re
            ) THEN
              SELECT array_agg(DISTINCT m[1] ORDER BY m[1]) INTO v_chk_vals
              FROM regexp_matches(v_chk_or_body, '(''[^'']+'')', 'g') AS m;
            END IF;
          END IF;
        END IF;

        IF v_chk_rec.col_name = 'evento'
           AND v_chk_vals = ARRAY['''APROVADA''', '''CANCELADA''', '''CRIADA''', '''REJEITADA'''] THEN
          v_has_chk_evento := true;
        ELSIF v_chk_rec.col_name = 'status_novo'
           AND v_chk_vals = ARRAY['''Aprovada''', '''Cancelada''', '''Pendente''', '''Rejeitada'''] THEN
          v_has_chk_status_novo := true;
        ELSIF v_chk_rec.col_name = 'ator_tipo'
           AND v_chk_vals = ARRAY['''admin''', '''s2s'''] THEN
          v_has_chk_ator_tipo := true;
        ELSE
          RAISE EXCEPTION 'TEST_FAILED: Definição real de pg_get_constraintdef não reconhecida para %.%: %', v_rel, v_chk_rec.col_name, v_chk_rec.con_def;
        END IF;
      ELSIF v_chk_rec.col_name = 'detalhes' THEN
        IF v_chk_compact ~ '^CHECK\({1,3}(?:\(?jsonb_typeof\("?detalhes"?\)\)?=''object''|''object''=\(?jsonb_typeof\("?detalhes"?\)\)?|\(?jsonb_typeof\("?detalhes"?\)\)?=ANY\(ARRAY\[''object''\]\)|\(?jsonb_typeof\("?detalhes"?\)\)?=ANY\(''\{object\}''::text\[\]\))\){1,3}$' THEN
          v_has_chk_detalhes := true;
        ELSE
          RAISE EXCEPTION 'TEST_FAILED: Definição real de pg_get_constraintdef não reconhecida para %.detalhes: %', v_rel, v_chk_rec.con_def;
        END IF;
      END IF;
    END LOOP;

    IF NOT (v_has_chk_evento AND v_has_chk_status_novo AND v_has_chk_ator_tipo AND v_has_chk_detalhes) THEN
      RAISE EXCEPTION 'TEST_FAILED: Nem todas as 4 CHECKs foram validadas em % (evento=%, status_novo=%, ator_tipo=%, detalhes=%).',
        v_rel, v_has_chk_evento, v_has_chk_status_novo, v_has_chk_ator_tipo, v_has_chk_detalhes;
    END IF;
  END LOOP;

  -- 1C. Cenário negativo: ON DELETE CASCADE + CHECKs permissivas/incompletas/NOT VALID devem ser rejeitadas
  CREATE TEMP TABLE tmp_hist_bad (
    id uuid PRIMARY KEY,
    solicitacao_id uuid NOT NULL REFERENCES public.integracao_s2s_solicitacoes(id) ON DELETE CASCADE,
    evento text NOT NULL CHECK (evento <> ''),
    status_novo text NOT NULL CHECK (status_novo IN ('Pendente', 'Aprovada', 'Rejeitada', 'Cancelada', 'Arquivada')),
    ator_tipo text NOT NULL CHECK (ator_tipo IN ('s2s')),
    ator_login text NOT NULL,
    detalhes jsonb NOT NULL CHECK (jsonb_typeof(detalhes) IN ('object', 'array')),
    created_at timestamptz NOT NULL
  ) ON COMMIT DROP;

  ALTER TABLE tmp_hist_bad ADD CONSTRAINT tmp_chk_evento_not_valid
    CHECK (evento IN ('CRIADA', 'APROVADA', 'REJEITADA', 'CANCELADA')) NOT VALID;

  SELECT bool_or(c.confdeltype = 'c') INTO v_has_fk_cascade
  FROM pg_constraint c
  WHERE c.conrelid = 'tmp_hist_bad'::regclass
    AND c.contype = 'f';

  IF NOT COALESCE(v_has_fk_cascade, false) THEN
    RAISE EXCEPTION 'TEST_FAILED: Esperava confdeltype = c na tabela temporária incompatível.';
  END IF;

  -- Verifica que todas as 5 CHECKs inválidas/NOT VALID em tmp_hist_bad são rejeitadas
  FOR v_chk_rec IN
    SELECT
      a.attname::text AS col_name,
      c.convalidated,
      pg_get_constraintdef(c.oid) AS con_def
    FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
    WHERE c.conrelid = 'tmp_hist_bad'::regclass
      AND c.contype = 'c'
      AND array_length(c.conkey, 1) = 1
      AND a.attname IN ('evento', 'status_novo', 'ator_tipo', 'detalhes')
  LOOP
    IF NOT COALESCE(v_chk_rec.convalidated, false) THEN
      v_rejected_count := v_rejected_count + 1;
      CONTINUE;
    END IF;

    v_col_re := '"?' || v_chk_rec.col_name || '"?';
    v_chk_compact := replace(
      replace(
        replace(regexp_replace(COALESCE(v_chk_rec.con_def, ''), '\s+', '', 'g'), '::text[]', '::__TEXT_ARR__'),
        '::text',
        ''
      ),
      '::__TEXT_ARR__',
      '::text[]'
    );
    v_chk_vals := NULL;

    IF v_chk_rec.col_name IN ('evento', 'status_novo', 'ator_tipo') THEN
      v_chk_match := regexp_match(
        v_chk_compact,
        format('^CHECK\({1,3}\(?%s\)?=ANY\(ARRAY\[(''[^'']+''(?:,''[^'']+'')*)\]\)\){1,3}$', v_col_re)
      );
      IF v_chk_match IS NOT NULL THEN
        SELECT array_agg(DISTINCT val ORDER BY val) INTO v_chk_vals
        FROM unnest(string_to_array(v_chk_match[1], ',')) AS val;
      END IF;

      IF (v_chk_rec.col_name = 'evento' AND v_chk_vals = ARRAY['''APROVADA''', '''CANCELADA''', '''CRIADA''', '''REJEITADA'''])
         OR (v_chk_rec.col_name = 'status_novo' AND v_chk_vals = ARRAY['''Aprovada''', '''Cancelada''', '''Pendente''', '''Rejeitada'''])
         OR (v_chk_rec.col_name = 'ator_tipo' AND v_chk_vals = ARRAY['''admin''', '''s2s''']) THEN
        RAISE EXCEPTION 'TEST_FAILED: CHECK inválida em tmp_hist_bad.% passou indevidamente: %', v_chk_rec.col_name, v_chk_rec.con_def;
      END IF;
      v_rejected_count := v_rejected_count + 1;
    ELSIF v_chk_rec.col_name = 'detalhes' THEN
      IF v_chk_compact ~ '^CHECK\({1,3}(?:\(?jsonb_typeof\("?detalhes"?\)\)?=''object''|''object''=\(?jsonb_typeof\("?detalhes"?\)\)?|\(?jsonb_typeof\("?detalhes"?\)\)?=ANY\(ARRAY\[''object''\]\)|\(?jsonb_typeof\("?detalhes"?\)\)?=ANY\(''\{object\}''::text\[\]\))\){1,3}$' THEN
        RAISE EXCEPTION 'TEST_FAILED: CHECK permissiva em tmp_hist_bad.detalhes passou indevidamente: %', v_chk_rec.con_def;
      END IF;
      v_rejected_count := v_rejected_count + 1;
    END IF;
  END LOOP;

  IF v_rejected_count <> 5 THEN
    RAISE EXCEPTION 'TEST_FAILED: Esperava rejeição de 5 CHECKs inválidas/NOT VALID em tmp_hist_bad, rejeitou %.', v_rejected_count;
  END IF;

  -- Verifica que a tabela oficial real tem confdeltype = 'r' (RESTRICT) e não 'c'
  IF EXISTS (
    SELECT 1
    FROM pg_constraint c
    WHERE c.conrelid = 'public.integracao_s2s_solicitacoes_historico'::regclass
      AND c.contype = 'f'
      AND c.confdeltype <> 'r'
  ) THEN
    RAISE EXCEPTION 'TEST_FAILED: public.integracao_s2s_solicitacoes_historico contém FK diferente de ON DELETE RESTRICT.';
  END IF;
END
$$;
ROLLBACK;

-- ----------------------------------------------------------------------------
-- TESTE 2: Verificação de vínculos bloqueantes (incl. documento_vinculos.empreendedor_id,
--          documentos_catalogo.responsavel_tecnico_id, documento_vinculos.rt_id e fail-closed)
-- ----------------------------------------------------------------------------
BEGIN;
DO $$
DECLARE
  v_emp_id text := 'emp_stg_test_' || replace(gen_random_uuid()::text, '-', '');
  v_rt_id text := 'rt_stg_test_' || replace(gen_random_uuid()::text, '-', '');
  v_doc_id uuid := gen_random_uuid();
  v_res jsonb;
  v_has_dv_emp boolean := false;
  v_has_dv_rt boolean := false;
  v_has_dc_rt boolean := false;
BEGIN
  INSERT INTO public.empreendedores (id, tipo_pessoa, nome, cpf_cnpj, situacao)
  VALUES (v_emp_id, 'Pessoa jurídica', 'Empreendedor Teste Staging', '11222333000181', 'Ativo');

  INSERT INTO public.rts (id, nome, cpf, conselho, uf_conselho, registro, situacao)
  VALUES (v_rt_id, 'RT Teste Staging', '52998224725', 'CREA-MT', 'MT', 'MT999999', 'Ativo');

  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'documento_vinculos' AND column_name = 'empreendedor_id'
  ) INTO v_has_dv_emp;

  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'documento_vinculos' AND column_name = 'rt_id'
  ) INTO v_has_dv_rt;

  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'documentos_catalogo' AND column_name = 'responsavel_tecnico_id'
  ) INTO v_has_dc_rt;

  IF v_has_dv_emp THEN
    -- 2a. Estado desconhecido / NULL em documento_vinculos.empreendedor_id DEVE bloquear (fail-closed)
    EXECUTE 'INSERT INTO public.documento_vinculos (documento_id, empreendedor_id, conciliacao_status) VALUES ($1, $2, NULL)'
    USING v_doc_id, v_emp_id;

    v_res := public.s2s_verificar_vinculos_bloqueantes('empreendedor', v_emp_id, NULL);
    IF COALESCE((v_res ->> 'has_blocking_links')::boolean, false) IS NOT TRUE THEN
      RAISE EXCEPTION 'TEST_FAILED: documento_vinculos.empreendedor_id com conciliacao_status NULL deveria bloquear.';
    END IF;

    -- 2b. Estado explícito rejeitado NÃO deve bloquear
    EXECUTE 'UPDATE public.documento_vinculos SET conciliacao_status = ''rejeitado'' WHERE documento_id = $1 AND empreendedor_id = $2'
    USING v_doc_id, v_emp_id;

    v_res := public.s2s_verificar_vinculos_bloqueantes('empreendedor', v_emp_id, NULL);
    IF COALESCE((v_res ->> 'has_blocking_links')::boolean, false) IS TRUE THEN
      RAISE EXCEPTION 'TEST_FAILED: documento_vinculos.empreendedor_id rejeitado não deveria bloquear.';
    END IF;
  END IF;

  IF v_has_dc_rt THEN
    EXECUTE 'INSERT INTO public.documentos_catalogo (id, origem_sistema, origem_documento_id, tipo_codigo, titulo, responsavel_tecnico_id, situacao) VALUES ($1, ''Classifica'', $2, ''DOC'', ''Doc Teste RT'', $3, ''estado_desconhecido_xyz'')'
    USING v_doc_id, 'orig_' || v_doc_id::text, v_rt_id;

    v_res := public.s2s_verificar_vinculos_bloqueantes('rt', v_rt_id, NULL);
    IF COALESCE((v_res ->> 'has_blocking_links')::boolean, false) IS NOT TRUE THEN
      RAISE EXCEPTION 'TEST_FAILED: documentos_catalogo.responsavel_tecnico_id com status desconhecido deveria bloquear.';
    END IF;

    EXECUTE 'UPDATE public.documentos_catalogo SET situacao = ''cancelado'' WHERE id = $1'
    USING v_doc_id;
  END IF;

  IF v_has_dv_rt THEN
    EXECUTE 'INSERT INTO public.documento_vinculos (documento_id, rt_id, conciliacao_status) VALUES ($1, $2, ''confirmado'')'
    USING v_doc_id, v_rt_id;

    v_res := public.s2s_verificar_vinculos_bloqueantes('rt', v_rt_id, NULL);
    IF COALESCE((v_res ->> 'has_blocking_links')::boolean, false) IS NOT TRUE THEN
      RAISE EXCEPTION 'TEST_FAILED: documento_vinculos.rt_id confirmado deveria bloquear.';
    END IF;
  END IF;
END
$$;
ROLLBACK;

-- ----------------------------------------------------------------------------
-- TESTE 3: Imutabilidade real de integracao_s2s_solicitacoes_historico e bloqueio de empreendimento
-- ----------------------------------------------------------------------------
BEGIN;
DO $$
DECLARE
  v_hist_id uuid;
  v_solic_id uuid;
  v_admin_uid uuid;
  v_pol_res jsonb;
  v_blocked boolean := false;
BEGIN
  SELECT id, solicitacao_id INTO v_hist_id, v_solic_id
  FROM public.integracao_s2s_solicitacoes_historico
  LIMIT 1;

  IF v_hist_id IS NOT NULL THEN
    BEGIN
      UPDATE public.integracao_s2s_solicitacoes_historico
      SET justificativa = 'Tentativa adulteração'
      WHERE id = v_hist_id;
    EXCEPTION WHEN insufficient_privilege THEN
      v_blocked := true;
    END;
    IF NOT v_blocked THEN
      RAISE EXCEPTION 'TEST_FAILED: UPDATE em integracao_s2s_solicitacoes_historico deveria falhar.';
    END IF;

    v_blocked := false;
    BEGIN
      DELETE FROM public.integracao_s2s_solicitacoes WHERE id = v_solic_id;
    EXCEPTION WHEN foreign_key_violation THEN
      v_blocked := true;
    END;
    IF NOT v_blocked THEN
      RAISE EXCEPTION 'TEST_FAILED: DELETE em integracao_s2s_solicitacoes com histórico deveria falhar por ON DELETE RESTRICT.';
    END IF;
  END IF;

  -- Verifica bloqueio de todas as políticas de escrita de empreendimento
  SELECT u.auth_user_id INTO v_admin_uid
  FROM public.usuarios u
  WHERE u.papel = 'Administrador' AND u.situacao = 'Ativo'
  LIMIT 1;

  IF v_admin_uid IS NOT NULL THEN
    v_pol_res := public.admin_upsert_politica_s2s(
      v_admin_uid,
      'notifica',
      'propor_exclusao_empreendimento',
      'proposta_aprovacao',
      true,
      '{}'::jsonb,
      '{}'::jsonb,
      'Teste bloqueio empreendimento'
    );
    IF COALESCE((v_pol_res ->> 'success')::boolean, false) IS TRUE OR v_pol_res ->> 'code' <> 'OPERATION_BLOCKED' THEN
      RAISE EXCEPTION 'TEST_FAILED: Ativação de política de empreendimento deveria retornar OPERATION_BLOCKED, recebeu: %', v_pol_res;
    END IF;
  END IF;
END
$$;
ROLLBACK;

-- ----------------------------------------------------------------------------
-- TESTE 4: Casos (a), (b) e (c) de Idempotência e Replay de JTI nas funções RPC
-- ----------------------------------------------------------------------------
BEGIN;
DO $$
DECLARE
  v_rt_id text := 'rt_idem_test_' || replace(gen_random_uuid()::text, '-', '');
  v_jti_1 uuid := gen_random_uuid();
  v_jti_2 uuid := gen_random_uuid();
  v_jti_3 uuid := gen_random_uuid();
  v_idem text := 'idem-stg-' || replace(gen_random_uuid()::text, '-', '');
  v_hash_1 text := repeat('a', 64);
  v_hash_2 text := repeat('b', 64);
  v_r1 jsonb;
  v_ra jsonb;
  v_rb jsonb;
  v_rc jsonb;
BEGIN
  INSERT INTO public.rts (id, nome, cpf, conselho, uf_conselho, registro, situacao)
  VALUES (v_rt_id, 'RT Idempotencia', '52998224725', 'CREA-MT', 'MT', 'MT888888', 'Ativo');

  -- Garante política ativa temporária nesta transação revertida
  INSERT INTO public.integracao_s2s_politicas (sistema_origem, operacao, modo, ativo)
  VALUES ('notifica', 'propor_alteracao_rt', 'proposta_aprovacao', true)
  ON CONFLICT (sistema_origem, operacao) DO UPDATE SET ativo = true, modo = 'proposta_aprovacao';

  -- Chamada inicial
  v_r1 := public.s2s_criar_solicitacao_alteracao(
    'notifica', 'notifica-k1', v_jti_1, 'propor_alteracao_rt', v_idem, v_hash_1,
    'analista.stg', '00042', v_rt_id, '{"nome":"RT Atualizado"}'::jsonb, 'Correção de grafia', NULL, NULL
  );
  IF COALESCE((v_r1 ->> 'success')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'TEST_FAILED: Chamada inicial falhou: %', v_r1;
  END IF;

  -- Caso (a): mesma idempotencyKey + mesmo hash + NOVO jti -> replay idempotente sem duplicar
  v_ra := public.s2s_criar_solicitacao_alteracao(
    'notifica', 'notifica-k1', v_jti_2, 'propor_alteracao_rt', v_idem, v_hash_1,
    'analista.stg', '00042', v_rt_id, '{"nome":"RT Atualizado"}'::jsonb, 'Correção de grafia', NULL, NULL
  );
  IF COALESCE((v_ra ->> 'idempotent_replay')::boolean, false) IS NOT TRUE
     OR (v_ra ->> 'solicitacao_id') IS DISTINCT FROM (v_r1 ->> 'solicitacao_id') THEN
    RAISE EXCEPTION 'TEST_FAILED: Caso (a) deveria retornar idempotent_replay=true com o mesmo solicitacao_id, recebeu: %', v_ra;
  END IF;

  -- Caso (b): mesma idempotencyKey + hash divergente + NOVO jti -> 409 IDEMPOTENCY_CONFLICT
  v_rb := public.s2s_criar_solicitacao_alteracao(
    'notifica', 'notifica-k1', v_jti_3, 'propor_alteracao_rt', v_idem, v_hash_2,
    'analista.stg', '00042', v_rt_id, '{"nome":"Outro Nome"}'::jsonb, 'Correção divergente', NULL, NULL
  );
  IF v_rb ->> 'code' <> 'IDEMPOTENCY_CONFLICT' OR (v_rb ->> 'http_status')::int <> 409 THEN
    RAISE EXCEPTION 'TEST_FAILED: Caso (b) deveria retornar 409 IDEMPOTENCY_CONFLICT, recebeu: %', v_rb;
  END IF;

  -- Caso (c): JTI repetido -> 409 JTI_REPLAY
  v_rc := public.s2s_criar_solicitacao_alteracao(
    'notifica', 'notifica-k1', v_jti_1, 'propor_alteracao_rt', v_idem || '-other', v_hash_2,
    'analista.stg', '00042', v_rt_id, '{"nome":"Outro"}'::jsonb, 'Replay JTI', NULL, NULL
  );
  IF v_rc ->> 'code' <> 'JTI_REPLAY' OR (v_rc ->> 'http_status')::int <> 409 THEN
    RAISE EXCEPTION 'TEST_FAILED: Caso (c) deveria retornar 409 JTI_REPLAY, recebeu: %', v_rc;
  END IF;
END
$$;
ROLLBACK;

-- ----------------------------------------------------------------------------
-- TESTE 5: Proteção transacional de referências barragemId/barragem_id no JSONB
--          public.empreendedores.empreendimentos (trigger trg_s2s_guard_parent_ref)
-- ----------------------------------------------------------------------------
BEGIN;
DO $$
DECLARE
  v_has_trg boolean := false;
  v_emp_1 text := 'emp_jsonb_1_' || replace(gen_random_uuid()::text, '-', '');
  v_emp_2 text := 'emp_jsonb_2_' || replace(gen_random_uuid()::text, '-', '');
  v_bar_ativa text := 'bar_jsonb_a_' || replace(gen_random_uuid()::text, '-', '');
  v_bar_inativa_1 text := 'bar_jsonb_b_' || replace(gen_random_uuid()::text, '-', '');
  v_bar_inativa_2 text := 'bar_jsonb_c_' || replace(gen_random_uuid()::text, '-', '');
  v_rejected boolean := false;
BEGIN
  SELECT EXISTS (
    SELECT 1
    FROM pg_trigger t
    JOIN pg_class c ON c.oid = t.tgrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = 'empreendedores'
      AND t.tgname = 'trg_s2s_guard_parent_ref'
      AND NOT t.tgisinternal
  ) INTO v_has_trg;

  IF NOT v_has_trg THEN
    RAISE EXCEPTION 'TEST_FAILED: Trigger trg_s2s_guard_parent_ref ausente em public.empreendedores.';
  END IF;

  INSERT INTO public.barragens (id, nome, situacao)
  VALUES
    (v_bar_ativa, 'Barragem Ativa JSONB', 'Ativa'),
    (v_bar_inativa_1, 'Barragem Inativa JSONB 1', 'Inativa'),
    (v_bar_inativa_2, 'Barragem Inativa JSONB 2', 'Inativa');

  -- 5a. INSERT com referência ativa (barragemId) a barragem inativa deve falhar com 23514
  v_rejected := false;
  BEGIN
    INSERT INTO public.empreendedores (id, tipo_pessoa, nome, cpf_cnpj, situacao, empreendimentos)
    VALUES (
      v_emp_1,
      'Pessoa jurídica',
      'Emp JSONB Insert Inativa',
      '11222333000191',
      'Ativo',
      jsonb_build_array(jsonb_build_object('id', 'empr_1', 'nome', 'Empr 1', 'barragemId', v_bar_inativa_1, 'situacao', 'Ativo'))
    );
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM LIKE '%REFERENCED_ENTITY_INACTIVE%' THEN
      v_rejected := true;
    END IF;
  END;
  IF NOT v_rejected THEN
    RAISE EXCEPTION 'TEST_FAILED: INSERT em empreendedores com barragemId inativa deveria falhar com REFERENCED_ENTITY_INACTIVE.';
  END IF;

  -- 5b. INSERT com item Inativo apontando para barragem inativa deve ser permitido (não é vínculo ativo)
  INSERT INTO public.empreendedores (id, tipo_pessoa, nome, cpf_cnpj, situacao, empreendimentos)
  VALUES (
    v_emp_1,
    'Pessoa jurídica',
    'Emp JSONB Base',
    '11222333000191',
    'Ativo',
    jsonb_build_array(jsonb_build_object('id', 'empr_inativo', 'nome', 'Empr Inativo', 'barragem_id', v_bar_inativa_1, 'situacao', 'Inativo'))
  );

  -- 5c. UPDATE reativando o item inativo para barragem inativa deve falhar com 23514
  v_rejected := false;
  BEGIN
    UPDATE public.empreendedores
    SET empreendimentos = jsonb_build_array(
      jsonb_build_object('id', 'empr_inativo', 'nome', 'Empr Reativado', 'barragem_id', v_bar_inativa_1, 'situacao', 'Ativo')
    )
    WHERE id = v_emp_1;
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM LIKE '%REFERENCED_ENTITY_INACTIVE%' THEN
      v_rejected := true;
    END IF;
  END;
  IF NOT v_rejected THEN
    RAISE EXCEPTION 'TEST_FAILED: Reativação de vínculo em empreendimentos para barragem inativa deveria falhar com REFERENCED_ENTITY_INACTIVE.';
  END IF;

  -- 5d. UPDATE inserindo referência ativa (barragem_id) para barragem ativa deve passar
  UPDATE public.empreendedores
  SET empreendimentos = empreendimentos || jsonb_build_array(
    jsonb_build_object('id', 'empr_ativo', 'nome', 'Empr Ativo', 'barragem_id', v_bar_ativa, 'situacao', 'Ativo')
  )
  WHERE id = v_emp_1;

  -- 5e. UPDATE alterando barragemId de barragem ativa para barragem inativa deve falhar com 23514
  v_rejected := false;
  BEGIN
    UPDATE public.empreendedores
    SET empreendimentos = jsonb_build_array(
      jsonb_build_object('id', 'empr_ativo', 'nome', 'Empr Alterado', 'barragemId', v_bar_inativa_2, 'situacao', 'Ativo')
    )
    WHERE id = v_emp_1;
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM LIKE '%REFERENCED_ENTITY_INACTIVE%' THEN
      v_rejected := true;
    END IF;
  END;
  IF NOT v_rejected THEN
    RAISE EXCEPTION 'TEST_FAILED: Alteração de barragemId para barragem inativa deveria falhar com REFERENCED_ENTITY_INACTIVE.';
  END IF;

  -- 5f. Múltiplas barragens no mesmo JSONB (ordem reversa): rejeita quando uma delas está inativa
  v_rejected := false;
  BEGIN
    INSERT INTO public.empreendedores (id, tipo_pessoa, nome, cpf_cnpj, situacao, empreendimentos)
    VALUES (
      v_emp_2,
      'Pessoa jurídica',
      'Emp JSONB Multi',
      '11222333000192',
      'Ativo',
      jsonb_build_array(
        jsonb_build_object('id', 'm2', 'barragemId', v_bar_inativa_2),
        jsonb_build_object('id', 'm1', 'barragemId', v_bar_ativa)
      )
    );
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM LIKE '%REFERENCED_ENTITY_INACTIVE%' THEN
      v_rejected := true;
    END IF;
  END;
  IF NOT v_rejected THEN
    RAISE EXCEPTION 'TEST_FAILED: Multi-referência em empreendimentos contendo barragem inativa deveria falhar.';
  END IF;

  -- 5g. UPDATE removendo referência inativa e atualizando apenas nome deve passar
  UPDATE public.empreendedores
  SET nome = 'Emp JSONB Base Atualizado',
      empreendimentos = jsonb_build_array(
        jsonb_build_object('id', 'empr_ativo', 'nome', 'Empr Ativo', 'barragem_id', v_bar_ativa, 'situacao', 'Ativo')
      )
  WHERE id = v_emp_1;
END
$$;
ROLLBACK;

-- ----------------------------------------------------------------------------
-- TESTE 6: Inativação direta em barragens, empreendedores e rts sob trava
--          exclusiva s2s_ref_guard: rejeitada com vínculos bloqueantes
--          (23514 BLOCKING_LINKS_EXIST), permitida sem vínculos bloqueantes e
--          aprovação controlada via admin_decidir_solicitacao_s2s preservada.
-- ----------------------------------------------------------------------------
BEGIN;
DO $$
DECLARE
  v_tbl text;
  v_has_trg boolean := false;
  v_bar_link text := 'bar_dir_lnk_' || replace(gen_random_uuid()::text, '-', '');
  v_bar_child text := 'bar_dir_chd_' || replace(gen_random_uuid()::text, '-', '');
  v_bar_admin text := 'bar_dir_adm_' || replace(gen_random_uuid()::text, '-', '');
  v_bar_admin_blk text := 'bar_dir_blk_' || replace(gen_random_uuid()::text, '-', '');
  v_emp_link text := 'emp_dir_lnk_' || replace(gen_random_uuid()::text, '-', '');
  v_emp_payload text := 'emp_dir_pay_' || replace(gen_random_uuid()::text, '-', '');
  v_rt_link text := 'rt_dir_lnk_' || replace(gen_random_uuid()::text, '-', '');
  v_rt_adm_blk text := 'rt_dir_blk_' || replace(gen_random_uuid()::text, '-', '');
  v_rtv_id text := 'rtv_dir_lnk_' || replace(gen_random_uuid()::text, '-', '');
  v_rtv_blk_id text := 'rtv_dir_blk_' || replace(gen_random_uuid()::text, '-', '');
  v_rejected boolean := false;
  v_sit text;
  v_admin_uid uuid;
  v_pol_id uuid;
  v_solic_ok_id uuid := gen_random_uuid();
  v_solic_blk_id uuid := gen_random_uuid();
  v_dec_res jsonb;
BEGIN
  FOREACH v_tbl IN ARRAY ARRAY['barragens', 'empreendedores', 'rts'] LOOP
    SELECT EXISTS (
      SELECT 1
      FROM pg_trigger t
      JOIN pg_class c ON c.oid = t.tgrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND c.relname = v_tbl
        AND t.tgname = 'trg_s2s_guard_parent_ref'
        AND NOT t.tgisinternal
    ) INTO v_has_trg;
    IF NOT v_has_trg THEN
      RAISE EXCEPTION 'TEST_FAILED: Trigger trg_s2s_guard_parent_ref ausente em public.%', v_tbl;
    END IF;
  END LOOP;

  INSERT INTO public.barragens (id, nome, situacao)
  VALUES
    (v_bar_link, 'Barragem Direta Vinculada', 'Ativa'),
    (v_bar_admin, 'Barragem Aprovacao Controlada', 'Ativa'),
    (v_bar_admin_blk, 'Barragem Aprovacao Bloqueada', 'Ativa');

  INSERT INTO public.empreendedores (id, tipo_pessoa, nome, cpf_cnpj, situacao, empreendimentos)
  VALUES
    (
      v_emp_link,
      'Pessoa jurídica',
      'Empreendedor Direto Vinculado',
      '11222333000193',
      'Ativo',
      jsonb_build_array(
        jsonb_build_object('id', 'empr_lnk_1', 'nome', 'Empr Vinculado', 'barragemId', v_bar_link, 'situacao', 'Ativo')
      )
    ),
    (
      v_emp_payload,
      'Pessoa jurídica',
      'Empreendedor Direto Payload',
      '11222333000194',
      'Ativo',
      '[]'::jsonb
    );

  INSERT INTO public.barragens (id, nome, empreendedor_id, situacao)
  VALUES (v_bar_child, 'Barragem Filha Empreendedor', v_emp_link, 'Ativa');

  INSERT INTO public.rts (id, nome, cpf, conselho, uf_conselho, registro, situacao)
  VALUES
    (v_rt_link, 'RT Direto Vinculado', '52998224725', 'CREA-MT', 'MT', 'MT777771', 'Ativo'),
    (v_rt_adm_blk, 'RT Admin Bloqueio', '52998224725', 'CREA-MT', 'MT', 'MT777772', 'Ativo');

  INSERT INTO public.responsaveis_tecnicos_barragens (id, barragem_id, rt_id, situacao)
  VALUES
    (v_rtv_id, v_bar_link, v_rt_link, 'Ativo'),
    (v_rtv_blk_id, v_bar_admin_blk, v_rt_adm_blk, 'Ativo');

  -- 6a. Inativação direta de barragem com vínculos ativos deve falhar com BLOCKING_LINKS_EXIST (23514)
  v_rejected := false;
  BEGIN
    UPDATE public.barragens SET situacao = 'Inativa' WHERE id = v_bar_link;
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM LIKE '%BLOCKING_LINKS_EXIST%' THEN
      v_rejected := true;
    END IF;
  END;
  IF NOT v_rejected THEN
    RAISE EXCEPTION 'TEST_FAILED: Inativação direta de barragem com vínculos ativos deveria falhar com BLOCKING_LINKS_EXIST.';
  END IF;

  -- 6b. Inativação direta de RT com vínculo ativo deve falhar com BLOCKING_LINKS_EXIST (23514)
  v_rejected := false;
  BEGIN
    UPDATE public.rts SET situacao = 'Inativo' WHERE id = v_rt_link;
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM LIKE '%BLOCKING_LINKS_EXIST%' THEN
      v_rejected := true;
    END IF;
  END;
  IF NOT v_rejected THEN
    RAISE EXCEPTION 'TEST_FAILED: Inativação direta de RT com vínculo ativo deveria falhar com BLOCKING_LINKS_EXIST.';
  END IF;

  -- 6c. Inativação direta de empreendedor com vínculos ativos (FK + JSONB) deve falhar com BLOCKING_LINKS_EXIST (23514)
  v_rejected := false;
  BEGIN
    UPDATE public.empreendedores SET situacao = 'Inativo' WHERE id = v_emp_link;
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM LIKE '%BLOCKING_LINKS_EXIST%' THEN
      v_rejected := true;
    END IF;
  END;
  IF NOT v_rejected THEN
    RAISE EXCEPTION 'TEST_FAILED: Inativação direta de empreendedor com vínculos ativos deveria falhar com BLOCKING_LINKS_EXIST.';
  END IF;

  -- 6d. Inativação direta de empreendedor mantendo empreendimento ativo no próprio payload JSONB deve falhar
  v_rejected := false;
  BEGIN
    UPDATE public.empreendedores
    SET situacao = 'Inativo',
        empreendimentos = jsonb_build_array(
          jsonb_build_object('id', 'empr_pay_1', 'nome', 'Empr Ativo Sem Barragem', 'situacao', 'Ativo')
        )
    WHERE id = v_emp_payload;
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM LIKE '%BLOCKING_LINKS_EXIST%' THEN
      v_rejected := true;
    END IF;
  END;
  IF NOT v_rejected THEN
    RAISE EXCEPTION 'TEST_FAILED: Inativação direta de empreendedor com item ativo em empreendimentos deveria falhar com BLOCKING_LINKS_EXIST.';
  END IF;

  -- 6e. Encerramento/remoção dos vínculos permite inativação direta nos 3 cadastros mestres
  UPDATE public.responsaveis_tecnicos_barragens SET situacao = 'Inativo' WHERE id = v_rtv_id;
  UPDATE public.barragens SET empreendedor_id = NULL WHERE id = v_bar_child;
  UPDATE public.empreendedores SET empreendimentos = '[]'::jsonb WHERE id = v_emp_link;

  UPDATE public.rts SET situacao = 'Inativo' WHERE id = v_rt_link;
  SELECT situacao INTO v_sit FROM public.rts WHERE id = v_rt_link;
  IF v_sit <> 'Inativo' THEN
    RAISE EXCEPTION 'TEST_FAILED: Inativação direta de RT sem vínculos falhou (situacao=%).', v_sit;
  END IF;

  UPDATE public.barragens SET situacao = 'Inativa' WHERE id = v_bar_link;
  SELECT situacao INTO v_sit FROM public.barragens WHERE id = v_bar_link;
  IF v_sit <> 'Inativa' THEN
    RAISE EXCEPTION 'TEST_FAILED: Inativação direta de barragem sem vínculos falhou (situacao=%).', v_sit;
  END IF;

  UPDATE public.empreendedores SET situacao = 'Inativo' WHERE id = v_emp_link;
  SELECT situacao INTO v_sit FROM public.empreendedores WHERE id = v_emp_link;
  IF v_sit <> 'Inativo' THEN
    RAISE EXCEPTION 'TEST_FAILED: Inativação direta de empreendedor sem vínculos falhou (situacao=%).', v_sit;
  END IF;

  UPDATE public.empreendedores SET situacao = 'Inativo', empreendimentos = '[]'::jsonb WHERE id = v_emp_payload;
  SELECT situacao INTO v_sit FROM public.empreendedores WHERE id = v_emp_payload;
  IF v_sit <> 'Inativo' THEN
    RAISE EXCEPTION 'TEST_FAILED: Inativação direta de empreendedor sem payload ativo falhou (situacao=%).', v_sit;
  END IF;

  -- 6f. Aprovação controlada via admin_decidir_solicitacao_s2s continua funcionando (bloqueia com vínculo; aprova sem vínculo)
  SELECT u.auth_user_id INTO v_admin_uid
  FROM public.usuarios u
  WHERE u.papel = 'Administrador' AND u.situacao = 'Ativo'
  LIMIT 1;

  IF v_admin_uid IS NOT NULL THEN
    INSERT INTO public.integracao_s2s_politicas (sistema_origem, operacao, modo, ativo)
    VALUES ('notifica', 'propor_exclusao_barragem', 'proposta_aprovacao', true)
    ON CONFLICT (sistema_origem, operacao) DO UPDATE SET ativo = true, modo = 'proposta_aprovacao'
    RETURNING id INTO v_pol_id;

    INSERT INTO public.integracao_s2s_solicitacoes (
      id, politica_id, sistema_origem, operacao, tipo_solicitacao, entidade_tipo, tabela_nome,
      registro_id, idempotency_key, jti, usuario_origem, justificativa,
      dados_propostos, dados_atuais_snapshot, vinculos_verificados, status
    )
    VALUES
      (
        v_solic_blk_id, v_pol_id, 'notifica', 'propor_exclusao_barragem', 'EXCLUSAO', 'barragem', 'barragens',
        v_bar_admin_blk, 'idem-stg-blk-' || v_solic_blk_id::text, gen_random_uuid(), 'analista.stg',
        'Teste aprovação controlada bloqueada por vínculo', '{"acao":"inativacao_controlada"}'::jsonb,
        '{"situacao":"Ativa"}'::jsonb, '{"has_blocking_links":false,"total_links":0}'::jsonb, 'Pendente'
      ),
      (
        v_solic_ok_id, v_pol_id, 'notifica', 'propor_exclusao_barragem', 'EXCLUSAO', 'barragem', 'barragens',
        v_bar_admin, 'idem-stg-ok-' || v_solic_ok_id::text, gen_random_uuid(), 'analista.stg',
        'Teste aprovação controlada sem vínculos', '{"acao":"inativacao_controlada"}'::jsonb,
        '{"situacao":"Ativa"}'::jsonb, '{"has_blocking_links":false,"total_links":0}'::jsonb, 'Pendente'
      );

    v_dec_res := public.admin_decidir_solicitacao_s2s(
      v_admin_uid, v_solic_blk_id, 'aprovar', 'Tentativa de aprovação controlada com vínculo ativo'
    );
    IF COALESCE((v_dec_res ->> 'success')::boolean, false) IS TRUE OR v_dec_res ->> 'code' <> 'BLOCKING_LINKS_EXIST' THEN
      RAISE EXCEPTION 'TEST_FAILED: admin_decidir_solicitacao_s2s com vínculo deveria retornar BLOCKING_LINKS_EXIST, recebeu: %', v_dec_res;
    END IF;

    v_dec_res := public.admin_decidir_solicitacao_s2s(
      v_admin_uid, v_solic_ok_id, 'aprovar', 'Aprovação controlada sem vínculos bloqueantes'
    );
    IF COALESCE((v_dec_res ->> 'success')::boolean, false) IS NOT TRUE OR v_dec_res ->> 'status' <> 'Aprovada' THEN
      RAISE EXCEPTION 'TEST_FAILED: admin_decidir_solicitacao_s2s sem vínculos deveria aprovar, recebeu: %', v_dec_res;
    END IF;

    SELECT situacao INTO v_sit FROM public.barragens WHERE id = v_bar_admin;
    IF v_sit <> 'Inativa' THEN
      RAISE EXCEPTION 'TEST_FAILED: admin_decidir_solicitacao_s2s aprovada não inativou a barragem (situacao=%).', v_sit;
    END IF;
  END IF;
END
$$;
ROLLBACK;
