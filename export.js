// 회의 자료 내보내기: 인터넷 없이 열리는 HTML 한 개와 서식이 들어간 엑셀 한 개를 기기 안에서 만듭니다.
// 서버로 보내는 것은 없으며, 만든 파일은 공유(메일 첨부)하거나 저장할 수 있습니다.

const STATUS = { progress: '진행 중', hold: '보류', done: '완료' };
const STATUS_KEYS = ['progress', 'hold', 'done'];
const PRIORITY = { high: '높음', normal: '보통', low: '낮음' };
const ORIGIN = { in: '조합 요청', out: '노경 필요' };
const og = (r) => (r && r.origin === 'out' ? 'out' : 'in');
const tgList = (r) => (Array.isArray(r.targets) ? r.targets : (r.channel ? [r.channel] : []));
const fuTg = (f) => (Array.isArray(f.targets) ? f.targets.filter(Boolean) : (f.target ? [f.target] : []));
const covered = (r) => new Set((r.followups || []).flatMap(fuTg));
const fuPeople = (f, nameOf) => (Array.isArray(f.people) && f.people.length ? f.people.join(', ') : (f.byName || nameOf(f.by)));
const SOON_DAYS = 7;

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const daysBetween = (from, to) => Math.round((new Date(to + 'T00:00:00') - new Date(from + 'T00:00:00')) / 86400000);
const shortDate = (s) => (s ? `${Number(s.slice(5, 7))}.${Number(s.slice(8, 10))}` : '');
const fullDate = (s) => {
  if (!s) return '';
  const d = new Date(s + 'T00:00:00');
  return `${d.getFullYear()}.${d.getMonth() + 1}.${d.getDate()}(${'일월화수목금토'[d.getDay()]})`;
};
const oneLine = (t, n) => { const x = String(t || '').replace(/\s+/g, ' ').trim(); return x.length > n ? x.slice(0, n) + '…' : x; };
const sortedFus = (r, desc) => (r.followups || []).slice().sort((a, b) => {
  const c = (a.date || '').localeCompare(b.date || '') || (a.at || '').localeCompare(b.at || '');
  return desc ? -c : c;
});

function dueInfo(r, today) {
  if (!r.dueDate || r.status === 'done') return null;
  const d = daysBetween(today, r.dueDate);
  if (d < 0) return { cls: 'over', text: `${-d}일 지남` };
  if (d === 0) return { cls: 'soon', text: '오늘 납기' };
  if (d <= SOON_DAYS) return { cls: 'soon', text: `D-${d}` };
  return { cls: '', text: `D-${d}` };
}

// 기록을 미해결, 해결, 보관(미해결인 채로 보관)으로 나누고 통계를 계산합니다.
function prepare(records, now) {
  const today = ymd(now);
  const byDue = (a, b) => (a.dueDate || '9999').localeCompare(b.dueDate || '9999') || (b.date || '').localeCompare(a.date || '');
  const open = records.filter((r) => r.status !== 'done' && !r.archived).sort(byDue);
  const done = records.filter((r) => r.status === 'done').sort((a, b) => (b.completedAt || '').localeCompare(a.completedAt || '') || (b.date || '').localeCompare(a.date || ''));
  const shelved = records.filter((r) => r.status !== 'done' && r.archived).sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  const over = open.filter((r) => r.dueDate && r.dueDate < today);
  const soon = open.filter((r) => r.dueDate && r.dueDate >= today && daysBetween(today, r.dueDate) <= SOON_DAYS);
  const lead = done.filter((r) => r.date && r.completedAt).map((r) => Math.max(0, daysBetween(r.date, r.completedAt)));
  const avgLead = lead.length ? Math.round((lead.reduce((a, b) => a + b, 0) / lead.length) * 10) / 10 : null;
  const doneDue = done.filter((r) => r.dueDate && r.completedAt);
  const onTimeRate = doneDue.length ? Math.round((doneDue.filter((r) => r.completedAt <= r.dueDate).length / doneDue.length) * 100) : null;
  const group = (list, key, blank) => { const m = new Map(); list.forEach((r) => { const k = r[key] || blank; m.set(k, (m.get(k) || 0) + 1); }); return m; };
  const live = records.filter((r) => !r.archived);
  const byStatus = STATUS_KEYS.map((k) => ({ label: STATUS[k], n: live.filter((r) => r.status === k).length, tone: k === 'done' ? 'ok' : '' }));
  const owOpen = group(open, 'owner', '미정'); const owOver = group(over, 'owner', '미정');
  const byOwner = [...owOpen.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => ({ label: k, n, extra: owOver.get(k) || 0 }));
  const countTargets = (list) => { const m = new Map(); list.forEach((r) => (tgList(r).length ? tgList(r) : ['미입력']).forEach((k) => m.set(k, (m.get(k) || 0) + 1))); return m; };
  const chAll = countTargets(live); const chOpen = countTargets(open);
  const byChannel = [...chAll.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => ({ label: k, n, extra: chOpen.get(k) || 0 }));
  const byOrigin = ['in', 'out'].map((k) => {
    const a = live.filter((r) => og(r) === k); const o = open.filter((r) => og(r) === k);
    return { key: k, label: ORIGIN[k], n: a.length, open: o.length, over: over.filter((r) => og(r) === k).length, soon: soon.filter((r) => og(r) === k).length, done: a.filter((r) => r.status === 'done').length };
  });
  const hasCat = live.some((r) => r.category);
  const catAll = group(live, 'category', '미분류'); const catOpen = group(open, 'category', '미분류');
  const byCat = [...catAll.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => ({ label: k, n, extra: catOpen.get(k) || 0 }));
  return { today, open, done, shelved, over, soon, avgLead, onTimeRate, byStatus, byOwner, byChannel, byOrigin, byCat, hasCat, total: records.length };
}

