import { state, filters, txInPlanner }        from './state.js';
import { fmt, ymToDisplay }                   from './utils.js';
import { expenseCategories, getCatColor }    from './constants.js';
import { buildDonutSlices, buildDonutSVGCircles } from './charts.js';

function getAvailableDashMonths() {
    if (!state.currentPlanner) return [];
    const plannerTx = state.transactions.filter(t => txInPlanner(t, state.currentPlanner));
    const monthSet = new Set(plannerTx.map(t => t.date?.slice(0, 7)).filter(Boolean));
    return [...monthSet].sort().reverse();
}

function getPlannerExpenses() {
    if (!state.currentPlanner) return [];
    return state.transactions.filter(t =>
        txInPlanner(t, state.currentPlanner) && t.type === 'expense'
    );
}

// Shared donut HTML builder — circles from charts.js, wrapper assembled here
function buildDonutHtml(slices, total, centerLabel, legendItemFn) {
    return `
        <div class="donut-wrap">
            <div class="donut-svg-wrap">
                <svg viewBox="0 0 200 200" width="160" height="160">
                    ${buildDonutSVGCircles(slices)}
                    <text x="100" y="93" text-anchor="middle" class="chart-center-label">${centerLabel}</text>
                    <text x="100" y="113" text-anchor="middle" class="chart-center-amount">${fmt(total)}</text>
                    <text x="100" y="128" text-anchor="middle" class="chart-center-unit">원</text>
                </svg>
            </div>
            <div class="donut-legend">${slices.map(legendItemFn).join('')}</div>
        </div>`;
}

function renderDashMonthNav() {
    const navEl = document.getElementById('dash-month-nav');
    if (!navEl) return;
    const months = getAvailableDashMonths();
    if (months.length === 0) { navEl.innerHTML = ''; return; }
    if (!months.includes(filters.dashboard.month)) filters.dashboard.month = months[0];
    navEl.innerHTML = `
        <div class="dash-month-bar">
            <span class="dash-month-label">${ymToDisplay(filters.dashboard.month)}</span>
        </div>
        <div class="month-chips-row">${months.map(ym => {
            const [y, m] = ym.split('-');
            return `<button class="month-chip${ym === filters.dashboard.month ? ' active' : ''}" onclick="setDashMonth('${ym}')">${y.slice(2)}.${m}</button>`;
        }).join('')}</div>`;
}

// ── Monthly donut chart ──

function renderMonthlyDonut() {
    const container = document.getElementById('dash-donut');
    if (!container) return;
    const expenses = getPlannerExpenses().filter(t => t.date?.startsWith(filters.dashboard.month));
    if (expenses.length === 0) {
        container.innerHTML = '<div class="empty-state" style="padding:16px;">이 월의 지출 내역이 없습니다</div>';
        return;
    }
    const catTotals = {};
    expenses.forEach(t => { catTotals[t.category] = (catTotals[t.category] || 0) + t.amount; });
    const total = Object.values(catTotals).reduce((s, v) => s + v, 0);
    const items = Object.entries(catTotals)
        .map(([cat, amount]) => ({ cat, amount, color: getCatColor(cat) }))
        .sort((a, b) => b.amount - a.amount);
    const slices = buildDonutSlices(items);
    const month  = filters.dashboard.month;
    container.innerHTML = buildDonutHtml(slices, total, '지출', s => `
        <div class="donut-legend-item cat-clickable" onclick="showCatTxModal('${s.cat}', '${month}')">
            <span class="donut-legend-dot" style="background:${s.color}"></span>
            <span class="donut-legend-cat">${s.cat}</span>
            <span class="donut-legend-pct">${((s.amount / total) * 100).toFixed(1)}%</span>
            <span class="donut-legend-amt">${fmt(s.amount)}원</span>
        </div>`);
}

// ── Recent 5-month stacked bar chart ──

