import { db } from './firebase.js';
import { state, filters, txInPlanner } from './state.js';
import { fmt, showToast } from './utils.js';
import { moveFields } from './record.js';
import {
    doc, writeBatch
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";

// Move many logs to another planner at once: narrow the current planner's
// logs down with the search and filters, tick them, move. Ticks are kept by
// log id while the filters change, so one move can combine several searches.

const MAX_ROWS = 300;   // rows drawn at once; '모두 선택' still covers every match

const $ = id => document.getElementById(id);
const selected = new Set();
let logs  = [];         // the planner's logs when the modal was opened, newest first
let shown = [];         // the ones matching the filters

const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// Every word has to appear somewhere in the log
function searchText(t) {
    return [t.description, t.category, t.subCategory, t.importMethod, ...(t.tags || []), t.amount, fmt(t.amount || 0)]
        .filter(Boolean).join(' ').toLowerCase();
}

function applyFilters() {
    const words  = $('bulk-search').value.toLowerCase().split(/\s+/).filter(Boolean);
    const type   = $('bulk-type').value;
    const cat    = $('bulk-cat').value;
    const method = $('bulk-method').value;
    const from   = $('bulk-from').value;
    const to     = $('bulk-to').value;
    shown = logs.filter(t => {
        if (type && t.type !== type) return false;
        if (cat && t.category !== cat) return false;
        if (method && t.importMethod !== method) return false;
        if (from && !(t.date >= from)) return false;
        if (to && !(t.date <= to)) return false;
        if (!words.length) return true;
        const text = searchText(t);
        return words.every(w => text.includes(w));
    });
}

function renderSummary() {
    const picked = logs.filter(t => selected.has(t.id));
    const hidden = picked.length - shown.filter(t => selected.has(t.id)).length;
    $('bulk-count').textContent = `${picked.length}건 선택`
        + (hidden ? ` (지금 목록에 없는 ${hidden}건 포함)` : '');
    $('bulk-all-btn').textContent = `검색된 ${shown.length}건 모두 선택`;
    $('bulk-all-btn').disabled = !shown.length;
    $('bulk-submit').textContent = picked.length ? `${picked.length}건 옮기기` : '옮길 내역을 선택해주세요';
    $('bulk-submit').disabled = !picked.length;
}

function renderList() {
    const rows = shown.slice(0, MAX_ROWS).map(t => `
        <label class="export-tx-row">
            <input type="checkbox" value="${esc(t.id)}" ${selected.has(t.id) ? 'checked' : ''}
                   onchange="toggleBulkTx(this.value, this.checked)">
            <span class="export-tx-date">${esc((t.date || '').slice(2))}</span>
            <span class="export-tx-cat">${esc(t.category)}</span>
            <span class="export-tx-amount ${t.type === 'income' ? 'income' : 'expense'}">${t.type === 'income' ? '+' : '-'}${fmt(t.amount || 0)}</span>
            <span class="export-tx-desc">${esc([t.description, t.importMethod].filter(Boolean).join(' · '))}</span>
        </label>`).join('');
    const more = shown.length > MAX_ROWS
        ? `<div class="tag-manage-empty">외 ${shown.length - MAX_ROWS}건은 검색으로 좁히면 보입니다</div>` : '';
    $('bulk-list').innerHTML = shown.length ? rows + more : '<div class="tag-manage-empty">조건에 맞는 내역이 없습니다</div>';
    renderSummary();
}

window.filterBulkMove = () => { applyFilters(); renderList(); };

window.toggleBulkTx = (id, checked) => {
    if (checked) selected.add(id);
    else selected.delete(id);
    renderSummary();
};

window.bulkSelectShown = () => { shown.forEach(t => selected.add(t.id)); renderList(); };
window.bulkDeselectAll = () => { selected.clear(); renderList(); };

function fillOptions(id, allLabel, values) {
    $(id).replaceChildren(new Option(allLabel, ''), ...values.map(v => new Option(v, v)));
}

window.openBulkMoveModal = () => {
    const planner = state.currentPlanner;
    if (!planner) return;
    const targets = state.planners.filter(p => p.id !== planner.id);
    if (!targets.length) { showToast('옮길 플래너를 먼저 만들어주세요 (＋ 새 플래너)', 'warn'); return; }

    logs = state.transactions
        .filter(t => txInPlanner(t, planner))
        .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    selected.clear();

    const values = key => [...new Set(logs.map(t => t[key]).filter(Boolean))].sort();
    const methods = values('importMethod');
    fillOptions('bulk-cat', '모든 카테고리', values('category'));
    fillOptions('bulk-method', '모든 결제수단', methods);
    $('bulk-method').style.display = methods.length ? '' : 'none';
    $('bulk-target').replaceChildren(...targets.map(p => new Option(p.name, p.id)));

    // Start from the month open in the ledger
    const ym = filters.ledger.month;
    const [y, m] = ym.split('-').map(Number);
    $('bulk-from').value   = ym ? `${ym}-01` : '';
    $('bulk-to').value     = ym ? `${ym}-${new Date(y, m, 0).getDate()}` : '';
    $('bulk-search').value = '';
    $('bulk-type').value   = '';

    window.filterBulkMove();
    $('bulk-move-modal').classList.add('open');
};

window.moveBulkTx = async () => {
    const from   = state.currentPlanner;
    const target = state.planners.find(p => p.id === $('bulk-target').value);
    if (!from || !target || target.id === from.id) return;
    // Someone sharing the profile may have moved or deleted some meanwhile
    const txs = state.transactions.filter(t => selected.has(t.id) && txInPlanner(t, from));
    if (!txs.length) { showToast('옮길 내역을 선택해주세요', 'warn'); return; }

    const sum = type => txs.filter(t => t.type === type).reduce((s, t) => s + t.amount, 0);
    const totals = [['지출', sum('expense')], ['수입', sum('income')]]
        .filter(([, n]) => n).map(([label, n]) => `${label} ${fmt(n)}원`).join(', ');
    if (!confirm(`${txs.length}건을 '${from.name}'에서 '${target.name}' 플래너로 옮길까요?\n(${totals})`)) return;

    const btn = $('bulk-submit');
    btn.disabled = true;
    let moved = 0;
    try {
        // Firestore caps a batch at 500 writes
        for (let i = 0; i < txs.length; i += 500) {
            const part  = txs.slice(i, i + 500);
            const batch = writeBatch(db);
            part.forEach(t => batch.update(doc(db, 'transactions', t.id), moveFields(t, from, target)));
            await batch.commit();
            moved += part.length;
        }
        window.closeModal('bulk-move-modal');
        showToast(`${moved}건을 '${target.name}' 플래너로 옮겼습니다 ✓`);
    } catch (e) {
        console.error('여러 건 옮기기 에러:', e);
        showToast(moved ? `${txs.length}건 중 ${moved}건만 옮겼습니다. 다시 시도해주세요` : '옮기기에 실패했습니다', 'error');
        btn.disabled = false;
    }
};
