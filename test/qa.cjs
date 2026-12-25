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
  { q: "بكام سيترس ايفيكت؟", expect: ["649"] },
  { q: "بكام العطور؟", expect: ["649", "629", "1199"] },
  { q: "الشحن كام للقاهرة؟", expect: ["60"] },
  { q: "الشحن للمنصورة كام؟", expect: ["75"] },
  { q: "الدفع إزاي؟", expect: ["فودافون"] },
  { q: "فيه دفع عند الاستلام؟", expect: [] },
  { q: "الاستبدال إزاي؟", expect: ["24"] },
  { q: "هل عطر سيترس أصلي؟", expect: [] },
  { q: "هل ده أصلي ولا تقليد؟", expect: [] },
  { q: "الشحن كام يوم؟", expect: [] },
  { q: "بتوصلوا للسعودية؟", expect: ["مصر"] },
  { q: "ريحة اوشن بريز عاملة ازاي؟", expect: ["629"] },
  { q: "عندكم حاجة للشعر؟", expect: [] },
  { q: "غالي", expect: [] },
  { q: "عايز أطلب", expect: [], handover: true },
  { q: "عايز أكلم حد منكم", expect: [], handover: true },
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
