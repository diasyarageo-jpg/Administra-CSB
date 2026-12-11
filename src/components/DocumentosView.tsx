import React, { useEffect, useMemo, useState } from 'react';
import {
  DOCUMENTO_TIPOS_PADRAO,
  DocumentoCatalogoItem,
  DocumentoOrigem,
  DocumentoTipoConfig,
  OrigemSyncStatus
} from '../types/documentos';
import {
  abrirDocumentoOriginal,
  AdministraCommonData,
  baixarDocumentoOriginal,
  carregarCatalogoDocumentos,
  filterAndSortDocumentos
} from '../services/documentosService';
import { PaginationBar, PageSizeOption, paginateList } from './PaginationBar';
import {
  AdvancedFilterDrawer,
  AdvancedFilterField,
  AdvancedFilterToggleButton
} from './AdvancedFilterPanel';
import { UserRole } from '../types/auth';
import {
  DetailFieldGrid,
  DetailFieldItem,
  DetailSection,
  EmpreendedorCompactCell,
  EmpreendimentoCarCompactCell,
  OrigemCompactCell
} from './RecordDisplayPrimitives';
import {
  TEXT_NAO_INFORMADO,
  TEXT_NAO_REGISTRADO,
  TEXT_NAO_SE_APLICA,
  displayTextOrFallback,
  formatDatePtBr,
  formatDateTimePtBr,
  formatDocumentByPermission,
  resolveAuditActorDisplay
} from '../utils/recordDisplayHelpers';

interface DocumentosViewProps {
  commonData: AdministraCommonData;
  userRole?: UserRole;
  tiposConfiguraveis?: DocumentoTipoConfig[];
  onNotify?: (msg: string) => void;
}

const ORIGEM_BADGE_CLASS: Record<DocumentoOrigem, string> = {
  Classifica: 'blue',
  Notifica: 'amber',
  Fiscaliza: 'green'
};

function formatDateBr(iso?: string): string {
  if (!iso) return '—';
  const clean = iso.slice(0, 10);
  const parts = clean.split('-');
  if (parts.length !== 3) return iso;
  return `${parts[2]}/${parts[1]}/${parts[0]}`;
}

function formatDateTimeBr(iso?: string): string {
  if (!iso) return '—';
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
  } catch {
    return iso;
  }
}

