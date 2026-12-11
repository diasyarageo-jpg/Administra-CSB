// src/components/IntegracaoPoliticaClassificaPanel.tsx
import React, { useCallback, useEffect, useState } from 'react';
import {
  ClassificaEmpreendedorPolicy,
  PolicyFetchResult,
  PolicyUpdateResult,
  TARGET_S2S_MODO,
  TARGET_S2S_OPERACAO,
  TARGET_S2S_SISTEMA,
  fetchClassificaEmpreendedorPolicy,
  updateClassificaEmpreendedorPolicy
} from '../services/s2sPoliticasAdminService';

export interface IntegracaoPoliticaClassificaPanelProps {
  canManage: boolean;
  supabaseConfigured: boolean;
  onNotify?: (msg: string) => void;
  // Props opcionais para injeção em testes unitários
  initialPolicy?: ClassificaEmpreendedorPolicy | null;
  initialLoading?: boolean;
  initialError?: string | null;
  initialResultMessage?: string | null;
  initialConfirmActivateOpen?: boolean;
  onFetchPolicy?: () => Promise<PolicyFetchResult>;
  onUpdatePolicy?: (input: {
    ativo: boolean;
    motivo?: string | null;
    currentPolicy?: ClassificaEmpreendedorPolicy | null;
  }) => Promise<PolicyUpdateResult>;
}

function formatAuditTimestamp(value: string | null): string {
  if (!value) return '—';
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return parsed.toLocaleString('pt-BR');
}

