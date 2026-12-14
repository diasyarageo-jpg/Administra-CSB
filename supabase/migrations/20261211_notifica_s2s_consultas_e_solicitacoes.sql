-- ============================================================================
-- SCRIPT DE MIGRAÇÃO INCREMENTAL E IDEMPOTENTE (REVISADO):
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
--   - Tabelas externas sem DDL versionado neste repositório (`solicitacoes_vistoria`,
--     `documentos_catalogo`, `documento_vinculos`) são verificadas defensivamente
--     em runtime via `to_regclass` + `information_schema.columns` e comparações `::text`.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. ATUALIZAR CONSTRAINTS DE public.integracao_s2s_politicas (PRESERVANDO DADOS E REGRAS)
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_con record;
  v_bad_count integer := 0;
BEGIN
  IF to_regclass('public.integracao_s2s_politicas') IS NOT NULL THEN
    -- Pré-validação de compatibilidade dos dados existentes antes de substituir/aplicar CHECKs
    SELECT count(*)::int INTO v_bad_count
    FROM public.integracao_s2s_politicas p
    WHERE p.operacao NOT IN (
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
    );
    IF v_bad_count > 0 THEN
      RAISE EXCEPTION 'MIGRATION_COMPAT_ERROR: Existem % linha(s) em public.integracao_s2s_politicas com operacao fora da allowlist esperada.', v_bad_count;
    END IF;

    SELECT count(*)::int INTO v_bad_count
    FROM public.integracao_s2s_politicas p
    WHERE p.operacao LIKE 'propor_%' AND p.modo <> 'proposta_aprovacao';
    IF v_bad_count > 0 THEN
      RAISE EXCEPTION 'MIGRATION_COMPAT_ERROR: Existem % linha(s) propor_* em public.integracao_s2s_politicas com modo <> proposta_aprovacao.', v_bad_count;
    END IF;

    SELECT count(*)::int INTO v_bad_count
    FROM public.integracao_s2s_politicas p
    WHERE p.operacao = 'cancelar_solicitacao_pendente' AND p.modo <> 'execucao_direta';
    IF v_bad_count > 0 THEN
      RAISE EXCEPTION 'MIGRATION_COMPAT_ERROR: Existem % linha(s) cancelar_solicitacao_pendente em public.integracao_s2s_politicas com modo <> execucao_direta.', v_bad_count;
    END IF;

    SELECT count(*)::int INTO v_bad_count
    FROM public.integracao_s2s_politicas p
    WHERE p.operacao IN (
      'cadastrar_empreendimento',
      'propor_alteracao_empreendimento',
      'registrar_documento',
      'desativar_cadastro',
      'cancelar_ato_aplicado',
      'transferir_titularidade',
      'reverter_ato'
    ) AND p.ativo = true;
    IF v_bad_count > 0 THEN
      RAISE EXCEPTION 'MIGRATION_COMPAT_ERROR: Existem % operação(ões) bloqueada(s) marcada(s) como ativa(s) em public.integracao_s2s_politicas.', v_bad_count;
    END IF;

    -- Remove apenas o CHECK antigo da coluna isolada `operacao` e os CHECKs explicitamente substituídos.
    -- Preserva sistema_origem, modo, parametros, restricoes, chk_s2s_pol_cancelar_pendente_direto e chk_s2s_pol_operacoes_bloqueadas_inativas.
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
          OR (
            SELECT array_agg(a.attname::text ORDER BY u.ord)
            FROM unnest(c.conkey) WITH ORDINALITY AS u(attnum, ord)
            JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = u.attnum
          ) = ARRAY['operacao']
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

    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conrelid = 'public.integracao_s2s_politicas'::regclass
        AND conname = 'chk_s2s_pol_cancelar_pendente_direto'
    ) THEN
      ALTER TABLE public.integracao_s2s_politicas
        ADD CONSTRAINT chk_s2s_pol_cancelar_pendente_direto CHECK (
          operacao <> 'cancelar_solicitacao_pendente' OR modo = 'execucao_direta'
        );
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conrelid = 'public.integracao_s2s_politicas'::regclass
        AND conname = 'chk_s2s_pol_operacoes_bloqueadas_inativas'
    ) THEN
      ALTER TABLE public.integracao_s2s_politicas
        ADD CONSTRAINT chk_s2s_pol_operacoes_bloqueadas_inativas CHECK (
          operacao NOT IN (
            'cadastrar_empreendimento',
            'propor_alteracao_empreendimento',
            'registrar_documento',
            'desativar_cadastro',
            'cancelar_ato_aplicado',
            'transferir_titularidade',
            'reverter_ato'
          )
          OR ativo = false
        );
    END IF;
  END IF;
END
$$;

-- ----------------------------------------------------------------------------
-- 2. ESTENDER public.integracao_s2s_solicitacoes (SEM QUEBRAR DADOS EXISTENTES)
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_con record;
  v_bad_count integer := 0;
BEGIN
  IF to_regclass('public.integracao_s2s_solicitacoes') IS NOT NULL THEN
    ALTER TABLE public.integracao_s2s_solicitacoes
      ADD COLUMN IF NOT EXISTS tipo_solicitacao text,
      ADD COLUMN IF NOT EXISTS entidade_pai_id text,
      ADD COLUMN IF NOT EXISTS vinculos_verificados jsonb;

    -- Backfill seguro das novas colunas para linhas pré-existentes antes das constraints NOT NULL/CHECK
    UPDATE public.integracao_s2s_solicitacoes
    SET tipo_solicitacao = CASE
      WHEN operacao LIKE 'propor_exclusao_%' THEN 'EXCLUSAO'
      ELSE 'ALTERACAO'
    END
    WHERE tipo_solicitacao IS NULL OR btrim(tipo_solicitacao) = '';

    UPDATE public.integracao_s2s_solicitacoes
    SET vinculos_verificados = '{}'::jsonb
    WHERE vinculos_verificados IS NULL;

    ALTER TABLE public.integracao_s2s_solicitacoes
      ALTER COLUMN tipo_solicitacao SET DEFAULT 'ALTERACAO',
      ALTER COLUMN tipo_solicitacao SET NOT NULL,
      ALTER COLUMN vinculos_verificados SET DEFAULT '{}'::jsonb,
      ALTER COLUMN vinculos_verificados SET NOT NULL;

    SELECT count(*)::int INTO v_bad_count
    FROM public.integracao_s2s_solicitacoes s
    WHERE s.operacao NOT IN (
      'propor_alteracao_empreendedor',
      'propor_alteracao_empreendimento_vinculado',
      'propor_alteracao_barragem',
      'propor_alteracao_rt',
      'propor_exclusao_empreendedor',
      'propor_exclusao_empreendimento',
      'propor_exclusao_barragem',
      'propor_exclusao_rt'
    )
    OR s.entidade_tipo NOT IN ('empreendedor', 'empreendimento', 'barragem', 'rt')
    OR s.tabela_nome NOT IN ('empreendedores', 'barragens', 'rts')
    OR s.tipo_solicitacao NOT IN ('ALTERACAO', 'EXCLUSAO')
    OR jsonb_typeof(s.vinculos_verificados) <> 'object';

    IF v_bad_count > 0 THEN
      RAISE EXCEPTION 'MIGRATION_COMPAT_ERROR: Existem % linha(s) incompatíveis em public.integracao_s2s_solicitacoes.', v_bad_count;
    END IF;

    -- Remove apenas os CHECKs antigos de coluna única (`operacao`, `entidade_tipo`, `tabela_nome`, `tipo_solicitacao`)
    -- e os nomes explícitos desta migração; preserva todas as demais constraints (`sistema_origem`, `status`, snapshots, unique, FK).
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
            'chk_s2s_solic_tipo_solicitacao',
            'chk_s2s_solic_vinculos_json'
          )
          OR (
            SELECT array_agg(a.attname::text ORDER BY u.ord)
            FROM unnest(c.conkey) WITH ORDINALITY AS u(attnum, ord)
            JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = u.attnum
          ) IN (
            ARRAY['operacao'],
            ARRAY['entidade_tipo'],
            ARRAY['tabela_nome'],
            ARRAY['tipo_solicitacao']
          )
        )
    LOOP
      EXECUTE format('ALTER TABLE public.integracao_s2s_solicitacoes DROP CONSTRAINT IF EXISTS %I', v_con.conname);
    END LOOP;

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
      ),
      ADD CONSTRAINT chk_s2s_solic_vinculos_json CHECK (
        jsonb_typeof(vinculos_verificados) = 'object'
      );
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS idx_s2s_solic_tipo_status_data
  ON public.integracao_s2s_solicitacoes (tipo_solicitacao, status, solicitado_em DESC);

CREATE INDEX IF NOT EXISTS idx_s2s_solic_sistema_usuario_data
  ON public.integracao_s2s_solicitacoes (sistema_origem, usuario_origem, solicitado_em DESC);

-- Índice único adicional por (sistema_origem, jti) nas execuções ativas/concluídas de log S2S,
-- desde que não existam duplicatas legadas anteriores à migração.
DO $$
BEGIN
  IF to_regclass('public.integracao_s2s_operacoes_log') IS NOT NULL
     AND to_regclass('public.uq_s2s_op_log_sistema_jti_sucesso') IS NULL THEN
    IF NOT EXISTS (
      SELECT 1
      FROM public.integracao_s2s_operacoes_log
      WHERE status_execucao IN ('em_processamento', 'sucesso')
      GROUP BY sistema_origem, jti
      HAVING count(*) > 1
    ) THEN
      CREATE UNIQUE INDEX uq_s2s_op_log_sistema_jti_sucesso
        ON public.integracao_s2s_operacoes_log (sistema_origem, jti)
        WHERE status_execucao IN ('em_processamento', 'sucesso');
    END IF;
  END IF;
END
$$;

