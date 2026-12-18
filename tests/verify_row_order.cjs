const assert = require("node:assert/strict");
const {chromium} = require("C:/Users/han/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright");
const {isolatedServer} = require("./isolated_server.cjs");

(async () => {
  const url = await isolatedServer();
  if (!url) return;
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({viewport:{width:1280,height:900},hasTouch:true});
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.goto(url);
    await page.waitForFunction(() => scheduleState.initialized);
    await page.click("#settingsButton");
    async function drag(selector, cancel = false, touch = false) {
      const grips = page.locator(selector + " .order-grip");
      const labels = () => grips.evaluateAll(nodes => nodes.map(node => node.getAttribute("aria-label")));
      await grips.first().waitFor();
      const before = await labels();
      const target = Math.min(2, before.length - 1);
      assert(target > 0, selector);
      await grips.nth(1).evaluate(node => node.scrollIntoView({block:"center",behavior:"instant"}));
      await page.waitForTimeout(200);
      const a = await grips.first().boundingBox(), b = await grips.nth(target).boundingBox();
      const x = a.x + 15, y = a.y + 15, end = b.y + 23;
      if (touch) {
        const client = await page.context().newCDPSession(page);
        for (const [type, pos] of [["touchStart",y],["touchMove",end],["touchEnd",null]]) {
          await client.send("Input.dispatchTouchEvent",{type,touchPoints:pos ? [{x,y:pos}] : []});
        }
        await client.detach();
      } else {
        await page.mouse.move(x,y);
        await page.mouse.down();
        await page.mouse.move(x,end,{steps:6});
        if (cancel) await page.keyboard.press("Escape");
        await page.mouse.up();
      }
      if (!cancel) before.splice(target,0,before.shift());
      assert.deepEqual(await labels(),before,selector);
      assert(await grips.first().isVisible());
      console.log(selector, cancel ? "cancel" : touch ? "touch" : "drag");
    }
    await drag("#sidebarSettingsList",true);
    await drag("#sidebarSettingsList");
    for (const [tab, list] of [["collection","#builtinCollectionOrderList"],["detail","#episodeGestureActions"],["detail","#detailLinkList"],["schedule","#scheduleDetailLinkList"]]) {
      await page.click('[data-settings-tab="'+tab+'"]');
      await drag(list,false,tab==="collection");
    }
    for (const id of ["#scheduleSortingSettings","#scheduleSortOptions"]) {
      if (id === "#scheduleSortOptions") await page.evaluate(() => {
        document.querySelector("#settingsModal").close();
        document.querySelector("#scheduleFilterModal").showModal();
        renderScheduleSorting("#scheduleSortOptions");
      });
      await page.selectOption(id+" [data-group-mode]","status");
      await drag(id);
      assert(await page.evaluate(id => JSON.stringify(readScheduleSorting(id).schedule_grouping.status_order) ===
        JSON.stringify([...document.querySelectorAll(id+" [data-sort-row]")].map(row=>row.dataset.sortRow)),id));
    }
    assert.deepEqual(errors,[]);
  } finally { await browser.close(); }
})();
