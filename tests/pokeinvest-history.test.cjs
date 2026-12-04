const test = require("node:test");
const assert = require("node:assert/strict");
const {reference,_reset} = require("../src/lib/pokemon/pokeinvestServer.cjs");
const {weeklyMedians,historyGradeValid} = require("../src/lib/pokemon/pokeinvestHistory.cjs");

const date = Date.parse("2026-12-04T10:00:00Z");
const root = "en:BASE5:021/082:";
const entries = ["normal","normal_1st_edition"].map(variant=>({card_id:root+variant, variant}));
function detail(index=0) {
  return {card:{...entries[index],name:"Dark Charizard",language:"en",set_code:"BASE5",collector_number:"021/082"},
    set:{name:"Team Rocket"},variants_at_number:entries};
}
function point(day,price,count=6) { return {date:day,price_usd:price,sales:count,window_days:90,basis:"median"}; }
const source = [
  {id:"pi_48959",name:"Dark Charizard #21",set:"Team Rocket",page_url:"https://www.pokeinvest.io/card/team-rocket/dark-charizard-21"},
  {id:"pi_48961",name:"Dark Charizard [1st Edition] #21",set:"Team Rocket",page_url:"https://www.pokeinvest.io/card/team-rocket/dark-charizard-1st-edition-21"},
  {id:"pi_14",name:"Dark Charizard [1st Edition] #4",set:"Team Rocket"},
];
function session({candidates=source, mutate=x=>x, status=200}={}) {
  const calls=[];
  return {calls, request:(params={})=>reference(detail().card,{detail:detail(),readCard:async id=>{
    assert.equal(id,entries[1].card_id); return detail(1);
  },clock:()=>date,env:{POKEINVEST_API_KEY:"test-key-placeholder"},fetchImpl:async(url,options)=>{
    const parsed=new URL(url);calls.push(parsed.pathname+"?"+parsed.searchParams.toString());
    if(parsed.pathname==="/api/search"){
      assert.equal(options.headers["X-API-Key"],undefined);
      return Response.json({cards:candidates});
    }
    assert.equal(options.headers["X-API-Key"],"test-key-placeholder");
    const item=source.find(c=>c.id===parsed.pathname.split("/").pop());
    const grade=parsed.searchParams.get("grade");
    const data={currency:"USD",pokeinvest_id:item?.id,name:item?.name,set_name:"Pokemon Team Rocket",
      grades:{[grade]:[point("2026-10-01",20),point("2026-10-08",22)]}};
    return Response.json(mutate(data),{status});
  },...params})};
}

test("an unqualified English Dark Charizard #21 offers two explicit history editions before any network read",async()=>{
  _reset();const h=session(), r=await h.request();
  assert.equal(r.reason,"edition_not_stated");assert.deepEqual(r.edition_choices,["first","unlimited"]);assert.deepEqual(h.calls,[]);
  await assert.rejects(h.request({edition:"shadowless"}),/invalid_commerce_request/);
  await assert.rejects(h.request({edition:"first",historyGrade:"PSA 10 & BGS 10"}),/invalid_commerce_request/);
  assert.equal(h.calls.length,0);
});

test("history binds the selected edition, collector number, provider ID, date and grade; caches distinct cohorts",async()=>{
  _reset();const h=session();
  for(const [edition,id,grade] of [["first","pi_48961","PSA 9"],["unlimited","pi_48959","PSA 9"],["unlimited","pi_48959","Ungraded"]]){
    const r=await h.request({edition,historyGrade:grade});assert.equal(r.edition,edition);assert.equal(r.pokeinvest.id,id);
    assert.ok(r.pokeinvest.page_url);assert.equal(r.history.grade,grade);assert.equal(r.history.points[1].price_minor,2200);
    const expectedGrade = grade === "Ungraded" ? "RAW" : grade;
    assert.equal(h.calls.at(-1),`/api/price-history/${id}?grade=${encodeURIComponent(expectedGrade).replace("%20","+")}`);
  }
  const length=h.calls.length;await h.request({edition:"first",historyGrade:"PSA 9"});assert.equal(h.calls.length,length);
  _reset();const wrong=session({mutate:d=>({...d,name:"Dark Charizard [1st Edition] #4"})});
  assert.equal((await wrong.request({edition:"first",historyGrade:"PSA 9"})).history,undefined);
  _reset();const changed=session({candidates:[{...source[0],id:"pi_12345"}]});
  assert.equal((await changed.request({edition:"unlimited",historyGrade:"Ungraded"})).status,"no_match");
  assert.ok(changed.calls.every(path=>path.startsWith("/api/search")));
});

test("the default Ungraded chart accepts only the provider RAW group for each edition",async()=>{
  _reset();
  const h=session({mutate:d=>({...d,grades:{RAW:[point("2026-10-01",18)],"PSA 10":[point("2026-10-01",99)]}})});
  for(const edition of ["unlimited","first"]){
    const result=await h.request({edition,historyGrade:"Ungraded"});
    assert.match(h.calls.at(-1),/\?grade=RAW$/);
    assert.equal(result.history.grade,"Ungraded");
    assert.deepEqual(result.history.points.map(p=>p.price_minor),[1800]);
  }
});

test("only actual supported grade/date medians are charted; conflicting same-day records and estimates are withheld",()=>{
  const groups={"PSA 9":[point("2026-01-10",111),point("2026-01-03",100),point("2026-02-31",20),
    point("2026-01-10",150),point("2026-01-20",220,4),{...point("2026-01-22",50),window_days:365},
    {...point("2026-01-25",55),basis:"estimated"},point("2027-01-01",99)],"PSA 10":[point("2026-01-03",900)]};
  assert.deepEqual(weeklyMedians({grades:groups,currency:"USD"},"PSA 9",date),[{date:"2026-01-03",price_minor:10000,sales:6,window_days:90}]);
  assert.deepEqual(weeklyMedians({grades:groups,currency:"USD"},"Ungraded",date),[]);
  assert.equal(weeklyMedians({grades:groups,currency:"JPY"},"PSA 9",date),null);
  assert.equal(weeklyMedians({grades:{"PSA 9":[],"psa 9":[]},currency:"USD"},"PSA 9",date),null);
  assert.equal(historyGradeValid("PSA 9.5"),true);assert.equal(historyGradeValid("PSA 10.5"),false);
});

test("provider and related catalog errors do not generate points, cache incorrect identities or cross editions",async()=>{
  _reset();const h=session({status:429});
  await assert.rejects(h.request({edition:"first",historyGrade:"PSA 9"}),/pokeinvest_rate_limited/);
  const wrong=detail(1);wrong.card.name="Dark Blastoise";
  await assert.rejects(h.request({edition:"first",historyGrade:"PSA 9",readCard:async()=>wrong}),/catalog_record_unavailable/);
  const retry=await session().request({edition:"first",historyGrade:"PSA 9"});
  assert.equal(retry.status,"matched");
});