export const IntegracaoPoliticaClassificaPanel: React.FC<IntegracaoPoliticaClassificaPanelProps> = ({
  canManage,
  supabaseConfigured,
  onNotify,
  initialPolicy,
  initialLoading,
  initialError = null,
  initialResultMessage = null,
  initialConfirmActivateOpen = false,
  onFetchPolicy,
  onUpdatePolicy
}) => {
  const hasInitialPolicyProp = initialPolicy !== undefined;

  const [policy, setPolicy] = useState<ClassificaEmpreendedorPolicy | null>(
    hasInitialPolicyProp ? initialPolicy : null
  );
  const [allowlistStatus, setAllowlistStatus] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(
    initialLoading !== undefined
      ? initialLoading
      : Boolean(canManage && (supabaseConfigured || onFetchPolicy) && !hasInitialPolicyProp)
  );
  const [saving, setSaving] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(initialError);
  const [resultMessage, setResultMessage] = useState<string | null>(initialResultMessage);

  const [confirmActivateOpen, setConfirmActivateOpen] = useState<boolean>(
    Boolean(initialConfirmActivateOpen)
  );
  const [confirmActivateChecked, setConfirmActivateChecked] = useState<boolean>(false);
  const [motivoInput, setMotivoInput] = useState<string>('');

  const loadPolicy = useCallback(async () => {
    if (!canManage) return;
    if (!supabaseConfigured && !onFetchPolicy) {
      setErrorMessage(
        'Base central não configurada neste ambiente para consultar políticas S2S.'
      );
      setLoading(false);
      return;
    }

    setLoading(true);
    setErrorMessage(null);
    const result = onFetchPolicy
      ? await onFetchPolicy()
      : await fetchClassificaEmpreendedorPolicy();

    setLoading(false);
    if (!result.ok || !result.policy) {
      const codeSuffix = result.code ? ` [${result.code}]` : '';
      setErrorMessage(
        `${result.error || 'Falha ao consultar a política S2S no servidor.'}${codeSuffix}`
      );
      // Preserva o estado anterior de `policy` caso já tenha sido carregado
      return;
    }

    setPolicy(result.policy);
    setAllowlistStatus(result.allowlistStatus ?? null);
  }, [canManage, supabaseConfigured, onFetchPolicy]);

  useEffect(() => {
    if (!canManage) {
      setLoading(false);
      return;
    }
    if (hasInitialPolicyProp || initialError !== null || initialLoading !== undefined) {
      return;
    }
    if (!supabaseConfigured && !onFetchPolicy) {
      return;
    }
    void loadPolicy();
  }, [canManage, supabaseConfigured, onFetchPolicy, hasInitialPolicyProp, initialError, initialLoading, loadPolicy]);

  const handleOpenActivateConfirmation = () => {
    if (!canManage || !policy || policy.ativo || saving) return;
    setErrorMessage(null);
    setResultMessage(null);
    setConfirmActivateChecked(false);
    setConfirmActivateOpen(true);
  };

  const handleCancelActivateConfirmation = () => {
    if (saving) return;
    setConfirmActivateOpen(false);
    setConfirmActivateChecked(false);
  };

  const handleConfirmActivate = async () => {
    if (!canManage || !policy || policy.ativo || !confirmActivateChecked || saving) {
      return;
    }
    setSaving(true);
    setErrorMessage(null);
    setResultMessage(null);

    const payload = {
      ativo: true,
      motivo: motivoInput.trim() || null,
      currentPolicy: policy
    };

    const result = onUpdatePolicy
      ? await onUpdatePolicy(payload)
      : await updateClassificaEmpreendedorPolicy(payload);

    setSaving(false);

    if (!result.ok || !result.policy) {
      const codeSuffix = result.code ? ` [${result.code}]` : '';
      const msg = `${
        result.error || 'Não foi possível ativar a política. O estado anterior foi mantido.'
      }${codeSuffix}`;
      setErrorMessage(msg);
      onNotify?.(msg);
      // Mantém `policy` inalterada se a chamada falhar
      return;
    }

    setPolicy(result.policy);
    setConfirmActivateOpen(false);
    setConfirmActivateChecked(false);
    setMotivoInput('');
    const successMsg = `Política ${TARGET_S2S_SISTEMA} + ${TARGET_S2S_OPERACAO} ativada em modo ${TARGET_S2S_MODO}.`;
    setResultMessage(successMsg);
    onNotify?.(successMsg);
  };

  const handleDeactivate = async () => {
    if (!canManage || !policy || !policy.ativo || saving) {
      return;
    }
    setSaving(true);
    setErrorMessage(null);
    setResultMessage(null);

    const payload = {
      ativo: false,
      motivo: motivoInput.trim() || null,
      currentPolicy: policy
    };

    const result = onUpdatePolicy
      ? await onUpdatePolicy(payload)
      : await updateClassificaEmpreendedorPolicy(payload);

    setSaving(false);

    if (!result.ok || !result.policy) {
      const codeSuffix = result.code ? ` [${result.code}]` : '';
      const msg = `${
        result.error || 'Não foi possível desativar a política. O estado anterior foi mantido.'
      }${codeSuffix}`;
      setErrorMessage(msg);
      onNotify?.(msg);
      // Mantém `policy` inalterada se a chamada falhar
      return;
    }

    setPolicy(result.policy);
    setConfirmActivateOpen(false);
    setConfirmActivateChecked(false);
    setMotivoInput('');
    const successMsg = `Política ${TARGET_S2S_SISTEMA} + ${TARGET_S2S_OPERACAO} desativada com segurança.`;
    setResultMessage(successMsg);
    onNotify?.(successMsg);
  };

  const statusLabel = !policy
    ? loading
      ? 'Consultando servidor'
      : 'Indisponível'
    : policy.ativo
    ? 'Ativa'
    : policy.configurada
    ? 'Inativa (bloqueada)'
    : 'Inativa (não configurada)';

  const statusBadgeClass = !policy
    ? 'gray'
    : policy.ativo
    ? 'green'
    : 'amber';

  return (
    <div
      className="panel"
      style={{ marginBottom: '20px' }}
      data-testid="s2s-politica-classifica-panel"
    >
      <div className="panel-head" style={{ gap: '12px', flexWrap: 'wrap' }}>
        <div>
          <h3>Política S2S · Integração Classifica</h3>
          <small style={{ display: 'block', marginTop: '4px', fontSize: '13px', color: '#475569' }}>
            Controle administrativo exclusivo da operação{' '}
            <code>{TARGET_S2S_OPERACAO}</code> para o sistema{' '}
            <code>{TARGET_S2S_SISTEMA}</code> via sessão autenticada.
          </small>
        </div>

        {canManage && (
          <button
            type="button"
            className="btn light small"
            style={{ whiteSpace: 'nowrap' }}
            disabled={loading || saving || (!supabaseConfigured && !onFetchPolicy)}
            onClick={() => void loadPolicy()}
          >
            {loading ? 'Consultando...' : 'Atualizar estado'}
          </button>
        )}
      </div>

      <div className="panel-body">
        {!canManage ? (
          <div className="notice amber" data-testid="s2s-politica-restricted">
            <strong>Acesso restrito a Administrador ativo:</strong> Apenas usuários com perfil{' '}
            <b>Administrador</b> em situação <b>Ativo</b> e sessão válida podem consultar ou
            alterar a política S2S do Classifica. A autorização final é validada no servidor.
          </div>
        ) : (
          <>
            <div className="notice slate" style={{ marginBottom: '14px' }}>
              <strong>Regra padrão (bloqueado por padrão):</strong> Este painel gerencia somente{' '}
              <code>{TARGET_S2S_SISTEMA}</code> + <code>{TARGET_S2S_OPERACAO}</code> sempre em modo{' '}
              <code>{TARGET_S2S_MODO}</code>. Políticas de outros sistemas e operações não são
              criadas nem alteradas aqui.
            </div>

            {!supabaseConfigured && !onFetchPolicy && !policy && (
              <div className="notice amber" style={{ marginBottom: '14px' }}>
                Base central não configurada neste navegador. Conecte o ambiente institucional para
                consultar ou alterar a política S2S no servidor.
              </div>
            )}

            {errorMessage && (
              <div
                className="notice"
                role="alert"
                data-testid="s2s-politica-error"
                style={{
                  marginBottom: '14px',
                  borderColor: '#fecdd3',
                  background: '#fff1f2',
                  color: '#9f1239'
                }}
              >
                <strong style={{ display: 'block', marginBottom: '2px' }}>
                  Erro na operação administrativa S2S
                </strong>
                <span>{errorMessage}</span>
              </div>
            )}

            {resultMessage && (
              <div
                className="notice green"
                role="status"
                data-testid="s2s-politica-result"
                style={{ marginBottom: '14px' }}
              >
                <strong style={{ display: 'block', marginBottom: '2px' }}>
                  Operação concluída
                </strong>
                <span>{resultMessage}</span>
              </div>
            )}

            {loading && !policy ? (
              <div
                className="notice slate"
                data-testid="s2s-politica-loading"
                style={{ marginBottom: '10px' }}
              >
                Consultando estado atual da política <code>{TARGET_S2S_SISTEMA}</code> +{' '}
                <code>{TARGET_S2S_OPERACAO}</code> no servidor...
              </div>
            ) : policy ? (
              <div>
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))',
                    gap: '12px',
                    padding: '14px',
                    borderRadius: '12px',
                    background: '#f8fafc',
                    border: '1px solid #e2e8f0',
                    marginBottom: '14px'
                  }}
                >
                  <div>
                    <div
                      style={{
                        fontSize: '12px',
                        textTransform: 'uppercase',
                        letterSpacing: '0.45px',
                        color: '#475569',
                        fontWeight: 800,
                        marginBottom: '4px'
                      }}
                    >
                      Sistema de origem
                    </div>
                    <div style={{ fontSize: '14px', fontWeight: 800, color: '#0f172a' }}>
                      <code>{policy.sistemaOrigem}</code>
                    </div>
                  </div>

                  <div>
                    <div
                      style={{
                        fontSize: '12px',
                        textTransform: 'uppercase',
                        letterSpacing: '0.45px',
                        color: '#475569',
                        fontWeight: 800,
                        marginBottom: '4px'
                      }}
                    >
                      Operação autorizada
                    </div>
                    <div style={{ fontSize: '14px', fontWeight: 800, color: '#0f172a' }}>
                      <code>{policy.operacao}</code>
                    </div>
                  </div>

                  <div>
                    <div
                      style={{
                        fontSize: '12px',
                        textTransform: 'uppercase',
                        letterSpacing: '0.45px',
                        color: '#475569',
                        fontWeight: 800,
                        marginBottom: '4px'
                      }}
                    >
                      Modo obrigatório
                    </div>
                    <div style={{ fontSize: '14px', fontWeight: 800, color: '#0f172a' }}>
                      <code>{policy.modo}</code>
                    </div>
                  </div>

                  <div>
                    <div
                      style={{
                        fontSize: '12px',
                        textTransform: 'uppercase',
                        letterSpacing: '0.45px',
                        color: '#475569',
                        fontWeight: 800,
                        marginBottom: '4px'
                      }}
                    >
                      Estado atual
                    </div>
                    <div>
                      <span
                        className={`badge ${statusBadgeClass}`}
                        data-testid="s2s-politica-status-badge"
                      >
                        {statusLabel}
                      </span>
                    </div>
                  </div>
                </div>

                {policy.modoAtualBanco && policy.modoAtualBanco !== TARGET_S2S_MODO && (
                  <div className="notice amber" style={{ marginBottom: '14px' }}>
                    O registro atual no banco possui modo <code>{policy.modoAtualBanco}</code>.
                    Qualquer atualização por esta tela definirá o modo obrigatório{' '}
                    <code>{TARGET_S2S_MODO}</code>.
                  </div>
                )}

                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
                    gap: '10px',
                    fontSize: '13.5px',
                    lineHeight: 1.5,
                    color: '#334155',
                    marginBottom: '16px',
                    fontVariantNumeric: 'tabular-nums'
                  }}
                >
                  <div>
                    <b>Registro no banco:</b>{' '}
                    {policy.configurada ? 'Configurado' : 'Ainda não criado (bloqueado por padrão)'}
                  </div>
                  <div>
                    <b>Última atualização:</b> {formatAuditTimestamp(policy.updatedAt)}
                  </div>
                  <div>
                    <b>Atualizado por:</b> {policy.atualizadoPorLogin || '—'}
                  </div>
                  {allowlistStatus && (
                    <div>
                      <b>Situação na allowlist:</b> <code>{allowlistStatus}</code>
                    </div>
                  )}
                  {policy.motivoUltimaAlteracao && (
                    <div style={{ gridColumn: '1 / -1' }}>
                      <b>Último motivo registrado:</b> {policy.motivoUltimaAlteracao}
                    </div>
                  )}
                </div>

                {!policy.ativo ? (
                  <div>
                    {!confirmActivateOpen ? (
                      <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          className="btn green"
                          style={{ whiteSpace: 'nowrap' }}
                          disabled={saving || loading}
                          onClick={handleOpenActivateConfirmation}
                          data-testid="s2s-politica-ativar-btn"
                        >
                          Ativar política
                        </button>
                        <span style={{ fontSize: '13px', color: '#475569' }}>
                          Exige confirmação explícita antes de liberar a execução direta.
                        </span>
                      </div>
                    ) : (
                      <div
                        className="notice amber"
                        data-testid="s2s-politica-confirm-box"
                        style={{ display: 'grid', gap: '12px' }}
                      >
                        <div>
                          <strong style={{ display: 'block', marginBottom: '4px' }}>
                            Confirmação explícita de ativação
                          </strong>
                          <span>
                            Ao confirmar, o sistema <code>{TARGET_S2S_SISTEMA}</code> passará a
                            poder executar <code>{TARGET_S2S_OPERACAO}</code> diretamente no
                            Administra em modo <code>{TARGET_S2S_MODO}</code>. Nenhuma outra
                            operação ou sistema será afetado.
                          </span>
                        </div>

                        <div>
                          <label
                            htmlFor="s2s-politica-motivo-ativar"
                            style={{
                              display: 'block',
                              fontSize: '13px',
                              fontWeight: 700,
                              marginBottom: '5px'
                            }}
                          >
                            Motivo da alteração (opcional, registrado em auditoria)
                          </label>
                          <input
                            id="s2s-politica-motivo-ativar"
                            type="text"
                            className="input"
                            maxLength={240}
                            disabled={saving}
                            value={motivoInput}
                            onChange={e => setMotivoInput(e.target.value)}
                            placeholder="Ex.: Liberação controlada do cadastro de empreendedor pelo Classifica"
                          />
                        </div>

                        <label
                          style={{
                            display: 'flex',
                            alignItems: 'flex-start',
                            gap: '8px',
                            fontSize: '13.5px',
                            lineHeight: 1.45,
                            cursor: saving ? 'not-allowed' : 'pointer'
                          }}
                        >
                          <input
                            type="checkbox"
                            disabled={saving}
                            checked={confirmActivateChecked}
                            onChange={e => setConfirmActivateChecked(e.target.checked)}
                            data-testid="s2s-politica-confirm-checkbox"
                            style={{ marginTop: '3px' }}
                          />
                          <span>
                            Confirmo que desejo ativar somente{' '}
                            <code>{TARGET_S2S_SISTEMA}</code> + <code>{TARGET_S2S_OPERACAO}</code>{' '}
                            em modo <code>{TARGET_S2S_MODO}</code>.
                          </span>
                        </label>

                        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            className="btn green"
                            style={{ whiteSpace: 'nowrap' }}
                            disabled={!confirmActivateChecked || saving}
                            onClick={() => void handleConfirmActivate()}
                            data-testid="s2s-politica-confirmar-ativacao-btn"
                          >
                            {saving ? 'Ativando...' : 'Confirmar ativação'}
                          </button>
                          <button
                            type="button"
                            className="btn light"
                            style={{ whiteSpace: 'nowrap' }}
                            disabled={saving}
                            onClick={handleCancelActivateConfirmation}
                            data-testid="s2s-politica-cancelar-ativacao-btn"
                          >
                            Cancelar
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                ) : (
                  <div style={{ display: 'grid', gap: '12px' }}>
                    <div>
                      <label
                        htmlFor="s2s-politica-motivo-desativar"
                        style={{
                          display: 'block',
                          fontSize: '13px',
                          fontWeight: 700,
                          color: '#334155',
                          marginBottom: '5px'
                        }}
                      >
                        Motivo da desativação (opcional, registrado em auditoria)
                      </label>
                      <input
                        id="s2s-politica-motivo-desativar"
                        type="text"
                        className="input"
                        maxLength={240}
                        disabled={saving}
                        value={motivoInput}
                        onChange={e => setMotivoInput(e.target.value)}
                        placeholder="Ex.: Bloqueio preventivo ou encerramento da janela de integração"
                      />
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className="btn danger"
                        style={{ whiteSpace: 'nowrap' }}
                        disabled={saving || loading}
                        onClick={() => void handleDeactivate()}
                        data-testid="s2s-politica-desativar-btn"
                      >
                        {saving ? 'Desativando...' : 'Desativar política'}
                      </button>
                      <span style={{ fontSize: '13px', color: '#475569' }}>
                        Mantém o modo <code>{TARGET_S2S_MODO}</code> e bloqueia novas chamadas do
                        Classifica para esta operação.
                      </span>
                    </div>
                  </div>
                )}
              </div>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
};
