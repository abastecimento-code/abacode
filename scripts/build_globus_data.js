const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const root = process.cwd();
let periodoComum = null;

function isoData(data) {
  return data.getFullYear() + '-' + String(data.getMonth() + 1).padStart(2, '0') + '-' + String(data.getDate()).padStart(2, '0');
}
const fontes = [
  { arquivo: '500-699.TXT', destino: 'dados/globus-500-699.json' },
  { arquivo: '1000-2999.TXT', destino: 'dados/globus-1000-2999.json' },
  { arquivo: '200-300.TXT', destino: 'dados/globus-200-300.json' },
];

function dataPt(valor) {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(valor);
  if (!m) return null;
  const data = new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]));
  return data.getFullYear() === Number(m[3]) &&
    data.getMonth() === Number(m[2]) - 1 &&
    data.getDate() === Number(m[1]) ? data : null;
}

function numeroPt(valor) {
  const texto = String(valor ?? '').trim().replace(/\*/g, '');
  if (!texto) return null;
  if (!/^\d+(?:,\d+)?$/.test(texto)) return null;
  const numero = Number(texto.replace(',', '.'));
  return Number.isFinite(numero) ? numero : null;
}

function numeroRodape(linha) {
  return [...linha.slice(100).matchAll(/\d[\d.]*,\d{2}/g)]
    .map(match => Number(match[0].replace(/\./g, '').replace(',', '.')));
}

