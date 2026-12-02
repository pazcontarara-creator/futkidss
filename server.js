// Servidor da Fut Kids: gera o Pix no Pixou e confere o pagamento.
// Sem dependências. Precisa do Node 18 ou mais novo.
import http from "node:http";
import crypto from "node:crypto";

const TOKEN = process.env.PIXOU_TOKEN;                       // chave secreta do Pixou (só aqui!)
const SITE = (process.env.SITE_URL || "").replace(/\/$/, ""); // ex.: https://seunome.github.io
const BASE = process.env.PIXOU_BASE || "https://api.pixoupay.com";
const PORT = process.env.PORT || 3000;
const PRECO = 4990;       // R$ 49,90 em centavos
const MODELOS = 4;        // modelos 0 a 3
if (!TOKEN) { console.error("Falta a variável PIXOU_TOKEN."); process.exit(1); }
if (!SITE) { console.error("Falta a variável SITE_URL."); process.exit(1); }

const NOMES = ["CR7 Pro 7 Dourada", "CR7 Roxa e Verde-água", "Merks CR7 Preta e Dourada", "CR7 Laranja e Azul"];
const pedidos = new Map();   // id -> { itens, criado }
const vendidos = new Set();  // pares já pagos, ex.: "0-30" (zera se o servidor reiniciar)
const limite = new Map();    // ip -> [horários]

function resposta(res, status, corpo) {
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": SITE,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Vary": "Origin",
  });
  res.end(JSON.stringify(corpo));
}
function muitasTentativas(ip) {
  const agora = Date.now(), lista = (limite.get(ip) || []).filter(t => agora - t < 60000);
  lista.push(agora); limite.set(ip, lista); return lista.length > 10;
}
async function lerJson(req) {
  let txt = "";
  for await (const parte of req) { txt += parte; if (txt.length > 20000) throw new Error("grande"); }
  return JSON.parse(txt || "{}");
}
async function pixou(caminho, opcoes = {}) {
  const r = await fetch(BASE + caminho, {
    ...opcoes,
    headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
    signal: AbortSignal.timeout(15000),
  });
  return { ok: r.ok, status: r.status, dados: await r.json().catch(() => ({})) };
}

http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  if (req.method === "OPTIONS") return resposta(res, 204, {});
  const ip = req.headers["x-forwarded-for"]?.split(",")[0].trim() || req.socket.remoteAddress;
  try {
    if (req.method === "GET" && url.pathname === "/") return resposta(res, 200, { ok: true });

    // 1) Cria o Pix. O valor é calculado AQUI, nunca pelo site.
    if (req.method === "POST" && url.pathname === "/api/pix") {
      if (muitasTentativas(ip)) return resposta(res, 429, { erro: "Muitas tentativas. Espere um minuto." });
      const { itens } = await lerJson(req);
      if (!Array.isArray(itens) || itens.length < 1 || itens.length > 8) return resposta(res, 400, { erro: "Carrinho inválido." });
      const unicos = [...new Set(itens)];
      for (const k of unicos) {
        const m = /^([0-9])-(2[89]|3[0-5])$/.exec(String(k));
        if (!m || Number(m[1]) >= MODELOS) return resposta(res, 400, { erro: "Item inválido." });
        if (vendidos.has(k)) return resposta(res, 409, { erro: "Um dos pares acabou de ser vendido. Atualize a página." });
      }
      const id = "fk-" + crypto.randomBytes(8).toString("hex");
      const nome = unicos.map(k => { const [i, t] = k.split("-"); return `${NOMES[i]} (${t})`; }).join(", ").slice(0, 200);
      const r = await pixou("/charge", {
        method: "POST",
        body: JSON.stringify({ external_id: id, payment_method: "pix", amount: unicos.length * PRECO, product: { name: "Fut Kids: " + nome } }),
      });
      if (!r.ok || !r.dados?.data?.pix) { console.error("Pixou", r.status, JSON.stringify(r.dados)); return resposta(res, 502, { erro: "Não foi possível gerar o Pix agora." }); }
      pedidos.set(id, { itens: unicos, criado: Date.now() });
      const d = r.dados.data;
      return resposta(res, 201, { pedido: id, copiaecola: d.pix.code, qrcode: d.pix.qrcode_base64, valor: d.total_amount });
    }

    // 2) Confere o pagamento direto no Pixou (não confia no site).
    if (req.method === "GET" && url.pathname === "/api/status") {
      const id = url.searchParams.get("pedido") || "";
      if (!/^fk-[0-9a-f]{16}$/.test(id) || !pedidos.has(id)) return resposta(res, 404, { erro: "Pedido não encontrado." });
      const r = await pixou(`/transaction?external_id=${id}`);
      const status = r.dados?.data?.status;
      if (!r.ok || !status) return resposta(res, 502, { erro: "Não foi possível conferir agora." });
      if (status === "paid") pedidos.get(id).itens.forEach(k => vendidos.add(k));
      return resposta(res, 200, { status });
    }
    resposta(res, 404, { erro: "Não encontrado." });
  } catch (e) {
    console.error(e); resposta(res, 500, { erro: "Erro no servidor." });
  }
}).listen(PORT, () => console.log("Servidor no ar na porta " + PORT));

// limpa pedidos antigos (mais de 2 horas)
setInterval(() => { for (const [id, p] of pedidos) if (Date.now() - p.criado > 7200000) pedidos.delete(id); }, 600000).unref();
