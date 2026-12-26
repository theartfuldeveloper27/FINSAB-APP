/**
 * FinSab pure logic: transaction message parsing, recurring due dates,
 * local AI insights, receipt text parsing, monthly report data.
 * No DOM / no Firebase here so it can be unit-tested in Node.
 */

export const hashStr = (s) => {
  let h = 5381;
  const str = String(s);
  for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) >>> 0;
  return h.toString(36);
};

/* -------- Transaction parsing: bank/UPI SMS & shared/pasted text -------- */

const TXN_HINT = /(debited|credited|debit|credit|spent|paid|payment|purchase|withdrawn|deposited|received|sent|refund|upi|imps|neft|rtgs|txn|transaction|a\/c|acct|account|card|bal(?:ance)?\b|avl)/i;
const OTP_HINT = /\b(otp|one[- ]time password|verification code|do not share|never share)\b/i;
const PROMO_HINT = /\b(offer|discount|cashback up to|win|won|prize|loan approved|apply now|limited period|sale ends|% off)\b/i;

const MERCHANT_CATS = [
  [/swiggy|zomato|dominos|pizza|restaurant|cafe|coffee|food|blinkit|zepto|bigbasket|grocery|dmart|reliance fresh/i, 'Food'],
  [/uber|ola|rapido|metro|irctc|railway|petrol|fuel|hpcl|ioc|bpcl|shell|fastag|toll/i, 'Travel'],
  [/amazon|flipkart|myntra|ajio|meesho|shopping|mall|store|mart/i, 'Shopping'],
  [/electricity|bescom|tata power|water|gas|broadband|jio|airtel|vi\b|vodafone|recharge|dth|bill/i, 'Bills'],
  [/netflix|prime video|hotstar|spotify|bookmyshow|pvr|inox|movie/i, 'Fun'],
  [/pharmacy|apollo|hospital|clinic|medical|medplus|1mg|pharmeasy/i, 'Health'],
  [/school|college|tuition|course|udemy|coursera|book/i, 'Study'],
  [/rent|landlord|housing|nobroker/i, 'Rent'],
  [/salary|payroll/i, 'Salary'],
  [/interest|dividend/i, 'Invest'],
  [/refund|cashback/i, 'Bonus'],
];

export function categorize(text, type) {
  for (const [re, cat] of MERCHANT_CATS) if (re.test(text)) {
    if (type === 'i' && ['Food','Travel','Shopping','Bills','Fun','Health','Study','Rent'].includes(cat)) continue;
    if (type === 'e' && ['Salary','Invest','Bonus'].includes(cat)) continue;
    return cat;
  }
  return type === 'i' ? 'Other' : 'Other';
}

/**
 * Parse one transaction message text (SMS via Google's consent prompt,
 * shared text, or pasted text). Returns null when it is not a completed transaction
 * (OTP, promo, balance-only, failed/declined). Otherwise:
 * {a, t:'e'|'i', c, n, acHint, date:'YYYY-MM-DD', hash}
 */