function renderBar5() {
    const container = document.getElementById('dash-bar5');
    if (!container) return;
    const allExpenses = getPlannerExpenses();
    const monthSet = new Set(allExpenses.map(t => t.date?.slice(0, 7)).filter(Boolean));
    const months = [...monthSet].sort().slice(-5);
    if (months.length === 0) {
        container.innerHTML = '<div class="empty-state" style="padding:16px;">데이터가 없습니다</div>';
        return;
    }
    const data = {};
    months.forEach(m => { data[m] = {}; });
    allExpenses.forEach(t => {
        const m = t.date?.slice(0, 7);
        if (data[m]) data[m][t.category] = (data[m][t.category] || 0) + t.amount;
    });
    const totals   = months.map(m => Object.values(data[m]).reduce((s, v) => s + v, 0));
    const maxTotal = Math.max(...totals, 1);
    const catSet   = new Set();
    months.forEach(m => Object.keys(data[m]).forEach(c => catSet.add(c)));
    const activeCats = expenseCategories().filter(c => catSet.has(c));
    const BAR_MAX_H  = 130;
    const barsHtml = months.map((m, i) => {
        const total    = totals[i];
        const barH     = Math.round((total / maxTotal) * BAR_MAX_H);
        const [y, mo]  = m.split('-');
        const isActive = m === filters.dashboard.month;
        const segsHtml = activeCats
            .filter(c => (data[m][c] || 0) > 0)
            .sort((a, b) => (data[m][b] || 0) - (data[m][a] || 0))
            .map(c => {
                const amt = data[m][c];
                const h   = Math.round((amt / maxTotal) * BAR_MAX_H);
                const pct = total > 0 ? Math.round((amt / total) * 100) : 0;
                return `<div class="bar5-seg" style="height:${h}px;background:${getCatColor(c)}" title="${c} ${fmt(amt)}원 (${pct}%)"></div>`;
            }).join('');
        return `
        <div class="bar5-col${isActive ? ' active' : ''}" onclick="setDashMonth('${m}')">
            <div class="bar5-amount">${total > 0 ? fmt(total) : '-'}</div>
            <div class="bar5-spacer"></div>
            <div class="bar5-stack" style="height:${barH}px">${segsHtml}</div>
            <div class="bar5-month-lbl">${y.slice(2)}.${parseInt(mo)}월</div>
        </div>`;
    }).join('');
    const legendHtml = activeCats.map(c => `
        <div class="bar5-legend-item">
            <span class="bar5-legend-dot" style="background:${getCatColor(c)}"></span>
            <span>${c}</span>
        </div>`).join('');
    container.innerHTML = `
        <div class="bar5-chart-wrap"><div class="bar5-chart">${barsHtml}</div></div>
        <div class="bar5-legend">${legendHtml}</div>`;
}

// ── Budget vs actual comparison ──

