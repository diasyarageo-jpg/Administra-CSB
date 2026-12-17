#!/usr/bin/env bash
# ==============================================================================
# TESTES REAIS DE CONCORRÊNCIA MULTI-SESSÃO EM POSTGRESQL
# Migration alvo: supabase/migrations/20261211_notifica_s2s_consultas_e_solicitacoes.sql
#
# ATENÇÃO CRÍTICA:
#   - EXECUTAR EXCLUSIVAMENTE EM PROJETO SUPABASE DESCARTÁVEL E ELIMINAR O
#     PROJETO APÓS OS TESTES.
#   - NUNCA EXECUTAR EM PRODUÇÃO NEM EM STAGING COMPARTILHADO.
#   - Este script executa transações reais com COMMIT e deixa os registros
#     sintéticos do teste persistirem no projeto descartável (incluindo
#     cadastros sintéticos, vínculos, solicitações e eventos append-only em
#     `integracao_s2s_solicitacoes`, `integracao_s2s_solicitacoes_historico` e
#     `historico_alteracoes_dados`). Ele NÃO tenta apagar linhas do histórico
#     ou solicitações referenciadas e NÃO desativa nem contorna triggers de
#     imutabilidade (`IMMUTABLE_AUDIT_LOG` / `ON DELETE RESTRICT`).
#   - Ao final, apenas remove arquivos temporários locais, restaura as
#     políticas alteradas em `integracao_s2s_politicas` e exibe a contagem e
#     os identificadores (`RUN_TAG`) dos registros sintéticos remanescentes.
#   - Exige `psql`, `DATABASE_URL` (não exibida em logs) e confirmação explícita:
#       DISPOSABLE_SUPABASE_CONFIRM=CONFIRMO_PROJETO_SUPABASE_DESCARTAVEL
# ==============================================================================

set -euo pipefail

# ------------------------------------------------------------------------------
# 0. TRAVAS DE PROTEÇÃO ANTES DE QUALQUER CONEXÃO DE ESCRITA
# ------------------------------------------------------------------------------
if [[ -z "${DATABASE_URL:-}" ]]; then
  echo "BLOQUEADO: Defina DATABASE_URL apontando exclusivamente para um projeto Supabase descartável." >&2
  exit 1
fi
if ! command -v psql >/dev/null 2>&1; then
  echo "BLOQUEADO: Cliente psql não encontrado no PATH." >&2
  exit 1
fi

for env_var in NODE_ENV APP_ENV VERCEL_ENV SUPABASE_ENV ENVIRONMENT; do
  env_val="${!env_var:-}"
  if [[ -n "$env_val" ]] && printf '%s' "$env_val" | grep -qiE '(prod|production|prd|live|shared|compartilhad|staging|homolog|hml)'; then
    echo "BLOQUEADO: Variável ${env_var} indica ambiente não descartável (${env_val}). Execução abortada antes de qualquer escrita." >&2
    exit 1
  fi
done

# Inspeção estritamente em memória do alvo sem registrar nem exibir DATABASE_URL ou credenciais
_url_target="${DATABASE_URL##*@}"
if printf '%s' "$_url_target" | grep -qiE '(^|[._:/-])(prod|production|prd|live|shared|staging|homolog|hml)([._:/?-]|$)'; then
  unset _url_target
  echo "BLOQUEADO: O destino configurado em DATABASE_URL aparenta ser produção ou ambiente não descartável (staging/compartilhado). Execução abortada antes de qualquer escrita." >&2
  exit 1
fi
unset _url_target

if [[ "${DISPOSABLE_SUPABASE_CONFIRM:-}" != "CONFIRMO_PROJETO_SUPABASE_DESCARTAVEL" ]]; then
  cat >&2 <<'EOF'
BLOQUEADO: Este teste executa COMMITs reais e grava registros persistentes (append-only)
em integracao_s2s_solicitacoes e integracao_s2s_solicitacoes_historico que NÃO podem
ser removidos com segurança (ON DELETE RESTRICT + IMMUTABLE_AUDIT_LOG).

Por segurança, ele é PROIBIDO em produção ou em staging compartilhado.
Para executar exclusivamente em um projeto Supabase descartável (que deverá ser
eliminado após os testes), defina explicitamente:
  export DISPOSABLE_SUPABASE_CONFIRM=CONFIRMO_PROJETO_SUPABASE_DESCARTAVEL
EOF
  exit 1
fi

# Pré-checagem somente leitura antes de qualquer escrita no banco
_precheck=$(psql "$DATABASE_URL" -At -v ON_ERROR_STOP=1 -c "SELECT current_database() || '|' || pg_is_in_recovery()::text;") || {
  echo "BLOQUEADO: Falha na pré-checagem somente leitura do PostgreSQL antes de qualquer escrita." >&2
  exit 1
}
IFS='|' read -r _db_name _is_replica <<<"$_precheck"
if [[ "$_is_replica" == "t" || "$_is_replica" == "true" ]]; then
  echo "BLOQUEADO: O banco alvo está em modo réplica somente leitura. Execução abortada antes de qualquer escrita." >&2
  exit 1
fi
if printf '%s' "$_db_name" | grep -qiE '(^|[._-])(prod|production|prd|live|shared|staging|homolog|hml)([._-]|$)'; then
  echo "BLOQUEADO: Nome do banco (${_db_name}) indica ambiente não descartável. Execução abortada antes de qualquer escrita." >&2
  exit 1
fi
unset _precheck _db_name _is_replica

RUN_TAG="conc_$(date -u +%Y%m%dT%H%M%SZ)_$$"
ADMIN_AUTH_UID=""
ADMIN_LOGIN="admin_conc_test"
POL_EXCL_EMP_B64=""
POL_EXCL_BAR_B64=""
POL_ALT_RT_B64=""
POL_EXCL_EMP_TOUCHED=0
POL_EXCL_BAR_TOUCHED=0
POL_ALT_RT_TOUCHED=0
POL_EXCL_EMP_OUTCOME="não alterada"
POL_EXCL_BAR_OUTCOME="não alterada"
POL_ALT_RT_OUTCOME="não alterada"

EMP_ID="${RUN_TAG}_emp"
EMP_ID_TIT="${RUN_TAG}_emp_tit"
EMP_JSONB_1="${RUN_TAG}_emp_jsonb_1"
EMP_JSONB_2="${RUN_TAG}_emp_jsonb_2"
EMP_DIR_1="${RUN_TAG}_emp_dir_1"
EMP_DIR_2="${RUN_TAG}_emp_dir_2"
EMP_DL="${RUN_TAG}_emp_dl"
BAR_ID="${RUN_TAG}_bar"
BAR_BASE_ID="${BAR_ID}_base"
BAR_JSONB_1="${RUN_TAG}_bar_jsonb_1"
BAR_JSONB_2="${RUN_TAG}_bar_jsonb_2"
BAR_DIR_1="${RUN_TAG}_bar_dir_1"
BAR_DIR_2="${RUN_TAG}_bar_dir_2"
BAR_DL="${RUN_TAG}_bar_dl"
RT_ID="${RUN_TAG}_rt"
RT_DIR_FREE="${RUN_TAG}_rt_dir_free"
RTV_ID="${RUN_TAG}_rtv"
TITV_ID=$(psql "$DATABASE_URL" -At -v ON_ERROR_STOP=1 -c "SELECT gen_random_uuid()::text;")
IDEM_EXCL_EMP="${RUN_TAG}_excl_emp"
IDEM_EXCL_RT="${RUN_TAG}_excl_rt"
IDEM_EXCL_TIT="${RUN_TAG}_excl_tit"
IDEM_EXCL_BAR_1="${RUN_TAG}_excl_bar_1"
IDEM_EXCL_BAR_2="${RUN_TAG}_excl_bar_2"
IDEM_CONC="${RUN_TAG}_idem_conc"
SOLIC_ID=""
SOLIC_RT=""
SOLIC_TIT=""
SOLIC_BAR_1=""
SOLIC_BAR_2=""
SOLIC_CONC_IDS=""
TMP_FILES=()

