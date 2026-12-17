// tests/notificaMesaVirtualS2s.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import resourceHandler from '../api/v2/[resource]';
import {
  buildS2sCanonicalMessage,
  canonicalizeQueryString,
  normalizeContentType,
  normalizePublicPath,
  sha256BodyHexLower
} from '../src/server/s2sAuth';
import { setTestSupabaseAdminForSemaAudit } from '../src/server/semaAudit';
import {
  S2sSolicitacaoAdminItem,
  SOLICITACOES_S2S_ENDPOINT,
  decideAdminSolicitacaoS2s,
  fetchAdminSolicitacaoS2sDetalhe,
  fetchAdminSolicitacoesS2s
} from '../src/services/s2sSolicitacoesAdminService';
import { SolicitacoesS2sAdminPanel } from '../src/components/SolicitacoesS2sAdminPanel';

const ROOT_DIR = process.cwd();
const MIGRATION_PATH = path.join(
  ROOT_DIR,
  'supabase',
  'migrations',
  '20261211_notifica_s2s_consultas_e_solicitacoes.sql'
);

interface MockUsuario {
  id: string;
  auth_user_id: string;
  papel: 'Administrador' | 'Analista' | 'Usuário' | 'Visualizador';
  situacao: 'Ativo' | 'Inativo' | 'Pendente' | 'Recusado';
  login: string;
  nome: string;
}

function createKeyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const publicKeyPem = publicKey.export({ format: 'pem', type: 'spki' }).toString('utf8');
  return { publicKeyPem, privateKey };
}

function createMockRes() {
  let statusCode = 200;
  let body: any = null;
  const headers: Record<string, string> = {};
  const res: any = {
    statusCode: 200,
    setHeader(k: string, v: string) {
      headers[k.toLowerCase()] = String(v);
    },
    getHeader(k: string) {
      return headers[k.toLowerCase()];
    },
    status(code: number) {
      statusCode = code;
      res.statusCode = code;
      return res;
    },
    json(data: any) {
      body = data;
      return res;
    },
    end(raw?: string) {
      if (raw !== undefined && body === null) {
        try {
          body = JSON.parse(raw);
        } catch {
          body = raw;
        }
      }
      return res;
    },
    getStatus: () => statusCode,
    getBody: () => body,
    getHeaders: () => headers
  };
  return res;
}

function createSignedS2sRequest(opts: {
  method?: string;
  url: string;
  kid: string;
  privateKey: crypto.KeyObject;
  body?: unknown;
  consumerUserId?: string;
  consumerRole?: string;
  jti?: string;
  query?: Record<string, string | string[] | undefined>;
}) {
  const method = (opts.method || 'GET').toUpperCase();
  const rawBody =
    opts.body !== undefined ? Buffer.from(JSON.stringify(opts.body), 'utf8') : Buffer.alloc(0);
  const contentType = opts.body !== undefined ? 'application/json' : '';
  const timestamp = String(Math.floor(Date.now() / 1000));
  const jti = opts.jti || crypto.randomUUID();
  const bodySha = sha256BodyHexLower(rawBody);

  const qIdx = opts.url.indexOf('?');
  const rawPath = qIdx === -1 ? opts.url : opts.url.slice(0, qIdx);
  const rawQuery = qIdx === -1 ? '' : opts.url.slice(qIdx + 1);

  const canonicalMessage = buildS2sCanonicalMessage({
    method,
    normalizedPath: normalizePublicPath(rawPath),
    canonicalQuery: canonicalizeQueryString(rawQuery),
    contentTypeNormalized: normalizeContentType(contentType),
    bodySha256HexLower: bodySha,
    kid: opts.kid,
    timestamp,
    jti,
    consumerUserId: opts.consumerUserId ?? '',
    consumerRole: opts.consumerRole ?? ''
  });

  const signature = crypto
    .sign(null, Buffer.from(canonicalMessage, 'utf8'), opts.privateKey)
    .toString('base64url');

  const headers: Record<string, string> = {
    'x-s2s-key-id': opts.kid,
    'x-s2s-timestamp': timestamp,
    'x-s2s-jti': jti,
    'x-s2s-body-sha256': bodySha,
    'x-s2s-signature': signature
  };
  if (contentType) headers['content-type'] = contentType;
  if (opts.consumerUserId !== undefined) headers['x-consumer-user-id'] = opts.consumerUserId;
  if (opts.consumerRole !== undefined) headers['x-consumer-role'] = opts.consumerRole;

  const stream = new PassThrough() as any;
  stream.method = method;
  stream.url = opts.url;
  if (opts.query !== undefined) stream.query = opts.query;
  stream.headers = headers;
  stream.end(rawBody);
  return stream;
}

function createAdminRequest(opts: {
  method: 'GET' | 'POST';
  url: string;
  jwt?: string;
  body?: unknown;
  query?: Record<string, string | string[] | undefined>;
}) {
  const rawBody =
    opts.body !== undefined ? Buffer.from(JSON.stringify(opts.body), 'utf8') : Buffer.alloc(0);
  const stream = new PassThrough() as any;
  stream.method = opts.method;
  stream.url = opts.url;
  if (opts.query !== undefined) stream.query = opts.query;
  stream.headers = {
    ...(opts.jwt ? { authorization: `Bearer ${opts.jwt}` } : {}),
    ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {})
  };
  stream.end(rawBody);
  return stream;
}

