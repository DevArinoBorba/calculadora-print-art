// Função serverless da Vercel: busca os dados de um modelo do MakerWorld
// (tempo de impressão e gramas de filamento) priorizando a Bambu Lab A1 mini,
// depois a A1. Sem dependências externas; usa o fetch nativo do Node 18+.

const API_BASE = "https://api.bambulab.com/v1/design-service/design/";

// ---------- utilidades ----------

function normName(name) {
  return String(name || "")
    .toLowerCase()
    .replace(/bambu\s*lab/g, "")
    .replace(/[^a-z0-9]/g, "");
}

function isPrinter(name, wanted) {
  return normName(name) === normName(wanted);
}

// Nomes de impressoras compatíveis de um instance (perfil de impressão).
function compatiblePrinters(instance) {
  const names = [];
  const ext = instance?.extention || {};
  const compat = ext.modelInfo?.compatibility;
  if (compat?.devProductName) names.push(compat.devProductName);
  for (const item of compat?.otherCompatibility || []) {
    if (item?.devProductName) names.push(item.devProductName);
    else if (typeof item === "string") names.push(item);
  }
  for (const item of ext.otherCompatibilityModelInfo || []) {
    if (item?.devProductName) names.push(item.devProductName);
  }
  return names;
}

function supportsPrinter(instance, printer) {
  return compatiblePrinters(instance).some((name) => isPrinter(name, printer));
}

// ---------- seleção do perfil ----------

export function selectInstance(design, profileId) {
  const instances = Array.isArray(design?.instances) ? design.instances : [];
  if (!instances.length) return null;

  // 1) perfil exato do link (#profileId-...)
  if (profileId) {
    const exact = instances.find((i) => String(i.id) === String(profileId));
    if (exact) return exact;
  }

  const defaultInstance =
    instances.find((i) => String(i.id) === String(design.defaultInstanceId)) ||
    null;

  // 2) compatível com A1 mini (preferindo o perfil padrão, se compatível)
  if (defaultInstance && supportsPrinter(defaultInstance, "A1 mini")) {
    return defaultInstance;
  }
  const mini = instances.find((i) => supportsPrinter(i, "A1 mini"));
  if (mini) return mini;

  // 3) compatível com A1
  if (defaultInstance && supportsPrinter(defaultInstance, "A1")) {
    return defaultInstance;
  }
  const a1 = instances.find((i) => supportsPrinter(i, "A1"));
  if (a1) return a1;

  // 4) perfil padrão ou o primeiro
  return defaultInstance || instances[0];
}

// ---------- cores/gramas por filamento ----------

// Soma os filamentos de todas as placas por material+cor.
// Cada placa traz filaments: [{id, type, color:"#RRGGBB", usedG:"56"}].
export function extractColors(plates) {
  if (!Array.isArray(plates)) return [];
  const byKey = new Map();
  for (const plate of plates) {
    for (const fil of plate?.filaments || []) {
      const grams = Number(fil.usedG ?? fil.weight ?? fil.grams) || 0;
      if (grams <= 0) continue;
      const color = String(fil.color || "").trim().toUpperCase();
      const material = String(fil.type || fil.material || "PLA").trim().toUpperCase();
      const key = material + "|" + color;
      const cur = byKey.get(key) || { color, material, grams: 0 };
      cur.grams += grams;
      byKey.set(key, cur);
    }
  }
  return [...byKey.values()]
    .map((c) => ({ ...c, grams: Math.round(c.grams * 10) / 10 }))
    .sort((a, b) => b.grams - a.grams);
}

// ---------- tempo e gramas do perfil escolhido ----------