function renderComparison() {
    const container = document.getElementById('dash-compare');
    if (!container) return;
    if (!state.currentPlanner) {
        container.innerHTML = '<div class="empty-state" style="padding:16px;">플래너를 선택해주세요</div>';
        return;
    }
    const pid     = state.currentPlanner.id;
    const month   = filters.dashboard.month;
    const monthTx = getPlannerExpenses().filter(t => t.date?.startsWith(month));
    const rows = expenseCategories().map(cat => {
        const planned = (state.budgets[`${pid}_${cat}`] || {}).amount || 0;
        const actual  = monthTx.filter(t => t.category === cat).reduce((s, t) => s + t.amount, 0);
        return { cat, planned, actual, diff: planned - actual };
    }).filter(r => r.planned > 0 || r.actual > 0);
    if (rows.length === 0) {
        container.innerHTML = '<div class="empty-state" style="padding:16px;">이 월의 데이터가 없습니다</div>';
        return;
    }
    const totalPlanned = rows.reduce((s, r) => s + r.planned, 0);
    const totalActual  = rows.reduce((s, r) => s + r.actual,  0);
    const totalDiff    = totalPlanned - totalActual;
    const totalDiffHtml = totalPlanned > 0
        ? totalDiff >= 0
            ? `<span class="compare-diff-under">▼ ${fmt(totalDiff)}원 남음</span>`
            : `<span class="compare-diff-over">▲ ${fmt(Math.abs(totalDiff))}원 초과</span>`
        : '<span class="compare-diff-none">-</span>';
    const summaryHtml = `
        <div class="compare-summary">
            <div class="compare-summary-item">
                <span class="compare-summary-label">예산 합계</span>
                <span class="compare-summary-val">${fmt(totalPlanned)}원</span>
            </div>
            <div class="compare-summary-item">
                <span class="compare-summary-label">실지출 합계</span>
                <span class="compare-summary-val" style="color:var(--expense)">${fmt(totalActual)}원</span>
            </div>
            <div class="compare-summary-item">
                <span class="compare-summary-label">차액</span>
                <span class="compare-summary-val">${totalDiffHtml}</span>
            </div>
        </div>`;
    if (filters.dashboard.compareView === 'block') {
        const blocksHtml = rows.map(({ cat, planned, actual, diff }) => {
            const pct       = planned > 0 ? Math.min(100, Math.round((actual / planned) * 100)) : 0;
            const over      = planned > 0 && actual > planned;
            const statusCls = over ? 'cblock-over' : pct > 80 ? 'cblock-warn' : planned > 0 ? 'cblock-ok' : '';
            const remainHtml = planned === 0
                ? `<span class="cblock-unset">예산 미설정</span>`
                : over
                    ? `<span class="cblock-over-text">▲ ${fmt(Math.abs(diff))}원 초과</span>`
                    : `<span class="cblock-remain-text">▼ ${fmt(diff)}원 남음</span>`;
            return `
            <div class="compare-block ${statusCls} cat-clickable" onclick="showCatTxModal('${cat}', '${month}')">
                <div class="cblock-name">${cat}</div>
                <div class="cblock-bar-bg"><div class="cblock-bar${over ? ' over' : pct > 80 ? ' warn' : ''}" style="width:${pct}%"></div></div>
                <div class="cblock-spent">${fmt(actual)}원 지출</div>
                <div class="cblock-remain">${remainHtml}</div>
            </div>`;
        }).join('');
        container.innerHTML = summaryHtml + `<div class="compare-block-grid">${blocksHtml}</div>`;
    } else {
        const rowsHtml = rows.map(({ cat, planned, actual, diff }) => {
            const pct  = planned > 0 ? Math.min(100, Math.round((actual / planned) * 100)) : 0;
            const over = planned > 0 && actual > planned;
            const diffHtml = planned === 0
                ? `<span class="compare-diff-none">예산 미설정</span>`
                : over
                    ? `<span class="compare-diff-over">▲ ${fmt(Math.abs(diff))}원 초과</span>`
                    : `<span class="compare-diff-under">▼ ${fmt(diff)}원 남음</span>`;
            return `
            <div class="compare-row cat-clickable" onclick="showCatTxModal('${cat}', '${month}')">
                <div class="compare-row-top">
                    <span class="compare-cat">${cat}</span>
                    <span class="compare-diff">${diffHtml}</span>
                </div>
                <div class="compare-amounts">
                    <span class="compare-planned">${planned > 0 ? fmt(planned) + '원' : '미설정'}</span>
                    <span class="compare-arrow">→</span>
                    <span class="compare-actual${over ? ' over' : ''}">${fmt(actual)}원</span>
                </div>
                ${planned > 0 ? `<div class="compare-bar-bg"><div class="compare-bar${over ? ' over' : pct > 80 ? ' warn' : ''}" style="width:${pct}%"></div></div>` : ''}
            </div>`;
        }).join('');
        container.innerHTML = summaryHtml + `<div class="compare-list">${rowsHtml}</div>`;
    }
}

// ── Category chart filter ──

function getFilteredCatExpenses(plannerTx) {
    const cf = filters.dashboard.catFilter;
    let expenses = plannerTx.filter(t => t.type === 'expense');
    if (cf.mode === 'month' && cf.month) {
        expenses = expenses.filter(t => t.date?.startsWith(cf.month));
    } else if (cf.mode === 'period' && cf.from && cf.to) {
        expenses = expenses.filter(t => t.date >= cf.from && t.date <= cf.to);
    }
    return expenses;
}

