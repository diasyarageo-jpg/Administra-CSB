// src/components/SolicitacoesS2sAdminPanel.tsx
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  S2sBlockingLinksSummary,
  S2sSolicitacaoAdminItem,
  S2sSolicitacaoDecisao,
  S2sSolicitacaoEntidade,
  S2sSolicitacaoSistema,
  S2sSolicitacaoStatus,
  S2sSolicitacaoTipo,
  SolicitacaoDecisaoResult,
  SolicitacaoDetailResult,
  SolicitacoesListResult,
  SolicitacoesS2sFilterInput,
  decideAdminSolicitacaoS2s,
  fetchAdminSolicitacaoS2sDetalhe,
  fetchAdminSolicitacoesS2s
} from '../services/s2sSolicitacoesAdminService';

export interface SolicitacoesS2sAdminPanelProps {
  canManage: boolean;
  supabaseConfigured: boolean;
  onNotify?: (msg: string) => void;
  initialSolicitacoes?: S2sSolicitacaoAdminItem[];
  initialSelectedSolicitacao?: S2sSolicitacaoAdminItem | null;
  initialLoading?: boolean;
  initialError?: string | null;
  initialResultMessage?: string | null;
  onFetchList?: (filters?: SolicitacoesS2sFilterInput) => Promise<SolicitacoesListResult>;
  onFetchDetail?: (id: string) => Promise<SolicitacaoDetailResult>;
  onDecide?: (input: {
    solicitacaoId: string;
    decisao: S2sSolicitacaoDecisao;
    observacao: string;
  }) => Promise<SolicitacaoDecisaoResult>;
}

const ENTIDADE_LABELS: Record<string, string> = {
  empreendedor: 'Empreendedor',
  empreendimento: 'Empreendimento',
  barragem: 'Barragem',
  rt: 'Responsável Técnico'
};

const OPERACAO_LABELS: Record<string, string> = {
  propor_alteracao_empreendedor: 'Alteração de Empreendedor',
  propor_alteracao_empreendimento_vinculado: 'Alteração de Empreendimento vinculado',
  propor_alteracao_barragem: 'Alteração de Barragem',
  propor_alteracao_rt: 'Alteração de Responsável Técnico',
  propor_exclusao_empreendedor: 'Inativação controlada de Empreendedor',
  propor_exclusao_empreendimento: 'Inativação controlada de Empreendimento',
  propor_exclusao_barragem: 'Inativação controlada de Barragem',
  propor_exclusao_rt: 'Inativação controlada de RT'
};

function formatDateTime(value: string | null | undefined): string {
  if (!value) return '—';
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return parsed.toLocaleString('pt-BR');
}

function formatDisplayValue(value: unknown): string {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'boolean') return value ? 'Sim' : 'Não';
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

function getStatusBadgeClass(status: string): string {
  switch (status) {
    case 'Pendente':
      return 'amber';
    case 'Aprovada':
      return 'green';
    case 'Rejeitada':
      return 'red';
    case 'Cancelada':
    default:
      return 'gray';
  }
}