export function extractPrintData(instance) {
  const ext = instance?.extention || {};
  const others = Array.isArray(ext.otherCompatibilityModelInfo)
    ? ext.otherCompatibilityModelInfo
    : [];

  // 1) dados específicos da A1 mini, depois da A1
  for (const printer of ["A1 mini", "A1"]) {
    const entry = others.find((e) => isPrinter(e?.devProductName, printer));
    if (entry && (entry.prediction || entry.weight)) {
      const entryPlates = entry.modelInfo?.plates || entry.plates;
      const colors = extractColors(entryPlates);
      return {
        printerUsed: printer,
        seconds: Number(entry.prediction) || 0,
        grams: Number(entry.weight) || 0,
        plates: Array.isArray(entryPlates) ? entryPlates.length : null,
        colors: colors.length ? colors : extractColors(ext.modelInfo?.plates),
      };
    }
  }

  // 2) soma das placas do perfil
  const plates = ext.modelInfo?.plates;
  if (Array.isArray(plates) && plates.length) {
    const seconds = plates.reduce((s, p) => s + (Number(p.prediction) || 0), 0);
    const grams = plates.reduce((s, p) => s + (Number(p.weight) || 0), 0);
    if (seconds || grams) {
      const compatName =
        ext.modelInfo?.compatibility?.devProductName || "perfil do modelo";
      return { printerUsed: compatName, seconds, grams, plates: plates.length, colors: extractColors(plates) };
    }
  }

  // 3) valores diretos do instance, se existirem
  if (instance?.prediction || instance?.weight) {
    const compatName =
      ext.modelInfo?.compatibility?.devProductName || "perfil do modelo";
    return {
      printerUsed: compatName,
      seconds: Number(instance.prediction) || 0,
      grams: Number(instance.weight) || 0,
      plates: null,
      colors: extractColors(ext.modelInfo?.plates),
    };
  }

  return null;
}

export function parseDesign(design, profileId) {
  const instance = selectInstance(design, profileId);
  if (!instance) return null;
  const data = extractPrintData(instance);
  if (!data) return null;
  return {
    title: design.title || "",
    coverUrl: design.coverUrl || "",
    profileTitle: instance.title || "",
    printerUsed: data.printerUsed,
    seconds: Math.round(data.seconds),
    grams: Math.round(data.grams * 10) / 10,
    plates: data.plates,
    colors: data.colors || [],
  };
}

// ---------- handler da Vercel ----------

export default async function handler(req, res) {
  const modelId = String(req.query?.modelId || "").trim();
  const profileId = String(req.query?.profileId || "").trim();

  if (!/^\d+$/.test(modelId)) {
    return res.status(400).json({
      error:
        "Link inválido. Cole o link completo do modelo no MakerWorld, por exemplo: makerworld.com/pt/models/3280507-...",
    });
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);

  let response;
  try {
    response = await fetch(API_BASE + modelId, {
      signal: controller.signal,
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        Accept: "application/json",
        Referer: "https://makerworld.com/",
      },
    });
  } catch (err) {
    clearTimeout(timeout);
    const timedOut = err?.name === "AbortError";
    return res.status(504).json({
      error: timedOut
        ? "O MakerWorld demorou para responder. Tente de novo ou preencha o tempo e as gramas manualmente."
        : "Não consegui falar com o MakerWorld agora. Confira a conexão ou preencha manualmente.",
    });
  }
  clearTimeout(timeout);

  if (response.status === 404) {
    return res.status(404).json({
      error:
        "Modelo não encontrado no MakerWorld. Confira se o link está certo ou preencha manualmente.",
    });
  }
  if (!response.ok) {
    return res.status(502).json({
      error:
        "O MakerWorld recusou a consulta agora (erro " +
        response.status +
        "). Tente de novo em instantes ou preencha manualmente.",
    });
  }

  let design;
  try {
    design = await response.json();
  } catch {
    return res.status(502).json({
      error:
        "A resposta do MakerWorld veio em formato inesperado. Preencha o tempo e as gramas manualmente.",
    });
  }

  const result = parseDesign(design, profileId || null);
  if (!result || (!result.seconds && !result.grams)) {
    return res.status(422).json({
      error:
        "Não achei tempo e gramas de impressão nesse modelo. Preencha manualmente com os dados da página do MakerWorld.",
    });
  }

  res.setHeader("Cache-Control", "s-maxage=3600, stale-while-revalidate=86400");
  return res.status(200).json(result);
}