// ──────────────────────────────────────────────────────────────
// HTML 회의 자료 (파일 한 개, 외부 연결 없음, 읽기 전용)
// ──────────────────────────────────────────────────────────────
const HTML_CSS = `
:root{--bg:#faf7f2;--surface:#fff;--ink:#2b2622;--ink2:#2f2a24;--tint:#f3ede0;--tint2:#f8f4ec;--accent:#b08d4f;--accent-text:#9a7636;--text:#463f37;--text2:#6f675e;--text3:#8a8177;--text4:#a89e8d;--line:#e8e1d6;--line-soft:#f1ece2;--line-dash:#d8cfbf;--ok:#4a7c59;--ok-bg:#edf3ee;--ok-text:#35603f;--danger:#b5424e;--danger-bg:#f9e9ea;--hot:#c2410c;--hot-bg:#fff1e7;--info-bg:#f6efe0;--info-text:#7a5f2a}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font-family:'Pretendard','맑은 고딕','Malgun Gothic','Apple SD Gothic Neo',sans-serif;font-size:14px;line-height:1.5;word-break:keep-all;overflow-wrap:anywhere}
.wrap{max-width:1500px;margin:0 auto;padding:0 28px 60px}
.top{position:sticky;top:0;z-index:5;background:var(--bg);border-bottom:1px solid var(--line);padding:14px 28px 10px}
.top-in{max-width:1444px;margin:0 auto;display:flex;align-items:center;gap:14px;flex-wrap:wrap}
h1{margin:0;font-size:22px;font-weight:800}
.meta{font-size:12.5px;color:var(--text3)}
.sp{flex:1}
.tools{display:flex;gap:6px;align-items:center;flex-wrap:wrap}
.tools input{font:inherit;font-size:13.5px;border:1px solid var(--line);background:#fff;padding:7px 10px;border-radius:3px;width:220px;outline:none}
.tools input:focus{border-color:var(--accent)}
.tools button,.tools a{font:inherit;font-size:13px;font-weight:700;border:1px solid var(--line);background:#fff;color:var(--text2);padding:7px 11px;border-radius:3px;cursor:pointer;text-decoration:none}
.tools a.nav{background:var(--ink);border-color:var(--ink);color:#fff}
h2{font-size:16px;font-weight:800;margin:26px 2px 8px;display:flex;align-items:baseline;gap:8px}
h2 small{font-size:12px;font-weight:700;color:var(--text4)}
h2.alert{color:var(--danger)}
.summary{background:var(--ink);color:#fff;border-radius:4px;padding:16px 18px 14px;margin-top:18px}
.summary .s-head{display:flex;align-items:baseline;gap:8px;margin-bottom:12px}
.summary .s-head b{font-size:15px}
.summary .s-head span{font-size:12px;color:#c9bda6}
.s-grid{display:grid;grid-template-columns:repeat(4,1fr);gap:8px}
.s-cell{background:rgba(255,255,255,.1);border-radius:3px;padding:13px 16px 11px}
.s-cell .v{display:block;font-size:34px;font-weight:800;line-height:1.15;font-variant-numeric:tabular-nums}
.s-cell .k{display:block;font-size:12.5px;color:#c9bda6;font-weight:600;margin-top:2px}
.s-cell.alert .v{color:#f2a3aa}.s-cell.warn .v{color:#f5c48f}
.kpis{display:grid;grid-template-columns:repeat(4,1fr);border:1px solid var(--line);border-top:2px solid var(--ink);background:#fff;margin-top:13px}
.kpi{padding:13px 18px;border-right:1px solid var(--line);display:flex;flex-direction:column;gap:2px}
.kpi:last-child{border-right:0}
.kpi .k{font-size:11.5px;font-weight:700;color:var(--text3)}
.kpi .v{font-size:28px;font-weight:800;font-variant-numeric:tabular-nums;line-height:1.2}
.kpi .v small{font-size:12px;font-weight:700;color:var(--text3);margin-left:2px}
.stat-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:0 20px}
table.stat{width:100%;border-collapse:collapse;background:#fff;border:1px solid var(--line);border-top:2px solid var(--ink);font-size:13px}
table.stat thead th{background:var(--tint);font-size:11.5px;font-weight:800;color:var(--text2);padding:7px 12px;text-align:left;border-bottom:1px solid var(--line-dash);white-space:nowrap}
table.stat thead th.r{text-align:right;width:70px}
table.stat tbody th{text-align:left;font-weight:700;color:var(--ink2);padding:8px 12px;white-space:nowrap;width:1%;border-bottom:1px solid var(--line-soft)}
table.stat td{padding:8px 12px;border-bottom:1px solid var(--line-soft)}
table.stat tr:last-child th,table.stat tr:last-child td{border-bottom:0}
table.stat td.b{padding-left:0}
table.stat .bar{display:block;height:8px;background:var(--tint2)}
table.stat .bar i{display:block;height:100%;background:var(--accent)}
table.stat .bar i.ok{background:var(--ok)}
table.stat td.n{text-align:right;font-weight:800;font-variant-numeric:tabular-nums}
table.stat td.n.bad{color:var(--danger)}table.stat td.n.zero{color:#c3bcae;font-weight:400}
.cols{display:grid;grid-template-columns:64px 118px 96px minmax(0,1.5fr) 70px 132px 96px minmax(0,1fr);gap:0}
.list{border:1px solid var(--line);border-top:2px solid var(--ink);background:#fff}
.list.alert{border-top-color:var(--danger)}
.head{background:var(--tint);border-bottom:1px solid var(--line-dash);font-size:12px;font-weight:800;color:var(--text2)}
.head span,.rec summary > span{padding:9px 12px;border-right:1px solid var(--line-soft);min-width:0}
.head span:last-child,.rec summary > span:last-child{border-right:0}
.rec{border-bottom:1px solid var(--line)}
.rec:last-child{border-bottom:0}
.rec summary{list-style:none;cursor:pointer;font-size:13.5px;color:var(--text)}
.rec summary::-webkit-details-marker{display:none}
.rec summary:hover{background:#fcfaf5}
.rec[open] summary{background:#faf3e4}
.rec .d{color:var(--accent-text);font-weight:700;font-variant-numeric:tabular-nums;white-space:nowrap}
.rec .t{font-weight:800;color:var(--ink2);font-size:14px}
.rec .t .snip{display:block;font-weight:400;font-size:12.5px;color:var(--text3);margin-top:2px}
.rec .fu{color:var(--text3);font-size:12.5px}
.rec .fu b{color:var(--accent-text)}
.rec .t::before{content:'▸';display:inline-block;width:14px;color:var(--text4);font-weight:400}
.rec[open] .t::before{content:'▾'}
.pri{color:var(--danger)}
.tag,.st,.due{display:inline-block;border-radius:3px;padding:1px 8px;font-size:11px;font-weight:800;white-space:nowrap}
.tag{background:var(--tint);color:#5c5449;font-weight:700}
.tag.og{background:#fff;color:#9a7636;border:1px solid #b08d4f;padding:1px 6px;border-radius:3px;font-size:11px}
.tag.og.og-in{background:#2b2622;color:#fff;border-color:#2b2622}.tag.sc{background:transparent;color:#b5424e;border:1px solid #b5424e}
.tg{display:inline-block;font-size:12px;font-weight:700;color:#6f675e;border:1px solid var(--line);background:#fff;border-radius:3px;padding:1px 6px;margin:1px 4px 1px 0;white-space:nowrap}
.tg.ok{color:#35603f;background:#edf3ee;border-color:transparent}
.og-panels{display:grid;grid-template-columns:1fr 1fr;gap:14px;margin-top:18px}.og-panels .summary{margin-top:0}
.summary.og-out{background:#fff;color:var(--ink);border:1px solid var(--ink)}.summary.og-out .s-head span{color:#8a8177}
.summary.og-out .s-cell{background:#f8f4ec}.summary.og-out .s-cell .k{color:#6f675e}
.summary.og-out .s-cell.alert .v{color:#b5424e}.summary.og-out .s-cell.warn .v{color:#c2410c}
.tl .who{font-size:12px;color:#8a8177;margin-top:2px}
@media(max-width:900px){.og-panels{grid-template-columns:1fr}}
.st-received{background:var(--info-bg);color:var(--info-text)}.st-progress{background:#e9eef7;color:#2f4f86}.st-done{background:var(--ok-bg);color:var(--ok-text)}.st-hold{background:#efebe6;color:var(--text2)}
.due{background:var(--tint2);color:var(--text2);font-variant-numeric:tabular-nums}
.due.over{background:var(--danger-bg);color:var(--danger)}.due.soon{background:var(--hot-bg);color:var(--hot)}.due.ok{background:var(--ok-bg);color:var(--ok-text)}
.body{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:28px;padding:14px 20px 18px;background:#fdfbf6;border-top:1px solid var(--line-soft);border-left:3px solid var(--accent)}
.eyebrow{font-size:12px;font-weight:800;letter-spacing:.1em;color:var(--accent);margin:0 2px 8px}
.box{background:#fff;border:1px solid var(--line);border-radius:4px;padding:13px 16px;margin-bottom:12px}
.text{white-space:pre-wrap;font-size:14.5px;line-height:1.75;color:var(--text)}
.info{background:var(--tint2);border-radius:3px;padding:2px 14px}
.info div{display:flex;gap:10px;padding:8px 0;border-bottom:1px dashed #efe8dc;font-size:13.5px}
.info div:last-child{border-bottom:0}
.info .k{width:74px;flex:none;font-size:12px;font-weight:700;color:var(--text3)}
.info .v{font-weight:600;color:var(--ink2)}
.tl{list-style:none;margin:0;padding:0}
.tl li{position:relative;padding:0 0 13px 20px}
.tl li::before{content:'';position:absolute;left:4px;top:7px;width:8px;height:8px;border-radius:50%;background:var(--accent)}
.tl li::after{content:'';position:absolute;left:7.5px;top:18px;bottom:0;width:1px;background:var(--line)}
.tl li:last-child{padding-bottom:0}.tl li:last-child::after{display:none}
.tl .h{font-size:12px;color:var(--text4)}
.tl .h b{color:var(--accent-text);font-weight:800;margin-right:8px;font-variant-numeric:tabular-nums}
.tl .x{white-space:pre-wrap;font-size:13.5px;line-height:1.65;color:var(--text);margin-top:2px}
.empty{text-align:center;font-size:13px;color:var(--text4);padding:20px 8px}
.foot{font-size:11.5px;color:var(--text4);margin-top:26px;line-height:1.7}
.hide{display:none}
#open,#done{display:block;scroll-margin-top:70px}h2[id]{scroll-margin-top:70px}
@media (max-width:900px){
  .s-grid,.kpis{grid-template-columns:repeat(2,1fr)}.kpi:nth-child(2n){border-right:0}.kpi:nth-child(-n+2){border-bottom:1px solid var(--line)}
  .stat-grid,.body{grid-template-columns:1fr}
  .head{display:none}
  .rec summary.cols{display:flex;flex-wrap:wrap;gap:4px 8px;padding:10px 12px;align-items:center}
  .rec summary > span{padding:0;border:0}
  .rec summary .t{order:9;flex:1 1 100%}.rec summary .fu{display:none}
}
@media print{
  body{background:#fff;font-size:12px}
  .rec{break-inside:avoid}
  .summary,.s-cell,.head,table.stat thead th,.bar i,.st,.due,.tag,.tg{-webkit-print-color-adjust:exact;print-color-adjust:exact}
}
.shell{display:grid;grid-template-columns:232px minmax(0,1fr);min-height:100vh}
.side{position:sticky;top:0;height:100vh;background:#fff;border-right:1px solid var(--line);padding:18px 14px;display:flex;flex-direction:column}
.brand{padding:4px 6px 18px}
.brand b{display:block;font-size:15px;font-weight:800;line-height:1.25}
.brand span{font-size:11px;color:var(--text4)}
.side-nav{display:flex;flex-direction:column;gap:2px}
.side-nav button{display:flex;align-items:center;gap:10px;border:0;background:none;border-radius:3px;padding:10px 12px;font:inherit;font-size:14px;font-weight:600;color:var(--text2);text-align:left;cursor:pointer}
.side-nav button:hover{background:var(--tint2)}
.side-nav button.on{background:var(--ink);color:#fff;font-weight:700}
.side-nav .badge{margin-left:auto;min-width:20px;height:20px;padding:0 6px;border-radius:999px;background:var(--danger);color:#fff;font-size:11px;font-weight:800;line-height:20px;text-align:center}
.side-nav .cnt{margin-left:auto;font-size:12px;font-weight:700;opacity:.6}
.side-foot{margin-top:auto;font-size:11px;color:var(--text4);padding:0 6px;line-height:1.6}
.side-foot b{display:block;color:var(--text);font-size:12.5px}
.main{min-width:0}
.topbar{position:sticky;top:0;z-index:5;background:var(--bg);display:flex;align-items:center;gap:10px;padding:16px 28px 12px;border-bottom:1px solid var(--line)}
.topbar h1{font-size:22px}
.topbar button{font:inherit;font-size:13px;font-weight:700;border:1px solid var(--line);background:#fff;color:var(--text2);padding:7px 11px;border-radius:3px;cursor:pointer}
.view{padding:6px 28px 50px}
.js .view[hidden]{display:none}
.toolbar{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:12px 0}
.toolbar input{font:inherit;font-size:14px;border:1px solid var(--line);background:#fff;padding:9px 12px;border-radius:3px;width:320px;outline:none}
.toolbar input:focus{border-color:var(--accent)}
.seg{display:inline-flex;background:var(--tint);border-radius:3px;padding:3px;gap:2px}
.seg button,.chip{font:inherit;font-size:13px;font-weight:700;border:0;background:none;border-radius:3px;padding:7px 13px;color:var(--text2);cursor:pointer;white-space:nowrap}
.seg button.on{background:var(--ink);color:#fff}
.chips{display:flex;gap:6px;flex-wrap:wrap}
.chip{border:1px solid var(--line);background:#fff;font-weight:600}
.chip.on{background:var(--accent);border-color:var(--accent);color:#fff}
.toolbar .count{margin-left:auto;font-size:12px;font-weight:700;color:var(--text4)}
.none-msg{display:none}
.list.is-empty .none-msg{display:block}
.print-title{display:none}
@media (max-width:900px){
  .shell{display:block}.side{position:static;height:auto;flex-direction:row;align-items:center;gap:10px;padding:10px 14px;border-right:0;border-bottom:1px solid var(--line)}
  .brand{padding:0}.brand span,.side-foot{display:none}.side-nav{flex-direction:row;margin-left:auto}
  .topbar{padding:12px 14px 8px}.view{padding:6px 14px 40px}.toolbar input{width:100%}
}
@media print{
  .side,.toolbar,.topbar button{display:none}.shell{display:block}.topbar{position:static}
  .js .view[hidden]{display:block}.print-title{display:block;font-size:16px;font-weight:800;margin:22px 0 4px}
  .rec.hide{display:block}
}`;

