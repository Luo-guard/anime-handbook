// One renderer for the interactive chart and the local PNG. Indexes always
// refer to the full episode list, even in a slice or a wrapped export.
window.createFeelingChart = function(root,{anime,values,palette,axis,starScale,watchStamp,select,button,esc,activate,initialWindow,saveWindow}) {
  const views={raw:"单集评分",overlay:"评分与趋势",trend:"移动平均",avg:"累计均分",band:"观感色带"};
  root.innerHTML='<strong class="curve-heading"></strong><div class="curve-tools">'+
    select("图表",views,"raw")+
    '<label hidden class="curve-window">连续 <input aria-label="移动平均集数" type="number" min="2" step="1"> 集</label>'+
    '<div class="curve-actions">'+button('data-full',"全屏")+button('data-advanced aria-expanded="false"',"区间与工具 ▾")+'</div>'+
    '<div class="curve-extra" hidden><div class="curve-range"><select aria-label="起始集"></select> 至 <select aria-label="结束集"></select>'+button("data-all","全部")+'</div>'+
    '<div class="curve-zoom">'+button('data-less aria-label="缩小"',"−")+button('data-reset title="恢复默认缩放"',"100%")+button('data-more aria-label="放大"',"＋")+'</div>'+
    button("data-export","导出 PNG")+'</div>'+
    '<div class="curve-legend"></div></div><div class="curve-frame"><div class="feel-chart"></div><div class="curve-info" hidden></div></div>';
  const q=s=>root.querySelector(s);
  const chart=q(".feel-chart"),info=q(".curve-info"),size=q("input");
  const [start,end]=root.querySelectorAll(".curve-range select");
  const title=anime.display_name || anime.name_cn || anime.name || "单集观感";
  let data=[],type,view="raw",zoom=100,step=48,first=0,last=-1,points=[],trend=[];
  let span=Number.isSafeInteger(initialWindow) && initialWindow>=2 ? initialWindow : 3;
  let fallback=null,exporting=false;
  const rolling=()=>view==="overlay" || view==="trend";
  const expanded=()=>document.fullscreenElement===root || !!fallback;
  let ticks=[],leftPad=28;
  function setupAxis(){
    ticks=axis();
    if(!ticks.length)ticks=[0,2,4,6,8,10].map(n=>[n,String(n)]);
    leftPad=Math.min(108,Math.max(...ticks.map(([,label])=>Array.from(label).length))*13+16);
  }
  q("[data-advanced]").onclick=e=>{
    const extra=q(".curve-extra");
    extra.hidden=!extra.hidden;
    e.currentTarget.setAttribute("aria-expanded",String(!extra.hidden));
    e.currentTarget.textContent=extra.hidden?"区间与工具 ▾":"收起工具 ▴";
    draw();
  };
  const plotY=(height,v)=>height-48-(height-76)*v/10;
  const fmt=v=>v==null?"暂无":String(+v.toFixed(2));
  const description=()=> (type?"特别篇":"正片")+" · "+views[view]+(rolling()?"（连续 "+span+" 集）":"");
  const rangeTitle=()=>data.length?"第 "+data[first].label+(first===last?"":"–"+data[last].label)+" 集":"";
  function details(r){
    const watch=r.time!=null?"观看于 "+watchStamp.format(r.time):r.watched?"已看 · 时间未知":"未看";
    return ["第 "+r.label+" 集 "+r.title,watch,
      (r.value==null?"未评分":fmt(r.value)+" 分")+(rolling()?" · "+span+" 集均分 "+fmt(trend[r.i]):view==="avg"?" · 累计均分 "+fmt(points[r.i]):""),
      r.count?"名场面 × "+r.count:"",r.notes[0]?.slice(0,70)].filter(Boolean).join("\n");
  }
  function svg(from,to,dx,height,print=false) {
    const width=Math.ceil((to-from+1)*dx+leftPad+4),tone=palette();
    const ink=print?"#243c38":"var(--ink)",line=print?"#dfe8e6":"var(--line)";
    const accent=print?"#357867":"var(--accent)",bg=print?"#fff":"var(--surface)";
    const secondary="#9362c6",band=view==="band",stars=starScale();
    const x=i=>leftPad+(i-from+.5)*dx,y=v=>plotY(height,v);
    const text=(a,b,v,color=ink)=>'<text paint-order="stroke" stroke="'+bg+'" stroke-width="3" x="'+a+'" y="'+b+'" fill="'+color+'">'+esc(v)+'</text>';
    const stride=Math.ceil((Math.max(...data.slice(from,to+1).map(r=>String(r.label).length))*8+5)/dx);
    const parts=['<svg xmlns="http://www.w3.org/2000/svg" width="'+width+'" height="'+height+'" font-size="12" font-family="Microsoft YaHei, sans-serif" text-anchor="middle" aria-label="'+esc(description())+'">'];
    if(!band){
      // 数值仍按十分制定位。相邻自定义档位过近时只错开文字，用引线指回实际分值。
      let prev=height-32;
      ticks.forEach(([v,label],i)=>{
        const py=y(v),ly=Math.max(15+(ticks.length-1-i)*16,Math.min(py,prev-16));
        prev=ly;
        const chars=Array.from(label),short=chars.length>7?chars.slice(0,6).join("")+"…":label;
        parts.push('<path d="M'+(leftPad-9)+' '+ly+' L'+leftPad+' '+py+' H'+width+'" stroke="'+line+'" fill="none"/>',
          '<text x="'+(leftPad-12)+'" y="'+(ly+4)+'" text-anchor="end" fill="'+ink+'"><title>'+esc(label)+' · '+v+' 分</title>'+esc(short)+'</text>');
      });
    }
    function series(scores,color,dashed){
      let path="";
      for(let i=from;i<=to;i++){
        if(scores[i]==null)continue;
        path+=(i===from || scores[i-1]==null?"M":"L")+x(i)+" "+y(scores[i]);
      }
      parts.push('<path d="'+path+'" fill="none" stroke="'+color+'" stroke-width="2.4" '+(dashed?'stroke-dasharray="6 4"':"")+'/>');
    }
    if(!band)series(points,accent,false);
    if(view==="overlay")series(trend,secondary,true);
    for(let i=from;i<=to;i++){
      const r=data[i],v=points[i],a=x(i),color=v==null?line:tone(v);
      if(!print)parts.push('<g data-go="'+i+'" tabindex="0" role="button" aria-label="'+esc(details(r))+'"><rect class="curve-hit" x="'+(a-dx/2)+'" width="'+dx+'" height="'+height+'" fill="transparent"/>');
      if(band){
        parts.push('<rect x="'+(a-dx/2+2)+'" y="25" width="'+(dx-4)+'" height="'+(height-73)+'" rx="6" fill="'+color+'" opacity=".18"/>',
          '<rect x="'+(a-dx/2+2)+'" y="'+(height-54)+'" width="'+(dx-4)+'" height="6" rx="3" fill="'+color+'"/>');
      }else{
        if(v!=null)parts.push('<circle cx="'+a+'" cy="'+y(v)+'" r="5" fill="'+color+'" stroke="'+bg+'" stroke-width="1.5"/>');
        if(view==="overlay" && trend[i]!=null)parts.push('<circle cx="'+a+'" cy="'+y(trend[i])+'" r="3.5" fill="'+bg+'" stroke="'+secondary+'" stroke-width="2"/>');
      }
      const label=stars && v!=null ? fmt(v/2)+"★" : fmt(v);
      if(v!=null && dx>=label.length*7+4){
        const below=view==="overlay" && trend[i]!=null && trend[i]>v && v>=1.8;
        parts.push(text(a,band?height/2-7:y(v)+(below?19:-11),label));
      }
      if((i-from)%stride===0)parts.push(text(a,height-27,r.label));
      if(!print)parts.push("</g>");
      if(r.count){
        if(!print)parts.push('<g data-scene="'+i+'" tabindex="0" role="button" aria-label="第 '+esc(r.label)+' 集，查看 '+r.count+' 个名场面"><rect x="'+(a-11)+'" y="'+(height-23)+'" width="22" height="23" fill="transparent"/>');
        parts.push('<path transform="translate('+a+' '+(height-19)+')" d="M-6 0H6V15L0 11L-6 15Z" fill="#c58229"/>');
        if(!print)parts.push("</g>");
      }
    }
    if(!print)parts.push('<g class="curve-ghost" pointer-events="none" stroke="'+accent+'" fill="none" stroke-width="2"></g>');
    return parts.join("")+"</svg>";
  }
  function preview(pair){
    const ghost=q(".curve-ghost");
    if(!ghost || !["raw","overlay"].includes(view))return;
    ghost.replaceChildren();
    if(!pair || pair[0]<first || pair[0]>last)return;
    const [i,v]=pair,height=ghost.ownerSVGElement.height.baseVal.value;
    const x=j=>leftPad+(j-first+.5)*step,y=n=>plotY(height,n);
    const path=[i-1,i,i+1].filter(j=>j>=first && j<=last && (j===i || points[j]!=null)).map(j=>x(j)+","+y(j===i?v:points[j])).join(" ");
    ghost.innerHTML='<polyline points="'+path+'" stroke-dasharray="4 4"/><circle cx="'+x(i)+'" cy="'+y(v)+'" r="7"/>';
    if(x(i)<chart.scrollLeft+8 || x(i)>chart.scrollLeft+chart.clientWidth-8)chart.scrollLeft=x(i)-chart.clientWidth/2;
  }
  function draw(){
    info.hidden=true;
    setupAxis();
    const left=chart.scrollLeft;
    step=Math.max(22,Math.floor(Math.max(46,Math.min(92,(chart.clientWidth-leftPad-4)/(last-first+1)))*zoom/100));
    const height=expanded()?Math.max(220,window.innerHeight-root.querySelector(".curve-tools").offsetHeight-155):
      view==="band"?116:Math.max(ticks.length*16+58,window.innerHeight<=800?184:218);
    chart.innerHTML=data.length?svg(first,last,step,height):'<p class="feel-empty">暂无集数</p>';
    chart.scrollLeft=left;
  }
  function refresh(){
    first=+start.value;
    last=data.length?+end.value:-1;
    trend=rolling()?values(data,"trend",span):[];
    points=view==="trend"?trend:values(data,view,span);
    size.value=span;
    q(".curve-window").hidden=!rolling();
    q("[data-all]").disabled=first===0 && last===data.length-1;
    q("[data-export]").disabled=exporting || !data.length;
    q("[data-reset]").textContent=zoom+"%";
    q("[data-less]").disabled=zoom<=50;
    q("[data-more]").disabled=zoom>=250;
    q("[data-full]").textContent=expanded()?"退出全屏":"全屏";
    const tools=q("[data-advanced]");
    if(q(".curve-extra").hidden)tools.textContent=first || last!==data.length-1 ? rangeTitle()+" ▾" : "区间与工具 ▾";
    q(".curve-heading").textContent=title+" · "+description();
    const selected=data.slice(first,last+1),count=selected.reduce((n,r)=>n+r.count,0);
    q(".curve-legend").innerHTML=(view==="overlay"?'<span class="curve-raw">单集评分</span><span class="curve-dash">'+span+' 集均分</span>':"")+
      (count?'<span class="curve-pin">名场面 × '+count+'</span>':"")+
      (rolling() && !selected.some(r=>trend[r.i]!=null)?"连续评满 "+span+" 集后显示趋势":
        rolling()?"缺评处断开":view==="avg"?"从首集累计，跳过未评分集":"");
    draw();
  }
  function update(rows,kind){
    data=rows;
    if(kind!==type || start.length!==data.length){
      type=kind;
      const labels=data.map(r=>'<option value="'+r.i+'">第 '+esc(r.label)+' 集</option>').join("");
      start.innerHTML=end.innerHTML=labels;
      start.disabled=end.disabled=!data.length;
      end.selectedIndex=data.length-1;
      chart.scrollLeft=0;
    }
    refresh();
  }
  function tooltip(e){
    const g=e.target.closest("[data-go],[data-scene]");
    if(!g){info.hidden=true;return;}
    const row=data[Number(g.dataset.go??g.dataset.scene)];
    info.textContent=details(row);
    info.hidden=false;
    const box=g.getBoundingClientRect(),frame=chart.getBoundingClientRect();
    const center=box.left+box.width/2-frame.left,w=info.offsetWidth;
    info.style.left=Math.max(0,Math.min(frame.width-w,center>frame.width/2?center-w-16:center+16))+"px";
  }
  chart.onpointerover=chart.onfocusin=tooltip;
  chart.onpointerleave=chart.onfocusout=chart.onscroll=()=>{info.hidden=true;};
  root.onchange=e=>{
    const t=e.target;
    if(t===size){
      if(size.valueAsNumber>=2 && Number.isSafeInteger(size.valueAsNumber)){
        span=size.valueAsNumber;
        saveWindow(span);
      }
    }else if(t===start || t===end){
      if(+start.value>+end.value)(t===start?end:start).value=t.value;
      chart.scrollLeft=0;
    }else if(t.dataset.select==="图表")view=t.value;
    refresh();
  };
  root.onkeydown=e=>{
    if(e.target===size && e.key==="Enter"){e.preventDefault();size.blur();}
    if(e.target.matches("[data-go],[data-scene]") && ["Enter"," "].includes(e.key)){
      e.preventDefault();e.target.dispatchEvent(new MouseEvent("click",{bubbles:true}));
    }
  };
  async function leave(){
    if(document.fullscreenElement===root)await document.exitFullscreen();
    if(fallback){
      const {dialog,home}=fallback;
      fallback=null;
      home.replaceWith(root);
      dialog.close();dialog.remove();
      refresh();
    }
  }
  root.onfullscreenchange=()=>refresh();
  q("[data-full]").onclick=async()=>{
    if(expanded())return leave();
    try {await root.requestFullscreen();} catch {
      // A WebView or an embedded browser may only allow a window-sized modal.
      if(!root.isConnected)return;
      const dialog=document.createElement("dialog"),home=document.createComment("chart");
      dialog.className="feel curve-modal";
      fallback={dialog,home};
      root.replaceWith(home);
      dialog.append(root);document.body.append(dialog);
      dialog.oncancel=e=>{e.preventDefault();leave();};
      dialog.showModal();refresh();
    }
  };
  chart.onclick=async e=>{
    const g=e.target.closest("[data-go],[data-scene]");
    if(!g)return;
    if(expanded())await leave();
    activate(data[Number(g.dataset.go??g.dataset.scene)],g.hasAttribute("data-scene"));
  };
  q("[data-all]").onclick=()=>{
    start.selectedIndex=0;end.selectedIndex=data.length-1;chart.scrollLeft=0;refresh();
  };
  function resize(percent){
    const center=(chart.scrollLeft+chart.clientWidth/2-leftPad)/step;
    zoom=percent;refresh();
    chart.scrollLeft=leftPad+center*step-chart.clientWidth/2;
  }
  q("[data-less]").onclick=()=>resize(zoom-25);
  q("[data-more]").onclick=()=>resize(zoom+25);
  q("[data-reset]").onclick=()=>resize(100);
  async function exportPng(){
    // Wrap long series before rasterizing. Cap both canvas area and side length.
    const n=last-first+1,perLine=28,lines=Math.ceil(n/perLine);
    const w=Math.max(760,Math.min(perLine,n)*49+80),h=82+lines*248;
    const scale=Math.min(2,Math.sqrt(24000000/(w*h)),15000/h);
    if(scale<.6)throw Error("集数过多，请分区间导出");
    const canvas=document.createElement("canvas");
    canvas.width=Math.ceil(w*scale);canvas.height=Math.ceil(h*scale);
    const ctx=canvas.getContext("2d");
    ctx.scale(scale,scale);
    ctx.fillStyle="#fff";ctx.fillRect(0,0,w,h);
    ctx.fillStyle="#243c38";ctx.font='bold 22px "Microsoft YaHei",sans-serif';
    ctx.fillText(title,24,35,w-48);
    ctx.font='14px "Microsoft YaHei",sans-serif';
    const hasScenes=data.slice(first,last+1).some(r=>r.count);
    ctx.fillText(description()+" · "+rangeTitle()+(view==="overlay"?"　实线为评分，虚线为移动平均":"")+(hasScenes?"　金色书签为名场面":""),24,63,w-48);
    const name=[title,description(),rangeTitle()].join("-").replace(/[\\/:*?"<>|]/g,"_").slice(0,110)+".png";
    const charts=[];
    for(let i=first;i<=last;i+=perLine){
      charts.push(svg(i,Math.min(i+perLine-1,last),Math.floor((w-52-leftPad)/Math.min(n,perLine)),224,true));
    }
    for(const [i,markup] of charts.entries()){
      const image=new Image();
      image.src="data:image/svg+xml;charset=utf-8,"+encodeURIComponent(markup);
      await image.decode();
      ctx.drawImage(image,24,82+i*248);
    }
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,"image/png"));
    if(!blob)throw Error("无法创建 PNG，请缩小集数区间");
    const a=document.createElement("a");
    a.href=URL.createObjectURL(blob);a.download=name;
    a.click();setTimeout(()=>URL.revokeObjectURL(a.href),30000);
  }
  const output=q("[data-export]");
  output.onclick=async()=>{
    exporting=output.disabled=true;
    try {await exportPng();}
    catch(e){toast("导出失败，"+e.message,"error");}
    finally {exporting=false;output.disabled=!data.length;}
  };
  let lastWidth;
  const observer=new ResizeObserver(()=>{
    if(chart.clientWidth && chart.clientWidth!==lastWidth){
      lastWidth=chart.clientWidth;
      draw();
    }
  });
  observer.observe(chart);
  function showRange(from,to){
    start.selectedIndex=from;end.selectedIndex=to;
    chart.scrollLeft=0;
    refresh();
    root.scrollIntoView({block:"center"});
  }
  return {update,preview,showRange,dispose:()=>observer.disconnect(),get span(){return span;}};

};
