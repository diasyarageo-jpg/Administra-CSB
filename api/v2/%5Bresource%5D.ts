// api/v2/[resource].ts
import {
  BARRAGENS_RELATIONS_SELECT_COLUMNS,
  BARRAGENS_SELECT_COLUMNS,
  EMPREENDEDORES_SELECT_COLUMNS,
  RTS_SELECT_COLUMNS,
  RT_VINCULOS_SELECT_COLUMNS,
  encodeV2Cursor,
  extractEmpreendimentosCatalogFromEmpreendedores,
  mapBarragemRowToV2Dto,
  mapEmpreendedorRowToV2Dto,
  mapRtRowToV2Dto,
  parseV2PaginationParams,
  sendV2Json,
  sendV2Unavailable,
  type BarragemV2Dto,
  type EmpreendedorV2Dto,
  type V2CatalogResource,
  type VercelLikeResponse
} from '../../src/server/apiV2Catalog.js';
import {
  authenticateS2sRequest,
  type S2sRequestLike
} from '../../src/server/s2sAuth.js';
import {
  handleAdminPoliticasRequest,
  handleSolicitacoesRequest,
  handleS2sOperacoesRequest
} from '../../src/server/s2sOperacoes.js';

export const config = {
  api: {
    bodyParser: false
  }
};

export interface V2ResourceRequest extends S2sRequestLike {
  query?: Record<string, string | string[] | undefined>;
}

export type V2EndpointResource =
  | V2CatalogResource
  | 'operacoes'
  | 'politicas'
  | 'solicitacoes';

interface BaseCatalogResourceSpec {
  requiredScope: 'barragens:read' | 'empreendedores:read' | 'rts:read';
  table: 'barragens' | 'empreendedores' | 'rts';
  selectColumns: readonly string[];
  searchColumns: readonly string[];
  mapRow: (row: Record<string, any>) => BarragemV2Dto | EmpreendedorV2Dto;
}

const BASE_RESOURCE_SPECS: Record<'barragens' | 'empreendedores' | 'rts', BaseCatalogResourceSpec> = {
  barragens: {
    requiredScope: 'barragens:read',
    table: 'barragens',
    selectColumns: BARRAGENS_SELECT_COLUMNS,
    searchColumns: ['nome', 'car', 'municipio', 'snisb'],
    mapRow: mapBarragemRowToV2Dto
  },
  empreendedores: {
    requiredScope: 'empreendedores:read',
    table: 'empreendedores',
    selectColumns: EMPREENDEDORES_SELECT_COLUMNS,
    searchColumns: ['nome', 'nome_fantasia', 'municipio'],
    mapRow: mapEmpreendedorRowToV2Dto
  },
  rts: {
    requiredScope: 'rts:read',
    table: 'rts',
    selectColumns: RTS_SELECT_COLUMNS,
    searchColumns: ['nome', 'conselho', 'registro', 'especialidades'],
    mapRow: row => mapRtRowToV2Dto(row, []) as any
  }
};

function isV2CatalogResource(value: unknown): value is V2CatalogResource {
  return (
    value === 'barragens' ||
    value === 'empreendedores' ||
    value === 'empreendimentos' ||
    value === 'rts'
  );
}

function isV2EndpointResource(value: unknown): value is V2EndpointResource {
  return (
    isV2CatalogResource(value) ||
    value === 'operacoes' ||
    value === 'politicas' ||
    value === 'solicitacoes'
  );
}

export function resolveV2EndpointResource(req: V2ResourceRequest): V2EndpointResource | null {
  const rawUrl = String(req?.originalUrl || req?.url || '').trim();
  if (rawUrl) {
    let pathAndQuery = rawUrl;
    if (/^https?:\/\//i.test(rawUrl)) {
      const schemeEnd = rawUrl.indexOf('://') + 3;
      const firstSlash = rawUrl.indexOf('/', schemeEnd);
      const firstQuery = rawUrl.indexOf('?', schemeEnd);
      if (firstSlash === -1) {
        pathAndQuery = firstQuery === -1 ? '/' : `/${rawUrl.slice(firstQuery)}`;
      } else {
        pathAndQuery = rawUrl.slice(firstSlash);
      }
    }

    const qIdx = pathAndQuery.indexOf('?');
    const hashIdx = pathAndQuery.indexOf('#');
    const endIdx =
      qIdx === -1
        ? hashIdx === -1
          ? pathAndQuery.length
          : hashIdx
        : hashIdx === -1
        ? qIdx
        : Math.min(qIdx, hashIdx);
    const rawPath = pathAndQuery.slice(0, endIdx);

    const match = /^\/api\/v2\/([^/]+)\/?$/.exec(rawPath);
    if (match) {
      const segment = match[1];
      if (isV2EndpointResource(segment)) {
        return segment;
      }
      if (segment !== '[resource]' && segment !== '%5Bresource%5D') {
        return null;
      }
    } else if (rawPath && rawPath !== '/') {
      return null;
    }
  }

  const queryResource = req?.query?.resource;
  if (isV2EndpointResource(queryResource)) {
    return queryResource;
  }
  return null;
}

