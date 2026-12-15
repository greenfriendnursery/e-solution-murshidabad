# E solution.in — পশ্চিমবঙ্গের ২১ জেলার টেন্ডার (PWA)

পশ্চিমবঙ্গের ২১ জেলার ব্লক, পৌরসভা ও দপ্তরভিত্তিক সরকারি টেন্ডারের তথ্য এক জায়গায় দেখানোর সাবস্ক্রিপশন-ভিত্তিক অ্যাপ।
ফোনে ইনস্টলযোগ্য (PWA), বাংলা ভাষা, সাবস্ক্রাইব করা মেম্বার ও অ্যাডমিন ছাড়া টেন্ডার তালিকা দেখা যায় না।

> E solution.in একটি বেসরকারি তথ্যসেবা — সরকারি অ্যাপ নয়। টেন্ডারের চূড়ান্ত তথ্যের জন্য সর্বদা
> [wbtenders.gov.in](https://wbtenders.gov.in/) ও [tenders.wb.gov.in](https://tenders.wb.gov.in/) দেখুন।

## ফিচার
- 🔐 ইমেইল + পাসওয়ার্ড লগইন/রেজিস্ট্রেশন (Supabase Auth)
- 💳 সাবস্ক্রিপশন গেট: সক্রিয় প্ল্যান (বা অ্যাডমিন) ছাড়া টেন্ডার তালিকা লুকানো
- 🧾 সাবস্ক্রিপশন প্ল্যান (মাসিক / ৩ মাস / বার্ষিক) — দাম, মেয়াদ, সুবিধা অ্যাডমিন থেকে এডিটযোগ্য
- 📲 UPI পেমেন্ট + UTR / Transaction ID + স্ক্রিনশট (ঐচ্ছিক) জমা → অ্যাডমিন যাচাই → অনুমোদনে সাবস্ক্রিপশন সক্রিয়
- 🛠️ অ্যাডমিন প্যানেল (`/admin.html`): পেন্ডিং পেমেন্ট অনুমোদন/বাতিল, স্ক্রিনশট দেখা, কাস্টমার সাবস্ক্রিপশন সক্রিয়/বাড়ানো/স্থগিত/মেয়াদ শেষ, প্ল্যান ও UPI সেটিংস
- 🔎 ২১ জেলার টেন্ডার সার্চ, জেলা/ধরন/এলাকা ফিল্টার, শেষ তারিখ অনুযায়ী সাজানো
- 🔖 টেন্ডার সেভ ও শেয়ার, বিস্তারিত + অফিসিয়াল লিংক
- 🤖 সরকারি পোর্টাল থেকে স্বয়ংক্রিয় টেন্ডার সংগ্রহ (GitHub Actions ও লোকাল টাস্ক)
- 📱 PWA: ফোনে "Add to Home screen"

## কী কী ফাইল
| ফাইল | কাজ |
|---|---|
| `index.html`, `app.js`, `styles.css` | মেম্বার অ্যাপ + লগইন গেট + পেফল + সাবস্ক্রিপশন পেজ |
| `cloud.js` | Supabase Auth / REST / Storage ক্লায়েন্ট (কোনো বাইরের SDK ছাড়া) |
| `supabase-config.js` | পাবলিক Supabase URL + **anon/publishable key** (ব্রাউজারে যায়) |
| `admin.html`, `admin.js` | অ্যাডমিন প্যানেল |
| `supabase/schema.sql` | টেবিল, RLS, RPC, স্টোরেজ বাকেট, ডিফল্ট প্ল্যান ও সেটিংস — Supabase-এ একবার চালাতে হয় |
| `scripts/fetch-auto.ps1` | পোর্টাল ফিড থেকে টেন্ডার সংগ্রহ |
| `scripts/sync-supabase.ps1` | `-Pull` / `-Push`: Supabase-এর `tenders` টেবিলের সাথে সিঙ্ক |
| `scripts/run-local.ps1` | এই পিসি থেকে সংগ্রহ + Supabase সিঙ্ক / GitHub পুশ |
| `.github/workflows/auto-tenders.yml` | প্রতি ৫ মিনিটে অটো সংগ্রহ |

## Supabase সেটআপ (একবার, ফ্রি)
1. [supabase.com](https://supabase.com) এ ফ্রি প্রজেক্ট খুলুন।
2. **SQL Editor** → নতুন query-তে `supabase/schema.sql`-এর পুরো লেখা পেস্ট করে **Run** করুন।
   এতে টেবিল, RLS, ফাংশন, প্রাইভেট `payment-screenshots` বাকেট, ৩টি ডিফল্ট প্ল্যান ও সেটিংস তৈরি হবে।
3. **Project Settings → API** থেকে নিন:
   - Project URL
   - `anon` / publishable key
   - `service_role` key (**গোপন** — শুধু GitHub Secrets বা লোকাল ফাইলে)
4. `supabase-config.js`-এ URL ও anon key বসান:
   ```js
   window.ES_SUPABASE = { url: "https://xxxx.supabase.co", anonKey: "eyJ..." };
   ```
   `service_role` key কখনো `supabase-config.js` বা ব্রাউজারের কোনো ফাইলে দেবেন না।
5. **Authentication → Providers → Email**: চাইলে "Confirm email" বন্ধ করুন (নাহলে সাইনআপের পর ইমেইল যাচাই করতে হবে)। বন্ধ না করলে অ্যাপে যাচাইয়ের নির্দেশনা দেখাবে।
6. সাইটে (বা লোকালি) `index.html` খুলে নিজের অ্যাকাউন্ট রেজিস্টার করুন।
7. নিজেকে অ্যাডমিন বানান — SQL Editor-এ চালান:
   ```sql
   update public.profiles
   set role = 'admin', subscription_status = 'active'
   where email = 'আপনার-ইমেইল@example.com';
   ```
   এরপর `/admin.html`-এ ওই ইমেইল/পাসওয়ার্ড দিয়ে লগইন করুন। **⚙️ প্ল্যান ও UPI সেটিংস**-এ নিজের আসল UPI ID বসিয়ে সেভ করুন।

### অটো-আপডেটে Supabase চালু করা
দুটোর যেকোনো একটি করুন (একই URL ও service_role key):

- **GitHub Secrets** (repo → Settings → Secrets and variables → Actions):
  - `SUPABASE_URL`
  - `SUPABASE_SERVICE_ROLE_KEY`
- **অথবা লোকাল ফাইল** (কখনো commit করবেন না): `scripts/supabase.local.json`
  ```json
  { "url": "https://xxxx.supabase.co", "serviceRoleKey": "eyJ..." }
  ```

সেট করা থাকলে প্রতি রানে: Supabase থেকে আগের অটো টেন্ডার Pull → নতুন টেন্ডার/তারিখ বাড়ানো মেলানো → Supabase-এ Push।
পাবলিক `auto-tenders.json` ও `tenders.json` `[]` (খালি) রাখা হয়, যাতে টেন্ডার বিনা সাবস্ক্রিপশনে ফাঁস না হয়।
সেট না থাকলে পুরনো নিয়মে শুধু `auto-tenders.json` পাবলিক ফাইলে যায় — তখন সাইটে আসল গেট চালু থাকলেও ফাইলটি পাবলিক থেকে যেতে পারে, তাই সেটআপ করা জরুরি।

## লোকালি চালানো
প্রজেক্ট ফোল্ডারে যেকোনো স্ট্যাটিক সার্ভার চালান:
```powershell
python -m http.server 8080
```
তারপর ব্রাউজারে `http://localhost:8080` (PWA ইনস্টলের জন্য HTTPS বা localhost লাগে)।

## স্বয়ংক্রিয় টেন্ডার আপডেট
দুটি সরকারি পোর্টালের পাবলিক "সর্বশেষ টেন্ডার" ফিড পড়া হয় — `wbtenders.gov.in` এবং `tenders.wb.gov.in` (ক্যাপচা/লগইন ছাড়া)।
- প্রতি ৫ মিনিটে GitHub Actions, আর এই পিসি থেকে ১৫ মিনিটে `scripts/run-local.ps1` (Task Scheduler-এ নাম **“E solution auto tenders”**)
- জেলার নাম/ব্লক/পৌরসভা মিললে টেন্ডার নেওয়া হয়; ধরন (ব্লক/পৌরসভা/দপ্তর) রেফ ও শিরোনাম দেখে অনুমান হয়
- Corrigendum-এ তারিখ বাড়লে অটো টেন্ডারের শেষ তারিখও বাড়ে; শেষ তারিখ পেরোনো টেন্ডার নিজে থেকেই বাদ পড়ে
- লোকাল রানার লগ: `scripts/auto-log.txt`

```powershell
schtasks /Query /TN "E solution auto tenders"   # চালু আছে কি না
schtasks /Run   /TN "E solution auto tenders"   # সাথে সাথে একবার চালান
```

### সীমাবদ্ধতা
- পোর্টালের পাবলিক ফিডে প্রতিবার শেষ ১০টি টেন্ডার থাকে — ২১ জেলার সব টেন্ডার সবসময় আসে না।
- `tenders.wb.gov.in` GitHub সার্ভার থেকে পৌঁছানো যায় না (লোকাল রানার দিয়ে পড়া হয়)।
- অটো টেন্ডারে দপ্তর/মূল্য থাকে না; অ্যাপে পোর্টালে গিয়ে দেখার লিংক দেওয়া থাকে।
- পোর্টালে লগইন অটোমেশন, ক্যাপচা বাইপাস বা ডিজিটাল সিগনেচার কিছুই করা হয় না।

## ডেমো ডেটা
`data.js`-এ ৯টি নমুনা টেন্ডার আছে (`demo: true`)। Supabase-এ কোনো আসল টেন্ডার না থাকলে (অথবা লোড না হলে) সক্রিয় সাবস্ক্রাইবারকে এগুলো "ডেমো মোড" ব্যানারসহ দেখানো হয়।

## সিকিউরিটি
- সব টেবিলে RLS চালু; `tenders` SELECT শুধু সক্রিয় সাবস্ক্রাইবার ও অ্যাডমিনের জন্য (`is_active_subscriber()`), লেখা শুধু `service_role`/RPC দিয়ে।
- পেমেন্ট অনুমোদন, সাবস্ক্রিপশন বদল, প্ল্যান/সেটিংস এডিট — সব security-definer RPC, ভেতরে `is_admin()` চেক।
- স্ক্রিনশট প্রাইভেট বাকেটে ব্যবহারকারী নিজের ফোল্ডারে আপলোড করে; দেখা যায় শুধু নিজে বা অ্যাডমিন (signed URL)।
- `scripts/supabase.local.json` ও `service_role` key কখনো git-এ commit করবেন না।
- `.ps1` ফাইলগুলো ASCII-only রাখবেন (Windows PowerShell 5.1 এ ANSI হিসেবে পড়ে)।

## রোডম্যাপ
1. ✅ PWA + ২১ জেলার কাঠামো
2. ✅ স্বয়ংক্রিয় টেন্ডার আপডেট (পাবলিক ফিড)
3. ✅ Supabase ব্যাকএন্ড + সাবস্ক্রিপশন + অ্যাডমিন প্যানেল
4. ⏳ WhatsApp/Telegram অ্যালার্ট (নতুন টেন্ডারের নোটিফিকেশন)
