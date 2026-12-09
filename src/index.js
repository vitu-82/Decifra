// DeCifra: serve o site (pasta public/) e responde /api/taxas com Selic, CDI e IPCA do Banco Central (SGS).
// A resposta fica em cache por 6 horas; se o Banco Central falhar, devolve 503 e o site usa os valores fixos.
const SGS = (serie) => `https://api.bcb.gov.br/dados/serie/bcdata.sgs.${serie}/dados/ultimos/1?formato=json`;
const HORAS = 6;

async function ultimo(serie) {
  const r = await fetch(SGS(serie), {
    headers: {
      accept: 'application/json, text/plain, */*',
      'accept-language': 'pt-BR,pt;q=0.9',
      'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
    },
  });
  if (!r.ok) throw new Error(`SGS ${serie}: HTTP ${r.status}`);
  const j = await r.json();
  const p = Array.isArray(j) && j[j.length - 1];
  const valor = p && parseFloat(String(p.valor).replace(',', '.'));
  if (!p || !Number.isFinite(valor)) throw new Error(`SGS ${serie}: resposta inesperada`);
  return { data: p.data, valor };
}

// IPCA 12 meses pelo IBGE (SIDRA, tabela 1737, variável 2265), caso o Banco Central recuse
async function ipcaIbge() {
  const r = await fetch('https://apisidra.ibge.gov.br/values/t/1737/n1/all/v/2265/p/last%201', { headers: { accept: 'application/json' } });
  if (!r.ok) throw new Error(`IBGE: HTTP ${r.status}`);
  const j = await r.json();
  const linha = j[1];
  const valor = parseFloat(String(linha.V).replace(',', '.'));
  const per = String(linha.D3C || linha['D3C']); // aaaamm
  if (!Number.isFinite(valor) || !/^\d{6}$/.test(per)) throw new Error('IBGE: resposta inesperada');
  return { data: `01/${per.slice(4)}/${per.slice(0, 4)}`, valor };
}

// Reserva para Selic e CDI: BrasilAPI (repassa os dados do Banco Central). Não traz a data, então usa a data de hoje.
async function brasilApi(nome) {
  const r = await fetch(`https://brasilapi.com.br/api/taxas/v1/${nome}`, { headers: { accept: 'application/json' } });
  if (!r.ok) throw new Error(`BrasilAPI ${nome}: HTTP ${r.status}`);
  const j = await r.json();
  const valor = Number(j.valor);
  if (!Number.isFinite(valor) || valor <= 0) throw new Error(`BrasilAPI ${nome}: resposta inesperada`);
  const hoje = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo' }).format(new Date());
  return { data: hoje, valor };
}

async function taxas(debug) {
  const log = {};
  const tenta = async (nome, ...fs) => { for (const f of fs) { try { const v = await f(); log[nome] = 'ok'; return v; } catch (e) { log[nome] = String(e.message || e); } } return null; };
  const [selic, cdi, ipca] = await Promise.all([
    tenta('selic', () => ultimo(432), () => brasilApi('selic')),
    tenta('cdi', () => ultimo(4389), () => brasilApi('cdi')),
    tenta('ipca', () => ultimo(13522), ipcaIbge),
  ]);
  if (!selic || !ipca) { const e = new Error('sem dados'); e.log = log; throw e; }
  const [, mm, aaaa] = ipca.data.split('/');
  return {
    selic: selic.valor,          // meta Selic (Copom), % a.a.
    selicData: selic.data,       // dd/mm/aaaa
    cdi: cdi ? cdi.valor : null, // CDI anualizado (base 252), % a.a.
    ipca12: ipca.valor,          // IPCA acumulado em 12 meses, %
    ipcaRef: `${mm}/${aaaa}`,    // mês de referência do IPCA
    fonte: 'Banco Central do Brasil (SGS 432, 4389, 13522, direto ou via BrasilAPI) e IBGE (SIDRA 1737)',
    atualizado: new Date().toISOString(),
    ...(debug ? { log } : {}),
  };
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === '/api/taxas') {
      const cache = caches.default;
      const chave = new Request(`${url.origin}/api/taxas`);
      const debug = url.searchParams.has('debug');
      const salvo = debug ? null : await cache.match(chave);
      if (salvo) return salvo;
      try {
        const corpo = JSON.stringify(await taxas(debug));
        const resp = new Response(corpo, {
          headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': `public, max-age=${HORAS * 3600}` },
        });
        if (!debug) ctx.waitUntil(cache.put(chave, resp.clone()));
        return resp;
      } catch (e) {
        return new Response(JSON.stringify({ erro: String(e.message || e), log: e.log }), {
          status: 503, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
        });
      }
    }
    return env.ASSETS.fetch(request);
  },
};
