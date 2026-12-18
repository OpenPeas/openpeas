// The very first script inside the embedded frame (S6b; architecture-people 10.6, 10.7; page-shell.ts puts it into every page).
// It covers two things that response headers and the sandbox cannot: peer-to-peer connections (RTC...) and scripts creating <link> to preconnect to other sites (the hostname can carry what the visitor typed). How:
// 1. Remove RTC... from the window at the start, with no way to get it back. The only way back is to create another frame that runs its own scripts (srcdoc), so:
// 2. Block at the source every entry point that can create frames, links and metas: createElement(NS), createDocument (its root element is created by it), cloneNode, importNode, innerHTML and the like, DOMParser, XSLT, custom elements...; not wait until they are in the page and then delete.
//    Ones written directly in the HTML are renamed by the server when it wraps the page (innerDoc in page-shell.ts).
// 3. Anything that still slips through is deleted the moment it enters the page (MutationObserver).
// The page's own scripts will try to break this (patching RegExp.prototype.test, NodeList.prototype.forEach, Object.prototype.get...), so the rule is:
// once the page's scripts start running, this code **only uses the native methods saved at the start** (taken via un, no prototype lookup at call time), and avoids lookups at call time such as .forEach/.test/.length,
// and does not build objects or arrays on the fly to hand to the browser. Follow this when adding things; people-s6b-browser.test.ts has a set of cases that deliberately try to break it.

/** Kinds of elements that cannot be created */
const TAGS = 'iframe|frame|frameset|object|embed|applet|portal|fencedframe|meta|base|link|form|script'