-- ----------------------------------------------------------------------------
-- 3. HISTÓRICO IMUTÁVEL DE CICLO DE VIDA DAS SOLICITAÇÕES S2S (APPEND-ONLY)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.integracao_s2s_solicitacoes_historico (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  solicitacao_id uuid NOT NULL
    CONSTRAINT fk_s2s_solic_hist_solicitacao
    REFERENCES public.integracao_s2s_solicitacoes(id) ON DELETE RESTRICT,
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

-- Caso a tabela já exista de revisão anterior com ON DELETE CASCADE, força ON DELETE RESTRICT
DO $$
DECLARE
  v_fk record;
  v_has_restrict boolean := false;
BEGIN
  IF to_regclass('public.integracao_s2s_solicitacoes_historico') IS NOT NULL
     AND to_regclass('public.integracao_s2s_solicitacoes') IS NOT NULL THEN
    FOR v_fk IN
      SELECT c.conname, c.confdeltype
      FROM pg_constraint c
      WHERE c.conrelid = 'public.integracao_s2s_solicitacoes_historico'::regclass
        AND c.contype = 'f'
        AND c.confrelid = 'public.integracao_s2s_solicitacoes'::regclass
    LOOP
      IF v_fk.confdeltype <> 'r' THEN
        EXECUTE format(
          'ALTER TABLE public.integracao_s2s_solicitacoes_historico DROP CONSTRAINT IF EXISTS %I',
          v_fk.conname
        );
      ELSE
        v_has_restrict := true;
      END IF;
    END LOOP;

    IF NOT v_has_restrict THEN
      ALTER TABLE public.integracao_s2s_solicitacoes_historico
        ADD CONSTRAINT fk_s2s_solic_hist_solicitacao
        FOREIGN KEY (solicitacao_id)
        REFERENCES public.integracao_s2s_solicitacoes(id)
        ON DELETE RESTRICT;
    END IF;
  END IF;
END
$$;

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
  REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public.integracao_s2s_solicitacoes_historico FROM service_role;
  GRANT SELECT, INSERT ON TABLE public.integracao_s2s_solicitacoes_historico TO service_role;
END
$$;

-- Trigger de imutabilidade real (append-only): bloqueia UPDATE, DELETE e TRUNCATE mesmo para service_role/owner
CREATE OR REPLACE FUNCTION public.trg_s2s_solicitacoes_historico_imutavel()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'IMMUTABLE_AUDIT_LOG: public.integracao_s2s_solicitacoes_historico é append-only; % é proibido.', TG_OP
    USING ERRCODE = '42501';
END;
$$;

REVOKE ALL ON FUNCTION public.trg_s2s_solicitacoes_historico_imutavel() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_s2s_solic_hist_no_update_delete ON public.integracao_s2s_solicitacoes_historico;
CREATE TRIGGER trg_s2s_solic_hist_no_update_delete
  BEFORE UPDATE OR DELETE ON public.integracao_s2s_solicitacoes_historico
  FOR EACH ROW EXECUTE FUNCTION public.trg_s2s_solicitacoes_historico_imutavel();

DROP TRIGGER IF EXISTS trg_s2s_solic_hist_no_truncate ON public.integracao_s2s_solicitacoes_historico;
CREATE TRIGGER trg_s2s_solic_hist_no_truncate
  BEFORE TRUNCATE ON public.integracao_s2s_solicitacoes_historico
  FOR EACH STATEMENT EXECUTE FUNCTION public.trg_s2s_solicitacoes_historico_imutavel();

-- Backfill idempotente de eventos iniciais ('CRIADA') e finais ('APROVADA', 'REJEITADA', 'CANCELADA')
-- já persistidos em solicitações antigas, preservando integralmente linhas já gravadas no histórico.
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
  jsonb_build_object(
    'backfill', true,
    'operacao', s.operacao,
    'tipo_solicitacao', s.tipo_solicitacao,
    'entidade_tipo', s.entidade_tipo,
    'entidade_pai_id', s.entidade_pai_id,
    'registro_id', s.registro_id
  ),
  s.solicitado_em
FROM public.integracao_s2s_solicitacoes s
WHERE NOT EXISTS (
  SELECT 1
  FROM public.integracao_s2s_solicitacoes_historico h
  WHERE h.solicitacao_id = s.id
    AND h.evento = 'CRIADA'
);

INSERT INTO public.integracao_s2s_solicitacoes_historico (
  solicitacao_id, evento, status_anterior, status_novo, ator_tipo,
  sistema_origem, ator_uid, ator_login, ator_matricula, justificativa, detalhes, created_at
)
SELECT
  s.id,
  CASE s.status
    WHEN 'Aprovada' THEN 'APROVADA'
    WHEN 'Rejeitada' THEN 'REJEITADA'
    WHEN 'Cancelada' THEN 'CANCELADA'
  END,
  'Pendente',
  s.status,
  CASE WHEN s.status = 'Cancelada' THEN 's2s' ELSE 'admin' END,
  CASE WHEN s.status = 'Cancelada' THEN s.sistema_origem ELSE 'administra' END,
  CASE WHEN s.status = 'Cancelada' THEN NULL ELSE s.analisado_por_uid END,
  CASE
    WHEN s.status = 'Cancelada'
      THEN COALESCE(NULLIF(btrim(s.cancelado_por_origem), ''), s.usuario_origem)
    ELSE COALESCE(NULLIF(btrim(s.analisado_por_login), ''), s.analisado_por_uid::text, 'administra')
  END,
  CASE
    WHEN s.status = 'Cancelada' AND (s.cancelado_por_origem IS NULL OR s.cancelado_por_origem = s.matricula_origem)
      THEN s.matricula_origem
    ELSE NULL
  END,
  CASE
    WHEN s.status = 'Cancelada' THEN s.motivo_cancelamento
    ELSE s.observacao_analise
  END,
  jsonb_strip_nulls(
    jsonb_build_object(
      'backfill', true,
      'operacao', s.operacao,
      'tipo_solicitacao', s.tipo_solicitacao,
      'entidade_tipo', s.entidade_tipo,
      'entidade_pai_id', s.entidade_pai_id,
      'registro_id', s.registro_id,
      'historico_id', s.historico_id
    )
  ),
  CASE
    WHEN s.status = 'Cancelada' THEN COALESCE(s.cancelado_em, s.updated_at, s.solicitado_em)
    ELSE COALESCE(s.analisado_em, s.updated_at, s.solicitado_em)
  END
FROM public.integracao_s2s_solicitacoes s
WHERE s.status IN ('Aprovada', 'Rejeitada', 'Cancelada')
  AND NOT EXISTS (
    SELECT 1
    FROM public.integracao_s2s_solicitacoes_historico h
    WHERE h.solicitacao_id = s.id
      AND h.evento = CASE s.status
        WHEN 'Aprovada' THEN 'APROVADA'
        WHEN 'Rejeitada' THEN 'REJEITADA'
        WHEN 'Cancelada' THEN 'CANCELADA'
      END
  );

-- ----------------------------------------------------------------------------
-- 3B. RESOLUÇÃO SEGURA DE ATOR PARA TRILHA DE AUDITORIA EM CHAMADAS service_role
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._resolver_ator_auditoria()
RETURNS TABLE (
  usuario_id text,
  usuario_login text,
  usuario_nome text,
  auth_user_id uuid,
  sistema_origem text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_is_srv boolean := public._is_service_role_caller();
  v_ctx_auth_uid_raw text := NULLIF(btrim(COALESCE(current_setting('app.auth_user_id', true), '')), '');
  v_ctx_auth_uid uuid;
  v_effective_uid uuid;
  v_ctx_usuario_id text := NULLIF(btrim(COALESCE(current_setting('app.usuario_id', true), '')), '');
  v_ctx_usuario_nome text := NULLIF(btrim(COALESCE(current_setting('app.usuario_nome', true), '')), '');
  v_ctx_login text := NULLIF(btrim(COALESCE(current_setting('app.usuario_login', true), '')), '');
  v_ctx_sistema text := NULLIF(btrim(COALESCE(current_setting('app.sistema_origem', true), '')), '');
  v_jwt_email text := NULLIF(btrim(COALESCE(NULLIF(current_setting('request.jwt.claims', true), ''), '{}')::jsonb ->> 'email'), '');
  v_jwt_sistema text := NULLIF(btrim(COALESCE(NULLIF(current_setting('request.jwt.claims', true), ''), '{}')::jsonb ->> 'sistema_origem'), '');
  v_u_id text;
  v_u_login text;
  v_u_nome text;
BEGIN
  IF v_uid IS NULL AND v_is_srv AND v_ctx_auth_uid_raw IS NOT NULL THEN
    BEGIN
      v_ctx_auth_uid := v_ctx_auth_uid_raw::uuid;
    EXCEPTION WHEN OTHERS THEN
      v_ctx_auth_uid := NULL;
    END;
  END IF;

  v_effective_uid := COALESCE(v_uid, v_ctx_auth_uid);

  IF v_effective_uid IS NOT NULL THEN
    SELECT u.id::text, COALESCE(NULLIF(btrim(u.login), ''), NULLIF(btrim(u.email), '')), u.nome
    INTO v_u_id, v_u_login, v_u_nome
    FROM public.usuarios u
    WHERE u.auth_user_id = v_effective_uid
    LIMIT 1;
  END IF;

  usuario_id := COALESCE(v_u_id, CASE WHEN v_is_srv THEN v_ctx_usuario_id ELSE NULL END);
  usuario_login := COALESCE(
    v_ctx_login,
    v_u_login,
    v_jwt_email,
    CASE
      WHEN v_is_srv THEN 'integracao_sistema'
      WHEN v_effective_uid IS NOT NULL THEN 'usuario_autenticado'
      ELSE 'origem_desconhecida'
    END
  );
  usuario_nome := COALESCE(v_u_nome, CASE WHEN v_is_srv THEN v_ctx_usuario_nome ELSE NULL END);
  auth_user_id := v_effective_uid;
  sistema_origem := COALESCE(
    v_ctx_sistema,
    v_jwt_sistema,
    CASE
      WHEN v_effective_uid IS NOT NULL THEN 'Administra'
      ELSE 'desconhecida'
    END
  );
  RETURN NEXT;
END;
$$;

REVOKE ALL ON FUNCTION public._resolver_ator_auditoria() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._resolver_ator_auditoria() TO authenticated, service_role;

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
VOLATILE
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
  v_has_status boolean := false;
  v_has_situacao boolean := false;
BEGIN
  IF v_id = '' THEN
    RETURN jsonb_build_object('has_blocking_links', false, 'total_links', 0, 'links', '[]'::jsonb);
  END IF;

  IF v_tipo = 'empreendedor' THEN
    -- 1. Barragens vinculadas por FK empreendedor_id
    IF to_regclass('public.barragens') IS NOT NULL THEN
      SELECT count(*)::int, COALESCE(jsonb_agg(b.id::text ORDER BY b.id::text), '[]'::jsonb)
      INTO v_cnt, v_ids
      FROM public.barragens b
      WHERE b.empreendedor_id::text = v_id
        AND lower(btrim(COALESCE(b.situacao::text, 'Ativa'))) NOT IN ('inativo', 'inativa');

      IF v_cnt > 0 THEN
        v_total := v_total + v_cnt;
        v_links := v_links || jsonb_build_array(
          jsonb_build_object('tipo', 'barragens', 'tabela', 'barragens', 'quantidade', v_cnt, 'ids', v_ids)
        );
      END IF;
    END IF;

    -- 2. Empreendimentos ativos vinculados no JSONB oficial do empreendedor
    IF to_regclass('public.empreendedores') IS NOT NULL THEN
      SELECT count(*)::int,
             COALESCE(jsonb_agg(COALESCE(NULLIF(btrim(elem ->> 'id'), ''), 'sem_id')), '[]'::jsonb)
      INTO v_cnt, v_ids
      FROM public.empreendedores e,
           LATERAL jsonb_array_elements(
             CASE WHEN jsonb_typeof(e.empreendimentos) = 'array' THEN e.empreendimentos ELSE '[]'::jsonb END
           ) AS elem
      WHERE e.id::text = v_id
        AND lower(btrim(COALESCE(elem ->> 'situacao', 'Ativo'))) NOT IN ('inativo', 'inativa');

      IF v_cnt > 0 THEN
        v_total := v_total + v_cnt;
        v_links := v_links || jsonb_build_array(
          jsonb_build_object('tipo', 'empreendimentos', 'tabela', 'empreendedores.empreendimentos', 'quantidade', v_cnt, 'ids', v_ids)
        );
      END IF;
    END IF;

    -- 3. Titularidade vigente persistida
    IF to_regclass('public.empreendedor_barragem_titularidade') IS NOT NULL THEN
      EXECUTE 'SELECT count(*)::int, COALESCE(jsonb_agg(t.barragem_id::text ORDER BY t.barragem_id::text), ''[]''::jsonb) FROM public.empreendedor_barragem_titularidade t WHERE t.empreendedor_id::text = $1 AND t.vigente IS TRUE'
      INTO v_cnt, v_ids
      USING v_id;

      IF v_cnt > 0 THEN
        v_total := v_total + v_cnt;
        v_links := v_links || jsonb_build_array(
          jsonb_build_object('tipo', 'titularidade_vigente', 'tabela', 'empreendedor_barragem_titularidade', 'quantidade', v_cnt, 'ids', v_ids)
        );
      END IF;
    END IF;

    -- 4. Solicitações de vistoria vinculadas (exclui 'cancelada' / 'Cancelada')
    IF to_regclass('public.solicitacoes_vistoria') IS NOT NULL
       AND EXISTS (
         SELECT 1 FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'solicitacoes_vistoria' AND column_name = 'id'
       )
       AND EXISTS (
         SELECT 1 FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'solicitacoes_vistoria' AND column_name = 'empreendedor_id'
       ) THEN
      SELECT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'solicitacoes_vistoria' AND column_name = 'status'
      ) INTO v_has_status;

      IF v_has_status THEN
        EXECUTE 'SELECT count(*)::int, COALESCE(jsonb_agg(sv.id::text ORDER BY sv.id::text), ''[]''::jsonb) FROM public.solicitacoes_vistoria sv WHERE sv.empreendedor_id::text = $1 AND lower(btrim(COALESCE(sv.status::text, ''''))) <> ''cancelada'''
        INTO v_cnt, v_ids
        USING v_id;
      ELSE
        EXECUTE 'SELECT count(*)::int, COALESCE(jsonb_agg(sv.id::text ORDER BY sv.id::text), ''[]''::jsonb) FROM public.solicitacoes_vistoria sv WHERE sv.empreendedor_id::text = $1'
        INTO v_cnt, v_ids
        USING v_id;
      END IF;

      IF v_cnt > 0 THEN
        v_total := v_total + v_cnt;
        v_links := v_links || jsonb_build_array(
          jsonb_build_object('tipo', 'solicitacoes_vistoria', 'tabela', 'solicitacoes_vistoria', 'quantidade', v_cnt, 'ids', v_ids)
        );
      END IF;
    END IF;

  ELSIF v_tipo = 'empreendimento' THEN
    -- Descobre barragemId persistido no item JSONB do empreendimento
    IF v_pai_id IS NOT NULL AND to_regclass('public.empreendedores') IS NOT NULL THEN
      SELECT NULLIF(btrim(COALESCE(elem ->> 'barragemId', elem ->> 'barragem_id', '')), '')
      INTO v_emp_barragem_id
      FROM public.empreendedores e,
           LATERAL jsonb_array_elements(
             CASE WHEN jsonb_typeof(e.empreendimentos) = 'array' THEN e.empreendimentos ELSE '[]'::jsonb END
           ) AS elem
      WHERE e.id::text = v_pai_id
        AND btrim(COALESCE(elem ->> 'id', '')) = v_id
      LIMIT 1;
    END IF;

    -- Barragens vinculadas por relação persistida oficial (id da barragem no item ou referência exata no campo empreendimento sob o mesmo empreendedor)
    IF to_regclass('public.barragens') IS NOT NULL THEN
      SELECT count(*)::int, COALESCE(jsonb_agg(b.id::text ORDER BY b.id::text), '[]'::jsonb)
      INTO v_cnt, v_ids
      FROM public.barragens b
      WHERE lower(btrim(COALESCE(b.situacao::text, 'Ativa'))) NOT IN ('inativo', 'inativa')
        AND (
          (v_emp_barragem_id IS NOT NULL AND b.id::text = v_emp_barragem_id)
          OR (v_pai_id IS NOT NULL AND b.empreendedor_id::text = v_pai_id AND btrim(COALESCE(b.empreendimento::text, '')) = v_id)
        );

      IF v_cnt > 0 THEN
        v_total := v_total + v_cnt;
        v_links := v_links || jsonb_build_array(
          jsonb_build_object('tipo', 'barragens', 'tabela', 'barragens', 'quantidade', v_cnt, 'ids', v_ids)
        );
      END IF;
    END IF;

  ELSIF v_tipo = 'barragem' THEN
    -- 1. Vínculos de Responsáveis Técnicos (ART/RRT)
    IF to_regclass('public.responsaveis_tecnicos_barragens') IS NOT NULL THEN
      SELECT count(*)::int, COALESCE(jsonb_agg(r.id::text ORDER BY r.id::text), '[]'::jsonb)
      INTO v_cnt, v_ids
      FROM public.responsaveis_tecnicos_barragens r
      WHERE r.barragem_id::text = v_id
        AND lower(btrim(COALESCE(r.situacao::text, 'Ativo'))) NOT IN ('inativo', 'inativa');

      IF v_cnt > 0 THEN
        v_total := v_total + v_cnt;
        v_links := v_links || jsonb_build_array(
          jsonb_build_object('tipo', 'responsaveis_tecnicos', 'tabela', 'responsaveis_tecnicos_barragens', 'quantidade', v_cnt, 'ids', v_ids)
        );
      END IF;
    END IF;

    -- 2. Titularidade vigente
    IF to_regclass('public.empreendedor_barragem_titularidade') IS NOT NULL THEN
      EXECUTE 'SELECT count(*)::int, COALESCE(jsonb_agg(t.empreendedor_id::text ORDER BY t.empreendedor_id::text), ''[]''::jsonb) FROM public.empreendedor_barragem_titularidade t WHERE t.barragem_id::text = $1 AND t.vigente IS TRUE'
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
    IF to_regclass('public.empreendedores') IS NOT NULL THEN
      SELECT count(*)::int, COALESCE(jsonb_agg(e.id::text ORDER BY e.id::text), '[]'::jsonb)
      INTO v_cnt, v_ids
      FROM public.empreendedores e,
           LATERAL jsonb_array_elements(
             CASE WHEN jsonb_typeof(e.empreendimentos) = 'array' THEN e.empreendimentos ELSE '[]'::jsonb END
           ) AS elem
      WHERE lower(btrim(COALESCE(elem ->> 'situacao', 'Ativo'))) NOT IN ('inativo', 'inativa')
        AND btrim(COALESCE(elem ->> 'barragemId', elem ->> 'barragem_id', '')) = v_id;

      IF v_cnt > 0 THEN
        v_total := v_total + v_cnt;
        v_links := v_links || jsonb_build_array(
          jsonb_build_object('tipo', 'empreendimentos', 'tabela', 'empreendedores.empreendimentos', 'quantidade', v_cnt, 'ids', v_ids)
        );
      END IF;
    END IF;

    -- 4. Solicitações de vistoria (exclui 'cancelada' / 'Cancelada')
    IF to_regclass('public.solicitacoes_vistoria') IS NOT NULL
       AND EXISTS (
         SELECT 1 FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'solicitacoes_vistoria' AND column_name = 'id'
       )
       AND EXISTS (
         SELECT 1 FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'solicitacoes_vistoria' AND column_name = 'barragem_id'
       ) THEN
      SELECT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'solicitacoes_vistoria' AND column_name = 'status'
      ) INTO v_has_status;

      IF v_has_status THEN
        EXECUTE 'SELECT count(*)::int, COALESCE(jsonb_agg(sv.id::text ORDER BY sv.id::text), ''[]''::jsonb) FROM public.solicitacoes_vistoria sv WHERE sv.barragem_id::text = $1 AND lower(btrim(COALESCE(sv.status::text, ''''))) <> ''cancelada'''
        INTO v_cnt, v_ids
        USING v_id;
      ELSE
        EXECUTE 'SELECT count(*)::int, COALESCE(jsonb_agg(sv.id::text ORDER BY sv.id::text), ''[]''::jsonb) FROM public.solicitacoes_vistoria sv WHERE sv.barragem_id::text = $1'
        INTO v_cnt, v_ids
        USING v_id;
      END IF;

      IF v_cnt > 0 THEN
        v_total := v_total + v_cnt;
        v_links := v_links || jsonb_build_array(
          jsonb_build_object('tipo', 'solicitacoes_vistoria', 'tabela', 'solicitacoes_vistoria', 'quantidade', v_cnt, 'ids', v_ids)
        );
      END IF;
    END IF;

    -- 5. Documentos vinculados em documentos_catalogo (quando tabela e coluna existirem)
    IF to_regclass('public.documentos_catalogo') IS NOT NULL
       AND EXISTS (
         SELECT 1 FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'documentos_catalogo' AND column_name = 'id'
       )
       AND EXISTS (
         SELECT 1 FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'documentos_catalogo' AND column_name = 'barragem_id'
       ) THEN
      SELECT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'documentos_catalogo' AND column_name = 'situacao'
      ) INTO v_has_situacao;

      IF v_has_situacao THEN
        EXECUTE 'SELECT count(*)::int, COALESCE(jsonb_agg(d.id::text ORDER BY d.id::text), ''[]''::jsonb) FROM public.documentos_catalogo d WHERE d.barragem_id::text = $1 AND lower(btrim(COALESCE(d.situacao::text, ''''))) <> ''cancelado'''
        INTO v_cnt, v_ids
        USING v_id;
      ELSE
        EXECUTE 'SELECT count(*)::int, COALESCE(jsonb_agg(d.id::text ORDER BY d.id::text), ''[]''::jsonb) FROM public.documentos_catalogo d WHERE d.barragem_id::text = $1'
        INTO v_cnt, v_ids
        USING v_id;
      END IF;

      IF v_cnt > 0 THEN
        v_total := v_total + v_cnt;
        v_links := v_links || jsonb_build_array(
          jsonb_build_object('tipo', 'documentos', 'tabela', 'documentos_catalogo', 'quantidade', v_cnt, 'ids', v_ids)
        );
      END IF;
    END IF;

    -- 6. Vínculos oficiais de documentos em documento_vinculos (quando tabela e colunas existirem)
    IF to_regclass('public.documento_vinculos') IS NOT NULL
       AND EXISTS (
         SELECT 1 FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'documento_vinculos' AND column_name = 'documento_id'
       )
       AND EXISTS (
         SELECT 1 FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'documento_vinculos' AND column_name = 'barragem_id'
       ) THEN
      SELECT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'documento_vinculos' AND column_name = 'conciliacao_status'
      ) INTO v_has_status;

      IF v_has_status THEN
        EXECUTE 'SELECT count(*)::int, COALESCE(jsonb_agg(dv.documento_id::text ORDER BY dv.documento_id::text), ''[]''::jsonb) FROM public.documento_vinculos dv WHERE dv.barragem_id::text = $1 AND lower(btrim(COALESCE(dv.conciliacao_status::text, ''''))) <> ''rejeitado'''
        INTO v_cnt, v_ids
        USING v_id;
      ELSE
        EXECUTE 'SELECT count(*)::int, COALESCE(jsonb_agg(dv.documento_id::text ORDER BY dv.documento_id::text), ''[]''::jsonb) FROM public.documento_vinculos dv WHERE dv.barragem_id::text = $1'
        INTO v_cnt, v_ids
        USING v_id;
      END IF;

      IF v_cnt > 0 THEN
        v_total := v_total + v_cnt;
        v_links := v_links || jsonb_build_array(
          jsonb_build_object('tipo', 'documento_vinculos', 'tabela', 'documento_vinculos', 'quantidade', v_cnt, 'ids', v_ids)
        );
      END IF;
    END IF;

  ELSIF v_tipo = 'rt' THEN
    -- Vínculos formais de RT com barragens/ARTs
    IF to_regclass('public.responsaveis_tecnicos_barragens') IS NOT NULL THEN
      SELECT count(*)::int, COALESCE(jsonb_agg(r.id::text ORDER BY r.id::text), '[]'::jsonb)
      INTO v_cnt, v_ids
      FROM public.responsaveis_tecnicos_barragens r
      WHERE r.rt_id::text = v_id
        AND lower(btrim(COALESCE(r.situacao::text, 'Ativo'))) NOT IN ('inativo', 'inativa');

      IF v_cnt > 0 THEN
        v_total := v_total + v_cnt;
        v_links := v_links || jsonb_build_array(
          jsonb_build_object('tipo', 'vinculos_rt_barragem', 'tabela', 'responsaveis_tecnicos_barragens', 'quantidade', v_cnt, 'ids', v_ids)
        );
      END IF;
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

  IF v_op NOT IN (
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
  ) THEN
    RETURN jsonb_build_object('success', false, 'http_status', 400, 'code', 'OPERATION_UNKNOWN', 'error', 'Operação desconhecida na allowlist.');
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

  IF v_modo NOT IN ('execucao_direta', 'proposta_aprovacao') THEN
    RETURN jsonb_build_object('success', false, 'http_status', 400, 'code', 'POLICY_MODE_INVALID', 'error', 'Modo de execução S2S inválido.');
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
-- 6. PROPOSTA DE ALTERAÇÃO (EMPREENDIMENTO VINCULADO, IDEMPOTÊNCIA ATÔMICA, JTI E HISTÓRICO)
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
  v_existing_solic_id uuid;
  v_sistema text := lower(btrim(COALESCE(p_sistema_origem, '')));
  v_kid text := NULLIF(btrim(COALESCE(p_kid, '')), '');
  v_op text := lower(btrim(COALESCE(p_operacao, '')));
  v_idem text := btrim(COALESCE(p_idempotency_key, ''));
  v_hash text := lower(btrim(COALESCE(p_request_hash_sha256, '')));
  v_user text := NULLIF(btrim(COALESCE(p_usuario_origem, '')), '');
  v_mat text := NULLIF(btrim(COALESCE(p_matricula_origem, '')), '');
  v_reg_id text := NULLIF(btrim(COALESCE(p_registro_id, '')), '');
  v_pai_id text := NULLIF(btrim(COALESCE(p_entidade_pai_id, '')), '');
  v_just text := NULLIF(btrim(COALESCE(p_justificativa, '')), '');
  v_tabela text;
  v_entidade_tipo text;
  v_snapshot jsonb;
  v_match_count integer := 0;
  v_dados_limpos jsonb;
  v_log_id uuid;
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

  IF v_kid IS NULL OR p_jti IS NULL OR v_idem = '' OR v_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN jsonb_build_object('success', false, 'http_status', 400, 'code', 'INVALID_PAYLOAD', 'error', 'Metadados criptográficos e chave de idempotência são obrigatórios.');
  END IF;

  IF v_user IS NULL OR v_reg_id IS NULL OR v_just IS NULL OR length(v_just) < 5 THEN
    RETURN jsonb_build_object('success', false, 'http_status', 400, 'code', 'INVALID_PAYLOAD', 'error', 'Autor de origem, identificador do registro e justificativa objetiva são obrigatórios.');
  END IF;

  IF p_dados_propostos IS NULL OR jsonb_typeof(p_dados_propostos) <> 'object' THEN
    RETURN jsonb_build_object('success', false, 'http_status', 400, 'code', 'INVALID_PAYLOAD', 'error', 'Objeto dados propostos inválido.');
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

  -- Trava determinística (sempre s2s_jti antes de s2s_idem) para serializar concorrência e evitar corrida
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('s2s_jti:' || v_sistema || ':' || p_jti::text, 0));
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('s2s_idem:' || v_sistema || ':' || v_idem, 0));

  -- Proteção contra replay de JTI na camada transacional de banco
  IF EXISTS (
    SELECT 1 FROM public.integracao_s2s_operacoes_log l
    WHERE l.sistema_origem = v_sistema
      AND l.jti = p_jti
      AND l.status_execucao IN ('em_processamento', 'sucesso')
  ) OR EXISTS (
    SELECT 1 FROM public.integracao_s2s_solicitacoes s
    WHERE s.sistema_origem = v_sistema
      AND s.jti = p_jti
  ) THEN
    RETURN jsonb_build_object('success', false, 'http_status', 401, 'code', 'JTI_REPLAY', 'error', 'Identificador de requisição (jti) já utilizado.');
  END IF;

  -- Verifica idempotência no log (inclusive se a mesma idempotencyKey foi usada por outra operação)
  SELECT * INTO v_existing_log
  FROM public.integracao_s2s_operacoes_log
  WHERE sistema_origem = v_sistema
    AND idempotency_key = v_idem
    AND status_execucao IN ('em_processamento', 'sucesso')
  ORDER BY (operacao = v_op) DESC, created_at DESC
  LIMIT 1
  FOR UPDATE;

  IF FOUND THEN
    IF v_existing_log.status_execucao = 'em_processamento' THEN
      RETURN jsonb_build_object('success', false, 'http_status', 409, 'code', 'IDEMPOTENCY_IN_PROGRESS', 'error', 'Operação idempotente ainda em processamento.');
    END IF;
    IF v_existing_log.operacao <> v_op OR v_existing_log.request_hash_sha256 <> v_hash THEN
      RETURN jsonb_build_object('success', false, 'http_status', 409, 'code', 'IDEMPOTENCY_CONFLICT', 'error', 'Chave de idempotência já utilizada com operação ou payload divergente.');
    END IF;
    RETURN v_existing_log.resultado_resumo || jsonb_build_object('idempotent_replay', true);
  END IF;

  SELECT s.id INTO v_existing_solic_id
  FROM public.integracao_s2s_solicitacoes s
  WHERE s.sistema_origem = v_sistema
    AND s.idempotency_key = v_idem
  LIMIT 1;

  IF v_existing_solic_id IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'http_status', 409, 'code', 'IDEMPOTENCY_CONFLICT', 'error', 'Chave de idempotência já associada a outra solicitação S2S.');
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
    SELECT count(*)::int, (array_agg(elem))[1]
    INTO v_match_count, v_snapshot
    FROM public.empreendedores e,
         LATERAL jsonb_array_elements(
           CASE WHEN jsonb_typeof(e.empreendimentos) = 'array' THEN e.empreendimentos ELSE '[]'::jsonb END
         ) AS elem
    WHERE e.id::text = v_pai_id
      AND btrim(COALESCE(elem ->> 'id', '')) = v_reg_id;

    IF v_match_count > 1 THEN
      RETURN jsonb_build_object('success', false, 'http_status', 409, 'code', 'AMBIGUOUS_TARGET_RECORD', 'error', 'Múltiplos empreendimentos com o mesmo identificador encontrados no empreendedor titular.');
    END IF;
  ELSE
    EXECUTE format(
      'SELECT to_jsonb(t) FROM public.%I t WHERE t.id::text = $1 FOR SHARE',
      v_tabela
    )
    INTO v_snapshot
    USING v_reg_id;
  END IF;

  IF v_snapshot IS NULL THEN
    RETURN jsonb_build_object('success', false, 'http_status', 404, 'code', 'RECORD_NOT_FOUND', 'error', 'Registro alvo não encontrado no cadastro mestre.');
  END IF;

  -- Reserva atômica em_processamento + gravação da solicitação + promoção para sucesso
  BEGIN
    INSERT INTO public.integracao_s2s_operacoes_log (
      sistema_origem, kid, jti, operacao, politica_id, modo_aplicado,
      idempotency_key, request_hash_sha256, usuario_origem, matricula_origem,
      entidade_tipo, registro_id, status_execucao, http_status, resultado_resumo
    ) VALUES (
      v_sistema, v_kid, p_jti, v_op, v_pol.id, 'proposta_aprovacao',
      v_idem, v_hash, v_user, v_mat,
      v_entidade_tipo, v_reg_id, 'em_processamento', 102, '{}'::jsonb
    )
    RETURNING id INTO v_log_id;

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
      jsonb_build_object(
        'operacao', v_op,
        'tipo_solicitacao', 'ALTERACAO',
        'entidade_tipo', v_entidade_tipo,
        'entidade_pai_id', v_pai_id,
        'tabela_nome', v_tabela,
        'registro_id', v_reg_id
      )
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

    UPDATE public.integracao_s2s_operacoes_log
    SET solicitacao_id = v_solic_id,
        status_execucao = 'sucesso',
        http_status = 202,
        resultado_resumo = v_res,
        updated_at = now()
    WHERE id = v_log_id;

    RETURN v_res;
  EXCEPTION
    WHEN unique_violation THEN
      RETURN jsonb_build_object(
        'success', false,
        'http_status', 409,
        'code', 'IDEMPOTENCY_CONFLICT',
        'error', 'Conflito concorrente de idempotência ou unicidade de requisição S2S.'
      );
  END;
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
  v_existing_solic_id uuid;
  v_sistema text := lower(btrim(COALESCE(p_sistema_origem, '')));
  v_kid text := NULLIF(btrim(COALESCE(p_kid, '')), '');
  v_op text := lower(btrim(COALESCE(p_operacao, '')));
  v_idem text := btrim(COALESCE(p_idempotency_key, ''));
  v_hash text := lower(btrim(COALESCE(p_request_hash_sha256, '')));
  v_user text := NULLIF(btrim(COALESCE(p_usuario_origem, '')), '');
  v_mat text := NULLIF(btrim(COALESCE(p_matricula_origem, '')), '');
  v_reg_id text := NULLIF(btrim(COALESCE(p_registro_id, '')), '');
  v_pai_id text := NULLIF(btrim(COALESCE(p_entidade_pai_id, '')), '');
  v_just text := NULLIF(btrim(COALESCE(p_justificativa, '')), '');
  v_tabela text;
  v_entidade_tipo text;
  v_snapshot jsonb;
  v_match_count integer := 0;
  v_vinculos jsonb;
  v_situacao text;
  v_log_id uuid;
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

  IF v_kid IS NULL OR p_jti IS NULL OR v_idem = '' OR v_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN jsonb_build_object('success', false, 'http_status', 400, 'code', 'INVALID_PAYLOAD', 'error', 'Metadados criptográficos e chave de idempotência são obrigatórios.');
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

  -- Trava determinística (sempre s2s_jti antes de s2s_idem)
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('s2s_jti:' || v_sistema || ':' || p_jti::text, 0));
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('s2s_idem:' || v_sistema || ':' || v_idem, 0));

  IF EXISTS (
    SELECT 1 FROM public.integracao_s2s_operacoes_log l
    WHERE l.sistema_origem = v_sistema
      AND l.jti = p_jti
      AND l.status_execucao IN ('em_processamento', 'sucesso')
  ) OR EXISTS (
    SELECT 1 FROM public.integracao_s2s_solicitacoes s
    WHERE s.sistema_origem = v_sistema
      AND s.jti = p_jti
  ) THEN
    RETURN jsonb_build_object('success', false, 'http_status', 401, 'code', 'JTI_REPLAY', 'error', 'Identificador de requisição (jti) já utilizado.');
  END IF;

  SELECT * INTO v_existing_log
  FROM public.integracao_s2s_operacoes_log
  WHERE sistema_origem = v_sistema
    AND idempotency_key = v_idem
    AND status_execucao IN ('em_processamento', 'sucesso')
  ORDER BY (operacao = v_op) DESC, created_at DESC
  LIMIT 1
  FOR UPDATE;

  IF FOUND THEN
    IF v_existing_log.status_execucao = 'em_processamento' THEN
      RETURN jsonb_build_object('success', false, 'http_status', 409, 'code', 'IDEMPOTENCY_IN_PROGRESS', 'error', 'Operação idempotente ainda em processamento.');
    END IF;
    IF v_existing_log.operacao <> v_op OR v_existing_log.request_hash_sha256 <> v_hash THEN
      RETURN jsonb_build_object('success', false, 'http_status', 409, 'code', 'IDEMPOTENCY_CONFLICT', 'error', 'Chave de idempotência já utilizada com operação ou payload divergente.');
    END IF;
    RETURN v_existing_log.resultado_resumo || jsonb_build_object('idempotent_replay', true);
  END IF;

  SELECT s.id INTO v_existing_solic_id
  FROM public.integracao_s2s_solicitacoes s
  WHERE s.sistema_origem = v_sistema
    AND s.idempotency_key = v_idem
  LIMIT 1;

  IF v_existing_solic_id IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'http_status', 409, 'code', 'IDEMPOTENCY_CONFLICT', 'error', 'Chave de idempotência já associada a outra solicitação S2S.');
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

  -- Trava de entidade para leitura consistente de snapshot e vínculos (ordem pai -> alvo -> titularidade)
  IF v_entidade_tipo = 'empreendimento' AND v_pai_id IS NOT NULL THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('s2s_entidade:empreendedor:' || v_pai_id, 0));
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('s2s_entidade:' || v_entidade_tipo || ':' || v_reg_id, 0));
  IF v_entidade_tipo = 'barragem' THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('titularidade:' || v_reg_id, 0));
  END IF;

  IF v_entidade_tipo = 'empreendimento' THEN
    SELECT count(*)::int, (array_agg(elem))[1]
    INTO v_match_count, v_snapshot
    FROM public.empreendedores e,
         LATERAL jsonb_array_elements(
           CASE WHEN jsonb_typeof(e.empreendimentos) = 'array' THEN e.empreendimentos ELSE '[]'::jsonb END
         ) AS elem
    WHERE e.id::text = v_pai_id
      AND btrim(COALESCE(elem ->> 'id', '')) = v_reg_id;

    IF v_match_count > 1 THEN
      RETURN jsonb_build_object('success', false, 'http_status', 409, 'code', 'AMBIGUOUS_TARGET_RECORD', 'error', 'Múltiplos empreendimentos com o mesmo identificador encontrados no empreendedor titular.');
    END IF;
  ELSE
    EXECUTE format(
      'SELECT to_jsonb(t) FROM public.%I t WHERE t.id::text = $1 FOR SHARE',
      v_tabela
    )
    INTO v_snapshot
    USING v_reg_id;
  END IF;

  IF v_snapshot IS NULL THEN
    RETURN jsonb_build_object('success', false, 'http_status', 404, 'code', 'RECORD_NOT_FOUND', 'error', 'Registro alvo não encontrado no cadastro mestre.');
  END IF;

  v_situacao := lower(btrim(COALESCE(v_snapshot ->> 'situacao', 'Ativo')));
  IF v_situacao IN ('inativo', 'inativa') THEN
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

  BEGIN
    INSERT INTO public.integracao_s2s_operacoes_log (
      sistema_origem, kid, jti, operacao, politica_id, modo_aplicado,
      idempotency_key, request_hash_sha256, usuario_origem, matricula_origem,
      entidade_tipo, registro_id, status_execucao, http_status, resultado_resumo
    ) VALUES (
      v_sistema, v_kid, p_jti, v_op, v_pol.id, 'proposta_aprovacao',
      v_idem, v_hash, v_user, v_mat,
      v_entidade_tipo, v_reg_id, 'em_processamento', 102, '{}'::jsonb
    )
    RETURNING id INTO v_log_id;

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
        'tabela_nome', v_tabela,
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

    UPDATE public.integracao_s2s_operacoes_log
    SET solicitacao_id = v_solic_id,
        status_execucao = 'sucesso',
        http_status = 202,
        resultado_resumo = v_res,
        updated_at = now()
    WHERE id = v_log_id;

    RETURN v_res;
  EXCEPTION
    WHEN unique_violation THEN
      RETURN jsonb_build_object(
        'success', false,
        'http_status', 409,
        'code', 'IDEMPOTENCY_CONFLICT',
        'error', 'Conflito concorrente de idempotência ou unicidade de requisição S2S.'
      );
  END;
