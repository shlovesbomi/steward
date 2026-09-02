import { db } from './firebase.js';
import { state, filters, txInPlanner } from './state.js';
import { fmt, showToast } from './utils.js';
import { EXPENSE_CATEGORIES } from './constants.js';
import {
    collection, addDoc, deleteDoc, doc, serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";

// Monthly recurring payments (정기 결제).
// A recurring item is a 예산 세부항목 that has been given a day of the month
// (budgets/{id}.subRecurring[subName] = 1..31, where 31 means 말일). Nothing is
// written to the ledger automatically — the 예산 tab lists the month's items as
// a checklist, and ticking one is what records it.

export const LAST_DAY = 31;

export function dayLabel(day) {
    return day === LAST_DAY ? '말일' : `${day}일`;
}

// Months are shorter than day 29/30/31 sometimes — pull the charge to month end
export function ruleDate(ym, day) {
    const [y, m] = ym.split('-').map(Number);
    const lastDay = new Date(y, m, 0).getDate();
    return `${ym}-${String(Math.min(day, lastDay)).padStart(2, '0')}`;
}

// Marks the log a checkbox created, so it can be found and undone later
function recurKey(cat, subName) {
    return `${cat}|${subName}`;
}

// Every 세부항목 of this planner that has a day set
function recurringItems() {
    const planner = state.currentPlanner;
    if (!planner) return [];

    const items = [];
    EXPENSE_CATEGORIES.forEach(cat => {
        const budget = state.budgets[`${planner.id}_${cat}`];
        if (!budget?.subRecurring) return;
        Object.entries(budget.subRecurring).forEach(([subName, day]) => {
            if (!day) return;
            // A sub-item removed from the budget leaves its day behind
            if (budget.subCategories?.[subName] === undefined) return;
            items.push({ cat, subName, day, amount: budget.subCategories[subName] || 0 });
        });
    });
    return items.sort((a, b) => a.day - b.day || a.cat.localeCompare(b.cat));
}

// The log this item produced for a given month, if it has been checked off
function paidTx(item, ym) {
    const key = recurKey(item.cat, item.subName);
    return state.transactions.find(t =>
        t.recurringKey === key &&
        t.date?.startsWith(ym) &&
        txInPlanner(t, state.currentPlanner)
    );
}

// ── Budget tab checklist ──

// Snapshot of the list as last rendered, so index-based handlers stay in sync
let checkList = [];
let checkYM   = '';

function emptyBox(text) {
    return `
        <div class="rc-box rc-empty">
            <div class="rc-header"><span class="rc-title">🔁 정기 결제</span></div>
            <div class="rc-empty-text">${text}</div>
        </div>`;
}

export function renderRecurringCheck() {
    const el = document.getElementById('recurring-check');
    if (!el) return;

    checkYM   = filters.budget.month;
    checkList = [];

    if (!state.currentPlanner) { el.innerHTML = ''; return; }

    checkList = recurringItems();
    if (!checkList.length) {
        el.innerHTML = emptyBox(
            "아직 정기 결제로 지정한 세부항목이 없습니다<br>" +
            "아래 카테고리를 펼쳐 세부항목의 '매월' 날짜를 정해보세요");
        return;
    }

    // A checklist needs one month — say so instead of vanishing on '전체'
    if (!checkYM) {
        el.innerHTML = emptyBox('월을 선택하면 그 달의 정기 결제를 체크할 수 있어요');
        return;
    }

    const rows = checkList.map((item, i) => {
        const tx = paidTx(item, checkYM);
        return `
        <label class="rc-row${tx ? ' done' : ''}">
            <input type="checkbox" ${tx ? 'checked' : ''} onchange="toggleRecurringPaid(${i}, this.checked)">
            <span class="rc-day">${dayLabel(item.day)}</span>
            <span class="rc-name">${item.subName}<span class="rc-detail"> · ${item.cat}</span></span>
            <span class="rc-amount expense">-${fmt(item.amount)}원</span>
        </label>`;
    }).join('');

    const done = checkList.filter(item => paidTx(item, checkYM)).length;
    const left = checkList
        .filter(item => !paidTx(item, checkYM))
        .reduce((s, item) => s + item.amount, 0);

    el.innerHTML = `
        <div class="rc-box">
            <div class="rc-header">
                <span class="rc-title">🔁 정기 결제</span>
                <span class="rc-count">${done} / ${checkList.length} 완료</span>
            </div>
            <div class="rc-list">${rows}</div>
            ${left > 0 ? `<div class="rc-footer">남은 정기 지출 ${fmt(left)}원</div>` : ''}
        </div>`;
}

// Checking records the payment; unchecking removes the record it created
window.toggleRecurringPaid = async (index, checked) => {
    const item = checkList[index];
    const ym   = checkYM;
    if (!item || !ym || !state.currentPlanner) return;

    if (checked && item.amount <= 0) {
        showToast('세부 예산 금액을 먼저 저장해주세요', 'warn');
        renderRecurringCheck();
        return;
    }

    try {
        if (checked) {
            if (paidTx(item, ym)) return;
            await addDoc(collection(db, 'transactions'), {
                profileId:    state.currentProfile.id,
                plannerId:    state.currentPlanner.id,
                type:         'expense',
                amount:       item.amount,
                category:     item.cat,
                subCategory:  item.subName,
                description:  '',
                date:         ruleDate(ym, item.day),
                tags:         [],
                recurringKey: recurKey(item.cat, item.subName),
                createdAt:    serverTimestamp()
            });
            showToast(`${item.subName} ${fmt(item.amount)}원이 기록되었습니다 ✓`);
        } else {
            const tx = paidTx(item, ym);
            if (!tx) return;
            await deleteDoc(doc(db, 'transactions', tx.id));
            showToast(`${item.subName} 기록을 취소했습니다`, 'warn');
        }
    } catch (e) {
        console.error('정기 결제 기록 에러:', e);
        showToast('기록에 실패했습니다', 'error');
        renderRecurringCheck();   // put the checkbox back where it was
    }
};