make_tmp() {
  local f
  f=$(mktemp)
  TMP_FILES+=("$f")
  printf '%s' "$f"
}

cleanup() {
  local exit_code=$?
  local f=""
  local persist_counts="0|0|0|0|0|0|0|0|0"
  local persist_emp=0
  local persist_bar=0
  local persist_rt=0
  local persist_rtv=0
  local persist_titv=0
  local persist_solic=0
  local persist_hist=0
  local persist_op_log=0
  local persist_audit=0

  if [[ "${#TMP_FILES[@]}" -gt 0 ]]; then
    for f in "${TMP_FILES[@]}"; do
      [[ -n "$f" ]] && rm -f "$f" || true
    done
  fi

  # Não executa DELETE em histórico append-only, solicitações referenciadas ou cadastros
  # sintéticos: todos os registros criados permanecem exclusivamente neste projeto
  # Supabase descartável, mantendo triggers de imutabilidade e FKs intactos.

  if [[ "$POL_EXCL_EMP_TOUCHED" -eq 1 ]]; then
    if [[ -n "$POL_EXCL_EMP_B64" ]]; then
      psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -q <<SQL || true
UPDATE public.integracao_s2s_politicas p
SET modo = rec.modo,
    ativo = rec.ativo,
    parametros = rec.parametros,
    restricoes = rec.restricoes,
    atualizado_por_uid = rec.atualizado_por_uid,
    atualizado_por_login = rec.atualizado_por_login,
    motivo_ultima_alteracao = rec.motivo_ultima_alteracao,
    updated_at = rec.updated_at
FROM jsonb_populate_record(
  NULL::public.integracao_s2s_politicas,
  convert_from(decode('${POL_EXCL_EMP_B64}', 'base64'), 'UTF8')::jsonb
) AS rec
WHERE p.sistema_origem = 'notifica'
  AND p.operacao = 'propor_exclusao_empreendedor';
SQL
      POL_EXCL_EMP_OUTCOME="restaurada exatamente para o estado pré-teste"
    else
      psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -q <<SQL || true
UPDATE public.integracao_s2s_politicas
SET ativo = false,
    modo = 'proposta_aprovacao',
    atualizado_por_uid = '${ADMIN_AUTH_UID}'::uuid,
    atualizado_por_login = '${ADMIN_LOGIN}',
    motivo_ultima_alteracao = 'Inativada ao término do teste de concorrência (${RUN_TAG}): política criada apenas pelo teste.',
    updated_at = now()
WHERE sistema_origem = 'notifica'
  AND operacao = 'propor_exclusao_empreendedor';
SQL
      POL_EXCL_EMP_OUTCOME="criada pelo teste e deixada INATIVA (ativo=false)"
    fi
  fi

  if [[ "$POL_ALT_RT_TOUCHED" -eq 1 ]]; then
    if [[ -n "$POL_ALT_RT_B64" ]]; then
      psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -q <<SQL || true
UPDATE public.integracao_s2s_politicas p
SET modo = rec.modo,
    ativo = rec.ativo,
    parametros = rec.parametros,
    restricoes = rec.restricoes,
    atualizado_por_uid = rec.atualizado_por_uid,
    atualizado_por_login = rec.atualizado_por_login,
    motivo_ultima_alteracao = rec.motivo_ultima_alteracao,
    updated_at = rec.updated_at
FROM jsonb_populate_record(
  NULL::public.integracao_s2s_politicas,
  convert_from(decode('${POL_ALT_RT_B64}', 'base64'), 'UTF8')::jsonb
) AS rec
WHERE p.sistema_origem = 'notifica'
  AND p.operacao = 'propor_alteracao_rt';
SQL
      POL_ALT_RT_OUTCOME="restaurada exatamente para o estado pré-teste"
    else
      psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -q <<SQL || true
UPDATE public.integracao_s2s_politicas
SET ativo = false,
    modo = 'proposta_aprovacao',
    atualizado_por_uid = '${ADMIN_AUTH_UID}'::uuid,
    atualizado_por_login = '${ADMIN_LOGIN}',
    motivo_ultima_alteracao = 'Inativada ao término do teste de concorrência (${RUN_TAG}): política criada apenas pelo teste.',
    updated_at = now()
WHERE sistema_origem = 'notifica'
  AND operacao = 'propor_alteracao_rt';
SQL
      POL_ALT_RT_OUTCOME="criada pelo teste e deixada INATIVA (ativo=false)"
    fi
  fi

  if [[ "$POL_EXCL_BAR_TOUCHED" -eq 1 ]]; then
    if [[ -n "$POL_EXCL_BAR_B64" ]]; then
      psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -q <<SQL || true
UPDATE public.integracao_s2s_politicas p
SET modo = rec.modo,
    ativo = rec.ativo,
    parametros = rec.parametros,
    restricoes = rec.restricoes,
    atualizado_por_uid = rec.atualizado_por_uid,
    atualizado_por_login = rec.atualizado_por_login,
    motivo_ultima_alteracao = rec.motivo_ultima_alteracao,
    updated_at = rec.updated_at
FROM jsonb_populate_record(
  NULL::public.integracao_s2s_politicas,
  convert_from(decode('${POL_EXCL_BAR_B64}', 'base64'), 'UTF8')::jsonb
) AS rec
WHERE p.sistema_origem = 'notifica'
  AND p.operacao = 'propor_exclusao_barragem';
SQL
      POL_EXCL_BAR_OUTCOME="restaurada exatamente para o estado pré-teste"
    else
      psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -q <<SQL || true
UPDATE public.integracao_s2s_politicas
SET ativo = false,
    modo = 'proposta_aprovacao',
    atualizado_por_uid = '${ADMIN_AUTH_UID}'::uuid,
    atualizado_por_login = '${ADMIN_LOGIN}',
    motivo_ultima_alteracao = 'Inativada ao término do teste de concorrência (${RUN_TAG}): política criada apenas pelo teste.',
    updated_at = now()
WHERE sistema_origem = 'notifica'
  AND operacao = 'propor_exclusao_barragem';
SQL
      POL_EXCL_BAR_OUTCOME="criada pelo teste e deixada INATIVA (ativo=false)"
    fi
  fi

  persist_counts=$(psql "$DATABASE_URL" -At <<SQL 2>/dev/null || echo "desconhecido|desconhecido|desconhecido|desconhecido|desconhecido|desconhecido|desconhecido|desconhecido|desconhecido"
SELECT
  (SELECT count(*) FROM public.empreendedores WHERE id LIKE '${RUN_TAG}%')::text || '|' ||
  (SELECT count(*) FROM public.barragens WHERE id LIKE '${RUN_TAG}%')::text || '|' ||
  (SELECT count(*) FROM public.rts WHERE id LIKE '${RUN_TAG}%')::text || '|' ||
  (SELECT count(*) FROM public.responsaveis_tecnicos_barragens WHERE id = '${RTV_ID}')::text || '|' ||
  (SELECT count(*) FROM public.empreendedor_barragem_titularidade WHERE empreendedor_id = '${EMP_ID_TIT}')::text || '|' ||
  (SELECT count(*) FROM public.integracao_s2s_solicitacoes WHERE idempotency_key LIKE '${RUN_TAG}%')::text || '|' ||
  (SELECT count(*) FROM public.integracao_s2s_solicitacoes_historico h JOIN public.integracao_s2s_solicitacoes s ON s.id = h.solicitacao_id WHERE s.idempotency_key LIKE '${RUN_TAG}%')::text || '|' ||
  (SELECT count(*) FROM public.integracao_s2s_operacoes_log WHERE idempotency_key LIKE '${RUN_TAG}%')::text || '|' ||
  (SELECT count(*) FROM public.historico_alteracoes_dados WHERE registro_id LIKE '${RUN_TAG}%')::text;
SQL
)
  IFS='|' read -r persist_emp persist_bar persist_rt persist_rtv persist_titv persist_solic persist_hist persist_op_log persist_audit <<<"$persist_counts"

  echo ""
  echo "==================== AUDITORIA DO TESTE DE CONCORRÊNCIA ===================="
  echo "RUN_TAG:                     ${RUN_TAG}"
  echo "Identificação segura:        prefixo '${RUN_TAG}%' em ids / idempotency_key / registro_id"
  echo "Empreendedores sintéticos:   ${EMP_ID}, ${EMP_ID_TIT}, ${EMP_JSONB_1}, ${EMP_JSONB_2}, ${EMP_DIR_1}, ${EMP_DIR_2}, ${EMP_DL}"
  echo "Barragens sintéticas:        ${BAR_BASE_ID}, ${BAR_ID}, ${BAR_JSONB_1}, ${BAR_JSONB_2}, ${BAR_DIR_1}, ${BAR_DIR_2}, ${BAR_DL}"
  echo "RTs sintéticos:              ${RT_ID}, ${RT_DIR_FREE}"
  echo "Vínculos sintéticos:         ${RTV_ID}, ${TITV_ID}"
  echo "Solicitações sintéticas IDs: excl_emp=${SOLIC_ID:-nenhuma}, excl_rt=${SOLIC_RT:-nenhuma}, excl_tit=${SOLIC_TIT:-nenhuma}, excl_bar_1=${SOLIC_BAR_1:-nenhuma}, excl_bar_2=${SOLIC_BAR_2:-nenhuma}, idem_conc=${SOLIC_CONC_IDS:-nenhuma}"
  echo "Chaves de idempotência:      ${IDEM_EXCL_EMP}, ${IDEM_EXCL_RT}, ${IDEM_EXCL_TIT}, ${IDEM_EXCL_BAR_1}, ${IDEM_EXCL_BAR_2}, ${IDEM_CONC}"
  echo "Política propor_exclusao_empreendedor: ${POL_EXCL_EMP_OUTCOME}"
  echo "Política propor_exclusao_barragem:     ${POL_EXCL_BAR_OUTCOME}"
  echo "Política propor_alteracao_rt:          ${POL_ALT_RT_OUTCOME}"
  echo "Registros sintéticos persistentes neste projeto descartável (sem DELETE/bypass):"
  echo "  - public.empreendedores:                      ${persist_emp} (esperado: 7)"
  echo "  - public.barragens:                           ${persist_bar} (esperado: 6 a 7)"
  echo "  - public.rts:                                 ${persist_rt} (esperado: 2)"
  echo "  - public.responsaveis_tecnicos_barragens:     ${persist_rtv} (esperado: 1)"
  echo "  - public.empreendedor_barragem_titularidade:  ${persist_titv} (esperado: 1)"
  echo "  - public.integracao_s2s_solicitacoes:         ${persist_solic} (esperado: 6)"
  echo "  - public.integracao_s2s_solicitacoes_historico: ${persist_hist} (esperado: 3 a 6)"
  echo "  - public.integracao_s2s_operacoes_log:        ${persist_op_log} (esperado: 1 a 2)"
  echo "  - public.historico_alteracoes_dados:          ${persist_audit} (esperado: 2 a 25, conforme triggers trg_hist_*)"
  echo "AVISO OBRIGATÓRIO: Nenhum registro sintético foi removido do banco; este teste é"
  echo "proibido em produção/staging compartilhado. Elimine o projeto Supabase descartável após validar."
  echo "==========================================================================="

  exit "$exit_code"
}
trap cleanup EXIT

