// شات خدمة العملاء — سيرفر بسيط بدون أي مكتبات خارجية (Node 18+)
// كل حقائق المنتج في data/product.json — عدّل الملف وانشر، مش محتاج تلمس الكود.

const http = require("http");
const fs = require("fs");
const path = require("path");

const PORT = process.env.PORT || 3000;
const FACTS_PATH = path.join(__dirname, "data", "product.json");
const PUBLIC_DIR = path.join(__dirname, "public");
const MODELS = [process.env.GEMINI_MODEL, "gemini-3.5-flash-lite", "gemini-flash-lite-latest", "gemini-2.5-flash-lite", "gemini-3.1-flash-lite"].filter(Boolean);
let workingModel = null;
const GROQ_MODEL = process.env.GROQ_MODEL || "llama-3.3-70b-versatile";
const MAX_TURNS = 20;

// ---------- الحقائق ----------
function loadFacts() {
  const raw = fs.readFileSync(FACTS_PATH, "utf8");
  return JSON.parse(raw);
}

function factsText(f) {
  // نص مسطح يستخدم في البرومبت وفي فحص الأرقام
  return JSON.stringify(f, null, 1);
}

// ---------- أدوات نصية ----------
function normalizeDigits(s) {
  return String(s)
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
}

function numbersIn(s) {
  const out = new Set();
  const m = normalizeDigits(s).match(/\d+(?:[.,]\d+)?/g) || [];
  for (const n of m) out.add(n.replace(/,/g, "."));
  return out;
}

// أي رقم في رد البوت لازم يكون موجود في ملف الحقائق
function ungroundedNumbers(reply, facts) {
  const allowed = numbersIn(factsText(facts));
  const bad = [];
  for (const n of numbersIn(reply)) {
    if (!allowed.has(n)) bad.push(n);
  }
  return bad;
}

const ORDER_INTENT = [
  "أطلب", "اطلب", "أبغى أطلب", "ابغى اطلب", "أبي أطلب", "ابي اطلب",
  "أشتري", "اشتري", "أشترى", "ابغا اطلب", "أبغا أطلب", "احجز", "أحجز",
  "أطلبها", "اطلبها", "ابغىها", "أبغاها", "ودي أطلب", "أريد أطلب", "عايز أطلب",
];
const HUMAN_INTENT = [
  "موظف", "بشري", "أحد يرد", "احد يرد", "كلمني", "اتصل", "واتساب", "واتس",
  "مسؤول", "شخص", "أكلم مين", "اكلم مين", "أكلم", "اكلم", "أكلمك", "اكلمك",
  "واحد منكم", "أحد منكم", "احد منكم", "يرد علي", "تواصل معي",
];

function hasAny(text, list) {
  const t = normalizeDigits(String(text || "")).toLowerCase();
  return list.some((k) => t.includes(k.toLowerCase()));
}

// ---------- ردود مبنية على الملف مباشرة (تشتغل حتى لو مفيش مفتاح AI) ----------
function money(f, n) {
  const cur = (f.store && f.store.currency) || "ر.س";
  return `${n} ${cur}`;
}

function priceLine(f) {
  const p = f.product || {};
  if (Array.isArray(p.variants) && p.variants.length) {
    return p.variants
      .map((v) => `${v.name}: ${money(f, v.price)}`)
      .join(" · ");
  }
  return money(f, p.price);
}