function renderCatChartFilter(plannerTx) {
    const el = document.getElementById('cat-chart-filter');
    if (!el) return;
    const cf = filters.dashboard.catFilter;
    const allMonths = [...new Set(
        plannerTx.map(t => t.date?.slice(0, 7)).filter(Boolean)
    )].sort().reverse();
    const modeBtn = (mode, label) =>
        `<button class="cat-filter-mode-btn${cf.mode === mode ? ' active' : ''}" onclick="setCatFilterMode('${mode}')">${label}</button>`;
    let extraHtml = '';
    if (cf.mode === 'month') {
        extraHtml = `<div class="month-chips-row" style="margin-top:8px;">${
            allMonths.map(ym => {
                const [y, m] = ym.split('-');
                return `<button class="month-chip${cf.month === ym ? ' active' : ''}" onclick="setCatFilterMonth('${ym}')">${y.slice(2)}.${m}</button>`;
            }).join('')
        }</div>`;
    } else if (cf.mode === 'period') {
        extraHtml = `
        <div class="cat-filter-period-row">
            <input type="date" id="cat-filter-from" class="cat-filter-date" value="${cf.from}" onchange="updateCatFilterPeriod()">
            <span class="cat-filter-sep">~</span>
            <input type="date" id="cat-filter-to"   class="cat-filter-date" value="${cf.to}"   onchange="updateCatFilterPeriod()">
        </div>`;
    }
    el.innerHTML = `
        <div class="cat-filter-modes">
            ${modeBtn('all',    '전체')}
            ${modeBtn('month',  '월별')}
            ${modeBtn('period', '기간')}
        </div>
        ${extraHtml}`;
}

// ── Main render ──

export function renderDashboard() {
    const dashInc       = document.getElementById('dash-income');
    const dashExp       = document.getElementById('dash-expense');
    const dashBal       = document.getElementById('dash-balance');
    const chartContainer = document.getElementById('cat-chart');

    if (!state.currentPlanner) {
        if (dashInc) dashInc.textContent = '0원';
        if (dashExp) dashExp.textContent = '0원';
        if (dashBal) dashBal.textContent = '0원';
        if (chartContainer) chartContainer.innerHTML = '<div class="empty-state" style="padding:20px;">플래너를 선택해주세요</div>';
        renderDashMonthNav();
        renderMonthlyDonut();
        renderBar5();
        renderComparison();
        return;
    }

    const plannerTx = state.transactions.filter(t => txInPlanner(t, state.currentPlanner));

    const income  = plannerTx.filter(t => t.type === 'income').reduce((s, t) => s + t.amount, 0);
    const expense = plannerTx.filter(t => t.type === 'expense').reduce((s, t) => s + t.amount, 0);
    const balance = income - expense;

    if (dashInc) dashInc.textContent = fmt(income) + '원';
    if (dashExp) dashExp.textContent = fmt(expense) + '원';
    if (dashBal) {
        if (balance > 0) {
            dashBal.textContent = '+' + fmt(balance) + '원';
            dashBal.style.color = '#3b82f6';
        } else if (balance < 0) {
            dashBal.textContent = '-' + fmt(Math.abs(balance)) + '원';
            dashBal.style.color = '#ef4444';
        } else {
            dashBal.textContent = '0원';
            dashBal.style.color = '#ffffff';
        }
    }

    renderCatChartFilter(plannerTx);

    if (chartContainer) {
        const expenses = getFilteredCatExpenses(plannerTx);
        if (expenses.length === 0) {
            chartContainer.innerHTML = '<div class="empty-state" style="padding:20px;">해당 기간의 지출 내역이 없습니다.</div>';
        } else {
            const catTotals = {};
            expenses.forEach(t => { catTotals[t.category] = (catTotals[t.category] || 0) + t.amount; });
            const total = expenses.reduce((s, t) => s + t.amount, 0);
            const items = Object.entries(catTotals)
                .map(([cat, amount]) => ({ cat, amount, color: getCatColor(cat) }))
                .sort((a, b) => b.amount - a.amount);
            const slices     = buildDonutSlices(items);
            const modalMonth = filters.dashboard.catFilter.mode === 'month' ? filters.dashboard.catFilter.month : '';
            chartContainer.innerHTML = buildDonutHtml(slices, total, '지출', s => `
                <div class="donut-legend-item cat-clickable" onclick="showCatTxModal('${s.cat}', '${modalMonth}')">
                    <span class="donut-legend-dot" style="background:${s.color}"></span>
                    <span class="donut-legend-cat">${s.cat}</span>
                    <span class="donut-legend-pct">${((s.amount / total) * 100).toFixed(1)}%</span>
                    <span class="donut-legend-amt">${fmt(s.amount)}원</span>
                </div>`);
        }
    }

    renderDashMonthNav();
    renderMonthlyDonut();
    renderBar5();
    renderComparison();
}