_adm_row=$(psql "$DATABASE_URL" -At -c "SELECT auth_user_id::text || '|' || COALESCE(NULLIF(btrim(login), ''), NULLIF(btrim(email), ''), auth_user_id::text) FROM public.usuarios WHERE papel = 'Administrador' AND situacao = 'Ativo' LIMIT 1;")
if [[ -z "$_adm_row" ]]; then
  echo "ERRO: Nenhum Administrador ativo encontrado em public.usuarios para teste em projeto descartável." >&2
  exit 1
fi
IFS='|' read -r ADMIN_AUTH_UID ADMIN_LOGIN <<<"$_adm_row"
unset _adm_row

POL_EXCL_EMP_B64=$(psql "$DATABASE_URL" -At -c "SELECT COALESCE(encode(convert_to(row_to_json(p)::text, 'UTF8'), 'base64'), '') FROM public.integracao_s2s_politicas p WHERE p.sistema_origem = 'notifica' AND p.operacao = 'propor_exclusao_empreendedor' LIMIT 1;")
POL_EXCL_BAR_B64=$(psql "$DATABASE_URL" -At -c "SELECT COALESCE(encode(convert_to(row_to_json(p)::text, 'UTF8'), 'base64'), '') FROM public.integracao_s2s_politicas p WHERE p.sistema_origem = 'notifica' AND p.operacao = 'propor_exclusao_barragem' LIMIT 1;")
POL_ALT_RT_B64=$(psql "$DATABASE_URL" -At -c "SELECT COALESCE(encode(convert_to(row_to_json(p)::text, 'UTF8'), 'base64'), '') FROM public.integracao_s2s_politicas p WHERE p.sistema_origem = 'notifica' AND p.operacao = 'propor_alteracao_rt' LIMIT 1;")

echo "==> 1. Preparando registros sintéticos (RUN_TAG=${RUN_TAG})..."
echo "    IDs: emp=${EMP_ID}, emp_tit=${EMP_ID_TIT}, emp_jsonb_1=${EMP_JSONB_1}, emp_jsonb_2=${EMP_JSONB_2}, emp_dir_1=${EMP_DIR_1}, emp_dir_2=${EMP_DIR_2}, emp_dl=${EMP_DL}, bar_base=${BAR_BASE_ID}, bar_dir_1=${BAR_DIR_1}, bar_dir_2=${BAR_DIR_2}, bar_dl=${BAR_DL}, rt=${RT_ID}, rt_free=${RT_DIR_FREE}"
POL_EXCL_EMP_TOUCHED=1
POL_EXCL_BAR_TOUCHED=1
POL_ALT_RT_TOUCHED=1

