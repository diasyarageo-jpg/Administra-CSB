// src/utils/recordDisplayHelpers.ts
// Helpers compartilhados para exibição compacta em listagens, detalhamento completo,
// proveniência/autoria honesta e mascaramento por perfil (RBAC/LGPD).

import { UserRole } from '../types/auth';
import { formatCpfCnpjReadable } from '../config/carCampos';
import { maskCpfCnpjSafe } from './vinculoStatus';

export const TEXT_NAO_INFORMADO = 'Não informado';
export const TEXT_NAO_REGISTRADO = 'Não registrado';
export const TEXT_NAO_SE_APLICA = 'Não se aplica';

export interface ResolvedActorInfo {
  displayName: string;
  roleOrProfile?: string;
  id?: string;
  systemHint?: string;
  isPersisted: boolean;
}

export interface CompactOriginSummary {
  sistemaOrigem: string;
  autor: string;
  autorPerfil?: string;
  dataHora?: string;
}

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isUuidString(value: unknown): boolean {
  return UUID_REGEX.test(String(value ?? '').trim());
}

/**
 * Apenas perfis operacionais/analíticos/administrativos podem visualizar CPF/CNPJ
 * e contatos pessoais sem máscara nas telas centrais.
 * Visualizador recebe máscara LGPD segura.
 */
export function canViewUnmaskedPii(userRole?: UserRole | string | null): boolean {
  return (
    userRole === 'Administrador' ||
    userRole === 'Analista' ||
    userRole === 'Usuário'
  );
}

export function formatDocumentByPermission(
  rawDocument: unknown,
  userRole?: UserRole | string | null,
  fallback = TEXT_NAO_INFORMADO
): string {
  const raw = String(rawDocument ?? '').trim();
  if (!raw) return fallback;
  if (canViewUnmaskedPii(userRole)) {
    return formatCpfCnpjReadable(raw) || raw;
  }
  const masked = maskCpfCnpjSafe(raw);
  return masked === '—' ? fallback : masked;
}

export function maskEmailSafe(rawEmail: unknown): string {
  const email = String(rawEmail ?? '').trim();
  if (!email) return TEXT_NAO_INFORMADO;
  const atIndex = email.indexOf('@');
  if (atIndex <= 0) return 'Contato restrito';
  const local = email.slice(0, atIndex);
  const domain = email.slice(atIndex + 1);
  const visible = local.slice(0, Math.min(2, local.length));
  return `${visible}***@${domain}`;
}

export function maskPhoneSafe(rawPhone: unknown): string {
  const digits = String(rawPhone ?? '').replace(/\D/g, '');
  if (!digits) return TEXT_NAO_INFORMADO;
  if (digits.length >= 4) {
    return `(***) ****-${digits.slice(-4)}`;
  }
  return 'Telefone restrito';
}

export function formatContactByPermission(
  rawContact: unknown,
  userRole?: UserRole | string | null,
  kind: 'email' | 'telefone' = 'email',
  fallback = TEXT_NAO_INFORMADO
): string {
  const raw = String(rawContact ?? '').trim();
  if (!raw) return fallback;
  if (canViewUnmaskedPii(userRole)) return raw;
  return kind === 'email' ? maskEmailSafe(raw) : maskPhoneSafe(raw);
}

export function displayTextOrFallback(
  value: unknown,
  fallback = TEXT_NAO_INFORMADO
): string {
  if (value === null || value === undefined) return fallback;
  const str = String(value).trim();
  if (!str || ['nan', 'null', 'undefined'].includes(str.toLowerCase())) {
    return fallback;
  }
  return str;
}

export function formatDatePtBr(
  isoOrDate?: string | null,
  fallback = TEXT_NAO_INFORMADO
): string {
  const raw = String(isoOrDate ?? '').trim();
  if (!raw) return fallback;
  // Preserva formato ISO yyyy-mm-dd sem deslocamento de fuso horário
  const dateOnlyMatch = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (dateOnlyMatch) {
    return `${dateOnlyMatch[3]}/${dateOnlyMatch[2]}/${dateOnlyMatch[1]}`;
  }
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return raw;
  return d.toLocaleDateString('pt-BR');
}

export function formatDateTimePtBr(
  isoOrDate?: string | null,
  fallback = TEXT_NAO_REGISTRADO
): string {
  const raw = String(isoOrDate ?? '').trim();
  if (!raw) return fallback;
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    return formatDatePtBr(raw, fallback);
  }
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return raw;
  return d.toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

export function formatSystemLabel(rawSystem: unknown): string {
  const s = String(rawSystem ?? '').trim();
  if (!s) return TEXT_NAO_REGISTRADO;
  const low = s.toLowerCase();
  if (low === 'administra') return 'Administra';
  if (low === 'classifica') return 'Classifica';
  if (low === 'notifica') return 'Notifica';
  if (low === 'fiscaliza') return 'Fiscaliza';
  if (low === 'sema' || low === 'sema-mt' || low === 'geoportal') return 'SEMA-MT / Geoportal';
  if (low === 'manual') return 'Administra (Lançamento manual)';
  if (low === 'system') return 'Integração / Sistema';
  if (low === 'desconhecida') return TEXT_NAO_REGISTRADO;
  return s;
}

/**
 * Resolve autor a partir de valores persistidos (`createdBy`, `updatedBy`, UUID, `s2s:<sistema>:<usuario>`).
 * Nunca inventa nem deduz autoria quando ausente.
 */
