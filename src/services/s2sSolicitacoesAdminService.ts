// src/services/s2sSolicitacoesAdminService.ts
import { supabase, isSupabaseConfigured } from './supabaseClient';
import { extractSafeErrorMessage } from './solicitacoesVistoriaService';

export const SOLICITACOES_S2S_ENDPOINT = '/api/v2/solicitacoes';

export type S2sSolicitacaoStatus = 'Pendente' | 'Aprovada' | 'Rejeitada' | 'Cancelada';
export type S2sSolicitacaoTipo = 'ALTERACAO' | 'EXCLUSAO';
export type S2sSolicitacaoEntidade = 'empreendedor' | 'empreendimento' | 'barragem' | 'rt';
export type S2sSolicitacaoSistema = 'notifica' | 'classifica' | 'fiscaliza';
export type S2sSolicitacaoDecisao = 'aprovar' | 'rejeitar';

export interface S2sBlockingLinkEntry {
  tipo: string;
  tabela: string;
  quantidade: number;
  ids: string[];
}

export interface S2sBlockingLinksSummary {
  hasBlockingLinks: boolean;
  totalLinks: number;
  links: S2sBlockingLinkEntry[];
}

export interface S2sSolicitacaoHistoricoItem {
  id: string;
  solicitacaoId: string;
  evento: string;
  statusAnterior: string | null;
  statusNovo: string;
  atorTipo: string;
  sistemaOrigem: string | null;
  atorLogin: string;
  atorMatricula: string | null;
  justificativa: string | null;
  createdAt: string;
}

export interface S2sSolicitacaoAdminItem {
  id: string;
  sistemaOrigem: string;
  operacao: string;
  tipoSolicitacao: S2sSolicitacaoTipo;
  entidadeTipo: S2sSolicitacaoEntidade | string;
  entidadePaiId: string | null;
  tabelaNome: string;
  registroId: string;
  usuarioOrigem: string;
  matriculaOrigem: string | null;
  referenciaExterna: string | null;
  justificativa: string;
  camposPropostos: string[];
  dadosPropostos: Record<string, unknown>;
  dadosAtuaisResumo: Record<string, unknown>;
  vinculosVerificados: S2sBlockingLinksSummary | null;
  status: S2sSolicitacaoStatus | string;
  solicitadoEm: string;
  canceladoEm: string | null;
  canceladoPorOrigem: string | null;
  motivoCancelamento: string | null;
  analisadoEm: string | null;
  analisadoPorLogin: string | null;
  observacaoAnalise: string | null;
  historicoId: string | null;
  historico: S2sSolicitacaoHistoricoItem[];
}

export interface SolicitacoesS2sFilterInput {
  status?: S2sSolicitacaoStatus | '';
  entidadeTipo?: S2sSolicitacaoEntidade | '';
  tipoSolicitacao?: S2sSolicitacaoTipo | '';
  sistemaOrigem?: S2sSolicitacaoSistema | '';
  limit?: number;
}

export interface SolicitacoesListResult {
  ok: boolean;
  status: number;
  code?: string;
  error?: string;
  solicitacoes?: S2sSolicitacaoAdminItem[];
}

export interface SolicitacaoDetailResult {
  ok: boolean;
  status: number;
  code?: string;
  error?: string;
  solicitacao?: S2sSolicitacaoAdminItem | null;
}

export interface SolicitacaoDecisaoResult {
  ok: boolean;
  status: number;
  code?: string;
  error?: string;
  solicitacaoId?: string;
  statusFinal?: string;
  historicoId?: string | null;
  analisadoPorLogin?: string | null;
  vinculosBloqueantes?: S2sBlockingLinksSummary | null;
}

export interface SolicitacoesAdminClientDeps {
  fetchImpl?: typeof fetch;
  getAuthHeaders?: (forceRefresh?: boolean) => Promise<Record<string, string>>;
  isConfigured?: () => boolean;
}

function toOptionalText(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    return trimmed ? trimmed : null;
  }
  if (typeof raw === 'number' || typeof raw === 'boolean') {
    return String(raw);
  }
  return null;
}

function toPlainObject(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  return { ...(raw as Record<string, unknown>) };
}