function createNotificaMockSupabase(options: {
  clients: Array<{
    sistema: 'notifica' | 'classifica' | 'fiscaliza';
    kid: string;
    public_key_pem: string;
    escopos: string[];
    ativo: boolean;
  }>;
  usuarios?: Record<string, MockUsuario>;
  politicas?: Array<Record<string, any>>;
  empreendedores?: Array<Record<string, any>>;
  barragens?: Array<Record<string, any>>;
  rts?: Array<Record<string, any>>;
  rtVinculos?: Array<Record<string, any>>;
  titularidades?: Array<Record<string, any>>;
  solicitacoesVistoria?: Array<Record<string, any>>;
  solicitacoes?: Array<Record<string, any>>;
  historico?: Array<Record<string, any>>;
  failCatalog?: boolean;
}) {
  const nonces = new Set<string>();
  const state = {
    politicas: (options.politicas || []).map(p => ({ ...p })),
    empreendedores: (options.empreendedores || []).map(e => JSON.parse(JSON.stringify(e))),
    barragens: (options.barragens || []).map(b => JSON.parse(JSON.stringify(b))),
    rts: (options.rts || []).map(r => JSON.parse(JSON.stringify(r))),
    rtVinculos: (options.rtVinculos || []).map(v => ({ ...v })),
    titularidades: (options.titularidades || []).map(t => ({ ...t })),
    solicitacoesVistoria: (options.solicitacoesVistoria || []).map(s => ({ ...s })),
    solicitacoes: (options.solicitacoes || []).map(s => JSON.parse(JSON.stringify(s))),
    historico: (options.historico || []).map(h => JSON.parse(JSON.stringify(h))),
    logs: [] as Array<Record<string, any>>,
    auditHistorico: [] as Array<Record<string, any>>
  };

  function checkBlockingLinks(entidadeTipo: string, registroId: string, entidadePaiId?: string | null) {
    const links: Array<{ tipo: string; tabela: string; quantidade: number; ids: string[] }> = [];
    let barragensIds: string[] = [];
    let emprIds: string[] = [];
    let rtIds: string[] = [];
    let titIds: string[] = [];
    let vistIds: string[] = [];

    if (entidadeTipo === 'empreendedor') {
      barragensIds = state.barragens
        .filter(b => b.empreendedor_id === registroId && b.situacao !== 'Inativa' && b.situacao !== 'Inativo')
        .map(b => String(b.id));
      const emp = state.empreendedores.find(e => e.id === registroId);
      emprIds = Array.isArray(emp?.empreendimentos)
        ? emp.empreendimentos
            .filter((item: any) => item.situacao !== 'Inativo' && item.situacao !== 'Inativa')
            .map((item: any) => String(item.id))
        : [];
      titIds = state.titularidades.filter(t => t.empreendedor_id === registroId).map(t => String(t.id));
      vistIds = state.solicitacoesVistoria.filter(s => s.empreendedor_id === registroId).map(s => String(s.id));
    } else if (entidadeTipo === 'empreendimento') {
      const emp = state.empreendedores.find(e => e.id === entidadePaiId);
      const targetItem = Array.isArray(emp?.empreendimentos)
        ? emp.empreendimentos.find((item: any) => String(item.id) === String(registroId))
        : null;
      barragensIds = state.barragens
        .filter(b => {
          if (b.situacao === 'Inativa' || b.situacao === 'Inativo') return false;
          if (targetItem?.barragemId && String(b.id) === String(targetItem.barragemId)) return true;
          return Boolean(
            targetItem?.nome &&
              b.empreendedor_id === entidadePaiId &&
              String(b.empreendimento || '').trim().toLowerCase() === String(targetItem.nome).trim().toLowerCase()
          );
        })
        .map(b => String(b.id));
    } else if (entidadeTipo === 'barragem') {
      rtIds = state.rtVinculos
        .filter(v => v.barragem_id === registroId && v.situacao !== 'Inativo')
        .map(v => String(v.id));
      titIds = state.titularidades.filter(t => t.barragem_id === registroId).map(t => String(t.id));
      vistIds = state.solicitacoesVistoria.filter(s => s.barragem_id === registroId).map(s => String(s.id));
    } else if (entidadeTipo === 'rt') {
      rtIds = state.rtVinculos
        .filter(v => v.rt_id === registroId && v.situacao !== 'Inativo')
        .map(v => String(v.id));
    }

    if (barragensIds.length > 0) links.push({ tipo: 'barragens', tabela: 'barragens', quantidade: barragensIds.length, ids: barragensIds });
    if (emprIds.length > 0) links.push({ tipo: 'empreendimentos', tabela: 'empreendedores.empreendimentos', quantidade: emprIds.length, ids: emprIds });
    if (rtIds.length > 0) links.push({ tipo: 'rts_vinculados', tabela: 'responsaveis_tecnicos_barragens', quantidade: rtIds.length, ids: rtIds });
    if (titIds.length > 0) links.push({ tipo: 'titularidades', tabela: 'empreendedor_barragem_titularidade', quantidade: titIds.length, ids: titIds });
    if (vistIds.length > 0) links.push({ tipo: 'solicitacoes_vistoria', tabela: 'solicitacoes_vistoria', quantidade: vistIds.length, ids: vistIds });

    const total = links.reduce((sum, l) => sum + l.quantidade, 0);
    return {
      has_blocking_links: total > 0,
      total_links: total,
      links
    };
  }

  function compareCursor(row: any, afterCreatedAt: string, afterId: string): boolean {
    const c = String(row.created_at || '');
    const id = String(row.id || '');
    return c < afterCreatedAt || (c === afterCreatedAt && id < afterId);
  }

  const mock: any = {
    _state: state,
    auth: {
      async getUser(jwt: string) {
        const u = options.usuarios?.[jwt];
        if (!u) return { data: { user: null }, error: { message: 'Invalid JWT' } };
        return { data: { user: { id: u.auth_user_id } }, error: null };
      }
    },
    from(table: string) {
      const filters: Array<{ op: 'eq' | 'in' | 'ilike' | 'or'; col?: string; val: any }> = [];
      const orders: Array<{ col: string; asc: boolean }> = [];
      let limitN: number | undefined;

      const builder: any = {
        select() {
          return builder;
        },
        eq(col: string, val: any) {
          filters.push({ op: 'eq', col, val });
          return builder;
        },
        in(col: string, vals: any[]) {
          filters.push({ op: 'in', col, val: vals });
          return builder;
        },
        ilike(col: string, pattern: string) {
          filters.push({ op: 'ilike', col, val: pattern });
          return builder;
        },
        or(expr: string) {
          filters.push({ op: 'or', val: expr });
          return builder;
        },
        order(col: string, opts?: { ascending?: boolean }) {
          orders.push({ col, asc: opts?.ascending !== false });
          return builder;
        },
        limit(n: number) {
          limitN = n;
          return builder;
        },
        async maybeSingle() {
          const res = await exec();
          return { data: Array.isArray(res.data) ? res.data[0] || null : null, error: res.error };
        },
        async insert(row: Record<string, any>) {
          if (table === 'integracao_s2s_operacoes_log') {
            state.logs.push({ id: crypto.randomUUID(), created_at: new Date().toISOString(), ...row });
            return { data: null, error: null };
          }
          return { data: null, error: null };
        },
        then(onFulfilled: any, onRejected: any) {
          return exec().then(onFulfilled, onRejected);
        }
      };

      async function exec(): Promise<{ data: any; error: any }> {
        if (options.failCatalog && ['empreendedores', 'barragens', 'rts'].includes(table)) {
          return { data: null, error: { message: 'postgres://internal-secret-host/catalog_down' } };
        }

        let dataset: Array<Record<string, any>> = [];
        if (table === 'integracao_clientes_s2s') dataset = options.clients;
        else if (table === 'usuarios') dataset = Object.values(options.usuarios || {});
        else if (table === 'integracao_s2s_politicas') dataset = state.politicas;
        else if (table === 'empreendedores') dataset = state.empreendedores;
        else if (table === 'barragens') dataset = state.barragens;
        else if (table === 'rts') dataset = state.rts;
        else if (table === 'responsaveis_tecnicos_barragens') dataset = state.rtVinculos;
        else if (table === 'integracao_s2s_solicitacoes') dataset = state.solicitacoes;
        else if (table === 'integracao_s2s_solicitacoes_historico') dataset = state.historico;

        let rows = dataset.filter(row => {
          return filters.every(f => {
            if (f.op === 'eq') return row[f.col!] === f.val;
            if (f.op === 'in') return Array.isArray(f.val) && f.val.includes(row[f.col!]);
            if (f.op === 'ilike') {
              const needle = String(f.val).replace(/%/g, '').toLowerCase();
              return String(row[f.col!] || '').toLowerCase().includes(needle);
            }
            if (f.op === 'or') {
              const expr = String(f.val);
              const cursorMatch = expr.match(
                /created_at\.lt\.([^,]+),and\(created_at\.eq\.([^,]+),id\.lt\.([^)]+)\)/
              );
              if (cursorMatch) {
                return compareCursor(row, cursorMatch[1], cursorMatch[3]);
              }
              // Busca .or(col1.ilike.%q%,col2.ilike.%q%,...)
              const terms = expr.split(',').map(p => p.trim());
              return terms.some(t => {
                const m = t.match(/^([a-zA-Z0-9_]+)\.ilike\.%(.*)%$/);
                if (!m) return false;
                return String(row[m[1]] || '').toLowerCase().includes(m[2].toLowerCase());
              });
            }
            return true;
          });
        });

        if (orders.length > 0) {
          rows = [...rows].sort((a, b) => {
            for (const o of orders) {
              const va = String(a[o.col] ?? '');
              const vb = String(b[o.col] ?? '');
              if (va !== vb) {
                return o.asc ? va.localeCompare(vb) : vb.localeCompare(va);
              }
            }
            return 0;
          });
        }

        if (limitN !== undefined) {
          rows = rows.slice(0, limitN);
        }

        return { data: JSON.parse(JSON.stringify(rows)), error: null };
      }

      return builder;
    },
    async rpc(fn: string, params: Record<string, any>) {
      if (fn === 'reservar_nonce_s2s') {
        const key = `${params.p_sistema}::${String(params.p_jti).toLowerCase()}`;
        if (nonces.has(key)) return { data: false, error: null };
        nonces.add(key);
        return { data: true, error: null };
      }

      if (fn === 's2s_verificar_vinculos_bloqueantes') {
        return {
          data: checkBlockingLinks(params.p_entidade_tipo, params.p_registro_id, params.p_entidade_pai_id),
          error: null
        };
      }

      if (fn === 's2s_criar_solicitacao_alteracao') {
        const jtiHit = state.logs.some(
          l =>
            l.sistema_origem === params.p_sistema_origem &&
            l.jti === params.p_jti &&
            (l.status_execucao === 'sucesso' || l.status_execucao === 'em_processamento')
        );
        if (jtiHit) {
          return {
            data: { success: false, http_status: 409, code: 'JTI_REPLAY', error: 'JTI já utilizado.' },
            error: null
          };
        }

        const existingIdem = state.logs.find(
          l =>
            l.sistema_origem === params.p_sistema_origem &&
            l.idempotency_key === params.p_idempotency_key &&
            l.status_execucao === 'sucesso'
        );
        if (existingIdem) {
          if (
            existingIdem.operacao !== params.p_operacao ||
            existingIdem.request_hash_sha256 !== params.p_request_hash_sha256
          ) {
            return {
              data: {
                success: false,
                http_status: 409,
                code: 'IDEMPOTENCY_CONFLICT',
                error: 'Chave de idempotência já utilizada com operação ou payload divergente.'
              },
              error: null
            };
          }
          return { data: { ...existingIdem.resultado_resumo, idempotent_replay: true }, error: null };
        }

        const isEmpreendimento = params.p_operacao === 'propor_alteracao_empreendimento_vinculado';
        let target: any = null;
        if (isEmpreendimento) {
          const emp = state.empreendedores.find(e => e.id === params.p_entidade_pai_id);
          const item = Array.isArray(emp?.empreendimentos)
            ? emp.empreendimentos.find((x: any) => String(x.id) === String(params.p_registro_id))
            : null;
          if (!emp || !item) {
            return { data: { success: false, http_status: 404, code: 'RECORD_NOT_FOUND', error: 'Empreendimento não encontrado.' }, error: null };
          }
          target = item;
        } else {
          const list =
            params.p_operacao === 'propor_alteracao_empreendedor'
              ? state.empreendedores
              : params.p_operacao === 'propor_alteracao_barragem'
              ? state.barragens
              : state.rts;
          target = list.find(r => r.id === params.p_registro_id);
          if (!target) {
            return { data: { success: false, http_status: 404, code: 'RECORD_NOT_FOUND', error: 'Registro não encontrado.' }, error: null };
          }
        }

        const solicId = crypto.randomUUID();
        const entidadeTipo = isEmpreendimento
          ? 'empreendimento'
          : params.p_operacao.replace('propor_alteracao_', '');
        const tabelaNome =
          entidadeTipo === 'empreendedor' || entidadeTipo === 'empreendimento'
            ? 'empreendedores'
            : entidadeTipo === 'barragem'
            ? 'barragens'
            : 'rts';

        const now = new Date().toISOString();
        const row = {
          id: solicId,
          sistema_origem: params.p_sistema_origem,
          operacao: params.p_operacao,
          tipo_solicitacao: 'ALTERACAO',
          entidade_tipo: entidadeTipo,
          entidade_pai_id: params.p_entidade_pai_id ?? null,
          tabela_nome: tabelaNome,
          registro_id: params.p_registro_id,
          idempotency_key: params.p_idempotency_key,
          jti: params.p_jti,
          usuario_origem: params.p_usuario_origem,
          matricula_origem: params.p_matricula_origem ?? null,
          referencia_externa: params.p_referencia_externa ?? null,
          justificativa: params.p_justificativa,
          dados_propostos: params.p_dados_propostos,
          dados_atuais_snapshot: JSON.parse(JSON.stringify(target)),
          vinculos_verificados: null,
          status: 'Pendente',
          solicitado_em: now
        };
        state.solicitacoes.push(row);
        state.historico.push({
          id: crypto.randomUUID(),
          solicitacao_id: solicId,
          evento: 'CRIADA',
          status_anterior: null,
          status_novo: 'Pendente',
          ator_tipo: 's2s',
          sistema_origem: params.p_sistema_origem,
          ator_login: params.p_usuario_origem,
          ator_matricula: params.p_matricula_origem ?? null,
          justificativa: params.p_justificativa,
          created_at: now
        });

        const resObj = {
          success: true,
          http_status: 202,
          solicitacao_id: solicId,
          status: 'Pendente',
          entidade_tipo: entidadeTipo,
          entidade_pai_id: params.p_entidade_pai_id ?? null,
          tabela_nome: tabelaNome,
          registro_id: params.p_registro_id
        };
        state.logs.push({
          id: crypto.randomUUID(),
          sistema_origem: params.p_sistema_origem,
          jti: params.p_jti,
          operacao: params.p_operacao,
          idempotency_key: params.p_idempotency_key,
          request_hash_sha256: params.p_request_hash_sha256,
          status_execucao: 'sucesso',
          resultado_resumo: resObj
        });

        return {
          data: resObj,
          error: null
        };
      }

      if (fn === 's2s_criar_solicitacao_exclusao') {
        const entidadeTipo = params.p_operacao.replace('propor_exclusao_', '');
        if (entidadeTipo === 'empreendimento') {
          const emp = state.empreendedores.find(e => e.id === params.p_entidade_pai_id);
          const item = Array.isArray(emp?.empreendimentos)
            ? emp.empreendimentos.find((x: any) => String(x.id) === String(params.p_registro_id))
            : null;
          if (!emp || !item) {
            return { data: { success: false, http_status: 404, code: 'RECORD_NOT_FOUND', error: 'Empreendimento não encontrado.' }, error: null };
          }
        } else {
          const list =
            entidadeTipo === 'empreendedor'
              ? state.empreendedores
              : entidadeTipo === 'barragem'
              ? state.barragens
              : state.rts;
          if (!list.find(r => r.id === params.p_registro_id)) {
            return { data: { success: false, http_status: 404, code: 'RECORD_NOT_FOUND', error: 'Registro não encontrado.' }, error: null };
          }
        }

        const links = checkBlockingLinks(entidadeTipo, params.p_registro_id, params.p_entidade_pai_id);
        if (links.has_blocking_links) {
          return {
            data: {
              success: false,
              http_status: 409,
              code: 'BLOCKING_LINKS_EXIST',
              error: 'Exclusão controlada bloqueada por vínculos oficiais ativos.',
              vinculos_bloqueantes: links
            },
            error: null
          };
        }

        const solicId = crypto.randomUUID();
        const tabelaNome =
          entidadeTipo === 'empreendedor' || entidadeTipo === 'empreendimento'
            ? 'empreendedores'
            : entidadeTipo === 'barragem'
            ? 'barragens'
            : 'rts';
        const now = new Date().toISOString();
        const row = {
          id: solicId,
          sistema_origem: params.p_sistema_origem,
          operacao: params.p_operacao,
          tipo_solicitacao: 'EXCLUSAO',
          entidade_tipo: entidadeTipo,
          entidade_pai_id: params.p_entidade_pai_id ?? null,
          tabela_nome: tabelaNome,
          registro_id: params.p_registro_id,
          usuario_origem: params.p_usuario_origem,
          matricula_origem: params.p_matricula_origem ?? null,
          referencia_externa: params.p_referencia_externa ?? null,
          justificativa: params.p_justificativa,
          dados_propostos: { situacao: entidadeTipo === 'barragem' ? 'Inativa' : 'Inativo' },
          dados_atuais_snapshot: {},
          vinculos_verificados: links,
          status: 'Pendente',
          solicitado_em: now
        };
        state.solicitacoes.push(row);
        state.historico.push({
          id: crypto.randomUUID(),
          solicitacao_id: solicId,
          evento: 'CRIADA',
          status_anterior: null,
          status_novo: 'Pendente',
          ator_tipo: 's2s',
          sistema_origem: params.p_sistema_origem,
          ator_login: params.p_usuario_origem,
          ator_matricula: params.p_matricula_origem ?? null,
          justificativa: params.p_justificativa,
          created_at: now
        });

        return {
          data: {
            success: true,
            http_status: 202,
            solicitacao_id: solicId,
            status: 'Pendente',
            entidade_tipo: entidadeTipo,
            entidade_pai_id: params.p_entidade_pai_id ?? null,
            tabela_nome: tabelaNome,
            registro_id: params.p_registro_id,
            vinculos_verificados: links
          },
          error: null
        };
      }

      if (fn === 'admin_decidir_solicitacao_s2s') {
        const admin = Object.values(options.usuarios || {}).find(
          u =>
            u.auth_user_id === params.p_admin_auth_user_id &&
            u.papel === 'Administrador' &&
            u.situacao === 'Ativo'
        );
        if (!admin) {
          return {
            data: { success: false, http_status: 403, code: 'ADMIN_REQUIRED', error: 'Somente Admin ativo.' },
            error: null
          };
        }
        const solic = state.solicitacoes.find(s => s.id === params.p_solicitacao_id);
        if (!solic) {
          return { data: { success: false, http_status: 404, code: 'SOLICITATION_NOT_FOUND', error: 'Não encontrada.' }, error: null };
        }
        if (solic.status !== 'Pendente') {
          return { data: { success: false, http_status: 409, code: 'SOLICITATION_ALREADY_DECIDED', error: 'Já analisada.' }, error: null };
        }

        const now = new Date().toISOString();
        if (params.p_decisao === 'rejeitar') {
          solic.status = 'Rejeitada';
          solic.analisado_em = now;
          solic.analisado_por_login = admin.login;
          solic.observacao_analise = params.p_observacao;
          state.historico.push({
            id: crypto.randomUUID(),
            solicitacao_id: solic.id,
            evento: 'REJEITADA',
            status_anterior: 'Pendente',
            status_novo: 'Rejeitada',
            ator_tipo: 'admin',
            sistema_origem: 'administra',
            ator_login: admin.login,
            ator_matricula: null,
            justificativa: params.p_observacao,
            created_at: now
          });
          return {
            data: { success: true, solicitacao_id: solic.id, status: 'Rejeitada', analisado_por_login: admin.login },
            error: null
          };
        }

        if (solic.tipo_solicitacao === 'EXCLUSAO') {
          const links = checkBlockingLinks(solic.entidade_tipo, solic.registro_id, solic.entidade_pai_id);
          if (links.has_blocking_links) {
            return {
              data: {
                success: false,
                http_status: 409,
                code: 'BLOCKING_LINKS_EXIST',
                error: 'Aprovação bloqueada porque surgiram vínculos ativos.',
                vinculos_bloqueantes: links
              },
              error: null
            };
          }
        }

        const histId = crypto.randomUUID();
        if (solic.entidade_tipo === 'empreendimento') {
          const emp = state.empreendedores.find(e => e.id === solic.entidade_pai_id);
          const item = emp?.empreendimentos?.find((x: any) => String(x.id) === String(solic.registro_id));
          if (item) Object.assign(item, solic.dados_propostos);
        } else {
          const list =
            solic.tabela_nome === 'empreendedores'
              ? state.empreendedores
              : solic.tabela_nome === 'barragens'
              ? state.barragens
              : state.rts;
          const target = list.find(r => r.id === solic.registro_id);
          if (target) Object.assign(target, solic.dados_propostos);
        }

        solic.status = 'Aprovada';
        solic.analisado_em = now;
        solic.analisado_por_login = admin.login;
        solic.observacao_analise = params.p_observacao;
        solic.historico_id = histId;
        state.historico.push({
          id: crypto.randomUUID(),
          solicitacao_id: solic.id,
          evento: 'APROVADA',
          status_anterior: 'Pendente',
          status_novo: 'Aprovada',
          ator_tipo: 'admin',
          sistema_origem: 'administra',
          ator_login: admin.login,
          ator_matricula: null,
          justificativa: params.p_observacao,
          created_at: now
        });

        return {
          data: {
            success: true,
            solicitacao_id: solic.id,
            status: 'Aprovada',
            historico_id: histId,
            analisado_por_login: admin.login
          },
          error: null
        };
      }

      return { data: null, error: { message: 'unknown rpc' } };
    }
  };

  return mock;
}

