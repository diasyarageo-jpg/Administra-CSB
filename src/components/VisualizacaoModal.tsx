// src/components/VisualizacaoModal.tsx
import React, { useState, useEffect } from 'react';
import { parseCoordAdvanced } from '../services/coordService';
import { getEmpreendedorVinculos, notificaDataService } from '../services/notificaDataService';
import { findBarragensMatchingCarString } from '../config/carCampos';
import {
  BarragemDocumentoEmitidoItem,
  carregarDocumentosEmitidosPorBarragens
} from '../services/documentosService';
import { ConferenciaDocumentosPanel } from './ConferenciaDocumentosModal';
import { UserRole } from '../types/auth';
import {
  DetailFieldGrid,
  DetailFieldItem,
  DetailSection
} from './RecordDisplayPrimitives';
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
  formatSystemLabel,
  resolveAuditActorDisplay,
  resolveMasterRecordOriginSummary
} from '../utils/recordDisplayHelpers';

interface VisualizacaoModalProps {
  moduleKey: string;
  record: any;
  index: number | null;
  db: {
    empreendedores: any[];
    barragens: any[];
    rts: any[];
    documentos?: any[];
    portarias?: any[];
    usuarios?: any[];
  };
  userRole?: UserRole;
  canEdit?: boolean;
  canSolicitarVistoria?: boolean;
  onClose: () => void;
  onEdit?: () => void;
  onOpenSemaDocs?: (empreendedor: any) => void;
  onSolicitarVistoria?: (barragem: any) => void;
}

type ProvenanceData = Awaited<
  ReturnType<typeof notificaDataService.fetchEntityProvenanceAndHistory>
>;

const EMPTY_PROVENANCE: ProvenanceData = {
  origens: [],
  proveniencias: [],
  historicoCampos: [],
  titularidades: []
};

