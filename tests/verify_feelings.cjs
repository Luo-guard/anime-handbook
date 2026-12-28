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
data[1].value=null;
assert.deepEqual([...values(data,"trend")],[null,null,null,null]);
const manual = rows(anime,[{...rec("0:1","当时很喜欢"),rating:9.25},rec("0:1","5")],0);
assert.equal(manual[0].value,9.25);
assert.match(manual[0].history[0],/9.25/);
console.log("Episode feelings: history, gaps, aliases, SP, independent watch state and aggregates passed.");
