"use strict";
// Entirely synthetic protocol data. No merchant catalog response is retained.
const card={card_id:'ja:SV4A:349/190:holo',name:'Charizard ex',language:'ja',set_code:'SV4A',collector_number:'349/190'};
const now=Date.parse('2026-11-01T12:00:00Z');
function product({id='1',shop='1',number='349/190',language='Japanese',currency='USD',amount=10000,available=true,description='',cert=null}={}){
 const title=`Synthetic ${language} Charizard ex SV4a ${number} PSA 10`;
 return{id:'gid://shopify/p/synthetic'+id,title,description:{plain:description},media:[{type:'image',url:`https://cdn.shopify.com/s/files/1/0001/files/synthetic-${id}-front.png?v=1`}],variants:[{id:'gid://shopify/ProductVariant/'+id,title,url:`https://synthetic-cards.example.org/products/card-${id}?variant=${id}&_gsid=synthetic`,price:{amount,currency},availability:{available},seller:{id:'gid://shopify/Shop/'+shop,name:'Synthetic seller '+shop,url:'https://synthetic-cards.example.org',domain:'synthetic.myshopify.com'},options:cert?[{name:'Certifcate Number',label:cert}]:[],
  // The link as Shopify sends it: its tracking on it, and native_checkout false on every listing seen.
  checkout_url:`https://synthetic-cards.example.org/cart/${id}:1?_gsid=synthetic&utm_source=shopify&utm_medium=catalog`,eligible:{native_checkout:false},requires:{selling_plan:false,components:false},media:[{type:"image",url:`https://cdn.shopify.com/s/files/1/0001/files/synthetic-${id}-front.png?v=1`}]}]};
}
function response(products=[product()]){return {result:{structuredContent:{products,messages:[]}}};}
module.exports={card,now,product,response};