function normalizeBlockingLinks(raw: unknown): S2sBlockingLinksSummary | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const linksRaw = Array.isArray(obj.links) ? obj.links : [];
  const links: S2sBlockingLinkEntry[] = linksRaw
    .filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === 'object'))
    .map(entry => ({
      tipo: toOptionalText(entry.tipo) || 'vinculo',
      tabela: toOptionalText(entry.tabela) || '',
      quantidade: Number(entry.quantidade ?? 0) || 0,
      ids: Array.isArray(entry.ids)
        ? entry.ids.map(v => String(v || '').trim()).filter(Boolean)
        : []
    }));

  const totalLinks =
    Number(obj.totalLinks ?? obj.total_links ?? 0) ||
    links.reduce((acc, item) => acc + item.quantidade, 0);

  return {
    hasBlockingLinks: Boolean(obj.hasBlockingLinks ?? obj.has_blocking_links ?? (totalLinks > 0 || links.length > 0)),
    totalLinks,
    links
  };
}

function normalizeHistoricoEntry(raw: unknown): S2sSolicitacaoHistoricoItem | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const id = toOptionalText(obj.id);
  const solicitacaoId = toOptionalText(obj.solicitacaoId);
  if (!id || !solicitacaoId) return null;

  return {
    id,
    solicitacaoId,
    evento: toOptionalText(obj.evento) || 'ATUALIZADA',
    statusAnterior: toOptionalText(obj.statusAnterior),
    statusNovo: toOptionalText(obj.statusNovo) || '',
    atorTipo: toOptionalText(obj.atorTipo) || 'SISTEMA',
    sistemaOrigem: toOptionalText(obj.sistemaOrigem),
    atorLogin: toOptionalText(obj.atorLogin) || '—',
    atorMatricula: obj.atorMatricula !== undefined && obj.atorMatricula !== null ? String(obj.atorMatricula) : null,
    justificativa: toOptionalText(obj.justificativa),
    createdAt: toOptionalText(obj.createdAt) || ''
  };
}

export function normalizeSolicitacaoItem(raw: unknown): S2sSolicitacaoAdminItem | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const id = toOptionalText(obj.id);
  if (!id) return null;

  const operacao = toOptionalText(obj.operacao) || '';
  const tipoRaw = toOptionalText(obj.tipoSolicitacao);
  const tipoSolicitacao: S2sSolicitacaoTipo =
    tipoRaw === 'EXCLUSAO' || operacao.startsWith('propor_exclusao_') ? 'EXCLUSAO' : 'ALTERACAO';

  const camposPropostos = Array.isArray(obj.camposPropostos)
    ? obj.camposPropostos.map(v => String(v || '').trim()).filter(Boolean)
    : Object.keys(toPlainObject(obj.dadosPropostos));

  const historico = Array.isArray(obj.historico)
    ? obj.historico.map(normalizeHistoricoEntry).filter((x): x is S2sSolicitacaoHistoricoItem => x !== null)
    : [];

  return {
    id,
    sistemaOrigem: toOptionalText(obj.sistemaOrigem) || '—',
    operacao,
    tipoSolicitacao,
    entidadeTipo: toOptionalText(obj.entidadeTipo) || '—',
    entidadePaiId: toOptionalText(obj.entidadePaiId),
    tabelaNome: toOptionalText(obj.tabelaNome) || '',
    registroId: toOptionalText(obj.registroId) || '',
    usuarioOrigem: toOptionalText(obj.usuarioOrigem) || '—',
    matriculaOrigem:
      obj.matriculaOrigem !== undefined && obj.matriculaOrigem !== null
        ? String(obj.matriculaOrigem)
        : null,
    referenciaExterna: toOptionalText(obj.referenciaExterna),
    justificativa: toOptionalText(obj.justificativa) || '',
    camposPropostos,
    dadosPropostos: toPlainObject(obj.dadosPropostos),
    dadosAtuaisResumo: toPlainObject(obj.dadosAtuaisResumo),
    vinculosVerificados: normalizeBlockingLinks(obj.vinculosVerificados),
    status: toOptionalText(obj.status) || 'Pendente',
    solicitadoEm: toOptionalText(obj.solicitadoEm) || '',
    canceladoEm: toOptionalText(obj.canceladoEm),
    canceladoPorOrigem: toOptionalText(obj.canceladoPorOrigem),
    motivoCancelamento: toOptionalText(obj.motivoCancelamento),
    analisadoEm: toOptionalText(obj.analisadoEm),
    analisadoPorLogin: toOptionalText(obj.analisadoPorLogin),
    observacaoAnalise: toOptionalText(obj.observacaoAnalise),
    historicoId: toOptionalText(obj.historicoId),
    historico
  };
}