export function parseSms(body, sender, ts) {
  const text = String(body || '').replace(/\s+/g, ' ').trim();
  if (!text || OTP_HINT.test(text)) return null;
  if (/\b(failed|declined|unsuccessful|rejected|insufficient)\b/i.test(text)) return null;
  if (!TXN_HINT.test(text)) return null;

  // Amount: prefer amount near debited/credited/paid/received keywords.
  const amtRe = /(?:rs\.?|inr|₹)\s*([0-9][0-9,]*\.?[0-9]{0,2})/gi;
  const amounts = [];
  let m;
  while ((m = amtRe.exec(text))) {
    const v = parseFloat(m[1].replace(/,/g, ''));
    if (v > 0) amounts.push({ v, i: m.index });
  }
  if (!amounts.length) {
    const m2 = text.match(/\b([0-9][0-9,]*\.[0-9]{2})\b/);
    if (!m2) return null;
    amounts.push({ v: parseFloat(m2[1].replace(/,/g, '')), i: m2.index });
  }

  const debitKw = /(debited|debit|spent|paid|payment of|payment successful|purchase|withdrawn|sent|money sent|transferred to|charged|you paid)/i;
  const creditKw = /(credited|credit|deposited|received|money received|refund(?:ed)?|cashback|cash deposit|salary)/i;
  const hasDebit = debitKw.test(text);
  const hasCredit = creditKw.test(text);
  if (!hasDebit && !hasCredit) return null; // balance-only / info message
  if (PROMO_HINT.test(text) && !/(debited|credited|spent|paid|withdrawn|deposited)/i.test(text)) return null;

  // If both appear (e.g. "credited ... debited from"), the one closest to
  // the first amount wins; otherwise first keyword in the message wins.
  let type;
  if (hasDebit && hasCredit) {
    const di = text.search(debitKw), ci = text.search(creditKw), ai = amounts[0].i;
    type = Math.abs(di - ai) <= Math.abs(ci - ai) ? 'e' : 'i';
  } else type = hasDebit ? 'e' : 'i';

  // Transaction amount is usually the first amount; balance comes later.
  let amount = amounts[0].v;
  const balIdx = text.search(/(avl|available|closing|current|total)?\s*bal(?:ance)?\b/i);
  if (balIdx >= 0 && amounts.length > 1 && amounts[0].i > balIdx) amount = amounts[1].v;
  if (!(amount > 0) || amount > 100000000) return null;

  // Merchant / payee extraction
  let merchant = '';
  const mm =
    text.match(/(?:at|to|towards|for|from|by)\s+([A-Za-z][A-Za-z0-9&.\- ]{2,32}?)(?:\s+on\s|\s+via\s|\s+ref|\s+upi|\.|,|;|$)/i) ||
    text.match(/UPI[\/\-](?:P2[AM][\/\-])?([A-Za-z][A-Za-z0-9&.\- ]{2,32}?)(?:[\/\-]|$)/i) ||
    text.match(/VPA\s+([A-Za-z0-9._\-]+)@/i);
  if (mm) merchant = mm[1].trim().replace(/\s+/g, ' ').replace(/\s+(successful|successfully|from|via|on|ref|upi)$/i, '').trim();
  if (/^(your|the|a\/c|account|card|upi|imps|neft)$/i.test(merchant)) merchant = '';

  const acM = text.match(/(?:a\/c|acct|account|card|ending|xx+|\*+)\s*(?:no\.?\s*)?(?:xx+|\*+)?\s*(\d{3,6})\b/i);
  const acHint = acM ? acM[1].slice(-4) : '';

  const d = ts ? new Date(ts) : new Date();
  const date = isNaN(d) ? new Date().toISOString().slice(0, 10)
    : d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');

  const note = merchant || (sender ? String(sender).replace(/^[A-Z]{2}-/i, '') : 'Bank alert');
  return {
    a: Math.round(amount * 100) / 100,
    t: type,
    c: categorize(merchant + ' ' + text, type),
    n: note.slice(0, 60),
    acHint,
    date,
    hash: hashStr([date, amount, type, text.slice(0, 80)].join('|')),
  };
}

/* ---------------- Recurring transactions ---------------- */

export function addPeriod(dateStr, freq) {
  const [y, mo, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, mo - 1, d);
  if (freq === 'daily') dt.setDate(dt.getDate() + 1);
  else if (freq === 'weekly') dt.setDate(dt.getDate() + 7);
  else if (freq === 'monthly') {
    const day = dt.getDate();
    dt.setDate(1); dt.setMonth(dt.getMonth() + 1);
    const last = new Date(dt.getFullYear(), dt.getMonth() + 1, 0).getDate();
    dt.setDate(Math.min(day, last));
  } else if (freq === 'yearly') dt.setFullYear(dt.getFullYear() + 1);
  return dt.getFullYear() + '-' + String(dt.getMonth() + 1).padStart(2, '0') + '-' + String(dt.getDate()).padStart(2, '0');
}

/** Due occurrences of a recurring rule up to `today` (inclusive). */
export function dueOccurrences(rule, today) {
  const out = [];
  if (!rule || rule.paused) return { dates: out, next: rule && (rule.next || rule.start) };
  let next = rule.next || rule.start;
  let guard = 0;
  while (next && next <= today && guard++ < 370) {
    if (rule.end && next > rule.end) break;
    out.push(next);
    next = addPeriod(next, rule.freq);
  }
  return { dates: out, next };
}