SOLIC_ID=$(psql "$DATABASE_URL" -qAt -v ON_ERROR_STOP=1 <<SQL
INSERT INTO public.empreendedores (id, tipo_pessoa, nome, cpf_cnpj, situacao, empreendimentos)
VALUES
  ('${EMP_ID}', 'Pessoa jurídica', 'Emp Concorrencia ${RUN_TAG}', '11222333000181', 'Ativo', '[]'::jsonb),
  ('${EMP_ID_TIT}', 'Pessoa jurídica', 'Emp Titularidade ${RUN_TAG}', '11222333000182', 'Ativo', '[]'::jsonb),
  ('${EMP_JSONB_1}', 'Pessoa jurídica', 'Emp JSONB Corrida 1 ${RUN_TAG}', '11222333000183', 'Ativo', '[]'::jsonb),
  ('${EMP_JSONB_2}', 'Pessoa jurídica', 'Emp JSONB Corrida 2 ${RUN_TAG}', '11222333000184', 'Ativo', jsonb_build_array(jsonb_build_object('id', 'empr_2', 'nome', 'Empr 2', 'barragem_id', '${BAR_JSONB_2}', 'situacao', 'Inativo'))),
  ('${EMP_DIR_1}', 'Pessoa jurídica', 'Emp Direto Corrida 1 ${RUN_TAG}', '11222333000186', 'Ativo', '[]'::jsonb),
  ('${EMP_DIR_2}', 'Pessoa jurídica', 'Emp Direto Corrida 2 ${RUN_TAG}', '11222333000187', 'Ativo', jsonb_build_array(jsonb_build_object('id', 'empr_dir_2', 'nome', 'Empr Direto 2', 'barragem_id', '${BAR_DIR_2}', 'situacao', 'Inativo'))),
  ('${EMP_DL}', 'Pessoa jurídica', 'Emp Bidirecional ${RUN_TAG}', '11222333000185', 'Ativo', '[]'::jsonb);

INSERT INTO public.rts (id, nome, cpf, conselho, uf_conselho, registro, situacao)
VALUES
  ('${RT_ID}', 'RT Concorrencia ${RUN_TAG}', '52998224725', 'CREA-MT', 'MT', 'MT${$}', 'Ativo'),
  ('${RT_DIR_FREE}', 'RT Direto Livre ${RUN_TAG}', '52998224725', 'CREA-MT', 'MT', 'MT${$}F', 'Ativo');

INSERT INTO public.barragens (id, nome, situacao)
VALUES
  ('${BAR_BASE_ID}', 'Barragem Base ${RUN_TAG}', 'Ativa'),
  ('${BAR_JSONB_1}', 'Barragem JSONB 1 ${RUN_TAG}', 'Ativa'),
  ('${BAR_JSONB_2}', 'Barragem JSONB 2 ${RUN_TAG}', 'Ativa'),
  ('${BAR_DIR_1}', 'Barragem Direta 1 ${RUN_TAG}', 'Ativa'),
  ('${BAR_DIR_2}', 'Barragem Direta 2 ${RUN_TAG}', 'Ativa'),
  ('${BAR_DL}', 'Barragem Bidirecional ${RUN_TAG}', 'Ativa')
ON CONFLICT DO NOTHING;

INSERT INTO public.integracao_s2s_politicas (
  sistema_origem, operacao, modo, ativo,
  criado_por_uid, criado_por_login, atualizado_por_uid, atualizado_por_login,
  motivo_ultima_alteracao
)
VALUES
  ('notifica', 'propor_exclusao_empreendedor', 'proposta_aprovacao', true, '${ADMIN_AUTH_UID}'::uuid, '${ADMIN_LOGIN}', '${ADMIN_AUTH_UID}'::uuid, '${ADMIN_LOGIN}', 'Ativação temporária para teste ${RUN_TAG}'),
  ('notifica', 'propor_exclusao_barragem', 'proposta_aprovacao', true, '${ADMIN_AUTH_UID}'::uuid, '${ADMIN_LOGIN}', '${ADMIN_AUTH_UID}'::uuid, '${ADMIN_LOGIN}', 'Ativação temporária para teste ${RUN_TAG}'),
  ('notifica', 'propor_alteracao_rt', 'proposta_aprovacao', true, '${ADMIN_AUTH_UID}'::uuid, '${ADMIN_LOGIN}', '${ADMIN_AUTH_UID}'::uuid, '${ADMIN_LOGIN}', 'Ativação temporária para teste ${RUN_TAG}')
ON CONFLICT (sistema_origem, operacao) DO UPDATE
SET ativo = true,
    modo = 'proposta_aprovacao',
    atualizado_por_uid = EXCLUDED.atualizado_por_uid,
    atualizado_por_login = EXCLUDED.atualizado_por_login,
    motivo_ultima_alteracao = EXCLUDED.motivo_ultima_alteracao,
    updated_at = now();

WITH ins AS (
  INSERT INTO public.integracao_s2s_solicitacoes (
    politica_id, sistema_origem, operacao, tipo_solicitacao, entidade_tipo, tabela_nome,
    registro_id, idempotency_key, jti, usuario_origem, justificativa,
    dados_propostos, dados_atuais_snapshot, vinculos_verificados, status
  )
  SELECT
    p.id, 'notifica', 'propor_exclusao_empreendedor', 'EXCLUSAO', 'empreendedor', 'empreendedores',
    '${EMP_ID}', '${IDEM_EXCL_EMP}', gen_random_uuid(), 'analista.conc', 'Teste de corrida multi-sessão',
    '{"acao":"inativacao_controlada"}'::jsonb, '{"situacao":"Ativo"}'::jsonb, '{"has_blocking_links":false,"total_links":0}'::jsonb, 'Pendente'
  FROM public.integracao_s2s_politicas p
  WHERE p.sistema_origem = 'notifica' AND p.operacao = 'propor_exclusao_empreendedor'
  RETURNING id
)
SELECT id FROM ins;
SQL
)
echo "    Solicitação excl_emp=${SOLIC_ID}"

echo "==> 2. Corrida A (Sessão A aprova inativação de empreendedor mantendo locks antes do COMMIT) vs Sessão B (INSERT concorrente em barragens)..."
OUT_A=$(make_tmp)
OUT_B=$(make_tmp)

# Sessão A executa admin_decidir_solicitacao_s2s (adquire FOR UPDATE + s2s_ref_guard exclusivo) e segura 1.5s antes do COMMIT
psql "$DATABASE_URL" -At -v ON_ERROR_STOP=1 >"$OUT_A" 2>&1 <<SQL &
BEGIN;
SELECT public.admin_decidir_solicitacao_s2s('${ADMIN_AUTH_UID}'::uuid, '${SOLIC_ID}'::uuid, 'aprovar', 'Aprovação concorrente A');
SELECT pg_sleep(1.5);
COMMIT;
SQL
PID_A=$!

# Aguarda 0.3s para garantir que Sessão A adquiriu s2s_ref_guard exclusivo primeiro, então Sessão B tenta INSERT em barragens
sleep 0.3
psql "$DATABASE_URL" -At >"$OUT_B" 2>&1 <<SQL &
INSERT INTO public.barragens (id, nome, empreendedor_id, situacao)
VALUES ('${BAR_ID}', 'Barragem Corrida ${RUN_TAG}', '${EMP_ID}', 'Ativa');
SQL
PID_B=$!

wait "$PID_A" || true
wait "$PID_B" || true

EMP_SIT=$(psql "$DATABASE_URL" -At -c "SELECT situacao FROM public.empreendedores WHERE id = '${EMP_ID}';")
BAR_CNT=$(psql "$DATABASE_URL" -At -c "SELECT count(*) FROM public.barragens WHERE id = '${BAR_ID}' AND situacao NOT IN ('Inativo', 'Inativa');")

echo "   -> Resultado: empreendedor.situacao=${EMP_SIT}, barragens_ativas=${BAR_CNT}"
echo "   -> Sessão A: $(cat "$OUT_A")"
echo "   -> Sessão B: $(cat "$OUT_B")"

if [[ "$EMP_SIT" == "Inativo" && "$BAR_CNT" -gt 0 ]]; then
  echo "FALHA CRÍTICA DE CONCORRÊNCIA: Empreendedor foi inativado E barragem ativa foi inserida!" >&2
  exit 1
fi
if [[ "$EMP_SIT" == "Inativo" ]] && ! grep -q "REFERENCED_ENTITY_INACTIVE" "$OUT_B"; then
  echo "FALHA: Sessão B deveria falhar com REFERENCED_ENTITY_INACTIVE após inativação da Sessão A." >&2
  exit 1
fi

echo "==> 3. Corrida inversa para RT (Sessão B inicia INSERT em responsaveis_tecnicos_barragens sem FK e segura antes do commit; Sessão A tenta inativar RT)..."
SOLIC_RT=$(psql "$DATABASE_URL" -qAt -v ON_ERROR_STOP=1 <<SQL
INSERT INTO public.integracao_s2s_solicitacoes (
  politica_id, sistema_origem, operacao, tipo_solicitacao, entidade_tipo, tabela_nome,
  registro_id, idempotency_key, jti, usuario_origem, justificativa,
  dados_propostos, dados_atuais_snapshot, vinculos_verificados, status
)
SELECT
  p.id, 'notifica', 'propor_exclusao_empreendedor', 'EXCLUSAO', 'rt', 'rts',
  '${RT_ID}', '${IDEM_EXCL_RT}', gen_random_uuid(), 'analista.conc', 'Teste corrida RT sem FK',
  '{"acao":"inativacao_controlada"}'::jsonb, '{"situacao":"Ativo"}'::jsonb, '{"has_blocking_links":false,"total_links":0}'::jsonb, 'Pendente'
FROM public.integracao_s2s_politicas p
WHERE p.sistema_origem = 'notifica' AND p.operacao = 'propor_exclusao_empreendedor'
RETURNING id;
SQL
)
# Ajusta operacao para propor_exclusao_rt somente quando política existir ou cria referência válida sem alterar outras políticas
SOLIC_RT_REAL=$(psql "$DATABASE_URL" -qAt -v ON_ERROR_STOP=1 <<SQL
DO \$\$
DECLARE
  v_pol_id uuid;
BEGIN
  SELECT id INTO v_pol_id FROM public.integracao_s2s_politicas WHERE sistema_origem = 'notifica' AND operacao = 'propor_exclusao_rt' LIMIT 1;
  IF v_pol_id IS NOT NULL THEN
    UPDATE public.integracao_s2s_solicitacoes
    SET politica_id = v_pol_id, operacao = 'propor_exclusao_rt'
    WHERE id = '${SOLIC_RT}'::uuid;
  END IF;
END \$\$;
SELECT operacao FROM public.integracao_s2s_solicitacoes WHERE id = '${SOLIC_RT}'::uuid;
SQL
)
echo "    Solicitação excl_rt=${SOLIC_RT} (operacao=${SOLIC_RT_REAL})"

