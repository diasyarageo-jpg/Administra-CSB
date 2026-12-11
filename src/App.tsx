import React, { useState, useEffect } from 'react';
import {
  notificaDataService,
  loadNotificaDatabase,
  saveNotificaDatabase,
  NotificaDatabase,
  emptyDatabase,
  MigrationSummary,
  getEmpreendedorVinculos
} from './services/notificaDataService';
import {
  isSupabaseConfigured,
  hasConfiguredSupabaseUrl,
  hasConfiguredSupabaseAnonKey,
  ensureSupabaseInitialized,
  checkSupabaseConnection,
  SupabaseConnectionStatus,
  supabase
} from './services/supabaseClient';
import {
  getUfs,
  getMunicipiosByUf,
  getMatoGrossoMunicipios,
  IbgeUf,
  IbgeMunicipio
} from './services/ibgeService';
import {
  EmpreendedorModal,
  BarragemModal,
  RtModal,
  GenericRecordModal
} from './components/CadastrosModals';
import {
  authService,
  clearAuthHashFromUrl,
  hasRecoveryTokenInHash
} from './services/authService';
import {
  ALLOWED_USER_ROLES,
  UserRole,
  AuthUserProfile,
  PERFIS_PROFISSIONAIS,
  SETORES
} from './types/auth';
import { DocumentosView } from './components/DocumentosView';
import { MesaVirtualView } from './components/MesaVirtualView';
import { PaginationBar, PageSizeOption, paginateList } from './components/PaginationBar';
import { LoginModal } from './components/LoginModal';
import { LoginPage } from './components/LoginPage';
import { ForcePasswordChangePage } from './components/ForcePasswordChangePage';
import { ChangeOwnPasswordModal } from './components/ChangeOwnPasswordModal';
import { UserProfileMenu } from './components/UserProfileMenu';
import { UsuarioModal } from './components/UsuarioModal';
import { BarragensMinimap } from './components/BarragensMinimap';
import { GeoportalSyncModal } from './components/GeoportalSyncModal';
import { EmpreendedorDocumentosSemaModal } from './components/EmpreendedorDocumentosSemaModal';
import { VisualizacaoModal } from './components/VisualizacaoModal';
import {
  ConciliacaoCadastrosView,
  computeConciliacaoPendencias
} from './components/ConciliacaoCadastrosView';
import { PendenciasView } from './components/PendenciasView';
import { SolicitacoesVistoriaView } from './components/SolicitacoesVistoriaView';
import { IntegracaoPoliticaClassificaPanel } from './components/IntegracaoPoliticaClassificaPanel';
import { SolicitacoesS2sAdminPanel } from './components/SolicitacoesS2sAdminPanel';
import { canManageS2sPoliticasClient } from './services/s2sPoliticasAdminService';
import {
  SolicitacaoCreatePreFillDraft,
  buildBarragemSolicitacaoDraft,
  canCreateSolicitacaoVistoriaRole
} from './services/solicitacoesVistoriaService';
import type { ConciliacaoDecisaoSubmission } from './components/ConciliacaoAssistidaModal';
import { gravarConciliacaoAssistidaServidor } from './utils/conciliacaoEngine';
import { parseCoordAdvanced } from './services/coordService';
import {
  BarragensAdvancedFilters,
  EMPTY_BARRAGENS_FILTERS,
  EMPTY_EMPREENDEDORES_FILTERS,
  EMPTY_PORTARIAS_FILTERS,
  EMPTY_PRODUTIVIDADE_FILTERS,
  EMPTY_RTS_FILTERS,
  EMPTY_USUARIOS_FILTERS,
  EmpreendedoresAdvancedFilters,
  PortariasAdvancedFilters,
  ProdutividadeAdvancedFilters,
  RtsAdvancedFilters,
  UsuariosAdvancedFilters,
  countActiveAdvancedFilters,
  matchesBarragemAdvanced,
  matchesEmpreendedorAdvanced,
  matchesPortariaAdvanced,
  matchesProdutividadeAdvanced,
  matchesRtAdvanced,
  matchesUsuarioAdvanced
} from './utils/databaseAdvancedFilters';
import {
  AdvancedFilterToggleButton,
  BarragensAdvancedPanel,
  EmpreendedoresAdvancedPanel,
  PortariasAdvancedPanel,
  ProdutividadeAdvancedPanel,
  RtsAdvancedPanel,
  UsuariosAdvancedPanel
} from './components/AdvancedFilterPanel';
import {
  bindPopStateNavigation,
  getViewFromPathname,
  resolveAuthorizedAppView,
  syncBrowserUrlForView
} from './utils/appRoutes';
import {
  EmpreendedorCompactCell,
  EmpreendimentoCarCompactCell,
  OrigemCompactCell,
  DetailSection,
  DetailFieldGrid,
  DetailFieldItem
} from './components/RecordDisplayPrimitives';
import {
  TEXT_NAO_INFORMADO,
  TEXT_NAO_REGISTRADO,
  TEXT_NAO_SE_APLICA,
  displayTextOrFallback,
  formatContactByPermission,
  formatDatePtBr,
  formatDateTimePtBr,
  formatDocumentByPermission,
  formatSystemLabel,
  resolveAuditActorDisplay,
  resolveMasterRecordOriginSummary
} from './utils/recordDisplayHelpers';

// ============================================================================
// NOTIFICA CSB — AVISO DE TRANSIÇÃO E ARQUITETURA DE DADOS
// 1. Projeto totalmente desvinculado do Supabase anterior; nenhum banco remoto ativo.
// 2. Login e autenticação desativados: o sistema abre diretamente.
// 3. Camada de dados local temporária separada das telas (notificaDataService).
// 4. Cadastros iniciam vazios (sem dados fictícios).
// 5. O sistema não deve ser declarado pronto para produção nesta etapa.
// ============================================================================

export const SURH_PRODUCTS = [
  { code: '1.3', title: 'Cadastro de informações de recursos hídricos em sistemas oficiais (ex.: CNARH e SNISB)', points: 3, level: 1 },
  { code: '1.4', title: 'Parecer Técnico de Indeferimento a pedido do interessado', points: 3, level: 1 },
  { code: '2.5', title: 'Parecer Técnico de Indeferimento por inércia do interessado', points: 5, level: 2 },
  { code: '2.6', title: 'Lavratura de Autos de Infração e outros atos sancionatórios', points: 5, level: 2 },
  { code: '2.7', title: 'Relatório de Vistoria Remota por imagem', points: 5, level: 2 },
  { code: '2.8', title: 'Nota Técnica ou Parecer Técnico diverso', points: 5, level: 2 },
  { code: '2.9', title: 'Parecer de retificação/prorrogação de outorgas, cadastro ou autorização', points: 5, level: 2 },
  { code: '3.3', title: 'Relatório de Fiscalização de contrato (designado por Portaria)', points: 10, level: 3 },
  { code: '3.4', title: 'Relatório Mensal de Gestão de Recursos Hídricos (FEHIDRO)', points: 10, level: 3 },
  { code: '3.5', title: 'Parecer de classificação de barragens simples', points: 10, level: 3 },
  { code: '3.6', title: 'Parecer de Indeferimento Técnico em geral', points: 10, level: 3 },
  { code: '4.4', title: 'Vistoria in loco e emissão de relatório de classificação de barragens e de outorga', points: 15, level: 4 },
  { code: '5.2', title: 'Parecer Técnico de classificação de barragem', points: 20, level: 5 },
  { code: '5.3', title: 'Parecer de cumprimento de metas de parcerias institucionais e/ou relatórios de gestão de recursos hídricos', points: 20, level: 5 },
  { code: '6.1', title: 'Relatório e vistoria in loco de Plano de Segurança de Barragem e de Ação de Emergência', points: 30, level: 6 },
  { code: '6.2', title: 'Relatório e vistoria in loco para dirimir conflito por disponibilidade hídrica', points: 30, level: 6 },
  { code: '6.3', title: 'Parecer Técnico de análise de Plano de Segurança de Barragem e de Ação de Emergência', points: 30, level: 6 },
  { code: '1.2', title: 'Parecer técnico dos produtos do Plano de recursos hídricos (diagnóstico, prognóstico, plano de ações e enquadramento de corpos d’água)', points: 40, level: 7 },
  { code: '8.1', title: 'Relatório final dos produtos do Plano de recursos hídricos (diagnóstico, prognóstico, plano de ações e enquadramento de corpos d’água)', points: 50, level: 8 }
];

export function getProductivityPoints(record: any): number {
  if (record.kind === 'extra') {
    return record.extraStatus === 'Aprovada' ? Number(record.approvedPoints || 0) : 0;
  }
  if (record.kind === 'unscored') return 0;
  return Number(record.unitPoints || 0) * Math.max(1, Number(record.quantity || 1));
}

// Resolução de vínculo entre Barragem e Empreendedor (por ID ou texto legado)
export function resolveDamEntrepreneur(
  rawEmpreendedor: string | undefined | null,
  empreendedores: any[] = []
): { id?: string; displayName: string; isUniqueMatch: boolean; isExactId: boolean } {
  if (!rawEmpreendedor || !String(rawEmpreendedor).trim()) {
    return { displayName: '—', isUniqueMatch: false, isExactId: false };
  }

  const raw = String(rawEmpreendedor).trim();

  // 1. Vínculo direto por ID (preserva tanto empreendedores ativos quanto inativos)
  const byId = empreendedores.find(e => String(e.id) === raw);
  if (byId) {
    const displayName = byId.nome || byId.nomeFantasia || byId.cpfCnpj || byId.id;
    return { id: byId.id, displayName, isUniqueMatch: true, isExactId: true };
  }

  // 2. Registros antigos em texto: busca correspondência por nome, nome fantasia ou documento
  const normalized = raw.toLowerCase();
  const cleanRawDoc = raw.replace(/\D/g, '');
  const matches = empreendedores.filter(e => {
    const nome = String(e.nome || '').trim().toLowerCase();
    const nomeFantasia = String(e.nomeFantasia || '').trim().toLowerCase();
    const cleanEmpDoc = String(e.cpfCnpj || '').replace(/\D/g, '');
    const docMatch = cleanRawDoc.length >= 11 && cleanEmpDoc === cleanRawDoc;
    return (nome && nome === normalized) || (nomeFantasia && nomeFantasia === normalized) || docMatch;
  });

  // Converte para ID somente se houver uma correspondência única
  if (matches.length === 1) {
    const match = matches[0];
    const displayName = match.nome || match.nomeFantasia || raw;
    return { id: match.id, displayName, isUniqueMatch: true, isExactId: false };
  }

  // 3. Ambíguo (mais de uma correspondência) ou sem correspondência:
  // Mantém o texto original visível, sem associar ID
  return { displayName: raw, isUniqueMatch: false, isExactId: false };
}

// Resolução de vínculo entre Barragem e Empreendimento (por ID ou texto legado)
export function resolveDamEmpreendimento(
  rawEmpreendimento: string | undefined | null,
  empreendimentos: any[] = []
): { id?: string; displayName: string; isUniqueMatch: boolean } {
  if (!rawEmpreendimento || !String(rawEmpreendimento).trim()) {
    return { displayName: '—', isUniqueMatch: false };
  }
  const raw = String(rawEmpreendimento).trim();
  // 1. Busca por ID direto
  const byId = empreendimentos.find(e => String(e.id) === raw);
  if (byId) {
    const doc = byId.tipo === 'Rural'
      ? (byId.car ? ` · CAR: ${byId.car}` : '')
      : (byId.escritura ? ` · Escritura: ${byId.escritura}` : '');
    const displayName = `${byId.nome || byId.id}${byId.tipo ? ` (${byId.tipo}${doc})` : ''}`;
    return { id: byId.id, displayName, isUniqueMatch: true };
  }
  // 2. Registros legados por nome exato
  const normalized = raw.toLowerCase();
  const matches = empreendimentos.filter(e => String(e.nome || '').trim().toLowerCase() === normalized);
  if (matches.length === 1) {
    const match = matches[0];
    const doc = match.tipo === 'Rural'
      ? (match.car ? ` · CAR: ${match.car}` : '')
      : (match.escritura ? ` · Escritura: ${match.escritura}` : '');
    const displayName = `${match.nome || match.id}${match.tipo ? ` (${match.tipo}${doc})` : ''}`;
    return { id: match.id, displayName, isUniqueMatch: true };
  }
  return { displayName: raw, isUniqueMatch: false };
}

// Resolução do nome da Barragem para exibição no cadastro de Responsáveis Técnicos
export function resolveDamName(
  damIdOrName: string | undefined | null,
  barragens: any[] = [],
  fallbackName?: string | undefined | null
): string {
  const directFallback = fallbackName && String(fallbackName).trim() ? String(fallbackName).trim() : '';

  if (!damIdOrName || !String(damIdOrName).trim()) {
    return directFallback || '—';
  }

  const raw = String(damIdOrName).trim();

  // 1. Busca por correspondência exata de ID, nome ou processo
  const dam = barragens.find(
    b =>
      String(b.id) === raw ||
      String(b.nome || '').trim().toLowerCase() === raw.toLowerCase() ||
      String(b.processo || '').trim().toLowerCase() === raw.toLowerCase()
  );

  if (dam) {
    return dam.nome || dam.id;
  }

  // 2. Se houver fallbackName informado
  if (directFallback) {
    return directFallback;
  }

  // 3. Mantém o valor bruto original
  return raw;
}

interface FieldConfig {
  name: string;
  label: string;
  type?: 'text' | 'email' | 'select' | 'textarea' | 'date';
  required?: boolean;
  options?: string[];
  full?: boolean;
}

interface ModuleConfig {
  title: string;
  singular: string;
  icon: string;
  search: string[];
  fields: FieldConfig[];
  columns: [string, string][];
}

const emptyData = {
  empreendedores: [] as any[],
  barragens: [] as any[],
  rts: [] as any[],
  revisoes: [] as any[],
  usuarios: [] as any[],
  portarias: [] as any[],
  produtividades: [] as any[],
  municipios: [] as any[]
};

const viewNames: Record<string, string> = {
  home: 'Painel de Controle',
  empreendedores: 'Empreendedores',
  barragens: 'Barragens cadastradas',
  rts: 'Responsáveis Técnicos',
  revisoes: 'Conciliação de cadastros',
  produtividade: 'Produtividade',
  portarias: 'Portarias',
  pendencias: 'Pendências',
  solicitacoes_vistoria: 'Solicitações de Vistoria',
  documentos: 'Documentos',
  mesa_virtual: 'Mesa Virtual',
  usuarios: 'Gerenciar usuários',
  integracao: 'Estrutura de integração',
  referencias: 'Referências centrais'
};

const modules: Record<string, ModuleConfig> = {
  empreendedores: {
    title: 'Empreendedores',
    singular: 'empreendedor',
    icon: '◉',
    search: ['nome', 'cpfCnpj', 'tipoPessoa', 'municipio', 'uf'],
    fields: [
      { name: 'tipoPessoa', label: 'Tipo de pessoa', type: 'select', options: ['Pessoa física', 'Pessoa jurídica'] },
      { name: 'nome', label: 'Nome / Razão social', required: true },
      { name: 'cpfCnpj', label: 'CPF/CNPJ', required: true },
      { name: 'nomeFantasia', label: 'Nome fantasia' },
      { name: 'email', label: 'E-mail', type: 'email' },
      { name: 'telefone', label: 'Telefone' },
      { name: 'uf', label: 'UF' },
      { name: 'municipio', label: 'Município de referência' },
      { name: 'observacoes', label: 'Observações', type: 'textarea', full: true }
    ],
    columns: [
      ['nome', 'Empreendedor'],
      ['empreendimentos', 'Empreendimento / CAR'],
      ['origem', 'Origem'],
      ['situacao', 'Situação']
    ]
  },
  barragens: {
    title: 'Barragens cadastradas',
    singular: 'barragem',
    icon: '▤',
    search: ['nome', 'car', 'municipio', 'empreendedor', 'empreendimento', 'processo'],
    fields: [
      { name: 'nome', label: 'Identificação / nome da barragem', required: true },
      { name: 'car', label: 'CAR/MT' },
      { name: 'municipio', label: 'Município (Mato Grosso)' },
      { name: 'empreendedor', label: 'Empreendedor vinculado' },
      { name: 'empreendimento', label: 'Empreendimento vinculado' },
      { name: 'processo', label: 'Número do processo' },
      { name: 'snisb', label: 'Identificador SNISB' },
      { name: 'cursoAgua', label: 'Curso d’água' },
      { name: 'latitude', label: 'Latitude (GMS ou coordenada original)' },
      { name: 'longitude', label: 'Longitude (GMS ou coordenada original)' },
      { name: 'situacao', label: 'Situação cadastral', type: 'select', options: ['Ativa', 'Inativa', 'Aguardando confirmação'] },
      { name: 'observacoes', label: 'Observações', type: 'textarea', full: true }
    ],
    columns: [
      ['nome', 'Barragem / Processo'],
      ['empreendimento', 'Empreendimento / CAR'],
      ['empreendedor', 'Empreendedor'],
      ['origem', 'Origem'],
      ['situacao', 'Situação']
    ]
  },
  rts: {
    title: 'Responsáveis Técnicos',
    singular: 'responsável técnico',
    icon: '⌘',
    search: ['nome', 'cpf', 'conselho', 'registro', 'especialidades', 'artRrt', 'art', 'barragemVinculada', 'nomeBarragem'],
    fields: [
      { name: 'nome', label: 'Nome completo', required: true },
      { name: 'cpf', label: 'CPF' },
      { name: 'conselho', label: 'Conselho profissional' },
      { name: 'ufConselho', label: 'UF do conselho' },
      { name: 'registro', label: 'Número de registro' },
      { name: 'especialidades', label: 'Especialidades' },
      { name: 'email', label: 'E-mail', type: 'email' },
      { name: 'telefone', label: 'Telefone' },
      { name: 'artRrt', label: 'Número da ART/RRT', required: true },
      { name: 'barragemVinculada', label: 'Barragem vinculada (obrigatório)', required: true },
      { name: 'validade', label: 'Validade da ART/RRT', type: 'date' },
      { name: 'situacao', label: 'Situação', type: 'select', options: ['Ativo', 'Inativo', 'Aguardando confirmação'] },
      { name: 'observacoes', label: 'Observações', type: 'textarea', full: true }
    ],
    columns: [
      ['nome', 'Responsável técnico'],
      ['conselho', 'Conselho / Registro'],
      ['vinculos', 'Vínculos de ART / Barragens'],
      ['origem', 'Origem'],
      ['situacao', 'Situação']
    ]
  },
  usuarios: {
    title: 'Gerenciamento de usuários',
    singular: 'usuário',
    icon: '♙',
    search: ['nome', 'matricula', 'login', 'email', 'papel', 'perfilProfissional', 'setor', 'situacao'],
    fields: [
      { name: 'nome', label: 'Nome completo', required: true },
      { name: 'matricula', label: 'Matrícula funcional', required: true },
      { name: 'login', label: 'Identificação de acesso' },
      { name: 'email', label: 'E-mail institucional', type: 'email', required: true },
      { name: 'perfilProfissional', label: 'Perfil profissional', type: 'select', options: [...PERFIS_PROFISSIONAIS] },
      { name: 'setor', label: 'Setor de lotação', type: 'select', options: [...SETORES] },
      { name: 'papel', label: 'Papel de acesso (RBAC)', type: 'select', options: ['Administrador', 'Analista', 'Usuário', 'Visualizador'] },
      { name: 'situacao', label: 'Situação funcional', type: 'select', options: ['Ativo', 'Inativo', 'Pendente', 'Recusado'] },
      { name: 'observacoes', label: 'Observações', type: 'textarea', full: true }
    ],
    columns: [
      ['nome', 'Servidor'],
      ['contatoPerfil', 'Perfil / Contato'],
      ['origem', 'Origem'],
      ['papelSituacao', 'Papel / Situação']
    ]
  }
};

