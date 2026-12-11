// tests/readabilityAndContrast.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

test('global CSS: body font >= 14px, muted contrast #475569 e estados disabled legíveis', () => {
  const css = readSrc('src/index.css');

  assert.match(css, /--muted:\s*#475569;/);
  assert.match(css, /font:\s*14px\/1\.5/);
  assert.match(css, /\.td-main\s*\{[\s\S]*?font-size:\s*14px;/);
  assert.match(css, /\.td-sub\s*\{[\s\S]*?font-size:\s*12\.5px;/);
  assert.match(css, /\.btn\s*\{[\s\S]*?min-height:\s*40px;[\s\S]*?font-size:\s*14px;/);
  assert.match(css, /\.iconbtn\s*\{[\s\S]*?min-height:\s*34px;[\s\S]*?font-size:\s*12\.5px;/);
  assert.match(css, /\.input:disabled[\s\S]*?color:\s*#334155;/);
  assert.match(css, /\.minimap-workspace-grid\s*\{[\s\S]*?grid-template-columns:/);
  assert.match(css, /@media\s*\(max-width:\s*960px\)[\s\S]*?\.minimap-workspace-grid\s*\{[\s\S]*?grid-template-columns:\s*1fr;/);

  // Evita texto de UI abaixo de 12px na folha global
  const sub12Matches = css.match(/font-size:\s*([0-9]|10|11)(\.[0-9]+)?px/g) || [];
  assert.deepEqual(sub12Matches, []);
});

test('RecordDisplayPrimitives: mantém hierarquia legível e contraste de rótulos e valores', () => {
  const src = readSrc('src/components/RecordDisplayPrimitives.tsx');

  assert.match(src, /fontSize:\s*'13\.5px'/);
  assert.match(src, /fontSize:\s*'12\.5px'/);
  assert.match(src, /fontSize:\s*'14px'/);
  assert.match(src, /color:\s*'#475569'/);

  const sub12Matches = src.match(/fontSize:\s*['"]([0-9]|10|11)(\.[0-9]+)?px['"]/g) || [];
  assert.deepEqual(sub12Matches, []);
});

test('App e módulos principais: sem textos inline menores que 12px nem cinzas de baixo contraste em texto corrido', () => {
  const checkedFiles = [
    'src/App.tsx',
    'src/components/ConciliacaoCadastrosView.tsx',
    'src/components/DocumentosView.tsx',
    'src/components/SolicitacoesVistoriaView.tsx',
    'src/components/MesaVirtualView.tsx',
    'src/components/VisualizacaoModal.tsx',
    'src/components/IntegracaoPoliticaClassificaPanel.tsx',
    'src/components/ConferenciaDocumentosModal.tsx',
    'src/components/GeoportalSyncModal.tsx',
    'src/components/ConciliacaoAssistidaModal.tsx',
    'src/components/BarragemSemaVinculoPanel.tsx',
    'src/components/EmpreendedorDocumentosSemaModal.tsx',
    'src/components/SemaCadastroLookupPanel.tsx',
    'src/components/CadastrosModals.tsx',
    'src/components/LoginPage.tsx',
    'src/components/LoginModal.tsx',
    'src/components/ForcePasswordChangePage.tsx',
    'src/components/ChangeOwnPasswordModal.tsx',
    'src/components/UserProfileMenu.tsx',
    'src/components/UsuarioModal.tsx',
    'src/components/BarragemSelectorField.tsx'
  ];

  for (const file of checkedFiles) {
    const content = readSrc(file);
    const sub12Matches = content.match(/fontSize:\s*['"]([0-9]|10|11)(\.[0-9]+)?px['"]/g) || [];
    assert.deepEqual(sub12Matches, [], `${file} ainda contém fontSize < 12px: ${sub12Matches.join(', ')}`);
    assert.equal(content.includes('#6b7280'), false, `${file} ainda contém cor de baixo contraste #6b7280`);
  }
});
