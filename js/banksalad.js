// BankSalad (뱅크샐러드) "가계부 내역" export → steward logs.
//
// Pure functions (no Firebase, no DOM) so the import can be planned and
// checked before anything is written.
//
// What a BankSalad export needs cleaning for:
//  - 이체 rows: money sent to / received from other people is kept (as
//    expense / income under the '이체' category, BankSalad's 분류 as 소분류).
//    Moves between your own accounts and card bill payments are left out:
//    the money never left, or the card spending is already recorded.
//  - One payment is often recorded twice: once by the card (e.g. 카카오페이
//    트래블로그) and once by the pay service it went through (카카오페이/
//    네이버페이 간편결제, 카카오페이 머니 "결제 내역"), within seconds.
//  - Cancellations (결제 취소, taxi 선승인/가승인 refunds) come in as rows with
//    the opposite sign; they cancel out their original payment.

export const SOURCE = 'banksalad';

const DUP_WINDOW_SEC    = 120;            // same payment seen by two sources
const OWN_MOVE_SEC      = 600;            // out of one own account, into another
const OWN_TRANSFER_CATS = new Set(['내계좌이체', '카드대금']);
export const TRANSFER_CATEGORY = '이체';
// Topping up a pay wallet from your bank: the spending itself is recorded separately
const WALLET_NAMES = new Set(['카카오페이', '네이버페이', '토스', '페이코', '삼성페이', '카카오페이머니', '네이버페이머니']);
const CANCEL_WINDOW_SEC = 90 * 86400;     // how far back a cancellation looks
const GENERIC_DESC      = new Set(['', '결제 내역', '결제 취소 내역', '송금 내역', '결제', '취소']);

const KIND = { '지출': 'expense', '수입': 'income', '이체': 'transfer' };

// ── Reading the sheet ──

// Index of the header row (날짜 / 타입 / 대분류 / 금액) in an array-of-arrays sheet
function findHeader(aoa) {
    for (let i = 0; i < Math.min(aoa.length, 10); i++) {
        const row = (aoa[i] || []).map(v => String(v ?? '').trim());
        if (row.includes('타입') && row.includes('대분류') && row.includes('금액') && row.includes('날짜')) return i;
    }
    return -1;
}

export function isBankSaladSheet(aoa) {
    return findHeader(aoa) >= 0;
}

// The account holder's name from the 뱅샐현황 sheet (고객정보: 이름 / 박시형)
export function findOwnerName(aoa) {
    for (let i = 0; i < Math.min(aoa.length - 1, 20); i++) {
        const row = aoa[i] || [];
        const c = row.findIndex(v => String(v ?? '').trim() === '이름');
        if (c >= 0) return String(aoa[i + 1]?.[c] ?? '').trim();
    }
    return '';
}

const pad = n => String(n).padStart(2, '0');

// Excel serial day → 'YYYY-MM-DD'
function serialToDate(n) {
    const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(n) * 86400000);
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

function parseDate(v) {
    if (typeof v === 'number') return serialToDate(v);
    if (v instanceof Date) return `${v.getFullYear()}-${pad(v.getMonth() + 1)}-${pad(v.getDate())}`;
    const m = String(v ?? '').trim().match(/^(\d{4})[-./](\d{1,2})[-./](\d{1,2})/);
    return m ? `${m[1]}-${pad(m[2])}-${pad(m[3])}` : null;
}

// Seconds since midnight
function parseTime(v) {
    if (typeof v === 'number') return Math.round((v - Math.floor(v)) * 86400) % 86400;
    if (v instanceof Date) return v.getHours() * 3600 + v.getMinutes() * 60 + v.getSeconds();
    const m = String(v ?? '').trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?/);
    return m ? (+m[1]) * 3600 + (+m[2]) * 60 + (+(m[3] || 0)) : 0;
}

const fmtTime = s => `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`;

// Rows of the sheet → plain records. Rows that cannot be read are counted.
export function parseBankSalad(aoa) {
    const h = findHeader(aoa);
    if (h < 0) return { records: [], invalid: 0 };
    const header = aoa[h].map(v => String(v ?? '').trim());
    const col = name => header.indexOf(name);
    const c = {
        date: col('날짜'), time: col('시간'), type: col('타입'), cat: col('대분류'), sub: col('소분류'),
        desc: col('내용'), amount: col('금액'), method: col('결제수단'), memo: col('메모')
    };
    const get = (row, k) => (c[k] >= 0 ? row[c[k]] : '');
    const str = (row, k) => String(get(row, k) ?? '').trim();

    const records = [];
    let invalid = 0;
    aoa.slice(h + 1).forEach(row => {
        if (!row || row.every(v => v === '' || v == null)) return;
        const date   = parseDate(get(row, 'date'));
        const kind   = KIND[str(row, 'type')];
        const amount = Math.round(Number(String(get(row, 'amount') ?? '').replace(/,/g, '')));
        if (!date || !kind || !Number.isFinite(amount)) { invalid++; return; }
        const secs = parseTime(get(row, 'time'));
        const [y, m, d] = date.split('-').map(Number);
        records.push({
            date, time: fmtTime(secs),
            ts: Date.UTC(y, m - 1, d) / 1000 + secs,
            kind,
            category: str(row, 'cat') || '미분류',
            sub:      str(row, 'sub'),
            desc:     str(row, 'desc'),
            memo:     str(row, 'memo'),
            method:   str(row, 'method'),
            amount    // signed, as in the export: spending is negative
        });
    });
    return { records, invalid };
}

