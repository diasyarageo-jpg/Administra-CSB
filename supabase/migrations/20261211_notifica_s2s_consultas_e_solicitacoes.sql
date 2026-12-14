-- ============================================================================
-- SCRIPT DE MIGRAÇÃO INCREMENTAL E IDEMPOTENTE:
-- SUPORTE S2S V2 PARA MESA VIRTUAL DO NOTIFICA (CONSULTAS, ALTERAÇÕES E
-- EXCLUSÃO/INATIVAÇÃO CONTROLADA COM VERIFICAÇÃO DE VÍNCULOS E HISTÓRICO)
-- Administra-CSB — SEMA-MT / SURH / CSB
-- ============================================================================
-- ATENÇÃO:
--   - Script preparado para revisão e execução controlada; NÃO presumir aplicação
--     automática em produção e NÃO alterar migrations anteriores já aplicadas.
--   - Nenhuma solicitação S2S altera ou exclui registros diretamente; toda
--     alteração ou inativação controlada exige política ativa em modo
--     `proposta_aprovacao` e decisão explícita de Administrador ativo.
--   - Empreendimentos continuam persistidos em `public.empreendedores.empreendimentos`
--     (JSONB), sem fabricar tabela `public.empreendimentos` inexistente.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. ATUALIZAR CONSTRAINTS DE public.integracao_s2s_politicas
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_con record;
BEGIN
  IF to_regclass('public.integracao_s2s_politicas') IS NOT NULL THEN
    FOR v_con IN
      SELECT c.conname
      FROM pg_constraint c
      WHERE c.conrelid = 'public.integracao_s2s_politicas'::regclass
        AND c.contype = 'c'
        AND (
          c.conname IN (
            'chk_s2s_pol_operacao_allowlist',
            'chk_s2s_pol_alteracao_exige_aprovacao',
            'chk_s2s_pol_exclusao_exige_aprovacao'
          )
          OR pg_get_constraintdef(c.oid) ILIKE '%cadastrar_empreendedor%'
        )
    LOOP
      EXECUTE format('ALTER TABLE public.integracao_s2s_politicas DROP CONSTRAINT IF EXISTS %I', v_con.conname);
    END LOOP;

    ALTER TABLE public.integracao_s2s_politicas
      ADD CONSTRAINT chk_s2s_pol_operacao_allowlist CHECK (
        operacao IN (
          'cadastrar_empreendedor',
          'cadastrar_empreendimento',
          'cadastrar_barragem',
          'cadastrar_rt',
          'propor_alteracao_empreendedor',
          'propor_alteracao_empreendimento',
          'propor_alteracao_empreendimento_vinculado',
          'propor_alteracao_barragem',
          'propor_alteracao_rt',
          'propor_exclusao_empreendedor',
          'propor_exclusao_empreendimento',
          'propor_exclusao_barragem',
          'propor_exclusao_rt',
          'registrar_documento',
          'cancelar_solicitacao_pendente',
          'desativar_cadastro',
          'cancelar_ato_aplicado',
          'transferir_titularidade',
          'reverter_ato'
        )
      ),
      ADD CONSTRAINT chk_s2s_pol_alteracao_exige_aprovacao CHECK (
        operacao NOT LIKE 'propor_%' OR modo = 'proposta_aprovacao'
      );
  END IF;
END
$$;

-- ----------------------------------------------------------------------------
-- 2. ESTENDER public.integracao_s2s_solicitacoes (SEM QUEBRAR DADOS EXISTENTES)
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_con record;
BEGIN
  IF to_regclass('public.integracao_s2s_solicitacoes') IS NOT NULL THEN
    FOR v_con IN
      SELECT c.conname
      FROM pg_constraint c
      WHERE c.conrelid = 'public.integracao_s2s_solicitacoes'::regclass
        AND c.contype = 'c'
        AND (
          c.conname IN (
            'chk_s2s_solic_operacao',
            'chk_s2s_solic_entidade_tipo',
            'chk_s2s_solic_tabela_nome',
            'chk_s2s_solic_tipo_solicitacao'
          )
          OR pg_get_constraintdef(c.oid) ILIKE '%propor_alteracao_empreendedor%'
          OR pg_get_constraintdef(c.oid) ILIKE '%entidade_tipo%'
          OR pg_get_constraintdef(c.oid) ILIKE '%tabela_nome%'
        )
    LOOP
      EXECUTE format('ALTER TABLE public.integracao_s2s_solicitacoes DROP CONSTRAINT IF EXISTS %I', v_con.conname);
    END LOOP;

    ALTER TABLE public.integracao_s2s_solicitacoes
      ADD COLUMN IF NOT EXISTS tipo_solicitacao text NOT NULL DEFAULT 'ALTERACAO',
      ADD COLUMN IF NOT EXISTS entidade_pai_id text,
      ADD COLUMN IF NOT EXISTS vinculos_verificados jsonb NOT NULL DEFAULT '{}'::jsonb;

    ALTER TABLE public.integracao_s2s_solicitacoes
      ADD CONSTRAINT chk_s2s_solic_operacao CHECK (
        operacao IN (
          'propor_alteracao_empreendedor',
          'propor_alteracao_empreendimento_vinculado',
          'propor_alteracao_barragem',
          'propor_alteracao_rt',
          'propor_exclusao_empreendedor',
          'propor_exclusao_empreendimento',
          'propor_exclusao_barragem',
          'propor_exclusao_rt'
        )
      ),
      ADD CONSTRAINT chk_s2s_solic_entidade_tipo CHECK (
        entidade_tipo IN ('empreendedor', 'empreendimento', 'barragem', 'rt')
      ),
      ADD CONSTRAINT chk_s2s_solic_tabela_nome CHECK (
        tabela_nome IN ('empreendedores', 'barragens', 'rts')
      ),
      ADD CONSTRAINT chk_s2s_solic_tipo_solicitacao CHECK (
        tipo_solicitacao IN ('ALTERACAO', 'EXCLUSAO')
      );
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS idx_s2s_solic_tipo_status_data
  ON public.integracao_s2s_solicitacoes (tipo_solicitacao, status, solicitado_em DESC);

CREATE INDEX IF NOT EXISTS idx_s2s_solic_sistema_usuario_data
  ON public.integracao_s2s_solicitacoes (sistema_origem, usuario_origem, solicitado_em DESC);