export default function App() {
  const [db, setDb] = useState<NotificaDatabase>(() => loadNotificaDatabase());

  const [activeView, setActiveView] = useState<string>(() =>
    typeof window !== 'undefined' ? getViewFromPathname(window.location.pathname) : 'home'
  );
  const [menuOpen, setMenuOpen] = useState(false);
  const [searchTerms, setSearchTerms] = useState<Record<string, string>>({});
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  // Estado de Autenticação e RBAC (inicia fechado com menor privilégio)
  const [currentAuthUser, setCurrentAuthUser] = useState<any | null>(null);
  const [currentUserProfile, setCurrentUserProfile] = useState<AuthUserProfile | null>(null);
  const [userRole, setUserRole] = useState<UserRole>('Visualizador');
  const [showLoginModal, setShowLoginModal] = useState(false);
  const [isAuthChecking, setIsAuthChecking] = useState(true);
  const [authConfigured, setAuthConfigured] = useState<boolean>(() => isSupabaseConfigured());
  const [authErrorNotice, setAuthErrorNotice] = useState<string | null>(null);
  const [showChangeOwnPasswordModal, setShowChangeOwnPasswordModal] = useState(false);
  const [isPasswordRecoveryMode, setIsPasswordRecoveryMode] = useState<boolean>(() =>
    typeof window !== 'undefined' ? hasRecoveryTokenInHash(window.location.hash) : false
  );

  // Proteção fail-closed de toda a aplicação:
  // Só renderiza telas internas quando Supabase Auth estiver configurado E houver sessão ativa
  // com cadastro institucional Ativo, papel válido e sem exigência pendente de troca de senha.
  const requiresForcedPasswordChange = Boolean(
    authConfigured &&
      isSupabaseConfigured() &&
      currentAuthUser &&
      currentUserProfile &&
      currentUserProfile.situacao === 'Ativo' &&
      Boolean(
        currentUserProfile.papel &&
          (ALLOWED_USER_ROLES as readonly string[]).includes(currentUserProfile.papel)
      ) &&
      currentUserProfile.forcePasswordChange === true
  );

  const hasValidAuthenticatedAccess =
    authConfigured &&
    isSupabaseConfigured() &&
    Boolean(currentAuthUser) &&
    Boolean(currentUserProfile) &&
    currentUserProfile?.situacao === 'Ativo' &&
    !currentUserProfile?.forcePasswordChange &&
    !isPasswordRecoveryMode &&
    Boolean(
      currentUserProfile?.papel &&
        (ALLOWED_USER_ROLES as readonly string[]).includes(currentUserProfile.papel)
    );

  const navigateToView = (nextView: string, options: { replace?: boolean } = {}) => {
    const resolved = resolveAuthorizedAppView(nextView, {
      userRole,
      enforceAdminGuard: !isAuthChecking && hasValidAuthenticatedAccess
    });
    if (!resolved.allowed) {
      setToastMessage('Acesso restrito: este módulo é exclusivo de Administradores.');
      setTimeout(() => setToastMessage(null), 2800);
      return;
    }
    setActiveView(resolved.view);
    setMenuOpen(false);
    syncBrowserUrlForView(resolved.view, options);
  };

  useEffect(() => {
    return bindPopStateNavigation(nextView => {
      setActiveView(nextView);
      setMenuOpen(false);
    });
  }, []);

  // Estados para aprovação e recusa de solicitações de usuários por Administradores
  const [userToApprove, setUserToApprove] = useState<any | null>(null);
  const [approvalRole, setApprovalRole] = useState<UserRole>('Usuário');
  const [isApproving, setIsApproving] = useState(false);
  const [userToReject, setUserToReject] = useState<any | null>(null);
  const [rejectMotivo, setRejectMotivo] = useState('');
  const [isRejecting, setIsRejecting] = useState(false);
  const [userToResetPassword, setUserToResetPassword] = useState<any | null>(null);
  const [isResettingPassword, setIsResettingPassword] = useState(false);
  const [usuarioSituacaoFilter, setUsuarioSituacaoFilter] = useState<string>('Todos');

  // Estados de Pesquisa Avançada por banco de dados
  const [advancedOpen, setAdvancedOpen] = useState<Record<string, boolean>>({});
  const [empAdvFilters, setEmpAdvFilters] = useState<EmpreendedoresAdvancedFilters>(EMPTY_EMPREENDEDORES_FILTERS);
  const [damAdvFilters, setDamAdvFilters] = useState<BarragensAdvancedFilters>(EMPTY_BARRAGENS_FILTERS);
  const [rtAdvFilters, setRtAdvFilters] = useState<RtsAdvancedFilters>(EMPTY_RTS_FILTERS);
  const [userAdvFilters, setUserAdvFilters] = useState<UsuariosAdvancedFilters>(EMPTY_USUARIOS_FILTERS);
  const [prodAdvFilters, setProdAdvFilters] = useState<ProdutividadeAdvancedFilters>(EMPTY_PRODUTIVIDADE_FILTERS);
  const [portariaAdvFilters, setPortariaAdvFilters] = useState<PortariasAdvancedFilters>(EMPTY_PORTARIAS_FILTERS);

  // Estados para integração com Geoportal SEMA-MT
  const [showGeoportalSyncModal, setShowGeoportalSyncModal] = useState<boolean>(false);
  const [empreendedorSemaModal, setEmpreendedorSemaModal] = useState<any | null>(null);

  // Modals state
  const [viewingRecord, setViewingRecord] = useState<{
    key: string;
    record: any;
    index: number | null;
  } | null>(null);

  const [modalConfig, setModalConfig] = useState<{
    key: string;
    record: any;
    index: number | null;
  } | null>(null);
  const [pendingVistoriaDraft, setPendingVistoriaDraft] =
    useState<SolicitacaoCreatePreFillDraft | null>(null);

  const [prodModalIndex, setProdModalIndex] = useState<number | null | 'new'>(null);
  const [prodModalRecord, setProdModalRecord] = useState<any>({});
  const [portariaModalIndex, setPortariaModalIndex] = useState<number | null | 'new'>(null);
  const [portariaModalRecord, setPortariaModalRecord] = useState<any>({});
  const [viewingUsuario, setViewingUsuario] = useState<any | null>(null);
  const [viewingProdutividade, setViewingProdutividade] = useState<any | null>(null);
  const [viewingPortaria, setViewingPortaria] = useState<any | null>(null);

  // Estado e diagnóstico de conexão com a base central
  const [supabaseStatus, setSupabaseStatus] = useState<SupabaseConnectionStatus>({
    configured: isSupabaseConfigured(),
    connected: false,
    message: isSupabaseConfigured()
      ? 'Aguardando autenticação institucional...'
      : 'Banco de dados central não configurado. Operando exclusivamente no armazenamento local.'
  });
  const [isMigrating, setIsMigrating] = useState(false);
  const [migrationSummary, setMigrationSummary] = useState<{
    totalMigrated: number;
    errorCount: number;
    summaries: MigrationSummary[];
  } | null>(null);
  const [confirmLocalClear, setConfirmLocalClear] = useState(false);
  const [externalIntegrations, setExternalIntegrations] = useState<
    Array<{
      sistema: 'Notifica' | 'Classifica' | 'Fiscaliza';
      descricao: string;
      configurado: boolean;
      variaveis: Array<{
        nome: string;
        rotulo: string;
        tipo: 'url' | 'secret';
        configurada: boolean;
        formatoValido: boolean;
      }>;
    }>
  >([]);
  const [loadingIntegrations, setLoadingIntegrations] = useState(false);
  const [integrationsError, setIntegrationsError] = useState<string | null>(null);
  const [integrationsCheckedAt, setIntegrationsCheckedAt] = useState<string | null>(null);

  // Identificação responsiva da tela (mobile / tablet / desktop)
  const [screenType, setScreenType] = useState<'mobile' | 'tablet' | 'desktop'>(() => {
    if (typeof window === 'undefined') return 'desktop';
    const w = window.innerWidth;
    return w <= 720 ? 'mobile' : w <= 1020 ? 'tablet' : 'desktop';
  });

  useEffect(() => {
    const updateScreen = () => {
      const w = window.innerWidth;
      const next: 'mobile' | 'tablet' | 'desktop' =
        w <= 720 ? 'mobile' : w <= 1020 ? 'tablet' : 'desktop';
      setScreenType(next);
      if (next !== 'mobile') {
        setMenuOpen(false);
      }
    };
    window.addEventListener('resize', updateScreen);
    return () => window.removeEventListener('resize', updateScreen);
  }, []);

  // Paginação global das listagens (padrão 20 itens por página)
  const [listPage, setListPage] = useState<number>(1);
  const [listPageSize, setListPageSize] = useState<PageSizeOption>(20);

  useEffect(() => {
    setListPage(1);
  }, [
    activeView,
    searchTerms,
    usuarioSituacaoFilter,
    empAdvFilters,
    damAdvFilters,
    rtAdvFilters,
    userAdvFilters,
    prodAdvFilters,
    portariaAdvFilters
  ]);

  const fetchExternalIntegrationsStatus = async () => {
    setLoadingIntegrations(true);
    setIntegrationsError(null);
    try {
      const headers: Record<string, string> = { Accept: 'application/json' };
      if (isSupabaseConfigured() && supabase) {
        const { data } = await supabase.auth.getSession();
        const token = data?.session?.access_token;
        if (token) {
          headers.Authorization = `Bearer ${token}`;
        }
      }
      const res = await fetch('/api/integracoes-status', { method: 'GET', headers });
      const payload = await res.json().catch(() => null);
      if (!res.ok || !payload?.sistemas) {
        setIntegrationsError(payload?.error || `Falha ao verificar integrações (HTTP ${res.status}).`);
        return;
      }
      setExternalIntegrations(payload.sistemas);
      setIntegrationsCheckedAt(payload.verificadoEm || new Date().toISOString());
    } catch (err: any) {
      setIntegrationsError(err?.message || 'Erro de comunicação ao verificar variáveis de integração.');
    } finally {
      setLoadingIntegrations(false);
    }
  };

  useEffect(() => {
    if (
      hasValidAuthenticatedAccess &&
      activeView === 'integracao' &&
      userRole === 'Administrador' &&
      currentAuthUser &&
      currentUserProfile?.situacao === 'Ativo' &&
      !currentUserProfile?.forcePasswordChange
    ) {
      fetchExternalIntegrationsStatus();
    }
  }, [hasValidAuthenticatedAccess, activeView, userRole, currentAuthUser, currentUserProfile]);

  // Inicialização do Supabase Auth e verificação estrita da sessão e perfil institucional
  useEffect(() => {
    let active = true;
    let subscription: { unsubscribe: () => void } | null = null;

    const clearSessionState = (notice: string | null = null) => {
      if (!active) return;
      setCurrentAuthUser(null);
      setCurrentUserProfile(null);
      setUserRole('Visualizador');
      setShowLoginModal(false);
      setShowChangeOwnPasswordModal(false);
      setIsPasswordRecoveryMode(false);
      setModalConfig(null);
      setViewingRecord(null);
      setPendingVistoriaDraft(null);
      setAuthErrorNotice(notice);
    };

    async function initAuth() {
      const recoveryHashOnLoad =
        typeof window !== 'undefined' && hasRecoveryTokenInHash(window.location.hash);

      await ensureSupabaseInitialized();
      if (!active) return;

      const configuredNow = isSupabaseConfigured();
      setAuthConfigured(configuredNow);
      setSupabaseStatus({
        configured: configuredNow,
        connected: false,
        message: configuredNow
          ? 'Aguardando autenticação institucional...'
          : 'Banco de dados central não configurado. Operando exclusivamente no armazenamento local.'
      });

      if (!configuredNow || !supabase) {
        if (recoveryHashOnLoad) {
          clearAuthHashFromUrl();
        }
        clearSessionState(null);
        if (active) setIsAuthChecking(false);
        return;
      }

      try {
        const restored = await authService.restoreVerifiedSession();
        if (!active) return;

        if (recoveryHashOnLoad) {
          clearAuthHashFromUrl();
        }

        if (restored.status === 'authenticated' && restored.user && restored.profile) {
          setCurrentAuthUser(restored.user);
          setCurrentUserProfile(restored.profile);
          setUserRole(restored.profile.papel);
          if (recoveryHashOnLoad) {
            setIsPasswordRecoveryMode(true);
          }
          setAuthErrorNotice(null);
        } else if (restored.status === 'blocked' || restored.status === 'expired') {
          clearSessionState(restored.error || 'Sessão inválida ou perfil sem permissão.');
        } else {
          clearSessionState(null);
        }

        const { data: authListener } = supabase.auth.onAuthStateChange(async (event, session) => {
          if (!active) return;

          if (event === 'SIGNED_OUT' || !session?.user) {
            clearSessionState(null);
            return;
          }

          if (
            event === 'PASSWORD_RECOVERY' ||
            event === 'INITIAL_SESSION' ||
            event === 'SIGNED_IN' ||
            event === 'TOKEN_REFRESHED' ||
            event === 'USER_UPDATED'
          ) {
            const isRecoveryEvent =
              event === 'PASSWORD_RECOVERY' ||
              (typeof window !== 'undefined' && hasRecoveryTokenInHash(window.location.hash));
            if (isRecoveryEvent) {
              setIsPasswordRecoveryMode(true);
              clearAuthHashFromUrl();
            }

            const profRes = await authService.resolveVerifiedProfile(
              session.user.id,
              session.access_token
            );
            if (!active) return;

            if (profRes.profile) {
              setCurrentAuthUser(session.user);
              setCurrentUserProfile(profRes.profile);
              setUserRole(profRes.profile.papel);
              setAuthErrorNotice(null);
              setShowLoginModal(false);
            } else {
              if (profRes.code !== 'NETWORK_ERROR') {
                await authService.logout();
              }
              clearSessionState(
                profRes.error || 'Conta autenticada sem perfil institucional ativo autorizado.'
              );
            }
          }
        });

        subscription = authListener?.subscription ?? null;
      } catch {
        if (recoveryHashOnLoad) {
          clearAuthHashFromUrl();
        }
        clearSessionState(
          'Não foi possível validar a sessão institucional no momento. Faça login novamente.'
        );
      } finally {
        if (active) setIsAuthChecking(false);
      }
    }

    initAuth();

    return () => {
      active = false;
      subscription?.unsubscribe();
    };
  }, []);

  // Proteção de rotas administrativas (Usuários e Estrutura de Integração)
  useEffect(() => {
    if (isAuthChecking || !hasValidAuthenticatedAccess) {
      return;
    }
    const resolved = resolveAuthorizedAppView(activeView, {
      userRole,
      enforceAdminGuard: true
    });
    if (!resolved.allowed) {
      navigateToView('home', { replace: true });
      showToast('Acesso restrito: este módulo é exclusivo de Administradores.');
    }
  }, [isAuthChecking, hasValidAuthenticatedAccess, activeView, userRole]);

  // Normaliza URL canônica e título da página quando autenticado
  useEffect(() => {
    if (isAuthChecking || !hasValidAuthenticatedAccess) {
      return;
    }
    if (!window.location.search && !window.location.hash) {
      syncBrowserUrlForView(activeView, { replace: true });
    }
    const label = viewNames[activeView];
    document.title =
      activeView === 'home' || !label
        ? 'Administra Barragens — CSB / SEMA-MT'
        : `${label} — Administra Barragens`;
  }, [isAuthChecking, hasValidAuthenticatedAccess, activeView]);

  // Consulta e sincronização de dados com Supabase:
  // EXCLUSIVAMENTE executada após autenticação válida com perfil Ativo e papel válido.
  useEffect(() => {
    const isVerifiedActive =
      isSupabaseConfigured() &&
      Boolean(currentAuthUser) &&
      currentUserProfile?.situacao === 'Ativo' &&
      !currentUserProfile?.forcePasswordChange &&
      Boolean(currentUserProfile?.papel && (ALLOWED_USER_ROLES as readonly string[]).includes(currentUserProfile.papel));

    if (isVerifiedActive) {
      checkSupabaseConnection().then(status => {
        setSupabaseStatus(status);
        if (status.connected) {
          notificaDataService.fetchRemoteDatabase().then(res => {
            if (res.success && res.db) {
              const remoteTotal = Object.values(res.db).reduce(
                (acc: number, arr: any[]) => acc + (Array.isArray(arr) ? arr.length : 0),
                0
              );
              setDb(res.db);
              saveNotificaDatabase(res.db);
              if (remoteTotal > 0) {
                showToast(`Base central sincronizada (${remoteTotal} registros carregados).`);
              }
            } else if (res.error) {
              showToast(`Aviso da base central: ${res.error}`);
            }
          });
        }
      });
    }
  }, [currentAuthUser, currentUserProfile]);

  // Persistência local desacoplada das telas (sempre preserva cópia local offline)
  useEffect(() => {
    saveNotificaDatabase(db);
  }, [db]);

  const showToast = (message: string) => {
    setToastMessage(message);
    setTimeout(() => setToastMessage(null), 2800);
  };

  const formatDate = (value: any) => {
    if (!value) return '—';
    const date = new Date(`${value}T00:00:00`);
    return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleDateString('pt-BR');
  };

  const valueLabel = (value: any) => {
    if (value === undefined || value === null || value === '') return '—';
    return String(value);
  };

  // General Collection Modal
  const handleOpenRecordModal = (key: string, index: number | null = null) => {
    if (userRole === 'Visualizador') {
      showToast('Perfil Visualizador possui acesso somente leitura.');
      return;
    }
    if (key === 'usuarios' && userRole !== 'Administrador') {
      showToast('Apenas Administradores têm permissão para gerenciar usuários.');
      return;
    }
    const list = db[key as keyof typeof db] || [];
    const record = index === null ? {} : { ...(list[index] as any) };
    if (key === 'barragens' && record.empreendedor) {
      const resolved = resolveDamEntrepreneur(record.empreendedor, db.empreendedores);
      if (resolved.isUniqueMatch && resolved.id) {
        record.empreendedor = resolved.id;
      }
    }
    setModalConfig({ key, record, index });
  };

  const handleSaveRecord = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!modalConfig) return;
    if (userRole === 'Visualizador') {
      showToast('Perfil Visualizador não possui permissão para salvar alterações.');
      return;
    }
    if (modalConfig.key === 'usuarios' && userRole !== 'Administrador') {
      showToast('Apenas Administradores têm permissão para alterar usuários.');
      return;
    }

    const { key, index } = modalConfig;
    const formData = new FormData(e.currentTarget);
    const record: any = { ...(modalConfig.record || {}) };

    modules[key].fields.forEach(field => {
      record[field.name] = String(formData.get(field.name) || '').trim();
    });

    if (key === 'barragens' && record.empreendedor) {
      const resolved = resolveDamEntrepreneur(record.empreendedor, db.empreendedores);
      if (resolved.isUniqueMatch && resolved.id) {
        record.empreendedor = resolved.id;
      }
    }

    record.id = modalConfig.record.id || (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()));
    record.createdAt = modalConfig.record.createdAt || new Date().toISOString();
    record.updatedAt = new Date().toISOString();
    record.situacao = record.situacao || (key === 'usuarios' ? 'Ativo' : 'Aguardando confirmação');

    if (
      key === 'usuarios' &&
      db.usuarios.some(
        (item: any, i: number) =>
          item.login?.toLowerCase() === record.login.toLowerCase() && i !== index
      )
    ) {
      showToast('Essa identificação de acesso já está cadastrada.');
      return;
    }

    const currentList = [...(db[key as keyof typeof db] || [])];
    if (index === null) {
      currentList.unshift(record);
    } else {
      currentList[index] = record;
    }

    setDb(prev => ({ ...prev, [key]: currentList }));
    setModalConfig(null);

    notificaDataService.saveRecord(db, key as any, record, index, currentAuthUser?.id).then(res => {
      if (res.savedRemote) {
        showToast('Cadastro salvo na base central e no cache local.');
      } else if (res.error) {
        showToast(`Salvo localmente. Aviso da base central: ${res.error}`);
      } else {
        showToast('Cadastro salvo neste navegador.');
      }
    });
  };

  const handleSaveCustomRecord = (savedRecord: any, remoteAlreadySaved = false) => {
    if (!modalConfig) return;
    if (userRole === 'Visualizador') {
      showToast('Perfil Visualizador não possui permissão para salvar alterações.');
      return;
    }
    const { key, index } = modalConfig;
    if (key === 'usuarios' && userRole !== 'Administrador') {
      showToast('Apenas Administradores têm permissão para alterar usuários.');
      return;
    }

    savedRecord.id = savedRecord.id || modalConfig.record.id || (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()));
    savedRecord.createdAt = modalConfig.record.createdAt || savedRecord.createdAt || new Date().toISOString();
    savedRecord.updatedAt = savedRecord.updatedAt || new Date().toISOString();
    savedRecord.situacao = savedRecord.situacao || 'Ativo';

    const currentList = [...(db[key as keyof typeof db] || [])];
    if (index === null) {
      currentList.unshift(savedRecord);
    } else {
      currentList[index] = savedRecord;
    }

    const updatedLocalDb = { ...db, [key]: currentList };
    setDb(updatedLocalDb);
    setModalConfig(null);

    if (remoteAlreadySaved) {
      saveNotificaDatabase(updatedLocalDb);
      showToast('Usuário cadastrado no servidor com troca obrigatória de senha no primeiro acesso.');
      return;
    }

    notificaDataService.saveRecord(db, key as any, savedRecord, index, currentAuthUser?.id).then(res => {
      if (res.savedRemote) {
        showToast('Cadastro salvo na base central e no cache local.');
      } else if (res.error) {
        showToast(`Salvo localmente. Aviso da base central: ${res.error}`);
      } else {
        showToast('Cadastro salvo neste navegador.');
      }
    });
  };

  const handleCreateEmpreendedorFromVinculo = async (
    newEmp: any
  ): Promise<{ success: boolean; error?: string; record?: any }> => {
    const res = await notificaDataService.saveRecord(
      db,
      'empreendedores',
      newEmp,
      null,
      currentAuthUser?.id
    );
    if (isSupabaseConfigured() && !res.savedRemote && res.error) {
      return { success: false, error: res.error };
    }
    setDb(res.updatedDb);
    showToast(
      res.savedRemote
        ? 'Novo empreendedor criado na base central.'
        : 'Novo empreendedor salvo localmente.'
    );
    return { success: true, record: res.updatedDb.empreendedores[0] || newEmp };
  };

  const handleSyncBarragemFromVinculo = (
    updatedRecord: any,
    remoteAlreadyUpdated = false
  ) => {
    const idxById = db.barragens.findIndex(
      b => String(b.id) === String(updatedRecord.id)
    );
    const targetIdx = idxById >= 0 ? idxById : modalConfig?.index ?? null;

    if (remoteAlreadyUpdated) {
      setDb(prev => {
        const nextList = [...prev.barragens];
        if (targetIdx !== null && targetIdx >= 0 && targetIdx < nextList.length) {
          nextList[targetIdx] = updatedRecord;
        } else {
          nextList.unshift(updatedRecord);
        }
        const nextDb = { ...prev, barragens: nextList };
        saveNotificaDatabase(nextDb);
        return nextDb;
      });
      showToast('Vínculo e campos SEMA-MT gravados com proveniência na base central.');
      return;
    }

    notificaDataService
      .saveRecord(db, 'barragens', updatedRecord, targetIdx, currentAuthUser?.id)
      .then(res => {
        setDb(res.updatedDb);
        if (res.savedRemote) {
          showToast('Vínculo e campos da barragem salvos na base central.');
        } else if (res.error) {
          showToast(`Salvo localmente. Aviso da base central: ${res.error}`);
        } else {
          showToast('Vínculo e campos da barragem salvos localmente.');
        }
      });
  };

  const handleRegistrarConciliacao = async (
    submission: ConciliacaoDecisaoSubmission
  ): Promise<{ success: boolean; error?: string }> => {
    if (userRole === 'Visualizador') {
      return {
        success: false,
        error: 'Perfil Visualizador não possui permissão para registrar alterações.'
      };
    }

    const res = await gravarConciliacaoAssistidaServidor({
      alvoTipo: submission.alvoTipo,
      barragemId: String(submission.barragem.id),
      acao: submission.acao,
      classificacao: submission.classificacao,
      justificativa: submission.justificativa,
      masterUpdatedAtSnapshot: submission.masterUpdatedAtSnapshot,
      masterEmpreendedorIdSnapshot: submission.masterEmpreendedorIdSnapshot,
      selectedEmpreendedorId: submission.selectedEmpreendedorId,
      selectedRtId: submission.selectedRtId,
      selectedRtArt: submission.selectedRtArt,
      selectedRtUpdatedAtSnapshot: submission.selectedRtUpdatedAtSnapshot,
      auditoriaId: submission.selectedSemaFeature?.auditoriaId,
      vincularCarDaSema: submission.vincularCarDaSema,
      semaCar:
        submission.selectedSemaFeature?.car ||
        submission.selectedSemaFeature?.carFederal ||
        undefined,
      auditPayload: submission.auditPayload
    });

    if (!res.success) {
      return {
        success: false,
        error:
          res.error ||
          'Falha ao gravar decisão e auditoria no servidor. Nenhuma alteração foi aplicada.'
      };
    }

    try {
      const reloadRes = await notificaDataService.fetchRemoteDatabase();
      if (reloadRes.success && reloadRes.db) {
        setDb(reloadRes.db);
        saveNotificaDatabase(reloadRes.db);
      }
    } catch {
      // Caso o recarregamento falhe momentaneamente, a transação já foi confirmada no servidor.
    }

    if (submission.acao === 'vincular') {
      showToast('Vínculo confirmado com auditoria registrada.');
    } else if (submission.acao === 'rejeitar') {
      showToast('Sugestão rejeitada com justificativa auditada; cadastro mestre preservado.');
    } else {
      showToast('Caso encaminhado para análise complementar.');
    }

    return { success: true };
  };

  const handleArchiveRecord = (key: string, index: number) => {
    if (userRole === 'Visualizador') {
      showToast('Perfil Visualizador não possui permissão para inativar registros.');
      return;
    }
    if (key === 'usuarios' && userRole !== 'Administrador') {
      showToast('Apenas Administradores têm permissão para inativar usuários.');
      return;
    }
    const list = [...(db[key as keyof typeof db] || [])];
    const record: any = list[index];

    // Verificação de permissão para Usuário
    if ((userRole === 'Usuário' || userRole === 'Analista') && record.createdBy && currentAuthUser?.id && record.createdBy !== currentAuthUser.id) {
      showToast('Apenas o autor do registro ou um Administrador pode inativar este item.');
      return;
    }

    const label = record.nome || record.login || record.nomeFantasia || 'este registro';
    if (!confirm(`Inativar “${label}”? O registro será mantido na base.`)) return;

    record.situacao = 'Inativo';
    record.updatedAt = new Date().toISOString();
    list[index] = record;

    setDb(prev => ({ ...prev, [key]: list }));

    notificaDataService.saveRecord(db, key as any, record, index, currentAuthUser?.id).then(res => {
      if (res.savedRemote) {
        showToast('Registro inativado na base central; os dados foram preservados.');
      } else if (res.error) {
        showToast(`Inativado localmente. Aviso da base central: ${res.error}`);
      } else {
        showToast('Registro inativado; os dados foram preservados.');
      }
    });
  };

  const handleDeleteRecord = (key: string, index: number) => {
    if (userRole !== 'Administrador') {
      showToast('Apenas Administradores têm permissão para excluir registros.');
      return;
    }

    const list = [...(db[key as keyof typeof db] || [])];
    const record: any = list[index];
    const label = record.nome || record.login || record.nomeFantasia || 'este registro';
    if (!confirm(`Confirma a exclusão definitiva de “${label}”? Esta ação é permanente.`)) return;

    notificaDataService.deleteRecord(db, key as any, index).then(res => {
      setDb(res.updatedDb);
      if (res.deletedRemote) {
        showToast('Registro excluído da base central e do cache local.');
      } else if (res.error) {
        showToast(`Removido localmente. Aviso da base central: ${res.error}`);
      } else {
        showToast('Registro excluído localmente.');
      }
    });
  };

  // Productivity
  const handleOpenProductivityModal = (index: number | null = null) => {
    if (userRole === 'Visualizador') {
      showToast('Perfil Visualizador possui acesso somente leitura.');
      return;
    }
    const record = index === null ? {} : { ...db.produtividades[index] };
    setProdModalIndex(index === null ? 'new' : index);
    setProdModalRecord(record);
  };

  const handleSaveProductivity = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (userRole === 'Visualizador') {
      showToast('Perfil Visualizador não possui permissão para salvar lançamentos.');
      return;
    }
    const formData = new FormData(e.currentTarget);
    const kind = String(formData.get('kind') || 'scored') as 'scored' | 'unscored' | 'extra';
    const serverName = String(formData.get('serverName') || '').trim();
    const date = String(formData.get('date') || '');
    const prior: any = prodModalIndex === 'new' ? {} : db.produtividades[prodModalIndex as number] || {};

    if (kind === 'extra') {
      const requestedPoints = Number(formData.get('requestedPoints') || 0);
      if (!formData.get('extraOrder') || !formData.get('extraApproval')) {
        showToast('Para atividade extra, informe a ordem de serviço e a aprovação prévia formal.');
        return;
      }
      if (!Number.isInteger(requestedPoints) || requestedPoints < 1 || requestedPoints > 8) {
        showToast('A atividade extra deve ser informada entre 1 e 8 pontos.');
        return;
      }
    }

    const product = SURH_PRODUCTS.find(item => item.code === String(formData.get('productCode') || ''));
    if (kind === 'scored' && !product) {
      showToast('Selecione um produto do Anexo I – SURH.');
      return;
    }

    const unscoredType = String(formData.get('unscoredType') || '');
    const unscoredDescription = String(formData.get('unscoredDescription') || '').trim();
    if (kind === 'unscored' && unscoredType === 'Outro' && !unscoredDescription) {
      showToast('Descreva a atividade sem pontuação.');
      return;
    }

    const record = {
      id: prior.id || (crypto.randomUUID ? crypto.randomUUID() : String(Date.now())),
      date,
      serverName,
      unit: String(formData.get('unit') || '').trim(),
      kind,
      productCode: kind === 'scored' ? product!.code : kind === 'extra' ? 'ART. 8º' : '',
      productTitle:
        kind === 'scored'
          ? product!.title
          : kind === 'extra'
          ? 'Atividade extra de gestão — art. 8º'
          : unscoredType === 'Ofício'
          ? 'Ofício — atividade sem pontuação'
          : unscoredDescription,
      unitPoints: kind === 'scored' ? product!.points : 0,
      quantity: kind === 'scored' ? Math.max(1, Number(formData.get('quantity') || 1)) : 1,
      unscoredType: kind === 'unscored' ? unscoredType : '',
      unscoredDescription: kind === 'unscored' ? unscoredDescription || unscoredType : '',
      sourceType: (String(formData.get('sourceType') || 'manual') as 'manual' | 'system'),
      sourceName: String(formData.get('sourceName') || '').trim(),
      processRef: String(formData.get('processRef') || '').trim(),
      documentRef: String(formData.get('documentRef') || '').trim(),
      description: String(formData.get('description') || '').trim(),
      notes: String(formData.get('notes') || '').trim(),
      requestedPoints: kind === 'extra' ? Number(formData.get('requestedPoints') || 0) : 0,
      approvedPoints: prior.approvedPoints || 0,
      extraOrder: kind === 'extra' ? String(formData.get('extraOrder') || '').trim() : '',
      extraApproval: kind === 'extra' ? String(formData.get('extraApproval') || '').trim() : '',
      extraStatus: kind === 'extra' ? prior.extraStatus || 'Pendente' : '',
      coordinator: prior.coordinator || '',
      reviewedAt: prior.reviewedAt || '',
      inOfficialSheet: prior.inOfficialSheet || false,
      officialSheetAt: prior.officialSheetAt || '',
      createdAt: prior.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    const duplicate = db.produtividades.some(
      (item: any, i: number) =>
        i !== (prodModalIndex === 'new' ? -1 : prodModalIndex) &&
        item.serverName?.trim().toLowerCase() === serverName.toLowerCase() &&
        item.date === date &&
        item.productCode === record.productCode &&
        item.processRef?.trim().toLowerCase() === record.processRef.toLowerCase() &&
        item.documentRef?.trim().toLowerCase() === record.documentRef.toLowerCase()
    );

    if (
      duplicate &&
      !confirm('Há um lançamento com o mesmo servidor, data, produto e referência. Deseja salvar mesmo assim?')
    ) {
      return;
    }

    const list = [...db.produtividades];
    if (prodModalIndex === 'new') {
      list.unshift(record);
    } else {
      list[prodModalIndex as number] = record;
    }

    setDb(prev => ({ ...prev, produtividades: list }));
    setProdModalIndex(null);

    notificaDataService.saveRecord(db, 'produtividades', record, prodModalIndex, currentAuthUser?.id).then(res => {
      if (res.savedRemote) {
        showToast('Lançamento salvo na base central e no cache local.');
      } else if (res.error) {
        showToast(`Salvo localmente. Aviso da base central: ${res.error}`);
      } else {
        showToast('Lançamento salvo neste navegador.');
      }
    });
  };

  const handleReviewExtra = (index: number, approve: boolean) => {
    const list = [...db.produtividades];
    const record: any = list[index];
    if (!record || record.kind !== 'extra' || (record.extraStatus !== 'Pendente' && record.extraStatus !== 'Aguardando validação')) return;

    const coordinator = prompt('Nome do coordenador responsável pela decisão:');
    if (!coordinator || !coordinator.trim()) {
      showToast('Informe quem registrou a decisão.');
      return;
    }

    if (approve) {
      const pointsInput = prompt(
        `Pontos a aprovar para ${record.serverName}, em ${formatDate(record.date)}. Máximo de 8 pontos por dia:`,
        String(record.requestedPoints)
      );
      if (pointsInput === null) return;

      const approvedPoints = Number(pointsInput);
      if (!Number.isInteger(approvedPoints) || approvedPoints < 1 || approvedPoints > 8) {
        showToast('Informe uma pontuação inteira entre 1 e 8.');
        return;
      }

      const sameDayApproved = db.produtividades
        .filter(
          (item: any, i: number) =>
            i !== index &&
            item.kind === 'extra' &&
            item.extraStatus === 'Aprovada' &&
            item.date === record.date &&
            item.serverName?.trim().toLowerCase() === record.serverName?.trim().toLowerCase()
        )
        .reduce((sum: number, item: any) => sum + Number(item.approvedPoints || 0), 0);

      if (sameDayApproved + approvedPoints > 8) {
        showToast(
          `O limite do art. 8º é 8 pontos por servidor/dia. Já há ${sameDayApproved} ponto(s) extra aprovado(s) nesta data.`
        );
        return;
      }

      record.approvedPoints = approvedPoints;
      record.extraStatus = 'Aprovada';
    } else {
      record.approvedPoints = 0;
      record.extraStatus = 'Não aprovada';
    }

    record.coordinator = coordinator.trim();
    record.reviewedAt = new Date().toISOString();
    record.updatedAt = new Date().toISOString();
    list[index] = record;

    setDb(prev => ({ ...prev, produtividades: list }));

    notificaDataService.saveRecord(db, 'produtividades', record, index).then(res => {
      if (res.savedRemote) {
        showToast(approve ? 'Atividade extra validada e sincronizada na base central.' : 'Atividade não aprovada e sincronizada.');
      } else if (res.error) {
        showToast(`Salvo localmente. Aviso da base central: ${res.error}`);
      } else {
        showToast(approve ? 'Atividade extra validada.' : 'Atividade extra marcada como não aprovada.');
      }
    });
  };

  const handleToggleOfficialSheet = (index: number, checked: boolean) => {
    if (userRole === 'Visualizador') {
      showToast('Perfil Visualizador possui acesso somente leitura.');
      return;
    }
    const list = [...db.produtividades];
    const record = list[index];
    if (!record) return;

    record.inOfficialSheet = checked;
    record.officialSheetAt = checked ? new Date().toISOString() : '';
    record.updatedAt = new Date().toISOString();
    list[index] = record;

    setDb(prev => ({ ...prev, produtividades: list }));

    notificaDataService.saveRecord(db, 'produtividades', record, index).then(res => {
      if (res.error) {
        showToast(`Alterado localmente. Aviso da base central: ${res.error}`);
      }
    });
  };

  const handleDeleteProductivity = (index: number) => {
    if (userRole === 'Visualizador') {
      showToast('Perfil Visualizador não possui permissão para excluir lançamentos.');
      return;
    }
    if (!confirm('Excluir este lançamento de produtividade?')) return;
    const list = [...db.produtividades];
    list.splice(index, 1);
    setDb(prev => ({ ...prev, produtividades: list }));

    notificaDataService.deleteRecord(db, 'produtividades', index).then(res => {
      if (res.deletedRemote) {
        showToast('Lançamento excluído na base central e localmente.');
      } else if (res.error) {
        showToast(`Excluído localmente. Aviso da base central: ${res.error}`);
      } else {
        showToast('Lançamento excluído.');
      }
    });
  };

  // Portarias
  const handleOpenPortariaModal = (index: number | null = null) => {
    if (userRole === 'Visualizador') {
      showToast('Perfil Visualizador possui acesso somente leitura.');
      return;
    }
    const record = index === null ? {} : { ...db.portarias[index] };
    setPortariaModalIndex(index === null ? 'new' : index);
    setPortariaModalRecord(record);
  };

  const handleSavePortaria = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (userRole === 'Visualizador') {
      showToast('Perfil Visualizador não possui permissão para salvar Portarias.');
      return;
    }
    const formData = new FormData(e.currentTarget);
    const prior: any = portariaModalIndex === 'new' ? {} : db.portarias[portariaModalIndex as number] || {};

    const secretarySigned = formData.get('secretarySigned') === 'on';
    const extractPublished = formData.get('extractPublished') === 'on';
    const orderPublished = formData.get('orderPublished') === 'on';
    const complete = secretarySigned && extractPublished && orderPublished;

    const record = {
      id: prior.id || (crypto.randomUUID ? crypto.randomUUID() : String(Date.now())),
      processNumber: String(formData.get('processNumber') || '').trim(),
      orderNumber: String(formData.get('orderNumber') || '').trim(),
      sentDate: String(formData.get('sentDate') || ''),
      finalDate: String(formData.get('finalDate') || '') || (complete ? new Date().toISOString().slice(0, 10) : ''),
      secretarySigned,
      extractPublished,
      orderPublished,
      draft: formData.get('draft') === 'on',
      notes: String(formData.get('notes') || '').trim(),
      createdAt: prior.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    const list = [...db.portarias];
    if (portariaModalIndex === 'new') {
      list.unshift(record);
    } else {
      list[portariaModalIndex as number] = record;
    }

    setDb(prev => ({ ...prev, portarias: list }));
    setPortariaModalIndex(null);

    notificaDataService.saveRecord(db, 'portarias', record, portariaModalIndex, currentAuthUser?.id).then(res => {
      if (res.savedRemote) {
        showToast('Trâmite de Portaria salvo na base central e no cache local.');
      } else if (res.error) {
        showToast(`Salvo localmente. Aviso da base central: ${res.error}`);
      } else {
        showToast('Trâmite de Portaria salvo neste navegador.');
      }
    });
  };

  const handleDeletePortaria = (index: number) => {
    if (userRole === 'Visualizador') {
      showToast('Perfil Visualizador não possui permissão para excluir trâmites.');
      return;
    }
    if (!confirm('Excluir este trâmite de Portaria?')) return;
    const list = [...db.portarias];
    list.splice(index, 1);
    setDb(prev => ({ ...prev, portarias: list }));

    notificaDataService.deleteRecord(db, 'portarias', index).then(res => {
      if (res.deletedRemote) {
        showToast('Trâmite removido na base central e localmente.');
      } else if (res.error) {
        showToast(`Removido localmente. Aviso da base central: ${res.error}`);
      } else {
        showToast('Trâmite removido.');
      }
    });
  };

  const handleConfirmApproval = async () => {
    if (!userToApprove) return;
    setIsApproving(true);
    try {
      const res = await authService.approveUser(userToApprove.id, approvalRole);
      if (!res.success) {
        showToast(`Erro na aprovação: ${res.error}`);
      } else {
        const updatedUsuarios = db.usuarios.map(u => {
          if (u.id === userToApprove.id) {
            return {
              ...u,
              papel: approvalRole,
              situacao: 'Ativo' as const,
              status: 'Ativo' as const,
              authUserId: res.authUserId || u.authUserId
            };
          }
          return u;
        });
        const newDb = { ...db, usuarios: updatedUsuarios };
        setDb(newDb);
        saveNotificaDatabase(newDb);
        showToast(res.message || 'Usuário aprovado e credencial provisionada com sucesso!');
        setUserToApprove(null);
      }
    } catch (err: any) {
      showToast(`Falha na aprovação: ${err?.message}`);
    } finally {
      setIsApproving(false);
    }
  };

  const handleConfirmRejection = async () => {
    if (!userToReject) return;
    setIsRejecting(true);
    try {
      const res = await authService.rejectUser(userToReject.id, rejectMotivo);
      if (!res.success) {
        showToast(`Erro ao recusar: ${res.error}`);
      } else {
        const updatedUsuarios = db.usuarios.map(u => {
          if (u.id === userToReject.id) {
            return {
              ...u,
              situacao: 'Recusado' as const,
              status: 'Inativo' as const,
              observacoes: rejectMotivo ? `${u.observacoes ? u.observacoes + ' ' : ''}[Recusa: ${rejectMotivo}]` : u.observacoes
            };
          }
          return u;
        });
        const newDb = { ...db, usuarios: updatedUsuarios };
        setDb(newDb);
        saveNotificaDatabase(newDb);
        showToast('Solicitação de acesso recusada.');
        setUserToReject(null);
      }
    } catch (err: any) {
      showToast(`Falha ao recusar: ${err?.message}`);
    } finally {
      setIsRejecting(false);
    }
  };

  const handleConfirmResetPassword = async () => {
    if (!userToResetPassword) return;
    setIsResettingPassword(true);
    try {
      const res = await authService.adminResetUserPassword(
        userToResetPassword.id,
        userToResetPassword.authUserId
      );
      if (!res.success) {
        showToast(`Erro ao redefinir senha: ${res.error}`);
      } else {
        const updatedUsuarios = db.usuarios.map(u => {
          if (u.id === userToResetPassword.id) {
            return {
              ...u,
              forcePasswordChange: true
            };
          }
          return u;
        });
        const newDb = { ...db, usuarios: updatedUsuarios };
        setDb(newDb);
        saveNotificaDatabase(newDb);
        showToast(res.message || 'Senha redefinida para a senha temporária institucional.');
        setUserToResetPassword(null);
      }
    } catch (err: any) {
      showToast(`Falha ao redefinir senha: ${err?.message}`);
    } finally {
      setIsResettingPassword(false);
    }
  };

  const conciliacaoPendencias = computeConciliacaoPendencias(db.empreendedores, db.barragens);
  const pendingReviewsCount =
    db.revisoes.filter((item: any) => item.situacao === 'Pendente').length +
    conciliacaoPendencias.empreendedoresSemBarragens.length +
    conciliacaoPendencias.barragensSemEmpreendedor.length;

  if (!hasValidAuthenticatedAccess) {
    if (isAuthChecking) {
      return (
        <div
          style={{
            minHeight: '100vh',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            background: '#064e3b',
            color: '#ffffff',
            fontFamily: 'Inter, system-ui, sans-serif'
          }}
        >
          <div style={{ fontSize: '32px', marginBottom: '12px' }}>⚖</div>
          <div style={{ fontSize: '16px', fontWeight: 700, letterSpacing: '0.04em' }}>ADMINISTRA-CSB</div>
          <div style={{ fontSize: '13.5px', opacity: 0.92, marginTop: '6px' }}>Verificando autenticação institucional...</div>
        </div>
      );
    }

    if ((requiresForcedPasswordChange || isPasswordRecoveryMode) && currentUserProfile) {
      return (
        <ForcePasswordChangePage
          profile={currentUserProfile}
          mode={isPasswordRecoveryMode ? 'recovery' : 'forced'}
          onRecoveryRequiresForcedChange={(updatedProfile) => {
            setCurrentUserProfile(updatedProfile);
            setUserRole(updatedProfile.papel);
            setIsPasswordRecoveryMode(false);
            setAuthErrorNotice(null);
            clearAuthHashFromUrl();
          }}
          onPasswordChanged={(updatedProfile) => {
            if (updatedProfile.forcePasswordChange) {
              setCurrentUserProfile(updatedProfile);
              setUserRole(updatedProfile.papel);
              setIsPasswordRecoveryMode(false);
              setAuthErrorNotice(null);
              clearAuthHashFromUrl();
              return;
            }
            setCurrentUserProfile(updatedProfile);
            setUserRole(updatedProfile.papel);
            setIsPasswordRecoveryMode(false);
            setAuthErrorNotice(null);
            clearAuthHashFromUrl();
          }}
          onLogout={async () => {
            await authService.logout();
            setCurrentAuthUser(null);
            setCurrentUserProfile(null);
            setUserRole('Visualizador');
            setIsPasswordRecoveryMode(false);
            setAuthErrorNotice(null);
            setShowLoginModal(false);
            clearAuthHashFromUrl();
          }}
        />
      );
    }

    const pendingNotice =
      authErrorNotice ||
      (currentAuthUser && currentUserProfile?.situacao === 'Pendente'
        ? 'Sua solicitação de acesso está aguardando aprovação da Administração da CSB. Você poderá acessar o sistema assim que seu cadastro for ativado.'
        : currentAuthUser && currentUserProfile?.situacao === 'Recusado'
        ? 'Sua solicitação de acesso foi recusada pela Administração da CSB.'
        : null);

    return (
      <LoginPage
        onLoginSuccess={(user, profile) => {
          if (!profile || profile.situacao !== 'Ativo' || !(ALLOWED_USER_ROLES as readonly string[]).includes(profile.papel)) {
            setAuthErrorNotice('Perfil institucional inválido ou inativo.');
            return;
          }
          setAuthErrorNotice(null);
          setCurrentAuthUser(user);
          setCurrentUserProfile(profile);
          setUserRole(profile.papel);
        }}
        pendingNotice={pendingNotice}
        authConfigured={authConfigured}
      />
    );
  }

  return (
    <div className="shell" data-screen={screenType}>
      {/* Toast Notification */}
      {toastMessage && (
        <div
          style={{
            position: 'fixed',
            right: '16px',
            bottom: '16px',
            maxWidth: 'calc(100vw - 32px)',
            zIndex: 100,
            padding: '12px 16px',
            borderRadius: '10px',
            background: '#0f172a',
            color: 'white',
            fontSize: '13.5px',
            fontWeight: 700,
            boxShadow: '0 10px 30px #0f172a35'
          }}
        >
          {toastMessage}
        </div>
      )}

      {/* Mobile Overlay */}
      <div
        className={`mobile-overlay ${menuOpen ? 'show' : ''}`}
        id="overlay"
        onClick={() => setMenuOpen(false)}
      />

      {/* Sidebar Navigation */}
      <aside className={`sidebar ${menuOpen ? 'open' : ''}`} id="sidebar">
        <div className="brand">
          <div className="brand-lockup">
            <div className="logo">
              <img src="/assets/aistudio/SISBAM-MT_S__DESENHO_76e8031e.png" alt="Logo CSB" className="logo-img" />
            </div>
            <div>
              <h1>
                ADMINISTRA<br />
                <span>BARRAGENS</span>
              </h1>
              <small>SEMA/MT · SURH · CSB</small>
            </div>
          </div>
        </div>

        <div className="userbox">
          <div className="avatar" id="sideAvatar">
            {currentUserProfile?.nome?.charAt(0)?.toUpperCase() || 'S'}
          </div>
          <div>
            <strong id="sideName">{currentUserProfile?.nome || currentUserProfile?.login || 'Servidor SEMA'}</strong>
            <small id="sideRole">{currentUserProfile?.perfilProfissional || (userRole === 'Administrador' ? 'Administrador do Sistema' : userRole)}</small>
          </div>
        </div>

        <nav className="nav" id="nav">
          <div className="nav-label">Visão geral</div>
          <button
            className={`navbtn ${activeView === 'home' ? 'active' : ''}`}
            onClick={() => navigateToView('home')}
          >
            <span className="nav-ico">◫</span>Painel de Controle
          </button>

          <div className="nav-label">Cadastros centrais</div>
          <button
            className={`navbtn ${activeView === 'empreendedores' ? 'active' : ''}`}
            onClick={() => navigateToView('empreendedores')}
          >
            <span className="nav-ico">◉</span>Empreendedores
          </button>
          <button
            className={`navbtn ${activeView === 'barragens' ? 'active' : ''}`}
            onClick={() => navigateToView('barragens')}
          >
            <span className="nav-ico">▤</span>Barragens cadastradas
          </button>
          <button
            className={`navbtn ${activeView === 'rts' ? 'active' : ''}`}
            onClick={() => navigateToView('rts')}
          >
            <span className="nav-ico">⌘</span>Responsáveis Técnicos
          </button>
          <button
            className={`navbtn ${activeView === 'revisoes' ? 'active' : ''}`}
            onClick={() => navigateToView('revisoes')}
          >
            <span className="nav-ico">⇄</span>Conciliação de cadastros{' '}
            <span className="badge amber" style={{ marginLeft: 'auto' }}>
              {pendingReviewsCount}
            </span>
          </button>

          <div className="nav-label">Gestão de trabalho</div>
          <button
            className={`navbtn ${activeView === 'produtividade' ? 'active' : ''}`}
            onClick={() => navigateToView('produtividade')}
          >
            <span className="nav-ico">▥</span>Produtividade
          </button>
          <button
            className={`navbtn ${activeView === 'portarias' ? 'active' : ''}`}
            onClick={() => navigateToView('portarias')}
          >
            <span className="nav-ico">▣</span>Portarias
          </button>
          <button
            className={`navbtn ${activeView === 'pendencias' ? 'active' : ''}`}
            onClick={() => navigateToView('pendencias')}
          >
            <span className="nav-ico">⚑</span>Pendências
          </button>
          <button
            className={`navbtn ${activeView === 'solicitacoes_vistoria' ? 'active' : ''}`}
            onClick={() => navigateToView('solicitacoes_vistoria')}
          >
            <span className="nav-ico">◈</span>Solicitações de Vistoria
          </button>
          <button
            className={`navbtn ${activeView === 'documentos' ? 'active' : ''}`}
            onClick={() => navigateToView('documentos')}
          >
            <span className="nav-ico">▤</span>Documentos
          </button>
          <button
            className={`navbtn ${activeView === 'mesa_virtual' ? 'active' : ''}`}
            onClick={() => navigateToView('mesa_virtual')}
          >
            <span className="nav-ico">❖</span>Mesa Virtual
          </button>

          <div className="nav-label">Administração</div>
          {userRole === 'Administrador' && (
            <>
              <button
                className={`navbtn ${activeView === 'usuarios' ? 'active' : ''}`}
                onClick={() => navigateToView('usuarios')}
              >
                <span className="nav-ico">♙</span>Gerenciar usuários
              </button>
              <button
                className={`navbtn ${activeView === 'integracao' ? 'active' : ''}`}
                onClick={() => navigateToView('integracao')}
              >
                <span className="nav-ico">⛓</span>Estrutura de integração
              </button>
            </>
          )}
          <button
            className={`navbtn ${activeView === 'referencias' ? 'active' : ''}`}
            onClick={() => navigateToView('referencias')}
          >
            <span className="nav-ico">⌖</span>Referências centrais
          </button>
        </nav>

        <div className="sidefoot">
          Administra como <b>cadastro central</b>
          <br />
          {supabaseStatus.connected ? 'Base central conectada' : 'Versão local · dados neste navegador'}
        </div>
      </aside>

      {/* Main Content */}
      <main className="main">
        <header className="topbar">
          <div style={{ display: 'flex', alignItems: 'center', minWidth: 0, flex: 1 }}>
            <button
              className="menu-toggle"
              onClick={() => setMenuOpen(!menuOpen)}
              aria-label="Abrir navegação"
            >
              ☰
            </button>
            <div className="crumb">
              <span className="crumb-prefix">
                SEMA/MT <span style={{ color: '#cbd5e1', margin: '0 7px' }}>/</span>
              </span>
              <strong id="crumb">{viewNames[activeView] || 'Painel de Controle'}</strong>
            </div>
          </div>
          <div className="top-right">
            {supabaseStatus.connected ? (
              <span
                className="local-pill"
                style={{ background: '#ecfdf5', color: '#047857', borderColor: '#a7f3d0', cursor: 'pointer' }}
                onClick={() => navigateToView('integracao')}
                title={supabaseStatus.message}
              >
                <i style={{ background: '#10b981' }} /> BASE CENTRAL<span className="pill-detail"> CONECTADA ({supabaseStatus.latencyMs}ms)</span>
              </span>
            ) : supabaseStatus.configured ? (
              <span
                className="local-pill"
                style={{ background: '#fffbeb', color: '#b45309', borderColor: '#fde68a', cursor: 'pointer' }}
                onClick={() => navigateToView('integracao')}
                title={supabaseStatus.message}
              >
                <i style={{ background: '#f59e0b' }} /> BASE CENTRAL<span className="pill-detail"> LOCAL / OFFLINE</span>
              </span>
            ) : (
              <span
                className="local-pill"
                onClick={() => navigateToView('integracao')}
                style={{ cursor: 'pointer' }}
                title="Armazenamento local no navegador. Clique para ver detalhes da base central."
              >
                <i /> DADOS LOCAIS<span className="pill-detail"> · MODO OFFLINE</span>
              </span>
            )}

            <UserProfileMenu
              profile={currentUserProfile}
              userRole={userRole}
              onOpenChangePassword={() => setShowChangeOwnPasswordModal(true)}
              onLogout={async () => {
                await authService.logout();
                setCurrentAuthUser(null);
                setCurrentUserProfile(null);
                setUserRole('Visualizador');
                navigateToView('home', { replace: true });
                document.title = 'Administra Barragens — CSB / SEMA-MT';
                setAuthErrorNotice(null);
                setShowLoginModal(false);
                setShowChangeOwnPasswordModal(false);
              }}
            />
          </div>
        </header>

        <section className="content" id="view">
          {/* HOME */}
          {activeView === 'home' && (
            <div>
              <div className="pagehead">
                <div>
                  <div className="eyebrow">Gestão central · SURH · CSB</div>
                  <h2>Administra Barragens</h2>
                  <p>
                    Base central de cadastros, tramitações e produtividade da Coordenadoria de
                    Segurança de Barragens.
                  </p>
                </div>
                {userRole === 'Administrador' && (
                  <div className="actions">
                    <button className="btn light" onClick={() => navigateToView('integracao')}>
                      Estrutura de integração
                    </button>
                  </div>
                )}
              </div>

              {!supabaseStatus.connected && (
                <div className="notice amber" style={{ marginBottom: '16px' }}>
                  <b>Modo local ativo:</b> os registros estão sendo mantidos neste navegador até a conexão com a base central.
                </div>
              )}

              <div className="stats">
                <div className="stat">
                  <div>
                    <div className="label">Empreendedores</div>
                    <div className="value">{db.empreendedores.length}</div>
                  </div>
                  <div className="stat-ico">◉</div>
                </div>

                <div className="stat">
                  <div>
                    <div className="label">Barragens</div>
                    <div className="value">{db.barragens.length}</div>
                  </div>
                  <div className="stat-ico">▤</div>
                </div>

                <div className="stat">
                  <div>
                    <div className="label">Responsáveis técnicos</div>
                    <div className="value">{db.rts.length}</div>
                    <div style={{ fontSize: '12.5px', color: '#475569', marginTop: '4px' }}>
                      {db.rts.reduce((sum, r) => sum + (r.vinculos?.length || (r.art || r.artRrt ? 1 : 0)), 0)} vínculos de ART
                    </div>
                  </div>
                  <div className="stat-ico">⌘</div>
                </div>

                <div className="stat">
                  <div>
                    <div className="label">Pendências de conciliação</div>
                    <div className="value">{pendingReviewsCount}</div>
                  </div>
                  <div className="stat-ico">⇄</div>
                </div>
              </div>

              <div className="grid2">
                <div className="panel">
                  <div className="panel-head">
                    <h3>Acesso aos cadastros centrais</h3>
                  </div>
                  <div className="panel-body" style={{ display: 'grid', gap: '9px' }}>
                    <button
                      className="rowcard"
                      style={{ width: '100%', textAlign: 'left' }}
                      onClick={() => navigateToView('empreendedores')}
                    >
                      <span>
                        <b style={{ display: 'block', color: '#172338', fontSize: '14.5px', marginBottom: '2px' }}>
                          Empreendedores
                        </b>
                        <span className="micro muted">
                          Cadastro central de pessoas físicas e jurídicas.
                        </span>
                      </span>
                      <span className="badge gray">{db.empreendedores.length} registros</span>
                    </button>

                    <button
                      className="rowcard"
                      style={{ width: '100%', textAlign: 'left' }}
                      onClick={() => navigateToView('barragens')}
                    >
                      <span>
                        <b style={{ display: 'block', color: '#172338', fontSize: '14.5px', marginBottom: '2px' }}>
                          Barragens cadastradas
                        </b>
                        <span className="micro muted">
                          Registros individuais de estruturas e seus vínculos.
                        </span>
                      </span>
                      <span className="badge gray">{db.barragens.length} registros</span>
                    </button>

                    <button
                      className="rowcard"
                      style={{ width: '100%', textAlign: 'left' }}
                      onClick={() => navigateToView('rts')}
                    >
                      <span>
                        <b style={{ display: 'block', color: '#172338', fontSize: '14.5px', marginBottom: '2px' }}>
                          Responsáveis Técnicos
                        </b>
                        <span className="micro muted">
                          Profissionais, registros e documentos técnicos.
                        </span>
                      </span>
                      <span className="badge gray">{db.rts.length} registros</span>
                    </button>
                  </div>
                </div>

                <div className="panel">
                  <div className="panel-head">
                    <h3>Estado inicial</h3>
                  </div>
                  <div className="panel-body">
                    <div className="empty">
                      <div className="empty-icon">⌂</div>
                      <b>Sem cadastros demonstrativos</b>
                      <p>
                        Os módulos começam vazios. Inclua registros apenas quando desejar testar o
                        fluxo.
                      </p>
                    </div>
                  </div>
                </div>
              </div>

              <div className="grid2" style={{ marginTop: '16px' }}>
                <div className="panel">
                  <div className="panel-head">
                    <h3>Gestão de trabalho</h3>
                  </div>
                  <div className="panel-body" style={{ display: 'grid', gap: '9px' }}>
                    <button
                      className="rowcard"
                      style={{ width: '100%', textAlign: 'left' }}
                      onClick={() => navigateToView('produtividade')}
                    >
                      <span>
                        <b style={{ display: 'block', color: '#172338', fontSize: '14.5px', marginBottom: '2px' }}>
                          Produtividade
                        </b>
                        <span className="micro muted">
                          Lançamentos por servidor, inclusive atividades manuais.
                        </span>
                      </span>
                      <span className="badge gray">{db.produtividades.length} registros</span>
                    </button>
                    <button
                      className="rowcard"
                      style={{ width: '100%', textAlign: 'left' }}
                      onClick={() => navigateToView('portarias')}
                    >
                      <span>
                        <b style={{ display: 'block', color: '#172338', fontSize: '14.5px', marginBottom: '2px' }}>
                          Portarias
                        </b>
                        <span className="micro muted">
                          Acompanhamento de assinatura e publicação.
                        </span>
                      </span>
                      <span className="badge gray">{db.portarias.length} registros</span>
                    </button>
                  </div>
                </div>

                <div className="panel">
                  <div className="panel-head">
                    <h3>Referências compartilháveis</h3>
                  </div>
                  <div className="panel-body">
                    <p className="muted" style={{ fontSize: '13.5px', lineHeight: 1.5, margin: '0 0 12px' }}>
                      A base de municípios fica centralizada no Administra, sem tela de módulo
                      própria. Após a integração, os sistemas consumidores deverão consultar a
                      referência mantida aqui.
                    </p>
                    <button
                      className="btn soft small"
                      onClick={() => navigateToView('referencias')}
                    >
                      Ver estrutura das referências
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* DYNAMIC MODULE VIEW (empreendedores, barragens, rts, usuarios) */}
          {modules[activeView] && (() => {
            const config = modules[activeView];
            const records: any[] = db[activeView as keyof typeof db] || [];
            const term = (searchTerms[activeView] || '').toLowerCase().trim();

            const filteredRecords = records.filter(rec => {
              if (activeView === 'usuarios' && usuarioSituacaoFilter !== 'Todos') {
                if (rec.situacao !== usuarioSituacaoFilter) return false;
              }

              if (activeView === 'empreendedores') {
                const empVinc = getEmpreendedorVinculos(rec, db.barragens);
                if (!matchesEmpreendedorAdvanced(rec, empAdvFilters, empVinc)) return false;
              } else if (activeView === 'barragens') {
                const resolvedEmp = resolveDamEntrepreneur(rec.empreendedor, db.empreendedores);
                const linkedEmp = db.empreendedores.find(e => String(e.id) === String(rec.empreendedor));
                const resolvedEmpr = resolveDamEmpreendimento(rec.empreendimento, linkedEmp?.empreendimentos || []);
                if (
                  !matchesBarragemAdvanced(rec, damAdvFilters, {
                    resolvedEmpreendedorId: resolvedEmp.id,
                    resolvedEmpreendedorName: resolvedEmp.displayName,
                    resolvedEmpreendimentoName: resolvedEmpr.displayName
                  })
                ) {
                  return false;
                }
              } else if (activeView === 'rts') {
                if (
                  !matchesRtAdvanced(rec, rtAdvFilters, (damIdOrName, fallbackName) =>
                    resolveDamName(damIdOrName, db.barragens, fallbackName)
                  )
                ) {
                  return false;
                }
              } else if (activeView === 'usuarios') {
                if (!matchesUsuarioAdvanced(rec, userAdvFilters)) return false;
              }

              if (!term) return true;
              if (activeView === 'barragens') {
                const resolvedEmp = resolveDamEntrepreneur(rec.empreendedor, db.empreendedores);
                if (resolvedEmp.displayName.toLowerCase().includes(term)) return true;
                const linkedEmp = db.empreendedores.find(e => String(e.id) === String(rec.empreendedor));
                const resolvedEmpr = resolveDamEmpreendimento(rec.empreendimento, linkedEmp?.empreendimentos || []);
                if (resolvedEmpr.displayName.toLowerCase().includes(term)) return true;
                if (String(rec.municipio || '').toLowerCase().includes(term)) return true;
                if (String(rec.municipioIbge || '').includes(term)) return true;
              }
              if (activeView === 'empreendedores') {
                if (rec.uf && String(rec.uf).toLowerCase().includes(term)) return true;
                if (rec.municipioIbge && String(rec.municipioIbge).includes(term)) return true;
                if (rec.empreendimentos?.some((em: any) =>
                  String(em.nome || '').toLowerCase().includes(term) ||
                  String(em.car || '').toLowerCase().includes(term) ||
                  String(em.escritura || '').toLowerCase().includes(term) ||
                  String(em.tipo || '').toLowerCase().includes(term)
                )) {
                  return true;
                }
                const empVinc = getEmpreendedorVinculos(rec, db.barragens);
                if (
                  empVinc.cars.some(c => c.toLowerCase().includes(term)) ||
                  empVinc.processos.some(p => p.toLowerCase().includes(term)) ||
                  empVinc.barragensVinculadas.some(b => String(b.nome || '').toLowerCase().includes(term))
                ) {
                  return true;
                }
              }
              if (activeView === 'rts') {
                if (rec.nome && String(rec.nome).toLowerCase().includes(term)) return true;
                if (rec.cpf && String(rec.cpf).toLowerCase().includes(term)) return true;
                if (rec.registro && String(rec.registro).toLowerCase().includes(term)) return true;
                if (rec.conselho && String(rec.conselho).toLowerCase().includes(term)) return true;
                if (rec.email && String(rec.email).toLowerCase().includes(term)) return true;
                if (rec.especialidades && String(rec.especialidades).toLowerCase().includes(term)) return true;
                if (rec.art && String(rec.art).toLowerCase().includes(term)) return true;
                if (rec.artRrt && String(rec.artRrt).toLowerCase().includes(term)) return true;
                const vinculos = rec.vinculos || [];
                for (const v of vinculos) {
                  if (v.art && String(v.art).toLowerCase().includes(term)) return true;
                  const vDam = resolveDamName(v.barragemId, db.barragens, v.barragemNome);
                  if (vDam.toLowerCase().includes(term)) return true;
                }
                const damName = resolveDamName(rec.barragemVinculada, db.barragens, rec.nomeBarragem || rec.barragemNome);
                if (damName.toLowerCase().includes(term)) return true;
              }
              return config.search.some(f => String(rec[f] || '').toLowerCase().includes(term));
            });

            if (activeView === 'empreendedores' || activeView === 'barragens' || activeView === 'rts') {
              filteredRecords.sort((a, b) =>
                String(a.nome || '').localeCompare(String(b.nome || ''), 'pt-BR', { sensitivity: 'base' })
              );
            }

            const activeAdvCount =
              activeView === 'empreendedores'
                ? countActiveAdvancedFilters(empAdvFilters, EMPTY_EMPREENDEDORES_FILTERS)
                : activeView === 'barragens'
                ? countActiveAdvancedFilters(damAdvFilters, EMPTY_BARRAGENS_FILTERS)
                : activeView === 'rts'
                ? countActiveAdvancedFilters(rtAdvFilters, EMPTY_RTS_FILTERS)
                : activeView === 'usuarios'
                ? countActiveAdvancedFilters(userAdvFilters, EMPTY_USUARIOS_FILTERS)
                : 0;
            const isAdvOpen = Boolean(advancedOpen[activeView]);

            const pendingUsersCount = activeView === 'usuarios'
              ? records.filter((u: any) => u.situacao === 'Pendente').length
              : 0;

            return (
              <div>
                <div className="pagehead">
                  <div>
                    <div className="eyebrow">Cadastro central</div>
                    <h2>{config.title}</h2>
                    <p>Consulte e mantenha os registros desta base central do Administra.</p>
                  </div>
                  <div className="actions">
                    {userRole !== 'Visualizador' && (
                      <button
                        className="btn green"
                        onClick={() => handleOpenRecordModal(activeView)}
                      >
                        ＋ Novo cadastro
                      </button>
                    )}
                  </div>
                </div>

                {activeView === 'usuarios' && pendingUsersCount > 0 && userRole === 'Administrador' && (
                  <div
                    style={{
                      marginBottom: '16px',
                      padding: '16px',
                      background: '#fffbeb',
                      border: '1px solid #fde68a',
                      borderRadius: '12px'
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '10px' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <span style={{ fontSize: '18px' }}>⏳</span>
                        <strong style={{ fontSize: '15px', color: '#92400e' }}>
                          Solicitações de Acesso Pendentes ({pendingUsersCount})
                        </strong>
                      </div>
                      <span style={{ fontSize: '13px', color: '#92400e' }}>
                        Defina a função do usuário para criar e ativar a credencial de acesso
                      </span>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                      {records
                        .filter((u: any) => u.situacao === 'Pendente')
                        .map((pu: any) => (
                          <div
                            key={pu.id}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              flexWrap: 'wrap',
                              gap: '10px',
                              background: '#ffffff',
                              padding: '12px 14px',
                              borderRadius: '8px',
                              border: '1px solid #fcd34d'
                            }}
                          >
                            <div>
                              <strong style={{ fontSize: '14.5px', color: '#0f172a' }}>{pu.nome}</strong>
                              <span style={{ fontSize: '13px', color: '#475569', marginLeft: '8px' }}>
                                Matr. {pu.matricula || '—'} · {pu.email} · {pu.setor || pu.perfilProfissional || 'SEMA-MT'}
                              </span>
                            </div>
                            <div style={{ display: 'flex', gap: '6px' }}>
                              <button
                                type="button"
                                className="btn green small"
                                style={{ padding: '6px 12px', fontSize: '13px' }}
                                onClick={() => {
                                  setUserToApprove(pu);
                                  setApprovalRole('Usuário');
                                }}
                              >
                                Aprovar Acesso
                              </button>
                              <button
                                type="button"
                                className="btn soft small"
                                style={{ padding: '6px 12px', fontSize: '13px', color: '#dc2626' }}
                                onClick={() => {
                                  setUserToReject(pu);
                                  setRejectMotivo('');
                                }}
                              >
                                Recusar
                              </button>
                            </div>
                          </div>
                        ))}
                    </div>
                  </div>
                )}

                {activeView === 'usuarios' && (
                  <div className="notice slate" style={{ marginBottom: '14px', fontSize: '13.5px' }}>
                    Gestão de usuários da CSB: todos os registros (Ativos, Inativos, Pendentes e Recusados) seguem as políticas institucionais de controle de acesso.
                  </div>
                )}

                {activeView === 'barragens' && (
                  <BarragensMinimap
                    barragens={filteredRecords}
                    empreendedores={db.empreendedores}
                    onSelectDam={(dam: any) => {
                      const idx = records.indexOf(dam);
                      handleOpenRecordModal('barragens', idx >= 0 ? idx : null);
                    }}
                  />
                )}

                <div className="panel">
                  <div className="toolbar" style={{ flexWrap: 'wrap', gap: '10px' }}>
                    <div className="field-search">
                      <span>⌕</span>
                      <input
                        className="input"
                        placeholder="Pesquisar registros..."
                        value={searchTerms[activeView] || ''}
                        onChange={e =>
                          setSearchTerms(prev => ({ ...prev, [activeView]: e.target.value }))
                        }
                      />
                    </div>

                    {activeView === 'usuarios' && (
                      <div style={{ display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' }}>
                        {['Todos', 'Pendente', 'Ativo', 'Inativo', 'Recusado'].map(st => {
                          const count = st === 'Todos' ? records.length : records.filter((u: any) => u.situacao === st).length;
                          const isSelected = usuarioSituacaoFilter === st;
                          return (
                            <button
                              key={st}
                              type="button"
                              className={`btn ${isSelected ? 'soft' : 'light'} small`}
                              style={{
                                padding: '6px 12px',
                                fontSize: '13px',
                                fontWeight: isSelected ? 700 : 500,
                                borderColor: isSelected ? '#047857' : undefined,
                                color: isSelected ? '#047857' : undefined
                              }}
                              onClick={() => {
                                setUsuarioSituacaoFilter(st);
                                setUserAdvFilters(prev => ({ ...prev, situacao: st }));
                              }}
                            >
                              {st === 'Todos' ? `Todos (${count})` : `${st}s (${count})`}
                            </button>
                          );
                        })}
                      </div>
                    )}

                    <AdvancedFilterToggleButton
                      isOpen={isAdvOpen}
                      activeCount={activeAdvCount}
                      onToggle={() =>
                        setAdvancedOpen(prev => ({ ...prev, [activeView]: !prev[activeView] }))
                      }
                    />

                    {(activeView === 'barragens' || activeView === 'documentos' || activeView === 'integracao') && (
                      <button
                        type="button"
                        className="btn light"
                        onClick={() => setShowGeoportalSyncModal(true)}
                        style={{ fontSize: '13.5px', display: 'inline-flex', alignItems: 'center', gap: '6px' }}
                        title="Atualizar base de consulta do Geoportal SEMA-MT"
                      >
                        <span>🔄</span>
                        <span>Atualizar base do Geoportal</span>
                      </button>
                    )}

                    <span className="badge gray" style={{ marginLeft: 'auto' }}>{filteredRecords.length} registros</span>
                  </div>

                  {isAdvOpen && activeView === 'empreendedores' && (
                    <EmpreendedoresAdvancedPanel
                      filters={empAdvFilters}
                      records={records}
                      activeCount={activeAdvCount}
                      onChange={setEmpAdvFilters}
                      onClear={() => setEmpAdvFilters(EMPTY_EMPREENDEDORES_FILTERS)}
                      onClose={() => setAdvancedOpen(prev => ({ ...prev, empreendedores: false }))}
                    />
                  )}

                  {isAdvOpen && activeView === 'barragens' && (
                    <BarragensAdvancedPanel
                      filters={damAdvFilters}
                      records={records}
                      empreendedores={db.empreendedores}
                      activeCount={activeAdvCount}
                      onChange={setDamAdvFilters}
                      onClear={() => setDamAdvFilters(EMPTY_BARRAGENS_FILTERS)}
                      onClose={() => setAdvancedOpen(prev => ({ ...prev, barragens: false }))}
                    />
                  )}

                  {isAdvOpen && activeView === 'rts' && (
                    <RtsAdvancedPanel
                      filters={rtAdvFilters}
                      records={records}
                      barragens={db.barragens}
                      activeCount={activeAdvCount}
                      onChange={setRtAdvFilters}
                      onClear={() => setRtAdvFilters(EMPTY_RTS_FILTERS)}
                      onClose={() => setAdvancedOpen(prev => ({ ...prev, rts: false }))}
                    />
                  )}

                  {isAdvOpen && activeView === 'usuarios' && (
                    <UsuariosAdvancedPanel
                      filters={userAdvFilters}
                      records={records}
                      activeCount={activeAdvCount}
                      onChange={setUserAdvFilters}
                      onSyncSituacao={setUsuarioSituacaoFilter}
                      onClear={() => {
                        setUserAdvFilters(EMPTY_USUARIOS_FILTERS);
                        setUsuarioSituacaoFilter('Todos');
                      }}
                      onClose={() => setAdvancedOpen(prev => ({ ...prev, usuarios: false }))}
                    />
                  )}

                  <div className="tablewrap">
                    <table>
                      <thead>
                        <tr>
                          {config.columns.map(([, label], cIdx) => (
                            <th key={cIdx}>{label}</th>
                          ))}
                          <th>Ações</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(() => {
                          const { pagedItems } = paginateList(filteredRecords, listPage, listPageSize);
                          return pagedItems.length > 0 ? (
                            pagedItems.map((record, index) => {
                            const originalIndex = records.indexOf(record);
                            const isInteractiveDb = activeView === 'empreendedores' || activeView === 'barragens' || activeView === 'rts';
                            const rowClass = `${index % 2 === 0 ? 'row-even' : 'row-odd'} ${isInteractiveDb ? 'row-interactive' : ''}`;
                            return (
                              <tr
                                key={record.id || index}
                                className={rowClass}
                                onClick={() => {
                                  if (isInteractiveDb) {
                                    setViewingRecord({ key: activeView, record, index: originalIndex });
                                  }
                                }}
                                title={isInteractiveDb ? 'Clique para abrir as informações em modo visualização' : undefined}
                              >
                                {config.columns.map(([field], fIdx) => {
                                  let value = record[field];
                                  if (field === 'validade' || field === 'dataPublicacao') {
                                    value = formatDate(value);
                                  }

                                  if (activeView === 'empreendedores') {
                                    if (field === 'nome') {
                                      return (
                                        <td key={field} style={{ whiteSpace: 'normal', minWidth: '210px', maxWidth: '360px' }}>
                                          <EmpreendedorCompactCell
                                            nome={record.nome}
                                            cpfCnpj={formatDocumentByPermission(record.cpfCnpj, userRole, TEXT_NAO_INFORMADO)}
                                            extraSub={displayTextOrFallback(record.tipoPessoa, '') || undefined}
                                          />
                                        </td>
                                      );
                                    }
                                    if (field === 'empreendimentos') {
                                      const empList = Array.isArray(record.empreendimentos) ? record.empreendimentos : [];
                                      const empVinc = getEmpreendedorVinculos(record, db.barragens);
                                      const firstEmpName = empList[0]?.nome
                                        ? `${empList[0].nome}${empList.length > 1 ? ` (+${empList.length - 1})` : ''}`
                                        : empVinc.barragensVinculadas.length > 0
                                        ? `${empVinc.barragensVinculadas.length} barragem(ns) vinculada(s)`
                                        : 'Sem empreendimento';
                                      const carText =
                                        empVinc.cars.length === 1
                                          ? empVinc.cars[0]
                                          : empVinc.cars.length > 1
                                          ? `${empVinc.cars[0]} (+${empVinc.cars.length - 1})`
                                          : TEXT_NAO_INFORMADO;
                                      return (
                                        <td key={field} style={{ whiteSpace: 'normal', minWidth: '190px', maxWidth: '360px' }}>
                                          <EmpreendimentoCarCompactCell
                                            empreendimento={firstEmpName}
                                            car={carText}
                                            municipio={record.municipio}
                                            uf={record.uf}
                                          />
                                        </td>
                                      );
                                    }
                                    if (field === 'origem') {
                                      const originSummary = resolveMasterRecordOriginSummary(record, {
                                        usuarios: db.usuarios,
                                        userRole
                                      });
                                      return (
                                        <td key={field} style={{ whiteSpace: 'normal', minWidth: '165px' }}>
                                          <OrigemCompactCell
                                            sistemaOrigem={originSummary.sistemaOrigem}
                                            autor={originSummary.autor}
                                            dataHora={originSummary.dataHora}
                                          />
                                        </td>
                                      );
                                    }
                                    if (field === 'situacao') {
                                      const sit = record.situacao || 'Ativo';
                                      const badgeClass =
                                        sit === 'Ativo' || sit === 'Ativa'
                                          ? 'green'
                                          : sit === 'Inativo' || sit === 'Inativa'
                                          ? 'gray'
                                          : 'amber';
                                      return (
                                        <td key={field}>
                                          <span className={`badge ${badgeClass}`}>{sit}</span>
                                        </td>
                                      );
                                    }
                                  }

                                  if (activeView === 'barragens') {
                                    if (field === 'nome') {
                                      const procText = record.processo ? `Proc. ${record.processo}` : 'Processo não informado';
                                      const snisbText = record.snisb ? ` · SNISB ${record.snisb}` : '';
                                      return (
                                        <td
                                          key={field}
                                          style={{
                                            whiteSpace: 'normal',
                                            minWidth: '185px',
                                            maxWidth: '340px',
                                            wordBreak: 'normal',
                                            overflowWrap: 'normal',
                                            lineHeight: 1.45
                                          }}
                                        >
                                          <div className="td-main">{displayTextOrFallback(record.nome, TEXT_NAO_INFORMADO)}</div>
                                          <span className="td-sub">
                                            {procText}
                                            {snisbText}
                                          </span>
                                        </td>
                                      );
                                    }
                                    if (field === 'empreendimento') {
                                      const resolvedEmp = resolveDamEntrepreneur(record.empreendedor, db.empreendedores);
                                      const linkedEmp = db.empreendedores.find(
                                        e => String(e.id) === String(resolvedEmp.id || record.empreendedor)
                                      );
                                      const resolvedEmpr = resolveDamEmpreendimento(
                                        record.empreendimento,
                                        linkedEmp?.empreendimentos || []
                                      );
                                      const empreendimentoLabel =
                                        resolvedEmpr.displayName && resolvedEmpr.displayName !== '—'
                                          ? resolvedEmpr.displayName
                                          : 'Empreendimento não informado';
                                      const formatCoordGms = (rawCoord: any, isLng: boolean): string => {
                                        const trimmed = String(rawCoord ?? '').trim();
                                        if (!trimmed) return '';
                                        const parsed = parseCoordAdvanced(trimmed, isLng);
                                        return parsed.valido && parsed.gms ? parsed.gms : trimmed;
                                      };
                                      const latGms = formatCoordGms(record.latitude, false);
                                      const lngGms = formatCoordGms(record.longitude, true);
                                      return (
                                        <td key={field} style={{ whiteSpace: 'normal', minWidth: '205px', maxWidth: '360px' }}>
                                          <EmpreendimentoCarCompactCell
                                            empreendimento={empreendimentoLabel}
                                            car={record.car || TEXT_NAO_INFORMADO}
                                            municipio={
                                              record.municipio
                                                ? `${record.municipio}${record.municipioIbge ? ` (${record.municipioIbge})` : ''}`
                                                : undefined
                                            }
                                            uf={record.uf || 'MT'}
                                          />
                                          <span
                                            className="td-sub"
                                            style={{
                                              fontFamily: latGms || lngGms ? 'monospace' : undefined,
                                              fontSize: '12px',
                                              color: '#475569'
                                            }}
                                          >
                                            {latGms || lngGms
                                              ? `${latGms || '—'} · ${lngGms || '—'}`
                                              : 'Coordenadas não informadas'}
                                          </span>
                                        </td>
                                      );
                                    }
                                    if (field === 'empreendedor') {
                                      const resolvedEmp = resolveDamEntrepreneur(record.empreendedor, db.empreendedores);
                                      const linkedEmp = db.empreendedores.find(
                                        e => String(e.id) === String(resolvedEmp.id || record.empreendedor)
                                      );
                                      const empName =
                                        resolvedEmp.displayName && resolvedEmp.displayName !== '—'
                                          ? resolvedEmp.displayName
                                          : TEXT_NAO_INFORMADO;
                                      const docText = linkedEmp
                                        ? formatDocumentByPermission(linkedEmp.cpfCnpj, userRole, TEXT_NAO_INFORMADO)
                                        : TEXT_NAO_INFORMADO;
                                      return (
                                        <td key={field} style={{ whiteSpace: 'normal', minWidth: '185px', maxWidth: '340px' }}>
                                          <EmpreendedorCompactCell nome={empName} cpfCnpj={docText} />
                                        </td>
                                      );
                                    }
                                    if (field === 'origem') {
                                      const originSummary = resolveMasterRecordOriginSummary(record, {
                                        usuarios: db.usuarios,
                                        userRole
                                      });
                                      return (
                                        <td key={field} style={{ whiteSpace: 'normal', minWidth: '165px' }}>
                                          <OrigemCompactCell
                                            sistemaOrigem={originSummary.sistemaOrigem}
                                            autor={originSummary.autor}
                                            dataHora={originSummary.dataHora}
                                          />
                                        </td>
                                      );
                                    }
                                    if (field === 'situacao') {
                                      const sit = record.situacao || 'Ativa';
                                      const badgeClass =
                                        sit === 'Ativa' || sit === 'Ativo'
                                          ? 'green'
                                          : sit === 'Inativa' || sit === 'Inativo'
                                          ? 'gray'
                                          : 'amber';
                                      return (
                                        <td key={field}>
                                          <span className={`badge ${badgeClass}`}>{sit}</span>
                                        </td>
                                      );
                                    }
                                  }

                                  if (activeView === 'rts' && field === 'nome') {
                                    const rtRec = record as any;
                                    const vinculosCount = rtRec.vinculos?.length || (rtRec.art || rtRec.artRrt ? 1 : 0);
                                    const cpfDisplay = formatDocumentByPermission(rtRec.cpf, userRole, TEXT_NAO_INFORMADO);
                                    return (
                                      <td key={field} className="td-main" style={{ whiteSpace: 'normal', minWidth: '190px' }}>
                                        <div style={{ display: 'flex', flexDirection: 'column', gap: '3px' }}>
                                          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                                            <span style={{ fontWeight: 600, color: '#0f172a' }}>
                                              {displayTextOrFallback(record.nome, TEXT_NAO_INFORMADO)}
                                            </span>
                                            {vinculosCount > 1 && (
                                              <span className="badge blue" style={{ fontSize: '12px', padding: '2px 7px' }}>
                                                {vinculosCount} ARTs
                                              </span>
                                            )}
                                          </div>
                                          <span className="td-sub" style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', marginTop: 0 }}>
                                            {cpfDisplay}
                                          </span>
                                          {rtRec.requiresReview && (
                                            <div style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                                              <span
                                                style={{
                                                  fontSize: '12px',
                                                  color: '#92400e',
                                                  background: '#fef3c7',
                                                  border: '1px solid #fde68a',
                                                  borderRadius: '4px',
                                                  padding: '2px 7px',
                                                  fontWeight: 700
                                                }}
                                                title={rtRec.reviewReason || 'Registro sem identificador confiável isolado para revisão manual'}
                                              >
                                                ⚠️ Revisão necessária
                                              </span>
                                            </div>
                                          )}
                                        </div>
                                      </td>
                                    );
                                  }
                                  if (activeView === 'rts' && field === 'conselho') {
                                    const conselho = record.conselho || '';
                                    const uf = record.ufConselho ? `/${record.ufConselho}` : '';
                                    const reg = record.registro ? ` nº ${record.registro}` : '';
                                    const display = `${conselho}${uf}${reg}`.trim();
                                    return (
                                      <td key={field} style={{ whiteSpace: 'normal', minWidth: '150px' }}>
                                        <div className="td-main">
                                          {display || TEXT_NAO_INFORMADO}
                                        </div>
                                        <span className="td-sub">
                                          {displayTextOrFallback(record.especialidades, 'Especialidade não informada')}
                                        </span>
                                      </td>
                                    );
                                  }
                                  if (activeView === 'rts' && field === 'vinculos') {
                                    const rtRec = record as any;
                                    const vinculos: any[] = rtRec.vinculos && rtRec.vinculos.length > 0
                                      ? rtRec.vinculos
                                      : (rtRec.art || rtRec.artRrt || rtRec.barragemVinculada)
                                        ? [{ id: 'legacy', art: rtRec.art || rtRec.artRrt, barragemId: rtRec.barragemVinculada, barragemNome: rtRec.nomeBarragem || rtRec.barragemNome }]
                                        : [];

                                    if (vinculos.length === 0) {
                                      return (
                                        <td key={field}>
                                          <span style={{ color: '#475569', fontSize: '13px' }}>Nenhum vínculo</span>
                                        </td>
                                      );
                                    }

                                    return (
                                      <td key={field}>
                                        <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '13px', maxWidth: '420px' }}>
                                          <div style={{ fontWeight: 700, color: '#1e293b', display: 'flex', alignItems: 'center', gap: '5px' }}>
                                            <span>{vinculos.length} vínculo{vinculos.length > 1 ? 's' : ''}</span>
                                          </div>
                                          {vinculos.slice(0, 2).map((v, vi) => {
                                            const damName = resolveDamName(v.barragemId, db.barragens, v.barragemNome);
                                            return (
                                              <div key={v.id || vi} style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px' }}>
                                                <span style={{ fontFamily: 'monospace', fontSize: '12.5px', fontWeight: 700, color: '#0f766e', background: '#f0fdf4', padding: '2px 7px', borderRadius: '4px', border: '1px solid #bbf7d0', flexShrink: 0 }}>
                                                  {v.art ? `ART: ${v.art}` : 'S/ ART'}
                                                </span>
                                                <span style={{ color: '#334155', whiteSpace: 'normal', wordBreak: 'normal', overflowWrap: 'normal' }}>
                                                  ➔ {damName}
                                                </span>
                                              </div>
                                            );
                                          })}
                                          {vinculos.length > 2 && (
                                            <span style={{ color: '#475569', fontSize: '12px', fontStyle: 'italic' }}>
                                              +{vinculos.length - 2} outro{vinculos.length - 2 > 1 ? 's' : ''}...
                                            </span>
                                          )}
                                        </div>
                                      </td>
                                    );
                                  }
                                  if (activeView === 'rts' && field === 'origem') {
                                    const rtRec = record as any;
                                    const originSummary = resolveMasterRecordOriginSummary(
                                      {
                                        ...rtRec,
                                        originTable: rtRec.vinculos?.[0]?.originTable
                                      },
                                      { usuarios: db.usuarios, userRole }
                                    );
                                    return (
                                      <td key={field} style={{ whiteSpace: 'normal', minWidth: '165px' }}>
                                        <OrigemCompactCell
                                          sistemaOrigem={originSummary.sistemaOrigem}
                                          autor={originSummary.autor}
                                          dataHora={originSummary.dataHora}
                                        />
                                      </td>
                                    );
                                  }
                                  if (activeView === 'rts' && field === 'situacao') {
                                    const sit = record.situacao || 'Ativo';
                                    const badgeClass =
                                      sit === 'Ativo'
                                        ? 'green'
                                        : sit === 'Inativo'
                                        ? 'gray'
                                        : 'amber';
                                    return (
                                      <td key={field}>
                                        <span className={`badge ${badgeClass}`}>{sit}</span>
                                      </td>
                                    );
                                  }
                                  if (activeView === 'usuarios' && field === 'nome') {
                                    return (
                                      <td key={field} style={{ whiteSpace: 'normal', minWidth: '190px' }}>
                                        <div className="td-main">{displayTextOrFallback(record.nome, TEXT_NAO_INFORMADO)}</div>
                                        <span className="td-sub" style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}>
                                          Matr.: {displayTextOrFallback(record.matricula, TEXT_NAO_INFORMADO)}
                                          {record.login ? ` · Login: ${record.login}` : ''}
                                        </span>
                                      </td>
                                    );
                                  }
                                  if (activeView === 'usuarios' && field === 'contatoPerfil') {
                                    const emailDisplay = formatContactByPermission(record.email, userRole, 'email', TEXT_NAO_INFORMADO);
                                    const perfilSetor = [
                                      displayTextOrFallback(record.perfilProfissional, TEXT_NAO_INFORMADO),
                                      displayTextOrFallback(record.setor, TEXT_NAO_INFORMADO)
                                    ].join(' · ');
                                    return (
                                      <td key={field} style={{ whiteSpace: 'normal', minWidth: '190px' }}>
                                        <div className="td-main">{emailDisplay}</div>
                                        <span className="td-sub">{perfilSetor}</span>
                                      </td>
                                    );
                                  }
                                  if (activeView === 'usuarios' && field === 'origem') {
                                    const originSummary = resolveMasterRecordOriginSummary(record, {
                                      usuarios: db.usuarios,
                                      userRole,
                                      fallbackOriginWhenAuthUser: 'Administra (Cadastro institucional)'
                                    });
                                    return (
                                      <td key={field} style={{ whiteSpace: 'normal', minWidth: '170px' }}>
                                        <OrigemCompactCell
                                          sistemaOrigem={
                                            record.createdBy
                                              ? originSummary.sistemaOrigem
                                              : 'Administra (Solicitação / Auto-cadastro)'
                                          }
                                          autor={
                                            record.createdBy
                                              ? originSummary.autor
                                              : 'Auto-cadastro / Solicitante'
                                          }
                                          dataHora={originSummary.dataHora}
                                        />
                                      </td>
                                    );
                                  }
                                  if (activeView === 'usuarios' && field === 'papelSituacao') {
                                    const p = record.papel || 'Usuário';
                                    const sit = record.situacao || 'Ativo';
                                    const badgeClass =
                                      sit === 'Ativo'
                                        ? 'green'
                                        : sit === 'Pendente'
                                        ? 'amber'
                                        : sit === 'Recusado'
                                        ? 'red'
                                        : 'gray';
                                    return (
                                      <td key={field}>
                                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px', alignItems: 'center' }}>
                                          <span className={`badge ${p === 'Administrador' ? 'blue' : 'gray'}`}>{p}</span>
                                          <span className={`badge ${badgeClass}`}>{sit}</span>
                                        </div>
                                        {record.forcePasswordChange && (
                                          <span className="td-sub" style={{ color: '#b45309' }}>
                                            Troca de senha obrigatória
                                          </span>
                                        )}
                                      </td>
                                    );
                                  }
                                  const className = fIdx === 0 ? 'td-main' : '';
                                  return (
                                    <td key={field} className={className}>
                                      {valueLabel(value)}
                                    </td>
                                  );
                                })}
                                <td>
                                  <div className="row-actions">
                                    {activeView === 'usuarios' && record.situacao === 'Pendente' && userRole === 'Administrador' && (
                                      <>
                                        <button
                                          className="iconbtn"
                                          style={{ color: '#047857', fontWeight: 700 }}
                                          title="Aprovar e ativar acesso do usuário"
                                          onClick={() => {
                                            setUserToApprove(record);
                                            setApprovalRole('Usuário');
                                          }}
                                        >
                                          Aprovar
                                        </button>
                                        <button
                                          className="iconbtn"
                                          style={{ color: '#dc2626' }}
                                          title="Recusar solicitação"
                                          onClick={() => {
                                            setUserToReject(record);
                                            setRejectMotivo('');
                                          }}
                                        >
                                          Recusar
                                        </button>
                                      </>
                                    )}

                                    {activeView === 'usuarios' && record.situacao === 'Ativo' && Boolean(record.authUserId) && userRole === 'Administrador' && (
                                      <button
                                        type="button"
                                        className="iconbtn"
                                        style={{ color: '#b45309', fontWeight: 600 }}
                                        title="Redefinir senha para a senha temporária institucional com troca obrigatória"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          setUserToResetPassword(record);
                                        }}
                                      >
                                        Redefinir senha
                                      </button>
                                    )}

                                    {userRole === 'Visualizador' || isInteractiveDb || activeView === 'usuarios' ? (
                                      <button
                                        className="iconbtn"
                                        title="Visualizar informações completas"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          if (isInteractiveDb) {
                                            setViewingRecord({ key: activeView, record, index: originalIndex });
                                          } else if (activeView === 'usuarios') {
                                            setViewingUsuario(record);
                                          } else {
                                            handleOpenRecordModal(activeView, originalIndex);
                                          }
                                        }}
                                      >
                                        Visualizar
                                      </button>
                                    ) : null}

                                    {userRole !== 'Visualizador' && (
                                      <>
                                        {activeView === 'empreendedores' && (record.cpfCnpj || record.nome) && (
                                          <button
                                            className="iconbtn"
                                            style={{ color: '#0369a1' }}
                                            title="Consultar CAR/MT, imóveis rurais, licenças e autos na base da SEMA-MT"
                                            onClick={(e) => {
                                              e.stopPropagation();
                                              setEmpreendedorSemaModal(record);
                                            }}
                                          >
                                            CAR / SEMA
                                          </button>
                                        )}
                                        {activeView === 'barragens' && canCreateSolicitacaoVistoriaRole(userRole) && (
                                          <button
                                            type="button"
                                            className="iconbtn"
                                            style={{ color: '#047857', fontWeight: 600 }}
                                            title="Solicitar vistoria para esta barragem"
                                            onClick={(e) => {
                                              e.stopPropagation();
                                              const draft = buildBarragemSolicitacaoDraft(record, db.empreendedores);
                                              setViewingRecord(null);
                                              setPendingVistoriaDraft(draft);
                                              navigateToView('solicitacoes_vistoria');
                                            }}
                                          >
                                            Solicitar vistoria
                                          </button>
                                        )}
                                        {(userRole === 'Administrador' || !record.createdBy || record.createdBy === currentAuthUser?.id) ? (
                                          <button
                                            className="iconbtn"
                                            title="Editar cadastro"
                                            onClick={(e) => {
                                              e.stopPropagation();
                                              handleOpenRecordModal(activeView, originalIndex);
                                            }}
                                          >
                                            Editar
                                          </button>
                                        ) : null}

                                        {(userRole === 'Administrador' || !record.createdBy || record.createdBy === currentAuthUser?.id) && (
                                          <button
                                            className="iconbtn"
                                            title="Inativar registro"
                                            onClick={(e) => {
                                              e.stopPropagation();
                                              handleArchiveRecord(activeView, originalIndex);
                                            }}
                                          >
                                            Inativar
                                          </button>
                                        )}

                                        {userRole === 'Administrador' && (
                                          <button
                                            className="iconbtn"
                                            style={{ color: '#dc2626' }}
                                            title="Excluir definitivamente"
                                            onClick={(e) => {
                                              e.stopPropagation();
                                              handleDeleteRecord(activeView, originalIndex);
                                            }}
                                          >
                                            Excluir
                                          </button>
                                        )}
                                      </>
                                    )}
                                  </div>
                                </td>
                              </tr>
                            );
                          })
                        ) : (
                            <tr>
                              <td colSpan={config.columns.length + 1}>
                                <div className="empty">
                                  <div className="empty-icon">{config.icon}</div>
                                  <b>Nenhum cadastro</b>
                                  <p>Esta lista permanece vazia até que um registro seja incluído.</p>
                                </div>
                              </td>
                            </tr>
                          );
                        })()}
                      </tbody>
                    </table>
                  </div>
                  <PaginationBar
                    totalItems={filteredRecords.length}
                    currentPage={listPage}
                    pageSize={listPageSize}
                    onPageChange={setListPage}
                    onPageSizeChange={setListPageSize}
                  />
                </div>
              </div>
            );
          })()}

          {/* PRODUTIVIDADE SURH */}
          {activeView === 'produtividade' && (() => {
            const records: any[] = db.produtividades || [];
            const totalPoints = records.reduce((sum, item) => sum + getProductivityPoints(item), 0);
            const pendingExtras = records.filter(item => item.kind === 'extra' && item.extraStatus === 'Pendente').length;
            const checkedForOfficialSheet = records.filter(item => item.inOfficialSheet).length;
            const term = (searchTerms['produtividade'] || '').toLowerCase().trim();

            const prodAdvActiveCount = countActiveAdvancedFilters(prodAdvFilters, EMPTY_PRODUTIVIDADE_FILTERS);
            const isProdAdvOpen = Boolean(advancedOpen['produtividade']);

            const filtered = records.filter(rec => {
              if (!matchesProdutividadeAdvanced(rec, prodAdvFilters, getProductivityPoints)) return false;
              if (!term) return true;
              const text = `${rec.serverName || ''} ${rec.productTitle || ''} ${rec.productCode || ''} ${rec.description || ''} ${rec.processRef || ''} ${rec.documentRef || ''}`.toLowerCase();
              return text.includes(term);
            });

            return (
              <div>
                <div className="pagehead">
                  <div>
                    <div className="eyebrow">Gestão de trabalho · SURH</div>
                    <h2>Produtividade</h2>
                    <p>Registre produtos realizados, atividades sem pontuação e atividades extras de gestão.</p>
                  </div>
                  <div className="actions">
                    {userRole !== 'Visualizador' && (
                      <button className="btn green" onClick={() => handleOpenProductivityModal()}>
                        ＋ Novo lançamento
                      </button>
                    )}
                  </div>
                </div>

                <div className="notice amber" style={{ marginBottom: '14px' }}>
                  <b>Pontuação:</b> produtos pontuáveis usam os valores do Anexo I – SURH da Portaria nº 1.480/2026.
                  Ofícios podem ser registrados como atividade sem pontuação. A atividade extra depende de validação
                  e das condições do art. 8º; não é somada enquanto estiver pendente.
                </div>

                <div className="stats">
                  <div className="stat">
                    <div><div className="label">Lançamentos</div><div className="value">{records.length}</div></div>
                    <div className="stat-ico">▥</div>
                  </div>
                  <div className="stat">
                    <div><div className="label">Pontos aprovados</div><div className="value">{totalPoints}</div></div>
                    <div className="stat-ico">✓</div>
                  </div>
                  <div className="stat">
                    <div><div className="label">Extras pendentes</div><div className="value">{pendingExtras}</div></div>
                    <div className="stat-ico">◷</div>
                  </div>
                  <div className="stat">
                    <div><div className="label">Marcados na planilha</div><div className="value">{checkedForOfficialSheet}</div></div>
                    <div className="stat-ico">▣</div>
                  </div>
                </div>

                <div className="panel" style={{ marginBottom: '14px' }}>
                  <div className="panel-head">
                    <h3>Minha produtividade</h3>
                    <span className="badge gray">{filtered.length} registro(s)</span>
                  </div>
                  <div className="toolbar">
                    <div className="field-search">
                      <span>⌕</span>
                      <input
                        className="input"
                        placeholder="Digite seu nome para filtrar..."
                        value={searchTerms['produtividade'] || ''}
                        onChange={e => setSearchTerms(prev => ({ ...prev, produtividade: e.target.value }))}
                      />
                    </div>
                    <AdvancedFilterToggleButton
                      isOpen={isProdAdvOpen}
                      activeCount={prodAdvActiveCount}
                      onToggle={() =>
                        setAdvancedOpen(prev => ({ ...prev, produtividade: !prev.produtividade }))
                      }
                    />
                    <span className="micro muted">
                      Usuário autenticado: {currentUserProfile?.nome || currentUserProfile?.login || 'Servidor SEMA-MT'}.
                    </span>
                  </div>
                  {isProdAdvOpen && (
                    <ProdutividadeAdvancedPanel
                      filters={prodAdvFilters}
                      records={records}
                      surhProducts={SURH_PRODUCTS}
                      activeCount={prodAdvActiveCount}
                      onChange={setProdAdvFilters}
                      onClear={() => setProdAdvFilters(EMPTY_PRODUTIVIDADE_FILTERS)}
                      onClose={() => setAdvancedOpen(prev => ({ ...prev, produtividade: false }))}
                    />
                  )}
                </div>

                <div className="panel">
                  <div className="panel-head">
                    <h3>Lançamentos de produtividade</h3>
                    <span className="badge gray">{records.length} registros</span>
                  </div>
                  <div className="tablewrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Data / Servidor</th>
                          <th>Produto / Atividade</th>
                          <th>Origem</th>
                          <th>Referências</th>
                          <th>Pontos / Situação</th>
                          <th>Planilha oficial</th>
                          <th>Ações</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(() => {
                          const { pagedItems } = paginateList(filtered, listPage, listPageSize);
                          return pagedItems.length > 0 ? (
                            pagedItems.map((record, index) => {
                            const originalIndex = records.indexOf(record);
                            const details = [
                              record.productCode ? `Código ${record.productCode}` : '',
                              record.quantity && record.kind === 'scored' ? `Qtd.: ${record.quantity}` : '',
                              record.description || record.unscoredDescription || ''
                            ].filter(Boolean).join(' · ');

                            const prodOrigin = resolveMasterRecordOriginSummary(record, {
                              usuarios: db.usuarios,
                              userRole,
                              explicitOriginSystem:
                                record.sourceType === 'system'
                                  ? record.sourceName || 'Sistema integrado'
                                  : 'Administra (Lançamento manual)',
                              explicitAuthor: record.createdBy || record.serverName
                            });

                            const points = getProductivityPoints(record);
                            const canApprove = record.kind === 'extra' && record.extraStatus === 'Pendente';

                            return (
                              <tr key={record.id || index}>
                                <td>
                                  <span className="td-main" style={{ fontVariantNumeric: 'tabular-nums' }}>
                                    {formatDatePtBr(record.date, TEXT_NAO_INFORMADO)}
                                  </span>
                                  <span className="td-sub">{displayTextOrFallback(record.serverName, TEXT_NAO_INFORMADO)}</span>
                                  {record.unit && <span className="td-sub">{record.unit}</span>}
                                </td>
                                <td>
                                  <span className="td-main">
                                    {displayTextOrFallback(
                                      record.productTitle || record.unscoredType,
                                      TEXT_NAO_INFORMADO
                                    )}
                                  </span>
                                  <span className="td-sub">{details || TEXT_NAO_INFORMADO}</span>
                                </td>
                                <td style={{ whiteSpace: 'normal', minWidth: '170px' }}>
                                  <OrigemCompactCell
                                    sistemaOrigem={prodOrigin.sistemaOrigem}
                                    autor={prodOrigin.autor}
                                    dataHora={prodOrigin.dataHora}
                                  />
                                </td>
                                <td style={{ whiteSpace: 'normal', minWidth: '165px' }}>
                                  <div className="micro">
                                    Proc.: {displayTextOrFallback(record.processRef, TEXT_NAO_INFORMADO)}
                                  </div>
                                  <span className="td-sub">
                                    Doc.: {displayTextOrFallback(record.documentRef, TEXT_NAO_INFORMADO)}
                                  </span>
                                  {record.kind === 'extra' && (
                                    <span className="td-sub">
                                      OS: {displayTextOrFallback(record.extraOrder, TEXT_NAO_INFORMADO)} · Aprov.:{' '}
                                      {displayTextOrFallback(record.extraApproval, TEXT_NAO_INFORMADO)}
                                    </span>
                                  )}
                                </td>
                                <td>
                                  <div className="td-main" style={{ fontVariantNumeric: 'tabular-nums' }}>
                                    {points} pt(s)
                                  </div>
                                  <div>
                                    {record.kind === 'extra' ? (
                                      record.extraStatus === 'Aprovada' ? (
                                        <span className="badge green">Extra aprovada</span>
                                      ) : record.extraStatus === 'Não aprovada' ? (
                                        <span className="badge red">Extra não aprovada</span>
                                      ) : (
                                        <span className="badge amber">Aguardando validação</span>
                                      )
                                    ) : record.kind === 'unscored' ? (
                                      <span className="badge gray">Sem pontuação</span>
                                    ) : (
                                      <span className="badge blue">Produto SURH</span>
                                    )}
                                  </div>
                                  {record.coordinator && (
                                    <span className="td-sub">
                                      {record.extraStatus === 'Não aprovada' ? 'Decisão por ' : 'Validada por '}
                                      {record.coordinator}
                                    </span>
                                  )}
                                </td>
                                <td>
                                  <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', color: '#1e293b', whiteSpace: 'nowrap', cursor: userRole === 'Visualizador' ? 'not-allowed' : 'pointer' }}>
                                    <input
                                      type="checkbox"
                                      disabled={userRole === 'Visualizador'}
                                      checked={Boolean(record.inOfficialSheet)}
                                      onChange={e => handleToggleOfficialSheet(originalIndex, e.target.checked)}
                                    />
                                    {record.inOfficialSheet ? 'Inserido' : 'Pendente'}
                                  </label>
                                  {record.officialSheetAt && (
                                    <span className="td-sub" style={{ fontVariantNumeric: 'tabular-nums' }}>
                                      {formatDatePtBr(record.officialSheetAt.slice(0, 10), TEXT_NAO_REGISTRADO)}
                                    </span>
                                  )}
                                </td>
                                <td>
                                  <div className="row-actions">
                                    <button
                                      type="button"
                                      className="iconbtn"
                                      onClick={() => setViewingProdutividade(record)}
                                    >
                                      Visualizar
                                    </button>
                                    {userRole !== 'Visualizador' && (
                                      <>
                                        {canApprove && (
                                          <>
                                            <button className="iconbtn" onClick={() => handleReviewExtra(originalIndex, true)}>Validar</button>
                                            <button className="iconbtn" onClick={() => handleReviewExtra(originalIndex, false)}>Recusar</button>
                                          </>
                                        )}
                                        <button className="iconbtn" onClick={() => handleOpenProductivityModal(originalIndex)}>Editar</button>
                                        <button className="iconbtn" onClick={() => handleDeleteProductivity(originalIndex)}>Excluir</button>
                                      </>
                                    )}
                                  </div>
                                </td>
                              </tr>
                            );
                          })
                        ) : (
                          <tr>
                            <td colSpan={7}>
                              <div className="empty">
                                <div className="empty-icon">▥</div>
                                <b>Nenhum lançamento</b>
                                <p>Os registros começam vazios e serão incluídos manualmente ou, futuramente, recebidos de sistemas integrados.</p>
                              </div>
                            </td>
                          </tr>
                        );
                        })()}
                      </tbody>
                    </table>
                  </div>
                  <PaginationBar
                    totalItems={filtered.length}
                    currentPage={listPage}
                    pageSize={listPageSize}
                    onPageChange={setListPage}
                    onPageSizeChange={setListPageSize}
                  />
                </div>

                <div className="panel" style={{ marginTop: '14px' }}>
                  <div className="panel-head">
                    <h3>Referência de pontuação</h3>
                    <span className="badge blue">Anexo I – SURH</span>
                  </div>
                  <div className="panel-body">
                    <p className="muted" style={{ fontSize: '13.5px', lineHeight: 1.5, margin: '0 0 12px' }}>
                      O código e a descrição do produto ficam registrados para facilitar a futura organização conforme a planilha oficial da chefia.
                    </p>
                    <div className="tablewrap">
                      <table>
                        <thead>
                          <tr>
                            <th>Nível</th>
                            <th>Código</th>
                            <th>Produto</th>
                            <th>Pontos</th>
                          </tr>
                        </thead>
                        <tbody>
                          {SURH_PRODUCTS.map(product => (
                            <tr key={product.code}>
                              <td>{product.level}</td>
                              <td className="td-main">{product.code}</td>
                              <td style={{ whiteSpace: 'normal', minWidth: '280px' }}>{product.title}</td>
                              <td className="td-main">{product.points}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <div className="notice slate" style={{ marginTop: '12px' }}>
                      <b>Atividade extra (art. 8º):</b> até 8 pontos por servidor e por dia, mediante requisição ou ordem de serviço,
                      com critério e termos previamente aprovados formalmente. O protótipo exige registrar essas referências e
                      deixa a pontuação fora do total até a validação.
                    </div>
                  </div>
                </div>
              </div>
            );
          })()}

          {/* PORTARIAS */}
          {activeView === 'portarias' && (() => {
            const records: any[] = db.portarias || [];
            const completed = records.filter(item => item.secretarySigned && item.extractPublished && item.orderPublished).length;
            const pending = records.length - completed;
            const term = (searchTerms['portarias'] || '').toLowerCase().trim();

            const portariaAdvActiveCount = countActiveAdvancedFilters(portariaAdvFilters, EMPTY_PORTARIAS_FILTERS);
            const isPortariaAdvOpen = Boolean(advancedOpen['portarias']);

            const filtered = records.filter(rec => {
              if (!matchesPortariaAdvanced(rec, portariaAdvFilters)) return false;
              if (!term) return true;
              return `${rec.processNumber || ''} ${rec.orderNumber || ''} ${rec.notes || ''}`.toLowerCase().includes(term);
            });

            return (
              <div>
                <div className="pagehead">
                  <div>
                    <div className="eyebrow">Tramitação administrativa</div>
                    <h2>Portarias</h2>
                    <p>Acompanhe os processos, a assinatura e as publicações das Portarias.</p>
                  </div>
                  <div className="actions">
                    {userRole !== 'Visualizador' && (
                      <button className="btn green" onClick={() => handleOpenPortariaModal()}>
                        ＋ Novo trâmite
                      </button>
                    )}
                  </div>
                </div>

                <div className="stats">
                  <div className="stat">
                    <div><div className="label">Total de trâmites</div><div className="value">{records.length}</div></div>
                    <div className="stat-ico">▣</div>
                  </div>
                  <div className="stat">
                    <div><div className="label">Pendentes</div><div className="value">{pending}</div></div>
                    <div className="stat-ico">◷</div>
                  </div>
                  <div className="stat">
                    <div><div className="label">Concluídos</div><div className="value">{completed}</div></div>
                    <div className="stat-ico">✓</div>
                  </div>
                  <div className="stat">
                    <div><div className="label">Rascunhos</div><div className="value">{records.filter((item: any) => item.draft).length}</div></div>
                    <div className="stat-ico">✎</div>
                  </div>
                </div>

                <div className="panel">
                  <div className="panel-head">
                    <h3>Trâmites de Portarias</h3>
                    <span className="badge gray">{filtered.length} registros</span>
                  </div>
                  <div className="toolbar">
                    <div className="field-search">
                      <span>⌕</span>
                      <input
                        className="input"
                        placeholder="Buscar por processo, portaria ou observação..."
                        value={searchTerms['portarias'] || ''}
                        onChange={e => setSearchTerms(prev => ({ ...prev, portarias: e.target.value }))}
                      />
                    </div>
                    <AdvancedFilterToggleButton
                      isOpen={isPortariaAdvOpen}
                      activeCount={portariaAdvActiveCount}
                      onToggle={() =>
                        setAdvancedOpen(prev => ({ ...prev, portarias: !prev.portarias }))
                      }
                    />
                  </div>
                  {isPortariaAdvOpen && (
                    <PortariasAdvancedPanel
                      filters={portariaAdvFilters}
                      activeCount={portariaAdvActiveCount}
                      onChange={setPortariaAdvFilters}
                      onClear={() => setPortariaAdvFilters(EMPTY_PORTARIAS_FILTERS)}
                      onClose={() => setAdvancedOpen(prev => ({ ...prev, portarias: false }))}
                    />
                  )}
                  <div className="tablewrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Processo / Portaria</th>
                          <th>Empreendimento / CAR</th>
                          <th>Origem</th>
                          <th>Etapas / Situação</th>
                          <th>Ações</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(() => {
                          const { pagedItems } = paginateList(filtered, listPage, listPageSize);
                          return pagedItems.length > 0 ? (
                            pagedItems.map((record, index) => {
                            const originalIndex = records.indexOf(record);
                            const complete = record.secretarySigned && record.extractPublished && record.orderPublished;
                            const status = record.draft ? 'Rascunho' : complete ? 'Concluído' : 'Pendente';
                            const statusClass = record.draft ? 'gray' : complete ? 'green' : 'amber';
                            const procNorm = String(record.processNumber || '').trim().toLowerCase();
                            const matchedDam = procNorm
                              ? (db.barragens || []).find(
                                  (b: any) => String(b?.processo || '').trim().toLowerCase() === procNorm
                                )
                              : undefined;
                            const originSummary = resolveMasterRecordOriginSummary(record, {
                              usuarios: db.usuarios,
                              userRole
                            });

                            return (
                              <tr key={record.id || index}>
                                <td>
                                  <div className="td-main">{displayTextOrFallback(record.processNumber, TEXT_NAO_INFORMADO)}</div>
                                  <span className="td-sub">
                                    Portaria: <b>{displayTextOrFallback(record.orderNumber, TEXT_NAO_INFORMADO)}</b>
                                  </span>
                                  <span className="td-sub" style={{ fontVariantNumeric: 'tabular-nums' }}>
                                    Envio: {formatDatePtBr(record.sentDate, TEXT_NAO_INFORMADO)}
                                    {record.finalDate ? ` · Final.: ${formatDatePtBr(record.finalDate, TEXT_NAO_INFORMADO)}` : ''}
                                  </span>
                                </td>
                                <td style={{ whiteSpace: 'normal', minWidth: '190px' }}>
                                  <EmpreendimentoCarCompactCell
                                    empreendimento={matchedDam?.empreendimento || matchedDam?.nome || null}
                                    car={matchedDam?.car || null}
                                    municipio={matchedDam?.municipio || null}
                                    uf={matchedDam?.uf || null}
                                  />
                                  {matchedDam?.nome &&
                                    matchedDam.empreendimento &&
                                    matchedDam.empreendimento !== matchedDam.nome && (
                                      <span className="td-sub">Barragem: {matchedDam.nome}</span>
                                    )}
                                </td>
                                <td style={{ whiteSpace: 'normal', minWidth: '165px' }}>
                                  <OrigemCompactCell
                                    sistemaOrigem={originSummary.sistemaOrigem}
                                    autor={originSummary.autor}
                                    dataHora={originSummary.dataHora}
                                  />
                                </td>
                                <td>
                                  <div style={{ marginBottom: '4px' }}>
                                    <span className={`badge ${statusClass}`}>{status}</span>
                                  </div>
                                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px' }}>
                                    <span className={`badge ${record.secretarySigned ? 'green' : 'gray'}`}>
                                      Assinatura {record.secretarySigned ? '✓' : '—'}
                                    </span>
                                    <span className={`badge ${record.extractPublished ? 'green' : 'gray'}`}>
                                      Extrato {record.extractPublished ? '✓' : '—'}
                                    </span>
                                    <span className={`badge ${record.orderPublished ? 'green' : 'gray'}`}>
                                      Portaria {record.orderPublished ? '✓' : '—'}
                                    </span>
                                  </div>
                                </td>
                                <td>
                                  <div className="row-actions">
                                    <button
                                      type="button"
                                      className="iconbtn"
                                      onClick={() => setViewingPortaria(record)}
                                    >
                                      Visualizar
                                    </button>
                                    {userRole !== 'Visualizador' && (
                                      <>
                                        <button className="iconbtn" onClick={() => handleOpenPortariaModal(originalIndex)}>Editar</button>
                                        <button className="iconbtn" onClick={() => handleDeletePortaria(originalIndex)}>Excluir</button>
                                      </>
                                    )}
                                  </div>
                                </td>
                              </tr>
                            );
                          })
                        ) : (
                            <tr>
                              <td colSpan={5}>
                                <div className="empty">
                                  <div className="empty-icon">▣</div>
                                  <b>Nenhum trâmite de Portaria</b>
                                  <p>Os registros começam vazios. Use “Novo trâmite” para incluir um registro.</p>
                                </div>
                              </td>
                            </tr>
                          );
                        })()}
                      </tbody>
                    </table>
                  </div>
                  <PaginationBar
                    totalItems={filtered.length}
                    currentPage={listPage}
                    pageSize={listPageSize}
                    onPageChange={setListPage}
                    onPageSizeChange={setListPageSize}
                  />
                </div>
              </div>
            );
          })()}

          {/* CONCILIAÇÃO DE CADASTROS */}
          {activeView === 'revisoes' && (
            <ConciliacaoCadastrosView
              empreendedores={db.empreendedores}
              barragens={db.barragens}
              rts={db.rts}
              portarias={db.portarias}
              revisoes={db.revisoes}
              userRole={userRole}
              currentAuthUserId={currentAuthUser?.id}
              currentAuthUserName={
                currentAuthUser?.nome || currentAuthUser?.login || currentAuthUser?.email
              }
              onViewRecord={(key, record, originalIndex) =>
                setViewingRecord({ key, record, index: originalIndex })
              }
              onEditRecord={(key, originalIndex) =>
                handleOpenRecordModal(key, originalIndex)
              }
              onArchiveRecord={(key, originalIndex) =>
                handleArchiveRecord(key, originalIndex)
              }
              onConsultarSemaEmpreendedor={record => setEmpreendedorSemaModal(record)}
              onOpenGeoportalSync={() => setShowGeoportalSyncModal(true)}
              onRegistrarConciliacao={handleRegistrarConciliacao}
            />
          )}

          {/* PENDÊNCIAS */}
          {activeView === 'pendencias' && (
            <PendenciasView
              userRole={userRole}
              empreendedores={db.empreendedores}
              barragens={db.barragens}
              onNotify={showToast}
            />
          )}

          {/* SOLICITAÇÕES DE VISTORIA */}
          {activeView === 'solicitacoes_vistoria' && (
            <SolicitacoesVistoriaView
              userRole={userRole}
              currentAuthUserId={currentAuthUser?.id || currentUserProfile?.authUserId || null}
              currentAuthEmail={currentAuthUser?.email || currentUserProfile?.email || null}
              currentAuthLogin={currentUserProfile?.login || null}
              empreendedores={Array.isArray(db?.empreendedores) ? db.empreendedores : []}
              barragens={Array.isArray(db?.barragens) ? db.barragens : []}
              onNotify={showToast}
              initialCreateDraft={pendingVistoriaDraft}
              onConsumeInitialDraft={() => setPendingVistoriaDraft(null)}
            />
          )}

          {/* DOCUMENTOS (CATÁLOGO CENTRAL) */}
          {activeView === 'documentos' && (
            <DocumentosView
              userRole={userRole}
              commonData={{
                empreendedores: db.empreendedores,
                barragens: db.barragens,
                rts: db.rts
              }}
              onNotify={showToast}
            />
          )}

          {/* MESA VIRTUAL */}
          {activeView === 'mesa_virtual' && (
            <MesaVirtualView
              userRole={userRole}
              currentActor={{
                id: currentAuthUser?.id || currentUserProfile?.authUserId || currentUserProfile?.id || undefined,
                nome: currentUserProfile?.nome || currentAuthUser?.email || 'Usuário autenticado',
                login: currentUserProfile?.login || undefined,
                email: currentAuthUser?.email || currentUserProfile?.email || undefined,
                papel: userRole
              }}
              commonData={{
                empreendedores: Array.isArray(db?.empreendedores) ? db.empreendedores : [],
                barragens: Array.isArray(db?.barragens) ? db.barragens : [],
                rts: Array.isArray(db?.rts) ? db.rts : []
              }}
              portarias={Array.isArray(db?.portarias) ? db.portarias : []}
              usuarios={Array.isArray(db?.usuarios) ? db.usuarios : []}
              onNotify={showToast}
            />
          )}

          {/* ESTRUTURA DE INTEGRAÇÃO */}
          {activeView === 'integracao' && (
            <div>
              <div className="pagehead">
                <div>
                  <div className="eyebrow">Arquitetura e banco de dados</div>
                  <h2>Estrutura de integração e Base Central</h2>
                  <p>Configuração do banco de dados central e sincronização com o armazenamento local.</p>
                </div>
              </div>

              {/* PAINEL BASE CENTRAL */}
              <div className="panel" style={{ marginBottom: '20px' }}>
                <div className="panel-head">
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                    <span className="badge green">Base Central</span>
                    <h3>Banco de Dados Institucional</h3>
                  </div>
                  <button
                    type="button"
                    className="btn light small"
                    onClick={() => {
                      showToast('Testando conexão com a base central...');
                      checkSupabaseConnection().then(status => {
                        setSupabaseStatus(status);
                        showToast(status.message);
                      });
                    }}
                  >
                    Testar conexão agora
                  </button>
                </div>
                <div className="panel-body">
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '16px', marginBottom: '18px' }}>
                    <div style={{ padding: '14px', borderRadius: '10px', background: '#f8fafc', border: '1px solid #e2e8f0' }}>
                      <span className="muted" style={{ fontSize: '13px', fontWeight: 700, display: 'block', marginBottom: '6px' }}>Status da Conexão</span>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '6px' }}>
                        <span className={`badge ${supabaseStatus.connected ? 'green' : supabaseStatus.configured ? 'amber' : 'gray'}`}>
                          {supabaseStatus.connected ? 'Conectado' : supabaseStatus.configured ? 'Offline / Local' : 'Não configurado'}
                        </span>
                        {supabaseStatus.latencyMs !== undefined && (
                          <span style={{ fontSize: '13px', color: '#475569' }}>{supabaseStatus.latencyMs}ms de latência</span>
                        )}
                      </div>
                      <p style={{ margin: 0, fontSize: '13.5px', lineHeight: 1.5, color: '#334155' }}>
                        {supabaseStatus.message}
                      </p>
                    </div>

                    <div style={{ padding: '14px', borderRadius: '10px', background: '#f8fafc', border: '1px solid #e2e8f0' }}>
                      <span className="muted" style={{ fontSize: '13px', fontWeight: 700, display: 'block', marginBottom: '6px' }}>Credenciais de Integração</span>
                      <div style={{ fontSize: '13.5px', lineHeight: 1.75 }}>
                        <div>
                          <b>Endereço da Base Central:</b>{' '}
                          {hasConfiguredSupabaseUrl() ? (
                            <span style={{ color: '#059669' }}>Configurado</span>
                          ) : (
                            <span style={{ color: '#d97706' }}>Pendente no ambiente</span>
                          )}
                        </div>
                        <div>
                          <b>Chave de Acesso:</b>{' '}
                          {hasConfiguredSupabaseAnonKey() ? (
                            <span style={{ color: '#059669' }}>Configurada</span>
                          ) : (
                            <span style={{ color: '#d97706' }}>Pendente no ambiente</span>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* AVISO DE SEGURANÇA E CONTROLE DE ACESSO */}
                  <div className="notice amber" style={{ marginBottom: '18px' }}>
                    <strong style={{ display: 'block', marginBottom: '4px' }}>
                      Política de Segurança e Controle de Acesso:
                    </strong>
                    As permissões de leitura e escrita seguem perfis institucionais autenticados (Administrador, Analista, Usuário e Visualizador), garantindo rastreabilidade e proteção dos cadastros centrais.
                  </div>

                  {/* PAINEL DE MIGRAÇÃO E CONTROLE LOCAL */}
                  <div style={{ borderTop: '1px solid #e2e8f0', paddingTop: '16px' }}>
                    <h4 style={{ fontSize: '15px', fontWeight: 700, margin: '0 0 10px', color: '#0f172a' }}>
                      Migração Segura de Registros Locais para a Base Central
                    </h4>
                    <p style={{ fontSize: '13.5px', lineHeight: 1.5, color: '#475569', margin: '0 0 14px' }}>
                      Os dados salvos no navegador ficam armazenados em cache local para contingência. A migração envia os registros existentes sem criar duplicidades (atualizando registros com o mesmo ID).
                    </p>

                    <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '16px' }}>
                      {Object.keys(db).map(k => {
                        const count = Array.isArray(db[k]) ? db[k].length : 0;
                        return (
                          <div
                            key={k}
                            style={{
                              padding: '7px 12px',
                              borderRadius: '8px',
                              background: '#f1f5f9',
                              fontSize: '13px',
                              color: '#1e293b'
                            }}
                          >
                            <span style={{ textTransform: 'capitalize' }}>{k}:</span> <b>{count}</b> local(is)
                          </div>
                        );
                      })}
                    </div>

                    <div style={{ display: 'flex', gap: '12px', alignItems: 'center', flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className="btn green"
                        disabled={isMigrating || !isSupabaseConfigured()}
                        onClick={async () => {
                          if (!isSupabaseConfigured()) {
                            showToast('Configuração da base central ausente no ambiente.');
                            return;
                          }
                          setIsMigrating(true);
                          showToast('Iniciando envio dos dados locais para a base central...');
                          try {
                            const res = await notificaDataService.migrateLocalToSupabase();
                            setMigrationSummary({
                              totalMigrated: res.totalMigrated,
                              errorCount: res.errorCount,
                              summaries: res.summaries
                            });
                            if (res.success) {
                              showToast(`Migração concluída com sucesso! ${res.totalMigrated} registros enviados.`);
                            } else {
                              showToast(`Migração finalizada com ${res.errorCount} erro(s). Confira os detalhes abaixo.`);
                            }
                          } catch (err: any) {
                            showToast(`Falha na migração: ${err?.message || 'Erro desconhecido'}`);
                          } finally {
                            setIsMigrating(false);
                          }
                        }}
                      >
                        {isMigrating ? 'Migrando registros...' : 'Migrar registros locais para a base central'}
                      </button>

                      {migrationSummary && (
                        <span style={{ fontSize: '13.5px', color: migrationSummary.errorCount > 0 ? '#92400e' : '#065f46' }}>
                          Resultado: <b>{migrationSummary.totalMigrated}</b> enviados ·{' '}
                          <b>{migrationSummary.errorCount}</b> erro(s).
                        </span>
                      )}
                    </div>

                    {/* RELATÓRIO DETALHADO DE MIGRAÇÃO */}
                    {migrationSummary && migrationSummary.summaries.length > 0 && (
                      <div style={{ marginTop: '14px', padding: '14px', background: '#f8fafc', borderRadius: '8px', border: '1px solid #cbd5e1', fontSize: '13px' }}>
                        <strong style={{ display: 'block', marginBottom: '8px' }}>Resumo por coleção:</strong>
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '8px' }}>
                          {migrationSummary.summaries.map(s => (
                            <div key={s.collection} style={{ padding: '8px 10px', background: '#ffffff', borderRadius: '6px', border: '1px solid #cbd5e1' }}>
                              <b style={{ textTransform: 'capitalize' }}>{s.collection}</b>: {s.migrated}/{s.totalLocal} migrados
                              {s.errors.length > 0 && (
                                <div style={{ color: '#dc2626', fontSize: '12.5px', marginTop: '4px' }}>
                                  {s.errors.length} erro(s): {s.errors.slice(0, 2).join('; ')}
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* SALVAGUARDA DE LIMPEZA LOCAL APENAS APÓS CONFERÊNCIA */}
                    <div style={{ marginTop: '20px', padding: '16px', background: '#fffbeb', borderRadius: '10px', border: '1px solid #fde68a' }}>
                      <strong style={{ fontSize: '14.5px', color: '#92400e', display: 'block', marginBottom: '6px' }}>
                        Salvaguarda do Armazenamento Local
                      </strong>
                      <p style={{ fontSize: '13.5px', lineHeight: 1.5, color: '#78350f', margin: '0 0 10px' }}>
                        Por segurança, o Administra Barragens nunca apaga o armazenamento local automaticamente. A remoção da cópia local só deve ser realizada após confirmar que todos os registros estão sincronizados na base central.
                      </p>
                      <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13.5px', color: '#78350f', cursor: 'pointer', marginBottom: '12px' }}>
                        <input
                          type="checkbox"
                          checked={confirmLocalClear}
                          onChange={e => setConfirmLocalClear(e.target.checked)}
                        />
                        <span>Confirmo que conferi os registros na base central e desejo remover a cópia local deste navegador.</span>
                      </label>
                      <button
                        type="button"
                        className="btn light small"
                        disabled={!confirmLocalClear}
                        style={{ color: confirmLocalClear ? '#dc2626' : '#475569', borderColor: confirmLocalClear ? '#fca5a5' : '#cbd5e1' }}
                        onClick={() => {
                          if (!confirmLocalClear) return;
                          if (window.confirm('Tem certeza absoluta de que deseja limpar os dados locais deste navegador? Os registros salvos na base central NÃO serão afetados.')) {
                            const ok = notificaDataService.clearLocalDataAfterConfirmation();
                            if (ok) {
                              setConfirmLocalClear(false);
                              showToast('Armazenamento local deste navegador foi limpo com segurança.');
                            } else {
                              showToast('Falha ao limpar armazenamento local.');
                            }
                          }
                        }}
                      >
                        Limpar dados locais do navegador
                      </button>
                    </div>
                  </div>
                </div>
              </div>

              {/* INTEGRAÇÃO COM OS DEMAIS SISTEMAS (NOTIFICA, CLASSIFICA, FISCALIZA) */}
              <div className="panel" style={{ marginBottom: '20px' }}>
                <div className="panel-head">
                  <div>
                    <h3>Credenciais de Integração dos Demais Sistemas</h3>
                    <small style={{ color: '#475569', fontSize: '13px', display: 'block', marginTop: '4px' }}>
                      Leitura dinâmica das variáveis de servidor para Notifica, Classifica e Fiscaliza (sem expor chaves no código ou no navegador).
                    </small>
                  </div>
                  <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="btn light small"
                      onClick={() => {
                        const pendingVars = externalIntegrations
                          .flatMap(sys => sys.variaveis)
                          .filter(v => !v.configurada || !v.formatoValido)
                          .map(v => `${v.nome}=`);
                        const fallbackVars = [
                          'NOTIFICA_SUPABASE_URL=',
                          'NOTIFICA_SUPABASE_SERVICE_ROLE_KEY=',
                          'CLASSIFICA_SUPABASE_URL=',
                          'CLASSIFICA_SUPABASE_SERVICE_ROLE_KEY=',
                          'FISCALIZA_SUPABASE_URL=',
                          'FISCALIZA_SUPABASE_SERVICE_ROLE_KEY='
                        ];
                        const content = (pendingVars.length > 0 ? pendingVars : fallbackVars).join('\n');
                        if (navigator.clipboard?.writeText) {
                          navigator.clipboard.writeText(content).then(
                            () => showToast('Nomes das variáveis copiados (preencha os valores no Vercel / .env).'),
                            () => showToast('Não foi possível copiar para a área de transferência.')
                          );
                        }
                      }}
                    >
                      Copiar nomes (.env)
                    </button>
                    <button
                      type="button"
                      className="btn light small"
                      disabled={loadingIntegrations}
                      onClick={() => fetchExternalIntegrationsStatus()}
                    >
                      {loadingIntegrations ? 'Verificando...' : 'Verificar variáveis no servidor'}
                    </button>
                  </div>
                </div>
                <div className="panel-body">
                  <div className="notice slate" style={{ marginBottom: '14px', fontSize: '13.5px' }}>
                    Por segurança, as chaves de acesso (<code>service_role</code>) dos sistemas consumidores são configuradas exclusivamente nas variáveis de ambiente do servidor (<code>.env</code> / Vercel) e nunca são exibidas ou gravadas no navegador.
                    {integrationsCheckedAt && (
                      <span style={{ display: 'block', marginTop: '4px', color: '#475569' }}>
                        Última verificação no servidor: {new Date(integrationsCheckedAt).toLocaleString('pt-BR')}
                      </span>
                    )}
                  </div>

                  {integrationsError && (
                    <div className="notice amber" style={{ marginBottom: '14px', fontSize: '13.5px' }}>
                      {integrationsError}
                    </div>
                  )}

                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '14px' }}>
                    {externalIntegrations.map(sys => (
                      <div
                        key={sys.sistema}
                        style={{
                          padding: '14px',
                          borderRadius: '10px',
                          background: '#f8fafc',
                          border: `1px solid ${sys.configurado ? '#a7f3d0' : '#e2e8f0'}`
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px', gap: '8px' }}>
                          <strong style={{ fontSize: '15px', color: '#0f172a' }}>{sys.sistema}</strong>
                          <span className={`badge ${sys.configurado ? 'green' : 'amber'}`}>
                            {sys.configurado ? 'Configurado no servidor' : 'Pendente no ambiente'}
                          </span>
                        </div>
                        <p style={{ margin: '0 0 10px', fontSize: '13px', lineHeight: 1.45, color: '#475569' }}>
                          {sys.descricao}
                        </p>
                        <div style={{ display: 'grid', gap: '6px' }}>
                          {sys.variaveis.map(v => (
                            <div
                              key={v.nome}
                              style={{
                                display: 'flex',
                                justifyContent: 'space-between',
                                alignItems: 'center',
                                gap: '8px',
                                padding: '8px 10px',
                                borderRadius: '6px',
                                background: '#ffffff',
                                border: '1px solid #cbd5e1',
                                fontSize: '12.5px'
                              }}
                            >
                              <div style={{ minWidth: 0 }}>
                                <div style={{ fontFamily: 'monospace', fontWeight: 600, color: '#0f172a', wordBreak: 'break-all' }}>
                                  {v.nome}
                                </div>
                                <div style={{ fontSize: '12px', color: '#475569' }}>{v.rotulo}</div>
                              </div>
                              <span className={`badge ${v.configurada && v.formatoValido ? 'green' : v.configurada ? 'red' : 'gray'}`}>
                                {v.configurada && v.formatoValido
                                  ? 'Configurada'
                                  : v.configurada
                                  ? 'Formato inválido'
                                  : 'Pendente'}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              {/* POLÍTICA S2S · CLASSIFICA (SOMENTE ADMINISTRADOR ATIVO) */}
              <IntegracaoPoliticaClassificaPanel
                canManage={canManageS2sPoliticasClient({
                  hasValidAuthenticatedAccess,
                  userRole,
                  situacao: currentUserProfile?.situacao,
                  forcePasswordChange: currentUserProfile?.forcePasswordChange
                })}
                supabaseConfigured={isSupabaseConfigured()}
                onNotify={showToast}
              />

              {/* FILA DE SOLICITAÇÕES S2S (ALTERAÇÃO E INATIVAÇÃO CONTROLADA) */}
              <SolicitacoesS2sAdminPanel
                canManage={canManageS2sPoliticasClient({
                  hasValidAuthenticatedAccess,
                  userRole,
                  situacao: currentUserProfile?.situacao,
                  forcePasswordChange: currentUserProfile?.forcePasswordChange
                })}
                supabaseConfigured={isSupabaseConfigured()}
                onNotify={showToast}
              />

              <div className="notice green" style={{ marginBottom: '16px' }}>
                O Administra será a referência central para empreendedores, barragens, responsáveis técnicos, municípios e perfis de usuários. Os sistemas consumidores continuarão responsáveis por seus próprios documentos e fluxos.
              </div>

              <div className="grid2">
                <div className="panel">
                  <div className="panel-head">
                    <h3>Cadastros centrais previstos</h3>
                  </div>
                  <div className="panel-body" style={{ display: 'grid', gap: '10px' }}>
                    <div className="rowcard">
                      <span>
                        <b>Empreendedores</b>
                        <span className="td-sub">Cadastro central com identificadores e dados de contato.</span>
                      </span>
                      <span className="badge gray">Administra</span>
                    </div>

                    <div className="rowcard">
                      <span>
                        <b>Barragens</b>
                        <span className="td-sub">Registro individual de estruturas, vínculos e identificadores.</span>
                      </span>
                      <span className="badge gray">Administra</span>
                    </div>

                    <div className="rowcard">
                      <span>
                        <b>Responsáveis técnicos</b>
                        <span className="td-sub">Profissionais, conselhos, registros e vínculos técnicos.</span>
                      </span>
                      <span className="badge gray">Administra</span>
                    </div>

                    <div className="rowcard">
                      <span>
                        <b>Municípios</b>
                        <span className="td-sub">Referência mantida no Administra; sem módulo independente.</span>
                      </span>
                      <span className="badge gray">Referência</span>
                    </div>
                  </div>
                </div>

                <div className="panel">
                  <div className="panel-head">
                    <h3>Princípios para a etapa de integração</h3>
                  </div>
                  <div className="panel-body">
                    <ul style={{ paddingLeft: '20px', color: '#334155', fontSize: '13.5px', lineHeight: 1.85, margin: 0 }}>
                      <li>Identificadores estáveis para relacionar registros.</li>
                      <li>Origem, data e responsável identificáveis nas alterações.</li>
                      <li>Preservação dos dados originais recebidos de cada sistema.</li>
                      <li>Decisão humana quando houver divergência ou possível duplicidade.</li>
                      <li>Independência operacional dos sistemas consumidores.</li>
                      <li>Contas individuais vinculadas a perfis institucionais.</li>
                    </ul>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* REFERÊNCIAS CENTRAIS */}
          {activeView === 'referencias' && (
            <div>
              <div className="pagehead">
                <div>
                  <div className="eyebrow">Dados de referência</div>
                  <h2>Referências centrais</h2>
                  <p>Informações de domínio comum mantidas no Administra para uso futuro pelos sistemas integrados.</p>
                </div>
              </div>

              <div className="panel">
                <div className="panel-head">
                  <h3>Municípios de Mato Grosso</h3>
                  <span className="badge blue">Base central · sem módulo próprio</span>
                </div>
                <div className="panel-body">
                  <div className="notice slate">
                    O catálogo municipal deve ser mantido nesta referência central e utilizado pelos formulários do Administra. Na integração, Classifica 2.0, Notifica e Fiscaliza Campo consultarão a mesma fonte, evitando manutenção duplicada.
                  </div>
                  <div style={{ marginTop: '14px' }} className="splitline">
                    <span className="muted" style={{ fontSize: '13.5px' }}>
                      Registros de referência carregados: <b>{db.municipios.length}</b>
                    </span>
                    <span className="badge amber">Aguardando definição da fonte oficial</span>
                  </div>
                  <p className="micro muted" style={{ margin: '12px 0 0' }}>
                    Nenhum município fictício foi incluído. A lista oficial deverá ser incorporada quando a fonte de referência for definida.
                  </p>
                </div>
              </div>
            </div>
          )}
        </section>

        <footer className="footnote">
          Administra · Coordenadoria de Segurança de Barragens · SURH / SEMA-MT ·{' '}
          {supabaseStatus.connected ? 'Base central integrada e autenticada.' : 'Operando em armazenamento local.'}
        </footer>
      </main>

      {/* DYNAMIC RECORD MODAL (for empreendedores, barragens, rts, usuarios) */}
      {modalConfig && (() => {
        if (modalConfig.key === 'empreendedores') {
          return (
            <EmpreendedorModal
              key={`emp-${modalConfig.index ?? 'new'}`}
              record={modalConfig.record}
              isNew={modalConfig.index === null}
              barragens={db.barragens}
              onClose={() => setModalConfig(null)}
              onSave={handleSaveCustomRecord}
            />
          );
        }
        if (modalConfig.key === 'barragens') {
          return (
            <BarragemModal
              key={`barragem-${modalConfig.index ?? 'new'}`}
              record={modalConfig.record}
              isNew={modalConfig.index === null}
              empreendedores={db.empreendedores}
              barragens={db.barragens}
              onCreateEmpreendedor={handleCreateEmpreendedorFromVinculo}
              onSyncRecordFromVinculo={handleSyncBarragemFromVinculo}
              onClose={() => setModalConfig(null)}
              onSave={handleSaveCustomRecord}
            />
          );
        }
        if (modalConfig.key === 'rts') {
          return (
            <RtModal
              key={`rt-${modalConfig.index ?? 'new'}`}
              record={modalConfig.record}
              isNew={modalConfig.index === null}
              barragens={db.barragens}
              empreendedores={db.empreendedores}
              existingRts={db.rts}
              onClose={() => setModalConfig(null)}
              onSave={handleSaveCustomRecord}
            />
          );
        }
        if (modalConfig.key === 'usuarios') {
          return (
            <UsuarioModal
              key={`user-${modalConfig.index ?? 'new'}`}
              record={modalConfig.record}
              isNew={modalConfig.index === null}
              onClose={() => setModalConfig(null)}
              onSave={handleSaveCustomRecord}
            />
          );
        }
        return (
          <GenericRecordModal
            key={`${modalConfig.key}-${modalConfig.index ?? 'new'}`}
            config={modules[modalConfig.key]}
            record={modalConfig.record}
            isNew={modalConfig.index === null}
            onClose={() => setModalConfig(null)}
            onSubmit={handleSaveRecord}
          />
        );
      })()}

      {/* MODAL DE VISUALIZAÇÃO DE REGISTRO (Empreendedores, Barragens, RTs) */}
      {viewingRecord && (
        <VisualizacaoModal
          key={`view-${viewingRecord.key}-${viewingRecord.index ?? 'item'}`}
          moduleKey={viewingRecord.key}
          record={viewingRecord.record}
          index={viewingRecord.index}
          db={db}
          userRole={userRole}
          canEdit={userRole === 'Administrador' || !viewingRecord.record.createdBy || viewingRecord.record.createdBy === currentAuthUser?.id}
          canSolicitarVistoria={canCreateSolicitacaoVistoriaRole(userRole)}
          onClose={() => setViewingRecord(null)}
          onEdit={() => {
            const { key, index } = viewingRecord;
            setViewingRecord(null);
            handleOpenRecordModal(key, index);
          }}
          onOpenSemaDocs={(emp) => {
            setViewingRecord(null);
            setEmpreendedorSemaModal(emp);
          }}
          onSolicitarVistoria={(dam) => {
            if (!canCreateSolicitacaoVistoriaRole(userRole)) return;
            const draft = buildBarragemSolicitacaoDraft(dam, db.empreendedores);
            setViewingRecord(null);
            setPendingVistoriaDraft(draft);
            navigateToView('solicitacoes_vistoria');
          }}
        />
      )}

      {/* APPROVAL MODAL (Administrador aprova solicitação e define função) */}
      {userToApprove && (
        <div className="modal-back">
          <div className="modal" style={{ maxWidth: '480px', width: '100%' }}>
            <div className="modal-head">
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span style={{ fontSize: '18px', color: '#047857' }}>✓</span>
                <div>
                  <h3 style={{ margin: 0, fontSize: '17px', fontWeight: 700 }}>Aprovar Solicitação de Acesso</h3>
                  <p style={{ margin: 0, fontSize: '13px', color: '#475569' }}>
                    Defina a função para provisionar a credencial de acesso institucional
                  </p>
                </div>
              </div>
              <button type="button" className="modal-close" onClick={() => setUserToApprove(null)}>×</button>
            </div>
            <div className="modal-body">
              <div
                style={{
                  padding: '12px 14px',
                  background: '#f8fafc',
                  borderRadius: '8px',
                  border: '1px solid #cbd5e1',
                  marginBottom: '14px',
                  fontSize: '13.5px',
                  lineHeight: '1.6'
                }}
              >
                <div><strong>Servidor:</strong> {userToApprove.nome}</div>
                <div><strong>Matrícula:</strong> {userToApprove.matricula || '—'}</div>
                <div><strong>E-mail institucional:</strong> {userToApprove.email}</div>
                <div><strong>Perfil Profissional:</strong> {userToApprove.perfilProfissional || '—'}</div>
                <div><strong>Setor:</strong> {userToApprove.setor || '—'}</div>
              </div>

              <div className="form-field">
                <label style={{ display: 'block', fontSize: '13.5px', fontWeight: 700, color: '#1e293b', marginBottom: '4px' }}>
                  Atribuir Função / Papel Institucional (RBAC) *
                </label>
                <select
                  className="select"
                  value={approvalRole}
                  onChange={e => setApprovalRole(e.target.value as UserRole)}
                  disabled={isApproving}
                >
                  <option value="Administrador">Administrador (Acesso total)</option>
                  <option value="Analista">Analista (Conciliação e consultas SEMA-MT)</option>
                  <option value="Usuário">Usuário (Operacional: cria e edita próprios)</option>
                  <option value="Visualizador">Visualizador (Somente leitura)</option>
                </select>
              </div>

              <p style={{ fontSize: '13px', color: '#475569', lineHeight: 1.5, marginTop: '10px' }}>
                Ao confirmar, a conta é provisionada por fluxo seguro de convite institucional e o status é alterado para <strong>Ativo</strong>.
              </p>
            </div>
            <div className="modal-foot">
              <button type="button" className="btn light" onClick={() => setUserToApprove(null)} disabled={isApproving}>
                Cancelar
              </button>
              <button type="button" className="btn green" onClick={handleConfirmApproval} disabled={isApproving}>
                {isApproving ? 'Provisionando credencial...' : 'Confirmar Aprovação e Ativar'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* REJECTION MODAL (Administrador recusa solicitação sem conceder acesso) */}
      {userToReject && (
        <div className="modal-back">
          <div className="modal" style={{ maxWidth: '460px', width: '100%' }}>
            <div className="modal-head">
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span style={{ fontSize: '18px', color: '#dc2626' }}>✕</span>
                <div>
                  <h3 style={{ margin: 0, fontSize: '17px', fontWeight: 700, color: '#991b1b' }}>Recusar Solicitação de Acesso</h3>
                  <p style={{ margin: 0, fontSize: '13px', color: '#475569' }}>
                    O usuário não terá acesso concedido ao sistema
                  </p>
                </div>
              </div>
              <button type="button" className="modal-close" onClick={() => setUserToReject(null)}>×</button>
            </div>
            <div className="modal-body">
              <p style={{ fontSize: '14px', color: '#1e293b', lineHeight: 1.5, margin: '0 0 12px' }}>
                Confirma a recusa da solicitação de acesso de <strong>{userToReject.nome}</strong> ({userToReject.email})?
              </p>
              <div className="form-field">
                <label style={{ display: 'block', fontSize: '13px', fontWeight: 700, color: '#1e293b', marginBottom: '4px' }}>
                  Motivo da recusa (opcional)
                </label>
                <input
                  className="input"
                  value={rejectMotivo}
                  onChange={e => setRejectMotivo(e.target.value)}
                  placeholder="Ex.: Matrícula ou vínculo funcional não identificado"
                  disabled={isRejecting}
                />
              </div>
            </div>
            <div className="modal-foot">
              <button type="button" className="btn light" onClick={() => setUserToReject(null)} disabled={isRejecting}>
                Cancelar
              </button>
              <button
                type="button"
                className="btn"
                style={{ background: '#dc2626', color: '#ffffff' }}
                onClick={handleConfirmRejection}
                disabled={isRejecting}
              >
                {isRejecting ? 'Registrando recusa...' : 'Confirmar Recusa'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* PASSWORD RESET MODAL (Administrador redefine senha no servidor via DEFAULT_TEMP_PASSWORD) */}
      {userToResetPassword && (
        <div className="modal-back">
          <div className="modal" style={{ maxWidth: '480px', width: '100%' }}>
            <div className="modal-head">
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span style={{ fontSize: '18px', color: '#b45309' }}>🔑</span>
                <div>
                  <h3 style={{ margin: 0, fontSize: '17px', fontWeight: 700 }}>Redefinir Senha de Acesso</h3>
                  <p style={{ margin: 0, fontSize: '13px', color: '#475569' }}>
                    Aplica a senha temporária institucional e exige troca no próximo login
                  </p>
                </div>
              </div>
              <button type="button" className="modal-close" onClick={() => setUserToResetPassword(null)}>×</button>
            </div>
            <div className="modal-body">
              <p style={{ fontSize: '14px', color: '#1e293b', margin: '0 0 12px', lineHeight: '1.5' }}>
                Confirma a redefinição de senha para <strong>{userToResetPassword.nome}</strong>?
              </p>
              <div
                style={{
                  padding: '12px 14px',
                  background: '#fffbeb',
                  border: '1px solid #fde68a',
                  borderRadius: '8px',
                  fontSize: '13.5px',
                  color: '#92400e',
                  lineHeight: '1.5'
                }}
              >
                A nova senha temporária é aplicada exclusivamente no servidor e não será exibida na tela. No próximo acesso, o servidor será bloqueado até cadastrar uma senha pessoal.
              </div>
            </div>
            <div className="modal-foot">
              <button type="button" className="btn light" onClick={() => setUserToResetPassword(null)} disabled={isResettingPassword}>
                Cancelar
              </button>
              <button
                type="button"
                className="btn"
                style={{ background: '#b45309', color: '#ffffff' }}
                onClick={handleConfirmResetPassword}
                disabled={isResettingPassword}
              >
                {isResettingPassword ? 'Redefinindo...' : 'Confirmar Redefinição'}
              </button>
            </div>
          </div>
        </div>
      )}

      <ChangeOwnPasswordModal
        isOpen={showChangeOwnPasswordModal}
        profile={currentUserProfile}
        onClose={() => setShowChangeOwnPasswordModal(false)}
        onPasswordChanged={(updatedProfile) => {
          if (updatedProfile) {
            setCurrentUserProfile(updatedProfile);
            setUserRole(updatedProfile.papel);
          }
          showToast('Senha atualizada com sucesso.');
        }}
        onDefaultResetSuccess={(message) => {
          setShowChangeOwnPasswordModal(false);
          setCurrentAuthUser(null);
          setCurrentUserProfile(null);
          setUserRole('Visualizador');
          setIsPasswordRecoveryMode(false);
          setAuthErrorNotice(message);
          setShowLoginModal(false);
          navigateToView('home', { replace: true });
        }}
      />

      {/* PRODUCTIVITY MODAL */}
      {prodModalIndex !== null && (() => {
        const record = prodModalRecord || {};
        return (
          <ProductivityModal
            record={record}
            isNew={prodModalIndex === 'new'}
            onClose={() => setProdModalIndex(null)}
            onSubmit={handleSaveProductivity}
          />
        );
      })()}

      {/* PORTARIA MODAL */}
      {portariaModalIndex !== null && (() => {
        const record = portariaModalRecord || {};
        return (
          <div
            className="modal-back"
            onClick={e => {
              if (e.target === e.currentTarget) setPortariaModalIndex(null);
            }}
          >
            <form className="modal" onSubmit={handleSavePortaria}>
              <div className="modal-head">
                <h3>{portariaModalIndex === 'new' ? 'Novo trâmite' : 'Editar trâmite'} · Portaria</h3>
                <button type="button" className="modal-close" onClick={() => setPortariaModalIndex(null)}>×</button>
              </div>
              <div className="modal-body">
                <div className="form-grid">
                  <div className="form-field">
                    <label>Número do processo</label>
                    <input className="input" name="processNumber" required defaultValue={record.processNumber || ''} />
                  </div>
                  <div className="form-field">
                    <label>Número da Portaria</label>
                    <input className="input" name="orderNumber" required defaultValue={record.orderNumber || ''} />
                  </div>
                  <div className="form-field">
                    <label>Data de envio</label>
                    <input className="input" name="sentDate" type="date" required defaultValue={record.sentDate || new Date().toISOString().slice(0, 10)} />
                  </div>
                  <div className="form-field">
                    <label>Data de finalização</label>
                    <input className="input" name="finalDate" type="date" defaultValue={record.finalDate || ''} />
                  </div>

                  <div className="form-field full">
                    <label>Etapas do trâmite</label>
                    <label className="product-option">
                      <input type="checkbox" name="secretarySigned" defaultChecked={Boolean(record.secretarySigned)} />
                      Assinatura da Secretaria
                    </label>
                    <label className="product-option">
                      <input type="checkbox" name="extractPublished" defaultChecked={Boolean(record.extractPublished)} />
                      Extrato publicado
                    </label>
                    <label className="product-option">
                      <input type="checkbox" name="orderPublished" defaultChecked={Boolean(record.orderPublished)} />
                      Portaria publicada
                    </label>
                    <label className="product-option">
                      <input type="checkbox" name="draft" defaultChecked={Boolean(record.draft)} />
                      Manter como rascunho
                    </label>
                  </div>

                  <div className="form-field full">
                    <label>Observações internas</label>
                    <textarea className="textarea" name="notes" defaultValue={record.notes || ''} />
                  </div>
                </div>
              </div>
              <div className="modal-foot">
                <button type="button" className="btn light" onClick={() => setPortariaModalIndex(null)}>Cancelar</button>
                <button type="submit" className="btn green">Salvar trâmite</button>
              </div>
            </form>
          </div>
        );
      })()}

      {/* MODAL DE VISUALIZAÇÃO COMPLETA: USUÁRIO */}
      {viewingUsuario && (() => {
        const u = viewingUsuario;
        const sit = u.situacao || 'Ativo';
        const sitBadge = sit === 'Ativo' ? 'green' : sit === 'Pendente' ? 'amber' : sit === 'Recusado' ? 'red' : 'gray';
        const createdActor = u.createdBy
          ? resolveAuditActorDisplay(u.createdBy, { usuarios: db.usuarios, userRole })
          : null;
        const updatedActor = resolveAuditActorDisplay(u.updatedBy, {
          usuarios: db.usuarios,
          userRole,
          fallback: TEXT_NAO_REGISTRADO
        });
        return (
          <div
            className="modal-back"
            onClick={e => {
              if (e.target === e.currentTarget) setViewingUsuario(null);
            }}
          >
            <div className="modal" style={{ width: 'min(780px, 100%)' }}>
              <div className="modal-head">
                <div>
                  <h3>{displayTextOrFallback(u.nome, TEXT_NAO_INFORMADO)}</h3>
                  <span className="micro muted">
                    ID: {displayTextOrFallback(u.id, TEXT_NAO_REGISTRADO)} · Matrícula: {displayTextOrFallback(u.matricula, TEXT_NAO_INFORMADO)}
                  </span>
                </div>
                <button type="button" className="modal-close" onClick={() => setViewingUsuario(null)} aria-label="Fechar">
                  ✕
                </button>
              </div>
              <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                <DetailSection
                  title="Identificação Funcional e Permissões"
                  tone="neutral"
                  rightBadge={
                    <div style={{ display: 'flex', gap: '6px' }}>
                      <span className={`badge ${u.papel === 'Administrador' ? 'blue' : 'gray'}`}>{displayTextOrFallback(u.papel, TEXT_NAO_INFORMADO)}</span>
                      <span className={`badge ${sitBadge}`}>{sit}</span>
                    </div>
                  }
                >
                  <DetailFieldGrid>
                    <DetailFieldItem label="ID do cadastro" value={displayTextOrFallback(u.id, TEXT_NAO_REGISTRADO)} mono />
                    <DetailFieldItem label="ID de autenticação (auth_user_id)" value={displayTextOrFallback(u.authUserId, TEXT_NAO_REGISTRADO)} mono />
                    <DetailFieldItem label="Nome completo" value={displayTextOrFallback(u.nome, TEXT_NAO_INFORMADO)} />
                    <DetailFieldItem label="Matrícula funcional" value={displayTextOrFallback(u.matricula, TEXT_NAO_INFORMADO)} mono />
                    <DetailFieldItem label="Login de acesso" value={displayTextOrFallback(u.login, TEXT_NAO_INFORMADO)} mono />
                    <DetailFieldItem
                      label="E-mail institucional"
                      value={formatContactByPermission(u.email, userRole, 'email', TEXT_NAO_INFORMADO)}
                    />
                    <DetailFieldItem label="Perfil profissional" value={displayTextOrFallback(u.perfilProfissional, TEXT_NAO_INFORMADO)} />
                    <DetailFieldItem label="Setor de lotação" value={displayTextOrFallback(u.setor, TEXT_NAO_INFORMADO)} />
                    <DetailFieldItem label="Papel de acesso (RBAC)" value={displayTextOrFallback(u.papel, TEXT_NAO_INFORMADO)} />
                    <DetailFieldItem label="Situação funcional" value={sit} />
                    <DetailFieldItem
                      label="Troca de senha obrigatória no próximo acesso"
                      value={u.forcePasswordChange ? 'Sim' : 'Não'}
                    />
                    <DetailFieldItem label="Observações" value={displayTextOrFallback(u.observacoes, TEXT_NAO_INFORMADO)} fullWidth />
                  </DetailFieldGrid>
                </DetailSection>

                <DetailSection
                  title="Origem e Solicitação de Acesso"
                  subtitle="Proveniência da conta ou solicitação inicial"
                  tone="origin"
                >
                  <DetailFieldGrid>
                    <DetailFieldItem
                      label="Sistema / Fluxo de origem"
                      value={u.createdBy ? 'Administra (Cadastro administrativo)' : 'Administra (Auto-cadastro / Solicitação de acesso)'}
                    />
                    <DetailFieldItem
                      label="Criado / solicitado por"
                      value={
                        createdActor
                          ? createdActor.displayName
                          : 'Auto-cadastro / Solicitante não autenticado na criação'
                      }
                      subvalue={createdActor?.roleOrProfile}
                    />
                    <DetailFieldItem
                      label="Data e hora da criação / solicitação"
                      value={formatDateTimePtBr(u.createdAt, TEXT_NAO_REGISTRADO)}
                      tabularNums
                    />
                  </DetailFieldGrid>
                </DetailSection>

                <DetailSection
                  title="Aprovação, Recusa e Manutenção no Administra"
                  subtitle="Alterações administrativas e lacunas de histórico persistido"
                  tone="admin"
                >
                  <DetailFieldGrid>
                    <DetailFieldItem label="Aprovado ou recusado por" value={TEXT_NAO_REGISTRADO} />
                    <DetailFieldItem label="Data e hora da aprovação / recusa" value={TEXT_NAO_REGISTRADO} />
                    <DetailFieldItem
                      label="Último editor registrado (updated_by)"
                      value={updatedActor.displayName}
                      subvalue={updatedActor.roleOrProfile}
                    />
                    <DetailFieldItem
                      label="Data e hora da última atualização"
                      value={formatDateTimePtBr(u.updatedAt, TEXT_NAO_REGISTRADO)}
                      tabularNums
                    />
                  </DetailFieldGrid>
                </DetailSection>
              </div>
              <div className="modal-foot">
                <button type="button" className="btn light" onClick={() => setViewingUsuario(null)}>Fechar</button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* MODAL DE VISUALIZAÇÃO COMPLETA: PRODUTIVIDADE */}
      {viewingProdutividade && (() => {
        const rec = viewingProdutividade;
        const surhDef = rec.productCode ? SURH_PRODUCTS.find(p => p.code === rec.productCode) : undefined;
        const prodOrigin = resolveMasterRecordOriginSummary(rec, {
          usuarios: db.usuarios,
          userRole,
          explicitOriginSystem:
            rec.sourceType === 'system'
              ? rec.sourceName || 'Sistema integrado'
              : 'Administra (Lançamento manual)',
          explicitAuthor: rec.createdBy || rec.serverName
        });
        const updatedActor = resolveAuditActorDisplay(rec.updatedBy, {
          usuarios: db.usuarios,
          userRole,
          fallback: TEXT_NAO_REGISTRADO
        });
        const kindLabel =
          rec.kind === 'extra'
            ? 'Atividade extra de gestão — art. 8º'
            : rec.kind === 'unscored'
            ? 'Atividade realizada sem pontuação'
            : 'Produto pontuável — Anexo I SURH';

        return (
          <div
            className="modal-back"
            onClick={e => {
              if (e.target === e.currentTarget) setViewingProdutividade(null);
            }}
          >
            <div className="modal" style={{ width: 'min(800px, 100%)' }}>
              <div className="modal-head">
                <div>
                  <h3>{displayTextOrFallback(rec.productTitle || rec.unscoredType, 'Lançamento de Produtividade')}</h3>
                  <span className="micro muted">
                    ID: {displayTextOrFallback(rec.id, TEXT_NAO_REGISTRADO)} · {kindLabel}
                  </span>
                </div>
                <button type="button" className="modal-close" onClick={() => setViewingProdutividade(null)} aria-label="Fechar">
                  ✕
                </button>
              </div>
              <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                <DetailSection
                  title="Identificação e Dados da Atividade / Produto"
                  tone="neutral"
                  rightBadge={<span className="badge blue">{getProductivityPoints(rec)} ponto(s) contabilizado(s)</span>}
                >
                  <DetailFieldGrid>
                    <DetailFieldItem label="ID do lançamento" value={displayTextOrFallback(rec.id, TEXT_NAO_REGISTRADO)} mono />
                    <DetailFieldItem label="Tipo de lançamento" value={kindLabel} />
                    <DetailFieldItem label="Data de realização" value={formatDatePtBr(rec.date, TEXT_NAO_INFORMADO)} tabularNums />
                    <DetailFieldItem label="Servidor responsável" value={displayTextOrFallback(rec.serverName, TEXT_NAO_INFORMADO)} />
                    <DetailFieldItem label="Unidade / setor" value={displayTextOrFallback(rec.unit, TEXT_NAO_INFORMADO)} />
                    <DetailFieldItem
                      label="Código do produto SURH"
                      value={rec.kind === 'scored' ? displayTextOrFallback(rec.productCode, TEXT_NAO_INFORMADO) : TEXT_NAO_SE_APLICA}
                      mono
                    />
                    <DetailFieldItem
                      label="Título do produto SURH"
                      value={rec.kind === 'scored' ? displayTextOrFallback(rec.productTitle, TEXT_NAO_INFORMADO) : TEXT_NAO_SE_APLICA}
                      fullWidth
                    />
                    <DetailFieldItem
                      label="Nível / Pontuação unitária / Quantidade"
                      value={
                        rec.kind === 'scored'
                          ? `Nível ${surhDef?.level ?? TEXT_NAO_INFORMADO} · ${rec.unitPoints ?? TEXT_NAO_INFORMADO} pt/un · Qtd: ${rec.quantity ?? 1}`
                          : TEXT_NAO_SE_APLICA
                      }
                    />
                    <DetailFieldItem
                      label="Atividade sem pontuação (tipo / descrição)"
                      value={
                        rec.kind === 'unscored'
                          ? `${displayTextOrFallback(rec.unscoredType, TEXT_NAO_INFORMADO)}${rec.unscoredDescription ? ` — ${rec.unscoredDescription}` : ''}`
                          : TEXT_NAO_SE_APLICA
                      }
                    />
                    <DetailFieldItem
                      label="Pontos solicitados / aprovados (extra)"
                      value={
                        rec.kind === 'extra'
                          ? `Solicitado: ${rec.requestedPoints ?? TEXT_NAO_INFORMADO} · Aprovado: ${rec.approvedPoints ?? TEXT_NAO_REGISTRADO}`
                          : TEXT_NAO_SE_APLICA
                      }
                    />
                    <DetailFieldItem
                      label="Ordem de serviço / Aprovação prévia (extra)"
                      value={
                        rec.kind === 'extra'
                          ? `OS: ${displayTextOrFallback(rec.extraOrder, TEXT_NAO_INFORMADO)} · Aprovação: ${displayTextOrFallback(rec.extraApproval, TEXT_NAO_INFORMADO)}`
                          : TEXT_NAO_SE_APLICA
                      }
                    />
                    <DetailFieldItem label="Processo de referência" value={displayTextOrFallback(rec.processRef, TEXT_NAO_INFORMADO)} mono />
                    <DetailFieldItem label="Documento de referência" value={displayTextOrFallback(rec.documentRef, TEXT_NAO_INFORMADO)} mono />
                    <DetailFieldItem label="Descrição da atividade" value={displayTextOrFallback(rec.description, TEXT_NAO_INFORMADO)} fullWidth />
                    <DetailFieldItem label="Observações" value={displayTextOrFallback(rec.notes, TEXT_NAO_INFORMADO)} fullWidth />
                  </DetailFieldGrid>
                </DetailSection>

                <DetailSection
                  title="Lançamento e Origem"
                  subtitle="Fonte declarada e registro inicial de autoria"
                  tone="origin"
                >
                  <DetailFieldGrid>
                    <DetailFieldItem
                      label="Tipo de origem"
                      value={rec.sourceType === 'system' ? 'Sistema integrado (informado)' : 'Lançamento manual no Administra'}
                    />
                    <DetailFieldItem
                      label="Sistema / Fonte informada"
                      value={formatSystemLabel(rec.sourceName || (rec.sourceType === 'manual' ? 'administra' : ''))}
                    />
                    <DetailFieldItem
                      label="Registrado por"
                      value={prodOrigin.autor}
                      subvalue={prodOrigin.autorPerfil}
                    />
                    <DetailFieldItem
                      label="Data e hora do registro"
                      value={prodOrigin.dataHora}
                      tabularNums
                    />
                  </DetailFieldGrid>
                </DetailSection>

                <DetailSection
                  title="Validação e Planilha Oficial no Administra"
                  subtitle="Decisão da coordenação e controle de consolidação"
                  tone="admin"
                >
                  <DetailFieldGrid>
                    <DetailFieldItem
                      label="Situação da validação (atividade extra)"
                      value={rec.kind === 'extra' ? displayTextOrFallback(rec.extraStatus, 'Pendente') : TEXT_NAO_SE_APLICA}
                    />
                    <DetailFieldItem
                      label="Coordenador / Validador"
                      value={rec.kind === 'extra' ? displayTextOrFallback(rec.coordinator, TEXT_NAO_REGISTRADO) : TEXT_NAO_SE_APLICA}
                    />
                    <DetailFieldItem
                      label="Data e hora da validação"
                      value={rec.kind === 'extra' ? formatDateTimePtBr(rec.reviewedAt, TEXT_NAO_REGISTRADO) : TEXT_NAO_SE_APLICA}
                      tabularNums
                    />
                    <DetailFieldItem
                      label="Marcado na planilha oficial"
                      value={rec.inOfficialSheet ? 'Sim (Inserido)' : 'Não (Pendente)'}
                    />
                    <DetailFieldItem
                      label="Data e hora da marcação na planilha"
                      value={formatDateTimePtBr(rec.officialSheetAt, TEXT_NAO_REGISTRADO)}
                      tabularNums
                    />
                    <DetailFieldItem
                      label="Responsável pela marcação na planilha"
                      value={TEXT_NAO_REGISTRADO}
                    />
                    <DetailFieldItem
                      label="Último editor registrado (updated_by)"
                      value={updatedActor.displayName}
                      subvalue={updatedActor.roleOrProfile}
                    />
                    <DetailFieldItem
                      label="Última atualização"
                      value={formatDateTimePtBr(rec.updatedAt, TEXT_NAO_REGISTRADO)}
                      tabularNums
                    />
                  </DetailFieldGrid>
                </DetailSection>
              </div>
              <div className="modal-foot">
                <button type="button" className="btn light" onClick={() => setViewingProdutividade(null)}>Fechar</button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* MODAL DE VISUALIZAÇÃO COMPLETA: PORTARIA */}
      {viewingPortaria && (() => {
        const rec = viewingPortaria;
        const complete = Boolean(rec.secretarySigned && rec.extractPublished && rec.orderPublished);
        const status = rec.draft ? 'Rascunho' : complete ? 'Concluído' : 'Pendente';
        const statusClass = rec.draft ? 'gray' : complete ? 'green' : 'amber';
        const procNorm = String(rec.processNumber || '').trim().toLowerCase();
        const matchedDam = procNorm
          ? (db.barragens || []).find(
              (b: any) => String(b?.processo || '').trim().toLowerCase() === procNorm
            )
          : undefined;
        const matchedEmpInfo = matchedDam
          ? resolveDamEntrepreneur(matchedDam.empreendedorId || matchedDam.empreendedor, db.empreendedores)
          : null;
        const matchedEmpRecord = matchedEmpInfo?.id
          ? (db.empreendedores || []).find((e: any) => String(e.id) === String(matchedEmpInfo.id))
          : undefined;
        const originSummary = resolveMasterRecordOriginSummary(rec, {
          usuarios: db.usuarios,
          userRole
        });
        const updatedActor = resolveAuditActorDisplay(rec.updatedBy, {
          usuarios: db.usuarios,
          userRole,
          fallback: TEXT_NAO_REGISTRADO
        });

        return (
          <div
            className="modal-back"
            onClick={e => {
              if (e.target === e.currentTarget) setViewingPortaria(null);
            }}
          >
            <div className="modal" style={{ width: 'min(780px, 100%)' }}>
              <div className="modal-head">
                <div>
                  <h3>Portaria {displayTextOrFallback(rec.orderNumber, TEXT_NAO_INFORMADO)}</h3>
                  <span className="micro muted">
                    ID: {displayTextOrFallback(rec.id, TEXT_NAO_REGISTRADO)} · Processo: {displayTextOrFallback(rec.processNumber, TEXT_NAO_INFORMADO)}
                  </span>
                </div>
                <button type="button" className="modal-close" onClick={() => setViewingPortaria(null)} aria-label="Fechar">
                  ✕
                </button>
              </div>
              <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                <DetailSection
                  title="Identificação e Vínculos da Portaria"
                  tone="neutral"
                  rightBadge={<span className={`badge ${statusClass}`}>{status}</span>}
                >
                  <DetailFieldGrid>
                    <DetailFieldItem label="ID do registro" value={displayTextOrFallback(rec.id, TEXT_NAO_REGISTRADO)} mono />
                    <DetailFieldItem label="Número do processo" value={displayTextOrFallback(rec.processNumber, TEXT_NAO_INFORMADO)} mono />
                    <DetailFieldItem label="Número da Portaria" value={displayTextOrFallback(rec.orderNumber, TEXT_NAO_INFORMADO)} mono />
                    <DetailFieldItem label="Data de envio" value={formatDatePtBr(rec.sentDate, TEXT_NAO_INFORMADO)} tabularNums />
                    <DetailFieldItem label="Data de finalização" value={formatDatePtBr(rec.finalDate, TEXT_NAO_INFORMADO)} tabularNums />
                    <DetailFieldItem label="Rascunho" value={rec.draft ? 'Sim (Rascunho)' : 'Não (Trâmite oficial)'} />
                    <DetailFieldItem
                      label="Barragem / Empreendimento correspondente (por processo)"
                      value={
                        matchedDam
                          ? `${displayTextOrFallback(matchedDam.empreendimento || matchedDam.nome)} (${displayTextOrFallback(matchedDam.nome)})`
                          : 'Sem correspondência cadastral por número de processo'
                      }
                      subvalue={
                        matchedDam
                          ? `CAR: ${displayTextOrFallback(matchedDam.car)} · Município: ${displayTextOrFallback(matchedDam.municipio)}`
                          : undefined
                      }
                    />
                    <DetailFieldItem
                      label="Empreendedor correspondente"
                      value={matchedEmpInfo ? matchedEmpInfo.displayName : TEXT_NAO_INFORMADO}
                      subvalue={
                        matchedEmpRecord
                          ? `CPF/CNPJ: ${formatDocumentByPermission(matchedEmpRecord.cpfCnpj, userRole, TEXT_NAO_INFORMADO)}`
                          : undefined
                      }
                    />
                    <DetailFieldItem label="Observações internas" value={displayTextOrFallback(rec.notes, TEXT_NAO_INFORMADO)} fullWidth />
                  </DetailFieldGrid>
                </DetailSection>

                <DetailSection
                  title="Origem e Envio"
                  subtitle="Registro de autoria inicial e inclusão no sistema"
                  tone="origin"
                >
                  <DetailFieldGrid>
                    <DetailFieldItem label="Sistema de origem" value={originSummary.sistemaOrigem} />
                    <DetailFieldItem
                      label="Registrado por"
                      value={originSummary.autor}
                      subvalue={originSummary.autorPerfil}
                    />
                    <DetailFieldItem label="Data e hora de criação" value={originSummary.dataHora} tabularNums />
                  </DetailFieldGrid>
                </DetailSection>

                <DetailSection
                  title="Tramitação e Etapas no Administra"
                  subtitle="Controle de assinatura, publicações e última manutenção"
                  tone="admin"
                >
                  <DetailFieldGrid>
                    <DetailFieldItem label="Assinatura da Secretaria" value={rec.secretarySigned ? 'Assinada' : 'Pendente'} />
                    <DetailFieldItem label="Extrato publicado" value={rec.extractPublished ? 'Publicado' : 'Pendente'} />
                    <DetailFieldItem label="Portaria publicada" value={rec.orderPublished ? 'Publicada' : 'Pendente'} />
                    <DetailFieldItem label="Autor e data/hora por etapa individual" value={TEXT_NAO_REGISTRADO} />
                    <DetailFieldItem
                      label="Último editor registrado (updated_by)"
                      value={updatedActor.displayName}
                      subvalue={updatedActor.roleOrProfile}
                    />
                    <DetailFieldItem
                      label="Última atualização"
                      value={formatDateTimePtBr(rec.updatedAt, TEXT_NAO_REGISTRADO)}
                      tabularNums
                    />
                  </DetailFieldGrid>
                </DetailSection>
              </div>
              <div className="modal-foot">
                <button type="button" className="btn light" onClick={() => setViewingPortaria(null)}>Fechar</button>
              </div>
            </div>
          </div>
        );
      })()}

      {showGeoportalSyncModal && (
        <GeoportalSyncModal
          userRole={userRole}
          onClose={() => setShowGeoportalSyncModal(false)}
          onSuccess={(msg) => showToast(msg)}
        />
      )}

      {empreendedorSemaModal && (
        <EmpreendedorDocumentosSemaModal
          empreendedor={empreendedorSemaModal}
          barragens={db.barragens}
          rts={db.rts}
          portarias={db.portarias}
          onClose={() => setEmpreendedorSemaModal(null)}
        />
      )}
    </div>
  );
}

// Subcomponent for Productivity Form with reactive field updates
function ProductivityModal({
  record,
  isNew,
  onClose,
  onSubmit
}: {
  record: any;
  isNew: boolean;
  onClose: () => void;
  onSubmit: (e: React.FormEvent<HTMLFormElement>) => void;
}) {
  const [kind, setKind] = useState<string>(record.kind || 'scored');
  const [selectedProductCode, setSelectedProductCode] = useState<string>(record.productCode || '');
  const [unscoredType, setUnscoredType] = useState<string>(record.unscoredType || '');
  const [unscoredDesc, setUnscoredDesc] = useState<string>(record.unscoredDescription || '');

  const product = SURH_PRODUCTS.find(p => p.code === selectedProductCode);

  return (
    <div
      className="modal-back"
      onClick={e => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <form className="modal" onSubmit={onSubmit}>
        <div className="modal-head">
          <h3>{isNew ? 'Novo lançamento' : 'Editar lançamento'} · Produtividade</h3>
          <button type="button" className="modal-close" onClick={onClose}>×</button>
        </div>

        <div className="modal-body">
          <div className="notice slate" style={{ marginBottom: '14px' }}>
            Registre cada produto ou atividade separadamente. Os campos ajudam a identificar o trabalho e a organizar os dados quando a planilha oficial for disponibilizada.
          </div>

          <div className="form-grid">
            <div className="form-field">
              <label>Tipo de lançamento</label>
              <select
                className="select"
                name="kind"
                value={kind}
                onChange={e => setKind(e.target.value)}
              >
                <option value="scored">Produto pontuável — Anexo I SURH</option>
                <option value="unscored">Atividade realizada sem pontuação</option>
                <option value="extra">Atividade extra de gestão — art. 8º</option>
              </select>
            </div>

            <div className="form-field">
              <label>Data de realização</label>
              <input
                className="input"
                name="date"
                type="date"
                required
                defaultValue={record.date || new Date().toISOString().slice(0, 10)}
              />
            </div>

            <div className="form-field">
              <label>Servidor responsável</label>
              <input
                className="input"
                name="serverName"
                required
                defaultValue={record.serverName || ''}
                placeholder="Nome do servidor"
              />
            </div>

            <div className="form-field">
              <label>Unidade / setor</label>
              <input
                className="input"
                name="unit"
                defaultValue={record.unit || ''}
                placeholder="Unidade de lotação"
              />
            </div>

            {kind === 'scored' && (
              <>
                <div className="form-field full">
                  <label>Produto SURH — Anexo I</label>
                  <select
                    className="select"
                    name="productCode"
                    value={selectedProductCode}
                    onChange={e => setSelectedProductCode(e.target.value)}
                    required
                  >
                    <option value="">Selecione o produto...</option>
                    {SURH_PRODUCTS.map(p => (
                      <option key={p.code} value={p.code}>
                        {p.code} · {p.title} — {p.points} pontos
                      </option>
                    ))}
                  </select>
                  <small>
                    {product
                      ? `Nível ${product.level} · ${product.points} ponto(s) por execução. Para Notificações, selecione 2.7 — Relatório de Vistoria Remota por imagem.`
                      : 'A pontuação é definida pelo Anexo I – SURH.'}
                  </small>
                </div>

                <div className="form-field">
                  <label>Quantidade de execuções</label>
                  <input
                    className="input"
                    name="quantity"
                    type="number"
                    min="1"
                    step="1"
                    defaultValue={record.quantity || '1'}
                  />
                  <small>O cálculo usa a pontuação unitária indicada no Anexo I.</small>
                </div>
              </>
            )}

            {kind === 'unscored' && (
              <>
                <div className="form-field full">
                  <label>Atividade sem pontuação</label>
                  <select
                    className="select"
                    name="unscoredType"
                    value={unscoredType}
                    onChange={e => {
                      setUnscoredType(e.target.value);
                      if (e.target.value === 'Ofício' && !unscoredDesc) {
                        setUnscoredDesc('Ofício');
                      }
                    }}
                    required
                  >
                    <option value="">Selecione...</option>
                    <option value="Ofício">Ofício — sem pontuação</option>
                    <option value="Outro">Outro produto/atividade sem pontuação</option>
                  </select>
                </div>

                <div className="form-field full">
                  <label>Identificação da atividade sem pontuação</label>
                  <input
                    className="input"
                    name="unscoredDescription"
                    value={unscoredDesc}
                    onChange={e => setUnscoredDesc(e.target.value)}
                    required={unscoredType === 'Outro'}
                    placeholder="Descreva a atividade, por exemplo: tipo de ofício"
                  />
                  <small>
                    Ofício foi indicado como exemplo de atividade sem pontuação. Outros tipos devem ser identificados pelo usuário, sem atribuição automática de pontos.
                  </small>
                </div>
              </>
            )}

            <div className="form-field">
              <label>Origem do registro</label>
              <select className="select" name="sourceType" defaultValue={record.sourceType || 'manual'}>
                <option value="manual">Manual — atividade fora de sistema</option>
                <option value="system">Registro realizado em sistema</option>
              </select>
            </div>

            <div className="form-field">
              <label>Sistema de origem, se aplicável</label>
              <input
                className="input"
                name="sourceName"
                defaultValue={record.sourceName || ''}
                placeholder="Nome do sistema ou ferramenta"
              />
            </div>

            <div className="form-field">
              <label>Número do processo</label>
              <input className="input" name="processRef" defaultValue={record.processRef || ''} />
            </div>

            <div className="form-field">
              <label>Número / identificação do documento</label>
              <input className="input" name="documentRef" defaultValue={record.documentRef || ''} />
            </div>

            {kind === 'extra' && (
              <>
                <div className="form-field full">
                  <label>Pontos extras solicitados (máximo de 8 por servidor/dia)</label>
                  <input
                    className="input"
                    name="requestedPoints"
                    type="number"
                    min="1"
                    max="8"
                    step="1"
                    defaultValue={record.requestedPoints || '1'}
                  />
                </div>

                <div className="form-field full">
                  <label>Identificação da requisição ou ordem de serviço</label>
                  <input className="input" name="extraOrder" defaultValue={record.extraOrder || ''} />
                </div>

                <div className="form-field full">
                  <label>Referência e data da aprovação prévia formal</label>
                  <input className="input" name="extraApproval" defaultValue={record.extraApproval || ''} />
                  <small>
                    Informação prevista no art. 8º: critério e termos previamente aprovados formalmente pelo superintendente imediato e pelo(a) secretário(a) adjunto(a).
                  </small>
                </div>
              </>
            )}

            <div className="form-field full">
              <label>Descrição complementar / resultado</label>
              <textarea
                className="textarea"
                name="description"
                placeholder="Detalhes que ajudem a identificar o produto realizado"
                defaultValue={record.description || ''}
              />
            </div>

            <div className="form-field full">
              <label>Observações</label>
              <textarea className="textarea" name="notes" defaultValue={record.notes || ''} />
            </div>
          </div>
        </div>

        <div className="modal-foot">
          <button type="button" className="btn light" onClick={onClose}>Cancelar</button>
          <button type="submit" className="btn green">Salvar lançamento</button>
        </div>
      </form>
    </div>
  );
}
