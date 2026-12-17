import { db } from './firebase.js';
import { state } from './state.js';
import { showToast, dataFilename } from './utils.js';
import {
    collection, doc, getDocs, updateDoc, writeBatch, query, where, Timestamp
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";

// Full backup of the current profile: its planners, logs, budgets (with
// 세부항목 and 정기결제 days) and tag list, as one JSON file. The file can be
// restored later, and the profile can be emptied once a backup is saved.

const FORMAT = 'steward-backup';
const VERSION = 1;

// Profiles backed up in this session: emptying a profile needs one first
const backedUp = new Set();

// ── Firestore values ↔ JSON ──

function toJson(v) {
    if (v instanceof Timestamp) return { __timestamp: v.toMillis() };
    if (Array.isArray(v)) return v.map(toJson);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toJson(x)]));
    return v;
}

function fromJson(v) {
    if (Array.isArray(v)) return v.map(fromJson);
    if (v && typeof v === 'object') {
        if (typeof v.__timestamp === 'number' && Object.keys(v).length === 1) return Timestamp.fromMillis(v.__timestamp);
        return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fromJson(x)]));
    }
    return v;
}

// Every doc of the profile in the three collections (profileId filter is
// what the security rules allow)
async function loadProfileDocs(pid) {
    const byProfile = name => getDocs(query(collection(db, name), where('profileId', '==', pid)));
    const [planners, transactions, budgets] = await Promise.all(
        ['budgetPlanners', 'transactions', 'budgets'].map(byProfile));
    return { planners, transactions, budgets };
}

async function commitInBatches(ops) {
    // Firestore caps a batch at 500 writes
    for (let i = 0; i < ops.length; i += 500) {
        const batch = writeBatch(db);
        ops.slice(i, i + 500).forEach(op => op(batch));
        await batch.commit();
    }
}

// ── Backup ──

