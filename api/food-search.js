// api/food-search.js
// 지역 맛집 리스트 — "많이 평가받았고 평점도 높은 집"만 남깁니다.
//
// 1) 카카오맵 검색으로 "지역 + 메뉴" 키워드 여러 개를 동시에 조회 (한 번에 15곳, 평점·평가 수 포함)
// 2) 평가 수가 적으면 평점이 들쭉날쭉하므로 보정 평점(베이지안 평균)으로 줄 세우기
// 3) 평가 30개 이상 + 보정 평점 4.0 이상만 남김 (카카오맵은 점수가 짠 편이라 4점대면 확실한 맛집)
//    조건을 넘는 곳이 너무 적은 동네는 기준을 조금 낮추고 relaxed=true 로 알려줍니다.
// 카카오맵 응답을 못 받으면 예전 방식(네이버 지역검색 리뷰 많은 순)으로 대신 보여줍니다.
//
// 사용: /api/food-search?area=경기 수원시&kind=all
// kind: all | korean | meat | soup | seafood | noodle | chinese | japanese | western | snack | cafe | bakery | pub
// 필요 환경변수(대체 경로용): NAVER_CLIENT_ID, NAVER_CLIENT_SECRET

const KINDS = {
  all:      ['맛집', '한식 맛집', '고기 맛집', '국밥', '해산물 맛집', '중식 맛집', '일식 맛집', '양식 맛집', '분식 맛집', '노포 맛집'],
  korean:   ['한식 맛집', '한정식', '백반 맛집', '보쌈 족발', '찜 맛집', '비빔밥'],
  meat:     ['고기 맛집', '삼겹살', '갈비 맛집', '소고기 맛집', '곱창 막창', '닭갈비'],
  soup:     ['국밥', '해장국', '설렁탕 곰탕', '감자탕', '칼국수', '순대국'],
  seafood:  ['해산물 맛집', '횟집', '조개구이', '장어 맛집', '아구찜', '대게 맛집'],
  noodle:   ['냉면 맛집', '칼국수', '국수 맛집', '막국수', '라멘', '쌀국수'],
  chinese:  ['중식 맛집', '짜장면 맛집', '짬뽕 맛집', '탕수육', '딤섬', '마라탕'],
  japanese: ['일식 맛집', '초밥 맛집', '오마카세', '돈카츠', '라멘 맛집', '우동'],
  western:  ['양식 맛집', '파스타 맛집', '스테이크', '피자 맛집', '수제버거', '브런치'],
  snack:    ['분식 맛집', '떡볶이 맛집', '김밥 맛집', '만두 맛집', '순대 맛집', '튀김'],
  cafe:     ['카페', '디저트 카페', '뷰 카페', '대형 카페', '애견 카페', '빙수'],
  bakery:   ['빵집', '베이커리 카페', '소금빵', '도넛', '케이크 맛집', '베이글'],
  pub:      ['술집', '이자카야', '포차', '와인바', '막걸리', '호프'],
};

// 기준값 — 여기만 바꾸면 깐깐함을 조절할 수 있어요.
const PRIOR_MEAN = 3.5;   // 평가가 적을 때 끌어당길 기준 평점
const PRIOR_WEIGHT = 25;  // 평가 25개 분량만큼 기준 평점 쪽으로 보정
const STRICT = { minCount: 30, minScore: 4.0 };
const RELAXED = { minCount: 20, minScore: 3.8 };
const MIN_STRICT_RESULTS = 6;

