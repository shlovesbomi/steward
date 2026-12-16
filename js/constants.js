import { state } from './state.js';

// Categories follow BankSalad (뱅크샐러드): 대분류 → its common 소분류.
// These are only the starting set — any category or 소분류 that shows up in
// the logs or budgets (e.g. a newer BankSalad export) is added on the fly.
export const BASE_EXPENSE_CATEGORIES = {
    '식비':      ['한식', '중식', '일식', '양식', '아시아음식', '고기', '치킨', '피자', '패스트푸드', '분식', '뷔페', '배달', '학교식당', '식재료'],
    '카페/간식': ['커피/음료', '베이커리', '디저트/떡', '아이스크림/빙수', '도넛/핫도그', '기타간식'],
    '술/유흥':   ['맥주/호프', '이자카야', '바(BAR)', '유흥시설'],
    '생활':      ['마트', '편의점', '생필품', '생활서비스', '가구/가전'],
    '온라인쇼핑': ['인터넷쇼핑', '결제/충전', '서비스구독'],
    '패션/쇼핑': ['패션', '백화점', '아울렛/몰', '스포츠의류'],
    '뷰티/미용': ['헤어샵', '화장품', '피부관리', '네일'],
    '교통':      ['대중교통', '택시', '시외버스', '철도', '항공'],
    '자동차':    ['주유', '주차', '정비/수리', '할부/리스', '차량보험', '통행료'],
    '주거/통신': ['월세', '관리비', '가스비', '전기세', '수도세', '휴대폰', '인터넷'],
    '의료/건강': ['병원', '치과', '이비인후과', '약국', '보조식품', '건강용품', '운동'],
    '금융':      ['은행', '카드', '이자/대출', '보험', '세금/과태료', '증권/투자'],
    '문화/여가': ['영화', '공연', '도서', '음악', '게임', '스포츠', '취미/체험'],
    '여행/숙박': ['여행', '숙박비', '해외결제'],
    '교육/학습': ['학원/강의', '교재', '시험/자격증'],
    '자녀/육아': [],
    '반려동물':  [],
    '경조/선물': ['기부/헌금', '선물', '경조사비'],
    '이체':      ['이체', '저축', '투자', '현금', '부모님 용돈', '모임/회비'],
    '미분류':    []
};
export const BASE_INCOME_CATEGORIES = ['급여', '상여', '사업수입', '용돈', '금융수입', '환급', '기타수입', '이체'];

const EXTRA_COLORS = ['#fca5a5', '#fdba74', '#bef264', '#6ee7b7', '#67e8f9', '#93c5fd', '#c4b5fd', '#f9a8d4'];
export const CAT_COLORS = [
    '#f87171', '#fb923c', '#fbbf24', '#a3e635', '#34d399',
    '#22d3ee', '#60a5fa', '#818cf8', '#a78bfa', '#e879f9',
    '#f472b6', '#2dd4bf', '#f59e0b', '#94a3b8', '#64748b',
    ...EXTRA_COLORS
];

function merged(base, type) {
    const seen = new Set(base);
    state.transactions.forEach(t => {
        if (t.type === type && t.category) seen.add(t.category);
    });
    if (type === 'expense') {
        Object.values(state.budgets).forEach(b => { if (b.category) seen.add(b.category); });
    }
    return [...seen];
}

// BankSalad categories plus any extra ones found in the data, '미분류' last
export function expenseCategories() {
    const cats = merged(Object.keys(BASE_EXPENSE_CATEGORIES), 'expense').filter(c => c !== '미분류');
    return [...cats, '미분류'];
}

export function incomeCategories() {
    return merged(BASE_INCOME_CATEGORIES, 'income');
}

// BankSalad 소분류 for a category plus any found in the logs
export function subCategoriesOf(cat) {
    const seen = new Set(BASE_EXPENSE_CATEGORIES[cat] || []);
    state.transactions.forEach(t => {
        if (t.type === 'expense' && t.category === cat && t.subCategory) seen.add(t.subCategory);
    });
    return [...seen];
}

export function getCatColor(cat) {
    if (cat === '미분류') return '#9ca3af';
    const idx = expenseCategories().indexOf(cat);
    if (idx >= 0 && idx < CAT_COLORS.length) return CAT_COLORS[idx];
    // Past the palette: a stable colour from the name
    let h = 0;
    for (const ch of String(cat)) h = (h * 31 + ch.charCodeAt(0)) % 360;
    return `hsl(${h}, 65%, 65%)`;
}
