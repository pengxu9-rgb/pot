'use strict';
const fixtures=require('./physicalFixtures.json');
function fixtureFor(cardId){return fixtures.find(fixture=>fixture.card_id===cardId);}
function matchIdentity(cardId,preferences={},desiredUnit){
  const fixture=fixtureFor(cardId);
  if(!fixture)throw new Error('This exact catalog target is outside the five-card local fixture cohort.');
  if((preferences.currency&&preferences.currency!=='HKD')||(preferences.destination&&preferences.destination!=='HK'))
    throw new Error('This fixture supports HKD and ordinary HK delivery only. Update incompatible chat preferences explicitly first.');
  const unit=desiredUnit??fixture.unit;
  if(!unit||typeof unit!=='object'||Array.isArray(unit)||Object.keys(unit).sort().join(',')!=='condition_bucket,grade_company,grade_value'||
    Object.entries(fixture.unit).some(([key,value])=>unit[key]!==value))
    throw new Error('No synthetic offer matches the requested condition and grade for this exact card.');
  if((preferences.grade_company&&preferences.grade_company!==unit.grade_company)||
    (preferences.grade_value!==undefined&&preferences.grade_value!==null&&preferences.grade_value!==''&&String(preferences.grade_value)!==unit.grade_value))
    throw new Error('This offer does not satisfy the chat grading requirement. Update that preference explicitly or choose a matching card.');
  return {...Object.fromEntries(['card_id','language','set_code','collector_number','variant'].map(key=>[key,fixture[key]])),...unit};
}
module.exports={fixtureFor,matchIdentity};