function activePoliciesForNotifica() {
  const ops = [
    ['propor_alteracao_empreendedor', 'proposta_aprovacao'],
    ['propor_alteracao_barragem', 'proposta_aprovacao'],
    ['propor_alteracao_rt', 'proposta_aprovacao'],
    ['propor_exclusao_empreendedor', 'proposta_aprovacao'],
    ['propor_exclusao_barragem', 'proposta_aprovacao'],
    ['propor_exclusao_rt', 'proposta_aprovacao']
  ];
  return ops.map(([operacao, modo]) => ({
    id: crypto.randomUUID(),
    sistema_origem: 'notifica',
    operacao,
    modo,
    ativo: true,
    parametros: {},
    restricoes: {}
  }));
}

test('1. Consultas oficiais GET /api/v2/rts e /api/v2/empreendimentos respeitam escopo, mascaramento, filtros e relações persistidas', async () => {
  const { publicKeyPem, privateKey } = createKeyPair();
  const rtId1 = '11111111-1111-4111-8111-111111111111';
  const rtId2 = '22222222-2222-4222-8222-222222222222';
  const empId = '33333333-3333-4333-8333-333333333333';
  const damId = '44444444-4444-4444-8444-444444444444';

  const mock = createNotificaMockSupabase({
    clients: [
      {
        sistema: 'notifica',
        kid: 'notifica-k1',
        public_key_pem: publicKeyPem,
        escopos: ['rts:read', 'empreendimentos:read', 'barragens:read', 'empreendedores:read'],
        ativo: true
      }
    ],
    rts: [
      {
        id: rtId2,
        nome: 'Eng. Maria Oliveira',
        registro: 'CREA-MT 12345',
        conselho: 'CREA',
        uf: 'MT',
        formacao: 'Engenharia Civil',
        cpf: '52998224725',
        email: 'maria@eng.mt.gov.br',
        telefone: '65999887766',
        situacao: 'Ativo',
        updated_at: '2026-12-01T10:00:00Z',
        created_at: '2026-12-02T10:00:00Z'
      },
      {
        id: rtId1,
        nome: 'Eng. Carlos Inativo',
        registro: 'CREA-MT 99999',
        conselho: 'CREA',
        uf: 'MT',
        formacao: 'Agronomia',
        cpf: '11144477735',
        email: 'carlos@inativo.com',
        telefone: '6533221100',
        situacao: 'Inativo',
        updated_at: '2026-12-01T08:00:00Z',
        created_at: '2026-12-01T08:00:00Z'
      }
    ],
    rtVinculos: [
      {
        id: '55555555-5555-4555-8555-555555555555',
        rt_id: rtId2,
        barragem_id: damId,
        art_rrt: 'ART-2026-001',
        situacao: 'Ativo'
      }
    ],
    barragens: [
      {
        id: damId,
        nome: 'Barragem Oficial Cuiabá',
        empreendimento: 'Fazenda Esperança',
        municipio: 'Cuiabá',
        uf: 'MT',
        situacao: 'Ativa',
        empreendedor_id: empId,
        created_at: '2026-12-02T10:00:00Z'
      }
    ],
    empreendedores: [
      {
        id: empId,
        nome: 'Agropecuária Esperança Ltda',
        cpf_cnpj: '11222333000181',
        cidade: 'Cuiabá',
        uf: 'MT',
        situacao: 'Ativo',
        empreendimentos: [
          {
            id: 'empd-oficial-1',
            nome: 'Fazenda Esperança',
            car: 'MT-5103403-ABC123',
            municipio: 'Cuiabá',
            uf: 'MT',
            barragemId: damId,
            situacao: 'Ativo'
          },
          {
            id: 'empd-oficial-2',
            nome: 'Fazenda Vitória',
            car: 'MT-5103403-DEF456',
            municipio: 'Várzea Grande',
            uf: 'MT',
            situacao: 'Inativo'
          }
        ],
        created_at: '2026-12-02T10:00:00Z',
        updated_at: '2026-12-02T10:00:00Z'
      }
    ]
  });
  setTestSupabaseAdminForSemaAudit(mock);

  try {
    // /api/v2/rts com filtro situacao=Ativo e relações oficiais persistidas
    const reqRt = createSignedS2sRequest({
      method: 'GET',
      url: '/api/v2/rts?situacao=Ativo',
      kid: 'notifica-k1',
      privateKey,
      consumerUserId: 'analista.notifica',
      query: { resource: 'rts', situacao: 'Ativo' }
    });
    const resRt = createMockRes();
    await resourceHandler(reqRt, resRt);
    assert.equal(resRt.getStatus(), 200);
    const rtBody = resRt.getBody();
    assert.equal(rtBody.items.length, 1);
    assert.equal(rtBody.items[0].id, rtId2);
    assert.ok(String(rtBody.items[0].cpf).includes('***'));
    assert.notEqual(rtBody.items[0].cpf, '52998224725');
    assert.ok(String(rtBody.items[0].email).includes('***'));
    assert.equal(rtBody.items[0].vinculosOficiais.length, 1);
    assert.equal(rtBody.items[0].vinculosOficiais[0].barragemId, damId);

    // /api/v2/empreendimentos com filtro (q + situacao) e paginação por cursor
    const reqEmpd = createSignedS2sRequest({
      method: 'GET',
      url: '/api/v2/empreendimentos?q=Esperan&situacao=Ativo',
      kid: 'notifica-k1',
      privateKey,
      consumerUserId: 'analista.notifica',
      query: { resource: 'empreendimentos', q: 'Esperan', situacao: 'Ativo' }
    });
    const resEmpd = createMockRes();
    await resourceHandler(reqEmpd, resEmpd);
    assert.equal(resEmpd.getStatus(), 200);
    const empdBody = resEmpd.getBody();
    assert.equal(empdBody.items.length, 1);
    assert.equal(empdBody.items[0].id, 'empd-oficial-1');
    assert.equal(empdBody.items[0].empreendedorId, empId);
    assert.equal(empdBody.items[0].barragensVinculadasIds[0], damId);
    assert.ok(String(empdBody.items[0].empreendedorCpfCnpj).includes('***'));
    assert.notEqual(empdBody.items[0].empreendedorCpfCnpj, '11222333000181');

    const reqEmpdP1 = createSignedS2sRequest({
      method: 'GET',
      url: '/api/v2/empreendimentos?limit=1',
      kid: 'notifica-k1',
      privateKey,
      consumerUserId: 'analista.notifica',
      query: { resource: 'empreendimentos', limit: '1' }
    });
    const resEmpdP1 = createMockRes();
    await resourceHandler(reqEmpdP1, resEmpdP1);
    assert.equal(resEmpdP1.getStatus(), 200);
    assert.equal(resEmpdP1.getBody().items.length, 1);
    assert.equal(resEmpdP1.getBody().pagination.hasMore, true);
    const nextCursor = resEmpdP1.getBody().pagination.nextCursor;
    assert.ok(nextCursor);

    const reqEmpdP2 = createSignedS2sRequest({
      method: 'GET',
      url: `/api/v2/empreendimentos?limit=1&cursor=${nextCursor}`,
      kid: 'notifica-k1',
      privateKey,
      consumerUserId: 'analista.notifica',
      query: { resource: 'empreendimentos', limit: '1', cursor: nextCursor }
    });
    const resEmpdP2 = createMockRes();
    await resourceHandler(reqEmpdP2, resEmpdP2);
    assert.equal(resEmpdP2.getStatus(), 200);
    assert.equal(resEmpdP2.getBody().items.length, 1);
    assert.equal(resEmpdP2.getBody().items[0].id, 'empd-oficial-2');
    assert.equal(resEmpdP2.getBody().pagination.hasMore, false);

    // Regressão: /api/v2/barragens continua rejeitando filtro situacao=Ativa com 400
    const reqDamInvalid = createSignedS2sRequest({
      method: 'GET',
      url: '/api/v2/barragens?situacao=Ativa',
      kid: 'notifica-k1',
      privateKey,
      query: { resource: 'barragens', situacao: 'Ativa' }
    });
    const resDamInvalid = createMockRes();
    await resourceHandler(reqDamInvalid, resDamInvalid);
    assert.equal(resDamInvalid.getStatus(), 400);
  } finally {
    setTestSupabaseAdminForSemaAudit(null);
  }
});