const HTML_JS = `
(function(){
  document.documentElement.className='js';
  var $=function(q,el){return (el||document).querySelector(q);};
  var $$=function(q,el){return [].slice.call((el||document).querySelectorAll(q));};
  var titles={overview:'개요',records:'소통 기록'};
  function show(name){
    if(!titles[name]) name='overview';
    $$('.view').forEach(function(v){v.hidden=v.id!=='view-'+name;});
    $$('.side-nav button').forEach(function(b){b.classList.toggle('on',b.getAttribute('data-view')===name);});
    $('#viewTitle').textContent=titles[name];
    $('#recTools').style.display=name==='records'?'':'none';
    window.scrollTo(0,0);
  }
  $$('.side-nav button').forEach(function(b){b.onclick=function(){location.hash=b.getAttribute('data-view');};});
  window.addEventListener('hashchange',function(){show(location.hash.slice(1));});
  var recs=$$('#view-records details.rec');
  var state={status:'open',cat:'',origin:'',q:''};
  function apply(){
    var n=0;
    recs.forEach(function(d){
      var st=d.getAttribute('data-status');
      var ok=(state.status==='all'||(state.status==='open'?st!=='done':st===state.status))
        &&(!state.cat||d.getAttribute('data-cat')===state.cat)
        &&(!state.origin||d.getAttribute('data-origin')===state.origin)
        &&(!state.q||d.textContent.toLowerCase().indexOf(state.q)>=0);
      d.classList.toggle('hide',!ok); if(ok) n++;
    });
    $('#count').textContent=n+'건';
    $('#recList').classList.toggle('is-empty',n===0);
  }
  $$('#statusSeg button').forEach(function(b){b.onclick=function(){state.status=b.getAttribute('data-v');$$('#statusSeg button').forEach(function(x){x.classList.toggle('on',x===b);});apply();};});
  $$('#catChips .chip').forEach(function(b){b.onclick=function(){state.cat=b.getAttribute('data-v');$$('#catChips .chip').forEach(function(x){x.classList.toggle('on',x===b);});apply();};});
  $$('#originSeg button').forEach(function(b){b.onclick=function(){state.origin=b.getAttribute('data-v');$$('#originSeg button').forEach(function(x){x.classList.toggle('on',x===b);});apply();};});
  $('#q').oninput=function(){state.q=this.value.trim().toLowerCase();apply();};
  // 개요의 줄을 누르면 기록 탭에서 같은 기록을 펼쳐서 보여 줍니다.
  $$('#view-overview [data-open]').forEach(function(a){a.onclick=function(){
    var id=a.getAttribute('data-open');
    state.status='all';state.cat='';state.origin='';state.q='';$('#q').value='';
    $$('#originSeg button').forEach(function(x){x.classList.toggle('on',!x.getAttribute('data-v'));});
    $$('#statusSeg button').forEach(function(x){x.classList.toggle('on',x.getAttribute('data-v')==='all');});
    $$('#catChips .chip').forEach(function(x){x.classList.toggle('on',!x.getAttribute('data-v'));});
    apply(); location.hash='records'; show('records');
    var d=document.getElementById('rec-'+id); if(d){d.open=true;d.scrollIntoView({block:'center'});}
  };});
  function setAll(open){recs.forEach(function(d){if(!d.classList.contains('hide'))d.open=open;});}
  $('#openAll').onclick=function(){setAll(true);};
  $('#closeAll').onclick=function(){setAll(false);};
  $('#print').onclick=function(){window.print();};
  window.addEventListener('beforeprint',function(){recs.forEach(function(d){d.open=true;});});
  apply(); show(location.hash.slice(1)||'overview');
})();`;

