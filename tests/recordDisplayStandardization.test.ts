// tests/recordDisplayStandardization.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  TEXT_NAO_INFORMADO,
  TEXT_NAO_REGISTRADO,
  TEXT_NAO_SE_APLICA,
  canViewUnmaskedPii,
  displayTextOrFallback,
  formatContactByPermission,
  formatDatePtBr,
  formatDateTimePtBr,
  formatDocumentByPermission,
  resolveAuditActorDisplay,
  resolveMasterRecordOriginSummary
} from '../src/utils/recordDisplayHelpers';
import {
  DetailFieldGrid,
  DetailFieldItem,
  DetailSection,
  EmpreendedorCompactCell,
  EmpreendimentoCarCompactCell,
  OrigemCompactCell
} from '../src/components/RecordDisplayPrimitives';
import { VisualizacaoModal } from '../src/components/VisualizacaoModal';
import { SolicitacoesVistoriaView } from '../src/components/SolicitacoesVistoriaView';

test('recordDisplayHelpers: RBAC masking para CPF/CNPJ e contatos', () => {
  assert.equal(canViewUnmaskedPii('Administrador'), true);
  assert.equal(canViewUnmaskedPii('Analista'), true);
  assert.equal(canViewUnmaskedPii('Usuário'), true);
  assert.equal(canViewUnmaskedPii('Visualizador'), false);
  assert.equal(canViewUnmaskedPii(undefined), false);

  // CPF e CNPJ
  assert.equal(formatDocumentByPermission('12345678901', 'Analista'), '123.456.789-01');
  const maskedCpf = formatDocumentByPermission('12345678901', 'Visualizador');
  assert.equal(maskedCpf.includes('123.456.789-01'), false);
  assert.equal(maskedCpf.includes('***'), true);

  assert.equal(formatDocumentByPermission('12345678000190', 'Administrador'), '12.345.678/0001-90');
  const maskedCnpj = formatDocumentByPermission('12345678000190', 'Visualizador');
  assert.equal(maskedCnpj.includes('12.345.678/0001-90'), false);
  assert.equal(maskedCnpj, '**.345.678/0001-**');
  assert.equal(formatDocumentByPermission('', 'Administrador'), TEXT_NAO_INFORMADO);

  // E-mail e telefone
  assert.equal(formatContactByPermission('ana.silva@sema.mt.gov.br', 'Analista', 'email'), 'ana.silva@sema.mt.gov.br');
  assert.equal(formatContactByPermission('ana.silva@sema.mt.gov.br', 'Visualizador', 'email'), 'an***@sema.mt.gov.br');
  assert.equal(formatContactByPermission('(65) 99988-7766', 'Visualizador', 'telefone'), '(***) ****-7766');
  assert.equal(formatContactByPermission(null, 'Visualizador', 'email'), TEXT_NAO_INFORMADO);
});

test('recordDisplayHelpers: resolução honesta de autoria e origem sem dedução artificial', () => {
  const s2sActor = resolveAuditActorDisplay('s2s:classifica:maria.tecnica');
  assert.equal(s2sActor.displayName, 'maria.tecnica');
  assert.equal(s2sActor.systemHint, 'Classifica');
  assert.equal(s2sActor.isPersisted, true);

  const emptyActor = resolveAuditActorDisplay(null);
  assert.equal(emptyActor.displayName, TEXT_NAO_REGISTRADO);
  assert.equal(emptyActor.isPersisted, false);

  const uuidActor = resolveAuditActorDisplay('11111111-2222-4333-8444-555555555555');
  assert.equal(uuidActor.displayName.includes('11111111'), true);
  assert.equal(uuidActor.isPersisted, true);

  const rtOrigin = resolveMasterRecordOriginSummary({
    originTable: 'responsaveis_tecnicos_barragens',
    createdAt: '2026-11-25T14:30:00Z'
  });
  assert.equal(rtOrigin.sistemaOrigem, 'Classifica (Parecer/RT)');
  assert.equal(rtOrigin.autor, TEXT_NAO_REGISTRADO);

  const missingOrigin = resolveMasterRecordOriginSummary({});
  assert.equal(missingOrigin.sistemaOrigem, TEXT_NAO_REGISTRADO);
  assert.equal(missingOrigin.autor, TEXT_NAO_REGISTRADO);
  assert.equal(missingOrigin.dataHora, TEXT_NAO_REGISTRADO);

  assert.equal(formatDatePtBr('2026-11-28'), '28/11/2026');
  assert.equal(formatDatePtBr(null), TEXT_NAO_INFORMADO);
  assert.equal(formatDateTimePtBr(null), TEXT_NAO_REGISTRADO);
  assert.equal(displayTextOrFallback('null', TEXT_NAO_INFORMADO), TEXT_NAO_INFORMADO);
  assert.equal(TEXT_NAO_SE_APLICA, 'Não se aplica');
});