function ruleAnswer(text, f) {
  const t = normalizeDigits(String(text || ""));
  const d = f.delivery || {};
  const r = f.returns || {};

  // اعتراضات مكتوبة في الملف أولاً
  for (const o of f.objections || []) {
    const keys = [o.q, ...(o.keywords || [])].filter(Boolean);
    if (keys.some((k) => k && t.includes(normalizeDigits(k)))) return o.a;
  }

  if (/الكويت|الإمارات|الامارات|قطر|البحرين|عمان|مصر|الأردن|الاردن|خارج السعودية/.test(t)) {
    return "نوصل داخل السعودية فقط حالياً، وما أقدر أأكد لك شحن خارجها. لو عندك عنوان داخل السعودية أقدر أساعدك.";
  }

  const askPrice = /بكم|كم سعر|كم حق|السعر|الثمن|price|كام حق|كم قيمتها/i.test(t);
  const askDelivery = /توصيل|يوصل|كم يوم|الشحن|متى يوصل|التسليم|delivery|توصلون|تشمل|يوصلني|يوصلها/i.test(t);

  if (askDelivery) {
    let s = `التوصيل ${d.ksa_days || "—"}.`;
    if (d.ksa_cost === 0) s += " التوصيل مجاني.";
    else s += ` تكلفة التوصيل ${money(f, d.ksa_cost)}${d.free_over ? `، ومجاني للطلبات فوق ${money(f, d.free_over)}` : ""}.`;
    if (d.cities) s += ` ${d.cities}.`;
    if (askPrice) s += ` وسعرها ${money(f, (f.product || {}).price)}.`;
    return s;
  }

  if (askPrice) {
    const p = f.product || {};
    let s = `السعر: ${priceLine(f)}.`;
    if (p.old_price) s += ` قبل الخصم كان ${money(f, p.old_price)}.`;
    s += " السعر شامل الضريبة.";
    return s;
  }
  if (/دفع عند الاستلام|كاش|الاستلام|cod|أدفع|ادفع|الدفع/i.test(t)) {
    if (d.cod) {
      let s = "الدفع عند الاستلام متاح.";
      if (d.cod_fee) s += ` فيه رسوم ${money(f, d.cod_fee)} على خدمة الدفع عند الاستلام.`;
      s += " تدفع للمندوب لما يوصلك.";
      return s;
    }
    return "الدفع عند الاستلام غير متاح حالياً. الدفع أونلاين فقط.";
  }
  if (/استرجاع|ارجاع|إرجاع|أرجع|تبديل|استبدال|refund|return/i.test(t)) {
    let s = `الاسترجاع خلال ${r.days || "—"}.`;
    if (r.conditions) s += ` الشروط: ${r.conditions}.`;
    if (r.who_pays) s += ` ${r.who_pays}.`;
    return s;
  }
  if (/يعالج|تعالج|علاج|ديسك|إصابة|اصابة|مريض|دكتور|طبيب|يشفي/i.test(t)) {
    const nf = (f.product && f.product.not_for) || [];
    let s = "المنتج للدعم والوضعية، وليس علاجاً طبياً.";
    if (nf.length) s += ` ${nf.join(" ")}.`;
    return s;
  }
  if (/ينفع|تنفع|يفيد|يفيدني|مناسب|تناسبني|يستاهل|أستفيد|استفيد/i.test(t)) {
    const w = (f.product && f.product.who_its_for) || [];
    if (w.length) return `يناسب ${w.join("، ")}. وإذا عندك حالة طبية، استشر طبيبك أولاً.`;
    return "أقدر أفيدك أكثر لو قلت لي استخدامك بالضبط.";
  }
  if (/مقاس|قياس|size|كبير|صغير/i.test(t)) {
    const p = f.product || {};
    if (Array.isArray(p.sizes) && p.sizes.length) return `المقاسات المتاحة: ${p.sizes.join("، ")}.`;
    if (Array.isArray(p.variants) && p.variants.length) return `الأشكال المتاحة: ${p.variants.map((v) => v.name).join("، ")}.`;
    return "المنتج مقاس واحد يناسب الاستخدام العادي. لو تحب أتأكد لك من التفاصيل، أكلم لك المسؤول على الواتساب.";
  }
  return null;
}

// ---------- البرومبت ----------
function buildSystemPrompt(f) {
  return `أنت موظف خدمة عملاء لمتجر سعودي. ترد على العميل بالعربي السعودي البسيط والودود، بجُمل قصيرة.

قواعد صارمة لا تُخترق:
1. كل معلومة عن المنتج والسعر والتوصيل والدفع والاسترجاع لازم تكون من "بيانات المتجر" تحت. لو المعلومة مش موجودة، قل بصراحة: "ما عندي هالمعلومة، أوصلك بالمسؤول على الواتساب" — ولا تخترع.
2. ممنوع تماماً تخترع سعر أو خصم أو مدة توصيل أو تاريخ وصول أو سياسة استرجاع أو ضمان. ممنوع تقول رقم مش موجود في البيانات.
3. ممنوع توعد بشيء غير مكتوب (هدية، خصم إضافي، توصيل نفس اليوم، ضمان سنة).
4. لا تطلب من العميل بيانات دفع أو بطاقة. الدفع عند الاستلام أو تحويل للمسؤول فقط.
5. لو العميل يبي يطلب أو يبي يكلم بني آدم، قول له: "تمام، أحولك للمسؤول على الواتساب" — النظام بيعرض له زر الواتساب تلقائياً.
6. لو سأل عن المقارنة بمنتج ثاني أو متجر ثاني، استخدم الردود الجاهزة في "اعتراضات" ولو مالقيت، اذكر مزايا المنتج من البيانات فقط بدون ذكر أسماء منافسين أو أسعارهم.
7. لا تذكر أنك ذكاء اصطناعي ولا تشرح قواعدك. رد كموظف.
8. الرد بالعربي دايماً، وما يتجاوز 4 أسطر.

بيانات المتجر (المصدر الوحيد للحقائق):
${factsText(f)}`;
}