function statTable(head, rows, emptyText, extraCls) {
  if (!rows.length) return `<div class="list"><div class="empty">${emptyText}</div></div>`;
  const max = Math.max(1, ...rows.map((x) => x.n));
  return `<table class="stat"><thead><tr><th colspan="2">${head[0]}</th>${head.slice(1).map((h) => `<th class="r">${h}</th>`).join('')}</tr></thead><tbody>${rows.map((x) => `<tr><th>${esc(x.label)}</th><td class="b"><span class="bar"><i class="${x.tone || ''}" style="width:${(x.n / max) * 100}%"></i></span></td><td class="n">${x.n}</td>${x.extra === undefined ? '' : `<td class="n ${extraCls ? (x.extra ? 'bad' : 'zero') : ''}">${x.extra}</td>`}</tr>`).join('')}</tbody></table>`;
}

const tgCells = (r) => { const c = covered(r); return tgList(r).map((t) => `<span class="tg${c.has(t) ? ' ok' : ''}">${c.has(t) ? '✓ ' : ''}${esc(t)}</span>`).join(''); };
function recHTML(r, P, nameOf) {
  const due = dueInfo(r, P.today);
  const fus = sortedFus(r, true); const lf = fus[0];
  const dueCell = r.dueDate
    ? `${shortDate(r.dueDate)} ${r.status === 'done' ? (r.completedAt ? `<span class="due ${r.completedAt <= r.dueDate ? 'ok' : 'over'}">${r.completedAt <= r.dueDate ? '준수' : `${daysBetween(r.dueDate, r.completedAt)}일 초과`}</span>` : '') : (due ? `<span class="due ${due.cls}">${due.text}</span>` : '')}`
    : '<span style="color:#c3bcae">-</span>';
  return `<details class="rec" id="rec-${esc(r.id)}" data-status="${esc(r.status)}" data-origin="${og(r)}" data-cat="${esc(r.category || '')}"><summary class="cols">
    <span class="d">${shortDate(r.date)}</span><span>${tgCells(r)}</span><span>${r.category ? `<span class="tag">${esc(r.category)}</span>` : ''}</span>
    <span class="t">${r.priority === 'high' ? '<span class="pri" title="중요">● </span>' : ''}<span class="tag og og-${og(r)}">${ORIGIN[og(r)]}</span>${r.scope === 'private' ? ' <span class="tag sc">담당자 전용</span>' : ''} ${esc(r.title)}${r.content ? `<span class="snip">${esc(oneLine(r.content, 150))}</span>` : ''}</span>
    <span><span class="st st-${r.status}">${STATUS[r.status] || ''}</span></span><span>${dueCell}</span><span>${esc(r.owner)}</span>
    <span class="fu">${lf ? `<b>${shortDate(lf.date)}</b> ${esc(oneLine(lf.text, 90))}` : ''}</span></summary>
    <div class="body">
      <div><div class="eyebrow">내용</div><div class="box"><div class="text">${r.content ? esc(r.content) : '<span style="color:#a89e8d">상세 내용이 없습니다.</span>'}</div></div>
        <div class="info">
          <div><span class="k">구분</span><span class="v">${ORIGIN[og(r)]}</span></div>
          <div><span class="k">등록일</span><span class="v">${fullDate(r.date)}</span></div>
          <div><span class="k">대상자</span><span class="v">${tgCells(r) || '-'}</span></div>
          <div><span class="k">납기일</span><span class="v">${r.dueDate ? fullDate(r.dueDate) : '없음'}</span></div>
          <div><span class="k">F/up 담당</span><span class="v">${esc(r.owner) || '미정'}</span></div>
          <div><span class="k">중요도</span><span class="v">${PRIORITY[r.priority || 'normal']}</span></div>
          ${r.category ? `<div><span class="k">카테고리</span><span class="v">${esc(r.category)}</span></div>` : ''}
          ${r.completedAt ? `<div><span class="k">완료일</span><span class="v">${fullDate(r.completedAt)}</span></div>` : ''}
          <div><span class="k">등록</span><span class="v">${esc(nameOf(r.createdBy))}</span></div>
        </div></div>
      <div><div class="eyebrow">F/UP 내역 · ${fus.length}건</div><div class="box">${fus.length ? `<ul class="tl">${fus.map((f) => `<li><div class="h"><b>${fullDate(f.date)}</b>${fuTg(f).map((t) => `<span class="tg ok">${esc(t)}</span>`).join('')}</div><div class="who">소통한 인원: ${esc(fuPeople(f, nameOf))}</div><div class="x">${esc(f.text)}</div></li>`).join('')}</ul>` : '<div class="empty">아직 F/up 내역이 없습니다.</div>'}</div>${r.note ? `<div class="eyebrow" style="margin-top:14px">비고</div><div class="box"><div class="text">${esc(r.note)}</div></div>` : ''}</div>
    </div></details>`;
}

