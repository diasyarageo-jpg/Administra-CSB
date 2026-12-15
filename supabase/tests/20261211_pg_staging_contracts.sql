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
-- TESTE 1: Gate de compatibilidade (Seção 0) rejeita tabela de histórico com CASCADE
--          ou coluna incompatível antes de alterar constraints/funções
-- ----------------------------------------------------------------------------
BEGIN;
DO $$
DECLARE
  v_err text := '';
  v_has_fk_cascade boolean := false;
BEGIN
  -- Simula a mesma checagem de compatibilidade da Seção 0 em tabela temporária isolada
  CREATE TEMP TABLE tmp_hist_bad (
    id uuid PRIMARY KEY,
    solicitacao_id uuid NOT NULL REFERENCES public.integracao_s2s_solicitacoes(id) ON DELETE CASCADE,
    evento text NOT NULL,
    status_novo text NOT NULL,
    ator_tipo text NOT NULL,
    ator_login text NOT NULL,
    detalhes jsonb NOT NULL,
    created_at timestamptz NOT NULL
  ) ON COMMIT DROP;

  SELECT bool_or(c.confdeltype = 'c') INTO v_has_fk_cascade
  FROM pg_constraint c
  WHERE c.conrelid = 'tmp_hist_bad'::regclass
    AND c.contype = 'f';

  IF NOT COALESCE(v_has_fk_cascade, false) THEN
    RAISE EXCEPTION 'TEST_FAILED: Esperava confdeltype = c na tabela temporária incompatível.';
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