export function resolveV2CatalogResource(req: V2ResourceRequest): V2CatalogResource | null {
  const resource = resolveV2EndpointResource(req);
  return isV2CatalogResource(resource) ? resource : null;
}

const CONTROL_CHARS_REGEX = /[\u0000-\u001f\u007f]/;

export function stripInternalVercelResourceParam(
  rawTarget: string,
  routeResource: V2EndpointResource
): string {
  const original = String(rawTarget || '/');
  const trimmed = original.trim();
  if (!trimmed || CONTROL_CHARS_REGEX.test(trimmed) || trimmed.includes('\\') || trimmed.includes('#')) {
    return original;
  }

  let originPrefix = '';
  let pathAndQuery = trimmed;
  if (/^https?:\/\//i.test(trimmed)) {
    const schemeEnd = trimmed.indexOf('://') + 3;
    const firstSlash = trimmed.indexOf('/', schemeEnd);
    const firstQuery = trimmed.indexOf('?', schemeEnd);
    if (firstSlash === -1) {
      originPrefix = firstQuery === -1 ? trimmed : trimmed.slice(0, firstQuery);
      pathAndQuery = firstQuery === -1 ? '/' : `/${trimmed.slice(firstQuery)}`;
    } else {
      originPrefix = trimmed.slice(0, firstSlash);
      pathAndQuery = trimmed.slice(firstSlash);
    }
  }

  const qIdx = pathAndQuery.indexOf('?');
  if (qIdx === -1) {
    return original;
  }

  const rawPath = pathAndQuery.slice(0, qIdx);
  const rawQuery = pathAndQuery.slice(qIdx + 1);
  if (!rawQuery) {
    return original;
  }

  const parts = rawQuery.split('&');
  let resourceParamCount = 0;
  let internalResourceIdx = -1;

  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i];
    if (!part) continue;

    const eqIdx = part.indexOf('=');
    const rawKey = eqIdx === -1 ? part : part.slice(0, eqIdx);
    const rawVal = eqIdx === -1 ? '' : part.slice(eqIdx + 1);

    let decodedKey: string;
    let decodedVal: string;
    try {
      decodedKey = decodeURIComponent(rawKey);
      decodedVal = decodeURIComponent(rawVal);
    } catch {
      return original;
    }

    if (decodedKey === 'resource') {
      resourceParamCount += 1;
      if (
        eqIdx !== -1 &&
        rawKey === 'resource' &&
        rawVal === routeResource &&
        decodedVal === routeResource
      ) {
        internalResourceIdx = i;
      }
    }
  }

  if (resourceParamCount !== 1 || internalResourceIdx === -1) {
    return original;
  }

  const publicQuery = parts.filter((_, idx) => idx !== internalResourceIdx).join('&');
  return `${originPrefix}${rawPath}${publicQuery ? `?${publicQuery}` : ''}`;
}