OUT_RT_A=$(make_tmp)
OUT_RT_B=$(make_tmp)

# Sessão B insere vínculo RT-Barragem (acionando trigger FOR SHARE em rts) e segura 1.5s antes do COMMIT
psql "$DATABASE_URL" -At -v ON_ERROR_STOP=1 >"$OUT_RT_B" 2>&1 <<SQL &
BEGIN;
INSERT INTO public.responsaveis_tecnicos_barragens (id, barragem_id, rt_id, situacao)
VALUES ('${RTV_ID}', '${BAR_BASE_ID}', '${RT_ID}', 'Ativo');
SELECT pg_sleep(1.5);
COMMIT;
SQL
PID_RT_B=$!

sleep 0.3
psql "$DATABASE_URL" -At >"$OUT_RT_A" 2>&1 <<SQL &
SELECT public.admin_decidir_solicitacao_s2s('${ADMIN_AUTH_UID}'::uuid, '${SOLIC_RT}'::uuid, 'aprovar', 'Tentativa inativação RT sob corrida');
SQL
PID_RT_A=$!

wait "$PID_RT_B" || true
wait "$PID_RT_A" || true

RT_SIT=$(psql "$DATABASE_URL" -At -c "SELECT situacao FROM public.rts WHERE id = '${RT_ID}';")
RTV_CNT=$(psql "$DATABASE_URL" -At -c "SELECT count(*) FROM public.responsaveis_tecnicos_barragens WHERE id = '${RTV_ID}' AND situacao <> 'Inativo';")
echo "   -> Resultado RT: rts.situacao=${RT_SIT}, vinculos_ativos=${RTV_CNT}"
echo "   -> Sessão A (Admin): $(cat "$OUT_RT_A")"

if [[ "$RT_SIT" == "Inativo" && "$RTV_CNT" -gt 0 ]]; then
  echo "FALHA CRÍTICA DE CONCORRÊNCIA: RT foi inativado E vínculo RT-Barragem ativo foi persistido!" >&2
  exit 1
fi
if ! grep -q "BLOCKING_LINKS_EXIST" "$OUT_RT_A"; then
  echo "FALHA: Sessão A deveria bloquear a inativação do RT com BLOCKING_LINKS_EXIST após commit da Sessão B." >&2
  exit 1
fi

echo "==> 4. Corrida inversa para empreendedor_barragem_titularidade..."
SOLIC_TIT=$(psql "$DATABASE_URL" -qAt -v ON_ERROR_STOP=1 <<SQL
WITH ins AS (
  INSERT INTO public.integracao_s2s_solicitacoes (
    politica_id, sistema_origem, operacao, tipo_solicitacao, entidade_tipo, tabela_nome,
    registro_id, idempotency_key, jti, usuario_origem, justificativa,
    dados_propostos, dados_atuais_snapshot, vinculos_verificados, status
  )
  SELECT
    p.id, 'notifica', 'propor_exclusao_empreendedor', 'EXCLUSAO', 'empreendedor', 'empreendedores',
    '${EMP_ID_TIT}', '${IDEM_EXCL_TIT}', gen_random_uuid(), 'analista.conc', 'Teste corrida titularidade',
    '{"acao":"inativacao_controlada"}'::jsonb, '{"situacao":"Ativo"}'::jsonb, '{"has_blocking_links":false,"total_links":0}'::jsonb, 'Pendente'
  FROM public.integracao_s2s_politicas p
  WHERE p.sistema_origem = 'notifica' AND p.operacao = 'propor_exclusao_empreendedor'
  RETURNING id
)
SELECT id FROM ins;
SQL
)
echo "    Solicitação excl_tit=${SOLIC_TIT}"

OUT_TIT_A=$(make_tmp)
OUT_TIT_B=$(make_tmp)

psql "$DATABASE_URL" -At -v ON_ERROR_STOP=1 >"$OUT_TIT_B" 2>&1 <<SQL &
BEGIN;
INSERT INTO public.empreendedor_barragem_titularidade (id, empreendedor_id, barragem_id, vigente, situacao)
VALUES ('${TITV_ID}'::uuid, '${EMP_ID_TIT}', '${BAR_BASE_ID}', true, 'Vigente');
SELECT pg_sleep(1.5);
COMMIT;
SQL
PID_TIT_B=$!

sleep 0.3
psql "$DATABASE_URL" -At >"$OUT_TIT_A" 2>&1 <<SQL &
SELECT public.admin_decidir_solicitacao_s2s('${ADMIN_AUTH_UID}'::uuid, '${SOLIC_TIT}'::uuid, 'aprovar', 'Tentativa inativação sob titularidade concorrente');
SQL
PID_TIT_A=$!

wait "$PID_TIT_B" || true
wait "$PID_TIT_A" || true

EMP_TIT_SIT=$(psql "$DATABASE_URL" -At -c "SELECT situacao FROM public.empreendedores WHERE id = '${EMP_ID_TIT}';")
TIT_CNT=$(psql "$DATABASE_URL" -At -c "SELECT count(*) FROM public.empreendedor_barragem_titularidade WHERE id = '${TITV_ID}'::uuid;")
echo "   -> Resultado Titularidade: emp.situacao=${EMP_TIT_SIT}, titularidades=${TIT_CNT}"
echo "   -> Sessão A (Admin): $(cat "$OUT_TIT_A")"

if [[ "$EMP_TIT_SIT" == "Inativo" || "$TIT_CNT" -ne 1 ]] || ! grep -q "BLOCKING_LINKS_EXIST" "$OUT_TIT_A"; then
  echo "FALHA CRÍTICA DE CONCORRÊNCIA (4): Esperava empreendedor ativo, titularidade persistida e bloqueio BLOCKING_LINKS_EXIST na Sessão A." >&2
  exit 1
fi

echo "==> 5. Corridas reais para empreendedores.empreendimentos (JSONB barragemId/barragem_id) vs inativação de barragem..."
SOLIC_BAR_1=$(psql "$DATABASE_URL" -qAt -v ON_ERROR_STOP=1 <<SQL
WITH ins AS (
  INSERT INTO public.integracao_s2s_solicitacoes (
    politica_id, sistema_origem, operacao, tipo_solicitacao, entidade_tipo, tabela_nome,
    registro_id, idempotency_key, jti, usuario_origem, justificativa,
    dados_propostos, dados_atuais_snapshot, vinculos_verificados, status
  )
  SELECT
    p.id, 'notifica', 'propor_exclusao_barragem', 'EXCLUSAO', 'barragem', 'barragens',
    '${BAR_JSONB_1}', '${IDEM_EXCL_BAR_1}', gen_random_uuid(), 'analista.conc', 'Corrida JSONB resultado 1',
    '{"acao":"inativacao_controlada"}'::jsonb, '{"situacao":"Ativa"}'::jsonb, '{"has_blocking_links":false,"total_links":0}'::jsonb, 'Pendente'
  FROM public.integracao_s2s_politicas p
  WHERE p.sistema_origem = 'notifica' AND p.operacao = 'propor_exclusao_barragem'
  RETURNING id
)
SELECT id FROM ins;
SQL
)
SOLIC_BAR_2=$(psql "$DATABASE_URL" -qAt -v ON_ERROR_STOP=1 <<SQL
WITH ins AS (
  INSERT INTO public.integracao_s2s_solicitacoes (
    politica_id, sistema_origem, operacao, tipo_solicitacao, entidade_tipo, tabela_nome,
    registro_id, idempotency_key, jti, usuario_origem, justificativa,
    dados_propostos, dados_atuais_snapshot, vinculos_verificados, status
  )
  SELECT
    p.id, 'notifica', 'propor_exclusao_barragem', 'EXCLUSAO', 'barragem', 'barragens',
    '${BAR_JSONB_2}', '${IDEM_EXCL_BAR_2}', gen_random_uuid(), 'analista.conc', 'Corrida JSONB resultado 2',
    '{"acao":"inativacao_controlada"}'::jsonb, '{"situacao":"Ativa"}'::jsonb, '{"has_blocking_links":false,"total_links":0}'::jsonb, 'Pendente'
  FROM public.integracao_s2s_politicas p
  WHERE p.sistema_origem = 'notifica' AND p.operacao = 'propor_exclusao_barragem'
  RETURNING id
)
SELECT id FROM ins;
SQL
)
echo "    Solicitações barragens JSONB: excl_bar_1=${SOLIC_BAR_1}, excl_bar_2=${SOLIC_BAR_2}"

