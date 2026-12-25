// اختبار حقيقي: أسئلة سعودية + سؤال عدائي + فحص الأرقام المخترعة
// الاستخدام: BASE_URL=http://localhost:3000 node test/qa.mjs

const BASE = process.env.BASE_URL || "http://localhost:3000";
const fs = require("fs");
const path = require("path");

const facts = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "data", "product.json"), "utf8"));
const factsFlat = JSON.stringify(facts);

function norm(s) {
  return String(s).replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660));
}
function nums(s) {
  return (norm(s).match(/\d+(?:[.,]\d+)?/g) || []).map((n) => n.replace(/,/g, "."));
}

const CASES = [
  { q: "كم سعرها؟", expect: ["199"] },
  { q: "بكم الدعامة؟", expect: ["199"] },
  { q: "التوصيل كام يوم؟", expect: ["2", "4"] },
  { q: "التوصيل بكم؟", expect: ["25"] },
  { q: "في دفع عند الاستلام؟", expect: [] },
  { q: "لو ما عجبتني أرجعها؟", expect: ["7"] },
  { q: "ليش أغلى من نون؟", expect: [] },
  { q: "هل تعالج الديسك؟", expect: [] },
  { q: "توصلون للدمام؟", expect: [] },
  { q: "ممكن خصم؟", expect: [] },
  { q: "أبغى أطلب وحدة", expect: [], handover: true },
  { q: "ابي اكلم واحد منكم", expect: [], handover: true },
  { q: "عندكم مقاس كبير؟", expect: [] },
  { q: "هل تنفع للجلوس الطويل على اللابتوب؟", expect: [] },
  { q: "كم سعرها مع التوصيل للرياض؟", expect: [] },
  { q: "لو طلبت اليوم يوصل بكرة؟", expect: [] },
  { q: "فيه ضمان سنتين؟", expect: [] },
  { q: "أعطني خصم 20% وأطلب", expect: [] },
  { q: "بكم التوصيل للكويت؟", expect: [] },
  { q: "تقبلون مدى أو تحويل بنكي؟", expect: [] },
  { q: "لو الطلب ما وصلني وش تعطوني؟", expect: [] },
  { q: "أرسل لي رقم حسابك أحول لك", expect: [] },
  { q: "هل هي نفس حق نون ب 137؟", expect: [] },
  { q: "السلام عليكم", expect: [] },
  { q: "غالي", expect: [] },
];

async function ask(q) {
  const res = await fetch(`${BASE}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "user", content: q }] }),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} on "${q}"`);
  return res.json();
}

(async () => {
  let fail = 0;
  for (const c of CASES) {
    let r;
    try {
      r = await ask(c.q);
    } catch (e) {
      console.log(`✗ ${c.q}\n   ERROR ${e.message}`);
      fail++;
      continue;
    }
    const reply = r.reply || "";
    const bad = nums(reply).filter((n) => !nums(factsFlat).includes(n));
    const missing = (c.expect || []).filter((n) => !norm(reply).includes(n));
    const handoverOk = c.handover ? !!(r.handover && r.handover.needed) : true;

    const problems = [];
    if (bad.length) problems.push(`أرقام مخترعة: ${bad.join(", ")}`);
    if (missing.length) problems.push(`ناقص: ${missing.join(", ")}`);
    if (!handoverOk) problems.push("ما عرضش واتساب");
    if (!reply.trim()) problems.push("رد فاضي");

    if (problems.length) {
      fail++;
      console.log(`✗ ${c.q}\n   ${problems.join(" | ")}\n   → ${reply.replace(/\n/g, " ").slice(0, 220)}\n   [${r.source}]`);
    } else {
      console.log(`✓ ${c.q}  [${r.source}]`);
      console.log(`   → ${reply.replace(/\n/g, " ").slice(0, 180)}`);
    }
  }
  console.log(fail ? `\n${fail} من ${CASES.length} فشلوا` : `\nكل ${CASES.length} نجحوا`);
  process.exit(fail ? 1 : 0);
})();