test('2. Identidade obrigatória via x-consumer-user-id, preservação de zeros à esquerda na matrícula e rejeição de campos forjados', async () => {
  const { publicKeyPem, privateKey } = createKeyPair();
  const empId = '66666666-6666-4666-8666-666666666666';

  const mock = createNotificaMockSupabase({
    clients: [
      {
        sistema: 'notifica',
        kid: 'notifica-k1',
        public_key_pem: publicKeyPem,
        escopos: ['operacoes:write'],
        ativo: true
      }
    ],
    politicas: activePoliciesForNotifica(),
    empreendedores: [{ id: empId, nome: 'Original', situacao: 'Ativo' }]
  });
  setTestSupabaseAdminForSemaAudit(mock);

  try {
    // Sem x-consumer-user-id -> 401 ACTOR_REQUIRED
    const reqNoActor = createSignedS2sRequest({
      method: 'POST',
      url: '/api/v2/operacoes',
      kid: 'notifica-k1',
      privateKey,
      query: { resource: 'operacoes' },
      body: {
        operacao: 'propor_alteracao_empreendedor',
        idempotencyKey: 'notifica-no-actor-1',
        autorOrigem: { usuario: 'joao.mesa', matricula: '00042' },
        registroId: empId,
        justificativa: 'Correção de telefone cadastral na Mesa Virtual.',
        dados: { telefone: '65999990000' }
      }
    });
    const resNoActor = createMockRes();
    await resourceHandler(reqNoActor, resNoActor);
    assert.equal(resNoActor.getStatus(), 401);
    assert.equal(resNoActor.getBody().code, 'ACTOR_REQUIRED');

    // Divergência entre x-consumer-user-id e autorOrigem.usuario -> 400 ACTOR_MISMATCH
    const reqMismatch = createSignedS2sRequest({
      method: 'POST',
      url: '/api/v2/operacoes',
      kid: 'notifica-k1',
      privateKey,
      consumerUserId: 'maria.mesa',
      query: { resource: 'operacoes' },
      body: {
        operacao: 'propor_alteracao_empreendedor',
        idempotencyKey: 'notifica-mismatch-1',
        autorOrigem: { usuario: 'joao.mesa', matricula: '00042' },
        registroId: empId,
        justificativa: 'Tentativa com usuário diferente.',
        dados: { telefone: '65999990000' }
      }
    });
    const resMismatch = createMockRes();
    await resourceHandler(reqMismatch, resMismatch);
    assert.equal(resMismatch.getStatus(), 400);
    assert.equal(resMismatch.getBody().code, 'ACTOR_MISMATCH');

    // Campo forjado semVinculos -> 400 FORBIDDEN_CONTROL_FIELD
    const reqForged = createSignedS2sRequest({
      method: 'POST',
      url: '/api/v2/operacoes',
      kid: 'notifica-k1',
      privateKey,
      consumerUserId: 'joao.mesa',
      query: { resource: 'operacoes' },
      body: {
        operacao: 'propor_exclusao_empreendedor',
        idempotencyKey: 'notifica-forged-1',
        autorOrigem: { usuario: 'joao.mesa', matricula: '00042' },
        registroId: empId,
        justificativa: 'Solicitação com campo proibido.',
        semVinculos: true
      }
    });
    const resForged = createMockRes();
    await resourceHandler(reqForged, resForged);
    assert.equal(resForged.getStatus(), 400);
    assert.equal(resForged.getBody().code, 'FORBIDDEN_CONTROL_FIELDS');

    // Matrícula '00042' preservada literalmente como texto
    const reqOk = createSignedS2sRequest({
      method: 'POST',
      url: '/api/v2/operacoes',
      kid: 'notifica-k1',
      privateKey,
      consumerUserId: 'joao.mesa',
      query: { resource: 'operacoes' },
      body: {
        operacao: 'propor_alteracao_empreendedor',
        idempotencyKey: 'notifica-ok-mat-1',
        autorOrigem: { usuario: 'joao.mesa', matricula: '00042' },
        registroId: empId,
        justificativa: 'Atualização de endereço validada na Mesa Virtual.',
        dados: { observacoes: 'Atualizado via Mesa Virtual' }
      }
    });
    const resOk = createMockRes();
    await resourceHandler(reqOk, resOk);
    assert.equal(resOk.getStatus(), 202);
    assert.equal(resOk.getBody().matriculaOrigem, '00042');
    assert.equal(mock._state.solicitacoes[0].matricula_origem, '00042');
    assert.equal(mock._state.empreendedores[0].observacoes, undefined); // Nunca muta diretamente!
  } finally {
    setTestSupabaseAdminForSemaAudit(null);
  }
});