function processarFonte(fonte) {
  const caminho = path.join(root, fonte.arquivo);
  if (!fs.existsSync(caminho)) throw new Error('Relatório ausente: ' + fonte.arquivo);
  const bytes = fs.readFileSync(caminho);
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  let texto = bytes.toString('utf8');
  if (texto.includes('\uFFFD')) texto = new TextDecoder('windows-1252').decode(bytes);
  texto = texto.replace(/^\uFEFF/, '');
  const linhas = texto.split(/\r?\n/);
  const faixa = texto.match(/Datas:\s*(\d{2}\/\d{2}\/\d{4})\s+\d{2}:\d{2}\s+a\s+(\d{2}\/\d{2}\/\d{4})\s+\d{2}:\d{2}/);
  if (!faixa) throw new Error(fonte.arquivo + ': período não identificado no cabeçalho.');
  const inicio = dataPt(faixa[1]), fim = dataPt(faixa[2]);
  if (!inicio || !fim || inicio > fim) throw new Error(fonte.arquivo + ': período inválido.');
  const periodoAtual = { inicio: faixa[1], fim: faixa[2], corte: isoData(fim) };
  if (periodoComum && (periodoComum.inicio !== periodoAtual.inicio || periodoComum.fim !== periodoAtual.fim)) {
    throw new Error(fonte.arquivo + ': período diferente dos demais relatórios.');
  }
  periodoComum = periodoAtual;

  let candidatas = 0;
  let linhasSemCombustivel = 0;
  const lancamentos = [];
  const linhasSemCombustivelDetalhadas = [];
  const erros = [];
  for (let i = 0; i < linhas.length; i++) {
    const linha = linhas[i];
    if (!/^\s*\d{7}\s+\d{2}\/\d{2}\/\d{4}\s+\d{2}:\d{2}/.test(linha)) continue;
    candidatas++;

    const prefixo = linha.slice(0, 7).trim().replace(/^0+/, '') || '0';
    const dataCompleta = linha.slice(8, 18).trim();
    const data = dataPt(dataCompleta);
    const hora = linha.slice(20, 25).trim();
    const origem = linha.slice(26, 27).trim();
    if (!data || data < inicio || data > fim || !/^\d{2}:\d{2}$/.test(hora)) {
      erros.push('linha ' + (i + 1) + ': data/hora fora do padrão');
      continue;
    }

    const fatias = {
      combustivel: linha.slice(48, 56),
      motor: linha.slice(56, 64),
      graxa: linha.slice(64, 70),
      hidraulico: linha.slice(70, 77),
      diferencial: linha.slice(77, 84),
      cambio: linha.slice(84, 88),
      freio: linha.slice(88, 94),
      outros: linha.slice(94, 100),
    };
    const produtos = {};
    for (const [campo, fatia] of Object.entries(fatias)) {
      produtos[campo] = numeroPt(fatia);
      if (fatia.trim() && produtos[campo] === null) {
        erros.push('linha ' + (i + 1) + ': quantidade ' + campo + ' inválida');
      }
    }

    // Os valores podem ultrapassar a largura impressa da coluna (ex.: KM acumulado
    // acima de 999.999), por isso são lidos em sequência no rodapé, sem fatias fixas.
    const rodape = numeroRodape(linha);
    let hodometroInicial = null;
    let hodometroFinal = null;
    let km = null;
    let kmAcumulado = null;
    let kmPorLitro = null;
    if (rodape.length === 5) {
      [hodometroInicial, hodometroFinal, km, kmAcumulado, kmPorLitro] = rodape;
    } else if (rodape.length === 4) {
      [hodometroInicial, hodometroFinal, km, kmAcumulado] = rodape;
    } else if (rodape.length !== 0) {
      erros.push('linha ' + (i + 1) + ': rodapé numérico ambíguo (' + rodape.length + ' campos)');
      continue;
    }

    const litros = produtos.combustivel;
    if (litros === null || litros <= 0) {
      linhasSemCombustivel++;
      const temOutroProduto = Object.entries(produtos)
        .some(([campo, valor]) => campo !== 'combustivel' && valor !== null && valor > 0);
      const temHodometro = [hodometroInicial, hodometroFinal, km, kmAcumulado]
        .some(valor => valor !== null);
      const tipoLinha = temOutroProduto ? 'OUTRO_INSUMO'
        : temHodometro ? 'HODOMETRO_SEM_COMBUSTIVEL' : 'SEM_COMBUSTIVEL';
      linhasSemCombustivelDetalhadas.push({
        prefixo,
        data: dataCompleta.slice(0, 5),
        ano: data.getFullYear(),
        dataCompleta,
        hora,
        origem: origem === 'I' || origem === 'E' ? origem : null,
        litros,
        produtos,
        hodometroInicial,
        hodometroFinal,
        km,
        kmAcumulado,
        kmPorLitro,
        divergenciaHodometro: hodometroInicial !== null && hodometroFinal !== null && km !== null && Math.abs((hodometroFinal - hodometroInicial) - km) > 0.01,
        tipoLinha,
        linha: i + 1,
        arquivoFonte: fonte.arquivo,
        bruto: linha,
      });
      continue;
    }
    if (origem !== 'I' && origem !== 'E') {
      erros.push('linha ' + (i + 1) + ': origem de abastecimento inválida');
      continue;
    }

    lancamentos.push({
      prefixo,
      data: dataCompleta.slice(0, 5),
      ano: data.getFullYear(),
      hora,
      origem,
      litros,
      km,
      kmAcumulado,
      kmPorLitro,
      hodometroInicial,
      hodometroFinal,
      produtos,
      linha: i + 1,
      arquivoFonte: fonte.arquivo,
    });
  }

  if (erros.length) {
    throw new Error(fonte.arquivo + ': ' + erros.length + ' inconsistência(s):\n' + erros.slice(0, 20).join('\n'));
  }
  if (!lancamentos.length) throw new Error(fonte.arquivo + ': nenhum abastecimento foi identificado.');

  return {
    pacote: {
      versao: 1,
      corte: periodoAtual.corte,
      arquivo: fonte.arquivo,
      sha256,
      periodoInicio: faixa[1],
      periodoFim: faixa[2],
      linhasCandidatas: candidatas,
      lancamentos,
      linhasSemCombustivel: linhasSemCombustivelDetalhadas,
    },
    resumo: {
      arquivo: fonte.arquivo,
      origem: fonte.arquivo,
      sha256,
      lancamentos: lancamentos.length,
      candidatas,
      linhasSemCombustivel,
      linhasSemCombustivelComHodometro: linhasSemCombustivelDetalhadas.filter(e =>
        [e.hodometroInicial, e.hodometroFinal, e.km, e.kmAcumulado].some(v => v !== null)).length,
      linhasSemCombustivelComOutrosProdutos: linhasSemCombustivelDetalhadas.filter(e =>
        Object.entries(e.produtos).some(([campo, valor]) => campo !== 'combustivel' && valor !== null && valor > 0)).length,
      linhasSemCombustivelComDivergenciaHodometro: linhasSemCombustivelDetalhadas.filter(e => e.divergenciaHodometro).length,
      divergenciaHodometroAbastecimentos: lancamentos.filter(e => e.hodometroInicial !== null && e.hodometroFinal !== null && e.km !== null && Math.abs((e.hodometroFinal - e.hodometroInicial) - e.km) > 0.01).length,
      divergenciaKmL: lancamentos.filter(e => e.kmPorLitro !== null && e.km !== null && e.litros > 0 && Math.abs(e.kmPorLitro - (e.km / e.litros)) > 0.0051).length,
    },
  };
}