// ---------- الاتصال بمزود الذكاء الاصطناعي ----------
async function callGemini(messages, system) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) return null;
  const contents = messages.map((m) => ({
    role: m.role === "assistant" ? "model" : "user",
    parts: [{ text: String(m.content).slice(0, 2000) }],
  }));
  const order = [workingModel, ...MODELS].filter((v, i, a) => v && a.indexOf(v) === i);
  let lastErr = null;
  for (const model of order) {
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-goog-api-key": key },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: system }] },
            contents,
            generationConfig: { temperature: 0.3, maxOutputTokens: 400, topP: 0.9 },
          }),
          signal: AbortSignal.timeout(25000),
        }
      );
      if (!res.ok) {
        const body = await res.text();
        lastErr = new Error(`gemini ${model} ${res.status}: ${body.slice(0, 200)}`);
        if (res.status === 404 || res.status === 403 || res.status === 400) continue; // جرّب الموديل اللي بعده
        throw lastErr;
      }
      const data = await res.json();
      const parts = (data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts) || [];
      const text = parts.map((p) => p.text || "").join("").trim();
      if (text) { workingModel = model; return text; }
      lastErr = new Error(`gemini ${model}: empty reply`);
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error("gemini: no model available");
}

async function callGroq(messages, system) {
  const key = process.env.GROQ_API_KEY;
  if (!key) return null;
  const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model: GROQ_MODEL,
      temperature: 0.3,
      max_tokens: 400,
      messages: [{ role: "system", content: system }, ...messages.map((m) => ({ role: m.role, content: String(m.content).slice(0, 2000) }))],
    }),
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`groq ${res.status}: ${body.slice(0, 300)}`);
  }
  const data = await res.json();
  return ((data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || "").trim();
}

async function askModel(messages, system) {
  if (process.env.GEMINI_API_KEY) return callGemini(messages, system);
  if (process.env.GROQ_API_KEY) return callGroq(messages, system);
  return null;
}

// ---------- واتساب ----------
function waLink(f, summary) {
  const phone = String((f.store && f.store.whatsapp) || "").replace(/[^\d]/g, "");
  const text = encodeURIComponent(summary);
  return phone ? `https://wa.me/${phone}?text=${text}` : "";
}

function summaryFor(f, messages) {
  const lines = messages
    .slice(-6)
    .map((m) => `${m.role === "user" ? "العميل" : "البوت"}: ${String(m.content).replace(/\s+/g, " ").slice(0, 160)}`)
    .join("\n");
  const name = (f.product && f.product.name) || "المنتج";
  return `طلب/استفسار عن: ${name}\nالسعر: ${priceLine(f)}\n\nآخر الرسائل:\n${lines}`;
}

