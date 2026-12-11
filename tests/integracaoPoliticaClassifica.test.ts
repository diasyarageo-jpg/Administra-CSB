// tests/integracaoPoliticaClassifica.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  POLITICAS_S2S_ENDPOINT,
  TARGET_S2S_MODO,
  TARGET_S2S_OPERACAO,
  TARGET_S2S_SISTEMA,
  buildDefaultClassificaEmpreendedorPolicy,
  canManageS2sPoliticasClient,
  fetchClassificaEmpreendedorPolicy,
  updateClassificaEmpreendedorPolicy
} from '../src/services/s2sPoliticasAdminService';
import { IntegracaoPoliticaClassificaPanel } from '../src/components/IntegracaoPoliticaClassificaPanel';

const ROOT_DIR = process.cwd();

function makeResponse(status: number, body: unknown, contentType = 'application/json') {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (name: string) => (name.toLowerCase() === 'content-type' ? contentType : null)
    },
    text: async () => text
  } as unknown as Response;
}

test('Política S2S Classifica: canManageS2sPoliticasClient exige Administrador ativo com sessão válida e sem troca obrigatória de senha', () => {
  assert.equal(
    canManageS2sPoliticasClient({
      hasValidAuthenticatedAccess: true,
      userRole: 'Administrador',
      situacao: 'Ativo',
      forcePasswordChange: false
    }),
    true
  );

  assert.equal(
    canManageS2sPoliticasClient({
      hasValidAuthenticatedAccess: false,
      userRole: 'Administrador',
      situacao: 'Ativo',
      forcePasswordChange: false
    }),
    false
  );

  assert.equal(
    canManageS2sPoliticasClient({
      hasValidAuthenticatedAccess: true,
      userRole: 'Analista',
      situacao: 'Ativo',
      forcePasswordChange: false
    }),
    false
  );

  assert.equal(
    canManageS2sPoliticasClient({
      hasValidAuthenticatedAccess: true,
      userRole: 'Administrador',
      situacao: 'Inativo',
      forcePasswordChange: false
    }),
    false
  );

  assert.equal(
    canManageS2sPoliticasClient({
      hasValidAuthenticatedAccess: true,
      userRole: 'Administrador',
      situacao: 'Ativo',
      forcePasswordChange: true
    }),
    false
  );
});

test('Política S2S Classifica: GET /api/v2/politicas envia Bearer, ignora outras operações e trata ausência como inativa', async () => {
  const capturedCalls: Array<{ url: string; init: RequestInit }> = [];

  const result = await fetchClassificaEmpreendedorPolicy({
    isConfigured: () => true,
    getAuthHeaders: async () => ({ Authorization: 'Bearer jwt-admin-token' }),
    fetchImpl: async (url, init) => {
      capturedCalls.push({ url: String(url), init: init || {} });
      return makeResponse(200, {
        success: true,
        apiVersion: '2.0',
        politicas: [
          {
            id: 'pol_notifica',
            sistema_origem: 'notifica',
            operacao: 'cadastrar_empreendedor',
            modo: 'execucao_direta',
            ativo: true,
            parametros: {},
            restricoes: {}
          },
          {
            id: 'pol_classifica_barragem',
            sistema_origem: 'classifica',
            operacao: 'cadastrar_barragem',
            modo: 'execucao_direta',
            ativo: true,
            parametros: {},
            restricoes: {}
          }
        ],
        allowlist: [
          { operacao: 'cadastrar_empreendedor', status: 'liberada', requiredMode: 'execucao_direta' }
        ]
      });
    }
  });

  assert.equal(capturedCalls.length, 1);
  assert.equal(capturedCalls[0].url, POLITICAS_S2S_ENDPOINT);
  assert.equal(capturedCalls[0].init.method, 'GET');
  const headers = (capturedCalls[0].init.headers || {}) as Record<string, string>;
  assert.equal(headers.Authorization, 'Bearer jwt-admin-token');
  for (const key of Object.keys(headers)) {
    assert.equal(key.toLowerCase().startsWith('x-s2s-'), false);
  }

  assert.equal(result.ok, true);
  assert.equal(result.allowlistStatus, 'liberada');
  assert.equal(result.policy?.configurada, false);
  assert.equal(result.policy?.ativo, false);
  assert.equal(result.policy?.sistemaOrigem, TARGET_S2S_SISTEMA);
  assert.equal(result.policy?.operacao, TARGET_S2S_OPERACAO);
  assert.equal(result.policy?.modo, TARGET_S2S_MODO);
});