END;
$$;

-- ----------------------------------------------------------------------------
-- 8. CANCELAMENTO S2S COM IDEMPOTÊNCIA ATÔMICA, PROTEÇÃO DE JTI E HISTÓRICO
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
  v_kid text := NULLIF(btrim(COALESCE(p_kid, '')), '');
  v_idem text := btrim(COALESCE(p_idempotency_key, ''));
  v_hash text := lower(btrim(COALESCE(p_request_hash_sha256, '')));
  v_user text := NULLIF(btrim(COALESCE(p_usuario_origem, '')), '');
  v_mat text := NULLIF(btrim(COALESCE(p_matricula_origem, '')), '');
  v_motivo text := NULLIF(btrim(COALESCE(p_motivo, '')), '');
  v_delegados jsonb;
  v_autorizado boolean := false;
  v_log_id uuid;
  v_res jsonb;
BEGIN
  IF v_sistema NOT IN ('notifica', 'classifica', 'fiscaliza') THEN
    RETURN jsonb_build_object('success', false, 'http_status', 403, 'code', 'SYSTEM_FORBIDDEN', 'error', 'Sistema de origem não autorizado.');
  END IF;

  IF v_kid IS NULL OR p_jti IS NULL OR v_idem = '' OR v_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN jsonb_build_object('success', false, 'http_status', 400, 'code', 'INVALID_PAYLOAD', 'error', 'Metadados criptográficos e chave de idempotência são obrigatórios.');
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

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('s2s_jti:' || v_sistema || ':' || p_jti::text, 0));
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('s2s_idem:' || v_sistema || ':' || v_idem, 0));

  IF EXISTS (
    SELECT 1 FROM public.integracao_s2s_operacoes_log l
    WHERE l.sistema_origem = v_sistema
      AND l.jti = p_jti
      AND l.status_execucao IN ('em_processamento', 'sucesso')
  ) OR EXISTS (
    SELECT 1 FROM public.integracao_s2s_solicitacoes s
    WHERE s.sistema_origem = v_sistema
      AND s.jti = p_jti
  ) THEN
    RETURN jsonb_build_object('success', false, 'http_status', 401, 'code', 'JTI_REPLAY', 'error', 'Identificador de requisição (jti) já utilizado.');
  END IF;

  SELECT * INTO v_existing_log
  FROM public.integracao_s2s_operacoes_log
  WHERE sistema_origem = v_sistema
    AND idempotency_key = v_idem
    AND status_execucao IN ('em_processamento', 'sucesso')
  ORDER BY (operacao = 'cancelar_solicitacao_pendente') DESC, created_at DESC
  LIMIT 1
  FOR UPDATE;

  IF FOUND THEN
    IF v_existing_log.status_execucao = 'em_processamento' THEN
      RETURN jsonb_build_object('success', false, 'http_status', 409, 'code', 'IDEMPOTENCY_IN_PROGRESS', 'error', 'Operação idempotente ainda em processamento.');
    END IF;
    IF v_existing_log.operacao <> 'cancelar_solicitacao_pendente' OR v_existing_log.request_hash_sha256 <> v_hash THEN
      RETURN jsonb_build_object('success', false, 'http_status', 409, 'code', 'IDEMPOTENCY_CONFLICT', 'error', 'Chave de idempotência já utilizada com operação ou payload divergente.');
    END IF;
    RETURN v_existing_log.resultado_resumo || jsonb_build_object('idempotent_replay', true);
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.integracao_s2s_solicitacoes s
    WHERE s.sistema_origem = v_sistema
      AND s.idempotency_key = v_idem
  ) THEN
    RETURN jsonb_build_object('success', false, 'http_status', 409, 'code', 'IDEMPOTENCY_CONFLICT', 'error', 'Chave de idempotência já associada a outra solicitação S2S.');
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

  BEGIN
    INSERT INTO public.integracao_s2s_operacoes_log (
      sistema_origem, kid, jti, operacao, politica_id, modo_aplicado,
      idempotency_key, request_hash_sha256, usuario_origem, matricula_origem,
      entidade_tipo, registro_id, solicitacao_id, status_execucao, http_status, resultado_resumo
    ) VALUES (
      v_sistema, v_kid, p_jti, 'cancelar_solicitacao_pendente', v_pol.id, 'execucao_direta',
      v_idem, v_hash, v_user, v_mat,
      v_solic.entidade_tipo, v_solic.registro_id, p_solicitacao_id, 'em_processamento', 102, '{}'::jsonb
    )
    RETURNING id INTO v_log_id;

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
      jsonb_build_object(
        'operacao', v_solic.operacao,
        'tipo_solicitacao', v_solic.tipo_solicitacao,
        'entidade_tipo', v_solic.entidade_tipo,
        'entidade_pai_id', v_solic.entidade_pai_id,
        'registro_id', v_solic.registro_id
      )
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

    UPDATE public.integracao_s2s_operacoes_log
    SET status_execucao = 'sucesso',
        http_status = 200,
        resultado_resumo = v_res,
        updated_at = now()
    WHERE id = v_log_id;

    RETURN v_res;
  EXCEPTION
    WHEN unique_violation THEN
      RETURN jsonb_build_object(
        'success', false,
        'http_status', 409,
        'code', 'IDEMPOTENCY_CONFLICT',
        'error', 'Conflito concorrente de idempotência ou unicidade de requisição S2S.'
      );
  END;