window.backupProfile = async () => {
    const profile = state.currentProfile;
    if (!profile) { showToast('프로필을 먼저 선택해주세요', 'warn'); return; }

    try {
        const { planners, transactions, budgets } = await loadProfileDocs(profile.id);
        const docs = snap => snap.docs.map(d => ({ id: d.id, data: toJson(d.data()) }));
        const backup = {
            format:      FORMAT,
            version:     VERSION,
            createdAt:   new Date().toISOString(),
            profileId:   profile.id,
            profileName: profile.name || '',
            tags:        profile.tags || [],
            planners:     docs(planners),
            transactions: docs(transactions),
            budgets:      docs(budgets)
        };

        const blob = new Blob([JSON.stringify(backup, null, 1)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        // A backup spans every planner, so it carries the profile's name
        a.download = dataFilename(`${profile.name || '프로필'} 전체백업`,
            backup.transactions.map(t => t.data.date), 'json');
        a.click();
        URL.revokeObjectURL(url);

        backedUp.add(profile.id);
        showToast(`백업 완료! 플래너 ${backup.planners.length}개, 기록 ${backup.transactions.length}건, 예산 ${backup.budgets.length}건`);
    } catch (e) {
        console.error(e);
        showToast('백업 실패', 'error');
    }
};

// ── Restore ──

window.restoreProfile = async (input) => {
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    const profile = state.currentProfile;
    if (!profile) { showToast('프로필을 먼저 선택해주세요', 'warn'); return; }

    let backup;
    try {
        backup = JSON.parse(await file.text());
    } catch {
        showToast('백업 파일을 읽을 수 없습니다', 'error');
        return;
    }
    if (backup?.format !== FORMAT || !Array.isArray(backup.transactions)) {
        showToast('steward 백업 파일이 아닙니다', 'warn');
        return;
    }

    const pid = profile.id;
    // Same profile: put every doc back under its own id (restoring twice just
    // rewrites the same docs). Another profile: fresh ids, so the original
    // profile's docs are never overwritten.
    const sameProfile = backup.profileId === pid;
    const newId = name => doc(collection(db, name)).id;

    // The backup's default planner becomes this profile's default planner
    const currentDefault = state.planners.find(p => p.isDefault);
    const plannerMap = new Map();
    const plannerDocs = [];
    backup.planners.forEach(({ id, data }) => {
        if (data.isDefault && currentDefault) { plannerMap.set(id, currentDefault.id); return; }
        const target = sameProfile ? id : newId('budgetPlanners');
        plannerMap.set(id, target);
        plannerDocs.push({ id: target, data: { ...fromJson(data), profileId: pid } });
    });
    const mapPlanner = id => (id && plannerMap.has(id) ? plannerMap.get(id) : id);

    const txDocs = backup.transactions.map(({ id, data }) => {
        const d = { ...fromJson(data), profileId: pid };
        if (d.plannerId) d.plannerId = mapPlanner(d.plannerId);
        if (d.importPlannerId) d.importPlannerId = mapPlanner(d.importPlannerId);
        return { id: sameProfile ? id : newId('transactions'), data: d };
    });

    const budgetDocs = (backup.budgets || []).map(({ id, data }) => {
        const d = { ...fromJson(data), profileId: pid };
        if (d.plannerId) d.plannerId = mapPlanner(d.plannerId);
        // Budget ids are profile_planner_category (see budget.js)
        return { id: sameProfile ? id : `${pid}_${d.plannerId}_${d.category}`, data: d };
    });

    const lines = [
        `백업(${backup.createdAt?.slice(0, 10) || '?'}, ${backup.profileName || '이름 없음'})을 '${profile.name}' 프로필에 복원합니다.`,
        '',
        `• 플래너 ${plannerDocs.length}개 (기본 플래너 제외)`,
        `• 기록 ${txDocs.length}건`,
        `• 예산 ${budgetDocs.length}건`
    ];
    lines.push('', sameProfile
        ? '같은 기록이 이미 있으면 백업 내용으로 덮어씁니다.'
        : '다른 프로필의 백업이라 새 기록으로 추가됩니다. 두 번 복원하면 중복됩니다.');
    if (!confirm(lines.join('\n'))) return;

    try {
        await commitInBatches([
            ...plannerDocs.map(p => b => b.set(doc(db, 'budgetPlanners', p.id), p.data)),
            ...txDocs.map(t => b => b.set(doc(db, 'transactions', t.id), t.data)),
            ...budgetDocs.map(x => b => b.set(doc(db, 'budgets', x.id), x.data))
        ]);

        // Tag list: keep the current tags and add the backup's
        const tags = [...new Set([...(profile.tags || []), ...(backup.tags || [])])];
        await updateDoc(doc(db, 'profiles', pid), { tags });
        profile.tags = tags;

        if (window.closeModal) window.closeModal('settings-modal');
        showToast(`복원 완료! 기록 ${txDocs.length}건`);
        if (window.initAppData) await window.initAppData();
    } catch (e) {
        console.error(e);
        showToast('복원 실패', 'error');
    }
};

// ── Empty the profile ──

window.wipeProfileData = async () => {
    const profile = state.currentProfile;
    if (!profile) { showToast('프로필을 먼저 선택해주세요', 'warn'); return; }
    if (!backedUp.has(profile.id)) {
        showToast('먼저 전체 백업을 받아주세요', 'warn');
        return;
    }

    try {
        const { planners, transactions, budgets } = await loadProfileDocs(profile.id);
        // The default planner stays (emptied), so the profile keeps working
        const extraPlanners = planners.docs.filter(d => !d.data().isDefault);

        if (!confirm(`'${profile.name}' 프로필의 데이터를 모두 삭제합니다.\n\n`
            + `• 기록 ${transactions.size}건\n• 예산 ${budgets.size}건\n• 플래너 ${extraPlanners.length}개 (기본 플래너는 비워서 남김)\n\n`
            + '되돌리려면 방금 받은 백업 파일로 복원해야 합니다. 계속할까요?')) return;

        const refs = [...transactions.docs, ...budgets.docs, ...extraPlanners].map(d => d.ref);
        await commitInBatches(refs.map(r => b => b.delete(r)));

        // Sanity check: nothing of the profile is left
        const left = await loadProfileDocs(profile.id);
        const remaining = left.transactions.size + left.budgets.size;

        if (window.closeModal) window.closeModal('settings-modal');
        showToast(remaining ? `삭제 후 ${remaining}건이 남아 있습니다` : '모든 데이터를 삭제했습니다', remaining ? 'warn' : undefined);
        if (window.initAppData) await window.initAppData();
    } catch (e) {
        console.error(e);
        showToast('삭제 실패', 'error');
    }
};
