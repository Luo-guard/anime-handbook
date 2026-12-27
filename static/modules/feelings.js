// Scores are regular episode_rating notes. Never infer a watch event from a rating.
window.feelings = (() => {
  const names = ["失望","一般","不错","精彩","神回"];
  const colors = ["#bf6057","#bc832e","#537fa8","#328365","#8653b2"];
  const panel = document.getElementById("feelingsPanel");
  const esc = v => escapeHtml(String(v ?? ""));
  const button = (attrs,text) => '<button type="button" '+attrs+'>'+text+'</button>';
  const prefKey = () => "feelings.v1." + (state.active_profile?.id || "default");
  function prefs() {
    try { return JSON.parse(localStorage.getItem(prefKey())) || {}; } catch { return {}; }
  }
  function setPref(changes) {
    try { localStorage.setItem(prefKey(),JSON.stringify({...prefs(),...changes})); }
    catch { toast("浏览器无法保存观感偏好","error"); }
  }
  function paint() {
    const enabled=prefs().colors && state.settings.show_episode_review_rating_marks!==false;
    for(const cell of document.querySelectorAll("#episodeGrid [data-episode-key]")){
      cell.style.removeProperty("--feel-tone");
      if(!enabled)continue;
      const list=state.episodeRecordAnnotations?.[cell.dataset.episodeKey] || [];
      const value=list.filter(a=>a.themes.includes("episode_rating")).map(a=>score(a.content)).find(Boolean);
      if(value)cell.style.setProperty("--feel-tone",colors[Math.ceil(value/2)-1]);
    }
  }
  function syncPrefs(){
    const p=prefs();
    $("#feelScale").value=p.scale || "five";
    $("#feelPrompt").checked=Boolean(p.prompt);
    $("#feelColors").checked=Boolean(p.colors);
  }
  function scaleChange(t){
    if(t.value==="custom"){
      const input=prompt("按 2、4、6、8、10 分依次填写五档名称，用逗号分隔",(prefs().labels||names).join("，"));
      const labels=input?.split(/[,，]/).map(s=>s.trim());
      if(labels?.length!==5 || labels.some(s=>!s || s.length>12)){
        t.value=prefs().scale||"five";
        if(input!=null) toast("请填写五个名称，每项不超过 12 字","error");
        return;
      }
      setPref({labels});
    }
    setPref({scale:t.value});
    syncPrefs();
  }
  document.addEventListener("DOMContentLoaded",()=>{
    syncPrefs();
    $("#feelScale").onchange=e=>scaleChange(e.target);
    $("#feelPrompt").onchange=e=>setPref({prompt:e.target.checked});
    $("#feelColors").onchange=e=>{setPref({colors:e.target.checked});paint();};
    $("#settingsButton")?.addEventListener("click",syncPrefs);
  });
  function score(text) {
    const s = String(text || "").normalize("NFKC").trim();
    if (names.includes(s)) return (names.indexOf(s)+1)*2;
    if (/^★{1,5}☆*$/.test(s) && s.length===5) return s.split("☆")[0].length*2;
    const m = /^(\d{1,2}(?:\.\d{1,2})?)\s*(?:分|\/\s*10)?$/.exec(s);
    return m && +m[1]>0 && +m[1]<=10 ? +m[1] : null;
  }
  function options() {
    const {scale,labels} = prefs();
    if (scale==="ten" || scale==="stars") return Array.from({length:10},(_,i)=>[i+1,scale==="ten"?String(i+1):((i+1)/2)+"★"]);
    return names.map((n,i)=>[2*i+2,scale==="custom" && labels?.[i] || n]);
  }
  function choices(value) {
    return '<span class="feel-options">'+options().map(([v,label])=>button('data-v="'+v+'" aria-pressed="'+(v===value)+'" style="--tone:'+colors[Math.ceil(v/2)-1]+'" title="'+v+' 分"',esc(label))).join("")+'</span>';
  }
  function attach(field) {
    const box = document.createElement("div");
    box.className="feel";
    box.innerHTML=choices(null);
    field.before(box);
    box.onclick=e=>{
      const v=e.target.dataset.v;
      if (v) { field.value=v+" 分"; field.form.requestSubmit(); }
    };
  }
  const pending = new Set();
  async function save(anime,ep,value,kind="episode_rating") {
    const key=anime.id+"/"+ep.key;
    if (pending.has(key)) throw Error("正在保存这一集");
    pending.add(key);
    try {
      const content = kind==="episode_rating" ? value+" 分" : value.trim();
      const result=await api("/api/notes",{method:"POST",body:JSON.stringify({
        anime_id:anime.id,episode_keys:[String(ep.key)],theme:kind,themes:[kind],content,
        raw_directives:recordTextFormat({themes:[kind==="episode_rating"?"单集评分":"单集评价"],
          anime:anime.display_name,episodes:ep.display_label || ep.label,content})
      })});
      if (state.progressAnime?.id===anime.id) {
        refreshEpisodeRecordAnnotations(anime.id).catch(console.warn);
        if (detailCommentTypes().includes(kind)) renderAnimeComments(anime.id).catch(console.warn);
        if (state.settings.detail_records_tab !== false) loadDetailRecords(true);
      }
      if (state.activeView==="timeline") renderTimeline().catch(console.warn);
      return {id:result.event_id,content,kinds:[kind],episodes:[String(ep.key)]};
    } finally { pending.delete(key); }
  }
  function episodes(anime) {
    if (anime.episodes?.length) return anime.episodes;
    return Array.from({length:Number(anime.episode_count)||0},(_,i)=>({key:"0:"+(i+1),label:i+1,type:0,display_label:"第 "+(i+1)+" 集"}));
  }
  function rows(anime,records,type) {
    const watched=new Set((anime.watched_episode_keys || anime.watched_episodes || []).map(k=>episodeStorageKey(k,anime)));
    const map=new Map();
    const ordered=episodes(anime).filter(ep=>Number(ep.type||0)===type);
    ordered.sort((a,b)=>Number(a.sort ?? a.ep ?? a.label)-Number(b.sort ?? b.ep ?? b.label));
    const result=ordered.map((ep,i)=>{
      const key=episodeStorageKey(ep.key,anime);
      const row={ep,key,i,label:ep.label || ep.sort || i+1,title:storedEpisodeName(ep),watched:watched.has(key),
        value:null,history:[],notes:[],count:0};
      map.set(key,row);
      return row;
    });
    for (const r of records) {
      for (const k of new Set(r.episodes.map(k=>episodeStorageKey(k,anime)))) {
        const row=map.get(k);
        if (!row) continue;
        if (r.kinds.includes("episode_rating")) {
          row.value ??= score(r.content);
          row.history.push(r.content);
        }
        if (r.kinds.includes("episode_review")) row.notes.push(r.content);
      }
    }
    for (const s of window.handbookScenes?.episodeItems(anime.id)||[]) {
      const row=map.get(episodeStorageKey(s.episode_key,anime));
      if (row) row.count++;
    }
    return result;
  }
  function values(data,view) {
    let sum=0, n=0;
    return data.map((r,i)=>{
      if (r.value==null) return null;
      sum+=r.value; n++;
      if (view==="avg") return sum/n;
      if (view==="trend") {
        const recent=data.slice(Math.max(0,i-2),i+1);
        return recent.length<3 || recent.some(x=>x.value==null)?null:recent.reduce((s,x)=>s+x.value,0)/recent.length;
      }
      return r.value;
    });
  }
  function plot(data,view,preview) {
    const points=values(data,view);
    const x=i=>i*49+26, y=v=>175-v*15;
    const width=Math.max(data.length*49+4,60);
    const lines=[0,2,4,6,8,10].map(v=>'<path d="M0 '+y(v)+'H'+width+'" stroke="var(--line)"/>').join("");
    const dots=data.map((r,i)=>{
      const v=points[i], a=x(i);
      const tip=esc("第 "+r.label+" 集 "+r.title+" · "+(v==null?"暂无分值":+v.toFixed(2)+" 分")+" "+(r.notes[0]||""));
      if (view==="band") return button('data-go="'+i+'" title="'+tip+'" style="--tone:'+(v?colors[Math.ceil(v/2)-1]:"var(--line)")+'"',esc(r.label));
      let path="";
      if (v!=null && points[i-1]!=null) path='<path d="M'+x(i-1)+' '+y(points[i-1])+' L'+a+' '+y(v)+'" stroke="var(--accent)" stroke-width="2.5"/>';
      return path+'<g data-go="'+i+'" tabindex="0" role="button" aria-label="'+tip+'"><title>'+tip+'</title><rect x="'+(a-23)+'" width="46" height="208" fill="transparent"/>'+
        (v==null?"":'<circle cx="'+a+'" cy="'+y(v)+'" r="5" fill="'+colors[Math.ceil(v/2)-1]+'"/><text x="'+a+'" y="'+(y(v)-10)+'">'+(+v.toFixed(1))+'</text>')+
        '<text x="'+a+'" y="197">'+esc(r.label)+'</text></g>';
    }).join("");
    if (view==="band") return '<div class="feel-band">'+dots+'</div>';
    let ghost="";
    if (preview && view==="raw") {
      const [i,v]=preview;
      const line=[i-1,i,i+1].filter(j=>j===i || points[j]!=null).map(j=>x(j)+","+y(j===i?v:points[j])).join(" ");
      ghost='<g pointer-events="none" stroke="var(--accent)" fill="none" stroke-width="2"><polyline points="'+line+'" stroke-dasharray="4 4"/><circle cx="'+x(i)+'" cy="'+y(v)+'" r="7"/></g>';
    }
    return '<svg width="'+width+'" height="208" viewBox="0 0 '+width+' 208" preserveAspectRatio="none" aria-label="横轴集数，纵轴十分制">'+lines+dots+ghost+'</svg>';
  }
  let epoch=0;
  async function open() {
    const anime=state.progressAnime, token=++epoch;
    if (!anime) return;
    panel.onclick=panel.onchange=panel.onpointerover=panel.onpointerout=panel.onkeydown=null;
    panel.scrollTop=0;
    panel.textContent="读取单集记录…";
    try {
      const {records}=await api("/api/animes/"+anime.id+"/comments?related=1");
      if (token===epoch && anime.id===state.progressAnime?.id) mount(state.progressAnime,records);
    } catch(e) { if (token===epoch) panel.textContent=e.message; }
  }
  function mount(anime,records) {
    let type=0, view="raw", filter="all",data;
    const select=(id,labels,active)=>'<select aria-label="'+id+'" data-select="'+id+'">'+Object.entries(labels).map(([k,v])=>'<option value="'+k+'" '+(k===active?"selected":"")+'>'+v+'</option>').join("")+'</select>';
    panel.innerHTML='<div class="feel-bar"><strong>单集观感</strong>'+
      select("类型",{"0":"正片","1":"特别篇"},"0")+select("图表",{raw:"单集评分",trend:"连续三集均分",avg:"累计均分",band:"观感色带"},view)+
      select("评分方式",{five:"五档观感",ten:"十分制",stars:"五星制",custom:"自定义五档"},prefs().scale||"five")+'</div>'+
      '<div class="feel-stats"></div><div class="feel-chart"></div><p class="feel-tip"></p>'+
      '<div class="feel-bar"><strong>逐集评分</strong><small>点选即保存，不修改已看状态</small>'+select("筛选",{all:"全部集数",missing:"已看未评分",notes:"有评价未评分",scenes:"有名场面"},"all")+
      '<label><input type="checkbox" '+(prefs().prompt?"checked":"")+'> 片尾提醒评分</label></div><div class="feel-list"></div>';
    const q=s=>panel.querySelector(s);
    const chart=q(".feel-chart");
    function draw(preview) {
      const left=chart.scrollLeft;
      chart.innerHTML=plot(data,view,preview);
      chart.scrollLeft=left;
    }
    function render() {
      data=rows(anime,records,type);
      const rated=data.filter(r=>r.value!=null);
      const avg=rated.length?(rated.reduce((n,r)=>n+r.value,0)/rated.length).toFixed(2):"—";
      const sorted=[...rated].sort((a,b)=>b.value-a.value);
      const stat=(title,value)=>'<div><small>'+title+'</small><strong>'+esc(value)+'</strong></div>';
      q(".feel-stats").innerHTML=stat("单集均分",avg)+stat("已评分",rated.length+" / "+data.length)+
        stat("神回",rated.filter(r=>r.value===10).length)+stat("我的总评",anime.personal_rating_text || anime.personal_score || "—")+stat("Bangumi",anime.bgm_score || "—");
      const high=sorted[0],low=sorted.at(-1);
      const best=values(data,"trend").reduce((top,v,i)=>v!=null && (!top || v>top.v)?{v,i}:top,null);
      q(".feel-tip").textContent=!rated.length?"点下方任意分值即可记录，未评分集数留空。":
        "最高 第 "+high.label+" 集 · "+high.value+" 分　最低 第 "+low.label+" 集 · "+low.value+" 分　点图中集数定位，未评分不计入均分。";
      if(best && data.length>=6 && rated.length>=data.length*0.7){
        q(".feel-tip").textContent+=" 最佳连续三集为 "+data[best.i-2].label+"–"+data[best.i].label+" 集，均分 "+best.v.toFixed(2)+"。";
      }
      draw();
      const filtered=data.filter(r=>filter==="all" || (filter==="missing" && r.watched && !r.value) ||
        (filter==="notes" && r.notes.length && !r.value) || (filter==="scenes" && r.count));
      q(".feel-list").innerHTML=filtered.map(r=>'<article data-row="'+r.i+'"><div class="feel-bar"><b>第 '+esc(r.label)+' 集</b><span>'+esc(r.title)+'</span><small>'+
        (r.watched?"已看":"未看")+' · '+(r.value?r.value+" 分":"未评分")+'</small>'+
        (r.count?button("data-scenes",r.count+" 个名场面"):"")+(showEpisodeReviewRecord()?button("data-review","写评价"):"")+button("data-play","播放")+'</div>'+
        (showEpisodeRatingRecord()?choices(r.value):"")+(r.history.length?'<details><summary>评分记录 · '+r.history.length+'</summary>'+r.history.map(esc).join("　/　")+'</details>':"")+
        r.notes.map(n=>'<p>'+esc(n)+'</p>').join("")+'</article>').join("") || "<p>当前没有符合条件的集数。</p>";
    }
    panel.onchange=e=>{
      const t=e.target;
      switch(t.dataset.select){
        case "类型": type=+t.value;break;
        case "图表": view=t.value;break;
        case "筛选": filter=t.value;break;
        case "评分方式": scaleChange(t);break;
        default: if(t.type==="checkbox"){setPref({prompt:t.checked});syncPrefs();}return;
      }
      render();
    };
    panel.onpointerover=e=>{
      const b=e.target.closest("[data-v]");
      if(b && view==="raw"){
        const i=+b.closest("article").dataset.row;
        draw([i,+b.dataset.v]);
        const x=i*49+26;
        if(x<chart.scrollLeft || x>chart.scrollLeft+chart.clientWidth) chart.scrollLeft=x-chart.clientWidth/2;
      }
    };
    panel.onpointerout=e=>{if(e.target.closest("[data-v]") && view==="raw")draw();};
    panel.onkeydown=e=>{if(e.target.matches("g[data-go]") && ["Enter"," "].includes(e.key)){e.preventDefault();e.target.dispatchEvent(new MouseEvent("click",{bubbles:true}));}};
    panel.onclick=async e=>{
      const go=e.target.closest("[data-go]");
      if(go){
        if(filter!=="all"){q('[data-select="筛选"]').value=filter="all";render();}
        const row=q('[data-row="'+go.dataset.go+'"]');
        row.scrollIntoView({block:"nearest"});
        row.querySelector("[data-v]")?.focus({preventScroll:true});
        return;
      }
      const b=e.target.closest("button"),row=b?.closest("article");
      if(!row || state.progressAnime?.id!==anime.id)return;
      const r=data[+row.dataset.row];
      if(b.hasAttribute("data-review"))return createEpisodeQuickRecord(r.ep,"review");
      if(b.hasAttribute("data-scenes"))return window.handbookScenes.showEpisode(anime.id,r.key);
      if(b.hasAttribute("data-play"))return playDetailEpisode(r.ep.key,b);
      if(!b.dataset.v || +b.dataset.v===r.value)return;
      row.inert=true;
      try{
        records.unshift(await save(anime,r.ep,+b.dataset.v));
        if(row.isConnected){
          render();
          const next=q('[data-row="'+r.i+'"] [aria-pressed="true"]');
          next?.focus({preventScroll:true});
        }
        toast("第 "+r.label+" 集已评 "+b.dataset.v+" 分");
      }catch(err){toast(err.message,"error");}
      finally{row.inert=false;}
    };
    render();
  }
  const video=document.getElementById("offlineVideo");
  const player=document.getElementById("offlinePlayer");
  const star=document.getElementById("pcFeel");
  function playing() {
    const o=window.onlinePlayback?.current;
    const id=Number(o?o.animeId:offlineView.playingAnimeId);
    const anime=state.animes.find(a=>Number(a.id)===id);
    if(!anime)return;
    const key=o?"0:"+onlineLocalEpisodeNumber(o.episode,o.source,o.context?.target?.first):offlineView.playing?.episode_key;
    const list=episodes(anime);
    const ep=list.find(e=>episodeStorageKey(e.key,anime)===key || String(e.key)===key);
    if(ep)return {anime,ep};
  }
  let popup, request=0;
  function dismiss(){request++;popup?.remove();popup=null;}
  async function quick(auto=false) {
    dismiss();
    const token=request, target=playing();
    if (!showEpisodeRatingRecord()) return;
    if(!target){if(!auto)toast("请从收藏番剧打开对应集数后评分");return;}
    const {anime,ep}=target;
    try{
      const {records}=await api("/api/animes/"+anime.id+"/comments?related=1");
      if(token!==request || !player.open || playing()?.ep.key!==ep.key || playing()?.anime.id!==anime.id)return;
      const r=rows(anime,records,Number(ep.type||0)).find(x=>x.ep.key===ep.key);
      if(!r || (auto && r.value))return;
      const box=popup=document.createElement("div");
      box.className="feel feel-pop";
      box.innerHTML='<div class="feel-bar"><strong>'+esc(ep.display_label||"第 "+r.label+" 集")+' · '+(r.value?r.value+" 分":"这一集怎么样？")+'</strong>'+button("data-close","关闭")+'</div>'+
        choices(r.value)+button("data-note","写评价")+'<textarea hidden rows="3" placeholder="写下这一集的感想"></textarea>'+button("data-save hidden","保存评价");
      (document.fullscreenElement||document.getElementById("offlinePlayerVideoWrap")).append(box);
      box.onpointerdown=e=>e.stopPropagation();
      box.querySelector("textarea").onkeydown=e=>e.stopPropagation();
      if(!showEpisodeReviewRecord())box.querySelector("[data-note]").hidden=true;
      box.onclick=async e=>{
        e.stopPropagation();
        const b=e.target.closest("button");
        if(!b)return;
        if(b.hasAttribute("data-close"))return dismiss();
        const field=box.querySelector("textarea");
        if(b.hasAttribute("data-note")){
          field.hidden=box.querySelector("[data-save]").hidden=false;
          field.focus();return;
        }
        const rating=b.dataset.v;
        if(!rating && !field.value.trim())return;
        box.inert=true;
        try {
          if(rating && +rating!==r.value){
            await save(anime,ep,+rating);
            r.value=+rating;
            box.querySelectorAll("[data-v]").forEach(x=>x.setAttribute("aria-pressed",x===b));
            box.querySelector("strong").textContent=ep.display_label+" · "+rating+" 分";
          }
          if(!rating)await save(anime,ep,field.value,"episode_review");
          if(popup===box && (!rating || field.hidden))dismiss();
          if(state.progressAnime?.id===anime.id && $("#feelingsTab").classList.contains("active"))open();
          toast(rating?"已评分":"已保存评价");
        }catch(err){toast(err.message,"error");}
        finally{box.inert=false;}
      };
      if(auto) setTimeout(()=>{if(popup===box && box.querySelector("textarea").hidden)dismiss();},8000);
    }catch(err){if(!auto)toast(err.message,"error");}
  }
  if(star && video){
    star.onclick=()=>popup?dismiss():quick();
    let asked=false, enabled=false;
    video.addEventListener("loadedmetadata",()=>{dismiss();asked=false;enabled=prefs().prompt;
      star.hidden=!showEpisodeRatingRecord();
      star.style.display=star.hidden?"none":"";});
    player.addEventListener("close",dismiss);
    video.addEventListener("timeupdate",()=>{
      if(enabled && !asked && !popup && !video.paused && !video.seeking && video.duration>60 &&
         video.duration-video.currentTime<=30 && video.duration-video.currentTime>28){
        asked=true;quick(true);
      }
    });
    document.addEventListener("keydown",e=>{
      if(!player.open || e.defaultPrevented || e.isComposing || e.repeat || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey ||
          document.querySelector("dialog:modal") || e.target.closest("input,textarea,select,[contenteditable]"))return;
      const keys=keyboardPreferences();
      if(!keys.enabled || star.hidden || (keys.bindings.quick_record?.enabled &&
          keys.bindings.quick_record.keys.includes(shortcutKey(e))))return;
      if(popup && e.key==="Escape")dismiss();
      else if(popup && /^[0-9]$/.test(e.key))popup.querySelectorAll("[data-v]")[(+e.key||10)-1]?.click();
      else if(pcShortcutActionFor(e))return;
      else if(e.key.toLowerCase()==="r")star.click();
      else return;
      e.preventDefault();e.stopImmediatePropagation();
    },true);
  }
  return {open,attach,score,rows,values,paint};
})();
