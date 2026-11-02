"use strict";
// Existing non-Shopify hook tests retain their original I/O surface. Enabled
// Shopify behavior is exercised separately with the actual hook implementation.
const inert={research:null,released:null,pending:false,error:'',notice:'',running:{current:false},reset(){},release(){},async check(){},detail(){}};
module.exports={__esModule:true,default:({enabled})=>{if(enabled)throw Error('Use the actual Shopify hook harness for enabled coverage');return inert;}};