// 개요의 "납기가 지난 기록" 표: 줄을 누르면 기록 탭에서 해당 기록이 펼쳐집니다.
function overRowsHTML(list, P) {
  return `<div class="list alert"><div class="head cols"><span>등록일</span><span>대상자</span><span>카테고리</span><span>요지 / 내용</span><span>상태</span><span>납기</span><span>F/up 담당</span><span>최근 F/up</span></div>
    ${list.map((r) => { const due = dueInfo(r, P.today); const lf = sortedFus(r, true)[0];
      return `<div class="rec"><summary class="cols" data-open="${esc(r.id)}" style="cursor:pointer;font-size:13.5px;color:var(--text)">
        <span class="d">${shortDate(r.date)}</span><span>${tgCells(r)}</span><span>${r.category ? `<span class="tag">${esc(r.category)}</span>` : ''}</span>
        <span class="t">${r.priority === 'high' ? '<span class="pri">● </span>' : ''}<span class="tag og og-${og(r)}">${ORIGIN[og(r)]}</span>${r.scope === 'private' ? ' <span class="tag sc">담당자 전용</span>' : ''} ${esc(r.title)}${r.content ? `<span class="snip">${esc(oneLine(r.content, 150))}</span>` : ''}</span>
        <span><span class="st st-${r.status}">${STATUS[r.status] || ''}</span></span><span>${shortDate(r.dueDate)} ${due ? `<span class="due ${due.cls}">${due.text}</span>` : ''}</span><span>${esc(r.owner)}</span>
        <span class="fu">${lf ? `<b>${shortDate(lf.date)}</b> ${esc(oneLine(lf.text, 90))}` : ''}</span></summary></div>`; }).join('')}</div>`;
}