export const PAGE_GUARD = String.raw`(function(){'use strict';
var W=window,D=document,F=Function.prototype,un=F.bind.bind(F.call),P=Object.defineProperty,GD=Object.getOwnPropertyDescriptor,names=Object.getOwnPropertyNames(W),i,k;
for(i=0;i<names.length;i++)if(/^(webkit|moz)?RTC|^(WebTransport|WebSocket|WebSocketStream|EventSource|Worker|SharedWorker|PaymentRequest|Notification|XSLTProcessor)/.test(names[i]))try{P(W,names[i],{value:undefined,writable:false,configurable:false})}catch(e){}
var E=Element.prototype,N=Node.prototype,DP=Document.prototype,SR=W.ShadowRoot&&ShadowRoot.prototype,IF=HTMLIFrameElement.prototype;
function get(o,k){var d=GD(o,k);return un(d.get)}
function put(o,k,v){if(o&&GD(o,k))P(o,k,{value:v,writable:false,configurable:false})}
function setter(o,k,make){var d=o&&GD(o,k);if(d&&d.set)P(o,k,{get:d.get,set:make(un(d.set)),configurable:false})}
function wrap(o,k,make){var d=o&&GD(o,k);if(d&&typeof d.value==='function')put(o,k,make(un(d.value)))}
function none(){return null}
var exec=un(RegExp.prototype.exec),slice=un(String.prototype.slice),NAME=/^(?:${TAGS})$/i,
TAG=/<(?:[a-z_][\w.-]*:)?(?:${TAGS})(?=[\s\/>])/i,ATTR=/srcdoc|shadowrootmode|http-equiv|speculationrules/i,ON=/ on[a-z]+$/i,PW=/^password$/i,
SEL='iframe,frame,frameset,object,embed,applet,portal,fencedframe,meta[http-equiv],base,link,form,template[shadowrootmode],input[type=password i]',
local=get(E,'localName'),type=get(N,'nodeType'),parent=get(N,'parentNode'),inside=get(HTMLTemplateElement.prototype,'content'),count=get(NodeList.prototype,'length'),
qE=un(E.querySelectorAll),qD=un(DP.querySelectorAll),qF=un(DocumentFragment.prototype.querySelectorAll),is=un(E.matches),rm=un(E.remove),setA=un(E.setAttribute),getA=un(E.getAttribute),make=un(DP.createElement),root=get(DP,'documentElement');
function dirty(s){return exec(TAG,s)!==null||exec(ATTR,s)!==null}
function find(n,q){var t=type(n);return t===1?qE(n,q):t===9?qD(n,q):t===11?qF(n,q):null}
function kill(e){if(local(e)==='input')setA(e,'type','text');else rm(e)}
function scrub(n,deep){var l=find(n,SEL),i,c;if(l===null)return n;for(i=0,c=count(l);i<c;i++)kill(l[i]);if(deep<9){l=find(n,'template');for(i=0,c=count(l);i<c;i++)if(inside)try{scrub(inside(l[i]),deep+1)}catch(e){}}if(type(n)===1&&local(n)==='template')try{if(deep<9)scrub(inside(n),deep+1)}catch(e){}return n}
function ok(e){return type(e)===1&&exec(NAME,local(e))!==null?make(D,'div'):e}
function text(v){v=v===null?'':''+v;return dirty(v)?'':v}
wrap(DP,'createElement',function(f){return function createElement(n,o){n=''+n;return ok(o===undefined?f(this,n):f(this,n,o))}});
wrap(DP,'createElementNS',function(f){return function createElementNS(s,n,o){n=''+n;return ok(o===undefined?f(this,s,n):f(this,s,n,o))}});
wrap(DOMImplementation.prototype,'createDocument',function(f){return function createDocument(s,n,t){var d=f(this,s,n,t===undefined?null:t),r=root(d);if(r!==null&&ok(r)!==r)rm(r);return d}});
wrap(N,'cloneNode',function(f){return function cloneNode(d){return scrub(ok(f(this,!!d)),0)}});
wrap(DP,'importNode',function(f){return function importNode(n,d){return scrub(ok(f(this,n,typeof d==='object'?d:!!d)),0)}});
wrap(DP,'adoptNode',function(f){return function adoptNode(n){return scrub(ok(f(this,n)),0)}});
wrap(Range.prototype,'createContextualFragment',function(f){return function createContextualFragment(s){return scrub(f(this,text(s)),0)}});
wrap(Range.prototype,'cloneContents',function(f){return function cloneContents(){return scrub(f(this),0)}});
wrap(DOMParser.prototype,'parseFromString',function(f){return function parseFromString(s,t){return scrub(f(this,text(s),t),0)}});
['parseHTMLUnsafe','parseHTML'].forEach(function(k){wrap(Document,k,function(f){return function(s,o){return scrub(o===undefined?f(Document,text(s)):f(Document,text(s),o),0)}})});
[E,SR].forEach(function(o){if(!o)return;
setter(o,'innerHTML',function(f){return function(v){f(this,text(v));scrub(this,0)}});
setter(o,'outerHTML',function(f){return function(v){var p=parent(this);f(this,text(v));if(p)scrub(p,0)}});
['setHTMLUnsafe','setHTML'].forEach(function(k){wrap(o,k,function(f){return function(s,x){x===undefined?f(this,text(s)):f(this,text(s),x);scrub(this,0)}})});
wrap(o,'insertAdjacentHTML',function(f){return function insertAdjacentHTML(w,s){var p=parent(this);f(this,w,text(s));scrub(p||this,0)}});
Object.getOwnPropertyNames(o).forEach(function(k){if(/html/i.test(k)&&!/^(get|innerHTML$|outerHTML$|setHTML$|setHTMLUnsafe$|insertAdjacentHTML$)/.test(k)&&typeof(GD(o,k)||{}).value==='function')put(o,k,none)})});
['open','write','writeln','execCommand'].forEach(function(k){put(DP,k,none)});put(W,'open',none);
['srcdoc','src'].forEach(function(k){setter(IF,k,function(){return function(){}})});
if(W.CustomElementRegistry)wrap(CustomElementRegistry.prototype,'define',function(f){return function define(n,c){return f(this,n,c)}});
setter(HTMLInputElement.prototype,'type',function(f){return function(v){v=''+v;f(this,exec(PW,v)!==null?'text':v)}});
var MR=MutationRecord.prototype,kind=get(MR,'type'),at=get(MR,'target'),added=get(MR,'addedNodes'),MO=MutationObserver,see=un(MO.prototype.observe),
OPT=Object.freeze(Object.assign(Object.create(null),{childList:true,subtree:true,attributes:true,attributeFilter:Object.freeze(['type','http-equiv','srcdoc','shadowrootmode','rel'])}));
function look(n){if(type(n)!==1)return;if(is(n,SEL))kill(n);scrub(n,0)}
function heard(l){for(var i=0,j,c,a;i<l.length;i++){if(kind(l[i])==='attributes'){look(at(l[i]));continue}a=added(l[i]);for(j=0,c=count(a);j<c;j++)look(a[j])}}
function watch(r){see(new MO(heard),r,OPT)}
watch(D);
wrap(E,'attachShadow',function(f){return function attachShadow(i){var r=f(this,i);watch(r);return r}});
if(W.trustedTypes)try{W.trustedTypes.createPolicy('default',{createHTML:function(s){return dirty(s)?'':s},createScript:function(s,t,k){return exec(ON,''+k)!==null?s:null},createScriptURL:none})}catch(e){}
var target=get(Event.prototype,'target'),stop=un(Event.prototype.preventDefault),closest=un(E.closest),byId=un(DP.getElementById),into=un(E.scrollIntoView),SMOOTH=Object.freeze(Object.assign(Object.create(null),{behavior:'smooth'}));
D.addEventListener('click',function(e){var a=target(e),h;if(!a||type(a)!==1)return;a=closest(a,'a,area');if(a===null)return;stop(e);h=getA(a,'href');if(h===null)h=getA(a,'xlink:href');if(h!==null&&h[0]==='#'){a=byId(D,slice(h,1));if(a!==null)into(a,SMOOTH)}},true);
D.addEventListener('submit',function(e){stop(e)},true);
if(D.currentScript)D.currentScript.remove()
})()`

const STATIC_TAGS = /<(\/?)(iframe|frame|frameset|object|embed|applet|portal|fencedframe|base|link|form)(?=[\s/>])/gi
const STATIC_ATTRS = /(srcdoc|shadowrootmode|http-equiv|speculationrules)/gi
/**
 * Frames, links, declarative shadow DOM and http-equiv written directly in the HTML: the server renames them when wrapping, so the browser treats them as unknown tags.
 * These names can only be written as they are in HTML (no encoding is understood), so the rename is clean; the pre-publish check does not let them through anyway, this is the second line
 */
export const defuse = (html: string): string => html.replace(STATIC_TAGS, '<$1x-$2').replace(STATIC_ATTRS, 'x-$1')