// ── Cleaning ──

export function recordKey(r) {
    return `${r.date} ${r.time}|${r.amount}|${r.method}|${r.desc}`;
}

// Lower is the better copy of a double-recorded payment to keep
function copyScore(r) {
    let s = 0;
    if (GENERIC_DESC.has(r.desc)) s += 1;
    if (r.category === '미분류') s += 2;
    if (r.category === '금융' && r.sub === '카드') s += 2;   // the pay service's card charge line
    return s;
}

// A cancellation has the opposite sign of its kind's normal direction
// (transfers go both ways, so they never count as a cancellation)
const isReversal = r => (r.kind === 'expense' ? r.amount > 0 : r.kind === 'income' ? r.amount < 0 : false);

// Transfers between your own accounts: labelled 내계좌이체/카드대금 by
// BankSalad, or an outgoing and incoming transfer of the same amount between
// two different accounts within minutes (e.g. charging 카카오페이 머니).
function dropOwnTransfers(transfers, stats, ownerName) {
    // Sent to / received from yourself: full name, or BankSalad's masked form (박*형)
    const names = [];
    if (ownerName && ownerName.length >= 2) {
        names.push(ownerName);
        names.push(ownerName[0] + '*'.repeat(ownerName.length - 2) + ownerName[ownerName.length - 1]);
    }
    const isOwn = r => OWN_TRANSFER_CATS.has(r.category)
        || WALLET_NAMES.has(r.desc.replace(/\s+/g, ''))
        || names.some(n => r.desc.includes(n));
    const own = new Set();
    const sorted = [...transfers].sort((a, b) => a.ts - b.ts);
    sorted.forEach((a, i) => {
        if (own.has(a) || a.amount >= 0) return;
        for (let j = 0; j < sorted.length; j++) {
            const b = sorted[j];
            if (b.ts - a.ts > OWN_MOVE_SEC) break;
            if (a.ts - b.ts > OWN_MOVE_SEC || own.has(b) || b.amount !== -a.amount || b.method === a.method) continue;
            own.add(a); own.add(b);
            break;
        }
    });
    return transfers.filter(r => {
        if (own.has(r) || isOwn(r)) { stats.ownTransfers++; return false; }
        return true;
    });
}

// records → { kept, stats, orphanCancels }
export function cleanBankSalad(records, ownerName = '') {
    const stats = { ownTransfers: 0, zero: 0, duplicates: 0, cancelled: 0, orphanCancels: 0 };

    const nonzero = records.filter(r => {
        if (!r.amount) { stats.zero++; return false; }
        return true;
    });
    const transfers = dropOwnTransfers(nonzero.filter(r => r.kind === 'transfer'), stats, ownerName);

    const items = [...nonzero.filter(r => r.kind !== 'transfer'), ...transfers]
        .sort((a, b) => a.ts - b.ts || a.method.localeCompare(b.method) || a.desc.localeCompare(b.desc) || a.amount - b.amount);

    // 1. The same payment recorded by different sources within seconds → one copy
    const dropped = new Set();
    const grouped = new Set();
    items.forEach((a, i) => {
        if (grouped.has(i)) return;
        const group = [i];
        const methods = new Set([a.method]);
        for (let j = i + 1; j < items.length && items[j].ts - a.ts <= DUP_WINDOW_SEC; j++) {
            const b = items[j];
            if (grouped.has(j) || b.kind !== a.kind || b.amount !== a.amount || methods.has(b.method)) continue;
            group.push(j);
            methods.add(b.method);
        }
        group.forEach(k => grouped.add(k));
        if (group.length < 2) return;
        const best = group.reduce((x, k) => (copyScore(items[k]) < copyScore(items[x]) ? k : x), group[0]);
        group.forEach(k => { if (k !== best) { dropped.add(k); stats.duplicates++; } });
    });
    const unique = items.filter((_, i) => !dropped.has(i));

    // 2. A cancellation removes its original payment (same amount, earlier, preferably same method)
    const netted = new Set();
    const orphanCancels = [];
    unique.forEach((r, i) => {
        if (!isReversal(r)) return;
        let match = -1;
        for (let j = i - 1; j >= 0; j--) {
            const o = unique[j];
            if (r.ts - o.ts > CANCEL_WINDOW_SEC) break;
            if (netted.has(j) || isReversal(o) || o.kind !== r.kind || o.amount !== -r.amount) continue;
            if (o.method === r.method) { match = j; break; }
            if (match < 0) match = j;
        }
        netted.add(i);
        if (match >= 0) { netted.add(match); stats.cancelled++; }
        else { orphanCancels.push(r); stats.orphanCancels++; }
    });

    const kept = unique.filter((_, i) => !netted.has(i));
    return { kept, stats, orphanCancels };
}