test('3 & 4. Operações de escrita de empreendimento bloqueadas, proposta de barragem e exclusão controlada com vínculos oficiais no servidor', async () => {
  const { publicKeyPem, privateKey } = createKeyPair();
  const empId = '77777777-7777-4777-8777-777777777777';
  const damId = '88888888-8888-4888-8888-888888888888';
  const rtLivreId = '99999999-9999-4999-8999-999999999999';

  const mock = createNotificaMockSupabase({
    clients: [
      {
        sistema: 'notifica',
        kid: 'notifica-k1',
        public_key_pem: publicKeyPem,
        escopos: ['operacoes:write'],
        ativo: true
      }
    ],
    usuarios: {
      'jwt-admin': {
        id: 'u-adm',
        auth_user_id: 'auth-adm',
        papel: 'Administrador',
        situacao: 'Ativo',
        login: 'admin.csb',
        nome: 'Admin CSB'
      }
    },
    politicas: activePoliciesForNotifica(),
    empreendedores: [
      {
        id: empId,
        nome: 'Empreendedor Vinculado',
        situacao: 'Ativo',
        empreendimentos: [
          {
            id: 'empd-1',
            nome: 'Fazenda Santa Luzia',
            car: 'MT-5100000-XYZ',
            municipio: 'Sinop',
            uf: 'MT',
            barragemId: damId,
            situacao: 'Ativo'
          }
        ]
      }
    ],
    barragens: [
      {
        id: damId,
        nome: 'Barragem Vinculada',
        municipio: 'Sinop',
        empreendedor_id: empId,
        situacao: 'Ativa'
      }
    ],
    rts: [{ id: rtLivreId, nome: 'RT Sem Vínculos', situacao: 'Ativo' }]
  });
  setTestSupabaseAdminForSemaAudit(mock);

  try {
    // Operações de escrita de empreendimento permanecem bloqueadas (403 OPERATION_BLOCKED)
    for (const blockedOp of [
      'propor_alteracao_empreendimento_vinculado',
      'propor_exclusao_empreendimento'
    ] as const) {
      const reqBlocked = createSignedS2sRequest({
        method: 'POST',
        url: '/api/v2/operacoes',
        kid: 'notifica-k1',
        privateKey,
        consumerUserId: 'analista.mesa',
        query: { resource: 'operacoes' },
        body: {
          operacao: blockedOp,
          idempotencyKey: `blocked-${blockedOp}-1`,
          autorOrigem: { usuario: 'analista.mesa', matricula: '00711' },
          entidadePaiId: empId,
          registroId: 'empd-1',
          justificativa: 'Tentativa de operação em empreendimento bloqueada por divergência de schema.',
          ...(blockedOp === 'propor_alteracao_empreendimento_vinculado'
            ? { dados: { municipio: 'Sorriso' } }
            : {})
        }
      });
      const resBlocked = createMockRes();
      await resourceHandler(reqBlocked, resBlocked);
      assert.equal(resBlocked.getStatus(), 403);
      assert.equal(resBlocked.getBody().code, 'OPERATION_BLOCKED');

      const reqActivateBlocked = createAdminRequest({
        method: 'POST',
        url: '/api/v2/politicas',
        jwt: 'jwt-admin',
        query: { resource: 'politicas' },
        body: {
          sistemaOrigem: 'notifica',
          operacao: blockedOp,
          modo: 'proposta_aprovacao',
          ativo: true
        }
      });
      const resActivateBlocked = createMockRes();
      await resourceHandler(reqActivateBlocked, resActivateBlocked);
      assert.equal(resActivateBlocked.getStatus(), 422);
      assert.equal(resActivateBlocked.getBody().code, 'OPERATION_BLOCKED');
    }

    // Alteração de barragem não aceita empreendimento_id enquanto empreendimentos estiver bloqueado
    const reqBarEmpId = createSignedS2sRequest({
      method: 'POST',
      url: '/api/v2/operacoes',
      kid: 'notifica-k1',
      privateKey,
      consumerUserId: 'analista.mesa',
      query: { resource: 'operacoes' },
      body: {
        operacao: 'propor_alteracao_barragem',
        idempotencyKey: 'alt-bar-empd-id-1',
        autorOrigem: { usuario: 'analista.mesa', matricula: '00711' },
        registroId: damId,
        justificativa: 'Tentativa de alterar empreendimento_id diretamente.',
        dados: { empreendimento_id: 'empd-1' }
      }
    });
    const resBarEmpId = createMockRes();
    await resourceHandler(reqBarEmpId, resBarEmpId);
    assert.equal(resBarEmpId.getStatus(), 400);
    assert.equal(resBarEmpId.getBody().code, 'INVALID_PAYLOAD');

    // Alteração suportada de barragem cria proposta Pendente sem mutar registro mestre
    const reqAltBar = createSignedS2sRequest({
      method: 'POST',
      url: '/api/v2/operacoes',
      kid: 'notifica-k1',
      privateKey,
      consumerUserId: 'analista.mesa',
      query: { resource: 'operacoes' },
      body: {
        operacao: 'propor_alteracao_barragem',
        idempotencyKey: 'alt-bar-1',
        autorOrigem: { usuario: 'analista.mesa', matricula: '00711' },
        registroId: damId,
        justificativa: 'Correção de município na Mesa Virtual.',
        dados: { municipio: 'Sorriso' }
      }
    });
    const resAltBar = createMockRes();
    await resourceHandler(reqAltBar, resAltBar);
    assert.equal(resAltBar.getStatus(), 202);
    assert.equal(resAltBar.getBody().status, 'Pendente');
    assert.equal(mock._state.barragens[0].municipio, 'Sinop');

    // Exclusão de empreendedor com barragem vinculada -> 409 BLOCKING_LINKS_EXIST
    const reqExclBlocked = createSignedS2sRequest({
      method: 'POST',
      url: '/api/v2/operacoes',
      kid: 'notifica-k1',
      privateKey,
      consumerUserId: 'analista.mesa',
      query: { resource: 'operacoes' },
      body: {
        operacao: 'propor_exclusao_empreendedor',
        idempotencyKey: 'excl-emp-blocked-1',
        autorOrigem: { usuario: 'analista.mesa', matricula: '00711' },
        registroId: empId,
        justificativa: 'Solicitação de exclusão com vínculo existente.'
      }
    });
    const resExclBlocked = createMockRes();
    await resourceHandler(reqExclBlocked, resExclBlocked);
    assert.equal(resExclBlocked.getStatus(), 409);
    assert.equal(resExclBlocked.getBody().code, 'BLOCKING_LINKS_EXIST');
    assert.equal(resExclBlocked.getBody().vinculosBloqueantes.hasBlockingLinks, true);
    assert.equal(resExclBlocked.getBody().vinculosBloqueantes.totalLinks, 2);
    assert.ok(
      resExclBlocked
        .getBody()
        .vinculosBloqueantes.links.some((l: any) => l.tipo === 'barragens' && l.quantidade === 1)
    );

    // Exclusão de RT sem vínculos -> 202 Pendente (e RT permanece Ativo até Admin aprovar)
    const reqExclRt = createSignedS2sRequest({
      method: 'POST',
      url: '/api/v2/operacoes',
      kid: 'notifica-k1',
      privateKey,
      consumerUserId: 'analista.mesa',
      query: { resource: 'operacoes' },
      body: {
        operacao: 'propor_exclusao_rt',
        idempotencyKey: 'excl-rt-ok-1',
        autorOrigem: { usuario: 'analista.mesa', matricula: '00711' },
        registroId: rtLivreId,
        justificativa: 'Profissional desligado sem vínculos ativos.'
      }
    });
    const resExclRt = createMockRes();
    await resourceHandler(reqExclRt, resExclRt);
    assert.equal(resExclRt.getStatus(), 202);
    assert.equal(resExclRt.getBody().tipoSolicitacao, 'EXCLUSAO');
    assert.equal(mock._state.rts[0].situacao, 'Ativo');
  } finally {
    setTestSupabaseAdminForSemaAudit(null);
  }
});

test('5 & 6. Consulta S2S isolada por sistema+solicitante e decisão administrativa obrigando justificativa e revalidação de vínculos', async () => {
  const { publicKeyPem: notificaPub, privateKey: notificaPriv } = createKeyPair();
  const { publicKeyPem: classificaPub, privateKey: classificaPriv } = createKeyPair();
  const rtId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const solicNotificaUserA = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const solicNotificaUserB = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const solicClassifica = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

  const mock = createNotificaMockSupabase({
    clients: [
      {
        sistema: 'notifica',
        kid: 'notifica-k1',
        public_key_pem: notificaPub,
        escopos: ['solicitacoes:read', 'operacoes:write'],
        ativo: true
      },
      {
        sistema: 'classifica',
        kid: 'classifica-k1',
        public_key_pem: classificaPub,
        escopos: ['solicitacoes:read'],
        ativo: true
      }
    ],
    usuarios: {
      'jwt-admin': {
        id: 'u-adm',
        auth_user_id: 'auth-adm',
        papel: 'Administrador',
        situacao: 'Ativo',
        login: 'admin.csb',
        nome: 'Admin CSB'
      },
      'jwt-analista': {
        id: 'u-ana',
        auth_user_id: 'auth-ana',
        papel: 'Analista',
        situacao: 'Ativo',
        login: 'analista.csb',
        nome: 'Analista CSB'
      }
    },
    rts: [{ id: rtId, nome: 'RT Alvo', situacao: 'Ativo' }],
    solicitacoes: [
      {
        id: solicNotificaUserA,
        sistema_origem: 'notifica',
        operacao: 'propor_exclusao_rt',
        tipo_solicitacao: 'EXCLUSAO',
        entidade_tipo: 'rt',
        tabela_nome: 'rts',
        registro_id: rtId,
        usuario_origem: 'usuario.a',
        matricula_origem: '00101',
        justificativa: 'Solicitação do usuário A',
        dados_propostos: { situacao: 'Inativo' },
        dados_atuais_snapshot: { cpf: '52998224725' },
        vinculos_verificados: { has_blocking_links: false, total_vinculos: 0 },
        status: 'Pendente',
        solicitado_em: '2026-12-10T10:00:00Z'
      },
      {
        id: solicNotificaUserB,
        sistema_origem: 'notifica',
        operacao: 'propor_alteracao_rt',
        tipo_solicitacao: 'ALTERACAO',
        entidade_tipo: 'rt',
        tabela_nome: 'rts',
        registro_id: rtId,
        usuario_origem: 'usuario.b',
        matricula_origem: '00202',
        justificativa: 'Solicitação do usuário B',
        dados_propostos: { nome: 'Novo Nome' },
        status: 'Pendente',
        solicitado_em: '2026-12-10T11:00:00Z'
      },
      {
        id: solicClassifica,
        sistema_origem: 'classifica',
        operacao: 'propor_alteracao_rt',
        tipo_solicitacao: 'ALTERACAO',
        entidade_tipo: 'rt',
        tabela_nome: 'rts',
        registro_id: rtId,
        usuario_origem: 'usuario.a',
        matricula_origem: '00999',
        justificativa: 'Solicitação do Classifica',
        dados_propostos: { nome: 'Outro' },
        status: 'Pendente',
        solicitado_em: '2026-12-10T12:00:00Z'
      }
    ],
    historico: [
      {
        id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
        solicitacao_id: solicNotificaUserA,
        evento: 'CRIADA',
        status_anterior: null,
        status_novo: 'Pendente',
        ator_tipo: 's2s',
        sistema_origem: 'notifica',
        ator_login: 'usuario.a',
        ator_matricula: '00101',
        justificativa: 'Solicitação do usuário A',
        created_at: '2026-12-10T10:00:00Z'
      }
    ]
  });
  setTestSupabaseAdminForSemaAudit(mock);

  try {
    // S2S lista apenas solicitações do próprio sistema + usuário autenticado
    const reqList = createSignedS2sRequest({
      method: 'GET',
      url: '/api/v2/solicitacoes',
      kid: 'notifica-k1',
      privateKey: notificaPriv,
      consumerUserId: 'usuario.a',
      query: { resource: 'solicitacoes' }
    });
    const resList = createMockRes();
    await resourceHandler(reqList, resList);
    assert.equal(resList.getStatus(), 200);
    assert.equal(resList.getBody().solicitacoes.length, 1);
    assert.equal(resList.getBody().solicitacoes[0].id, solicNotificaUserA);
    assert.equal(resList.getBody().solicitacoes[0].dadosAtuaisResumo, undefined);
    assert.equal(resList.getBody().solicitacoes[0].historico.length, 1);

    // S2S não pode consultar detalhe de outro usuário nem de outro sistema
    const reqCrossUser = createSignedS2sRequest({
      method: 'GET',
      url: `/api/v2/solicitacoes?id=${solicNotificaUserB}`,
      kid: 'notifica-k1',
      privateKey: notificaPriv,
      consumerUserId: 'usuario.a',
      query: { resource: 'solicitacoes', id: solicNotificaUserB }
    });
    const resCrossUser = createMockRes();
    await resourceHandler(reqCrossUser, resCrossUser);
    assert.equal(resCrossUser.getStatus(), 403);
    assert.equal(resCrossUser.getBody().code, 'ACTOR_FORBIDDEN');

    const reqCrossSys = createSignedS2sRequest({
      method: 'GET',
      url: `/api/v2/solicitacoes?id=${solicNotificaUserA}`,
      kid: 'classifica-k1',
      privateKey: classificaPriv,
      consumerUserId: 'usuario.a',
      query: { resource: 'solicitacoes', id: solicNotificaUserA }
    });
    const resCrossSys = createMockRes();
    await resourceHandler(reqCrossSys, resCrossSys);
    assert.equal(resCrossSys.getStatus(), 403);
    assert.equal(resCrossSys.getBody().code, 'ORIGIN_MISMATCH');

    // S2S nunca pode fazer POST em /api/v2/solicitacoes
    const reqS2sPost = createSignedS2sRequest({
      method: 'POST',
      url: '/api/v2/solicitacoes',
      kid: 'notifica-k1',
      privateKey: notificaPriv,
      consumerUserId: 'usuario.a',
      query: { resource: 'solicitacoes' },
      body: { solicitacaoId: solicNotificaUserA, decisao: 'aprovar', observacao: 'Invasão' }
    });
    const resS2sPost = createMockRes();
    await resourceHandler(reqS2sPost, resS2sPost);
    assert.equal(resS2sPost.getStatus(), 403);
    assert.equal(resS2sPost.getBody().code, 'S2S_FORBIDDEN');

    // Analista não pode decidir nem listar via painel Admin
    const reqAnalista = createAdminRequest({
      method: 'POST',
      url: '/api/v2/solicitacoes',
      jwt: 'jwt-analista',
      query: { resource: 'solicitacoes' },
      body: { solicitacaoId: solicNotificaUserA, decisao: 'aprovar', observacao: 'Tentativa' }
    });
    const resAnalista = createMockRes();
    await resourceHandler(reqAnalista, resAnalista);
    assert.equal(resAnalista.getStatus(), 403);
    assert.equal(resAnalista.getBody().code, 'ADMIN_REQUIRED');

    // Admin sem observação mínima de 5 chars -> 400 OBSERVATION_REQUIRED
    const reqNoObs = createAdminRequest({
      method: 'POST',
      url: '/api/v2/solicitacoes',
      jwt: 'jwt-admin',
      query: { resource: 'solicitacoes' },
      body: { solicitacaoId: solicNotificaUserA, decisao: 'aprovar', observacao: 'ok' }
    });
    const resNoObs = createMockRes();
    await resourceHandler(reqNoObs, resNoObs);
    assert.equal(resNoObs.getStatus(), 400);
    assert.equal(resNoObs.getBody().code, 'OBSERVATION_REQUIRED');

    // Admin aprova inativação controlada -> RT fica Inativo e histórico registra APROVADA
    const reqApprove = createAdminRequest({
      method: 'POST',
      url: '/api/v2/solicitacoes',
      jwt: 'jwt-admin',
      query: { resource: 'solicitacoes' },
      body: {
        solicitacaoId: solicNotificaUserA,
        decisao: 'aprovar',
        observacao: 'Conferido na CSB sem vínculos ativos; autorizada inativação lógica.'
      }
    });
    const resApprove = createMockRes();
    await resourceHandler(reqApprove, resApprove);
    assert.equal(resApprove.getStatus(), 200);
    assert.equal(resApprove.getBody().status, 'Aprovada');
    assert.equal(mock._state.rts[0].situacao, 'Inativo');
    assert.equal(mock._state.historico.length, 2);
    assert.equal(mock._state.historico[1].evento, 'APROVADA');
  } finally {
    setTestSupabaseAdminForSemaAudit(null);
  }
});

