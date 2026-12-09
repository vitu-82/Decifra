// DeCifra: serve o site (pasta public/) e responde /api/taxas com Selic, CDI e IPCA do Banco Central (SGS).
// A resposta fica em cache por 6 horas; se o Banco Central falhar, devolve 503 e o site usa os valores fixos.
const SGS = (serie) => `https://api.bcb.gov.br/dados/serie/bcdata.sgs.${serie}/dados/ultimos/1?formato=json`;
const HORAS = 6;

async function ultimo(serie) {
  const r = await fetch(SGS(serie), {
    headers: { accept: 'application/json', 'user-agent': 'DeCifra/1.0 (+https://decifra.loteaa.workers.dev)' },
    cf: { cacheTtl: HORAS * 3600, cacheEverything: true },
  });
  if (!r.ok) throw new Error(`SGS ${serie}: HTTP ${r.status}`);
  const j = await r.json();
  const p = Array.isArray(j) && j[j.length - 1];
  const valor = p && parseFloat(String(p.valor).replace(',', '.'));
  if (!p || !Number.isFinite(valor)) throw new Error(`SGS ${serie}: resposta inesperada`);
  return { data: p.data, valor };
}

async function taxas() {
  const [selic, cdi, ipca] = await Promise.all([ultimo(432), ultimo(4389).catch(() => null), ultimo(13522)]);
  const [, mm, aaaa] = ipca.data.split('/');
  return {
    selic: selic.valor,          // meta Selic (Copom), % a.a.
    selicData: selic.data,       // dd/mm/aaaa
    cdi: cdi ? cdi.valor : null, // CDI anualizado (base 252), % a.a.
    ipca12: ipca.valor,          // IPCA acumulado em 12 meses, %
    ipcaRef: `${mm}/${aaaa}`,    // mês de referência do IPCA
    fonte: 'Banco Central do Brasil (SGS: 432, 4389, 13522)',
    atualizado: new Date().toISOString(),
  };
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === '/api/taxas') {
      const cache = caches.default;
      const chave = new Request(`${url.origin}/api/taxas`);
      const salvo = await cache.match(chave);
      if (salvo) return salvo;
      try {
        const corpo = JSON.stringify(await taxas());
        const resp = new Response(corpo, {
          headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': `public, max-age=${HORAS * 3600}` },
        });
        ctx.waitUntil(cache.put(chave, resp.clone()));
        return resp;
      } catch (e) {
        return new Response(JSON.stringify({ erro: String(e.message || e) }), {
          status: 503, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
        });
      }
    }
    return env.ASSETS.fetch(request);
  },
};