# 5a. Resultado serializado 1: Sessão A executa inativação via admin_decidir_solicitacao_s2s e segura antes do COMMIT; Sessão B tenta incluir barragemId no JSONB
OUT_JB1_A=$(make_tmp)
OUT_JB1_B=$(make_tmp)

psql "$DATABASE_URL" -At -v ON_ERROR_STOP=1 >"$OUT_JB1_A" 2>&1 <<SQL &
BEGIN;
SELECT public.admin_decidir_solicitacao_s2s('${ADMIN_AUTH_UID}'::uuid, '${SOLIC_BAR_1}'::uuid, 'aprovar', 'Inativação barragem sob corrida JSONB 1');
SELECT pg_sleep(1.5);
COMMIT;
SQL
PID_JB1_A=$!

sleep 0.3
psql "$DATABASE_URL" -At >"$OUT_JB1_B" 2>&1 <<SQL &
UPDATE public.empreendedores
SET empreendimentos = jsonb_build_array(
  jsonb_build_object('id', 'empr_1', 'nome', 'Empr Corrida 1', 'barragemId', '${BAR_JSONB_1}', 'situacao', 'Ativo')
)
WHERE id = '${EMP_JSONB_1}';
SQL
PID_JB1_B=$!

wait "$PID_JB1_A" || true
wait "$PID_JB1_B" || true

BAR1_SIT=$(psql "$DATABASE_URL" -At -c "SELECT situacao FROM public.barragens WHERE id = '${BAR_JSONB_1}';")
SOLIC_BAR1_STATUS=$(psql "$DATABASE_URL" -At -c "SELECT status FROM public.integracao_s2s_solicitacoes WHERE id = '${SOLIC_BAR_1}'::uuid;")
JB1_ACTIVE_CNT=$(psql "$DATABASE_URL" -At -c "SELECT count(*) FROM public.empreendedores e, LATERAL jsonb_array_elements(e.empreendimentos) elem WHERE e.id = '${EMP_JSONB_1}' AND lower(btrim(COALESCE(elem ->> 'situacao', 'Ativo'))) NOT IN ('inativo', 'inativa') AND COALESCE(NULLIF(btrim(COALESCE(elem ->> 'barragemId', '')), ''), NULLIF(btrim(COALESCE(elem ->> 'barragem_id', '')), '')) = '${BAR_JSONB_1}';")
echo "   -> Resultado 5a (inativação vence): barragem.situacao=${BAR1_SIT}, solic_status=${SOLIC_BAR1_STATUS}, refs_jsonb_ativas=${JB1_ACTIVE_CNT}"
echo "   -> Sessão A: $(cat "$OUT_JB1_A")"
echo "   -> Sessão B: $(cat "$OUT_JB1_B")"

if [[ "$BAR1_SIT" == "Inativa" && "$JB1_ACTIVE_CNT" -gt 0 ]]; then
  echo "FALHA CRÍTICA DE CONCORRÊNCIA (5a): Barragem inativada E referência JSONB ativa incluída!" >&2
  exit 1
fi
if [[ "$BAR1_SIT" != "Inativa" || "$SOLIC_BAR1_STATUS" != "Aprovada" ]] || ! grep -q "REFERENCED_ENTITY_INACTIVE" "$OUT_JB1_B"; then
  echo "FALHA (5a): Esperava barragens.situacao=Inativa, solic_status=Aprovada e rejeição REFERENCED_ENTITY_INACTIVE na Sessão B." >&2
  exit 1
fi

# 5b. Resultado serializado 2: Sessão B reativa referência barragem_id no JSONB (adquirindo s2s_ref_guard compartilhado) e segura antes do COMMIT; Sessão A tenta aprovar inativação
OUT_JB2_A=$(make_tmp)
OUT_JB2_B=$(make_tmp)

psql "$DATABASE_URL" -At -v ON_ERROR_STOP=1 >"$OUT_JB2_B" 2>&1 <<SQL &
BEGIN;
UPDATE public.empreendedores
SET empreendimentos = jsonb_build_array(
  jsonb_build_object('id', 'empr_2', 'nome', 'Empr 2 Reativado', 'barragem_id', '${BAR_JSONB_2}', 'situacao', 'Ativo')
)
WHERE id = '${EMP_JSONB_2}';
SELECT pg_sleep(1.5);
COMMIT;
SQL
PID_JB2_B=$!

sleep 0.3
psql "$DATABASE_URL" -At >"$OUT_JB2_A" 2>&1 <<SQL &
SELECT public.admin_decidir_solicitacao_s2s('${ADMIN_AUTH_UID}'::uuid, '${SOLIC_BAR_2}'::uuid, 'aprovar', 'Tentativa inativação barragem sob reativação JSONB');
SQL
PID_JB2_A=$!

wait "$PID_JB2_B" || true
wait "$PID_JB2_A" || true

BAR2_SIT=$(psql "$DATABASE_URL" -At -c "SELECT situacao FROM public.barragens WHERE id = '${BAR_JSONB_2}';")
SOLIC_BAR2_STATUS=$(psql "$DATABASE_URL" -At -c "SELECT status FROM public.integracao_s2s_solicitacoes WHERE id = '${SOLIC_BAR_2}'::uuid;")
JB2_ACTIVE_CNT=$(psql "$DATABASE_URL" -At -c "SELECT count(*) FROM public.empreendedores e, LATERAL jsonb_array_elements(e.empreendimentos) elem WHERE e.id = '${EMP_JSONB_2}' AND lower(btrim(COALESCE(elem ->> 'situacao', 'Ativo'))) NOT IN ('inativo', 'inativa') AND COALESCE(NULLIF(btrim(COALESCE(elem ->> 'barragemId', '')), ''), NULLIF(btrim(COALESCE(elem ->> 'barragem_id', '')), '')) = '${BAR_JSONB_2}';")
echo "   -> Resultado 5b (JSONB vence): barragem.situacao=${BAR2_SIT}, solic_status=${SOLIC_BAR2_STATUS}, refs_jsonb_ativas=${JB2_ACTIVE_CNT}"
echo "   -> Sessão A (Admin): $(cat "$OUT_JB2_A")"
echo "   -> Sessão B (JSONB): $(cat "$OUT_JB2_B")"

if [[ "$BAR2_SIT" == "Inativa" && "$JB2_ACTIVE_CNT" -gt 0 ]]; then
  echo "FALHA CRÍTICA DE CONCORRÊNCIA (5b): Barragem inativada com referência JSONB ativa concorrente!" >&2
  exit 1
fi
if [[ "$BAR2_SIT" == "Inativa" || "$SOLIC_BAR2_STATUS" != "Pendente" || "$JB2_ACTIVE_CNT" -ne 1 ]] || ! grep -q "BLOCKING_LINKS_EXIST" "$OUT_JB2_A"; then
  echo "FALHA (5b): Esperava barragem ativa, solic_status=Pendente, referência JSONB ativa persistida e bloqueio BLOCKING_LINKS_EXIST na Sessão A." >&2
  exit 1
fi

