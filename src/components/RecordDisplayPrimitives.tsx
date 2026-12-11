// src/components/RecordDisplayPrimitives.tsx
// Primitivas visuais compartilhadas para listagens compactas (células empilhadas)
// e seções padronizadas de visualização completa com separação entre Origem e Decisão/Análise no Administra.

import React from 'react';
import {
  TEXT_NAO_INFORMADO,
  TEXT_NAO_REGISTRADO,
  displayTextOrFallback,
  formatDateTimePtBr
} from '../utils/recordDisplayHelpers';

export interface EmpreendedorCompactCellProps {
  nome?: string | null;
  cpfCnpj?: string | null;
  extraSub?: string | null;
}

export const EmpreendedorCompactCell: React.FC<EmpreendedorCompactCellProps> = ({
  nome,
  cpfCnpj,
  extraSub
}) => {
  const nomeDisplay = displayTextOrFallback(nome, TEXT_NAO_INFORMADO);
  const docDisplay = displayTextOrFallback(cpfCnpj, TEXT_NAO_INFORMADO);

  return (
    <div style={{ minWidth: 0 }}>
      <div className="td-main">{nomeDisplay}</div>
      <span className="td-sub" style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}>
        {docDisplay}
      </span>
      {extraSub && <span className="td-sub">{extraSub}</span>}
    </div>
  );
};

export interface EmpreendimentoCarCompactCellProps {
  empreendimento?: string | null;
  car?: string | null;
  municipio?: string | null;
  uf?: string | null;
}

export const EmpreendimentoCarCompactCell: React.FC<EmpreendimentoCarCompactCellProps> = ({
  empreendimento,
  car,
  municipio,
  uf
}) => {
  const empName = displayTextOrFallback(empreendimento, '');
  const carCode = displayTextOrFallback(car, '');
  const line1Parts: string[] = [];
  if (empName) line1Parts.push(empName);
  if (carCode) line1Parts.push(carCode);
  const line1 = line1Parts.length > 0 ? line1Parts.join(' · ') : TEXT_NAO_INFORMADO;

  const munText = displayTextOrFallback(municipio, '');
  const ufText = displayTextOrFallback(uf, '');
  const loc = munText
    ? ufText && !munText.toUpperCase().endsWith(`/${ufText.toUpperCase()}`)
      ? `${munText}/${ufText}`
      : munText
    : ufText || TEXT_NAO_INFORMADO;

  return (
    <div style={{ minWidth: 0 }}>
      <div className="td-main">{line1}</div>
      <span className="td-sub">{loc}</span>
    </div>
  );
};

export interface OrigemCompactCellProps {
  sistemaOrigem?: string | null;
  autor?: string | null;
  dataHora?: string | null;
  /** Quando true, formata dataHora com formatDateTimePtBr; caso false, assume que já vem formatada ou textual */
  formatIsoDate?: boolean;
}

export const OrigemCompactCell: React.FC<OrigemCompactCellProps> = ({
  sistemaOrigem,
  autor,
  dataHora,
  formatIsoDate = false
}) => {
  const sysDisplay = displayTextOrFallback(sistemaOrigem, TEXT_NAO_REGISTRADO);
  const autorDisplay = displayTextOrFallback(autor, TEXT_NAO_REGISTRADO);
  const dtDisplay = formatIsoDate
    ? formatDateTimePtBr(dataHora, TEXT_NAO_REGISTRADO)
    : displayTextOrFallback(dataHora, TEXT_NAO_REGISTRADO);

  return (
    <div style={{ minWidth: 0 }}>
      <div className="td-main">{sysDisplay}</div>
      <span className="td-sub">{autorDisplay}</span>
      <span className="td-sub" style={{ fontVariantNumeric: 'tabular-nums' }}>
        {dtDisplay}
      </span>
    </div>
  );
};

export interface DetailSectionProps {
  title: string;
  subtitle?: string;
  tone?: 'neutral' | 'origin' | 'admin' | 'history' | 'warning';
  rightBadge?: React.ReactNode;
  children: React.ReactNode;
}