export const DocumentosView: React.FC<DocumentosViewProps> = ({
  commonData,
  userRole = 'Visualizador',
  tiposConfiguraveis = DOCUMENTO_TIPOS_PADRAO,
  onNotify
}) => {
  const [documentos, setDocumentos] = useState<DocumentoCatalogoItem[]>([]);
  const [origensStatus, setOrigensStatus] = useState<OrigemSyncStatus[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [actionAlert, setActionAlert] = useState<{
    titulo: string;
    mensagem: string;
    indisponivel?: boolean;
  } | null>(null);

  // Filtros e ordenação
  const [busca, setBusca] = useState('');
  const [origemFiltro, setOrigemFiltro] = useState<DocumentoOrigem | 'Todas'>('Todas');
  const [tipoFiltro, setTipoFiltro] = useState<string>('Todos');
  const [dataInicio, setDataInicio] = useState<string>('');
  const [dataFim, setDataFim] = useState<string>('');
  const [analistaFiltro, setAnalistaFiltro] = useState<string>('');
  const [tituloFiltro, setTituloFiltro] = useState<string>('');
  const [numeroFiltro, setNumeroFiltro] = useState<string>('');
  const [rtFiltro, setRtFiltro] = useState<string>('');
  const [empreendedorFiltro, setEmpreendedorFiltro] = useState<string>('');
  const [processoFiltro, setProcessoFiltro] = useState<string>('');
  const [barragemFiltro, setBarragemFiltro] = useState<string>('');
  const [carMtFiltro, setCarMtFiltro] = useState<string>('');
  const [situacaoFiltro, setSituacaoFiltro] = useState<string>('Todas');
  const [suportaDownloadFiltro, setSuportaDownloadFiltro] = useState<'Todos' | 'sim' | 'nao'>('Todos');
  const [sincInicio, setSincInicio] = useState<string>('');
  const [sincFim, setSincFim] = useState<string>('');
  const [showAdvancedFilters, setShowAdvancedFilters] = useState<boolean>(false);
  const [ordenarPor, setOrdenarPor] = useState<'data' | 'titulo' | 'origem' | 'empreendedor'>('data');
  const [direcao, setDirecao] = useState<'asc' | 'desc'>('desc');

  // Detalhe do documento (somente leitura)
  const [selectedDoc, setSelectedDoc] = useState<DocumentoCatalogoItem | null>(null);
  const [accessingDocId, setAccessingDocId] = useState<string | null>(null);

  // Paginação (padrão 20 itens por página)
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<PageSizeOption>(20);

  const sincronizar = async () => {
    setLoading(true);
    setSyncError(null);
    try {
      const res = await carregarCatalogoDocumentos(commonData);
      setDocumentos(res.documentos);
      setOrigensStatus(res.origensStatus);
      if (res.erroGeral) {
        setSyncError(res.erroGeral);
      }
    } catch (err: any) {
      setSyncError(err?.message || 'Erro inesperado ao consultar o catálogo de documentos.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    sincronizar();
  }, [commonData.empreendedores.length, commonData.barragens.length, commonData.rts.length]);

  const filteredDocs = useMemo(() => {
    return filterAndSortDocumentos(documentos, {
      busca,
      origem: origemFiltro,
      tipoCodigo: tipoFiltro,
      dataInicio,
      dataFim,
      analista: analistaFiltro,
      titulo: tituloFiltro,
      numero: numeroFiltro,
      responsavelTecnico: rtFiltro,
      empreendedor: empreendedorFiltro,
      processo: processoFiltro,
      barragem: barragemFiltro,
      carMt: carMtFiltro,
      situacao: situacaoFiltro,
      suportaDownload: suportaDownloadFiltro,
      sincInicio,
      sincFim,
      ordenarPor,
      direcao
    });
  }, [
    documentos,
    busca,
    origemFiltro,
    tipoFiltro,
    dataInicio,
    dataFim,
    analistaFiltro,
    tituloFiltro,
    numeroFiltro,
    rtFiltro,
    empreendedorFiltro,
    processoFiltro,
    barragemFiltro,
    carMtFiltro,
    situacaoFiltro,
    suportaDownloadFiltro,
    sincInicio,
    sincFim,
    ordenarPor,
    direcao
  ]);

  useEffect(() => {
    setCurrentPage(1);
  }, [
    busca,
    origemFiltro,
    tipoFiltro,
    dataInicio,
    dataFim,
    analistaFiltro,
    tituloFiltro,
    numeroFiltro,
    rtFiltro,
    empreendedorFiltro,
    processoFiltro,
    barragemFiltro,
    carMtFiltro,
    situacaoFiltro,
    suportaDownloadFiltro,
    sincInicio,
    sincFim,
    ordenarPor,
    direcao
  ]);

  const { pagedItems: pagedDocs, safePage } = useMemo(
    () => paginateList(filteredDocs, currentPage, pageSize),
    [filteredDocs, currentPage, pageSize]
  );

  const advancedActiveCount = [
    tituloFiltro.trim(),
    numeroFiltro.trim(),
    analistaFiltro.trim(),
    rtFiltro.trim(),
    empreendedorFiltro.trim(),
    processoFiltro.trim(),
    barragemFiltro.trim(),
    carMtFiltro.trim(),
    situacaoFiltro !== 'Todas' ? situacaoFiltro : '',
    suportaDownloadFiltro !== 'Todos' ? suportaDownloadFiltro : '',
    dataInicio,
    dataFim,
    sincInicio,
    sincFim
  ].filter(Boolean).length;

  const hasActiveFilters = Boolean(
    busca.trim() ||
      origemFiltro !== 'Todas' ||
      tipoFiltro !== 'Todos' ||
      advancedActiveCount > 0
  );

  const clearAdvancedFilters = () => {
    setTituloFiltro('');
    setNumeroFiltro('');
    setAnalistaFiltro('');
    setRtFiltro('');
    setEmpreendedorFiltro('');
    setProcessoFiltro('');
    setBarragemFiltro('');
    setCarMtFiltro('');
    setSituacaoFiltro('Todas');
    setSuportaDownloadFiltro('Todos');
    setDataInicio('');
    setDataFim('');
    setSincInicio('');
    setSincFim('');
  };

  const clearFilters = () => {
    setBusca('');
    setOrigemFiltro('Todas');
    setTipoFiltro('Todos');
    clearAdvancedFilters();
  };

  const handleOpenOriginal = async (doc: DocumentoCatalogoItem) => {
    setAccessingDocId(doc.id);
    setActionAlert(null);
    try {
      const res = await abrirDocumentoOriginal(doc);
      if (res.sucesso && res.urlTemporaria) {
        window.open(res.urlTemporaria, '_blank', 'noopener,noreferrer');
      } else {
        const msg =
          res.mensagemErro ||
          `Não foi possível abrir o documento original no sistema ${doc.origemSistema}.`;
        setActionAlert({
          titulo: `Documento indisponível (${doc.origemSistema})`,
          mensagem: msg,
          indisponivel: res.indisponivelNaOrigem
        });
        onNotify?.(msg);
      }
    } finally {
      setAccessingDocId(null);
    }
  };

  const handleDownloadOriginal = async (doc: DocumentoCatalogoItem) => {
    setAccessingDocId(doc.id);
    setActionAlert(null);
    try {
      const res = await baixarDocumentoOriginal(doc);
      if (res.sucesso && res.urlTemporaria) {
        const a = document.createElement('a');
        a.href = res.urlTemporaria;
        a.download = res.nomeArquivo || `${doc.titulo}.pdf`;
        a.rel = 'noopener noreferrer';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
      } else {
        const msg =
          res.mensagemErro ||
          `Não foi possível baixar o documento original no sistema ${doc.origemSistema}.`;
        setActionAlert({
          titulo: `Download indisponível (${doc.origemSistema})`,
          mensagem: msg,
          indisponivel: res.indisponivelNaOrigem
        });
        onNotify?.(msg);
      }
    } finally {
      setAccessingDocId(null);
    }
  };

  const origensComFalha = origensStatus.filter(s => !s.conectado && s.erro);

  return (
    <div>
      <div className="pagehead">
        <div>
          <div className="eyebrow">Catálogo Central · Consulta Federada</div>
          <h2>Documentos</h2>
          <p>
            Consulta centralizada de documentos gerados no Classifica, Notifica e Fiscaliza,
            relacionados aos cadastros do Administra. Os arquivos originais permanecem nos sistemas
            de origem.
          </p>
        </div>
        <div className="actions">
          <button
            type="button"
            className="btn light"
            onClick={sincronizar}
            disabled={loading}
          >
            {loading ? 'Sincronizando...' : '↻ Atualizar catálogo'}
          </button>
        </div>
      </div>

      {/* Cards de Status por Sistema de Origem */}
      <div className="stats">
        <div className="stat">
          <div>
            <div className="label">Total no Catálogo</div>
            <div className="value">{documentos.length}</div>
            <div style={{ fontSize: '11px', color: '#64748b', marginTop: '3px' }}>
              Somente consulta
            </div>
          </div>
          <div className="stat-ico">▤</div>
        </div>

        {(['Classifica', 'Notifica', 'Fiscaliza'] as DocumentoOrigem[]).map(origem => {
          const st = origensStatus.find(s => s.origem === origem);
          const count = st?.totalDocumentos ?? 0;
          const conectado = Boolean(st?.conectado);
          return (
            <div
              key={origem}
              className="stat"
              style={{ cursor: 'pointer' }}
              onClick={() =>
                setOrigemFiltro(prev => (prev === origem ? 'Todas' : origem))
              }
              title={`Filtrar documentos de ${origem}`}
            >
              <div style={{ minWidth: 0 }}>
                <div className="label">{origem}</div>
                <div className="value">{count}</div>
                <div
                  style={{
                    fontSize: '10px',
                    fontWeight: 700,
                    color: conectado ? '#059669' : '#b45309',
                    marginTop: '3px'
                  }}
                >
                  {conectado ? '● Integrado' : '○ Aguardando conexão'}
                </div>
              </div>
              <div className="stat-ico">
                {origem === 'Classifica' ? '◈' : origem === 'Notifica' ? '✉' : '⚑'}
              </div>
            </div>
          );
        })}
      </div>

      {/* Aviso de Indisponibilidade Parcial de Origens (sem bloquear consulta às demais) */}
      {!loading && origensComFalha.length > 0 && (
        <div className="notice amber" style={{ marginBottom: '16px' }}>
          <strong style={{ display: 'block', marginBottom: '4px' }}>
            Status de Integração com Sistemas de Origem:
          </strong>
          <ul style={{ margin: '4px 0 0 18px', padding: 0 }}>
            {origensComFalha.map(st => (
              <li key={st.origem} style={{ marginBottom: '2px' }}>
                <b>{st.origem}:</b> {st.erro}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Erro Geral de Sincronização */}
      {syncError && (
        <div
          className="notice"
          style={{
            marginBottom: '16px',
            background: '#fff1f2',
            borderColor: '#fecdd3',
            color: '#be123c'
          }}
        >
          <strong>Erro de sincronização:</strong> {syncError}
        </div>
      )}

      {/* Alerta de Documento Indisponível ao Tentar Abrir/Baixar */}
      {actionAlert && (
        <div
          className="notice amber"
          style={{
            marginBottom: '16px',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'flex-start',
            gap: '12px'
          }}
        >
          <div>
            <strong style={{ display: 'block', marginBottom: '2px' }}>
              {actionAlert.titulo}
            </strong>
            <span>{actionAlert.mensagem}</span>
          </div>
          <button
            type="button"
            className="iconbtn"
            onClick={() => setActionAlert(null)}
            aria-label="Fechar aviso"
          >
            ✕
          </button>
        </div>
      )}

      {/* Painel Principal de Consulta */}
      <div className="panel">
        <div className="toolbar">
          <div className="field-search">
            <span>⌕</span>
            <input
              className="input"
              placeholder="Buscar por título, número, empreendedor, CPF/CNPJ, processo ou CAR/MT..."
              value={busca}
              onChange={e => setBusca(e.target.value)}
            />
          </div>

          <select
            className="select filter"
            value={origemFiltro}
            onChange={e => setOrigemFiltro(e.target.value as DocumentoOrigem | 'Todas')}
            aria-label="Filtrar por sistema de origem"
          >
            <option value="Todas">Todas as origens</option>
            <option value="Classifica">Classifica</option>
            <option value="Notifica">Notifica</option>
            <option value="Fiscaliza">Fiscaliza</option>
          </select>

          <select
            className="select filter"
            value={tipoFiltro}
            onChange={e => setTipoFiltro(e.target.value)}
            aria-label="Filtrar por tipo de documento"
          >
            <option value="Todos">Todos os tipos</option>
            {tiposConfiguraveis
              .filter(t => t.ativo)
              .map(t => (
                <option key={t.codigo} value={t.codigo}>
                  {t.nome}
                </option>
              ))}
          </select>

          <select
            className="select filter"
            value={`${ordenarPor}:${direcao}`}
            onChange={e => {
              const [ord, dir] = e.target.value.split(':') as [
                'data' | 'titulo' | 'origem' | 'empreendedor',
                'asc' | 'desc'
              ];
              setOrdenarPor(ord);
              setDirecao(dir);
            }}
            aria-label="Ordenar documentos"
          >
            <option value="data:desc">Mais recentes</option>
            <option value="data:asc">Mais antigos</option>
            <option value="titulo:asc">Título (A–Z)</option>
            <option value="titulo:desc">Título (Z–A)</option>
            <option value="origem:asc">Origem (A–Z)</option>
            <option value="empreendedor:asc">Empreendedor (A–Z)</option>
          </select>

          <AdvancedFilterToggleButton
            isOpen={showAdvancedFilters}
            activeCount={advancedActiveCount}
            onToggle={() => setShowAdvancedFilters(prev => !prev)}
          />

          {hasActiveFilters && (
            <button type="button" className="btn light small" onClick={clearFilters}>
              Limpar filtros
            </button>
          )}

          <span className="badge gray" style={{ marginLeft: 'auto' }}>
            {filteredDocs.length} documento(s)
          </span>
        </div>

        {showAdvancedFilters && (
          <AdvancedFilterDrawer
            title="Pesquisa avançada · Catálogo de Documentos"
            subtitle="Todos os metadados do catálogo federado: documento, responsáveis, vínculos e períodos"
            activeCount={advancedActiveCount}
            onClear={clearAdvancedFilters}
            onClose={() => setShowAdvancedFilters(false)}
          >
            <AdvancedFilterField label="Título do documento">
              <input
                className="input"
                placeholder="Título..."
                value={tituloFiltro}
                onChange={e => setTituloFiltro(e.target.value)}
              />
            </AdvancedFilterField>

            <AdvancedFilterField label="Número do documento">
              <input
                className="input"
                placeholder="Ex.: 042/2026..."
                value={numeroFiltro}
                onChange={e => setNumeroFiltro(e.target.value)}
              />
            </AdvancedFilterField>

            <AdvancedFilterField label="Analista / Elaborador">
              <input
                className="input"
                placeholder="Nome do analista..."
                value={analistaFiltro}
                onChange={e => setAnalistaFiltro(e.target.value)}
              />
            </AdvancedFilterField>

            <AdvancedFilterField label="Responsável Técnico (RT)">
              <input
                className="input"
                placeholder="Nome do RT..."
                value={rtFiltro}
                onChange={e => setRtFiltro(e.target.value)}
              />
            </AdvancedFilterField>

            <AdvancedFilterField label="Empreendedor / CPF-CNPJ">
              <input
                className="input"
                placeholder="Nome ou CPF/CNPJ..."
                value={empreendedorFiltro}
                onChange={e => setEmpreendedorFiltro(e.target.value)}
              />
            </AdvancedFilterField>

            <AdvancedFilterField label="Processo relacionado">
              <input
                className="input"
                placeholder="Número do processo..."
                value={processoFiltro}
                onChange={e => setProcessoFiltro(e.target.value)}
              />
            </AdvancedFilterField>

            <AdvancedFilterField label="Barragem relacionada">
              <input
                className="input"
                placeholder="Nome da barragem..."
                value={barragemFiltro}
                onChange={e => setBarragemFiltro(e.target.value)}
              />
            </AdvancedFilterField>

            <AdvancedFilterField label="CAR / MT">
              <input
                className="input"
                placeholder="Número do CAR/MT..."
                value={carMtFiltro}
                onChange={e => setCarMtFiltro(e.target.value)}
              />
            </AdvancedFilterField>

            <AdvancedFilterField label="Situação do documento">
              <select
                className="select"
                value={situacaoFiltro}
                onChange={e => setSituacaoFiltro(e.target.value)}
              >
                <option value="Todas">Todas as situações</option>
                <option value="Emitido">Emitido</option>
                <option value="Vigente">Vigente</option>
                <option value="Em análise">Em análise</option>
                <option value="Cancelado">Cancelado</option>
                <option value="Arquivado">Arquivado</option>
                <option value="Indisponível na origem">Indisponível na origem</option>
              </select>
            </AdvancedFilterField>

            <AdvancedFilterField label="Download disponível">
              <select
                className="select"
                value={suportaDownloadFiltro}
                onChange={e => setSuportaDownloadFiltro(e.target.value as 'Todos' | 'sim' | 'nao')}
              >
                <option value="Todos">Todos</option>
                <option value="sim">Com download</option>
                <option value="nao">Somente visualização</option>
              </select>
            </AdvancedFilterField>

            <AdvancedFilterField label="Data de emissão (de / até)">
              <div className="adv-filter-range">
                <input
                  type="date"
                  className="input"
                  value={dataInicio}
                  onChange={e => setDataInicio(e.target.value)}
                  aria-label="Data inicial de emissão"
                />
                <input
                  type="date"
                  className="input"
                  value={dataFim}
                  onChange={e => setDataFim(e.target.value)}
                  aria-label="Data final de emissão"
                />
              </div>
            </AdvancedFilterField>

            <AdvancedFilterField label="Sincronização (de / até)">
              <div className="adv-filter-range">
                <input
                  type="date"
                  className="input"
                  value={sincInicio}
                  onChange={e => setSincInicio(e.target.value)}
                  aria-label="Data inicial de sincronização"
                />
                <input
                  type="date"
                  className="input"
                  value={sincFim}
                  onChange={e => setSincFim(e.target.value)}
                  aria-label="Data final de sincronização"
                />
              </div>
            </AdvancedFilterField>
          </AdvancedFilterDrawer>
        )}

        {/* Estado de Carregamento */}
        {loading ? (
          <div className="empty">
            <div className="empty-icon">⏳</div>
            <b>Consultando catálogo de documentos...</b>
            <p>Verificando metadados sincronizados e disponibilidade das origens.</p>
          </div>
        ) : filteredDocs.length === 0 ? (
          /* Estado de Lista Vazia ou Sem Resultados */
          <div className="empty">
            <div className="empty-icon">📄</div>
            <b>
              {hasActiveFilters
                ? 'Nenhum documento encontrado para os filtros informados'
                : 'Nenhum documento catalogado no momento'}
            </b>
            <p>
              {hasActiveFilters
                ? 'Ajuste os termos de busca, origem, tipo ou período para visualizar outros registros.'
                : 'Os documentos aparecerão aqui assim que a integração com Classifica, Notifica e Fiscaliza estiver conectada e sincronizada.'}
            </p>
            {hasActiveFilters && (
              <div style={{ marginTop: '12px' }}>
                <button type="button" className="btn soft small" onClick={clearFilters}>
                  Limpar filtros aplicados
                </button>
              </div>
            )}
          </div>
        ) : (
          <>
            {/* Tabela Responsiva de Documentos */}
            <div className="tablewrap">
            <table>
              <thead>
                <tr>
                  <th>Origem</th>
                  <th>Documento</th>
                  <th>Empreendedor</th>
                  <th>Empreendimento / CAR</th>
                  <th>RT / Vínculo &amp; Sync</th>
                  <th>Situação / Emissão</th>
                  <th>Ações</th>
                </tr>
              </thead>
              <tbody>
                {pagedDocs.map(doc => {
                  const isBusy = accessingDocId === doc.id;
                  const isUnavailable = doc.situacao === 'Indisponível na origem';
                  const docAuthor =
                    doc.analistasElaboradores.length > 0
                      ? doc.analistasElaboradores.join(', ')
                      : resolveAuditActorDisplay(doc.autorId, { userRole, fallback: TEXT_NAO_REGISTRADO }).displayName;
                  const vinculoLabel =
                    doc.vinculoStatus === 'oficial'
                      ? 'Vínculo oficial'
                      : doc.vinculoStatus === 'pendente_revisao'
                      ? 'Pendente de revisão'
                      : doc.vinculoStatus === 'nao_vinculado'
                      ? 'Não vinculado'
                      : TEXT_NAO_REGISTRADO;

                  return (
                    <tr key={doc.id}>
                      <td style={{ whiteSpace: 'normal', minWidth: '165px' }}>
                        <OrigemCompactCell
                          sistemaOrigem={doc.origemSistema}
                          autor={docAuthor}
                          dataHora={formatDateTimePtBr(doc.criadoEm || doc.dataEmissao, TEXT_NAO_REGISTRADO)}
                        />
                      </td>

                      <td style={{ whiteSpace: 'normal', minWidth: '210px', maxWidth: '280px' }}>
                        <span className="td-main" style={{ display: 'block' }}>
                          {displayTextOrFallback(doc.titulo, TEXT_NAO_INFORMADO)}
                        </span>
                        <span className="td-sub">
                          {displayTextOrFallback(doc.tipoNome, TEXT_NAO_INFORMADO)}
                          {doc.numero ? ` · Nº ${doc.numero}` : ''}
                        </span>
                        <span className="td-sub">
                          {doc.processo ? `Proc. ${doc.processo}` : 'Processo não informado'}
                        </span>
                      </td>

                      <td style={{ whiteSpace: 'normal', minWidth: '185px' }}>
                        <EmpreendedorCompactCell
                          nome={doc.empreendedorNome}
                          cpfCnpj={formatDocumentByPermission(
                            doc.empreendedorCpfCnpj,
                            userRole,
                            TEXT_NAO_INFORMADO
                          )}
                        />
                      </td>

                      <td style={{ whiteSpace: 'normal', minWidth: '190px' }}>
                        <EmpreendimentoCarCompactCell
                          empreendimento={doc.empreendimentoNome || doc.barragemNome}
                          car={doc.carMt || TEXT_NAO_INFORMADO}
                          municipio={doc.municipio}
                        />
                        {doc.empreendimentoNome && doc.barragemNome && doc.empreendimentoNome !== doc.barragemNome && (
                          <span className="td-sub">Barragem: {doc.barragemNome}</span>
                        )}
                      </td>

                      <td style={{ whiteSpace: 'normal', minWidth: '155px' }}>
                        <div className="td-main" style={{ fontSize: '11.5px' }}>
                          {doc.responsavelTecnicoNome ? `RT: ${doc.responsavelTecnicoNome}` : 'RT: Não informado'}
                        </div>
                        <span className="td-sub">{vinculoLabel}</span>
                        <span className="td-sub">
                          Sync: {displayTextOrFallback(doc.sincronizacaoEstado, 'Sincronizado')}
                        </span>
                      </td>

                      <td>
                        <span
                          className={`badge ${
                            isUnavailable
                              ? 'red'
                              : doc.situacao === 'Cancelado'
                              ? 'gray'
                              : 'green'
                          }`}
                        >
                          {doc.situacao}
                        </span>
                        <span className="td-sub" style={{ fontVariantNumeric: 'tabular-nums' }}>
                          Emissão: {formatDateBr(doc.dataEmissao)}
                        </span>
                        {doc.prazo && (
                          <span className="td-sub" style={{ fontVariantNumeric: 'tabular-nums' }}>
                            Prazo: {formatDateBr(doc.prazo)}
                          </span>
                        )}
                      </td>

                      <td>
                        <div className="row-actions">
                          <button
                            type="button"
                            className="iconbtn"
                            onClick={() => setSelectedDoc(doc)}
                            title="Visualizar metadados e vínculos do documento"
                          >
                            Detalhes
                          </button>
                          <button
                            type="button"
                            className="iconbtn"
                            disabled={isBusy}
                            onClick={() => handleOpenOriginal(doc)}
                            title={`Abrir documento original no ${doc.origemSistema}`}
                          >
                            {isBusy ? '...' : 'Abrir original'}
                          </button>
                          {doc.suportaDownload !== false && (
                            <button
                              type="button"
                              className="iconbtn"
                              disabled={isBusy}
                              onClick={() => handleDownloadOriginal(doc)}
                              title={`Baixar documento original do ${doc.origemSistema}`}
                            >
                              Baixar
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <PaginationBar
            totalItems={filteredDocs.length}
            currentPage={safePage}
            pageSize={pageSize}
            onPageChange={setCurrentPage}
            onPageSizeChange={setPageSize}
          />
        </>
        )}
      </div>

      {/* Modal de Detalhe do Documento (Somente Consulta) */}
      {selectedDoc && (() => {
        const autorResolvido = resolveAuditActorDisplay(selectedDoc.autorId, {
          userRole,
          fallback: TEXT_NAO_REGISTRADO
        });
        const vinculoStatusLabel =
          selectedDoc.vinculoStatus === 'oficial'
            ? 'Vínculo oficial confirmado'
            : selectedDoc.vinculoStatus === 'pendente_revisao'
            ? 'Pendente de revisão'
            : selectedDoc.vinculoStatus === 'nao_vinculado'
            ? 'Não vinculado'
            : TEXT_NAO_REGISTRADO;

        return (
          <div
            className="modal-back"
            onClick={e => e.target === e.currentTarget && setSelectedDoc(null)}
          >
            <div className="modal" style={{ width: 'min(860px, 100%)', maxHeight: '92vh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
              <div className="modal-head">
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                  <span className={`badge ${ORIGEM_BADGE_CLASS[selectedDoc.origemSistema]}`}>
                    {selectedDoc.origemSistema}
                  </span>
                  <h3>{displayTextOrFallback(selectedDoc.titulo, TEXT_NAO_INFORMADO)}</h3>
                </div>
                <button
                  type="button"
                  className="modal-close"
                  onClick={() => setSelectedDoc(null)}
                  aria-label="Fechar detalhes"
                >
                  ✕
                </button>
              </div>

              <div className="modal-body" style={{ overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '12px' }}>
                <div className="notice slate">
                  <strong>Consulta de Metadados:</strong> O arquivo original permanece armazenado no
                  sistema <b>{selectedDoc.origemSistema}</b> (ID de origem:{' '}
                  <code>{displayTextOrFallback(selectedDoc.origemDocumentoId, TEXT_NAO_REGISTRADO)}</code>).
                </div>

                <DetailSection
                  title="Identificação e Vínculos do Documento"
                  subtitle="Todos os metadados cadastrais, técnicos e processuais associados"
                  tone="neutral"
                >
                  <DetailFieldGrid minColWidth={195}>
                    <DetailFieldItem label="ID no Catálogo Administra" value={selectedDoc.id} mono />
                    <DetailFieldItem label="Tipo de Documento" value={selectedDoc.tipoNome} subvalue={`Código: ${displayTextOrFallback(selectedDoc.tipoCodigo, TEXT_NAO_INFORMADO)}`} />
                    <DetailFieldItem label="Número do Documento" value={displayTextOrFallback(selectedDoc.numero, TEXT_NAO_INFORMADO)} mono />
                    <DetailFieldItem label="Situação" value={displayTextOrFallback(selectedDoc.situacao, TEXT_NAO_INFORMADO)} />
                    <DetailFieldItem label="Data de Emissão" value={formatDatePtBr(selectedDoc.dataEmissao, TEXT_NAO_INFORMADO)} tabularNums />
                    <DetailFieldItem label="Prazo" value={selectedDoc.prazo ? formatDatePtBr(selectedDoc.prazo, TEXT_NAO_INFORMADO) : TEXT_NAO_SE_APLICA} tabularNums />
                    <DetailFieldItem label="Processo Relacionado" value={displayTextOrFallback(selectedDoc.processo, TEXT_NAO_INFORMADO)} mono />
                    <DetailFieldItem label="Empreendedor" value={displayTextOrFallback(selectedDoc.empreendedorNome, TEXT_NAO_INFORMADO)} subvalue={selectedDoc.empreendedorId ? `ID: ${selectedDoc.empreendedorId}` : 'ID não vinculado'} />
                    <DetailFieldItem
                      label={userRole === 'Visualizador' ? 'CPF / CNPJ (mascarado)' : 'CPF / CNPJ'}
                      value={formatDocumentByPermission(selectedDoc.empreendedorCpfCnpj, userRole, TEXT_NAO_INFORMADO)}
                      mono
                    />
                    <DetailFieldItem label="Empreendimento" value={displayTextOrFallback(selectedDoc.empreendimentoNome, TEXT_NAO_INFORMADO)} subvalue={selectedDoc.empreendimentoId ? `ID: ${selectedDoc.empreendimentoId}` : undefined} />
                    <DetailFieldItem label="Barragem Relacionada" value={displayTextOrFallback(selectedDoc.barragemNome, TEXT_NAO_INFORMADO)} subvalue={selectedDoc.barragemId ? `ID: ${selectedDoc.barragemId}` : 'ID não vinculado'} />
                    <DetailFieldItem label="CAR / MT" value={displayTextOrFallback(selectedDoc.carMt, TEXT_NAO_INFORMADO)} mono />
                    <DetailFieldItem label="Município" value={displayTextOrFallback(selectedDoc.municipio, TEXT_NAO_INFORMADO)} />
                    <DetailFieldItem
                      label="Responsável Técnico (RT)"
                      value={displayTextOrFallback(selectedDoc.responsavelTecnicoNome, TEXT_NAO_INFORMADO)}
                      subvalue={selectedDoc.responsavelTecnicoId ? `ID: ${selectedDoc.responsavelTecnicoId}` : undefined}
                    />
                  </DetailFieldGrid>
                </DetailSection>

                <DetailSection
                  title="Origem, Elaboração e Envio"
                  subtitle="Metadados de autoria e geração no sistema de origem"
                  tone="origin"
                >
                  <DetailFieldGrid minColWidth={200}>
                    <DetailFieldItem label="Sistema de Origem" value={selectedDoc.origemSistema} />
                    <DetailFieldItem label="ID do Documento na Origem" value={displayTextOrFallback(selectedDoc.origemDocumentoId, TEXT_NAO_REGISTRADO)} mono />
                    <DetailFieldItem
                      label="Analista(s) / Elaborador(es)"
                      value={
                        selectedDoc.analistasElaboradores.length > 0
                          ? selectedDoc.analistasElaboradores.join(', ')
                          : TEXT_NAO_REGISTRADO
                      }
                    />
                    <DetailFieldItem
                      label="Identificador do Autor (Origem)"
                      value={autorResolvido.displayName}
                      subvalue={selectedDoc.autorId ? `ID: ${selectedDoc.autorId}` : undefined}
                    />
                    <DetailFieldItem label="Data/Hora de Criação na Origem" value={formatDateTimePtBr(selectedDoc.criadoEm, TEXT_NAO_REGISTRADO)} tabularNums />
                    <DetailFieldItem
                      label="Suporte a Download Direto"
                      value={selectedDoc.suportaDownload === false ? 'Somente visualização' : 'Sim (visualização e download)'}
                    />
                    <DetailFieldItem
                      label="Referência Segura na Origem"
                      value={displayTextOrFallback(selectedDoc.referenciaSeguraOrigem, TEXT_NAO_REGISTRADO)}
                      mono
                      fullWidth
                    />
                  </DetailFieldGrid>
                </DetailSection>

                <DetailSection
                  title="Vínculo, Sincronização e Conferência no Administra"
                  subtitle="Estado de recepção federada e conciliação na base central"
                  tone="admin"
                >
                  <DetailFieldGrid minColWidth={200}>
                    <DetailFieldItem label="Estado do Vínculo" value={vinculoStatusLabel} />
                    <DetailFieldItem
                      label="Estado de Sincronização"
                      value={displayTextOrFallback(selectedDoc.sincronizacaoEstado, 'Sincronizado')}
                    />
                    <DetailFieldItem
                      label="Última Sincronização no Administra"
                      value={formatDateTimePtBr(selectedDoc.sincronizadoEm, TEXT_NAO_REGISTRADO)}
                      tabularNums
                    />
                    <DetailFieldItem
                      label="Responsável pela Confirmação no Administra"
                      value={TEXT_NAO_REGISTRADO}
                      subvalue="Catálogo federado não persiste usuário/data de confirmação individual"
                    />
                    <DetailFieldItem
                      label="Observação do Vínculo"
                      value={displayTextOrFallback(selectedDoc.vinculoObservacao, TEXT_NAO_INFORMADO)}
                      fullWidth
                    />
                  </DetailFieldGrid>
                </DetailSection>
              </div>

            <div className="modal-foot">
              <button
                type="button"
                className="btn light"
                onClick={() => setSelectedDoc(null)}
              >
                Fechar
              </button>
              <button
                type="button"
                className="btn green"
                disabled={accessingDocId === selectedDoc.id}
                onClick={() => handleOpenOriginal(selectedDoc)}
              >
                Abrir original
              </button>
              {selectedDoc.suportaDownload !== false && (
                <button
                  type="button"
                  className="btn soft"
                  disabled={accessingDocId === selectedDoc.id}
                  onClick={() => handleDownloadOriginal(selectedDoc)}
                >
                  Baixar
                </button>
              )}
            </div>
          </div>
        </div>
        );
      })()}
    </div>
  );
};
