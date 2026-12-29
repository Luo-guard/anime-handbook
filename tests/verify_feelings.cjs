const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const window = {};
vm.runInNewContext(fs.readFileSync("static/modules/feelings.js","utf8"), {
  window, document:{getElementById:()=>null,addEventListener(){}},
  episodeStorageKey:key=>key==="bgm:42"?"0:2":key, storedEpisodeName:()=>""
});
const {score,rows,values}=window.feelings;
for(const [text,n] of [["9.5 分",9.5],["8/10",8],["★★★★☆",8],["神回",10],["第8集",null],
  ["",null],["11",null],["0",null],["精彩但有些拖沓",null]])assert.equal(score(text),n);
const anime={id:1,watched_episodes:["0:1"],episodes:[
  {key:"0:1"},{key:"bgm:42"},{key:"0:3"},{key:"0:4"},{type:1,key:"1:1"}
]};
const rec=(ep,content,kind="episode_rating")=>({episodes:[ep],content,kinds:[kind]});
const data=rows(anime,[rec("0:1","不错"),rec("0:2","评价","episode_review"),
  rec("0:2","不打分"),rec("bgm:42","9"),rec("0:2","4"),rec("0:3","6"),rec("1:1","10")],0);
assert.equal(data[1].watched,false);
assert.equal(data[1].notes[0],"评价");
assert.deepEqual([...values(data,"raw")],[6,9,6,null]);
assert.deepEqual([...values(data,"trend")],[null,null,7,null]);
assert.deepEqual([...values(data,"avg")],[6,7.5,7,null]);
assert.deepEqual([...values(data,"trend",2)],[null,7.5,7.5,null]);
const run=[8,6,4,null,5,8,10,6].map(value=>({value}));
assert.deepEqual([...values(run,"trend",2)],[null,7,5,null,null,6.5,9,8]);
assert.deepEqual([...values(run,"trend",4)],[null,null,null,null,null,null,null,7.25]);
assert.deepEqual([...values(run,"overlay",4)],run.map(x=>x.value));
data[1].value=null;
assert.deepEqual([...values(data,"trend")],[null,null,null,null]);
const manual = rows(anime,[{...rec("0:1","当时很喜欢"),rating:9.25},rec("0:1","5")],0);
assert.equal(manual[0].value,9.25);
assert.match(manual[0].history[0],/9.25/);
console.log("Episode feelings: history, gaps, aliases, SP, independent watch state and aggregates passed.");

const {watchIndex,orderedRows}=window.feelings;
const stamps=watchIndex(anime,{"bgm:42":"2026-01-01","0:2":"2026-01-05","main:1":"2026-01-02","0:3":"bad"});
const watchedRows=rows(anime,[rec("0:2","8 分")],0,stamps);
assert.deepEqual([...orderedRows(watchedRows,"all","recent")].map(r=>r.i),[1,0,2,3]);
assert.deepEqual([...orderedRows(watchedRows,"all","earliest")].map(r=>r.i),[0,1,2,3]);
assert.deepEqual([...orderedRows(watchedRows,"missing","recent")].map(r=>r.i),[0]);
assert.deepEqual([...watchedRows].map(r=>r.i),[0,1,2,3]);
console.log("Watch order: aliases, missing timestamps, filtering and independent curve order passed.");