/* ---------------- Local AI insights (computed, never invented) ---------------- */

const sum = (a, t) => a.filter((x) => x.t === t).reduce((s, x) => s + x.a, 0);

export function insights(tx, ym, tb, fmt) {
  const R = fmt || ((n) => Math.round(n));
  const cur = tx.filter((t) => t.d.startsWith(ym));
  const [y, mo] = ym.split('-').map(Number);
  const prevDate = new Date(y, mo - 2, 1);
  const pym = prevDate.getFullYear() + '-' + String(prevDate.getMonth() + 1).padStart(2, '0');
  const prev = tx.filter((t) => t.d.startsWith(pym));
  const out = [];
  const ex = cur.filter((t) => t.t === 'e'), pex = prev.filter((t) => t.t === 'e');
  const E = sum(cur, 'e'), I = sum(cur, 'i'), PE = sum(prev, 'e');
  if (!ex.length) return out;

  const by = {}, pby = {};
  ex.forEach((t) => { by[t.c] = (by[t.c] || 0) + t.a; });
  pex.forEach((t) => { pby[t.c] = (pby[t.c] || 0) + t.a; });
  const top = Object.entries(by).sort((a, b) => b[1] - a[1])[0];
  out.push({ icon: '🏆', title: 'Top category', text: `${top[0]} is your biggest spend at ${R(top[1])} (${Math.round(top[1] / E * 100)}% of expenses).` });

  // Biggest month-over-month category change (min base to avoid noise)
  let change = null;
  for (const c of Object.keys(by)) {
    if ((pby[c] || 0) >= 200 && by[c] >= 200) {
      const pct = Math.round((by[c] - pby[c]) / pby[c] * 100);
      if (!change || Math.abs(pct) > Math.abs(change.pct)) change = { c, pct, cur: by[c], prev: pby[c] };
    }
  }
  if (change && Math.abs(change.pct) >= 15) {
    out.push({ icon: change.pct > 0 ? '📈' : '📉', title: 'Category change',
      text: `${change.c} is ${Math.abs(change.pct)}% ${change.pct > 0 ? 'higher' : 'lower'} than last month (${R(change.prev)} → ${R(change.cur)}).` });
  }

  // Top merchant / note
  const merch = {};
  ex.forEach((t) => { const k = (t.n || '').trim(); if (k) merch[k] = (merch[k] || 0) + t.a; });
  const tm = Object.entries(merch).sort((a, b) => b[1] - a[1])[0];
  if (tm && tm[1] >= E * 0.08) {
    out.push({ icon: '🛍️', title: 'Top merchant', text: `You spent ${R(tm[1])} at ${tm[0]} this month.` });
  }

  // Unusual expense: > 3x median expense and meaningful size
  const amounts = ex.map((t) => t.a).sort((a, b) => a - b);
  const median = amounts[Math.floor(amounts.length / 2)] || 0;
  const big = ex.reduce((a, b) => (b.a > a.a ? b : a), ex[0]);
  if (median > 0 && big.a > median * 3 && big.a >= 1000) {
    out.push({ icon: '💥', title: 'Unusual expense', text: `${R(big.a)} on ${big.c}${big.n ? ' (' + big.n + ')' : ''} is well above your typical ${R(median)} expense.` });
  }

  // Forecast + budget
  const daysInMonth = new Date(y, mo, 0).getDate();
  const today = new Date();
  const isCurrent = ym === today.getFullYear() + '-' + String(today.getMonth() + 1).padStart(2, '0');
  const elapsed = isCurrent ? today.getDate() : daysInMonth;
  const forecast = E / elapsed * daysInMonth;
  out.push({ icon: '🔮', title: 'Month forecast', text: `At this pace you will spend about ${R(forecast)} by month end${PE ? ` (last month: ${R(PE)})` : ''}.` });
  if (tb > 0) {
    out.push(E > tb
      ? { icon: '🚨', title: 'Over budget', text: `You are ${R(E - tb)} over your ${R(tb)} monthly budget.` }
      : { icon: '🎯', title: 'Budget status', text: `${Math.round(E / tb * 100)}% of your ${R(tb)} budget used, ${R(tb - E)} left.` });
  }
  if (I > 0) {
    out.push({ icon: I >= E ? '💚' : '🔴', title: 'Savings rate', text: `You kept ${Math.round((I - E) / I * 100)}% of your income this month.` });
  }
  // No-spend streak this month
  const spendDays = new Set(ex.map((t) => t.d));
  let streak = 0, best = 0;
  for (let d = 1; d <= elapsed; d++) {
    const ds = ym + '-' + String(d).padStart(2, '0');
    if (!spendDays.has(ds)) { streak++; best = Math.max(best, streak); } else streak = 0;
  }
  if (best >= 3) out.push({ icon: '🔥', title: 'No-spend streak', text: `Your longest no-spend streak this month is ${best} days. Keep it going!` });
  return out;
}