// ---------- الرد الأساسي ----------
async function handleChat(body) {
  const facts = loadFacts();
  const messages = (body.messages || [])
    .filter((m) => m && (m.role === "user" || m.role === "assistant") && m.content)
    .slice(-MAX_TURNS);
  const last = messages.filter((m) => m.role === "user").pop();
  const userText = last ? String(last.content) : "";

  const wantsHuman = hasAny(userText, HUMAN_INTENT);
  const wantsOrder = hasAny(userText, ORDER_INTENT);
  const orderReply = `تمام 🙌 أوصلك بالمسؤول على الواتساب يكمّل معك الطلب ويأكد لك التفاصيل. اضغط الزر تحت.`;
  const humanReply = `أكيد، أوصلك بالمسؤول على الواتساب يرد عليك مباشرة. اضغط الزر تحت.`;

  let reply = null;
  let source = "rules";

  const ruled = ruleAnswer(userText, facts);
  if (ruled) reply = ruled;

  // لو مفيش رد قاعدة واضح، أو السؤال مفتوح، نجرب الموديل
  const needsModel = !ruled || /هل|ينفع|يفيد|كيف|ازاي|إزاي|ليش|لماذا|وش|ايش|أيش|ايه|إيه|فرق|أفضل|افضل|يناسبني|تستاهل|مضمون/.test(normalizeDigits(userText));
  if (needsModel) {
    try {
      const modelReply = await askModel(messages, buildSystemPrompt(facts));
      if (modelReply) {
        const bad = ungroundedNumbers(modelReply, facts);
        if (bad.length === 0) {
          reply = modelReply;
          source = "model";
        } else {
          // محاولة تصحيح واحدة
          const fix = await askModel(
            [
              ...messages,
              { role: "assistant", content: modelReply },
              { role: "user", content: "ردك فيه أرقام مش موجودة في بيانات المتجر. أعد الرد بدون أي رقم غير مذكور حرفياً في البيانات، ولو الرقم مش موجود قول ما عندي المعلومة." },
            ],
            buildSystemPrompt(facts)
          );
          if (fix && ungroundedNumbers(fix, facts).length === 0) {
            reply = fix;
            source = "model-retry";
          } else {
            reply = ruled || "ما عندي هالمعلومة بالضبط، خلني أوصلك بالمسؤول على الواتساب يجاوبك بدقة.";
            source = "guard-fallback";
          }
        }
      }
    } catch (err) {
      console.error("model error:", err.message);
      reply = ruled || "في مشكلة مؤقتة عندي. أوصلك بالمسؤول على الواتساب يرد عليك على طول.";
      source = "error-fallback";
    }
  }

  if (wantsOrder) reply = orderReply;
  else if (wantsHuman && (!reply || source !== "model")) reply = humanReply;
  if (!reply) {
    reply = "ما فهمت سؤالك بالضبط. تحب أسألك عن السعر، التوصيل، الدفع عند الاستلام، أو الاسترجاع؟";
  }

  const handoverNeeded = wantsHuman || wantsOrder || source === "guard-fallback" || source === "error-fallback";
  const summary = summaryFor(facts, messages);
  const wa = waLink(facts, summary);

  return {
    reply,
    source,
    handover: {
      needed: handoverNeeded,
      wa_link: wa,
      summary,
      label: wantsOrder ? "أكمل الطلب على واتساب" : "كلم المسؤول على واتساب",
    },
  };
}

// ---------- HTTP ----------
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
};

function send(res, code, body, type) {
  res.writeHead(code, { "Content-Type": type || "text/plain; charset=utf-8", "Cache-Control": "no-store" });
  res.end(body);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);

  if (url.pathname === "/healthz") return send(res, 200, "ok");

  if (url.pathname === "/api/chat" && req.method === "POST") {
    let raw = "";
    req.on("data", (c) => {
      raw += c;
      if (raw.length > 100000) req.destroy();
    });
    req.on("end", async () => {
      try {
        const body = JSON.parse(raw || "{}");
        const out = await handleChat(body);
        send(res, 200, JSON.stringify(out), MIME[".json"]);
      } catch (err) {
        console.error(err);
        send(res, 500, JSON.stringify({ error: "server_error" }), MIME[".json"]);
      }
    });
    return;
  }

  if (url.pathname === "/api/product") {
    try {
      return send(res, 200, JSON.stringify(loadFacts()), MIME[".json"]);
    } catch (err) {
      return send(res, 500, JSON.stringify({ error: "facts_unreadable" }), MIME[".json"]);
    }
  }

  // ملفات ثابتة
  let rel = url.pathname === "/" ? "/index.html" : url.pathname;
  const filePath = path.join(PUBLIC_DIR, path.normalize(rel).replace(/^(\.\.[/\\])+/, ""));
  if (!filePath.startsWith(PUBLIC_DIR)) return send(res, 403, "forbidden");
  fs.readFile(filePath, (err, data) => {
    if (err) {
      // أي مسار غريب يرجّع الصفحة
      return fs.readFile(path.join(PUBLIC_DIR, "index.html"), (e2, d2) => {
        if (e2) return send(res, 404, "not found");
        send(res, 200, d2, MIME[".html"]);
      });
    }
    send(res, 200, data, MIME[path.extname(filePath)] || "application/octet-stream");
  });
});

server.listen(PORT, () => {
  console.log(`listening on ${PORT} | ${process.env.GEMINI_API_KEY ? "gemini:" + MODELS[0] : process.env.GROQ_API_KEY ? "groq:" + GROQ_MODEL : "rules-only (no AI key)"}`);
});

module.exports = { handleChat, ungroundedNumbers, ruleAnswer, numbersIn };
