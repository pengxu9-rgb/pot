'use strict';
// Navigation is a read-only projection, never a document for recovery or writes.
function chatSummary(value,id){
  if(!value)return null;
  if(value.id!==id||typeof value.title!=='string'||!Number.isFinite(value.updatedAt)||
    !Number.isFinite(value.expiresAt)||!Array.isArray(value.messages)){
    throw Object.assign(new Error('state_unavailable'),{code:'state_unavailable'});
  }
  return {id,title:value.title,updatedAt:value.updatedAt,expiresAt:value.expiresAt,hasMessages:value.messages.length>0};
}
function unavailableChatSummary(id){
  return {id,title:'Temporarily unavailable',updatedAt:0,expiresAt:0,unavailable:true};
}
module.exports={chatSummary,unavailableChatSummary};