/* ---------------- Receipt OCR text parsing ---------------- */

export function parseReceipt(text) {
  const lines = String(text || '').split(/\n+/).map((l) => l.trim()).filter(Boolean);
  let amount = 0;
  const totalRe = /(grand\s*total|total\s*amount|net\s*amount|amount\s*payable|total|payable|balance\s*due)/i;
  const amtIn = (l) => {
    const ms = [...l.matchAll(/(?:rs\.?|inr|₹)?\s*([0-9][0-9,]*\.[0-9]{2}|[0-9][0-9,]{2,})/gi)]
      .map((m) => parseFloat(m[1].replace(/,/g, ''))).filter((v) => v > 0 && v < 10000000);
    return ms.length ? Math.max(...ms) : 0;
  };
  for (const l of lines) if (totalRe.test(l)) amount = Math.max(amount, amtIn(l));
  if (!amount) for (const l of lines) amount = Math.max(amount, amtIn(l));

  let date = '';
  const dm = String(text).match(/(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})/) ||
             String(text).match(/(\d{1,2})[-\/](\d{1,2})[-\/](\d{4})/) ||
             String(text).match(/(\d{1,2})[-\s](Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*[-\s,]+(\d{4})/i);
  if (dm) {
    if (dm[1].length === 4) date = `${dm[1]}-${String(+dm[2]).padStart(2, '0')}-${String(+dm[3]).padStart(2, '0')}`;
    else if (/[A-Za-z]/.test(dm[2])) {
      const mon = 'janfebmaraprmayjunjulaugsepoctnovdec'.indexOf(dm[2].slice(0, 3).toLowerCase()) / 3 + 1;
      date = `${dm[3]}-${String(mon).padStart(2, '0')}-${String(+dm[1]).padStart(2, '0')}`;
    } else date = `${dm[3]}-${String(+dm[2]).padStart(2, '0')}-${String(+dm[1]).padStart(2, '0')}`;
  }
  const merchant = (lines.find((l) => /[A-Za-z]{3,}/.test(l) && !totalRe.test(l) && !/tax invoice|receipt|bill|cash memo/i.test(l)) || '').slice(0, 50);
  return { amount, date, merchant };
}

/* ---------------- Monthly report data ---------------- */

export function reportData(tx, ym, tb, accBal) {
  const cur = tx.filter((t) => t.d.startsWith(ym));
  const income = sum(cur, 'i'), expense = sum(cur, 'e');
  const by = {};
  cur.filter((t) => t.t === 'e').forEach((t) => { by[t.c] = (by[t.c] || 0) + t.a; });
  const cats = Object.entries(by).sort((a, b) => b[1] - a[1])
    .map(([c, v]) => ({ c, v, pct: expense ? Math.round(v / expense * 100) : 0 }));
  const top = cur.filter((t) => t.t === 'e').sort((a, b) => b.a - a.a).slice(0, 8);
  return { ym, income, expense, net: income - expense, cats, top, tb: tb || 0,
           entries: cur.length, wallets: accBal || [] };
}

/** Shared/pasted/notification text uses the same parser as bank SMS text. */
export const parseNotification = parseSms;
export const parseSharedText = parseSms;