export function VisualizacaoModal({
  moduleKey,
  record,
  db,
  userRole = 'Visualizador',
  canEdit = true,
  canSolicitarVistoria = false,
  onClose,
  onEdit,
  onOpenSemaDocs,
  onSolicitarVistoria
}: VisualizacaoModalProps) {
  const [activeTab, setActiveTab] = useState<'geral' | 'vinculos' | 'documentos'>('geral');
  const [expandedCards, setExpandedCards] = useState<Record<string, boolean>>({});
  const [docsByBarragemId, setDocsByBarragemId] = useState<
    Record<string, BarragemDocumentoEmitidoItem[]>
  >({});
  const [provenance, setProvenance] = useState<ProvenanceData>(EMPTY_PROVENANCE);
  const [provenanceLoading, setProvenanceLoading] = useState<boolean>(false);

  const usuarios = db.usuarios || [];

  useEffect(() => {
    setExpandedCards({});
    setActiveTab('geral');
  }, [moduleKey, record?.id]);

  useEffect(() => {
    let active = true;
    const targetDams =
      moduleKey === 'barragens' && record
        ? [record]
        : (moduleKey === 'empreendedores' || moduleKey === 'rts') && record
        ? db.barragens || []
        : [];
    if (targetDams.length === 0) {
      setDocsByBarragemId({});
      return;
    }
    carregarDocumentosEmitidosPorBarragens(targetDams, { portarias: db.portarias || [] })
      .then(map => {
        if (active) setDocsByBarragemId(map);
      })
      .catch(() => {
        if (active) setDocsByBarragemId({});
      });
    return () => {
      active = false;
    };
  }, [moduleKey, record, db.barragens, db.portarias]);

  useEffect(() => {
    let active = true;
    if (!record?.id) {
      setProvenance(EMPTY_PROVENANCE);
      return;
    }
    const entityType =
      moduleKey === 'empreendedores'
        ? 'empreendedor'
        : moduleKey === 'barragens'
        ? 'barragem'
        : moduleKey === 'rts'
        ? 'rt'
        : null;
    if (!entityType) {
      setProvenance(EMPTY_PROVENANCE);
      return;
    }
    setProvenanceLoading(true);
    notificaDataService
      .fetchEntityProvenanceAndHistory(entityType, String(record.id))
      .then(res => {
        if (active) setProvenance(res);
      })
      .catch(() => {
        if (active) setProvenance(EMPTY_PROVENANCE);
      })
      .finally(() => {
        if (active) setProvenanceLoading(false);
      });
    return () => {
      active = false;
    };
  }, [moduleKey, record?.id]);

  if (!record) return null;

  const resolveEmpreendedorNome = (empIdOrName: any) => {
    if (!empIdOrName) return TEXT_NAO_INFORMADO;
    const found = db.empreendedores.find(
      e =>
        String(e.id) === String(empIdOrName) ||
        e.nome?.toLowerCase() === String(empIdOrName).toLowerCase()
    );
    return found ? found.nome : String(empIdOrName);
  };

  const resolveEmpreendedorObj = (empIdOrName: any) => {
    if (!empIdOrName) return null;
    return (
      db.empreendedores.find(
        e =>
          String(e.id) === String(empIdOrName) ||
          e.nome?.toLowerCase() === String(empIdOrName).toLowerCase()
      ) || null
    );
  };

  const resolveEmpreendimentoObj = (empNomeOrId: any, empObj: any) => {
    if (!empNomeOrId || !empObj || !Array.isArray(empObj.empreendimentos)) return null;
    return (
      empObj.empreendimentos.find(
        (p: any) =>
          String(p.id) === String(empNomeOrId) ||
          p.nome?.toLowerCase() === String(empNomeOrId).toLowerCase()
      ) || null
    );
  };

  const resolveEmpreendimentoNome = (empNomeOrId: any, empObj: any) => {
    if (!empNomeOrId) return TEXT_NAO_INFORMADO;
    const found = resolveEmpreendimentoObj(empNomeOrId, empObj);
    return found ? found.nome : String(empNomeOrId);
  };

  const formatCoordDisplay = (val: any, isLng = false) => {
    if (!val) return TEXT_NAO_INFORMADO;
    const parsed = parseCoordAdvanced(val, isLng);
    if (parsed.valido && parsed.gms) {
      const decStr = parsed.decimal !== null ? `${parsed.decimal.toFixed(6)}°` : '';
      return `${parsed.gms} (${decStr})`;
    }
    return String(val);
  };

  const getDocumentosDaBarragem = (barragemId: any) => {
    const docs = db.documentos || [];
    const targetId = String(barragemId || '').trim();
    if (!targetId) return [];
    return docs.filter((d: any) => String(d?.barragemId || '').trim() === targetId);
  };

  const sanitizeSensitiveFieldVal = (campoNome: string, val?: string | null) => {
    const raw = displayTextOrFallback(val, TEXT_NAO_INFORMADO);
    if (raw === TEXT_NAO_INFORMADO) return raw;
    const low = campoNome.toLowerCase();
    if (low.includes('cpf') || low.includes('cnpj')) {
      return formatDocumentByPermission(raw, userRole);
    }
    if (low.includes('email')) {
      return formatContactByPermission(raw, userRole, 'email');
    }
    if (low.includes('telefone')) {
      return formatContactByPermission(raw, userRole, 'telefone');
    }
    return raw;
  };

  let moduloNome = 'Registro';
  let moduloIcone = '👁️';

  if (moduleKey === 'empreendedores') {
    moduloNome = 'Empreendedor';
    moduloIcone = '◉';
  } else if (moduleKey === 'barragens') {
    moduloNome = 'Barragem Cadastrada';
    moduloIcone = '▤';
  } else if (moduleKey === 'rts') {
    moduloNome = 'Responsável Técnico';
    moduloIcone = '⌘';
  }

  const linkedEmpObj =
    moduleKey === 'barragens'
      ? resolveEmpreendedorObj(record.empreendedorId || record.empreendedor)
      : null;
  const linkedEmprObj =
    moduleKey === 'barragens'
      ? resolveEmpreendimentoObj(record.empreendimento, linkedEmpObj)
      : null;
  const empVinculos =
    moduleKey === 'empreendedores'
      ? getEmpreendedorVinculos(record, db.barragens || [])
      : null;
  const docsBarragem =
    moduleKey === 'barragens'
      ? docsByBarragemId[String(record.id || 'barr_0')] || getDocumentosDaBarragem(record.id)
      : [];

  const getRtsForDam = (bar: any) => {
    const barId = String(bar?.id || '').trim();
    const barNome = String(bar?.nome || bar?.nomeBarragem || '').trim().toLowerCase();
    const out: Array<{ nome: string; art?: string; validade?: string; situacao?: string }> = [];
    for (const rt of db.rts || []) {
      const vinculosRt =
        Array.isArray(rt?.vinculos) && rt.vinculos.length > 0
          ? rt.vinculos
          : [
              {
                barragemId: rt?.barragemId || rt?.barragemVinculada,
                nomeBarragem: rt?.nomeBarragem,
                art: rt?.art || rt?.artRrt,
                validade: rt?.validade,
                situacao: rt?.situacao
              }
            ];
      for (const v of vinculosRt) {
        const matchId =
          barId &&
          (String(v.barragemId || '') === barId || String(v.barragemVinculada || '') === barId);
        const matchNome =
          barNome &&
          (String(v.nomeBarragem || '').trim().toLowerCase() === barNome ||
            String(v.barragemVinculada || '').trim().toLowerCase() === barNome);
        if (matchId || matchNome) {
          out.push({
            nome: rt.nome || 'RT',
            art: v.art || v.artRrt || rt.art,
            validade: v.validade,
            situacao: v.situacao || rt.situacao
          });
        }
      }
    }
    return out;
  };

  const renderExpandArrowButton = (
    expandKey: string,
    closedLabel = 'Expandir',
    openLabel = 'Suprimir'
  ) => {
    const isOpen = Boolean(expandedCards[expandKey]);
    return (
      <button
        type="button"
        onClick={() => setExpandedCards(prev => ({ ...prev, [expandKey]: !prev[expandKey] }))}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: '5px',
          background: isOpen ? '#e0f2fe' : '#f8fafc',
          border: '1px solid #cbd5e1',
          borderRadius: '6px',
          padding: '6px 11px',
          color: '#0369a1',
          cursor: 'pointer',
          fontSize: '12.5px',
          fontWeight: 700
        }}
      >
        <svg
          width="12"
          height="12"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          style={{
            transform: isOpen ? 'rotate(90deg)' : 'rotate(0deg)',
            transition: 'transform 0.15s ease'
          }}
        >
          <polyline points="9 18 15 12 9 6" />
        </svg>
        <span>{isOpen ? openLabel : closedLabel}</span>
      </button>
    );
  };

  const renderBarragemExpandableCard = (bar: any, expandKey: string) => {
    const isOpen = Boolean(expandedCards[expandKey]);
    const alturaVal =
      bar.altura !== undefined && bar.altura !== null && String(bar.altura).trim() !== ''
        ? `${bar.altura} m`
        : TEXT_NAO_INFORMADO;
    const volumeVal =
      bar.volume !== undefined && bar.volume !== null && String(bar.volume).trim() !== ''
        ? `${bar.volume} m³`
        : TEXT_NAO_INFORMADO;
    const dpaVal = bar.danoPotencial || bar.dpa || '';
    const criVal = bar.categoriaRisco || bar.cri || '';
    const hasDpaClassificada = Boolean(
      dpaVal && String(dpaVal).trim() !== '' && String(dpaVal).trim() !== 'Não classificada'
    );
    const docsDaDam = docsByBarragemId[String(bar.id || '')] || [];
    const rtsDaDam = getRtsForDam(bar);

    return (
      <div
        key={expandKey}
        style={{
          padding: '12px 14px',
          background: isOpen ? '#ffffff' : '#f8fafc',
          borderRadius: '8px',
          border: isOpen ? '1.5px solid #059669' : '1px solid #cbd5e1',
          fontSize: '13.5px'
        }}
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '8px'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <strong style={{ color: '#0f172a', fontSize: '14.5px' }}>
              {bar.nome || bar.nomeBarragem || 'Barragem'}
            </strong>
            {hasDpaClassificada && (
              <span
                className={`badge ${dpaVal === 'Alto' ? 'red' : dpaVal === 'Médio' ? 'amber' : 'green'}`}
                style={{ fontSize: '12px' }}
              >
                DPA: {dpaVal}
              </span>
            )}
            {docsDaDam.length > 0 && (
              <span
                style={{
                  fontSize: '12px',
                  fontWeight: 700,
                  padding: '2px 8px',
                  borderRadius: '4px',
                  backgroundColor: '#e0f2fe',
                  color: '#0369a1'
                }}
              >
                {docsDaDam.length} doc(s)
              </span>
            )}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
            {canSolicitarVistoria && onSolicitarVistoria && (
              <button
                type="button"
                className="btn soft small"
                onClick={() => onSolicitarVistoria(bar)}
              >
                Solicitar vistoria
              </button>
            )}
            {renderExpandArrowButton(expandKey, 'Características e vínculos', 'Suprimir')}
          </div>
        </div>

        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: '12px',
            marginTop: '6px',
            color: '#475569',
            fontSize: '13px'
          }}
        >
          <span>
            CAR/MT:{' '}
            <strong style={{ color: '#0369a1', fontFamily: 'monospace' }}>
              {bar.car || TEXT_NAO_INFORMADO}
            </strong>
          </span>
          <span>
            Município: <strong>{bar.municipio || TEXT_NAO_INFORMADO}</strong>
          </span>
          <span>
            Processo: <strong>{bar.processo || TEXT_NAO_INFORMADO}</strong>
          </span>
        </div>

        {isOpen && (
          <div
            style={{
              marginTop: '9px',
              paddingTop: '9px',
              borderTop: '1px dashed #cbd5e1',
              display: 'flex',
              flexDirection: 'column',
              gap: '8px'
            }}
          >
            <DetailFieldGrid minColWidth={155}>
              <DetailFieldItem label="ID da Barragem" value={bar.id} mono />
              <DetailFieldItem label="SNISB" value={bar.snisb} mono />
              <DetailFieldItem label="Altura do Maciço" value={alturaVal} />
              <DetailFieldItem label="Volume do Reservatório" value={volumeVal} />
              <DetailFieldItem
                label="Dano Potencial (DPA)"
                value={hasDpaClassificada ? `${dpaVal} (Classificada)` : 'Não classificada'}
              />
              <DetailFieldItem label="Categoria de Risco (CRI)" value={criVal || 'Não classificada'} />
              <DetailFieldItem label="Curso d’Água" value={bar.cursoAgua || bar.cursoDagua} />
              <DetailFieldItem label="Situação" value={bar.situacao || 'Ativa'} />
              <DetailFieldItem
                label="Coordenadas"
                value={
                  bar.latitude || bar.longitude
                    ? `${formatCoordDisplay(bar.latitude, false)} / ${formatCoordDisplay(bar.longitude, true)}`
                    : TEXT_NAO_INFORMADO
                }
                mono
                fullWidth
              />
            </DetailFieldGrid>

            {rtsDaDam.length > 0 && (
              <div
                style={{
                  fontSize: '13.5px',
                  color: '#1e293b',
                  background: '#f8fafc',
                  padding: '8px 10px',
                  borderRadius: '6px',
                  border: '1px solid #cbd5e1'
                }}
              >
                <strong>RT(s): </strong>
                {rtsDaDam.map(r => (r.art ? `${r.nome} (ART: ${r.art})` : r.nome)).join('; ')}
              </div>
            )}

            {docsDaDam.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                <strong style={{ fontSize: '12.5px', color: '#0369a1' }}>
                  Documentos emitidos ({docsDaDam.length}):
                </strong>
                {docsDaDam.map((doc, dIdx) => (
                  <div
                    key={`${doc.id}-${dIdx}`}
                    style={{
                      fontSize: '13.5px',
                      color: '#1e293b',
                      background: '#f0f9ff',
                      padding: '8px 10px',
                      borderRadius: '6px',
                      border: '1px solid #bae6fd'
                    }}
                  >
                    <strong>[{doc.tipo}]</strong>{' '}
                    {doc.numero ? `${doc.titulo} · Nº ${doc.numero}` : doc.titulo}
                    {doc.dataEmissao ? ` · ${formatDatePtBr(doc.dataEmissao)}` : ''}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  // Metadados de origem e autoria (separando Origem/Envio vs Análise/Decisão no Administra)
  const primaryOriginRow = provenance.origens[0];
  const originSummary = resolveMasterRecordOriginSummary(record, {
    usuarios,
    userRole,
    explicitOriginSystem: primaryOriginRow?.sistemaOrigem || undefined
  });
  const createdActor = resolveAuditActorDisplay(record.createdBy, {
    usuarios,
    userRole,
    fallback: TEXT_NAO_REGISTRADO
  });
  const updatedActor = resolveAuditActorDisplay(record.updatedBy, {
    usuarios,
    userRole,
    fallback: TEXT_NAO_REGISTRADO
  });
  const originApprovedActor = primaryOriginRow?.aprovadoPor
    ? resolveAuditActorDisplay(primaryOriginRow.aprovadoPor, {
        usuarios,
        userRole,
        fallback: TEXT_NAO_REGISTRADO
      })
    : null;

  const renderOriginAndAuditSections = () => (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', marginTop: '14px' }}>
      <DetailSection
        tone="origin"
        title="Origem, Envio e Recepção do Registro"
        subtitle="Metadados persistidos sobre a origem inicial do dado e quem realizou o cadastro/envio"
      >
        <DetailFieldGrid minColWidth={195}>
          <DetailFieldItem
            label="Sistema de origem"
            value={originSummary.sistemaOrigem}
            subvalue={
              primaryOriginRow?.tabelaOrigem
                ? `Fluxo / tabela: ${primaryOriginRow.tabelaOrigem}`
                : undefined
            }
          />
          <DetailFieldItem
            label="Autor do envio / criação"
            value={createdActor.displayName}
            subvalue={
              [createdActor.roleOrProfile, createdActor.id].filter(Boolean).join(' · ') ||
              (createdActor.isPersisted ? undefined : 'Sem autor gravado no registro')
            }
          />
          <DetailFieldItem
            label="Data e hora de criação / recepção"
            value={formatDateTimePtBr(
              primaryOriginRow?.dataRecepcao || record.createdAt,
              TEXT_NAO_REGISTRADO
            )}
            subvalue={
              primaryOriginRow?.dataOrigem
                ? `Data na origem: ${formatDateTimePtBr(primaryOriginRow.dataOrigem, TEXT_NAO_REGISTRADO)}`
                : undefined
            }
            tabularNums
          />
          <DetailFieldItem
            label="Identificador na origem / Lote"
            value={
              primaryOriginRow?.registroOrigemId ||
              record.parecerOrigemId ||
              (provenance.origens.length === 0 ? TEXT_NAO_SE_APLICA : TEXT_NAO_REGISTRADO)
            }
            subvalue={
              primaryOriginRow?.loteId
                ? `Lote: ${primaryOriginRow.loteId}`
                : primaryOriginRow?.statusOuConfiabilidade
                ? `Conciliação/confiabilidade: ${primaryOriginRow.statusOuConfiabilidade}`
                : undefined
            }
            mono
          />
        </DetailFieldGrid>
      </DetailSection>

      <DetailSection
        tone="admin"
        title="Análise, Alteração e Decisão no Administra"
        subtitle="Última manutenção administrativa ou analítica registrada neste cadastro central"
      >
        <DetailFieldGrid minColWidth={195}>
          <DetailFieldItem
            label="Responsável pela última alteração no Administra"
            value={updatedActor.displayName}
            subvalue={
              [updatedActor.roleOrProfile, updatedActor.id].filter(Boolean).join(' · ') || undefined
            }
          />
          <DetailFieldItem
            label="Data e hora da última alteração"
            value={formatDateTimePtBr(record.updatedAt, TEXT_NAO_REGISTRADO)}
            tabularNums
          />
          <DetailFieldItem
            label="Aprovação / conciliação de vínculo externo"
            value={
              originApprovedActor
                ? originApprovedActor.displayName
                : primaryOriginRow
                ? TEXT_NAO_REGISTRADO
                : TEXT_NAO_SE_APLICA
            }
            subvalue={
              primaryOriginRow?.aprovadoEm
                ? `Em ${formatDateTimePtBr(primaryOriginRow.aprovadoEm, TEXT_NAO_REGISTRADO)}`
                : primaryOriginRow?.observacoes || undefined
            }
            tabularNums
          />
          {moduleKey === 'barragens' && (
            <DetailFieldItem
              label="Data da classificação (DPA/CRI)"
              value={formatDateTimePtBr(record.classificadaEm, TEXT_NAO_REGISTRADO)}
              tabularNums
            />
          )}
        </DetailFieldGrid>

        {provenance.titularidades.length > 0 && (
          <div style={{ marginTop: '6px' }}>
            <div
              style={{
                fontSize: '13px',
                fontWeight: 700,
                color: '#065f46',
                marginBottom: '8px'
              }}
            >
              Histórico de Titularidade ({provenance.titularidades.length})
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              {provenance.titularidades.map(tit => {
                const titActor = resolveAuditActorDisplay(tit.aprovadoPor, {
                  usuarios,
                  userRole,
                  fallback: TEXT_NAO_REGISTRADO
                });
                const empNome = resolveEmpreendedorNome(tit.empreendedorId);
                return (
                  <div
                    key={tit.id}
                    style={{
                      background: '#ffffff',
                      border: '1px solid #bbf7d0',
                      borderRadius: '7px',
                      padding: '10px 12px',
                      fontSize: '13.5px'
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        gap: '8px',
                        flexWrap: 'wrap'
                      }}
                    >
                      <span>
                        <span className={`badge ${tit.vigente ? 'green' : 'gray'}`}>
                          {tit.vigente ? 'Vigente' : tit.situacao || 'Encerrada'}
                        </span>{' '}
                        <strong>{empNome}</strong>
                      </span>
                      <span style={{ color: '#475569', fontSize: '12.5px', fontVariantNumeric: 'tabular-nums' }}>
                        Início: {formatDateTimePtBr(tit.inicioEm, TEXT_NAO_REGISTRADO)}
                        {tit.fimEm
                          ? ` · Fim: ${formatDateTimePtBr(tit.fimEm, TEXT_NAO_REGISTRADO)}`
                          : ''}
                      </span>
                    </div>
                    <div style={{ color: '#334155', marginTop: '5px', fontSize: '13px' }}>
                      Origem: <b>{formatSystemLabel(tit.origem)}</b> · Aprovado por:{' '}
                      <b>{titActor.displayName}</b>
                      {tit.motivo ? ` · Motivo: ${tit.motivo}` : ''}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </DetailSection>

      <DetailSection
        tone="history"
        title="Proveniência por Campo e Histórico de Alterações"
        subtitle={
          provenanceLoading
            ? 'Consultando proveniência e histórico persistido na base central...'
            : 'Eventos registrados nas tabelas de proveniência e histórico de campos'
        }
      >
        {provenance.proveniencias.length > 0 && (
          <div>
            <div style={{ fontSize: '13px', fontWeight: 700, color: '#0f172a', marginBottom: '6px' }}>
              Proveniência vigente por campo ({provenance.proveniencias.length})
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
              {provenance.proveniencias.map(prov => {
                const aceitoActor = resolveAuditActorDisplay(prov.aceitoPor, {
                  usuarios,
                  userRole,
                  fallback: TEXT_NAO_REGISTRADO
                });
                return (
                  <div
                    key={prov.id}
                    style={{
                      background: '#f8fafc',
                      border: '1px solid #cbd5e1',
                      borderRadius: '6px',
                      padding: '8px 12px',
                      fontSize: '13.5px'
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
                      <span>
                        <strong>{prov.campoNome}:</strong>{' '}
                        {sanitizeSensitiveFieldVal(prov.campoNome, prov.valorAtual)}
                      </span>
                      <span className="badge blue">
                        {formatSystemLabel(prov.fonteOrigem)}
                        {prov.camadaOrigem ? ` · ${prov.camadaOrigem}` : ''}
                      </span>
                    </div>
                    <div style={{ color: '#475569', fontSize: '12.5px', marginTop: '4px', fontVariantNumeric: 'tabular-nums' }}>
                      Aceito por <b>{aceitoActor.displayName}</b> em{' '}
                      {formatDateTimePtBr(prov.aceitoEm, TEXT_NAO_REGISTRADO)}
                      {prov.motivo ? ` · Motivo: ${prov.motivo}` : ''}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {provenance.historicoCampos.length > 0 ? (
          <div>
            <div style={{ fontSize: '13px', fontWeight: 700, color: '#0f172a', marginBottom: '6px' }}>
              Linha do tempo de alterações de campo ({provenance.historicoCampos.length})
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
              {provenance.historicoCampos.map(h => {
                const altActor = resolveAuditActorDisplay(h.alteradoPor, {
                  usuarios,
                  userRole,
                  fallback: TEXT_NAO_REGISTRADO
                });
                return (
                  <div
                    key={h.id}
                    style={{
                      background: '#f8fafc',
                      border: '1px solid #cbd5e1',
                      borderRadius: '6px',
                      padding: '9px 12px',
                      fontSize: '13.5px'
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
                      <span>
                        <strong>{h.campoNome}</strong> ({formatSystemLabel(h.fonteOrigem)})
                      </span>
                      <span style={{ color: '#475569', fontSize: '12.5px', fontVariantNumeric: 'tabular-nums' }}>
                        {formatDateTimePtBr(h.alteradoEm, TEXT_NAO_REGISTRADO)}
                      </span>
                    </div>
                    <div style={{ marginTop: '4px', color: '#1e293b' }}>
                      De: <code>{sanitizeSensitiveFieldVal(h.campoNome, h.valorAnterior)}</code> → Para:{' '}
                      <code>{sanitizeSensitiveFieldVal(h.campoNome, h.valorNovo)}</code>
                    </div>
                    <div style={{ marginTop: '4px', fontSize: '12.5px', color: '#475569' }}>
                      Responsável: <b>{altActor.displayName}</b>
                      {h.motivo ? ` · Justificativa: ${h.motivo}` : ''}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ) : (
          <div style={{ fontSize: '13.5px', color: '#475569' }}>
            {provenance.proveniencias.length === 0
              ? 'Nenhum evento de proveniência ou alteração de campo registrado nas tabelas de consulta do cliente para este cadastro.'
              : 'Nenhuma alteração anterior de campo registrada nesta linha do tempo.'}{' '}
            <span style={{ display: 'block', marginTop: '4px', fontSize: '12.5px', color: '#475569' }}>
              Observação: a trilha completa de auditoria bruta de banco permanece restrita à camada administrativa de servidor.
            </span>
          </div>
        )}
      </DetailSection>
    </div>
  );

  return (
    <div className="modal-back" onClick={e => e.target === e.currentTarget && onClose()}>
      <div
        className="modal"
        style={{ width: 'min(940px, 98vw)', maxHeight: '92vh', display: 'flex', flexDirection: 'column' }}
      >
        {/* Cabeçalho do Modal de Visualização */}
        <div className="modal-head" style={{ borderBottom: '1px solid #e2e8f0', paddingBottom: '14px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap', flex: 1, minWidth: 0 }}>
            <span style={{ fontSize: '20px', color: '#0284c7', flexShrink: 0 }}>{moduloIcone}</span>
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                <h3 style={{ margin: 0, fontSize: '18px', color: '#0f172a', wordBreak: 'break-word' }}>
                  {record.nome ||
                    record.nomeBarragem ||
                    record.razaoSocial ||
                    record.nomeFantasia ||
                    'Detalhes do Registro'}
                </h3>
                <span
                  style={{
                    backgroundColor: '#e0f2fe',
                    color: '#0369a1',
                    fontSize: '12px',
                    fontWeight: 700,
                    padding: '3px 9px',
                    borderRadius: '12px',
                    border: '1px solid #bae6fd'
                  }}
                >
                  SOMENTE LEITURA
                </span>
                {record.situacao && (
                  <span
                    className={`badge ${
                      String(record.situacao).toLowerCase().includes('ativ') ? 'green' : 'gray'
                    }`}
                  >
                    {record.situacao}
                  </span>
                )}
              </div>
              <span style={{ display: 'block', marginTop: '3px', fontSize: '13px', color: '#475569' }}>
                {moduloNome} · ID: <code style={{ fontSize: '12.5px' }}>{record.id || TEXT_NAO_REGISTRADO}</code>
                {!canViewUnmaskedPii(userRole) && ' · Documentos pessoais mascarados para este perfil'}
              </span>
            </div>
          </div>
          <button type="button" className="modal-close" onClick={onClose} title="Fechar visualização">
            ×
          </button>
        </div>

        {/* Abas de Navegação */}
        <div
          style={{
            display: 'flex',
            gap: '8px',
            padding: '10px 20px 0',
            borderBottom: '1px solid #e2e8f0',
            backgroundColor: '#fafbfc',
            flexWrap: 'wrap'
          }}
        >
          <button
            type="button"
            className={`btn light small ${activeTab === 'geral' ? 'green' : ''}`}
            onClick={() => setActiveTab('geral')}
            style={{ fontSize: '13px', padding: '8px 14px', borderRadius: '6px 6px 0 0' }}
          >
            Ficha Completa & Auditoria
          </button>
          {moduleKey === 'empreendedores' && (
            <button
              type="button"
              className={`btn light small ${activeTab === 'vinculos' ? 'green' : ''}`}
              onClick={() => setActiveTab('vinculos')}
              style={{ fontSize: '13px', padding: '8px 14px', borderRadius: '6px 6px 0 0' }}
            >
              Empreendimentos e Barragens ({(record.empreendimentos?.length || 0) + (empVinculos?.barragensVinculadas.length || 0)})
            </button>
          )}
          {moduleKey === 'barragens' && (
            <button
              type="button"
              className={`btn light small ${activeTab === 'documentos' ? 'green' : ''}`}
              onClick={() => setActiveTab('documentos')}
              style={{ fontSize: '13px', padding: '8px 14px', borderRadius: '6px 6px 0 0' }}
            >
              Documentos Vinculados ({docsBarragem.length})
            </button>
          )}
          {moduleKey === 'rts' && (
            <button
              type="button"
              className={`btn light small ${activeTab === 'vinculos' ? 'green' : ''}`}
              onClick={() => setActiveTab('vinculos')}
              style={{ fontSize: '13px', padding: '8px 14px', borderRadius: '6px 6px 0 0' }}
            >
              ARTs e Barragens ({record.vinculos?.length || (record.art || record.artRrt ? 1 : 0)})
            </button>
          )}
        </div>

        {/* Corpo */}
        <div className="modal-body" style={{ overflowY: 'auto', padding: '18px 22px', flex: 1 }}>
          {/* 1. EMPREENDEDOR */}
          {moduleKey === 'empreendedores' && (
            <>
              <div
                style={{
                  background: 'linear-gradient(135deg, #f8fafc 0%, #f0f9ff 100%)',
                  border: '1px solid #bae6fd',
                  borderLeft: '4px solid #0284c7',
                  borderRadius: '10px',
                  padding: '14px 16px',
                  marginBottom: '14px',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'flex-start',
                  flexWrap: 'wrap',
                  gap: '12px'
                }}
              >
                <div>
                  <span
                    style={{
                      fontSize: '12px',
                      fontWeight: 700,
                      textTransform: 'uppercase',
                      letterSpacing: '0.06em',
                      color: '#0369a1',
                      display: 'block'
                    }}
                  >
                    Empreendedor Cadastrado
                  </span>
                  <div style={{ fontSize: '19px', fontWeight: 800, color: '#0f172a', lineHeight: 1.3 }}>
                    {displayTextOrFallback(record.nome || record.razaoSocial || record.nomeFantasia)}
                  </div>
                  <div style={{ fontSize: '13.5px', color: '#475569', marginTop: '3px' }}>
                    Nome fantasia: <strong>{displayTextOrFallback(record.nomeFantasia)}</strong>
                  </div>
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                  <div style={{ background: '#fff', border: '1px solid #cbd5e1', borderRadius: '8px', padding: '8px 12px' }}>
                    <span style={{ fontSize: '12px', color: '#475569', display: 'block' }}>CPF / CNPJ</span>
                    <strong style={{ fontSize: '14px', fontFamily: 'monospace', color: '#0f172a' }}>
                      {formatDocumentByPermission(record.cpfCnpj, userRole)}
                    </strong>
                  </div>
                  <div style={{ background: '#fff', border: '1px solid #cbd5e1', borderRadius: '8px', padding: '8px 12px' }}>
                    <span style={{ fontSize: '12px', color: '#475569', display: 'block' }}>Tipo de Pessoa</span>
                    <strong style={{ fontSize: '14px', color: '#0f172a' }}>
                      {displayTextOrFallback(record.tipoPessoa)}
                    </strong>
                  </div>
                </div>
              </div>

              {activeTab === 'geral' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                  <DetailSection title="Dados Cadastrais, Localidade e Contato">
                    <DetailFieldGrid minColWidth={200}>
                      <DetailFieldItem label="Identificador (ID)" value={record.id} mono />
                      <DetailFieldItem
                        label="Nome / Razão Social"
                        value={record.nome || record.razaoSocial}
                      />
                      <DetailFieldItem label="Nome Fantasia" value={record.nomeFantasia} />
                      <DetailFieldItem label="Tipo de Pessoa" value={record.tipoPessoa} />
                      <DetailFieldItem
                        label="CPF / CNPJ"
                        value={formatDocumentByPermission(record.cpfCnpj, userRole)}
                        mono
                      />
                      <DetailFieldItem label="Situação Cadastral" value={record.situacao || 'Ativo'} />
                      <DetailFieldItem
                        label="E-mail"
                        value={formatContactByPermission(record.email, userRole, 'email')}
                      />
                      <DetailFieldItem
                        label="Telefone"
                        value={formatContactByPermission(record.telefone, userRole, 'telefone')}
                      />
                      <DetailFieldItem
                        label="Município / UF"
                        value={
                          record.municipio
                            ? `${record.municipio}${record.uf ? `/${record.uf}` : ''}`
                            : record.uf || TEXT_NAO_INFORMADO
                        }
                        subvalue={
                          record.municipioIbge
                            ? `Código IBGE: ${record.municipioIbge}`
                            : 'Código IBGE: Não informado'
                        }
                      />
                      <DetailFieldItem label="Observações" value={record.observacoes} fullWidth />
                    </DetailFieldGrid>
                  </DetailSection>

                  {(record.cpfCnpj ||
                    record.nome ||
                    (empVinculos &&
                      (empVinculos.cars.length > 0 || empVinculos.coordenadas.length > 0))) &&
                    onOpenSemaDocs && (
                      <div
                        style={{
                          backgroundColor: '#f0f9ff',
                          border: '1px solid #bae6fd',
                          borderRadius: '8px',
                          padding: '10px 14px',
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          flexWrap: 'wrap',
                          gap: '10px'
                        }}
                      >
                        <div>
                          <strong style={{ fontSize: '14px', color: '#0369a1', display: 'block' }}>
                            Consulta Pública na Base da SEMA-MT
                          </strong>
                          <span style={{ fontSize: '13px', color: '#475569' }}>
                            Consulte imóveis rurais no CAR/MT, licenças ambientais, notificações e autos de infração.
                          </span>
                        </div>
                        <button
                          type="button"
                          className="btn soft small"
                          style={{ backgroundColor: '#0284c7', color: '#ffffff' }}
                          onClick={() => onOpenSemaDocs(record)}
                        >
                          🔍 Consultar CAR / Imóveis e Documentos SEMA
                        </button>
                      </div>
                    )}

                  <DetailSection
                    title={`Empreendimentos / Imóveis Cadastrados (${record.empreendimentos?.length || 0})`}
                  >
                    {!record.empreendimentos || record.empreendimentos.length === 0 ? (
                      <span style={{ fontSize: '13.5px', color: '#475569' }}>
                        Nenhum empreendimento cadastrado para este empreendedor.
                      </span>
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                        {record.empreendimentos.map((emp: any, idx: number) => {
                          const barragensDoCar = findBarragensMatchingCarString(emp.car, db.barragens);
                          return (
                            <div
                              key={emp.id || idx}
                              style={{
                                padding: '10px 12px',
                                background: '#f8fafc',
                                borderRadius: '8px',
                                border: '1px solid #cbd5e1'
                              }}
                            >
                              <DetailFieldGrid minColWidth={170}>
                                <DetailFieldItem label="Nome do Empreendimento" value={emp.nome} />
                                <DetailFieldItem label="ID" value={emp.id} mono />
                                <DetailFieldItem label="Tipo" value={emp.tipo} />
                                <DetailFieldItem label="CAR/MT" value={emp.car} mono />
                                <DetailFieldItem label="Matrícula / Escritura" value={emp.escritura} />
                                <DetailFieldItem
                                  label="Município / UF"
                                  value={
                                    emp.municipio
                                      ? `${emp.municipio}${emp.uf ? `/${emp.uf}` : ''}`
                                      : emp.uf || TEXT_NAO_INFORMADO
                                  }
                                  subvalue={
                                    emp.municipioIbge ? `IBGE: ${emp.municipioIbge}` : undefined
                                  }
                                />
                                <DetailFieldItem
                                  label="Criado / Atualizado"
                                  value={`${formatDateTimePtBr(emp.createdAt, TEXT_NAO_REGISTRADO)} · ${formatDateTimePtBr(emp.updatedAt, TEXT_NAO_REGISTRADO)}`}
                                  tabularNums
                                />
                                <DetailFieldItem label="Observações" value={emp.observacoes} fullWidth />
                              </DetailFieldGrid>
                              {barragensDoCar.length > 0 && (
                                <div style={{ marginTop: '8px', fontSize: '13px', color: '#065f46', fontWeight: 700 }}>
                                  Barragens relacionadas pelo CAR: {barragensDoCar.map((b: any) => b.nome).join(', ')}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </DetailSection>

                  <DetailSection
                    title={`Barragens Vinculadas (${empVinculos?.barragensVinculadas.length || 0})`}
                  >
                    {!empVinculos || empVinculos.barragensVinculadas.length === 0 ? (
                      <span style={{ fontSize: '13.5px', color: '#475569' }}>
                        Nenhuma barragem vinculada a este empreendedor.
                      </span>
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                        {empVinculos.barragensVinculadas.map((bar: any, idx: number) =>
                          renderBarragemExpandableCard(bar, `emp-geral-dam-${bar.id || idx}`)
                        )}
                      </div>
                    )}
                  </DetailSection>

                  {renderOriginAndAuditSections()}
                </div>
              )}

              {activeTab === 'vinculos' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                  <DetailSection
                    title={`Barragens Vinculadas (${empVinculos?.barragensVinculadas.length || 0})`}
                  >
                    {!empVinculos || empVinculos.barragensVinculadas.length === 0 ? (
                      <span style={{ fontSize: '13.5px', color: '#475569' }}>
                        Nenhuma barragem vinculada a este empreendedor.
                      </span>
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                        {empVinculos.barragensVinculadas.map((bar: any, i: number) =>
                          renderBarragemExpandableCard(bar, `emp-tab-dam-${bar.id || i}`)
                        )}
                      </div>
                    )}
                  </DetailSection>

                  <DetailSection
                    title={`Empreendimentos e Imóveis Rurais (${record.empreendimentos?.length || 0})`}
                  >
                    {!record.empreendimentos || record.empreendimentos.length === 0 ? (
                      <span style={{ fontSize: '13.5px', color: '#475569' }}>
                        Nenhum empreendimento vinculado diretamente a este empreendedor.
                      </span>
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                        {record.empreendimentos.map((emp: any, i: number) => {
                          const barragensDoCar = findBarragensMatchingCarString(emp.car, db.barragens);
                          return (
                            <div
                              key={emp.id || i}
                              style={{
                                background: '#ffffff',
                                border: '1px solid #cbd5e1',
                                borderRadius: '8px',
                                padding: '10px 12px'
                              }}
                            >
                              <DetailFieldGrid minColWidth={175}>
                                <DetailFieldItem label="Nome" value={emp.nome} />
                                <DetailFieldItem label="Tipo" value={emp.tipo} />
                                <DetailFieldItem label="CAR/MT" value={emp.car} mono />
                                <DetailFieldItem label="Escritura" value={emp.escritura} />
                                <DetailFieldItem
                                  label="Município / UF"
                                  value={
                                    emp.municipio
                                      ? `${emp.municipio}${emp.uf ? `/${emp.uf}` : ''}`
                                      : emp.uf || TEXT_NAO_INFORMADO
                                  }
                                />
                                <DetailFieldItem label="Código IBGE" value={emp.municipioIbge} mono />
                              </DetailFieldGrid>
                              {barragensDoCar.length > 0 && (
                                <div style={{ marginTop: '8px', fontSize: '13px', color: '#065f46', fontWeight: 600 }}>
                                  Barragem(ns) no mesmo CAR: {barragensDoCar.map((b: any) => b.nome || 'Barragem').join(', ')}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </DetailSection>
                </div>
              )}
            </>
          )}

          {/* 2. BARRAGEM */}
          {moduleKey === 'barragens' && (
            <>
              {activeTab === 'geral' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                  <DetailSection title="Identificação, Localidade e Titularidade">
                    <DetailFieldGrid minColWidth={200}>
                      <DetailFieldItem label="ID da Barragem" value={record.id} mono />
                      <DetailFieldItem label="Nome da Barragem" value={record.nome || record.nomeBarragem} />
                      <DetailFieldItem label="Código SNISB" value={record.codigo || record.snisb} mono />
                      <DetailFieldItem label="Processo SEMA-MT" value={record.processo} mono />
                      <DetailFieldItem
                        label="Município / UF"
                        value={
                          record.municipio
                            ? `${record.municipio}${record.uf ? `/${record.uf}` : ''}`
                            : record.uf || TEXT_NAO_INFORMADO
                        }
                        subvalue={
                          record.municipioIbge
                            ? `Código IBGE: ${record.municipioIbge}`
                            : 'Código IBGE: Não informado'
                        }
                      />
                      <DetailFieldItem
                        label="Curso d’Água / Bacia"
                        value={record.cursoAgua || record.cursoDagua || record.rio}
                      />
                      <DetailFieldItem
                        label="Empreendedor Vinculado"
                        value={resolveEmpreendedorNome(record.empreendedorId || record.empreendedor)}
                        subvalue={
                          linkedEmpObj
                            ? `CPF/CNPJ: ${formatDocumentByPermission(linkedEmpObj.cpfCnpj, userRole)} · ID: ${linkedEmpObj.id}`
                            : record.empreendedor
                            ? 'Referência sem vínculo oficial por ID confirmado'
                            : undefined
                        }
                      />
                      <DetailFieldItem
                        label="Empreendimento / Imóvel"
                        value={resolveEmpreendimentoNome(record.empreendimento, linkedEmpObj)}
                        subvalue={
                          linkedEmprObj?.car
                            ? `CAR do imóvel: ${linkedEmprObj.car}`
                            : undefined
                        }
                      />
                      <DetailFieldItem
                        label="CAR/MT"
                        value={record.car}
                        subvalue={record.carFederal ? `SICAR Federal: ${record.carFederal}` : undefined}
                        mono
                      />
                      <DetailFieldItem label="Situação Cadastral" value={record.situacao || 'Ativa'} />
                    </DetailFieldGrid>
                  </DetailSection>

                  <DetailSection title="Coordenadas Geográficas (EPSG:4326 / GMS)">
                    <DetailFieldGrid minColWidth={220}>
                      <DetailFieldItem
                        label="Latitude"
                        value={formatCoordDisplay(record.latitude || record.lat, false)}
                        mono
                      />
                      <DetailFieldItem
                        label="Longitude"
                        value={formatCoordDisplay(record.longitude || record.lng, true)}
                        mono
                      />
                    </DetailFieldGrid>
                  </DetailSection>

                  {(() => {
                    const criVal = record.categoriaRisco || record.cri || '';
                    const dpaVal = record.danoPotencial || record.dpa || '';
                    const hasDpaClassificada = Boolean(
                      dpaVal && String(dpaVal).trim() !== '' && String(dpaVal).trim() !== 'Não classificada'
                    );
                    const alturaDisplay =
                      record.altura !== undefined &&
                      record.altura !== null &&
                      String(record.altura).trim() !== ''
                        ? `${record.altura} m`
                        : TEXT_NAO_INFORMADO;
                    const volumeDisplay =
                      record.volume !== undefined &&
                      record.volume !== null &&
                      String(record.volume).trim() !== ''
                        ? `${record.volume} m³`
                        : TEXT_NAO_INFORMADO;
                    const rtsDaBarragem = getRtsForDam(record);
                    const vinculosOpen = Boolean(expandedCards['dam-vinculos-integrados']);

                    return (
                      <>
                        <DetailSection title="Características Técnicas e Classificação de Segurança">
                          <DetailFieldGrid minColWidth={185}>
                            <DetailFieldItem label="Altura do Maciço" value={alturaDisplay} />
                            <DetailFieldItem label="Volume do Reservatório" value={volumeDisplay} />
                            <DetailFieldItem
                              label="Dano Potencial Associado (DPA)"
                              value={
                                hasDpaClassificada ? `${dpaVal} (Classificada)` : 'Não classificada'
                              }
                            />
                            <DetailFieldItem
                              label="Categoria de Risco (CRI)"
                              value={criVal || 'Não classificada'}
                            />
                            <DetailFieldItem
                              label="Observações e Histórico de Campo"
                              value={record.observacoes}
                              fullWidth
                            />
                          </DetailFieldGrid>
                        </DetailSection>

                        <DetailSection
                          title={`Responsáveis Técnicos e Documentos (${rtsDaBarragem.length} RT · ${docsBarragem.length} Doc)`}
                          rightBadge={renderExpandArrowButton(
                            'dam-vinculos-integrados',
                            'Expandir RTs e documentos',
                            'Suprimir'
                          )}
                        >
                          {vinculosOpen ? (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                              <div>
                                <strong style={{ fontSize: '13px', color: '#0369a1', display: 'block', marginBottom: '4px' }}>
                                  Responsáveis Técnicos ({rtsDaBarragem.length})
                                </strong>
                                {rtsDaBarragem.length === 0 ? (
                                  <span style={{ fontSize: '13.5px', color: '#475569' }}>
                                    Nenhum responsável técnico vinculado.
                                  </span>
                                ) : (
                                  <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                                    {rtsDaBarragem.map((r, rIdx) => (
                                      <div
                                        key={rIdx}
                                        style={{
                                          fontSize: '13.5px',
                                          color: '#0f172a',
                                          background: '#f8fafc',
                                          padding: '8px 10px',
                                          borderRadius: '6px',
                                          border: '1px solid #cbd5e1'
                                        }}
                                      >
                                        <strong>{r.nome}</strong>
                                        {r.art && (
                                          <span>
                                            {' '}
                                            · ART: <b>{r.art}</b>
                                          </span>
                                        )}
                                        {r.validade && <span> · Validade: {formatDatePtBr(r.validade)}</span>}
                                        {r.situacao && <span> · {r.situacao}</span>}
                                      </div>
                                    ))}
                                  </div>
                                )}
                              </div>

                              <div>
                                <strong style={{ fontSize: '13px', color: '#0369a1', display: 'block', marginBottom: '4px' }}>
                                  Documentos Emitidos ({docsBarragem.length})
                                </strong>
                                {docsBarragem.length === 0 ? (
                                  <span style={{ fontSize: '13.5px', color: '#475569' }}>
                                    Nenhum documento emitido localizado para esta barragem.
                                  </span>
                                ) : (
                                  <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                                    {docsBarragem.map((doc: any, dIdx: number) => (
                                      <div
                                        key={doc.id || dIdx}
                                        style={{
                                          fontSize: '13.5px',
                                          color: '#0f172a',
                                          background: '#f0f9ff',
                                          padding: '8px 10px',
                                          borderRadius: '6px',
                                          border: '1px solid #bae6fd'
                                        }}
                                      >
                                        <strong>[{doc.tipo}]</strong>{' '}
                                        {doc.numero ? `${doc.titulo} · Nº ${doc.numero}` : doc.titulo}
                                        {doc.dataEmissao ? ` · ${formatDatePtBr(doc.dataEmissao)}` : ''}
                                        {doc.situacao ? ` · ${doc.situacao}` : ''}
                                      </div>
                                    ))}
                                  </div>
                                )}
                              </div>
                            </div>
                          ) : (
                            <span style={{ fontSize: '13.5px', color: '#475569' }}>
                              Clique em “Expandir RTs e documentos” para detalhar os vínculos técnicos e atos emitidos.
                            </span>
                          )}
                        </DetailSection>
                      </>
                    );
                  })()}

                  {renderOriginAndAuditSections()}
                </div>
              )}

              {activeTab === 'documentos' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                  <ConferenciaDocumentosPanel
                    compact
                    criteria={{
                      barragemId: record.id ? String(record.id) : undefined,
                      empreendedorId: linkedEmpObj?.id ? String(linkedEmpObj.id) : undefined,
                      processo: record.processo ? String(record.processo) : undefined,
                      carMt: record.car ? String(record.car) : undefined
                    }}
                    commonData={{
                      empreendedores: db.empreendedores || [],
                      barragens: db.barragens || [],
                      rts: db.rts || []
                    }}
                  />
                  <h4 style={{ fontSize: '14px', margin: '0 0 4px', color: '#0f172a' }}>
                    Documentos Oficiais Vinculados a esta Barragem ({docsBarragem.length})
                  </h4>
                  {docsBarragem.length === 0 ? (
                    <div style={{ textAlign: 'center', padding: '24px', color: '#475569', fontSize: '14px' }}>
                      Nenhum documento (Parecer, Notificação, Ofício) vinculado a esta barragem no catálogo do Administra.
                    </div>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                      {docsBarragem.map((doc: any, i: number) => (
                        <div
                          key={doc.id || i}
                          style={{ background: '#ffffff', border: '1px solid #cbd5e1', borderRadius: '8px', padding: '12px 14px' }}
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                            <div>
                              <span className="badge blue" style={{ fontSize: '12px', marginRight: '8px' }}>
                                {doc.tipo || doc.sistemaOrigem}
                              </span>
                              <strong style={{ fontSize: '14px', color: '#0f172a' }}>
                                {doc.titulo || doc.numero || 'Documento'}
                              </strong>
                            </div>
                            <span style={{ fontSize: '13px', color: '#475569' }}>
                              {formatDatePtBr(doc.dataEmissao)}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </>
          )}

          {/* 3. RESPONSÁVEL TÉCNICO */}
          {moduleKey === 'rts' && (
            <>
              {activeTab === 'geral' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                  <DetailSection title="Identificação Profissional e Contato">
                    <DetailFieldGrid minColWidth={200}>
                      <DetailFieldItem label="ID do Profissional" value={record.id} mono />
                      <DetailFieldItem label="Nome Completo" value={record.nome} />
                      <DetailFieldItem
                        label="CPF"
                        value={formatDocumentByPermission(record.cpf, userRole)}
                        mono
                      />
                      <DetailFieldItem
                        label="Conselho / UF"
                        value={
                          record.conselho
                            ? `${record.conselho}${record.ufConselho ? `/${record.ufConselho}` : ''}`
                            : TEXT_NAO_INFORMADO
                        }
                      />
                      <DetailFieldItem label="Número do Registro" value={record.registro} mono />
                      <DetailFieldItem
                        label="Especialidades / Formação"
                        value={record.especialidades || record.profissao}
                      />
                      <DetailFieldItem
                        label="E-mail"
                        value={formatContactByPermission(record.email, userRole, 'email')}
                      />
                      <DetailFieldItem
                        label="Telefone"
                        value={formatContactByPermission(record.telefone, userRole, 'telefone')}
                      />
                      <DetailFieldItem label="Situação Cadastral" value={record.situacao || 'Ativo'} />
                      <DetailFieldItem
                        label="Identificador Confiável"
                        value={
                          record.hasReliableIdentifier === true
                            ? 'Sim (CPF/registro validado)'
                            : record.hasReliableIdentifier === false
                            ? 'Não — sujeito a conciliação'
                            : TEXT_NAO_REGISTRADO
                        }
                      />
                      <DetailFieldItem label="Observações e Anotações" value={record.observacoes} fullWidth />
                    </DetailFieldGrid>
                  </DetailSection>

                  {record.requiresReview && (
                    <DetailSection
                      tone="warning"
                      title="Pendência de Conciliação de Vínculo"
                    >
                      <p style={{ margin: 0, fontSize: '14px', color: '#92400e', lineHeight: 1.5 }}>
                        {record.reviewReason ||
                          'Este responsável técnico possui dados recebidos de sistemas externos que necessitam de conferência e confirmação na base central.'}
                      </p>
                    </DetailSection>
                  )}

                  {renderOriginAndAuditSections()}
                </div>
              )}

              {activeTab === 'vinculos' && (
                <DetailSection title="Vínculos de ART / RRT e Barragens Associadas">
                  {(() => {
                    const rtVinculos =
                      Array.isArray(record.vinculos) && record.vinculos.length > 0
                        ? record.vinculos
                        : [
                            {
                              id: 'rt-vinculo-principal',
                              art: record.art || record.artRrt,
                              barragemId: record.barragemId || record.barragemVinculada,
                              barragemNome: record.barragemVinculada || record.nomeBarragem,
                              validade: record.validade,
                              situacao: record.situacao,
                              observacoes: record.observacoes
                            }
                          ];

                    return (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                        {rtVinculos.map((v: any, i: number) => {
                          const targetId = String(v.barragemId || '').trim();
                          const targetName = String(
                            v.barragemNome || v.nomeBarragem || v.barragemVinculada || ''
                          )
                            .trim()
                            .toLowerCase();
                          const matchedDam = (db.barragens || []).find(
                            (b: any) =>
                              (targetId && String(b.id) === targetId) ||
                              (targetName && String(b.nome || '').trim().toLowerCase() === targetName)
                          );
                          return (
                            <div
                              key={v.id || i}
                              style={{
                                background: '#ffffff',
                                border: '1px solid #cbd5e1',
                                borderRadius: '8px',
                                padding: '10px 12px',
                                display: 'flex',
                                flexDirection: 'column',
                                gap: '8px'
                              }}
                            >
                              <DetailFieldGrid minColWidth={170}>
                                <DetailFieldItem label="ID do Vínculo" value={v.id} mono />
                                <DetailFieldItem label="ART / RRT" value={v.art || v.artRrt} mono />
                                <DetailFieldItem
                                  label="Barragem"
                                  value={
                                    v.barragemNome ||
                                    v.nomeBarragem ||
                                    v.barragemVinculada ||
                                    matchedDam?.nome
                                  }
                                  subvalue={targetId ? `ID: ${targetId}` : undefined}
                                />
                                <DetailFieldItem label="Processo" value={v.processo || matchedDam?.processo} mono />
                                <DetailFieldItem label="Validade" value={formatDatePtBr(v.validade)} tabularNums />
                                <DetailFieldItem label="Situação do Vínculo" value={v.situacao || 'Ativo'} />
                                <DetailFieldItem
                                  label="Origem do Vínculo"
                                  value={v.originTable || TEXT_NAO_REGISTRADO}
                                  subvalue={
                                    v.parecerOrigemId
                                      ? `Parecer origem: ${v.parecerOrigemId}`
                                      : v.responsavelOrigemId
                                      ? `Resp. origem: ${v.responsavelOrigemId}`
                                      : undefined
                                  }
                                />
                                <DetailFieldItem label="Observações" value={v.observacoes} fullWidth />
                              </DetailFieldGrid>
                              {matchedDam &&
                                renderBarragemExpandableCard(matchedDam, `rt-dam-${matchedDam.id || i}`)}
                            </div>
                          );
                        })}
                      </div>
                    );
                  })()}
                </DetailSection>
              )}
            </>
          )}
        </div>

        {/* Rodapé */}
        <div
          className="modal-foot"
          style={{
            borderTop: '1px solid #e2e8f0',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '8px'
          }}
        >
          <div style={{ fontSize: '13px', color: '#475569' }}>
            Somente leitura · Metadados refletem exclusivamente dados persistidos.
          </div>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            <button type="button" className="btn light" onClick={onClose}>
              Fechar
            </button>
            {moduleKey === 'barragens' && canSolicitarVistoria && onSolicitarVistoria && (
              <button
                type="button"
                className="btn soft"
                onClick={() => onSolicitarVistoria(record)}
                style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}
              >
                <span>◈</span> Solicitar vistoria
              </button>
            )}
            {canEdit && onEdit && (
              <button
                type="button"
                className="btn green"
                onClick={onEdit}
                style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}
              >
                <span>✏️</span> Editar Cadastro
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