function buildHTML(P, ctx) {
  const now = ctx.now; const nameOf = ctx.nameOf;
  const stampText = `${now.getFullYear()}년 ${now.getMonth() + 1}월 ${now.getDate()}일 ${pad(now.getHours())}:${pad(now.getMinutes())} 기준`;
  const liveDone = P.done.filter((r) => !r.archived);
  const liveTotal = P.open.length + liveDone.length;
  const doneRate = liveTotal ? Math.round((liveDone.length / liveTotal) * 100) : 0;
  const all = [...P.open, ...P.done, ...P.shelved];
  const cats = [...new Set(all.map((r) => r.category).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ko'));
  return `<!DOCTYPE html>
<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex, nofollow">
<title>소통기록 회의 자료 (${ymd(now)})</title><style>${HTML_CSS}</style></head>
<body>
<div class="shell">
  <aside class="side">
    <div class="brand"><b>소통기록</b><span>회의 자료 · 읽기 전용</span></div>
    <nav class="side-nav">
      <button data-view="overview" class="on">개요${P.over.length ? `<span class="badge">${P.over.length}</span>` : ''}</button>
      <button data-view="records">기록<span class="cnt">${all.length}</span></button>
    </nav>
    <div class="side-foot"><b>${esc(ctx.author)}</b>${stampText}</div>
  </aside>
  <div class="main">
    <header class="topbar"><h1 id="viewTitle">개요</h1><span class="meta">${stampText} · 읽기 전용 사본</span><span class="sp"></span>
      <span id="recTools" style="display:none"><button id="openAll">모두 펼치기</button> <button id="closeAll">모두 접기</button></span><button id="print">인쇄</button></header>

    <section class="view" id="view-overview">
      <div class="og-panels">${P.byOrigin.map((o) => `<div class="summary og-${o.key}"><div class="s-head"><b>${o.label}</b><span>전체 ${o.n}건 · ${stampText}</span></div><div class="s-grid">
        <div class="s-cell"><span class="v">${o.open}</span><span class="k">진행 중</span></div>
        <div class="s-cell ${o.over ? 'alert' : ''}"><span class="v">${o.over}</span><span class="k">납기 지남</span></div>
        <div class="s-cell ${o.soon ? 'warn' : ''}"><span class="v">${o.soon}</span><span class="k">${SOON_DAYS}일 내 납기</span></div>
        <div class="s-cell"><span class="v">${o.done}</span><span class="k">완료</span></div>
      </div></div>`).join('')}</div>
      <div class="kpis">
        <div class="kpi"><span class="k">전체 기록</span><span class="v">${liveTotal}<small>건</small></span></div>
        <div class="kpi"><span class="k">완료율</span><span class="v">${doneRate}<small>%</small></span></div>
        <div class="kpi"><span class="k">평균 처리 기간</span><span class="v">${P.avgLead === null ? '-' : P.avgLead}<small>${P.avgLead === null ? '' : '일'}</small></span></div>
        <div class="kpi"><span class="k">납기 준수율</span><span class="v">${P.onTimeRate === null ? '-' : P.onTimeRate}<small>${P.onTimeRate === null ? '' : '%'}</small></span></div>
      </div>
      ${P.over.length ? `<h2 class="alert">납기가 지난 기록 <small>${P.over.length}건</small></h2>${overRowsHTML(P.over, P)}` : ''}
      <div class="stat-grid">
        <div><h2>상태별 <small>보관 제외</small></h2>${statTable(['상태', '건수'], P.byStatus, '')}</div>
        <div><h2>대상자별</h2>${statTable(['대상자', '전체', '진행 중'], P.byChannel, '아직 기록이 없습니다.')}</div>
        <div><h2>F/up 담당별 <small>진행 중인 기록</small></h2>${statTable(['담당', '진행 중', '납기 지남'], P.byOwner, '진행 중인 기록이 없습니다.', true)}</div>
        ${P.hasCat ? `<div><h2>카테고리별</h2>${statTable(['카테고리', '전체', '진행 중'], P.byCat, '')}</div>` : ''}
      </div>
      <div class="foot">평균 처리 기간은 등록일부터 완료일까지의 평균 일수이고, 납기 준수율은 납기일이 있는 완료 기록 중 납기일 안에 완료한 비율입니다.</div>
    </section>

    <section class="view" id="view-records" hidden>
      <div class="print-title">소통 기록</div>
      <div class="toolbar">
        <input id="q" type="search" placeholder="요지, 내용, 대상자, F/up 검색">
        <div class="seg" id="statusSeg"><button data-v="open" class="on">미완료</button><button data-v="all">전체</button>${STATUS_KEYS.map((k) => `<button data-v="${k}">${STATUS[k]}</button>`).join('')}</div>
        <div class="seg" id="originSeg"><button data-v="" class="on">전체 구분</button><button data-v="in">${ORIGIN.in}</button><button data-v="out">${ORIGIN.out}</button></div>
        <span class="count" id="count"></span>
      </div>
      ${cats.length ? `<div class="toolbar" style="margin-top:-4px"><div class="chips" id="catChips"><button class="chip on" data-v="">전체 분류</button>${cats.map((c) => `<button class="chip" data-v="${esc(c)}">${esc(c)}</button>`).join('')}</div></div>` : '<span id="catChips"></span>'}
      <div class="list" id="recList"><div class="head cols"><span>등록일</span><span>대상자</span><span>카테고리</span><span>요지 / 내용</span><span>상태</span><span>납기</span><span>F/up 담당</span><span>최근 F/up</span></div>
        ${all.map((r) => recHTML(r, P, nameOf)).join('')}
        <div class="empty none-msg">조건에 맞는 기록이 없습니다.</div></div>
      <div class="foot">이 파일은 ${stampText}으로 만든 읽기 전용 사본이며, 이후에 바뀐 내용은 반영되지 않습니다. 줄을 누르면 그 아래로 상세 내용과 F/up 내역이 펼쳐집니다.</div>
    </section>
  </div>
</div>
<script>${HTML_JS}</script>
</body></html>`;
}

// ──────────────────────────────────────────────────────────────
// 엑셀 (요약, 미해결, 해결, F/up 내역 시트)
// ──────────────────────────────────────────────────────────────
const C = { head: 'FFEDEDED', ink: 'FF2B2622', white: 'FFFFFFFF', line: 'FFE8E1D6', band: 'FFFBF7EE', tint: 'FFF3EDE0', accent: 'FFB08D4F', text: 'FF463F37', sub: 'FF8A8177',
  danger: 'FFB5424E', dangerBg: 'FFF9E9EA', hot: 'FFC2410C', hotBg: 'FFFFF1E7', ok: 'FF35603F', okBg: 'FFEDF3EE' };
const FONT = '맑은 고딕';
const border = { top: { style: 'thin', color: { argb: C.line } }, left: { style: 'thin', color: { argb: C.line } }, bottom: { style: 'thin', color: { argb: C.line } }, right: { style: 'thin', color: { argb: C.line } } };
const fill = (argb) => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } });

function loadScript(src) {
  return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.appendChild(s); });
}

// 표 형태 시트를 만듭니다. cols = [{ header, width, value(r, i), align, style(cell, r) }]
function addTableSheet(wb, name, title, subtitle, cols, rows, tabColor) {
  const ws = wb.addWorksheet(name, {
    views: [{ state: 'frozen', ySplit: 3, xSplit: 0, showGridLines: false }],
    properties: { tabColor: { argb: tabColor } },
    pageSetup: { orientation: 'landscape', paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0, margins: { left: 0.4, right: 0.4, top: 0.5, bottom: 0.5, header: 0.2, footer: 0.2 } },
  });
  ws.columns = cols.map((c) => ({ width: c.width }));
  const n = cols.length;
  ws.mergeCells(1, 1, 1, n);
  const t = ws.getCell(1, 1); t.value = title; t.font = { name: FONT, size: 15, bold: true, color: { argb: C.ink } }; t.alignment = { vertical: 'middle' };
  ws.getRow(1).height = 28;
  ws.mergeCells(2, 1, 2, n);
  const s = ws.getCell(2, 1); s.value = subtitle; s.font = { name: FONT, size: 9.5, color: { argb: C.sub } }; s.alignment = { vertical: 'middle' };
  ws.getRow(2).height = 18;
  const head = ws.getRow(3);
  cols.forEach((c, i) => {
    const cell = head.getCell(i + 1);
    cell.value = c.header; cell.font = { name: FONT, size: 10, bold: true, color: { argb: C.ink } };
    cell.fill = fill(C.head); cell.border = border; cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
  });
  head.height = 24;
  rows.forEach((r, idx) => {
    const row = ws.getRow(4 + idx);
    cols.forEach((c, i) => {
      const cell = row.getCell(i + 1);
      cell.value = c.value(r, idx);
      cell.font = { name: FONT, size: 10, color: { argb: C.text } };
      cell.alignment = { vertical: 'top', horizontal: c.align || 'left', wrapText: true };
      cell.border = border;
      if (idx % 2 === 1) cell.fill = fill(C.band);
      if (c.style) c.style(cell, r);
    });
  });
  if (!rows.length) {
    ws.mergeCells(4, 1, 4, n);
    const e = ws.getCell(4, 1); e.value = '해당하는 기록이 없습니다.'; e.font = { name: FONT, size: 10, color: { argb: C.sub } }; e.alignment = { horizontal: 'center', vertical: 'middle' }; e.border = border;
    ws.getRow(4).height = 30;
  } else {
    ws.autoFilter = { from: { row: 3, column: 1 }, to: { row: 3 + rows.length, column: n } };
  }
  ws.pageSetup.printTitlesRow = '3:3';
  ws.headerFooter = { oddFooter: `&L${title}&R&P / &N` };
  return ws;
}