test('Política S2S Classifica: PATCH /api/v2/politicas fixa classifica + cadastrar_empreendedor + execucao_direta e preserva parametros/restricoes', async () => {
  const capturedBodies: any[] = [];
  const existingPolicy = {
    ...buildDefaultClassificaEmpreendedorPolicy(),
    id: 'pol_1',
    configurada: true,
    ativo: false,
    parametros: { origemObrigatoria: true },
    restricoes: { maxPorDia: 500 }
  };

  const result = await updateClassificaEmpreendedorPolicy(
    {
      ativo: true,
      motivo: 'Liberação auditada para o Classifica',
      currentPolicy: existingPolicy
    },
    {
      isConfigured: () => true,
      getAuthHeaders: async () => ({ Authorization: 'Bearer jwt-admin-token' }),
      fetchImpl: async (url, init) => {
        assert.equal(String(url), POLITICAS_S2S_ENDPOINT);
        assert.equal(init?.method, 'PATCH');
        const parsedBody = JSON.parse(String(init?.body || '{}'));
        capturedBodies.push(parsedBody);
        return makeResponse(200, {
          success: true,
          apiVersion: '2.0',
          politica: {
            id: 'pol_1',
            sistema_origem: 'classifica',
            operacao: 'cadastrar_empreendedor',
            modo: 'execucao_direta',
            ativo: true,
            parametros: parsedBody.parametros,
            restricoes: parsedBody.restricoes,
            atualizado_por_login: 'admin.sema',
            motivo_ultima_alteracao: parsedBody.motivo,
            created_at: '2026-12-01T10:00:00Z',
            updated_at: '2026-12-10T15:00:00Z'
          }
        });
      }
    }
  );

  assert.equal(capturedBodies.length, 1);
  assert.deepEqual(capturedBodies[0], {
    sistemaOrigem: 'classifica',
    operacao: 'cadastrar_empreendedor',
    modo: 'execucao_direta',
    ativo: true,
    parametros: { origemObrigatoria: true },
    restricoes: { maxPorDia: 500 },
    motivo: 'Liberação auditada para o Classifica'
  });

  assert.equal(result.ok, true);
  assert.equal(result.policy?.ativo, true);
  assert.equal(result.policy?.atualizadoPorLogin, 'admin.sema');
  assert.deepEqual(result.policy?.parametros, { origemObrigatoria: true });
  assert.deepEqual(result.policy?.restricoes, { maxPorDia: 500 });
});

test('Política S2S Classifica: falha HTTP/rede/HTML em GET ou PATCH retorna erro seguro sem vazar token', async () => {
  const forbiddenRes = await updateClassificaEmpreendedorPolicy(
    {
      ativo: true,
      currentPolicy: buildDefaultClassificaEmpreendedorPolicy()
    },
    {
      isConfigured: () => true,
      getAuthHeaders: async () => ({ Authorization: 'Bearer segredo-jwt-123' }),
      fetchImpl: async () =>
        makeResponse(403, {
          success: false,
          code: 'ADMIN_REQUIRED',
          error: 'Apenas Administrador ativo no Administra pode gerenciar políticas S2S. Bearer segredo-jwt-123'
        })
    }
  );

  assert.equal(forbiddenRes.ok, false);
  assert.equal(forbiddenRes.status, 403);
  assert.equal(forbiddenRes.code, 'ADMIN_REQUIRED');
  assert.equal(forbiddenRes.policy, undefined);
  assert.equal(forbiddenRes.error?.includes('segredo-jwt-123'), false);

  const htmlErrorRes = await fetchClassificaEmpreendedorPolicy({
    isConfigured: () => false,
    getAuthHeaders: async () => ({}),
    fetchImpl: async () => makeResponse(502, '<html><body>Bad Gateway</body></html>', 'text/html')
  });

  assert.equal(htmlErrorRes.ok, false);
  assert.equal(htmlErrorRes.status, 502);
  assert.equal(htmlErrorRes.policy, undefined);

  const networkErrorRes = await updateClassificaEmpreendedorPolicy(
    { ativo: false },
    {
      isConfigured: () => false,
      getAuthHeaders: async () => ({}),
      fetchImpl: async () => {
        throw new Error('ECONNREFUSED Bearer eyJhbGciOiJIUzI1NiJ9.payload123.sig456');
      }
    }
  );

  assert.equal(networkErrorRes.ok, false);
  assert.equal(networkErrorRes.code, 'NETWORK_ERROR');
  assert.equal(networkErrorRes.error?.includes('payload123'), false);
});

test('Política S2S Classifica UI: usuário não administrador vê bloqueio e nenhum botão de gestão', () => {
  const html = renderToStaticMarkup(
    React.createElement(IntegracaoPoliticaClassificaPanel, {
      canManage: false,
      supabaseConfigured: true
    })
  );

  assert.equal(html.includes('s2s-politica-restricted'), true);
  assert.equal(html.includes('Ativar política'), false);
  assert.equal(html.includes('Desativar política'), false);
  assert.equal(html.includes('Atualizar estado'), false);
});