test('RecordDisplayPrimitives: renderiza células empilhadas compactas e fallbacks explícitos', () => {
  const html = renderToStaticMarkup(
    React.createElement(
      'div',
      null,
      React.createElement(EmpreendedorCompactCell, {
        nome: 'Fazenda Santa Rosa Ltda',
        cpfCnpj: '12.345.678/0001-90'
      }),
      React.createElement(EmpreendimentoCarCompactCell, {
        empreendimento: 'Fazenda Santa Rosa',
        car: 'MT-5107925-AABBCC',
        municipio: 'Sorriso',
        uf: 'MT'
      }),
      React.createElement(OrigemCompactCell, {
        sistemaOrigem: 'Classifica',
        autor: 'joao.analista',
        dataHora: '28/11/2026 10:15'
      }),
      React.createElement(DetailSection, {
        title: 'Origem e Envio',
        tone: 'origin',
        children: React.createElement(
          DetailFieldGrid,
          null,
          React.createElement(DetailFieldItem, { label: 'Campo vazio', value: null })
        )
      })
    )
  );

  assert.equal(html.includes('Fazenda Santa Rosa Ltda'), true);
  assert.equal(html.includes('12.345.678/0001-90'), true);
  assert.equal(html.includes('Fazenda Santa Rosa · MT-5107925-AABBCC'), true);
  assert.equal(html.includes('Sorriso/MT'), true);
  assert.equal(html.includes('Classifica'), true);
  assert.equal(html.includes('joao.analista'), true);
  assert.equal(html.includes('28/11/2026 10:15'), true);
  assert.equal(html.includes(TEXT_NAO_INFORMADO), true);
});

test('VisualizacaoModal: exibe todos os campos, separa Origem de Análise e aplica máscara para Visualizador', () => {
  const emp = {
    id: 'emp_test_1',
    tipoPessoa: 'Pessoa jurídica',
    nome: 'Agropecuária Horizonte S/A',
    cpfCnpj: '12345678000190',
    nomeFantasia: 'Fazenda Horizonte',
    email: 'contato@horizonte.com.br',
    telefone: '(65) 3611-2233',
    uf: 'MT',
    municipio: 'Lucas do Rio Verde',
    municipioIbge: '5105259',
    observacoes: 'Cadastro validado em conferência documental.',
    situacao: 'Ativo',
    empreendimentos: [
      {
        id: 'empr_1',
        nome: 'UHE Horizonte',
        tipo: 'Rural',
        car: 'MT-5105259-11223344',
        municipio: 'Lucas do Rio Verde',
        uf: 'MT'
      }
    ],
    createdBy: 's2s:classifica:analista.classifica',
    updatedBy: 'user_admin_1',
    createdAt: '2026-11-20T12:00:00Z',
    updatedAt: '2026-11-25T15:45:00Z'
  };

  const db = {
    empreendedores: [emp],
    barragens: [],
    rts: [],
    usuarios: [
      {
        id: 'u_admin',
        authUserId: 'user_admin_1',
        nome: 'Carlos Administrador',
        papel: 'Administrador',
        perfilProfissional: 'Engenheiro Civil'
      }
    ],
    portarias: []
  };

  const viewerHtml = renderToStaticMarkup(
    React.createElement(VisualizacaoModal, {
      moduleKey: 'empreendedores',
      record: emp,
      index: 0,
      db,
      userRole: 'Visualizador',
      canEdit: false,
      onClose: () => {}
    })
  );

  // Mascara CPF/CNPJ e contatos para Visualizador
  assert.equal(viewerHtml.includes('12.345.678/0001-90'), false);
  assert.equal(viewerHtml.includes('contato@horizonte.com.br'), false);
  assert.equal(viewerHtml.includes('co***@horizonte.com.br'), true);
  assert.equal(viewerHtml.includes('(***) ****-2233'), true);
  // Exibe todos os campos e seções separadas
  assert.equal(viewerHtml.includes('Agropecuária Horizonte S/A'), true);
  assert.equal(viewerHtml.includes('Fazenda Horizonte'), true);
  assert.equal(viewerHtml.includes('5105259'), true);
  assert.equal(viewerHtml.includes('MT-5105259-11223344'), true);
  assert.equal(viewerHtml.includes('Origem, Envio e Recepção do Registro'), true);
  assert.equal(viewerHtml.includes('Análise, Alteração e Decisão no Administra'), true);
  assert.equal(viewerHtml.includes('analista.classifica'), true);
  assert.equal(viewerHtml.includes('Carlos Administrador'), true);

  const analystHtml = renderToStaticMarkup(
    React.createElement(VisualizacaoModal, {
      moduleKey: 'empreendedores',
      record: emp,
      index: 0,
      db,
      userRole: 'Analista',
      canEdit: true,
      onClose: () => {}
    })
  );
  assert.equal(analystHtml.includes('12.345.678/0001-90'), true);
  assert.equal(analystHtml.includes('contato@horizonte.com.br'), true);
});

