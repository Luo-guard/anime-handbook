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
  async function organize(){
    const d=modal("整理历史评分",'<p>正在读取本档案的单集评分…</p>');
    try{
      const {items}=await api("/api/episode-scores");
      if(!d.open)return;
      d.querySelector("p").textContent="只补充分值，保留原文与记录时间。没有把握的可以留空。";
      const body=document.createElement("div");
      d.append(body);
      body.innerHTML='<div class="feel-bar"><select aria-label="识别状态"><option value="manual">待确认</option><option value="known">已识别</option><option value="all">全部未整理</option></select>'+
        '<input type="search" placeholder="搜索番名或原文">'+button("data-fill","采用本页识别结果")+'</div><section></section>'+
        '<div class="feel-bar">'+button("data-prev","上一页")+'<small></small>'+button("data-next","下一页")+'</div>'+
        '<p role="alert"></p><footer><span></span>'+button("data-write","保存分值")+'</footer>';
      const q=s=>body.querySelector(s), chosen=new Map();
      let page=0, visible=[];
      const status=q("select"),search=q("input"),write=q("[data-write]");
      const animeById=new Map(state.animes.map(a=>[a.id,a]));
      if(!items.some(x=>x.suggested==null))status.value="known";
      function summary(){
        q("footer span").textContent="已填写 "+chosen.size+" 条 · 最多 500 条";
        write.disabled=!chosen.size || chosen.size>500;
      }
      function render(){
        const term=search.value.trim().toLowerCase();
        const filtered=items.filter(x=>(status.value==="all" || (x.suggested==null)===(status.value==="manual")) &&
          (x.title+" "+x.content).toLowerCase().includes(term));
        const pages=Math.max(1,Math.ceil(filtered.length/20));
        page=Math.min(page,pages-1);
        visible=filtered.slice(page*20,page*20+20);
        q("small").textContent=filtered.length+" 条 · "+(page+1)+" / "+pages;
        q("[data-prev]").disabled=!page;q("[data-next]").disabled=page+1===pages;
        q("[data-fill]").disabled=!visible.some(x=>x.suggested!=null);
        q("section").innerHTML=visible.map(x=>{
          const anime=animeById.get(x.anime_id);
          const refs=x.episodes.map(key=>episodeLabelOf(episodeStorageKey(key,anime))).join("、");
          return '<label class="feel-old"><span><b>'+esc(x.title||"未关联番剧")+' · '+esc(refs||"未关联集数，仅补分不会加入曲线")+'</b><small>'+esc(x.created_at.slice(0,10))+'</small>'+esc(x.content)+'</span>'+
            '<input type="number" min="0.01" max="10" step="0.01" aria-label="补充分值" placeholder="'+(x.suggested??"分值")+'"></label>';
        }).join("") || "<p>没有符合条件的记录。</p>";
        q("section").querySelectorAll("input").forEach((input,i)=>{
          const x=visible[i];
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
      q("[data-prev]").onclick=()=>{page--;render();};
      q("[data-next]").onclick=()=>{page++;render();};
      q("[data-fill]").onclick=()=>{
        for(const x of visible)if(x.suggested!=null && !chosen.has(x.id))chosen.set(x.id,x.suggested);
        render();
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
          if(state.progressAnime)refreshEpisodeRecordAnnotations(state.progressAnime.id);
          refresh();
        }catch(err){q("[role=alert]").textContent=err.message;}
        finally{body.inert=false;}
      };
      render();
    }catch(err){d.querySelector("p").textContent=err.message;}
  }
  document.addEventListener("DOMContentLoaded",()=>{
    syncPrefs();
    $("#feelCustomize").onclick=editScale;
    $("#feelOrganize").onclick=organize;
    $("#feelScale").onchange=e=>scaleChange(e.target);
    for (const key of ["prompt","pause","next","lead","stay"]) {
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
  function choices(value,available=options(),tone=palette()) {
    return '<span class="feel-options">'+available.map(([v,label])=>button('data-v="'+v+'" aria-pressed="'+(v===value)+'" style="--tone:'+tone(v)+'" title="'+v+' 分"',esc(label))).join("")+'</span>';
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
        rating:kind==="episode_rating"?Number(value):null,anime_id:anime.id,episode_keys:[String(ep.key)],theme:kind,themes:[kind],content,
        raw_directives:recordTextFormat({themes:[kind==="episode_rating"?"单集评分":"单集评价"],
          anime:anime.display_name,episodes:ep.display_label || ep.label,content})
      })});
      if (state.progressAnime?.id===anime.id) {
        refreshEpisodeRecordAnnotations(anime.id).catch(console.warn);
        if (detailCommentTypes().includes(kind)) renderAnimeComments(anime.id).catch(console.warn);
        if (state.settings.detail_records_tab !== false) loadDetailRecords(true);
      }
      if (state.activeView==="timeline") renderTimeline().catch(console.warn);
      return {id:result.event_id,content,rating:kind==="episode_rating"?Number(value):null,kinds:[kind],episodes:[String(ep.key)]};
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
          row.value ??= ratingOf(r);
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
    const tone=palette();
    const points=values(data,view);
    const x=i=>i*49+26, y=v=>175-v*15;
    const width=Math.max(data.length*49+4,60);
    const lines=[0,2,4,6,8,10].map(v=>'<path d="M0 '+y(v)+'H'+width+'" stroke="var(--line)"/>').join("");
    const dots=data.map((r,i)=>{
      const v=points[i], a=x(i);
      const tip=esc("第 "+r.label+" 集 "+r.title+" · "+(v==null?"暂无分值":+v.toFixed(2)+" 分")+" "+(r.notes[0]||""));
      if (view==="band") return button('data-go="'+i+'" title="'+tip+'" style="--tone:'+(v?tone(v):"var(--line)")+'"',esc(r.label));
      let path="";
      if (v!=null && points[i-1]!=null) path='<path d="M'+x(i-1)+' '+y(points[i-1])+' L'+a+' '+y(v)+'" stroke="var(--accent)" stroke-width="2.5"/>';
      return path+'<g data-go="'+i+'" tabindex="0" role="button" aria-label="'+tip+'"><title>'+tip+'</title><rect x="'+(a-23)+'" width="46" height="208" fill="transparent"/>'+
        (v==null?"":'<circle cx="'+a+'" cy="'+y(v)+'" r="5" fill="'+tone(v)+'"/><text x="'+a+'" y="'+(y(v)-10)+'">'+(+v.toFixed(2))+'</text>')+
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
      select("评分方式",{five:"五档观感",ten:"十分制",stars:"五星制",custom:"自定义"},prefs().scale||"five")+button("data-custom","编辑档位")+'</div>'+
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
      const available=options(),tone=palette();
      const highest=available.at(-1)[0];
      const avg=rated.length?(rated.reduce((n,r)=>n+r.value,0)/rated.length).toFixed(2):"—";
      const sorted=[...rated].sort((a,b)=>b.value-a.value);
      const stat=(title,value)=>'<div><small>'+title+'</small><strong>'+esc(value)+'</strong></div>';
      q(".feel-stats").innerHTML=stat("单集均分",avg)+stat("已评分",rated.length+" / "+data.length)+
        stat(prefs().scale==="custom"?"最高档":"神回",rated.filter(r=>r.value===highest).length)+stat("我的总评",anime.personal_rating_text || anime.personal_score || "—")+stat("Bangumi",anime.bgm_score || "—");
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
        (showEpisodeRatingRecord()?choices(r.value,available,tone):"")+(r.history.length?'<details><summary>评分记录 · '+r.history.length+'</summary>'+r.history.map(esc).join("　/　")+'</details>':"")+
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
      if(e.target.closest("[data-custom]"))return editScale();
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
  function resetCard() {
    clearTimeout(hold);
    loading=null;
    clearTimeout(popup?.timer);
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
    clearTimeout(card.timer);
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
      (rating?choices(row.value):"")+button("data-note","写评价")+
      '<textarea hidden rows="3" aria-label="单集评价" placeholder="写下这一集的感想"></textarea>'+
      button("data-save hidden","保存评价")+
      (autoNext ? '<small class="feel-tip">保存新评分后将播放下一集</small>' : "");
    const field=card.field=box.querySelector("textarea");
    field.onkeydown=e=>e.stopPropagation();
    box.querySelector("[data-note]").hidden=!showEpisodeReviewRecord();
    if (note || !rating) showNote(card);
    box.onclick=async e=>{
      e.stopPropagation();
      const b=e.target.closest("button");
      if (!b || box.inert || !active(card.session)) return;
      clearTimeout(card.timer);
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
      clearTimeout(popup.timer);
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
      if (auto) card.timer=setTimeout(()=>{
        if (popup===card && card.field.hidden && !box.inert) dismiss();
      },seconds(card.settings.stay,8,120)*1000);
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
  return {open,attach,score,rows,values,paint,toggleRating,writeReview,ratePrevious,willAdvance,deferEnd};
})();
