// شات خدمة العملاء — سيرفر بسيط بدون أي مكتبات خارجية (Node 18+)
// كل حقائق المنتج في data/product.json — عدّل الملف وانشر، مش محتاج تلمس الكود.

const http = require("http");
const crypto = require("crypto");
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
  // نص مسطح يستخدم في البرومبت وفي فحص الأرقام — بدون المفاتيح الإرشادية (_...)
  const clean = {};
  for (const k of Object.keys(f)) if (!k.startsWith("_")) clean[k] = f[k];
  return JSON.stringify(clean, null, 1);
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
// مطابقة كلمة كاملة — عشان "المنتج" ما تتطابقش مع "الم" (ألم)
function hasWord(text, word) {
  if (!word) return false;
  const w = String(word).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  try {
    return new RegExp(`(^|[^\\p{L}\\p{N}])${w}([^\\p{L}\\p{N}]|$)`, "u").test(text);
  } catch (e) {
    return String(text).includes(word);
  }
}

function money(f, n) {
  const cur = (f.store && f.store.currency) || "ج.م";
  return `${n} ${cur}`;
}

function allProducts(f) {
  if (Array.isArray(f.products) && f.products.length) return f.products;
  return f.product ? [f.product] : [];
}

function findProduct(f, t) {
  for (const p of allProducts(f)) {
    const names = [p.name, p.id, ...(p.keywords || [])].filter(Boolean);
    if (names.some((n) => t.includes(normalizeDigits(String(n))))) return p;
  }
  return null;
}

function priceLine(f, prod) {
  if (prod) return money(f, prod.price);
  return allProducts(f).map((p) => `${p.name}: ${money(f, p.price)}`).join(" · ");
}

function productInfoLine(f, p) {
  let s = `${p.name} — ${money(f, p.price)}. ${p.short || ""}`.trim();
  if (p.long && p.long !== p.short) s += ` ${p.long}`;
  if (Array.isArray(p.benefits) && p.benefits.length) s += ` المميزات: ${p.benefits.join("، ")}.`;
  return s;
}

function ruleAnswer(text, f) {
  const t = normalizeDigits(String(text || ""));
  const d = f.delivery || {};
  const pay = f.payment || {};
  const r = f.returns || {};
  const prod = findProduct(f, t);

  // اعتراضات مكتوبة في الملف أولاً
  for (const o of f.objections || []) {
    const keys = [o.q, ...(o.keywords || [])].filter(Boolean);
    if (keys.some((k) => k && (hasWord(t, normalizeDigits(k)) || (normalizeDigits(k).length > 6 && t.includes(normalizeDigits(k)))))) return o.a;
  }

  // خارج مصر
  if (/سعودي|كويت|مارات|قطر|بحرين|عمان|أردن|اردن|خارج مصر/.test(t)) {
    return `${d.coverage || "بنشحن لكل محافظات مصر"} بس، وما أقدرش أأكد شحن خارج مصر.`;
  }

  // الأصلي / التقليد — من كلام المتجر نفسه
  if (/أصلي|اصلي|original|مقلد|تقليد|ماركة|براند/.test(t)) {
    if (prod && /مش الأصل|نفس الاتجاه/.test(prod.long || "")) {
      return `${prod.name} ${prod.long}`;
    }
    if (prod) return `${prod.name}: ${prod.long || prod.short}`;
    if (f.authenticity) return f.authenticity;
    return "كل عطر مكتوب في صفحته مصدره ووصفه بالتفصيل. تحب أسألك عن عطر معين؟";
  }

  // مدة التوصيل — مش مكتوبة في بيانات المتجر
  if (/كام يوم|مدة التوصيل|مدة الشحن|يوصل امتى|يوصل إمتى|امتى يوصل|إمتى يوصل|متى يوصل|تستغرق/.test(t)) {
    return null; // مش موجودة في الملف — نسيبها للرد البديل
  }

  // الشحن
  if (/شحن|توصيل|يوصل|مصاريف|بيتحسب/.test(t)) {
    let s = `الشحن للقاهرة والجيزة ${money(f, d.cairo_giza)}، وباقي المحافظات ${money(f, d.other_governorates)}.`;
    if (d.note) s += ` ${d.note}`;
    return s;
  }

  // الدفع
  if (/دفع|أدفع|ادفع|فودافون|انستاباي|إنستاباي|instapay|كاش عند الاستلام|عند الاستلام/.test(t)) {
    let s = `الدفع ${(pay.methods || []).join(" أو ")}.`;
    if (pay.policy) s += ` ${pay.policy}`;
    if (pay.cod === false) s += " مفيش دفع عند الاستلام.";
    return s;
  }

  // الاستبدال
  if (/استبدال|استرجاع|ارجاع|إرجاع|أرجع|تبديل|تالف|مختلف|refund|return/.test(t)) {
    return r.policy || null;
  }

  // تفاصيل منتج معيّن
  if (prod && /ريحة|رايحة|مقاس|حجم|مميزات|عن المنتج|ازاي|إيه|ايه|وصف|تفاصيل|كام مل/.test(t)) {
    return productInfoLine(f, prod);
  }

  const askPrice = /بكام|بكم|كم سعر|السعر|الثمن|price|كام\b|بكام/.test(t);
  if (askPrice) {
    if (prod) {
      let s = `${prod.name}: ${money(f, prod.price)}.`;
      if (prod.compare_price) s += ` قبل الخصم ${money(f, prod.compare_price)}.`;
      return s;
    }
    return `الأسعار: ${priceLine(f)}.`;
  }

  // لو سأل عن منتج بالاسم من غير سؤال واضح
  if (prod) return productInfoLine(f, prod);

  return null;
}

