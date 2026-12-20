const fs=require('fs'),http=require('http'),path=require('path'),vm=require('vm'),assert=require('node:assert/strict');
const {chromium}=require('C:/Users/han/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const source=fs.readFileSync('static/schedule.js','utf8');
const context=vm.createContext({state:{settings:{}},Date});vm.runInContext(source,context);
const run=code=>vm.runInContext(code,context);
assert.equal(run(`scheduleISOWeek(new Date('2027-01-03T19:59:00Z'))`),'2026-W53');
assert.equal(run(`scheduleISOWeek(new Date('2027-01-03T20:00:00Z'))`),'2027-W01');
assert.equal(run(`scheduleWeekMonday('2026-W45').toISOString().slice(0,10)`),'2026-11-02');
const settings={schedule_source:'yuc',schedule_airing_source:'as',kazumi_read_only:true};
const boot={settings,active_profile:{id:'fixture',name:'Fixture'},profiles:[],animes:[],custom_collections:[],ranking_boards:[],ranking_templates:[],stats:{},sync:{running:false},revision:1};
const requests=[];
const server=http.createServer((req,res)=>{
 const url=new URL(req.url,'http://localhost'),route=url.pathname;
 const send=data=>{res.setHeader('Content-Type','application/json; charset=utf-8');res.end(JSON.stringify(data))};
 if(route==='/api/bootstrap')return send(boot);
 if(route==='/api/health')return send({features:{schedule_sorting:2,keyboard_shortcuts:1}});
 if(route==='/api/settings'&&req.method==='PATCH'){
  let body='';req.on('data',x=>body+=x);req.on('end',()=>{Object.assign(settings,JSON.parse(body));send({settings})});return;
 }
 if(route==='/api/schedule'){
  requests.push(Object.fromEntries(url.searchParams));
  const as=url.searchParams.get('source')==='as',week=url.searchParams.get('week');
  const key=week||'2026-W45';
  return send({season:url.searchParams.get('season'),source:as?'as':settings.schedule_source,week,items:[{
   key:'fixture',id:null,title:(as?'AS 专属 ':'BGM 专属 ')+key,aliases:[],kind:'weekly',weekday:4,bj_weekday:4,bj_time:as?'21:00':'',
   image_url:'',score:0,votes:0,tags:['第 6 集'],as_url:'https://animeschedule.net/anime/fixture',as_airing:{aired:6,total:12},
  }],warnings:[]});
 }
 if(route.startsWith('/api/'))return send({animes:[],items:[],sync:{running:false},stats:{},revision:1});
 const file=path.join(path.resolve('static'),route==='/'?'index.html':route);
 if(!fs.existsSync(file)){res.statusCode=404;return res.end()}
 res.setHeader('Content-Type',({'.js':'text/javascript','.html':'text/html','.css':'text/css'})[path.extname(file)]||'application/octet-stream');res.end(fs.readFileSync(file));
});
(async()=>{
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const browser=await chromium.launch({headless:true});
 try{
  const page=await browser.newPage({viewport:{width:1280,height:900}}),errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.click('[data-view="schedule"]');
  await page.selectOption('#scheduleSourceSwitch','as');
  await page.waitForFunction(()=>scheduleState.dataSource==='as'&&scheduleState.data?.items.length);
  await page.click('[data-schedule-day="4"]');
  assert(await page.locator('#scheduleASWeek').isVisible());
  assert(!await page.locator('#scheduleSeasonButton').isVisible());
  assert.equal(await page.locator('[data-schedule-day]').count(),7);
  assert((await page.locator('#scheduleGrid').innerText()).includes('AS 专属'));
  assert((await page.locator('#scheduleGrid').innerText()).includes('已播 6 / 12'));
  let subscription, subs=[], checked, auto=false;
  await page.route('**/api/offline/subscriptions?*', route => route.fulfill({json:{items:subs,auto_follow:auto}}));
  await page.route('**/api/offline/subscribe', route => {
    subscription=route.request().postDataJSON();
    if (subscription.id) Object.assign(subs.find(s=>s.id===subscription.id),subscription);
    else subs.push({...subscription,id:10,enabled:true});
    return route.fulfill({json:{ok:true,auto_follow:false}});
  });
  await page.route('**/api/offline/check', route => {
    checked=route.request().postDataJSON();
    return route.fulfill({json:{items:[{title:"已检查指定订阅"}]}});
  });
  await page.route('**/api/offline/unsubscribe', route => {
    subs=subs.filter(s=>s.id!==route.request().postDataJSON().id);
    return route.fulfill({json:{ok:true}});
  });
  await page.evaluate(()=>{
    state.animes.push({id:714,name_cn:"追番测试"});
    scheduleState.data.items[0].local_id=714;
    renderSchedule();
  });
  const button=page.locator('[data-follow-id="714"]');
  await page.waitForFunction(()=>scheduleFollows.loaded);
  await button.click({timeout:4000});
  await page.waitForSelector('button.schedule-follow:has-text("已追番 · 仅手动")',{timeout:4000});
  assert.deepEqual(subscription,{anime_id:714,keyword:'追番测试'});
  await page.click('[data-schedule-day="3"]');
  await page.click('[data-schedule-day="4"]');
  assert.match(await button.innerText(),/已追番/);
  const menu=page.locator('dialog.schedule-sub-menu[open]');
  const action=k=>menu.locator('[data-action="'+k+'"]');
  await button.click();
  await action("toggle").click();
  await page.waitForSelector('button.schedule-follow:has-text("已暂停")',{timeout:4000});
  await button.click();
  assert(await action("check").isDisabled());
  await action("toggle").click();
  await page.waitForSelector('button.schedule-follow:has-text("已追番")',{timeout:4000});
  auto=true;
  await page.evaluate(()=>refreshScheduleFollows());
  assert.equal((await button.innerText()).trim(),"已追番");
  await button.click();
  await action("options").click();
  await page.locator("dialog[open] .follow-editor").waitFor({timeout:4000});
  await page.keyboard.press("Escape");
  auto=false;
  subs.push({...subs[0],id:11,group_name:"B组"});
  await button.click();
  await menu.locator("select").selectOption("1");
  page.once("dialog",d=>d.accept());
  await action("check").click();
  await menu.getByText("已检查指定订阅").waitFor({timeout:4000});
  assert.deepEqual(checked,{force:true,sub_id:11});
  page.once("dialog",d=>d.accept());
  await action("remove").click();
  await page.waitForFunction(()=>scheduleFollows.counts.get(714)?.total===1);
  assert.deepEqual(subs.map(s=>s.id),[10]);
  await button.click();
  page.once("dialog",d=>d.accept());
  await action("remove").click();
  await page.waitForFunction(()=>!scheduleFollows.counts.has(714));
  assert.equal((await button.innerText()).trim(),"追番");
  await page.evaluate(()=>{
    state.animes.pop();
    delete scheduleState.data.items[0].local_id;
    renderSchedule();
  });
  const first=await page.evaluate(()=>scheduleState.week);
  await page.click('#schedulePreviousWeek');
  await page.waitForFunction(old=>scheduleState.week!==old&&scheduleState.data?.week===scheduleState.week,first);
  const previous=await page.evaluate(()=>scheduleState.week);assert.notEqual(previous,first);
  await page.click('#scheduleNextWeek');await page.waitForFunction(key=>scheduleState.data?.week===key,first);
  await page.locator('.schedule-card').click();assert(await page.locator('#scheduleDetail a[href="https://animeschedule.net/anime/fixture"]').isVisible());
  await page.click('#scheduleCloseDetail');
  // 周切换与「更换季度」同格式：大号衬线标题 + 下方一行小字日期与箭头，无胶囊外壳。
  const stepper=await page.evaluate(()=>{
   const pill=document.querySelector('#scheduleASWeek'),title=document.querySelector('#scheduleASWeekTitle');
   const nav=document.querySelector('#scheduleASWeek .schedule-week-nav');
   const prev=document.querySelector('#schedulePreviousWeek'),next=document.querySelector('#scheduleNextWeek');
   const ts=getComputedStyle(title),ps=getComputedStyle(pill);
   return {
    serif:ts.fontFamily.toLowerCase().includes('georgia')&&parseInt(ts.fontSize)===27,
    bare:ps.borderTopWidth==='0px'&&ps.backgroundColor==='rgba(0, 0, 0, 0)'&&ps.paddingTop==='0px',
    dates:document.querySelector('#scheduleASWeekDates').textContent.includes('/'),
    icons:[prev,next].every(b=>b.tagName==='BUTTON'&&b.querySelector('svg')&&getComputedStyle(b).borderTopWidth==='0px'&&!b.textContent.trim()),
    flanking:(()=>{const kids=[...nav.children];const d=kids.indexOf(document.querySelector('#scheduleASWeekDates'));return kids.indexOf(prev)===d-1&&kids.indexOf(next)===d+1;})(),
    navRow:nav.getBoundingClientRect().height<30,
   };
  });
  assert(stepper.serif,`week title uses the 27px serif season style ${JSON.stringify(stepper)}`);
  assert(stepper.bare,'week stepper has no capsule chrome (no border, background, padding)');
  assert(stepper.dates,'week dates are rendered as small text');
  assert(stepper.icons,'week arrows are borderless icon buttons, not boxed glyphs');
  assert(stepper.flanking,'prev/next arrows flank the dates on both sides');
  assert(stepper.navRow,'dates and arrows share one small text row');
  for(const width of [390,320]){
   await page.setViewportSize({width,height:844});
   for(const selector of ['#scheduleSourceSwitch','#scheduleASWeek']){
    const bounds=await page.locator(selector).boundingBox();assert(bounds.x>=0&&bounds.x+bounds.width<=width,JSON.stringify({selector,bounds,width}));
   }
   const size=await page.evaluate(()=>({title:parseInt(getComputedStyle(document.querySelector('#scheduleASWeekTitle')).fontSize),h:document.querySelector('#scheduleASWeek').getBoundingClientRect().height}));
   assert(size.title===23,`week title drops to the mobile season size at ${width}px`);
   assert(size.h<=70,`week stepper keeps a compact height at ${width}px, got ${size.h}`);
  }
  await page.selectOption('#scheduleSourceSwitch','kazumi');
  await page.waitForFunction(()=>scheduleState.dataSource==='kazumi');
  assert(!await page.locator('#scheduleASWeek').isVisible());assert(await page.locator('#scheduleSeasonButton').isVisible());
  assert.equal(await page.locator('[data-schedule-day]').count(),8);
  assert(!(await page.locator('#scheduleGrid').innerText()).includes('AS 专属'));
  assert(requests.some(x=>x.source==='as'&&x.week===previous));assert.deepEqual(errors,[]);
  console.log('AS calendar: third source, real ISO weeks, navigation, independent lists, detail credit, mobile layout and source persistence.');
 }finally{await browser.close();server.close()}
})().catch(error=>{console.error(error);server.close();process.exitCode=1});