const SECTION_TONE_STYLES: Record<
  NonNullable<DetailSectionProps['tone']>,
  { bg: string; border: string; titleColor: string }
> = {
  neutral: { bg: '#ffffff', border: '#e2e8f0', titleColor: '#0f172a' },
  origin: { bg: '#f8fafc', border: '#cbd5e1', titleColor: '#1e3a8a' },
  admin: { bg: '#f0fdf4', border: '#bbf7d0', titleColor: '#065f46' },
  history: { bg: '#ffffff', border: '#cbd5e1', titleColor: '#334155' },
  warning: { bg: '#fffbeb', border: '#fde68a', titleColor: '#92400e' }
};

export const DetailSection: React.FC<DetailSectionProps> = ({
  title,
  subtitle,
  tone = 'neutral',
  rightBadge,
  children
}) => {
  const st = SECTION_TONE_STYLES[tone];
  return (
    <section
      style={{
        background: st.bg,
        border: `1px solid ${st.border}`,
        borderRadius: '10px',
        padding: '14px 16px',
        display: 'flex',
        flexDirection: 'column',
        gap: '12px'
      }}
    >
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'flex-start',
          gap: '8px',
          flexWrap: 'wrap'
        }}
      >
        <div>
          <h4
            style={{
              margin: 0,
              fontSize: '13.5px',
              fontWeight: 850,
              textTransform: 'uppercase',
              letterSpacing: '0.04em',
              color: st.titleColor,
              lineHeight: 1.35
            }}
          >
            {title}
          </h4>
          {subtitle && (
            <p style={{ margin: '3px 0 0', fontSize: '12.5px', lineHeight: 1.45, color: '#475569' }}>
              {subtitle}
            </p>
          )}
        </div>
        {rightBadge}
      </div>
      {children}
    </section>
  );
};

export interface DetailFieldItemProps {
  label: string;
  value?: React.ReactNode;
  subvalue?: React.ReactNode;
  mono?: boolean;
  fullWidth?: boolean;
  tabularNums?: boolean;
}

export const DetailFieldItem: React.FC<DetailFieldItemProps> = ({
  label,
  value,
  subvalue,
  mono = false,
  fullWidth = false,
  tabularNums = false
}) => {
  const renderedValue =
    value === null || value === undefined || value === ''
      ? TEXT_NAO_INFORMADO
      : value;

  return (
    <div
      style={{
        background: '#ffffff',
        padding: '10px 12px',
        borderRadius: '8px',
        border: '1px solid #dbe3ec',
        gridColumn: fullWidth ? '1 / -1' : undefined,
        minWidth: 0
      }}
    >
      <span
        style={{
          fontSize: '12px',
          fontWeight: 750,
          textTransform: 'uppercase',
          letterSpacing: '0.03em',
          color: '#475569',
          display: 'block',
          marginBottom: '4px',
          lineHeight: 1.3
        }}
      >
        {label}
      </span>
      <div
        style={{
          fontSize: '14px',
          fontWeight: 700,
          lineHeight: 1.45,
          color: '#0f172a',
          fontFamily: mono ? 'ui-monospace, SFMono-Regular, Menlo, monospace' : undefined,
          fontVariantNumeric: tabularNums ? 'tabular-nums' : undefined,
          wordBreak: 'break-word',
          whiteSpace: 'pre-wrap'
        }}
      >
        {renderedValue}
      </div>
      {subvalue && (
        <div style={{ fontSize: '12.5px', lineHeight: 1.45, color: '#475569', marginTop: '3px', wordBreak: 'break-word' }}>
          {subvalue}
        </div>
      )}
    </div>
  );
};

export const DetailFieldGrid: React.FC<{ children: React.ReactNode; minColWidth?: number }> = ({
  children,
  minColWidth = 220
}) => (
  <div
    style={{
      display: 'grid',
      gridTemplateColumns: `repeat(auto-fit, minmax(${minColWidth}px, 1fr))`,
      gap: '10px'
    }}
  >
    {children}
  </div>
);