async function getSessionAuthHeaders(forceRefresh = false): Promise<Record<string, string>> {
  if (!isSupabaseConfigured() || !supabase) return {};
  try {
    const { data } = await supabase.auth.getSession();
    let session = data?.session;
    const expiresAtMs = session?.expires_at ? Number(session.expires_at) * 1000 : 0;
    const isNearExpiry = Boolean(expiresAtMs && expiresAtMs - Date.now() < 60_000);

    if ((forceRefresh || isNearExpiry || !session?.access_token) && session) {
      const { data: refreshed } = await supabase.auth.refreshSession().catch(() => ({ data: null }));
      if (refreshed?.session) {
        session = refreshed.session;
      }
    }

    const token = session?.access_token;
    return token ? { Authorization: `Bearer ${token}` } : {};
  } catch {
    return {};
  }
}

async function requestSolicitacoesApi<T>(
  url: string,
  init: RequestInit,
  deps?: SolicitacoesAdminClientDeps
): Promise<{ ok: boolean; status: number; data: T | null; isJson: boolean }> {
  const fetchFn = deps?.fetchImpl || fetch;
  const authProvider = deps?.getAuthHeaders || getSessionAuthHeaders;
  const configuredCheck = deps?.isConfigured || isSupabaseConfigured;

  const doRequest = async (forceRefresh: boolean) => {
    const authHeaders = await authProvider(forceRefresh);
    return fetchFn(url, {
      ...init,
      headers: {
        Accept: 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        ...(init.headers || {}),
        ...authHeaders
      }
    });
  };

  let res = await doRequest(false);
  if (res.status === 401 && configuredCheck()) {
    res = await doRequest(true);
  }

  const contentType = String(res.headers?.get?.('content-type') || '').toLowerCase();
  const rawText = await res.text().catch(() => '');
  const trimmedText = rawText.trim();
  const looksLikeHtml = contentType.includes('html') || trimmedText.startsWith('<');

  let parsed: unknown = null;
  if (!looksLikeHtml && trimmedText) {
    try {
      parsed = JSON.parse(trimmedText);
    } catch {
      parsed = null;
    }
  }

  const isPlainObject = parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed);
  const data = (isPlainObject ? parsed : null) as T | null;
  const isJson = Boolean(
    isPlainObject && !looksLikeHtml && (!contentType || contentType.includes('json'))
  );

  return { ok: res.ok, status: res.status, data, isJson };
}

function extractApiError(
  status: number,
  data: Record<string, unknown> | null,
  isJson: boolean,
  fallbackBase: string
): { code: string; error: string } {
  const code = toOptionalText(data?.code) || (status >= 500 ? 'API_UNAVAILABLE' : 'REQUEST_FAILED');
  const fallback =
    status > 0 && !isJson
      ? `${fallbackBase} (resposta inválida do servidor, HTTP ${status}).`
      : status > 0
      ? `${fallbackBase} (HTTP ${status}).`
      : fallbackBase;

  return {
    code,
    error: extractSafeErrorMessage(data?.error ?? data, fallback)
  };
}

