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
    try { localStorage.setItem(prefKey(),JSON.stringify({...prefs(),...changes})); return true; }
    catch { toast("浏览器无法保存观感偏好","error"); }
  }
  function paint() {
    const tone=palette();
    const enabled=prefs().colors && state.settings.show_episode_review_rating_marks!==false;
    for(const cell of document.querySelectorAll("#episodeGrid [data-episode-key]")){
      cell.style.removeProperty("--feel-tone");
      if(!enabled)continue;
      const list=state.episodeRecordAnnotations?.[cell.dataset.episodeKey] || [];
      const value=list.filter(a=>a.themes.includes("episode_rating")).map(ratingOf).find(Boolean);
      if(value)cell.style.setProperty("--feel-tone",tone(value));
    }
  }
  function syncPrefs(){
    const p=prefs();
    $("#feelScale").value=p.scale || "five";
    $("#feelPrompt").checked=Boolean(p.prompt);
    $("#feelTiming").hidden=!p.prompt;
    $("#feelLead").value=seconds(p.lead,30,600);
    $("#feelStay").value=seconds(p.stay,8,120);
    $("#feelEmoji").checked=p.emoji!==false;
    $("#feelPause").checked=Boolean(p.pause);
    $("#feelNext").checked=Boolean(p.next);
    $("#feelColors").checked=Boolean(p.colors);
  }
  function levels(p=prefs()) {
    if(Array.isArray(p.levels) && p.levels.length>=2 && p.levels.length<=10 &&
        p.levels.every((l,i)=>l && typeof l.name==="string" && typeof l.value==="number" &&
          l.value>(p.levels[i-1]?.value||0) && l.value<=10 && /^#[0-9a-f]{6}$/i.test(l.color))) return p.levels;
    return names.map((name,i)=>({name:p.labels?.[i]||name,value:2*i+2,color:colors[i],emoji:""}));
  }
  function palette(){
    const p=prefs();
    const custom=p.scale==="custom"?levels(p):null;
    return v=>custom ? custom.reduce((a,b)=>Math.abs(v-b.value)<Math.abs(v-a.value)?b:a).color : colors[Math.ceil(v/2)-1];
  }
  function ratingOf(r){
    return r.rating>0 && r.rating<=10 ? Number(r.rating) : score(r.content);
  }
  function modal(title,markup){
    const d=document.createElement("dialog");
    d.className="feel feel-config";
    d.setAttribute("aria-label",title);
    d.innerHTML='<header><h2>'+title+'</h2>'+button('aria-label="关闭"','×')+'</header>'+markup;
    document.body.append(d);
    d.querySelector("header button").onclick=()=>d.close();
    d.onclose=()=>d.remove();
    d.showModal();
    return d;
  }
  function refresh(){
    syncPrefs();
    paint();
    if($("#feelingsTab")?.classList.contains("active") && $("#progressModal").open)open();
  }
  function editScale(){
    const d=modal("自定义评分",'<p>设置 2 至 10 档，分值从低到高排列。调整档位不会改写过去的分数。</p>'+
      '<form><div class="feel-level"><small>表情</small><small>名称</small><small>分值</small><small>颜色</small></div>'+
      '<section></section><div class="feel-bar">'+button("data-add","＋ 添加一档")+button("data-reset","恢复默认五档")+'</div>'+
      '<p role="alert"></p><footer><small>分值范围 0.01–10，最多两位小数</small><button type="submit">保存并使用</button></footer></form>');
    const form=d.querySelector("form"), list=form.querySelector("section");
    function controls(){
      form.querySelector("[data-add]").disabled=list.children.length>=10;
      for(const b of list.querySelectorAll("button"))b.disabled=list.children.length<=2;
    }
    function add(l){
      const row=document.createElement("div");
      row.className="feel-level";
      row.innerHTML='<input aria-label="表情" maxlength="16" placeholder="可选"><input aria-label="名称" required maxlength="12">'+
        '<input aria-label="分值" type="number" min="0.01" max="10" step="0.01" required><input aria-label="颜色" type="color">'+button('aria-label="移除档位"',"−");
      const [emoji,name,value,color]=row.querySelectorAll("input");
      emoji.value=l.emoji||"";name.value=l.name;value.value=l.value;color.value=l.color;
      row.querySelector("button").onclick=()=>{row.remove();controls();};
      list.append(row);controls();
    }
    levels().forEach(add);
    form.querySelector("[data-reset]").onclick=()=>{list.replaceChildren();levels({}).forEach(add);};
    form.querySelector("[data-add]").onclick=()=>{
      const last=list.lastElementChild;
      const max=last.querySelector('[type=number]').valueAsNumber;
      if(max===10){
        const prev=last.previousElementSibling.querySelector('[type=number]').valueAsNumber;
        add({name:"",color:"#586ca0",value:prev<9.99?Math.round((prev+max)*50)/100:""});
        list.insertBefore(list.lastElementChild,last);
      }else add({name:"",color:"#586ca0",value:10});
      Array.from(list.querySelectorAll('[aria-label="名称"]')).find(input=>!input.value)?.focus();
    };
    form.onsubmit=e=>{
      e.preventDefault();
      const draft=Array.from(list.children,row=>{
        const [emoji,name,value,color]=row.querySelectorAll("input");
        return {emoji:emoji.value.trim(),name:name.value.trim(),value:value.valueAsNumber,color:color.value};
      });
      if(draft.some((l,i)=>!l.name || l.value<=(draft[i-1]?.value||0)) || new Set(draft.map(l=>l.name)).size!==draft.length){
        form.querySelector("[role=alert]").textContent="请填写不同的档位名称，分值需逐档递增。";return;
      }
      if(setPref({scale:"custom",levels:draft})){d.close();refresh();}
    };
  }
  function scaleChange(t){
    if(t.value==="custom" && !prefs().levels){
      t.value=prefs().scale||"five";editScale();return;
    }
    setPref({scale:t.value});
    syncPrefs();paint();
  }
  async function organize(anime){
    const d=modal(anime?"整理本番历史评分":"整理历史评分",'<p>正在读取本档案的单集评分…</p>');
    try{
      const {items}=await api("/api/episode-scores"+(anime?"?anime="+anime.id:""));
      if(!d.open)return;
      d.querySelector("p").textContent=(anime?anime.display_name+" · ":"全部番剧 · ")+"只补充缺少的分值，原文和时间不变。勾选后可统一填分。";
      const body=document.createElement("div");
      d.append(body);
      body.innerHTML='<div class="feel-bar"><select aria-label="识别状态"><option value="manual">待确认</option><option value="known">已识别</option><option value="all">全部未整理</option></select>'+
        '<input type="search" placeholder="搜索番名或原文">'+button('data-fill title="仅填入本页可识别的分值"',"本页识别")+button('data-filtered title="填入所有筛选页可识别的分值，最多 500 条，不覆盖已填写的分值"',"跨页识别")+'</div>'+
        '<div class="feel-bar feel-batch">'+button("data-pick","全选本页")+button("data-clear","取消勾选")+
        '<input type="number" min="0.01" max="10" step="0.01" aria-label="统一分值" placeholder="分值">'+
        button("data-apply","统一填分")+button("data-reset","清空已填")+'</div><section></section>'+
        '<div class="feel-bar">'+button("data-prev","上一页")+'<small data-page-count></small>'+button("data-next","下一页")+'</div>'+
        '<footer class="feel-batch-footer"><p role="alert"></p><span></span>'+button("data-write","保存分值")+'</footer>';
      const q=s=>body.querySelector(s), chosen=new Map(), selected=new Set();
      const uniform=q(".feel-batch input");
      const allowClose=()=>!body.inert && (!chosen.size || confirm("还有 "+chosen.size+" 条分值没有保存，放弃本次填写？"));
      d.oncancel=e=>{if(!allowClose())e.preventDefault();};
      d.querySelector("header button").onclick=()=>{if(allowClose())d.close();};
      let page=0, visible=[], filtered=[];
      const status=q("select"),search=q("input"),write=q("[data-write]");
      const animeById=new Map(state.animes.map(a=>[a.id,a]));
      status.value="all";
      function summary(){
        q("footer span").textContent="已勾选 "+selected.size+" 条 · 已填 "+chosen.size+" / 500";
        q("[data-apply]").disabled=!selected.size;
        q("[data-clear]").disabled=!selected.size;
        q("[data-reset]").disabled=!chosen.size;
        const canFill=x=>x.suggested!=null && !chosen.has(x.id);
        q("[data-fill]").disabled=!visible.some(canFill);
        q("[data-filtered]").disabled=!filtered.some(canFill);
        q("[data-filtered]").textContent="跨页识别 · "+filtered.filter(canFill).length;
        q("[data-pick]").disabled=!visible.length;
        q("[data-pick]").textContent=visible.length && visible.every(x=>selected.has(x.id))?"取消本页":"全选本页";
        write.disabled=!chosen.size || chosen.size>500;
        q("[role=alert]").textContent="";
      }
      function render(){
        const term=search.value.trim().toLowerCase();
        filtered=items.filter(x=>(status.value==="all" || (x.suggested==null)===(status.value==="manual")) &&
          (x.title+" "+x.content).toLowerCase().includes(term));
        const pages=Math.max(1,Math.ceil(filtered.length/20));
        page=Math.min(page,pages-1);
        visible=filtered.slice(page*20,page*20+20);
        q("[data-page-count]").textContent=filtered.length+" 条 · "+(page+1)+" / "+pages;
        q("[data-prev]").disabled=!page;q("[data-next]").disabled=page+1===pages;
        q("section").innerHTML=visible.map(x=>{
          const anime=animeById.get(x.anime_id);
          const refs=x.episodes.map(key=>episodeLabelOf(episodeStorageKey(key,anime))).join("、");
          return '<div class="feel-old"><label><input type="checkbox" aria-label="勾选记录" '+(selected.has(x.id)?"checked":"")+'><span><b>'+esc(x.title||"未关联番剧")+' · '+esc(refs||"未关联集数，仅补分不会加入曲线")+'</b><small>'+esc(x.created_at.slice(0,10))+'</small>'+esc(x.content)+'</span></label>'+
            '<input type="number" min="0.01" max="10" step="0.01" aria-label="补充分值" placeholder="'+(x.suggested??"分值")+'"></div>';
        }).join("") || "<p>没有符合条件的记录。</p>";
        q("section").querySelectorAll(".feel-old").forEach((row,i)=>{
          const x=visible[i],input=row.querySelector("input[type=number]");
          row.querySelector("input[type=checkbox]").onchange=e=>{
            if (e.target.checked) selected.add(x.id);
            else selected.delete(x.id);
            summary();
          };
          input.value=chosen.get(x.id)??"";
          input.oninput=()=>{
            if(!input.value)chosen.delete(x.id);
            else chosen.set(x.id,input.valueAsNumber);
            summary();
          };
        });
        summary();
      }
      search.oninput=status.onchange=()=>{page=0;render();};
      q("[data-prev]").onclick=()=>{page--;render();d.scrollTop=0;};
      q("[data-next]").onclick=()=>{page++;render();d.scrollTop=0;};
      function fillSuggestions(list) {
        for(const x of list) {
          if(chosen.size>=500) break;
          if(x.suggested!=null && !chosen.has(x.id))chosen.set(x.id,x.suggested);
        }
        render();
        if (list.some(x=>x.suggested!=null && !chosen.has(x.id)))
          q("[role=alert]").textContent="已达 500 条，请保存后再处理剩余记录。";
      }
      q("[data-fill]").onclick=()=>fillSuggestions(visible);
      q("[data-filtered]").onclick=()=>fillSuggestions(filtered);
      q("[data-pick]").onclick=()=>{
        const clear=visible.every(x=>selected.has(x.id));
        for(const x of visible) clear?selected.delete(x.id):selected.add(x.id);
        render();
      };
      q("[data-clear]").onclick=()=>{selected.clear();render();};
      q("[data-reset]").onclick=()=>{
        if (confirm("清空各页已填写的 "+chosen.size+" 个分值？原始记录不变。")) {chosen.clear();render();}
      };
      q("[data-apply]").onclick=()=>{
        if(!uniform.value || !uniform.reportValidity()){uniform.focus();return;}
        if(new Set([...chosen.keys(),...selected]).size>500){
          q("[role=alert]").textContent="每次最多保存 500 条，请减少勾选。";return;
        }
        if ([...selected].some(id=>chosen.has(id) && chosen.get(id)!==uniform.valueAsNumber) &&
            !confirm("覆盖勾选记录中已填写的分值？")) return;
        for(const id of selected) chosen.set(id,uniform.valueAsNumber);
        selected.clear();uniform.value="";render();
      };
      write.onclick=async()=>{
        const changes=items.filter(x=>chosen.has(x.id)).map(({id,record_uid,updated_at,content})=>
          ({id,record_uid,updated_at,content,value:chosen.get(id)}));
        if(changes.some(x=>!(x.value>0 && x.value<=10) || Number(x.value.toFixed(2))!==x.value)){
          q("[role=alert]").textContent="请输入 0.01 到 10 的分值，最多两位小数。";return;
        }
        if(!confirm("确认给 "+changes.length+" 条历史记录补充分值？包括其他页已填写的项目，原文保持不变。"))return;
        body.inert=true;
        try{
          await api("/api/episode-scores",{method:"POST",body:JSON.stringify({changes})});
          d.close();toast("已整理 "+changes.length+" 条单集评分");
          if(state.progressAnime)refreshRecords(state.progressAnime.id);
          refresh();
        }catch(err){q("[role=alert]").textContent=err.message;}
        finally{body.inert=false;}
      };
      render();
    }catch(err){d.querySelector("p").textContent=err.message;}
  }
  document.addEventListener("DOMContentLoaded",()=>{
    syncPrefs();
    $("#feelDone").onclick=()=>$("#progressModal").close();
    $("#feelCustomize").onclick=editScale;
    $("#feelOrganize").onclick=()=>organize();
    $("#feelScale").onchange=e=>scaleChange(e.target);
    for (const key of ["prompt","pause","next","lead","stay","emoji"]) {
      const control=$("#feel"+key[0].toUpperCase()+key.slice(1));
      control.onchange=()=>{
        if (control.type==="checkbox") setPref({[key]:control.checked});
        else if (control.value && control.validity.valid) setPref({[key]:control.valueAsNumber});
        else toast("请输入 "+control.min+" 到 "+control.max+" 之间的整数秒","error");
        syncPrefs();
      };
    }
    $("#feelPlaybackLink").onclick=()=>showSettingsSection("detail","#feelPlaybackSettings");
    $("#feelKeys").onclick=()=>showSettingsSection("keyboard",'[data-shortcut-action="player_rating"]');
    $("#feelColors").onchange=e=>{setPref({colors:e.target.checked});paint();};
    $("#settingsModal")?.addEventListener("beforetoggle",e=>{if(e.newState==="open")syncPrefs();});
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
    const p=prefs(),scale=p.scale;
    if(scale==="custom")return levels(p).map(l=>[l.value,[l.emoji,l.name].filter(Boolean).join(" ")]);
    if (scale==="ten" || scale==="stars") return Array.from({length:10},(_,i)=>[i+1,scale==="ten"?String(i+1):((i+1)/2)+"★"]);
    return names.map((n,i)=>[2*i+2,n]);
  }
  function choices(value,available=options(),tone=palette(),emoji=false) {
    const faces=["😞","😐","🙂","😄","👑"];
    return '<span class="feel-options">'+available.map(([v,label],i)=>{
      const face=emoji && available.length===5 && label===names[i] ? '<span aria-hidden="true">'+faces[i]+'</span> ' : "";
      return button('data-v="'+v+'" data-key="'+(label===String(i+1)?"":(i+1)%10)+'" aria-pressed="'+(v===value)+'" style="--tone:'+tone(v)+'" title="'+v+' 分"',face+esc(label));
    }).join("")+'</span>';
  }
  function axis(){
    const p=prefs();
    if(p.scale==="ten")return [];
    if(p.scale==="stars")return names.map((_,i)=>[2*i+2,(i+1)+" ★"]);
    if(p.scale==="custom")return levels(p).map(l=>[l.value,l.name]);
    return options();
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
  function refreshRecords(animeId,kind="episode_rating") {
    if (state.progressAnime?.id===animeId) {
      refreshEpisodeRecordAnnotations(animeId).catch(console.warn);
      if (detailCommentTypes().includes(kind)) renderAnimeComments(animeId).catch(console.warn);
      if (state.settings.detail_records_tab !== false) loadDetailRecords(true);
    }
    if (state.activeView==="timeline") renderTimeline().catch(console.warn);
  }
  const pending = new Set();
  async function save(anime,ep,value,kind="episode_rating") {
    const key=anime.id+"/"+ep.key;
    if (pending.has(key)) throw Error("正在保存这一集");
    pending.add(key);
    try {
      const content = kind==="episode_rating" ? value+" 分" : value.trim();
      const note={
        rating:kind==="episode_rating"?Number(value):null,anime_id:anime.id,episode_keys:[String(ep.key)],theme:kind,themes:[kind],content,
        raw_directives:recordTextFormat({themes:[kind==="episode_rating"?"单集评分":"单集评价"],
          anime:anime.display_name,episodes:ep.display_label || ep.label,content})
      };
      const result=await api("/api/notes",{method:"POST",body:JSON.stringify(note)});
      refreshRecords(anime.id,kind);
      return {...note,...result,id:result.event_id,kinds:[kind],episodes:note.episode_keys};
    } finally { pending.delete(key); }
  }
  function episodes(anime) {
    if (anime.episodes?.length) return anime.episodes;
    return Array.from({length:Number(anime.episode_count)||0},(_,i)=>({key:"0:"+(i+1),label:i+1,type:0,display_label:"第 "+(i+1)+" 集"}));
  }
  function watchIndex(anime,times={}) {
    const index=new Map();
    for (const [key,stamp] of Object.entries(times)) {
      const alias=key.replace(/^main:/,"0:").replace(/^([0-9]+)$/,"0:$1");
      const canonical=episodeStorageKey(alias,anime), time=Date.parse(stamp);
      if (Number.isFinite(time) && (!index.has(canonical) || time>index.get(canonical))) index.set(canonical,time);
    }
    return index;
  }
  function orderedRows(data,filter,order) {
    const list=data.filter(r=>filter==="all" || (filter==="missing" && r.watched && !r.value) ||
      (filter==="notes" && r.notes.length && !r.value) || (filter==="scenes" && r.count));
    if (order==="recent" || order==="earliest") {
      const direction=order==="recent"?-1:1;
      list.sort((a,b)=>a.time==null || b.time==null
        ? Number(a.time==null)-Number(b.time==null) || a.i-b.i
        : direction*(a.time-b.time) || a.i-b.i);
    }
    return list;
  }
  function rows(anime,records,type,times=new Map()) {
    const watched=new Set((anime.watched_episode_keys || anime.watched_episodes || []).map(k=>episodeStorageKey(k,anime)));
    const map=new Map();
    const ordered=episodes(anime).filter(ep=>Number(ep.type||0)===type);
    ordered.sort((a,b)=>Number(a.sort ?? a.ep ?? a.label)-Number(b.sort ?? b.ep ?? b.label));
    const result=ordered.map((ep,i)=>{
      const key=episodeStorageKey(ep.key,anime);
      const row={ep,key,i,label:ep.label || ep.sort || i+1,title:storedEpisodeName(ep),watched:watched.has(key),
        value:null,time:times.get(key),ratings:[],history:[],notes:[],count:0};
      map.set(key,row);
      return row;
    });
    for (const r of records) {
      for (const k of new Set(r.episodes.map(k=>episodeStorageKey(k,anime)))) {
        const row=map.get(k);
        if (!row) continue;
        if (r.kinds.includes("episode_rating")) {
          row.value ??= ratingOf(r);
          row.ratings.push(r);
          row.history.push(r.rating!=null && score(r.content)!==r.rating ? r.content+"（"+r.rating+" 分）" : r.content);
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
  function values(data,view,span=3) {
    let sum=0,n=0;
    return data.map((r,i)=>{
      if(view==="trend" && i && Number(r.label)-Number(data[i-1].label)>1){sum=0;n=0;}
      if (r.value==null) {
        if(view==="trend"){sum=0;n=0;}
        return null;
      }
      sum+=r.value;n++;
      if(view==="avg")return sum/n;
      if(view==="trend"){
        if(n>span)sum-=data[i-span].value;
        return n<span?null:sum/span;
      }
      return r.value;
    });
  }
  let epoch=0,activeGraph;
  async function open() {
    const anime=state.progressAnime, token=++epoch;
    if (!anime) return;
    panel.onclick=panel.onchange=panel.onpointerover=panel.onpointerout=panel.onkeydown=null;
    activeGraph?.dispose();
    activeGraph=null;
    panel.onsceneschanged=null;
    panel.removeAttribute("aria-busy");
    panel.scrollTop=0;
    $("#feelSaveState").textContent=showEpisodeRatingRecord()?"评分即时保存":"单集观感";
    $("#feelUndo").hidden=true;
    $("#feelUndo").onclick=null;
    $("#feelUndo").disabled=$("#feelDone").disabled=false;
    panel.textContent="读取单集记录…";
    try {
      const {records,watch_times}=await api("/api/animes/"+anime.id+"/comments?related=1&watch_times=1");
      if (token===epoch && anime.id===state.progressAnime?.id) mount(state.progressAnime,records,watchIndex(anime,watch_times));
    } catch(e) { if (token===epoch) panel.textContent=e.message; }
  }
  const watchStamp=new Intl.DateTimeFormat("zh-CN",{year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hour12:false});
  function mount(anime,records,times) {
    let type=0, filter="all", order="episode",data,visible,busy=false;
    const undo=[], token=epoch;
    let quickIndex=null;
    panel.classList.remove("feel-single");
    const current=()=>token===epoch && state.progressAnime?.id===anime.id && !panel.classList.contains("hidden") && $("#progressModal").open;
    const select=(id,labels,active)=>'<select aria-label="'+id+'" data-select="'+id+'">'+Object.entries(labels).map(([k,v])=>'<option value="'+k+'" '+(k===active?"selected":"")+'>'+v+'</option>').join("")+'</select>';
    panel.innerHTML='<div class="feel-bar feel-head"><strong>单集观感</strong>'+
      (showEpisodeRatingRecord()?button("data-start","集中补评"):"")+
      select("类型",{"0":"正片","1":"特别篇"},"0")+
      select("评分方式",{five:"五档观感",ten:"十分制",stars:"五星制",custom:"自定义"},prefs().scale||"five")+button("data-custom","编辑档位")+'</div>'+
      '<section class="feel-quick" hidden></section><div class="feel-stats"></div><section class="feel-graph" aria-label="观感曲线"></section><p class="feel-tip"><span></span><span data-best></span></p>'+
      '<details class="feel-analysis"></details>'+
      '<div class="feel-bar feel-sort"><strong>逐集评分</strong>'+
      select("筛选",{all:"全部集数",missing:"已看未评分",notes:"有评价未评分",scenes:"有名场面"},"all")+
      select("排序",{episode:"按集数",recent:"最近观看优先",earliest:"最早观看优先"},order)+
      '<label><input type="checkbox" data-prompt '+(prefs().prompt?"checked":"")+'> 片尾提醒评分</label></div>'+
      '<div class="feel-bar feel-tools" tabindex="-1">'+
      (showEpisodeRatingRecord()?'<label><input type="checkbox" data-auto '+(prefs().advance!==false?"checked":"")+'> 自动定位下一集</label>':"")+
      button("data-organize","整理历史评分")+'<small role="status"></small></div>'+
      '<div class="feel-list"></div>';
    const q=s=>panel.querySelector(s);
    const analysis=window.feelingAnalysis.create(q(".feel-analysis"),{
      anime,esc,score,values,rows,current,bestTip:q("[data-best]"),plot:(from,to)=>graph.showRange(from,to)
    });
    const graph=window.createFeelingChart(q(".feel-graph"),{
      anime,values,palette,axis,starScale:()=>prefs().scale==="stars",watchStamp,select,button,esc,initialWindow:prefs().trendWindow,
      saveWindow:trendWindow=>{setPref({trendWindow});analysis.setSpan(trendWindow);},
      activate(r,scene){
        if(!current() || busy || !r)return;
        if(scene)return window.handbookScenes.showEpisode(anime.id,r.key,anime);
        if(filter!=="all"){showAll();render();}
        locate(r.i);
      }
    });
    activeGraph=graph;
    function quickRow(){
      if(quickIndex!=null && data[quickIndex])return data[quickIndex];
      const watched=data.filter(r=>r.watched);
      const recent=watched.reduce((best,r)=>!best || (r.time??0)>=(best.time??0)?r:best,null);
      return recent || data.find(r=>!r.value) || data[0];
    }
    function renderQuick(count,available,tone){
      const box=q(".feel-quick"), row=quickRow();
      box.hidden=!row || !showEpisodeRatingRecord();
      if(box.hidden){box.replaceChildren();return;}
      const watched=data.filter(r=>r.watched).length;
      const headline=count?"快速评分":"记录你的第一次观感";
      box.innerHTML='<div class="feel-bar"><strong>'+headline+'</strong>'+
        (data.length===1 ? "" : '<select aria-label="快速评分集数" data-quick-episode>'+data.map(r=>'<option value="'+r.i+'" '+(r===row?"selected":"")+'>第 '+esc(r.label)+' 集'+(r.value?" · "+r.value+" 分":r.watched?" · 已看":" · 未看")+'</option>').join("")+'</select>')+
        (showEpisodeReviewRecord()?button("data-quick-note","写评价"):"")+'</div>'+
        (!count?'<small>'+(data.length===1?"选一档记录这集的感受。":"已看 "+watched+" 集，点选下方观感生成曲线。")+"评分不会改变观看进度。</small>":"")+
        choices(row.value,available,tone);
      box.dataset.quick=row.i;
    }
    function feedback(text){
      q(".feel-tools small").textContent=text;
      $("#feelSaveState").textContent=text;
    }
    function render() {
      data=rows(anime,records,type,times);
      const single=data.length===1;
      panel.classList.toggle("feel-single",single);
      const prompt=q("[data-prompt]").closest("label");
      if(single) {
        if(!q(".feel-tools").contains(prompt))q(".feel-tools").prepend(prompt);
        if(filter!=="all")showAll();
      } else if(!q(".feel-sort").contains(prompt)) q(".feel-sort").append(prompt);
      const available=options(),tone=palette();
      const highest=available.at(-1)[0],topName=prefs().scale==="custom"?"最高档":"神回";
      const {n,avg,top,high,low}=analysis.update(data,type,highest,topName,graph.span);
      const stat=(title,value)=>'<div><small>'+title+'</small><strong>'+esc(value)+'</strong></div>';
      q(".feel-stats").innerHTML=stat("单集均分",n?avg.toFixed(2):"—")+stat("已评分",n+" / "+data.length)+
        stat(topName,top)+stat("我的总评",anime.personal_rating_text || anime.personal_score || "—")+
        (showBgmRating()?stat("Bangumi",anime.bgm_score || "—"):"");
      q(".feel-tip span").textContent=!n?"点下方任意分值即可记录，未评分集数留空。":
        "最高 第 "+high.label+" 集 · "+high.value+" 分　最低 第 "+low.label+" 集 · "+low.value+" 分　点图中集数定位，未评分不计入均分。";
      renderQuick(n,available,tone);
      q(".feel-graph").hidden=!n && !data.some(r=>r.count);
      q(".feel-tip").hidden=!n;
      graph.update(data,type);
      visible=orderedRows(data,filter,order);
      const waiting=data.filter(r=>r.watched && !r.value).length;
      if (q("[data-start]")) {
        q("[data-start]").textContent=waiting?"集中补评 · "+waiting:"集中补评";
        q("[data-start]").disabled=!waiting;
        $("#feelUndo").hidden=!undo.length;
        $("#feelUndo").textContent=undo.length?"撤销第 "+undo.at(-1).label+" 集评分":"撤销评分";
      }
      q(".feel-tools small").textContent=showEpisodeRatingRecord()
        ? (available.length===10?"数字选档，0 选第十档":"数字选档")+(single?"":" · ↑ ↓ 切集")+" · Ctrl+Z 撤销" : "";
      const history=r=>r.ratings.map((rec,j)=>
        '<div class="feel-entry"><span>'+esc(r.history[j])+'</span><time>'+esc((rec.created_at||"").slice(0,16).replace("T"," "))+'</time>'+
        button('data-remove="'+j+'" aria-label="删除第 '+esc(r.label)+' 集的这条评分"',"删除评分")+'</div>').join("");
      q(".feel-list").innerHTML=visible.map(r=>'<article data-row="'+r.i+'" tabindex="-1"><div class="feel-bar"><b>第 '+esc(r.label)+' 集</b><span>'+esc(r.title)+'</span><small>'+
        (r.time!=null?esc(watchStamp.format(r.time))+" 观看":r.watched?"已看 · 时间未知":"未看")+' · '+(r.value?r.value+" 分":"未评分")+'</small>'+
        (r.count?button("data-scenes",r.count+" 个名场面"):"")+(showEpisodeReviewRecord() && (!single || !showEpisodeRatingRecord())?button("data-review","写评价"):"")+button("data-play","播放")+'</div>'+
        (!single && showEpisodeRatingRecord()?choices(r.value,available,tone):"")+(r.history.length?'<details><summary>评分记录 · '+r.history.length+'</summary>'+history(r)+'</details>':"")+
        r.notes.map(n=>'<p>'+esc(n)+'</p>').join("")+'</article>').join("") ||
        '<p class="feel-empty">'+(filter==="missing"?"已看集数都已评分。":"当前没有符合条件的集数。")+'</p>';
    }
    function locate(index) {
      const row=q('[data-row="'+index+'"]');
      if (!row) {
        q(".feel-tools").focus();
        return;
      }
      row.focus({preventScroll:true});
      row.scrollIntoView({block:"nearest"});
    }
    function showAll() {
      q('[data-select="筛选"]').value=filter="all";
    }
    function saving(value) {
      busy=value;
      $("#feelDone").disabled=$("#feelUndo").disabled=value;
      if(value)$("#feelSaveState").textContent="正在保存…";
      else if($("#feelSaveState").textContent==="正在保存…")$("#feelSaveState").textContent="评分即时保存";
      panel.setAttribute("aria-busy",String(value));
      panel.querySelectorAll("[data-select],[data-quick-episode]").forEach(s=>s.disabled=value);
    }
    async function rate(row,value,quick=false) {
      if (!current() || busy || !showEpisodeRatingRecord()) return;
      const pos=visible.indexOf(row);
      const next=visible.slice(pos+1).find(item=>!item.value);
      const advance=q("[data-auto]").checked;
      saving(true);
      try {
        if (value!==row.value) {
          const record=await save(anime,row.ep,value);
          if (!current()) return;
          if(quick)quickIndex=row.i;
          records.unshift(record);
          undo.push({record,label:row.label,key:row.key,type,quick});
          render();
          feedback("第 "+row.label+" 集已保存 · "+value+" 分");
        }
        if(quick){
          q('.feel-quick [data-v="'+value+'"]')?.focus({preventScroll:true});
          return;
        }
        if (advance && next) locate(next.i);
        else if (visible.some(r=>r.i===row.i)) locate(row.i);
        else if (advance && visible.length) locate(visible.find(r=>!r.value)?.i);
        else locate(null);
      } catch(err) {
        if(current())feedback("评分保存失败，请重试");
        toast(err.message,"error");
      }
      finally { if(token===epoch) saving(false); }
    }
    async function remove(entry,isUndo=false) {
      if (busy || !entry || !current()) return;
      const {record,key,label}=entry;
      if (!isUndo && !confirm("删除第 "+label+" 集的这条评分？如有更早的评分将恢复显示。观看记录、其他集和评价会保留。")) return;
      saving(true);
      try {
        const keys=record.episodes.filter(k=>episodeStorageKey(k,anime)===key).map(String);
        const {id,record_uid,updated_at,content,rating,raw_directives,episodes,themes}=record;
        const result=await api("/api/episode-scores/remove",{method:"POST",body:JSON.stringify({
          anime_id:anime.id,id,record_uid,updated_at,content,rating,raw_directives,episodes,themes,keys
        })});
        refreshRecords(anime.id);
        if (!current()) return;
        records=result.records;
        const n=undo.findIndex(u=>u.record.record_uid===record_uid);
        if (n!==-1) undo.splice(n,1);
        if(type!==entry.type)quickIndex=null;
        type=entry.type;
        q('[data-select="类型"]').value=String(type);
        render();
        if(isUndo && entry.quick){
          quickIndex=data.find(r=>r.key===key)?.i;
          renderQuick(data.some(r=>r.value),options(),palette());
          q("[data-quick-episode],.feel-quick [data-v]")?.focus();
        }else{
          if (!visible.some(r=>r.key===key)) {showAll();render();}
          locate(data.find(r=>r.key===key)?.i);
        }
        feedback(isUndo?"已撤销第 "+label+" 集评分":"已删除这条评分");
      } catch(err) { toast(err.message,"error"); }
      finally { if(token===epoch) saving(false); }
    }
    panel.onchange=e=>{
      const t=e.target;
      switch(t.dataset.select){
        case "类型": type=+t.value;quickIndex=null;break;
        case "筛选": filter=t.value;break;
        case "排序": order=t.value;break;
        case "评分方式": scaleChange(t);break;
        default:
          if(t.hasAttribute("data-quick-episode")){
            quickIndex=+t.value;
            renderQuick(data.some(r=>r.value),options(),palette());
            q("[data-quick-episode]").focus({preventScroll:true});
          }
          if(t.hasAttribute("data-prompt")) {setPref({prompt:t.checked});syncPrefs();}
          if(t.hasAttribute("data-auto")) setPref({advance:t.checked});
          return;
      }
      render();
    };
    panel.onpointerover=e=>{
      const b=e.target.closest("[data-v]");
      if(b)graph.preview([Number(b.closest("[data-row]")?.dataset.row ?? b.closest("[data-quick]")?.dataset.quick),+b.dataset.v]);
    };
    panel.onpointerout=e=>{if(e.target.closest("[data-v]"))graph.preview();};
    panel.onkeydown=e=>{
      if (e.defaultPrevented || e.isComposing || e.altKey || e.shiftKey || !current() ||
          e.target.closest("textarea,input,select,[contenteditable]")) return;
      if (e.ctrlKey || e.metaKey) {
        if (e.key.toLowerCase()==="z" && undo.length) {
          e.preventDefault();e.stopPropagation();
          if (!e.repeat) remove(undo.at(-1),true);
        }
        return;
      }
      const article=e.target.closest("article[data-row]");
      const single=data.length===1;
      if (!showEpisodeRatingRecord() || !e.target.matches("article,[data-v]")) return;
      if (!article && !(single && e.target.closest(".feel-quick"))) return;
      const r=single?data[0]:data[+article.dataset.row];
      if (!single && (e.key==="ArrowUp" || e.key==="ArrowDown")) {
        e.preventDefault();e.stopPropagation();
        const next=visible[visible.indexOf(r)+(e.key==="ArrowUp"?-1:1)];
        if (!busy && next) locate(next.i);
      } else if (/^[0-9]$/.test(e.key)) {
        e.preventDefault();e.stopPropagation();
        const choice=(single?q(".feel-quick"):article).querySelectorAll("[data-v]")[(+e.key||10)-1];
        if (!e.repeat && choice) rate(r,+choice.dataset.v,single);
      }
    };
    panel.onclick=e=>{
      if (busy || !current()) return;
      if(e.target.closest("[data-custom]"))return editScale();
      if(e.target.closest("[data-organize]"))return organize(anime);
      if(e.target.closest("[data-start]")){
        q('[data-select="筛选"]').value=filter="missing";
        render();
        return locate(visible[0]?.i);
      }
      const b=e.target.closest("button"),row=b?.closest("article");
      if(b?.closest(".feel-quick")){
        const r=quickRow();
        if(b.hasAttribute("data-quick-note"))return createEpisodeQuickRecord(r.ep,"review");
        if(b.dataset.v)return rate(r,+b.dataset.v,true);
      }
      if(!row)return;
      const r=data[+row.dataset.row];
      if(b.hasAttribute("data-review"))return createEpisodeQuickRecord(r.ep,"review");
      if(b.hasAttribute("data-scenes"))return window.handbookScenes.showEpisode(anime.id,r.key,anime);
      if(b.hasAttribute("data-play"))return playDetailEpisode(r.ep.key,b);
      if(b.hasAttribute("data-remove"))return remove({record:r.ratings[+b.dataset.remove],key:r.key,label:r.label,type});
      if(b.dataset.v)rate(r,+b.dataset.v);
    };
    $("#feelUndo").onclick=()=>remove(undo.at(-1),true);
    panel.onsceneschanged=()=>{if(current())render();};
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
    const ep=list.find(e=>String(e.key)===String(key)) ||
      list.find(e=>episodeStorageKey(e.key,anime)===key);
    if(ep)return {anime,ep};
  }
  const seconds = (value, fallback, max) =>
    Number.isInteger(value) && value >= 1 && value <= max ? value : fallback;
  let session, previous, advancing, popup, loading, hold;
  function sameEpisode(a,b) {
    return a && b && a.anime.id===b.anime.id &&
      episodeStorageKey(a.ep.key,a.anime)===episodeStorageKey(b.ep.key,b.anime);
  }
  function stopCountdown(card){
    if(!card)return;
    clearTimeout(card.timer);
    clearInterval(card.tick);
    card.box.querySelector(".feel-countdown")?.remove();
  }
  function resetCard() {
    clearTimeout(hold);
    loading=null;
    stopCountdown(popup);
    popup?.box.remove();
    popup=null;
  }
  function active(s) {
    if (!s || session!==s || !player.open || s.profile!==prefKey() || s.signal?.aborted) return false;
    const current=playing();
    s.target ??= current; // Metadata can arrive before the collection has finished loading.
    return sameEpisode(s.target,current);
  }
  function dismiss(afterRating=false) {
    const card=popup;
    resetCard();
    if (!card || !active(card.session)) return;
    if (afterRating && pcAutoAdvance({afterRating:true})) return;
    if (card.deferred && video.ended && pcAutoAdvance()) return;
    if (card.resume && video.paused && !video.ended) video.play().catch(()=>{});
  }
  function willAdvance() {
    advancing=active(session) ? session.target : null;
  }
  function deferEnd() {
    // Keep the original episode bound until an in-flight save or review finishes.
    if (!popup || !active(popup.session) || (popup.field.hidden && !popup.box.inert)) return false;
    popup.deferred=true;
    return true;
  }
  function startSession() {
    resetCard();
    const target=playing();
    if (advancing && session?.profile===prefKey()) previous=advancing;
    else if (!sameEpisode(session?.target,target)) previous=null;
    advancing=null;
    if (!target || previous?.anime.id!==target.anime.id || sameEpisode(previous,target)) previous=null;
    const signal=pcMediaLoad?.signal;
    session={target,profile:prefKey(),signal,asked:false,settings:prefs()};
    signal?.addEventListener("abort",resetCard,{once:true});
    const rating=showEpisodeRatingRecord(), review=showEpisodeReviewRecord();
    star.hidden=!rating && !review;
    star.style.display=star.hidden?"none":"";
    const keys=keyboardPreferences(), binding=keys.bindings[rating?"player_rating":"player_review"];
    const shortcut=keys.enabled && binding?.enabled ? binding.keys.map(shortcutLabel).join(" / ") : "";
    const label=rating ? "本集评分" : "写本集评价";
    star.title=label+(shortcut?"（"+shortcut+"）":"")+(rating && review?" · 长按写评价":"");
    star.setAttribute("aria-label",label);
  }
  function showNote(card) {
    if (!showEpisodeReviewRecord()) return;
    stopCountdown(card);
    card.field.hidden=card.box.querySelector("[data-save]").hidden=false;
    card.box.querySelector("[data-note]").hidden=true;
    card.field.focus();
  }
  function canSwitch(card) {
    if (card.box.inert) return false;
    if (card.field.value.trim()) {
      toast("请先保存正在写的评价");
      card.field.focus();
      return false;
    }
    return true;
  }
  function renderCard(card,back,note=false) {
    const {box,records}=card;
    const {anime,ep}=back ? previous : card.session.target;
    const row=rows(anime,records,Number(ep.type||0)).find(x=>x.ep.key===ep.key);
    if (!row) return dismiss();
    const label=ep.display_label || "第 "+row.label+" 集";
    const rating=showEpisodeRatingRecord();
    const autoNext=!back && rating && card.settings.next===true && !!pcNextPlayable();
    card.back=back;
    card.advance=false;
    box.innerHTML=(previous ? '<div class="feel-targets">'+
      button('data-current aria-pressed="'+!back+'"',"本集")+
      button('data-previous aria-pressed="'+back+'"',"补评上一集")+'</div>' : "")+
      '<div class="feel-bar"><strong>'+esc(label)+' · '+(row.value?row.value+" 分":"这一集怎么样？")+'</strong>'+
      button("data-close","关闭")+'</div>'+
      (rating?choices(row.value,options(),palette(),card.settings.emoji!==false):"")+button("data-note","写评价")+
      '<textarea hidden rows="3" aria-label="单集评价" placeholder="写下这一集的感想"></textarea>'+
      button("data-save hidden","保存评价")+
      (autoNext ? '<small class="feel-tip">保存新评分后将播放下一集</small>' : "");
    const keys=keyboardPreferences();
    if(rating && keys.enabled){
      const count=box.querySelectorAll("[data-v]").length;
      const binding=keys.bindings.player_rating;
      const key=binding?.enabled ? binding.keys.map(shortcutLabel).join(" / ") : "";
      const hint=document.createElement("small");
      hint.className="feel-key-help";
      hint.textContent=(key?key+" 打开评分 · ":"")+(count===10?"1–9、0":"1–"+count)+" 选档 · Esc 关闭";
      box.append(hint);
    }
    const field=card.field=box.querySelector("textarea");
    field.onkeydown=e=>e.stopPropagation();
    box.querySelector("[data-note]").hidden=!showEpisodeReviewRecord();
    if (note || !rating) showNote(card);
    box.onclick=async e=>{
      e.stopPropagation();
      const b=e.target.closest("button");
      if (!b || box.inert || !active(card.session)) return;
      stopCountdown(card);
      if (b.hasAttribute("data-close")) return dismiss();
      if (b.hasAttribute("data-note")) return showNote(card);
      if (b.matches("[data-current],[data-previous]")) {
        const toPrevious=b.hasAttribute("data-previous");
        if (back!==toPrevious && canSwitch(card)) renderCard(card,toPrevious);
        return;
      }
      const value=Number(b.dataset.v);
      if (!value && !field.value.trim()) { field.focus(); return; }
      box.inert=true;
      try {
        if (value && value!==row.value) {
          const saved=await save(anime,ep,value);
          records.unshift(saved);
          row.value=value;
          card.advance=autoNext;
          box.querySelectorAll("[data-v]").forEach(x=>x.setAttribute("aria-pressed",x===b));
          box.querySelector("strong").textContent=label+" · "+value+" 分";
          if (card.advance && !field.hidden) box.querySelector(".feel-tip").textContent="保存评价后将播放下一集";
        }
        if (!value) records.unshift(await save(anime,ep,field.value,"episode_review"));
        if (popup===card && active(card.session) && (!value || field.hidden)) dismiss(card.advance);
        if (state.progressAnime?.id===anime.id && $("#feelingsTab").classList.contains("active")) open();
        toast(value?"已评分":"已保存评价");
      } catch(err) { toast(err.message,"error"); }
      finally { box.inert=false; }
    };
  }
  async function quick({auto=false,back=false,note=false}={}) {
    if (!showEpisodeRatingRecord() && (auto || !showEpisodeReviewRecord())) return;
    const s=session;
    if (!active(s)) { if(!auto) toast("请从收藏番剧打开对应集数后评分"); return; }
    if (back && !previous) {toast("自动连播后可补评刚看完的上一集");return;}
    if (popup) {
      stopCountdown(popup);
      if (popup.back!==back && canSwitch(popup)) renderCard(popup,back,note);
      else if (popup.back===back && note && !popup.box.inert) showNote(popup);
      return;
    }
    const token=loading={};
    const {anime,ep}=s.target;
    try {
      const {records}=await api("/api/animes/"+anime.id+"/comments?related=1");
      if (loading!==token || !active(s)) return;
      if (auto && records.some(r=>r.kinds.includes("episode_rating") && ratingOf(r) &&
          r.episodes.some(k=>episodeStorageKey(k,anime)===episodeStorageKey(ep.key,anime)))) return;
      const box=document.createElement("div");
      const card=popup={session:s,box,records,settings:prefs()};
      box.className="feel feel-pop";
      box.setAttribute("role","group");
      box.setAttribute("aria-label","单集观感");
      (document.fullscreenElement||document.getElementById("offlinePlayerVideoWrap")).append(box);
      box.onpointerdown=e=>e.stopPropagation();
      box.ondblclick=e=>e.stopPropagation();
      renderCard(card,back,note);
      if (popup!==card) return;
      pcWake();
      if (card.settings.pause && !video.paused && !video.ended) {
        card.resume=true;
        video.pause();
      }
      if(auto && card.field.hidden){
        const duration=seconds(card.settings.stay,8,120)*1000,until=performance.now()+duration;
        const label=document.createElement("small");
        label.className="feel-countdown";
        box.querySelector(".feel-bar").append(label);
        const tick=()=>label.textContent=Math.max(1,Math.ceil((until-performance.now())/1000))+" 秒后收起";
        tick();
        card.tick=setInterval(tick,500);
        card.timer=setTimeout(()=>{
          stopCountdown(card);
          if(popup===card && card.field.hidden && !box.inert)dismiss();
        },duration);
      }
    } catch(err) {
      if (loading===token) { dismiss(); if(!auto) toast(err.message,"error"); }
    } finally { if (loading===token) loading=null; }
  }
  function toggleRating() {
    if (popup && !canSwitch(popup)) return;
    if (popup) dismiss();
    else quick();
  }
  function writeReview() {
    if (showEpisodeReviewRecord()) quick({note:true});
  }
  function ratePrevious() { quick({back:true}); }
  if (star && video) {
    let held=false;
    star.onpointerdown=e=>{
      held=false;
      clearTimeout(hold);
      if (e.button!==0 || !e.isPrimary || !showEpisodeReviewRecord()) return;
      hold=setTimeout(()=>{held=true;writeReview();},500);
    };
    for (const event of ["pointerup","pointerleave","pointercancel"]) star.addEventListener(event,()=>clearTimeout(hold));
    star.oncontextmenu=e=>e.preventDefault();
    star.onclick=e=>{
      if (!held || !e.detail) toggleRating();
      held=false;
    };
    video.addEventListener("loadedmetadata",startSession);
    video.addEventListener("play",()=>{if(popup) popup.resume=false;});
    player.addEventListener("close",()=>{
      if (player.open) return;
      resetCard();
      session=previous=advancing=null;
    });
    video.addEventListener("timeupdate",()=>{
      const s=session;
      if (!s || s.asked || !s.settings.prompt || popup || loading || video.paused || video.seeking ||
          !Number.isFinite(video.duration) || video.duration<=0 || !showEpisodeRatingRecord()) return;
      const remaining=video.duration-video.currentTime;
      // Seeking or fast playback can skip the threshold. Never prompt at the very start of a short clip.
      const lead=seconds(s.settings.lead,30,600);
      if (remaining>0 && remaining<=(lead>=video.duration ? video.duration/2 : lead) && active(s)) {
        s.asked=true;
        quick({auto:true});
      }
    });
    document.addEventListener("keydown",e=>{
      if (!popup || !player.open || e.defaultPrevented || e.isComposing || e.repeat || e.altKey || e.ctrlKey ||
          e.metaKey || e.shiftKey || document.querySelector("dialog:modal") ||
          e.target.closest("input,textarea,select,[contenteditable]")) return;
      const keys=keyboardPreferences();
      if (!keys.enabled || (keys.bindings.quick_record?.enabled && keys.bindings.quick_record.keys.includes(shortcutKey(e)))) return;
      if (e.key==="Escape") { if(canSwitch(popup)) dismiss(); }
      else if (showEpisodeRatingRecord() && /^[0-9]$/.test(e.key)) {
        if (!popup.box.inert) popup.box.querySelectorAll("[data-v]")[(+e.key||10)-1]?.click();
      } else return;
      e.preventDefault();e.stopImmediatePropagation();
    },true);
  }
  return {open,attach,score,rows,values,paint,watchIndex,orderedRows,toggleRating,writeReview,ratePrevious,willAdvance,deferEnd};
})();