// ---------- الرد البديل (لما المعلومة مش في الملف) ----------
let lastFallbackIdx = -1;
function fallbackReply(f) {
  const list = (f.fallbacks && f.fallbacks.length) ? f.fallbacks : [
    "سؤالك في محله، بس هذي المعلومة ما عندي إياها بالضبط. أوصلك بالمسؤول على الواتساب يجاوبك فيها.",
  ];
  let idx = Math.floor(Math.random() * list.length);
  if (list.length > 1 && idx === lastFallbackIdx) idx = (idx + 1) % list.length;
  lastFallbackIdx = idx;
  const base = list[idx];
  const topics = (f.answerable_topics || []).slice(0, 5);
  if (!topics.length) return base;
  const last = topics.pop();
  const listText = topics.length ? `${topics.join("، ")} و${last}` : last;
  return `${base}\n\nاللي أقدر أساعدك فيه على طول: ${listText}.`;
}

// ---------- البرومبت ----------
function buildSystemPrompt(f) {
  return `أنت موظف خدمة عملاء لمتجر سعودي. ترد على العميل بالعربي السعودي البسيط والودود، بجُمل قصيرة.

قواعد صارمة لا تُخترق:
1. كل معلومة عن المنتج أو المتجر أو السعر أو التوصيل أو الدفع أو الاسترجاع لازم تكون حرفياً من "بيانات المتجر" تحت. ممنوع تجاوب من معرفتك العامة عن المتجر (عنوان، فروع، سجل تجاري، طرق دفع، ماركة، منشأ، ضمان) — لو مش مكتوبة في البيانات فهي غير متاحة.
2. لو الجواب مش موجود في البيانات، ما تحاول تخمّن وما تكتب أي جملة اعتذار من عندك. اكتب فقط وبالضبط: [[UNKNOWN]] ولا أي كلمة ثانية. النظام بيحوّل العميل للمسؤول بنفسه.
2ب. ممنوع تماماً تخترع سعر أو خصم أو مدة توصيل أو تاريخ وصول أو سياسة استرجاع أو ضمان، وممنوع تكتب أي رقم مش موجود في البيانات.
3. ممنوع توعد بشيء غير مكتوب (هدية، خصم إضافي، توصيل نفس اليوم، ضمان سنة).
3ب. المتجر فيه أكتر من منتج. لو العميل ذكر منتج بالاسم، جاوب من بيانات المنتج ده بس. لو ما ذكرش منتج وسأل عن السعر، اذكر أسعار المنتجات اللي في البيانات.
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
  const name = allProducts(f).map((x) => x.name).join(" / ") || "المنتج";
  return `طلب/استفسار عن: ${name}\nالسعر: ${priceLine(f)}\n\nآخر الرسائل:\n${lines}`;
}

// ---------- منع تكرار نفس الطلب ----------
const recentRequests = new Map(); // client_msg_id -> {at, response}
function cachedResponse(id) {
  if (!id) return null;
  const now = Date.now();
  if (recentRequests.size > 500) {
    for (const [k, v] of recentRequests) if (now - v.at > 10 * 60 * 1000) recentRequests.delete(k);
  }
  const hit = recentRequests.get(id);
  return hit ? hit.response : null;
}
function rememberResponse(id, response) {
  if (id) recentRequests.set(id, { at: Date.now(), response });
}

// ---------- الرد الأساسي ----------
async function handleChat(body) {
  const clientId = body && body.client_msg_id ? String(body.client_msg_id).slice(0, 100) : "";
  const cached = cachedResponse(clientId);
  if (cached) return cached;
  const facts = loadFacts();
  const messages = (body.messages || [])
    .filter((m) => m && (m.role === "user" || m.role === "assistant") && m.content)
    .slice(-MAX_TURNS);
  const last = messages.filter((m) => m.role === "user").pop();
  const userText = last ? String(last.content) : "";

  const wantsHuman = hasAny(userText, HUMAN_INTENT);
  const wantsOrder = hasAny(userText, ORDER_INTENT);
  const orderReply = `تمام 🙌 أوصلك بالمسؤول على الواتساب يكمّل معك الطلب ويأكد لك التفاصيل.`;
  const humanReply = `أكيد، أوصلك بالمسؤول على الواتساب يرد عليك مباشرة.`;

  let reply = null;
  let source = "rules";

  const ruled = ruleAnswer(userText, facts);
  if (ruled) reply = ruled;

  // لو مفيش رد قاعدة واضح، أو السؤال مفتوح، نجرب الموديل
  // القواعد بتحسم الأسعار والشحن والدفع والاستبدال وتفاصيل المنتج — الموديل للأ سئلة المفتوحة بس
  const needsModel = !ruled;
  if (needsModel) {
    try {
      const modelReply = await askModel(messages, buildSystemPrompt(facts));
      if (modelReply && /\[\[UNKNOWN\]\]/.test(modelReply)) {
        reply = fallbackReply(facts);
        source = "model-unknown";
      } else if (modelReply) {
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
            reply = ruled || fallbackReply(facts);
            source = "guard-fallback";
          }
        }
      }
    } catch (err) {
      console.error("model error:", err.message);
      reply = ruled || fallbackReply(facts);
      source = "error-fallback";
    }
  }

  if (wantsOrder) reply = orderReply;
  else if (wantsHuman && (!reply || source !== "model")) reply = humanReply;
  if (!reply) {
    reply = fallbackReply(facts);
  }

  const handoverNeeded = wantsHuman || wantsOrder || source === "guard-fallback" || source === "error-fallback";
  const summary = summaryFor(facts, messages);
  const wa = waLink(facts, summary);

  const result = {
    reply,
    source,
    handover: {
      needed: handoverNeeded,
      wa_link: wa,
      summary,
      label: wantsOrder ? "أكمل الطلب على واتساب" : "كلم المسؤول على واتساب",
    },
  };
  rememberResponse(clientId, result);
  return result;
}


// ---------- سجل تشخيصي (آخر 20 ضربة ويب هوك) ----------
const DEBUG_KEY = process.env.DEBUG_KEY || "";
const DIAG_MAX = 20;
const diag = { hits: [], counters: { webhook_posts: 0, messages_seen: 0, skipped_duplicate: 0, skipped_type: 0, replies_sent: 0, send_failed: 0 } };

function maskPhone(x) {
  const d = String(x || "").replace(/[^\d]/g, "");
  if (d.length <= 4) return "***";
  return d.slice(0, 3) + "***" + d.slice(-3);
}

function diagAdd(entry) {
  diag.hits.unshift(entry);
  if (diag.hits.length > DIAG_MAX) diag.hits.length = DIAG_MAX;
}

// ---------- واتساب (Cloud API) ----------
const WA = {
  token: process.env.WHATSAPP_TOKEN || "",
  phoneId: process.env.WHATSAPP_PHONE_NUMBER_ID || "",
  verifyToken: process.env.WHATSAPP_VERIFY_TOKEN || "",
  appSecret: process.env.META_APP_SECRET || "",
  humanNumber: process.env.WHATSAPP_HUMAN_NUMBER || "",
  wabaId: process.env.WHATSAPP_WABA_ID || "2716606488810984",
  version: process.env.GRAPH_VERSION || "v23.0",
  dryRun: process.env.WHATSAPP_DRY_RUN === "1",
};

const MAX_TEXT = 3900; // حد واتساب 4096 حرف

// ذاكرة المحادثة لكل رقم (آخر 6 رسائل، تنسى بعد 45 دقيقة)
const convos = new Map(); // from -> {at, messages: []}
const CONVO_TTL = 45 * 60 * 1000;

function convoFor(from) {
  const now = Date.now();
  const c = convos.get(from);
  if (!c || now - c.at > CONVO_TTL) {
    const fresh = { at: now, messages: [] };
    convos.set(from, fresh);
    return fresh;
  }
  c.at = now;
  return c;
}

// منع التكرار: Meta تعيد إرسال نفس الرسالة لو ما ردّينا بسرعة
const seenIds = new Map(); // id -> {at, status: "processing" | "sent" | "failed"}
function alreadySeen(id) {
  const now = Date.now();
  if (seenIds.size > 800) {
    for (const [k, v] of seenIds) if (now - v.at > 6 * 3600 * 1000) seenIds.delete(k);
  }
  const hit = seenIds.get(id);
  // لو الرد اتبعت خلاص: نتجاهل. لو لسه بيتعالج أو فشل: نسمح بمحاولة تانية
  if (hit && hit.status === "sent") return true;
  if (hit && hit.status === "processing" && now - hit.at < 60000) return true;
  seenIds.set(id, { at: now, status: "processing" });
  return false;
}
function markSeen(id, status) {
  if (id) seenIds.set(id, { at: Date.now(), status });
}

function verifySignature(rawBody, header) {
  if (!WA.appSecret) return "no-secret"; // التحقق غير مفعّل
  if (!header || !header.startsWith("sha256=")) return false;
  const expected = crypto.createHmac("sha256", WA.appSecret).update(rawBody, "utf8").digest("hex");
  const got = header.slice(7);
  const a = Buffer.from(expected, "hex");
  const b = Buffer.from(got, "hex");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

async function sendWhatsApp(to, text) {
  const body = String(text || "").slice(0, MAX_TEXT);
  if (!WA.token || !WA.phoneId) {
    console.log("[wa] skip send: missing WHATSAPP_TOKEN or WHATSAPP_PHONE_NUMBER_ID");
    return { ok: false, reason: "not_configured" };
  }
  if (WA.dryRun) {
    console.log(`[wa][dry-run] to=${to} text=${body.replace(/\n/g, " ").slice(0, 300)}`);
    return { ok: true, dryRun: true };
  }
  try {
    const res = await fetch(`https://graph.facebook.com/${WA.version}/${WA.phoneId}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${WA.token}` },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to,
        type: "text",
        text: { preview_url: false, body },
      }),
      signal: AbortSignal.timeout(15000),
    });
    const respText = await res.text();
    if (!res.ok) {
      console.error(`[wa] send ${res.status}: ${respText.slice(0, 400)}`);
      let code = null, message = respText.slice(0, 200);
      try {
        const j = JSON.parse(respText);
        code = j.error && j.error.code;
        message = (j.error && (j.error.message || (j.error.error_data && j.error.error_data.details))) || message;
      } catch (e) {}
      return { ok: false, status: res.status, code, message };
    }
    return { ok: true, status: res.status };
  } catch (err) {
    console.error("[wa] send error:", err.message);
    return { ok: false, reason: err.message };
  }
}

