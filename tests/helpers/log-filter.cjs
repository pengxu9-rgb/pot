'use strict';
// Test-only evaluator for the documented filter subset used by this patch.
// It consumes the actual configuration, not a second hard-coded alert predicate.
const severity={DEFAULT:0,DEBUG:100,INFO:200,NOTICE:300,WARNING:400,ERROR:500,CRITICAL:600,ALERT:700,EMERGENCY:800};
function promoted(line,resource){const raw=JSON.parse(line),level=raw.severity;delete raw.severity;return {severity:level,resource,jsonPayload:raw};}
function evaluate(filter,entry){
 const tokens=[];let at=0;
 while(at<filter.length){const m=/\s*(>=|=~|=|\(|\)|AND\b|OR\b|"(?:\\.|[^"\\])*"|[A-Za-z0-9_./-]+)\s*/y;m.lastIndex=at;const hit=m.exec(filter);if(!hit)throw Error('unsupported_filter');tokens.push(hit[1]);at=m.lastIndex;}
 let i=0;
 const get=field=>field.split('.').reduce((value,key)=>value?.[key],entry);
 function atom(){if(tokens[i]==='('){i++;const v=or();if(tokens[i++]!==')')throw Error('filter_parenthesis');return v;}
  const field=tokens[i++],op=tokens[i++],token=tokens[i++];let right=token?.startsWith('"')?JSON.parse(token):/^\d+$/.test(token)?Number(token):token,left=get(field);
  if(op==='=')return left===right;
  if(op==='=~')return typeof left==='string'&&new RegExp(right).test(left);
  if(op==='>='){if(field==='severity'){left=typeof left==='number'?left:severity[left];right=severity[right]??right;}return typeof left==='number'&&left>=right;}
  throw Error('filter_operator');
 }
 function and(){let v=atom();while(tokens[i]==='AND'){i++;const b=atom();v=v&&b;}return v;}
 function or(){let v=and();while(tokens[i]==='OR'){i++;const b=and();v=v||b;}return v;}
 const answer=or();if(i!==tokens.length)throw Error('filter_trailing');return answer;
}
module.exports={evaluate,promoted};
