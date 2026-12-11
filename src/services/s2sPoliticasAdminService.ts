// src/services/s2sPoliticasAdminService.ts
import { supabase, isSupabaseConfigured } from './supabaseClient';
import { extractSafeErrorMessage } from './solicitacoesVistoriaService';

export const POLITICAS_S2S_ENDPOINT = '/api/v2/politicas';
export const TARGET_S2S_SISTEMA = 'classifica' as const;
export const TARGET_S2S_OPERACAO = 'cadastrar_empreendedor' as const;
export const TARGET_S2S_MODO = 'execucao_direta' as const;

export interface ClassificaEmpreendedorPolicy {
  id: string | null;
  configurada: boolean;
  sistemaOrigem: typeof TARGET_S2S_SISTEMA;
  operacao: typeof TARGET_S2S_OPERACAO;
  modo: typeof TARGET_S2S_MODO;
  modoAtualBanco: string | null;
  ativo: boolean;
  parametros: Record<string, unknown>;
  restricoes: Record<string, unknown>;
  atualizadoPorLogin: string | null;
  motivoUltimaAlteracao: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface PolicyFetchResult {
  ok: boolean;
  status: number;
  code?: string;
  error?: string;
  policy?: ClassificaEmpreendedorPolicy;
  allowlistStatus?: string | null;
}

export interface PolicyUpdateResult {
  ok: boolean;
  status: number;
  code?: string;
  error?: string;
  policy?: ClassificaEmpreendedorPolicy;
}

export interface PoliticasAdminClientDeps {
  fetchImpl?: typeof fetch;
  getAuthHeaders?: (forceRefresh?: boolean) => Promise<Record<string, string>>;
  isConfigured?: () => boolean;
}

export function canManageS2sPoliticasClient(input: {
  hasValidAuthenticatedAccess?: boolean;
  userRole?: string | null;
  situacao?: string | null;
  forcePasswordChange?: boolean | null;
}): boolean {
  return Boolean(
    input.hasValidAuthenticatedAccess &&
      input.userRole === 'Administrador' &&
      input.situacao === 'Ativo' &&
      !input.forcePasswordChange
  );
}

function toSafeOptionalText(raw: unknown): string | null {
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

export function buildDefaultClassificaEmpreendedorPolicy(): ClassificaEmpreendedorPolicy {
  return {
    id: null,
    configurada: false,
    sistemaOrigem: TARGET_S2S_SISTEMA,
    operacao: TARGET_S2S_OPERACAO,
    modo: TARGET_S2S_MODO,
    modoAtualBanco: null,
    ativo: false,
    parametros: {},
    restricoes: {},
    atualizadoPorLogin: null,
    motivoUltimaAlteracao: null,
    createdAt: null,
    updatedAt: null
  };
}

function normalizeTargetPolicyRow(raw: unknown): ClassificaEmpreendedorPolicy | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const row = raw as Record<string, unknown>;
  const sistema = String(row.sistema_origem || '')
    .trim()
    .toLowerCase();
  const operacao = String(row.operacao || '').trim();
  if (sistema !== TARGET_S2S_SISTEMA || operacao !== TARGET_S2S_OPERACAO) {
    return null;
  }

  return {
    id: toSafeOptionalText(row.id),
    configurada: true,
    sistemaOrigem: TARGET_S2S_SISTEMA,
    operacao: TARGET_S2S_OPERACAO,
    modo: TARGET_S2S_MODO,
    modoAtualBanco: toSafeOptionalText(row.modo),
    ativo: Boolean(row.ativo),
    parametros: toPlainObject(row.parametros),
    restricoes: toPlainObject(row.restricoes),
    atualizadoPorLogin: toSafeOptionalText(row.atualizado_por_login),
    motivoUltimaAlteracao: toSafeOptionalText(row.motivo_ultima_alteracao),
    createdAt: toSafeOptionalText(row.created_at),
    updatedAt: toSafeOptionalText(row.updated_at)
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

async function requestPoliticasApi<T>(
  init: RequestInit,
  deps?: PoliticasAdminClientDeps
): Promise<{ ok: boolean; status: number; data: T | null; isJson: boolean }> {
  const fetchFn = deps?.fetchImpl || fetch;
  const authProvider = deps?.getAuthHeaders || getSessionAuthHeaders;
  const configuredCheck = deps?.isConfigured || isSupabaseConfigured;

  const doRequest = async (forceRefresh: boolean) => {
    const authHeaders = await authProvider(forceRefresh);
    return fetchFn(POLITICAS_S2S_ENDPOINT, {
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
  const code = toSafeOptionalText(data?.code) || (status >= 500 ? 'API_UNAVAILABLE' : 'REQUEST_FAILED');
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

export async function fetchClassificaEmpreendedorPolicy(
  deps?: PoliticasAdminClientDeps
): Promise<PolicyFetchResult> {
  try {
    const { ok, status, data, isJson } = await requestPoliticasApi<Record<string, unknown>>(
      { method: 'GET' },
      deps
    );

    if (!ok || !isJson || !data || data.success !== true || !Array.isArray(data.politicas)) {
      const err = extractApiError(
        status,
        data,
        isJson,
        'Não foi possível consultar a política de integração do Classifica'
      );
      return {
        ok: false,
        status,
        code: err.code,
        error: err.error
      };
    }

    let matchedPolicy: ClassificaEmpreendedorPolicy | null = null;
    for (const row of data.politicas) {
      const normalized = normalizeTargetPolicyRow(row);
      if (normalized) {
        matchedPolicy = normalized;
        break;
      }
    }

    let allowlistStatus: string | null = null;
    if (Array.isArray(data.allowlist)) {
      const item = data.allowlist.find(
        (entry: any) => String(entry?.operacao || '').trim() === TARGET_S2S_OPERACAO
      ) as Record<string, unknown> | undefined;
      if (item) {
        allowlistStatus = toSafeOptionalText(item.status);
      }
    }

    return {
      ok: true,
      status,
      policy: matchedPolicy || buildDefaultClassificaEmpreendedorPolicy(),
      allowlistStatus
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      code: 'NETWORK_ERROR',
      error: extractSafeErrorMessage(
        err,
        'Erro de comunicação ao consultar a política S2S no servidor.'
      )
    };
  }
}

export async function updateClassificaEmpreendedorPolicy(
  input: {
    ativo: boolean;
    motivo?: string | null;
    currentPolicy?: ClassificaEmpreendedorPolicy | null;
  },
  deps?: PoliticasAdminClientDeps
): Promise<PolicyUpdateResult> {
  if (typeof input?.ativo !== 'boolean') {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_PAYLOAD',
      error: 'O estado desejado da política deve ser verdadeiro ou falso.'
    };
  }

  const trimmedMotivo =
    input.motivo !== undefined && input.motivo !== null ? String(input.motivo).trim() : '';

  const requestBody = {
    sistemaOrigem: TARGET_S2S_SISTEMA,
    operacao: TARGET_S2S_OPERACAO,
    modo: TARGET_S2S_MODO,
    ativo: input.ativo,
    parametros: toPlainObject(input.currentPolicy?.parametros),
    restricoes: toPlainObject(input.currentPolicy?.restricoes),
    motivo: trimmedMotivo || null
  };

  try {
    const { ok, status, data, isJson } = await requestPoliticasApi<Record<string, unknown>>(
      {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(requestBody)
      },
      deps
    );

    if (!ok || !isJson || !data || data.success !== true) {
      const err = extractApiError(
        status,
        data,
        isJson,
        'Não foi possível atualizar a política de integração do Classifica'
      );
      return {
        ok: false,
        status,
        code: err.code,
        error: err.error
      };
    }

    const updatedPolicy = normalizeTargetPolicyRow(data.politica);
    if (!updatedPolicy) {
      return {
        ok: false,
        status,
        code: 'INVALID_RESPONSE',
        error: 'Resposta do servidor não corresponde à política classificada para o Classifica.'
      };
    }

    return {
      ok: true,
      status,
      policy: updatedPolicy
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      code: 'NETWORK_ERROR',
      error: extractSafeErrorMessage(
        err,
        'Erro de comunicação ao atualizar a política S2S no servidor.'
      )
    };
  }
}