// نفس منطق الشات بالظبط، بس بذاكرة محادثة لكل رقم
async function replyForWhatsApp(from, text) {
  const c = convoFor(from);
  c.messages.push({ role: "user", content: text });
  const out = await handleChat({ messages: c.messages });
  c.messages.push({ role: "assistant", content: out.reply });
  if (c.messages.length > 12) c.messages = c.messages.slice(-12);

  let body = out.reply;
  if (out.handover && out.handover.needed) {
    const facts = loadFacts();
    const human = String(WA.humanNumber || (facts.store && facts.store.whatsapp) || "").replace(/[^\d]/g, "");
    const product = allProducts(facts).map((x) => x.name).join(" / ") || "المنتج";
    const shortText = `طلب: ${product}\nآخر رسالة: ${String(text).slice(0, 120)}`;
    const link = human ? `https://wa.me/${human}?text=${encodeURIComponent(shortText)}` : out.handover.wa_link;
    body += `\n\nللمتابعة مع المسؤول مباشرة: ${link}`;
  }
  return { text: body, source: out.source, handover: !!(out.handover && out.handover.needed) };
}

// يعالج payload الويب هوك، ويرجّع قائمة الردود (بدون إرسال لو dry=true)
async function handleWebhook(payload, opts = {}) {
  const replies = [];
  const businessNumbers = new Set(
    (process.env.WHATSAPP_BUSINESS_NUMBERS || "").split(",").map((x) => x.replace(/[^\d]/g, "")).filter(Boolean)
  );
  for (const entry of payload.entry || []) {
    for (const change of entry.changes || []) {
      const value = change.value || {};
      if (Array.isArray(value.statuses) && value.statuses.length) continue; // تقارير التسليم — نتجاهلها
      const phoneId = (value.metadata && value.metadata.phone_number_id) || null;
      for (const msg of value.messages || []) {
        const from = String(msg.from || "");
        diag.counters.messages_seen++;
        const base = { ts: new Date().toISOString(), from: maskPhone(from), msg_id: msg.id || null, type: msg.type, phone_number_id: phoneId, text: (msg.text && msg.text.body ? String(msg.text.body).slice(0, 120) : null) };
        if (msg.type !== "text") { // نرد على النصوص بس
          diag.counters.skipped_type++;
          diagAdd({ ...base, result: "ignored_non_text" });
          continue;
        }
        if (!from) continue;
        if (businessNumbers.has(from.replace(/[^\d]/g, ""))) { // رسائل المتجر نفسه
          diagAdd({ ...base, result: "ignored_business_number" });
          continue;
        }
        if (msg.id && alreadySeen(msg.id)) {
          diag.counters.skipped_duplicate++;
          diagAdd({ ...base, result: "duplicate_skipped" });
          replies.push({ to: from, id: msg.id, skipped: "duplicate" });
          continue;
        }
        const text = (msg.text && msg.text.body ? msg.text.body : "").trim();
        if (!text) continue;
        const r = await replyForWhatsApp(from, text);
        replies.push({ to: from, id: msg.id, text: r.text, source: r.source, handover: r.handover });
        if (opts.dry) {
          diagAdd({ ...base, reply: r.text.slice(0, 120), result: "dry_run_no_send" });
          continue;
        }
        const send = await sendWhatsApp(from, r.text);
        if (send.ok) {
          diag.counters.replies_sent++;
          markSeen(msg.id, "sent");
          diagAdd({ ...base, reply: r.text.slice(0, 120), result: "sent", send });
        } else {
          diag.counters.send_failed++;
          markSeen(msg.id, "failed");
          diagAdd({ ...base, reply: r.text.slice(0, 120), result: "send_failed", send });
        }
      }
    }
  }
  return replies;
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




  // عمليات رقم الواتساب — POST فقط، بمفتاح، وبأكشن محدد
  if (url.pathname === "/debug/phone" && req.method === "POST") {
    if (!DEBUG_KEY) return send(res, 404, "not found");
    if (url.searchParams.get("key") !== DEBUG_KEY) return send(res, 403, "forbidden");
    if (!WA.token) return send(res, 500, JSON.stringify({ error: "WHATSAPP_TOKEN not set" }), MIME[".json"]);
    const action = url.searchParams.get("action") || "";
    const wabaSel = url.searchParams.get("waba") || WA.wabaId;
    const gpost = async (path, form) => {
      const r = await fetch(`https://graph.facebook.com/${WA.version}/${path}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${WA.token}`, "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(form || {}).toString(),
        signal: AbortSignal.timeout(25000),
      });
      const text = await r.text();
      let body;
      try { body = JSON.parse(text); } catch (e) { body = text.slice(0, 500); }
      return { status: r.status, ok: r.ok, body };
    };
    const gget = async (path, params) => {
      const qs = new URLSearchParams(params || {}).toString();
      const r = await fetch(`https://graph.facebook.com/${WA.version}/${path}${qs ? "?" + qs : ""}`, {
        headers: { Authorization: `Bearer ${WA.token}` },
        signal: AbortSignal.timeout(25000),
      });
      const text = await r.text();
      let body;
      try { body = JSON.parse(text); } catch (e) { body = text.slice(0, 500); }
      return { status: r.status, ok: r.ok, body };
    };
    try {
      let out;
      if (action === "list") {
        out = await gget(`${wabaSel}/phone_numbers`, { fields: "id,display_phone_number,verified_name,status,quality_rating,platform_type,code_verification_status" });
      } else if (action === "get") {
        const id = url.searchParams.get("id") || "";
        out = await gget(id, { fields: "id,display_phone_number,verified_name,status,code_verification_status,quality_rating,platform_type,name_status" });
      } else if (action === "register") {
        const id = url.searchParams.get("id") || "";
        const pin = process.env.WHATSAPP_PIN || "";
        if (!pin) return send(res, 400, JSON.stringify({ error: "WHATSAPP_PIN not set" }), MIME[".json"]);
        out = await gpost(`${id}/register`, { messaging_product: "whatsapp", pin });
      } else if (action === "wabas") {
        const assigned = await gget("me/assigned_whatsapp_business_accounts", { fields: "id,name,account_review_status,ownership_type" });
        const biz = await gget("me/businesses", { fields: "id,name,verification_status" });
        const wabaInfo = await gget(wabaSel, { fields: "id,name,account_review_status,ownership_type,message_template_namespace,currency" });
        const bizId = (biz.body && Array.isArray(biz.body.data) && biz.body.data[0]) ? biz.body.data[0].id : null;
        let owned = null;
        if (bizId) owned = await gget(`${bizId}/owned_whatsapp_business_accounts`, { fields: "id,name,account_review_status" });
        console.log("[wa] wabas probe", assigned.status, biz.status);
        return send(res, 200, JSON.stringify({ action, assigned, businesses: biz, waba: wabaInfo, owned }, null, 2), MIME[".json"]);
      } else if (action === "add") {
        out = await gpost(`${wabaSel}/phone_numbers`, {
          cc: url.searchParams.get("cc") || "20",
          phone_number: url.searchParams.get("phone_number") || "",
          verified_name: url.searchParams.get("verified_name") || "Rajab Store",
        });
      } else if (action === "request_code") {
        const id = url.searchParams.get("id") || "";
        const method = url.searchParams.get("method") || "SMS";
        out = await gpost(`${id}/request_code`, { code_method: method, language: url.searchParams.get("language") || "ar" });
      } else if (action === "verify_code") {
        const id = url.searchParams.get("id") || "";
        out = await gpost(`${id}/verify_code`, { code: url.searchParams.get("code") || "" });
      } else {
        return send(res, 400, JSON.stringify({ error: "unknown action" }), MIME[".json"]);
      }
      console.log("[wa] phone", action, out.status, JSON.stringify(out.body).slice(0, 300));
      return send(res, 200, JSON.stringify({ action, ...out }, null, 2), MIME[".json"]);
    } catch (err) {
      return send(res, 500, JSON.stringify({ error: err.message }), MIME[".json"]);
    }
  }

  // تفعيل اشتراك التطبيق في الـWABA — POST فقط، بمفتاح، وبكلمة تأكيد. مش بيتنفذ من غير موافقة صريحة.
  if (url.pathname === "/debug/subscribe-app" && req.method === "POST") {
    if (!DEBUG_KEY) return send(res, 404, "not found");
    if (url.searchParams.get("key") !== DEBUG_KEY) return send(res, 403, "forbidden");
    if (url.searchParams.get("confirm") !== "yes") return send(res, 400, "need confirm=yes");
    if (!WA.token) return send(res, 500, JSON.stringify({ error: "WHATSAPP_TOKEN not set" }), MIME[".json"]);
    try {
      const r = await fetch(`https://graph.facebook.com/${WA.version}/${WA.wabaId}/subscribed_apps`, {
        method: "POST",
        headers: { Authorization: `Bearer ${WA.token}` },
        signal: AbortSignal.timeout(20000),
      });
      const body = await r.text();
      console.log("[wa] subscribe-app", r.status, body.slice(0, 300));
      return send(res, 200, JSON.stringify({ status: r.status, ok: r.ok, body: (() => { try { return JSON.parse(body); } catch (e) { return body.slice(0, 500); } })() }, null, 2), MIME[".json"]);
    } catch (err) {
      return send(res, 500, JSON.stringify({ error: err.message }), MIME[".json"]);
    }
  }

  if (url.pathname === "/debug/graph") {
    if (!DEBUG_KEY) return send(res, 404, "not found");
    if (url.searchParams.get("key") !== DEBUG_KEY) return send(res, 403, "forbidden");
    if (!WA.token) return send(res, 500, JSON.stringify({ error: "WHATSAPP_TOKEN not set" }), MIME[".json"]);

    const call = async (path, fields, extra) => {
      const params = new URLSearchParams();
      if (fields) params.set("fields", fields);
      for (const [k, v] of Object.entries(extra || {})) params.set(k, v);
      const qs = params.toString();
      const url2 = `https://graph.facebook.com/${WA.version}/${path}${qs ? "?" + qs : ""}`;
      try {
        const r = await fetch(url2, { headers: { Authorization: `Bearer ${WA.token}` }, signal: AbortSignal.timeout(20000) });
        const text = await r.text();
        let body;
        try { body = JSON.parse(text); } catch (e) { body = text.slice(0, 500); }
        return { call: `GET /${path}${qs ? "?" + qs : ""}`, status: r.status, ok: r.ok, body };
      } catch (err) {
        return { call: `GET /${path}`, status: 0, ok: false, body: { error: err.message } };
      }
    };

    const subscribed = await call(`${WA.wabaId}/subscribed_apps`);
    const phone = await call(WA.phoneId, "display_phone_number,verified_name,status,quality_rating,platform_type,code_verification_status");
    const wabaNumbers = await call(`${WA.wabaId}/phone_numbers`, "display_phone_number,verified_name,status,quality_rating,platform_type");
    const me = await call("me", "id,name");

    const reading = [];
    const apps = subscribed.body && Array.isArray(subscribed.body.data) ? subscribed.body.data : null;
    if (apps && apps.length === 0) {
      reading.push("WABA مش مشترك مع أي تطبيق (subscribed_apps فاضية) — يعني ميتا مش هتبعتلنا أي رسالة. الحل: POST /" + WA.wabaId + "/subscribed_apps بنفس التوكن.");
    } else if (apps && apps.length > 0) {
      reading.push("WABA مشترك مع تطبيق/تطبيقات: " + apps.map((a) => a.whatsapp_business_api_data ? (a.whatsapp_business_api_data.name || a.whatsapp_business_api_data.id) : JSON.stringify(a)).join(", "));
    } else {
      reading.push("مش قادر أقرأ subscribed_apps — شوف الرد الخام (غالبًا التوكن مالوش صلاحية whatsapp_business_management).");
    }
    if (phone.ok && phone.body) reading.push("الرقم " + (phone.body.display_phone_number || "?") + " حالته: " + (phone.body.status || "?") + " / " + (phone.body.platform_type || "?") + " / verified_name: " + (phone.body.verified_name || "?"));
    else reading.push("قراءة بيانات الرقم فشلت — شوف الرد الخام.");
    reading.push("لو أي قراءة رجعت 190 / 463 يبقى التوكن منتهي — لازم توكن جديد (والأفضل System User token بدون انتهاء).");

    return send(res, 200, JSON.stringify({
      now: new Date().toISOString(),
      waba_id: WA.wabaId,
      phone_number_id: WA.phoneId,
      reading,
      raw: { subscribed_apps: subscribed, phone_number: phone, waba_phone_numbers: wabaNumbers, me },
    }, null, 2), MIME[".json"]);
  }

  if (url.pathname === "/debug/last") {
    if (!DEBUG_KEY) return send(res, 404, "not found");
    if (url.searchParams.get("key") !== DEBUG_KEY) return send(res, 403, "forbidden");
    const facts = (() => { try { return loadFacts(); } catch (e) { return {}; } })();
    return send(res, 200, JSON.stringify({
      now: new Date().toISOString(),
      config: {
        whatsapp_token: WA.token ? "set" : "MISSING",
        whatsapp_token_fingerprint: WA.token ? crypto.createHash("sha256").update(WA.token).digest("hex").slice(0, 12) : null,
        whatsapp_token_length: WA.token ? WA.token.length : 0,
        phone_number_id: WA.phoneId || "MISSING",
        verify_token: WA.verifyToken ? "set" : "MISSING",
        app_secret: WA.appSecret ? "set" : "MISSING (التوقيع مش بيتحقق)",
        dry_run: WA.dryRun,
        graph_version: WA.version,
        ai_model: process.env.GEMINI_API_KEY ? MODELS[0] : (process.env.GROQ_API_KEY ? GROQ_MODEL : "rules-only"),
        products_loaded: allProducts(facts).length,
      },
      counters: diag.counters,
      last_20: diag.hits,
    }, null, 2), MIME[".json"]);
  }

  if (url.pathname === "/webhook" && req.method === "GET") {
    const mode = url.searchParams.get("hub.mode");
    const token = url.searchParams.get("hub.verify_token");
    const challenge = url.searchParams.get("hub.challenge");
    if (mode === "subscribe" && WA.verifyToken && token === WA.verifyToken) {
      console.log("[wa] webhook verified");
      return send(res, 200, challenge || "", "text/plain; charset=utf-8");
    }
    console.log("[wa] webhook verification failed");
    return send(res, 403, "forbidden");
  }

  if (url.pathname === "/webhook" && req.method === "POST") {
    let raw = "";
    req.on("data", (c) => {
      raw += c;
      if (raw.length > 200000) req.destroy();
    });
    req.on("end", async () => {
      const sig = verifySignature(raw, req.headers["x-hub-signature-256"]);
      if (sig === false) {
        console.error("[wa] bad signature");
        return send(res, 401, "bad signature");
      }
      if (sig === "no-secret") console.log("[wa] META_APP_SECRET not set - signature not verified");
      let payload;
      try {
        payload = JSON.parse(raw || "{}");
      } catch (e) {
        return send(res, 400, "bad json");
      }
      const dry = url.searchParams.get("dry") === "1" || req.headers["x-dry-run"] === "1";
      diag.counters.webhook_posts++;
      diag.counters.last_signature = sig === true ? "verified" : sig === "no-secret" ? "not_configured" : "bad";
      diag.counters.last_hit_at = new Date().toISOString();

      if (dry) {
        // اختبار: نرجّع الردود في نفس الرد بدون إرسال
        try {
          const replies = await handleWebhook(payload, { dry: true });
          return send(res, 200, JSON.stringify({ ok: true, replies }), MIME[".json"]);
        } catch (err) {
          console.error("[wa] webhook dry error", err.message);
          return send(res, 200, JSON.stringify({ ok: false, error: err.message }), MIME[".json"]);
        }
      }

      // ميتا لازم تاخد 200 بسرعة — نرد فورًا ونتعامل مع الرسالة بعدها
      send(res, 200, JSON.stringify({ ok: true }), MIME[".json"]);
      handleWebhook(payload, { dry: false }).catch((err) => {
        console.error("[wa] webhook error", err.message);
        diagAdd({ ts: new Date().toISOString(), result: "handler_error", error: err.message });
      });
    });
    return;
  }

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
  console.log(`whatsapp: ${WA.token ? "token set" : "no token"} | phoneId: ${WA.phoneId || "-"} | verifyToken: ${WA.verifyToken ? "set" : "missing"} | appSecret: ${WA.appSecret ? "set" : "missing"}${WA.dryRun ? " | DRY RUN" : ""}`);
  console.log(`listening on ${PORT} | ${process.env.GEMINI_API_KEY ? "gemini:" + MODELS[0] : process.env.GROQ_API_KEY ? "groq:" + GROQ_MODEL : "rules-only (no AI key)"}`);
});

module.exports = { handleChat, ungroundedNumbers, ruleAnswer, numbersIn, handleWebhook, verifySignature };
