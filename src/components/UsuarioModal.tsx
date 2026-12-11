import React, { useState } from 'react';
import { UsuarioRecord, fromDbUsuario } from '../services/notificaDataService';
import { authService } from '../services/authService';
import {
  PERFIS_PROFISSIONAIS,
  SETORES,
  UserRole,
  PerfilProfissional,
  SetorLotacao
} from '../types/auth';

interface UsuarioModalProps {
  record: Partial<UsuarioRecord>;
  isNew: boolean;
  onClose: () => void;
  onSave: (savedRecord: any, remoteAlreadySaved?: boolean) => void;
}

export function UsuarioModal({ record, isNew, onClose, onSave }: UsuarioModalProps) {
  const [nome, setNome] = useState(record.nome || '');
  const [matricula, setMatricula] = useState(record.matricula || '');
  const [email, setEmail] = useState(record.email || '');
  const [login, setLogin] = useState(record.login || '');
  const [perfilProfissional, setPerfilProfissional] = useState(
    record.perfilProfissional || PERFIS_PROFISSIONAIS[0]
  );
  const [setor, setSetor] = useState(record.setor || SETORES[0]);
  const [papel, setPapel] = useState<UserRole>((record.papel as UserRole) || 'Usuário');
  const [situacao, setSituacao] = useState(record.situacao || 'Ativo');
  const [observacoes, setObservacoes] = useState(record.observacoes || '');

  const [loading, setLoading] = useState(false);
  const [statusMessage, setStatusMessage] = useState<{ type: 'error' | 'success' | 'info'; text: string } | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setStatusMessage(null);

    if (!nome.trim()) {
      setStatusMessage({ type: 'error', text: 'Informe o nome completo do usuário.' });
      return;
    }

    if (!matricula.trim()) {
      setStatusMessage({ type: 'error', text: 'Informe o número de matrícula funcional.' });
      return;
    }

    if (!email.trim()) {
      setStatusMessage({ type: 'error', text: 'Informe o e-mail institucional.' });
      return;
    }

    setLoading(true);

    try {
      if (isNew) {
        setStatusMessage({ type: 'info', text: 'Provisionando conta institucional no servidor...' });
        const emailClean = email.trim().toLowerCase();
        const loginClean = (login.trim() || emailClean.split('@')[0]).toLowerCase();

        const res = await authService.adminCreateUser({
          nome: nome.trim(),
          matricula: matricula.trim(),
          email: emailClean,
          login: loginClean,
          perfilProfissional,
          setor,
          papel,
          situacao,
          observacoes: observacoes.trim()
        });

        if (!res.success || !res.usuarioRecord) {
          setStatusMessage({
            type: 'error',
            text: res.error || 'Não foi possível provisionar o usuário no servidor.'
          });
          return;
        }

        const createdRecord = fromDbUsuario(res.usuarioRecord);
        onSave(createdRecord, true);
        return;
      }

      const emailClean = email.trim().toLowerCase();
      const loginClean = (login.trim() || emailClean.split('@')[0]).toLowerCase();

      const updatedRecord: Partial<UsuarioRecord> = {
        ...record,
        nome: nome.trim(),
        matricula: matricula.trim(),
        email: emailClean,
        login: loginClean,
        perfilProfissional,
        setor,
        papel,
        situacao: situacao as any,
        status: (situacao === 'Inativo' || situacao === 'Recusado' ? 'Inativo' : 'Ativo') as any,
        observacoes: observacoes.trim()
      };

      onSave(updatedRecord, false);
    } catch (err: any) {
      setStatusMessage({
        type: 'error',
        text: err?.message || 'Erro ao processar o cadastro do usuário.'
      });
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="modal-back" onClick={e => e.target === e.currentTarget && onClose()}>
      <form className="modal" onSubmit={handleSubmit} style={{ maxWidth: '680px', width: '100%' }}>
        <div className="modal-head">
          <h3>
            {isNew ? 'Novo usuário institucional' : 'Editar usuário'} · SEMA-MT
          </h3>
          <button type="button" className="modal-close" onClick={onClose}>
            ×
          </button>
        </div>

        <div className="modal-body">
          {statusMessage && (
            <div
              className={`notice ${
                statusMessage.type === 'error'
                  ? 'red'
                  : statusMessage.type === 'success'
                  ? 'green'
                  : 'amber'
              }`}
              style={{ marginBottom: '14px' }}
            >
              {statusMessage.text}
            </div>
          )}

          <div className="form-grid">
            <div className="form-field full">
              <label>Nome completo · obrigatório</label>
              <input
                className="input"
                required
                value={nome}
                onChange={e => setNome(e.target.value)}
                placeholder="Ex.: Carlos Eduardo da Silva"
                disabled={loading}
              />
            </div>

            <div className="form-field">
              <label>Matrícula funcional · obrigatório</label>
              <input
                className="input"
                required
                value={matricula}
                onChange={e => setMatricula(e.target.value)}
                placeholder="Ex.: 248910"
                disabled={loading}
              />
            </div>

            <div className="form-field">
              <label>E-mail institucional · obrigatório</label>
              <input
                className="input"
                type="email"
                required
                value={email}
                onChange={e => setEmail(e.target.value)}
                placeholder="nome@sema.mt.gov.br"
                disabled={loading}
              />
            </div>

            <div className="form-field">
              <label>Identificação de acesso (login)</label>
              <input
                className="input"
                value={login}
                onChange={e => setLogin(e.target.value)}
                placeholder="usuario.sobrenome (opcional)"
                disabled={loading}
              />
            </div>

            <div className="form-field">
              <label>Perfil profissional</label>
              <select
                className="select"
                value={perfilProfissional}
                onChange={e => setPerfilProfissional(e.target.value as PerfilProfissional)}
                disabled={loading}
              >
                {PERFIS_PROFISSIONAIS.map(perf => (
                  <option key={perf} value={perf}>
                    {perf}
                  </option>
                ))}
              </select>
            </div>

            <div className="form-field">
              <label>Setor de lotação</label>
              <select
                className="select"
                value={setor}
                onChange={e => setSetor(e.target.value as SetorLotacao)}
                disabled={loading}
              >
                {SETORES.map(s => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </div>

            <div className="form-field">
              <label>Papel e permissão de acesso · RBAC</label>
              <select
                className="select"
                value={papel}
                onChange={e => setPapel(e.target.value as UserRole)}
                disabled={loading}
              >
                <option value="Administrador">Administrador (Acesso total)</option>
                <option value="Analista">Analista (Conciliação e consultas SEMA-MT)</option>
                <option value="Usuário">Usuário (Operacional: cria e edita próprios)</option>
                <option value="Visualizador">Visualizador (Somente leitura)</option>
              </select>
            </div>

            <div className="form-field">
              <label>Situação funcional</label>
              <select
                className="select"
                value={situacao}
                onChange={e => setSituacao(e.target.value as any)}
                disabled={loading}
              >
                <option value="Ativo">Ativo</option>
                <option value="Inativo">Inativo</option>
                <option value="Pendente">Pendente</option>
                <option value="Recusado">Recusado</option>
              </select>
            </div>

            {/* Status do vínculo de acesso */}
            <div className="form-field full">
              <div
                style={{
                  background: '#f9fafb',
                  border: '1px solid #e5e7eb',
                  borderRadius: '6px',
                  padding: '12px'
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
                  <span style={{ fontSize: '13.5px', fontWeight: 600, color: '#1e293b' }}>
                    Vínculo de Autenticação:
                  </span>
                  <span
                    style={{
                      fontSize: '12.5px',
                      padding: '3px 9px',
                      borderRadius: '4px',
                      background: record.authUserId ? '#dcfce7' : '#fef3c7',
                      color: record.authUserId ? '#166534' : '#92400e',
                      fontWeight: 600
                    }}
                  >
                    {record.authUserId ? `Vinculado (${record.authUserId.substring(0, 8)}...)` : 'Não vinculado ao Auth'}
                  </span>
                </div>

                {isNew && (
                  <div style={{ marginTop: '10px', fontSize: '13px', color: '#475569', lineHeight: '1.5' }}>
                    A conta será criada no serviço de autenticação do servidor com a senha inicial padrão institucional e exigirá definição de nova senha no primeiro acesso.
                  </div>
                )}
              </div>
            </div>

            <div className="form-field full">
              <label>Observações</label>
              <textarea
                className="textarea"
                rows={2}
                value={observacoes}
                onChange={e => setObservacoes(e.target.value)}
                placeholder="Observações administrativas ou histórico do servidor"
                disabled={loading}
              />
            </div>
          </div>
        </div>

        <div className="modal-foot">
          <button type="button" className="btn light" onClick={onClose} disabled={loading}>
            Cancelar
          </button>
          <button type="submit" className="btn green" disabled={loading}>
            {loading ? 'Salvando...' : 'Salvar usuário'}
          </button>
        </div>
      </form>
    </div>
  );
}