// ── Category transaction modal ──

window.showCatTxModal = (cat, month) => {
    if (!state.currentPlanner) return;
    let txList = state.transactions.filter(t =>
        txInPlanner(t, state.currentPlanner) &&
        t.type === 'expense' && t.category === cat
    );
    if (month) txList = txList.filter(t => t.date?.startsWith(month));
    txList = txList.sort((a, b) => b.date?.localeCompare(a.date));
    const total = txList.reduce((s, t) => s + t.amount, 0);

    const titleEl   = document.getElementById('cat-tx-modal-title');
    const summaryEl = document.getElementById('cat-tx-summary');
    const listEl    = document.getElementById('cat-tx-list');

    if (titleEl) {
        titleEl.textContent = month
            ? `${cat} · ${month.slice(0, 4)}년 ${parseInt(month.slice(5))}월`
            : `${cat} · 전체`;
    }
    if (summaryEl) {
        summaryEl.innerHTML = `<span class="cat-tx-total-label">합계</span><span class="cat-tx-total-val">${fmt(total)}원</span>`;
    }
    if (listEl) {
        if (txList.length === 0) {
            listEl.innerHTML = '<div class="empty-state" style="padding:20px;">내역이 없습니다</div>';
        } else {
            const grouped = {};
            txList.forEach(t => {
                if (!grouped[t.date]) grouped[t.date] = [];
                grouped[t.date].push(t);
            });
            listEl.innerHTML = Object.keys(grouped).sort((a, b) => b.localeCompare(a)).map(date => {
                const items = grouped[date].map(t => `
                    <div class="tx-item">
                        <div class="tx-info">
                            <span class="tx-cat">${t.category}</span>
                            <span class="tx-desc-text">${t.description || ''}</span>
                        </div>
                        <span class="tx-amount expense">-${fmt(t.amount)}원</span>
                    </div>`).join('');
                return `<div class="day-group"><div class="day-header">${date}</div>${items}</div>`;
            }).join('');
        }
    }
    document.getElementById('cat-tx-modal')?.classList.add('open');
};

window.closeCatTxModal = () => {
    document.getElementById('cat-tx-modal')?.classList.remove('open');
};

window.setDashMonth = (ym) => {
    filters.dashboard.month = ym;
    renderDashMonthNav();
    renderMonthlyDonut();
    renderBar5();
    renderComparison();
};

window.setCompareView = (view) => {
    filters.dashboard.compareView = view;
    document.getElementById('btn-compare-row-view')?.classList.toggle('active', view === 'row');
    document.getElementById('btn-compare-block-view')?.classList.toggle('active', view === 'block');
    renderComparison();
};

window.setCatFilterMode = (mode) => {
    filters.dashboard.catFilter = { mode, month: '', from: '', to: '' };
    renderDashboard();
};

window.setCatFilterMonth = (ym) => {
    filters.dashboard.catFilter = { mode: 'month', month: ym, from: '', to: '' };
    renderDashboard();
};

window.updateCatFilterPeriod = () => {
    const from = document.getElementById('cat-filter-from')?.value || '';
    const to   = document.getElementById('cat-filter-to')?.value   || '';
    filters.dashboard.catFilter.from = from;
    filters.dashboard.catFilter.to   = to;
    renderDashboard();
};
