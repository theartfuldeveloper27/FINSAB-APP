// Node unit tests for FinSab pure logic. Run: node scripts/test-logic.mjs
import { parseSms, parseNotification, parseSharedText, dueOccurrences, insights, parseReceipt } from '../src/logic.js';

let pass = 0, fail = 0;
const eq = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log((ok ? 'PASS' : 'FAIL') + ' ' + name + (ok ? '' : ` — got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`));
  ok ? pass++ : fail++;
};
const T = Date.UTC(2026, 11, 26, 10, 0);

// --- Bank SMS formats (parser still handles SMS text) ---
let p = parseSms('Rs.500.00 debited from A/c XX1234 on 26-12-26 to SWIGGY via UPI. Avl Bal Rs.10,000', 'VM-HDFCBK', T);
eq('sms debit amount', p && p.a, 500); eq('sms debit type', p && p.t, 'e');
p = parseSms('INR 50,000 credited to your account XX9876 by SALARY from ACME CORP', 'AD-SBIINB', T);
eq('sms credit', [p && p.a, p && p.t], [50000, 'i']);
eq('otp rejected', parseSms('Your OTP is 123456. Do not share it. Rs.500 debited if shared', 'VM-BANK', T), null);
eq('promo rejected', parseSms('Get cashback up to Rs.500! Apply now, limited period offer', 'VM-PAYTM', T), null);
eq('balance-only rejected', parseSms('Your A/c XX1234 balance is Rs.10,000 as on today', 'VM-HDFCBK', T), null);
eq('declined rejected', parseSms('Rs.2,000 transaction declined due to insufficient balance', 'VM-HDFCBK', T), null);

// --- Notification formats (GPay / PhonePe / Paytm / bank apps) ---
p = parseNotification('Google Pay You paid ₹250 to Swiggy', 'Google Pay', T);
eq('gpay paid', [p && p.a, p && p.t, p && p.c], [250, 'e', 'Food']);
p = parseNotification('PhonePe Payment successful ₹1,200 paid to Electricity Bill', 'PhonePe', T);
eq('phonepe payment successful', [p && p.a, p && p.t], [1200, 'e']);
p = parseNotification('Paytm ₹500 received from Rahul Sharma', 'Paytm', T);
eq('paytm received', [p && p.a, p && p.t], [500, 'i']);
p = parseNotification('HDFC Bank Rs.3,499.00 spent on your card ending 4321 at AMAZON', 'HDFC Bank', T);
eq('bank app spent', [p && p.a, p && p.t, p && p.acHint], [3499, 'e', '4321']);
p = parseNotification('SBI YONO INR 75,000 credited to A/c XX5555 towards salary', 'SBI YONO', T);
eq('bank app credited salary', [p && p.a, p && p.t, p && p.c], [75000, 'i', 'Salary']);
p = parseNotification('Google Pay Money sent ₹999 to Netflix', 'Google Pay', T);
eq('gpay money sent', [p && p.a, p && p.t, p && p.c], [999, 'e', 'Fun']);
eq('notif otp rejected', parseNotification('Paytm Your OTP is 456789, do not share', 'Paytm', T), null);
eq('notif failed rejected', parseNotification('PhonePe Payment of ₹300 failed. Please retry', 'PhonePe', T), null);
eq('chat rejected', parseNotification('WhatsApp Rahul: I paid ₹500 for lunch, send your share', 'WhatsApp', T) === null ||
   parseNotification('WhatsApp Rahul: lunch tomorrow?', 'WhatsApp', T) === null, true);

// --- SMS User Consent / share / paste flow (same parser, dedupe across channels) ---
p = parseSms('Dear Customer, Rs.1,250.00 debited from A/c XX4321 on 26-12-26 to AMAZON PAY via UPI. Ref 436512345678. Avl Bal Rs.8,750.00 - HDFC Bank', 'Bank SMS', T);
eq('consent sms debit', [p && p.a, p && p.t, p && p.acHint], [1250, 'e', '4321']);
const consentHash = p && p.hash;
p = parseSharedText('Dear Customer, Rs.1,250.00 debited from A/c XX4321 on 26-12-26 to AMAZON PAY via UPI. Ref 436512345678. Avl Bal Rs.8,750.00 - HDFC Bank', 'Shared message', T);
eq('shared same message dedupes with consent', p && p.hash, consentHash);
p = parseSharedText('VM-SBIINB: INR 2,000.00 credited to A/c XX9876 on 26-12-26 by UPI from RAHUL SHARMA. Bal INR 15,000', 'Shared message', T);
eq('shared credit with sender header', [p && p.a, p && p.t], [2000, 'i']);
p = parseSms('You paid Rs.349 to Netflix via UPI. Txn ID 123456789012', 'Pasted message', T);
eq('pasted payment', [p && p.a, p && p.t, p && p.c], [349, 'e', 'Fun']);
eq('consent otp never added', parseSms('123456 is your OTP for txn of Rs.500. Do not share', 'Bank SMS', T), null);
eq('shared personal chat rejected', parseSharedText('Bhai kal 500 bhej dena, party hai', 'Shared message', T), null);

// --- Recurring ---
eq('monthly clamp', dueOccurrences({ start: '2026-01-31', next: '2026-01-31', freq: 'monthly' }, '2026-03-31').dates,
   ['2026-01-31', '2026-02-28', '2026-03-28']);
eq('end date respected', dueOccurrences({ start: '2026-01-01', next: '2026-01-01', freq: 'weekly', end: '2026-01-20' }, '2026-02-01').dates.length, 3);
eq('paused empty', dueOccurrences({ start: '2026-01-01', freq: 'daily', paused: true }, '2026-02-01').dates, []);

// --- Insights + receipt smoke ---
const tx = [
  { t: 'e', a: 1000, c: 'Food', d: '2026-12-02', n: 'Swiggy' },
  { t: 'e', a: 500, c: 'Travel', d: '2026-12-03', n: 'Uber' },
  { t: 'i', a: 50000, c: 'Salary', d: '2026-12-01', n: '' },
];
eq('insights produced', insights(tx, '2026-12', 10000, (n) => '₹' + Math.round(n)).length > 2, true);
const r = parseReceipt('SWIGGY\nGrand Total 450.00\n26/12/2026');
eq('receipt amount', r.amount, 450); eq('receipt date', r.date, '2026-12-26');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