function renderBlockingLinksSummary(vinculos: S2sBlockingLinksSummary | null): React.ReactNode {
  if (!vinculos) {
    return (
      <div className="notice slate">
        Verificação de vínculos indisponível no registro armazenado. Reabra os detalhes para
        revalidar antes de decidir.
      </div>
    );
  }

  return (
    <div
      className={`notice ${vinculos.hasBlockingLinks ? 'amber' : 'green'}`}
      data-testid="s2s-solicitacao-vinculos-box"
    >
      <strong style={{ display: 'block', marginBottom: '6px' }}>
        {vinculos.hasBlockingLinks
          ? `Exclusão/inativação bloqueada: ${vinculos.totalLinks} vínculo(s) oficial(is) ativo(s) encontrado(s)`
          : 'Nenhum vínculo bloqueante encontrado na última verificação'}
      </strong>
      {vinculos.links.length > 0 && (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
            gap: '8px',
            fontSize: '13px',
            fontVariantNumeric: 'tabular-nums'
          }}
        >
          {vinculos.links.map((item, idx) => (
            <div key={`${item.tipo}-${item.tabela}-${idx}`}>
              <span>{item.tipo}:</span> <b>{item.quantidade}</b>
              {item.ids.length > 0 && (
                <div style={{ fontSize: '12px', color: '#475569' }}>
                  IDs: <code>{item.ids.slice(0, 3).join(', ')}</code>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export const SolicitacoesS2sAdminPanel: React.FC<SolicitacoesS2sAdminPanelProps> = ({
  canManage,
  supabaseConfigured,
  onNotify,
  initialSolicitacoes,
  initialSelectedSolicitacao = null,
  initialLoading,
  initialError = null,
  initialResultMessage = null,
  onFetchList,
  onFetchDetail,
  onDecide
}) => {
  const hasInitialData = initialSolicitacoes !== undefined;

  const [items, setItems] = useState<S2sSolicitacaoAdminItem[]>(
    hasInitialData ? initialSolicitacoes : []
  );
  const [selected, setSelected] = useState<S2sSolicitacaoAdminItem | null>(
    initialSelectedSolicitacao
  );
  const [loadingList, setLoadingList] = useState<boolean>(
    initialLoading !== undefined
      ? initialLoading
      : Boolean(canManage && (supabaseConfigured || onFetchList) && !hasInitialData)
  );
  const [loadingDetail, setLoadingDetail] = useState<boolean>(false);
  const [submitting, setSubmitting] = useState<boolean>(false);

  const [statusFilter, setStatusFilter] = useState<S2sSolicitacaoStatus | ''>('Pendente');
  const [tipoFilter, setTipoFilter] = useState<S2sSolicitacaoTipo | ''>('');
  const [entidadeFilter, setEntidadeFilter] = useState<S2sSolicitacaoEntidade | ''>('');
  const [sistemaFilter, setSistemaFilter] = useState<S2sSolicitacaoSistema | ''>('');

  const [observacao, setObservacao] = useState<string>('');
  const [errorMessage, setErrorMessage] = useState<string | null>(initialError);
  const [blockingLinksError, setBlockingLinksError] = useState<S2sBlockingLinksSummary | null>(null);
  const [resultMessage, setResultMessage] = useState<string | null>(initialResultMessage);

  const loadList = useCallback(async () => {
    if (!canManage) return;
    if (!supabaseConfigured && !onFetchList) {
      setErrorMessage('Base central não configurada neste ambiente para consultar solicitações.');
      setLoadingList(false);
      return;
    }

    setLoadingList(true);
    setErrorMessage(null);
    const filters: SolicitacoesS2sFilterInput = {
      status: statusFilter,
      tipoSolicitacao: tipoFilter,
      entidadeTipo: entidadeFilter,
      sistemaOrigem: sistemaFilter,
      limit: 100
    };

    const result = onFetchList
      ? await onFetchList(filters)
      : await fetchAdminSolicitacoesS2s(filters);

    setLoadingList(false);
    if (!result.ok || !result.solicitacoes) {
      const suffix = result.code ? ` [${result.code}]` : '';
      setErrorMessage(
        `${result.error || 'Falha ao carregar fila de solicitações de integração.'}${suffix}`
      );
      return;
    }

    setItems(result.solicitacoes);
  }, [
    canManage,
    supabaseConfigured,
    onFetchList,
    statusFilter,
    tipoFilter,
    entidadeFilter,
    sistemaFilter
  ]);

  useEffect(() => {
    if (!canManage) {
      setLoadingList(false);
      return;
    }
    if (hasInitialData || initialError !== null || initialLoading !== undefined) {
      return;
    }
    if (!supabaseConfigured && !onFetchList) {
      return;
    }
    void loadList();
  }, [canManage, supabaseConfigured, onFetchList, hasInitialData, initialError, initialLoading, loadList]);

  const handleSelectItem = async (item: S2sSolicitacaoAdminItem) => {
    setSelected(item);
    setErrorMessage(null);
    setBlockingLinksError(null);
    setResultMessage(null);
    setObservacao('');

    if (!supabaseConfigured && !onFetchDetail) return;
    setLoadingDetail(true);
    const res = onFetchDetail
      ? await onFetchDetail(item.id)
      : await fetchAdminSolicitacaoS2sDetalhe(item.id);
    setLoadingDetail(false);
    if (res.ok && res.solicitacao) {
      setSelected(res.solicitacao);
    } else if (!res.ok) {
      const suffix = res.code ? ` [${res.code}]` : '';
      setErrorMessage(
        `${res.error || 'Não foi possível atualizar os detalhes da solicitação.'}${suffix}`
      );
    }
  };

  const handleDecision = async (decisao: S2sSolicitacaoDecisao) => {
    if (!canManage || !selected || selected.status !== 'Pendente' || submitting) return;
    const trimmedObs = observacao.trim();
    if (trimmedObs.length < 5) {
      setErrorMessage(
        'Informe uma justificativa administrativa (mínimo de 5 caracteres) para registrar a decisão.'
      );
      return;
    }

    setSubmitting(true);
    setErrorMessage(null);
    setBlockingLinksError(null);
    setResultMessage(null);

    const payload = {
      solicitacaoId: selected.id,
      decisao,
      observacao: trimmedObs
    };

    const res = onDecide ? await onDecide(payload) : await decideAdminSolicitacaoS2s(payload);
    setSubmitting(false);

    if (!res.ok) {
      const suffix = res.code ? ` [${res.code}]` : '';
      const msg = `${res.error || 'Não foi possível concluir a análise da solicitação.'}${suffix}`;
      setErrorMessage(msg);
      if (res.vinculosBloqueantes) {
        setBlockingLinksError(res.vinculosBloqueantes);
      }
      onNotify?.(msg);
      return;
    }

    const msg =
      decisao === 'aprovar'
        ? selected.tipoSolicitacao === 'EXCLUSAO'
          ? 'Solicitação aprovada: registro marcado como Inativo com preservação de histórico.'
          : 'Solicitação aprovada: alteração aplicada no cadastro mestre e auditada.'
        : 'Solicitação rejeitada e registrada no histórico sem alterar o cadastro mestre.';
    setResultMessage(msg);
    setObservacao('');
    onNotify?.(msg);

    if (supabaseConfigured || onFetchDetail) {
      const detailRes = onFetchDetail
        ? await onFetchDetail(selected.id)
        : await fetchAdminSolicitacaoS2sDetalhe(selected.id);
      if (detailRes.ok && detailRes.solicitacao) {
        setSelected(detailRes.solicitacao);
      }
    }
    if (supabaseConfigured || onFetchList) {
      await loadList();
    }
  };

  const diffRows = useMemo(() => {
    if (!selected || selected.tipoSolicitacao !== 'ALTERACAO') return [];
    const keys = Array.from(
      new Set([
        ...selected.camposPropostos,
        ...Object.keys(selected.dadosPropostos || {})
      ])
    );
    return keys.map(key => ({
      campo: key,
      atual: selected.dadosAtuaisResumo ? selected.dadosAtuaisResumo[key] : undefined,
      proposto: selected.dadosPropostos ? selected.dadosPropostos[key] : undefined
    }));
  }, [selected]);

  const effectiveVinculos = blockingLinksError || selected?.vinculosVerificados || null;
  const approvalBlockedByLinks = Boolean(
    selected?.tipoSolicitacao === 'EXCLUSAO' && effectiveVinculos?.hasBlockingLinks
  );

  return (
    <div
      className="panel"
      style={{ marginBottom: '20px' }}
      data-testid="s2s-solicitacoes-admin-panel"
    >
      <div className="panel-head" style={{ gap: '12px', flexWrap: 'wrap' }}>
        <div>
          <h3>Fila de Solicitações de Alteração e Exclusão Controlada</h3>
          <small style={{ display: 'block', marginTop: '4px', fontSize: '13px', color: '#475569' }}>
            Propostas enviadas por sistemas externos integrados. Nenhuma alteração ou inativação é
            efetivada sem aprovação explícita de Administrador ativo.
          </small>
        </div>

        {canManage && (
          <button
            type="button"
            className="btn light small"
            style={{ whiteSpace: 'nowrap' }}
            disabled={loadingList || submitting || (!supabaseConfigured && !onFetchList)}
            onClick={() => void loadList()}
            data-testid="s2s-solicitacoes-refresh-btn"
          >
            {loadingList ? 'Atualizando...' : 'Atualizar fila'}
          </button>
        )}
      </div>

      <div className="panel-body">
        {!canManage ? (
          <div className="notice amber" data-testid="s2s-solicitacoes-restricted">
            <strong>Acesso restrito a Administrador ativo:</strong> Apenas Administrador ativo no
            Administra pode visualizar propostas recebidas de sistemas externos e aprovar ou
            rejeitar alterações e inativações controladas.
          </div>
        ) : (
          <>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))',
                gap: '10px',
                marginBottom: '14px'
              }}
            >
              <div>
                <label
                  htmlFor="s2s-solicitacoes-status-filter"
                  style={{ display: 'block', fontSize: '12.5px', fontWeight: 700, marginBottom: '4px', color: '#334155' }}
                >
                  Situação
                </label>
                <select
                  id="s2s-solicitacoes-status-filter"
                  className="input"
                  value={statusFilter}
                  onChange={e => setStatusFilter(e.target.value as S2sSolicitacaoStatus | '')}
                >
                  <option value="">Todas</option>
                  <option value="Pendente">Pendente</option>
                  <option value="Aprovada">Aprovada</option>
                  <option value="Rejeitada">Rejeitada</option>
                  <option value="Cancelada">Cancelada</option>
                </select>
              </div>

              <div>
                <label
                  htmlFor="s2s-solicitacoes-tipo-filter"
                  style={{ display: 'block', fontSize: '12.5px', fontWeight: 700, marginBottom: '4px', color: '#334155' }}
                >
                  Tipo de solicitação
                </label>
                <select
                  id="s2s-solicitacoes-tipo-filter"
                  className="input"
                  value={tipoFilter}
                  onChange={e => setTipoFilter(e.target.value as S2sSolicitacaoTipo | '')}
                >
                  <option value="">Todos</option>
                  <option value="ALTERACAO">Alteração cadastral</option>
                  <option value="EXCLUSAO">Exclusão / Inativação controlada</option>
                </select>
              </div>

              <div>
                <label
                  htmlFor="s2s-solicitacoes-entidade-filter"
                  style={{ display: 'block', fontSize: '12.5px', fontWeight: 700, marginBottom: '4px', color: '#334155' }}
                >
                  Entidade
                </label>
                <select
                  id="s2s-solicitacoes-entidade-filter"
                  className="input"
                  value={entidadeFilter}
                  onChange={e => setEntidadeFilter(e.target.value as S2sSolicitacaoEntidade | '')}
                >
                  <option value="">Todas</option>
                  <option value="empreendedor">Empreendedor</option>
                  <option value="empreendimento">Empreendimento</option>
                  <option value="barragem">Barragem</option>
                  <option value="rt">Responsável Técnico</option>
                </select>
              </div>

              <div>
                <label
                  htmlFor="s2s-solicitacoes-sistema-filter"
                  style={{ display: 'block', fontSize: '12.5px', fontWeight: 700, marginBottom: '4px', color: '#334155' }}
                >
                  Sistema solicitante
                </label>
                <select
                  id="s2s-solicitacoes-sistema-filter"
                  className="input"
                  value={sistemaFilter}
                  onChange={e => setSistemaFilter(e.target.value as S2sSolicitacaoSistema | '')}
                >
                  <option value="">Todos</option>
                  <option value="notifica">Notifica</option>
                  <option value="classifica">Classifica</option>
                  <option value="fiscaliza">Fiscaliza</option>
                </select>
              </div>
            </div>

            {errorMessage && (
              <div
                className="notice"
                role="alert"
                data-testid="s2s-solicitacoes-error"
                style={{
                  marginBottom: '14px',
                  borderColor: '#fecdd3',
                  background: '#fff1f2',
                  color: '#9f1239'
                }}
              >
                <strong style={{ display: 'block', marginBottom: '2px' }}>
                  Não foi possível concluir a operação
                </strong>
                <span>{errorMessage}</span>
              </div>
            )}

            {resultMessage && (
              <div
                className="notice green"
                role="status"
                data-testid="s2s-solicitacoes-result"
                style={{ marginBottom: '14px' }}
              >
                <strong style={{ display: 'block', marginBottom: '2px' }}>
                  Decisão registrada
                </strong>
                <span>{resultMessage}</span>
              </div>
            )}

            {loadingList && items.length === 0 ? (
              <div className="notice slate" data-testid="s2s-solicitacoes-loading">
                Consultando fila de solicitações cadastrais...
              </div>
            ) : items.length === 0 ? (
              <div className="notice slate" data-testid="s2s-solicitacoes-empty">
                Nenhuma solicitação encontrada para os filtros selecionados.
              </div>
            ) : (
              <div className="table-wrap" style={{ marginBottom: selected ? '18px' : 0 }}>
                <table className="table">
                  <thead>
                    <tr>
                      <th>Tipo / Entidade</th>
                      <th>Solicitante e origem</th>
                      <th>Justificativa</th>
                      <th>Situação</th>
                      <th>Ação</th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.map(item => {
                      const isSelected = selected?.id === item.id;
                      return (
                        <tr
                          key={item.id}
                          style={{
                            background: isSelected ? '#f0fdf4' : undefined
                          }}
                        >
                          <td>
                            <div className="td-main">
                              {OPERACAO_LABELS[item.operacao] || item.operacao}
                            </div>
                            <span className="td-sub">
                              {ENTIDADE_LABELS[item.entidadeTipo] || item.entidadeTipo} · ID{' '}
                              <code>{item.registroId}</code>
                            </span>
                            {item.entidadePaiId && (
                              <span className="td-sub">
                                Titular: <code>{item.entidadePaiId}</code>
                              </span>
                            )}
                          </td>

                          <td>
                            <div className="td-main" style={{ textTransform: 'capitalize' }}>
                              {item.sistemaOrigem}
                            </div>
                            <span className="td-sub">
                              {item.usuarioOrigem}
                              {item.matriculaOrigem ? ` · Mat. ${item.matriculaOrigem}` : ''}
                            </span>
                            <span className="td-sub" style={{ fontVariantNumeric: 'tabular-nums' }}>
                              {formatDateTime(item.solicitadoEm)}
                            </span>
                          </td>

                          <td style={{ maxWidth: '320px', fontSize: '13.5px', lineHeight: 1.45 }}>
                            {item.justificativa}
                          </td>

                          <td>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', alignItems: 'flex-start' }}>
                              <span className={`badge ${getStatusBadgeClass(item.status)}`}>
                                {item.status}
                              </span>
                              <span className={`badge ${item.tipoSolicitacao === 'EXCLUSAO' ? 'red' : 'blue'}`}>
                                {item.tipoSolicitacao === 'EXCLUSAO' ? 'Inativação' : 'Alteração'}
                              </span>
                            </div>
                          </td>

                          <td>
                            <button
                              type="button"
                              className="btn light small"
                              onClick={() => void handleSelectItem(item)}
                              data-testid={`s2s-solicitacao-abrir-${item.id}`}
                            >
                              {isSelected ? 'Selecionada' : 'Analisar'}
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            {selected && (
              <div
                style={{
                  border: '1px solid #cbd5e1',
                  borderRadius: '12px',
                  padding: '16px',
                  background: '#ffffff',
                  display: 'grid',
                  gap: '14px'
                }}
                data-testid="s2s-solicitacao-detalhe"
              >
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'flex-start',
                    gap: '12px',
                    flexWrap: 'wrap'
                  }}
                >
                  <div>
                    <div style={{ fontSize: '12px', fontWeight: 800, color: '#475569', textTransform: 'uppercase' }}>
                      Detalhe da solicitação · {selected.tipoSolicitacao}
                    </div>
                    <h4 style={{ margin: '4px 0 0', fontSize: '16px', color: '#0f172a' }}>
                      {OPERACAO_LABELS[selected.operacao] || selected.operacao}
                    </h4>
                  </div>

                  <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                    <span className={`badge ${getStatusBadgeClass(selected.status)}`}>
                      {selected.status}
                    </span>
                    <button
                      type="button"
                      className="btn light small"
                      onClick={() => setSelected(null)}
                    >
                      Fechar detalhe
                    </button>
                  </div>
                </div>

                {loadingDetail && (
                  <div className="notice slate">
                    Revalidando estado e vínculos oficiais no servidor...
                  </div>
                )}

                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
                    gap: '12px'
                  }}
                >
                  <div
                    style={{
                      padding: '12px',
                      borderRadius: '10px',
                      background: '#f8fafc',
                      border: '1px solid #e2e8f0'
                    }}
                  >
                    <div style={{ fontSize: '12px', fontWeight: 800, color: '#475569', textTransform: 'uppercase', marginBottom: '6px' }}>
                      Origem da solicitação (Sistema externo)
                    </div>
                    <div style={{ display: 'grid', gap: '4px', fontSize: '13.5px', color: '#1e293b' }}>
                      <div><b>Sistema:</b> {selected.sistemaOrigem}</div>
                      <div><b>Solicitante:</b> {selected.usuarioOrigem}</div>
                      <div><b>Matrícula:</b> {selected.matriculaOrigem || 'Não informada'}</div>
                      <div><b>Recebida em:</b> {formatDateTime(selected.solicitadoEm)}</div>
                      <div><b>Referência externa:</b> {selected.referenciaExterna || '—'}</div>
                      <div><b>Justificativa informada:</b> {selected.justificativa}</div>
                    </div>
                  </div>

                  <div
                    style={{
                      padding: '12px',
                      borderRadius: '10px',
                      background: '#f8fafc',
                      border: '1px solid #e2e8f0'
                    }}
                  >
                    <div style={{ fontSize: '12px', fontWeight: 800, color: '#475569', textTransform: 'uppercase', marginBottom: '6px' }}>
                      Análise administrativa (Administra)
                    </div>
                    <div style={{ display: 'grid', gap: '4px', fontSize: '13.5px', color: '#1e293b' }}>
                      <div><b>Entidade oficial:</b> {ENTIDADE_LABELS[selected.entidadeTipo] || selected.entidadeTipo}</div>
                      <div><b>ID oficial do registro:</b> <code>{selected.registroId}</code></div>
                      {selected.entidadePaiId && (
                        <div><b>ID do empreendedor titular:</b> <code>{selected.entidadePaiId}</code></div>
                      )}
                      <div><b>Analisado por:</b> {selected.analisadoPorLogin || 'Pendente de análise'}</div>
                      <div><b>Analisado em:</b> {formatDateTime(selected.analisadoEm)}</div>
                      <div><b>Parecer administrativo:</b> {selected.observacaoAnalise || '—'}</div>
                    </div>
                  </div>
                </div>

                {selected.tipoSolicitacao === 'ALTERACAO' ? (
                  <div>
                    <div style={{ fontSize: '13px', fontWeight: 800, color: '#0f172a', marginBottom: '8px' }}>
                      Comparativo de valores (atual sanitizado vs. proposto)
                    </div>
                    <div className="table-wrap">
                      <table className="table">
                        <thead>
                          <tr>
                            <th>Campo</th>
                            <th>Valor atual (resumo mascarado)</th>
                            <th>Valor proposto</th>
                          </tr>
                        </thead>
                        <tbody>
                          {diffRows.map(row => (
                            <tr key={row.campo}>
                              <td><code>{row.campo}</code></td>
                              <td>{formatDisplayValue(row.atual)}</td>
                              <td style={{ fontWeight: 600 }}>{formatDisplayValue(row.proposto)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                ) : (
                  <div>
                    <div style={{ fontSize: '13px', fontWeight: 800, color: '#0f172a', marginBottom: '8px' }}>
                      Verificação de vínculos bloqueantes
                    </div>
                    {renderBlockingLinksSummary(effectiveVinculos)}
                  </div>
                )}

                <div>
                  <div style={{ fontSize: '13px', fontWeight: 800, color: '#0f172a', marginBottom: '8px' }}>
                    Histórico do ciclo de vida
                  </div>
                  {selected.historico.length === 0 ? (
                    <div className="notice slate">Nenhum evento adicional registrado.</div>
                  ) : (
                    <div className="table-wrap">
                      <table className="table">
                        <thead>
                          <tr>
                            <th>Data/Hora</th>
                            <th>Evento</th>
                            <th>Transição</th>
                            <th>Responsável</th>
                            <th>Justificativa</th>
                          </tr>
                        </thead>
                        <tbody>
                          {selected.historico.map(ev => (
                            <tr key={ev.id}>
                              <td style={{ fontVariantNumeric: 'tabular-nums' }}>
                                {formatDateTime(ev.createdAt)}
                              </td>
                              <td><b>{ev.evento}</b></td>
                              <td>
                                {ev.statusAnterior ? `${ev.statusAnterior} → ` : ''}
                                {ev.statusNovo}
                              </td>
                              <td>
                                {ev.atorLogin}
                                {ev.atorMatricula ? ` (Mat. ${ev.atorMatricula})` : ''}
                                {ev.sistemaOrigem ? ` · ${ev.sistemaOrigem}` : ''}
                              </td>
                              <td>{ev.justificativa || '—'}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>

                {selected.status === 'Pendente' && (
                  <div
                    style={{
                      borderTop: '1px solid #e2e8f0',
                      paddingTop: '14px',
                      display: 'grid',
                      gap: '10px'
                    }}
                    data-testid="s2s-solicitacao-decisao-form"
                  >
                    <label
                      htmlFor="s2s-solicitacao-observacao"
                      style={{ fontSize: '13px', fontWeight: 700, color: '#0f172a' }}
                    >
                      Justificativa administrativa obrigatória (5 a 1000 caracteres)
                    </label>
                    <textarea
                      id="s2s-solicitacao-observacao"
                      className="input"
                      rows={3}
                      maxLength={1000}
                      disabled={submitting}
                      value={observacao}
                      onChange={e => setObservacao(e.target.value)}
                      placeholder="Registre o fundamento da aprovação ou rejeição administrativa..."
                    />
                    <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center' }}>
                      <button
                        type="button"
                        className="btn green"
                        disabled={submitting || approvalBlockedByLinks}
                        onClick={() => void handleDecision('aprovar')}
                        data-testid="s2s-solicitacao-aprovar-btn"
                      >
                        {submitting
                          ? 'Registrando...'
                          : selected.tipoSolicitacao === 'EXCLUSAO'
                          ? 'Aprovar inativação controlada'
                          : 'Aprovar alteração'}
                      </button>
                      <button
                        type="button"
                        className="btn danger"
                        disabled={submitting}
                        onClick={() => void handleDecision('rejeitar')}
                        data-testid="s2s-solicitacao-rejeitar-btn"
                      >
                        {submitting ? 'Registrando...' : 'Rejeitar solicitação'}
                      </button>
                      {approvalBlockedByLinks && (
                        <span style={{ fontSize: '13px', color: '#b45309', fontWeight: 600 }}>
                          Aprovação bloqueada enquanto existirem vínculos oficiais ativos.
                        </span>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
};