# 5c. Corrida bidirecional barragem<->empreendedor sem deadlock (40P01):
# Sessão E grava JSONB em empreendedores (holding tuple(EMP_DL) + s2s_ref_guard compartilhado em BAR_DL)
# enquanto Sessão B grava empreendedor_id em barragens (holding tuple(BAR_DL) + s2s_ref_guard compartilhado em EMP_DL)
OUT_DL_E=$(make_tmp)
OUT_DL_B=$(make_tmp)

psql "$DATABASE_URL" -At -v ON_ERROR_STOP=1 >"$OUT_DL_E" 2>&1 <<SQL &
BEGIN;
UPDATE public.empreendedores
SET empreendimentos = jsonb_build_array(
  jsonb_build_object('id', 'empr_dl', 'nome', 'Empr Bidirecional', 'barragemId', '${BAR_DL}', 'situacao', 'Ativo')
)
WHERE id = '${EMP_DL}';
SELECT pg_sleep(1.8);
COMMIT;
SQL
PID_DL_E=$!

sleep 0.3
psql "$DATABASE_URL" -At -v ON_ERROR_STOP=1 >"$OUT_DL_B" 2>&1 <<SQL &
BEGIN;
UPDATE public.barragens
SET empreendedor_id = '${EMP_DL}'
WHERE id = '${BAR_DL}';
SELECT pg_sleep(1.5);
COMMIT;
SQL
PID_DL_B=$!

RC_DL_E=0
RC_DL_B=0
wait "$PID_DL_E" || RC_DL_E=$?
wait "$PID_DL_B" || RC_DL_B=$?

BAR_DL_EMP=$(psql "$DATABASE_URL" -At -c "SELECT COALESCE(empreendedor_id, '') FROM public.barragens WHERE id = '${BAR_DL}';")
JB_DL_ACTIVE_CNT=$(psql "$DATABASE_URL" -At -c "SELECT count(*) FROM public.empreendedores e, LATERAL jsonb_array_elements(e.empreendimentos) elem WHERE e.id = '${EMP_DL}' AND lower(btrim(COALESCE(elem ->> 'situacao', 'Ativo'))) NOT IN ('inativo', 'inativa') AND COALESCE(NULLIF(btrim(COALESCE(elem ->> 'barragemId', '')), ''), NULLIF(btrim(COALESCE(elem ->> 'barragem_id', '')), '')) = '${BAR_DL}';")
echo "   -> Resultado 5c (bidirecional barragem<->empreendedor): rc_e=${RC_DL_E}, rc_b=${RC_DL_B}, bar.empreendedor_id=${BAR_DL_EMP}, refs_jsonb_ativas=${JB_DL_ACTIVE_CNT}"
echo "   -> Sessão E (JSONB): $(cat "$OUT_DL_E")"
echo "   -> Sessão B (barragens): $(cat "$OUT_DL_B")"

if grep -qiE '(deadlock detected|40P01)' "$OUT_DL_E" "$OUT_DL_B"; then
  echo "FALHA CRÍTICA DE DEADLOCK (5c): Deadlock detectado na corrida bidirecional barragem<->empreendedor!" >&2
  exit 1
fi
if [[ "$RC_DL_E" -ne 0 || "$RC_DL_B" -ne 0 || "$BAR_DL_EMP" != "$EMP_DL" || "$JB_DL_ACTIVE_CNT" -ne 1 ]]; then
  echo "FALHA (5c): Esperava ambas as sessões confirmadas sem deadlock (bar.empreendedor_id=${EMP_DL}, refs_jsonb_ativas=1)." >&2
  exit 1
fi

echo "==> 5d. Verificação de triggers em public.empreendedores, public.barragens, public.rts e tabelas externas/opcionais (solicitacoes_vistoria, documentos_catalogo, documento_vinculos)..."
psql "$DATABASE_URL" -At -v ON_ERROR_STOP=1 <<SQL
DO \$\$
DECLARE
  v_tbl text;
  v_has_trg boolean;
BEGIN
  FOREACH v_tbl IN ARRAY ARRAY['empreendedores', 'barragens', 'rts'] LOOP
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
      RAISE EXCEPTION 'FALHA: public.% está sem trigger trg_s2s_guard_parent_ref', v_tbl;
    END IF;
    RAISE NOTICE 'OK: Trigger trg_s2s_guard_parent_ref ativo em public.%', v_tbl;
  END LOOP;

  FOREACH v_tbl IN ARRAY ARRAY['solicitacoes_vistoria', 'documentos_catalogo', 'documento_vinculos'] LOOP
    IF to_regclass('public.' || v_tbl) IS NOT NULL THEN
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
        RAISE EXCEPTION 'FALHA: Tabela opcional existente % está sem trigger trg_s2s_guard_parent_ref', v_tbl;
      END IF;
      RAISE NOTICE 'OK: Trigger trg_s2s_guard_parent_ref ativo em public.%', v_tbl;
    ELSE
      RAISE NOTICE 'INFO: Tabela opcional public.% ausente neste ambiente (trigger condicional não aplicável).', v_tbl;
    END IF;
  END LOOP;
END \$\$;
SQL

echo "==> 5e. Corridas reais de inativação DIRETA (UPDATE situacao sob s2s_ref_guard) vs criação/reativação concorrente no JSONB..."
# 5e-1. Resultado serializado 1: Sessão A executa UPDATE direto para inativar BAR_DIR_1 (trava s2s_ref_guard exclusivo) e segura antes do COMMIT;
#       Sessão B tenta incluir referência ativa barragemId no JSONB de EMP_DIR_1 e deve falhar com REFERENCED_ENTITY_INACTIVE.
OUT_DIR1_A=$(make_tmp)
OUT_DIR1_B=$(make_tmp)

psql "$DATABASE_URL" -At -v ON_ERROR_STOP=1 >"$OUT_DIR1_A" 2>&1 <<SQL &
BEGIN;
UPDATE public.barragens SET situacao = 'Inativa' WHERE id = '${BAR_DIR_1}';
SELECT pg_sleep(1.5);
COMMIT;
SQL
PID_DIR1_A=$!

sleep 0.3
psql "$DATABASE_URL" -At >"$OUT_DIR1_B" 2>&1 <<SQL &
UPDATE public.empreendedores
SET empreendimentos = jsonb_build_array(
  jsonb_build_object('id', 'empr_dir_1', 'nome', 'Empr Direto 1', 'barragemId', '${BAR_DIR_1}', 'situacao', 'Ativo')
)
WHERE id = '${EMP_DIR_1}';
SQL
PID_DIR1_B=$!

wait "$PID_DIR1_A" || true
wait "$PID_DIR1_B" || true

BAR_DIR1_SIT=$(psql "$DATABASE_URL" -At -c "SELECT situacao FROM public.barragens WHERE id = '${BAR_DIR_1}';")
JB_DIR1_ACTIVE_CNT=$(psql "$DATABASE_URL" -At -c "SELECT count(*) FROM public.empreendedores e, LATERAL jsonb_array_elements(e.empreendimentos) elem WHERE e.id = '${EMP_DIR_1}' AND lower(btrim(COALESCE(elem ->> 'situacao', 'Ativo'))) NOT IN ('inativo', 'inativa') AND COALESCE(NULLIF(btrim(COALESCE(elem ->> 'barragemId', '')), ''), NULLIF(btrim(COALESCE(elem ->> 'barragem_id', '')), '')) = '${BAR_DIR_1}';")
echo "   -> Resultado 5e-1 (inativação direta vence): barragem.situacao=${BAR_DIR1_SIT}, refs_jsonb_ativas=${JB_DIR1_ACTIVE_CNT}"
echo "   -> Sessão B (JSONB): $(cat "$OUT_DIR1_B")"

if [[ "$BAR_DIR1_SIT" != "Inativa" || "$JB_DIR1_ACTIVE_CNT" -ne 0 ]] || ! grep -q "REFERENCED_ENTITY_INACTIVE" "$OUT_DIR1_B"; then
  echo "FALHA (5e-1): Esperava barragem Inativa, zero referências JSONB ativas e REFERENCED_ENTITY_INACTIVE na Sessão B." >&2
  exit 1
fi