function aplicarSobreposicaoIndividualizada(resultados) {
  const caminho = path.join(root, 'dados/globus-individuais.json');
  if (!fs.existsSync(caminho)) {
    throw new Error('Sobreposição individualizada ausente: dados/globus-individuais.json. A reconstrução foi interrompida para não republicar valores arredondados antigos.');
  }
  const overlay = JSON.parse(fs.readFileSync(caminho, 'utf8'));
  const todos = resultados.flatMap(r => r.pacote.lancamentos);
  const usados = new Set();
  const porPacote = new Map(resultados.map(r => [r, 0]));
  let registrosSincronizados = 0;
  let ambiguidadesResolvidas = 0;
  const normalizar = valor => valor == null ? 0 : Number(valor);

  for (const individual of overlay.lancamentos || []) {
    let candidatos = todos.filter(e =>
      !usados.has(e) &&
      e.prefixo === individual.prefixo &&
      e.data === individual.data &&
      e.ano === individual.ano &&
      Math.abs(Number(e.litros) - Number(individual.litros)) < 0.005
    );
    let alvo = candidatos.length === 1 ? candidatos[0] : null;
    if (!alvo && candidatos.length > 1) {
      const exatos = candidatos.filter(e =>
        normalizar(e.km) === normalizar(individual.km) &&
        normalizar(e.hodometroInicial) === normalizar(individual.hodometroInicial) &&
        normalizar(e.hodometroFinal) === normalizar(individual.hodometroFinal)
      );
      if (exatos.length === 1) {
        alvo = exatos[0];
        ambiguidadesResolvidas++;
      } else if (individual.cupom) {
        const porCupom = candidatos.filter(e => e.cupom === individual.cupom);
        if (porCupom.length === 1) {
          alvo = porCupom[0];
          ambiguidadesResolvidas++;
        }
      }
    }
    if (!alvo) {
      throw new Error('Sobreposição individual sem pareamento único: prefixo ' +
        individual.prefixo + ', data ' + individual.data + ', litros ' + individual.litros +
        ', candidatos ' + candidatos.length + '. Nenhum pacote foi publicado.');
    }

    const pacoteResultado = resultados.find(r => r.pacote.lancamentos.includes(alvo));
    usados.add(alvo);
    Object.assign(alvo, individual, {
      hora: individual.hora ?? alvo.hora,
      produtos: { ...(alvo.produtos || {}), ...(individual.produtos || {}) },
    });
    if (pacoteResultado) porPacote.set(pacoteResultado, (porPacote.get(pacoteResultado) || 0) + 1);
    registrosSincronizados++;
  }

  if (registrosSincronizados !== (overlay.lancamentos || []).length) {
    throw new Error('Sobreposição incompleta: ' + registrosSincronizados + '/' + (overlay.lancamentos || []).length);
  }

  for (const resultado of resultados) {
    const lancamentos = resultado.pacote.lancamentos;
    resultado.resumo.divergenciaHodometroAbastecimentos = lancamentos.filter(e =>
      e.hodometroInicial !== null && e.hodometroInicial !== undefined &&
      e.hodometroFinal !== null && e.hodometroFinal !== undefined &&
      e.km !== null && e.km !== undefined &&
      Math.abs((e.hodometroFinal - e.hodometroInicial) - e.km) > 0.01
    ).length;
    resultado.resumo.divergenciaKmL = lancamentos.filter(e =>
      e.kmPorLitro !== null && e.kmPorLitro !== undefined &&
      e.km !== null && e.km !== undefined && e.litros > 0 &&
      Math.abs(e.kmPorLitro - (e.km / e.litros)) > 0.0051
    ).length;
    resultado.pacote.sobreposicaoIndividualizada = {
      arquivo: 'dados/globus-individuais.json',
      registros: porPacote.get(resultado) || 0,
      consolidadoEm: overlay.consolidadoEm,
    };
    resultado.pacote.correcoesAplicadas = [{
      arquivoFonte: 'dados/globus-individuais.json',
      registros: porPacote.get(resultado) || 0,
      prefixos: overlay.prefixos,
      consolidadoEm: overlay.consolidadoEm,
    }];
  }

  return {
    arquivo: 'dados/globus-individuais.json',
    prefixos: overlay.prefixos,
    registrosSincronizados,
    ambiguidadesResolvidas,
    semCorrespondencia: 0,
    consolidadoEm: overlay.consolidadoEm,
    correcoes: overlay.correcoes || [],
  };
}

const resultados = fontes.map(processarFonte);
const sobreposicaoIndividualizada = aplicarSobreposicaoIndividualizada(resultados);
const todos = resultados.flatMap(r => r.pacote.lancamentos);
const todasLinhasSemCombustivel = resultados.flatMap(r => r.pacote.linhasSemCombustivel);
const prefixos = [...new Set(todos.map(e => e.prefixo))]
  .sort((a, b) => Number(a) - Number(b));
