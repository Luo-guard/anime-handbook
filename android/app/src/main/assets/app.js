const native = window.AndroidHandbook; let pcAutoTried=false; const app=document.querySelector('#app'); let page='home', category=1, selected=null;
let persistedState,state;
function reloadState(){
 const snapshot=native.state();
 state=JSON.parse(snapshot);
 persistedState=typeof native.saveWatch==="function"?null:snapshot;
}
reloadState();
const tables=()=>state.tables||(state.tables={anime:[],events:[],settings:[],custom_collections:[],custom_collection_items:[],ranking_boards:[],ranking_templates:[],ranking_tiers:[],ranking_items:[]});
const ICON={
 play:'<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.2v13.6c0 .8.9 1.3 1.6.9l10.4-6.8c.6-.4.6-1.4 0-1.8L9.6 4.3C8.9 3.9 8 4.4 8 5.2z"/></svg>',
 rule:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M14.9 9.1l-1.7 4.1-4.1 1.7 1.7-4.1 4.1-1.7z"/></svg>',
 back:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.5 6l-6 6 6 6"/></svg>',
 dm:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6.5h16M4 12h11M4 17.5h7"/></svg>',
 theme:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z"/></svg>',
 cloud:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 18h10a4 4 0 0 0 .6-8 6 6 0 0 0-11.4 1.6A3.2 3.2 0 0 0 7 18z"/></svg>',
 info:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 11v5M12 8h.01"/></svg>',
 filter:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 5.5h16l-6.2 7.4v5.4l-3.6 1.7v-7.1z"/></svg>',
 sort:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h9M4 12h13M4 17h6"/></svg>',
 search:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/></svg>',
 film:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="5" width="17" height="14" rx="2.5"/><path d="M8 5v14M16 5v14M3.5 12h17"/></svg>',
};
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); const name=a=>a.name_cn||a.name||(a.id?`Bangumi #${a.id}`:'未关联番剧');
function recordIdentity(){const bytes=crypto.getRandomValues(new Uint8Array(16));return {record_uid:Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join(''),updated_at:nowIso()}}
function nowIso(){const d=new Date(),p=n=>String(n).padStart(2,'0'),minutes=-d.getTimezoneOffset(),sign=minutes>=0?'+':'-',offset=Math.abs(minutes);return `${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}${sign}${p(Math.floor(offset/60))}:${p(offset%60)}`}
const recordTimeFormat=new Intl.DateTimeFormat('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'});
function formatTime(value, timestamp){const d=new Date(timestamp ?? value);return Number.isNaN(d.getTime())?String(value||''):recordTimeFormat.format(d).replace(/\//g,'-')}
function save(watchPatch){
 state.exported_at=nowIso();
 if(typeof native.saveWatch==="function"){
   const change=watchPatch && JSON.stringify({...watchPatch,exported_at:state.exported_at});
   // Keep individual SQLite rows small enough to fit in a CursorWindow.
   const ok=change && change.length<128000 ? native.saveWatch(change) : native.saveSnapshot(JSON.stringify(state));
   if(ok)return true;
 }else{
   const snapshot=JSON.stringify(state);
   if(native.saveState(snapshot,persistedState)===true){persistedState=snapshot;return true}
 }
 reloadState();
 alert('修改尚未保存：本地数据可能刚被同步更新，或手机存储不可写。请检查后重试，记录草稿仍会保留。');
 return false;
}
function cover(a){return a.image_url?`style="background-image:url('${esc('https://covers.animehandbook.local/?url='+encodeURIComponent(a.image_url))}')"`:''} function animes(){return tables().anime||[]}
function settingMap(){const result={};for(const item of tables().settings||[]){try{result[item.key]=JSON.parse(item.value)}catch(_){result[item.key]=item.value}}return result}
// 收藏页排序：手机上的选择优先；没选过才用电脑端按分类的排序。
// 选项与电脑版「筛选与排序 › 排序方式」同名同义（最新一集需要分集播出时间，手机同步数据里没有）。
const SORT_MODES=[['name','名称'],['rank','评分'],['popularity','热度'],['airdate','首播'],['kazumi','加入时间'],['custom','自定义']];
const SORT_KEY='mobile-player:collection-sort';
function collectionSortPref(){
 try{
  const saved=JSON.parse(localStorage.getItem(SORT_KEY)||'null');
  if(saved&&SORT_MODES.some(item=>item[0]===saved.mode)){return {mode:saved.mode,direction:saved.direction==='desc'?'desc':'asc'}}
 }catch(_){}
 return null;
}
function saveCollectionSort(patch){
 const next={...(collectionSortPref()||{mode:'name',direction:'asc'}),...patch};
 try{localStorage.setItem(SORT_KEY,JSON.stringify(next))}catch(_){}
 return next;
}
function collectionComparator(){
 const settings=settingMap(), key=String(category), pref=collectionSortPref();
 const mode=pref?pref.mode:((settings.collection_sort_modes||{})[key]||'name');
 const direction=pref?pref.direction:((settings.collection_sort_directions||{})[key]||'asc');
 const byName=(a,b)=>name(a).localeCompare(name(b),'zh-CN'); let compare=byName;
 if(mode==='rank')return (a,b)=>{
  const left=Number(a.bgm_score||a.bgm_rating)||0,right=Number(b.bgm_score||b.bgm_rating)||0;
  if(Boolean(left)!==Boolean(right))return left?-1:1;
  return (direction==='desc'?left-right:right-left)||byName(a,b);
 };
 if(mode==='popularity')compare=(a,b)=>(Number(b.bgm_rating_total)||0)-(Number(a.bgm_rating_total)||0)||byName(a,b);
 if(mode==='airdate')compare=(a,b)=>String(a.air_date||'9999-99-99').localeCompare(String(b.air_date||'9999-99-99'))||byName(a,b);
 if(mode==='kazumi')compare=(a,b)=>{const at=x=>String(x.collection_added_at||x.kazumi_updated_at||''),l=at(a),r=at(b);return l===r?(Number(b.kazumi_position||0)-Number(a.kazumi_position||0)||byName(a,b)):(r>l?1:-1)};
 if(mode==='custom')compare=(a,b)=>Number(a.custom_sort_order||0)-Number(b.custom_sort_order||0)||byName(a,b);
 return direction==='desc'?(a,b)=>compare(b,a):compare;
}
function collectionItems(){
 return animes().filter(a=>Number(a.collection_type)===category&&Number(a.active??1)!==0).sort(collectionComparator());
}
function dayKey(value,dayStart){const d=new Date(value);d.setHours(d.getHours()-dayStart);return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`}
function balance(){const s=settingMap(), anchor=String(s.episode_balance_anchor||'');if(!/^\d{4}-\d{2}-\d{2}$/.test(anchor)||s.show_episode_balance===false)return null;const start=new Date(`${anchor}T00:00:00`), today=new Date(`${dayKey(new Date(),Number(s.day_start_hour??4))}T00:00:00`), days=Math.max(0,Math.round((today-start)/86400000)), watched=(tables().events||[]).filter(e=>e.event_type==='watch'&&dayKey(e.created_at,Number(s.day_start_hour??4))>=anchor).reduce((n,e)=>{try{return n+JSON.parse(e.episodes||'[]').length}catch(_){return n}},0);return Number(s.episode_balance_initial??237)+days*Number(s.episode_balance_daily_target??8)-watched}
function balanceText(){const value=balance();if(value===null)return '';return value>0?`还欠 ${value} 集`:value<0?`超前 ${Math.abs(value)} 集`:'刚好追平'}
function animeCard(a){
 const total=episodeList(a).length, seen=arrayValue(a.watched_episodes).length;
 const percent=total?Math.min(100,Math.round(seen/total*100)):0;
 return `<button class="anime" data-name="${esc(name(a))}" onclick="openAnime(${a.id})">
  <div class="cover" ${a.image_url?'data-cover="https://covers.animehandbook.local/?url='+esc(encodeURIComponent(a.image_url))+'"':''}>${cardLayout==='small'&&total?`<span class="cover-badge">${seen}/${total}</span>`:''}</div>
  <div class="info"><b>${esc(name(a))}</b><small>${total?`已看 ${seen} / ${total} 集`:`已看 ${seen} 集`}</small>${total?`<span class="progress"><i style="width:${percent}%"></i></span>`:''}</div>
 </button>`;
}
const LAYOUTS=[['large','大卡片'],['small','小卡片'],['list','列表']];
let cardLayout=(()=>{try{return localStorage.getItem('mobile-player:layout')||'large'}catch(_){return 'large'}})();
function setCardLayout(mode){
 const next=LAYOUTS.some(x=>x[0]===mode)?mode:'large';
 if(next===cardLayout)return;
 cardLayout=next;
 try{localStorage.setItem('mobile-player:layout',next)}catch(_){}
 home();
}
const LAYOUT_ICON={
 large:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><rect x="3" y="3" width="8.5" height="18" rx="2.5"/><rect x="13.5" y="3" width="7.5" height="18" rx="2.5"/></svg>',
 small:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><rect x="3" y="3" width="5" height="8" rx="1.6"/><rect x="9.5" y="3" width="5" height="8" rx="1.6"/><rect x="16" y="3" width="5" height="8" rx="1.6"/><rect x="3" y="13" width="5" height="8" rx="1.6"/><rect x="9.5" y="13" width="5" height="8" rx="1.6"/><rect x="16" y="13" width="5" height="8" rx="1.6"/></svg>',
 list:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><rect x="3" y="5" width="5" height="6" rx="1.5"/><path d="M11 6.5h10M11 10h7"/><rect x="3" y="14" width="5" height="6" rx="1.5"/><path d="M11 15.5h10M11 19h7"/></svg>',
};

let collectionQuery="", collectionSearchOpen=false;
const collectionRenderedCounts=new Map();

// 收藏页筛选：年份 + 评分（Kazumi 的筛选面板也是这两类最常用）
const FILTER_KEY='mobile-player:collection-filter';
function collectionFilters(){
 try{
  const saved=JSON.parse(localStorage.getItem(FILTER_KEY)||'null');
  if(saved&&typeof saved==='object')return {year:String(saved.year||'all'),score:String(saved.score||'all')};
 }catch(_){}
 return {year:'all',score:'all'};
}
function saveCollectionFilters(patch){
 const next={...collectionFilters(),...patch};
 try{localStorage.setItem(FILTER_KEY,JSON.stringify(next))}catch(_){}
 return next;
}
function filterActive(){const f=collectionFilters();return f.year!=='all'||f.score!=='all';}

function matchesFilter(a,f){
 if(f.year!=='all'){
  const year=String(a.air_date||'').slice(0,4);
  if(f.year==='none'){if(year)return false;}
  else if(year!==f.year)return false;
 }
 if(f.score!=='all'){
  const score=Number(a.bgm_score||a.bgm_rating)||0;
  if(f.score==='8'&&!(score>=8))return false;
  if(f.score==='7'&&!(score>=7&&score<8))return false;
  if(f.score==='low'&&!(score>0&&score<7))return false;
  if(f.score==='none'&&score>0)return false;
 }
 return true;
}

function availableYears(){
 const years=new Set();
 for(const a of animes()){const y=String(a.air_date||'').slice(0,4);if(/^\d{4}$/.test(y))years.add(y);}
 return [...years].sort().reverse().slice(0,6);
}

function openFilterSheet(){
 const sheet=document.querySelector('#filterSheet');
 if(!sheet)return;
 const f=collectionFilters();
 sheet.hidden=false;
 sheet.querySelectorAll('[data-filter-year]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.filterYear===f.year)));
 sheet.querySelectorAll('[data-filter-score]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.filterScore===f.score)));
}
function closeFilterSheet(){const sheet=document.querySelector('#filterSheet');if(sheet)sheet.hidden=true;}
function pickFilter(kind,value){
 saveCollectionFilters(kind==='year'?{year:value}:{score:value});
 closeFilterSheet();
 home();
}
function clearFilters(){saveCollectionFilters({year:'all',score:'all'});closeFilterSheet();home();}

function filterSheetMarkup(){
 const f=collectionFilters();
 const years=availableYears();
 return `<div class="tool-sheet" id="filterSheet" hidden>
  <div class="tool-sheet-mask" onclick="closeFilterSheet()"></div>
  <div class="tool-sheet-card" role="dialog" aria-label="筛选">
   <header><b>筛选</b><button type="button" onclick="closeFilterSheet()">关闭</button></header>
   <p class="sheet-label">首播年份</p>
   <div class="filter-chips">
    <button type="button" data-filter-year="all" aria-pressed="${f.year==='all'}" onclick="pickFilter('year','all')">全部</button>
    ${years.map(y=>`<button type="button" data-filter-year="${y}" aria-pressed="${f.year===y}" onclick="pickFilter('year','${y}')">${y}</button>`).join('')}
    <button type="button" data-filter-year="none" aria-pressed="${f.year==='none'}" onclick="pickFilter('year','none')">未知年份</button>
   </div>
   <p class="sheet-label">Bangumi 评分</p>
   <div class="filter-chips">
    <button type="button" data-filter-score="all" aria-pressed="${f.score==='all'}" onclick="pickFilter('score','all')">全部</button>
    <button type="button" data-filter-score="8" aria-pressed="${f.score==='8'}" onclick="pickFilter('score','8')">8 分以上</button>
    <button type="button" data-filter-score="7" aria-pressed="${f.score==='7'}" onclick="pickFilter('score','7')">7–8 分</button>
    <button type="button" data-filter-score="low" aria-pressed="${f.score==='low'}" onclick="pickFilter('score','low')">7 分以下</button>
    <button type="button" data-filter-score="none" aria-pressed="${f.score==='none'}" onclick="pickFilter('score','none')">暂无评分</button>
   </div>
   <button type="button" class="sheet-clear" onclick="clearFilters()">清除全部筛选</button>
  </div>
 </div>`;
}

function toggleCollectionSearch(){
 collectionSearchOpen=!collectionSearchOpen;
 if(!collectionSearchOpen)collectionQuery="";
 home();
 const input=document.querySelector('#collectionSearch');
 if(input)input.focus();
}

// 只更新匹配的网格，保留输入框焦点。
function filterCollectionCards(value,list){
 collectionQuery=String(value||"");
 const keyword=collectionQuery.trim().toLowerCase();
 const grid=app.querySelector('.grid');
 if(grid){
  releaseHome();
  const matches=keyword?list.filter(item=>[name(item),item.name].some(text=>String(text||'').toLowerCase().includes(keyword))):list;
  grid.innerHTML=matches.slice(0,90).map(animeCard).join('');
  observeCovers(grid);
  if(matches.length>90){
   grid.insertAdjacentHTML('afterend','<div id="homeMore" class="home-more"></div>');
   mountHomeMore(matches,90);
  }
  const empty=document.querySelector('#collectionEmpty');
  if(empty)empty.hidden=matches.length>0;
  app.querySelector('.collection-count').textContent=keyword?`${matches.length} 部匹配`:`${list.length} 部番剧`;
 }
 const button=document.querySelector('[data-tool="search"]');
 if(button)button.classList.toggle('on',Boolean(keyword));
}

function openSortSheet(){
 const sheet=document.querySelector('#sortSheet');
 if(!sheet)return;
 const pref=collectionSortPref()||{mode:(settingMap().collection_sort_modes||{})[String(category)]||'name',direction:(settingMap().collection_sort_directions||{})[String(category)]||'asc'};
 sheet.hidden=false;
 sheet.dataset.mode=pref.mode;
 sheet.dataset.direction=pref.direction;
 sheet.querySelectorAll('[data-sort-mode]').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.sortMode===pref.mode)));
 sheet.querySelectorAll('[data-sort-dir]').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.sortDir===pref.direction)));
}

function closeSortSheet(){
 const sheet=document.querySelector('#sortSheet');
 if(sheet)sheet.hidden=true;
}

function pickSortMode(mode){
 saveCollectionSort({mode});
 closeSortSheet();
 home();
 toast(`按${(SORT_MODES.find(item=>item[0]===mode)||[,'名称'])[1]}排序`);
}

function pickSortDir(direction){
 saveCollectionSort({direction});
 closeSortSheet();
 home();
 toast(direction==='desc'?'改为降序':'改为升序');
}

function sortSheetMarkup(){
 const pref=collectionSortPref()||{mode:(settingMap().collection_sort_modes||{})[String(category)]||'name',direction:(settingMap().collection_sort_directions||{})[String(category)]||'asc'};
 return `<div class="tool-sheet" id="sortSheet" hidden>
  <div class="tool-sheet-mask" onclick="closeSortSheet()"></div>
  <div class="tool-sheet-card" role="dialog" aria-label="排序方式">
   <header><b>排序方式</b><button type="button" onclick="closeSortSheet()">关闭</button></header>
   <div class="tool-sheet-list">${SORT_MODES.map(([key,title])=>`<button type="button" data-sort-mode="${key}" aria-pressed="${pref.mode===key}" onclick="pickSortMode('${key}')">${title}</button>`).join('')}</div>
   <div class="tool-sheet-dir">
    <button type="button" data-sort-dir="asc" aria-pressed="${pref.direction==='asc'}" onclick="pickSortDir('asc')">升序 ↑</button>
    <button type="button" data-sort-dir="desc" aria-pressed="${pref.direction==='desc'}" onclick="pickSortDir('desc')">降序 ↓</button>
   </div>
  </div>
 </div>`;
}

let coverObserver;
function releaseHome(){
 window.__homeMore?.disconnect();
 coverObserver?.disconnect();
 coverObserver=null;
}
function observeCovers(grid){
 if(!grid)return;
 function loadCover(node){
   node.style.backgroundImage='url("'+node.dataset.cover+'")';
   node.removeAttribute('data-cover');
 }
 if(!coverObserver && typeof IntersectionObserver==='function'){
   coverObserver=new IntersectionObserver(entries=>{
     for(const entry of entries)if(entry.isIntersecting && entry.target.isConnected && entry.target.dataset.cover){
       loadCover(entry.target);
       coverObserver?.unobserve(entry.target);
     }
   },{rootMargin:'200px'});
 }
 for(const node of grid.querySelectorAll('[data-cover]')){
   if(coverObserver)coverObserver.observe(node);else loadCover(node);
 }
}
function home(){
 const debt=balanceText();
 const cats=[[1,'在看'],[2,'想看'],[3,'搁置'],[4,'看过'],[5,'抛弃']];
 const all=collectionItems(), label=cats.find(x=>x[0]===category)?.[1]||'收藏';
 const filters=collectionFilters();
 const list=filterActive()?all.filter(item=>matchesFilter(item,filters)):all;
 const counts={};
 for(const item of animes()){const type=Number(item.collection_type);if(Number(item.active??1)!==0&&type)counts[type]=(counts[type]||0)+1}
 // 收藏可能有几百部：先画一屏（90 张），剩下滚到底自动补，避免一次建几千个节点和几百个封面请求
 const BATCH=90;
 const limit=collectionRenderedCounts.get(category)||BATCH;
 const paged=list.length>limit;
 const shown=paged?list.slice(0,limit):list;
 releaseHome();
 app.innerHTML=`
 <div class="quick-row">
  <button class="quick" type="button" onclick="openOfflinePage()"><span class="quick-icon">${ICON.play}</span><span class="quick-text">本机视频</span></button>
  <button class="quick" type="button" onclick="openRulesPage()"><span class="quick-icon">${ICON.rule}</span><span class="quick-text">找片源</span></button>
  <button class="quick" type="button" onclick="openFindPage()"><span class="quick-icon">${ICON.search}</span><span class="quick-text">找番</span></button>
 </div>
 <div class="section-title collection-head"><div><h2>${label}</h2><small class="collection-count">${list.length} 部番剧</small></div>
  <div class="list-tools">
   <button class="tool-btn${filterActive()?' on':''}" type="button" data-tool="filter" aria-label="筛选" title="筛选" onclick="openFilterSheet()">${ICON.filter}</button>
   <button class="tool-btn" type="button" data-tool="sort" aria-label="排序" title="排序" onclick="openSortSheet()">${ICON.sort}</button>
   <button class="tool-btn${collectionQuery?' on':''}" type="button" data-tool="search" aria-label="搜索" title="搜索" onclick="toggleCollectionSearch()">${ICON.search}</button>
   <div class="layout-switch" role="group" aria-label="卡片显示方式">${LAYOUTS.map(([key,title])=>`<button type="button" data-layout="${key}" aria-pressed="${cardLayout===key}" aria-label="${title}" title="${title}">${LAYOUT_ICON[key]}</button>`).join('')}</div>
  </div>
 </div>
 ${collectionSearchOpen?`<label class="search-input"><input id="collectionSearch" type="search" value="${esc(collectionQuery)}" aria-label="搜索收藏" placeholder="搜索${esc(label)}里的番剧…" autocomplete="off" /><span>${ICON.search}</span></label>`:''}
 ${debt?`<div class="balance">${debt}</div>`:''}
 <div class="chips" role="group" aria-label="收藏分类">${cats.map(x=>`<button class="chip ${x[0]===category?'active':''}" aria-pressed="${x[0]===category}" onclick="setCat(${x[0]})">${x[1]}<small>${counts[x[0]]||0}</small></button>`).join('')}</div>
 ${list.length?`<div class="grid layout-${cardLayout}">${shown.map(animeCard).join('')}</div>${paged?'<div id="homeMore" class="home-more"></div>':''}<p class="empty" id="collectionEmpty" hidden>没有匹配的番剧</p>`
  :all.length?`<div class="empty">没有符合筛选的番剧。<br><button type="button" class="link-btn" onclick="clearFilters()">清除筛选</button></div>`
  :'<div class="empty">这里还没有番剧。<br><button type="button" class="link-btn" onclick="openFindPage()">找番并加入收藏</button></div>'}
 ${sortSheetMarkup()}
 ${filterSheetMarkup()}`;
 app.querySelectorAll('[data-layout]').forEach(button=>button.onclick=()=>setCardLayout(button.dataset.layout));
 observeCovers(app.querySelector(".grid"));
 const renderedCategory=category;
 mountHomeMore(list,shown.length,count=>collectionRenderedCounts.set(renderedCategory,count));
 const search=document.querySelector('#collectionSearch');
 if(search){
  search.addEventListener('input',()=>filterCollectionCards(search.value,list));
  if(collectionQuery)filterCollectionCards(collectionQuery,list);
 }
}
// 收藏页滚动加载：哨兵进入视野就追加下一批
function mountHomeMore(list,from,onAppend){
 const host=document.querySelector('#homeMore');
 const grid=host&&host.previousElementSibling;
 if(!host||!grid||from>=list.length)return;
 let cursor=from;
 let observer=null;
 const push=()=>{
  if(!host.isConnected)return;
  const next=list.slice(cursor,cursor+90);
  if(!next.length){cleanup();return;}
  grid.insertAdjacentHTML('beforeend',next.map(animeCard).join(''));
  observeCovers(grid);
  cursor+=next.length;
  onAppend?.(cursor);
  if(cursor>=list.length)cleanup();
 };
 const cleanup=()=>{
  if(observer){observer.disconnect();observer=null;}
  host.remove();
  if(window.__homeMore?.disconnect===cleanup)window.__homeMore=null;
 };
 if(typeof IntersectionObserver==='function'){
  observer=new IntersectionObserver(entries=>{
   if(entries.some(entry=>entry.isIntersecting))push();
  },{rootMargin:'500px'});
  observer.observe(host);
 }else{
  host.classList.add('has-button');
  const button=document.createElement('button');
  button.type='button';button.className='more-records';button.textContent='显示更多';
  button.onclick=push;
  host.append(button);
 }
 window.__homeMore={disconnect:cleanup,push};
}

function arrayValue(value){try{const result=typeof value==='string'?JSON.parse(value):value;return Array.isArray(result)?result:[]}catch(_){return []}}
// 桌面端同步来的格式 2 分集是紧凑三元组 [bgm编号或key, 集名, 类型]，这里还原成对象
function episodeEntry(raw){
 if(!Array.isArray(raw))return raw;
 const [key,label,type]=raw;
 return {key:typeof key==='number'?`bgm:${key}`:String(key),label:String(label||''),display_label:String(label||''),type:Number(type)||0};
}
function episodeList(anime){
 const list=arrayValue(anime.episodes).map(episodeEntry).filter(entry=>entry?.key!=null&&String(entry.key)!=='');if(list.length)return list;
 const count=Number(anime.episode_count);if(!Number.isInteger(count)||count<=0)return [];
 return Array.from({length:count},(_,i)=>({key:String(i+1).padStart(2,'0'),display_label:String(i+1),type:0}));
}
function episodeType(e){const n=Number(e.type??String(e.key).match(/^(\d+):/)?.[1]??0);return Number.isFinite(n)?n:0}
function typeLabel(type){return ({0:'本篇',1:'特别篇',2:'OP',3:'ED',4:'预告',5:'MAD',6:'其他'})[type]||'其他'}
function episodeNumber(ep,index){
 // 格子里只显示数字：本篇 25 / OP 02 都取末尾的数字，取不到就退回序号
 const raw=String((ep&&(ep.display_label||ep.label))||'');
 const label=raw.match(/^\s*(?:(?:本篇|特别篇|预告|其他|OP|ED|SP|OVA|PV|MAD|第)\s*)?(\d+(?:\.\d+)?)(?:\s*[集话話])?(?=\s|$|[:：·])/i);
 const key=String(ep?.key??'').match(/^(?:\d+:)?(\d+(?:\.\d+)?)$/);
 return label||key?String(Number((label||key)[1])):String(index+1);
}

function detail(){
 const a=animes().find(x=>Number(x.id)===Number(selected));if(!a){selected=null;home();return}
 const list=episodeList(a), groups=new Map();
 for(const e of list){const type=episodeType(e);if(!groups.has(type))groups.set(type,[]);groups.get(type).push(e)}
 const done=new Set(arrayValue(a.watched_episodes).map(String));
 const total=list.length||Number(a.episode_count)||0;
 const percent=total?Math.min(100,Math.round(done.size/total*100)):0;
 const airDate=String(a.air_date||'').slice(0,10);
 const score=Number(a.bgm_score||a.bgm_rating)||0;
 const status=Number(a.collection_type)||0;
 const meta=[score?`★ ${score.toFixed(1)}`:'',airDate].filter(Boolean).join(' · ');
 const groupHtml=[...groups].map(([type,eps])=>{
  const watched=eps.filter(e=>done.has(String(e.key))).length;
  return `<section class="ep-block">
   <header><b>${typeLabel(type)}</b><small data-group-count="${type}">已看 ${watched} / ${eps.length}</small></header>
   <div class="ep-grid">${eps.map((e,index)=>`<button type="button" data-episode-key="${esc(e.key)}" data-episode-type="${type}" class="${done.has(String(e.key))?'done':''}" aria-pressed="${done.has(String(e.key))}">${episodeNumber(e,index)}</button>`).join('')}</div>
  </section>`;
 }).join('');
 app.innerHTML=`
 <div class="dt-head">
  <button class="dt-back" type="button" onclick="backHome()">${ICON.back}<span>${page==='schedule'?'周表':'收藏'}</span></button>
 </div>
 <div class="dt-hero">
  <div class="dt-cover" ${cover(a)}>
   <button class="dt-bgm" type="button" onclick="openBgmPage(${a.id})" aria-label="在 Bangumi 查看详情与评论">↗</button>
  </div>
  <div class="dt-info">
   <h2>${esc(name(a))}</h2>
   ${meta?`<div class="dt-meta">${esc(meta)}</div>`:''}
   <div class="dt-progress"><b>${done.size}</b><span>/ ${total||'?'} 集已看</span></div>
   <div class="dt-track"><i style="width:${percent}%"></i></div>
   <div class="dt-actions">
    <button class="dt-status" type="button" onclick="openStatusSheetById(${a.id})">${STATUS_NAMES[status]||'未收藏'}<em>⌄</em></button>
    <button class="dt-play" type="button" onclick="playAnime(${a.id})">${ICON.play}<span>播放</span></button>
   </div>
  </div>
 </div>
 ${a.summary?`<div class="dt-summary" id="detailSummary"><p>${esc(a.summary)}</p><button type="button" id="summaryToggle">展开全部</button></div>`:''}
 ${groupHtml||'<div class="empty">剧集资料暂缺，暂无可标记的集数。</div>'}`;
 app.querySelectorAll('[data-episode-key]').forEach(button=>button.onclick=()=>toggleEpisode(a.id,button.dataset.episodeKey));
 const summaryToggle=document.querySelector('#summaryToggle');
 if(summaryToggle){
  summaryToggle.onclick=()=>{
   const box=document.querySelector('#detailSummary');
   const open=box.classList.toggle('is-open');
   summaryToggle.textContent=open?'收起':'展开全部';
  };
 }
 updateEpisodeButtons();
}

function updateEpisodeButtons(){
 const a=animes().find(x=>Number(x.id)===Number(selected));if(!a)return;
 const done=new Set(arrayValue(a.watched_episodes).map(String));
 app.querySelectorAll('[data-episode-key]').forEach(button=>{const watched=done.has(button.dataset.episodeKey);button.classList.toggle('done',watched);button.setAttribute('aria-pressed',String(watched))});
 app.querySelectorAll('[data-group-count]').forEach(label=>{const buttons=[...app.querySelectorAll('[data-episode-key]')].filter(b=>b.dataset.episodeType===label.dataset.groupCount);label.textContent=`已看 ${buttons.filter(b=>done.has(b.dataset.episodeKey)).length} / ${buttons.length}`});
 // 顶部的「9 / 26 集已看」和进度条也要跟着走，不然点完格子数字不动
 const all=[...app.querySelectorAll('[data-episode-key]')];
 const total=all.length||0;
 const seen=all.filter(b=>done.has(b.dataset.episodeKey)).length;
 const countNode=app.querySelector('.dt-progress b');
 const totalNode=app.querySelector('.dt-progress span');
 const track=app.querySelector('.dt-track i');
 if(countNode)countNode.textContent=String(seen);
 if(totalNode)totalNode.textContent=`/ ${total||'?'} 集已看`;
 if(track)track.style.width=`${total?Math.min(100,Math.round(seen/total*100)):0}%`;
}
function eventEpisodeText(e,animeHint){
 const keys=arrayValue(e.episodes);if(!keys.length)return '';
 // animeHint：记录页已经建好 id→番 的映射，别在每条记录里再全表 find 一遍
 const anime=animeHint!==undefined?animeHint:animes().find(a=>Number(a.id)===Number(e.anime_id));
 const episodes=anime?episodeList(anime):[],groups=new Map();
 for(const key of keys){const ep=episodes.find(item=>String(item.key)===String(key)),label=ep?typeLabel(episodeType(ep)):'集数';if(!groups.has(label))groups.set(label,[]);groups.get(label).push(ep?.display_label||String(key))}
 return [...groups].map(([label,items])=>`${label} ${items.join('、')}`).join(' · ');
}
let recordsLimit=60;

function recordCard(e,byId,timestamp){
 const episode=eventEpisodeText(e,byId.get(Number(e.anime_id)));
 const title=e.event_type==='watch'?'观看记录':e.event_type==='anime_comment'?'番剧评论':e.event_type==='note'?'随手记录':'其他记录';
 return `<article class="card record">
   <div class="record-head"><span class="record-type">${title}</span><span class="record-date">${esc(formatTime(e.created_at,timestamp))}</span>${e.content?`<button class="record-edit" type="button" onclick="editNote(${e.id})">编辑</button>`:''}</div>
   ${episode?`<h3>${esc(episode)}</h3>`:''}
   <b>${esc(name(byId.get(Number(e.anime_id))||{})||'未关联番剧')}</b>
   ${e.content?`<p>${esc(e.content)}</p>`:''}
  </article>`;
}

function records(){
 const debt=balanceText();
 const byId=new Map(animes().map(a=>[Number(a.id),a]));
 const list=tables().events.map(event=>({event,time:Date.parse(event.created_at)}));
 list.sort((a,b)=>(Number.isFinite(b.time)?b.time:-Infinity)-(Number.isFinite(a.time)?a.time:-Infinity));
 // 记录可能上千条：先渲染一屏，剩下的点「显示更多」再补，避免一次插入几千个节点
 const first=list.slice(0,recordsLimit).map(row=>recordCard(row.event,byId,row.time)).join('');
 app.innerHTML=`<div class="section-title"><h2>看番记录</h2><button onclick="noteForm()">写记录</button></div>${debt?`<div class="balance">${debt}</div>`:''}${list.length?first+`<div id="recordsMore"></div>`:'<div class="empty">还没有记录。<br>点右上角「写记录」记下今天看的番。</div>'}`;
 updateRecordsMore(list,byId);
}

function updateRecordsMore(list,byId){
 const host=document.querySelector('#recordsMore');
 if(!host)return;
 const left=list.length-Math.min(recordsLimit,list.length);
 host.innerHTML=left>0?`<button class="more-records" type="button" onclick="moreRecords()">显示更多（还剩 ${left} 条）</button>`:'';
 window.__recordsCache={list,byId};
}

function moreRecords(){
 const cache=window.__recordsCache;
 const host=document.querySelector('#recordsMore');
 if(!cache||!host)return;
 const from=recordsLimit;
 recordsLimit+=60;
 const html=cache.list.slice(from,recordsLimit).map(row=>recordCard(row.event,cache.byId,row.time)).join('');
 host.insertAdjacentHTML('beforebegin',html);
 updateRecordsMore(cache.list,cache.byId);
}

// ---------------- 统计 ----------------
const STATS_PERIOD_KEY='mobile-player:stats-period';
// ---------------- 周表 ----------------
const SCHEDULE_PREFIX='mobile-player:schedule:';
const WEEKDAY_NAMES=['周一','周二','周三','周四','周五','周六','周日'];
let scheduleWeek='', scheduleData=null, scheduleDataWeek='', scheduleError='';
const scheduleRequests=new Map();
let scheduleMineOnly=readLocal('mobile-player:schedule-mine',false)===true;
function toggleScheduleMine(){
 scheduleMineOnly=!scheduleMineOnly;
 writeLocal('mobile-player:schedule-mine',scheduleMineOnly);
 renderSchedule();
}

function isoWeekKey(date){
 const d=new Date(Date.UTC(date.getFullYear(),date.getMonth(),date.getDate()));
 const day=d.getUTCDay()||7;
 d.setUTCDate(d.getUTCDate()+4-day);
 const year=d.getUTCFullYear();
 const week=Math.ceil(((d-Date.UTC(year,0,1))/86400000+1)/7);
 return `${year}-W${String(week).padStart(2,'0')}`;
}

function weekToDate(key){
 const [year,week]=String(key).split('-W');
 const simple=new Date(Number(year),0,4);
 const day=simple.getDay()||7;
 const monday=new Date(simple);
 monday.setDate(simple.getDate()-day+1+(Number(week)-1)*7);
 return monday;
}

function shiftWeek(key,delta){
 const date=weekToDate(key);
 date.setDate(date.getDate()+delta*7);
 return isoWeekKey(date);
}

function currentWeekKey(){return scheduleWeek||isoWeekKey(new Date());}

function cachedWeek(key){
 const saved=readLocal(SCHEDULE_PREFIX+key,null);
 if(!saved||!saved.data)return null;
 return saved;
}

function saveWeek(key,data){
 try{localStorage.setItem(SCHEDULE_PREFIX+key,JSON.stringify({at:Date.now(),data}));}catch(_){/* 存不下就算了，不阻塞显示 */}
 try{
  const keys=Object.keys(localStorage).filter(name=>name.startsWith(SCHEDULE_PREFIX));
  if(keys.length>20){
   const sorted=keys.map(name=>{let at=0;try{at=JSON.parse(localStorage.getItem(name)).at||0}catch(_){}return {name,at};})
     .sort((left,right)=>left.at-right.at);
   sorted.slice(0,keys.length-20).forEach(item=>localStorage.removeItem(item.name));
  }
 }catch(_){}
}

function scheduleSubText(){
 const saved=cachedWeek(currentWeekKey());
 if(!saved)return '还没有缓存，连上电脑后拉一次';
 const when=new Date(saved.at);
 const stamp=`${when.getMonth()+1}-${String(when.getDate()).padStart(2,'0')} ${String(when.getHours()).padStart(2,'0')}:${String(when.getMinutes()).padStart(2,'0')}`;
 const days=Math.floor((Date.now()-saved.at)/86400000);
 return days>=7?`数据截至 ${stamp}（已 ${days} 天没更新，建议连电脑刷新）`:`数据截至 ${stamp}`;
}

let scheduleDay = 0;   // 1..7：选中哪一天；0 表示还没选（打开时默认今天）

function scheduleProgress(bgm) {
  if (!bgm) return '';
  const anime = animes().find(item => Number(item.id) === Number(bgm));
  if (!anime) return '';
  const done = arrayValue(anime.watched_episodes).length;
  const total = Number(anime.episode_count) || episodeList(anime).length || 0;
  return total ? `${done} / ${total}` : '';
}

function scheduleRow(item) {
  const mine = Number(item.mine) > 0;
  const progress = scheduleProgress(item.bgm);
  const sub = mine ? (progress ? `在追 · ${progress}` : '在追') : '未收藏';
  return `<button class="sch-row${mine ? ' is-mine' : ''}" type="button"
    data-bgm="${item.bgm || ''}" data-title="${esc(item.title)}" data-mine="${mine ? 1 : 0}">
    <span class="sch-time">${esc(item.t || '--:--')}</span>
    <span class="sch-main"><b>${esc(item.title)}</b><small>${esc(sub)}</small></span>
    <span class="sch-go" aria-hidden="true">${mine ? '›' : '＋'}</span>
  </button>`;
}

function openScheduleRow(button) {
  const bgm = Number(button.dataset.bgm || 0);
  const mine = button.dataset.mine === '1';
  if (mine && bgm && animes().some(anime=>Number(anime.id)===bgm)) { openAnime(bgm); return; }
  // 不在收藏里：去「找番」并带上番名，顺手能加收藏
  openFindPage();
  const input = document.querySelector('#findQuery');
  if (input) {
    input.value = button.dataset.title || '';
    if(input.value)runFindSearch();
  }
}

function renderSchedule() {
  const week = currentWeekKey();
  const cached = cachedWeek(week);
  const data = (scheduleDataWeek===week?scheduleData:null) || cached?.data;
  const [year, wk] = week.split('-W');
  const mineOnly = scheduleMineOnly;
  let days = (data && data.days) || [];
  if (data && mineOnly) {
    days = days.map(day => ({ ...day, items: (day.items || []).filter(item => item.mine > 0) }));
  }
  const todayNo = new Date().getDay() || 7;
  const isThisWeek = week === isoWeekKey(new Date());
  // 打开就停在今天；翻到别的周时从周一开始
  const active = scheduleDay || (isThisWeek ? todayNo : 1);
  const current = days.find(day => Number(day.day) === active) || { day: active, date: '', items: [] };
  const mineCount = days.reduce((sum, day) => sum + (day.items || []).filter(item => item.mine > 0).length, 0);
  const range = data && data.monday
    ? `${data.monday.slice(5).replace('-', '/')}–${(() => {
        const base = new Date(data.monday);
        base.setDate(base.getDate() + 6);
        return `${String(base.getMonth() + 1).padStart(2, '0')}/${String(base.getDate()).padStart(2, '0')}`;
      })()}`
    : '';
  const weekdayLabel = WEEKDAY_NAMES[active - 1];
  const rows = (current.items || []).map(scheduleRow).join('');
  const nextDay = days.find(day => Number(day.day) > active && (day.items || []).length);
  const todayBlock = active === todayNo && isThisWeek ? '今天' : weekdayLabel;

  const head = `<div class="sch-head">
    <div class="sch-head-text">
      <b>周表</b>
      <small>${esc(`${year} 第 ${Number(wk)} 周`)}${range ? ` · ${esc(range)}` : ''}${data ? ` · 在追 ${mineCount} 部` : ''}</small>
    </div>
    <button type="button" class="sch-filter${mineOnly ? ' on' : ''}" aria-pressed="${mineOnly}" onclick="toggleScheduleMine()">只看在追</button>
    <button type="button" class="sch-refresh" data-refresh aria-label="刷新周表" ${scheduleRequests.has(week)?'disabled':''} onclick="loadSchedule(currentWeekKey())">↻</button>
  </div>
  <div class="sch-week">
    <button type="button" data-week="${shiftWeek(week, -1)}" aria-label="上一周">‹</button>
    <span>${esc(weekdayLabel)} · ${esc(current.date ? current.date.slice(5).replace('-', '/') : '—')}</span>
    <button type="button" data-week="${shiftWeek(week, 1)}" aria-label="下一周">›</button>
  </div>
  <div class="sch-days">${days.map(day => {
    const on = Number(day.day) === active;
    const isToday = isThisWeek && Number(day.day) === todayNo;
    return `<button type="button" class="sch-daychip${on ? ' on' : ''}${isToday ? ' is-today' : ''}" data-day="${day.day}" aria-pressed="${on}" aria-label="${esc(WEEKDAY_NAMES[Number(day.day)-1])}${isToday?'，今天':''}">
      <span>${isToday ? '今天' : WEEKDAY_NAMES[Number(day.day) - 1].slice(1)}</span>
      <b>${day.date ? day.date.slice(8).replace(/^0/, '') : '–'}</b>
    </button>`;
  }).join('')}</div>`;

  let body = '';
  if (scheduleRequests.has(week) && !data) body = '<div class="empty" role="status">正在从电脑读取周表…</div>';
  else if (!data) body = `<div class="empty">${esc(scheduleError || '这条周还没缓存')}<br>连上电脑后再打开一次，或点上面的箭头换一周。</div>`;
  else if (!rows) body = `<div class="empty">${esc(todayBlock)}没有${mineOnly ? '在追的番' : '更新的番'}。<br>${nextDay ? `下一天有 ${(nextDay.items || []).length} 部。` : '这一周就这样了。'}</div>`;
  else body = `<div class="sch-list">${rows}</div>`;

  const tail = nextDay
    ? `<button type="button" class="sch-next" data-jump="${nextDay.day}">${WEEKDAY_NAMES[Number(nextDay.day) - 1]} · ${(nextDay.items || []).length} 部 ›</button>`
    : '';
  app.innerHTML = head + body + tail;
  if (data && current.items && current.items.length) {
    app.querySelectorAll('.sch-row').forEach(button => { button.onclick = () => openScheduleRow(button); });
  }
  app.querySelectorAll('[data-day]').forEach(chip => {
    chip.onclick = () => {
      scheduleDay = Number(chip.dataset.day);
      renderSchedule();
    };
  });
  app.querySelectorAll('[data-week]').forEach(button => {
    button.onclick = () => {
      scheduleWeek = button.dataset.week;
      scheduleDay = 0;
      scheduleError = '';
      loadSchedule(scheduleWeek);
    };
  });
  const jump = app.querySelector('[data-jump]');
  if (jump) jump.onclick = () => {
    scheduleDay = Number(jump.dataset.jump);
    renderSchedule();
    window.scrollTo({ top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth' });
  };
  // 选中的那天挪到星期条中间，省得自己滑
  const strip = app.querySelector('.sch-days');
  const chip = strip && strip.querySelector('.sch-daychip.on');
  if (strip && chip) strip.scrollLeft = chip.offsetLeft - (strip.clientWidth - chip.offsetWidth) / 2;
}

function loadSchedule(week){
 const key=week||currentWeekKey();
 const visible=()=>page==='schedule'&&selected===null&&key===currentWeekKey();
 if(!scheduleRequests.has(key)){
  if(key===currentWeekKey())scheduleError='';
  const request=pcGet(`api/schedule?week=${encodeURIComponent(key)}`).then(text=>{
   const payload=JSON.parse(text);
   if(!payload.ok||!Array.isArray(payload.days))throw new Error(payload.message||'电脑返回异常');
   saveWeek(key,payload);
   if(key===currentWeekKey()){scheduleData=payload;scheduleDataWeek=key;scheduleError='';}
  }).catch(error=>{
   if(key===currentWeekKey())scheduleError=error.message||'没读到周表';
  }).finally(()=>{
   scheduleRequests.delete(key);
   if(visible())renderSchedule();
  });
  scheduleRequests.set(key,request);
 }
 if(visible())renderSchedule();
 return scheduleRequests.get(key);
}

// 只在进入周表时定位今天。刷新、筛选和从详情返回都保留正在浏览的日期。
function resetScheduleToToday(){
 scheduleWeek=isoWeekKey(new Date());
 scheduleDay=0;
 scheduleError='';
 ui.positions.schedule=0;
}

function schedule(){
 if(!scheduleWeek)resetScheduleToToday();
 loadSchedule(scheduleWeek);
 const next=shiftWeek(scheduleWeek,1);
 if(!cachedWeek(next))loadSchedule(next);
}

function statsPeriod(){
 const saved=readLocal(STATS_PERIOD_KEY,'day');
 return ['day','week','month'].includes(saved)?saved:'day';
}
function setStatsPeriod(value){
 writeLocal(STATS_PERIOD_KEY,value);
 stats();
}

function statsWeekOf(date){
 const d=new Date(Date.UTC(date.getFullYear(),date.getMonth(),date.getDate()));
 const day=d.getUTCDay()||7;
 d.setUTCDate(d.getUTCDate()+4-day);
 const year=d.getUTCFullYear();
 const week=Math.ceil(((d-Date.UTC(year,0,1))/86400000+1)/7);
 return `${year}-W${String(week).padStart(2,'0')}`;
}

function statsMonthOf(date){return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}`;}

function statsData(){
 const dayStart=Number(settingMap().day_start_hour??4);
 const events=tables().events||[];
 const perDay=new Map(), perWeek=new Map(), perMonth=new Map();
 let total=0;
 const perAnime=new Map();
 const hours=[0,0,0,0];
 for(const event of events){
  if(event.event_type!=='watch')continue;
  const count=arrayValue(event.episodes).length;
  if(!count)continue;
  total+=count;
  const when=new Date(event.created_at);
  const shifted=new Date(when.getTime()-dayStart*3600000);
  const dayKeyText=`${shifted.getFullYear()}-${String(shifted.getMonth()+1).padStart(2,'0')}-${String(shifted.getDate()).padStart(2,'0')}`;
  perDay.set(dayKeyText,(perDay.get(dayKeyText)||0)+count);
  const wk=statsWeekOf(shifted), mo=statsMonthOf(shifted);
  perWeek.set(wk,(perWeek.get(wk)||0)+count);
  perMonth.set(mo,(perMonth.get(mo)||0)+count);
  const hour=when.getHours();
  if(Number.isFinite(hour))hours[Math.min(3,Math.floor(hour/6))]+=count;
  const id=Number(event.anime_id);
  if(id)perAnime.set(id,(perAnime.get(id)||0)+count);
 }
 const today=new Date();
 let month=0;
 for(let i=0;i<30;i+=1){
  const d=new Date(today);d.setDate(d.getDate()-i);
  const key=`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
  month+=perDay.get(key)||0;
 }
 let streak=0;
 for(let i=0;i<400;i+=1){
  const d=new Date(today);d.setDate(d.getDate()-i);
  const key=`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
  const hit=perDay.get(key)||0;
  if(hit>0)streak+=1;
  else if(i>0||streak>0)break;
 }
 const period=statsPeriod();
 const todayKey=`${today.getFullYear()}-${String(today.getMonth()+1).padStart(2,'0')}-${String(today.getDate()).padStart(2,'0')}`;
 const todayWeek=statsWeekOf(today), todayMonth=statsMonthOf(today);
 const days=[];
 if(period==='week'){
  for(let i=11;i>=0;i-=1){
   const d=new Date(today);d.setDate(d.getDate()-i*7);
   const key=statsWeekOf(d);
   days.push({label:`${d.getMonth()+1}/${d.getDate()}`,value:perWeek.get(key)||0,isToday:key===todayWeek});
  }
 }else if(period==='month'){
  for(let i=11;i>=0;i-=1){
   const d=new Date(today.getFullYear(),today.getMonth()-i,1);
   const key=statsMonthOf(d);
   days.push({label:`${d.getMonth()+1}月`,value:perMonth.get(key)||0,isToday:key===todayMonth});
  }
 }else{
  for(let i=13;i>=0;i-=1){
   const d=new Date(today);d.setDate(d.getDate()-i);
   const key=`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
   days.push({label:`${d.getMonth()+1}/${d.getDate()}`,value:perDay.get(key)||0,isToday:key===todayKey});
  }
 }
 let series=days;
 if(period!=='day'){
  const first=series.findIndex(day=>day.value>0);
  if(first>0)series=series.slice(Math.max(0,first-1));
 }
 const peak=series.reduce((top,day)=>Math.max(top,day.value),0);
 const counts={};
 let active=0;
 for(const anime of animes()){
  if(anime.active===0)continue;
  const type=Number(anime.collection_type)||0;
  if(!type)continue;
  active+=1;
  counts[type]=(counts[type]||0)+1;
 }
 const top=[...perAnime].sort((a,b)=>b[1]-a[1]).slice(0,5).map(([id,count])=>({
  name:name(animes().find(a=>Number(a.id)===id)||{})||`#${id}`,count,
 }));
 return {total,month,streak,days:series,peak,counts,active,hours,top,period};
}

function stats(){
 const d=statsData();
 if(!d.total){
  app.innerHTML=`<div class="page-title-bar"><h2>统计</h2><p>看番的节奏会显示在这里</p></div>
   <div class="empty">还没有观看记录。<br>在番剧详情里点几集「已看」，这里就会长出来。</div>`;
  return;
 }
 // 柱高按像素算，数字才能贴着柱子顶走；0 就什么都不画
 const CHART_HEIGHT=100;
 const max=Math.max(1,d.peak);
 const bars=d.days.map((day,index)=>{
  const height=day.value?Math.max(4,Math.round(day.value/max*CHART_HEIGHT)):0;
  const showLabel=day.isToday||index%2===0||d.days.length<=13;
  return `<div class="bar-col${day.isToday?' is-today':''}">
   <div class="bar-stack">
    <span class="bar-value">${day.value||''}</span>
    ${day.value?`<div class="bar" style="height:${height}px"></div>`:''}
   </div>
   <small>${showLabel?day.label:''}</small>
  </div>`;
 }).join('');
 const totalActive=Math.max(1,d.active);
 const dist=[1,2,3,4,5].map(type=>{
  const count=d.counts[type]||0;
  return `<div class="dist-row"><span>${STATUS_NAMES[type]}</span><div class="dist-track"><i style="width:${Math.round(count/totalActive*100)}%"></i></div><b>${count}</b></div>`;
 }).join('');
 const hourLabels=['凌晨 0-6','上午 6-12','下午 12-18','晚上 18-24'];
 const hourMax=Math.max(1,...d.hours);
 const hourRows=d.hours.map((value,index)=>`<div class="dist-row"><span>${hourLabels[index]}</span><div class="dist-track"><i style="width:${Math.round(value/hourMax*100)}%"></i></div><b>${value}</b></div>`).join('');
 const topRows=d.top.map((item,index)=>`<div class="top-row"><em>${index+1}</em><span>${esc(item.name)}</span><b>${item.count} 集</b></div>`).join('');
 const chartTitle=d.period==='week'?'近 12 周':d.period==='month'?'近 12 个月':'近 14 天';
 const chartNote=d.period==='week'?'每周看的集数':d.period==='month'?'每月看的集数':'每天看的集数';
 app.innerHTML=`<div class="page-title-bar"><h2>统计</h2><p>看番的节奏都在这儿</p></div>
  <div class="stat-cards">
   <div class="stat-card"><b>${d.total}</b><small>累计集数</small></div>
   <div class="stat-card"><b>${d.month}</b><small>近 30 天</small></div>
   <div class="stat-card"><b>${d.streak}</b><small>连续天数</small></div>
  </div>
  <div class="sch-tabs stats-tabs">
   <button type="button" class="${d.period==='day'?'on':''}" onclick="setStatsPeriod('day')">日</button>
   <button type="button" class="${d.period==='week'?'on':''}" onclick="setStatsPeriod('week')">周</button>
   <button type="button" class="${d.period==='month'?'on':''}" onclick="setStatsPeriod('month')">月</button>
  </div>
  <section class="card chart-card">
   <div class="chart-head"><b>${chartTitle}</b><small>${chartNote}</small></div>
   <div class="chart">${bars}</div>
  </section>
  <section class="card">
   <div class="chart-head"><b>收藏分布</b><small>共 ${d.active} 部</small></div>
   ${dist}
  </section>
  <section class="card">
   <div class="chart-head"><b>观看时段</b><small>按开始时间算</small></div>
   ${hourRows}
  </section>
  ${d.top.length?`<section class="card">
   <div class="chart-head"><b>看得最多</b><small>前 5 部</small></div>
   ${topRows}
  </section>`:''}`;
}

function noteForm(){
 const opening=!composerOpen;if(opening)captureUi();composerOpen=true;
 releaseRecords();
 app.innerHTML=`<div class="detail-top"><button class="back" onclick="showPage('records')">${ICON.back}<span>记录</span></button></div><div class="form"><h2>写记录</h2><label for="content">内容</label><textarea id="content" placeholder="今天看了什么？"></textarea><button class="primary" onclick="addNote()">保存到手机</button></div>`;
 document.querySelector('#content').value=ui.noteDraft||'';if(opening){restorePosition();persistUi()}
}
let editingNoteId=null;

function editNote(id){
 captureUi();
 if(!renderNoteEdit(id))return;
 restorePosition();
 persistUi();
}

function renderNoteEdit(id){
 const event=(tables().events||[]).find(e=>Number(e.id)===Number(id));
 if(!event){toast('这条记录已经不在了','error');return false;}
 releaseRecords();
 editingNoteId=Number(id);
 composerOpen=true;
 app.innerHTML=`<div class="detail-top"><button class="back" onclick="cancelNoteEdit()">${ICON.back}<span>记录</span></button></div>
  <div class="form"><h2>编辑记录</h2><label for="content">内容</label><textarea id="content" placeholder="改一改这段记录…"></textarea>
  <button class="primary" onclick="saveNoteEdit()">保存修改</button></div>`;
 document.querySelector('#content').value=Number(ui.editDraft?.id)===editingNoteId?ui.editDraft.content:event.content||'';
 return true;
}

function cancelNoteEdit(){
 showPage('records');
}

// 就地改内容：保留 record_uid 与 created_at，只把 updated_at 推新，
// 电脑端合并时同一条记录取较新的版本，不会变成两条。
function saveNoteEdit(){
 const id=editingNoteId;
 if(!id)return;
 const text=String(document.querySelector('#content')?.value||'').trim();
 if(!text){toast('内容不能为空');return;}
 const event=(tables().events||[]).find(e=>Number(e.id)===Number(id));
 if(!event){toast('这条记录已经不在了','error');return;}
 event.content=text;
 event.updated_at=nowIso();
 if(!save())return;
 document.querySelector('#content')?.remove();
 showPage('records');
 ui.editDraft=null;
 persistUi();
 toast('记录已更新');
}

function readLocal(key,fallback){try{const raw=localStorage.getItem(key);return raw===null?fallback:JSON.parse(raw)}catch(_){return fallback}}
function writeLocal(key,value){try{localStorage.setItem(key,JSON.stringify(value));return true}catch(_){return false}}
const PREF_KEY='mobile-player:prefs',DM_KEY='handbook.danmaku.settings',THEME_KEY='mobile-app:theme';
const APP_VERSION=(()=>{try{return String(native.version?native.version():'')||'1.0.28'}catch(_){return '1.0.28'}})();
function playerPrefs(){const value=readLocal(PREF_KEY,{});return value&&typeof value==='object'?value:{}}
function savePref(patch){writeLocal(PREF_KEY,{...playerPrefs(),...patch});try{window.HandbookPlayer?.applyPrefs?.()}catch(_){}}
function seedDanmakuDefaults(){
 // 内置的弹弹play 凭据（桌面版已配置）只在用户从未填过时补进去，填过就以用户的为准
 const builtin=window.HANDBOOK_DANMAKU_DEFAULTS;
 if(!builtin||!builtin.appId||!builtin.appSecret)return;
 const saved=readLocal(DM_KEY,{});
 if(saved&&saved.appId&&saved.appSecret)return;
 writeLocal(DM_KEY,{...saved,sourceMode:saved.sourceMode||builtin.sourceMode||'dandanplay',appId:builtin.appId,appSecret:builtin.appSecret});
}
seedDanmakuDefaults();
function dmPrefs(){const value=readLocal(DM_KEY,{});return value&&typeof value==='object'?value:{}}
function saveDm(patch){writeLocal(DM_KEY,{...dmPrefs(),...patch});if(typeof dmLoadPrefs==='function'){try{dmLoadPrefs();dmSyncControls();}catch(_){}}
 if(window.HandbookPlayer?.commitDanmakuPrefs)window.HandbookPlayer.commitDanmakuPrefs();}
function applyTheme(mode){const value=['light','dark'].includes(mode)?mode:'auto';writeLocal(THEME_KEY,value);
 const dark=value==='dark'||(value==='auto'&&Boolean(window.matchMedia?.('(prefers-color-scheme: dark)')?.matches));
 document.documentElement.dataset.theme=dark?'dark':'light';document.documentElement.dataset.themeMode=value;
 document.querySelector('meta[name="theme-color"]')?.setAttribute('content',dark?'#111014':'#f7f5fb');}
function toast(text){let node=document.querySelector('#appToast');if(!node){node=document.createElement('p');node.id='appToast';node.setAttribute('role','status');document.body.append(node)}
 node.textContent=text;node.classList.add('is-visible');clearTimeout(toast.timer);toast.timer=setTimeout(()=>node.classList.remove('is-visible'),2000)}
function openOfflinePage(){
 const node=document.querySelector('#offlinePage');if(!node)return;
 node.hidden=false;document.body.classList.add('page-open');
 syncNav();
 if(window.AndroidPlayer?.scanMedia)window.AndroidPlayer.scanMedia();
 else renderOfflineLibrary({folders:[],ignored:0});   // 预览环境没有原生桥时直接渲染
}
let offlineDeleting=false;
function updateOfflineDeleteButtons(){
 document.querySelectorAll('#mpOfflineList [data-del-folder]').forEach(button=>{button.disabled=offlineDeleting;});
}
function deleteOfflineFiles(episodes,question){
 if(offlineDeleting)return;
 const list=episodes.filter(ep=>ep.source&&ep.target).map(({source,target})=>({source,target}));
 if(!list.length){toast('这些视频不在手机上，删不了');return}
 if(!confirm(`${question}\n文件会从手机里移除，不能恢复。`))return;
 if(!window.AndroidPlayer?.deleteLocalMedia){
  toast('预览环境不能删除文件');
  return;
 }
 offlineDeleting=true;
 updateOfflineDeleteButtons();
 toast('正在删除…');
 try{window.AndroidPlayer.deleteLocalMedia(JSON.stringify(list));}
 catch(_){completeMediaDelete(0,0);}
}

function completeMediaDelete(total,failed){
 offlineDeleting=false;
 updateOfflineDeleteButtons();
 if(!total)toast('删除失败，请重试');
 else if(failed)toast(`${failed} 个文件未能删除`);
 else toast(total>1?`已删除 ${total} 个文件`:'已删除');
 window.HandbookMobile.refreshOfflineLibrary();
}

function closeOfflinePage(){
 const node=document.querySelector('#offlinePage');
 if(!node||node.hidden)return false;
 node.hidden=true;document.body.classList.remove('page-open');syncNav();
 return true;
}
function mediaRootPicked(path){
 if(path)toast('目录已选择，开始扫描');
 if(window.AndroidPlayer?.scanMedia)window.AndroidPlayer.scanMedia();
}
// 原生扫描结果：只含授权目录里手账归档的番剧文件夹；番外文件已在原生侧过滤进 ignored。
let offlineManage=false;
let offlineLastData=null;

function setOfflineManage(on){
 offlineManage=Boolean(on);
 const button=document.querySelector('#mpOfflineManage');
 if(button){button.textContent=offlineManage?'完成':'管理';button.setAttribute('aria-pressed',String(offlineManage))}
 if(offlineLastData)renderOfflineLibrary(offlineLastData);
}

function renderOfflineLibrary(data){
 data=data&&typeof data==='object'?data:{};
 if(!data.error)offlineLastData=data;
 const list=document.querySelector('#mpOfflineList'),hint=document.querySelector('#mpOfflineHint'),summary=document.querySelector('#mpOfflineSummary');
 if(!list)return;
 const pickHtml=`<button class="offline-pick" onclick="window.AndroidPlayer?window.AndroidPlayer.pickMediaRoot():toast('预览里没有原生目录选择')">选择手账视频目录</button>`;
 if(data.error==='notSet'){hint.textContent='先指定手账视频目录：把电脑端「media」里按「番名 [bgm-编号]」归档的文件夹拷到手机，再选择那个文件夹。';hint.classList.add('is-error');list.innerHTML=pickHtml;summary.textContent='尚未设置目录';return}
 if(data.error==='noAccess'){hint.textContent='目录访问权限已失效（重装应用或目录被移动），请重新选择。';hint.classList.add('is-error');list.innerHTML=pickHtml;summary.textContent='权限失效';return}
 if(data.error){hint.textContent='扫描失败：'+(data.message||'目录读不出来，换个位置再试。');hint.classList.add('is-error');list.innerHTML=pickHtml;summary.textContent='扫描失败';return}
 hint.classList.toggle('is-error',Boolean(data.permissionLost));
 hint.textContent=data.permissionLost?'外部视频目录已无法读取，仍可播放手机下载的文件。请重新选择外部目录。'
  :'这里会显示手机下载的视频，以及你授权的手账视频目录。';
 const folders=Array.isArray(data.folders)?data.folders:[];
 if(!folders.length){list.innerHTML=`<div class="empty">这里还没有手账离线视频。<br>把电脑端「media」里已整理的番剧文件夹拷到手机，${pickHtml}</div>`;summary.textContent='没有离线视频';return}
 let total=0;folders.forEach(f=>total+=(f.files||[]).length);
 summary.textContent=`${folders.length} 部番剧 · ${total} 集`+(data.ignored?` · 忽略 ${data.ignored} 个无关项`:'');
 const animeTable=animes();
 const cards=folders.map(folder=>{
  const tagId=Number(folder.animeId)||0;
  const animeHit=tagId?animeTable.find(a=>Number(a.id)===tagId):null;
  const hit=animeHit||animeTable.find(a=>name(a)===folder.clean||(a.name||'')===folder.clean);
  const title=hit?name(hit):(folder.clean||folder.name);
  const eps=(folder.files||[]).slice().sort((x,y)=>(x.episode||0)-(y.episode||0)||x.name.localeCompare(y.name));
  const items=eps.map((ep,i)=>{
   const label=esc(ep.episode?`第 ${ep.episode} 集`:ep.name);
   if(!offlineManage)return `<button data-offline-ep="${esc(folder.name)}§${i}">${label}</button>`;
   // 管理态：每个条目多一个删除入口，避免要长按或翻菜单才找得到。
   return `<div class="offline-ep-cell">
    <button data-offline-ep="${esc(folder.name)}§${i}">${label}</button>
    <button class="offline-ep-delete" type="button" data-del-folder="${esc(folder.name)}" data-del-index="${i}" aria-label="删除 ${label}">删除</button>
   </div>`;
  }).join('');
  const episodes=eps.map(ep=>({label:ep.episode?`第 ${ep.episode} 集`:ep.name,url:ep.url||'',
   source:ep.source||'',target:ep.target||'',name:ep.name||''}));
  offlineEpisodes[folder.name]=episodes;
  return `<div class="card offline-anime">
   <div class="offline-head"><b>${esc(title)}</b><small>${hit?'':'未匹配到收藏 · '}${eps.length} 集</small></div>
   ${offlineManage?`<button class="offline-folder-delete" type="button" data-del-folder="${esc(folder.name)}">删除这一部（${eps.length} 集）</button>`:''}
   <div class="rule-episodes${offlineManage?' offline-manage':''}">${items}</div>
  </div>`;
 }).join('');
 list.innerHTML=cards;
 updateOfflineDeleteButtons();
 list.querySelectorAll('[data-offline-ep]').forEach(button=>button.onclick=()=>{
  const [folder,index]=button.dataset.offlineEp.split('§');
  const eps=offlineEpisodes[folder]||[];
  const ep=eps[Number(index)];
  if(!ep)return;
  const folderData=folders.find(f=>f.name===folder);
  const tagId=Number(folderData?.animeId)||0;
  const anime=tagId?animeTable.find(a=>Number(a.id)===tagId):null;
  const hit=anime||animeTable.find(a=>name(a)===(folderData?.clean||''));
  const title=hit?name(hit):(folderData?.clean||folder);
  if(window.HandbookPlayer?.showOffline(title,eps,Number(index)))closeOfflinePage();
 });

 // 管理态：单个条目删除 / 整部删除
 list.querySelectorAll('[data-del-index]').forEach(button=>button.onclick=()=>{
  const folder=button.dataset.delFolder;
  const ep=(offlineEpisodes[folder]||[])[Number(button.dataset.delIndex)];
  if(!ep)return;
  deleteOfflineFiles([ep],`删除「${ep.label}」？`);
 });
 // 只认「整部删除」那个按钮：单集按钮也带 data-del-folder，用属性选会把它一起选中，
 // 结果点一集变成删一整部。
 list.querySelectorAll('.offline-folder-delete').forEach(button=>button.onclick=()=>{
  const eps=offlineEpisodes[button.dataset.delFolder]||[];
  if(!eps.length)return;
  deleteOfflineFiles(eps,`删除这一部的 ${eps.length} 集？`);
 });
}
const offlineEpisodes={};
// 规则页是收藏页的二级页（不再占底部导航一格）：进来时保持当前导航高亮，
// 返回后由关闭动作恢复，用户不会再被一个全屏页「困住」。
// ---------------- 找番（Bangumi 直连，和 Kazumi 同一条路线） ----------------
const STATUS_NAMES={1:'在看',2:'想看',3:'搁置',4:'看过',5:'抛弃'};
const bgmPending=new Map();
let bgmSequence=0;

window.HandbookBgm={
 result(id,text,error){
  const pending=bgmPending.get(id);
  if(!pending)return;
  bgmPending.delete(id);
  if(error)pending.reject(new Error(error));
  else pending.resolve(text);
 }
};

// ---------------- 与电脑通信（只走已配对的那台） ----------------
const pcPendingMap=new Map();
let pcSequence=0;
window.HandbookPc={
 result(id,text,error){
  const pending=pcPendingMap.get(id);
  if(!pending)return;
  pcPendingMap.delete(id);
  if(error)pending.reject(new Error(error));
  else pending.resolve(text);
 }
};

function pcRequest(method,timeout,...args){
 return new Promise((resolve,reject)=>{
  const host=window.AndroidPlayer;
  if(!host?.[method]){reject(new Error('这个安装包还不支持连电脑'));return;}
  const id=++pcSequence;
  const timer=setTimeout(()=>{if(pcPendingMap.delete(id))reject(new Error('电脑没有响应'));},timeout);
  pcPendingMap.set(id,{
   resolve:text=>{clearTimeout(timer);resolve(text);},
   reject:error=>{clearTimeout(timer);reject(error);}
  });
  try{host[method](id,...args);}
  catch(error){pcPendingMap.delete(id);clearTimeout(timer);reject(new Error('无法连接电脑'));}
 });
}

function pcPost(path,payload){return pcRequest('pcPost',path==='api/sync'?60000:35000,path,JSON.stringify(payload||{}));}
function pcGet(path,timeout=12000){return pcRequest('pcGet',timeout,path);}

const PENDING_KEY='mobile-player:pending-status';
function pendingStatusList(){return readLocal(PENDING_KEY,[])||[];}
function queueStatus(id,status){
 const list=pendingStatusList().filter(item=>Number(item.anime_id)!==Number(id));
 list.push({anime_id:Number(id),status:Number(status),at:nowIso()});
 return writeLocal(PENDING_KEY,list);
}
function sameQueuedStatus(left,right){
 return Boolean(left&&Number(left.anime_id)===Number(right.anime_id)&&left.status===right.status&&left.at===right.at);
}

// 电脑回来了就把离线期间的改动补发；失败就留着下次再试。
let flushingStatus=false;
let statusFlushTimer=0;
function schedulePendingStatusFlush(){
 if(statusFlushTimer||flushingStatus||!pendingStatusList().length)return;
 statusFlushTimer=setTimeout(()=>{
  statusFlushTimer=0;
  flushPendingStatus().catch(()=>{});
 },1200);
}
async function flushPendingStatus(){
 if(flushingStatus||!pendingStatusList().length)return;
 flushingStatus=true;
 let sent=0;
 const failed=[];
 try{
  let item;
  while((item=pendingStatusList().find(entry=>!failed.some(previous=>sameQueuedStatus(previous,entry))))){
   try{
    const response=JSON.parse(await pcPost('api/collection-status',{anime_id:item.anime_id,status:item.status}));
    if(!response.ok)throw new Error(response.message||'电脑未保存');
   }catch(_){
    failed.push(item);
    continue;
   }
   const remaining=pendingStatusList();
   if(remaining.some(entry=>sameQueuedStatus(entry,item))){
    if(!writeLocal(PENDING_KEY,remaining.filter(entry=>!sameQueuedStatus(entry,item))))break;
    sent+=1;
   }
  }
 }finally{flushingStatus=false;}
 if(pendingStatusList().length)toast('收藏状态已保存在手机，待下次连接电脑时同步');
 else if(sent)toast(`已同步 ${sent} 条收藏状态到电脑`);
}

// 写状态：本地先落地（界面立刻变），再交给电脑；电脑不在就排队。
function syncStatusToPc(id,status){
 if(!queueStatus(id,status)){
  toast('收藏已保存在手机，但未能加入电脑同步队列');
  return;
 }
 flushPendingStatus().catch(()=>{});
}

function bgmPost(path,body){
 return new Promise((resolve,reject)=>{
  const host=window.AndroidPlayer;
  if(!host?.bgmPost){reject(new Error('当前安装包不支持联网，请更新到最新版'));return;}
  const id=++bgmSequence;
  const timer=setTimeout(()=>{if(bgmPending.delete(id))reject(new Error('请求超时，检查网络后再试'));},16000);
  bgmPending.set(id,{
   resolve:text=>{clearTimeout(timer);resolve(text);},
   reject:error=>{clearTimeout(timer);reject(error);}
  });
  try{host.bgmPost(id,path,body);}
  catch(error){bgmPending.delete(id);clearTimeout(timer);reject(new Error('无法发起请求'));}
 });
}

async function bgmSearch(keyword){
 const body=JSON.stringify({keyword,filter:{type:[2]},sort:'match'});
 const text=await bgmPost('/v0/search/subjects?limit=20',body);
 let payload;
 try{payload=JSON.parse(text);}catch(_){throw new Error('Bangumi 返回的不是 JSON');}
 return (payload.data||[]).map(item=>({
  id:Number(item.id)||0,
  name:String(item.name||''),
  name_cn:String(item.name_cn||''),
  image:(item.images&&(item.images.large||item.images.common||item.images.medium))||'',
  summary:String(item.summary||''),
  date:String(item.date||''),
  score:Number(item.rating&&item.rating.score)||0,
  eps:Number(item.eps||item.total_episodes)||0,
 }));
}

// 详情页跳 Bangumi：用系统浏览器打开，不依赖应用内网络。
function openBgmPage(id){
 const subject=Number(id);
 if(!Number.isInteger(subject)||subject<=0){toast('这条番没有 Bangumi 编号','error');return;}
 const url=`https://bgm.tv/subject/${subject}`;
 const host=window.AndroidPlayer;
 try{
  if(host?.external){host.external(url);return;}
 }catch(_){/* 落到下面的兜底 */}
 window.open(url,'_blank');
}

function findItemName(item){return item.name_cn||item.name||`#${item.id}`;}

function findRow(item){
 const status=Number((animes().find(a=>Number(a.id)===item.id)||{}).collection_type)||0;
 const meta=[item.date,item.score?`★ ${item.score}`:'',item.eps?`${item.eps} 集`:''].filter(Boolean).join(' · ');
 return `<article class="find-item">
  <div class="find-cover" ${item.image?`style="background-image:url('${esc(item.image)}')"`:''}></div>
  <div class="find-text"><b>${esc(findItemName(item))}</b><small>${esc(meta||'暂无资料')}</small></div>
  ${status
   ? `<span class="find-state">${STATUS_NAMES[status]||'已收藏'}</span>`
   : `<button type="button" data-add="${item.id}">加入</button>`}
 </article>`;
}

function renderFindResults(items){
 const list=document.querySelector('#findResults');
 if(!list)return;
 if(!items.length){list.innerHTML='<p class="hint">没有搜到结果，换个名字试试（日文原名或用 Bangumi 中文名）。</p>';return;}
 list.innerHTML=items.map(findRow).join('');
 list.querySelectorAll('[data-add]').forEach(button=>{
  button.onclick=()=>{
   const item=items.find(entry=>String(entry.id)===button.dataset.add);
   if(item)openStatusSheet(item);
  };
 });
}

function openStatusSheet(item){
 const sheet=document.querySelector('#statusSheet');
 if(!sheet)return;
 sheet.dataset.animeId=String(item.id);
 sheet.dataset.animeName=findItemName(item);
 sheet.querySelector('[data-status-name]').textContent=findItemName(item);
 sheet.hidden=false;
}

// 详情页的状态胶囊：番名可能带引号，只传 id 再查，别拼进 HTML
function openStatusSheetById(id){
 const anime=animes().find(item=>Number(item.id)===Number(id));
 openStatusSheet({id:Number(id),name:anime?anime.name:'',name_cn:anime?anime.name_cn:''});
}

function closeStatusSheet(){
 const sheet=document.querySelector('#statusSheet');
 if(sheet)sheet.hidden=true;
}

function pickStatus(status){
 const sheet=document.querySelector('#statusSheet');
 if(!sheet)return;
 const id=Number(sheet.dataset.animeId||0);
 closeStatusSheet();
 if(!id)return;
 applyAnimeStatus(id,status,window.__findCache||[]);
}

// 加入收藏 / 改收藏状态：只改本地行，靠现有的坚果云同步推到电脑。
function applyAnimeStatus(id,status,items){
 const list=animes();
 const now=nowIso();
 let row=list.find(a=>Number(a.id)===Number(id));
 if(row){
  row.collection_type=status;
  row.active=1;
  row.updated_at=now;
  if(!row.collection_added_at)row.collection_added_at=now;
 }else{
  const item=(items||[]).find(entry=>Number(entry.id)===Number(id));
  if(!item){toast('番剧资料已过期，重新搜索一次','error');return false;}
  row={
   id:Number(item.id),name:item.name,name_cn:item.name_cn,summary:item.summary,
   air_date:item.date,image_url:item.image,collection_type:status,active:1,
   episode_count:item.eps||0,watched_episodes:'[]',episodes:null,
   created_at:now,updated_at:now,collection_added_at:now,kazumi_updated_at:now,
  };
  list.push(row);
 }
 if(!save()){toast('保存失败，稍后再试','error');return false;}
 if(window.__findCache)renderFindResults(window.__findCache);
 if(selected!==null&&Number(selected)===Number(id)){render();}
 syncStatusToPc(Number(id),status);
 return true;
}

function setAnimeStatus(status){
 if(selected===null)return;
 applyAnimeStatus(Number(selected),status,[]);
 detail();
}

let findRequest=0;
async function runFindSearch(){
 const input=document.querySelector('#findQuery');
 const list=document.querySelector('#findResults');
 const keyword=String(input?.value||'').trim();
 if(!keyword){toast('先输入番剧名');return;}
 const request=++findRequest;
 list.innerHTML='<p class="hint">正在搜索 Bangumi…</p>';
 const button=document.querySelector('#findSubmit');
 if(button)button.disabled=true;
 try{
  const items=await bgmSearch(keyword);
  if(request!==findRequest)return;
  window.__findCache=items;
  renderFindResults(items);
 }catch(error){
  if(request===findRequest)list.innerHTML=`<p class="hint is-error">${esc(error.message||'搜索失败')}</p>`;
 }finally{
  if(button&&request===findRequest)button.disabled=false;
 }
}

function openFindPage(){
 const node=document.querySelector('#findPage');
 if(!node)return;
 flushPendingStatus().catch(()=>{});
 node.hidden=false;
 document.body.classList.add('page-open');
 const input=document.querySelector('#findQuery');
 if(input)setTimeout(()=>input.focus(),120);
}

function closeFindPage(){
 const node=document.querySelector('#findPage');
 if(!node)return;
 findRequest++;
 const button=document.querySelector('#findSubmit');
 if(button?.disabled){
  button.disabled=false;
  if(window.__findCache)renderFindResults(window.__findCache);
  else document.querySelector('#findResults').replaceChildren();
 }
 node.hidden=true;
 document.body.classList.remove('page-open');
}

function findBack(){closeStatusSheet();closeFindPage();}

// 找番页与状态弹层的绑定（只绑一次）
(function bindFindPage(){
 const page=document.querySelector('#findPage');
 if(!page)return;
 document.querySelector('#findBack')?.addEventListener('click',findBack);
 document.querySelector('#findSubmit')?.addEventListener('click',runFindSearch);
 document.querySelector('#findQuery')?.addEventListener('keydown',event=>{
  if(event.key==='Enter'){event.preventDefault();runFindSearch();}
 });
})();

function openRulesPage(){if(window.HandbookRules?.isOpen())return;window.HandbookRules?.open('app');syncNav()}
function playAnime(id){
 // Kazumi「开始观看」：详情页悬浮键只负责规则播放（聚合搜索所有规则）；
 // 本地视频统一走主界面的「本机视频」。
 const a=animes().find(x=>Number(x.id)===Number(id));if(!a)return;
 window.HandbookRules?.searchNow(name(a));
}
function options(list,current){return list.map(([value,label])=>`<option value="${esc(value)}"${String(value)===String(current)?' selected':''}>${esc(label)}</option>`).join('')}
let pcDiscovering=false,pcStatusRequest=null,pcSyncUrl='';
function storedPcUrl(){return native.pcGalleryUrl?.()||'';}
function settings(){
 const c=JSON.parse(native.config()||'{}');
 const pref=playerPrefs(),dm={...dmPrefs()},theme=readLocal(THEME_KEY,'auto');
 const rules=window.HandbookRules?.count?.()||0;
 const pcUrl=storedPcUrl();
 const sortPref=collectionSortPref()||{mode:(settingMap().collection_sort_modes||{})[String(category)]||'name',direction:(settingMap().collection_sort_directions||{})[String(category)]||'asc'};
 app.innerHTML=`<div class="page-title-bar"><h2>设置</h2><p>播放、弹幕、规则和同步都在这里</p></div>

<section class="group"><h3>${ICON.play}播放</h3><div class="group-body">
 <label class="setting-row"><span>默认倍速</span><select id="setSpeed">${options([[0.75,'0.75x'],[1,'1.0x'],[1.25,'1.25x'],[1.5,'1.5x'],[2,'2.0x']],pref.speed??1)}</select></label>
 <label class="setting-row"><span>快进步长</span><select id="setSkip">${options([[15,'15 秒'],[30,'30 秒'],[60,'60 秒'],[80,'80 秒'],[120,'120 秒']],pref.skip??80)}</select></label>
 <label class="setting-row"><span>默认超分</span><select id="setQuality">${options([['off','关闭'],['fast','效率档 2×'],['quality','质量档 2×']],pref.quality||'off')}</select></label>
 <label class="setting-row stacked"><span>自动连播下一集<small>播完停 5 秒，再进下一集</small></span><input type="checkbox" class="switch-input" id="setAutoNext" ${pref.autoNext!==false?'checked':''}></label>
 <label class="setting-row stacked"><span>记住播放进度<small>关闭后每次从片头开始</small></span><input type="checkbox" class="switch-input" id="setRemember" ${pref.remember!==false?'checked':''}></label>
</div></section>

<section class="group"><h3>${ICON.dm}弹幕</h3><div class="group-body">
 <label class="setting-row stacked"><span>默认显示弹幕</span><input type="checkbox" class="switch-input" id="setDmEnabled" ${dm.enabled!==false?'checked':''}></label>
 <label class="setting-row"><span>字号 <b id="setDmFontValue">${dm.fontSize??24}</b></span><input type="range" id="setDmFont" min="16" max="40" step="1" value="${dm.fontSize??24}"></label>
 <label class="setting-row"><span>不透明度 <b id="setDmOpacityValue">${dm.opacity??0.92}</b></span><input type="range" id="setDmOpacity" min="0.3" max="1" step="0.02" value="${dm.opacity??0.92}"></label>
 <label class="setting-row"><span>显示区域 <b id="setDmAreaValue">${dm.area??0.5}</b></span><input type="range" id="setDmArea" min="0.25" max="1" step="0.25" value="${dm.area??0.5}"></label>
 <label class="setting-row"><span>滚动时长 <b id="setDmDurationValue">${dm.duration??8}</b> 秒</span><input type="range" id="setDmDuration" min="4" max="16" step="1" value="${dm.duration??8}"></label>
 <label class="setting-row stacked"><span>屏蔽词<small>逗号分隔，例如：剧透, 广告</small></span><input id="setDmShield" type="text" value="${esc(dm.shield||'')}" placeholder="剧透, 广告"></label>
 <p class="hint">弹幕源、搜索和发送在播放器的「弹幕设置」里。</p>
</div></section>

<section class="group"><h3>${ICON.theme}外观</h3><div class="group-body">
 <label class="setting-row"><span>深色模式</span><select id="setTheme">${options([['auto','跟随系统'],['light','浅色'],['dark','深色']],theme)}</select></label>
</div></section>

<section class="group"><h3>${ICON.film}收藏夹</h3><div class="group-body">
 <label class="setting-row"><span>排序方式</span><select id="setSortMode">${options(SORT_MODES,sortPref.mode)}</select></label>
 <label class="setting-row"><span>排序方向</span><select id="setSortDir">${options([['asc','升序（↑）'],['desc','降序（↓）']],sortPref.direction)}</select></label>
 <p class="hint">和电脑版「筛选与排序」里的选项一致。「自定义」沿用电脑端拖好的顺序；这里选过之后，手机不再跟随电脑端按分类的排序。</p>
</div></section>

<section class="group"><h3>${ICON.rule}规则</h3><div class="group-body">
 <button class="setting-row link" type="button" onclick="openRulesPage()"><span>规则与片源<small>装规则、按番名搜片源</small></span><i>${rules?`已启用 ${rules} 条`:'未安装'} ›</i></button>
</div></section>

<section class="group"><h3>${ICON.info}电脑内容</h3><div class="group-body">
 <div class="pc-card">
  <div class="pc-head"><span class="pc-dot"></span><b id="pcStatus">${pcUrl?'已设置电脑地址':pcDiscovering?'正在局域网里找…':'还没有连接电脑'}</b></div>
  <p class="pc-url" id="pcUrlText">${pcUrl?esc(pcDisplayUrl(pcUrl)):'点下面的「自动查找电脑」，或把电脑上的地址粘进来。'}</p>
 </div>
 <div class="pc-actions">
  <button class="primary" type="button" onclick="openPcGallery()">图片库</button>
  <button class="primary" type="button" onclick="openPcVideos()">视频库</button>
 </div>
 <p class="hint">图片库能翻看和保存原图；视频库只给封面和集数，点下载存进手机（只在本应用里能看到）。</p>
 <button class="text-button pc-find" type="button" id="pcFind" onclick="findPc()" ${pcDiscovering?'disabled':''}>自动查找电脑</button>
 <div class="pc-sync">
  <div class="pc-sync-text"><b id="pcSyncState">正在读取同步状态…</b><small id="pcSyncDetail"></small></div>
  <button class="secondary" type="button" id="pcSyncNow" onclick="syncPcNow()">立即同步</button>
 </div>
 <details class="pc-manual"><summary>手动填地址</summary>
  <label class="field">电脑地址<input id="pcGalleryUrl" type="url" inputmode="url" value="${esc(pcUrl)}" placeholder="http://192.168.1.10:43128/xxxx/"></label>
  <button class="secondary" type="button" onclick="savePcManual()">保存地址</button>
 </details>
</div></section>

<section class="group"><h3>${ICON.cloud}坚果云同步</h3><div class="group-body">
 <p class="hint">密码只留在手机应用的私有存储中；留空不会覆盖已保存密码。</p>
 <label class="field">WebDAV 地址<input id="url" value="${esc(c.url||'https://dav.jianguoyun.com/dav/')}"></label>
 <label class="field">坚果云账号<input id="username" value="${esc(c.username||'')}"></label>
 <label class="field">应用密码<input id="password" type="password" placeholder="${c.passwordSet?'已保存，留空即可':'请输入应用密码'}"></label>
 <label class="field">云端账号标识<input id="account" value="${esc(c.account||'')}" placeholder="多设备同步时区分账号"></label>
 <label class="setting-row stacked"><span>每 30 分钟自动同步</span><input type="checkbox" class="switch-input" id="autoSync" ${c.autoSync!==false?'checked':''}></label>
 <button class="primary" onclick="saveConfig()">保存配置</button>
 <button class="secondary" onclick="requestSync()">立即同步</button>
</div></section>

<section class="group"><h3>${ICON.info}关于</h3><div class="group-body">
 <div class="setting-row"><span>版本</span><i>v${esc(APP_VERSION)}</i></div>
 <p class="hint">收藏和记录来自电脑端的坚果云同步；播放器可播本机视频、HTTPS 直链和 KazumiRules 规则。</p>
 <button class="text-button danger-text" id="clearResume" type="button">清除本机播放进度</button>
 <button class="text-button danger-text" id="clearSources" type="button">清除已添加的视频线路</button>
</div></section>`;
 bindSettings();
 configInitial=JSON.stringify(readConfigForm(false));
 if(ui.configDraft){for(const key of ['url','username','account']){const input=document.querySelector('#'+key);if(input)input.value=ui.configDraft[key]??''}const auto=document.querySelector('#autoSync');if(auto)auto.checked=ui.configDraft.auto_sync!==false}
 if(!pcUrl&&!pcAutoTried){pcAutoTried=true;findPc(true);}
 loadPcSyncStatus();
}
function pcDisplayUrl(url){
 try{return new URL(url).origin;}catch{return '请检查电脑地址';}
}

function pcConnection(label,connected=false){
 const status=document.querySelector('#pcStatus');
 if(status)status.textContent=label;
 document.querySelector('.pc-dot')?.classList.toggle('on',connected);
}

function openPcGallery(){return openPcLibrary('openPcGallery');}
function openPcVideos(){return openPcLibrary('openPcVideos');}
function openPcLibrary(method){
 const url=document.querySelector('#pcGalleryUrl')?.value.trim()||'';
 if(!/^https?:\/\//i.test(url)){toast('请先查找电脑或填写地址');return;}
 if(pcDiscovering){toast('正在查找电脑，请稍候');return;}
 if(url!==storedPcUrl()){
  if(!native.savePcGalleryUrl?.(url)){toast('请检查电脑地址');return;}
  refreshPcCard(url,'正在验证电脑地址…');
  loadPcSyncStatus();
 }
 if(!native[method]?.())toast('打开失败，请检查地址和网络');
}

function refreshPcCard(url,label,connected=false){
 const status=document.querySelector('#pcStatus');
 const text=document.querySelector('#pcUrlText');
 const dot=document.querySelector('.pc-dot');
 if(status)status.textContent=label||(url?'已设置电脑地址':'还没有连接电脑');
 if(text)text.textContent=url?pcDisplayUrl(url):'点下面的「自动查找电脑」，或把电脑上的地址粘进来。';
 if(dot)dot.classList.toggle('on',connected);
 const input=document.querySelector('#pcGalleryUrl');
 if(input)input.value=url||'';
}

async function findPc(automatic=false){
 if(pcDiscovering)return;
 pcDiscovering=true;
 const initialUrl=storedPcUrl();
 const enteredUrl=()=>document.querySelector('#pcGalleryUrl')?.value.trim();
 const initialInput=enteredUrl();
 pcConnection("正在查找并验证电脑…");

 const findButton=document.querySelector('#pcFind');
 if(findButton)findButton.disabled=true;
 try{
  const raw=await pcRequest('discoverPc',12000);
  const info=JSON.parse(raw||'{}');
  if(storedPcUrl()!==initialUrl)return;
  const currentInput=enteredUrl();
  if(currentInput!==undefined&&currentInput!==initialInput&&currentInput!==initialUrl)return;
  const url=info?.url||'';
  if(!url)throw new Error('没找到电脑，检查是否连接同一个 Wi-Fi');
  if(automatic && initialUrl){
   const path=new URL(initialUrl).pathname.replace(/\/+$/,'');
   if(!path || new URL(url).pathname.replace(/\/+$/,'')!==path)throw new Error('没有找到原来配对的电脑');
  }
  if(!native.savePcGalleryUrl?.(url))throw new Error('找到了电脑，但地址保存失败');
  const where={lan:'局域网',tailscale:'Tailscale',funnel:'公网'}[info.source]||'';
  refreshPcCard(url,'已找到 '+(info.name||'电脑')+(where?' · '+where:''),true);
  loadPcSyncStatus(false);
 }catch(error){
  const current=document.querySelector('#pcStatus');
  if(current&&storedPcUrl()===initialUrl){
   pcConnection(initialUrl?'未连上电脑，请检查网络或重新查找':error.message);
   if(!automatic)toast(error.message);
  }
 }finally{
  pcDiscovering=false;
  const current=document.querySelector('#pcFind');
  if(current)current.disabled=false;
  const status=document.querySelector('#pcStatus');
  if(status?.textContent==='正在查找并验证电脑…')status.textContent=storedPcUrl()?'已设置电脑地址':'还没有连接电脑';
 }
}

function savePcManual(){
 const input=document.querySelector('#pcGalleryUrl');
 const url=(input?.value||'').trim();
 if(!/^https?:\/\//i.test(url)){toast('地址要以 http:// 开头');return;}
 if(native.savePcGalleryUrl&&!native.savePcGalleryUrl(url)){toast('这个地址存不下来');return;}
 refreshPcCard(url,'已设置电脑地址');
 loadPcSyncStatus();
 toast('地址已保存');
}

function pcSyncTime(iso){
 const text=String(iso||'');const m=text.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
 return m?`${m[2]}-${m[3]} ${m[4]}:${m[5]}`:'';
}

function showPcSyncStatus(message,detail=''){
 const status=document.querySelector('#pcSyncState');
 if(!status)return;
 status.textContent=message;
 document.querySelector('#pcSyncDetail').textContent=detail;
}

function renderPcSyncStatus(status){
 if(!status?.configured){
  showPcSyncStatus('电脑上还没配置坚果云','配置好以后这里会显示上次同步时间');
  return;
 }
 const when=pcSyncTime(status.last_synced_at);
 showPcSyncStatus(when?'上次同步 '+when:'还没同步过',status.last_error?'上次出错：'+status.last_error:'同步范围：番剧、记录、收藏夹、排名、部分设置');
}

function updatePcSyncButton(){
 const button=document.querySelector('#pcSyncNow');
 if(!button)return;
 button.disabled=Boolean(pcSyncUrl);
 button.textContent=pcSyncUrl?'同步中…':'立即同步';
}

async function loadPcSyncStatus(reconnect=true){
 if(!document.querySelector('#pcSyncState'))return;
 updatePcSyncButton();
 const url=storedPcUrl();
 if(!url){showPcSyncStatus('连接电脑后可查看同步状态');return;}
 if(url===pcSyncUrl){showPcSyncStatus('正在让电脑同步…');return;}
 showPcSyncStatus('正在读取同步状态…');
 if(pcStatusRequest?.url===url)return;
 const request={url};
 pcStatusRequest=request;
 const isCurrent=()=>pcStatusRequest===request&&storedPcUrl()===url;
 try{
  const data=JSON.parse(await pcGet('api/sync-status',6000));
  if(!data?.status || data.ok===false)throw new Error('电脑返回的状态无效');
  if(isCurrent()){
   if(!document.querySelector('.pc-dot.on'))pcConnection('已连接电脑',true);
   renderPcSyncStatus(data.status);
  }
 }catch(error){
  if(isCurrent() && document.querySelector('#pcSyncState')){
   pcConnection('电脑连接中断');
   showPcSyncStatus('读取电脑同步状态失败','请检查网络，或点「自动查找电脑」');
   if(reconnect && !pcDiscovering && document.querySelector('#pcGalleryUrl')?.value.trim()===url){
    pcStatusRequest=null;
    await findPc(true);
   }
  }
 }finally{
  if(pcStatusRequest===request)pcStatusRequest=null;
 }
}

async function syncPcNow(){
 if(pcSyncUrl)return;
 const url=storedPcUrl();
 if(!url){toast('请先连接电脑');return;}
 pcSyncUrl=url;
 pcStatusRequest=null;
 updatePcSyncButton();
 showPcSyncStatus('正在让电脑同步…');
 const isVisible=()=>Boolean(document.querySelector('#pcSyncState'))&&storedPcUrl()===url;
 try{
  const data=JSON.parse(await pcPost('api/sync'));
  if(!data.ok)throw new Error(data.message||'未知原因');
  if(isVisible()){
   if(data.status?.configured)renderPcSyncStatus(data.status);
   else showPcSyncStatus('已同步到坚果云');
   toast('已同步');
  }
 }catch(error){
  if(isVisible()){
   const offline=/failed to connect|timeout|timed out|unreachable|电脑没有响应|无法连接电脑|connection (?:reset|refused)/i.test(error.message);
   showPcSyncStatus('电脑同步未完成',offline?'请重新查找电脑，并核对上次同步结果':error.message);
   if(offline)pcConnection('电脑连接中断');
  }
 }finally{
  pcSyncUrl='';
  updatePcSyncButton();
 }
}

function bindSettings(){
 const change=(id,fn)=>document.querySelector('#'+id)?.addEventListener('change',fn);
 change('setSpeed',()=>{savePref({speed:Number(document.querySelector('#setSpeed').value)});toast('默认倍速已保存')});
 change('setSkip',()=>{savePref({skip:Number(document.querySelector('#setSkip').value)});toast('快进步长已保存')});
 change('setQuality',()=>{savePref({quality:document.querySelector('#setQuality').value});toast('默认超分已保存')});
 change('setAutoNext',()=>{savePref({autoNext:document.querySelector('#setAutoNext').checked})});
 change('setRemember',()=>{savePref({remember:document.querySelector('#setRemember').checked})});
 change('setDmEnabled',()=>{saveDm({enabled:document.querySelector('#setDmEnabled').checked})});
 const range=(id,key,label,format)=>{const input=document.querySelector('#'+id);input?.addEventListener('input',()=>{const value=Number(input.value);document.querySelector('#'+label).textContent=format?format(value):value});input?.addEventListener('change',()=>saveDm({[key]:Number(input.value)}))};
 range('setDmFont','fontSize','setDmFontValue');
 range('setDmOpacity','opacity','setDmOpacityValue',value=>value.toFixed(2));
 range('setDmArea','area','setDmAreaValue');
 range('setDmDuration','duration','setDmDurationValue');
 document.querySelector('#setDmShield')?.addEventListener('change',event=>saveDm({shield:event.target.value.trim()}));
 change('setTheme',()=>{applyTheme(document.querySelector('#setTheme').value);toast('外观已更新')});
 change('setSortMode',()=>{saveCollectionSort({mode:document.querySelector('#setSortMode').value});toast('收藏夹排序已更新')});
 change('setSortDir',()=>{saveCollectionSort({direction:document.querySelector('#setSortDir').value});toast('收藏夹排序已更新')});
 document.querySelector('#clearResume')?.addEventListener('click',()=>{if(!confirm('清除所有已记住的播放进度？'))return;
  if(window.HandbookPlayer?.clearResume)window.HandbookPlayer.clearResume();else writeLocal('mobile-player:resume',{});toast('播放进度已清除')});
 document.querySelector('#clearSources')?.addEventListener('click',()=>{if(!confirm('清除手动添加的视频线路和分集规则？已下载的本机视频不受影响。'))return;
  if(window.HandbookPlayer?.clearSources)window.HandbookPlayer.clearSources();else writeLocal('mobile-player:sources',{});toast('线路已清除')});
}
// Device-only UI state never enters the WebDAV account snapshot.
let ui={positions:{},noteDraft:'',editDraft:null,configDraft:null},composerOpen=false,configInitial='',rendering=false;
try{if(native.uiState)ui={...ui,...JSON.parse(native.uiState())}}catch(_){}
if(!ui.positions||typeof ui.positions!=='object')ui.positions={};
let lastPersistedUi=JSON.stringify(ui);
function viewKey(){return composerOpen?'composer':selected!==null?`detail:${selected}`:page==='home'?`home:${category}`:page}
function captureDraft(){
 const input=document.querySelector('#content');
 if(input){
  if(editingNoteId!==null)ui.editDraft={id:editingNoteId,content:input.value};
  else ui.noteDraft=input.value;
 }
 if(document.querySelector('#url')){
  const config=readConfigForm(false);
  ui.configDraft=JSON.stringify(config)===configInitial?null:config;
 }
}
function captureUi(){
 captureDraft();ui.page=page;ui.category=category;ui.selected=selected;ui.composer=composerOpen;ui.editingNote=editingNoteId;ui.positions[viewKey()]=window.scrollY;
}
function persistUi(){
 if(rendering)return;
 captureUi();
 const snapshot=JSON.stringify(ui);
 if(snapshot===lastPersistedUi)return;
 native.saveUiState?.(snapshot);
 lastPersistedUi=snapshot;
}
function readConfigForm(includePassword=true){const get=id=>document.querySelector('#'+id);return {url:get('url').value,username:get('username').value,account:get('account').value,auto_sync:get('autoSync').checked,...(includePassword?{password:get('password').value}:{})}}
function mayLeave(){
 const note=document.querySelector('#content');
 if(note){
  const original=editingNoteId===null?'':String(tables().events?.find(e=>Number(e.id)===editingNoteId)?.content||'');
  if(note.value!==original&&(note.value.trim()||editingNoteId!==null))return confirm('记录尚未保存，草稿会保留在手机。是否离开？');
 }
 if(document.querySelector('#url')&&(JSON.stringify(readConfigForm(false))!==configInitial||document.querySelector('#password').value))return confirm('配置尚未保存，是否离开？');
 return true;
}
function restorePosition(){window.scrollTo(0,Number(ui.positions[viewKey()])||0)}
let navOverride='';
function syncNav(override){navOverride=override||'';document.querySelectorAll('nav button').forEach(b=>{const on=(navOverride||page)===b.dataset.page;b.classList.toggle('active',on);if(on)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current')})}

function showPage(p){if(!mayLeave())return;if(p==='rules'){window.HandbookRules?.open('app');syncNav('rules');return}if(window.HandbookRules?.isOpen())window.HandbookRules.close();captureUi();
 page=p;selected=null;composerOpen=false;editingNoteId=null;
 if(page==='schedule')resetScheduleToToday();
 render();syncNav();restorePosition();schedulePendingStatusFlush();persistUi()
}
function releaseRecords(){
 window.__recordsCache=null;
 if(recordsLimit>60)ui.positions.records=0;
 recordsLimit=60;
}
function render(){
 if(page!=='home'||selected!==null||composerOpen) releaseHome();
 if(page!=='records'||selected!==null||composerOpen) releaseRecords();
 rendering=true;try{if(selected!==null)return detail();if(composerOpen&&editingNoteId!==null){if(renderNoteEdit(editingNoteId))return;editingNoteId=null;composerOpen=false;}if(composerOpen)return noteForm();if(page==='records')return records();if(page==='stats')return stats();if(page==='schedule')return schedule();if(page==='settings')return settings();home()}finally{rendering=false}}
function setCat(c){captureUi();category=c;render();restorePosition();persistUi()}
function openAnime(id){captureUi();selected=id;composerOpen=false;render();restorePosition();persistUi()}
function backHome(){captureUi();selected=null;if(page!=='schedule')page='home';render();syncNav();restorePosition();persistUi()}
function handleBack(){
 const conflict = document.querySelector('#syncConflict');
 if (conflict?.open) { conflict.close(); return true; }
 // 注意：这些弹层只在首页渲染，进详情页后 DOM 里就没它们了。
 // 用 `?.hidden` 会拿到 undefined，取反变成 true，把每一次返回都吃掉——
 // 所以必须先判断元素存在，再看 hidden。
 const sheetOpen=selector=>{const node=document.querySelector(selector);return Boolean(node)&&node.hidden===false;};
 if(sheetOpen('#statusSheet')){closeStatusSheet();return true;}
 if(sheetOpen('#filterSheet')){closeFilterSheet();return true;}
 if(sheetOpen('#sortSheet')){closeSortSheet();return true;}
 if(document.querySelector('#findPage')&&!document.querySelector('#findPage').hidden){findBack();return true;}
 if(window.HandbookMobile.closeOfflinePage&&window.HandbookMobile.closeOfflinePage())return true;
 if(window.HandbookRules?.back())return true;
 if(window.HandbookPlayer?.back())return true;
 if(selected!==null){backHome();return true}if(composerOpen){showPage('records');return true}if(page!=='home'){showPage('home');return true}return false;
}
function toggleEpisode(id,key){
 const anime=animes().find(item=>Number(item.id)===Number(id));
 if(!anime||key==null||String(key)==='')return false;
 const watched=arrayValue(anime.watched_episodes);
 const isWatched=item=>String(item)===String(key);
 const events=tables().events;
 const adding=!watched.some(isWatched);
 let eventIndex=-1, operation="none";
 if(adding){
  eventIndex=events.length;operation="add";
  events.push({...recordIdentity(),id:Date.now(),event_type:'watch',anime_id:Number(id),
   episodes:JSON.stringify([String(key)]),content:'',theme:'watch',themes:'["watch"]',rating:null,
   raw_directives:'',created_at:nowIso()});
 }else{
  for(let index=events.length-1;index>=0;index--){
   const event=events[index];
   if(event.event_type!=='watch'||Number(event.anime_id)!==Number(id))continue;
   const episodeKeys=arrayValue(event.episodes);
   if(!episodeKeys.some(isWatched))continue;
   eventIndex=index;
   const remaining=episodeKeys.filter(item=>!isWatched(item));
   operation=remaining.length?"update":"delete";
   if(remaining.length)event.episodes=JSON.stringify(remaining);
   else events.splice(index,1);
   break;
  }
 }
 anime.watched_episodes=JSON.stringify(adding?[...watched,String(key)]:watched.filter(item=>!isWatched(item)));
 anime.updated_at=nowIso();
 const saved=save({animeId:Number(id), watched:anime.watched_episodes, updated:anime.updated_at, index:eventIndex,
  operation,event:operation==="add"||operation==="update"?events[eventIndex]:null});
 updateEpisodeButtons();
 persistUi();
 return saved;
}
function addNote(){const content=document.querySelector('#content').value.trim();if(!content)return;const events=tables().events;events.push({...recordIdentity(),id:Date.now(),event_type:'note',anime_id:null,episodes:'[]',content,theme:'other',themes:'["other"]',rating:null,raw_directives:'',created_at:nowIso()});if(save()){ui.noteDraft='';document.querySelector('#content').value='';showPage('records')}}
function saveConfig(){if(native.saveConfig(JSON.stringify(readConfigForm()))===false){alert('配置保存失败，请重试');return}ui.configDraft=null;document.querySelector('#password').value='';configInitial=JSON.stringify(readConfigForm(false));persistUi();alert('坚果云配置已保存')}
function requestSync(resolution=''){native.sync(resolution)}
let syncConflictToken='';
window.HandbookMobile={completeSync(raw,silent=false){const r=JSON.parse(raw);if(r.error){if(!silent)alert(r.error);return}if(r.conflict){
 const dialog = document.querySelector('#syncConflict');
 if (!silent && !dialog.open) {
  syncConflictToken = r.conflict_token || '';
  dialog.showModal();
 }
 return;
}if(r.state){
 // Read the latest persisted snapshot, including edits made after the network finished.
 reloadState();
 const editing=!!document.querySelector('#content')||!!document.querySelector('#url');
 if(!editing){const y=window.scrollY;if(selected!==null)updateEpisodeButtons();else render();window.scrollTo(0,y)}
 }if(!silent)alert(r.pendingLocal?'同步已完成；期间的新修改已保留在手机，等待下次同步。':r.message||'同步完成')}};
document.querySelectorAll('nav button[data-page]').forEach(b=>b.onclick=()=>showPage(b.dataset.page));document.querySelector('#sync').onclick=()=>requestSync();
document.querySelector('#mpOfflineBack')?.addEventListener('click',closeOfflinePage);
document.querySelector('#mpOfflineManage')?.addEventListener('click',()=>setOfflineManage(!offlineManage));
document.querySelector('#mpOfflinePick')?.addEventListener('click',()=>{window.AndroidPlayer?window.AndroidPlayer.pickMediaRoot():toast('预览里没有原生目录选择')});
document.querySelector('#syncConflict form')?.addEventListener('submit', event => {
 event.preventDefault();
 const resolution = event.submitter?.value;
 event.currentTarget.closest('dialog').close();
 if (syncConflictToken && (resolution === 'local' || resolution === 'remote')) requestSync(`${resolution}:${syncConflictToken}`);
});
app.addEventListener('input',persistUi);app.addEventListener('change',persistUi);
let scrollTimer;window.addEventListener('scroll',()=>{clearTimeout(scrollTimer);scrollTimer=setTimeout(persistUi,100)},{passive:true});
window.addEventListener('pagehide',persistUi);
window.HandbookMobile.handleBack=handleBack;window.HandbookMobile.persistUi=persistUi;window.HandbookMobile.syncNav=syncNav;window.HandbookMobile.toast=toast;
window.HandbookMobile.mediaRootPicked=mediaRootPicked;window.HandbookMobile.renderOfflineLibrary=renderOfflineLibrary;window.HandbookMobile.closeOfflinePage=closeOfflinePage;
window.HandbookMobile.completeMediaDelete=completeMediaDelete;
window.HandbookMobile.refreshOfflineLibrary=()=>{const node=document.querySelector('#offlinePage');if(node&&!node.hidden&&window.AndroidPlayer?.scanMedia)window.AndroidPlayer.scanMedia()};
applyTheme(readLocal(THEME_KEY,'auto'));
const themeMedia=window.matchMedia?.('(prefers-color-scheme: dark)');themeMedia?.addEventListener?.('change',()=>{if(readLocal(THEME_KEY,'auto')==='auto')applyTheme('auto')});
if(['home','schedule','records','stats','settings'].includes(ui.page))page=ui.page;
if([1,2,3,4,5].includes(ui.category))category=ui.category;
selected=ui.selected??null;composerOpen=ui.composer===true&&selected===null;
if(composerOpen&&Number(ui.editingNote)>0)editingNoteId=Number(ui.editingNote);
render();syncNav();restorePosition();
schedulePendingStatusFlush();