test('SolicitacoesVistoriaView: máscara de CPF/CNPJ por perfil na listagem compacta', () => {
  const empreendedores = [
    {
      id: 'emp_sol_1',
      nome: 'Usina Verde Ltda',
      cpfCnpj: '99888777000166',
      createdAt: '2026-11-20T00:00:00Z',
      updatedAt: '2026-11-20T00:00:00Z'
    }
  ];
  const barragens = [
    {
      id: 'bar_sol_1',
      nome: 'Barragem Verde I',
      empreendimento: 'Usina Verde',
      car: 'MT-5103403-998877',
      municipio: 'Cuiabá',
      uf: 'MT',
      empreendedorId: 'emp_sol_1',
      createdAt: '2026-11-20T00:00:00Z',
      updatedAt: '2026-11-20T00:00:00Z'
    }
  ];
  const initialSolicitacoes = [
    {
      id: 'sol_1',
      sistema_origem: 'notifica',
      solicitante_id: 'usr_1',
      solicitante_nome: 'Pedro Fiscal',
      solicitante_perfil: 'Analista Ambiental',
      relato: 'Vistoria preventiva solicitada pelo Notifica',
      status: 'solicitada' as const,
      barragem_id: 'bar_sol_1',
      empreendedor_id: 'emp_sol_1',
      processo_referencia: 'PROC-2026/100',
      created_at: '2026-11-26T09:15:00Z',
      updated_at: '2026-11-26T09:15:00Z'
    }
  ];

  const viewerHtml = renderToStaticMarkup(
    React.createElement(SolicitacoesVistoriaView, {
      userRole: 'Visualizador',
      empreendedores,
      barragens,
      onNotify: () => {},
      initialLoading: false,
      initialError: null,
      initialSolicitacoes
    })
  );
  assert.equal(viewerHtml.includes('Usina Verde · MT-5103403-998877'), true);
  assert.equal(viewerHtml.includes('Cuiabá/MT'), true);
  assert.equal(viewerHtml.includes('Pedro Fiscal'), true);
  assert.equal(viewerHtml.includes('99.888.777/0001-66'), false);
  assert.equal(viewerHtml.includes('99888777000166'), false);

  const analystHtml = renderToStaticMarkup(
    React.createElement(SolicitacoesVistoriaView, {
      userRole: 'Analista',
      empreendedores,
      barragens,
      onNotify: () => {},
      initialLoading: false,
      initialError: null,
      initialSolicitacoes
    })
  );
  assert.equal(analystHtml.includes('99.888.777/0001-66'), true);
});
