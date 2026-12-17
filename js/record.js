import { db } from './firebase.js';
import { state } from './state.js';
import { parseAmount, showToast } from './utils.js';
import { subCategoriesOf } from './constants.js';
import {
    collection, addDoc, deleteDoc, updateDoc, deleteField, doc, serverTimestamp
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
    // Budget 세부항목 first, then BankSalad 소분류 (and any seen in the logs)
    const subCatKeys    = [...new Set([...Object.keys(subCategories), ...subCategoriesOf(selectedCat)])];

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

    if (!type)              { showToast('수입/지출을 선택해주세요', 'warn'); return; }
    if (!amount || amount <= 0) { showToast('금액을 정확히 입력해주세요', 'warn'); return; }
    if (!cat)               { showToast('카테고리를 선택해주세요', 'warn'); return; }
    if (!date)              { showToast('날짜를 선택해주세요', 'warn'); return; }
    if (!state.currentPlanner) { showToast('플래너를 먼저 선택해주세요', 'warn'); return; }

    try {
        const txData = {
            profileId: state.currentProfile.id,
            plannerId: state.currentPlanner.id,
            type, amount, category: cat, description: desc, date, tags,
            createdAt: serverTimestamp()
        };
        if (type === 'expense' && subCat) txData.subCategory = subCat;

        await addDoc(collection(db, 'transactions'), txData);

        amountEl.value = '';
        descEl.value   = '';
        if (subCatEl) subCatEl.value = '';
        showToast('기록 완료! ✓');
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

// What to write on a log to move it between planners
export function moveFields(tx, from, target) {
    const data = { plannerId: target.id };
    // Keep which planner's import it came from, so importing there again
    // recognises it (see dataio.js). Newer imports already carry this.
    if (tx?.importSource && !tx.importPlannerId) data.importPlannerId = from.id;
    return data;
}

// The planner picked in the edit modal, when it is not the current one
function plannerToMoveTo() {
    const picked = document.getElementById('tx-planner')?.value;
    if (!picked || !state.currentPlanner || picked === state.currentPlanner.id) return null;
    return state.planners.find(p => p.id === picked) || null;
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
        const txData = {
            type, amount, category: cat, description: desc, date, tags,
            subCategory: type === 'expense' && subCat ? subCat : deleteField()
        };
        const target = plannerToMoveTo();
        if (target) {
            const tx = state.transactions.find(t => t.id === id);
            Object.assign(txData, moveFields(tx, state.currentPlanner, target));
        }
        await updateDoc(doc(db, 'transactions', id), txData);
        showToast(target ? `'${target.name}' 플래너로 옮겼습니다 ✓` : '수정되었습니다 ✓');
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