const resumo = {
  lancamentos: todos.length,
  prefixos: prefixos.length,
  kmAusente: todos.filter(e => e.km == null).length,
  kmPorLitroAusente: todos.filter(e => e.kmPorLitro == null).length,
  precoEValorNaoDisponiveis: todos.every(e => e.precoL == null || e.valor == null),
  precoEValorDisponivelParcialmente: todos.some(e => e.precoL != null && e.valor != null),
  registrosIndividualizadosSincronizados: sobreposicaoIndividualizada.registrosSincronizados,
  prefixosIndividualizados: sobreposicaoIndividualizada.prefixos,
  kmAcumuladoAusente: todos.filter(e => e.kmAcumulado == null).length,
  linhasSemCombustivel: resultados.reduce((soma, r) => soma + r.resumo.linhasSemCombustivel, 0),
  linhasSemCombustivelComHodometro: resultados.reduce((soma, r) => soma + r.resumo.linhasSemCombustivelComHodometro, 0),
  linhasSemCombustivelComOutrosProdutos: resultados.reduce((soma, r) => soma + r.resumo.linhasSemCombustivelComOutrosProdutos, 0),
  kmPorLitroAusenteComKmZero: todos.filter(e => e.kmPorLitro == null && e.km === 0).length,
  kmPorLitroAusenteSemKm: todos.filter(e => e.kmPorLitro == null && e.km == null).length,
  divergenciaHodometroAbastecimentos: resultados.reduce((soma, r) => soma + r.resumo.divergenciaHodometroAbastecimentos, 0),
  divergenciaHodometroSemCombustivel: resultados.reduce((soma, r) => soma + r.resumo.linhasSemCombustivelComDivergenciaHodometro, 0),
  divergenciaHodometro: resultados.reduce((soma, r) => soma + r.resumo.divergenciaHodometroAbastecimentos + r.resumo.linhasSemCombustivelComDivergenciaHodometro, 0),
  divergenciaKmL: resultados.reduce((soma, r) => soma + r.resumo.divergenciaKmL, 0),
};

if (!resumo.lancamentos || !resumo.prefixos) {
  throw new Error('Nenhum lançamento válido foi consolidado: ' + JSON.stringify(resumo));
}

for (let i = 0; i < resultados.length; i++) {
  const destino = path.join(root, fontes[i].destino);
  fs.mkdirSync(path.dirname(destino), { recursive: true });
  fs.writeFileSync(destino, JSON.stringify(resultados[i].pacote) + '\n');
}

const manifesto = {
  versao: 1,
  corte: periodoComum.corte,
  geradoEm: new Date().toISOString().slice(0, 10),
  origem: 'Relatórios gerenciais Globus ABA + sobreposição dos relatórios individualizados por prefixo',
  sobreposicaoIndividualizada,
  correcoes: [{arquivo: sobreposicaoIndividualizada.arquivo, registrosSincronizados: sobreposicaoIndividualizada.registrosSincronizados, prefixos: sobreposicaoIndividualizada.prefixos, consolidadoEm: sobreposicaoIndividualizada.consolidadoEm}, ...sobreposicaoIndividualizada.correcoes],
  periodoInicio: periodoComum.inicio,
  periodoFim: periodoComum.fim,
  arquivos: resultados.map((r, i) => ({
    arquivo: fontes[i].destino,
    origem: fontes[i].arquivo,
    sha256: r.pacote.sha256,
    lancamentos: r.pacote.lancamentos.length,
    linhasSemCombustivel: r.pacote.linhasSemCombustivel.length,
    linhasSemCombustivelComHodometro: r.resumo.linhasSemCombustivelComHodometro,
    linhasSemCombustivelComOutrosProdutos: r.resumo.linhasSemCombustivelComOutrosProdutos,
    linhasSemCombustivelComDivergenciaHodometro: r.resumo.linhasSemCombustivelComDivergenciaHodometro,
    divergenciaHodometroAbastecimentos: r.resumo.divergenciaHodometroAbastecimentos,
    divergenciaKmL: r.resumo.divergenciaKmL,
    sobreposicaoIndividualizada: r.pacote.sobreposicaoIndividualizada?.registros || 0,
  })),
  resumo,
  prefixos,
};
fs.writeFileSync(path.join(root, 'dados/globus-importados.json'), JSON.stringify(manifesto) + '\n');
console.log('Pacotes Globus reconstruídos e auditados: ' + JSON.stringify(resumo));
