import { db } from './firebase.js';
import { state, filters, txInPlanner } from './state.js';
import { fmt, showToast, todayYM } from './utils.js';
import {
    collection, addDoc, deleteDoc, doc, updateDoc, serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";

// Monthly recurring payments (정기 결제).
// A rule is a template, not an automatic log: nothing is written to the ledger
// on its own. The 예산 tab lists each month's rules as a checklist, and ticking
// one is what actually records it. Rules live on the planner doc
// (budgetPlanners/{id}.recurring), so no extra collection or security rule.

function getRules(planner = state.currentPlanner) {
    return planner?.recurring || [];
}

async function saveRules(planner, rules) {
    await updateDoc(doc(db, 'budgetPlanners', planner.id), { recurring: rules });
    planner.recurring = rules;
}

// Months are shorter than day 29/30/31 sometimes — pull the charge to month end
function ruleDate(ym, day) {
    const [y, m] = ym.split('-').map(Number);
    const lastDay = new Date(y, m, 0).getDate();
    return `${ym}-${String(Math.min(day, lastDay)).padStart(2, '0')}`;
}

export function newRuleId() {
    return `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

export async function addRecurringRule(rule) {
    const planner = state.currentPlanner;
    if (!planner) return;
    await saveRules(planner, [...getRules(planner), rule]);
}

// The log this rule produced for a given month, if it has been checked off
function paidTx(rule, ym) {
    return state.transactions.find(t =>
        t.recurringId === rule.id &&
        t.date?.startsWith(ym) &&
        txInPlanner(t, state.currentPlanner)
    );
}

// Rules that apply to a month: registered by then, and not stopped
function rulesForMonth(ym) {
    return getRules().filter(r => r.active !== false && (!r.startYM || r.startYM <= ym));
}

// ── Budget tab checklist ──

// Snapshot of the list as last rendered, so index-based handlers stay in sync
let checkList = [];
let checkYM   = '';

export function renderRecurringCheck() {
    const el = document.getElementById('recurring-check');
    if (!el) return;

    checkYM   = filters.budget.month;
    checkList = [];

    if (!state.currentPlanner) { el.innerHTML = ''; return; }

    // A checklist needs one month — say so instead of vanishing on '전체'
    if (!checkYM) {
        el.innerHTML = getRules().length
            ? `<div class="rc-box rc-empty">
                   <div class="rc-header"><span class="rc-title">🔁 정기 결제</span></div>
                   <div class="rc-empty-text">월을 선택하면 그 달의 정기 결제를 체크할 수 있어요</div>
               </div>`
            : '';
        return;
    }

    checkList = rulesForMonth(checkYM);
    if (!checkList.length) {
        // Say so rather than rendering nothing, so the feature is findable
        el.innerHTML = `
            <div class="rc-box rc-empty">
                <div class="rc-header"><span class="rc-title">🔁 정기 결제</span></div>
                <div class="rc-empty-text">
                    이달에 등록된 정기 결제가 없습니다<br>
                    내역 추가에서 '매월 반복'을 체크하면 여기에 올라와요
                </div>
            </div>`;
        return;
    }

    const rows = checkList.map((r, i) => {
        const tx     = paidTx(r, checkYM);
        const sign   = r.type === 'income' ? '+' : '-';
        const detail = [r.subCategory, r.description].filter(Boolean).join(' · ');
        return `
        <label class="rc-row${tx ? ' done' : ''}">
            <input type="checkbox" ${tx ? 'checked' : ''} onchange="toggleRecurringPaid(${i}, this.checked)">
            <span class="rc-day">${r.day}일</span>
            <span class="rc-name">${r.category}${detail ? `<span class="rc-detail"> · ${detail}</span>` : ''}</span>
            <span class="rc-amount ${r.type}">${sign}${fmt(r.amount)}원</span>
        </label>`;
    }).join('');

    const done = checkList.filter(r => paidTx(r, checkYM)).length;
    const left = checkList
        .filter(r => r.type === 'expense' && !paidTx(r, checkYM))
        .reduce((s, r) => s + r.amount, 0);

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
    const rule = checkList[index];
    const ym   = checkYM;
    if (!rule || !ym || !state.currentPlanner) return;

    try {
        if (checked) {
            if (paidTx(rule, ym)) return;
            const txData = {
                profileId:   state.currentProfile.id,
                plannerId:   state.currentPlanner.id,
                type:        rule.type,
                amount:      rule.amount,
                category:    rule.category,
                description: rule.description || '',
                date:        ruleDate(ym, rule.day),
                tags:        rule.tags || [],
                recurringId: rule.id,
                createdAt:   serverTimestamp()
            };
            if (rule.type === 'expense' && rule.subCategory) txData.subCategory = rule.subCategory;
            await addDoc(collection(db, 'transactions'), txData);
            showToast(`${rule.category} ${fmt(rule.amount)}원이 기록되었습니다 ✓`);
        } else {
            const tx = paidTx(rule, ym);
            if (!tx) return;
            await deleteDoc(doc(db, 'transactions', tx.id));
            showToast(`${rule.category} 기록을 취소했습니다`, 'warn');
        }
    } catch (e) {
        console.error('정기 결제 기록 에러:', e);
        showToast('기록에 실패했습니다', 'error');
        renderRecurringCheck();   // put the checkbox back where it was
    }
};

// ── Manage modal ──

// Snapshot of the list as last rendered, so index-based handlers stay in sync
let manageList = [];

function renderRecurringList() {
    const el = document.getElementById('recurring-list');
    if (!el) return;

    manageList = getRules();
    const ym   = todayYM();

    el.innerHTML = manageList.length
        ? manageList.map((r, i) => {
            const off  = r.active === false;
            const sign = r.type === 'income' ? '+' : '-';
            const sub  = r.subCategory ? ` · ${r.subCategory}` : '';
            const desc = r.description ? ` · ${r.description}` : '';
            const status = off
                ? '중지됨'
                : paidTx(r, ym) ? '이번 달 기록 완료' : '이번 달 미기록';
            return `
            <div class="recurring-row${off ? ' off' : ''}">
                <div class="recurring-main">
                    <div class="recurring-title">
                        <span class="recurring-day">매월 ${r.day}일</span>
                        <span class="recurring-cat">${r.category}${sub}${desc}</span>
                    </div>
                    <div class="recurring-sub">${status}</div>
                </div>
                <span class="recurring-amount ${r.type}">${sign}${fmt(r.amount)}원</span>
                <button class="tag-manage-btn" onclick="toggleRecurring(${i})"
                        title="${off ? '다시 시작' : '잠시 중지'}">${off ? '▶' : '⏸'}</button>
                <button class="tag-manage-btn" onclick="deleteRecurring(${i})" title="삭제">✕</button>
            </div>`;
          }).join('')
        : `<div class="tag-manage-empty">
             아직 정기 결제가 없습니다<br>
             <span>내역 추가에서 '매월 반복'을 체크하면 등록돼요</span>
           </div>`;
}

window.openRecurringModal = () => {
    if (!state.currentPlanner) { showToast('플래너를 먼저 선택해주세요', 'warn'); return; }
    renderRecurringList();
    document.getElementById('recurring-modal').classList.add('open');
};

window.toggleRecurring = async (index) => {
    const rule    = manageList[index];
    const planner = state.currentPlanner;
    if (!rule || !planner) return;

    const active = rule.active === false;
    try {
        await saveRules(planner, getRules(planner).map(r =>
            r.id === rule.id ? { ...r, active } : r
        ));
        renderRecurringList();
        renderRecurringCheck();
        showToast(active ? '정기 결제를 다시 시작합니다' : '정기 결제를 중지했습니다', active ? 'ok' : 'warn');
    } catch (e) {
        console.error(e);
        showToast('변경 실패', 'error');
    }
};

window.deleteRecurring = async (index) => {
    const rule    = manageList[index];
    const planner = state.currentPlanner;
    if (!rule || !planner) return;
    if (!confirm(`'${rule.category}' 정기 결제를 삭제할까요?\n(이미 기록된 내역은 그대로 남습니다)`)) return;

    try {
        await saveRules(planner, getRules(planner).filter(r => r.id !== rule.id));
        renderRecurringList();
        renderRecurringCheck();
        showToast('정기 결제가 삭제되었습니다', 'warn');
    } catch (e) {
        console.error(e);
        showToast('삭제 실패', 'error');
    }
};