export function recordToTx(r) {
    const isTransfer = r.kind === 'transfer';
    const type = isTransfer ? (r.amount < 0 ? 'expense' : 'income') : r.kind;
    // A transfer goes under '이체', with BankSalad's 분류 (저축, 투자, …) as its 소분류
    const sub  = isTransfer ? r.category : r.sub;
    const tx = {
        date:        r.date,
        type,
        amount:      Math.abs(r.amount),
        category:    isTransfer ? TRANSFER_CATEGORY : r.category,
        description: r.memo ? `${r.desc} · ${r.memo}` : r.desc,
        tags:        [],
        importSource: SOURCE,
        importKey:    recordKey(r),
        importMethod: r.method,
        importTime:   r.time
    };
    if (type === 'expense' && sub && sub !== '미분류') tx.subCategory = sub;
    // BankSalad's own 분류, to tell a later change there from an edit made here
    tx.importCategory    = tx.category;
    tx.importSubCategory = tx.subCategory || '';
    return tx;
}

// ── Syncing with what is already saved ──
//
// existing: the planner's current logs ({ id, ...data }), plus logs imported
// into it that were moved to another planner since.
// isOwned: whether a log came from this planner's own imports. The rest
// (entered by hand, or moved in from another planner) is never deleted here.
// Within the export's date range, logs from an earlier BankSalad import are
// kept when the new export still has them, deleted when it no longer does
// (cancelled or merged since), and new rows are added. Rows matching a log
// entered by hand (same date, type and amount) are left out.
//
// A 분류 changed in BankSalad is followed (recategorized) unless it was edited
// here. Logs imported before the original 분류 was saved can't tell the two
// apart, so those are returned separately (unclear) for the user to decide.
export function planBankSaladImport(records, existing, ownerName = '', isOwned = t => t.importSource === SOURCE) {
    const { kept, stats, orphanCancels } = cleanBankSalad(records, ownerName);
    const dates = records.map(r => r.date).sort();
    const from = dates[0], to = dates[dates.length - 1];

    const imported = existing.filter(isOwned);
    const byKey    = new Map(imported.map(t => [t.importKey, t]));
    const finalTx  = kept.map(recordToTx);
    const finalKeys = new Set(finalTx.map(t => t.importKey));

    // Logs not from this planner's imports, one match each
    const manual = new Map();
    existing.filter(t => !isOwned(t)).forEach(t => {
        const k = `${t.date}|${t.type}|${t.amount}`;
        manual.set(k, (manual.get(k) || 0) + 1);
    });

    const toAdd = [], recategorized = [], unclear = [];
    let unchanged = 0, manualDup = 0;
    finalTx.forEach(t => {
        const saved = byKey.get(t.importKey);
        if (saved) {
            const is = (cat, sub) => cat === t.category && (sub || '') === t.importSubCategory;
            const change = { id: saved.id, from: saved, to: t };
            if (is(saved.category, saved.subCategory)) unchanged++;
            else if (saved.importCategory === undefined) unclear.push(change);
            else if (!is(saved.importCategory, saved.importSubCategory)
                && saved.category === saved.importCategory
                && (saved.subCategory || '') === (saved.importSubCategory || '')) recategorized.push(change);
            else unchanged++;
            return;
        }
        const mk = `${t.date}|${t.type}|${t.amount}`;
        if (manual.get(mk) > 0) { manual.set(mk, manual.get(mk) - 1); manualDup++; return; }
        toAdd.push(t);
    });

    const toRemove = imported.filter(t => t.date >= from && t.date <= to && !finalKeys.has(t.importKey));

    // Cancellations whose payment came in an earlier export, before this one's range
    const removeIds = new Set(toRemove.map(t => t.id));
    orphanCancels.forEach(r => {
        const [y, m, d] = r.date.split('-').map(Number);
        const cancelDay = Date.UTC(y, m - 1, d) / 1000;
        const hit = imported
            .filter(t => !removeIds.has(t.id) && t.date < from && t.type === r.kind && t.amount === Math.abs(r.amount))
            .filter(t => {
                const [ty, tm, td] = t.date.split('-').map(Number);
                return cancelDay - Date.UTC(ty, tm - 1, td) / 1000 <= CANCEL_WINDOW_SEC;
            })
            .sort((a, b) => (b.importMethod === r.method) - (a.importMethod === r.method) || b.date.localeCompare(a.date))[0];
        if (hit) { removeIds.add(hit.id); toRemove.push(hit); stats.orphanCancels--; stats.cancelled++; }
    });

    return { from, to, toAdd, toRemove, recategorized, unclear, unchanged, manualDup, stats };
}