test('Política S2S Classifica UI: exibe estado inativo e exige confirmação explícita antes de ativar', () => {
  const inactivePolicy = buildDefaultClassificaEmpreendedorPolicy();

  const htmlDefault = renderToStaticMarkup(
    React.createElement(IntegracaoPoliticaClassificaPanel, {
      canManage: true,
      supabaseConfigured: true,
      initialPolicy: inactivePolicy
    })
  );

  assert.equal(htmlDefault.includes('classifica'), true);
  assert.equal(htmlDefault.includes('cadastrar_empreendedor'), true);
  assert.equal(htmlDefault.includes('execucao_direta'), true);
  assert.equal(htmlDefault.includes('Inativa (não configurada)'), true);
  assert.equal(htmlDefault.includes('Ativar política'), true);
  assert.equal(htmlDefault.includes('Desativar política'), false);
  assert.equal(htmlDefault.includes('s2s-politica-confirm-box'), false);

  const htmlConfirm = renderToStaticMarkup(
    React.createElement(IntegracaoPoliticaClassificaPanel, {
      canManage: true,
      supabaseConfigured: true,
      initialPolicy: inactivePolicy,
      initialConfirmActivateOpen: true
    })
  );

  assert.equal(htmlConfirm.includes('s2s-politica-confirm-box'), true);
  assert.equal(htmlConfirm.includes('s2s-politica-confirm-checkbox'), true);
  assert.equal(htmlConfirm.includes('Confirmar ativação'), true);
  // Botão de confirmação inicia desabilitado enquanto checkbox não for marcado
  assert.match(htmlConfirm, /<button[^>]*disabled=""[^>]*data-testid="s2s-politica-confirmar-ativacao-btn"/);
});

test('Política S2S Classifica UI: exibe estado ativo, auditoria e preserva estado anterior em caso de erro', () => {
  const activePolicy = {
    ...buildDefaultClassificaEmpreendedorPolicy(),
    id: 'pol_active',
    configurada: true,
    ativo: true,
    atualizadoPorLogin: 'admin.master',
    motivoUltimaAlteracao: 'Teste controlado',
    updatedAt: '2026-12-10T14:00:00Z'
  };

  const htmlActiveWithError = renderToStaticMarkup(
    React.createElement(IntegracaoPoliticaClassificaPanel, {
      canManage: true,
      supabaseConfigured: true,
      initialPolicy: activePolicy,
      initialError: 'Falha temporária no servidor [API_UNAVAILABLE]'
    })
  );

  assert.equal(htmlActiveWithError.includes('s2s-politica-error'), true);
  assert.equal(htmlActiveWithError.includes('Falha temporária no servidor [API_UNAVAILABLE]'), true);
  assert.equal(htmlActiveWithError.includes('Ativa'), true);
  assert.equal(htmlActiveWithError.includes('Desativar política'), true);
  assert.equal(htmlActiveWithError.includes('admin.master'), true);
  assert.equal(htmlActiveWithError.includes('Teste controlado'), true);
  // Garante que nenhuma outra operação/sistema gerenciável aparece no painel
  assert.equal(htmlActiveWithError.includes('notifica'), false);
  assert.equal(htmlActiveWithError.includes('fiscaliza'), false);
  assert.equal(htmlActiveWithError.includes('cadastrar_barragem'), false);
});

test('Política S2S Classifica: arquivos frontend não usam service_role nem auto-ativam política no carregamento', () => {
  const serviceCode = fs.readFileSync(
    path.join(ROOT_DIR, 'src/services/s2sPoliticasAdminService.ts'),
    'utf8'
  );
  const panelCode = fs.readFileSync(
    path.join(ROOT_DIR, 'src/components/IntegracaoPoliticaClassificaPanel.tsx'),
    'utf8'
  );

  assert.equal(serviceCode.includes('service_role'), false);
  assert.equal(panelCode.includes('service_role'), false);
  // Em useEffect de carregamento inicial apenas consulta (loadPolicy), nunca chama update
  const useEffectMatches = panelCode.match(/useEffect\s*\([\s\S]*?\n\s*\},/g) || [];
  assert.equal(useEffectMatches.length > 0, true);
  for (const effectBlock of useEffectMatches) {
    assert.equal(effectBlock.includes('updateClassificaEmpreendedorPolicy'), false);
    assert.equal(effectBlock.includes('onUpdatePolicy'), false);
  }
});