export function resolveAuditActorDisplay(
  rawActor: unknown,
  options: {
    usuarios?: any[];
    usuariosNomes?: Record<string, { nome?: string; perfil?: string; matricula?: string }>;
    userRole?: UserRole | string | null;
    fallback?: string;
  } = {}
): ResolvedActorInfo {
  const fallback = options.fallback ?? TEXT_NAO_REGISTRADO;
  const raw = String(rawActor ?? '').trim();
  if (!raw) {
    return { displayName: fallback, isPersisted: false };
  }

  // Padrão S2S persistido (ex: s2s:classifica:analista.silva)
  if (raw.toLowerCase().startsWith('s2s:')) {
    const parts = raw.split(':');
    const sys = parts[1] ? formatSystemLabel(parts[1]) : 'Sistema externo (S2S)';
    const user = parts.slice(2).join(':').trim();
    return {
      displayName: user || 'Integração automatizada (S2S)',
      roleOrProfile: 'Operador de origem (S2S)',
      systemHint: sys,
      id: raw,
      isPersisted: true
    };
  }

  // Mapa retornado por APIs backend (pendencias, solicitacoesVistoria)
  const mapEntry = options.usuariosNomes?.[raw];
  if (mapEntry && mapEntry.nome) {
    return {
      displayName: mapEntry.nome,
      roleOrProfile: mapEntry.perfil,
      id: raw,
      isPersisted: true
    };
  }

  // Lista de usuários carregados na sessão
  const usuarios = Array.isArray(options.usuarios) ? options.usuarios : [];
  const matchedUser = usuarios.find(
    u =>
      u &&
      (String(u.authUserId || '').trim() === raw ||
        String(u.id || '').trim() === raw ||
        (u.login && String(u.login).trim().toLowerCase() === raw.toLowerCase()) ||
        (u.email && String(u.email).trim().toLowerCase() === raw.toLowerCase()))
  );

  if (matchedUser) {
    const rawName = String(matchedUser.nome || matchedUser.login || '').trim();
    const looksLikeEmail = rawName.includes('@');
    const safeName =
      looksLikeEmail && options.userRole !== 'Administrador'
        ? 'Usuário cadastrado'
        : rawName || (options.userRole === 'Administrador' ? matchedUser.email : 'Usuário cadastrado');

    const roleParts = [matchedUser.papel, matchedUser.perfilProfissional]
      .map(v => String(v || '').trim())
      .filter(Boolean);

    return {
      displayName: safeName,
      roleOrProfile: roleParts.length > 0 ? roleParts.join(' · ') : undefined,
      id: matchedUser.matricula ? `Matr. ${matchedUser.matricula}` : raw,
      isPersisted: true
    };
  }

  if (isUuidString(raw)) {
    return {
      displayName: `Usuário autenticado (ID ${raw.slice(0, 8)}…)`,
      roleOrProfile: 'Identificador auth.uid() persistido',
      id: raw,
      isPersisted: true
    };
  }

  // Texto literal legado (nome ou identificação gravada diretamente)
  if (raw.includes('@') && options.userRole !== 'Administrador') {
    return {
      displayName: maskEmailSafe(raw),
      id: raw,
      isPersisted: true
    };
  }

  return {
    displayName: raw,
    isPersisted: true
  };
}

/**
 * Resume de forma honesta a origem, autoria e data/hora de um registro central
 * (empreendedores, barragens, RTs, portarias, etc.).
 */
export function resolveMasterRecordOriginSummary(
  record: any,
  options: {
    usuarios?: any[];
    userRole?: UserRole | string | null;
    explicitOriginSystem?: string | null;
    explicitAuthor?: string | null;
    explicitAuthorRole?: string | null;
    explicitDateTime?: string | null;
    fallbackOriginWhenAuthUser?: string;
  } = {}
): CompactOriginSummary {
  const actor = resolveAuditActorDisplay(
    options.explicitAuthor ?? record?.createdBy ?? record?.created_by,
    {
      usuarios: options.usuarios,
      userRole: options.userRole,
      fallback: TEXT_NAO_REGISTRADO
    }
  );

  let sistema = String(options.explicitOriginSystem ?? '').trim();
  if (!sistema && actor.systemHint) {
    sistema = actor.systemHint;
  }
  if (!sistema && record?.originTable === 'responsaveis_tecnicos_barragens') {
    sistema = 'Classifica (Parecer/RT)';
  }
  if (!sistema && record?.sourceType === 'system') {
    sistema = formatSystemLabel(record?.sourceName || 'Sistema externo');
  }
  if (!sistema && record?.sourceType === 'manual') {
    sistema = 'Administra (Lançamento manual)';
  }
  if (!sistema && actor.isPersisted) {
    sistema = options.fallbackOriginWhenAuthUser || 'Administra';
  }
  if (!sistema) {
    sistema = TEXT_NAO_REGISTRADO;
  } else {
    sistema = formatSystemLabel(sistema);
  }

  const dataHoraRaw =
    options.explicitDateTime ?? record?.createdAt ?? record?.created_at ?? '';

  return {
    sistemaOrigem: sistema,
    autor: actor.displayName,
    autorPerfil: options.explicitAuthorRole || actor.roleOrProfile,
    dataHora: dataHoraRaw ? formatDateTimePtBr(dataHoraRaw, TEXT_NAO_REGISTRADO) : TEXT_NAO_REGISTRADO
  };
}
