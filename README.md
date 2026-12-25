# شات خدمة العملاء — يرد فوري

شات بسيط يفتحه العميل من لينك، يسأل عن المنتج، وياخد رد فوري بالعربي. ولما يبي يطلب أو السؤال أكبر من البوت، يتحول على واتساب المتجر ومعاه ملخص المحادثة.

## أهم حاجة: ملف البيانات

كل الحقائق في ملف واحد:

```
data/product.json
```

فيه: اسم المنتج، السعر، المقاسات، التوصيل، الدفع عند الاستلام، الاسترجاع، والردود الجاهزة على الاعتراضات (زي "ليش أغلى من نون؟").

**البوت ما يقدر يقول أي معلومة مش مكتوبة في الملف.** ولو حاول يقول رقم مش موجود في الملف، النظام يرفض الرد ويعيده، ولو كرر يرجع لرد آمن ويحوّل على الواتساب. يعني ما فيه سعر ولا مدة توصيل ولا سياسة استرجاع مخترعة.

### كيف تغيّر المنتج أو السعر

1. افتح `data/product.json` من صفحة الريبو على GitHub.
2. اضغط القلم (Edit).
3. غيّر القيم: `product.name`, `product.price`, `delivery.ksa_days`, `delivery.ksa_cost`, `store.whatsapp` … إلخ.
4. اضغط **Commit changes**، وبعدها افتح Render → الخدمة → **Manual Deploy** → **Deploy latest commit**. (الريبو عام، فـ Render ما بيعيدش النشر لوحده على كل تعديل.)
5. غيّر `"_demo": true` إلى `"_demo": false` عشان تختفي رسالة "نسخة تجريبية".

أهم الحقول:

| الحقل | المعنى |
| --- | --- |
| `store.whatsapp` | رقم واتساب المتجر بصيغة دولية، مثال `+9665XXXXXXXX` |
| `store.currency` | العملة، الافتراضي `ر.س` |
| `product.price` | سعر البيع النهائي |
| `product.variants` | لو فيه أكتر من شكل/سعر، كل واحد بسعره |
| `delivery.ksa_days` | مدة التوصيل بالكلام اللي تقوله للعميل |
| `delivery.ksa_cost` | تكلفة التوصيل، و`0` معناها مجاني |
| `delivery.cod` | `true` لو فيه دفع عند الاستلام |
| `returns.days` | مدة الاسترجاع |
| `objections` | ردود جاهزة على أسئلة المقارنة والاعتراضات |

## التشغيل محلياً

```bash
node server.js
# افتح http://localhost:3000
```

## مفاتيح الذكاء الاصطناعي (مجانية)

النظام بيشتغل بمفتاح واحد من الاتنين، ولو مفيش مفتاح خالص يشتغل بالردود الجاهزة من الملف فقط (سعر، توصيل، دفع، استرجاع) — مش هيقف.

| المتغير | من فين |
| --- | --- |
| `GEMINI_API_KEY` | https://aistudio.google.com/apikey (مجاني) |
| `GROQ_API_KEY` | https://console.groq.com/keys (مجاني) |

اختياري: `GEMINI_MODEL` (الافتراضي `gemini-2.5-flash`) أو `GROQ_MODEL`.

## النشر على Render (مجاني)

- نوع الخدمة: **Web Service**
- Build: `npm install` (مفيش أي مكتبات، فبيسرع)
- Start: `node server.js`
- Instance: **Free**
- Environment: `GEMINI_API_KEY`

## واتساب (Cloud API)

نفس البوت بيرد على واتساب كمان، بنفس الملف ونفس فحص الأرقام.

- رابط الويب هوك: `https://mutjar-chat-frhh.onrender.com/webhook`
- `GET /webhook` بيرد على تحقق ميتا، و`POST /webhook` بياخد الرسائل.

### متغيرات البيئة على Render

| المتغير | إجباري؟ | المعنى |
| --- | --- | --- |
| `WHATSAPP_TOKEN` | أيوه | توكن واتساب (من ميتا) |
| `WHATSAPP_PHONE_NUMBER_ID` | أيوه | Phone Number ID |
| `WHATSAPP_VERIFY_TOKEN` | أيوه | نفس الكلمة اللي تحطها في خانة Verify token في ميتا |
| `META_APP_SECRET` | مستحسن | سر التطبيق من App settings → Basic، عشان يتم التحقق من توقيع كل رسالة |
| `GRAPH_VERSION` | لا | افتراضي `v23.0` |
| `WHATSAPP_HUMAN_NUMBER` | لا | رقم المسؤول اللي بيتم التحويل عليه (افتراضي: `store.whatsapp` في ملف البيانات) |
| `WHATSAPP_DRY_RUN` | لا | `1` = يجهّز الرد ويكتبه في اللوج بدون ما يرسل |

### إعداد ميتا (مرة واحدة)

1. Meta for Developers → التطبيق → WhatsApp → Configuration → Webhook → Edit.
2. Callback URL: `https://mutjar-chat-frhh.onrender.com/webhook`.
3. Verify token: نفس قيمة `WHATSAPP_VERIFY_TOKEN`.
4. اضغط **Verify and save**.
5. في نفس الصفحة، تحت Webhook fields، اضغط **Manage** واشترك في `messages`.

### السلوك

- يرد على الرسائل النصية بس، ويتجاهل تقارير التسليم (statuses) والصور والصوت.
- بيمنع التكرار: نفس message id ما يتردش عليه مرتين لو ميتا أعادت الإرسال.
- ما يردش على رسائل رقم المتجر نفسه (`WHATSAPP_BUSINESS_NUMBERS` اختياري).
- كل رقم عميل له ذاكرة محادثة 45 دقيقة، عشان يفتكر إنه سأل عن السعر قبل كده.
- لو ما عرفش يرد أو العميل عايز يطلب، يبعت نص التحويل مع لينك واتساب للمسؤول.

### اختبار

```bash
WHATSAPP_VERIFY_TOKEN=test WHATSAPP_DRY_RUN=1 node server.js
BASE_URL=http://localhost:3000 VERIFY_TOKEN=test node test/wa-test.cjs
```

أو على السيرفر الشغال بدون إرسال حقيقي: `POST /webhook?dry=1` بنفس الـ payload بيرجّع الردود في الـ JSON.

## منع النوم (keep-alive)

`.github/workflows/keepalive.yml` بيضرب `/healthz` كل 10 دقايق عشان الخدمة المجانية ما تنامش في نص محادثة. `SITE_URL` في الملف مضبوط على `https://mutjar-chat-frhh.onrender.com` — غيّره لو غيّرت اسم الخدمة.

## الاختبار

```bash
BASE_URL=http://localhost:3000 node test/qa.cjs
```

بيجرب أسئلة سعودية حقيقية، ويتأكد إن كل رقم في الرد موجود في ملف البيانات، وإن طلب الشراء بيطلّع زر واتساب.
