// Test the exact HTML served by the desktop, with disposable mobile API responses.
const {chromium}=require("playwright");
const {execFileSync}=require("node:child_process");
const assert=require("node:assert/strict");
const pages=JSON.parse(execFileSync(process.env.PYTHON||"python",["-X","utf8","-c",
  "import json;from handbook.mobile_gallery import PAGE,VIDEO_PAGE;print(json.dumps([PAGE,VIDEO_PAGE]))"],{encoding:"utf8"}));
(async()=>{
  const browser=await chromium.launch();
  try {
    for (const [index,html] of pages.entries()){
      const page=await browser.newPage({viewport:{width:390,height:800}});
      const errors=[];
      page.on("pageerror",err=>errors.push(err.message));
      page.setDefaultTimeout(3500);
      const route=index?"videos":"groups";
      const item=index?".card":".cell";
      const group=index?{title:"测试",count:1,cover:"cover",episodes:[{file_id:1,label:"第一集",bytes:100}]}:
        {name:"测试",count:1,images:[{relative:"test.png",name:"test.png"}]};
      let calls=0;
      await page.route("**/*",r=>{
        if(r.request().isNavigationRequest())return r.fulfill({contentType:"text/html; charset=utf-8",body:html});
        if(!r.request().url().endsWith("/pair/api/"+route))return r.abort();
        calls++;
        if(calls===2)return r.fulfill({status:503,json:{ok:false,message:"暂不可用"}});
        return r.fulfill({json:{ok:true,groups:[group],total:1}});
      });
      await page.goto("http://computer.test/pair/"+(index?"v":""));
      await page.locator(item).waitFor();
      await page.locator("header button").click();
      await page.getByText(/暂不可用/).waitFor();
      await page.locator("header button").click();
      await page.waitForFunction(()=>document.querySelector("#summary").textContent.includes("1 "));
      assert.equal(calls,3);
      assert.equal(await page.locator(item).count(),1);
      await page.locator(index?".card":".cell img").click({force:true});
      await page.locator(index?"#sheet.open":"#viewer.open").waitFor();
      assert.deepEqual(errors,[]);
      await page.close();
      console.log(route+" initial load, HTTP error, retry without duplicates and detail passed");
    }
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