function createPublicV2Request(
  req: V2ResourceRequest,
  resource: V2EndpointResource
): V2ResourceRequest {
  const rawTarget = String(req?.originalUrl || req?.url || '/');
  const publicUrl = stripInternalVercelResourceParam(rawTarget, resource);
  if (publicUrl === rawTarget) {
    return req;
  }

  return new Proxy(req, {
    get(target, prop) {
      if (prop === 'url' || prop === 'originalUrl') {
        return publicUrl;
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    }
  });
}

export default async function handler(
  req: V2ResourceRequest,
  res: VercelLikeResponse
): Promise<void> {
  const resource = resolveV2EndpointResource(req);
  if (!resource) {
    sendV2Json(res, 404, {
      success: false,
      error: 'Recurso não encontrado.'
    });
    return;
  }

  const publicReq = createPublicV2Request(req, resource);

  if (resource === 'operacoes') {
    await handleS2sOperacoesRequest(publicReq, res);
    return;
  }

  if (resource === 'politicas') {
    await handleAdminPoliticasRequest(publicReq as any, res);
    return;
  }

  if (resource === 'solicitacoes') {
    await handleSolicitacoesRequest(publicReq as any, res);
    return;
  }

  const method = String(req?.method || 'GET').trim().toUpperCase();
  if (method !== 'GET') {
    res.setHeader('Allow', 'GET');
    sendV2Json(res, 405, {
      success: false,
      error: 'Método não permitido. Utilize GET.'
    });
    return;
  }

  const requiredScope =
    resource === 'empreendimentos'
      ? 'empreendimentos:read'
      : BASE_RESOURCE_SPECS[resource].requiredScope;

  const auth = await authenticateS2sRequest(publicReq, { requiredScope });

  if (auth.ok === false) {
    if (auth.httpStatus === 503) {
      sendV2Unavailable(res);
      return;
    }
    sendV2Json(res, auth.httpStatus, {
      success: false,
      error: auth.error
    });
    return;
  }

  const pagination = parseV2PaginationParams(publicReq, resource);
  if (pagination.ok === false) {
    sendV2Json(res, 400, {
      success: false,
      error: pagination.error
    });
    return;
  }

  try {
    if (resource === 'empreendimentos') {
      const [empRes, barRes] = await Promise.all([
        auth.supabaseAdmin
          .from('empreendedores')
          .select(EMPREENDEDORES_SELECT_COLUMNS.join(', '))
          .order('id', { ascending: true }),
        auth.supabaseAdmin
          .from('barragens')
          .select(BARRAGENS_RELATIONS_SELECT_COLUMNS.join(', '))
      ]);

      if (empRes.error || !Array.isArray(empRes.data) || barRes.error || !Array.isArray(barRes.data)) {
        sendV2Unavailable(res);
        return;
      }

      const allItems = extractEmpreendimentosCatalogFromEmpreendedores(
        empRes.data as Array<Record<string, any>>,
        barRes.data as Array<Record<string, any>>,
        { q: pagination.q, situacao: pagination.situacao }
      );

      const filteredAfterCursor =
        pagination.cursorLastId !== null
          ? allItems.filter(item => item.cursorId > pagination.cursorLastId!)
          : allItems;

      const hasMore = filteredAfterCursor.length > pagination.limit;
      const pageItems = hasMore
        ? filteredAfterCursor.slice(0, pagination.limit)
        : filteredAfterCursor;

      const nextCursor =
        hasMore && pageItems.length > 0
          ? encodeV2Cursor('empreendimentos', pageItems[pageItems.length - 1].cursorId)
          : null;

      const publicItems = pageItems.map(({ cursorId: _cursorId, ...dto }) => dto);

      sendV2Json(res, 200, {
        success: true,
        apiVersion: '2.0',
        items: publicItems,
        pagination: {
          limit: pagination.limit,
          hasMore,
          nextCursor
        },
        maskingPolicy: 'masked'
      });
      return;
    }

    const spec = BASE_RESOURCE_SPECS[resource];
    let query: any = auth.supabaseAdmin
      .from(spec.table)
      .select(spec.selectColumns.join(', '));

    if (pagination.situacao && resource === 'rts') {
      query = query.eq('situacao', pagination.situacao);
    }

    if (pagination.q) {
      const orClause = spec.searchColumns
        .map(col => `${col}.ilike.%${pagination.q}%`)
        .join(',');
      query = query.or(orClause);
    }

    if (pagination.cursorLastId !== null) {
      query = query.gt('id', pagination.cursorLastId);
    }

    const { data, error } = await query
      .order('id', { ascending: true })
      .limit(pagination.limit + 1);

    if (error || !Array.isArray(data)) {
      sendV2Unavailable(res);
      return;
    }

    const hasMore = data.length > pagination.limit;
    const pageRows = hasMore ? data.slice(0, pagination.limit) : data;

    let items: any[];
    if (resource === 'rts') {
      const rtIds = pageRows.map((r: any) => String(r?.id || '').trim()).filter(Boolean);
      let vinculosRows: Array<Record<string, any>> = [];
      if (rtIds.length > 0) {
        const vincRes = await auth.supabaseAdmin
          .from('responsaveis_tecnicos_barragens')
          .select(RT_VINCULOS_SELECT_COLUMNS.join(', '))
          .in('rt_id', rtIds);

        if (vincRes.error || !Array.isArray(vincRes.data)) {
          sendV2Unavailable(res);
          return;
        }
        vinculosRows = vincRes.data as Array<Record<string, any>>;
      }

      items = pageRows.map(row => mapRtRowToV2Dto(row as Record<string, any>, vinculosRows));
    } else {
      items = pageRows.map(row => spec.mapRow(row as Record<string, any>));
    }

    const nextCursor =
      hasMore && items.length > 0
        ? encodeV2Cursor(resource, items[items.length - 1].id)
        : null;

    sendV2Json(res, 200, {
      success: true,
      apiVersion: '2.0',
      items,
      pagination: {
        limit: pagination.limit,
        hasMore,
        nextCursor
      },
      maskingPolicy: 'masked'
    });
  } catch {
    sendV2Unavailable(res);
  }
}
