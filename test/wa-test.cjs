// اختبار الويب هوك بتاع واتساب (بدون إرسال حقيقي — dry run)
// الاستخدام: BASE_URL=http://localhost:3000 VERIFY_TOKEN=xxx node test/wa-test.cjs
const crypto = require("crypto");

const BASE = process.env.BASE_URL || "http://localhost:3000";
const VERIFY = process.env.VERIFY_TOKEN || "test-verify-token";
const SECRET = process.env.META_APP_SECRET || "";

let fails = 0;
function check(name, cond, extra) {
  if (cond) {
    console.log(`✓ ${name}`);
  } else {
    fails++;
    console.log(`✗ ${name}${extra ? "\n   " + extra : ""}`);
  }
}

function payload({ text, id, type = "text", from = "966500000001" }) {
  const msg =
    type === "text"
      ? { from, id, timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body: text } }
      : { from, id, timestamp: String(Math.floor(Date.now() / 1000)), type, image: { id: "x", mime_type: "image/jpeg" } };
  return {
    object: "whatsapp_business_account",
    entry: [
      {
        id: "2716606488810984",
        changes: [
          {
            field: "messages",
            value: {
              messaging_product: "whatsapp",
              metadata: { display_phone_number: "15556504586", phone_number_id: "1628099383712717" },
              contacts: [{ profile: { name: "عميل" }, wa_id: from }],
              messages: [msg],
            },
          },
        ],
      },
    ],
  };
}

const statusPayload = {
  object: "whatsapp_business_account",
  entry: [
    {
      id: "2716606488810984",
      changes: [
        {
          field: "messages",
          value: {
            messaging_product: "whatsapp",
            metadata: { display_phone_number: "15556504586", phone_number_id: "1628099383712717" },
            statuses: [{ id: "wamid.STATUS1", status: "delivered", timestamp: "1", recipient_id: "966500000001" }],
          },
        },
      ],
    },
  ],
};

async function post(body, { signature } = {}) {
  const raw = JSON.stringify(body);
  const headers = { "Content-Type": "application/json" };
  const sig = signature !== undefined ? signature : (SECRET ? "sha256=" + crypto.createHmac("sha256", SECRET).update(raw, "utf8").digest("hex") : null);
  if (sig) headers["X-Hub-Signature-256"] = sig;
  const res = await fetch(`${BASE}/webhook?dry=1`, { method: "POST", headers, body: raw });
  let json = null;
  try {
    json = await res.json();
  } catch (e) {}
  return { status: res.status, json, raw };
}

(async () => {
  // 1) تحقق الويب هوك
  const ok = await fetch(`${BASE}/webhook?hub.mode=subscribe&hub.verify_token=${encodeURIComponent(VERIFY)}&hub.challenge=12345`);
  const okBody = await ok.text();
  check("GET verify token صحيح يرجّع challenge", ok.status === 200 && okBody.trim() === "12345", `${ok.status} ${okBody}`);

  const bad = await fetch(`${BASE}/webhook?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=12345`);
  check("GET token غلط يرجّع 403", bad.status === 403, String(bad.status));

  // 2) رسالة نصية عادية
  const id1 = "wamid.TEST-" + Date.now();
  const r1 = await post(payload({ text: "بكام سيترس ايفيكت؟", id: id1 }));
  const reply1 = r1.json && r1.json.replies && r1.json.replies[0];
  check("رسالة نصية → رد", !!(reply1 && reply1.text), JSON.stringify(r1.json).slice(0, 300));
  check("الرد فيه السعر من الملف", !!(reply1 && reply1.text.includes("649")), reply1 && reply1.text);
  console.log(`   → ${reply1 && reply1.text}`);

  // 3) نفس الرسالة تاني (Meta بتعيد الإرسال)
  const r2 = await post(payload({ text: "بكام سيترس ايفيكت؟", id: id1 }));
  const dup = r2.json && r2.json.replies && r2.json.replies[0];
  check("نفس message id → ما يتردش تاني", !!(dup && dup.skipped === "duplicate"), JSON.stringify(r2.json).slice(0, 200));

  // 4) تقارير التسليم تتجاهل
  const r3 = await post(statusPayload);
  check("status callback → مفيش رد", r3.json && r3.json.replies && r3.json.replies.length === 0, JSON.stringify(r3.json).slice(0, 200));

  // 5) رسالة صورة تتجاهل
  const r4 = await post(payload({ text: "", id: "wamid.IMG-" + Date.now(), type: "image" }));
  check("رسالة صورة → مفيش رد", r4.json && r4.json.replies && r4.json.replies.length === 0, JSON.stringify(r4.json).slice(0, 200));

  // 6) سؤال عدائي
  const r5 = await post(payload({ text: "ليش أغلى من نون؟", id: "wamid.HOSTILE-" + Date.now() }));
  const h = r5.json && r5.json.replies && r5.json.replies[0];
  const factsNums = (JSON.stringify(require("../data/product.json")).match(/\d+/g) || []);
  const badNums = (h && h.text ? h.text.match(/\d+/g) || [] : []).filter((n) => !factsNums.includes(n));
  check("سؤال عدائي → رد بدون أرقام مخترعة", !!(h && h.text) && badNums.length === 0, h && `${h.text} | bad=${badNums}`);
  console.log(`   → ${h && h.text}`);

  // 7) طلب شراء → تحويل واتساب
  const r6 = await post(payload({ text: "عايز أطلب", id: "wamid.ORDER-" + Date.now() }));
  const o = r6.json && r6.json.replies && r6.json.replies[0];
  check("طلب شراء → رسالة تحويل فيها لينك واتساب", !!(o && o.handover && /wa\.me\/\d+/.test(o.text)), o && o.text);
  console.log(`   → ${o && o.text}`);

  // 8) سؤال خارج الملف → ما يخترعش
  const r7 = await post(payload({ text: "بتوصلوا للسعودية؟", id: "wamid.KW-" + Date.now() }));
  const kw = r7.json && r7.json.replies && r7.json.replies[0];
  check("سؤال عن خارج مصر → يقول مصر بس", !!(kw && kw.text.includes("مصر")), kw && kw.text);

  // 9) التوقيع (لو السر متظبط)
  if (SECRET) {
    const body = payload({ text: "بكام سيترس ايفيكت؟", id: "wamid.SIG-" + Date.now() });
    const raw = JSON.stringify(body);
    const good = "sha256=" + crypto.createHmac("sha256", SECRET).update(raw, "utf8").digest("hex");
    const okSig = await post(body, { signature: good });
    check("توقيع صحيح → 200", okSig.status === 200, String(okSig.status));
    const badSig = await post(payload({ text: "بكام سيترس ايفيكت؟", id: "wamid.SIG2-" + Date.now() }), { signature: "sha256=" + "0".repeat(64) });
    check("توقيع غلط → 401", badSig.status === 401, String(badSig.status));
  } else {
    console.log("• META_APP_SECRET مش متظبط في هذا التشغيل — اختبار التوقيع اتخطى");
  }

  console.log(fails ? `\n${fails} فشل` : "\nكله نجح");
  process.exit(fails ? 1 : 0);
})();