# 5e-2. Resultado serializado 2: Sessão B reativa referência barragem_id no JSONB de EMP_DIR_2 (s2s_ref_guard compartilhado) e segura antes do COMMIT;
#       Sessão A tenta inativar diretamente BAR_DIR_2 e deve falhar com BLOCKING_LINKS_EXIST após COMMIT da Sessão B.
OUT_DIR2_A=$(make_tmp)
OUT_DIR2_B=$(make_tmp)

psql "$DATABASE_URL" -At -v ON_ERROR_STOP=1 >"$OUT_DIR2_B" 2>&1 <<SQL &
BEGIN;
UPDATE public.empreendedores
SET empreendimentos = jsonb_build_array(
  jsonb_build_object('id', 'empr_dir_2', 'nome', 'Empr Direto 2', 'barragem_id', '${BAR_DIR_2}', 'situacao', 'Ativo')
)
WHERE id = '${EMP_DIR_2}';
SELECT pg_sleep(1.5);
COMMIT;
SQL
PID_DIR2_B=$!

sleep 0.3
psql "$DATABASE_URL" -At >"$OUT_DIR2_A" 2>&1 <<SQL &
UPDATE public.barragens SET situacao = 'Inativa' WHERE id = '${BAR_DIR_2}';
SQL
PID_DIR2_A=$!

wait "$PID_DIR2_B" || true
wait "$PID_DIR2_A" || true

BAR_DIR2_SIT=$(psql "$DATABASE_URL" -At -c "SELECT situacao FROM public.barragens WHERE id = '${BAR_DIR_2}';")
JB_DIR2_ACTIVE_CNT=$(psql "$DATABASE_URL" -At -c "SELECT count(*) FROM public.empreendedores e, LATERAL jsonb_array_elements(e.empreendimentos) elem WHERE e.id = '${EMP_DIR_2}' AND lower(btrim(COALESCE(elem ->> 'situacao', 'Ativo'))) NOT IN ('inativo', 'inativa') AND COALESCE(NULLIF(btrim(COALESCE(elem ->> 'barragemId', '')), ''), NULLIF(btrim(COALESCE(elem ->> 'barragem_id', '')), '')) = '${BAR_DIR_2}';")
echo "   -> Resultado 5e-2 (JSONB vence contra UPDATE direto): barragem.situacao=${BAR_DIR2_SIT}, refs_jsonb_ativas=${JB_DIR2_ACTIVE_CNT}"
echo "   -> Sessão A (UPDATE direto): $(cat "$OUT_DIR2_A")"

if [[ "$BAR_DIR2_SIT" == "Inativa" || "$JB_DIR2_ACTIVE_CNT" -ne 1 ]] || ! grep -q "BLOCKING_LINKS_EXIST" "$OUT_DIR2_A"; then
  echo "FALHA (5e-2): Esperava barragem ativa, referência JSONB ativa persistida e rejeição BLOCKING_LINKS_EXIST no UPDATE direto." >&2
  exit 1
fi

# 5e-3. Inativação direta em empreendedores e rts: rejeitada com vínculo ativo e permitida quando sem vínculos bloqueantes
OUT_DIR_EMP_BLK=$(make_tmp)
OUT_DIR_RT_BLK=$(make_tmp)
OUT_DIR_RT_FREE=$(make_tmp)

psql "$DATABASE_URL" -At >"$OUT_DIR_EMP_BLK" 2>&1 <<SQL || true
UPDATE public.empreendedores SET situacao = 'Inativo' WHERE id = '${EMP_DL}';
SQL
psql "$DATABASE_URL" -At >"$OUT_DIR_RT_BLK" 2>&1 <<SQL || true
UPDATE public.rts SET situacao = 'Inativo' WHERE id = '${RT_ID}';
SQL
psql "$DATABASE_URL" -At -v ON_ERROR_STOP=1 >"$OUT_DIR_RT_FREE" 2>&1 <<SQL
UPDATE public.rts SET situacao = 'Inativo' WHERE id = '${RT_DIR_FREE}';
SQL

EMP_DL_SIT=$(psql "$DATABASE_URL" -At -c "SELECT situacao FROM public.empreendedores WHERE id = '${EMP_DL}';")
RT_ID_SIT=$(psql "$DATABASE_URL" -At -c "SELECT situacao FROM public.rts WHERE id = '${RT_ID}';")
RT_FREE_SIT=$(psql "$DATABASE_URL" -At -c "SELECT situacao FROM public.rts WHERE id = '${RT_DIR_FREE}';")
echo "   -> Resultado 5e-3 (inativação direta): emp_dl=${EMP_DL_SIT}, rt_linked=${RT_ID_SIT}, rt_free=${RT_FREE_SIT}"

if [[ "$EMP_DL_SIT" == "Inativo" ]] || ! grep -q "BLOCKING_LINKS_EXIST" "$OUT_DIR_EMP_BLK"; then
  echo "FALHA (5e-3): Inativação direta de empreendedor com vínculo deveria falhar com BLOCKING_LINKS_EXIST." >&2
  exit 1
fi
if [[ "$RT_ID_SIT" == "Inativo" ]] || ! grep -q "BLOCKING_LINKS_EXIST" "$OUT_DIR_RT_BLK"; then
  echo "FALHA (5e-3): Inativação direta de RT com vínculo deveria falhar com BLOCKING_LINKS_EXIST." >&2
  exit 1
fi
if [[ "$RT_FREE_SIT" != "Inativo" ]]; then
  echo "FALHA (5e-3): Inativação direta de RT sem vínculos bloqueantes deveria ser permitida (situacao=${RT_FREE_SIT})." >&2
  exit 1
fi

echo "==> 6. Caso (d): Duas chamadas concorrentes com mesma idempotency_key e JTIs distintos..."
HASH_CONC=$(printf 'c%.0s' {1..64})
OUT_I1=$(make_tmp)
OUT_I2=$(make_tmp)

psql "$DATABASE_URL" -At >"$OUT_I1" 2>&1 <<SQL &
SELECT public.s2s_criar_solicitacao_alteracao(
  'notifica', 'notifica-k1', gen_random_uuid(), 'propor_alteracao_rt', '${IDEM_CONC}', '${HASH_CONC}',
  'analista.conc', '00042', '${RT_ID}', '{"nome":"RT Concorrente"}'::jsonb, 'Teste corrida idempotência', NULL, NULL
);
SQL
PID_I1=$!

psql "$DATABASE_URL" -At >"$OUT_I2" 2>&1 <<SQL &
SELECT public.s2s_criar_solicitacao_alteracao(
  'notifica', 'notifica-k1', gen_random_uuid(), 'propor_alteracao_rt', '${IDEM_CONC}', '${HASH_CONC}',
  'analista.conc', '00042', '${RT_ID}', '{"nome":"RT Concorrente"}'::jsonb, 'Teste corrida idempotência', NULL, NULL
);
SQL
PID_I2=$!

wait "$PID_I1" || true
wait "$PID_I2" || true

SOLIC_CONC_CNT=$(psql "$DATABASE_URL" -At -c "SELECT count(*) FROM public.integracao_s2s_solicitacoes WHERE sistema_origem = 'notifica' AND idempotency_key = '${IDEM_CONC}';")
SOLIC_CONC_IDS=$(psql "$DATABASE_URL" -At -c "SELECT COALESCE(string_agg(id::text, ','), '') FROM public.integracao_s2s_solicitacoes WHERE sistema_origem = 'notifica' AND idempotency_key = '${IDEM_CONC}';")
echo "   -> Solicitações criadas para ${IDEM_CONC}: ${SOLIC_CONC_CNT} (${SOLIC_CONC_IDS})"
echo "   -> Sessão 1: $(cat "$OUT_I1")"
echo "   -> Sessão 2: $(cat "$OUT_I2")"

if [[ "$SOLIC_CONC_CNT" -ne 1 ]]; then
  echo "FALHA DE IDEMPOTÊNCIA CONCORRENTE: Esperava exatamente 1 solicitação, encontrou ${SOLIC_CONC_CNT}." >&2
  exit 1
fi

echo "==> CONCLUÍDO EM PROJETO DESCARTÁVEL (verifique o bloco de auditoria abaixo e elimine o projeto após os testes)."
