// Arto Hikmat Medical Complex — scheduled jobs for the Firebase Blaze plan.
// They only run when the owner switches on «خادم Firebase» in the management app
// (config/app.paid.server.on). Until then the phones send these reports themselves.
// Deploy: firebase deploy --only functions   (from the root of the complex repository)

const { onSchedule } = require("firebase-functions/v2/scheduler");
const admin = require("firebase-admin");
admin.initializeApp();
const db = admin.firestore();
const TZ = "Asia/Baghdad";

const ymd = (d) => d.toLocaleDateString("en-CA", { timeZone: TZ });
const daysTo = (d) => Math.round((new Date(d + "T00:00:00+03:00").getTime() - new Date(ymd(new Date()) + "T00:00:00+03:00").getTime()) / 864e5);
const debtOf = (v) => Math.max(0, (+v.amount || 0) - (+v.paid || 0));

async function config() {
  const s = await db.doc("config/app").get();
  const c = s.exists ? s.data() : {};
  return { c, on: !!(c.paid && c.paid.server && c.paid.server.on) };
}

async function ntfy(topic, title, message, priority = 3, tag = "bar_chart") {
  if (!topic) return;
  await fetch("https://ntfy.sh/", { method: "POST", body: JSON.stringify({ topic, title, message, priority, tags: [tag] }) });
}

// Lock so a day's report goes out once, even if a phone also tries.
async function lockDay(day) {
  const ref = db.doc("m_daily/" + day);
  return db.runTransaction(async (tx) => {
    const s = await tx.get(ref);
    if (s.exists) return false;
    tx.set(ref, { day, ms: Date.now(), by: "server" });
    return true;
  });
}

// 8:00 every morning: yesterday's summary to the owner and Manar, and each department's stock to its managers.
exports.dailyReport = onSchedule({ schedule: "0 8 * * *", timeZone: TZ }, async () => {
  const { c, on } = await config();
  if (!on) return;
  const day = ymd(new Date(Date.now() - 864e5));
  if (!(await lockDay(day))) return;
  const t0 = new Date(day + "T00:00:00+03:00").getTime(), t1 = t0 + 864e5;
  const [vis, pats, req, att, mat, mr, staff] = await Promise.all([
    db.collection("visits").where("date", "==", day).get(),
    db.collection("patients").where("createdDate", "==", day).get(),
    db.collection("requests").where("createdMs", ">=", t0).where("createdMs", "<", t1).get(),
    db.collection("attendance").where("date", "==", day).get(),
    db.collection("m_mat").get(),
    db.collection("m_matreq").where("status", "==", "new").get(),
    db.doc("staffcfg/list").get(),
  ]);
  const mats = mat.docs.map((d) => d.data());
  const low = mats.filter((x) => (+x.minQty || 0) > 0 && (+x.qty || 0) <= (+x.minQty || 0));
  const exp = mats.filter((x) => x.expiry && daysTo(x.expiry) <= 30);
  const reqs = req.docs.map((d) => d.data());
  const present = new Set(att.docs.map((d) => d.data()).filter((a) => a.type === "in").map((a) => a.email)).size;
  const list = (staff.exists && staff.data().list) || [];
  const text = [
    `🧑‍⚕️ زيارات بالمجمع: ${vis.size}`,
    `🆕 مرضى جدد: ${pats.size}`,
    `🏠 طلبات من تطبيق المرضى: ${reqs.length} (خلصت ${reqs.filter((r) => r.status === "done").length})`,
    `🕘 الحضور: ${present} من ${list.length} موظف`,
    `📦 الجرد: ${low.length} ناقصة · ${exp.length} تنتهي خلال شهر`,
    mr.size ? `📝 طلبات مواد تنتظر موافقتك: ${mr.size}` : "",
    "",
    "المبالغ بتطبيق الإدارة ← الرئيسية (اختار تاريخ " + day + ")",
  ].filter((x) => x !== "").join("\n");
  await ntfy(c.ntfyStaff, "📊 تقرير يوم " + day, text);
  await ntfy(c.ntfyViewer, "📊 تقرير يوم " + day, text);
  // each department's managers (with the materials permission) get their own stock summary
  const perms = await db.doc("staffcfg/perms").get();
  const map = (perms.exists && perms.data().map) || {};
  const depts = [...new Set(mats.map((x) => x.dept))];
  for (const dp of depts) {
    const lo = low.filter((x) => x.dept === dp), ex = exp.filter((x) => x.dept === dp);
    if (!lo.length && !ex.length) continue;
    const msg = [lo.length ? "ناقصة: " + lo.slice(0, 6).map((x) => x.name).join("، ") : "", ex.length ? "تنتهي خلال شهر أو منتهية: " + ex.slice(0, 6).map((x) => x.name).join("، ") : ""].filter(Boolean).join("\n");
    for (const e of list.filter((e) => (e.dept || "other") === dp && e.ntfy && (map[e.email] || []).includes("mat"))) await ntfy(e.ntfy, "📦 جرد قسمك", msg);
  }
});

// Saturday 10:00: how many patients have debts.
exports.weeklyDebts = onSchedule({ schedule: "0 10 * * 6", timeZone: TZ }, async () => {
  const { c, on } = await config();
  if (!on) return;
  const vis = await db.collection("visits").get();
  const n = new Set(vis.docs.map((d) => d.data()).filter((v) => debtOf(v) > 0).map((v) => v.patientId)).size;
  if (n) await ntfy(c.ntfyStaff, "💰 تذكير الديون الأسبوعي", `${n} مريض عليهم ديون. افتح تطبيق الإدارة ← الديون ← ذكّر الكل`, 3, "moneybag");
});

// 8:30 every morning: maintenance due, official papers expiring, bills due.
exports.opsAlerts = onSchedule({ schedule: "30 8 * * *", timeZone: TZ }, async () => {
  const { c, on } = await config();
  if (!on) return;
  const [eq, docs, fixed] = await Promise.all([db.collection("m_equip").get(), db.collection("odocs").get(), db.collection("m_fixed").get()]);
  const addDays = (d, n) => { const t = new Date(d + "T00:00:00+03:00"); t.setDate(t.getDate() + n); return ymd(t); };
  const due = eq.docs.map((d) => d.data()).filter((x) => { const n = x.next || (x.last && +x.every ? addDays(x.last, +x.every) : ""); return n && daysTo(n) <= 7; });
  const ex = docs.docs.map((d) => d.data()).filter((x) => x.expiry && daysTo(x.expiry) <= 30);
  const month = ymd(new Date()).slice(0, 7), today = new Date(ymd(new Date()) + "T12:00:00+03:00");
  const bills = fixed.docs.map((d) => d.data()).filter((f) => { const dd = +f.day || 0; if (!dd || f.paidM === month) return false; const last = new Date(today.getFullYear(), today.getMonth() + 1, 0).getDate(); return Math.min(dd, last) - today.getDate() <= 3; });
  if (due.length) await ntfy(c.ntfyStaff, "🔧 صيانة الأجهزة", `${due.length} جهاز صيانته قربت أو فاتت: ${due.slice(0, 5).map((x) => x.name).join("، ")}`, 3, "wrench");
  if (ex.length) await ntfy(c.ntfyStaff, "📑 وثائق تنتهي", `${ex.length} عقد أو إجازة رسمية تنتهي خلال شهر أو منتهية`, 4, "page_facing_up");
  if (bills.length) await ntfy(c.ntfyStaff, "🧾 فواتير يستحق دفعها", bills.map((f) => f.name).join("، "), 4, "receipt");
});