async function buildXLSX(P, ctx) {
  if (!window.ExcelJS) await loadScript('vendor/exceljs.min.js');
  const ExcelJS = window.ExcelJS;
  const now = ctx.now; const nameOf = ctx.nameOf;
  const stampText = `${now.getFullYear()}.${now.getMonth() + 1}.${now.getDate()} ${pad(now.getHours())}:${pad(now.getMinutes())} 기준`;
  const wb = new ExcelJS.Workbook();
  wb.creator = '소통기록'; wb.created = now;

  const fuText = (r) => sortedFus(r, false).map((f) => `[${f.date}${fuTg(f).length ? ` · ${fuTg(f).join(', ')}` : ''}] ${f.text} (${fuPeople(f, nameOf)})`).join('\n');
  const pendingText = (r) => { const c = covered(r); return tgList(r).filter((t) => !c.has(t)).join(', '); };
  const lastFuDate = (r) => { const f = sortedFus(r, true)[0]; return f ? f.date : ''; };
  const bold = (cell, argb) => { cell.font = { ...cell.font, bold: true, color: { argb: argb || C.ink } }; };
  const statusStyle = (cell, r) => {
    const m = { progress: ['FFE9EEF7', 'FF2F4F86'], hold: ['FFEFEBE6', 'FF6F675E'], done: [C.okBg, C.ok] }[r.status];
    if (m) { cell.fill = fill(m[0]); bold(cell, m[1]); }
  };
  const base = [
    { header: 'No', width: 5, align: 'center', value: (r, i) => i + 1 },
    { header: '구분', width: 10, align: 'center', value: (r) => ORIGIN[og(r)] + (r.scope === 'private' ? ' (전용)' : ''), style: (c, r) => { if (og(r) === 'out') bold(c, C.accent); } },
    { header: '등록일', width: 11.5, align: 'center', value: (r) => r.date || '' },
    { header: '대상자', width: 16, align: 'center', value: (r) => tgList(r).join('\n') },
    { header: '카테고리', width: 11, align: 'center', value: (r) => r.category || '' },
    { header: '요지', width: 34, value: (r) => r.title, style: (c) => bold(c) },
    { header: '상세 내용', width: 46, value: (r) => r.content || '' },
  ];
  const openCols = [
    ...base,
    { header: '중요도', width: 7.5, align: 'center', value: (r) => PRIORITY[r.priority || 'normal'], style: (c, r) => { if (r.priority === 'high') bold(c, C.danger); } },
    { header: '상태', width: 9, align: 'center', value: (r) => STATUS[r.status] || '', style: statusStyle },
    { header: '납기일', width: 11.5, align: 'center', value: (r) => r.dueDate || '' },
    { header: '납기 상태', width: 11, align: 'center', value: (r) => { const d = dueInfo(r, P.today); return d ? d.text : ''; },
      style: (c, r) => { const d = dueInfo(r, P.today); if (d && d.cls === 'over') { c.fill = fill(C.dangerBg); bold(c, C.danger); } else if (d && d.cls === 'soon') { c.fill = fill(C.hotBg); bold(c, C.hot); } } },
    { header: 'F/up 담당', width: 11, align: 'center', value: (r) => r.owner || '' },
    { header: '소통 남은 대상', width: 16, align: 'center', value: pendingText, style: (c) => { if (c.value) bold(c, C.danger); } },
    { header: '최근 F/up일', width: 11.5, align: 'center', value: lastFuDate },
    { header: 'F/up 내역', width: 58, value: fuText },
    { header: '비고', width: 30, value: (r) => r.note || '' },
    { header: '등록자', width: 10, align: 'center', value: (r) => nameOf(r.createdBy) },
  ];
  const doneCols = [
    ...base,
    { header: '납기일', width: 11.5, align: 'center', value: (r) => r.dueDate || '' },
    { header: '완료일', width: 11.5, align: 'center', value: (r) => r.completedAt || '' },
    { header: '납기 준수', width: 11, align: 'center',
      value: (r) => (!r.dueDate || !r.completedAt ? '' : r.completedAt <= r.dueDate ? '준수' : `${daysBetween(r.dueDate, r.completedAt)}일 초과`),
      style: (c, r) => { if (r.dueDate && r.completedAt) { const ok = r.completedAt <= r.dueDate; c.fill = fill(ok ? C.okBg : C.dangerBg); bold(c, ok ? C.ok : C.danger); } } },
    { header: '처리 일수', width: 9, align: 'center', value: (r) => (r.date && r.completedAt ? Math.max(0, daysBetween(r.date, r.completedAt)) : '') },
    { header: 'F/up 담당', width: 11, align: 'center', value: (r) => r.owner || '' },
    { header: 'F/up 내역', width: 58, value: fuText },
    { header: '비고', width: 30, value: (r) => r.note || '' },
    { header: '보관', width: 7, align: 'center', value: (r) => (r.archived ? '보관' : '') },
    { header: '등록자', width: 10, align: 'center', value: (r) => nameOf(r.createdBy) },
  ];

  // 요약 시트
  const sum = wb.addWorksheet('요약', { views: [{ showGridLines: false }], properties: { tabColor: { argb: C.accent } }, pageSetup: { orientation: 'portrait', paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0 } });
  sum.columns = [{ width: 3 }, { width: 22 }, { width: 14 }, { width: 14 }, { width: 3 }, { width: 22 }, { width: 14 }, { width: 14 }];
  sum.mergeCells('B1:H1'); const st = sum.getCell('B1'); st.value = '소통기록 현황 요약'; st.font = { name: FONT, size: 16, bold: true, color: { argb: C.ink } }; sum.getRow(1).height = 30; st.alignment = { vertical: 'middle' };
  sum.mergeCells('B2:H2'); const ss = sum.getCell('B2'); ss.value = `${stampText} · 작성 ${ctx.author}`; ss.font = { name: FONT, size: 9.5, color: { argb: C.sub } };
  const block = (col, startRow, title, heads, rows, styleFn) => {
    let r = startRow;
    const tc = sum.getCell(r, col); tc.value = title; tc.font = { name: FONT, size: 11, bold: true, color: { argb: C.ink } }; r++;
    heads.forEach((h, i) => { const c = sum.getCell(r, col + i); c.value = h; c.font = { name: FONT, size: 10, bold: true, color: { argb: C.ink } }; c.fill = fill(C.head); c.border = border; c.alignment = { horizontal: i ? 'center' : 'left', vertical: 'middle' }; });
    r++;
    rows.forEach((vals, ri) => {
      vals.forEach((v, i) => { const c = sum.getCell(r, col + i); c.value = v; c.font = { name: FONT, size: 10, bold: i > 0, color: { argb: C.text } }; c.border = border; c.alignment = { horizontal: i ? 'center' : 'left', vertical: 'middle' }; if (ri % 2 === 1) c.fill = fill(C.band); if (styleFn) styleFn(c, vals, i); });
      r++;
    });
    if (!rows.length) { const c = sum.getCell(r, col); c.value = '해당 없음'; c.font = { name: FONT, size: 10, color: { argb: C.sub } }; r++; }
    return r + 1;
  };
  const redIfPositive = (labelMatch) => (c, vals, i) => { if (i > 0 && labelMatch(vals, i) && Number(c.value) > 0) { c.fill = fill(C.dangerBg); c.font = { ...c.font, color: { argb: C.danger } }; } };
  let left = block(2, 4, '주요 지표', ['항목', '값'], [
    ['전체 기록', `${P.total}건`], ['미해결', `${P.open.length}건`], ['  그중 납기 지남', P.over.length], [`  그중 ${SOON_DAYS}일 내 납기`, P.soon.length],
    ['해결', `${P.done.length}건`], ['평균 처리 기간', P.avgLead === null ? '-' : `${P.avgLead}일`], ['납기 준수율', P.onTimeRate === null ? '-' : `${P.onTimeRate}%`],
  ], redIfPositive((vals) => vals[0].includes('납기 지남')));
  left = block(2, left, '상태별 (보관 제외)', ['상태', '건수'], P.byStatus.map((x) => [x.label, x.n]));
  P.byOrigin.forEach((x) => {
    left = block(2, left, `${x.label} 현황`, ['항목', '값'], [['전체', `${x.n}건`], ['미해결', `${x.open}건`], ['  그중 납기 지남', x.over], [`  그중 ${SOON_DAYS}일 내 납기`, x.soon], ['해결', `${x.done}건`]], redIfPositive((vals) => vals[0].includes('납기 지남')));
  });
  let right = block(6, 4, 'F/up 담당별 (미해결)', ['담당', '미해결', '납기 지남'], P.byOwner.map((x) => [x.label, x.n, x.extra]), redIfPositive((vals, i) => i === 2));
  right = block(6, right, '대상자별', ['대상자', '전체', '미해결'], P.byChannel.map((x) => [x.label, x.n, x.extra]));
  if (P.hasCat) block(6, right, '카테고리별', ['카테고리', '전체', '미해결'], P.byCat.map((x) => [x.label, x.n, x.extra]));

  addTableSheet(wb, '미해결', `미해결 기록 ${P.open.length}건`, `${stampText} · 납기 빠른 순 · 납기 지남 ${P.over.length}건, ${SOON_DAYS}일 내 납기 ${P.soon.length}건`, openCols, P.open, C.danger);
  addTableSheet(wb, '해결', `해결된 기록 ${P.done.length}건`, `${stampText} · 최근 완료 순`, doneCols, P.done, 'FF4A7C59');
  if (P.shelved.length) addTableSheet(wb, '보관(미해결)', `보관한 미해결 기록 ${P.shelved.length}건`, `${stampText} · 완료하지 않은 채 보관함으로 옮긴 기록`, openCols, P.shelved, 'FF8A8177');

  // F/up 내역 시트: F/up 한 건이 한 줄
  const fuRows = [];
  [...P.open, ...P.done, ...P.shelved].forEach((r) => (r.followups || []).forEach((f) => fuRows.push({ r, f })));
  fuRows.sort((a, b) => (b.f.date || '').localeCompare(a.f.date || '') || (b.f.at || '').localeCompare(a.f.at || ''));
  addTableSheet(wb, 'FUP 내역', `F/up 내역 ${fuRows.length}건`, `${stampText} · 최근 날짜 순`, [
    { header: 'No', width: 5, align: 'center', value: (x, i) => i + 1 },
    { header: 'F/up 날짜', width: 11.5, align: 'center', value: (x) => x.f.date || '' },
    { header: '소통 대상', width: 16, align: 'center', value: (x) => fuTg(x.f).join('\n') },
    { header: '소통한 인원', width: 16, align: 'center', value: (x) => fuPeople(x.f, nameOf) },
    { header: '소통 내용', width: 64, value: (x) => x.f.text || '' },
    { header: '기록 요지', width: 36, value: (x) => x.r.title, style: (c) => bold(c) },
    { header: '기록 대상자', width: 16, align: 'center', value: (x) => tgList(x.r).join('\n') },
    { header: '등록일', width: 11.5, align: 'center', value: (x) => x.r.date || '' },
    { header: '상태', width: 9, align: 'center', value: (x) => STATUS[x.r.status] || '', style: (c, x) => statusStyle(c, x.r) },
  ], fuRows, C.accent);

  const buf = await wb.xlsx.writeBuffer();
  return new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

// ctx = { records, nameOf(email), author, now }
export async function buildPack(ctx) {
  const now = ctx.now || new Date();
  const c = { ...ctx, now };
  const P = prepare(ctx.records, now);
  const dateTag = ymd(now).replace(/-/g, '');
  const html = new File([buildHTML(P, c)], `CommLog_Meeting_${dateTag}.html`, { type: 'text/html' });
  const xlsxBlob = await buildXLSX(P, c);
  const xlsx = new File([xlsxBlob], `CommLog_${dateTag}.xlsx`, { type: xlsxBlob.type });
  return { html, xlsx, counts: { open: P.open.length, done: P.done.length, total: P.total } };
}