test('7. Migration incremental 20261211 impõe RLS, gate de compatibilidade pré-DDL, vínculos fail-closed, triggers de concorrência, JTI 409 e imutabilidade', () => {
  assert.equal(fs.existsSync(MIGRATION_PATH), true);
  const sql = fs.readFileSync(MIGRATION_PATH, 'utf8');

  // 1. Gate de compatibilidade pré-DDL (Seção 0 executa antes de ALTER/CREATE TABLE/FUNCTION)
  const compatIdx = sql.indexOf('-- 0. PRÉ-VALIDAÇÃO ESTRUTURAL');
  const firstAlterIdx = sql.indexOf('ALTER TABLE public.integracao_s2s_politicas');
  const firstFuncIdx = sql.indexOf('CREATE OR REPLACE FUNCTION');
  assert.notEqual(compatIdx, -1);
  assert.ok(compatIdx < firstAlterIdx);
  assert.ok(compatIdx < firstFuncIdx);
  assert.match(sql, /chk_s2s_pol_cancelar_pendente_direto/);
  assert.match(sql, /chk_s2s_pol_operacoes_bloqueadas_inativas/);
  assert.match(
    sql,
    /chk_s2s_pol_operacoes_bloqueadas_inativas[\s\S]*?'propor_alteracao_empreendimento_vinculado'[\s\S]*?'propor_exclusao_empreendimento'/
  );
  assert.match(sql, /chk_s2s_solic_entidade_tipo CHECK \(\s*entidade_tipo IN \('empreendedor', 'barragem', 'rt'\)\s*\)/i);
  assert.match(sql, /MIGRATION_COMPAT_ERROR/);
  assert.match(sql, /IF v_col_check <> 13 THEN/);
  assert.match(sql, /pg_get_constraintdef\(c\.oid\)\s+AS\s+con_def/i);
  assert.match(sql, /c\.convalidated/);
  assert.match(sql, /v_has_chk_evento[\s\S]*?v_has_chk_status_novo[\s\S]*?v_has_chk_ator_tipo[\s\S]*?v_has_chk_detalhes/);
  assert.match(sql, /ARRAY\['''APROVADA''',\s*'''CANCELADA''',\s*'''CRIADA''',\s*'''REJEITADA'''\]/);
  assert.match(sql, /ARRAY\['''Aprovada''',\s*'''Cancelada''',\s*'''Pendente''',\s*'''Rejeitada'''\]/);
  assert.match(sql, /ARRAY\['''admin''',\s*'''s2s'''\]/);
  assert.match(sql, /jsonb_typeof\\\("\?detalhes"\?\\\)/);
  assert.doesNotMatch(sql, /SELECT\s+count\(DISTINCT\s+a\.attname\)::int\s+INTO\s+v_chk_cols/i);
  const sec04 = sql.slice(
    sql.indexOf('-- 0.4. Validação estrutural completa'),
    sql.indexOf('-- 1. ATUALIZAR CONSTRAINTS')
  );
  assert.doesNotMatch(sec04, /format\([^)]*%I/);
  assert.match(sql, /v_has_fk_cascade[\s\S]*?confdeltype = 'c'/);
  assert.match(sql, /v_has_fk_restrict[\s\S]*?confdeltype = 'r'/);
  assert.doesNotMatch(sql, /pg_get_constraintdef\([^)]*\)\s+ILIKE/i);

  // Exercita exatamente as expressões de normalização e regex da Seção 0.4 contra saídas reais de pg_get_constraintdef
  const evaluatePgConstraintDef = (
    colName: 'evento' | 'status_novo' | 'ator_tipo' | 'detalhes',
    conDef: string
  ): boolean => {
    const colRe = `"?${colName}"?`;
    const compact = conDef
      .replace(/\s+/g, '')
      .replace(/::text\[\]/g, '::__TEXT_ARR__')
      .replace(/::text/g, '')
      .replace(/::__TEXT_ARR__/g, '::text[]');

    if (colName === 'detalhes') {
      return new RegExp(
        '^CHECK\\({1,3}(?:\\(?jsonb_typeof\\("?detalhes"?\\)\\)?=\'object\'|\'object\'=\\(?jsonb_typeof\\("?detalhes"?\\)\\)?|\\(?jsonb_typeof\\("?detalhes"?\\)\\)?=ANY\\(ARRAY\\[\'object\'\\]\\)|\\(?jsonb_typeof\\("?detalhes"?\\)\\)?=ANY\\(\'\\{object\\}\'::text\\[\\]\\))\\){1,3}$'
      ).test(compact);
    }

    let vals: string[] | null = null;
    const anyArrayMatch = compact.match(
      new RegExp(`^CHECK\\({1,3}\\(?${colRe}\\)?=ANY\\(ARRAY\\[(\'[^\']+\'(?:,\'[^\']+\')*)\\]\\)\\){1,3}$`)
    );
    if (anyArrayMatch) {
      vals = Array.from(new Set(anyArrayMatch[1].split(','))).sort();
    } else {
      const textArrMatch = compact.match(
        new RegExp(`^CHECK\\({1,3}\\(?${colRe}\\)?=ANY\\(\'\\{([^}]+)\\}\'::text\\[\\]\\)\\){1,3}$`)
      );
      if (textArrMatch) {
        vals = Array.from(
          new Set(textArrMatch[1].split(',').map(el => `'${el.replace(/^"+|"+$/g, '')}'`))
        ).sort();
      } else if (/^CHECK\(.+\)$/.test(compact)) {
        const orBody = compact.slice(5).replace(/[()]/g, '');
        const orRegex = new RegExp(
          `^(?:(?:${colRe}=\'[^\']+\'|\'[^\']+\'=${colRe})(?:OR(?:${colRe}=\'[^\']+\'|\'[^\']+\'=${colRe}))+)$`
        );
        if (orRegex.test(orBody)) {
          vals = Array.from(new Set(orBody.match(/\'[^\']+\'/g) ?? [])).sort();
        }
      }
    }

    const expected: Record<'evento' | 'status_novo' | 'ator_tipo', string[]> = {
      evento: ["'APROVADA'", "'CANCELADA'", "'CRIADA'", "'REJEITADA'"],
      status_novo: ["'Aprovada'", "'Cancelada'", "'Pendente'", "'Rejeitada'"],
      ator_tipo: ["'admin'", "'s2s'"]
    };
    return vals !== null && JSON.stringify(vals) === JSON.stringify(expected[colName]);
  };

  assert.equal(
    evaluatePgConstraintDef(
      'evento',
      "CHECK ((evento = ANY (ARRAY['CRIADA'::text, 'APROVADA'::text, 'REJEITADA'::text, 'CANCELADA'::text])))"
    ),
    true
  );
  assert.equal(
    evaluatePgConstraintDef(
      'evento',
      'CHECK ((("evento" = ANY (ARRAY[\'CRIADA\'::text, \'APROVADA\'::text, \'REJEITADA\'::text, \'CANCELADA\'::text]))))'
    ),
    true
  );
  assert.equal(
    evaluatePgConstraintDef(
      'evento',
      "CHECK ((((evento = 'CRIADA'::text) OR (evento = 'APROVADA'::text)) OR ((evento = 'REJEITADA'::text) OR (evento = 'CANCELADA'::text))))"
    ),
    true
  );
  assert.equal(
    evaluatePgConstraintDef(
      'status_novo',
      "CHECK ((status_novo = ANY (ARRAY['Pendente'::text, 'Aprovada'::text, 'Rejeitada'::text, 'Cancelada'::text])))"
    ),
    true
  );
  assert.equal(
    evaluatePgConstraintDef(
      'status_novo',
      "CHECK ((status_novo = ANY ('{Pendente,Aprovada,Rejeitada,Cancelada}'::text[])))"
    ),
    true
  );
  assert.equal(
    evaluatePgConstraintDef('ator_tipo', "CHECK ((ator_tipo = ANY (ARRAY['s2s'::text, 'admin'::text])))"),
    true
  );
  assert.equal(
    evaluatePgConstraintDef('ator_tipo', "CHECK (((ator_tipo = 's2s'::text) OR (ator_tipo = 'admin'::text)))"),
    true
  );
  assert.equal(
    evaluatePgConstraintDef('detalhes', "CHECK ((jsonb_typeof(detalhes) = 'object'::text))"),
    true
  );
  assert.equal(
    evaluatePgConstraintDef('detalhes', "CHECK (('object'::text = jsonb_typeof(\"detalhes\")))"),
    true
  );

  // Casos permissivos ou incorretos devem ser rejeitados
  assert.equal(evaluatePgConstraintDef('evento', "CHECK ((evento <> ''::text))"), false);
  assert.equal(
    evaluatePgConstraintDef(
      'evento',
      "CHECK ((evento = ANY (ARRAY['CRIADA'::text, 'APROVADA'::text, 'REJEITADA'::text, 'CANCELADA'::text, 'EXTRA'::text])))"
    ),
    false
  );
  assert.equal(
    evaluatePgConstraintDef('evento', "CHECK (((evento = 'CRIADA'::text) OR (evento <> ''::text)))"),
    false
  );
  assert.equal(evaluatePgConstraintDef('ator_tipo', "CHECK ((ator_tipo = ANY (ARRAY['s2s'::text])))"), false);
  assert.equal(
    evaluatePgConstraintDef('detalhes', "CHECK ((jsonb_typeof(detalhes) = ANY (ARRAY['object'::text, 'array'::text])))"),
    false
  );

  // 2. Histórico append-only com imutabilidade real (FK RESTRICT, REVOKE inclusive service_role, triggers)
  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.integracao_s2s_solicitacoes_historico/i);
  assert.match(sql, /REFERENCES public\.integracao_s2s_solicitacoes\(id\) ON DELETE RESTRICT/i);
  assert.doesNotMatch(sql, /integracao_s2s_solicitacoes_historico[\s\S]{0,400}ON DELETE CASCADE/i);
  assert.match(
    sql,
    /ALTER TABLE public\.integracao_s2s_solicitacoes_historico ENABLE ROW LEVEL SECURITY/i
  );
  assert.match(
    sql,
    /REVOKE ALL ON TABLE public\.integracao_s2s_solicitacoes_historico FROM PUBLIC, anon, authenticated/i
  );
  assert.match(
    sql,
    /REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public\.integracao_s2s_solicitacoes_historico FROM service_role/i
  );
  assert.match(sql, /GRANT SELECT, INSERT ON TABLE public\.integracao_s2s_solicitacoes_historico TO service_role/i);
  assert.match(sql, /trg_s2s_solic_hist_no_update_delete/);
  assert.match(sql, /trg_s2s_solic_hist_no_truncate/);

  // 3. Compatibilidade de tipos, vínculos em documento_vinculos/documentos_catalogo com guardas e filtro fail-closed
  assert.match(sql, /b\.empreendedor_id::text\s*=\s*v_id/);
  assert.match(sql, /b\.empreendimento_id::text\s*=\s*\$1/);
  assert.match(sql, /r\.barragem_id::text\s*=\s*v_id/);
  assert.match(sql, /r\.rt_id::text\s*=\s*v_id/);
  assert.match(sql, /lower\(btrim\(COALESCE\(sv\.status::text,\s*''''\)\)\)\s*NOT IN\s*\(''cancelada'',\s*''cancelado''\)/);
  assert.match(sql, /dv\.empreendedor_id::text\s*=\s*\$1/);
  assert.match(sql, /d\.responsavel_tecnico_id::text\s*=\s*\$1/);
  assert.match(sql, /dv\.rt_id::text\s*=\s*\$1/);
  assert.match(sql, /to_regclass\('public\.documento_vinculos'\)/);
  assert.doesNotMatch(sql, /dv\.empreendimento_id/i);
  assert.doesNotMatch(sql, /FROM\s+public\.documento_vinculos[\s\S]{0,160}empreendimento_id/i);
  assert.doesNotMatch(
    sql,
    /table_name\s*=\s*'documento_vinculos'[\s\S]{0,80}column_name\s*=\s*'empreendimento_id'/i
  );
  const empBranchMatch = sql.match(
    /ELSIF\s+v_tipo\s*=\s*'empreendimento'\s+THEN([\s\S]*?)ELSIF\s+v_tipo\s*=\s*'barragem'\s+THEN/i
  );
  assert.ok(empBranchMatch && empBranchMatch[1]);
  assert.doesNotMatch(empBranchMatch[1], /documento_vinculos/i);
  assert.match(sql, /INVALID_FOREIGN_KEY/);
  assert.match(sql, /WHEN foreign_key_violation THEN/i);
  assert.match(sql, /FOREIGN_KEY_VIOLATION/);

  // 4. Concorrência livre de deadlock (locks consultivos s2s_ref_guard sem FOR SHARE cruzado em tuplas mestre) e JTI 409
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.trg_s2s_proteger_vinculos_contra_inativacao/i);
  assert.match(sql, /IF TG_TABLE_NAME = 'empreendedores' THEN[\s\S]*?'empreendimentos'[\s\S]*?barragemId[\s\S]*?barragem_id/);
  assert.match(sql, /pg_advisory_xact_lock_shared\(\s*pg_catalog\.hashtextextended\('s2s_ref_guard:barragem:' \|\| v_bid, 0\)/);
  assert.match(sql, /pg_advisory_xact_lock_shared\(\s*pg_catalog\.hashtextextended\('s2s_ref_guard:empreendedor:' \|\| v_empreendedor_id, 0\)/);
  assert.match(sql, /pg_advisory_xact_lock\(\s*pg_catalog\.hashtextextended\('s2s_ref_guard:' \|\| v_solic\.entidade_tipo \|\| ':' \|\| v_solic\.registro_id, 0\)/);
  const trgBody = sql
    .slice(
      sql.indexOf('CREATE OR REPLACE FUNCTION public.trg_s2s_proteger_vinculos_contra_inativacao()'),
      sql.indexOf('REVOKE ALL ON FUNCTION public.trg_s2s_proteger_vinculos_contra_inativacao()')
    )
    .replace(/--.*$/gm, '');
  assert.doesNotMatch(trgBody, /\bFOR\s+SHARE\b/i);
  assert.match(
    trgBody,
    /pg_catalog\.pg_advisory_xact_lock\(\s*pg_catalog\.hashtextextended\('s2s_ref_guard:barragem:' \|\| v_self_id, 0\)[\s\S]*?s2s_verificar_vinculos_bloqueantes\('barragem', v_self_id, NULL\)[\s\S]*?BLOCKING_LINKS_EXIST/
  );
  assert.match(
    trgBody,
    /pg_catalog\.pg_advisory_xact_lock\(\s*pg_catalog\.hashtextextended\('s2s_ref_guard:rt:' \|\| v_self_id, 0\)[\s\S]*?s2s_verificar_vinculos_bloqueantes\('rt', v_self_id, NULL\)[\s\S]*?BLOCKING_LINKS_EXIST/
  );
  assert.match(
    trgBody,
    /pg_catalog\.pg_advisory_xact_lock\(\s*pg_catalog\.hashtextextended\('s2s_ref_guard:empreendedor:' \|\| v_self_id, 0\)[\s\S]*?s2s_verificar_vinculos_bloqueantes\('empreendedor', v_self_id, NULL\)[\s\S]*?BLOCKING_LINKS_EXIST[\s\S]*?mantendo empreendimentos ativos no payload/
  );
  assert.match(sql, /FOREACH v_tbl IN ARRAY ARRAY\[[\s\S]*?'empreendedores'[\s\S]*?'barragens'[\s\S]*?'rts'/);
  assert.match(sql, /CREATE TRIGGER trg_s2s_guard_parent_ref BEFORE INSERT OR UPDATE ON public\.%I/i);
  assert.match(sql, /REFERENCED_ENTITY_INACTIVE/);
  assert.doesNotMatch(sql, /FROM public\.responsaveis_tecnicos_barragens r WHERE r\.barragem_id::text = v_solic\.registro_id FOR SHARE/i);
  assert.match(sql, /pg_advisory_xact_lock\([\s\S]*?'s2s_jti:'/);
  assert.match(sql, /pg_advisory_xact_lock\([\s\S]*?'s2s_idem:'/);
  assert.match(sql, /'http_status',\s*409,\s*'code',\s*'JTI_REPLAY'/);
  assert.doesNotMatch(sql, /'http_status',\s*401,\s*'code',\s*'JTI_REPLAY'/);
  assert.match(sql, /uq_s2s_op_log_sistema_jti_sucesso/);
  assert.match(sql, /'em_processamento'/);
  assert.match(sql, /WHEN unique_violation THEN/i);

  const contractsSql = fs.readFileSync(
    path.join(ROOT_DIR, 'supabase', 'tests', '20261211_pg_staging_contracts.sql'),
    'utf8'
  );
  const concurrencySh = fs.readFileSync(
    path.join(ROOT_DIR, 'supabase', 'tests', '20261211_pg_staging_concurrency.sh'),
    'utf8'
  );
  assert.match(contractsSql, /TESTE 5:[\s\S]*?public\.empreendedores\.empreendimentos/);
  assert.match(contractsSql, /TESTE 6:[\s\S]*?Inativação direta[\s\S]*?BLOCKING_LINKS_EXIST[\s\S]*?admin_decidir_solicitacao_s2s/);
  assert.match(concurrencySh, /Resultado 5a \(inativação vence\)[\s\S]*?REFERENCED_ENTITY_INACTIVE/);
  assert.match(concurrencySh, /Resultado 5b \(JSONB vence\)[\s\S]*?BLOCKING_LINKS_EXIST/);
  assert.match(concurrencySh, /5c\. Corrida bidirecional barragem<->empreendedor sem deadlock/);
  assert.match(concurrencySh, /Resultado 5e-1 \(inativação direta vence\)[\s\S]*?REFERENCED_ENTITY_INACTIVE/);
  assert.match(concurrencySh, /Resultado 5e-2 \(JSONB vence contra UPDATE direto\)[\s\S]*?BLOCKING_LINKS_EXIST/);
  assert.match(concurrencySh, /Resultado 5e-3 \(inativação direta\)/);
  assert.doesNotMatch(concurrencySh, /\bDELETE\s+FROM\s+public\.(integracao_s2s_solicitacoes|integracao_s2s_solicitacoes_historico|historico_alteracoes_dados)\b/i);
  assert.doesNotMatch(concurrencySh, /\bTRUNCATE\b/i);
  assert.doesNotMatch(concurrencySh, /\bDISABLE\s+TRIGGER\b/i);
  assert.match(concurrencySh, /SOLIC_BAR1_STATUS/);
  assert.match(concurrencySh, /SOLIC_BAR2_STATUS/);

  // 5 & 6. Exclusão controlada, vínculos bloqueantes e bloqueio integral de escrita de empreendimento
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.s2s_verificar_vinculos_bloqueantes[\s\S]*?\nVOLATILE\b/i);
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.s2s_executar_cadastro_novo/i);
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.s2s_criar_solicitacao_exclusao/i);
  assert.match(sql, /OPERATION_BLOCKED/);
  assert.match(sql, /EMPTY_CHANGESET/);
  assert.match(sql, /BLOCKING_LINKS_EXIST/);
  assert.match(sql, /proposta_aprovacao/);
  assert.doesNotMatch(sql, /\bDELETE\s+FROM\s+public\.(empreendedores|barragens|rts|empreendimentos)\b/i);

  // 7 & 8. Auditoria real do Admin decisor, backfill e scripts de teste em staging
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\._resolver_ator_auditoria/i);
  assert.match(sql, /set_config\('app\.solicitacao_externa_id'/);
  assert.match(sql, /INSERT INTO public\.historico_alteracoes_dados/);
  assert.match(sql, /WHEN 'Aprovada' THEN 'APROVADA'/);
  assert.match(sql, /WHEN 'Rejeitada' THEN 'REJEITADA'/);
  assert.match(sql, /WHEN 'Cancelada' THEN 'CANCELADA'/);

  assert.equal(
    fs.existsSync(path.join(ROOT_DIR, 'supabase', 'tests', '20261211_pg_staging_contracts.sql')),
    true
  );
  assert.equal(
    fs.existsSync(path.join(ROOT_DIR, 'supabase', 'tests', '20261211_pg_staging_concurrency.sh')),
    true
  );
});

test('8. Serviço cliente e painel administrativo S2S respeitam RBAC, bloqueio por vínculos e isolamento de módulos server', async () => {
  const sampleItem: S2sSolicitacaoAdminItem = {
    id: '11111111-1111-4111-8111-111111111111',
    sistemaOrigem: 'notifica',
    operacao: 'propor_exclusao_empreendedor',
    tipoSolicitacao: 'EXCLUSAO',
    entidadeTipo: 'empreendedor',
    entidadePaiId: null,
    tabelaNome: 'empreendedores',
    registroId: '22222222-2222-4222-8222-222222222222',
    usuarioOrigem: 'analista.notifica',
    matriculaOrigem: '00042',
    referenciaExterna: 'MESA-NOTIFICA-01',
    justificativa: 'Solicitação de inativação pela Mesa Virtual',
    camposPropostos: ['situacao'],
    dadosPropostos: { situacao: 'Inativo' },
    dadosAtuaisResumo: { situacao: 'Ativo' },
    vinculosVerificados: {
      hasBlockingLinks: true,
      totalLinks: 2,
      links: [
        {
          tipo: 'barragens',
          tabela: 'barragens',
          quantidade: 2,
          ids: ['dam-1', 'dam-2']
        }
      ]
    },
    status: 'Pendente',
    solicitadoEm: '2026-12-11T12:00:00Z',
    canceladoEm: null,
    canceladoPorOrigem: null,
    motivoCancelamento: null,
    analisadoEm: null,
    analisadoPorLogin: null,
    observacaoAnalise: null,
    historicoId: null,
    historico: [
      {
        id: '33333333-3333-4333-8333-333333333333',
        solicitacaoId: '11111111-1111-4111-8111-111111111111',
        evento: 'CRIADA',
        statusAnterior: null,
        statusNovo: 'Pendente',
        atorTipo: 'S2S',
        sistemaOrigem: 'notifica',
        atorLogin: 'analista.notifica',
        atorMatricula: '00042',
        justificativa: 'Solicitação de inativação pela Mesa Virtual',
        createdAt: '2026-12-11T12:00:00Z'
      }
    ]
  };

  // Render restrito para não-Admin
  const restrictedHtml = renderToStaticMarkup(
    React.createElement(SolicitacoesS2sAdminPanel, {
      canManage: false,
      supabaseConfigured: true
    })
  );
  assert.match(restrictedHtml, /s2s-solicitacoes-restricted/);
  assert.doesNotMatch(restrictedHtml, /s2s-solicitacao-decisao-form/);

  // Render completo para Admin com matrícula preservada, histórico e bloqueio por vínculos
  const adminHtml = renderToStaticMarkup(
    React.createElement(SolicitacoesS2sAdminPanel, {
      canManage: true,
      supabaseConfigured: true,
      initialSolicitacoes: [sampleItem],
      initialSelectedSolicitacao: sampleItem
    })
  );
  assert.match(adminHtml, /00042/);
  assert.match(adminHtml, /Histórico do ciclo de vida/);
  assert.match(adminHtml, /Aprovação bloqueada enquanto existirem vínculos oficiais ativos/);

  // Serviço cliente valida observação antes de enviar e chama /api/v2/solicitacoes
  const invalidDecision = await decideAdminSolicitacaoS2s({
    solicitacaoId: sampleItem.id,
    decisao: 'aprovar',
    observacao: 'abc'
  });
  assert.equal(invalidDecision.ok, false);
  assert.equal(invalidDecision.code, 'OBSERVATION_REQUIRED');

  const calledUrls: string[] = [];
  const listRes = await fetchAdminSolicitacoesS2s(
    { status: 'Pendente', tipoSolicitacao: 'EXCLUSAO' },
    {
      isConfigured: () => true,
      getAuthHeaders: async () => ({ Authorization: 'Bearer jwt-adm' }),
      fetchImpl: async url => {
        calledUrls.push(String(url));
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'application/json' },
          text: async () => JSON.stringify({ success: true, solicitacoes: [sampleItem] })
        } as unknown as Response;
      }
    }
  );
  assert.equal(listRes.ok, true);
  assert.equal(listRes.solicitacoes?.length, 1);
  assert.ok(calledUrls[0].startsWith(SOLICITACOES_S2S_ENDPOINT));

  const detailRes = await fetchAdminSolicitacaoS2sDetalhe(sampleItem.id, {
    isConfigured: () => true,
    getAuthHeaders: async () => ({ Authorization: 'Bearer jwt-adm' }),
    fetchImpl: async url => {
      calledUrls.push(String(url));
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        text: async () => JSON.stringify({ success: true, solicitacao: sampleItem })
      } as unknown as Response;
    }
  });
  assert.equal(detailRes.ok, true);
  assert.equal(detailRes.solicitacao?.matriculaOrigem, '00042');
});

test('9. Matriz de idempotência e replay de JTI (casos a, b, c e d concorrente) na camada API/S2S', async () => {
  const { publicKeyPem, privateKey } = createKeyPair();
  const rtId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

  const mock = createNotificaMockSupabase({
    clients: [
      {
        sistema: 'notifica',
        kid: 'notifica-k1',
        public_key_pem: publicKeyPem,
        escopos: ['operacoes:write'],
        ativo: true
      }
    ],
    politicas: activePoliciesForNotifica(),
    rts: [{ id: rtId, nome: 'RT Original', situacao: 'Ativo' }]
  });
  setTestSupabaseAdminForSemaAudit(mock);

  try {
    const fixedBody = {
      operacao: 'propor_alteracao_rt',
      idempotencyKey: 'idem-matrix-0001',
      autorOrigem: { usuario: 'analista.mesa', matricula: '00042' },
      registroId: rtId,
      justificativa: 'Correção cadastral de teste.',
      dados: { nome: 'RT Corrigido' }
    };
    const fixedJti = crypto.randomUUID();

    // Chamada inicial
    const req1 = createSignedS2sRequest({
      method: 'POST',
      url: '/api/v2/operacoes',
      kid: 'notifica-k1',
      privateKey,
      jti: fixedJti,
      consumerUserId: 'analista.mesa',
      query: { resource: 'operacoes' },
      body: fixedBody
    });
    const res1 = createMockRes();
    await resourceHandler(req1, res1);
    assert.equal(res1.getStatus(), 202);
    const solicId1 = res1.getBody().solicitacaoId;
    assert.ok(solicId1);

    // (a) Retry legítimo: mesma idempotencyKey + mesmo payload/operação com NOVO jti -> 200 idempotentReplay: true
    const reqA = createSignedS2sRequest({
      method: 'POST',
      url: '/api/v2/operacoes',
      kid: 'notifica-k1',
      privateKey,
      consumerUserId: 'analista.mesa',
      query: { resource: 'operacoes' },
      body: fixedBody
    });
    const resA = createMockRes();
    await resourceHandler(reqA, resA);
    assert.equal(resA.getStatus(), 200);
    assert.equal(resA.getBody().idempotentReplay, true);
    assert.equal(resA.getBody().solicitacaoId, solicId1);
    assert.equal(mock._state.solicitacoes.length, 1);

    // (b) Colisão de chave: mesma idempotencyKey + payload divergente com NOVO jti -> 409 IDEMPOTENCY_CONFLICT
    const reqB = createSignedS2sRequest({
      method: 'POST',
      url: '/api/v2/operacoes',
      kid: 'notifica-k1',
      privateKey,
      consumerUserId: 'analista.mesa',
      query: { resource: 'operacoes' },
      body: { ...fixedBody, dados: { nome: 'Outro Nome Divergente' } }
    });
    const resB = createMockRes();
    await resourceHandler(reqB, resB);
    assert.equal(resB.getStatus(), 409);
    assert.equal(resB.getBody().code, 'IDEMPOTENCY_CONFLICT');

    // (c) Replay de JTI: reutilização de fixedJti -> 409 JTI_REPLAY
    const reqC = createSignedS2sRequest({
      method: 'POST',
      url: '/api/v2/operacoes',
      kid: 'notifica-k1',
      privateKey,
      jti: fixedJti,
      consumerUserId: 'analista.mesa',
      query: { resource: 'operacoes' },
      body: { ...fixedBody, idempotencyKey: 'idem-matrix-0002' }
    });
    const resC = createMockRes();
    await resourceHandler(reqC, resC);
    assert.equal(resC.getStatus(), 409);
    assert.equal(resC.getBody().code, 'JTI_REPLAY');

    // (d) Chamadas concorrentes na API com mesma idempotencyKey e JTIs distintos -> 1 cria (202), 1 replay (200)
    const idemConc = 'idem-matrix-conc-01';
    const concBody = { ...fixedBody, idempotencyKey: idemConc };
    const reqD1 = createSignedS2sRequest({
      method: 'POST',
      url: '/api/v2/operacoes',
      kid: 'notifica-k1',
      privateKey,
      consumerUserId: 'analista.mesa',
      query: { resource: 'operacoes' },
      body: concBody
    });
    const reqD2 = createSignedS2sRequest({
      method: 'POST',
      url: '/api/v2/operacoes',
      kid: 'notifica-k1',
      privateKey,
      consumerUserId: 'analista.mesa',
      query: { resource: 'operacoes' },
      body: concBody
    });
    const resD1 = createMockRes();
    const resD2 = createMockRes();
    await Promise.all([resourceHandler(reqD1, resD1), resourceHandler(reqD2, resD2)]);
    const statuses = [resD1.getStatus(), resD2.getStatus()].sort((x, y) => x - y);
    assert.deepEqual(statuses, [200, 202]);
    assert.equal(
      mock._state.solicitacoes.filter((s: any) => s.idempotency_key === idemConc).length,
      1
    );
  } finally {
    setTestSupabaseAdminForSemaAudit(null);
  }
});
