import { db } from './firebase.js';
import { state } from './state.js';
import { parseAmount, showToast } from './utils.js';
import { newRuleId, addRecurringRule } from './recurring.js';
import {
    collection, addDoc, deleteDoc, updateDoc, doc, serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";

export function updateSubCategoryOptions() {
    const catEl     = document.getElementById('tx-cat');
    const subCatEl  = document.getElementById('tx-subcat');
    const subCatRow = document.getElementById('subcat-row');
    if (!catEl || !subCatEl || !subCatRow) return;

    const selectedCat = catEl.value;
    const type        = document.querySelector('.type-btn.active')?.dataset.type;

    if (type !== 'expense' || !selectedCat || !state.currentPlanner) {
        subCatRow.style.display = 'none';
        subCatEl.innerHTML = '<option value="">세부 항목 (선택)</option>';
        return;
    }

    const budgetData    = state.budgets[`${state.currentPlanner.id}_${selectedCat}`] || {};
    const subCategories = budgetData.subCategories || {};
    const subCatKeys    = Object.keys(subCategories);

    subCatEl.innerHTML = '<option value="">세부 항목 (선택)</option>';
    if (subCatKeys.length > 0) {
        subCatRow.style.display = '';
        subCatKeys.forEach(sub => {
            const option = document.createElement('option');
            option.value = sub;
            option.textContent = sub;
            subCatEl.appendChild(option);
        });
    } else {
        subCatRow.style.display = 'none';
    }
}

export async function addTransaction() {
    const amountEl = document.getElementById('tx-amount');
    const descEl   = document.getElementById('tx-desc');
    const catEl    = document.getElementById('tx-cat');
    const subCatEl = document.getElementById('tx-subcat');
    const dateEl   = document.getElementById('tx-date');

    const type   = document.querySelector('.type-btn.active')?.dataset.type;
    const amount = parseAmount(amountEl);
    const cat    = catEl.value;
    const subCat = subCatEl?.value || '';
    const desc   = descEl.value.trim();
    const date   = dateEl.value;
    const tags   = window.getModalTags ? window.getModalTags() : [];
    const repeat = document.getElementById('tx-repeat')?.checked;

    if (!type)              { showToast('수입/지출을 선택해주세요', 'warn'); return; }
    if (!amount || amount <= 0) { showToast('금액을 정확히 입력해주세요', 'warn'); return; }
    if (!cat)               { showToast('카테고리를 선택해주세요', 'warn'); return; }
    if (!date)              { showToast('날짜를 선택해주세요', 'warn'); return; }
    if (!state.currentPlanner) { showToast('플래너를 먼저 선택해주세요', 'warn'); return; }

    try {
        // A repeating record is this month's log plus a rule that books the
        // following months on the same day (see recurring.js)
        const ruleId = repeat ? newRuleId() : null;

        const txData = {
            profileId: state.currentProfile.id,
            plannerId: state.currentPlanner.id,
            type, amount, category: cat, description: desc, date, tags,
            createdAt: serverTimestamp()
        };
        if (type === 'expense' && subCat) txData.subCategory = subCat;
        if (ruleId) txData.recurringId = ruleId;

        await addDoc(collection(db, 'transactions'), txData);

        if (ruleId) {
            const ym = date.slice(0, 7);
            await addRecurringRule({
                id: ruleId,
                type, amount, category: cat, subCategory: subCat,
                description: desc, tags,
                day:     Number(date.slice(8, 10)),
                startYM: ym,
                lastYM:  ym,   // this month is already logged above
                active:  true
            });
        }

        amountEl.value = '';
        descEl.value   = '';
        if (subCatEl) subCatEl.value = '';
        showToast(ruleId ? '기록 완료! 매월 반복으로 등록되었습니다 🔁' : '기록 완료! ✓');
        if (window.closeModal) window.closeModal('add-modal');
    } catch (error) {
        console.error('내역 추가 에러:', error);
        showToast('저장에 실패했습니다 (권한 확인)', 'error');
    }
}

export async function deleteTx(id) {
    if (confirm('이 항목을 삭제할까요?')) {
        try {
            await deleteDoc(doc(db, 'transactions', id));
            showToast('삭제되었습니다', 'warn');
        } catch (error) {
            console.error('내역 삭제 에러:', error);
            showToast('삭제 권한이 없습니다', 'error');
        }
    }
}

export async function updateTransaction(id) {
    const amountEl = document.getElementById('tx-amount');
    const descEl   = document.getElementById('tx-desc');
    const catEl    = document.getElementById('tx-cat');
    const subCatEl = document.getElementById('tx-subcat');
    const dateEl   = document.getElementById('tx-date');

    const type   = document.querySelector('.type-btn.active')?.dataset.type;
    const amount = parseAmount(amountEl);
    const cat    = catEl.value;
    const subCat = subCatEl?.value || '';
    const desc   = descEl.value.trim();
    const date   = dateEl.value;
    const tags   = window.getModalTags ? window.getModalTags() : [];

    if (!type)              { showToast('수입/지출을 선택해주세요', 'warn'); return; }
    if (!amount || amount <= 0) { showToast('금액을 정확히 입력해주세요', 'warn'); return; }
    if (!cat)               { showToast('카테고리를 선택해주세요', 'warn'); return; }
    if (!date)              { showToast('날짜를 선택해주세요', 'warn'); return; }

    try {
        const txData = { type, amount, category: cat, description: desc, date, tags };
        if (type === 'expense' && subCat) txData.subCategory = subCat;
        await updateDoc(doc(db, 'transactions', id), txData);
        showToast('수정되었습니다 ✓');
        if (window.closeModal) window.closeModal('add-modal');
    } catch (error) {
        console.error('내역 수정 에러:', error);
        showToast('수정에 실패했습니다', 'error');
    }
}

window.addTransaction           = addTransaction;
window.updateTransaction        = updateTransaction;
window.updateSubCategoryOptions = updateSubCategoryOptions;
window.deleteTx                 = deleteTx;