export async function fetchAdminSolicitacoesS2s(
  filters?: SolicitacoesS2sFilterInput,
  deps?: SolicitacoesAdminClientDeps
): Promise<SolicitacoesListResult> {
  const params = new URLSearchParams();
  if (filters?.status) params.set('status', filters.status);
  if (filters?.entidadeTipo) params.set('entidadeTipo', filters.entidadeTipo);
  if (filters?.tipoSolicitacao) params.set('tipoSolicitacao', filters.tipoSolicitacao);
  if (filters?.sistemaOrigem) params.set('sistemaOrigem', filters.sistemaOrigem);
  if (filters?.limit) params.set('limit', String(filters.limit));

  const qs = params.toString();
  const url = qs ? `${SOLICITACOES_S2S_ENDPOINT}?${qs}` : SOLICITACOES_S2S_ENDPOINT;

  try {
    const { ok, status, data, isJson } = await requestSolicitacoesApi<Record<string, unknown>>(
      url,
      { method: 'GET' },
      deps
    );

    if (!ok || !isJson || !data || data.success !== true || !Array.isArray(data.solicitacoes)) {
      const err = extractApiError(
        status,
        data,
        isJson,
        'Não foi possível consultar a fila de solicitações de integração'
      );
      return { ok: false, status, code: err.code, error: err.error };
    }

    const solicitacoes = data.solicitacoes
      .map(normalizeSolicitacaoItem)
      .filter((x): x is S2sSolicitacaoAdminItem => x !== null);

    return { ok: true, status, solicitacoes };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      code: 'NETWORK_ERROR',
      error: extractSafeErrorMessage(
        err,
        'Erro de comunicação ao consultar solicitações de integração.'
      )
    };
  }
}

export async function fetchAdminSolicitacaoS2sDetalhe(
  solicitacaoId: string,
  deps?: SolicitacoesAdminClientDeps
): Promise<SolicitacaoDetailResult> {
  const cleanId = String(solicitacaoId || '').trim();
  if (!cleanId) {
    return { ok: false, status: 400, code: 'INVALID_PAYLOAD', error: 'Identificador da solicitação é obrigatório.' };
  }

  const url = `${SOLICITACOES_S2S_ENDPOINT}?id=${encodeURIComponent(cleanId)}`;
  try {
    const { ok, status, data, isJson } = await requestSolicitacoesApi<Record<string, unknown>>(
      url,
      { method: 'GET' },
      deps
    );

    if (!ok || !isJson || !data || data.success !== true) {
      const err = extractApiError(
        status,
        data,
        isJson,
        'Não foi possível carregar os detalhes da solicitação'
      );
      return { ok: false, status, code: err.code, error: err.error };
    }

    const item = normalizeSolicitacaoItem(
      data.solicitacao || (Array.isArray(data.solicitacoes) ? data.solicitacoes[0] : null)
    );
    return { ok: true, status, solicitacao: item };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      code: 'NETWORK_ERROR',
      error: extractSafeErrorMessage(err, 'Erro de comunicação ao carregar detalhes da solicitação.')
    };
  }
}

export async function decideAdminSolicitacaoS2s(
  input: {
    solicitacaoId: string;
    decisao: S2sSolicitacaoDecisao;
    observacao: string;
  },
  deps?: SolicitacoesAdminClientDeps
): Promise<SolicitacaoDecisaoResult> {
  const observacaoTrim = String(input?.observacao || '').trim();
  if (observacaoTrim.length < 5 || observacaoTrim.length > 1000) {
    return {
      ok: false,
      status: 400,
      code: 'OBSERVATION_REQUIRED',
      error: 'Informe uma justificativa administrativa com 5 a 1000 caracteres.'
    };
  }

  try {
    const { ok, status, data, isJson } = await requestSolicitacoesApi<Record<string, unknown>>(
      SOLICITACOES_S2S_ENDPOINT,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          solicitacaoId: String(input.solicitacaoId || '').trim(),
          decisao: input.decisao,
          observacao: observacaoTrim
        })
      },
      deps
    );

    if (!ok || !isJson || !data || data.success !== true) {
      const err = extractApiError(
        status,
        data,
        isJson,
        'Não foi possível registrar a decisão administrativa'
      );
      return {
        ok: false,
        status,
        code: err.code,
        error: err.error,
        vinculosBloqueantes: normalizeBlockingLinks(data?.vinculosBloqueantes)
      };
    }

    return {
      ok: true,
      status,
      solicitacaoId: toOptionalText(data.solicitacaoId) || input.solicitacaoId,
      statusFinal: toOptionalText(data.status) || undefined,
      historicoId: toOptionalText(data.historicoId),
      analisadoPorLogin: toOptionalText(data.analisadoPorLogin)
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      code: 'NETWORK_ERROR',
      error: extractSafeErrorMessage(err, 'Erro de comunicação ao registrar decisão administrativa.')
    };
  }
}
