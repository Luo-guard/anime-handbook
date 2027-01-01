// Analysis uses one effective score per episode, in episode order.
// Keep missing scores out of denominators, but keep their positions in the story.
window.feelingAnalysis=(()=>{
  const rated=r=>r.value!=null;
  const mean=list=>list.length?list.reduce((sum,r)=>sum+r.value,0)/list.length:null;
  const fmt=n=>n==null?"—":n.toFixed(2);
  const signed=n=>(n>0?"+":"")+fmt(n);
  const pct=(n,total)=>total?+(n*100/total).toFixed(1)+"%":"—";
  const title=a=>a.display_name || a.name_cn || a.name || "未命名番剧";
  const split=rs=>({n:rs.length,avg:mean(rs)});
  const bands=["0.01–2","2.01–4","4.01–6","6.01–8","8.01–10"];

  function summarize(data,highest=10){
    const scores=data.filter(rated),n=scores.length,avg=mean(scores);
    const bins=[0,0,0,0,0],half=Math.floor(data.length/2);
    const early=split(data.slice(0,half).filter(rated)),late=split(data.slice(data.length-half).filter(rated));
    const required=Math.max(2,Math.ceil(half/2));
    const diff=early.avg!=null && late.avg!=null?+(late.avg-early.avg).toFixed(2):null;
    const trend=Math.min(early.n,late.n)<required?"样本不足":
      diff>=1?"低开高走":diff<=-1?"高开低走":diff>=.5?"后半程略升":diff<=-.5?"后半程略降":"前后接近";
    let high=null,low=null;
    let variance=0,sceneVar=0,cov=0,top=0;
    const scenes=scores.reduce((sum,r)=>sum+(r.count||0),0),sceneAvg=n?scenes/n:0;
    const withScenes=[],withoutScenes=[];
    for(const r of scores){
      if(!high || r.value>high.value)high=r;
      if(!low || r.value<=low.value)low=r;
      const d=r.value-avg,c=(r.count||0)-sceneAvg;
      variance+=d*d;sceneVar+=c*c;cov+=c*d;
      bins[Math.ceil(r.value/2)-1]++;
      if(r.value===highest)top++;
      (r.count?withScenes:withoutScenes).push(r);
    }
    const sd=n>=3?Math.sqrt(variance/n):null;
    const stability=sd==null?"样本不足":sd<.75?"比较稳定":sd<1.5?"有起伏":"波动明显";
    const corr=n>=5 && variance>1e-12 && sceneVar>0?cov/Math.sqrt(variance*sceneVar):null;
    let up=null,down=null;
    for(let i=1;i<data.length;i++){
      const a=data[i-1],b=data[i];
      if(!rated(a) || !rated(b) || Number(b.label)-Number(a.label)>1)continue;
      const delta=+(b.value-a.value).toFixed(2);
      if(delta>0 && (!up || delta>up.delta))up={a,b,delta};
      if(delta<0 && (!down || delta<down.delta))down={a,b,delta};
    }
    return {n,avg,high,low,total:data.length,top,bins,early,late,half,diff,trend,sd,stability,up,down,
      scenes,withScenes:split(withScenes),withoutScenes:split(withoutScenes),corr};
  }
  function insight(data,s,run){
    if(!s.n)return "还没有评分。评过几集后，这里会总结你的观感变化。";
    if(s.n===1)return "已评第 "+s.high.label+" 集，得分 "+s.high.value+" 分。继续评分后就能比较不同集数。";
    const notes=[];
    if(s.trend==="样本不足")notes.push("已有 "+s.n+" 集评分，前后半程的记录还不足以判断走势。");
    else notes.push((s.trend==="前后接近"?"前后半程均分接近":"后半程均分比前半程"+(s.diff>0?"高":"低")+" "+fmt(Math.abs(s.diff))+" 分")+
      (s.sd==null?"。":"，逐集评分"+s.stability+"。"));
    if(s.high.value===s.low.value)notes.push("已评分的各集都是 "+s.high.value+" 分。");
    else {
      const peaks=data.filter(r=>r.value===s.high.value);
      notes.push("第 "+peaks.slice(0,3).map(r=>r.label).join("、")+(peaks.length>3?" 等 "+peaks.length:"")+" 集得分最高（"+s.high.value+" 分）。");
      if(s.up && s.up.delta>=2)notes.push("从第 "+s.up.a.label+" 集到第 "+s.up.b.label+" 集，评分上升了 "+Number(s.up.delta.toFixed(2))+" 分。");
      if(run && run.b.i-run.a.i+1<s.n)notes.push("表现最好的连续 "+(run.b.i-run.a.i+1)+" 集是第 "+run.a.label+"–"+run.b.label+" 集，均分 "+fmt(run.avg)+"。");
    }
    return notes.join("");
  }
  function bestRun(data,span,values){
    let best=null;
    const series=values(data,"trend",span);
    series.forEach((v,i)=>{
      if(v!=null && (!best || v>best.avg+1e-9))best={a:data[i-span+1],b:data[i],avg:v};
    });
    return best;
  }
  function quarters(data,byWatch){
    const groups=new Map();
    for(const r of data){
      if(!rated(r))continue;
      const d=byWatch && r.time!=null?new Date(r.time):null;
      const match=byWatch?null:/^(\d{4})-(\d{1,2})(?:-|$)/.exec(String(r.ep?.airdate||"").trim());
      const year=d?d.getFullYear():Number(match?.[1]),month=d?d.getMonth()+1:Number(match?.[2]);
      const key=year && month>=1 && month<=12?year*4+Math.floor((month-1)/3):Infinity;
      if(!groups.has(key))groups.set(key,[]);
      groups.get(key).push(r);
    }
    return [...groups].sort(([a],[b])=>a-b).map(([key,rs])=>({
      label:Number.isFinite(key)?Math.floor(key/4)+" 年"+["冬","春","夏","秋"][key%4]+"季":"日期未知",...split(rs)
    }));
  }
  function compareScore(anime,score){
    const text=String(anime.personal_rating_text || anime.personal_score || "").trim();
    const mine=score(text),publicScore=Number(anime.bgm_score);
    const bgm=publicScore>0 && publicScore<=10?publicScore:null;
    return {text,mine,bgm,delta:mine!=null && bgm!=null?+(mine-bgm).toFixed(2):null};
  }
  function create(root,{anime,esc,score,values,rows,plot,current,bestTip}){
    const q=s=>root.querySelector(s);
    let data,stats,type,highest,topName,span,tab="path",other=null,otherRecords=null,request=0;
    root.innerHTML='<summary><strong>观感分析</strong><span></span></summary>'+
      '<div class="analysis-tabs"><button type="button" data-page="path">剧情走势</button>'+
      '<button type="button" data-page="scores">评分分布与关联</button><button type="button" data-page="seasons">季度对比</button></div>'+
      '<div class="analysis-path"><div class="analysis-trend"></div>'+
        '<div class="analysis-run"><label>最佳连续 <input type="number" aria-label="最佳区间集数" min="2" step="1"> 集</label><div></div></div>'+
        '<small>按集数平分前后半程，奇数集时略过正中一集。每半至少评 2 集且覆盖一半，均分相差 1 分才判为高开低走或低开高走。</small>'+
        '<small>波动按已评分集的标准差计算，至少需 3 集。低于 0.75 为比较稳定，达到 1.5 为波动明显。升降只比较相邻两集。</small></div>'+
      '<div class="analysis-scores" hidden></div>'+
      '<div class="analysis-seasons" hidden><div class="analysis-head"><b>本番季度均分</b><select aria-label="季度依据"><option value="air">按播出日期</option><option value="watch">按观看时间</option></select></div>'+
        '<div class="analysis-calendar"></div><small>按自然季度分组，1、4、7、10 月分别为冬、春、夏、秋季的开始。重看取最近一次观看时间。</small>'+
        '<div class="analysis-head"><b>与另一季对比</b><select aria-label="选择对比番剧"></select></div><div class="analysis-compare" aria-live="polite"></div></div>';
    const picker=q('[aria-label="选择对比番剧"]'),basis=q('[aria-label="季度依据"]'),length=q("input");
    const metric=(label,v,note)=>'<div><small>'+label+'</small><strong>'+v+'</strong><small>'+note+'</small></div>';
    const range=(a,b)=>"第 "+esc(a.label)+"–"+esc(b.label)+" 集";
    const link=(a,b,text)=>'<button type="button" class="analysis-link" data-first="'+a.i+'" data-last="'+b.i+'" title="在曲线上查看这段集数">'+text+' ↗</button>';
    const story=document.createElement("p");
    story.className="analysis-story";
    q(".analysis-trend").before(story);
    let run;
    function setBest(){
      run=bestRun(data,span,values);
      bestTip.textContent=run && data.length>=span*2 && stats.n>=data.length*.7?
        " 最佳连续 "+span+" 集为 "+run.a.label+"–"+run.b.label+" 集，均分 "+fmt(run.avg)+"。":"";

      story.textContent=insight(data,stats,run);
      length.value=span;
      q(".analysis-run div").innerHTML=run?link(run.a,run.b,range(run.a,run.b)+" · "+fmt(run.avg)+" 分"):"还没有连续评满 "+span+" 集";
    }
    function path(){
      const s=stats;
      const half=(label,part)=>metric(label,fmt(part.avg),part.n+" / "+s.half+" 集已评");
      const jump=(label,j)=>metric(label,j?signed(j.delta):"—",j?link(j.a,j.b,range(j.a,j.b)):"暂无相邻集变化");
      q(".analysis-trend").innerHTML='<div class="analysis-grid">'+half("前半程",s.early)+half("后半程",s.late)+
        metric(s.trend,s.diff==null?"—":signed(s.diff),"后半程 − 前半程")+
        jump("最大提升",s.up)+jump("最大下降",s.down)+metric("评分波动",fmt(s.sd),s.stability)+'</div>';
    }
    function bar(label,amount,text,color="var(--accent)"){
      return '<div class="analysis-bar"><span>'+label+'</span><div><i style="width:'+amount+'%;background:'+color+'"></i></div><b>'+text+'</b></div>';
    }
    function distribution(){
      const s=stats,p=compareScore(anime,score);
      const sceneGroup=(name,g)=>metric(name,fmt(g.avg),g.n+" 集");
      const result=p.delta==null?(p.bgm==null?"暂无大众评分":p.text?"总评无法换算":"还未填写总评"):
        p.delta===0?"与大众一致":p.delta>0?"比大众高":"比大众低";
      const corr=s.corr==null?(s.n<5?"至少需 5 集":"数值无变化"):
        Math.abs(s.corr)<.2?"线性关联较弱":s.corr>0?"正相关":"负相关";
      q(".analysis-scores").innerHTML='<div class="analysis-head"><b>五档分布</b><span>'+topName+" "+s.top+" / "+s.n+" 集 · "+pct(s.top,s.n)+'</span></div>'+
        bands.map((name,i)=>bar(name+" 分",s.n?s.bins[i]*100/s.n:0,s.bins[i]+" 集 · "+pct(s.bins[i],s.n),["#bf6057","#bc832e","#537fa8","#328365","#8653b2"][i])).reverse().join("")+
        '<small>按十分制分组，未评集不计入。'+topName+"按 "+highest+' 分统计。</small>'+
        (showBgmRating()?'<div class="analysis-head"><b>整部番总评</b></div><div class="analysis-grid">'+
        metric("我的总评",p.mine==null?esc(p.text || "—"):fmt(p.mine),"个人评分")+
        metric("Bangumi",fmt(p.bgm),Number(anime.bgm_rating_total)>0?Number(anime.bgm_rating_total).toLocaleString()+" 人评分":"大众评分")+
        metric("总评分差",p.delta==null?"—":signed(p.delta),result)+'</div>':"")+
        (window.handbookScenes?.enabled?'<div class="analysis-head"><b>名场面与评分</b><span>已评分集共 '+s.scenes+' 个名场面</span></div>'+
          '<div class="analysis-grid">'+sceneGroup("有名场面均分",s.withScenes)+sceneGroup("无名场面均分",s.withoutScenes)+
          metric("相关系数",fmt(s.corr),corr)+'</div><small>按每集名场面数量与分数计算皮尔逊相关系数。越接近 1，名场面越多的集数通常评分越高。样本少时仅供参考。</small>':"");
    }
    function compare(){
      const out=q(".analysis-compare");
      if(!other){
        out.textContent=picker.value?"正在读取评分…":"在收藏里选一部续作或其他番剧，比较同类集数。";
        return;
      }
      const b=summarize(rows(other,otherRecords,type),highest);
      const line=(label,fn)=>'<tr><th>'+label+'</th><td>'+fn(stats)+'</td><td>'+fn(b)+'</td></tr>';
      const delta=stats.avg==null || b.avg==null?null:+(stats.avg-b.avg).toFixed(2);
      out.innerHTML='<table><thead><tr><th>'+(type?"特别篇":"正片")+'</th><th>'+esc(title(anime))+'</th><th>'+esc(title(other))+'</th></tr></thead><tbody>'+
        line("已评 / 总集数",s=>s.n+" / "+s.total)+line("单集均分",s=>fmt(s.avg))+line(topName+"占比",s=>pct(s.top,s.n))+
        line("标准差",s=>fmt(s.sd))+line("走势",s=>s.trend)+'</tbody></table><small>'+
        (delta==null?"有一部暂无可比较的评分。":delta===0?"两部单集均分相同。":"本番单集均分比对方"+(delta>0?"高 ":"低 ")+fmt(Math.abs(delta))+" 分。")+'</small>';
    }
    function calendar(){
      const groups=quarters(data,basis.value==="watch");
      q(".analysis-calendar").innerHTML=groups.map(g=>bar(g.label,g.avg*10,fmt(g.avg)+" 分 · "+g.n+" 集")).join("") ||
        '<small>本番还没有单集评分。</small>';
    }
    function seasons(){
      if(!picker.options.length){
        const candidates=state.animes.filter(a=>a.id!==anime.id);
        const stem=a=>title(a).normalize("NFKC").trim().slice(0,3);
        candidates.sort((a,b)=>Number(stem(b)===stem(anime))-Number(stem(a)===stem(anime)) || title(a).localeCompare(title(b),"zh-CN"));
        picker.add(new Option(candidates.length?"选择另一季或番剧":"没有其他收藏",""));
        for(const a of candidates)picker.add(new Option(title(a)+(a.air_date?" · "+a.air_date.slice(0,7):""),String(a.id)));
      }
      calendar();compare();
    }
    function paint(){
      for(const b of root.querySelectorAll("[data-page]")){
        const active=b.dataset.page===tab;
        b.setAttribute("aria-pressed",String(active));
        q(".analysis-"+b.dataset.page).hidden=!active;
      }
      if(tab==="path")path();
      if(tab==="scores")distribution();
      if(tab==="seasons")seasons();
    }
    picker.onchange=async()=>{
      const id=picker.value,token=++request;
      other=otherRecords=null;
      compare();
      if(!id)return;
      try {
        const [detail,history]=await Promise.all([
          api("/api/animes/"+id),api("/api/animes/"+id+"/comments?related=1")
        ]);
        if(token!==request || !root.isConnected)return;
        other=detail.anime;otherRecords=history.records;
        compare();
      } catch(e){
        if(token===request && root.isConnected){
          picker.value="";other=otherRecords=null;
          q(".analysis-compare").textContent="读取失败，请重新选择。"+e.message;
        }
      }
    };
    basis.onchange=calendar;
    length.onchange=()=>{
      const n=length.valueAsNumber;
      if(Number.isSafeInteger(n) && n>=2)span=n;
      setBest();
    };
    length.onkeydown=e=>{if(e.key==="Enter"){e.preventDefault();length.blur();}};
    root.onclick=e=>{
      const b=e.target.closest("button");
      if(!b || !current())return;
      if(b.dataset.page){tab=b.dataset.page;paint();}
      if(b.hasAttribute("data-first"))plot(+b.dataset.first,+b.dataset.last);
    };
    root.ontoggle=()=>{if(root.open)paint();};
    return {
      update(list,kind,max,label,initialSpan){
        data=list;type=kind;highest=max;topName=label;
        span??=initialSpan;
        stats=summarize(data,highest);
        setBest();
        q("summary span").textContent=(type?"特别篇":"正片")+" · "+stats.trend+" · "+topName+" "+pct(stats.top,stats.n);
        if(root.open)paint();
        return stats;
      },
      setSpan(n){span=n;setBest();}
    };
  }
  return {create,summarize,bestRun,quarters,compareScore,insight};
})();