const clean = (v) => String(v || '').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').trim();
const https = (u) => (u ? String(u).replace(/^http:\/\//, 'https://') : null);

async function kakaoSearch(query) {
  const url = 'https://search.map.kakao.com/mapsearch/map.daum?msFlag=A&sort=0&q=' + encodeURIComponent(query);
  const r = await fetch(url, {
    headers: {
      Referer: 'https://map.kakao.com/',
      'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36',
      Accept: 'application/json, text/javascript, */*',
    },
  });
  if (!r.ok) throw new Error('kakao ' + r.status);
  const json = await r.json();
  return Array.isArray(json.place) ? json.place : [];
}

export async function fromKakao(area, kind, debug = false) {
  const keywords = KINDS[kind];
  const settled = await Promise.allSettled(keywords.map((k) => kakaoSearch(`${area} ${k}`)));
  const ok = settled.filter((s) => s.status === 'fulfilled');
  if (!ok.length) throw new Error('kakao unavailable');

  const areaTail = area.split(/\s+/).pop().replace(/(특별시|광역시|특별자치시|특별자치도|도|전체)$/, '');
  const byId = new Map();
  settled.forEach((s) => {
    if (s.status !== 'fulfilled') return;
    s.value.forEach((p) => {
      if (!p || !p.confirmid || p.cate_name_depth1 !== '음식점') return;
      const address = p.new_address || p.address || '';
      if (areaTail && address && !address.includes(areaTail)) return;
      const prev = byId.get(p.confirmid);
      if (prev) { prev.hits += 1; return; }
      const rating = Number(p.rating_average) || 0;
      const ratingCount = Number(p.rating_count) || 0;
      byId.set(p.confirmid, {
        name: clean(p.name),
        category: [p.cate_name_depth1, p.cate_name_depth2, p.last_cate_name].filter(Boolean).join(' > '),
        address: address || null,
        tel: p.tel || null,
        rating,
        ratingCount,
        blogReviews: Number(p.reviewCount) || 0,
        image: https(p.img),
        kakaoId: String(p.confirmid),
        link: `https://place.map.kakao.com/${p.confirmid}`,
        hits: 1,
      });
    });
  });

  const scored = [...byId.values()].map((it) => {
    const score = (it.rating * it.ratingCount + PRIOR_MEAN * PRIOR_WEIGHT) / (it.ratingCount + PRIOR_WEIGHT);
    return { ...it, score: Math.round(score * 100) / 100 };
  });
  const pass = (c) => scored.filter((it) => it.ratingCount >= c.minCount && it.score >= c.minScore);
  let items = pass(STRICT);
  let relaxed = false;
  if (items.length < MIN_STRICT_RESULTS) {
    items = pass(RELAXED);
    relaxed = true;
  }
  // 보정 평점이 먼저, 같으면 평가가 많고 여러 메뉴 검색에 걸린 집이 위로
  const rank = (it) => it.score + Math.log10(1 + it.ratingCount) * 0.04 + (it.hits >= 2 ? 0.03 : 0);
  items.sort((a, b) => rank(b) - rank(a));
  return { items, relaxed, candidates: scored.length, all: debug ? scored : undefined };
}

async function fromNaver(area, kind) {
  const id = process.env.NAVER_CLIENT_ID;
  const secret = process.env.NAVER_CLIENT_SECRET;
  if (!id || !secret) return [];
  const queryOne = async (keyword) => {
    const url = 'https://openapi.naver.com/v1/search/local.json?display=5&start=1&sort=comment&query=' + encodeURIComponent(`${area} ${keyword}`);
    try {
      const r = await fetch(url, { headers: { 'X-Naver-Client-Id': id, 'X-Naver-Client-Secret': secret } });
      if (!r.ok) return [];
      const json = await r.json();
      return (json.items || []).map((it) => ({
        name: clean(it.title), category: clean(it.category) || null,
        address: it.roadAddress || it.address || null, link: it.link || null, tel: it.telephone || null,
      }));
    } catch (e) { return []; }
  };
  const results = await Promise.all(KINDS[kind].map(queryOne));
  const byKey = new Map();
  results.forEach((list, qi) => list.forEach((it, rank) => {
    if (!it.name) return;
    const key = it.name.replace(/\s/g, '') + '|' + (it.address || '').split(' ').slice(0, 3).join('');
    const score = (5 - rank) + (KINDS[kind].length - qi) * 0.1;
    const prev = byKey.get(key);
    if (prev) { prev.hits += 1; prev.score += score + 5; } else byKey.set(key, { ...it, hits: 1, score });
  }));
  const areaTail = area.split(/\s+/).pop().replace(/(특별시|광역시|특별자치시|특별자치도|도|전체)$/, '');
  return [...byKey.values()]
    .filter((it) => !areaTail || !it.address || it.address.includes(areaTail))
    .sort((a, b) => b.score - a.score)
    .map(({ score, ...rest }) => rest);
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  // 맛집 순위는 하루 단위로만 갱신해도 충분 — 호출량도 아낍니다.
  res.setHeader('Cache-Control', 's-maxage=86400, stale-while-revalidate=604800');

  const area = String(req.query.area || '').trim();
  const kind = KINDS[req.query.kind] ? req.query.kind : 'all';
  if (!area) return res.status(400).json({ error: 'area 파라미터가 필요합니다 (예: 경기 수원시).' });

  try {
    const { items, relaxed, candidates } = await fromKakao(area, kind);
    return res.status(200).json({
      area, kind, source: 'kakao', rated: true, relaxed, candidates,
      criteria: relaxed ? RELAXED : STRICT,
      total: items.length, items,
    });
  } catch (e) {
    const items = await fromNaver(area, kind);
    if (!items.length && !(process.env.NAVER_CLIENT_ID && process.env.NAVER_CLIENT_SECRET)) {
      return res.status(502).json({ error: '맛집 정보를 가져오지 못했어요.', detail: String(e) });
    }
    // 평점 정보를 못 받으면 아예 비워두기보단 예전 방식으로라도 보여줍니다 (rated=false)
    res.setHeader('Cache-Control', 's-maxage=600');
    return res.status(200).json({ area, kind, source: 'naver', rated: false, total: items.length, items });
  }
}
