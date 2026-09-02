import { db } from './firebase.js';
import { state } from './state.js';
import { showToast, todayYM, todayDate, shiftMonth } from './utils.js';
import {
    collection, doc, writeBatch, updateDoc, serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";

// Monthly recurring payments (정기 결제).
// Rules live on the planner doc (budgetPlanners/{id}.recurring) so no extra
// collection — and no security rule change — is needed. Each rule writes one
// transaction per month; missed months are caught up whenever the app loads.

const MAX_CATCHUP_MONTHS = 60;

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

// ── Catch-up generation ──

// The listener refresh can re-enter this while a run is still committing
let _running = null;

export async function applyRecurring() {
    const planner   = state.currentPlanner;
    const profileId = state.currentProfile?.id;
    if (!planner || !profileId) return;

    const rules = getRules(planner);
    if (!rules.length || _running === planner.id) return;
    _running = planner.id;

    try {
        const today   = todayDate();
        const thisYM  = todayYM();
        const pending = [];   // { rule, date }
        const nextLast = {};  // ruleId -> last generated YM

        rules.filter(r => r.active !== false).forEach(rule => {
            let ym = rule.lastYM ? shiftMonth(rule.lastYM, 1) : rule.startYM;
            for (let i = 0; ym <= thisYM && i < MAX_CATCHUP_MONTHS; i++, ym = shiftMonth(ym, 1)) {
                if (rule.endYM && ym > rule.endYM) break;
                const date = ruleDate(ym, rule.day);
                // Don't book a payment before its day has arrived
                if (date > today) break;
                pending.push({ rule, date });
                nextLast[rule.id] = ym;
            }
        });

        if (!pending.length) return;

        // Firestore caps a batch at 500 writes
        for (let i = 0; i < pending.length; i += 500) {
            const batch = writeBatch(db);
            pending.slice(i, i + 500).forEach(({ rule, date }) => {
                const txData = {
                    profileId,
                    plannerId:   planner.id,
                    type:        rule.type,
                    amount:      rule.amount,
                    category:    rule.category,
                    description: rule.description || '',
                    date,
                    tags:        rule.tags || [],
                    recurringId: rule.id,
                    createdAt:   serverTimestamp()
                };
                if (rule.type === 'expense' && rule.subCategory) txData.subCategory = rule.subCategory;
                batch.set(doc(collection(db, 'transactions')), txData);
            });
            await batch.commit();
        }

        // Advance lastYM only after the logs are safely written
        await saveRules(planner, rules.map(r =>
            nextLast[r.id] ? { ...r, lastYM: nextLast[r.id] } : r
        ));

        showToast(`정기 결제 ${pending.length}건이 기록되었습니다 🔁`);
    } catch (e) {
        console.error('정기 결제 생성 에러:', e);
        showToast('정기 결제 기록에 실패했습니다', 'error');
    } finally {
        _running = null;
    }
}

// ── Manage modal ──

// Snapshot of the list as last rendered, so index-based handlers stay in sync
let manageList = [];

function nextRunLabel(rule) {
    if (rule.active === false) return '중지됨';
    let ym = rule.lastYM ? shiftMonth(rule.lastYM, 1) : rule.startYM;
    if (ym < todayYM()) ym = todayYM();
    if (rule.endYM && ym > rule.endYM) return '종료됨';
    return `다음 기록 ${ruleDate(ym, rule.day)}`;
}

function renderRecurringList() {
    const el = document.getElementById('recurring-list');
    if (!el) return;

    manageList = getRules();
    el.innerHTML = manageList.length
        ? manageList.map((r, i) => {
            const off  = r.active === false;
            const sign = r.type === 'income' ? '+' : '-';
            const sub  = r.subCategory ? ` · ${r.subCategory}` : '';
            const desc = r.description ? ` · ${r.description}` : '';
            return `
            <div class="recurring-row${off ? ' off' : ''}">
                <div class="recurring-main">
                    <div class="recurring-title">
                        <span class="recurring-day">매월 ${r.day}일</span>
                        <span class="recurring-cat">${r.category}${sub}${desc}</span>
                    </div>
                    <div class="recurring-sub">${nextRunLabel(r)}</div>
                </div>
                <span class="recurring-amount ${r.type}">${sign}${r.amount.toLocaleString()}원</span>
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
        showToast(active ? '정기 결제를 다시 시작합니다' : '정기 결제를 중지했습니다', active ? 'ok' : 'warn');
        // Restarting may have months to catch up on
        if (active) applyRecurring();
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
        showToast('정기 결제가 삭제되었습니다', 'warn');
    } catch (e) {
        console.error(e);
        showToast('삭제 실패', 'error');
    }
};

window.applyRecurring = applyRecurring;
