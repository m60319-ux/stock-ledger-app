const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function number(value) {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (String(value).trim() === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function parseCnyes(json, marketBySymbol) {
  if (json?.statusCode !== 200 || !Array.isArray(json.data)) return null;
  const rows = [];
  for (const item of json.data) {
    const s = String(item?.['200010'] ?? '');
    if (!marketBySymbol.has(s)) continue;
    const epoch = number(item['200007']);
    const taipei = new Date(((epoch ?? 0) + 8 * 3600) * 1000);
    const timestamp = epoch > 0 && Number.isFinite(taipei.getTime()) ? taipei.toISOString() : null;
    const last = number(item['6']);
    const price = last > 0 ? last : null;
    const previous = number(item['21']);
    const change = number(item['11']);
    const derived = price != null && change != null ? Math.round((price - change) * 1e4) / 1e4 : null;
    rows.push({
      s, ex: marketBySymbol.get(s) === 'O' ? 'O' : 'T',
      d: timestamp?.slice(0, 10) ?? null, t: timestamp?.slice(11, 19) ?? null,
      price, y: previous > 0 ? previous : derived > 0 ? derived : null,
      n: typeof item['200009'] === 'string' ? item['200009'].trim() : '',
    });
  }
  return rows;
}

async function getJSON(url) {
  for (let attempt = 0; attempt <= 3; attempt++) {
    try {
      const response = await fetch(url, {
        headers: { 'User-Agent': 'stock-ledger-intraday/1.0' },
        signal: AbortSignal.timeout(15000),
      });
      if (response.ok) {
        const json = await response.json();
        if (json?.statusCode === 200 && Array.isArray(json.data)) return json;
      }
    } catch {}
    if (attempt < 3) await sleep(3000 * (attempt + 1));
  }
  return null;
}

export async function fetchAllCnyes(list, { get = getJSON, pause = sleep, batch = 200, gap = 400 } = {}) {
  const rows = [];
  let failed = 0;
  for (let i = 0; i < list.length; i += batch) {
    const entries = list.slice(i, i + batch);
    const symbols = entries.map(([s]) => `TWS:${s}:STOCK`).join(',');
    const url = `https://ws.api.cnyes.com/ws/api/v1/quote/quotes/${symbols}`;
    let json;
    try { json = await get(url); } catch {}
    const result = parseCnyes(json, new Map(entries));
    if (result) rows.push(...result);
    else failed++;
    if (i + batch < list.length) await pause(gap);
  }
  return { rows, failed };
}