-- ----------------------------------------------------------------------------
-- 3. HISTÓRICO IMUTÁVEL DE CICLO DE VIDA DAS SOLICITAÇÕES S2S
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.integracao_s2s_solicitacoes_historico (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  solicitacao_id uuid NOT NULL
    REFERENCES public.integracao_s2s_solicitacoes(id) ON DELETE CASCADE,
  evento text NOT NULL
    CHECK (evento IN ('CRIADA', 'APROVADA', 'REJEITADA', 'CANCELADA')),
  status_anterior text,
  status_novo text NOT NULL
    CHECK (status_novo IN ('Pendente', 'Aprovada', 'Rejeitada', 'Cancelada')),
  ator_tipo text NOT NULL
    CHECK (ator_tipo IN ('s2s', 'admin')),
  sistema_origem text,
  ator_uid uuid,
  ator_login text NOT NULL,
  ator_matricula text,
  justificativa text,
  detalhes jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(detalhes) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_s2s_solic_hist_solic_data
  ON public.integracao_s2s_solicitacoes_historico (solicitacao_id, created_at ASC);

ALTER TABLE public.integracao_s2s_solicitacoes_historico ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  v_pol text;
BEGIN
  FOR v_pol IN
    SELECT p.policyname
    FROM pg_policies p
    WHERE p.schemaname = 'public'
      AND p.tablename = 'integracao_s2s_solicitacoes_historico'
  LOOP
    EXECUTE format(
      'DROP POLICY IF EXISTS %I ON public.integracao_s2s_solicitacoes_historico',
      v_pol
    );
  END LOOP;

  REVOKE ALL ON TABLE public.integracao_s2s_solicitacoes_historico FROM PUBLIC, anon, authenticated;
  GRANT SELECT, INSERT ON TABLE public.integracao_s2s_solicitacoes_historico TO service_role;
END
$$;

-- Backfill idempotente apenas de eventos iniciais/finais já persistidos em solicitações antigas
INSERT INTO public.integracao_s2s_solicitacoes_historico (
  solicitacao_id, evento, status_anterior, status_novo, ator_tipo,
  sistema_origem, ator_login, ator_matricula, justificativa, detalhes, created_at
)
SELECT
  s.id,
  'CRIADA',
  NULL,
  'Pendente',
  's2s',
  s.sistema_origem,
  s.usuario_origem,
  s.matricula_origem,
  s.justificativa,
  jsonb_build_object('operacao', s.operacao, 'entidade_tipo', s.entidade_tipo, 'registro_id', s.registro_id),
  s.solicitado_em
FROM public.integracao_s2s_solicitacoes s
WHERE NOT EXISTS (
  SELECT 1
  FROM public.integracao_s2s_solicitacoes_historico h
  WHERE h.solicitacao_id = s.id
    AND h.evento = 'CRIADA'
);

-- ----------------------------------------------------------------------------
-- 4. VERIFICAÇÃO SERVER-SIDE DE VÍNCULOS BLOQUEANTES (SOMENTE RELAÇÕES OFICIAIS)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.s2s_verificar_vinculos_bloqueantes(
  p_entidade_tipo text,
  p_registro_id text,
  p_entidade_pai_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_tipo text := lower(btrim(COALESCE(p_entidade_tipo, '')));
  v_id text := btrim(COALESCE(p_registro_id, ''));
  v_pai_id text := NULLIF(btrim(COALESCE(p_entidade_pai_id, '')), '');
  v_links jsonb := '[]'::jsonb;
  v_total integer := 0;
  v_cnt integer := 0;
  v_ids jsonb := '[]'::jsonb;
  v_emp_barragem_id text;
BEGIN
  IF v_id = '' THEN
    RETURN jsonb_build_object('has_blocking_links', false, 'total_links', 0, 'links', '[]'::jsonb);
  END IF;

  IF v_tipo = 'empreendedor' THEN
    -- 1. Barragens vinculadas por FK empreendedor_id
    SELECT count(*)::int, COALESCE(jsonb_agg(b.id ORDER BY b.id), '[]'::jsonb)
    INTO v_cnt, v_ids
    FROM public.barragens b
    WHERE b.empreendedor_id = v_id
      AND COALESCE(b.situacao, 'Ativa') NOT IN ('Inativo', 'Inativa');

    IF v_cnt > 0 THEN
      v_total := v_total + v_cnt;
      v_links := v_links || jsonb_build_array(
        jsonb_build_object('tipo', 'barragens', 'tabela', 'barragens', 'quantidade', v_cnt, 'ids', v_ids)
      );
    END IF;

    -- 2. Empreendimentos ativos vinculados no JSONB oficial do empreendedor
    SELECT count(*)::int,
           COALESCE(jsonb_agg(COALESCE(NULLIF(btrim(elem ->> 'id'), ''), 'sem_id')), '[]'::jsonb)
    INTO v_cnt, v_ids
    FROM public.empreendedores e,
         LATERAL jsonb_array_elements(
           CASE WHEN jsonb_typeof(e.empreendimentos) = 'array' THEN e.empreendimentos ELSE '[]'::jsonb END
         ) AS elem
    WHERE e.id = v_id
      AND COALESCE(elem ->> 'situacao', 'Ativo') NOT IN ('Inativo', 'Inativa');

    IF v_cnt > 0 THEN
      v_total := v_total + v_cnt;
      v_links := v_links || jsonb_build_array(
        jsonb_build_object('tipo', 'empreendimentos', 'tabela', 'empreendedores.empreendimentos', 'quantidade', v_cnt, 'ids', v_ids)
      );
    END IF;

    -- 3. Titularidade vigente persistida
    IF to_regclass('public.empreendedor_barragem_titularidade') IS NOT NULL THEN
      EXECUTE 'SELECT count(*)::int, COALESCE(jsonb_agg(t.barragem_id), ''[]''::jsonb) FROM public.empreendedor_barragem_titularidade t WHERE t.empreendedor_id = $1 AND t.vigente IS TRUE'
      INTO v_cnt, v_ids
      USING v_id;

      IF v_cnt > 0 THEN
        v_total := v_total + v_cnt;
        v_links := v_links || jsonb_build_array(
          jsonb_build_object('tipo', 'titularidade_vigente', 'tabela', 'empreendedor_barragem_titularidade', 'quantidade', v_cnt, 'ids', v_ids)
        );
      END IF;
    END IF;

    -- 4. Solicitações de vistoria vinculadas
    IF to_regclass('public.solicitacoes_vistoria') IS NOT NULL THEN
      EXECUTE 'SELECT count(*)::int, COALESCE(jsonb_agg(sv.id::text), ''[]''::jsonb) FROM public.solicitacoes_vistoria sv WHERE sv.empreendedor_id = $1 AND COALESCE(sv.status, '''') <> ''Cancelada'''
      INTO v_cnt, v_ids
      USING v_id;

      IF v_cnt > 0 THEN
        v_total := v_total + v_cnt;
        v_links := v_links || jsonb_build_array(
          jsonb_build_object('tipo', 'solicitacoes_vistoria', 'tabela', 'solicitacoes_vistoria', 'quantidade', v_cnt, 'ids', v_ids)
        );
      END IF;
    END IF;

  ELSIF v_tipo = 'empreendimento' THEN
    -- Descobre barragemId persistido no item JSONB do empreendimento
    IF v_pai_id IS NOT NULL THEN
      SELECT NULLIF(btrim(COALESCE(elem ->> 'barragemId', elem ->> 'barragem_id', '')), '')
      INTO v_emp_barragem_id
      FROM public.empreendedores e,
           LATERAL jsonb_array_elements(
             CASE WHEN jsonb_typeof(e.empreendimentos) = 'array' THEN e.empreendimentos ELSE '[]'::jsonb END
           ) AS elem
      WHERE e.id = v_pai_id
        AND btrim(COALESCE(elem ->> 'id', '')) = v_id
      LIMIT 1;
    END IF;

    -- Barragens vinculadas por relação persistida oficial (id da barragem no item ou referência exata no campo empreendimento sob o mesmo empreendedor)
    SELECT count(*)::int, COALESCE(jsonb_agg(b.id ORDER BY b.id), '[]'::jsonb)
    INTO v_cnt, v_ids
    FROM public.barragens b
    WHERE COALESCE(b.situacao, 'Ativa') NOT IN ('Inativo', 'Inativa')
      AND (
        (v_emp_barragem_id IS NOT NULL AND b.id = v_emp_barragem_id)
        OR (v_pai_id IS NOT NULL AND b.empreendedor_id = v_pai_id AND btrim(COALESCE(b.empreendimento, '')) = v_id)
      );

    IF v_cnt > 0 THEN
      v_total := v_total + v_cnt;
      v_links := v_links || jsonb_build_array(
        jsonb_build_object('tipo', 'barragens', 'tabela', 'barragens', 'quantidade', v_cnt, 'ids', v_ids)
      );
    END IF;

  ELSIF v_tipo = 'barragem' THEN
    -- 1. Vínculos de Responsáveis Técnicos (ART/RRT)
    SELECT count(*)::int, COALESCE(jsonb_agg(r.id ORDER BY r.id), '[]'::jsonb)
    INTO v_cnt, v_ids
    FROM public.responsaveis_tecnicos_barragens r
    WHERE r.barragem_id = v_id
      AND COALESCE(r.situacao, 'Ativo') NOT IN ('Inativo', 'Inativa');

    IF v_cnt > 0 THEN
      v_total := v_total + v_cnt;
      v_links := v_links || jsonb_build_array(
        jsonb_build_object('tipo', 'responsaveis_tecnicos', 'tabela', 'responsaveis_tecnicos_barragens', 'quantidade', v_cnt, 'ids', v_ids)
      );
    END IF;

    -- 2. Titularidade vigente
    IF to_regclass('public.empreendedor_barragem_titularidade') IS NOT NULL THEN
      EXECUTE 'SELECT count(*)::int, COALESCE(jsonb_agg(t.empreendedor_id), ''[]''::jsonb) FROM public.empreendedor_barragem_titularidade t WHERE t.barragem_id = $1 AND t.vigente IS TRUE'
      INTO v_cnt, v_ids
      USING v_id;

      IF v_cnt > 0 THEN
        v_total := v_total + v_cnt;
        v_links := v_links || jsonb_build_array(
          jsonb_build_object('tipo', 'titularidade_vigente', 'tabela', 'empreendedor_barragem_titularidade', 'quantidade', v_cnt, 'ids', v_ids)
        );
      END IF;
    END IF;

    -- 3. Referências em empreendedores.empreendimentos JSONB (barragemId exato)
    SELECT count(*)::int, COALESCE(jsonb_agg(e.id ORDER BY e.id), '[]'::jsonb)
    INTO v_cnt, v_ids
    FROM public.empreendedores e,
         LATERAL jsonb_array_elements(
           CASE WHEN jsonb_typeof(e.empreendimentos) = 'array' THEN e.empreendimentos ELSE '[]'::jsonb END
         ) AS elem
    WHERE COALESCE(elem ->> 'situacao', 'Ativo') NOT IN ('Inativo', 'Inativa')
      AND btrim(COALESCE(elem ->> 'barragemId', elem ->> 'barragem_id', '')) = v_id;

    IF v_cnt > 0 THEN
      v_total := v_total + v_cnt;
      v_links := v_links || jsonb_build_array(
        jsonb_build_object('tipo', 'empreendimentos', 'tabela', 'empreendedores.empreendimentos', 'quantidade', v_cnt, 'ids', v_ids)
      );
    END IF;

    -- 4. Solicitações de vistoria
    IF to_regclass('public.solicitacoes_vistoria') IS NOT NULL THEN
      EXECUTE 'SELECT count(*)::int, COALESCE(jsonb_agg(sv.id::text), ''[]''::jsonb) FROM public.solicitacoes_vistoria sv WHERE sv.barragem_id = $1 AND COALESCE(sv.status, '''') <> ''Cancelada'''
      INTO v_cnt, v_ids
      USING v_id;

      IF v_cnt > 0 THEN
        v_total := v_total + v_cnt;
        v_links := v_links || jsonb_build_array(
          jsonb_build_object('tipo', 'solicitacoes_vistoria', 'tabela', 'solicitacoes_vistoria', 'quantidade', v_cnt, 'ids', v_ids)
        );
      END IF;
    END IF;

    -- 5. Documentos vinculados (quando catálogo estiver presente no schema)
    IF to_regclass('public.documentos_catalogo') IS NOT NULL THEN
      EXECUTE 'SELECT count(*)::int, COALESCE(jsonb_agg(d.id::text), ''[]''::jsonb) FROM public.documentos_catalogo d WHERE d.barragem_id = $1'
      INTO v_cnt, v_ids
      USING v_id;

      IF v_cnt > 0 THEN
        v_total := v_total + v_cnt;
        v_links := v_links || jsonb_build_array(
          jsonb_build_object('tipo', 'documentos', 'tabela', 'documentos_catalogo', 'quantidade', v_cnt, 'ids', v_ids)
        );
      END IF;
    END IF;

  ELSIF v_tipo = 'rt' THEN
    -- Vínculos formais de RT com barragens/ARTs
    SELECT count(*)::int, COALESCE(jsonb_agg(r.id ORDER BY r.id), '[]'::jsonb)
    INTO v_cnt, v_ids
    FROM public.responsaveis_tecnicos_barragens r
    WHERE r.rt_id = v_id
      AND COALESCE(r.situacao, 'Ativo') NOT IN ('Inativo', 'Inativa');

    IF v_cnt > 0 THEN
      v_total := v_total + v_cnt;
      v_links := v_links || jsonb_build_array(
        jsonb_build_object('tipo', 'vinculos_rt_barragem', 'tabela', 'responsaveis_tecnicos_barragens', 'quantidade', v_cnt, 'ids', v_ids)
      );
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'has_blocking_links', v_total > 0,
    'total_links', v_total,
    'links', v_links
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 5. ATUALIZAR admin_upsert_politica_s2s PARA NOVAS OPERAÇÕES DE PROPOSTA
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_upsert_politica_s2s(
  p_admin_auth_user_id uuid,
  p_sistema_origem text,
  p_operacao text,
  p_modo text,
  p_ativo boolean,
  p_parametros jsonb DEFAULT '{}'::jsonb,
  p_restricoes jsonb DEFAULT '{}'::jsonb,
  p_motivo text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_adm record;
  v_sistema text := lower(btrim(COALESCE(p_sistema_origem, '')));
  v_op text := lower(btrim(COALESCE(p_operacao, '')));
  v_modo text := lower(btrim(COALESCE(p_modo, '')));
  v_ativo boolean := COALESCE(p_ativo, false);
  v_params jsonb := COALESCE(p_parametros, '{}'::jsonb);
  v_restr jsonb := COALESCE(p_restricoes, '{}'::jsonb);
  v_row public.integracao_s2s_politicas%ROWTYPE;
BEGIN
  SELECT * INTO v_adm FROM public._validar_admin_ativo_s2s(p_admin_auth_user_id) LIMIT 1;

  IF v_sistema NOT IN ('notifica', 'classifica', 'fiscaliza') THEN
    RETURN jsonb_build_object('success', false, 'http_status', 400, 'code', 'INVALID_SYSTEM', 'error', 'Sistema de origem S2S inválido.');
  END IF;

  IF v_op IN (
    'cadastrar_empreendimento',
    'propor_alteracao_empreendimento',
    'registrar_documento',
    'desativar_cadastro',
    'cancelar_ato_aplicado',
    'transferir_titularidade',
    'reverter_ato'
  ) AND v_ativo THEN
    RETURN jsonb_build_object(
      'success', false,
      'http_status', 422,
      'code', 'OPERATION_BLOCKED',
      'error', format('A operação "%s" está bloqueada nesta etapa ou aguarda contrato versionado e não pode ser ativada.', v_op)
    );
  END IF;

  IF v_op LIKE 'propor_%' AND v_modo <> 'proposta_aprovacao' THEN
    RETURN jsonb_build_object(
      'success', false,
      'http_status', 422,
      'code', 'POLICY_MODE_INVALID',
      'error', 'Propostas de alteração ou exclusão controlada exigem obrigatoriamente modo proposta_aprovacao.'
    );
  END IF;

  IF v_op = 'cancelar_solicitacao_pendente' AND v_modo <> 'execucao_direta' THEN
    RETURN jsonb_build_object(
      'success', false,
      'http_status', 422,
      'code', 'POLICY_MODE_INVALID',
      'error', 'Cancelamento de solicitação pendente exige modo execucao_direta.'
    );
  END IF;

  IF jsonb_typeof(v_params) <> 'object' OR jsonb_typeof(v_restr) <> 'object' THEN
    RETURN jsonb_build_object('success', false, 'http_status', 400, 'code', 'INVALID_POLICY_JSON', 'error', 'Parâmetros e restrições devem ser objetos JSON válidos.');
  END IF;

  INSERT INTO public.integracao_s2s_politicas (
    sistema_origem, operacao, modo, ativo, parametros, restricoes,
    criado_por_uid, criado_por_login, atualizado_por_uid, atualizado_por_login,
    motivo_ultima_alteracao, created_at, updated_at
  )
  VALUES (
    v_sistema, v_op, v_modo, v_ativo, v_params, v_restr,
    p_admin_auth_user_id, v_adm.usuario_login, p_admin_auth_user_id, v_adm.usuario_login,
    NULLIF(btrim(COALESCE(p_motivo, '')), ''), now(), now()
  )
  ON CONFLICT (sistema_origem, operacao) DO UPDATE
  SET modo = EXCLUDED.modo,
      ativo = EXCLUDED.ativo,
      parametros = EXCLUDED.parametros,
      restricoes = EXCLUDED.restricoes,
      atualizado_por_uid = EXCLUDED.atualizado_por_uid,
      atualizado_por_login = EXCLUDED.atualizado_por_login,
      motivo_ultima_alteracao = EXCLUDED.motivo_ultima_alteracao,
      updated_at = now()
  RETURNING * INTO v_row;

  RETURN jsonb_build_object('success', true, 'politica', to_jsonb(v_row));
EXCEPTION
  WHEN OTHERS THEN
    IF SQLERRM LIKE 'ADM_%' THEN
      RETURN jsonb_build_object('success', false, 'http_status', 403, 'code', 'ADMIN_REQUIRED', 'error', 'Apenas Administrador ativo no Administra pode gerenciar políticas S2S.');
    END IF;
    RETURN jsonb_build_object('success', false, 'http_status', 400, 'code', 'POLICY_PERSIST_FAILED', 'error', 'Não foi possível salvar a política S2S com os parâmetros informados.');
END;
$$;

-- ----------------------------------------------------------------------------
-- 6. PROPOSTA DE ALTERAÇÃO (INCLUI EMPREENDIMENTO VINCULADO + HISTÓRICO)
-- ----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.s2s_criar_solicitacao_alteracao(text, text, uuid, text, text, text, text, text, text, jsonb, text, text);

CREATE OR REPLACE FUNCTION public.s2s_criar_solicitacao_alteracao(
  p_sistema_origem text,
  p_kid text,
  p_jti uuid,
  p_operacao text,
  p_idempotency_key text,
  p_request_hash_sha256 text,
  p_usuario_origem text,
  p_matricula_origem text DEFAULT NULL,
  p_registro_id text DEFAULT NULL,
  p_dados_propostos jsonb DEFAULT '{}'::jsonb,
  p_justificativa text DEFAULT NULL,
  p_referencia_externa text DEFAULT NULL,
  p_entidade_pai_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_pol public.integracao_s2s_politicas%ROWTYPE;
  v_existing_log public.integracao_s2s_operacoes_log%ROWTYPE;
  v_sistema text := lower(btrim(COALESCE(p_sistema_origem, '')));
  v_op text := lower(btrim(COALESCE(p_operacao, '')));
  v_idem text := btrim(COALESCE(p_idempotency_key, ''));
  v_user text := NULLIF(btrim(COALESCE(p_usuario_origem, '')), '');
  v_mat text := NULLIF(btrim(COALESCE(p_matricula_origem, '')), '');
  v_reg_id text := NULLIF(btrim(COALESCE(p_registro_id, '')), '');
  v_pai_id text := NULLIF(btrim(COALESCE(p_entidade_pai_id, '')), '');
  v_just text := NULLIF(btrim(COALESCE(p_justificativa, '')), '');
  v_tabela text;
  v_entidade_tipo text;
  v_snapshot jsonb;
  v_dados_limpos jsonb;
  v_solic_id uuid;
  v_res jsonb;
BEGIN
  IF v_sistema NOT IN ('notifica', 'classifica', 'fiscaliza') THEN
    RETURN jsonb_build_object('success', false, 'http_status', 403, 'code', 'SYSTEM_FORBIDDEN', 'error', 'Sistema de origem não autorizado.');
  END IF;

  IF v_op NOT IN (
    'propor_alteracao_empreendedor',
    'propor_alteracao_empreendimento_vinculado',
    'propor_alteracao_barragem',
    'propor_alteracao_rt'
  ) THEN
    RETURN jsonb_build_object('success', false, 'http_status', 403, 'code', 'OPERATION_FORBIDDEN', 'error', 'Operação não permitida para proposta de alteração.');
  END IF;

  IF v_user IS NULL OR v_reg_id IS NULL OR v_just IS NULL OR length(v_just) < 5 THEN
    RETURN jsonb_build_object('success', false, 'http_status', 400, 'code', 'INVALID_PAYLOAD', 'error', 'Autor de origem, identificador do registro e justificativa objetiva são obrigatórios.');
  END IF;

  SELECT * INTO v_pol
  FROM public.integracao_s2s_politicas
  WHERE sistema_origem = v_sistema
    AND operacao = v_op
  FOR SHARE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'http_status', 403, 'code', 'POLICY_NOT_FOUND', 'error', 'Operação bloqueada: política S2S ausente.');
  END IF;

  IF v_pol.ativo IS NOT TRUE THEN
    RETURN jsonb_build_object('success', false, 'http_status', 403, 'code', 'POLICY_INACTIVE', 'error', 'Operação bloqueada: política S2S desativada.');
  END IF;

  IF v_pol.modo <> 'proposta_aprovacao' THEN
    RETURN jsonb_build_object('success', false, 'http_status', 403, 'code', 'DIRECT_MUTATION_FORBIDDEN', 'error', 'Alteração direta de cadastro existente é proibida; exige modo proposta_aprovacao.');
  END IF;

  SELECT * INTO v_existing_log
  FROM public.integracao_s2s_operacoes_log
  WHERE sistema_origem = v_sistema
    AND operacao = v_op
    AND idempotency_key = v_idem
    AND status_execucao IN ('em_processamento', 'sucesso')
  FOR UPDATE;

  IF FOUND THEN
    IF v_existing_log.status_execucao = 'em_processamento' THEN
      RETURN jsonb_build_object('success', false, 'http_status', 409, 'code', 'IDEMPOTENCY_IN_PROGRESS', 'error', 'Operação idempotente ainda em processamento.');
    END IF;
    IF v_existing_log.request_hash_sha256 <> p_request_hash_sha256 THEN
      RETURN jsonb_build_object('success', false, 'http_status', 409, 'code', 'IDEMPOTENCY_CONFLICT', 'error', 'Chave de idempotência já utilizada com payload divergente.');
    END IF;
    RETURN v_existing_log.resultado_resumo || jsonb_build_object('idempotent_replay', true);
  END IF;

  IF v_op = 'propor_alteracao_empreendedor' THEN
    v_entidade_tipo := 'empreendedor';
    v_tabela := 'empreendedores';
    v_dados_limpos := public._sanitizar_jsonb_para_tabela(
      v_tabela,
      p_dados_propostos,
      ARRAY['id', 'created_at', 'created_by', 'updated_at', 'updated_by', 'empreendimentos', 'situacao']
    );
  ELSIF v_op = 'propor_alteracao_barragem' THEN
    v_entidade_tipo := 'barragem';
    v_tabela := 'barragens';
    v_dados_limpos := public._sanitizar_jsonb_para_tabela(
      v_tabela,
      p_dados_propostos,
      ARRAY['id', 'created_at', 'created_by', 'updated_at', 'updated_by', 'situacao']
    );
  ELSIF v_op = 'propor_alteracao_rt' THEN
    v_entidade_tipo := 'rt';
    v_tabela := 'rts';
    v_dados_limpos := public._sanitizar_jsonb_para_tabela(
      v_tabela,
      p_dados_propostos,
      ARRAY['id', 'created_at', 'created_by', 'updated_at', 'updated_by', 'situacao']
    );
  ELSE
    -- propor_alteracao_empreendimento_vinculado
    v_entidade_tipo := 'empreendimento';
    v_tabela := 'empreendedores';
    IF v_pai_id IS NULL THEN
      RETURN jsonb_build_object('success', false, 'http_status', 400, 'code', 'INVALID_PAYLOAD', 'error', 'Identificador do empreendedor titular (entidadePaiId) é obrigatório para empreendimento.');
    END IF;
    SELECT jsonb_strip_nulls(
      jsonb_build_object(
        'nome', CASE WHEN p_dados_propostos ? 'nome' THEN to_jsonb(p_dados_propostos ->> 'nome') ELSE NULL END,
        'tipo', CASE WHEN p_dados_propostos ? 'tipo' THEN to_jsonb(p_dados_propostos ->> 'tipo') ELSE NULL END,
        'car', CASE WHEN p_dados_propostos ? 'car' THEN to_jsonb(p_dados_propostos ->> 'car') ELSE NULL END,
        'uf', CASE WHEN p_dados_propostos ? 'uf' THEN to_jsonb(p_dados_propostos ->> 'uf') ELSE NULL END,
        'municipio', CASE WHEN p_dados_propostos ? 'municipio' THEN to_jsonb(p_dados_propostos ->> 'municipio') ELSE NULL END,
        'municipioIbge', CASE WHEN p_dados_propostos ? 'municipio_ibge' THEN to_jsonb(p_dados_propostos ->> 'municipio_ibge') WHEN p_dados_propostos ? 'municipioIbge' THEN to_jsonb(p_dados_propostos ->> 'municipioIbge') ELSE NULL END,
        'barragemId', CASE WHEN p_dados_propostos ? 'barragem_id' THEN to_jsonb(p_dados_propostos ->> 'barragem_id') WHEN p_dados_propostos ? 'barragemId' THEN to_jsonb(p_dados_propostos ->> 'barragemId') ELSE NULL END
      )
    )
    INTO v_dados_limpos;
  END IF;

  IF v_dados_limpos IS NULL OR v_dados_limpos = '{}'::jsonb THEN
    RETURN jsonb_build_object('success', false, 'http_status', 400, 'code', 'INVALID_PAYLOAD', 'error', 'Nenhum campo válido proposto para alteração.');
  END IF;

  IF v_entidade_tipo = 'empreendimento' THEN
    SELECT elem
    INTO v_snapshot
    FROM public.empreendedores e,
         LATERAL jsonb_array_elements(
           CASE WHEN jsonb_typeof(e.empreendimentos) = 'array' THEN e.empreendimentos ELSE '[]'::jsonb END
         ) AS elem
    WHERE e.id = v_pai_id
      AND btrim(COALESCE(elem ->> 'id', '')) = v_reg_id
    LIMIT 1;
  ELSE
    EXECUTE format(
      'SELECT to_jsonb(t) FROM public.%I t WHERE t.id = $1 FOR SHARE',
      v_tabela
    )
    INTO v_snapshot
    USING v_reg_id;
  END IF;

  IF v_snapshot IS NULL THEN
    RETURN jsonb_build_object('success', false, 'http_status', 404, 'code', 'RECORD_NOT_FOUND', 'error', 'Registro alvo não encontrado no cadastro mestre.');
  END IF;

  INSERT INTO public.integracao_s2s_solicitacoes (
    politica_id, sistema_origem, operacao, tipo_solicitacao,
    entidade_tipo, entidade_pai_id, tabela_nome, registro_id,
    idempotency_key, jti, usuario_origem, matricula_origem,
    referencia_externa, justificativa, dados_propostos, dados_atuais_snapshot,
    vinculos_verificados, status, solicitado_em
  )
  VALUES (
    v_pol.id, v_sistema, v_op, 'ALTERACAO',
    v_entidade_tipo, v_pai_id, v_tabela, v_reg_id,
    v_idem, p_jti, v_user, v_mat,
    NULLIF(btrim(COALESCE(p_referencia_externa, '')), ''), v_just, v_dados_limpos, v_snapshot,
    '{}'::jsonb, 'Pendente', now()
  )
  RETURNING id INTO v_solic_id;

  INSERT INTO public.integracao_s2s_solicitacoes_historico (
    solicitacao_id, evento, status_anterior, status_novo, ator_tipo,
    sistema_origem, ator_login, ator_matricula, justificativa, detalhes
  )
  VALUES (
    v_solic_id, 'CRIADA', NULL, 'Pendente', 's2s',
    v_sistema, v_user, v_mat, v_just,
    jsonb_build_object('operacao', v_op, 'entidade_tipo', v_entidade_tipo, 'entidade_pai_id', v_pai_id, 'registro_id', v_reg_id)
  );

  v_res := jsonb_build_object(
    'success', true,
    'http_status', 202,
    'operacao', v_op,
    'modo', 'proposta_aprovacao',
    'tipo_solicitacao', 'ALTERACAO',
    'solicitacao_id', v_solic_id,
    'status', 'Pendente',
    'entidade_tipo', v_entidade_tipo,
    'entidade_pai_id', v_pai_id,
    'tabela_nome', v_tabela,
    'registro_id', v_reg_id,
    'sistema_origem', v_sistema,
    'usuario_origem', v_user,
    'matricula_origem', v_mat,
    'idempotency_key', v_idem
  );

  INSERT INTO public.integracao_s2s_operacoes_log (
    sistema_origem, kid, jti, operacao, politica_id, modo_aplicado,
    idempotency_key, request_hash_sha256, usuario_origem, matricula_origem,
    entidade_tipo, registro_id, solicitacao_id, status_execucao, http_status, resultado_resumo
  ) VALUES (
    v_sistema, p_kid, p_jti, v_op, v_pol.id, 'proposta_aprovacao',
    v_idem, p_request_hash_sha256, v_user, v_mat,
    v_entidade_tipo, v_reg_id, v_solic_id, 'sucesso', 202, v_res
  );

  RETURN v_res;
END;
$$;

-- ----------------------------------------------------------------------------
-- 7. PROPOSTA DE EXCLUSÃO/INATIVAÇÃO CONTROLADA VIA S2S (NUNCA EXECUTA DIRETO)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.s2s_criar_solicitacao_exclusao(
  p_sistema_origem text,
  p_kid text,
  p_jti uuid,
  p_operacao text,
  p_idempotency_key text,
  p_request_hash_sha256 text,
  p_usuario_origem text,
  p_matricula_origem text DEFAULT NULL,
  p_registro_id text DEFAULT NULL,
  p_justificativa text DEFAULT NULL,
  p_referencia_externa text DEFAULT NULL,
  p_entidade_pai_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_pol public.integracao_s2s_politicas%ROWTYPE;
  v_existing_log public.integracao_s2s_operacoes_log%ROWTYPE;
  v_sistema text := lower(btrim(COALESCE(p_sistema_origem, '')));
  v_op text := lower(btrim(COALESCE(p_operacao, '')));
  v_idem text := btrim(COALESCE(p_idempotency_key, ''));
  v_user text := NULLIF(btrim(COALESCE(p_usuario_origem, '')), '');
  v_mat text := NULLIF(btrim(COALESCE(p_matricula_origem, '')), '');
  v_reg_id text := NULLIF(btrim(COALESCE(p_registro_id, '')), '');
  v_pai_id text := NULLIF(btrim(COALESCE(p_entidade_pai_id, '')), '');
  v_just text := NULLIF(btrim(COALESCE(p_justificativa, '')), '');
  v_tabela text;
  v_entidade_tipo text;
  v_snapshot jsonb;
  v_vinculos jsonb;
  v_situacao text;
  v_solic_id uuid;
  v_res jsonb;
BEGIN
  IF v_sistema NOT IN ('notifica', 'classifica', 'fiscaliza') THEN
    RETURN jsonb_build_object('success', false, 'http_status', 403, 'code', 'SYSTEM_FORBIDDEN', 'error', 'Sistema de origem não autorizado.');
  END IF;

  IF v_op NOT IN (
    'propor_exclusao_empreendedor',
    'propor_exclusao_empreendimento',
    'propor_exclusao_barragem',
    'propor_exclusao_rt'
  ) THEN
    RETURN jsonb_build_object('success', false, 'http_status', 403, 'code', 'OPERATION_FORBIDDEN', 'error', 'Operação não permitida para solicitação de exclusão controlada.');
  END IF;

  IF v_user IS NULL OR v_reg_id IS NULL OR v_just IS NULL OR length(v_just) < 5 THEN
    RETURN jsonb_build_object('success', false, 'http_status', 400, 'code', 'INVALID_PAYLOAD', 'error', 'Autor de origem, identificador do registro e justificativa objetiva são obrigatórios.');
  END IF;

  SELECT * INTO v_pol
  FROM public.integracao_s2s_politicas
  WHERE sistema_origem = v_sistema
    AND operacao = v_op
  FOR SHARE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'http_status', 403, 'code', 'POLICY_NOT_FOUND', 'error', 'Operação bloqueada: política S2S ausente.');
  END IF;

  IF v_pol.ativo IS NOT TRUE THEN
    RETURN jsonb_build_object('success', false, 'http_status', 403, 'code', 'POLICY_INACTIVE', 'error', 'Operação bloqueada: política S2S desativada.');
  END IF;

  IF v_pol.modo <> 'proposta_aprovacao' THEN
    RETURN jsonb_build_object('success', false, 'http_status', 403, 'code', 'DIRECT_MUTATION_FORBIDDEN', 'error', 'Exclusão direta via S2S é proibida; exige modo proposta_aprovacao.');
  END IF;

  SELECT * INTO v_existing_log
  FROM public.integracao_s2s_operacoes_log
  WHERE sistema_origem = v_sistema
    AND operacao = v_op
    AND idempotency_key = v_idem
    AND status_execucao IN ('em_processamento', 'sucesso')
  FOR UPDATE;

  IF FOUND THEN
    IF v_existing_log.status_execucao = 'em_processamento' THEN
      RETURN jsonb_build_object('success', false, 'http_status', 409, 'code', 'IDEMPOTENCY_IN_PROGRESS', 'error', 'Operação idempotente ainda em processamento.');
    END IF;
    IF v_existing_log.request_hash_sha256 <> p_request_hash_sha256 THEN
      RETURN jsonb_build_object('success', false, 'http_status', 409, 'code', 'IDEMPOTENCY_CONFLICT', 'error', 'Chave de idempotência já utilizada com payload divergente.');
    END IF;
    RETURN v_existing_log.resultado_resumo || jsonb_build_object('idempotent_replay', true);
  END IF;

  IF v_op = 'propor_exclusao_empreendedor' THEN
    v_entidade_tipo := 'empreendedor';
    v_tabela := 'empreendedores';
  ELSIF v_op = 'propor_exclusao_empreendimento' THEN
    v_entidade_tipo := 'empreendimento';
    v_tabela := 'empreendedores';
    IF v_pai_id IS NULL THEN
      RETURN jsonb_build_object('success', false, 'http_status', 400, 'code', 'INVALID_PAYLOAD', 'error', 'Identificador do empreendedor titular (entidadePaiId) é obrigatório para empreendimento.');
    END IF;
  ELSIF v_op = 'propor_exclusao_barragem' THEN
    v_entidade_tipo := 'barragem';
    v_tabela := 'barragens';
  ELSE
    v_entidade_tipo := 'rt';
    v_tabela := 'rts';
  END IF;

  IF v_entidade_tipo = 'empreendimento' THEN
    SELECT elem
    INTO v_snapshot
    FROM public.empreendedores e,
         LATERAL jsonb_array_elements(
           CASE WHEN jsonb_typeof(e.empreendimentos) = 'array' THEN e.empreendimentos ELSE '[]'::jsonb END
         ) AS elem
    WHERE e.id = v_pai_id
      AND btrim(COALESCE(elem ->> 'id', '')) = v_reg_id
    LIMIT 1;
  ELSE
    EXECUTE format(
      'SELECT to_jsonb(t) FROM public.%I t WHERE t.id = $1 FOR SHARE',
      v_tabela
    )
    INTO v_snapshot
    USING v_reg_id;
  END IF;

  IF v_snapshot IS NULL THEN
    RETURN jsonb_build_object('success', false, 'http_status', 404, 'code', 'RECORD_NOT_FOUND', 'error', 'Registro alvo não encontrado no cadastro mestre.');
  END IF;

  v_situacao := btrim(COALESCE(v_snapshot ->> 'situacao', 'Ativo'));
  IF v_situacao IN ('Inativo', 'Inativa') THEN
    RETURN jsonb_build_object('success', false, 'http_status', 409, 'code', 'ALREADY_INACTIVE', 'error', 'Registro alvo já se encontra inativo no cadastro mestre.');
  END IF;

  -- Verificação obrigatória server-side nas relações persistidas (ignora qualquer alegação do cliente)
  v_vinculos := public.s2s_verificar_vinculos_bloqueantes(v_entidade_tipo, v_reg_id, v_pai_id);
  IF COALESCE((v_vinculos ->> 'has_blocking_links')::boolean, false) IS TRUE THEN
    RETURN jsonb_build_object(
      'success', false,
      'http_status', 409,
      'code', 'BLOCKING_LINKS_EXIST',
      'error', 'Exclusão controlada bloqueada: existem vínculos oficiais persistidos no banco de dados para este cadastro.',
      'vinculos_bloqueantes', v_vinculos
    );
  END IF;

  INSERT INTO public.integracao_s2s_solicitacoes (
    politica_id, sistema_origem, operacao, tipo_solicitacao,
    entidade_tipo, entidade_pai_id, tabela_nome, registro_id,
    idempotency_key, jti, usuario_origem, matricula_origem,
    referencia_externa, justificativa, dados_propostos, dados_atuais_snapshot,
    vinculos_verificados, status, solicitado_em
  )
  VALUES (
    v_pol.id, v_sistema, v_op, 'EXCLUSAO',
    v_entidade_tipo, v_pai_id, v_tabela, v_reg_id,
    v_idem, p_jti, v_user, v_mat,
    NULLIF(btrim(COALESCE(p_referencia_externa, '')), ''), v_just,
    jsonb_build_object('acao', 'inativacao_controlada'),
    v_snapshot,
    v_vinculos,
    'Pendente', now()
  )
  RETURNING id INTO v_solic_id;

  INSERT INTO public.integracao_s2s_solicitacoes_historico (
    solicitacao_id, evento, status_anterior, status_novo, ator_tipo,
    sistema_origem, ator_login, ator_matricula, justificativa, detalhes
  )
  VALUES (
    v_solic_id, 'CRIADA', NULL, 'Pendente', 's2s',
    v_sistema, v_user, v_mat, v_just,
    jsonb_build_object(
      'operacao', v_op,
      'tipo_solicitacao', 'EXCLUSAO',
      'entidade_tipo', v_entidade_tipo,
      'entidade_pai_id', v_pai_id,
      'registro_id', v_reg_id,
      'vinculos_verificados', v_vinculos
    )
  );

  v_res := jsonb_build_object(
    'success', true,
    'http_status', 202,
    'operacao', v_op,
    'modo', 'proposta_aprovacao',
    'tipo_solicitacao', 'EXCLUSAO',
    'solicitacao_id', v_solic_id,
    'status', 'Pendente',
    'entidade_tipo', v_entidade_tipo,
    'entidade_pai_id', v_pai_id,
    'tabela_nome', v_tabela,
    'registro_id', v_reg_id,
    'sistema_origem', v_sistema,
    'usuario_origem', v_user,
    'matricula_origem', v_mat,
    'vinculos_verificados', v_vinculos,
    'idempotency_key', v_idem
  );

  INSERT INTO public.integracao_s2s_operacoes_log (
    sistema_origem, kid, jti, operacao, politica_id, modo_aplicado,
    idempotency_key, request_hash_sha256, usuario_origem, matricula_origem,
    entidade_tipo, registro_id, solicitacao_id, status_execucao, http_status, resultado_resumo
  ) VALUES (
    v_sistema, p_kid, p_jti, v_op, v_pol.id, 'proposta_aprovacao',
    v_idem, p_request_hash_sha256, v_user, v_mat,
    v_entidade_tipo, v_reg_id, v_solic_id, 'sucesso', 202, v_res
  );

  RETURN v_res;
END;
$$;

-- ----------------------------------------------------------------------------
-- 8. ATUALIZAR CANCELAMENTO S2S PARA REGISTRAR HISTÓRICO DE CICLO DE VIDA
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.s2s_cancelar_solicitacao_pendente(
  p_sistema_origem text,
  p_kid text,
  p_jti uuid,
  p_idempotency_key text,
  p_request_hash_sha256 text,
  p_solicitacao_id uuid,
  p_usuario_origem text,
  p_matricula_origem text DEFAULT NULL,
  p_motivo text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_pol public.integracao_s2s_politicas%ROWTYPE;
  v_existing_log public.integracao_s2s_operacoes_log%ROWTYPE;
  v_solic public.integracao_s2s_solicitacoes%ROWTYPE;
  v_sistema text := lower(btrim(COALESCE(p_sistema_origem, '')));
  v_idem text := btrim(COALESCE(p_idempotency_key, ''));
  v_user text := NULLIF(btrim(COALESCE(p_usuario_origem, '')), '');
  v_mat text := NULLIF(btrim(COALESCE(p_matricula_origem, '')), '');
  v_motivo text := NULLIF(btrim(COALESCE(p_motivo, '')), '');
  v_delegados jsonb;
  v_autorizado boolean := false;
  v_res jsonb;
BEGIN
  IF v_sistema NOT IN ('notifica', 'classifica', 'fiscaliza') THEN
    RETURN jsonb_build_object('success', false, 'http_status', 403, 'code', 'SYSTEM_FORBIDDEN', 'error', 'Sistema de origem não autorizado.');
  END IF;

  IF p_solicitacao_id IS NULL OR v_user IS NULL OR v_motivo IS NULL OR length(v_motivo) < 5 THEN
    RETURN jsonb_build_object('success', false, 'http_status', 400, 'code', 'INVALID_PAYLOAD', 'error', 'Identificador da solicitação, solicitante e motivo (mínimo 5 caracteres) são obrigatórios.');
  END IF;

  SELECT * INTO v_pol
  FROM public.integracao_s2s_politicas
  WHERE sistema_origem = v_sistema
    AND operacao = 'cancelar_solicitacao_pendente'
  FOR SHARE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'http_status', 403, 'code', 'POLICY_NOT_FOUND', 'error', 'Operação bloqueada: política S2S ausente.');
  END IF;

  IF v_pol.ativo IS NOT TRUE THEN
    RETURN jsonb_build_object('success', false, 'http_status', 403, 'code', 'POLICY_INACTIVE', 'error', 'Operação bloqueada: política S2S desativada.');
  END IF;

  IF v_pol.modo <> 'execucao_direta' THEN
    RETURN jsonb_build_object('success', false, 'http_status', 403, 'code', 'POLICY_MODE_MISMATCH', 'error', 'Política configurada não autoriza execução direta.');
  END IF;

  SELECT * INTO v_existing_log
  FROM public.integracao_s2s_operacoes_log
  WHERE sistema_origem = v_sistema
    AND operacao = 'cancelar_solicitacao_pendente'
    AND idempotency_key = v_idem
    AND status_execucao IN ('em_processamento', 'sucesso')
  FOR UPDATE;

  IF FOUND THEN
    IF v_existing_log.status_execucao = 'em_processamento' THEN
      RETURN jsonb_build_object('success', false, 'http_status', 409, 'code', 'IDEMPOTENCY_IN_PROGRESS', 'error', 'Operação idempotente ainda em processamento.');
    END IF;
    IF v_existing_log.request_hash_sha256 <> p_request_hash_sha256 THEN
      RETURN jsonb_build_object('success', false, 'http_status', 409, 'code', 'IDEMPOTENCY_CONFLICT', 'error', 'Chave de idempotência já utilizada com payload divergente.');
    END IF;
    RETURN v_existing_log.resultado_resumo || jsonb_build_object('idempotent_replay', true);
  END IF;

  SELECT * INTO v_solic
  FROM public.integracao_s2s_solicitacoes
  WHERE id = p_solicitacao_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'http_status', 404, 'code', 'SOLICITATION_NOT_FOUND', 'error', 'Solicitação não encontrada.');
  END IF;

  IF v_solic.sistema_origem <> v_sistema THEN
    RETURN jsonb_build_object('success', false, 'http_status', 403, 'code', 'ORIGIN_MISMATCH', 'error', 'Apenas o sistema de origem que abriu a solicitação pode cancelá-la.');
  END IF;

  IF v_solic.status <> 'Pendente' THEN
    RETURN jsonb_build_object('success', false, 'http_status', 409, 'code', 'SOLICITATION_NOT_PENDING', 'error', 'Somente solicitações ainda pendentes podem ser canceladas; atos já decididos exigem fluxo próprio bloqueado.');
  END IF;

  v_delegados := COALESCE(v_pol.restricoes -> 'canceladores_autorizados', '[]'::jsonb);
  v_autorizado := lower(btrim(v_solic.usuario_origem)) = lower(v_user)
    OR (
      jsonb_typeof(v_delegados) = 'array'
      AND EXISTS (
        SELECT 1
        FROM jsonb_array_elements_text(v_delegados) AS elem(val)
        WHERE lower(btrim(elem.val)) = lower(v_user)
      )
    );

  IF NOT v_autorizado THEN
    RETURN jsonb_build_object('success', false, 'http_status', 403, 'code', 'ACTOR_FORBIDDEN', 'error', 'Solicitante informado não está autorizado a cancelar esta solicitação pendente.');
  END IF;

  UPDATE public.integracao_s2s_solicitacoes
  SET status = 'Cancelada',
      cancelado_em = now(),
      cancelado_por_origem = COALESCE(v_mat, v_user),
      motivo_cancelamento = v_motivo,
      updated_at = now()
  WHERE id = p_solicitacao_id;

  INSERT INTO public.integracao_s2s_solicitacoes_historico (
    solicitacao_id, evento, status_anterior, status_novo, ator_tipo,
    sistema_origem, ator_login, ator_matricula, justificativa, detalhes
  )
  VALUES (
    p_solicitacao_id, 'CANCELADA', 'Pendente', 'Cancelada', 's2s',
    v_sistema, v_user, v_mat, v_motivo,
    jsonb_build_object('operacao', v_solic.operacao)
  );

  v_res := jsonb_build_object(
    'success', true,
    'http_status', 200,
    'operacao', 'cancelar_solicitacao_pendente',
    'modo', 'execucao_direta',
    'solicitacao_id', p_solicitacao_id,
    'status', 'Cancelada',
    'sistema_origem', v_sistema,
    'usuario_origem', v_user,
    'matricula_origem', v_mat,
    'motivo', v_motivo,
    'idempotency_key', v_idem
  );

  INSERT INTO public.integracao_s2s_operacoes_log (
    sistema_origem, kid, jti, operacao, politica_id, modo_aplicado,
    idempotency_key, request_hash_sha256, usuario_origem, matricula_origem,
    entidade_tipo, registro_id, solicitacao_id, status_execucao, http_status, resultado_resumo
  ) VALUES (
    v_sistema, p_kid, p_jti, 'cancelar_solicitacao_pendente', v_pol.id, 'execucao_direta',
    v_idem, p_request_hash_sha256, v_user, v_mat,
    v_solic.entidade_tipo, v_solic.registro_id, p_solicitacao_id, 'sucesso', 200, v_res
  );

  RETURN v_res;
END;
$$;

-- ----------------------------------------------------------------------------
-- 9. DECISÃO ADMINISTRATIVA ATUALIZADA (ALTERAÇÃO, EXCLUSÃO CONTROLADA E HISTÓRICO)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_decidir_solicitacao_s2s(
  p_admin_auth_user_id uuid,
  p_solicitacao_id uuid,
  p_decisao text,
  p_observacao text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_adm record;
  v_solic public.integracao_s2s_solicitacoes%ROWTYPE;
  v_decisao text := lower(btrim(COALESCE(p_decisao, '')));
  v_obs text := NULLIF(btrim(COALESCE(p_observacao, '')), '');
  v_dados_limpos jsonb;
  v_col_list text;
  v_set_parts text[] := ARRAY[]::text[];
  v_row_count integer := 0;
  v_hist_id_text text;
  v_hist_id uuid;
  v_motivo text;
  v_vinculos jsonb;
  v_inativo_val text;
  v_updated_empreendimentos jsonb;
BEGIN
  SELECT * INTO v_adm FROM public._validar_admin_ativo_s2s(p_admin_auth_user_id) LIMIT 1;

  IF p_solicitacao_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'http_status', 400, 'code', 'INVALID_PAYLOAD', 'error', 'Identificador da solicitação é obrigatório.');
  END IF;

  IF v_decisao NOT IN ('aprovar', 'aprovada', 'rejeitar', 'rejeitada') THEN
    RETURN jsonb_build_object('success', false, 'http_status', 400, 'code', 'INVALID_DECISION', 'error', 'Decisão inválida. Utilize "aprovar" ou "rejeitar".');
  END IF;

  IF v_obs IS NULL OR length(v_obs) < 5 THEN
    RETURN jsonb_build_object('success', false, 'http_status', 400, 'code', 'OBSERVATION_REQUIRED', 'error', 'Justificativa/observação administrativa objetiva (mínimo 5 caracteres) é obrigatória para decidir.');
  END IF;

  SELECT * INTO v_solic
  FROM public.integracao_s2s_solicitacoes
  WHERE id = p_solicitacao_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'http_status', 404, 'code', 'SOLICITATION_NOT_FOUND', 'error', 'Solicitação S2S não encontrada.');
  END IF;

  IF v_solic.status <> 'Pendente' THEN
    RETURN jsonb_build_object('success', false, 'http_status', 409, 'code', 'SOLICITATION_ALREADY_DECIDED', 'error', format('Solicitação já analisada (%s).', v_solic.status));
  END IF;

  IF v_decisao IN ('rejeitar', 'rejeitada') THEN
    UPDATE public.integracao_s2s_solicitacoes
    SET status = 'Rejeitada',
        analisado_em = now(),
        analisado_por_uid = p_admin_auth_user_id,
        analisado_por_id = v_adm.usuario_id,
        analisado_por_login = v_adm.usuario_login,
        observacao_analise = v_obs,
        updated_at = now()
    WHERE id = p_solicitacao_id;

    INSERT INTO public.integracao_s2s_solicitacoes_historico (
      solicitacao_id, evento, status_anterior, status_novo, ator_tipo,
      sistema_origem, ator_uid, ator_login, justificativa, detalhes
    )
    VALUES (
      p_solicitacao_id, 'REJEITADA', 'Pendente', 'Rejeitada', 'admin',
      'administra', p_admin_auth_user_id, v_adm.usuario_login, v_obs,
      jsonb_build_object('operacao', v_solic.operacao, 'tipo_solicitacao', v_solic.tipo_solicitacao)
    );

    RETURN jsonb_build_object(
      'success', true,
      'solicitacao_id', p_solicitacao_id,
      'status', 'Rejeitada',
      'analisado_por_login', v_adm.usuario_login
    );
  END IF;

  v_motivo := format(
    'Solicitação S2S (%s) aprovada por %s — %s',
    v_solic.sistema_origem,
    v_adm.usuario_login,
    v_obs
  );

  PERFORM set_config('app.sistema_origem', v_solic.sistema_origem, true);
  PERFORM set_config('app.usuario_login', COALESCE(v_solic.matricula_origem, v_solic.usuario_origem), true);
  PERFORM set_config('app.motivo_alteracao', v_motivo, true);
  PERFORM set_config('app.solicitacao_externa_id', p_solicitacao_id::text, true);
  PERFORM set_config('app.ultimo_historico_id', '', true);

  IF v_solic.tipo_solicitacao = 'EXCLUSAO' OR v_solic.operacao LIKE 'propor_exclusao_%' THEN
    -- Re-verifica vínculos bloqueantes no momento da decisão administrativa
    v_vinculos := public.s2s_verificar_vinculos_bloqueantes(
      v_solic.entidade_tipo,
      v_solic.registro_id,
      v_solic.entidade_pai_id
    );

    IF COALESCE((v_vinculos ->> 'has_blocking_links')::boolean, false) IS TRUE THEN
      RETURN jsonb_build_object(
        'success', false,
        'http_status', 409,
        'code', 'BLOCKING_LINKS_EXIST',
        'error', 'Não é possível aprovar a inativação controlada: existem vínculos oficiais persistidos no banco para este registro.',
        'vinculos_bloqueantes', v_vinculos
      );
    END IF;

    -- Exclusão controlada preserva o registro e histórico (nunca executa DELETE físico silencioso)
    IF v_solic.entidade_tipo = 'empreendimento' THEN
      SELECT jsonb_agg(
        CASE
          WHEN btrim(COALESCE(elem ->> 'id', '')) = v_solic.registro_id
            THEN elem || jsonb_build_object('situacao', 'Inativo', 'updatedAt', now()::text)
          ELSE elem
        END
      )
      INTO v_updated_empreendimentos
      FROM public.empreendedores e,
           LATERAL jsonb_array_elements(
             CASE WHEN jsonb_typeof(e.empreendimentos) = 'array' THEN e.empreendimentos ELSE '[]'::jsonb END
           ) AS elem
      WHERE e.id = v_solic.entidade_pai_id;

      IF v_updated_empreendimentos IS NULL THEN
        RAISE EXCEPTION 'TARGET_NOT_FOUND: Empreendedor titular não encontrado ao aplicar inativação controlada.';
      END IF;

      UPDATE public.empreendedores
      SET empreendimentos = v_updated_empreendimentos,
          updated_at = now(),
          updated_by = p_admin_auth_user_id::text
      WHERE id = v_solic.entidade_pai_id;

      GET DIAGNOSTICS v_row_count = ROW_COUNT;
    ELSE
      v_inativo_val := CASE WHEN v_solic.tabela_nome = 'barragens' THEN 'Inativa' ELSE 'Inativo' END;

      EXECUTE format(
        'UPDATE public.%I SET situacao = $1, updated_at = now(), updated_by = $2 WHERE id = $3',
        v_solic.tabela_nome
      )
      USING v_inativo_val, p_admin_auth_user_id::text, v_solic.registro_id;

      GET DIAGNOSTICS v_row_count = ROW_COUNT;
    END IF;

    IF v_row_count = 0 THEN
      RAISE EXCEPTION 'TARGET_NOT_FOUND: Registro alvo não encontrado ao aplicar inativação controlada.';
    END IF;

    v_hist_id_text := NULLIF(current_setting('app.ultimo_historico_id', true), '');
    IF v_hist_id_text IS NOT NULL THEN
      v_hist_id := v_hist_id_text::uuid;
    END IF;

    UPDATE public.integracao_s2s_solicitacoes
    SET status = 'Aprovada',
        vinculos_verificados = v_vinculos,
        analisado_em = now(),
        analisado_por_uid = p_admin_auth_user_id,
        analisado_por_id = v_adm.usuario_id,
        analisado_por_login = v_adm.usuario_login,
        observacao_analise = v_obs,
        historico_id = v_hist_id,
        updated_at = now()
    WHERE id = p_solicitacao_id;

    INSERT INTO public.integracao_s2s_solicitacoes_historico (
      solicitacao_id, evento, status_anterior, status_novo, ator_tipo,
      sistema_origem, ator_uid, ator_login, justificativa, detalhes
    )
    VALUES (
      p_solicitacao_id, 'APROVADA', 'Pendente', 'Aprovada', 'admin',
      'administra', p_admin_auth_user_id, v_adm.usuario_login, v_obs,
      jsonb_build_object('acao_aplicada', 'inativacao_controlada', 'historico_id', v_hist_id, 'vinculos_verificados', v_vinculos)
    );

    RETURN jsonb_build_object(
      'success', true,
      'solicitacao_id', p_solicitacao_id,
      'status', 'Aprovada',
      'historico_id', v_hist_id,
      'analisado_por_login', v_adm.usuario_login
    );
  END IF;

  -- Caso ALTERACAO em empreendimento JSONB
  IF v_solic.entidade_tipo = 'empreendimento' THEN
    SELECT jsonb_agg(
      CASE
        WHEN btrim(COALESCE(elem ->> 'id', '')) = v_solic.registro_id
          THEN (elem || (v_solic.dados_propostos - 'id')) || jsonb_build_object('updatedAt', now()::text)
        ELSE elem
      END
    )
    INTO v_updated_empreendimentos
    FROM public.empreendedores e,
         LATERAL jsonb_array_elements(
           CASE WHEN jsonb_typeof(e.empreendimentos) = 'array' THEN e.empreendimentos ELSE '[]'::jsonb END
         ) AS elem
    WHERE e.id = v_solic.entidade_pai_id;

    IF v_updated_empreendimentos IS NULL THEN
      RAISE EXCEPTION 'TARGET_NOT_FOUND: Empreendedor titular não encontrado ao aplicar alteração.';
    END IF;

    UPDATE public.empreendedores
    SET empreendimentos = v_updated_empreendimentos,
        updated_at = now(),
        updated_by = p_admin_auth_user_id::text
    WHERE id = v_solic.entidade_pai_id;

    GET DIAGNOSTICS v_row_count = ROW_COUNT;
    IF v_row_count = 0 THEN
      RAISE EXCEPTION 'TARGET_NOT_FOUND: Registro alvo não encontrado ao aplicar alteração.';
    END IF;
  ELSE
    v_dados_limpos := public._sanitizar_jsonb_para_tabela(
      v_solic.tabela_nome,
      v_solic.dados_propostos,
      ARRAY['id', 'created_at', 'created_by', 'updated_at', 'updated_by']
    );

    IF v_dados_limpos = '{}'::jsonb THEN
      RETURN jsonb_build_object('success', false, 'http_status', 422, 'code', 'EMPTY_CHANGESET', 'error', 'Solicitação não contém campos válidos para aplicação.');
    END IF;

    SELECT string_agg(format('%I = rec.%I', c.column_name, c.column_name), ', ' ORDER BY c.ordinal_position)
    INTO v_col_list
    FROM information_schema.columns c
    WHERE c.table_schema = 'public'
      AND c.table_name = v_solic.tabela_nome
      AND c.is_generated = 'NEVER'
      AND c.column_name NOT IN ('id', 'created_at', 'created_by', 'updated_at', 'updated_by')
      AND v_dados_limpos ? c.column_name;

    IF v_col_list IS NULL THEN
      RETURN jsonb_build_object('success', false, 'http_status', 422, 'code', 'EMPTY_CHANGESET', 'error', 'Nenhuma coluna elegível para alteração.');
    END IF;

    v_set_parts := array_append(v_set_parts, v_col_list);
    v_set_parts := array_append(v_set_parts, 'updated_at = now()');
    v_set_parts := array_append(v_set_parts, format('updated_by = %L', p_admin_auth_user_id::text));

    EXECUTE format(
      'UPDATE public.%I AS t SET %s FROM jsonb_populate_record(NULL::public.%I, $1) AS rec WHERE t.id = $2',
      v_solic.tabela_nome,
      array_to_string(v_set_parts, ', '),
      v_solic.tabela_nome
    )
    USING v_dados_limpos, v_solic.registro_id;

    GET DIAGNOSTICS v_row_count = ROW_COUNT;
    IF v_row_count = 0 THEN
      RAISE EXCEPTION 'TARGET_NOT_FOUND: Registro alvo não encontrado ao aplicar alteração.';
    END IF;
  END IF;

  v_hist_id_text := NULLIF(current_setting('app.ultimo_historico_id', true), '');
  IF v_hist_id_text IS NOT NULL THEN
    v_hist_id := v_hist_id_text::uuid;
  END IF;

  UPDATE public.integracao_s2s_solicitacoes
  SET status = 'Aprovada',
      analisado_em = now(),
      analisado_por_uid = p_admin_auth_user_id,
      analisado_por_id = v_adm.usuario_id,
      analisado_por_login = v_adm.usuario_login,
      observacao_analise = v_obs,
      historico_id = v_hist_id,
      updated_at = now()
  WHERE id = p_solicitacao_id;

  INSERT INTO public.integracao_s2s_solicitacoes_historico (
    solicitacao_id, evento, status_anterior, status_novo, ator_tipo,
    sistema_origem, ator_uid, ator_login, justificativa, detalhes
  )
  VALUES (
    p_solicitacao_id, 'APROVADA', 'Pendente', 'Aprovada', 'admin',
    'administra', p_admin_auth_user_id, v_adm.usuario_login, v_obs,
    jsonb_build_object('acao_aplicada', 'alteracao_aprovada', 'historico_id', v_hist_id)
  );

  RETURN jsonb_build_object(
    'success', true,
    'solicitacao_id', p_solicitacao_id,
    'status', 'Aprovada',
    'historico_id', v_hist_id,
    'analisado_por_login', v_adm.usuario_login
  );
EXCEPTION
  WHEN OTHERS THEN
    IF SQLERRM LIKE 'ADM_%' THEN
      RETURN jsonb_build_object('success', false, 'http_status', 403, 'code', 'ADMIN_REQUIRED', 'error', 'Apenas Administrador ativo no Administra pode aprovar ou rejeitar solicitações S2S.');
    END IF;
    RAISE;
END;
$$;

-- ----------------------------------------------------------------------------
-- 10. GRANTS RESTRITIVOS DAS FUNÇÕES (NENHUM ACESSO PARA PUBLIC, anon, authenticated)
-- ----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.s2s_verificar_vinculos_bloqueantes(text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_upsert_politica_s2s(uuid, text, text, text, boolean, jsonb, jsonb, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.s2s_criar_solicitacao_alteracao(text, text, uuid, text, text, text, text, text, text, jsonb, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.s2s_criar_solicitacao_exclusao(text, text, uuid, text, text, text, text, text, text, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.s2s_cancelar_solicitacao_pendente(text, text, uuid, text, text, uuid, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_decidir_solicitacao_s2s(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.s2s_verificar_vinculos_bloqueantes(text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_upsert_politica_s2s(uuid, text, text, text, boolean, jsonb, jsonb, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.s2s_criar_solicitacao_alteracao(text, text, uuid, text, text, text, text, text, text, jsonb, text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.s2s_criar_solicitacao_exclusao(text, text, uuid, text, text, text, text, text, text, text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.s2s_cancelar_solicitacao_pendente(text, text, uuid, text, text, uuid, text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_decidir_solicitacao_s2s(uuid, uuid, text, text) TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
