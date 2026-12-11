import React, { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { resolveDamEntrepreneur } from '../App';
import { MT_BORDER_COORDINATES, MT_OUTER_MASK_GEOJSON, MT_STATE_GEOJSON } from '../data/mtGeoFallback';
import { DocumentoCatalogoItem } from '../types/documentos';
import { carregarCatalogoDocumentos } from '../services/documentosService';
import {
  AdvancedFilterDrawer,
  AdvancedFilterField,
  AdvancedFilterToggleButton
} from './AdvancedFilterPanel';
import {
  collectDistinctValues,
  countActiveAdvancedFilters,
  matchesNumericRange,
  matchesTextField,
  normFilterText
} from '../utils/databaseAdvancedFilters';

import {
  evaluateBarragemVinculoStatus,
  evaluateDamCoordinates,
  normVinculoText,
  VinculoStatusInfo
} from '../utils/vinculoStatus';
import { ConferenciaDocumentosPanel } from './ConferenciaDocumentosModal';

export interface BarragensMinimapProps {
  barragens: any[];
  empreendedores?: any[];
  documentos?: DocumentoCatalogoItem[];
  onSelectDam?: (dam: any) => void;
  selectedDamId?: string;
}

export interface DamDocumentItem {
  id: string;
  tipo: 'Parecer de Classificação' | 'Notificação' | 'Ofício' | 'Relatório Técnico' | 'Relatório de Vistoria' | string;
  tipoCodigo: string;
  titulo: string;
  numero?: string;
  data: string;
  dataTimestamp: number;
  origemSistema: 'Classifica' | 'Notifica' | 'Fiscaliza' | 'SISB-MT' | 'SEMA-MT' | string;
  situacao: string;
  color: string;
  analistas?: string[];
  resumo?: string;
}

export interface ParsedDam {
  raw: any;
  id: string;
  lat: number;
  lon: number;
  nome: string;
  empreendedorNome: string;
  empreendedorId?: string;
  municipio: string;
  car: string;
  snisb: string;
  processo: string;
  situacao: string;
  vinculo: VinculoStatusInfo;
  documentos: DamDocumentItem[];
  analistas: string[];
}

export interface UnmappedDamEntry {
  raw: any;
  id: string;
  nome: string;
  municipio: string;
  car: string;
  snisb: string;
  empreendedorNome: string;
  vinculo: VinculoStatusInfo;
  coordenadasStatus: 'Coordenadas indisponíveis';
}

/**
 * Converte coordenadas em diversos formatos (decimais com ponto/vírgula, GMS, etc.)
 * e ajusta para o quadrante de Mato Grosso / Brasil (Sul/Oeste negativos).
 */
export function parseCoord(val?: string | number | null, isLongitude = false): number | null {
  if (val === undefined || val === null) return null;
  const s = String(val).trim();
  if (!s) return null;

  const cleanDot = s.replace(',', '.');
  const directNum = parseFloat(cleanDot);
  if (!isNaN(directNum) && /^[-+]?\d+(\.\d+)?$/.test(cleanDot)) {
    if (directNum > 0) {
      if (!isLongitude && directNum <= 35) return -directNum;
      if (isLongitude && directNum <= 85) return -directNum;
    }
    return directNum;
  }

  const gmsMatch = cleanDot.match(
    /([0-9]{1,3})[°\sºdD]+([0-9]{1,2})['\s’mM]+([0-9]{1,2}(?:\.[0-9]+)?)/i
  );
  if (gmsMatch) {
    const deg = parseFloat(gmsMatch[1]);
    const min = parseFloat(gmsMatch[2]);
    const sec = parseFloat(gmsMatch[3]);
    let dec = deg + min / 60 + sec / 3600;
    const isNegativeDir = /([SWO])/i.test(s);
    if (isNegativeDir || (!isLongitude && dec > 0 && dec <= 35) || (isLongitude && dec > 0 && dec <= 85)) {
      dec = -dec;
    }
    return dec;
  }

  const parts = cleanDot.split(/[\s°'"]+/).filter(Boolean);
  if (parts.length >= 3) {
    const deg = parseFloat(parts[0]);
    const min = parseFloat(parts[1]);
    const sec = parseFloat(parts[2]);
    if (!isNaN(deg) && !isNaN(min) && !isNaN(sec)) {
      let dec = Math.abs(deg) + min / 60 + sec / 3600;
      const isNegativeDir = /([SWO])/i.test(s) || deg < 0;
      if (isNegativeDir || (!isLongitude && dec > 0 && dec <= 35) || (isLongitude && dec > 0 && dec <= 85)) {
        dec = -dec;
      }
      return dec;
    }
  }

  return isNaN(directNum) ? null : directNum;
}

/**
 * Converte valor numérico decimal em formato GMS padronizado: xx° xx' xx,xx" S/W
 */
export function decimalToGMS(dec: number, isLongitude = false): string {
  const abs = Math.abs(dec);
  const d = Math.floor(abs);
  const m = Math.floor((abs - d) * 60);
  const s = ((abs - d - m / 60) * 3600).toFixed(2).replace('.', ',');
  const dir = isLongitude ? 'W' : 'S';
  return `${d}° ${String(m).padStart(2, '0')}' ${s.padStart(5, '0')}" ${dir}`;
}

/**
 * Aplica máscara em tempo real para coordenadas GMS enquanto o usuário digita:
 * xx° xx' xx,xx" S (ou W para longitude).
 */
export function formatGMSAutoMask(rawVal: string, isLongitude = false): string {
  if (!rawVal) return '';

  const clean = rawVal.trim();
  const dirDefault = isLongitude ? 'W' : 'S';

  // Se o usuário colou formato decimal puro com ponto/vírgula (ex: -15.5986)
  if (/^-?\d+([.,]\d+)?$/.test(clean) && (clean.includes('.') || clean.includes(','))) {
    const num = parseFloat(clean.replace(',', '.'));
    if (!isNaN(num)) {
      return decimalToGMS(num, isLongitude);
    }
  }

  // Extrai somente números digitados
  const digits = clean.replace(/[^0-9]/g, '');
  if (!digits) return '';

  const maxDegDigits = isLongitude ? 3 : 2;
  const degDigits = digits.length > (maxDegDigits + 4) ? maxDegDigits : (digits.length >= 2 ? 2 : digits.length);

  const deg = digits.slice(0, degDigits);
  if (digits.length <= degDigits) {
    return `${deg}°`;
  }

  const min = digits.slice(degDigits, degDigits + 2);
  if (digits.length <= degDigits + 2) {
    return `${deg}° ${min}'`;
  }

  const sec = digits.slice(degDigits + 2, degDigits + 4);
  if (digits.length <= degDigits + 4) {
    return `${deg}° ${min}' ${sec}" ${dirDefault}`;
  }

  // Decimais dos segundos
  const secDec = digits.slice(degDigits + 4, degDigits + 6);
  return `${deg}° ${min}' ${sec},${secDec}" ${dirDefault}`;
}

const TILE_SERVERS = {
  satellite: {
    name: 'Satélite',
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    attribution: '&copy; Esri World Imagery'
  },
  streets: {
    name: 'Ruas / Vetor',
    url: 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
    attribution: '&copy; OpenStreetMap'
  },
  topo: {
    name: 'Topográfico',
    url: 'https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png',
    attribution: '&copy; OpenTopoMap'
  }
};

function formatDateBr(iso?: string): string {
  if (!iso) return '—';
  const clean = String(iso).slice(0, 10);
  const parts = clean.split('-');
  if (parts.length !== 3) return iso;
  return `${parts[2]}/${parts[1]}/${parts[0]}`;
}

function getTipoColor(tipo: string): string {
  const t = tipo.toLowerCase();
  if (t.includes('parecer')) return '#0284c7'; // Azul
  if (t.includes('notifica')) return '#d97706'; // Âmbar
  if (t.includes('ofício') || t.includes('oficio')) return '#8b5cf6'; // Roxo
  if (t.includes('vistoria')) return '#059669'; // Verde
  return '#64748b'; // Cinza neutro
}

export const MINIMAP_SISTEMAS_DEFAULT = {
  sisb: true,
  classifica: false,
  notifica: false,
  fiscaliza: false
};

const SISTEMAS_DEFAULT = MINIMAP_SISTEMAS_DEFAULT;

/**
 * Calcula distância euclidiana aproximada em km entre dois pontos geográficos
 */
function calculateDistanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371; // Raio da Terra em km
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

/**
 * Identifica e consolida os documentos vinculados a uma barragem usando
 * exclusivamente identificadores estáveis (`barragemId` ou `processo`).
 * NUNCA gera documentos sintéticos nem infere vínculo oficial apenas por nome ou CAR.
 */
export function resolveDamDocuments(
  dam: any,
  catalogoDocs: DocumentoCatalogoItem[] = []
): DamDocumentItem[] {
  const docs: DamDocumentItem[] = [];
  const damIdStr = String(dam?.id || '').trim();
  const damProcStr = normVinculoText(dam?.processo || dam?.processNumber || '');

  // 1. Busca no catálogo central somente por ID estável da barragem ou processo confirmado
  for (const c of catalogoDocs) {
    const matchId = Boolean(damIdStr && c.barragemId && String(c.barragemId).trim() === damIdStr);
    const matchProc = Boolean(
      damProcStr && c.processo && normVinculoText(c.processo) === damProcStr
    );

    if (matchId || matchProc) {
      const ts = Date.parse(c.dataEmissao || c.criadoEm || '') || 0;
      docs.push({
        id: c.id,
        tipo: c.tipoNome || 'Documento',
        tipoCodigo: c.tipoCodigo || 'OUTRO',
        titulo: c.titulo,
        numero: c.numero,
        data: c.dataEmissao,
        dataTimestamp: ts,
        origemSistema: c.origemSistema,
        situacao: c.situacao || 'Emitido',
        color: getTipoColor(c.tipoNome || ''),
        analistas: c.analistasElaboradores || [],
        resumo: c.analistasElaboradores?.length
          ? `Elaborado por: ${c.analistasElaboradores.join(', ')}`
          : undefined
      });
    }
  }

  // 2. Extrai documentos reais registrados no objeto da barragem (quando existirem)
  if (Array.isArray(dam?.documentos)) {
    for (const d of dam.documentos) {
      if (!d) continue;
      const tipo = d.tipo || d.tipoNome || 'Documento';
      const ts = Date.parse(d.data || d.dataEmissao || '') || 0;
      docs.push({
        id: String(d.id || `doc_${damIdStr || 'dam'}_${docs.length}`),
        tipo,
        tipoCodigo: d.tipoCodigo || 'OUTRO',
        titulo: d.titulo || `${tipo} da Barragem`,
        numero: d.numero,
        data: d.data || d.dataEmissao || '—',
        dataTimestamp: ts,
        origemSistema: d.origem || d.origemSistema || 'SISB-MT',
        situacao: d.situacao || 'Emitido',
        color: getTipoColor(tipo),
        analistas: d.analistas || (d.analista ? [String(d.analista)] : [])
      });
    }
  }

  if (dam?.parecerClassificacao || dam?.parecer) {
    const num =
      dam.parecerNumero ||
      (typeof dam.parecer === 'string' && dam.parecer.length < 30 ? dam.parecer : undefined);
    const ts = Date.parse(dam.dataParecer || dam.updatedAt || '') || 0;
    docs.push({
      id: `parecer_${damIdStr}`,
      tipo: 'Parecer de Classificação',
      tipoCodigo: 'PARECER_CLASSIFICACAO',
      titulo: 'Parecer de Classificação - DPA/CRI',
      numero: num,
      data: dam.dataParecer || '—',
      dataTimestamp: ts,
      origemSistema: 'Classifica',
      situacao: 'Vigente',
      color: getTipoColor('Parecer de Classificação'),
      analistas: []
    });
  }

  if (dam?.notificacao || dam?.notificacaoNumero) {
    const num =
      dam.notificacaoNumero ||
      (typeof dam.notificacao === 'string' && dam.notificacao.length < 30 ? dam.notificacao : undefined);
    const ts = Date.parse(dam.dataNotificacao || dam.updatedAt || '') || 0;
    docs.push({
      id: `notif_${damIdStr}`,
      tipo: 'Notificação',
      tipoCodigo: 'NOTIFICACAO',
      titulo: 'Notificação de Regularização de Segurança',
      numero: num,
      data: dam.dataNotificacao || '—',
      dataTimestamp: ts,
      origemSistema: 'Notifica',
      situacao: 'Emitido',
      color: getTipoColor('Notificação'),
      analistas: []
    });
  }

  if (dam?.oficio || dam?.oficioNumero) {
    const num =
      dam.oficioNumero ||
      (typeof dam.oficio === 'string' && dam.oficio.length < 30 ? dam.oficio : undefined);
    const ts = Date.parse(dam.dataOficio || dam.updatedAt || '') || 0;
    docs.push({
      id: `oficio_${damIdStr}`,
      tipo: 'Ofício',
      tipoCodigo: 'OFICIO',
      titulo: 'Ofício de Convocação e Instrução Cadastral',
      numero: num,
      data: dam.dataOficio || '—',
      dataTimestamp: ts,
      origemSistema: 'Fiscaliza',
      situacao: 'Emitido',
      color: getTipoColor('Ofício'),
      analistas: []
    });
  }

  // Ordenação: do mais recente ao mais antigo
  return docs.sort((a, b) => b.dataTimestamp - a.dataTimestamp);
}

export const BarragensMinimap: React.FC<BarragensMinimapProps> = ({
  barragens,
  empreendedores = [],
  documentos: propDocumentos,
  onSelectDam,
  selectedDamId
}) => {
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const selectedPanelRef = useRef<HTMLDivElement | null>(null);
  const mapInstanceRef = useRef<L.Map | null>(null);
  const markersLayerRef = useRef<L.LayerGroup | null>(null);
  const baseTileLayerRef = useRef<L.TileLayer | null>(null);
  const outerMaskLayerRef = useRef<L.GeoJSON | null>(null);
  const stateBorderLayerRef = useRef<L.GeoJSON | null>(null);
  const municipalLayerRef = useRef<L.GeoJSON | null>(null);
  const searchPinMarkerRef = useRef<L.Marker | null>(null);
  const isRebuildingLayersRef = useRef<boolean>(false);
  const lastOpenedPopupDamIdRef = useRef<string | null>(null);

  // Inicie o mapa sempre na camada de "satélite"
  const [activeLayer, setActiveLayer] = useState<'satellite' | 'streets' | 'topo'>('satellite');
  const [selectedDam, setSelectedDam] = useState<ParsedDam | null>(null);
  const [isExpanded, setIsExpanded] = useState<boolean>(true);
  const [mapZoom, setMapZoom] = useState<number>(6);
  const [catalogoDocs, setCatalogoDocs] = useState<DocumentoCatalogoItem[]>(propDocumentos || []);
  const [externalCatalogLoaded, setExternalCatalogLoaded] = useState<boolean>(
    Boolean(propDocumentos && propDocumentos.length > 0)
  );
  const [externalCatalogLoading, setExternalCatalogLoading] = useState<boolean>(false);
  const [externalCatalogError, setExternalCatalogError] = useState<string | null>(null);
  const [showMunicipalities, setShowMunicipalities] = useState<boolean>(true);
  const [showOuterMask, setShowOuterMask] = useState<boolean>(true);
  const [showUnmappedDrawer, setShowUnmappedDrawer] = useState<boolean>(false);

  // ============================================================================
  // ESTADOS DOS FILTROS E PESQUISA POR COORDENADAS GMS
  // ============================================================================
  const [inputLat, setInputLat] = useState<string>('');
  const [inputLong, setInputLong] = useState<string>('');
  const [coordSearchFeedback, setCoordSearchFeedback] = useState<string | null>(null);

  // Camadas externas (Classifica, Notifica, Fiscaliza) iniciam DESMARCADAS por padrão
  // e só consultam dados externos sob demanda quando selecionadas.
  const [activeSystems, setActiveSystems] = useState(MINIMAP_SISTEMAS_DEFAULT);

  // Filtros de pesquisa por analista, por município, por empreendedor, por nome
  const [searchNome, setSearchNome] = useState<string>('');
  const [filterMunicipio, setFilterMunicipio] = useState<string>('TODOS');
  const [filterEmpreendedor, setFilterEmpreendedor] = useState<string>('TODOS');
  const [filterAnalista, setFilterAnalista] = useState<string>('TODOS');

  const EMPTY_MINIMAP_ADV = {
    car: '',
    processo: '',
    snisb: '',
    cursoAgua: '',
    danoPotencial: 'Todos',
    categoriaRisco: 'Todos',
    situacao: 'Todas',
    alturaMin: '',
    alturaMax: '',
    volumeMin: '',
    volumeMax: '',
    tipoDocumento: 'Todos',
    observacoes: ''
  };
  const [showAdvFilters, setShowAdvFilters] = useState<boolean>(false);
  const [advFilters, setAdvFilters] = useState(EMPTY_MINIMAP_ADV);

  useEffect(() => {
    if (propDocumentos && propDocumentos.length > 0) {
      setCatalogoDocs(propDocumentos);
      setExternalCatalogLoaded(true);
    }
  }, [propDocumentos]);

  const anyExternalSystemEnabled = Boolean(
    activeSystems.classifica || activeSystems.notifica || activeSystems.fiscaliza
  );

  // Carregamento sob demanda de sistemas externos apenas quando alguma camada externa for marcada
  useEffect(() => {
    if (!anyExternalSystemEnabled || externalCatalogLoaded || externalCatalogLoading) {
      return;
    }
    if (propDocumentos && propDocumentos.length > 0) return;

    let isMounted = true;
    setExternalCatalogLoading(true);
    setExternalCatalogError(null);

    carregarCatalogoDocumentos({ empreendedores, barragens, rts: [] })
      .then(res => {
        if (!isMounted) return;
        setCatalogoDocs(res.documentos || []);
        setExternalCatalogLoaded(true);
        const failed = (res.origensStatus || []).filter(s => !s.conectado && s.erro);
        if (failed.length > 0 && (!res.documentos || res.documentos.length === 0)) {
          setExternalCatalogError(
            'Camadas externas aguardando configuração de integração no servidor; nenhum documento externo disponível.'
          );
        }
      })
      .catch(() => {
        if (isMounted) {
          setExternalCatalogError('Não foi possível consultar o catálogo externo sob demanda.');
        }
      })
      .finally(() => {
        if (isMounted) setExternalCatalogLoading(false);
      });

    return () => {
      isMounted = false;
    };
  }, [
    anyExternalSystemEnabled,
    externalCatalogLoaded,
    externalCatalogLoading,
    propDocumentos,
    empreendedores,
    barragens
  ]);

  // Lista única de analistas reais, municípios e empreendedores para os dropdowns
  const { allMunicipios, allEmpreendedores, allAnalistas } = useMemo(() => {
    const munSet = new Set<string>();
    const empSet = new Set<string>();
    const anaSet = new Set<string>();

    for (const b of barragens) {
      if (b.municipio) munSet.add(String(b.municipio).trim());
      if (b.municipality) munSet.add(String(b.municipality).trim());
      const vinculo = evaluateBarragemVinculoStatus(b, empreendedores);
      if (vinculo.officialEmpreendedorNome) {
        empSet.add(vinculo.officialEmpreendedorNome);
      }
    }

    for (const e of empreendedores) {
      if (e.nome) empSet.add(String(e.nome).trim());
      if (e.name) empSet.add(String(e.name).trim());
    }

    for (const d of catalogoDocs) {
      if (Array.isArray(d.analistasElaboradores)) {
        d.analistasElaboradores.forEach(a => a && anaSet.add(String(a).trim()));
      }
      if (d.responsavelTecnicoNome) anaSet.add(String(d.responsavelTecnicoNome).trim());
    }

    return {
      allMunicipios: Array.from(munSet).sort((a, b) => a.localeCompare(b, 'pt-BR')),
      allEmpreendedores: Array.from(empSet).sort((a, b) => a.localeCompare(b, 'pt-BR')),
      allAnalistas: Array.from(anaSet).sort((a, b) => a.localeCompare(b, 'pt-BR'))
    };
  }, [barragens, empreendedores, catalogoDocs]);

  // Classifica barragens em mapeadas (com coordenadas válidas) e com coordenadas indisponíveis
  const { mappedDams, unmappedDams, unmappedCount } = useMemo(() => {
    const mapped: ParsedDam[] = [];
    const unmappedList: UnmappedDamEntry[] = [];

    for (const b of barragens) {
      const coords = evaluateDamCoordinates(b);
      const vinculo = evaluateBarragemVinculoStatus(b, empreendedores);
      const empFallback = resolveDamEntrepreneur(b.empreendedor || b.entrepreneurId, empreendedores);
      const empNome =
        vinculo.officialEmpreendedorNome ||
        (empFallback.displayName !== '—' ? empFallback.displayName : b.entrepreneurName || '—');

      if (coords.available && coords.lat !== null && coords.lon !== null) {
        const damDocs = resolveDamDocuments(b, catalogoDocs);
        const analistasDam = Array.from(
          new Set(damDocs.flatMap(d => d.analistas || []))
        );

        mapped.push({
          raw: b,
          id: String(b.id || `${coords.lat}_${coords.lon}`),
          lat: coords.lat,
          lon: coords.lon,
          nome: b.nome || b.name || 'Barragem sem identificação',
          empreendedorNome: empNome,
          empreendedorId: vinculo.officialEmpreendedorId,
          municipio: b.municipio || b.municipality || 'Mato Grosso',
          car: b.car || b.codeSnisb || '—',
          snisb: String(b.snisb || b.codeSnisb || '—'),
          processo: b.processo || b.processNumber || '—',
          situacao: b.situacao || (b.alertLevel ? `Alerta: ${b.alertLevel}` : 'Ativa'),
          vinculo,
          documentos: damDocs,
          analistas: analistasDam
        });
      } else {
        unmappedList.push({
          raw: b,
          id: String(b.id || b.nome || Math.random()),
          nome: b.nome || b.name || 'Barragem sem identificação',
          municipio: b.municipio || b.municipality || 'Não informado',
          car: b.car || '—',
          snisb: String(b.snisb || b.codeSnisb || '—'),
          empreendedorNome: empNome,
          vinculo,
          coordenadasStatus: 'Coordenadas indisponíveis'
        });
      }
    }

    mapped.sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR', { sensitivity: 'base' }));
    unmappedList.sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR', { sensitivity: 'base' }));

    return { mappedDams: mapped, unmappedDams: unmappedList, unmappedCount: unmappedList.length };
  }, [barragens, empreendedores, catalogoDocs]);

  const advActiveCount = useMemo(
    () => countActiveAdvancedFilters(advFilters, EMPTY_MINIMAP_ADV),
    [advFilters]
  );

  const minimapSituacoes = useMemo(
    () =>
      collectDistinctValues(
        [{ situacao: 'Ativa' }, { situacao: 'Inativa' }, { situacao: 'Aguardando confirmação' }, ...barragens],
        r => r.situacao
      ),
    [barragens]
  );

  // Aplica filtros de pesquisa: por analista, por município, por empreendedor, por nome, avançados e sistemas ativos
  const filteredMappedDams = useMemo(() => {
    return mappedDams.filter(dam => {
      // 1. Filtro por Nome da Barragem
      if (searchNome.trim()) {
        const q = searchNome.toLowerCase().trim();
        const matchesNome =
          dam.nome.toLowerCase().includes(q) ||
          dam.car.toLowerCase().includes(q) ||
          dam.processo.toLowerCase().includes(q);
        if (!matchesNome) return false;
      }

      // 2. Filtro por Município
      if (filterMunicipio !== 'TODOS') {
        if (dam.municipio.toLowerCase().trim() !== filterMunicipio.toLowerCase().trim()) {
          return false;
        }
      }

      // 3. Filtro por Empreendedor
      if (filterEmpreendedor !== 'TODOS') {
        if (dam.empreendedorNome.toLowerCase().trim() !== filterEmpreendedor.toLowerCase().trim()) {
          return false;
        }
      }

      // 4. Filtro por Analista
      if (filterAnalista !== 'TODOS') {
        const hasAnalista = dam.analistas.some(
          a => a.toLowerCase().trim() === filterAnalista.toLowerCase().trim()
        );
        if (!hasAnalista) return false;
      }

      // 4b. Filtros da Pesquisa Avançada
      const raw = dam.raw || {};
      if (!matchesTextField(raw.car || dam.car, advFilters.car)) return false;
      if (!matchesTextField(raw.processo || dam.processo, advFilters.processo)) return false;
      if (!matchesTextField(raw.snisb || raw.codeSnisb, advFilters.snisb)) return false;
      if (!matchesTextField(raw.cursoAgua || raw.river, advFilters.cursoAgua)) return false;
      if (!matchesTextField(raw.observacoes || raw.notes, advFilters.observacoes)) return false;

      const dpaVal = String(raw.danoPotencial ?? raw.dpa ?? '').trim();
      if (advFilters.danoPotencial !== 'Todos') {
        if (advFilters.danoPotencial === 'nao_informado') {
          if (dpaVal && normFilterText(dpaVal) !== 'nao classificada') return false;
        } else if (normFilterText(dpaVal) !== normFilterText(advFilters.danoPotencial)) {
          return false;
        }
      }

      const criVal = String(raw.categoriaRisco ?? raw.cri ?? '').trim();
      if (advFilters.categoriaRisco !== 'Todos') {
        if (advFilters.categoriaRisco === 'nao_informado') {
          if (criVal && normFilterText(criVal) !== 'nao classificada') return false;
        } else if (normFilterText(criVal) !== normFilterText(advFilters.categoriaRisco)) {
          return false;
        }
      }

      if (
        advFilters.situacao !== 'Todas' &&
        normFilterText(dam.situacao) !== normFilterText(advFilters.situacao)
      ) {
        return false;
      }

      if (!matchesNumericRange(raw.altura ?? raw.height, advFilters.alturaMin, advFilters.alturaMax)) {
        return false;
      }
      if (
        !matchesNumericRange(
          raw.volume ?? raw.reservoirVolume,
          advFilters.volumeMin,
          advFilters.volumeMax
        )
      ) {
        return false;
      }

      if (advFilters.tipoDocumento !== 'Todos') {
        const hasDocType = dam.documentos.some(
          d =>
            normFilterText(d.tipo).includes(normFilterText(advFilters.tipoDocumento)) ||
            normFilterText(d.tipoCodigo) === normFilterText(advFilters.tipoDocumento)
        );
        if (!hasDocType) return false;
      }

      // 5. Filtro por Sistemas Ativos (SISB-MT, Classifica, Notifica, Fiscaliza)
      // Se todos desativados, oculta tudo; caso contrário, verifica se a estrutura tem correspondência
      const activeOrigens: string[] = [];
      if (activeSystems.classifica) activeOrigens.push('classifica');
      if (activeSystems.notifica) activeOrigens.push('notifica');
      if (activeSystems.fiscaliza) activeOrigens.push('fiscaliza');
      if (activeSystems.sisb) activeOrigens.push('sisb-mt', 'sema-mt', 'sisbam');

      // Se SISB-MT estiver ativo, mantém cadastros básicos de barragem
      if (activeSystems.sisb) return true;

      // Se SISB-MT estiver desativado, exibe apenas se tiver documentos de sistemas ativos
      const hasDocFromActiveSystem = dam.documentos.some(d =>
        activeOrigens.includes((d.origemSistema || '').toLowerCase())
      );
      return hasDocFromActiveSystem;
    });
  }, [mappedDams, searchNome, filterMunicipio, filterEmpreendedor, filterAnalista, activeSystems, advFilters]);

  const handleCloseSelectedDam = () => {
    setSelectedDam(null);
    lastOpenedPopupDamIdRef.current = null;
    mapInstanceRef.current?.closePopup();
  };

  // Sincroniza seleção externa via selectedDamId
  useEffect(() => {
    if (selectedDamId) {
      const match = mappedDams.find(d => String(d.raw.id) === String(selectedDamId));
      if (match) setSelectedDam(match);
    }
  }, [selectedDamId, mappedDams]);

  // Fecha o quadro de informações apenas ao clicar fora do mapa/quadro ou pressionar Escape
  useEffect(() => {
    if (!selectedDam) return;

    const handleDocumentClick = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target) return;

      if (selectedPanelRef.current?.contains(target)) return;
      if (target.closest('.leaflet-popup')) return;
      if (mapContainerRef.current?.contains(target)) return;

      handleCloseSelectedDam();
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        handleCloseSelectedDam();
      }
    };

    document.addEventListener('click', handleDocumentClick);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('click', handleDocumentClick);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [selectedDam]);

  // Inicializa mapa Leaflet sempre na camada de Satélite
  useEffect(() => {
    if (!mapContainerRef.current) return;

    if (!mapInstanceRef.current) {
      const map = L.map(mapContainerRef.current, {
        center: [-12.68, -55.9],
        zoom: 6,
        minZoom: 4,
        maxZoom: 18,
        scrollWheelZoom: true,
        preferCanvas: true
      });

      map.on('zoomend', () => {
        setMapZoom(Math.round(map.getZoom()));
      });

      map.on('click', () => {
        handleCloseSelectedDam();
      });

      // 1. Camada Base: Sempre Satélite por padrão
      const tileConfig = TILE_SERVERS['satellite'];
      const baseLayer = L.tileLayer(tileConfig.url, {
        attribution: tileConfig.attribution,
        maxZoom: 18
      }).addTo(map);
      baseTileLayerRef.current = baseLayer;

      // 2. Máscara Externa: Escurece suavemente tudo fora de Mato Grosso
      const maskLayer = L.geoJSON(MT_OUTER_MASK_GEOJSON as any, {
        style: {
          fillColor: '#020617',
          fillOpacity: 0.48,
          stroke: false
        },
        interactive: false
      }).addTo(map);
      outerMaskLayerRef.current = maskLayer;

      // 3. Limite Estadual de Mato Grosso do IBGE em traço limpo
      const stateLayer = L.geoJSON(MT_STATE_GEOJSON as any, {
        style: {
          color: '#38bdf8',
          weight: 1.5,
          opacity: 0.72,
          fillColor: 'transparent',
          fillOpacity: 0
        },
        interactive: false
      }).addTo(map);
      stateBorderLayerRef.current = stateLayer;

      // 4. Grupo de Limites Municipais de Mato Grosso (linhas finas e discretas)
      const munGroup = L.geoJSON(null, {
        style: {
          color: '#e2e8f0',
          weight: 0.75,
          opacity: 0.24,
          fillColor: 'transparent',
          fillOpacity: 0
        },
        onEachFeature: (feature, layer) => {
          const munNome =
            feature.properties?.name ||
            feature.properties?.NM_MUNICIP ||
            feature.properties?.NOME ||
            feature.properties?.id;
          if (munNome) {
            layer.bindTooltip(
              `<div style="font-family: 'Plus Jakarta Sans', Inter, system-ui, sans-serif; font-size: 12px; font-weight: 700; color: #0f172a; padding: 3px 6px;">${munNome}</div>`,
              { sticky: true, opacity: 0.94, className: 'minimap-clean-tooltip' }
            );
          }
          layer.on('mouseover', () => {
            (layer as L.Path).setStyle({ weight: 1.25, opacity: 0.58 });
          });
          layer.on('mouseout', () => {
            (layer as L.Path).setStyle({ weight: 0.75, opacity: 0.24 });
          });
        }
      }).addTo(map);
      municipalLayerRef.current = munGroup;

      fetch('/data/geojs-51-mun.json')
        .then(res => res.json())
        .then(data => {
          if (municipalLayerRef.current && data) {
            municipalLayerRef.current.addData(data);
          }
        })
        .catch(() => {});

      // 5. Camada de Marcadores das Barragens
      const markersGroup = L.layerGroup().addTo(map);
      markersLayerRef.current = markersGroup;

      mapInstanceRef.current = map;
    }

    return () => {
      if (mapInstanceRef.current) {
        mapInstanceRef.current.remove();
        mapInstanceRef.current = null;
        markersLayerRef.current = null;
        baseTileLayerRef.current = null;
        outerMaskLayerRef.current = null;
        stateBorderLayerRef.current = null;
        municipalLayerRef.current = null;
        searchPinMarkerRef.current = null;
      }
    };
  }, []);

  // Alterna visibilidade da máscara externa
  useEffect(() => {
    const map = mapInstanceRef.current;
    const mask = outerMaskLayerRef.current;
    if (!map || !mask) return;

    if (showOuterMask) {
      if (!map.hasLayer(mask)) map.addLayer(mask);
    } else {
      if (map.hasLayer(mask)) map.removeLayer(mask);
    }
  }, [showOuterMask]);

  // Alterna visibilidade dos limites municipais
  useEffect(() => {
    const map = mapInstanceRef.current;
    const mun = municipalLayerRef.current;
    if (!map || !mun) return;

    if (showMunicipalities) {
      if (!map.hasLayer(mun)) map.addLayer(mun);
    } else {
      if (map.hasLayer(mun)) map.removeLayer(mun);
    }
  }, [showMunicipalities]);

  // Atualiza camada base (Ruas, Satélite, Topo) mantendo sobreposições acima
  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!map) return;

    if (baseTileLayerRef.current) {
      map.removeLayer(baseTileLayerRef.current);
    }

    const tileConfig = TILE_SERVERS[activeLayer];
    const newLayer = L.tileLayer(tileConfig.url, {
      attribution: tileConfig.attribution,
      maxZoom: 18
    }).addTo(map);

    baseTileLayerRef.current = newLayer;

    if (outerMaskLayerRef.current && map.hasLayer(outerMaskLayerRef.current)) {
      outerMaskLayerRef.current.bringToFront();
    }
    if (municipalLayerRef.current && map.hasLayer(municipalLayerRef.current)) {
      municipalLayerRef.current.bringToFront();
    }
    if (stateBorderLayerRef.current && map.hasLayer(stateBorderLayerRef.current)) {
      stateBorderLayerRef.current.bringToFront();
    }
    if (markersLayerRef.current) {
      markersLayerRef.current.eachLayer(l => {
        if ((l as any).bringToFront) (l as any).bringToFront();
      });
    }
  }, [activeLayer]);

  // Atualiza marcadores numerados das barragens no mapa em sincronia com a lista hierárquica
  useEffect(() => {
    const map = mapInstanceRef.current;
    const group = markersLayerRef.current;
    if (!map || !group) return;

    isRebuildingLayersRef.current = true;
    group.clearLayers();

    const markerSize = mapZoom <= 6 ? 22 : mapZoom <= 8 ? 25 : 28;
    const bounds = L.latLngBounds([]);
    const selectedMarkers: L.Marker[] = [];

    filteredMappedDams.forEach((dam, idx) => {
      const orderNumber = idx + 1;
      const damIdKey = String(dam.raw.id ?? `${dam.lat}_${dam.lon}`);
      const isSelected =
        (selectedDam && String(selectedDam.raw.id ?? `${selectedDam.lat}_${selectedDam.lon}`) === damIdKey) ||
        (selectedDamId !== undefined && String(selectedDamId) === String(dam.raw.id));
      const color =
        dam.situacao === 'Ativa'
          ? '#059669'
          : dam.situacao === 'Inativa'
          ? '#64748b'
          : '#d97706';

      const size = isSelected ? markerSize + 6 : markerSize;
      const iconHtml = `
        <div style="
          width:${size}px;
          height:${size}px;
          border-radius:999px;
          background:${color};
          color:#ffffff;
          border:${isSelected ? '3px solid #0f172a' : '2px solid #ffffff'};
          box-shadow:${isSelected ? '0 0 0 3px rgba(16,185,129,0.35), 0 4px 12px rgba(15,23,42,0.4)' : '0 2px 6px rgba(15,23,42,0.35)'};
          display:flex;
          align-items:center;
          justify-content:center;
          font-family:'Plus Jakarta Sans', Inter, system-ui, sans-serif;
          font-size:${isSelected ? 12.5 : 11.5}px;
          font-weight:800;
          line-height:1;
        ">${orderNumber}</div>
      `;

      const numberedIcon = L.divIcon({
        className: 'minimap-numbered-marker',
        html: iconHtml,
        iconSize: [size, size],
        iconAnchor: [size / 2, size / 2]
      });

      const marker = L.marker([dam.lat, dam.lon], {
        icon: numberedIcon,
        zIndexOffset: isSelected ? 900 : 100
      });

      // Filtra documentos pelos sistemas ativos
      const visibleDocs = dam.documentos.filter(d => {
        const orig = (d.origemSistema || '').toLowerCase();
        if (orig.includes('classifica') && !activeSystems.classifica) return false;
        if (orig.includes('notifica') && !activeSystems.notifica) return false;
        if (orig.includes('fiscaliza') && !activeSystems.fiscaliza) return false;
        if ((orig.includes('sisb') || orig.includes('sema')) && !activeSystems.sisb) return false;
        return true;
      });

      const docsListHtml =
        visibleDocs.length > 0
          ? visibleDocs
              .slice(0, 4)
              .map(
                d => `
                <div style="margin-top: 5px; padding: 5px 8px; background: rgba(15, 23, 42, 0.04); border-left: 3px solid ${d.color}; border-radius: 4px;">
                  <div style="display: flex; align-items: baseline; justify-content: space-between; gap: 6px;">
                    <strong style="color: ${d.color}; font-size: 12.5px;">${d.tipo}</strong>
                    <span style="color: #475569; font-size: 12px;">${formatDateBr(d.data)}</span>
                  </div>
                  <div style="color: #1e293b; font-size: 12.5px; font-weight: 600;">
                    ${d.numero ? `nº ${d.numero}` : d.titulo}
                  </div>
                  <div style="display: flex; align-items: center; gap: 4px; font-size: 12px; color: #475569; margin-top: 3px;">
                    <span style="background: #e2e8f0; padding: 1px 5px; border-radius: 3px; font-weight: 700; color: #0f172a;">${d.origemSistema}</span>
                    <span>• ${d.situacao}</span>
                  </div>
                </div>
              `
              )
              .join('')
          : '<div style="font-size: 12px; color: #475569; font-style: italic; margin-top: 4px;">Nenhum documento carregado para as camadas ativas</div>';

      const infoCardHtml = `
        <div style="font-family: 'Plus Jakarta Sans', Inter, system-ui, sans-serif; font-size: 12.5px; padding: 3px 4px; line-height: 1.4; max-width: 300px;">
          <strong style="color: #0f172a; font-size: 13.5px; display: block; border-bottom: 1px solid #e2e8f0; padding-bottom: 4px; margin-bottom: 5px; padding-right: 16px;">
            #${orderNumber} · ${dam.nome}
          </strong>
          <span style="color: #334155; display: block;">${dam.municipio} / MT</span>
          <span style="color: #475569; font-size: 12px; display: block;">Empreendedor: <b style="color: #0f172a;">${dam.empreendedorNome}</b></span>
          <span style="color: #475569; font-size: 12px; display: block;">Vínculo: <b style="color: #0f172a;">${dam.vinculo.shortLabel}</b></span>
          <span style="color: #475569; font-size: 12px; display: block;">GMS: <code>${decimalToGMS(dam.lat, false)} · ${decimalToGMS(dam.lon, true)}</code></span>
          <div style="margin-top: 7px; border-top: 1px dashed #cbd5e1; padding-top: 6px;">
            <span style="font-weight: 800; font-size: 12px; color: #0284c7; display: block; margin-bottom: 3px;">
              Documentos (${visibleDocs.length})
            </span>
            ${docsListHtml}
          </div>
        </div>
      `;

      marker.bindPopup(infoCardHtml, {
        closeButton: true,
        autoClose: true,
        closeOnClick: false,
        autoPan: false,
        maxWidth: 320,
        minWidth: 240,
        offset: [0, -(size / 2 + 2)],
        className: 'minimap-clean-popup'
      });

      if (!isSelected) {
        marker.bindTooltip(infoCardHtml, {
          direction: 'top',
          offset: [0, -(size / 2 + 4)],
          opacity: 0.98,
          className: 'minimap-clean-tooltip'
        });
      }

      marker.on('popupopen', () => {
        marker.closeTooltip();
      });

      marker.on('popupclose', () => {
        if (!isRebuildingLayersRef.current) {
          setSelectedDam(curr => {
            if (!curr) return null;
            const currKey = String(curr.raw.id ?? `${curr.lat}_${curr.lon}`);
            return currKey === damIdKey ? null : curr;
          });
          if (lastOpenedPopupDamIdRef.current === damIdKey) {
            lastOpenedPopupDamIdRef.current = null;
          }
        }
      });

      marker.on('click', e => {
        L.DomEvent.stopPropagation(e);
        lastOpenedPopupDamIdRef.current = damIdKey;
        setSelectedDam(dam);
        map.panTo([dam.lat, dam.lon], { animate: true });
      });

      marker.addTo(group);
      if (isSelected) {
        selectedMarkers.push(marker);
      }
      bounds.extend([dam.lat, dam.lon]);
    });

    selectedMarkers.forEach(m => {
      m.openPopup();
    });
    isRebuildingLayersRef.current = false;
  }, [filteredMappedDams, selectedDam?.raw.id, selectedDamId, activeSystems, mapZoom]);

  // Ajusta o enquadramento apenas quando mudam os filtros ou a lista de barragens
  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!map) return;

    if (filteredMappedDams.length > 0 && !searchPinMarkerRef.current) {
      const bounds = L.latLngBounds(filteredMappedDams.map(d => [d.lat, d.lon]));
      map.fitBounds(bounds, { padding: [36, 36], maxZoom: 12 });
    } else if (filteredMappedDams.length === 0 && !searchPinMarkerRef.current) {
      map.setView([-12.68, -55.9], 6);
    }
  }, [filteredMappedDams]);

  // Redimensionamento do mapa quando expande/recolhe
  useEffect(() => {
    if (mapInstanceRef.current) {
      setTimeout(() => {
        mapInstanceRef.current?.invalidateSize();
      }, 150);
    }
  }, [isExpanded]);

  // ============================================================================
  // FUNÇÕES DE LOCALIZAÇÃO POR COORDENADAS GMS E LIMPEZA
  // ============================================================================
  const handleLocalizarCoordenada = () => {
    setCoordSearchFeedback(null);
    const map = mapInstanceRef.current;
    if (!map) return;

    if (!inputLat.trim() || !inputLong.trim()) {
      setCoordSearchFeedback('Preencha latitude e longitude em GMS.');
      return;
    }

    const lat = parseCoord(inputLat, false);
    const lon = parseCoord(inputLong, true);

    if (lat === null || lon === null) {
      setCoordSearchFeedback('Coordenadas GMS inválidas. Ex: 15° 35\' 55" S');
      return;
    }

    // Remove pin anterior se existente
    if (searchPinMarkerRef.current) {
      map.removeLayer(searchPinMarkerRef.current);
      searchPinMarkerRef.current = null;
    }

    // Calcula barragem mais próxima
    let closestDam: ParsedDam | null = null;
    let minDistanceKm = Infinity;

    for (const d of mappedDams) {
      const dist = calculateDistanceKm(lat, lon, d.lat, d.lon);
      if (dist < minDistanceKm) {
        minDistanceKm = dist;
        closestDam = d;
      }
    }

    // Cria ícone de radar com pulso luminoso
    const searchIcon = L.divIcon({
      className: 'search-radar-marker',
      html: `
        <div style="position: relative; width: 36px; height: 36px; display: flex; align-items: center; justify-content: center;">
          <div style="position: absolute; width: 36px; height: 36px; border-radius: 50%; background: rgba(56, 189, 248, 0.4); animation: pulse 1.8s infinite ease-out;"></div>
          <div style="position: absolute; width: 22px; height: 22px; border-radius: 50%; background: #0284c7; border: 3px solid #ffffff; box-shadow: 0 4px 10px rgba(0,0,0,0.5); display: flex; align-items: center; justify-content: center; color: white; font-size: 11px; font-weight: 900;">
            ⌖
          </div>
        </div>
      `,
      iconSize: [36, 36],
      iconAnchor: [18, 18]
    });

    const searchMarker = L.marker([lat, lon], { icon: searchIcon, zIndexOffset: 1000 });

    const distText =
      minDistanceKm < 1
        ? `${Math.round(minDistanceKm * 1000)} metros`
        : `${minDistanceKm.toFixed(2)} km`;

    const popupHtml = `
      <div style="font-family: Inter, system-ui, sans-serif; font-size: 13px; padding: 3px 5px; line-height: 1.45; min-width: 220px;">
        <strong style="color: #0284c7; font-size: 14px; display: block; border-bottom: 1px solid #e2e8f0; padding-bottom: 4px; margin-bottom: 5px;">
          📍 Ponto Pesquisado
        </strong>
        <div><b>GMS:</b> ${inputLat} / ${inputLong}</div>
        <div style="color: #475569; font-size: 12px; margin-bottom: 6px;"><b>Decimal:</b> ${lat.toFixed(5)}, ${lon.toFixed(5)}</div>
        ${
          closestDam
            ? `
          <div style="background: #f1f5f9; padding: 7px 9px; border-radius: 6px; border: 1px solid #cbd5e1; font-size: 12px;">
            <span style="color: #475569; display: block;">Barragem mais próxima:</span>
            <strong style="color: #0f172a; display: block;">${closestDam.nome}</strong>
            <span style="color: #059669; font-weight: 700;">Distância: ${distText}</span>
          </div>
        `
            : ''
        }
      </div>
    `;

    searchMarker.bindPopup(popupHtml).addTo(map);
    searchPinMarkerRef.current = searchMarker;

    map.setView([lat, lon], 13, { animate: true });
    searchMarker.openPopup();

    if (closestDam && minDistanceKm < 5) {
      setSelectedDam(closestDam);
    }

    setCoordSearchFeedback(`Ponto localizado (${lat.toFixed(4)}, ${lon.toFixed(4)})`);
  };

  const handleLimparCoordenadas = () => {
    setInputLat('');
    setInputLong('');
    setCoordSearchFeedback(null);
    if (searchPinMarkerRef.current && mapInstanceRef.current) {
      mapInstanceRef.current.removeLayer(searchPinMarkerRef.current);
      searchPinMarkerRef.current = null;
    }
    handleCenterMatoGrosso();
  };

  const handleClearAllFilters = () => {
    setSearchNome('');
    setFilterMunicipio('TODOS');
    setFilterEmpreendedor('TODOS');
    setFilterAnalista('TODOS');
    setAdvFilters(EMPTY_MINIMAP_ADV);
    setActiveSystems(SISTEMAS_DEFAULT);
    handleLimparCoordenadas();
  };

  const handleCenterMatoGrosso = () => {
    if (mapInstanceRef.current) {
      mapInstanceRef.current.setView([-12.68, -55.9], 6, { animate: true });
    }
  };

  const handleFitAllDams = () => {
    if (mapInstanceRef.current && filteredMappedDams.length > 0) {
      const bounds = L.latLngBounds(filteredMappedDams.map(d => [d.lat, d.lon]));
      mapInstanceRef.current.fitBounds(bounds, { padding: [40, 40], maxZoom: 12 });
    }
  };

  const hasActiveFilters =
    Boolean(searchNome) ||
    filterMunicipio !== 'TODOS' ||
    filterEmpreendedor !== 'TODOS' ||
    filterAnalista !== 'TODOS' ||
    advActiveCount > 0 ||
    !activeSystems.sisb ||
    activeSystems.classifica ||
    activeSystems.notifica ||
    activeSystems.fiscaliza ||
    Boolean(inputLat) ||
    Boolean(inputLong);

  return (
    <div
      style={{
        background: '#ffffff',
        border: '1px solid var(--line)',
        borderRadius: '16px',
        marginBottom: '20px',
        overflow: 'hidden',
        boxShadow: '0 4px 14px #0f172a06'
      }}
    >
      {/* ==================================================================== */}
      {/* BARRA SUPERIOR: PESQUISA POR COORDENADAS GMS E SELEÇÃO DE SISTEMAS   */}
      {/* ==================================================================== */}
      <div className="minimap-top-bar">
        {/* Bloco de Coordenadas GMS conforme layout fornecido */}
        <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <span
              style={{
                fontSize: '12.5px',
                fontWeight: 800,
                color: '#475569',
                letterSpacing: '0.3px'
              }}
            >
              LAT:
            </span>
            <input
              type="text"
              className="minimap-coord-input"
              value={inputLat}
              onChange={e => setInputLat(formatGMSAutoMask(e.target.value, false))}
              placeholder="Ex: 15° 35' 55&quot; S"
            />
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <span
              style={{
                fontSize: '12.5px',
                fontWeight: 800,
                color: '#475569',
                letterSpacing: '0.3px'
              }}
            >
              LONG:
            </span>
            <input
              type="text"
              className="minimap-coord-input"
              value={inputLong}
              onChange={e => setInputLong(formatGMSAutoMask(e.target.value, true))}
              placeholder="Ex: 56° 05' 47&quot; W"
            />
          </div>

          <button
            type="button"
            onClick={handleLocalizarCoordenada}
            style={{
              height: '36px',
              background: '#0f172a',
              color: '#ffffff',
              border: 'none',
              borderRadius: '20px',
              padding: '0 15px',
              fontSize: '12px',
              fontWeight: 800,
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              letterSpacing: '0.3px',
              transition: 'background 0.15s ease'
            }}
            title="Localizar ponto no mapa pela coordenada geográfica informada"
          >
            <span>⌖</span>
            <span>LOCALIZAR</span>
          </button>

          <button
            type="button"
            onClick={handleLimparCoordenadas}
            style={{
              height: '36px',
              background: '#ffffff',
              color: '#334155',
              border: '1px solid #cbd5e1',
              borderRadius: '20px',
              padding: '0 14px',
              fontSize: '12px',
              fontWeight: 800,
              cursor: 'pointer',
              letterSpacing: '0.3px',
              transition: 'background 0.15s ease'
            }}
            title="Limpar coordenadas digitadas e ponto pesquisado"
          >
            LIMPAR
          </button>

          {/* Divisor vertical */}
          <div
            style={{
              width: '1px',
              height: '24px',
              background: '#cbd5e1',
              margin: '0 4px'
            }}
          />

          {/* Caixinhas de seleção para ativar e desativar informações de sistemas */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
            <span style={{ fontSize: '12.5px', fontWeight: 700, color: '#475569' }}>
              Sistemas:
            </span>

            <label
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '5px',
                fontSize: '12.5px',
                fontWeight: 700,
                cursor: 'pointer',
                color: activeSystems.sisb ? '#0f172a' : '#475569'
              }}
              title="Ativar/desativar registros e informações advindas do SISB-MT"
            >
              <input
                type="checkbox"
                checked={activeSystems.sisb}
                onChange={e => setActiveSystems({ ...activeSystems, sisb: e.target.checked })}
                style={{ cursor: 'pointer', accentColor: '#0f172a' }}
              />
              <span style={{ color: activeSystems.sisb ? '#0f172a' : '#475569' }}>SISB-MT</span>
            </label>

            <label
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '5px',
                fontSize: '12.5px',
                fontWeight: 700,
                cursor: 'pointer',
                color: activeSystems.classifica ? '#0284c7' : '#475569'
              }}
              title="Ativar/desativar documentos de Parecer de Classificação do sistema Classifica"
            >
              <input
                type="checkbox"
                checked={activeSystems.classifica}
                onChange={e => setActiveSystems({ ...activeSystems, classifica: e.target.checked })}
                style={{ cursor: 'pointer', accentColor: '#0284c7' }}
              />
              <span>Classifica</span>
            </label>

            <label
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '5px',
                fontSize: '12.5px',
                fontWeight: 700,
                cursor: 'pointer',
                color: activeSystems.notifica ? '#b45309' : '#475569'
              }}
              title="Ativar/desativar notificações do sistema Notifica"
            >
              <input
                type="checkbox"
                checked={activeSystems.notifica}
                onChange={e => setActiveSystems({ ...activeSystems, notifica: e.target.checked })}
                style={{ cursor: 'pointer', accentColor: '#d97706' }}
              />
              <span>Notifica</span>
            </label>

            <label
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '5px',
                fontSize: '12.5px',
                fontWeight: 700,
                cursor: 'pointer',
                color: activeSystems.fiscaliza ? '#047857' : '#475569'
              }}
              title="Ativar/desativar ofícios e vistorias do sistema Fiscaliza"
            >
              <input
                type="checkbox"
                checked={activeSystems.fiscaliza}
                onChange={e => setActiveSystems({ ...activeSystems, fiscaliza: e.target.checked })}
                style={{ cursor: 'pointer', accentColor: '#059669' }}
              />
              <span>Fiscaliza</span>
            </label>
          </div>
        </div>

        {/* Controles de camadas e mapa */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          {coordSearchFeedback && (
            <span style={{ fontSize: '12.5px', fontWeight: 600, color: '#0284c7' }}>
              {coordSearchFeedback}
            </span>
          )}

          {isExpanded && (
            <>
              {/* Seletor de Camada Base */}
              <div
                style={{
                  display: 'inline-flex',
                  borderRadius: '8px',
                  overflow: 'hidden',
                  border: '1px solid var(--line)'
                }}
              >
                {(['satellite', 'streets', 'topo'] as const).map(layerKey => (
                  <button
                    key={layerKey}
                    type="button"
                    onClick={() => setActiveLayer(layerKey)}
                    style={{
                      border: 'none',
                      background: activeLayer === layerKey ? '#0f172a' : '#ffffff',
                      color: activeLayer === layerKey ? '#ffffff' : '#334155',
                      padding: '6px 10px',
                      fontSize: '12px',
                      fontWeight: 700,
                      cursor: 'pointer'
                    }}
                  >
                    {TILE_SERVERS[layerKey].name}
                  </button>
                ))}
              </div>

              <button
                type="button"
                className={`btn light small ${showMunicipalities ? 'active' : ''}`}
                onClick={() => setShowMunicipalities(!showMunicipalities)}
                title="Exibir ou ocultar recorte dos limites municipais de MT (IBGE)"
                style={{
                  padding: '6px 10px',
                  fontSize: '12px',
                  background: showMunicipalities ? '#f1f5f9' : '#ffffff'
                }}
              >
                {showMunicipalities ? '✓ Municípios' : '○ Municípios'}
              </button>

              <button
                type="button"
                className={`btn light small ${showOuterMask ? 'active' : ''}`}
                onClick={() => setShowOuterMask(!showOuterMask)}
                title="Escurecer áreas fora de Mato Grosso"
                style={{
                  padding: '6px 10px',
                  fontSize: '12px',
                  background: showOuterMask ? '#f1f5f9' : '#ffffff'
                }}
              >
                {showOuterMask ? '✓ Máscara Fora MT' : '○ Máscara Fora MT'}
              </button>

              <button
                type="button"
                className="btn light small"
                onClick={handleFitAllDams}
                title="Ajustar zoom para abranger todas as barragens"
                style={{ padding: '6px 10px', fontSize: '12px' }}
              >
                ⊙ Enquadrar
              </button>

              <button
                type="button"
                className="btn light small"
                onClick={handleCenterMatoGrosso}
                title="Visão geral do Estado de Mato Grosso"
                style={{ padding: '6px 10px', fontSize: '12px' }}
              >
                ⌖ Foco MT
              </button>
            </>
          )}

          <button
            type="button"
            className="btn light small"
            onClick={() => setIsExpanded(!isExpanded)}
            style={{ padding: '6px 10px', fontSize: '12px' }}
          >
            {isExpanded ? '▲ Recolher mapa' : '▼ Ver minimapa'}
          </button>
        </div>
      </div>

      {/* ==================================================================== */}
      {/* BARRA INFERIOR DE FILTROS: ANALISTA, MUNICÍPIO, EMPREENDEDOR E NOME   */}
      {/* ==================================================================== */}
      <div
        className="minimap-filter-bar"
        style={{
          borderBottom: isExpanded ? '1px solid var(--line)' : 'none'
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', flex: 1 }}>
          {/* 1. Filtro por Nome da Barragem */}
          <div style={{ position: 'relative', minWidth: '200px', flex: '1 1 200px' }}>
            <span
              style={{
                position: 'absolute',
                left: '10px',
                top: '50%',
                transform: 'translateY(-50%)',
                color: '#475569',
                fontSize: '13px'
              }}
            >
              ⌕
            </span>
            <input
              type="text"
              value={searchNome}
              onChange={e => setSearchNome(e.target.value)}
              placeholder="Pesquisar por nome da barragem, CAR ou processo..."
              style={{
                width: '100%',
                height: '36px',
                paddingLeft: '30px',
                paddingRight: '10px',
                background: '#f8fafc',
                border: '1px solid #cbd5e1',
                borderRadius: '10px',
                fontSize: '13px',
                color: '#0f172a',
                outline: 'none'
              }}
            />
          </div>

          {/* 2. Filtro por Município */}
          <div style={{ display: 'inline-flex', alignItems: 'center', position: 'relative' }}>
            <span
              style={{
                position: 'absolute',
                left: '9px',
                top: '50%',
                transform: 'translateY(-50%)',
                fontSize: '12px',
                color: '#475569',
                pointerEvents: 'none'
              }}
            >
              ⏚
            </span>
            <select
              value={filterMunicipio}
              onChange={e => setFilterMunicipio(e.target.value)}
              style={{
                height: '36px',
                paddingLeft: '26px',
                paddingRight: '22px',
                background: '#f8fafc',
                border: '1px solid #cbd5e1',
                borderRadius: '10px',
                fontSize: '12.5px',
                fontWeight: 700,
                color: filterMunicipio === 'TODOS' ? '#334155' : '#0f172a',
                outline: 'none',
                cursor: 'pointer'
              }}
            >
              <option value="TODOS">MUNICÍPIOS (TODOS)</option>
              {allMunicipios.map(m => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </div>

          {/* 3. Filtro por Empreendedor */}
          <div style={{ display: 'inline-flex', alignItems: 'center', position: 'relative' }}>
            <span
              style={{
                position: 'absolute',
                left: '9px',
                top: '50%',
                transform: 'translateY(-50%)',
                fontSize: '12px',
                color: '#475569',
                pointerEvents: 'none'
              }}
            >
              🏢
            </span>
            <select
              value={filterEmpreendedor}
              onChange={e => setFilterEmpreendedor(e.target.value)}
              style={{
                height: '36px',
                paddingLeft: '28px',
                paddingRight: '22px',
                background: '#f8fafc',
                border: '1px solid #cbd5e1',
                borderRadius: '10px',
                fontSize: '12.5px',
                fontWeight: 700,
                color: filterEmpreendedor === 'TODOS' ? '#334155' : '#0f172a',
                outline: 'none',
                cursor: 'pointer',
                maxWidth: '260px'
              }}
            >
              <option value="TODOS">EMPREENDEDOR (TODOS)</option>
              {allEmpreendedores.map(emp => (
                <option key={emp} value={emp}>
                  {emp}
                </option>
              ))}
            </select>
          </div>

          {/* 4. Filtro por Analista */}
          <div style={{ display: 'inline-flex', alignItems: 'center', position: 'relative' }}>
            <span
              style={{
                position: 'absolute',
                left: '9px',
                top: '50%',
                transform: 'translateY(-50%)',
                fontSize: '12px',
                color: '#475569',
                pointerEvents: 'none'
              }}
            >
              👤
            </span>
            <select
              value={filterAnalista}
              onChange={e => setFilterAnalista(e.target.value)}
              style={{
                height: '36px',
                paddingLeft: '28px',
                paddingRight: '22px',
                background: '#f8fafc',
                border: '1px solid #cbd5e1',
                borderRadius: '10px',
                fontSize: '12.5px',
                fontWeight: 700,
                color: filterAnalista === 'TODOS' ? '#334155' : '#0f172a',
                outline: 'none',
                cursor: 'pointer',
                maxWidth: '250px'
              }}
            >
              <option value="TODOS">ANALISTA (TODOS)</option>
              {allAnalistas.map(a => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
            </select>
          </div>

          <AdvancedFilterToggleButton
            isOpen={showAdvFilters}
            activeCount={advActiveCount}
            onToggle={() => setShowAdvFilters(prev => !prev)}
          />

          {hasActiveFilters && (
            <button
              type="button"
              onClick={handleClearAllFilters}
              style={{
                height: '34px',
                background: '#fee2e2',
                color: '#b91c1c',
                border: '1px solid #fecaca',
                borderRadius: '8px',
                padding: '0 10px',
                fontSize: '12px',
                fontWeight: 700,
                cursor: 'pointer'
              }}
              title="Limpar todos os filtros ativos"
            >
              ✕ Limpar filtros
            </button>
          )}
        </div>

        {/* Indicador de barragens filtradas, camadas sob demanda e sem coordenadas */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          {externalCatalogLoading && (
            <span className="badge blue">Carregando sistemas externos...</span>
          )}
          {externalCatalogError && (
            <span className="badge amber" title={externalCatalogError}>
              Integração externa pendente
            </span>
          )}
          <span
            className="badge green"
            title={`${filteredMappedDams.length} de ${mappedDams.length} barragens mapeadas`}
          >
            {filteredMappedDams.length} mapeada{filteredMappedDams.length !== 1 ? 's' : ''}
            {filteredMappedDams.length !== mappedDams.length && ` (de ${mappedDams.length})`}
          </span>

          {unmappedCount > 0 && (
            <button
              type="button"
              className="badge gray"
              style={{ border: '1px solid #cbd5e1', cursor: 'pointer' }}
              onClick={() => setShowUnmappedDrawer(prev => !prev)}
              title="Exibir barragens com coordenadas indisponíveis"
            >
              {unmappedCount} · Coordenadas indisponíveis
            </button>
          )}
        </div>
      </div>

      {showAdvFilters && (
        <AdvancedFilterDrawer
          title="Pesquisa avançada · Mapa Geográfico"
          subtitle="Refine os pontos exibidos no mapa por todos os atributos técnicos e documentais das barragens"
          activeCount={advActiveCount}
          onClear={() => setAdvFilters(EMPTY_MINIMAP_ADV)}
          onClose={() => setShowAdvFilters(false)}
        >
          <AdvancedFilterField label="CAR / MT">
            <input
              className="input"
              placeholder="Número do CAR/MT..."
              value={advFilters.car}
              onChange={e => setAdvFilters(prev => ({ ...prev, car: e.target.value }))}
            />
          </AdvancedFilterField>

          <AdvancedFilterField label="Número do processo">
            <input
              className="input"
              placeholder="Nº do processo..."
              value={advFilters.processo}
              onChange={e => setAdvFilters(prev => ({ ...prev, processo: e.target.value }))}
            />
          </AdvancedFilterField>

          <AdvancedFilterField label="Identificador SNISB">
            <input
              className="input"
              placeholder="Código SNISB..."
              value={advFilters.snisb}
              onChange={e => setAdvFilters(prev => ({ ...prev, snisb: e.target.value }))}
            />
          </AdvancedFilterField>

          <AdvancedFilterField label="Curso d’água">
            <input
              className="input"
              placeholder="Rio ou córrego..."
              value={advFilters.cursoAgua}
              onChange={e => setAdvFilters(prev => ({ ...prev, cursoAgua: e.target.value }))}
            />
          </AdvancedFilterField>

          <AdvancedFilterField label="Dano Potencial (DPA)">
            <select
              className="select"
              value={advFilters.danoPotencial}
              onChange={e => setAdvFilters(prev => ({ ...prev, danoPotencial: e.target.value }))}
            >
              <option value="Todos">Todos</option>
              <option value="Alto">Alto</option>
              <option value="Médio">Médio</option>
              <option value="Baixo">Baixo</option>
              <option value="Não classificada">Não classificada</option>
              <option value="nao_informado">Não informado</option>
            </select>
          </AdvancedFilterField>

          <AdvancedFilterField label="Categoria de Risco (CRI)">
            <select
              className="select"
              value={advFilters.categoriaRisco}
              onChange={e => setAdvFilters(prev => ({ ...prev, categoriaRisco: e.target.value }))}
            >
              <option value="Todos">Todos</option>
              <option value="Alto">Alto</option>
              <option value="Médio">Médio</option>
              <option value="Baixo">Baixo</option>
              <option value="Não classificada">Não classificada</option>
              <option value="nao_informado">Não informado</option>
            </select>
          </AdvancedFilterField>

          <AdvancedFilterField label="Situação cadastral">
            <select
              className="select"
              value={advFilters.situacao}
              onChange={e => setAdvFilters(prev => ({ ...prev, situacao: e.target.value }))}
            >
              <option value="Todas">Todas</option>
              {minimapSituacoes.map(st => (
                <option key={st} value={st}>{st}</option>
              ))}
            </select>
          </AdvancedFilterField>

          <AdvancedFilterField label="Altura em metros (mín / máx)">
            <div className="adv-filter-range">
              <input
                type="number"
                step="any"
                className="input"
                placeholder="Mín (m)"
                value={advFilters.alturaMin}
                onChange={e => setAdvFilters(prev => ({ ...prev, alturaMin: e.target.value }))}
              />
              <input
                type="number"
                step="any"
                className="input"
                placeholder="Máx (m)"
                value={advFilters.alturaMax}
                onChange={e => setAdvFilters(prev => ({ ...prev, alturaMax: e.target.value }))}
              />
            </div>
          </AdvancedFilterField>

          <AdvancedFilterField label="Volume (mín / máx)">
            <div className="adv-filter-range">
              <input
                type="number"
                step="any"
                className="input"
                placeholder="Mín"
                value={advFilters.volumeMin}
                onChange={e => setAdvFilters(prev => ({ ...prev, volumeMin: e.target.value }))}
              />
              <input
                type="number"
                step="any"
                className="input"
                placeholder="Máx"
                value={advFilters.volumeMax}
                onChange={e => setAdvFilters(prev => ({ ...prev, volumeMax: e.target.value }))}
              />
            </div>
          </AdvancedFilterField>

          <AdvancedFilterField label="Tipo de documento vinculado">
            <select
              className="select"
              value={advFilters.tipoDocumento}
              onChange={e => setAdvFilters(prev => ({ ...prev, tipoDocumento: e.target.value }))}
            >
              <option value="Todos">Todos os documentos</option>
              <option value="Parecer">Parecer de Classificação</option>
              <option value="Notificação">Notificação</option>
              <option value="Ofício">Ofício</option>
              <option value="Vistoria">Relatório / Termo de Vistoria</option>
              <option value="Relatório Técnico">Relatório Técnico</option>
            </select>
          </AdvancedFilterField>

          <AdvancedFilterField label="Observações">
            <input
              className="input"
              placeholder="Trecho nas observações..."
              value={advFilters.observacoes}
              onChange={e => setAdvFilters(prev => ({ ...prev, observacoes: e.target.value }))}
            />
          </AdvancedFilterField>
        </AdvancedFilterDrawer>
      )}

      {/* ==================================================================== */}
      {/* CONTEÚDO DO MAPA, LISTA HIERÁRQUICA NUMERADA E PAINEL DE RESUMO       */}
      {/* ==================================================================== */}
      {isExpanded && (
        <div>
          <div
            className="minimap-workspace-grid"
            style={{
              borderBottom: '1px solid var(--line)'
            }}
          >
            <div ref={mapContainerRef} className="minimap-map-canvas" />

            {/* Lista hierárquica numerada sincronizada com os marcadores */}
            <div
              style={{
                borderLeft: '1px solid var(--line)',
                background: '#f8fafc',
                display: 'flex',
                flexDirection: 'column',
                maxHeight: '420px'
              }}
            >
              <div
                style={{
                  padding: '10px 12px',
                  borderBottom: '1px solid var(--line)',
                  background: '#ffffff',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: '6px'
                }}
              >
                <strong style={{ fontSize: '14px', color: '#0f172a' }}>
                  Lista sincronizada ({filteredMappedDams.length})
                </strong>
                <span className="micro muted">Ordem = marcador no mapa</span>
              </div>

              <div
                style={{
                  overflowY: 'auto',
                  padding: '8px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '6px',
                  flex: 1
                }}
              >
                {filteredMappedDams.length === 0 ? (
                  <div className="notice slate">
                    Nenhuma barragem mapeada para os filtros atuais.
                  </div>
                ) : (
                  filteredMappedDams.map((dam, idx) => {
                    const orderNumber = idx + 1;
                    const isActive =
                      (selectedDam && dam.id === selectedDam.id) ||
                      (selectedDamId !== undefined && String(selectedDamId) === String(dam.raw.id));
                    return (
                      <button
                        key={dam.id}
                        type="button"
                        onClick={() => {
                          setSelectedDam(dam);
                          mapInstanceRef.current?.setView([dam.lat, dam.lon], Math.max(mapZoom, 10), {
                            animate: true
                          });
                        }}
                        style={{
                          width: '100%',
                          textAlign: 'left',
                          padding: '9px 11px',
                          borderRadius: '8px',
                          border: isActive ? '1.5px solid #047857' : '1px solid #e2e8f0',
                          background: isActive ? '#ecfdf5' : '#ffffff',
                          cursor: 'pointer',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '5px'
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0 }}>
                            <span
                              style={{
                                width: '22px',
                                height: '22px',
                                borderRadius: '999px',
                                background: isActive ? '#047857' : '#0f172a',
                                color: '#ffffff',
                                fontSize: '12px',
                                fontWeight: 800,
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                flexShrink: 0
                              }}
                            >
                              {orderNumber}
                            </span>
                            <strong
                              style={{
                                fontSize: '13.5px',
                                color: '#0f172a',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap'
                              }}
                            >
                              {dam.nome}
                            </strong>
                          </div>
                          <span className={`badge ${dam.vinculo.badgeClass}`}>
                            {dam.vinculo.shortLabel}
                          </span>
                        </div>
                        <div className="micro muted">
                          {dam.municipio} · Empreendedor: {dam.empreendedorNome}
                        </div>
                      </button>
                    );
                  })
                )}

                {showUnmappedDrawer && unmappedDams.length > 0 && (
                  <div style={{ marginTop: '8px', paddingTop: '8px', borderTop: '1px dashed #cbd5e1' }}>
                    <strong style={{ fontSize: '12.5px', color: '#475569', display: 'block', marginBottom: '6px' }}>
                      Sem posição geográfica ({unmappedDams.length})
                    </strong>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
                      {unmappedDams.slice(0, 25).map(u => (
                        <div
                          key={u.id}
                          style={{
                            padding: '8px 10px',
                            borderRadius: '6px',
                            background: '#ffffff',
                            border: '1px solid #e2e8f0',
                            fontSize: '12.5px'
                          }}
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', gap: '4px', flexWrap: 'wrap' }}>
                            <b>{u.nome}</b>
                            <span className="badge gray">{u.coordenadasStatus}</span>
                          </div>
                          <div className="micro muted" style={{ marginTop: '3px' }}>
                            {u.municipio} · {u.vinculo.shortLabel}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Legenda e Resumo do Ponto Selecionado */}
          <div
            style={{
              padding: '12px 18px',
              borderTop: '1px solid var(--line)',
              background: '#ffffff'
            }}
          >
            {selectedDam ? (
              <div
                ref={selectedPanelRef}
                style={{
                  background: '#f8fafc',
                  border: '1px solid #e2e8f0',
                  borderRadius: '12px',
                  padding: '14px 16px'
                }}
              >
                {/* Linha superior: Informações gerais e botões de ação */}
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'flex-start',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: '12px',
                    borderBottom: '1px solid #e2e8f0',
                    paddingBottom: '12px',
                    marginBottom: '12px'
                  }}
                >
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '6px', flexWrap: 'wrap' }}>
                      <strong style={{ fontSize: '16px', color: '#0f172a' }}>
                        {selectedDam.nome}
                      </strong>
                      <span className={`badge ${selectedDam.situacao === 'Ativa' ? 'green' : 'amber'}`}>
                        {selectedDam.situacao}
                      </span>
                      <span className={`badge ${selectedDam.vinculo.badgeClass}`} title={selectedDam.vinculo.reason}>
                        {selectedDam.vinculo.label}
                      </span>
                    </div>

                    <div style={{ fontSize: '13px', color: '#475569', display: 'flex', flexWrap: 'wrap', gap: '12px' }}>
                      <span><b>{selectedDam.municipio} / MT</b></span>
                      <span>Empreendedor: <b>{selectedDam.empreendedorNome}</b></span>
                      <span>Proc.: <b>{selectedDam.processo}</b></span>
                      <span>CAR: <b>{selectedDam.car}</b></span>
                      <span>SNISB: <b>{selectedDam.snisb}</b></span>
                      <span>Lat/Long: <code>{selectedDam.lat.toFixed(5)}, {selectedDam.lon.toFixed(5)}</code></span>
                      <span>GMS: <code>{decimalToGMS(selectedDam.lat, false)}, {decimalToGMS(selectedDam.lon, true)}</code></span>
                    </div>
                  </div>

                  <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                    <a
                      href={`https://www.google.com/maps?q=${selectedDam.lat},${selectedDam.lon}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="btn light small"
                      style={{ textDecoration: 'none' }}
                    >
                      Google Maps ↗
                    </a>
                    {onSelectDam && (
                      <button
                        type="button"
                        className="btn green small"
                        onClick={() => onSelectDam(selectedDam.raw)}
                      >
                        Ver cadastro completo
                      </button>
                    )}
                    <button
                      type="button"
                      className="iconbtn"
                      onClick={handleCloseSelectedDam}
                      title="Fechar resumo"
                    >
                      ✕
                    </button>
                  </div>
                </div>

                {/* Conferência contextual sob demanda */}
                <div style={{ marginBottom: '12px' }}>
                  <ConferenciaDocumentosPanel
                    compact
                    titulo="Conferência sob demanda · documentos relacionados"
                    criteria={{
                      barragemId: selectedDam.id,
                      empreendedorId: selectedDam.empreendedorId,
                      processo: selectedDam.processo !== '—' ? selectedDam.processo : undefined,
                      carMt: selectedDam.car !== '—' ? selectedDam.car : undefined
                    }}
                    commonData={{ empreendedores, barragens, rts: [] }}
                    documentosPreCarregados={externalCatalogLoaded ? catalogoDocs : undefined}
                  />
                </div>

                {/* Seção de Documentos da Barragem */}
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '8px', flexWrap: 'wrap', gap: '6px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                      <span style={{ fontSize: '15px' }}>📑</span>
                      <strong style={{ fontSize: '14px', color: '#0f172a' }}>
                        Documentos da Barragem ({selectedDam.documentos.length})
                      </strong>
                      <span style={{ fontSize: '12.5px', color: '#475569' }}>
                        Parecer de Classificação, Notificação e Ofício ordenados do mais recente ao mais novo
                      </span>
                    </div>
                  </div>

                  {selectedDam.documentos.length > 0 ? (
                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 250px), 1fr))',
                        gap: '10px'
                      }}
                    >
                      {selectedDam.documentos.map((doc, idx) => (
                        <div
                          key={doc.id || idx}
                          style={{
                            background: '#ffffff',
                            border: `1px solid #e2e8f0`,
                            borderLeft: `4px solid ${doc.color}`,
                            borderRadius: '8px',
                            padding: '12px 14px',
                            boxShadow: '0 1px 3px rgba(0,0,0,0.04)',
                            display: 'flex',
                            flexDirection: 'column',
                            justifyContent: 'space-between',
                            gap: '8px'
                          }}
                        >
                          <div>
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px', marginBottom: '4px' }}>
                              <span
                                style={{
                                  fontSize: '12px',
                                  fontWeight: 800,
                                  color: doc.color,
                                  textTransform: 'uppercase',
                                  letterSpacing: '0.3px'
                                }}
                              >
                                {doc.tipo}
                              </span>
                              {idx === 0 && selectedDam.documentos.length > 1 && (
                                <span
                                  style={{
                                    fontSize: '12px',
                                    background: '#ecfdf5',
                                    color: '#059669',
                                    padding: '2px 7px',
                                    borderRadius: '4px',
                                    fontWeight: 700
                                  }}
                                >
                                  Mais recente
                                </span>
                              )}
                            </div>

                            <strong style={{ fontSize: '13.5px', color: '#1e293b', display: 'block', lineHeight: 1.35 }}>
                              {doc.numero ? `Nº ${doc.numero}` : doc.titulo}
                            </strong>

                            {doc.numero && doc.titulo && (
                              <span style={{ fontSize: '12.5px', color: '#475569', display: 'block', marginTop: '3px' }}>
                                {doc.titulo}
                              </span>
                            )}

                            {doc.analistas && doc.analistas.length > 0 && (
                              <span style={{ fontSize: '12px', color: '#475569', display: 'block', marginTop: '4px' }}>
                                👤 {doc.analistas.join(', ')}
                              </span>
                            )}
                          </div>

                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              fontSize: '12px',
                              color: '#475569',
                              paddingTop: '7px',
                              borderTop: '1px solid #f1f5f9'
                            }}
                          >
                            <span>📅 Emissão: <b>{formatDateBr(doc.data)}</b></span>
                            <span
                              style={{
                                background: '#f1f5f9',
                                color: '#334155',
                                padding: '2px 7px',
                                borderRadius: '4px',
                                fontWeight: 700,
                                fontSize: '12px'
                              }}
                            >
                              {doc.origemSistema}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div
                      style={{
                        padding: '12px 14px',
                        background: '#ffffff',
                        border: '1px dashed #cbd5e1',
                        borderRadius: '8px',
                        fontSize: '13px',
                        color: '#475569'
                      }}
                    >
                      Esta barragem não possui documentos cadastrados (Parecer de Classificação, Notificação ou Ofício).
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  width: '100%',
                  flexWrap: 'wrap',
                  gap: '10px'
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: '12px 16px',
                    fontSize: '12.5px',
                    color: '#475569'
                  }}
                >
                  <span style={{ fontWeight: 600, color: '#334155' }}>Legenda:</span>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
                    <span style={{ width: '9px', height: '9px', borderRadius: '50%', background: '#10b981', border: '1.5px solid #ffffff', boxShadow: '0 0 0 1px #cbd5e1' }} /> Ativa
                  </span>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
                    <span style={{ width: '9px', height: '9px', borderRadius: '50%', background: '#f59e0b', border: '1.5px solid #ffffff', boxShadow: '0 0 0 1px #cbd5e1' }} /> Em análise / Alerta
                  </span>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
                    <span style={{ width: '9px', height: '9px', borderRadius: '50%', background: '#64748b', border: '1.5px solid #ffffff', boxShadow: '0 0 0 1px #cbd5e1' }} /> Inativa
                  </span>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
                    <span style={{ width: '12px', height: '2px', background: '#38bdf8', borderRadius: '2px' }} /> Limite MT
                  </span>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
                    <span style={{ width: '12px', height: '1px', background: '#cbd5e1' }} /> Municípios MT
                  </span>
                </div>

                <span style={{ fontSize: '12.5px', color: '#475569', fontStyle: 'italic' }}>
                  Digite as coordenadas em GMS para localizar um ponto ou passe o mouse nos marcadores
                </span>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