END;
$$;

-- ----------------------------------------------------------------------------
-- 9. DECISÃO ADMINISTRATIVA ATUALIZADA (CONCORRÊNCIA, JSONB EXATO, AUDITORIA E HISTÓRICO)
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
  v_adm_nome text;
  v_adm_matricula text;
  v_solic public.integracao_s2s_solicitacoes%ROWTYPE;
  v_decisao text := lower(btrim(COALESCE(p_decisao, '')));
  v_obs text := NULLIF(btrim(COALESCE(p_observacao, '')), '');
  v_dados_limpos jsonb;
  v_emp_patch jsonb;
  v_col_list text;
  v_set_parts text[] := ARRAY[]::text[];
  v_row_count integer := 0;
  v_hist_id_text text;
  v_hist_id uuid;
  v_motivo text;
  v_vinculos jsonb;
  v_inativo_val text;
  v_current_empreendimentos jsonb;
  v_updated_empreendimentos jsonb;
  v_target_elem jsonb;
  v_match_count integer := 0;
  v_target_situacao text;
  v_before_row jsonb;
  v_after_row jsonb;
  v_diff_campos jsonb := '{}'::jsonb;
  v_k text;
BEGIN
  SELECT * INTO v_adm FROM public._validar_admin_ativo_s2s(p_admin_auth_user_id) LIMIT 1;

  SELECT
    NULLIF(btrim(u.nome), ''),
    NULLIF(btrim(u.matricula), '')
  INTO v_adm_nome, v_adm_matricula
  FROM public.usuarios u
  WHERE u.auth_user_id = p_admin_auth_user_id
  LIMIT 1;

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
      sistema_origem, ator_uid, ator_login, ator_matricula, justificativa, detalhes
    )
    VALUES (
      p_solicitacao_id, 'REJEITADA', 'Pendente', 'Rejeitada', 'admin',
      'administra', p_admin_auth_user_id, v_adm.usuario_login, v_adm_matricula, v_obs,
      jsonb_build_object(
        'operacao', v_solic.operacao,
        'tipo_solicitacao', v_solic.tipo_solicitacao,
        'entidade_tipo', v_solic.entidade_tipo,
        'entidade_pai_id', v_solic.entidade_pai_id,
        'tabela_nome', v_solic.tabela_nome,
        'registro_id', v_solic.registro_id,
        'solicitante_origem', jsonb_build_object(
          'sistema', v_solic.sistema_origem,
          'usuario', v_solic.usuario_origem,
          'matricula', v_solic.matricula_origem
        )
      )
    );

    RETURN jsonb_build_object(
      'success', true,
      'solicitacao_id', p_solicitacao_id,
      'status', 'Rejeitada',
      'analisado_por_login', v_adm.usuario_login
    );
  END IF;

  IF v_solic.tabela_nome NOT IN ('empreendedores', 'barragens', 'rts') THEN
    RETURN jsonb_build_object('success', false, 'http_status', 422, 'code', 'INVALID_TARGET_TABLE', 'error', 'Tabela alvo da solicitação inválida.');
  END IF;

  -- Trava determinística sobre a entidade alvo (e pai/titularidade quando aplicável) antes de validar vínculos e aplicar alteração
  IF v_solic.entidade_tipo = 'empreendimento' AND v_solic.entidade_pai_id IS NOT NULL THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('s2s_entidade:empreendedor:' || v_solic.entidade_pai_id, 0));
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('s2s_entidade:' || v_solic.entidade_tipo || ':' || v_solic.registro_id, 0));
  IF v_solic.entidade_tipo = 'barragem' THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('titularidade:' || v_solic.registro_id, 0));
  END IF;

  -- Trava a linha alvo no banco mestre (FOR UPDATE) e valida existência / elemento JSONB antes de prosseguir
  IF v_solic.entidade_tipo = 'empreendimento' THEN
    IF NULLIF(btrim(COALESCE(v_solic.entidade_pai_id, '')), '') IS NULL THEN
      RETURN jsonb_build_object('success', false, 'http_status', 422, 'code', 'INVALID_PAYLOAD', 'error', 'Solicitação de empreendimento sem entidadePaiId.');
    END IF;

    SELECT to_jsonb(e), e.empreendimentos
    INTO v_before_row, v_current_empreendimentos
    FROM public.empreendedores e
    WHERE e.id::text = v_solic.entidade_pai_id
    FOR UPDATE;

    IF v_before_row IS NULL THEN
      RETURN jsonb_build_object('success', false, 'http_status', 404, 'code', 'RECORD_NOT_FOUND', 'error', 'Empreendedor titular não encontrado no cadastro mestre.');
    END IF;

    IF jsonb_typeof(v_current_empreendimentos) = 'array' THEN
      SELECT count(*)::int, (array_agg(elem))[1]
      INTO v_match_count, v_target_elem
      FROM jsonb_array_elements(v_current_empreendimentos) AS elem
      WHERE btrim(COALESCE(elem ->> 'id', '')) = v_solic.registro_id;
    ELSE
      v_match_count := 0;
      v_target_elem := NULL;
    END IF;

    IF v_match_count = 0 THEN
      RETURN jsonb_build_object('success', false, 'http_status', 404, 'code', 'RECORD_NOT_FOUND', 'error', 'Empreendimento alvo não encontrado na lista oficial do empreendedor titular.');
    END IF;

    IF v_match_count > 1 THEN
      RETURN jsonb_build_object('success', false, 'http_status', 409, 'code', 'AMBIGUOUS_TARGET_RECORD', 'error', 'Conflito de integridade: múltiplos empreendimentos com o mesmo ID encontrados no empreendedor titular.');
    END IF;

    v_target_situacao := lower(btrim(COALESCE(v_target_elem ->> 'situacao', 'Ativo')));
  ELSE
    EXECUTE format(
      'SELECT to_jsonb(t) FROM public.%I t WHERE t.id::text = $1 FOR UPDATE',
      v_solic.tabela_nome
    )
    INTO v_before_row
    USING v_solic.registro_id;

    IF v_before_row IS NULL THEN
      RETURN jsonb_build_object('success', false, 'http_status', 404, 'code', 'RECORD_NOT_FOUND', 'error', 'Registro alvo não encontrado no cadastro mestre.');
    END IF;

    v_target_situacao := lower(btrim(COALESCE(v_before_row ->> 'situacao', 'Ativo')));
  END IF;

  v_motivo := format(
    'Solicitação S2S (%s | solicitante: %s%s) aprovada por %s — %s',
    v_solic.sistema_origem,
    v_solic.usuario_origem,
    COALESCE(' [' || v_solic.matricula_origem || ']', ''),
    v_adm.usuario_login,
    v_obs
  );

  -- Fluxo de EXCLUSÃO / INATIVAÇÃO CONTROLADA
  IF v_solic.tipo_solicitacao = 'EXCLUSAO' OR v_solic.operacao LIKE 'propor_exclusao_%' THEN
    IF v_target_situacao IN ('inativo', 'inativa') THEN
      RETURN jsonb_build_object('success', false, 'http_status', 409, 'code', 'ALREADY_INACTIVE', 'error', 'Registro alvo já se encontra inativo no cadastro mestre.');
    END IF;

    -- Bloqueia linhas de relacionamento oficiais existentes durante a re-verificação
    IF v_solic.entidade_tipo = 'barragem' THEN
      IF to_regclass('public.responsaveis_tecnicos_barragens') IS NOT NULL THEN
        PERFORM 1 FROM public.responsaveis_tecnicos_barragens r WHERE r.barragem_id::text = v_solic.registro_id FOR SHARE;
      END IF;
      IF to_regclass('public.empreendedor_barragem_titularidade') IS NOT NULL THEN
        EXECUTE 'SELECT 1 FROM public.empreendedor_barragem_titularidade t WHERE t.barragem_id::text = $1 AND t.vigente IS TRUE FOR SHARE'
        USING v_solic.registro_id;
      END IF;
    ELSIF v_solic.entidade_tipo = 'rt' THEN
      IF to_regclass('public.responsaveis_tecnicos_barragens') IS NOT NULL THEN
        PERFORM 1 FROM public.responsaveis_tecnicos_barragens r WHERE r.rt_id::text = v_solic.registro_id FOR SHARE;
      END IF;
    ELSIF v_solic.entidade_tipo = 'empreendedor' THEN
      IF to_regclass('public.barragens') IS NOT NULL THEN
        PERFORM 1 FROM public.barragens b WHERE b.empreendedor_id::text = v_solic.registro_id FOR SHARE;
      END IF;
      IF to_regclass('public.empreendedor_barragem_titularidade') IS NOT NULL THEN
        EXECUTE 'SELECT 1 FROM public.empreendedor_barragem_titularidade t WHERE t.empreendedor_id::text = $1 AND t.vigente IS TRUE FOR SHARE'
        USING v_solic.registro_id;
      END IF;
    END IF;

    -- Re-verifica vínculos bloqueantes sob bloqueio ativo (nenhuma mudança pode furar a decisão)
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

    IF v_solic.entidade_tipo = 'empreendimento' THEN
      SELECT jsonb_agg(
        CASE
          WHEN btrim(COALESCE(arr.elem ->> 'id', '')) = v_solic.registro_id
            THEN arr.elem || jsonb_build_object('situacao', 'Inativo', 'updatedAt', now()::text)
          ELSE arr.elem
        END
        ORDER BY arr.ord
      )
      INTO v_updated_empreendimentos
      FROM jsonb_array_elements(v_current_empreendimentos) WITH ORDINALITY AS arr(elem, ord);

      IF v_updated_empreendimentos IS NULL OR v_updated_empreendimentos IS NOT DISTINCT FROM v_current_empreendimentos THEN
        RETURN jsonb_build_object('success', false, 'http_status', 409, 'code', 'TARGET_UPDATE_NO_EFFECT', 'error', 'Falha ao localizar e atualizar o empreendimento alvo na lista oficial.');
      END IF;

      -- Configura contexto completo da trilha de auditoria com identidade real do Administrador decisor e origem S2S
      PERFORM set_config('app.sistema_origem', v_solic.sistema_origem, true);
      PERFORM set_config('app.auth_user_id', p_admin_auth_user_id::text, true);
      PERFORM set_config('app.usuario_id', COALESCE(v_adm.usuario_id, ''), true);
      PERFORM set_config('app.usuario_nome', COALESCE(v_adm_nome, ''), true);
      PERFORM set_config('app.usuario_login', v_adm.usuario_login, true);
      PERFORM set_config('app.motivo_alteracao', v_motivo, true);
      PERFORM set_config('app.solicitacao_externa_id', p_solicitacao_id::text, true);
      PERFORM set_config('app.ultimo_historico_id', '', true);

      UPDATE public.empreendedores
      SET empreendimentos = v_updated_empreendimentos,
          updated_at = now(),
          updated_by = p_admin_auth_user_id::text
      WHERE id::text = v_solic.entidade_pai_id
      RETURNING to_jsonb(empreendedores.*) INTO v_after_row;

      GET DIAGNOSTICS v_row_count = ROW_COUNT;
    ELSE
      v_inativo_val := CASE WHEN v_solic.tabela_nome = 'barragens' THEN 'Inativa' ELSE 'Inativo' END;

      PERFORM set_config('app.sistema_origem', v_solic.sistema_origem, true);
      PERFORM set_config('app.auth_user_id', p_admin_auth_user_id::text, true);
      PERFORM set_config('app.usuario_id', COALESCE(v_adm.usuario_id, ''), true);
      PERFORM set_config('app.usuario_nome', COALESCE(v_adm_nome, ''), true);
      PERFORM set_config('app.usuario_login', v_adm.usuario_login, true);
      PERFORM set_config('app.motivo_alteracao', v_motivo, true);
      PERFORM set_config('app.solicitacao_externa_id', p_solicitacao_id::text, true);
      PERFORM set_config('app.ultimo_historico_id', '', true);

      EXECUTE format(
        'UPDATE public.%I AS t SET situacao = $1, updated_at = now(), updated_by = $2 WHERE t.id::text = $3 RETURNING to_jsonb(t.*)',
        v_solic.tabela_nome
      )
      INTO v_after_row
      USING v_inativo_val, p_admin_auth_user_id::text, v_solic.registro_id;

      GET DIAGNOSTICS v_row_count = ROW_COUNT;
    END IF;

    IF v_row_count <> 1 THEN
      RAISE EXCEPTION 'TARGET_NOT_FOUND: Registro alvo não encontrado ao aplicar inativação controlada.';
    END IF;

  ELSE
    -- Fluxo de ALTERAÇÃO (valida payload ANTES de configurar GUCs ou mutar)
    IF v_solic.entidade_tipo = 'empreendimento' THEN
      SELECT jsonb_strip_nulls(
        jsonb_build_object(
          'nome', CASE WHEN v_solic.dados_propostos ? 'nome' THEN to_jsonb(v_solic.dados_propostos ->> 'nome') ELSE NULL END,
          'tipo', CASE WHEN v_solic.dados_propostos ? 'tipo' THEN to_jsonb(v_solic.dados_propostos ->> 'tipo') ELSE NULL END,
          'car', CASE WHEN v_solic.dados_propostos ? 'car' THEN to_jsonb(v_solic.dados_propostos ->> 'car') ELSE NULL END,
          'uf', CASE WHEN v_solic.dados_propostos ? 'uf' THEN to_jsonb(v_solic.dados_propostos ->> 'uf') ELSE NULL END,
          'municipio', CASE WHEN v_solic.dados_propostos ? 'municipio' THEN to_jsonb(v_solic.dados_propostos ->> 'municipio') ELSE NULL END,
          'municipioIbge', CASE WHEN v_solic.dados_propostos ? 'municipio_ibge' THEN to_jsonb(v_solic.dados_propostos ->> 'municipio_ibge') WHEN v_solic.dados_propostos ? 'municipioIbge' THEN to_jsonb(v_solic.dados_propostos ->> 'municipioIbge') ELSE NULL END,
          'barragemId', CASE WHEN v_solic.dados_propostos ? 'barragem_id' THEN to_jsonb(v_solic.dados_propostos ->> 'barragem_id') WHEN v_solic.dados_propostos ? 'barragemId' THEN to_jsonb(v_solic.dados_propostos ->> 'barragemId') ELSE NULL END
        )
      )
      INTO v_emp_patch;

      IF v_emp_patch IS NULL OR v_emp_patch = '{}'::jsonb THEN
        RETURN jsonb_build_object('success', false, 'http_status', 422, 'code', 'EMPTY_CHANGESET', 'error', 'Solicitação de empreendimento não contém campos válidos para aplicação.');
      END IF;

      SELECT jsonb_agg(
        CASE
          WHEN btrim(COALESCE(arr.elem ->> 'id', '')) = v_solic.registro_id
            THEN (arr.elem || v_emp_patch) || jsonb_build_object('updatedAt', now()::text)
          ELSE arr.elem
        END
        ORDER BY arr.ord
      )
      INTO v_updated_empreendimentos
      FROM jsonb_array_elements(v_current_empreendimentos) WITH ORDINALITY AS arr(elem, ord);

      IF v_updated_empreendimentos IS NULL OR v_updated_empreendimentos IS NOT DISTINCT FROM v_current_empreendimentos THEN
        RETURN jsonb_build_object('success', false, 'http_status', 409, 'code', 'TARGET_UPDATE_NO_EFFECT', 'error', 'Falha ao localizar e atualizar o empreendimento alvo na lista oficial.');
      END IF;

      PERFORM set_config('app.sistema_origem', v_solic.sistema_origem, true);
      PERFORM set_config('app.auth_user_id', p_admin_auth_user_id::text, true);
      PERFORM set_config('app.usuario_id', COALESCE(v_adm.usuario_id, ''), true);
      PERFORM set_config('app.usuario_nome', COALESCE(v_adm_nome, ''), true);
      PERFORM set_config('app.usuario_login', v_adm.usuario_login, true);
      PERFORM set_config('app.motivo_alteracao', v_motivo, true);
      PERFORM set_config('app.solicitacao_externa_id', p_solicitacao_id::text, true);
      PERFORM set_config('app.ultimo_historico_id', '', true);

      UPDATE public.empreendedores
      SET empreendimentos = v_updated_empreendimentos,
          updated_at = now(),
          updated_by = p_admin_auth_user_id::text
      WHERE id::text = v_solic.entidade_pai_id
      RETURNING to_jsonb(empreendedores.*) INTO v_after_row;

      GET DIAGNOSTICS v_row_count = ROW_COUNT;
      IF v_row_count <> 1 THEN
        RAISE EXCEPTION 'TARGET_NOT_FOUND: Registro alvo não encontrado ao aplicar alteração.';
      END IF;
    ELSE
      v_dados_limpos := public._sanitizar_jsonb_para_tabela(
        v_solic.tabela_nome,
        v_solic.dados_propostos,
        ARRAY['id', 'created_at', 'created_by', 'updated_at', 'updated_by', 'situacao', 'empreendimentos']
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
        AND c.column_name NOT IN ('id', 'created_at', 'created_by', 'updated_at', 'updated_by', 'situacao', 'empreendimentos')
        AND v_dados_limpos ? c.column_name;

      IF v_col_list IS NULL THEN
        RETURN jsonb_build_object('success', false, 'http_status', 422, 'code', 'EMPTY_CHANGESET', 'error', 'Nenhuma coluna elegível para alteração.');
      END IF;

      v_set_parts := array_append(v_set_parts, v_col_list);
      v_set_parts := array_append(v_set_parts, 'updated_at = now()');
      v_set_parts := array_append(v_set_parts, format('updated_by = %L', p_admin_auth_user_id::text));

      PERFORM set_config('app.sistema_origem', v_solic.sistema_origem, true);
      PERFORM set_config('app.auth_user_id', p_admin_auth_user_id::text, true);
      PERFORM set_config('app.usuario_id', COALESCE(v_adm.usuario_id, ''), true);
      PERFORM set_config('app.usuario_nome', COALESCE(v_adm_nome, ''), true);
      PERFORM set_config('app.usuario_login', v_adm.usuario_login, true);
      PERFORM set_config('app.motivo_alteracao', v_motivo, true);
      PERFORM set_config('app.solicitacao_externa_id', p_solicitacao_id::text, true);
      PERFORM set_config('app.ultimo_historico_id', '', true);

      EXECUTE format(
        'UPDATE public.%I AS t SET %s FROM jsonb_populate_record(NULL::public.%I, $1) AS rec WHERE t.id::text = $2 RETURNING to_jsonb(t.*)',
        v_solic.tabela_nome,
        array_to_string(v_set_parts, ', '),
        v_solic.tabela_nome
      )
      INTO v_after_row
      USING v_dados_limpos, v_solic.registro_id;

      GET DIAGNOSTICS v_row_count = ROW_COUNT;
      IF v_row_count <> 1 THEN
        RAISE EXCEPTION 'TARGET_NOT_FOUND: Registro alvo não encontrado ao aplicar alteração.';
      END IF;
    END IF;
  END IF;

  v_hist_id_text := NULLIF(current_setting('app.ultimo_historico_id', true), '');
  IF v_hist_id_text IS NOT NULL THEN
    v_hist_id := v_hist_id_text::uuid;
  END IF;

  -- Fallback defensivo: garante trilha completa em historico_alteracoes_dados com identidade do Admin decisor
  -- caso o trigger não esteja instalado ou a alteração tenha resultado em delta vazio de colunas.
  IF v_hist_id IS NULL AND to_regclass('public.historico_alteracoes_dados') IS NOT NULL THEN
    FOR v_k IN
      SELECT DISTINCT k
      FROM (
        SELECT jsonb_object_keys(COALESCE(v_before_row, '{}'::jsonb)) AS k
        UNION
        SELECT jsonb_object_keys(COALESCE(v_after_row, '{}'::jsonb)) AS k
      ) keys
    LOOP
      IF v_k IN ('updated_at', 'updated_by') THEN
        CONTINUE;
      END IF;
      IF (v_before_row -> v_k) IS DISTINCT FROM (v_after_row -> v_k) THEN
        v_diff_campos := v_diff_campos || jsonb_build_object(
          v_k,
          jsonb_build_object(
            'antes', COALESCE(v_before_row -> v_k, 'null'::jsonb),
            'depois', COALESCE(v_after_row -> v_k, 'null'::jsonb)
          )
        );
      END IF;
    END LOOP;

    INSERT INTO public.historico_alteracoes_dados (
      tabela_nome,
      registro_id,
      operacao,
      usuario_id,
      usuario_login,
      usuario_nome,
      auth_user_id,
      sistema_origem,
      alterado_em,
      campos_alterados,
      dados_anteriores,
      dados_novos,
      motivo,
      solicitacao_externa_id
    )
    VALUES (
      v_solic.tabela_nome,
      CASE
        WHEN v_solic.entidade_tipo = 'empreendimento' AND v_solic.entidade_pai_id IS NOT NULL
          THEN v_solic.entidade_pai_id
        ELSE v_solic.registro_id
      END,
      'UPDATE',
      v_adm.usuario_id,
      v_adm.usuario_login,
      v_adm_nome,
      p_admin_auth_user_id,
      v_solic.sistema_origem,
      now(),
      v_diff_campos,
      v_before_row,
      v_after_row,
      v_motivo,
      p_solicitacao_id
    )
    RETURNING id INTO v_hist_id;
  END IF;

  -- Limpa GUCs transitórias da transação
  PERFORM set_config('app.sistema_origem', '', true);
  PERFORM set_config('app.auth_user_id', '', true);
  PERFORM set_config('app.usuario_id', '', true);
  PERFORM set_config('app.usuario_nome', '', true);
  PERFORM set_config('app.usuario_login', '', true);
  PERFORM set_config('app.motivo_alteracao', '', true);
  PERFORM set_config('app.solicitacao_externa_id', '', true);
  PERFORM set_config('app.ultimo_historico_id', '', true);

  UPDATE public.integracao_s2s_solicitacoes
  SET status = 'Aprovada',
      vinculos_verificados = CASE
        WHEN v_solic.tipo_solicitacao = 'EXCLUSAO' OR v_solic.operacao LIKE 'propor_exclusao_%'
          THEN COALESCE(v_vinculos, vinculos_verificados)
        ELSE vinculos_verificados
      END,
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
    sistema_origem, ator_uid, ator_login, ator_matricula, justificativa, detalhes
  )
  VALUES (
    p_solicitacao_id, 'APROVADA', 'Pendente', 'Aprovada', 'admin',
    'administra', p_admin_auth_user_id, v_adm.usuario_login, v_adm_matricula, v_obs,
    jsonb_strip_nulls(
      jsonb_build_object(
        'acao_aplicada', CASE
          WHEN v_solic.tipo_solicitacao = 'EXCLUSAO' OR v_solic.operacao LIKE 'propor_exclusao_%'
            THEN 'inativacao_controlada'
          ELSE 'alteracao_aprovada'
        END,
        'operacao', v_solic.operacao,
        'tipo_solicitacao', v_solic.tipo_solicitacao,
        'entidade_tipo', v_solic.entidade_tipo,
        'entidade_pai_id', v_solic.entidade_pai_id,
        'tabela_nome', v_solic.tabela_nome,
        'registro_id', v_solic.registro_id,
        'historico_id', v_hist_id,
        'vinculos_verificados', CASE
          WHEN v_solic.tipo_solicitacao = 'EXCLUSAO' OR v_solic.operacao LIKE 'propor_exclusao_%'
            THEN v_vinculos
          ELSE NULL
        END,
        'solicitante_origem', jsonb_build_object(
          'sistema', v_solic.sistema_origem,
          'usuario', v_solic.usuario_origem,
          'matricula', v_solic.matricula_origem
        )
      )
    )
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
