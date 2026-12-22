"use strict";
const $=(s,e=document)=>e.querySelector(s),$$=(s,e=document)=>[...e.querySelectorAll(s)];
const esc=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const norm=s=>String(s||"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase();
const sp=(s,re=/;/)=>String(s||"").split(re).map(x=>x.trim()).filter(Boolean);
const money=n=>n.toLocaleString("pt-BR",{style:"currency",currency:"BRL"});
const today=()=>new Date().toISOString().slice(0,10);
const workKey=b=>norm([b.tipo||"livro",b.title,b.tipo==="revista"?[b.number,b.volume,b.month,b.pubDate].join("/"):b.authors].join("|"));
const same=b=>workKey(b)+(b.tipo==="revista"?"":"|"+edKey(b.edition));
/* filtros: [chave, rótulo, função que extrai os valores de cada item] */
const FAC=[["shelf","Prateleira",b=>[b.shelf]],["author","Autor",b=>sp(b.authors).map(x=>nice(x))],["translator","Tradutor",b=>sp(b.translators)],
["contrib","Comentarista / articulista / ilustrador",b=>[...sp(b.editors),...sp(b.illustrators)]],["publisher","Editora",b=>[b.publisher]],["year","Ano de publicação",b=>[yr(b)]],["collection","Coleção",b=>[b.collection]],
["category","Categoria",b=>sp(b.categories)],["tag","Etiqueta",b=>[...new Set([...(b.tags||[]),...(b.ctags||[])])]],["person","Pessoa (qualquer função)",b=>[...sp(b.authors),...sp(b.editors),...sp(b.translators),...sp(b.illustrators),...sp(b.contrib)].map(x=>nice(x))],["colab","Colaboradores",b=>sp(b.contrib).map(x=>nice(x))],["format","Formato",b=>[b.format]],["language","Idioma",b=>[b.language]],
["rstatus","Status de leitura",b=>[status(b)],1],["loan","Emprestei / Peguei emprestado",b=>[...(b.loans||[]).map(x=>x.dir||"Emprestei"),...(isBorr(b)?["Emprestado a mim"]:[])],1],["acq","Comprei / Presenteado",b=>(b.purchases||[]).map(x=>x.kind||(x.gift?"Presenteado":"Comprei")),1],["sale","Vendido / Doado",b=>(b.sales||[]).map(x=>x.kind||"Vendido"),1],
["rated","Avaliado / Revisado",b=>[b.rating>0?"Avaliado":"Não avaliado",b.review?"Revisado (com resenha)":"Sem resenha"],1],["cond","Condição",b=>(b.purchases||[]).map(x=>x.state),1],["signed","Autografado / Não assinado",b=>[b.signed?"Autografado":"Não assinado"],1],["cited","Citado em outros livros",b=>[isCited(b)?"Citado":"Não citado"],1],["ncopies","Várias cópias",b=>[(+b.copies||1)>1||copiesOf(b).length?"Várias cópias":"Uma cópia"],1]];
let db,books=[],goals=[],catalog=[],view="inicio",mode="grade",shelfMode="estante",impMode="add",impDest="books",F={q:"",tipo:"",status:"",sort:"title",hits:null};
FAC.forEach(([k])=>F[k]="");
let cur=null,stack=[],IDX={isbn:new Map(),cat:new Map(),key:new Map()};

/* ---------- Banco de dados (Supabase) ----------
   Cada tabela (books, catalog, goals) guarda: id, user_id (dono) e data (o item em JSON).
   As regras de segurança (RLS) em supabase.sql garantem que só o dono enxerga e altera os dados. */
const CFG=window.ACERVO_CONFIG||{};
let sb=null,user=null,admin=false,selMode=false,autores=[],precos=[];const sel=new Set();
const LC=Object.assign({ar:"2/3",w:84,fit:"cover",f:["category","pages","year","shelf","format","tags","price","bdate"]},(()=>{try{return JSON.parse(localStorage.getItem("lc"))||{}}catch{return{}}})());
const TABLES=["books","catalog","goals"],PAGE=1000;
const must=r=>{if(r.error)throw r.error;return r.data};
const strip=o=>{const {id,...d}=o;return d};
const store=n=>({
  async getAll(){const out=[];for(let i=0;;){const d=must(await sb.from(n).select("id,data").order("id").range(i,i+PAGE-1));
    if(!d.length)break;d.forEach(r=>out.push({...r.data,id:r.id}));i+=d.length}return out},
  async add(o){return must(await sb.from(n).insert({data:strip(o)}).select("id").single()).id},
  /* o Postgres devolve os ids na mesma ordem em que as linhas foram inseridas */
  async addMany(a){const ids=[];for(let i=0;i<a.length;i+=200)must(await sb.from(n).insert(a.slice(i,i+200).map(o=>({data:strip(o)}))).select("id")).forEach(r=>ids.push(r.id));return ids},
  async put(o){if(o.id==null)return this.add(o);must(await sb.from(n).update({data:strip(o),updated_at:new Date().toISOString()}).eq("id",o.id));return o.id},
  async putMany(a){for(let i=0;i<a.length;i+=200)must(await sb.from(n).upsert(a.slice(i,i+200).map(o=>({id:o.id,data:strip(o),updated_at:new Date().toISOString()})),{onConflict:"id"}))},
  async delete(id){must(await sb.from(n).delete().eq("id",id))},
  async clear(){must(await sb.from(n).delete().gt("id",0))},
  async delMany(a){for(let i=0;i<a.length;i+=200)must(await sb.from(n).delete().in("id",a.slice(i,i+200)))}
});
const st=n=>store(n);
const rq=r=>Promise.resolve(r);
/* capas enviadas pelo usuário vão para o Storage (bucket "capas"); no banco fica só o endereço */
async function uploadCover(uri){
  const blob=await(await fetch(uri)).blob(),ext=blob.type.includes("png")?"png":"jpg",path=`${user.id}/${crypto.randomUUID()}.${ext}`;
  const r=await sb.storage.from("capas").upload(path,blob,{contentType:blob.type||"image/jpeg",cacheControl:"31536000"});
  if(r.error)throw r.error;return sb.storage.from("capas").getPublicUrl(path).data.publicUrl}
async function uploadCovers(items){
  const todo=items.filter(b=>String(b.cover||"").startsWith("data:")),total=todo.length;let done=0,fail=0;
  const work=async()=>{for(let b;(b=todo.shift());){try{b.cover=await uploadCover(b.cover)}catch{b.cover="";fail++}
    done++;if(total>3&&(done%5===0||done===total))toast(`Enviando capas… ${done}/${total}`)}};
  await Promise.all([work(),work(),work(),work()]);
  if(fail)toast(`${fail} capa(s) não puderam ser enviadas`)}
const load=async()=>{try{[books,goals,catalog,admin,autores,precos]=await Promise.all([user?st("books").getAll():[],user?st("goals").getAll():[],st("catalog").getAll(),user?sb.from("admins").select("user_id").eq("user_id",user.id).then(r=>!r.error&&r.data.length>0):false,st("autores").getAll().catch(()=>[]),st("precos").getAll().catch(()=>[])])}
  catch(e){return toast("Não consegui carregar os dados: "+(e.message||e))}overlay();reindex();render()};

/* ---------- Regras ---------- */
const RS=["Não lido","Lendo","Lido","Pausado","Desisti"];
const status=b=>RS.includes(b.readState)?b.readState:b.end?"Lido":b.pagesRead>0?"Lendo":"Não lido";
const prog=b=>status(b)==="Lido"?100:b.pages&&b.pagesRead?Math.min(100,Math.round(b.pagesRead/b.pages*100)):0;
const spent=b=>(b.purchases||[]).reduce((s,x)=>s+(x.kind==="Presenteado"||x.gift?0:(Number(x.price)||0)),0)||Number(b.boughtPrice)||0;
const tally=a=>{const m=new Map();a.forEach(x=>m.set(x,(m.get(x)||0)+1));return new Map([...m].sort((x,y)=>String(x[0]).localeCompare(String(y[0]),"pt-BR")))};
const isBorr=b=>!!b.borrowFrom;
const isGone=b=>!b.wish&&(((b.sales||[]).length>=Math.max(1,+b.copies||1))||!!(b.sold&&!(b.sales||[]).length));
const own=()=>books.filter(b=>!b.wish&&!isGone(b)&&!isBorr(b));
const shelves=()=>tally(own().map(b=>b.shelf).filter(Boolean));
const tagsMap=()=>tally(own().flatMap(b=>b.tags||[]));
const pool=()=>view==="explorar"?catalog:books.filter(b=>!!b.wish===(view==="desejos")&&!isGone(b)&&!isBorr(b));
const digits=s=>String(s||"").replace(/\D/g,"");
const yr=b=>{const m=String(b&&b.pubDate||"").match(/(\d{4})/);return m?m[1]:""};
const normDate=s=>{s=String(s||"").trim();let m=s.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})$/);if(m)return `${m[3]}-${m[2].padStart(2,"0")}-${m[1].padStart(2,"0")}`;m=s.match(/^(\d{1,2})[\/.-](\d{4})$/);if(m)return `${m[2]}-${m[1].padStart(2,"0")}`;m=s.match(/^(\d{4})[\/.-](\d{1,2})(?:[\/.-](\d{1,2}))?$/);if(m)return m[1]+"-"+m[2].padStart(2,"0")+(m[3]?"-"+m[3].padStart(2,"0"):"");return s};
const fmtPub=s=>{const m=String(s||"").match(/^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?$/);return m?[m[3],m[2],m[1]].filter(Boolean).join("/"):(s||"")};
const edKey=e=>{const m=String(e||"").match(/\d+/);if(m)return m[0];const w=norm(e).trim().split(/\s+/)[0];return {primeira:"1",segunda:"2",terceira:"3",quarta:"4",quinta:"5",sexta:"6"}[w]||w||"1"};
/* índice para achar rápido se um item do catálogo já está no acervo */
const reindex=()=>{IDX={isbn:new Map(),cat:new Map(),key:new Map()};
  books.forEach(b=>{if(b.catId!=null)IDX.cat.set(b.catId,b);const i=digits(b.isbn);if(i)IDX.isbn.set(i,b);IDX.key.set(same(b),b)})};
const ownedOf=c=>{const o=IDX.cat.get(c.id)||(c.isbn&&IDX.isbn.get(digits(c.isbn)))||IDX.key.get(same(c));return o&&!isGone(o)&&!isBorr(o)?o:null};
function filtered(skipSt){
  const q=F.hits?"":norm(F.q),src=pool().filter(b=>!F.hits||F.hits.includes(b.id));
  const l=src.filter(b=>(!F.tipo||(b.tipo||"livro")===F.tipo)&&(!F.status||skipSt||view==="explorar"||status(b)===F.status)
    &&(!F.launch||isLaunch(b))&&FAC.every(([k,,g])=>!F[k]||(F[k]==="__vazio__"?!g(b).filter(Boolean).length:g(b).includes(F[k])))
    &&(!q||norm([b.title,b.subtitle,b.authors,b.translators,b.editors,b.contrib,b.originalTitle,b.isbn,b.shelf,b.publisher,b.categories,b.collection,b.note,b.issn,b.theme,b.number,[...(b.tags||[]),...(b.ctags||[])].join(" "),(b.contents||[]).map(x=>x.title).join(" ")].join(" ")).includes(q)));
  const [kf,dr]=SK[F.sort]||SK.added;
  return l.sort((a,b)=>{const x=kf(a),y=kf(b);return ((x<y?-1:x>y?1:0)*dr)||((+b.id||0)-(+a.id||0))})}

/* ---------- Referências bibliográficas (ABNT simplificada) ---------- */
const auth=b=>{const a=sp(b.authors),f=x=>{const i=x.indexOf(",");return i<0?x:x.slice(0,i).toUpperCase()+x.slice(i)};return a.length>3?f(a[0])+" et al.":a.map(f).join("; ")};
function cite(b,h){const E=x=>h?esc(x):x,A=auth(b),rev=b.tipo==="revista";
  const T=(h?`<b>${esc(b.title)}</b>`:b.title)+(b.subtitle?": "+E(b.subtitle):"");
  const ed=!rev&&b.edition?b.edition+(/ed/i.test(b.edition)?"":" ed."):"";
  const pub=[b.city&&b.city+":",b.publisher].filter(Boolean).join(" ");
  const end=rev?[b.volume&&"v. "+b.volume,b.number&&"n. "+b.number,[b.month,yr(b)].filter(Boolean).join(" ")].filter(Boolean).join(", "):yr(b);
  const tail=[pub,end].filter(Boolean).join(", ");
  return [A&&E(A)+".",T+".",ed&&E(ed)+".",tail&&E(tail)+"."].filter(Boolean).join(" ")}
const refObj=r=>{if(!r.k)return null;const [s,i]=r.k.split(":");return (s==="b"?books:catalog).find(x=>x.id===+i)};
const refText=(r,h)=>{if(r.t)return h?esc(r.t):r.t;const x=refObj(r);return x?cite(x,h):(h?"<i>(item removido)</i>":"(item removido)")};
const sortRefs=a=>a.sort((x,y)=>norm(refText(x)).localeCompare(norm(refText(y)),"pt-BR"));
const copy=t=>(navigator.clipboard?navigator.clipboard.writeText(t).then(()=>toast("Bibliografia copiada")):Promise.reject()).catch(()=>prompt("Copie o texto abaixo:",t));
const openRef=k=>{const [s,i]=k.split(":");if(!(s==="b"?books:catalog).some(x=>x.id===+i))return toast("Item não encontrado");showItem(s,+i)};

/* ---------- Telas ---------- */
const cover=b=>b.cover?`<img loading="lazy" referrerpolicy="no-referrer" src="${esc(b.cover)}" alt="${esc(b.title)}" onerror="this.replaceWith(Object.assign(document.createElement('div'),{className:'nocover',textContent:this.alt}))">`:`<div class="nocover">${esc(b.title)}</div>`;
const label=b=>b.tipo==="revista"?`${b.title}${b.number?" nº "+b.number:""}${b.pubDate?" ("+yr(b)+")":""}`:b.title;
const sub=b=>b.tipo==="revista"?[b.number&&"Nº "+b.number,b.volume&&"Vol. "+b.volume,[b.month,yr(b)].filter(Boolean).join("/"),b.periodicity].filter(Boolean).join(" · "):b.authors;
const badge=b=>{if(view!=="explorar")return"";const o=ownedOf(b),LN=isLaunch(b)?'<span class="chip on lan">Lançamento</span> ':"";return LN+(o?`<span class="chip on">${o.wish?"Na lista de desejo":"No acervo"}</span>`:"")};
const mark=b=>{const x=view==="livros"&&!b.wish&&b.tipo!=="revista"?status(b):"";return x&&x!=="Não lido"?`<span class="cb ${x==="Lido"?"ok":""}">${x}</span>`:""};
const gcard=b=>`<article class="card" data-id="${b.id}"><div class="cw">${cover(b)}${mark(b)}</div><h3>${esc(label(b))}</h3>${badge(b)}</article>`;
const card=b=>mode!=="grade"?rowHtml(b):mode==="grade"
  ?`<article class="card" data-id="${b.id}"><div class="cw">${cover(b)}${mark(b)}</div><h3>${esc(label(b))}</h3>${badge(b)}</article>`
  :`<article class="row" data-id="${b.id}"><div class="cv">${cover(b)}</div><div><h3>${esc(b.title)}</h3><p class="m">${esc(sub(b))}</p>
    ${b.rating?`<span class="stars">${"★".repeat(b.rating)}${"☆".repeat(5-b.rating)}</span>`:""}
    ${view==="explorar"?"":`<div class="bar"><i style="width:${prog(b)}%"></i></div>`}
    <p class="m">${b.tipo==="revista"?"Revista · ":""}${view==="explorar"?"":status(b)}${b.pages?" · "+b.pages+" p.":""}${b.publisher?" · "+esc(b.publisher):""}${yr(b)?" · "+yr(b):""}${b.shelf?" · "+esc(b.shelf):""}</p>
    <p>${badge(b)}${(b.tags||[]).map(t=>`<span class="chip">${esc(t)}</span>`).join("")}</p></div></article>`;

function render(){chrome();renderSide();
  const bk=own().filter(b=>b.tipo!=="revista").length;
  const rv=own().length-bk;$("#total").textContent=!user?"":`${bk} ${bk===1?"livro":"livros"} · ${rv} ${rv===1?"revista":"revistas"}`;
  $$("#tabs button").forEach(b=>b.classList.toggle("on",b.dataset.v===view));
  const list=["livros","desejos","explorar"].includes(view);
  $("#tools").hidden=!list;$("#exp").hidden=view!=="explorar";
  const P=pool();
  $("#facets").innerHTML=(()=>{const GR=[["Pessoas",["author","translator","contrib","colab","person"]],["Publicação",["publisher","year","collection","language"]],["Classificação",["category","tag","format"]],["Meu exemplar",["rstatus","loan","acq","sale","rated","cond","signed","cited","ncopies"]]],used=new Set(GR.flatMap(g=>g[1])),
   sel=([k,l,g])=>{const m=tally(P.flatMap(g).filter(Boolean)),e=P.filter(b=>!g(b).filter(Boolean).length).length;return (m.size||e)?`<label>${l}<select data-f="${k}"><option value="">Todos</option>${e?`<option value="__vazio__" ${F[k]==="__vazio__"?"selected":""}>(vazio) (${e})</option>`:""}${[...m].map(([v,c])=>`<option value="${esc(v)}" ${F[k]===v?"selected":""}>${esc(v)} (${c})</option>`).join("")}</select></label>`:""},
   grp=(t,ks)=>{if(t==="Meu exemplar"&&view==="explorar")return"";const h=FAC.filter(f=>ks.includes(f[0])).map(sel).join("");return h?`<fieldset class="fg"><legend>${t}</legend><div class="fgrid">${h}</div></fieldset>`:""};
   return GR.map(([t,ks])=>grp(t,ks)).join("")+grp("Outros",FAC.map(f=>f[0]).filter(k=>!used.has(k)))+'<button id="clr">Limpar filtros</button>'})();
  const sb=$("#stbar");sb.hidden=view==="explorar"||!list;
  if(!sb.hidden){const base=filtered(true);
    sb.innerHTML=[["","Todos",base.length],...RS.map(x=>[x,x,base.filter(b=>status(b)===x).length])]
      .map(([v,l,n])=>`<button type="button" class="chip st${F.status===v?" on":""}" data-st="${v}" aria-pressed="${F.status===v}">${l} <span>${n}</span></button>`).join("")}
  $("#main").className="";
  ({emprestados:vEmprestados,biblia:vBiblia,saidos:vSaidos,inicio:vInicio,gerenciar:vGerenciar,editoras:vEditoras,colecoes:vColecoes,autores:vAutores,livros:vLivros,desejos:vLivros,explorar:vLivros,prateleiras:()=>vGroup("shelf"),etiquetas:()=>vGroup("tag"),stats:vStats,metas:vMetas,planos:vPlanos,planejamento:vPlanejamento})[view]();
}
function vLivros(){const l=filtered(),ex=view==="explorar";$("#main").className=mode==="grade"?"grid":mode==="lista"?"lista":mode==="grupos"?"grupos":"tabela";
  $("#main").innerHTML=l.length?(mode==="tabela"?tblHtml(l):mode==="grupos"?grpHtml(l):l.map(card).join("")):`<div class="empty">${ex?(catalog.length?"Nada encontrado no catálogo. Use “Buscar na internet” para trazer novos livros.":"O catálogo está vazio. Use “Buscar na internet”, importe uma planilha ou JSON para o catálogo, ou cadastre manualmente."):books.length?"Nenhum item encontrado com esses filtros.":"Sua estante está vazia. Clique em “Novo item” para começar ou importe um backup."}</div>`;
  $("#cnt").textContent=`${l.length} ${ex?"no catálogo":view==="desejos"?"na lista de desejo":"itens"}`;
  markSel();$("#hitbar").innerHTML=F.hits?'<span class="m">Mostrando os resultados da última busca online.</span> <button id="allc">Ver todo o catálogo</button>':""}
const hh=s=>[...String(s)].reduce((a,c)=>(a*31+c.charCodeAt(0))>>>0,7);
const spine=b=>{const h=hh(b.title),hue=[8,24,36,150,196,214,262,338][h%8],w=b.pages?Math.max(26,Math.min(52,Math.round(20+b.pages/22))):32,ht=150+h%36;
  return `<button type="button" class="spine" data-id="${b.id}" title="${esc(b.title)}" style="--hue:${hue};--w:${w}px;--ht:${ht}px"><span>${esc(b.title)}</span></button>`};
const shelfHtml=(n,c)=>{const g=shelfMode==="grade",l=own().filter(b=>b.shelf===n).sort((x,y)=>String(x.title).localeCompare(String(y.title),"pt-BR"));
  return `<section class="shelf"><div class="shh"><b>${esc(n)}</b> <span class="m">(${c})</span><span class="sp"></span><button data-go="shelf" data-n="${esc(n)}">Ver livros</button><button data-ren="shelf" data-n="${esc(n)}">Renomear</button></div>
  ${g?`<div class="grid">${l.map(gcard).join("")}</div>`:`<div class="shrow">${l.map(spine).join("")}</div>`}</section>`};
const shelfTog=()=>`<div class="seg" role="group" aria-label="Modo da prateleira">${[["estante","Estante"],["grade","Grade"]].map(([v,l])=>`<button type="button" class="${shelfMode===v?"on":""}" data-sm="${v}" aria-pressed="${shelfMode===v}">${l}</button>`).join("")}</div>`;
function vGroup(kind){const m=kind==="shelf"?shelves():tagsMap();
  const first=n=>own().find(b=>b.cover&&(kind==="shelf"?b.shelf===n:(b.tags||[]).includes(n)));
  $("#main").innerHTML=m.size?(kind==="shelf"?shelfTog():"")+[...m].map(([n,c])=>{const f=first(n);if(kind==="shelf")return shelfHtml(n,c);
    return `<div class="grp"><div class="av">${f?`<img src="${esc(f.cover)}" referrerpolicy="no-referrer" alt="">`:""}</div><div class="gi"><b>${esc(n)}</b> <span class="m">(${c})</span></div>
    <button data-go="${kind}" data-n="${esc(n)}">Ver livros</button><button data-ren="${kind}" data-n="${esc(n)}">Renomear</button></div>`}).join("")
    :`<div class="empty">Nenhuma ${kind==="shelf"?"prateleira":"etiqueta"} ainda. Defina ao cadastrar um item.</div>`}
const bars=(a,f=x=>x)=>{const mx=Math.max(1,...a.map(x=>x[1]));return a.length?a.map(([n,c])=>`<div class="hb"><span>${esc(n)}</span><i style="width:${c/mx*100}%"></i><b>${f(c)}</b></div>`).join(""):'<p class="m">Sem dados ainda.</p>'};
function vStats(){const o=own(),rd=o.filter(b=>status(b)==="Lido"),ln=o.filter(b=>status(b)==="Lendo"),rated=o.filter(b=>b.rating>0);
  const sum=(a,f)=>a.reduce((s,b)=>s+(Number(f(b))||0),0),top=m=>[...m].sort((a,b)=>b[1]-a[1]).slice(0,10);
  const k=[["Livros",o.filter(b=>b.tipo!=="revista").length],["Revistas",o.filter(b=>b.tipo==="revista").length],["Lidos",rd.length],["Lendo",ln.length],["Não lidos",o.length-rd.length-ln.length],
    ["Lista de desejo",books.filter(b=>b.wish).length],["No catálogo",catalog.length],["Páginas na estante",sum(o,b=>b.pages)],["Páginas lidas",sum(rd,b=>b.pages)+sum(ln,b=>b.pagesRead)],
    ["Investido",money(sum(o,spent))],["Nota média",rated.length?(sum(rated,b=>b.rating)/rated.length).toFixed(2):"–"]];
  const gy=new Map();o.forEach(b=>(b.purchases||[]).forEach(p=>{const y=(p.date||"").slice(0,4)||"s/ data";gy.set(y,(gy.get(y)||0)+(Number(p.price)||0))}));
  $("#main").innerHTML=`<div class="kpis">${k.map(([a,v])=>`<div class="kpi"><b>${v}</b><span>${a}</span></div>`).join("")}</div>
   <h2>Por prateleira</h2>${bars(top(shelves()))}<h2>Por etiqueta</h2>${bars(top(tagsMap()))}<h2>Lidos por ano</h2>${bars([...tally(rd.filter(b=>b.end).map(b=>b.end.slice(0,4))),...(rd.some(b=>!b.end)?[["Sem data",rd.filter(b=>!b.end).length]]:[])])}
   <h2>Investimento por ano de compra</h2>${bars([...gy].sort(),money)}`}
/* editado com gemini em 21/12/2026
function vMetas(){const y=new Date().getFullYear();
  $("#main").innerHTML=`<form id="gf" class="gf"><input name="t" placeholder="Nome da meta (ex.: Leituras de ${y})" required><input name="n" type="number" min="1" placeholder="Nº de livros" required><input name="y" type="number" value="${y}" required><button class="pri">Adicionar meta</button></form>`+
  (goals.length?goals.map(g=>{const d=own().filter(b=>b.end&&b.end.startsWith(g.y)).length;
    return `<div class="goal"><b>${esc(g.t)}</b> <span class="m">${d} de ${g.n} livros em ${g.y}</span><div class="bar"><i style="width:${Math.min(100,Math.round(d/g.n*100))}%"></i></div><button class="dg" data-dg="${g.id}">Excluir</button></div>`}).join("")
   :'<div class="empty">Nenhuma meta ainda. A meta conta os itens com data de término no ano escolhido.</div>')}
*/
function vMetas(){
  const y = new Date().getFullYear();
  const list = goals.filter(g => g.kind !== "plan");
  $("#main").innerHTML =
    `<form id="gf" class="gf"><input name="t" placeholder="Nome da meta (ex.: Leituras de ${y})" required><input name="n" type="number" min="1" placeholder="Nº de livros" required><input name="y" type="number" value="${y}" required><button class="pri">Adicionar meta</button></form>` +
    (list.length
      ? list.map(g => {
          const d = own().filter(b => b.end && b.end.startsWith(g.y)).length;
          return `<div class="goal"><b>${esc(g.t)}</b> <span class="m">${d} de ${g.n} livros em ${g.y}</span><div class="bar"><i style="width:${Math.min(100, Math.round(d / g.n * 100))}%"></i></div><button class="dg" data-dg="${g.id}">Excluir</button></div>`;
        }).join("")
      : '<div class="empty">Nenhuma meta ainda. A meta conta os itens com data de término no ano escolhido.</div>');
}

/* ---------- Formulário ---------- */
const PER=["","semanal","quinzenal","mensal","bimestral","trimestral","semestral","anual","especial"];
/* [campo, rótulo, tipo, opções|"full", datalist, aplica-se a: l=livro r=revista p=só acervo pessoal] */
const FIELDS=[["tipo","Tipo","select",["livro","revista","biblia"]],["isbn","ISBN","text","","","l"],["title","Título (do livro ou da revista)","text","full"],
["authors","Autores / organizadores / editores (separe com ;)","text","full","dl_authors","l"],["translators","Tradutores (separe com ;)","text","full","dl_translators","l"],["editors","Comentaristas / articulistas (separe com ;)","text","","dl_editors"],["illustrators","Ilustradores (;)","text","","dl_illustrators","l"],["contrib","Colaboradores (prefácio, revisão técnica, capa…; separe com ;)","text","full","dl_contrib"],
["number","Número / edição","text","","","r"],["volume","Volume","text","","","r"],["month","Mês / período (ex.: Janeiro, Jan–Mar)","text","","","r"],["periodicity","Periodicidade","select",PER,"","r"],["city","Local de publicação","text","","dl_city"],["theme","Tema / matéria de capa","text","full","","r"],
["categories","Categorias (separe com ;)","text","full","dl_categories"],["ctags","Etiquetas (valem para todos; separe com vírgula)","text","full","dl_ctags"],["publisher","Editora","text","","dl_publisher"],["language","Idioma","text","","dl_language"],["pages","Páginas","number"],["edition","Edição","text","","","l"],["pubDate","Data de publicação","text"],
["format","Formato","select",["","Capa comum","Capa dura","Brochura","Bolso","E-book","Audiolivro","Impressa","Digital (PDF)"]],["collection","Coleção (ex.: Comentário Bíblico Expositivo)","text","full","collections","l"],["series","Volume / nº na coleção","text","","","l"],
["readState","Status de leitura (vazio = automático pelas datas e páginas)","select",["","Não lido","Lendo","Lido","Pausado","Desisti"],"","lrp"],["borrowFrom","Emprestado a mim por (nome de quem emprestou)","text","","people","lrp"],["borrowDate","Peguei emprestado em","date","","","lrp"],["borrowDue","Devolver até","date","","","lrp"],["borrowBack","Devolvido em","date","","","lrp"],["shelf","Prateleira","text","","shelves","lrp"],["tags","Minhas etiquetas (só no meu acervo; separe com vírgula)","text","","tagl","lrp"],
["rating","Classificação (0 a 5)","select",["0","1","2","3","4","5"],"","lrp"],["pagesRead","Páginas lidas","number","","","lrp"],["start","Começou a ler em","date","","","lrp"],["end","Terminou de ler em","date","","","lrp"],
["copies","Exemplares neste registro (cópias que você tem ou teve)","number","","","lrp"],["added","Adicionado em","date","","","lrp"],
["description","Descrição","textarea","full"],["review","Avaliação / resenha","textarea","full","","lrp"],["buyUrl","Link da loja (Amazon, Mercado Livre, Shopee…)","url","full","","l"],
["coverUrl","URL da capa principal (endereço da imagem na internet)","url","full"],["covers","Outras capas (links de imagem, um por linha)","textarea","full"]];
const fld=([k,l,t,o,dl,w],b)=>{const v=(k==="tags"||k==="ctags")?(b[k]||[]).join(", "):k==="covers"?(b.covers||[]).join("\n"):k==="coverUrl"?(b.cover&&!b.cover.startsWith("data:")?b.cover:""):k==="tipo"?(b.tipo||"livro"):b[k]??"";
  const inp=t==="select"?`<select name="${k}">${o.map(x=>`<option value="${x}" ${String(v).toLowerCase()===x.toLowerCase()?"selected":""}>${x==="biblia"?"Bíblia":x.charAt(0).toUpperCase()+x.slice(1)}</option>`).join("")}</select>`
   :t==="textarea"?`<textarea name="${k}" rows="3">${esc(v)}</textarea>`
   :`<input name="${k}" type="${t}" ${t==="number"?'step="any" min="0"':""} value="${esc(v)}" ${dl?`list="${dl}"`:""} ${k==="title"?"required":""}>`;
  return `<label data-w="${w||"lr"}"${o==="full"?' class="full"':""}>${l}${inp}</label>`};
/* registros repetíveis: compras e empréstimos */
const CT=["Seção / capítulo","Artigo","Mapa","Tabela / quadro","Gráfico / ilustração","Introdução","Apêndice","Índice","Concordância","Outro"];
const LOGS={readings:["Outras leituras (releituras)",[["start","Início","date"],["end","Fim","date"],["note","Nota","text"]]],contents:["Sumário e materiais (capítulos, artigos, mapas…)",[["type","Tipo","select",CT],["title","Título","text"],["page","Página","text"]]],sales:["Vendido ou doado",[["kind","Tipo","select",["Vendido","Doado"]],["to","Nome (para quem)","text"],["price","Preço (R$)","number"],["date","Data","date"]]],purchases:["Comprado ou presente",[["kind","Tipo","select",["Comprei","Presenteado"]],["store","Nome (loja ou quem presenteou)","text"],["price","Preço (R$)","number"],["date","Data","date"],["state","Estado","select",["Novo","Seminovo","Usado"]]]],
  loans:["Empréstimos",[["date","Data","date"],["who","Pessoa","text"],["dir","Movimento","select",["Emprestei","Peguei emprestado"]],["back","Devolvido em","date"]]]};
const logRow=(k,r={})=>`<div class="lr">${LOGS[k][1].map(([f,l,t,o])=>t==="select"?`<select data-f="${f}" aria-label="${l}">${o.map(x=>`<option ${r[f]===x?"selected":""}>${x}</option>`).join("")}</select>`
  :`<input data-f="${f}" type="${t}" placeholder="${l}" title="${l}" aria-label="${l}" value="${esc(r[f]??"")}" ${f==="store"?'list="stores"':f==="who"||f==="to"?'list="people"':""} ${t==="number"?'step="any" min="0"':""}>`).join("")}<button type="button" data-rmrow aria-label="Remover registro">×</button></div>`;
const logSec=(k,b)=>`<fieldset class="lg" data-k="${k}"><legend>${LOGS[k][0]}</legend><div class="rows">${(b[k]||[]).map(r=>logRow(k,r)).join("")}</div><button type="button" data-addrow="${k}">Adicionar ${k==="contents"?"item":k==="readings"?"leitura":"registro"}</button></fieldset>`;
const thumb=f=>new Promise(ok=>{const i=new Image();i.onload=()=>{const s=Math.min(1,400/i.height),c=document.createElement("canvas");c.width=i.width*s;c.height=i.height*s;
  c.getContext("2d").drawImage(i,0,0,c.width,c.height);ok(c.toDataURL("image/jpeg",.8));URL.revokeObjectURL(i.src)};i.src=URL.createObjectURL(f)});
function toast(t){const e=$("#toast");e.textContent=t;e.classList.add("on");clearTimeout(toast.t);toast.t=setTimeout(()=>e.classList.remove("on"),Math.max(3000,String(t).length*60))}
function applyTipo(f,isB){const r=f.elements.tipo.value==="revista";
  $$("[data-w]",f).forEach(l=>{const w=l.dataset.w,on=w.includes(r?"r":"l")&&(isB||!w.includes("p"));l.hidden=!on;$$("input,select,textarea",l).forEach(x=>x.disabled=!on)});
  $("#lk").hidden=r}

function edit(id,store="books",base,ret){
  const isB=store==="books",arr=isB?books:catalog;
  if(id&&!arr.some(x=>x.id===id))return toast("Item não encontrado");
  const b=structuredClone(id?arr.find(x=>x.id===id):(base||(isB?{tipo:F.tipo||"livro",copies:1,added:today(),wish:view==="desejos",shelf:F.shelf,language:"Pt-Br",format:F.tipo==="revista"?"Impressa":"Capa comum",edition:F.tipo==="revista"?"":"1ª ed."}:{tipo:"livro",added:today(),language:"Pt-Br",format:"Capa comum",edition:"1ª ed."})));
  if(isB){if(!b.purchases?.length&&(b.boughtDate||b.boughtPrice))b.purchases=[{date:b.boughtDate,price:b.boughtPrice}];
    if(!b.loans?.length&&b.lent)b.loans=[{who:b.lent,dir:"Emprestei"}];
    if(!id&&!b.wish&&!b.purchases?.length)b.purchases=[{}]}
  let refs=b.refs||[];const key=(isB?"b:":"c:")+id;
  const by=id?[...books.map(x=>[x,"b:"+x.id]),...catalog.map(x=>[x,"c:"+x.id])].filter(([x])=>(x.refs||[]).some(r=>r.k===key)):[];
  const d=$("#dlg");
  d.className="";d.innerHTML=`<form id="f"><h2>${id?"Editar":"Novo"} ${isB?"item":"item do catálogo"}</h2><div class="hd" id="pv">${b.cover?`<img src="${esc(b.cover)}" referrerpolicy="no-referrer" alt="" onerror="this.remove()">`:""}</div>
  <div class="ft2"><button type="button" id="lk">Buscar dados pelo ISBN</button><button type="button" id="amz">Preencher pelo link da loja (Amazon, Mercado Livre, Shopee)</button></div><button type="button" id="optb" class="lk optb">Mostrar campos opcionais</button>
  <div class="g hideopt" id="gf">${FIELDS.map(x=>fld(x,b)).join("")}
   <label class="full" data-w="lr">Ou envie uma imagem do computador<input type="file" name="coverFile" accept="image/*"></label>
   <label class="ck" data-w="lr"><input type="checkbox" name="rmCover">Remover capa</label>
   <label class="ck" data-w="lrp"><input type="checkbox" name="signed" ${b.signed?"checked":""}>Autografado</label>
   <label class="ck" data-w="lrp"><input type="checkbox" name="wish" ${b.wish?"checked":""}>Na lista de desejo</label></div>
  ${isB?logSec("readings",{...b,readings:(b.readings&&b.readings.length)?b.readings:String(b.rereads||"").split(/\n/).map(l=>l.trim()).filter(Boolean).map(l=>({note:l}))}):""}${logSec("contents",b)}<p class="tocp"><button type="button" id="tocpaste">Colar sumário de um texto…</button></p>${isB?logSec("purchases",{...b,purchases:(b.purchases||[]).map(x=>({...x,kind:x.kind||(x.gift?"Presenteado":"Comprei"),store:x.store||x.gift||""}))})+logSec("sales",{...b,sales:((b.sales&&b.sales.length)?b.sales:(b.sold?[{to:String(b.sold)}]:[])).map(x=>({...x,kind:x.kind||"Vendido"}))})+logSec("loans",b):""}
  <fieldset class="refs"><legend>Bibliografia (obras citadas)</legend><div id="rl"></div>
   <div class="rs"><input id="rq" placeholder="Buscar no acervo ou no catálogo para citar" aria-label="Buscar obra para citar"><div id="rr"></div></div>
   <div class="rs2"><input id="rf" placeholder="Ou digite uma referência livre" aria-label="Referência livre"><button type="button" id="rfa">Adicionar</button><button type="button" id="rnew">Cadastrar novo livro</button><button type="button" id="rcp">Copiar bibliografia</button></div>
   ${by.length?`<p class="m">Citado em: ${by.map(([x,k])=>`<button type="button" class="lk" data-op="${k}">${esc(x.title)}</button>`).join(" ")}</p>`:""}</fieldset>
  ${dls()}<datalist id="shelves">${[...shelves().keys()].map(s=>`<option value="${esc(s)}">`).join("")}</datalist>
  <datalist id="collections">${[...new Set([...books,...catalog].map(x=>x.collection).filter(Boolean))].sort().map(s=>`<option value="${esc(s)}">`).join("")}</datalist>
  <datalist id="tagl">${[...tagsMap().keys()].map(s=>`<option value="${esc(s)}">`).join("")}</datalist>
  <div id="amzr" class="rs"></div><div class="ft">${id?'<button type="button" class="dg" id="del">Excluir</button>':""}<span class="sp"></span><button type="button" id="cx">Cancelar</button><button class="pri">Salvar</button></div></form>`;
  d.showModal();
  const f=$("#f"),draw=()=>{sortRefs(refs);$("#rl").innerHTML=refs.length?refs.map((r,i)=>`<div class="ri"><span>${refText(r,true)}</span><button type="button" data-rm="${i}">Remover</button></div>`).join(""):'<p class="m">Nenhuma obra citada ainda.</p>'};
  draw();applyTipo(f,isB);f.elements.tipo.onchange=()=>applyTipo(f,isB);wireSug(f);if(isB)formTabs(f);optInit(f);$("#tocpaste").onclick=()=>tocPaste(f);
  {const pi=f.elements.pubDate;pi.placeholder="dd/mm/aaaa, mm/aaaa ou aaaa";pi.insertAdjacentHTML("afterend",'<span class="m" id="pyr"></span>');const up=()=>{const y=yr({pubDate:normDate(pi.value)});$("#pyr").textContent=y?"Ano: "+y:""};pi.addEventListener("input",up);up()}
  f.elements.coverUrl.oninput=e=>{$("#pv").innerHTML=/^https?:\/\//i.test(e.target.value)?`<img src="${esc(e.target.value)}" referrerpolicy="no-referrer" alt="" onerror="this.remove()">`:""};
  f.onclick=e=>{const t=e.target.closest("[data-rm],[data-add],[data-op],[data-addrow],[data-rmrow]");if(!t)return;const D=t.dataset;
    if(D.rm!==undefined){refs.splice(+D.rm,1);draw()}
    if(D.add){refs.push({k:D.add});$("#rq").value="";$("#rr").innerHTML="";draw()}
    if(D.op&&confirm("Abrir este item? Alterações não salvas neste formulário serão perdidas."))openRef(D.op);
    if(D.addrow)$(`[data-k="${D.addrow}"] .rows`,f).insertAdjacentHTML("beforeend",logRow(D.addrow));
    if(D.rmrow!==undefined)t.closest(".lr").remove()};
  $("#rq").oninput=e=>{const q=norm(e.target.value);if(!q){$("#rr").innerHTML="";return}
    const have=new Set(refs.map(r=>r.k)),hits=[...(isB?books:[]).map(x=>["b:"+x.id,x,"acervo"]),...catalog.map(x=>["c:"+x.id,x,"catálogo"])]
      .filter(([k,x])=>k!==key&&!have.has(k)&&norm(x.title+" "+(x.authors||"")).includes(q)).slice(0,8);
    $("#rr").innerHTML=hits.map(([k,x,s])=>`<button type="button" data-add="${k}">${esc(x.title)} <span class="m">— ${esc(x.authors||"")} (${s})</span></button>`).join("")||'<p class="m">Nada encontrado. Use “Cadastrar novo livro” ou uma referência livre.</p>'};
  $("#rfa").onclick=()=>{const t=$("#rf").value.trim();if(t){refs.push({t});$("#rf").value="";draw()}};
  $("#rcp").onclick=()=>copy(refs.map(r=>refText(r)).join("\n\n"));
  $("#rnew").onclick=async()=>{const id=await miniBook($("#rq").value);if(id){refs.push({k:"c:"+id});$("#rq").value="";$("#rr").innerHTML="";draw()}};
  f.onkeydown=e=>{if(e.key==="Enter"&&e.target.matches("#rf,#rq")){e.preventDefault();if(e.target.id==="rf")$("#rfa").click()}};
  $("#cx").onclick=()=>ret?paint(ret.s,ret.id):d.close();
  $("#lk").onclick=()=>lookup(f);$("#amz").onclick=()=>lojaLink(f);
  if(id)$("#del").onclick=async()=>{if(confirm(`Excluir “${b.title}”? Esta ação não pode ser desfeita.`)){await rq(st(store,"readwrite").delete(id));d.close();load()}};
  f.onsubmit=async e=>{e.preventDefault();if(await save(f,id,b,store,refs)===false)return;if(ret){await load();paint(ret.s,ret.id)}else{d.close();load()}};
}
async function save(f,id,old,store,refs){
  const isB=store==="books",fd=new FormData(f),o={};
  FIELDS.forEach(([k,,,,,w])=>{if(isB||!(w||"").includes("p"))o[k]=String(fd.get(k)??"").trim()});
  const cu=o.coverUrl;delete o.coverUrl;
  if(cu&&!/^https?:\/\//i.test(cu)){toast("A URL da capa deve começar com http:// ou https://");return false}
  o.tipo=o.tipo||"livro";
  o.ctags=sp(o.ctags,/,/);o.covers=String(o.covers||"").split(/\s+/).filter(u=>/^https?:\/\//i.test(u));o.contents=$$('[data-k="contents"] .lr',f).map(r=>{const x={};$$("[data-f]",r).forEach(i=>{const v=i.value.trim();if(v)x[i.dataset.f]=v});return x}).filter(x=>x.title);if(isB){o.tags=sp(o.tags,/,/);["pages","pagesRead","rating","copies"].forEach(k=>o[k]=o[k]===""?"":Number(o[k]));
    o.signed=!!fd.get("signed");o.wish=!!fd.get("wish");
    ["purchases","loans","sales","readings"].forEach(k=>o[k]=$$(`[data-k="${k}"] .lr`,f).map(r=>{const x={};$$("[data-f]",r).forEach(i=>{const v=i.value.trim();if(v)x[i.dataset.f]=i.type==="number"?Number(v):v});return x})
      .filter(x=>Object.keys(x).some(z=>z!=="dir"&&z!=="state"&&z!=="kind")))}
  else o.pages=o.pages===""?"":Number(o.pages);
  o.refs=refs;o.pubDate=normDate(o.pubDate);o.pubYear=yr(o);
  if(!id&&!old._dup&&(isB?books:catalog).some(b=>same(b)===same(o)&&!(digits(b.isbn)&&digits(o.isbn)&&digits(b.isbn)!==digits(o.isbn)))&&!confirm("Você já tem este livro. Adicionar como outro exemplar?"))return false;
  o.cover=old.cover||"";const file=fd.get("coverFile");
  if(file&&file.size)o.cover=await uploadCover(await thumb(file));else if(cu)o.cover=cu;else if(!o.cover.startsWith("data:"))o.cover="";
  if(fd.get("rmCover"))o.cover="";
  if(o.pages&&o.pagesRead>o.pages)o.pagesRead=o.pages;
  const m={...old,...o};delete m._dup;if(isB){delete m.boughtDate;delete m.boughtPrice;delete m.lent;delete m.sold;delete m.rereads}
  if(id)m.id=id;if(!isB)m.sy=1;const po=m.priceObs;delete m.priceObs;
  if(isB&&m.wish){try{await ensureCat(m)}catch(e){return toast("Para entrar na lista de desejo o livro precisa estar no catálogo, e não consegui cadastrá-lo lá: "+(e.message||e))}}
  const nid=await rq(st(store,"readwrite").put(m));if(isB){if(m.id==null)m.id=nid;await pushCat(m);if(m.catId!=null){if(po)await addPrice(m.catId,po);for(const p of (m.purchases||[]).filter(x=>x.kind!=="Presenteado"&&!x.gift))await addPrice(m.catId,{...p,src:"compra"})}}else{if(m.id==null)m.id=nid;await propagate([m]);if(po)await addPrice(m.id,po)}
  if(!id)await askEdition(m,isB);
}
async function lookup(f){
  const isbn=digits(f.elements.isbn.value);if(!isbn)return toast("Digite o ISBN primeiro");
  try{const it=await byIsbn(isbn.length===10?i10to13(isbn):isbn);if(!it)return toast("ISBN não encontrado em nenhuma base");
    const set=(k,x)=>{if(x&&f.elements[k]&&!f.elements[k].value)f.elements[k].value=x};
    ["title","subtitle","authors","publisher","pages","pubDate","language","description"].forEach(k=>set(k,it[k]));setTags(f,it);
    if(it.cover){set("coverUrl",it.cover);f.elements.coverUrl.dispatchEvent(new Event("input"))}
    toast("Dados preenchidos. Confira antes de salvar.");
  }catch{toast("Sem conexão com a internet. Preencha manualmente.")}
}

/* ---------- Explorar: catálogo local + busca online ---------- */
const PROV={
  google:{n:"Google Livros",async q(t,pt){const r=await(await fetch("https://www.googleapis.com/books/v1/volumes?maxResults=30&q="+encodeURIComponent(t)+(pt?"&langRestrict=pt":""))).json();
    return (r.items||[]).map(i=>{const v=i.volumeInfo,ids=v.industryIdentifiers||[];
      return {title:v.title,subtitle:v.subtitle||"",authors:(v.authors||[]).join("; "),publisher:v.publisher||"",pubDate:v.publishedDate||"",pages:v.pageCount||"",
        isbn:(ids.find(x=>x.type==="ISBN_13")||ids[0]||{}).identifier||"",ctags:(v.categories||[]).map(s=>String(s).trim()).filter(Boolean),language:v.language||"",description:v.description||"",
        cover:(v.imageLinks?.thumbnail||"").replace("http:","https:"),src:"Google Livros"}})}},
  ol:{n:"Open Library",async q(t,pt){const r=await(await fetch("https://openlibrary.org/search.json?limit=30&fields=title,subtitle,author_name,first_publish_year,publisher,isbn,number_of_pages_median,language,subject,cover_i&q="+encodeURIComponent(t)+(pt?"&language=por":""))).json();
    return (r.docs||[]).map(x=>({title:x.title,subtitle:x.subtitle||"",authors:(x.author_name||[]).join("; "),publisher:(x.publisher||[])[0]||"",pubDate:String(x.first_publish_year||""),pages:x.number_of_pages_median||"",
      isbn:(x.isbn||[]).find(i=>i.length===13)||(x.isbn||[])[0]||"",ctags:(x.subject||[]).slice(0,4),language:(x.language||[])[0]||"",
      cover:x.cover_i?`https://covers.openlibrary.org/b/id/${x.cover_i}-M.jpg`:"",src:"Open Library"}))}}};
async function searchOnline(){if(!need())return;
  const q=F.q.trim();if(!q)return toast("Digite no campo de busca: título, autor, ISBN ou assunto");
  const p=PROV[$("#prov").value];toast(`Buscando no ${p.n}…`);
  let items;try{items=await p.q(q,$("#pt").checked)}catch{return toast("Não consegui buscar. Verifique a conexão com a internet.")}
  const ids=[];let novos=0;
  for(const it of items){if(!it.title)continue;const x={tipo:"livro",added:today(),...it};
    const ex=catalog.find(c=>(x.isbn&&c.isbn===x.isbn)||same(c)===same(x));
    if(ex)ids.push(ex.id);else{const id=await rq(st("catalog","readwrite").add(x));ids.push(id);catalog.push({...x,id});novos++}}
  F.hits=ids;await load();toast(`${ids.length} resultados, ${novos} novos salvos no catálogo`);
}
const toBook=(c,extra)=>{const b={...c,...extra,copies:1,added:today(),tags:c.tags||[],catId:c.id,refs:structuredClone(c.refs||[])};delete b.id;delete b.src;return b};
/* ---------- Pop-up de detalhes do item ---------- */
const akey=a=>{a=String(a||"").trim();const i=a.indexOf(",");return norm(i<0?a:a.slice(i+1)+" "+a.slice(0,i)).replace(/\s+/g," ").trim()};
const nice=a=>{a=String(a||"").trim();const i=a.indexOf(",");return i<0?a:(a.slice(i+1).trim()+" "+a.slice(0,i).trim())};
const ckey=c=>norm(c).replace(/\s+/g," ").trim();
const fmtD=d=>{const m=String(d||"").match(/^(\d{4})-(\d{2})-(\d{2})/);return m?`${m[3]}/${m[2]}/${m[1]}`:(d||"")};
const volTxt=v=>/^\d+$/.test(String(v).trim())?"Vol. "+String(v).trim():String(v);
const L=v=>sp(v).join(", ");
/* tudo o que existe: acervo + lista de desejo + catálogo (sem repetir o que já está no acervo) */
const everything=()=>[...books.filter(b=>!isGone(b)&&!isBorr(b)).map(r=>({s:"b",r})),...catalog.filter(c=>!ownedOf(c)).map(r=>({s:"c",r}))];
const byTitle=(x,y)=>String(x.r.title).localeCompare(String(y.r.title),"pt-BR",{numeric:true});
const vnum=e=>parseFloat((String(e.r.series||"").match(/\d+(?:[.,]\d+)?/)||[""])[0].replace(",","."))||1e9;
const byVol=(x,y)=>vnum(x)-vnum(y)||byTitle(x,y);
const byEdition=(x,y)=>(parseInt(y.r.pubDate)||0)-(parseInt(x.r.pubDate)||0)||(parseFloat(y.r.number)||0)-(parseFloat(x.r.number)||0);
/* grupos de "mais livros": um por autor (até 3) e um da coleção */
function related_old(s,r){
  const me=same(r),mine=s==="c"?ownedOf(r):null,out=[];
  const rest=everything().filter(e=>e.r!==r&&e.r!==mine&&same(e.r)!==me);
  if(r.tipo==="revista"){
    const t=norm(r.title),l=rest.filter(e=>e.r.tipo==="revista"&&norm(e.r.title)===t).sort(byEdition);
    if(l.length)out.push({h:`Outras edições de ${r.title}`,l,k:"ed"});
    return out}
  const eds=everything().filter(e=>e.r!==r&&e.r!==mine&&same(e.r)===me).sort(byEdition);
  if(eds.length)out.push({h:"Outras edições",l:eds,k:"ed2"});
  sp(r.authors).slice(0,3).forEach(a=>{const k=akey(a),
    l=rest.filter(e=>e.r.tipo!=="revista"&&sp(e.r.authors).some(x=>akey(x)===k)).sort(byTitle);
    if(l.length)out.push({h:`Mais livros de ${nice(a)}`,l,k:"au"})});
  if(r.collection){const k=ckey(r.collection),
    l=rest.filter(e=>e.r.tipo!=="revista"&&e.r.collection&&ckey(e.r.collection)===k).sort(byVol);
    if(l.length)out.push({h:`Outros livros da coleção ${r.collection}`,l,k:"co"})}
  return out}
const where=e=>e.s==="c"?"Catálogo":e.r.wish?"Lista de desejo":"No acervo";
const rc=(e,kind)=>{const r=e.r,v=kind==="co"&&r.series?volTxt(r.series):kind==="ed2"?[r.publisher,yr(r)].filter(Boolean).join(" · "):r.tipo==="revista"?[r.number&&"nº "+r.number,yr(r)].filter(Boolean).join(" · "):(r.pubDate||"");
  return `<button type="button" class="pprc" data-open="${e.s}:${r.id}" title="${esc(r.title)}"><span class="pprv">${cover(r)}</span><span class="pprt">${esc(r.title)}</span>${v?`<span class="pprg">${esc(v)}</span>`:""}<span class="pprg${e.s==="b"?" in":""}">${where(e)}</span></button>`};
const relSec=g=>`<section class="ppsec"><div class="pph"><h3>${esc(g.h)} <span class="m">(${g.l.length})</span></h3>${g.l.length>4?`<button type="button" class="lk" data-all>Ver todos (${g.l.length})</button>`:""}</div><div class="pprow">${g.l.map(e=>rc(e,g.k)).join("")}</div></section>`;
const dlRow=(l,v)=>v||v===0?`<div><dt>${l}</dt><dd>${v}</dd></div>`:"";

/* abre o pop-up de um item. nav=true guarda o item atual para o botão "Voltar" */
function showItem(s,id,nav){
  if(!(s==="b"?books:catalog).some(x=>x.id===id))return toast("Item não encontrado");
  if(nav&&cur)stack.push(cur);else stack=[];
  paint(s,id)}
function paint(s,id){
  const r=(s==="b"?books:catalog).find(x=>x.id===id);if(!r)return toast("Item não encontrado");
  cur={s,id};
  const d=$("#dlg"),B=s==="b",rev=r.tipo==="revista",o=B?null:ownedOf(r),E=esc;
  const chips=[rev?"Revista":"Livro",B?(r.wish?"Lista de desejo":status(r)):"Catálogo"].map(x=>`<span class="chip">${x}</span>`).join("")
    +(o?`<span class="chip on">${o.wish?"Na lista de desejo":"No acervo"}</span>`:"");
  const by=rev?"":sp(r.authors).map(a=>`<button type="button" class="lk ppau" data-filter="person:${E(nice(a))}" title="Ver os livros de ${E(nice(a))} nesta lista">${E(nice(a))}</button>`).join(", ");
  const org=sp(r.editors).map(a=>`<button type="button" class="lk ppau" data-filter="person:${E(nice(a))}" title="Ver as obras de ${E(nice(a))}">${E(nice(a))}</button>`).join(", ");
  const showProg=B&&!r.wish&&(status(r)!=="Não lido"||r.pagesRead>0);
  const info=[["Tradutores",E(L(r.translators))],["Organizadores / editores",E(L(r.editors))],["Ilustradores",E(L(r.illustrators))],["Outros colaboradores",E(r.contrib)],
    ["Editora",r.publisher?`<button type="button" class="lk" data-filter="publisher:${E(r.publisher)}">${E(r.publisher)}</button>`:""],["Local",E(r.city)],["Edição",E(r.edition)],["Número",E(r.number)],["Volume",E(r.volume)],["Mês",E(r.month)],["Periodicidade",E(r.periodicity)],
    ["ISSN",E(r.issn)],["Tema",E(r.theme)],["ISBN",E(r.isbn)],["Idioma",E(r.language)],["Formato",E(r.format)],
    ["Série / volume",r.collection?"":E(r.series)],["Prateleira",E(r.shelf)],["Loja",r.buyUrl&&/^https?:/i.test(r.buyUrl)?`<a href="${E(r.buyUrl)}" target="_blank" rel="noopener noreferrer">Abrir na ${storeName(r.buyUrl)}</a>`:""],["Fonte",E(r.src)]].map(([l,v])=>dlRow(l,v)).join("");
  let mine="";
  if(B){const lo=(r.loans||[]).filter(x=>!x.back).map(x=>`${x.dir==="Peguei emprestado"?"Peguei emprestado de":"Emprestado a"} ${E(x.who||"?")}${x.date?" em "+fmtD(x.date):""}`).join("<br>");
    mine=[["Começou a ler",fmtD(r.start)],["Terminou de ler",fmtD(r.end)],["Páginas lidas",r.pagesRead?(r.pages?`${r.pagesRead} de ${r.pages}`:r.pagesRead):""],["Cópias",r.copies>1?r.copies:""],
      ["Condição",E(r.condition)],["Estado na compra",E(((r.purchases||[])[0]||{}).state)],["Autografado",r.signed?"Sim":""],["Investido",spent(r)?money(spent(r)):""],["Presenteado por",E((r.purchases||[]).filter(x=>x.kind==="Presenteado"||x.gift).map(x=>x.store||x.gift).filter(Boolean).join(", "))],["Comprado",E((r.purchases||[]).filter(x=>x.kind!=="Presenteado"&&!x.gift).map(x=>[fmtD(x.date),x.store,x.price&&money(+x.price)].filter(Boolean).join(" · ")).filter(Boolean).join(" | "))],["Vendido / doado",E([(r.sales||[]).map(x=>[x.kind||"Vendido",fmtD(x.date),x.to&&"para "+x.to,x.price&&"por "+money(+x.price)].filter(Boolean).join(" · ")).join(" | "),r.sold].filter(Boolean).join(" | "))],["Anotação",E(r.note)],["Empréstimo em aberto",lo]].map(([l,v])=>dlRow(l,v)).join("")}
  const grp=related(s,r),rel=grp.map(relSec).join(""),neds=(grp.find(g=>g.k==="ed2")||{l:[]}).l.length;
  const meta=[r.pages&&r.pages+" páginas",r.pubDate&&"publicado em "+fmtPub(r.pubDate),neds&&(neds+1)+" edições no catálogo"].filter(Boolean).join(" · ");
  const subj=[...sp(r.categories).map(v=>["category",v]),...[...new Set([...(B?(r.tags||[]):[]),...(r.ctags||[])])].map(v=>["tag",v])];
  const subjHtml=subj.length?`<p class="ppsu">${subj.map(([k,v])=>`<button type="button" class="chip" data-filter="${k}:${E(v)}">${E(v)}</button>`).join("")}</p>`:"";
  const foot=B?`${r.wish?'<button type="button" class="pri" data-act="own">Já tenho: mover para o acervo</button>':""}<span class="sp"></span><button type="button" data-act="dup">Duplicar</button><button type="button" data-act="copycat" title="Cria (ou atualiza) este livro no catálogo compartilhado">Copiar para o catálogo</button><button type="button" class="${r.wish?"":"pri"}" data-act="edit">Editar</button>`
    :`${admin?'<button type="button" class="dg" data-act="del">Remover do catálogo</button><button type="button" data-act="edit">Editar dados</button><button type="button" data-act="dup">Duplicar</button>':""}<span class="sp"></span>${o?'<button type="button" class="pri" data-act="owned">Abrir no '+(o.wish?"lista de desejo":"acervo")+"</button>":'<button type="button" data-act="wish">Lista de desejo</button><button type="button" data-act="borrow">Peguei emprestado</button><button type="button" class="pri" data-act="add">Adicionar ao acervo</button>'}`;
  const key=s+":"+id,cited=[...books.map(x=>["b:"+x.id,x]),...(s==="c"?catalog.map(x=>["c:"+x.id,x]):[])].filter(([k,x])=>k!==key&&(x.refs||[]).some(z=>z.k===key));
  d.className="pop";
  d.innerHTML=`<div class="pptop">${stack.length?'<button type="button" data-act="back">‹ Voltar</button>':"<span></span>"}<button type="button" class="px" data-act="close" aria-label="Fechar">×</button></div>
  <div class="ppw" tabindex="-1"><div class="pphero"><div class="ppcv">${cover(r)}</div><div class="ppin">
    <p class="ppch">${chips}</p><h2>${E(r.title)}</h2>${r.subtitle?`<p class="ppsub">${E(r.subtitle)}</p>`:""}
    ${by?`<p class="ppby">${by}</p>`:rev&&sub(r)?`<p class="ppby">${E(sub(r))}</p>`:""}
    ${org?`<p class="ppby">Comentaristas / articulistas: ${org}</p>`:""}${sp(r.contrib).length?`<p class="ppby">Colaboradores: ${sp(r.contrib).map(a=>`<button type="button" class="lk ppau" data-filter="person:${E(nice(a))}">${E(nice(a))}</button>`).join(", ")}</p>`:""}
    ${meta?`<p class="ppmt">${E(meta)}</p>`:""}
    ${r.collection?`<p class="ppco">Coleção <b>${E(r.collection)}</b>${r.series?" · "+E(volTxt(r.series)):""}</p>`:""}
    ${B&&r.rating?`<p class="stars" aria-label="Nota ${r.rating} de 5">${"★".repeat(r.rating)}${"☆".repeat(5-r.rating)}</p>`:""}
    ${subjHtml}
    ${showProg?`<div class="bar"><i style="width:${prog(r)}%"></i></div><p class="m">${status(r)==="Lido"?"Lido":prog(r)+"% lido"}</p>`:""}
  </div></div>
  ${B?`<div class="tabs2" role="tablist"><button type="button" data-tab="info" class="${popTab==="info"?"on":""}">Informações do livro</button><button type="button" data-tab="mine" class="${popTab==="mine"?"on":""}">Minhas informações</button></div>`:""}<div class="tp" data-tp="info" ${B&&popTab!=="info"?"hidden":""}>
  ${info?`<dl class="ppdl">${info}</dl>`:""}
  ${r.description?`<section class="ppsec"><h3>Sobre o livro</h3><p class="ppdx${r.description.length<420?" open":""}">${E(r.description)}</p>${r.description.length<420?"":'<button type="button" class="lk" data-more>Continuar lendo</button>'}</section>`:""}
  ${rel}
  ${refsOf(r,s).length?`<section class="ppsec"><h3>Referências bibliográficas</h3>${sortRefs(refsOf(r,s)).map(x=>`<p class="ref">${refText(x,true)}${x.k&&refObj(x)?` <button type="button" class="lk" data-open="${E(x.k)}">abrir</button>`:""}</p>`).join("")}</section>`:""}
  ${covSec(r)}${ctSec(r)}${edSec(s,r)}${origSec(s,r)}${priceSec(s,r)}${cited.length?`<section class="ppsec"><h3>Citado em</h3><p>${cited.map(([k,x])=>`<button type="button" class="lk" data-open="${k}">${E(x.title)}</button>`).join(" · ")}</p></section>`:""}</div>${B?`<div class="tp" data-tp="mine" ${popTab!=="mine"?"hidden":""}>${myPanel(r,mine)}</div>`:""}<div class="ft">${foot}</div></div>`;
  if(!d.open)d.showModal();
  $(".ppw",d).focus({preventScroll:true});d.scrollTop=0}
async function popClick(e){
  const d=e.currentTarget;if(!d.classList.contains("pop"))return;
  if(e.target===d)return d.close();
  const t=e.target.closest("[data-open],[data-act],[data-all],[data-filter],[data-more],[data-tab]");if(!t)return;
  if(t.dataset.tab){popTab=t.dataset.tab;$$(".tabs2 button",d).forEach(b=>b.classList.toggle("on",b===t));$$(".tp",d).forEach(x=>x.hidden=x.dataset.tp!==popTab);return}
  if(t.hasAttribute("data-more")){const p=t.previousElementSibling,on=p.classList.toggle("open");t.textContent=on?"Mostrar menos":"Continuar lendo";return}
  if(t.dataset.filter){const i=t.dataset.filter.indexOf(":"),k=t.dataset.filter.slice(0,i),v=t.dataset.filter.slice(i+1),c=cur;d.close();
    FAC.forEach(([x])=>F[x]="");F.hits=null;F.q="";F.tipo="";F.status="";["#q","#ftp"].forEach(x=>$(x).value="");F[k]=v;
    view=c&&c.s==="c"?"explorar":(c&&(books.find(x=>x.id===c.id)||{}).wish?"desejos":"livros");render();$("#adv").open=true;scrollTo(0,0);return}
  if(t.dataset.open){const [s,i]=t.dataset.open.split(":");return showItem(s,+i,true)}
  if(t.hasAttribute("data-all")){const sc=t.closest(".ppsec"),on=sc.classList.toggle("all");
    t.textContent=on?"Recolher":`Ver todos (${$$(".pprc",sc).length})`;return}
  const a=t.dataset.act;if(a==="close")return d.close();
  if(a==="back"){const p=stack.pop();return p&&paint(p.s,p.id)}
  if(!cur)return;const {s,id}=cur,r=(s==="b"?books:catalog).find(x=>x.id===id);if(!r)return;
  if(a==="isbned"){if(need())isbnEdDlg(s,r);return}
  if(a==="newed"){if(!need())return;const wid=await linkEditions([r],true),b=shared(r);["isbn","cover","pages","pubDate","edition","buyUrl"].forEach(k=>delete b[k]);b.work=wid;b.added=today();edit(null,"catalog",b);return}
  if(a==="linked"){if(need())edLinkDlg(s,r);return}
  if(a==="unlink"){if(need()&&confirm("Desvincular este item das outras edições?")){await unlinkEdition(r);paint(s,id)}return}
  if(a==="cvset"){await setCover(s,r,+t.dataset.i);return paint(s,id)}
  if(a==="read")return readDlg(id);
  if(a==="sell")return sellDlg(r);
  if(a==="biblia"){bibSel=id;try{localStorage.setItem("bibSel",id)}catch{}d.close();view="biblia";return render()}
  if(a==="mergecopies"){await mergeCopies(r);return paint(s,id)}
  if(a==="restore"){if(confirm("Voltar este livro ao acervo? Os registros de venda/doação serão removidos.")){r.sales=[];r.sold="";await saveBook(r);await load();paint(s,id)}return}
  if(a==="dup")return dupItem(s,r);
  if(a==="readnote")return readDlg(id,true);
  if(a==="markread"){await markRead(r);return paint(s,id)}
  if(a==="unread"){r.readState="Não lido";r.end="";await saveBook(r);return paint(s,id)}
  if(a==="price")return priceDlg(s,id,r);
  if(a==="copycat"){if(s==="b"&&need()){await copyToCat([r]);paint(s,id)}return}
  if(["wish","add","own"].includes(a)&&!need())return;
  if(a==="edit")edit(id,s==="b"?"books":"catalog",null,{s,id});
  if(a==="own"){await rq(st("books","readwrite").put({...r,wish:false}));await load();paint(s,id);toast("Movido para o acervo")}
  if(a==="wish"){await rq(st("books","readwrite").add(toBook(r,{wish:true})));await load();paint(s,id);toast("Adicionado à lista de desejo")}
  if(a==="add")edit(null,"books",toBook(r,{wish:false}));
  if(a==="borrow"){if(need())borrowDlg(r);return}
  if(a==="bret")return borrowAct(r,"ret");
  if(a==="bext")return borrowAct(r,"ext");
  if(a==="bown")return borrowAct(r,"own");
  if(a==="owned"){const o=ownedOf(r);if(o)showItem("b",o.id,true)}
  if(a==="del"&&confirm(`Remover “${r.title}” do catálogo?`)){await rq(st("catalog","readwrite").delete(id));d.close();load()}}
$("#dlg").addEventListener("click",popClick);
$("#dlg").addEventListener("close",()=>{cur=null;stack=[]});

async function rename(kind,n){
  const nv=(prompt("Novo nome:",n)||"").trim();if(!nv||nv===n)return;const ch=[];
  books.forEach(b=>{if(kind==="shelf"&&b.shelf===n){b.shelf=nv;ch.push(b)}
    if(kind==="tag"&&(b.tags||[]).includes(n)){b.tags=[...new Set(b.tags.map(t=>t===n?nv:t))];ch.push(b)}});
  await store("books").putMany(ch);load()}

/* ---------- Backup e importação ---------- */
const dl=(name,txt,type)=>{const a=document.createElement("a");a.href=URL.createObjectURL(new Blob([txt],{type}));a.download=name;a.click()};
const COLS=[["Tipo",b=>b.tipo||"livro"],["Título",b=>b.title],["Autores",b=>b.authors],["Tradutores",b=>b.translators],["Editores",b=>b.editors],["Ilustradores",b=>b.illustrators],["Editora",b=>b.publisher],["Ano",b=>b.pubDate],["Edição",b=>b.edition],["Páginas",b=>b.pages],["ISBN",b=>b.isbn],["Categorias",b=>b.categories],["Coleção",b=>b.collection],["Volume na coleção",b=>b.series],["Prateleira",b=>b.shelf],["Etiquetas",b=>(b.tags||[]).join(", ")],["Status",b=>b.wish?"Desejo":status(b)],["Nota",b=>b.rating],["Preço",b=>spent(b)||""],["Data da compra",b=>b.purchases?.[0]?.date||b.boughtDate||""],["URL da capa",b=>b.cover&&!b.cover.startsWith("data:")?b.cover:""],["Número",b=>b.number],["Volume",b=>b.volume],["Mês",b=>b.month],["Periodicidade",b=>b.periodicity],["ISSN",b=>b.issn],["Tema",b=>b.theme],["Local",b=>b.city],["Começou a ler em",b=>b.start],["Terminou de ler em",b=>b.end],["Páginas lidas",b=>b.pagesRead],["Lista de desejo",b=>b.wish?"sim":""]];
const csv=l=>"\ufeff"+[COLS.map(c=>c[0]),...l.map(b=>COLS.map(c=>c[1](b)))].map(r=>r.map(v=>`"${String(v??"").replace(/"/g,'""')}"`).join(";")).join("\r\n");
const EXEMPLO=[{tipo:"livro",title:"Livro de exemplo",authors:"Sobrenome, Nome; Outro Autor",translators:"Tradutor Exemplo",publisher:"Editora Exemplo",pubDate:"2020",pages:200,isbn:"9781234567890",categories:"Teologia",collection:"Coleção Exemplo",series:"1",shelf:"Prateleira A",tags:["Devocional"],rating:4,purchases:[{date:"2026-09-28",price:50}],cover:"https://exemplo.com/capa.jpg"},
{tipo:"revista",title:"Revista Exemplo",publisher:"Editora Exemplo",pubDate:"2025",number:"120",volume:"3",month:"Janeiro",periodicity:"trimestral",theme:"Tema da edição",city:"São Paulo"}];
/* nomes de colunas aceitos na importação (sem acento, minúsculas) */
const AL={title:"titulo|title|nome|titulo da revista|revista|livro",authors:"autores|autor|author|authors",translators:"tradutores|tradutor",editors:"editores|organizadores|organizador",illustrators:"ilustradores|ilustrador",subtitle:"subtitulo|subtitle",publisher:"editora|publisher",pubDate:"ano|ano de publicacao|data da publicacao|data de publicacao|data de lancamento|lancamento|publicado em",
pages:"paginas|pages|numero de paginas",isbn:"isbn|isbn13|isbn10",shelf:"prateleira|estante|shelf",tags:"etiquetas|etiqueta|tags",categories:"categorias|categoria|genero|assuntos",language:"idioma|language",format:"formato|format",
edition:"edicao",collection:"colecao|collection",series:"serie|serie / volume|volume na colecao",rating:"nota|classificacao|avaliacao|rating",pagesRead:"paginas lidas",start:"comecou a ler em|inicio da leitura",end:"terminou de ler em|fim da leitura|data de termino",
boughtDate:"data da compra",boughtPrice:"preco|preco pago|valor",coverUrl:"url da capa|capa|cover|imagem|link da capa|url da imagem|link da imagem|foto",description:"descricao|sinopse",note:"anotacao|anotacao curta|observacoes|obs",condition:"condicao",copies:"copias|numero de copias",
tipo:"tipo",number:"numero|n|numero da edicao",volume:"volume|vol",month:"mes|mes de publicacao",periodicity:"periodicidade",issn:"issn",theme:"tema|materia de capa|tema da edicao",city:"local|local de publicacao|cidade",wish:"lista de desejo|desejo",buyUrl:"link da loja|link de compra|url da loja|link do produto|link|url|loja|site"};
const M={};Object.entries(AL).forEach(([k,v])=>v.split("|").forEach(a=>M[a]=k));
const num=v=>{const n=parseFloat(String(v).replace(/[^\d,.-]/g,"").replace(/\.(?=\d{3}\b)/g,"").replace(",","."));return isNaN(n)?"":n};
const toISO=v=>{v=String(v).trim();if(/^\d{5}$/.test(v))return new Date(Date.UTC(1899,11,30)+ +v*864e5).toISOString().slice(0,10);
  let m=v.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})$/);if(m)return `${m[3]}-${m[2].padStart(2,"0")}-${m[1].padStart(2,"0")}`;
  m=v.match(/^(\d{4})[\/.-](\d{1,2})[\/.-](\d{1,2})/);return m?`${m[1]}-${m[2].padStart(2,"0")}-${m[3].padStart(2,"0")}`:""};
function parseCSV(t){t=t.replace(/^\ufeff/,"");const l1=t.split("\n")[0],d=l1.split(";").length>l1.split(",").length?";":",";
  const rows=[];let row=[],c="",q=false;
  for(let i=0;i<t.length;i++){const ch=t[i];
    if(q){if(ch==='"'){if(t[i+1]==='"'){c+='"';i++}else q=false}else c+=ch}
    else if(ch==='"')q=true;
    else if(ch===d){row.push(c);c=""}
    else if(ch==="\n"||ch==="\r"){if(ch==="\r"&&t[i+1]==="\n")i++;row.push(c);rows.push(row);row=[];c=""}
    else c+=ch}
  if(c||row.length){row.push(c);rows.push(row)}
  return rows}
/* Leitor de .xlsx sem bibliotecas: descompacta o ZIP com DecompressionStream */
async function unzip(buf){
  const v=new DataView(buf),u=new Uint8Array(buf),td=new TextDecoder(),out={};
  let e=u.length-22;while(e>=0&&v.getUint32(e,true)!==0x06054b50)e--;
  if(e<0)throw 0;
  let p=v.getUint32(e+16,true);
  for(let i=v.getUint16(e+10,true);i>0;i--){
    const meth=v.getUint16(p+10,true),cs=v.getUint32(p+20,true),nl=v.getUint16(p+28,true),xl=v.getUint16(p+30,true),cl=v.getUint16(p+32,true),off=v.getUint32(p+42,true);
    const name=td.decode(u.subarray(p+46,p+46+nl));p+=46+nl+xl+cl;
    if(!/^xl\/(sharedStrings|worksheets\/sheet\d+)\.xml$/.test(name))continue;
    const s=off+30+v.getUint16(off+26,true)+v.getUint16(off+28,true),data=u.subarray(s,s+cs);
    out[name]=meth===0?td.decode(data):await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).text();
  }
  return out}
const colIdx=r=>{let n=0;for(const ch of r.replace(/\d/g,""))n=n*26+ch.charCodeAt(0)-64;return n-1};
async function readXlsx(file){
  const z=await unzip(await file.arrayBuffer()),P=t=>new DOMParser().parseFromString(t,"application/xml"),tx=e=>[...e.getElementsByTagName("t")].map(x=>x.textContent).join("");
  const ss=z["xl/sharedStrings.xml"]?[...P(z["xl/sharedStrings.xml"]).getElementsByTagName("si")].map(tx):[];
  const sn=Object.keys(z).filter(k=>/worksheets\/sheet\d+\.xml$/.test(k)).sort((a,b)=>a.localeCompare(b,"en",{numeric:true}))[0];
  if(!sn)throw 0;
  return [...P(z[sn]).getElementsByTagName("row")].map(r=>{const row=[];
    [...r.getElementsByTagName("c")].forEach(c=>{const t=c.getAttribute("t"),v=c.getElementsByTagName("v")[0]?.textContent??"";
      row[colIdx(c.getAttribute("r"))]=t==="s"?ss[+v]:t==="inlineStr"?tx(c):v});
    return row})}
function rowToBook(h,r){
  const b={tipo:"livro",copies:1,added:today()},pr={};
  h.forEach((k,i)=>{const v=String(r[i]??"").trim();if(!k||!v)return;
    if(k==="tags")b.tags=sp(v,/[,;]/);
    else if(k==="boughtPrice"){const n=num(v);if(n!=="")pr.price=n}
    else if(k==="boughtDate"){const d=toISO(v);if(d)pr.date=d}
    else if(["pages","pagesRead","rating","copies"].includes(k)){const n=num(v);if(n!=="")b[k]=n}
    else if(["start","end"].includes(k)){const d=toISO(v);if(d)b[k]=d}
    else if(k==="pubDate"){const n=normDate(v);b[k]=/^\d{4}(-\d{2}){0,2}$/.test(n)?n:(String(v).match(/\d{4}/)?.[0]||v)}
    else if(k==="tipo")b.tipo=/rev/i.test(v)?"revista":"livro";
    else if(k==="wish")b.wish=/^(s|sim|1|x|true|yes)/i.test(norm(v));
    else if(k==="coverUrl"){if(/^https?:\/\//i.test(v))b.cover=v}
    else if(k==="buyUrl"){if(/^https?:\/\//i.test(v))b.buyUrl=v}
    else b[k]=v});
  if(Object.keys(pr).length)b.purchases=[pr];
  b.tags=b.tags||[];if(b.rating>5)b.rating=5;
  return b}
async function importSheet(f,dest){
  const ext=f.name.split(".").pop().toLowerCase();
  if(ext==="xls")return toast("Arquivos .xls antigos não são suportados. Salve a planilha como .xlsx ou .csv.");
  let rows;try{rows=ext==="xlsx"?await readXlsx(f):parseCSV(await f.text())}catch{return toast("Não consegui ler a planilha. Use um arquivo .xlsx ou .csv válido.")}
  rows=rows.filter(r=>r&&r.some(c=>String(c??"").trim()));
  const h=Array.from(rows.shift()||[],x=>M[norm(x).trim()]||"");
  if(!h.includes("title"))return toast("Não encontrei a coluna “Título”. Baixe o modelo de planilha.");
  const seen=new Set((dest==="catalog"?catalog:books).map(same));let add=0,dup=0;
  const arr=[];
  rows.forEach(r=>{const b=rowToBook(h,r);if(!b.title)return;const k=same(b);if(seen.has(k)){dup++;return}seen.add(k);arr.push(b);add++});
  await store(dest).addMany(arr);$("#dlg").close();await load();toast(`${add} itens importados${dup?`, ${dup} ignorados (já existiam)`:""}`);
}
async function importJSON(d){
  const map={};
  if(impMode==="replace")for(const n of ["books","goals"])await store(n).clear();
  const ins=async(n,a,p)=>{const src=a.map(b=>({o:b.id,b:{...b}}));src.forEach(x=>delete x.b.id);
    await uploadCovers(src.map(x=>x.b));const ids=await store(n).addMany(src.map(x=>x.b));
    src.forEach((x,i)=>{map[p+x.o]=p+ids[i];x.b.id=ids[i]});return src.map(x=>x.b)};
  const ib=await ins("books",d.books||[],"b:"),ic=await ins("catalog",d.catalog||[],"c:");
  for(const [n,l] of [["books",ib],["catalog",ic]]){const ch=l.filter(b=>b.refs?.length);
    ch.forEach(b=>{b.refs=b.refs.map(r=>r.k?{k:map[r.k]||r.k}:r)});if(ch.length)await store(n).putMany(ch)}
  await store("goals").addMany((d.goals||[]).map(g=>{const {id,...x}=g;return x}));
}
/* dados antigos guardados neste navegador (versão sem nuvem) */
async function localData(){
  if(!indexedDB.databases)return null;
  if(!(await indexedDB.databases()).some(x=>x.name==="acervo-biblico-v2"))return null;
  const d=await new Promise((ok,er)=>{const r=indexedDB.open("acervo-biblico-v2");r.onsuccess=()=>ok(r.result);r.onerror=()=>er(r.error)});
  try{const g=n=>d.objectStoreNames.contains(n)?new Promise((ok,er)=>{const r=d.transaction(n).objectStore(n).getAll();r.onsuccess=()=>ok(r.result);r.onerror=()=>er(r.error)}):[];
    const o={books:await g("books"),catalog:await g("catalog"),goals:await g("goals")};return o.books.length+o.catalog.length+o.goals.length?o:null}finally{d.close()}}
async function migrateLocal(o){impMode="add";toast("Enviando dados para a nuvem…");await importJSON(o);await load();toast("Dados enviados para a nuvem")}

function backup(){const d=$("#dlg"),day=today();
  d.className="";d.innerHTML=`<h2>Backup e importação</h2><p class="m">Seus dados ficam na nuvem (Supabase). Mesmo assim, exporte um backup de vez em quando.</p>
  <div class="bkl"><button id="ej">Exportar backup completo (JSON: acervo, catálogo, metas e bibliografias)</button>
  <button id="ec">Exportar acervo em planilha (CSV)</button><button id="ek">Exportar catálogo em planilha (CSV)</button>
  <button id="im" class="pri">Importar planilha CSV ou Excel para o acervo</button><button id="ik" class="pri">Importar planilha CSV ou Excel para o catálogo (Explorar)</button>
  <button id="tm">Baixar modelo de planilha</button>
  <button id="ia">Restaurar backup JSON e adicionar aos dados atuais</button><button id="ir" class="dg">Restaurar backup JSON e substituir tudo</button><button id="ml" hidden>Enviar para a nuvem os dados antigos deste navegador</button><button id="sl">Verificar e sincronizar o acervo com a biblioteca</button><button id="cx">Fechar</button></div>`;
  d.showModal();
  localData().then(o=>{if(o&&$("#ml")){$("#ml").hidden=false;$("#ml").onclick=()=>{d.close();migrateLocal(o)}}}).catch(()=>{});
  const pick=(m,t)=>{impMode=m;impDest=t;$("#fileImp").click()};
  $("#cx").onclick=()=>d.close();
  $("#sl").onclick=syncAll;$("#ej").onclick=()=>dl(`acervo-${day}.json`,JSON.stringify({versao:3,books,goals,catalog}),"application/json");
  $("#ec").onclick=()=>dl(`acervo-${day}.csv`,csv(books),"text/csv");
  $("#ek").onclick=()=>dl(`catalogo-${day}.csv`,csv(catalog),"text/csv");
  $("#tm").onclick=()=>dl("modelo-importacao.csv",csv(EXEMPLO),"text/csv");
  $("#im").onclick=()=>importWizard("owned");$("#ik").onclick=()=>importWizard("catalog");$("#ia").onclick=()=>pick("add",null);
  $("#ir").onclick=()=>{if(confirm("Isto apaga acervo, catálogo e metas atuais antes de restaurar. Continuar?"))pick("replace",null)};
}
$("#fileImp").onchange=async e=>{const f=e.target.files[0];if(!f)return;
  try{
    if(!/\.json$/i.test(f.name))await importSheet(f,impDest||"books");
    else{const d=JSON.parse(await f.text());if(!Array.isArray(d.books))throw 0;await importJSON(d);$("#dlg").close();await load();toast("Backup restaurado")}
  }catch{toast("Arquivo inválido")}
  finally{e.target.value=""}};

/* ---------- Eventos ---------- */
$("#tabs").onclick=e=>{const v=e.target.dataset.v;if(v){if(!["inicio","explorar","autores","colecoes","editoras"].includes(v)&&!need())return;view=v;sel.clear();selMode=false;F.launch=false;scrollTo(0,0);FAC.forEach(([k])=>F[k]="");F.hits=null;render()}};
$("#add").onclick=()=>edit();$("#bk").onclick=backup;
$("#addcat").onclick=()=>need()&&edit(null,"catalog");$("#srch").onclick=searchOnline;
$("#q").oninput=e=>{F.q=e.target.value;F.hits=null;render()};
$("#q").onkeydown=e=>{if(e.key==="Enter"&&view==="explorar"&&user)searchOnline()};
[["#ftp","tipo"],["#so","sort"]].forEach(([s,k])=>$(s).onchange=e=>{F[k]=e.target.value;render()});
$("#stbar").onclick=e=>{const t=e.target.closest("[data-st]");if(t){F.status=t.dataset.st;render()}};
$("#facets").onchange=e=>{const k=e.target.dataset.f;if(k){F[k]=e.target.value;render()}};
$("#facets").onclick=e=>{if(e.target.id==="clr"){FAC.forEach(([k])=>F[k]="");F.q="";F.hits=null;$("#q").value="";render()}};
$("#hitbar").onclick=e=>{if(e.target.id==="allc"){F.hits=null;render()}};
$("#vseg").onclick=e=>{const t=e.target.closest("[data-vm]");if(t){mode=t.dataset.vm;render()}};
$("#rnd").onclick=()=>{const c=own().filter(b=>status(b)==="Não lido"&&(F.tipo?(b.tipo||"livro")===F.tipo:b.tipo!=="revista"));c.length?showItem("b",c[Math.floor(Math.random()*c.length)].id):toast("Nenhum item não lido encontrado")};
$("#main").onclick=async e=>{
  const t=e.target.closest("[data-id],[data-go],[data-ren],[data-dg],[data-sm]");if(!t)return;const D=t.dataset;
  if(D.sm){shelfMode=D.sm;return render()}
  if(D.id){if(selMode){const n=+D.id;sel.has(n)?sel.delete(n):sel.add(n);return markSel()}showItem(view==="explorar"?"c":"b",Number(D.id))}
  if(D.go){F.shelf=D.go==="shelf"?D.n:"";F.tag=D.go==="tag"?D.n:"";view="livros";render()}
  if(D.ren)rename(D.ren,D.n);
  if(D.dg&&confirm("Excluir esta meta?")){await rq(st("goals","readwrite").delete(Number(D.dg)));load()}};
$("#main").onsubmit=async e=>{e.preventDefault();if(e.target.id!=="gf")return;const fd=new FormData(e.target);
  await rq(st("goals","readwrite").add({t:fd.get("t"),n:Number(fd.get("n")),y:String(fd.get("y"))}));load()};

/* ---------- Acesso público, ajustes da lista, seleção, Amazon, sugestões ---------- */
let signup=false;
const need=()=>{if(user)return true;$("#dlg").open&&$("#dlg").close();authBox("Entre ou crie sua conta para guardar livros no seu acervo.");return false};
const refsOf=(r,s)=>(r.refs||[]).filter(x=>s!=="c"||!x.k||x.k[0]==="c");
const IC={collection:'<path d="m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z"/><path d="m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65"/><path d="m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65"/>',translators:'<circle cx="12" cy="7" r="4"/><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/>',edition:'<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',editors:'<circle cx="12" cy="7" r="4"/><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/>',theme:'<path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5"/><path d="M9 18h6M10 22h4"/>',category:'<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
pages:'<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4M16 13H8M16 17H8M10 9H8"/>',
year:'<path d="M8 2v4M16 2v4M3 10h18"/><rect width="18" height="18" x="3" y="4" rx="2"/>',
shelf:'<path d="m16 6 4 14M12 6v14M8 8v12M4 4v16"/>',
format:'<path d="M12 7v14"/><path d="M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z"/>',
tags:'<path d="M12.586 2.586A2 2 0 0 0 11.172 2H4a2 2 0 0 0-2 2v7.172a2 2 0 0 0 .586 1.414l8.704 8.704a2.426 2.426 0 0 0 3.42 0l6.58-6.58a2.426 2.426 0 0 0 0-3.42z"/><circle cx="7.5" cy="7.5" r=".5"/>',
price:'<circle cx="12" cy="12" r="10"/><path d="M16 8h-6a2 2 0 1 0 0 4h4a2 2 0 1 1 0 4H8M12 18V6"/>',
bdate:'<circle cx="8" cy="21" r="1"/><circle cx="19" cy="21" r="1"/><path d="M2.05 2.05h2l2.66 12.42a2 2 0 0 0 2 1.58h9.78a2 2 0 0 0 1.95-1.57l1.65-7.43H5.12"/>',
publisher:'<rect width="16" height="20" x="4" y="2" rx="2"/><path d="M9 22v-4h6v4M8 6h.01M12 6h.01M16 6h.01M8 10h.01M12 10h.01M16 10h.01M8 14h.01M12 14h.01M16 14h.01"/>',
status:'<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>'};
const ico=k=>`<svg class="ic" viewBox="0 0 24 24" aria-hidden="true">${IC[k]}</svg>`;
const LF=[["editors","Comentarista / articulista",b=>b.tipo==="revista"?sp(b.editors).map(x=>esc(nice(x))).join(", "):""],["theme","Tema",b=>b.tipo==="revista"?esc(b.theme):""],["edition","Edição",b=>b.tipo==="revista"?"":esc(b.edition)],["collection","Coleção / volume",b=>[b.collection,b.series&&volTxt(b.series)].filter(Boolean).map(esc).join(" · ")],["translators","Tradutores",b=>esc(sp(b.translators).map(nice).join(", "))],["category","Categoria",b=>esc(L(b.categories))],["pages","Páginas",b=>b.pages?b.pages+" p.":""],["year","Ano de publicação",b=>esc(yr(b))],["shelf","Prateleira",b=>esc(b.shelf)],["format","Formato",b=>esc(b.format)],
["tags","Etiquetas",b=>[...new Set([...(b.tags||[]),...(b.ctags||[])])].map(t=>`<span class="chip">${esc(t)}</span>`).join("")],["price","Valor",b=>spent(b)?money(spent(b)):""],
["bdate","Data da compra",b=>fmtD((b.purchases||[]).map(x=>x.date).filter(Boolean).sort().pop()||b.boughtDate)],["publisher","Editora",b=>esc(b.publisher)],["status","Status",b=>view==="explorar"||b.wish||b.tipo==="revista"?"":status(b)]];
const rowHtml=b=>`<article class="row" data-id="${b.id}"><div class="cv">${cover(b)}</div><div class="rb"><h3>${esc(label(b))}</h3><p class="m">${esc(sub(b))}</p>
 ${b.rating?`<span class="stars">${"★".repeat(b.rating)}${"☆".repeat(5-b.rating)}</span>`:""}${view==="explorar"||b.wish?"":`<div class="bar"><i style="width:${prog(b)}%"></i></div>`}
 <div class="meta">${LF.filter(([k])=>LC.f.includes(k)||k==="editors"||k==="theme"||k==="edition"||k==="collection"||k==="translators").map(([k,l,g])=>{const v=g(b);return v?`<span title="${l}">${ico(k)}${v}</span>`:""}).join("")}</div><p>${badge(b)}</p></div></article>`;
const applyLC=()=>{const r=document.documentElement.style;r.setProperty("--cvw",LC.w+"px");r.setProperty("--cvar",LC.ar);r.setProperty("--cvfit",LC.fit)};
function cfgDlg(){const d=$("#dlg");d.className="";
 d.innerHTML=`<h2>Ajustes da lista</h2><div class="g"><label>Proporção da capa<select id="car">${[["2/3","Retrato 2:3 (padrão)"],["3/4","Retrato 3:4"],["1/1","Quadrada 1:1"],["4/3","Paisagem 4:3"],["16/9","Paisagem 16:9"]].map(([v,l])=>`<option value="${v}" ${LC.ar===v?"selected":""}>${l}</option>`).join("")}</select></label>
 <label>Largura da capa: <span id="cwv">${LC.w}</span> px<input id="cw" type="range" min="50" max="220" value="${LC.w}"></label>
 <label>Ajuste da imagem<select id="cfit"><option value="cover" ${LC.fit==="cover"?"selected":""}>Preencher (corta o excesso)</option><option value="contain" ${LC.fit==="contain"?"selected":""}>Mostrar inteira</option></select></label></div>
 <fieldset><legend>Informações exibidas</legend><div class="g">${LF.filter(x=>x[0]!=="editors"&&x[0]!=="theme"&&x[0]!=="edition"&&x[0]!=="collection"&&x[0]!=="translators").map(([k,l])=>`<label class="ck"><input type="checkbox" data-cf="${k}" ${LC.f.includes(k)?"checked":""}>${l}</label>`).join("")}</div></fieldset><div class="ft"><span class="sp"></span><button type="button" id="cfok" class="pri">Fechar</button></div>`;
 d.showModal();
 const go=()=>{LC.ar=$("#car").value;LC.w=+$("#cw").value;LC.fit=$("#cfit").value;LC.f=$$("[data-cf]",d).filter(x=>x.checked).map(x=>x.dataset.cf);$("#cwv").textContent=LC.w;
  try{localStorage.setItem("lc",JSON.stringify(LC))}catch{}applyLC();render()};
 d.oninput=go;$("#cfok").onclick=()=>{d.oninput=null;d.close()}}
function chrome(){syncSort();uiFilters();const ex=view==="explorar",can=(user&&(view==="livros"||view==="desejos"))||(ex&&user);
 $("#addi").hidden=!user;$("#sidb").hidden=!["livros","desejos","explorar"].includes(view);$("#in").hidden=!!user;$("#out").hidden=!user;$("#add").hidden=!user;$("#bk").hidden=!user;$("#rnd").hidden=!user;
 $$("#tabs button").forEach(b=>b.hidden=b.id!=="menub"&&!user&&!["inicio","explorar","autores","colecoes","editoras"].includes(b.dataset.v));$$("#tabs .tsep").forEach(s=>s.hidden=!user);$$("#tabs button").forEach(b=>b.setAttribute("aria-current",b.dataset.v===view?"page":"false"));saveUI();
 if(!can){selMode=false;sel.clear()}
 $("#selb").hidden=!can;$("#selcat").hidden=ex;$("#selw").hidden=$("#selo").hidden=!ex;$("#selm").hidden=$("#seld").hidden=$("#selmg").hidden=ex&&!admin;$("#selact").hidden=!selMode;$("#selb").textContent=selMode?"Sair da seleção":"Selecionar";$("#cfg").hidden=mode!=="lista";$$("#vseg button").forEach(b=>{const on=b.dataset.vm===mode;b.classList.toggle("on",on);b.setAttribute("aria-pressed",on)});$("#qx").hidden=!$("#q").value;fabUpd();curTab();$("#gbw").hidden=mode!=="grupos"}
const markSel=()=>{$$("#main [data-id]").forEach(e=>e.classList.toggle("sel",selMode&&sel.has(+e.dataset.id)));$("#selc").textContent=sel.size+" selecionado(s)"};
function bulk(){const ex=view==="explorar",ids=[...sel];if(!ids.length)return toast("Selecione itens primeiro");
 const FD=[["tipo","Tipo (livro, revista ou bíblia)"],["categories","Categorias",1],["tags","Minhas etiquetas",1],["ctags","Etiquetas do catálogo (compartilhadas)",1],["authors","Autores",1],["translators","Tradutores",1],["shelf","Prateleira"],["publisher","Editora"],["format","Formato"],["language","Idioma"],["collection","Coleção"],["city","Local"],["pubDate","Ano"]].filter(([k])=>!(ex&&(k==="tags"||k==="shelf"))),d=$("#dlg");
 d.className="";d.innerHTML=`<h2>Editar ${ids.length} item(ns) em massa</h2><div class="g"><label>Campo<select id="bf">${FD.map(([k,l])=>`<option value="${k}">${l}</option>`).join("")}</select></label><label>Ação<select id="bm"><option value="set">Substituir</option><option value="add">Adicionar</option><option value="rm">Remover</option></select></label>
 <label class="full">Valor (listas: separe com ; — etiquetas: com vírgula)<input id="bv" list="dl_language"><select id="bvt" hidden></select></label>${dls()}</div><div class="ft"><span class="sp"></span><button type="button" id="bx">Cancelar</button><button type="button" id="bok" class="pri">Aplicar</button></div>`;
 d.showModal();$("#bx").onclick=()=>d.close();
 const FMT0=(FIELDS.find(f=>f[0]==="format")||[])[3]||[],bfc=()=>{const k=$("#bf").value,sl=k==="tipo"||k==="format";$("#bv").hidden=sl;$("#bvt").hidden=!sl;$("#bvt").innerHTML=(k==="tipo"?[["livro","Livro"],["revista","Revista"],["biblia","Bíblia"]]:FMT0.filter(Boolean).map(x=>[x,x])).map(([v,l])=>`<option value="${v}">${l}</option>`).join("");$("#bv").setAttribute("list",{language:"dl_language",publisher:"dl_publisher",categories:"dl_categories",authors:"dl_authors",translators:"dl_translators",city:"dl_city",ctags:"dl_ctags"}[k]||"")};$("#bf").onchange=bfc;bfc();
 $("#bok").onclick=async()=>{const k=$("#bf").value,m=$("#bm").value,v=(k==="tipo"||k==="format"?$("#bvt").value:$("#bv").value).trim(),list=!!FD.find(x=>x[0]===k)[2],vals=sp(v,(k==="tags"||k==="ctags")?/,/:/;/),arr=ex?catalog:books,it=ids.map(i=>arr.find(x=>x.id===i)).filter(Boolean);
  if(!list&&m!=="set")return toast("Adicionar/Remover só vale para campos de lista");
  it.forEach(b=>{const cu=(k==="tags"||k==="ctags")?(b[k]||[]):sp(b[k]),nv=!list?(k==="language"&&/^(pt|port)/i.test(v)?"Pt-Br":v):m==="add"?[...new Set([...cu,...vals])]:m==="rm"?cu.filter(x=>!vals.includes(x)):vals;b[k]=(k==="tags"||k==="ctags"||!list)?nv:nv.join("; ")});
  if(ex)it.forEach(b=>b.sy=1);await store(ex?"catalog":"books").putMany(it);if(!ex){toast("Sincronizando com a biblioteca…");for(const b of it)await pushCat(b)}else await propagate(it);d.close();sel.clear();selMode=false;load();toast(`${it.length} itens atualizados`)}}
$("#selb").onclick=()=>{selMode=!selMode;sel.clear();render()};
$("#sela").onclick=()=>{filtered().forEach(b=>sel.add(b.id));markSel()};
$("#selm").onclick=bulk;
$("#selcat").onclick=async()=>{const l=books.filter(b=>sel.has(b.id));if(!l.length)return toast("Selecione itens primeiro");await copyToCat(l);sel.clear();selMode=false;render()};$("#cfg").onclick=cfgDlg;
$("#seld").onclick=async()=>{const ids=[...sel];if(!ids.length)return toast("Selecione itens primeiro");if(!confirm(`Excluir ${ids.length} item(ns)? Não dá para desfazer.`))return;
 await store(view==="explorar"?"catalog":"books").delMany(ids);sel.clear();selMode=false;load()};
/* sugestões a partir do que já existe no banco */
const uniq=f=>[...new Set([...books,...catalog].flatMap(f).filter(Boolean))].sort((a,b)=>String(a).localeCompare(String(b),"pt-BR"));
const dls=()=>[["dl_authors",b=>[...sp(b.authors),...sp(b.editors)]],["dl_translators",b=>sp(b.translators)],["dl_editors",b=>[...sp(b.authors),...sp(b.editors)]],["dl_illustrators",b=>sp(b.illustrators)],["dl_contrib",b=>[...sp(b.authors),...sp(b.editors),...sp(b.translators),...sp(b.illustrators),...sp(b.contrib)]],["dl_categories",b=>sp(b.categories)],["dl_publisher",b=>[b.publisher]],["dl_city",b=>[b.city]],["dl_language",b=>[b.language]],["dl_ctags",b=>[...(b.tags||[]),...(b.ctags||[])]],["stores",b=>[...(b.purchases||[]).map(x=>x.store),"Amazon","Mercado Livre","Shopee"]],["people",b=>[...(b.loans||[]).map(x=>x.who),...(b.purchases||[]).map(x=>x.gift),...(b.sales||[]).map(x=>x.to)]]]
 .map(([id,g])=>`<datalist id="${id}">${uniq(g).map(s=>`<option value="${esc(s)}">`).join("")}</datalist>`).join("");
function wireSug(f){Object.entries({authors:";",translators:";",editors:";",illustrators:";",contrib:";",categories:";",tags:",",ctags:","}).forEach(([k,s])=>{const i=f.elements[k],dl=$("#"+(k==="tags"?"tagl":"dl_"+k));if(!i||!dl)return;
 const all=[...dl.options].map(o=>o.value);
 i.addEventListener("input",()=>{const v=i.value,p=v.lastIndexOf(s),pre=p<0?"":v.slice(0,p+1)+" ",t=norm(v.slice(p+1).trim());
  dl.innerHTML=t?all.filter(x=>norm(x).includes(t)).slice(0,30).map(x=>`<option value="${esc(pre+x)}">`).join(""):""})})}
/* Amazon: o navegador não consegue ler a página (CORS), então usamos o código ASIN/ISBN do link e o título do endereço */
const i10to13=s=>{const b="978"+s.slice(0,9);let t=0;[...b].forEach((c,i)=>t+=(+c)*(i%2?3:1));return b+(10-t%10)%10};
function amzParse(u){let x;try{x=new URL(u)}catch{return null}if(!/(^|\.)(amazon\.|amzn\.)/i.test(x.hostname))return null;
 const m=x.pathname.match(/\/(?:dp|gp\/product|gp\/aw\/d|d)\/([A-Z0-9]{10})/i),sm=x.pathname.match(/^\/([^/]+)\/dp\//);
 return {asin:m?m[1].toUpperCase():"",slug:sm?decodeURIComponent(sm[1]).replace(/[-_+]/g," "):""}}
function fillForm(f,it){const set=(k,x)=>{if(x&&f.elements[k]&&!f.elements[k].value)f.elements[k].value=x};
 ["title","subtitle","authors","publisher","pages","pubDate","language","description","isbn"].forEach(k=>set(k,it[k]));setTags(f,it);
 if(it.cover){set("coverUrl",it.cover);f.elements.coverUrl.dispatchEvent(new Event("input"))}}
async function amazon(f){const u=f.elements.buyUrl.value.trim();if(!u)return toast("Cole o link da Amazon no campo “Link da loja”");
 const p=amzParse(u);if(!p)return toast("Esse não parece um link completo da Amazon (links curtos amzn.to não funcionam: abra e copie o endereço da barra)");
 const box=$("#amzr");box.innerHTML="";toast("Buscando…");
 try{let its=[];
  if(/^\d{9}[\dX]$/.test(p.asin)){const n=i10to13(p.asin);const one=await byIsbn(n);its=one?[one]:[];
   if(its[0]){fillForm(f,its[0]);return toast("Dados preenchidos pelo ISBN do link. Confira antes de salvar.")}}
  if(!p.slug)return toast("Não consegui identificar o livro nesse link (e-book Kindle sem título no endereço). Use o ISBN ou o título.");
  its=(await PROV.google.q(p.slug,false)).slice(0,6);if(!its.length)return toast("Nada encontrado para esse link");
  box.innerHTML='<p class="m">Escolha o livro certo:</p>'+its.map((x,i)=>`<button type="button" data-pk="${i}">${esc(x.title)} <span class="m">— ${esc(x.authors)} ${esc(x.pubDate)}</span></button>`).join("");
  box.onclick=e=>{const t=e.target.closest("[data-pk]");if(t){fillForm(f,its[+t.dataset.pk]);box.innerHTML="";toast("Dados preenchidos. Confira antes de salvar.")}};
 }catch{toast("Não consegui buscar. Verifique a conexão.")}}
applyLC();

/* ---------- Entrada rápida: BrasilAPI, ISBN em lote, câmera, favorito da Amazon, menu lateral ---------- */
PROV.br={n:"BrasilAPI",async q(t){const m=String(t).match(/\d{10,13}/);if(!m)return[];const r=await fetch("https://brasilapi.com.br/api/isbn/v1/"+m[0]);if(!r.ok)return[];const v=await r.json();
 return [{title:v.title,subtitle:v.subtitle||"",authors:(v.authors||[]).join("; "),publisher:v.publisher||"",pubDate:String(v.year||""),pages:v.page_count||"",isbn:v.isbn||m[0],ctags:(v.subjects||[]).slice(0,5),language:"",description:v.synopsis||"",cover:v.cover_url||"",city:v.location||"",src:"BrasilAPI"}].filter(x=>x.title)}};
const byIsbn=async n=>{const K=["br","google","ol"],rs=await Promise.allSettled(K.map(k=>PROV[k].q(k==="br"?n:"isbn:"+n,false))),P=rs.map((r,i)=>[K[i],r.status==="fulfilled"?(r.value||[])[0]:null]).filter(([,v])=>v);if(!P.length)return null;
 const x={...P[0][1]};P.slice(1).forEach(([,o])=>Object.keys(o).forEach(k=>{const em=v=>!v||(Array.isArray(v)&&!v.length);if(em(x[k])&&!em(o[k]))x[k]=o[k]}));
 const ds=P.filter(([k])=>k!=="ol").map(([,o])=>normDate(o.pubDate)).filter(Boolean).sort((a,b)=>b.length-a.length);if(ds[0])x.pubDate=ds[0];else if(!x.pubDate){const o=P.find(([k])=>k==="ol");if(o)x.pubDate=o[1].pubDate||""}
 if(/^(pt|por)/i.test(x.language||""))x.language="Pt-Br";return x};
async function isbnAdd(txt,wish){const l=[...new Set(txt.split(/[\s,;]+/).map(digits).filter(x=>x.length===10||x.length===13))].map(x=>x.length===10?i10to13(x):x);
 if(!l.length)return toast("Nenhum ISBN válido");const arr=[],links=[];let miss=0,dup=0,i=0;
 for(const n of l){toast(`Buscando ${++i}/${l.length}…`);if(IDX.isbn.get(n)){dup++;continue}
  let c=catalog.find(x=>digits(x.isbn)===n);
  if(!c){const it=await byIsbn(n);if(it){c={tipo:"livro",added:today(),format:"Capa comum",edition:"1ª ed.",language:"Pt-Br",...it,isbn:n};delete c.src;try{c.id=await store("catalog").add(c);catalog.push(c);const cd=catalog.find(x=>x!==c&&workKey(x)===workKey(c)&&wk(x)!==wk(c));if(cd)links.push([cd,c])}catch{c=null}}}
  if(c)arr.push(toBook(c,{wish})) ;else{miss++;if(!wish)arr.push({tipo:"livro",title:"ISBN "+n+" (completar dados)",isbn:n,copies:1,added:today(),tags:[],wish,purchases:[]})}}
 if(arr.length)await store("books").addMany(arr);for(const pr of links)await linkEditions(pr,true);$("#dlg").close();await load();
 toast(`${arr.length} adicionados${miss?`, ${miss} sem dados${wish?" (não entraram na lista de desejo: só entram livros que estão no catálogo)":" (complete na edição)"}`:""}${dup?`, ${dup} já existiam`:""}${links.length?`, ${links.length} vinculado(s) como outra edição de livro que já estava no sistema`:""}`)}
async function scan(ta){if(!("BarcodeDetector" in window))return toast("Este navegador não lê código de barras. Use o Chrome no celular ou digite o ISBN.");
 let st;try{st=await navigator.mediaDevices.getUserMedia({video:{facingMode:"environment"}})}catch{return toast("Sem acesso à câmera")}
 const v=document.createElement("video");v.srcObject=st;v.setAttribute("playsinline","");v.muted=true;await v.play();
 const box=$("#scv");box.innerHTML="";box.append(v);box.insertAdjacentHTML("beforeend",'<button type="button" id="scx">Parar câmera</button>');
 let on=true;$("#scx").onclick=()=>on=false;const bd=new BarcodeDetector({formats:["ean_13"]}),seen=new Set(ta.value.split(/\s+/));
 while(on&&$("#dlg").open&&$("#scv")){try{for(const c of await bd.detect(v)){const t=c.rawValue;if(/^97[89]\d{10}$/.test(t)&&!seen.has(t)){seen.add(t);ta.value=(ta.value.trim()+"\n"+t).trim();toast("Lido: "+t)}}}catch{}await new Promise(r=>setTimeout(r,300))}
 st.getTracks().forEach(t=>t.stop());if($("#scv"))$("#scv").innerHTML=""}
/* favorito que lê a página da Amazon no seu navegador (como o conector do Zotero) */
const BM=APP=>"javascript:"+encodeURIComponent("("+function(A){try{
 var D=document,H=location.hostname,AMZ=/amazon\./i.test(H),ST=AMZ?"Amazon":/mercadoli[vb]re\./i.test(H)?"Mercado Livre":/shopee\./i.test(H)?"Shopee":H.replace(/^www\./,""),
 txt=function(e){return e?(e.innerText||e.textContent||"").replace(/\s+/g," ").trim():""},t=function(s){return txt(D.querySelector(s))},b=D.body.innerText,
 m=function(r){var x=b.match(r);return x?x[1].trim():""},
 MS={jan:1,fev:2,mar:3,abr:4,mai:5,jun:6,jul:7,ago:8,set:9,out:10,nov:11,dez:12,feb:2,apr:4,may:5,aug:8,sep:9,oct:10,dec:12},
 pad=function(n){return("0"+n).slice(-2)},mo=function(w){return MS[String(w).toLowerCase().slice(0,3)]},
 pdt=function(s){s=String(s||"").replace(/\u200e|\u200f|\u00a0/g," ");var x=s.match(/(\d{4})-(\d{2})-(\d{2})/);if(x)return x[1]+"-"+x[2]+"-"+x[3];x=s.match(/(\d{1,2})\s+(?:de\s+)?([A-Za-zçÇ]{3,})\.?,?\s+(?:de\s+)?(\d{4})/);
  if(x&&mo(x[2]))return x[3]+"-"+pad(mo(x[2]))+"-"+pad(x[1]);
  x=s.match(/([A-Za-z]{3,})\.?\s+(\d{1,2}),?\s+(\d{4})/);if(x&&mo(x[1]))return x[3]+"-"+pad(mo(x[1]))+"-"+pad(x[2]);
  x=s.match(/(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})/);if(x)return x[3]+"-"+pad(x[2])+"-"+pad(x[1]);
  x=s.match(/([A-Za-zçÇ]{3,})\.?\s+(?:de\s+)?(\d{4})/);if(x&&mo(x[1]))return x[2]+"-"+pad(mo(x[1]));
  x=s.match(/(\d{4})-(\d{2})(?!\d)/);if(x)return x[1]+"-"+x[2];
  x=s.match(/(?:^|\D)(\d{4})(?:\D|$)/);return x?x[1]:""},
 nm=function(x){if(!x)return"";if(typeof x==="string")return x;if(Array.isArray(x))return x.map(nm).filter(Boolean).join("; ");return x.name||""},
 LD={};[].slice.call(D.querySelectorAll('script[type="application/ld+json"]')).forEach(function(s){try{var j=JSON.parse(s.textContent);(Array.isArray(j)?j:(j["@graph"]||[j])).forEach(function(o){if(o&&/Product|Book/i.test([].concat(o["@type"]||[]).join(" "))&&!LD.name)LD=o})}catch(e){}});
 var meta=function(n){var e=D.querySelector('meta[property="'+n+'"],meta[name="'+n+'"],meta[itemprop="'+n+'"]');return e?(e.getAttribute("content")||""):""},
 nk=function(k){return(k||"").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g,"").replace(/[:\u200e\u200f\s]+$/,"").replace(/\s+/g," ").trim()},KV={},
 put=function(k,v){k=nk(k);v=(v||"").replace(/\s+/g," ").trim();if(k&&v&&k.length<40&&v.length<300&&!(k in KV))KV[k]=v},
 gk=function(){for(var i=0;i<arguments.length;i++){var v=KV[arguments[i]];if(v)return v}return""},
 tc=function(e){return(e.textContent||"").replace(/\s+/g," ").trim()};
 [].slice.call(D.querySelectorAll("tr")).forEach(function(r){var c=r.children;if(c.length>=2)put(tc(c[0]),tc(c[1]))});
 [].slice.call(D.querySelectorAll("dt")).forEach(function(e){var n=e.nextElementSibling;if(n&&n.tagName==="DD")put(tc(e),tc(n))});
 [].slice.call(D.querySelectorAll("li,p,span,div")).forEach(function(e){var c=e.children,x;if(c.length>3||(e.textContent||"").length>220)return;var s=tc(e);
  if((x=s.match(/^([^:]{2,35}):\s*(.+)$/)))put(x[1],x[2]);else if(c.length===2){var a=tc(c[0]),v=tc(c[1]);if(a&&v&&a.length<40&&v.length<200)put(a,v)}});
 var R={};[].slice.call(D.querySelectorAll('[id^="rpi-attribute-book_details-"]')).forEach(function(e){var v=e.querySelector(".rpi-attribute-value");if(v)R[e.id.replace("rpi-attribute-book_details-","")]=txt(v)});
 var cands=[gk("data de publicacao","data da publicacao","data de lancamento","data de publicacao original","ano de publicacao","ano de lancamento","ano da publicacao","ano"),nm(LD.datePublished),meta("book:release_date"),R.publication_date||"",m(/(?:Data d[aeo] publica[çc][ãa]o|Publication date)[\s\u200e\u200f:]*([^\n]+)/i),AMZ?m(/(?:Editora|Publisher)[\s\u200e\u200f:]*([^\n]+)/i):""];
 if(AMZ)[].slice.call(D.querySelectorAll("#detailBullets_feature_div li,#detailBulletsWrapper_feature_div li,#productDetails_detailBullets_sections1 tr,#productDetails_techSpec_section_1 tr")).forEach(function(e){var s=txt(e);if(/Editora|Publisher|Data d[aeo] publica|Publication date/i.test(s))cands.push(s)});
 var pd="",raw=cands.filter(Boolean).join(" | ").slice(0,200);cands.forEach(function(c){var r=pdt(c);if(r.length>pd.length)pd=r});
 var dg=function(s){return String(s||"").replace(/[^\dX]/gi,"")},isb="";
 [gk("isbn-13","isbn 13","isbn13","isbn","ean","gtin","codigo de barras","codigo universal de produto","ean/gtin"),m(/ISBN-13[\s\u200e\u200f:]*([\d-]{13,17})/i),R.isbn13,LD.isbn,LD.gtin13,LD.gtin,LD.sku,gk("isbn-10","isbn 10","isbn10"),R.isbn10,m(/ISBN-10[\s\u200e\u200f:]*([\dX-]{10,13})/i)].forEach(function(c){var d=dg(c);if(!isb&&(/^97[89]\d{10}$/.test(d)||/^\d{9}[\dX]$/.test(d)))isb=d});
 var ek=gk("edicao","numero da edicao","numero de edicao"),all=cands.join(" | "),ed=(ek.match(/\d{1,2}/)||[])[0]||(all.match(/(\d{1,2})\s*[ªº°]?\s*(?:edi[çc][ãa]o|ed\.)/i)||[])[1],
  fm=(gk("formato","tipo de capa","tipo de encadernacao","encadernacao","tipo de livro","capa")+" "+(AMZ?t("#productSubtitle")+" "+t("#tmmSwatches .a-button-selected")+" "+t("#formats .a-button-selected"):"")).trim().slice(0,80),
  sl=AMZ?txt(D.querySelector("#seriesBulletWidget_feature_div")):"",
  im=Array.isArray(LD.image)?LD.image[0]:LD.image,cv=(AMZ?(D.querySelector("#landingImage,#imgBlkFront,#ebooksImgBlkFront")||{}).src:"")||(im&&typeof im==="object"?im.url:im)||meta("og:image")||((D.querySelector("figure img,.ui-pdp-gallery img,img")||{}).src)||"";
 if(/^\/\//.test(cv))cv="https:"+cv;
 var pr=function(){var o=LD.offers;if(Array.isArray(o))o=o[0];var p=o&&(o.price||o.lowPrice);if(p)return String(p).replace(",",".");var e=D.querySelector("#corePrice_feature_div .a-offscreen,.a-price .a-offscreen");if(e)return e.textContent.replace(/[^\d,.]/g,"").replace(/\./g,"").replace(",",".");
  e=D.querySelector('meta[itemprop="price"]');if(e)return e.getAttribute("content")||"";var f=D.querySelector(".andes-money-amount__fraction");if(f){var c=D.querySelector(".andes-money-amount__cents");return f.textContent.replace(/\D/g,"")+"."+(c?c.textContent.replace(/\D/g,""):"00")}
  var x=b.match(/R\$\s*([\d.]+,\d{2})/);return x?x[1].replace(/\./g,"").replace(",","."):""};
 var title=((AMZ?(t("#productTitle")||t("#ebooksProductTitle")):"")||nm(LD.name)||meta("og:title")||t("h1")).replace(/\s*[|–-]\s*(Mercado Livre|Shopee[^|]*|Amazon[^|]*)\s*$/i,"");
 var d={v:5,store:ST,title:title,
  authors:(AMZ?[].slice.call(D.querySelectorAll("#bylineInfo .author a.a-link-normal,.author .a-link-normal")).map(function(a){return a.textContent.trim()}).filter(function(x,i,a){return x&&a.indexOf(x)===i}).join("; "):"")||gk("autor","autores","autoria","escritor")||nm(LD.author),
  isbn:isb,publisher:(AMZ?m(/(?:Editora|Publisher)[\s\u200e\u200f:]*([^\n;(]+)/i):"")||gk("editora","publisher","editor")||R.publisher||nm(LD.publisher),
  pages:((gk("numero de paginas","paginas","n de paginas","quantidade de paginas","paginas totais")||R.print_length||R.ebook_pages||String(LD.numberOfPages||"")||m(/(\d+)\s*p[áa]ginas/i)).match(/\d+/)||[""])[0],
  language:(AMZ?m(/(?:Idioma|Language)[\s\u200e\u200f:]*([^\n]+)/i):"")||gk("idioma","language","lingua")||R.language||nm(LD.inLanguage),
  pubDate:pd,rawDate:pd?"":raw,edition:ed?ed+"ª ed.":"",formatRaw:fm,collection:gk("colecao","serie")||(sl.match(/:\s*(.+)$/)||[])[1]||"",series:(gk("volume","numero do volume","numero na colecao","numero da serie").match(/\d+/)||sl.match(/Livro\s*(\d+)/i)||[])[0]||"",
  translators:gk("tradutor","tradutores","traducao"),illustrators:gk("ilustrador","ilustradores","ilustracao"),categories:gk("genero","categoria","assunto","tema"),
  description:((AMZ?(D.querySelector("#bookDescription_feature_div")||{innerText:""}).innerText:"")||(D.querySelector(".ui-pdp-description__content")||{innerText:""}).innerText||nm(LD.description)||meta("og:description")).trim().slice(0,1200),
  cover:cv,buyUrl:location.origin+location.pathname,price:pr(),dbg:Object.keys(KV).slice(0,25).join("|")};
 window.open(A+"#add="+encodeURIComponent(JSON.stringify(d)))}catch(e){alert("Não consegui ler esta página.")}}.toString()+")("+JSON.stringify(APP)+")");
let pend=null;
(()=>{const m=location.hash.match(/^#add=(.+)/);if(!m)return;
 try{const d=JSON.parse(decodeURIComponent(m[1])),o={};["title","authors","isbn","publisher","pages","language","pubDate","rawDate","description","cover","buyUrl","formatRaw","collection","edition","v","series","translators","illustrators","categories","store","dbg"].forEach(k=>{if(d[k]!=null&&d[k]!=="")o[k]=k==="pages"?(Number(d[k])||""):String(d[k]).slice(0,3000)});
  ["cover","buyUrl"].forEach(k=>{if(o[k]&&!/^https:\/\//i.test(o[k]))delete o[k]});{const pr=parseFloat(d.price);if(pr>0&&pr<100000)o.price=pr}if(o.title)pend=o}catch{}
 history.replaceState(null,"",location.pathname+location.search)})();
const takePend=async()=>{if(!pend)return;const {price,rawDate,formatRaw,v:bmv,store:bst,dbg,...o}=pend;pend=null;capNorm(o,formatRaw);const sn=bst||"Amazon",po=price?{price,date:today(),store:sn,url:o.buyUrl,src:sn}:null;
 let i13=digits(o.isbn);if(i13.length===10)i13=i10to13(i13);if(!i13&&o.buyUrl){const a=amzParse(o.buyUrl);if(a&&/^\d{9}[\dX]$/.test(a.asin))i13=i10to13(a.asin)}
 if(/^97[89]\d{10}$/.test(i13))o.isbn=i13;
 const ex=findCat({tipo:"livro",...o});
 if(ex){const ch=mergeBlank(ex,o);
  if(/^97[89]\d{10}$/.test(i13)&&["pubDate","pages","publisher","authors","description","cover"].some(k=>!ex[k])){try{const it=await byIsbn(i13);if(it)ch.push(...mergeBlank(ex,it))}catch{}}
  let msg="";if(ch.length){try{await saveCatMerged([ex]);await propagate([ex]);msg=` Completei: ${[...new Set(ch)].map(k=>(CAMPOS[k]||k).toLowerCase()).join(", ")}.`}catch(e){msg=" Não consegui gravar as novas informações (só o administrador ou quem cadastrou o livro altera o catálogo)."}}
  if(po){await addPrice(ex.id,po);msg+=" Preço registrado."}
  toast(`“${ex.title}” já existe no catálogo.${msg||" Nada novo para acrescentar."}`);await load();return showItem("c",ex.id)}
 const fi=[];
 if(/^97[89]\d{10}$/.test(i13)){toast("Completando pelo ISBN…");try{const it=await byIsbn(i13);if(it){const pref=sn!=="Amazon";
  ["title","subtitle","authors","publisher","pages","language","ctags","description","cover","city"].forEach(k=>{if((Array.isArray(it[k])?it[k].length:it[k])&&(!o[k]||(pref&&["title","authors","publisher"].includes(k)))){if(o[k]!==it[k])fi.push(k);o[k]=it[k]}});
  const dl=normDate(it.pubDate||"");if(dl&&(!o.pubDate||(o.pubDate.length<dl.length&&dl.startsWith(o.pubDate.slice(0,4))))){o.pubDate=dl;fi.push("pubDate")}capNorm(o,"")}}catch{}}
 toast(capSummary(o,rawDate,bmv,sn,fi,dbg));
 edit(null,"catalog",{tipo:"livro",added:today(),language:"Pt-Br",format:"Capa comum",edition:"1ª ed.",priceObs:po||undefined,...o})};
function quick(){const d=$("#dlg"),APP=location.origin+location.pathname;d.className="";
 d.innerHTML=`<h2>Adicionar livros rápido</h2><p class="m">Digite ou escaneie os ISBNs (um por linha). O app procura no catálogo compartilhado, na BrasilAPI (CBL e Mercado Editorial), no Google Livros e na Open Library. O que não for achado entra só com o ISBN, para você completar.</p>
 <textarea id="qi" rows="6" placeholder="9788527300000"></textarea><div id="scv"></div>
 <label class="ck2"><input type="checkbox" id="qw"> Adicionar à lista de desejo</label>
 <div class="ft"><button type="button" id="qs">Escanear código de barras</button><button type="button" id="qt">Lista de títulos…</button><button type="button" id="qw2">Importar planilha…</button><span class="sp"></span><button type="button" id="qx">Fechar</button><button type="button" id="qg" class="pri">Buscar e adicionar</button></div>
 <fieldset><legend>Capturar direto da página da loja</legend><p class="m"><b>Funciona na Amazon, no Mercado Livre e na Shopee</b>, com o mesmo botão:</p>
 <ol class="m stp"><li>Arraste o botão azul abaixo para a barra de favoritos do navegador (se já tinha um favorito antigo, apague-o antes).</li><li>Abra a página de um livro em uma dessas lojas.</li><li>Clique no favorito: os dados vão para o catálogo (você confere e salva) e depois você adiciona ao seu acervo quando quiser.</li></ol>
 <p><a class="chip on" href="${esc(BM(APP))}" onclick="return false">Enviar para o Catálogo (v5)</a></p><p class="m">Lojas: <span class="chip">Amazon</span> <span class="chip">Mercado Livre</span> <span class="chip">Shopee</span></p></fieldset>`;
 d.showModal();$("#qx").onclick=()=>d.close();$("#qs").onclick=()=>scan($("#qi"));$("#qt").onclick=quickTitles;$("#qw2").onclick=()=>importWizard();$("#qg").onclick=()=>isbnAdd($("#qi").value,$("#qw").checked)}
$("#addi").onclick=quick;
/* menu lateral de categorias e etiquetas */
let sideOn=innerWidth>=900;
function renderSide(){const s=$("#side"),on=["livros","desejos","explorar"].includes(view)&&sideOn;s.hidden=!on;if(!on)return;const P=pool(),
 mk=(k,t,m,e)=>(m.size||e)?`<h3>${t}</h3>`+(e?`<button type="button" class="sb${F[k]==="__vazio__"?" on":""}" data-sf="${k}" data-v="__vazio__"><span>(vazio)</span><b>${e}</b></button>`:"")+[...m].map(([v,c])=>`<button type="button" class="sb${F[k]===v?" on":""}" data-sf="${k}" data-v="${esc(v)}"><span>${esc(v)}</span><b>${c}</b></button>`).join(""):"";
 s.innerHTML=`<button type="button" class="sb${!F.category&&!F.tag&&!F.launch?" on":""}" data-sf="">Tudo</button>`+(view==="explorar"?`<button type="button" class="sb${F.launch?" on":""}" data-sf="launch"><span>Lançamentos</span></button>`:"")+mk("category","Categorias",tally(P.flatMap(b=>sp(b.categories))),P.filter(b=>!sp(b.categories).length).length)+mk("tag","Etiquetas",tally(P.flatMap(b=>[...new Set([...(b.tags||[]),...(b.ctags||[])])])),P.filter(b=>!(b.tags||[]).length&&!(b.ctags||[]).length).length)}
$("#side").onclick=e=>{const t=e.target.closest("[data-sf]");if(!t)return;const k=t.dataset.sf;if(k==="launch"){F.launch=!F.launch;return render()}F.launch=false;F.category="";F.tag="";if(k)F[k]=t.dataset.v;F.hits=null;render()};
$("#sidb").onclick=()=>{sideOn=!sideOn;render()};

/* ---------- Biblioteca compartilhada, autores, ordenação, citar novo livro ---------- */
const pd=b=>(b.purchases||[]).map(x=>x.date).filter(Boolean).sort().pop()||b.boughtDate||"";
const SK={cad:[b=>+b.id||0,-1],cad_a:[b=>+b.id||0,1],title:[b=>norm(b.title),1],title_d:[b=>norm(b.title),-1],author:[b=>norm(b.authors),1],publisher:[b=>norm(b.publisher),1],rating:[b=>b.rating||0,-1],
 year:[b=>parseInt(b.pubDate)||0,-1],year_a:[b=>parseInt(b.pubDate)||9999,1],added:[b=>String(b.added||""),-1],added_a:[b=>String(b.added||"9999"),1],pdate:[b=>pd(b),-1],pdate_a:[b=>pd(b)||"9999",1]};
/* campos da obra (iguais para todos) x campos do meu exemplar (shelf, tags, nota, leitura, compras, empréstimos…) */
const SH=["tipo","title","subtitle","authors","translators","editors","illustrators","publisher","city","language","pages","edition","pubDate","format","isbn","categories","collection","series","description","cover","number","volume","month","periodicity","issn","theme","buyUrl","contrib","ctags","work","pubYear","contents","originalTitle","originalLang","origId","covers"];
const shared=o=>{const x={};SH.forEach(k=>{if(o[k]!==undefined)x[k]=o[k]});return x};
const diffSh=(c,sh)=>SH.some(k=>sh[k]!==undefined&&JSON.stringify(sh[k]??"")!==JSON.stringify(c[k]??""));
const overlay=()=>{const cm=new Map(catalog.map(c=>[c.id,c]));books.forEach(b=>{const c=cm.get(b.catId);if(c&&c.sy&&!b.detach)SH.forEach(k=>{if(c[k]!==undefined)b[k]=c[k]})})};
const putStrict=async(n,o)=>{const r=must(await sb.from(n).update({data:strip(o),updated_at:new Date().toISOString()}).eq("id",o.id).select("id"));if(!r.length)throw new Error("sem permissão para alterar o item compartilhado")};
async function pushCat(b){try{const d0=!!b.detach;let c=b.catId!=null?catalog.find(x=>x.id===b.catId):null;
 if(!c)c=catalog.find(x=>(b.isbn&&digits(x.isbn)===digits(b.isbn))||same(x)===same(b));
 const sh=shared(b);
 if(!c){const n={added:today(),...sh,sy:1};n.id=await store("catalog").add(n);catalog.push(n);c=n}
 else{const real=diffSh(c,sh);if(real||!c.sy){try{Object.assign(c,sh,{sy:1});await putStrict("catalog",c);b.detach=false}
  catch{if(real){b.detach=true;toast("Alteração salva só no seu exemplar: a biblioteca só pode ser alterada pelo administrador ou por quem cadastrou o item.")}}}}
 if(b.catId!==c.id||!!b.detach!==d0){b.catId=c.id;await store("books").put(b)}
}catch(e){toast("Não consegui atualizar a biblioteca: "+(e.message||e))}}
async function syncAll(){let add=0,link=0,upd=0;toast("Verificando…");const ch=[];
 for(const b of books){let c=b.catId!=null?catalog.find(x=>x.id===b.catId):null;
  if(!c)c=catalog.find(x=>(b.isbn&&digits(x.isbn)===digits(b.isbn))||same(x)===same(b));
  const sh=shared(b);
  if(!c){const n={added:today(),...sh,sy:1};n.id=await store("catalog").add(n);catalog.push(n);c=n;add++}
  else if(!c.sy){try{Object.assign(c,sh,{sy:1});await putStrict("catalog",c);upd++}catch{}}
  if(b.catId!==c.id){b.catId=c.id;ch.push(b);link++}}
 if(ch.length)await store("books").putMany(ch);$("#dlg").close();await load();toast(`Biblioteca: ${add} criados, ${link} vinculados, ${upd} sincronizados`)}
/* cadastrar rapidamente um livro para citar */
function miniBook(q){return new Promise(ok=>{const d=document.createElement("dialog");let done=false,cv="";
 d.innerHTML=`<form><h2>Novo livro para citar</h2><div class="g"><label class="full">Título<input name="title" required value="${esc(q||"")}"></label><label class="full">Autores (separe com ;)<input name="authors" list="dl_authors"></label>
 <label>Editora<input name="publisher" list="dl_publisher"></label><label>Ano<input name="pubDate"></label><label>Local<input name="city" list="dl_city"></label><label>ISBN<input name="isbn"></label></div>
 <div class="ft"><button type="button" id="mi">Buscar pelo ISBN</button><span class="sp"></span><button type="button" id="mx">Cancelar</button><button class="pri">Salvar e citar</button></div></form>`;
 document.body.append(d);d.showModal();const f=$("form",d),end=v=>{if(done)return;done=true;d.close();d.remove();ok(v)};
 d.onclose=()=>end(null);$("#mx",d).onclick=()=>end(null);
 $("#mi",d).onclick=async()=>{const n=digits(f.elements.isbn.value);if(!n)return toast("Digite o ISBN");const it=await byIsbn(n.length===10?i10to13(n):n);if(!it)return toast("ISBN não encontrado");
  ["title","authors","publisher","pubDate","city"].forEach(k=>{if(it[k]&&!f.elements[k].value)f.elements[k].value=it[k]});cv=it.cover||""};
 f.onsubmit=async e=>{e.preventDefault();const o={tipo:"livro",added:today(),language:"Pt-Br",format:"Capa comum",edition:"1ª ed.",sy:1,cover:cv};for(const [k,v] of new FormData(f))o[k]=String(v).trim();
  const ex=catalog.find(x=>same(x)===same(o)||(o.isbn&&digits(x.isbn)===digits(o.isbn)));if(ex)return end(ex.id);
  try{o.id=await store("catalog").add(o);catalog.push(o);end(o.id)}catch(er){toast("Não foi possível salvar: "+(er.message||er));end(null)}}})}
/* página de autores e organizadores */
const auInfo=k=>autores.find(a=>a.key===k)||{};
const personMap=()=>{const m=new Map(),add=(n,role,e)=>{const k=akey(n);if(!k)return;let p=m.get(k);if(!p)m.set(k,p={k,name:nice(n),w:0,o:0,c:0,mine:0,items:[]});
  if(!p.items.includes(e)){p.items.push(e);if(e.s==="b"&&!e.r.wish)p.mine++}p[role]++};
 everything().forEach(e=>{sp(e.r.authors).forEach(n=>add(n,"w",e));sp(e.r.editors).forEach(n=>add(n,"o",e));sp(e.r.contrib).forEach(n=>add(n,"c",e))});return m};
let AQ="";
function vAutores(){const pm=[...personMap().values()],top=pm.slice().sort((a,b)=>b.items.length-a.items.length||a.name.localeCompare(b.name,"pt-BR")).slice(0,15);
 $("#main").innerHTML=`<h2>Obras por autor / organizador no sistema</h2>${bars(top.map(p=>[p.name,p.items.length]))}
 ${user?`<h2>No meu acervo</h2>${bars(pm.filter(p=>p.mine).sort((a,b)=>b.mine-a.mine).slice(0,15).map(p=>[p.name,p.mine]))}`:""}
 <div class="h2row"><h2>Todos (${pm.length})</h2><button type="button" id="auexp">Exportar todos os autores (CSV)</button></div><input id="aq" type="search" placeholder="Buscar autor ou organizador" value="${esc(AQ)}"><div id="aul" style="margin-top:10px"></div>`;
 const draw=()=>{const q=norm(AQ);$("#aul").innerHTML=pm.filter(p=>!q||norm(p.name).includes(q)).sort((a,b)=>norm(a.name).localeCompare(norm(b.name))).slice(0,200).map(p=>{const i=auInfo(p.k);
  return `<div class="grp"><div class="av">${i.photo?`<img src="${esc(i.photo)}" referrerpolicy="no-referrer" alt="">`:""}</div><div class="gi"><button type="button" class="lk" data-au="${esc(p.k)}"><b>${esc(p.name)}</b></button><div class="m">${p.items.length} no sistema · ${p.w} como autor/organizador · ${p.o} como comentarista/articulista${p.c?` · ${p.c} como colaborador`:""}${user?` · ${p.mine} no meu acervo`:""}</div></div><button data-au="${esc(p.k)}">Informações e obras</button></div>`}).join("")||'<p class="m">Ninguém encontrado.</p>'};
 draw();$("#aq").oninput=e=>{AQ=e.target.value;draw()}}
function auDlg(k){const p=personMap().get(k)||{name:k,items:[]},i=auInfo(k),d=$("#dlg");d.className="";
 d.innerHTML=`<h2>${esc(p.name)}</h2><div class="pphero">${i.photo?`<div class="ppcv"><img src="${esc(i.photo)}" referrerpolicy="no-referrer" alt="" style="width:100%;border-radius:6px"></div>`:""}<div class="ppin">
 <p class="m">${[i.nationality,i.born&&"nasc. "+i.born,i.died&&"falec. "+i.died].filter(Boolean).map(esc).join(" · ")}</p>${i.site&&/^https?:/i.test(i.site)?`<p><a href="${esc(i.site)}" target="_blank" rel="noopener noreferrer">Site</a></p>`:""}
 <p class="desc">${esc(i.bio||"Sem biografia cadastrada.")}</p></div></div>
 ${statsHtml(p.items,"au")}<h3>Obras (${p.items.length})</h3><div>${p.items.map(e=>`<button type="button" class="lk" data-aw="${e.s}:${e.r.id}">${esc(label(e.r))}</button>`).join(" · ")}</div>
 ${user?`<fieldset><legend>Informações do autor</legend><div class="g"><label>Nacionalidade<input id="an" value="${esc(i.nationality||"")}"></label><label>Nascimento<input id="ab" value="${esc(i.born||"")}"></label><label>Falecimento<input id="ad" value="${esc(i.died||"")}"></label>
 <label>Foto (URL)<input id="ap" value="${esc(i.photo||"")}"></label><label class="full">Site<input id="as" value="${esc(i.site||"")}"></label><label class="full">Biografia<textarea id="abio" rows="5">${esc(i.bio||"")}</textarea></label></div></fieldset>`:""}
 <div class="ft"><button type="button" id="aw">Ver obras na lista</button><span class="sp"></span><button type="button" id="acl">Fechar</button>${user?'<button type="button" id="asv" class="pri">Salvar informações</button>':""}</div>`;
 d.showModal();$("#acl").onclick=()=>d.close();
 $$("[data-aw]",d).forEach(b=>b.onclick=()=>{const [s,id]=b.dataset.aw.split(":");d.close();showItem(s,+id)});
 $("#aw").onclick=()=>{d.close();FAC.forEach(([x])=>F[x]="");F.person=p.name;F.hits=null;F.q="";F.tipo="";F.status="";["#q","#ftp"].forEach(x=>$(x).value="");view="explorar";render();$("#adv").open=true;scrollTo(0,0)};
 if(user)$("#asv").onclick=async()=>{const ph=$("#ap").value.trim();if(ph&&!/^https?:\/\//i.test(ph))return toast("A foto deve ser um endereço http(s)");
  const o={...i,key:k,name:p.name,nationality:$("#an").value.trim(),born:$("#ab").value.trim(),died:$("#ad").value.trim(),photo:ph,site:$("#as").value.trim(),bio:$("#abio").value.trim()};
  try{if(i.id!=null)await putStrict("autores",o);else await store("autores").add(o);d.close();await load();toast("Informações salvas")}
  catch(er){toast("Não foi possível salvar: só o administrador ou quem cadastrou o autor pode alterar.")}}}
$("#main").addEventListener("click",e=>{const t=e.target.closest("[data-au]");if(t)auDlg(t.dataset.au)});
function related(s,r){const me=wk(r),mine=s==="c"?ownedOf(r):null,out=[],rest=everything().filter(e=>e.r!==r&&e.r!==mine&&wk(e.r)!==me),rev=r.tipo==="revista";
 if(rev){const t=norm(r.title),l=rest.filter(e=>e.r.tipo==="revista"&&norm(e.r.title)===t).sort(byEdition);if(l.length)out.push({h:`Outras edições de ${r.title}`,l,k:"ed"})}
 else{const cidOf=(x,sx)=>sx==="b"?x.catId:x.id,myc=cidOf(r,s),eds=everything().filter(e=>e.r!==r&&e.r!==mine&&wk(e.r)===me&&same(e.r)!==same(r)&&!(myc!=null&&cidOf(e.r,e.s)===myc)).sort(byEdition);if(eds.length)out.push({h:"Outras edições",l:eds,k:"ed2"})}
 const seen=new Set(),pp=x=>[...sp(x.authors),...sp(x.editors),...sp(x.translators),...sp(x.illustrators),...sp(x.contrib)];
 [...sp(r.authors),...sp(r.editors)].forEach(a=>{const k=akey(a);if(!k||seen.has(k)||seen.size>=4)return;seen.add(k);
  const l=rest.filter(e=>!(rev&&e.r.tipo==="revista"&&norm(e.r.title)===norm(r.title))&&pp(e.r).some(x=>akey(x)===k)).sort(byTitle);
  if(l.length)out.push({h:`Outras obras de ${nice(a)}`,l,k:"au"})});
 if(!rev&&r.collection){const k=ckey(r.collection),l=rest.filter(e=>e.r.tipo!=="revista"&&e.r.collection&&ckey(e.r.collection)===k).sort(byVol);
  if(l.length)out.push({h:`Outros livros da coleção ${r.collection}`,l,k:"co"})}
 return out}

/* ---------- Lançamentos e histórico de preços ---------- */
const LAUNCH_M=6; /* meses: obra publicada nos últimos 6 meses (ou no ano corrente, quando só há o ano) */
const isLaunch=b=>{if(b.tipo==="revista")return false;const s=String(b.pubDate||"").trim(),n=new Date();let y,m,x=s.match(/^(\d{4})(?:[-/](\d{1,2}))?/);
 if(x){y=+x[1];m=x[2]?+x[2]:0}else{x=s.match(/(\d{1,2})[/-](\d{4})$/);if(!x)return false;y=+x[2];m=+x[1]}
 if(!m)return y>=n.getFullYear();return (n.getFullYear()-y)*12+(n.getMonth()+1-m)<=LAUNCH_M};
const isbn10=n=>{n=String(n||"").replace(/[^\dX]/gi,"").toUpperCase();if(n.length===10)return n;if(!/^978\d{10}$/.test(n))return"";const b=n.slice(3,12);let s=0;[...b].forEach((c,i)=>s+=(+c)*(10-i));const k=(11-s%11)%11;return b+(k===10?"X":k)};
const keepaLink=r=>{const a=(r.buyUrl&&(amzParse(r.buyUrl)||{}).asin)||isbn10(r.isbn);return a?` <a href="https://keepa.com/#!product/12-${a}" target="_blank" rel="noopener noreferrer">Ver no Keepa</a> · <a href="https://www.amazon.com.br/dp/${a}" target="_blank" rel="noopener noreferrer">Ver na Amazon</a>`:""};
async function addPrice(cid,o){if(cid==null||!(+o.price>0)||!o.date)return;const price=Math.round(+o.price*100)/100;
 if(precos.some(p=>p.cat===cid&&p.date===o.date&&p.price===price&&(p.store||"")===(o.store||"")))return;
 const n={cat:cid,date:o.date,price,store:o.store||"",url:o.url||"",state:o.state||"",src:o.src||"manual"};
 try{n.id=await store("precos").add(n);precos.push(n)}catch{}}
const priceSvg=l=>{if(l.length<2)return"";const W=600,H=150,P=26,xs=l.map(p=>+new Date(p.date)),ys=l.map(p=>p.price),x0=Math.min(...xs),x1=Math.max(...xs),y0=Math.min(...ys),y1=Math.max(...ys),
 sx=t=>P+(x1===x0?0:(t-x0)/(x1-x0))*(W-2*P),sy=v=>H-P-(y1===y0?.5:(v-y0)/(y1-y0))*(H-2*P);
 return `<svg viewBox="0 0 ${W} ${H}" class="pch" role="img" aria-label="Histórico de preços"><polyline fill="none" stroke="currentColor" stroke-width="2" points="${l.map(p=>sx(+new Date(p.date)).toFixed(1)+","+sy(p.price).toFixed(1)).join(" ")}"/>${l.map(p=>`<circle cx="${sx(+new Date(p.date)).toFixed(1)}" cy="${sy(p.price).toFixed(1)}" r="3.5" fill="currentColor"><title>${fmtD(p.date)}: ${money(p.price)}</title></circle>`).join("")}<text x="4" y="12" font-size="11" fill="currentColor">${money(y1)}</text><text x="4" y="${H-6}" font-size="11" fill="currentColor">${money(y0)}</text></svg>`};
const priceOf=(s,r)=>{const cid=s==="c"?r.id:r.catId;return {cid,l:cid==null?[]:precos.filter(p=>p.cat===cid).sort((a,b)=>a.date<b.date?-1:1)}};
const priceSec=(s,r)=>{const {cid,l}=priceOf(s,r);if(cid==null)return"";const ps=l.map(p=>p.price);
 return `<section class="ppsec"><div class="pph"><h3>Histórico de preços</h3><button type="button" class="lk" data-act="price">${user?"Registrar / ver detalhes":"Ver detalhes"}</button></div>${l.length?`<p class="m">Último: <b>${money(ps[ps.length-1])}</b> (${fmtD(l[l.length-1].date)}) · menor ${money(Math.min(...ps))} · maior ${money(Math.max(...ps))} · ${l.length} registro(s)</p>${priceSvg(l)}`:'<p class="m">Sem registros de preço ainda.</p>'}</section>`};
function priceDlg(s,id,r){const {cid,l}=priceOf(s,r),d=$("#dlg");if(cid==null)return toast("Sincronize o livro com a biblioteca primeiro");d.className="";const ps=l.map(p=>p.price);
 d.innerHTML=`<h2>Preços — ${esc(label(r))}</h2>${ps.length?`<div class="kpis"><div class="kpi"><b>${money(ps[ps.length-1])}</b><span>Último (${fmtD(l[l.length-1].date)})</span></div><div class="kpi"><b>${money(Math.min(...ps))}</b><span>Menor</span></div><div class="kpi"><b>${money(Math.max(...ps))}</b><span>Maior</span></div><div class="kpi"><b>${money(ps.reduce((a,b)=>a+b,0)/ps.length)}</b><span>Média de ${ps.length}</span></div></div>`:'<p class="m">Nenhum preço registrado ainda.</p>'}
 ${priceSvg(l)}<div>${l.slice().reverse().map(p=>`<div class="ri"><span>${fmtD(p.date)} — <b>${money(p.price)}</b>${p.store?" · "+esc(p.store):""}${p.state?" · "+esc(p.state):""}${p.src&&p.src!=="manual"?` <span class="m">(${esc(p.src)})</span>`:""}${/^https?:\/\//i.test(p.url||"")?` · <a href="${esc(p.url)}" target="_blank" rel="noopener noreferrer">link</a>`:""}</span>${user?`<button type="button" class="dg" data-pd="${p.id}">Excluir</button>`:""}</div>`).join("")}</div>
 ${user?`<fieldset><legend>Registrar preço</legend><div class="g"><label>Data<input id="pdt" type="date" value="${today()}"></label><label>Preço (R$)<input id="ppr" type="number" step="0.01" min="0"></label><label>Loja<input id="pst" list="stores" value="${esc(storeName(r.buyUrl)||"Amazon")}"></label><label>Estado<select id="pse"><option>Novo</option><option>Seminovo</option><option>Usado</option></select></label><label class="full">Link (opcional)<input id="pur" type="url" value="${esc(r.buyUrl||"")}"></label></div></fieldset>`:'<p class="m">Entre para registrar preços.</p>'}
 <p class="m">O histórico é compartilhado e alimentado por compras registradas, pelo favorito da Amazon e por registros manuais; o app não consulta a Amazon sozinho.${keepaLink(r)}</p>
 <div class="ft"><span class="sp"></span><button type="button" id="pcl">Voltar</button>${user?'<button type="button" id="psv" class="pri">Registrar</button>':""}</div>`;
 d.open||d.showModal();$("#pcl").onclick=()=>showItem(s,id);
 $$("[data-pd]",d).forEach(b=>b.onclick=async()=>{const pid=+b.dataset.pd;try{const x=must(await sb.from("precos").delete().eq("id",pid).select("id"));if(!x.length)return toast("Só o administrador ou quem registrou pode excluir");precos=precos.filter(p=>p.id!==pid);priceDlg(s,id,r)}catch(e){toast("Não foi possível excluir")}});
 if(user)$("#psv").onclick=async()=>{const price=parseFloat($("#ppr").value),url=$("#pur").value.trim();if(!(price>0))return toast("Informe o preço");if(url&&!/^https?:\/\//i.test(url))return toast("O link deve começar com http(s)");
  await addPrice(cid,{date:$("#pdt").value||today(),price,store:$("#pst").value.trim(),state:$("#pse").value,url,src:"manual"});priceDlg(s,id,r)}}

async function copyToCat(list){if(!user)return;let n=0,ex=0;toast("Copiando para o catálogo…");
 for(const b of list){const had=b.catId!=null&&catalog.some(c=>c.id===b.catId);await pushCat(b);had?ex++:n++}
 await load();toast(`${n} copiado(s) para o catálogo${ex?`, ${ex} já estavam lá (dados conferidos)`:""}`)}

/* ---------- Garantias: lista de desejo só com livro do catálogo; edição reflete onde o livro estiver salvo ---------- */
async function ensureCat(b){let c=b.catId!=null?catalog.find(x=>x.id===b.catId):null;
 if(!c)c=catalog.find(x=>(b.isbn&&digits(x.isbn)===digits(b.isbn))||same(x)===same(b));
 if(!c){const n={added:today(),...shared(b),sy:1};n.id=await store("catalog").add(n);catalog.push(n);c=n}
 b.catId=c.id;return c}
async function propagate(list){const ch=[];for(const c of list)for(const b of books)if(b.catId===c.id||(b.catId==null&&same(b)===same(c))){b.catId=c.id;Object.assign(b,shared(c));b.detach=false;if(!ch.includes(b))ch.push(b)}
 if(ch.length)await store("books").putMany(ch)}
/* página de coleções em carrossel */
let CQ="";
function vColecoes(){const m=new Map();everything().forEach(e=>{const n=String(e.r.collection||"").trim();if(!n)return;const k=ckey(n);let g=m.get(k);if(!g)m.set(k,g={n,l:[]});g.l.push(e)});
 const gs=[...m.values()].sort((a,b)=>norm(a.n).localeCompare(norm(b.n)));
 $("#main").innerHTML=`<h2 style="margin-top:0">Coleções (${gs.length})</h2><input id="cq" type="search" placeholder="Buscar coleção" aria-label="Buscar coleção" value="${esc(CQ)}"><div id="cl" style="margin-top:14px"></div>`;
 const draw=()=>{const q=norm(CQ);$("#cl").innerHTML=gs.filter(g=>!q||norm(g.n).includes(q)).map(g=>{const l=g.l.slice().sort(byVol),own=l.filter(e=>e.s==="b"&&!e.r.wish).length;
  return `<section class="colc"><h3>${esc(g.n)} <span class="m">(${l.length} ${l.length===1?"obra":"obras"}${user?` · ${own} no meu acervo`:""})</span></h3><div class="car"><button type="button" class="cn" data-cs="-1" aria-label="Anterior">‹</button><div class="ctrack">${l.map(e=>`<div class="ci" data-ci="${e.s}:${e.r.id}" tabindex="0" role="button"><div class="cw">${cover(e.r)}${e.s==="b"&&!e.r.wish?'<span class="cb ok">No acervo</span>':e.s==="b"?'<span class="cb">Desejo</span>':""}</div><div class="pprt">${esc(label(e.r))}</div></div>`).join("")}</div><button type="button" class="cn" data-cs="1" aria-label="Próximo">›</button></div></section>`}).join("")||'<div class="empty">Nenhuma coleção encontrada. Preencha o campo “Coleção” nos livros.</div>'};
 draw();$("#cq").oninput=e=>{CQ=e.target.value;draw()}}
$("#main").addEventListener("click",e=>{const b=e.target.closest("[data-cs]");if(b){const t=b.parentElement.querySelector(".ctrack");t.scrollBy({left:+b.dataset.cs*t.clientWidth*.85,behavior:"smooth"});return}
 const c=e.target.closest("[data-ci]");if(c){const [s,i]=c.dataset.ci.split(":");showItem(s,+i)}});
$("#main").addEventListener("keydown",e=>{if(e.key==="Enter"){const c=e.target.closest("[data-ci]");if(c)c.click()}});

/* ---------- Edições, comparação, editoras, gerenciamento ---------- */
const workEds=(s,r)=>{const myc=s==="b"?r.catId:r.id;return everything().filter(e=>e.r!==r&&wk(e.r)===wk(r)&&same(e.r)!==same(r)&&!(myc!=null&&(e.s==="b"?e.r.catId:e.r.id)===myc))};
const edSec=(s,r)=>{if(r.tipo==="revista")return"";const L=[{s,r,cur:1},...workEds(s,r)].sort(byEdition),th=x=>x.r.cover?`<img src="${esc(x.r.cover)}" referrerpolicy="no-referrer" alt="" style="width:26px;aspect-ratio:2/3;object-fit:cover;border-radius:3px">`:"";
 return `<section class="ppsec"><div class="pph"><h3>Edições e ISBNs <span class="m">(${L.length})</span></h3></div><div class="tbw" style="max-height:none"><table class="tbl dn"><thead><tr><th></th><th>Edição</th><th>Formato</th><th>ISBN</th><th>Ano</th></tr></thead><tbody>${L.map(x=>`<tr${x.cur?' style="font-weight:600"':""}><td>${th(x)}</td><td>${x.cur?esc(x.r.edition||"—")+" (este)":`<button type="button" class="lk" data-open="${x.s}:${x.r.id}">${esc(x.r.edition||"abrir")}</button>`}</td><td>${esc(x.r.format||"—")}</td><td>${esc(x.r.isbn||"—")}</td><td>${esc(yr(x.r)||"—")}</td></tr>`).join("")}</tbody></table></div>
 <p class="m">Cada ISBN é uma edição ou formato, com capa, formato e ano próprios.</p><div class="homeq"><button type="button" class="pri" data-act="isbned">Adicionar edição, tradução ou original</button><button type="button" class="lk" data-act="newed">Adicionar outra edição (formulário completo)</button><button type="button" class="lk" data-act="linked">Vincular edição existente</button>${r.work?'<button type="button" class="lk" data-act="unlink">Desvincular</button>':""}</div></section>`};
async function addSel(wish){const l=catalog.filter(c=>sel.has(c.id));if(!l.length)return toast("Selecione itens primeiro");const arr=[];let dup=0;
 for(const c of l){if(ownedOf(c)){dup++;continue}arr.push(toBook(c,{wish}))}
 if(arr.length)await store("books").addMany(arr);sel.clear();selMode=false;await load();toast(`${arr.length} adicionado(s) ${wish?"à lista de desejo":"ao acervo"}${dup?`, ${dup} já estavam no seu acervo`:""}`)}
$("#selw").onclick=()=>addSel(true);$("#selo").onclick=()=>addSel(false);$("#selcmp").onclick=compare;
function compare(){const ex=view==="explorar",l=[...sel].map(i=>(ex?catalog:books).find(x=>x.id===i)).filter(Boolean);
 if(l.length<2||l.length>4)return toast("Selecione de 2 a 4 livros para comparar");
 const pr=b=>priceOf(ex?"c":"b",b).l,nm=f=>b=>esc(sp(b[f]).map(nice).join(", ")),
 R=[["Capa",b=>`<div class="cmpc">${cover(b)}</div>`],["Título",b=>esc(label(b))],["Autores",nm("authors")],["Organizadores",nm("editors")],["Tradutores",nm("translators")],["Editora",b=>esc(b.publisher)],["Edição",b=>esc(b.edition)],["Data de publicação",b=>esc(fmtPub(b.pubDate))],["Páginas",b=>b.pages||""],
 ["Formato",b=>esc(b.format)],["Idioma",b=>esc(b.language)],["ISBN",b=>esc(b.isbn)],["Coleção",b=>esc(b.collection)],["Categorias",b=>esc(sp(b.categories).join(", "))],["Etiquetas",b=>esc([...new Set([...(b.tags||[]),...(b.ctags||[])])].join(", "))],
 ["Último preço",b=>{const p=pr(b);return p.length?money(p[p.length-1].price):""}],["Menor preço",b=>{const p=pr(b);return p.length?money(Math.min(...p.map(x=>x.price))):""}]],d=$("#dlg");d.className="";
 d.innerHTML=`<h2>Comparar livros</h2><p class="m">Linhas com diferenças ficam destacadas.</p><div style="overflow-x:auto"><table class="cmp">${R.map(([n,f])=>{const v=l.map(f);return `<tr class="${n!=="Capa"&&new Set(v).size>1?"df":""}"><th>${n}</th>${v.map(x=>`<td>${x||"—"}</td>`).join("")}</tr>`}).join("")}</table></div><div class="ft"><span class="sp"></span><button type="button" id="cmx" class="pri">Fechar</button></div>`;
 d.showModal();$("#cmx").onclick=()=>d.close()}
/* estatísticas (autor / editora) */
const statsHtml=(its,mode)=>{const rs=its.map(e=>e.r),pg=rs.reduce((a,b)=>a+(+b.pages||0),0),ys=rs.map(b=>parseInt(b.pubDate)).filter(Boolean),rt=its.filter(e=>e.s==="b"&&e.r.rating).map(e=>e.r.rating),
 top=(f,n)=>[...tally(rs.flatMap(f))].sort((a,b)=>b[1]-a[1]).slice(0,n);
 return `<div class="kpis">${[["Obras",its.length],["No meu acervo",user?its.filter(e=>e.s==="b"&&!e.r.wish).length:"—"],["Páginas somadas",pg||"—"],["Período",ys.length?(Math.min(...ys)===Math.max(...ys)?Math.min(...ys):Math.min(...ys)+"–"+Math.max(...ys)):"—"],["Nota média",rt.length?(rt.reduce((a,b)=>a+b,0)/rt.length).toFixed(1):"—"]].map(([l,v])=>`<div class="kpi"><b>${v}</b><span>${l}</span></div>`).join("")}</div>
 <h3>Categorias</h3>${bars(top(b=>sp(b.categories),8))}<h3>Por década</h3>${bars(top(b=>{const y=parseInt(b.pubDate);return y?[Math.floor(y/10)*10+"s"]:[]},8))}
 ${mode==="au"?`<h3>Editoras</h3>${bars(top(b=>[b.publisher].filter(Boolean),6))}`:`<h3>Autores</h3>${bars(top(b=>sp(b.authors).map(nice),8))}`}`};
/* editoras */
const pubMap=()=>{const m=new Map();everything().forEach(e=>{const n=String(e.r.publisher||"").trim();if(!n)return;const k=norm(n);let p=m.get(k);if(!p)m.set(k,p={k,name:n,items:[]});p.items.push(e)});return m};
let PQ="";
function vEditoras(){const pm=[...pubMap().values()],top=pm.slice().sort((a,b)=>b.items.length-a.items.length).slice(0,15);
 $("#main").innerHTML=`<h2 style="margin-top:0">Obras por editora</h2>${bars(top.map(p=>[p.name,p.items.length]))}<div class="h2row"><h2>Todas (${pm.length})</h2><button type="button" id="puexp">Exportar todas as editoras (CSV)</button></div><input id="pq" type="search" placeholder="Buscar editora" value="${esc(PQ)}"><div id="pul" style="margin-top:10px"></div>`;
 const draw=()=>{const q=norm(PQ);$("#pul").innerHTML=pm.filter(p=>!q||norm(p.name).includes(q)).sort((a,b)=>norm(a.name).localeCompare(norm(b.name))).slice(0,300).map(p=>`<div class="grp"><div class="gi"><button type="button" class="lk" data-pu="${esc(p.k)}"><b>${esc(p.name)}</b></button><div class="m">${p.items.length} obra(s)${user?` · ${p.items.filter(e=>e.s==="b"&&!e.r.wish).length} no meu acervo`:""}</div></div></div>`).join("")||'<p class="m">Nenhuma editora encontrada.</p>'};
 draw();$("#pq").oninput=e=>{PQ=e.target.value;draw()}}
function pubDlg(k){const p=pubMap().get(k);if(!p)return;const d=$("#dlg");d.className="";
 d.innerHTML=`<h2>${esc(p.name)}</h2>${statsHtml(p.items,"pu")}<h3>Obras (${p.items.length})</h3><div>${p.items.map(e=>`<button type="button" class="lk" data-aw="${e.s}:${e.r.id}">${esc(label(e.r))}</button>`).join(" · ")}</div><div class="ft"><button type="button" id="pw">Ver obras na lista</button><span class="sp"></span><button type="button" id="pcl2" class="pri">Fechar</button></div>`;
 d.showModal();$("#pcl2").onclick=()=>d.close();
 $$("[data-aw]",d).forEach(b=>b.onclick=()=>{const [s,id]=b.dataset.aw.split(":");d.close();showItem(s,+id)});
 $("#pw").onclick=()=>{d.close();FAC.forEach(([x])=>F[x]="");F.publisher=p.name;F.hits=null;F.q="";F.tipo="";F.status="";["#q","#ftp"].forEach(x=>$(x).value="");view="explorar";render();$("#adv").open=true;scrollTo(0,0)}}
$("#main").addEventListener("click",e=>{const t=e.target.closest("[data-pu]");if(t)pubDlg(t.dataset.pu)});
/* painel de gerenciamento: mesclar autores, editoras, categorias, etiquetas e livros */
let GM={k:"person",q:"",dup:false},gmSel=new Set(),gmGroups=[];
const dupKey=n=>norm(n).replace(/[^a-z0-9 ]/g," ").split(/\s+/).filter(Boolean).sort().join(" ");
const gmItems=()=>{const m=new Map(),add=n=>{n=String(n||"").trim();if(n)m.set(n,(m.get(n)||0)+1)};
 everything().forEach(({r})=>{if(GM.k==="person")["authors","translators","editors","illustrators","contrib"].forEach(k=>sp(r[k]).forEach(add));else if(GM.k==="publisher")add(r.publisher);else if(GM.k==="category")sp(r.categories).forEach(add);else[...(r.tags||[]),...(r.ctags||[])].forEach(add)});return m};
function vGerenciar(){const K=[["person","Pessoas (autores, comentaristas, tradutores…)"],["publisher","Editoras"],["category","Categorias"],["tag","Etiquetas"],["book","Livros duplicados"],["table","Tabela de dados"]];
 let h=`<div class="seg">${K.map(([k,l])=>`<button type="button" data-gk="${k}" class="${GM.k===k?"on":""}">${l}</button>`).join("")}</div>`;
 if(GM.k==="table")h+=gtHtml();else if(GM.k==="book"){const g=new Map(),put=(k,c)=>{if(!k)return;if(!g.has(k))g.set(k,[]);g.get(k).push(c)};catalog.forEach(c=>{put("s:"+same(c),c);put(digits(c.isbn)?"i:"+digits(c.isbn):"",c)});
  const seen=new Set();gmGroups=[...g.values()].filter(a=>a.length>1).filter(a=>{const k=a.map(x=>x.id).sort().join();if(seen.has(k))return false;seen.add(k);return true});
  h+=`<p class="m">${gmGroups.length} grupo(s) de possíveis duplicados no catálogo (mesmo ISBN, ou mesmo título, autores e edição). ${admin?"Escolha qual manter: os dados que faltarem, preços e vínculos dos outros passam para ele.":"Só o administrador pode mesclar livros do catálogo."}</p>`+
  gmGroups.map((a,gi)=>`<div class="shelf"><h3 style="margin:0 0 6px">${esc(label(a[0]))}</h3>${a.map((c,i)=>`<label class="ri"><input type="radio" name="keep${gi}" value="${c.id}" ${i===0?"checked":""} style="width:auto"><span>${esc(label(c))} — ${esc(sp(c.authors).map(nice).join(", "))} · ${esc(c.publisher||"")} · ISBN ${esc(c.isbn||"—")}</span></label>`).join("")}<button type="button" class="pri" data-mb="${gi}" ${admin?"":"disabled"}>Mesclar mantendo o marcado</button></div>`).join("")||'<div class="empty">Nenhum duplicado encontrado.</div>'}
 else{const m=gmItems(),q=norm(GM.q),cnt=new Map();[...m.keys()].forEach(n=>cnt.set(dupKey(n),(cnt.get(dupKey(n))||0)+1));
  let rows=[...m].filter(([n])=>!q||norm(n).includes(q)).map(([n,c])=>({n,c,k:dupKey(n),d:cnt.get(dupKey(n))>1}));
  rows=GM.dup?rows.filter(r=>r.d).sort((a,b)=>a.k.localeCompare(b.k)):rows.sort((a,b)=>norm(a.n).localeCompare(norm(b.n)));
  h+=`<div class="gf"><input id="gmq" type="search" placeholder="Buscar" value="${esc(GM.q)}"><label class="ck2"><input type="checkbox" id="gmd" ${GM.dup?"checked":""}> Só prováveis duplicados</label><button type="button" id="gmm" class="pri">Mesclar / renomear selecionados</button>${GM.k==="tag"?'<button type="button" id="gmres">Resgatar minhas etiquetas do acervo para o catálogo</button>':""}</div>
  <p class="m">${rows.length} itens. ${admin?"Como administrador, a mudança vale para o catálogo e para o seu acervo.":"Você altera o seu acervo e os itens do catálogo que cadastrou."}</p>`+
  rows.slice(0,400).map(r=>`<label class="grp"><input type="checkbox" data-gm="${esc(r.n)}" ${gmSel.has(r.n)?"checked":""} style="width:auto"><span class="gi">${esc(r.n)}</span>${r.d?'<span class="chip on">possível duplicado</span>':""}<span class="m">${r.c}</span></label>`).join("")}
 $("#main").innerHTML=h}
function gmDlg(){const ns=[...gmSel];if(!ns.length)return toast("Marque os nomes que quer mesclar ou renomear");const d=$("#dlg");d.className="";
 d.innerHTML=`<h2>${ns.length>1?"Mesclar "+ns.length+" nomes":"Renomear"}</h2><p class="m">Escolha o nome final ou digite outro. Todos os livros com os nomes marcados passam a usar o nome final.</p>${ns.map((n,i)=>`<label class="ck2" style="margin:4px 0"><input type="radio" name="gt" value="${i}" ${i===0?"checked":""} style="width:auto"> ${esc(n)}</label>`).join("")}<label style="display:block;margin-top:10px">Ou digite outro nome<input id="gto"></label><div class="ft"><span class="sp"></span><button type="button" id="gx">Cancelar</button><button type="button" id="gok" class="pri">Aplicar</button></div>`;
 d.showModal();$("#gx").onclick=()=>d.close();
 $("#gok").onclick=async()=>{const to=$("#gto").value.trim()||ns[+(d.querySelector("input[name=gt]:checked")||{value:0}).value];if(ns.length===1&&to===ns[0])return toast("Digite um nome diferente");d.close();await gmApply(GM.k,ns,to);gmSel.clear()}}
async function gmApply(kind,froms,to){const key=x=>kind==="person"?akey(x):norm(x),set=new Set(froms.map(key)),
 FS=kind==="person"?["authors","translators","editors","illustrators","contrib"]:kind==="publisher"?["publisher"]:kind==="category"?["categories"]:["tags","ctags"],isA=k=>k==="tags"||k==="ctags";
 const upd=b=>{let ch=false;FS.forEach(k=>{const raw=isA(k)?(b[k]||[]):k==="publisher"?[b[k]].filter(Boolean):sp(b[k]);if(!raw.some(x=>set.has(key(x))))return;
  const out=[];raw.forEach(x=>{const y=set.has(key(x))?to:x;if(!out.some(z=>key(z)===key(y)))out.push(y)});b[k]=k==="publisher"?out[0]:isA(k)?out:out.join("; ");ch=true});return ch};
 toast("Aplicando…");const cc=admin?catalog.filter(upd):[],bb=books.filter(upd);cc.forEach(c=>c.sy=1);
 try{if(cc.length)await store("catalog").putMany(cc);if(bb.length)await store("books").putMany(bb);if(!admin)for(const b of bb)await pushCat(b);
  if(kind==="person"){const tk=akey(to);for(const f of froms){const fk=akey(f);if(fk===tk)continue;const row=autores.find(a=>a.key===fk);if(row&&!autores.some(a=>a.key===tk)){try{await putStrict("autores",{...row,key:tk,name:nice(to)})}catch{}}}}
  await load();toast(`Pronto: ${cc.length} item(ns) do catálogo e ${bb.length} do seu acervo atualizados`)}catch(e){toast("Não consegui concluir: "+(e.message||e));await load()}}
async function gmRescue(){const ch=[];books.forEach(b=>{if(!(b.tags||[]).length||b.catId==null)return;const c=catalog.find(x=>x.id===b.catId);if(!c)return;const u=[...new Set([...(c.ctags||[]),...b.tags])];if(u.length!==(c.ctags||[]).length){c.ctags=u;c.sy=1;ch.push(c)}});
 if(!ch.length)return toast("Nada novo para resgatar");if(!admin){await load();return toast("Só o administrador pode gravar etiquetas no catálogo")}
 try{await store("catalog").putMany(ch);await propagate(ch);await load();toast(`${ch.length} itens do catálogo receberam etiquetas do seu acervo`)}catch(e){toast("Não consegui gravar: "+(e.message||e))}}
async function gmMergeGroup(gi){if(!admin)return;const a=gmGroups[gi],keep=+(document.querySelector(`input[name=keep${gi}]:checked`)||{}).value,drops=a.map(x=>x.id).filter(i=>i!==keep);if(!keep||!drops.length)return;
 if(!confirm(`Mesclar ${a.length} itens em um só? Os outros serão removidos do catálogo.`))return;toast("Mesclando…");
 try{const k=catalog.find(c=>c.id===keep),ds=drops.map(i=>catalog.find(c=>c.id===i)).filter(Boolean);
  ds.forEach(d=>{SH.forEach(f=>{if((k[f]===undefined||k[f]===""||(Array.isArray(k[f])&&!k[f].length))&&d[f])k[f]=d[f]});k.ctags=[...new Set([...(k.ctags||[]),...(d.ctags||[])])]});k.sy=1;await putStrict("catalog",k);
  for(const d of ds)for(const p of precos.filter(x=>x.cat===d.id))await addPrice(keep,p);
  const dk=drops.map(i=>"c:"+i),fix=x=>{let ch=false;(x.refs||[]).forEach(r=>{if(dk.includes(r.k)){r.k="c:"+keep;ch=true}});return ch};
  const bc=books.filter(b=>drops.includes(b.catId)),br=books.filter(fix),cr=catalog.filter(fix);bc.forEach(b=>b.catId=keep);
  const bs=[...new Set([...bc,...br])];if(bs.length)await store("books").putMany(bs);if(cr.length)await store("catalog").putMany(cr);
  await store("catalog").delMany(drops);await load();toast("Itens mesclados")}catch(e){toast("Não consegui mesclar: "+(e.message||e));await load()}}
$("#main").addEventListener("click",e=>{const t=e.target,k=t.closest("[data-gk]");if(k){GM.k=k.dataset.gk;GM.q="";gmSel.clear();return vGerenciar()}
 if(t.id==="gmm")return gmDlg();if(t.id==="gmres")return gmRescue();const mb=t.closest("[data-mb]");if(mb)gmMergeGroup(+mb.dataset.mb)});
$("#main").addEventListener("change",e=>{const t=e.target;if(t.dataset&&t.dataset.gm!==undefined){t.checked?gmSel.add(t.dataset.gm):gmSel.delete(t.dataset.gm)}if(t.id==="gmd"){GM.dup=t.checked;vGerenciar()}});
$("#main").addEventListener("input",e=>{if(e.target.id==="gmq"){GM.q=e.target.value;vGerenciar();const i=$("#gmq");i.focus();i.setSelectionRange(i.value.length,i.value.length)}});

/* ---------- Vincular livros já existentes como edições da mesma obra ---------- */
const wk=b=>b.work?"w:"+b.work:workKey(b);
async function linkEditions(recs,quiet){const cats=[];
 for(const r of recs){const c=books.includes(r)?(catalog.find(x=>x.id===r.catId)||await ensureCat(r)):r;if(c&&!cats.includes(c))cats.push(c)}
 const keys=new Set(cats.map(wk)),grp=catalog.filter(c=>keys.has(wk(c))),id=cats.map(c=>c.work).find(Boolean)||"w"+Date.now().toString(36);let fail=0;
 grp.forEach(c=>{c.work=id;c.sy=1});
 try{if(admin)await store("catalog").putMany(grp);else for(const c of grp){try{await putStrict("catalog",c)}catch{fail++}}}catch(e){toast("Não consegui vincular: "+(e.message||e));return id}
 await propagate(grp);await load();if(!quiet)toast(fail?`Vinculado no seu acervo; ${fail} item(ns) do catálogo só o administrador (ou quem os cadastrou) pode alterar`:"Edições vinculadas");return id}
async function unlinkEdition(r){const c=books.includes(r)?catalog.find(x=>x.id===r.catId):r;if(!c)return;c.work="u"+c.id+Date.now().toString(36);c.sy=1;
 try{await putStrict("catalog",c)}catch(e){return toast("Só o administrador (ou quem cadastrou) pode desvincular: "+(e.message||e))}
 await propagate([c]);await load();toast("Item desvinculado das outras edições")}
function edLinkDlg(s,r){const d=$("#dlg");d.className="";let res=[];
 d.innerHTML=`<h2>Vincular edição já existente</h2><p class="m">Busque um livro que já está no sistema e vincule-o como outra edição de “${esc(label(r))}”. Os dois passam a aparecer juntos, mesmo com títulos ou autores escritos de outro jeito.</p><input id="elq" type="search" placeholder="Título, autor ou ISBN"><div id="elr" style="margin-top:8px"></div><div class="ft"><span class="sp"></span><button type="button" id="elx">Voltar</button></div>`;
 d.open||d.showModal();$("#elx").onclick=()=>showItem(s,r.id);const mine=s==="c"?ownedOf(r):null;
 $("#elq").oninput=e=>{const q=norm(e.target.value.trim());res=q.length<2?[]:everything().filter(x=>x.r!==r&&x.r!==mine&&x.r.tipo!=="revista"&&norm([x.r.title,x.r.authors,x.r.isbn,x.r.edition,x.r.publisher].join(" ")).includes(q)).slice(0,15);
  $("#elr").innerHTML=res.map((x,i)=>`<button type="button" data-el="${i}" style="display:block;width:100%;text-align:left;margin-bottom:4px">${esc(label(x.r))} <span class="m">— ${esc(sp(x.r.authors).map(nice).join(", "))} · ${esc(x.r.publisher||"")} · ISBN ${esc(x.r.isbn||"—")}</span></button>`).join("")||'<p class="m">Digite ao menos 2 letras.</p>'};
 $("#elr").onclick=async e=>{const b=e.target.closest("[data-el]");if(!b)return;await linkEditions([r,res[+b.dataset.el].r]);showItem(s,r.id)}}
$("#sele").onclick=()=>{const l=(view==="explorar"?catalog:books).filter(x=>sel.has(x.id));if(l.length<2)return toast("Selecione 2 ou mais livros");linkEditions(l).then(()=>{sel.clear();selMode=false;render()})};

/* ---------- Pergunta de edição, tabela de dados, preferências de tela ---------- */
async function askEdition(m,isB){if(m.tipo==="revista")return;const me=isB?catalog.find(c=>c.id===m.catId):m;if(!me)return;
 const cand=catalog.find(c=>c!==me&&workKey(c)===workKey(me)&&wk(c)!==wk(me));if(!cand)return;
 if(confirm(`Já existe “${label(cand)}” (${cand.edition||"1ª ed."}${cand.publisher?", "+cand.publisher:""}) no sistema.\n\nEste livro é OUTRA EDIÇÃO dele?\nOK = vincular como outra edição (ajuste o número da edição depois, se precisar).\nCancelar = é um livro diferente.`))await linkEditions([cand,me],true)}
let GT={src:"c",q:"",blank:"",only:false,n:150};
const GTC=[["title","Título"],["authors","Autores"],["editors","Organizadores"],["publisher","Editora"],["edition","Edição"],["pubDate","Data de publicação"],["pages","Páginas"],["isbn","ISBN"],["language","Idioma"],["format","Formato"],["categories","Categorias"],["ctags","Etiquetas"],["collection","Coleção"],["contents","Sumário"],["cover","Capa"],["description","Descrição"]];
const gtBlank=(b,k)=>{const v=b[k];return Array.isArray(v)?!v.length:v==null||String(v).trim()===""};
const gtNa=(b,k)=>b.tipo==="revista"?["authors","edition","isbn","collection"].includes(k):k==="editors";
function gtHtml(){const src=GT.src==="b"?books:catalog,q=norm(GT.q);let rows=src.filter(b=>!q||norm([b.title,b.authors,b.isbn,b.publisher].join(" ")).includes(q));
 const miss={};GTC.forEach(([k])=>miss[k]=rows.filter(b=>!gtNa(b,k)&&gtBlank(b,k)).length);
 if(GT.blank)rows=rows.filter(b=>!gtNa(b,GT.blank)&&gtBlank(b,GT.blank));if(GT.only)rows=rows.filter(b=>GTC.some(([k])=>!gtNa(b,k)&&gtBlank(b,k)));
 rows.sort((a,b)=>norm(a.title).localeCompare(norm(b.title)));
 const cell=(b,k)=>{const v=b[k];if(k==="cover")return"✓";if(k==="pubDate")return esc(fmtPub(v));if(k==="description")return esc(String(v).slice(0,40))+(String(v).length>40?"…":"");if(k==="contents")return v.length+" itens";if(Array.isArray(v))return esc(v.join(", "));if(k==="authors"||k==="editors")return esc(sp(v).map(nice).join(", "));return esc(v)};
 return `<div class="gf"><select id="gtsrc" aria-label="Origem"><option value="c" ${GT.src==="c"?"selected":""}>Catálogo</option><option value="b" ${GT.src==="b"?"selected":""}>Meu acervo</option></select><input id="gtq" type="search" placeholder="Buscar título, autor, ISBN ou editora" value="${esc(GT.q)}">
 <select id="gtb" aria-label="Campo em branco"><option value="">Qualquer campo</option>${GTC.map(([k,l])=>`<option value="${k}" ${GT.blank===k?"selected":""}>Em branco: ${l} (${miss[k]})</option>`).join("")}</select>
 <label class="ck2"><input type="checkbox" id="gto" ${GT.only?"checked":""}> Só linhas com algum campo em branco</label></div>
 <p class="m">${rows.length} livro(s). Células em vermelho estão em branco; cinza = não se aplica ao tipo do item.</p>
 <div class="tbw"><table class="tbl"><thead><tr><th></th>${GTC.map(([k,l])=>`<th>${l}${miss[k]?` <span class="m">(${miss[k]} vazios)</span>`:""}</th>`).join("")}</tr></thead><tbody>${rows.slice(0,GT.n).map(b=>`<tr><td><button type="button" class="lk" data-ge="${b.id}">Editar</button></td>${GTC.map(([k])=>{const na=gtNa(b,k),bl=!na&&gtBlank(b,k);return `<td class="${na?"na":bl?"bl":""}">${na?"":bl?"—":cell(b,k)}</td>`}).join("")}</tr>`).join("")}</tbody></table></div>${rows.length>GT.n?`<p><button type="button" id="gtmore">Mostrar mais</button></p>`:""}`}
$("#main").addEventListener("input",e=>{if(e.target.id==="gtq"){GT.q=e.target.value;GT.n=150;vGerenciar();const i=$("#gtq");i.focus();i.setSelectionRange(i.value.length,i.value.length)}});
$("#main").addEventListener("change",e=>{const t=e.target;if(t.id==="gtsrc"){GT.src=t.value;GT.n=150;vGerenciar()}else if(t.id==="gtb"){GT.blank=t.value;GT.n=150;vGerenciar()}else if(t.id==="gto"){GT.only=t.checked;GT.n=150;vGerenciar()}});
$("#main").addEventListener("click",e=>{if(e.target.id==="gtmore"){GT.n+=150;vGerenciar();return}const g=e.target.closest("[data-ge]");if(g)edit(+g.dataset.ge,GT.src==="b"?"books":"catalog")});
document.addEventListener("keydown",e=>{if(e.key==="/"&&!e.ctrlKey&&!e.metaKey&&!/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)&&!$("#dlg").open&&!$("#tools").hidden){e.preventDefault();$("#q").focus()}});

/* ---------- Barra de ferramentas, tabela, ordenação por tela ---------- */
const UI=(()=>{try{const u=JSON.parse(localStorage.getItem("ui"))||{};u.sorts=u.sorts||{};return u}catch{return{sorts:{}}}})();
const saveUI=()=>{try{localStorage.setItem("ui",JSON.stringify({sorts:UI.sorts,mode,sideOn,tbl:UI.tbl,gb:GB}))}catch{}};
if(["grade","lista","tabela","grupos"].includes(UI.mode))mode=UI.mode;if(typeof UI.sideOn==="boolean")sideOn=UI.sideOn;
const DEF={livros:"pdate",desejos:"cad",explorar:"cad"};let lastV=null;
function syncSort(){if(view===lastV)return;lastV=view;const s=UI.sorts[view]||DEF[view];if(s&&SK[s]){F.sort=s;$("#so").value=s}}
$("#so").addEventListener("change",e=>{UI.sorts[view]=e.target.value;saveUI()});
function uiFilters(){const ch=[];if(F.tipo)ch.push(["tipo",{livro:"Só livros",revista:"Só revistas",biblia:"Só bíblias"}[F.tipo]||F.tipo]);if(F.status&&view!=="explorar")ch.push(["status","Status: "+F.status]);if(F.launch)ch.push(["launch","Lançamentos"]);
 FAC.forEach(([k,l])=>{if(F[k])ch.push([k,l+": "+(F[k]==="__vazio__"?"(vazio)":F[k])])});
 const n=FAC.filter(([k])=>F[k]).length+(F.launch?1:0);$("#advb").innerHTML="Filtros"+(n?` <span class="badge">${n}</span>`:"");
 const c=$("#chips");c.hidden=!ch.length||!["livros","desejos","explorar"].includes(view);
 c.innerHTML=ch.map(([k,t])=>`<button type="button" class="chip on" data-rm="${k}" aria-label="Remover filtro ${esc(t)}">${esc(t)} ×</button>`).join("")+(ch.length>1?'<button type="button" class="lk" data-rm="*">Limpar tudo</button>':"")}
$("#chips").onclick=e=>{const t=e.target.closest("[data-rm]");if(!t)return;const k=t.dataset.rm;
 if(k==="*"){FAC.forEach(([x])=>F[x]="");F.tipo="";F.status="";F.launch=false;$("#ftp").value=""}else{F[k]=k==="launch"?false:"";if(k==="tipo")$("#ftp").value=""}F.hits=null;render()};
$("#advb").onclick=()=>{$("#adv").open=!$("#adv").open};
$("#adv").addEventListener("toggle",()=>$("#advb").setAttribute("aria-expanded",$("#adv").open));
$("#q").addEventListener("input",()=>$("#qx").hidden=!$("#q").value);
$("#qx").onclick=()=>{$("#q").value="";F.q="";F.hits=null;$("#qx").hidden=true;render();$("#q").focus()};
/* tabela de todos os livros e seus campos */
const tblCols=()=>{const ex=view==="explorar",c=[["title","Título",b=>label(b)],["sub","Subtítulo",b=>b.subtitle||""],["tipo","Tipo",b=>b.tipo==="revista"?"Revista":"Livro"],["authors","Autores",b=>sp(b.authors).map(nice).join(", ")],["editors","Comentaristas / articulistas",b=>sp(b.editors).map(nice).join(", ")],["translators","Tradutores",b=>sp(b.translators).map(nice).join(", ")],
 ["publisher","Editora",b=>b.publisher||""],["edition","Edição",b=>b.edition||""],["pubDate","Data de publicação",b=>fmtPub(b.pubDate)],["pages","Páginas",b=>b.pages||""],["isbn","ISBN",b=>b.isbn||""],["language","Idioma",b=>b.language||""],["format","Formato",b=>b.format||""],
 ["categories","Categorias",b=>sp(b.categories).join(", ")],["tags","Etiquetas",b=>[...new Set([...(b.tags||[]),...(b.ctags||[])])].join(", ")],["collection","Coleção",b=>[b.collection,b.series].filter(Boolean).join(" · ")],["city","Local",b=>b.city||""],["orig","Título original",b=>b.originalTitle||""],["toc","Itens no sumário",b=>(b.contents||[]).length||""]];
 if(ex)c.push(["lastp","Último preço",b=>{const l=priceOf("c",b).l;return l.length?money(l[l.length-1].price):""}],["inmy","No meu acervo",b=>ownedOf(b)?"Sim":""]);
 else c.push(["gift","Presenteado por",b=>(b.purchases||[]).filter(x=>x.kind==="Presenteado"||x.gift).map(x=>x.store||x.gift).filter(Boolean).join(", ")],["soldon","Vendido / doado em",b=>(b.sales||[]).map(x=>fmtD(x.date)).filter(Boolean).join(", ")],["shelf","Prateleira",b=>b.shelf||""],["status","Status",b=>b.wish||b.tipo==="revista"?"":status(b)],["price","Valor",b=>spent(b)?money(spent(b)):""],["bdate","Data da compra",b=>fmtD(pd(b))],["rating","Nota",b=>b.rating?"★".repeat(b.rating):""]);return c};
const TB=()=>Object.assign({hide:[],dens:"c",wrap:false,hl:true,ps:100},UI.tbl||{});
let TS={k:"",d:1},TP=0;const NUMK=new Set(["pages","price","lastp"]);
const tblSorted=(l,cols)=>{const rows=l.slice(),sc=cols.find(c=>c[0]===TS.k);if(sc)rows.sort((a,b)=>String(sc[2](a)).localeCompare(String(sc[2](b)),"pt-BR",{numeric:true})*TS.d);return rows};
function tblHtml(l){const T=TB(),all=tblCols(),cols=all.filter(c=>c[0]==="title"||!T.hide.includes(c[0])),rows=tblSorted(l,all),ps=+T.ps||rows.length||1,pages=Math.max(1,Math.ceil(rows.length/ps));if(TP>=pages)TP=pages-1;if(TP<0)TP=0;const from=TP*ps,sh=rows.slice(from,from+ps);
 const bar=`<div class="tbbar"><button type="button" id="tbcols">Colunas (${cols.length}/${all.length})</button><label class="ck2">Densidade <select data-tb="dens"><option value="c" ${T.dens==="c"?"selected":""}>Compacta</option><option value="n" ${T.dens==="n"?"selected":""}>Confortável</option></select></label>
 <label class="ck2"><input type="checkbox" data-tb="wrap" ${T.wrap?"checked":""}> Quebrar texto</label><label class="ck2"><input type="checkbox" data-tb="hl" ${T.hl?"checked":""}> Destacar vazios</label>
 <label class="ck2">Linhas por página <select data-tb="ps">${[50,100,200,500,0].map(n=>`<option value="${n}" ${+T.ps===n?"selected":""}>${n||"Todas"}</option>`).join("")}</select></label><span class="sp"></span><button type="button" id="tbexp">Exportar CSV</button></div>`;
 const pager=pages>1?`<div class="tbpg"><button type="button" data-pg="-1" ${TP?"":"disabled"}>‹ Anterior</button><span class="m">Linhas ${from+1}–${Math.min(rows.length,from+ps)} de ${rows.length} · página ${TP+1} de ${pages}</span><button type="button" data-pg="1" ${TP<pages-1?"":"disabled"}>Próxima ›</button></div>`:`<p class="m">${rows.length} linha(s). Clique no título de uma coluna para ordenar e em uma linha para ver os detalhes.</p>`;
 return bar+`<div class="tbw"><table class="tbl tbx ${T.dens==="c"?"dn":""} ${T.wrap?"wr":""} ${T.hl?"hl":""}"><thead><tr><th>Capa</th>${cols.map(([k,t])=>`<th class="${NUMK.has(k)?"num":""}" aria-sort="${TS.k===k?(TS.d>0?"ascending":"descending"):"none"}"><button type="button" class="thb" data-ts="${k}">${t}${TS.k===k?(TS.d>0?" ▲":" ▼"):""}</button></th>`).join("")}</tr></thead>
 <tbody>${sh.map(b=>`<tr data-id="${b.id}" tabindex="0"><td class="tc">${b.cover?`<img src="${esc(b.cover)}" referrerpolicy="no-referrer" loading="lazy" alt="">`:""}</td>${cols.map(([k,,g])=>{const v=g(b),em=v===""||v==null;return `<td class="${NUMK.has(k)?"num ":""}${k==="isbn"?"mono ":""}${em?"bl":""}">${em?"—":esc(v)}</td>`}).join("")}</tr>`).join("")}</tbody></table></div>${pager}`}
function tblCsv(){const T=TB(),cols=tblCols().filter(c=>c[0]==="title"||!T.hide.includes(c[0])),l=tblSorted(filtered(),tblCols());csvDownload(`livros-${view}`,cols.map(c=>c[1]),l.map(b=>cols.map(c=>c[2](b))))}
function tblColsDlg(){const T=TB(),all=tblCols(),d=$("#dlg");d.className="";
 d.innerHTML=`<h2>Colunas da tabela</h2><div class="g">${all.map(([k,l])=>`<label class="ck"><input type="checkbox" data-tc="${k}" ${k==="title"||!T.hide.includes(k)?"checked":""} ${k==="title"?"disabled":""}>${l}</label>`).join("")}</div><div class="ft"><button type="button" id="tca">Mostrar todas</button><button type="button" id="tcm">Só as principais</button><span class="sp"></span><button type="button" id="tcx" class="pri">Aplicar</button></div>`;d.showModal();
 $("#tca").onclick=()=>$$("[data-tc]",d).forEach(x=>x.checked=true);
 $("#tcm").onclick=()=>$$("[data-tc]",d).forEach(x=>x.checked=["title","authors","publisher","edition","pubDate","pages","isbn","categories","tags","shelf","status","bdate","lastp"].includes(x.dataset.tc));
 $("#tcx").onclick=()=>{const T2=TB();T2.hide=$$("[data-tc]",d).filter(x=>!x.checked).map(x=>x.dataset.tc);UI.tbl=T2;saveUI();d.close();render()}}
$("#main").addEventListener("click",e=>{const t=e.target.closest("[data-ts]");if(t){const k=t.dataset.ts;if(TS.k===k)TS.d=-TS.d;else{TS.k=k;TS.d=1}TP=0;return render()}
 const g=e.target.closest("[data-pg]");if(g){TP+=+g.dataset.pg;render();return scrollTo(0,0)}if(e.target.id==="tbcols")return tblColsDlg();if(e.target.id==="tbexp")return tblCsv()});
$("#main").addEventListener("change",e=>{const k=e.target.dataset&&e.target.dataset.tb;if(!k)return;const T=TB();T[k]=e.target.type==="checkbox"?e.target.checked:(k==="ps"?+e.target.value:e.target.value);UI.tbl=T;TP=0;saveUI();render()});
$("#main").addEventListener("keydown",e=>{if(e.key==="Enter"){const r=e.target.closest("tr[data-id]");if(r)r.click()}});

/* ---------- Sumário, opcionais do formulário, captura ---------- */
const ctSec=r=>{const l=(r.contents||[]).filter(x=>x&&x.title);if(!l.length)return"";const g=new Map();l.forEach(x=>{const t=x.type||"Seção / capítulo";if(!g.has(t))g.set(t,[]);g.get(t).push(x)});
 const row=x=>`<li>${esc(x.title)}${x.page?` <span class="m">— p. ${esc(x.page)}</span>`:""}</li>`;
 return `<section class="ppsec"><h3>Sumário e materiais <span class="m">(${l.length})</span></h3>${[...g].map(([t,a])=>`<h4 class="cth">${esc(t)} <span class="m">(${a.length})</span></h4>${a.length>12?`<ul class="ctl">${a.slice(0,12).map(row).join("")}</ul><details><summary class="lk">Ver todos</summary><ul class="ctl">${a.slice(12).map(row).join("")}</ul></details>`:`<ul class="ctl">${a.map(row).join("")}</ul>`}`).join("")}</section>`};
function tocParse(txt){const kw={mapa:"Mapa",artigo:"Artigo",tabela:"Tabela / quadro",quadro:"Tabela / quadro","gráfico":"Gráfico / ilustração","ilustração":"Gráfico / ilustração","apêndice":"Apêndice","introdução":"Introdução","índice":"Índice","concordância":"Concordância"};
 return txt.split(/\r?\n/).map(s=>s.trim()).filter(Boolean).map(s=>{const m=s.match(/^(.*?)(?:\s*[.·…_-]{2,}\s*|\t+|\s{2,})(\d{1,4}(?:\s*[-–]\s*\d{1,4})?)$/),title=(m?m[1]:s).trim(),w=(title.match(/^(\p{L}+)/u)||[])[1];
  return {type:kw[(w||"").toLowerCase()]||"Seção / capítulo",title,...(m?{page:m[2]}:{})}}).filter(x=>x.title)}
function tocPaste(f){const d=document.createElement("dialog");d.innerHTML=`<form><h2>Colar sumário</h2><p class="m">Cole o sumário (uma linha por item). Números no fim da linha, separados por pontos, tabulação ou 2 espaços, viram a página. Linhas que começam com “Mapa”, “Artigo”, “Tabela”, “Apêndice”… são classificadas automaticamente.</p><textarea id="tpt" rows="10" placeholder="Introdução ........ 7&#10;Gênesis ........ 15&#10;Mapa 1 – Canaã ........ 1450"></textarea><div class="ft"><span class="sp"></span><button type="button" id="tpx">Cancelar</button><button class="pri">Adicionar itens</button></div></form>`;
 document.body.append(d);d.showModal();const end=()=>{d.close();d.remove()};$("#tpx",d).onclick=end;d.onclose=()=>d.remove();
 $("form",d).onsubmit=e=>{e.preventDefault();const it=tocParse($("#tpt",d).value),rows=$('[data-k="contents"] .rows',f);rows.insertAdjacentHTML("beforeend",it.map(x=>logRow("contents",x)).join(""));end();toast(`${it.length} itens adicionados ao sumário`)}}
function optInit(f){const OPT=new Set(["subtitle","editors","illustrators","city","sold","copies","rereads","pagesRead","start","end"]),g=$("#gf",f);let n=0;
 $$("label[data-w]",f).forEach(l=>{const i=l.querySelector("[name]");if(i&&OPT.has(i.name)&&!String(i.value||"").trim()&&!(i.name==="editors"&&f.elements.tipo.value==="revista")){l.classList.add("opt");n++}});
 const b=$("#optb",f);if(!n){b.hidden=true;return}b.textContent=`Mostrar campos opcionais (${n})`;
 b.onclick=()=>{const h=g.classList.toggle("hideopt");b.textContent=h?`Mostrar campos opcionais (${n})`:"Ocultar campos opcionais"}}
const fmtMap=s=>/capa dura|hardcover/i.test(s)?"Capa dura":/brochura/i.test(s)?"Brochura":/capa comum|paperback/i.test(s)?"Capa comum":/bolso|pocket|mass market/i.test(s)?"Bolso":/kindle|e-?book/i.test(s)?"E-book":/audio/i.test(s)?"Audiolivro":"";
function capNorm(o,formatRaw){if(o.categories){o.ctags=[...new Set([...(o.ctags||[]),...sp(o.categories,/[;,]/)])];delete o.categories}if(/portugu/i.test(o.language||""))o.language="Pt-Br";else if(o.language&&!/^pt/i.test(o.language)){}const fm=fmtMap(formatRaw||"");if(fm)o.format=fm;if(o.pubDate)o.pubDate=normDate(o.pubDate)}
function capSummary(o,raw,v,sn,fi,dbg){const L=[["title","título"],["authors","autores"],["publisher","editora"],["pubDate","data de publicação"],["pages","páginas"],["isbn","ISBN"],["cover","capa"],["description","descrição"]],lab={...Object.fromEntries(L),categories:"categorias",ctags:"etiquetas",subtitle:"subtítulo",language:"idioma",city:"local"},ok=L.filter(([k])=>o[k]&&!fi.includes(k)).map(x=>x[1]),no=L.filter(([k])=>!o[k]).map(x=>x[1]);
 return `Da página (${sn}): ${ok.join(", ")||"nada"}.${fi.length?` Completado pelo ISBN: ${[...new Set(fi)].map(k=>lab[k]||k).join(", ")}.`:""}${no.length?` Em branco: ${no.join(", ")}.`:""}${!o.pubDate&&raw?` (texto lido para a data: “${String(raw).slice(0,70)}”)`:""}${no.length&&dbg?` [rótulos lidos: ${String(dbg).slice(0,90)}]`:""}${!(+v>=5)?" Atenção: favorito antigo; reinstale o v5 em “Adicionar por ISBN”.":""}`}

/* ---------- Exportação de autores e editoras ---------- */
function csvDownload(name,head,rows){const q=v=>{let s=String(v==null?"":v);if(/^[=+@-]/.test(s)&&isNaN(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"'},
 txt="\ufeff"+[head.map(q).join(";"),...rows.map(r=>r.map(q).join(";"))].join("\r\n"),a=document.createElement("a");
 a.href=URL.createObjectURL(new Blob([txt],{type:"text/csv;charset=utf-8"}));a.download=`${name}-${today()}.csv`;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),2000);toast(`${rows.length} linhas exportadas`)}
function exportAutores(){const pm=[...personMap().values()].sort((a,b)=>norm(a.name).localeCompare(norm(b.name)));
 csvDownload("autores",["Nome","Obras no sistema","Como autor/organizador/editor","Como comentarista/articulista","Como colaborador",...(user?["No meu acervo"]:[]),"Nacionalidade","Nascimento","Falecimento","Site","Biografia"],
  pm.map(p=>{const i=auInfo(p.k);return [p.name,p.items.length,p.w,p.o,p.c||0,...(user?[p.mine]:[]),i.nationality||"",i.born||"",i.died||"",i.site||"",i.bio||""]}))}
function exportEditoras(){const pm=[...pubMap().values()].sort((a,b)=>norm(a.name).localeCompare(norm(b.name)));
 csvDownload("editoras",["Editora","Obras no sistema",...(user?["No meu acervo"]:[]),"Autores distintos","Primeiro ano","Último ano"],
  pm.map(p=>{const ys=p.items.map(e=>parseInt(e.r.pubDate)).filter(Boolean),au=new Set(p.items.flatMap(e=>sp(e.r.authors).map(akey)));
   return [p.name,p.items.length,...(user?[p.items.filter(e=>e.s==="b"&&!e.r.wish).length]:[]),au.size,ys.length?Math.min(...ys):"",ys.length?Math.max(...ys):""]}))}
$("#main").addEventListener("click",e=>{if(e.target.id==="auexp")exportAutores();else if(e.target.id==="puexp")exportEditoras()});

/* ---------- Link de loja: Mercado Livre e Shopee ---------- */
const storeName=u=>{try{const h=new URL(u).hostname;return /amazon\.|amzn\./i.test(h)?"Amazon":/mercadoli[vb]re\./i.test(h)?"Mercado Livre":/shopee\./i.test(h)?"Shopee":h.replace(/^www\./,"")}catch{return""}};
function slugOf(u){let x;try{x=new URL(u)}catch{return null}const h=x.hostname,seg=x.pathname.split("/").filter(Boolean);let s="",st="";
 if(/mercadoli[vb]re\./i.test(h)){st="Mercado Livre";if(/^produto\./i.test(h)&&seg[0])s=seg[0].replace(/^MLB-?\d+-?/i,"").replace(/-?_JM.*$/i,"");else{const i=seg.findIndex(z=>/^(p|up)$/i.test(z));s=i>0?seg[0]:(seg[0]||"")}}
 else if(/shopee\./i.test(h)){st="Shopee";s=(seg[seg.length-1]||"").replace(/-i\.\d+\.\d+.*$/i,"")}else return null;
 try{s=decodeURIComponent(s)}catch{}return {st,s:s.replace(/[-_+]+/g," ").replace(/\s+/g," ").trim()}}
async function lojaLink(f){const u=f.elements.buyUrl.value.trim();if(!u){f.elements.buyUrl.focus();return toast("Cole o link da loja no campo “Link da loja”")}
 if(/amazon\.|amzn\./i.test(u))return amazon(f);const p=slugOf(u);
 if(!p)return toast("Link não reconhecido. Use links da Amazon, do Mercado Livre ou da Shopee.");
 if(!p.s||/^(p|up)$/i.test(p.s))return toast(`Não consegui identificar o livro nesse link do ${p.st}. Use o favorito “Enviar para o Catálogo” direto na página, ou o ISBN.`);
 const box=$("#amzr");box.innerHTML="";toast(`Buscando “${p.s.slice(0,40)}”…`);
 try{const its=(await PROV.google.q(p.s,false)).slice(0,6);if(!its.length)return toast("Nada encontrado para esse link. Use o favorito direto na página da loja.");
  box.innerHTML=`<p class="m">Escolha o livro certo (o ${p.st} não permite ler a página daqui):</p>`+its.map((x,i)=>`<button type="button" data-pk="${i}">${esc(x.title)} <span class="m">— ${esc(x.authors)} ${esc(fmtPub(x.pubDate))}</span></button>`).join("");
  box.onclick=e=>{const t=e.target.closest("[data-pk]");if(t){fillForm(f,its[+t.dataset.pk]);box.innerHTML="";toast("Dados preenchidos. Confira antes de salvar.")}}}catch{toast("Não consegui buscar. Verifique a conexão.")}}

/* ---------- Adicionar vários por lista de títulos ---------- */
const tokens=s=>norm(s).replace(/[^a-z0-9 ]/g," ").split(/\s+/).filter(w=>w.length>2);
const simil=(a,b)=>{const A=tokens(a),B=new Set(tokens(b));return A.length?A.filter(w=>B.has(w)).length/A.length:0};
const parseLine=s=>{const m=s.split(/\s+[-–—|]\s+|;|\t/);return {raw:s,title:m[0].trim(),author:(m[1]||"").trim()}};
async function findTitle(l){let r=[];try{r=await PROV.google.q(l.author?`intitle:"${l.title}" inauthor:"${l.author}"`:l.title,true)}catch{}
 if(!r.length){try{r=await PROV.google.q(l.title+(l.author?" "+l.author:""),false)}catch{}}return r.slice(0,6)}
async function addItems(items,dest){const arr=[],links=[];let made=0,had=0,dup=0;
 for(const it of items){let c=findCat({tipo:"livro",...it});
  if(c)had++;else{const n={tipo:"livro",added:today(),format:"Capa comum",edition:"1ª ed.",language:"Pt-Br",sy:1,...it};n.pubDate=normDate(n.pubDate||"");n.pubYear=yr(n);if(/^(pt|por)/i.test(n.language||""))n.language="Pt-Br";
   try{n.id=await store("catalog").add(n);catalog.push(n);c=n;made++;const cd=catalog.find(x=>x!==n&&workKey(x)===workKey(n)&&wk(x)!==wk(n));if(cd)links.push([cd,n])}catch(e){toast("Não consegui cadastrar “"+it.title+"”: "+(e.message||e));continue}}
  if(dest!=="catalog"){if(ownedOf(c)){dup++;continue}arr.push(toBook(c,{wish:dest==="wish"}))}}
 if(arr.length)await store("books").addMany(arr);for(const pr of links)await linkEditions(pr,true);$("#dlg").close();await load();
 toast(`${made} novo(s) no catálogo${had?`, ${had} já estavam`:""}${dest!=="catalog"?`; ${arr.length} adicionado(s) ${dest==="wish"?"à lista de desejo":"ao seu acervo"}${dup?` (${dup} você já tinha)`:""}`:""}${links.length?`; ${links.length} vinculado(s) como outra edição`:""}.`)}
function quickTitles(){const d=$("#dlg");d.className="";
 d.innerHTML=`<h2>Adicionar vários por lista de títulos</h2><p class="m">Cole um título por linha. Se quiser, acrescente o autor depois de “ - ” ou “;” (ex.: <i>Teologia Sistemática - Wayne Grudem</i>). O app procura cada livro e você confere antes de adicionar.</p>
 <textarea id="qtl" rows="8" placeholder="Teologia Sistemática - Wayne Grudem&#10;Cristianismo Puro e Simples&#10;Comentário Bíblico Mateus"></textarea><div class="ft"><span class="sp"></span><button type="button" id="qtx">Fechar</button><button type="button" id="qts" class="pri">Buscar livros</button></div><div id="qtr"></div>`;
 if(!d.open)d.showModal();$("#qtx").onclick=()=>d.close();
 $("#qts").onclick=async()=>{const lines=[...new Set($("#qtl").value.split(/\r?\n/).map(s=>s.trim()).filter(Boolean))].slice(0,200).map(parseLine);if(!lines.length)return toast("Cole ao menos um título");
  $("#qts").disabled=true;const out=[];let i=0;const worker=async()=>{while(i<lines.length){const k=i++;toast(`Buscando ${k+1} de ${lines.length}…`);out[k]={l:lines[k],c:await findTitle(lines[k])}}};await Promise.all([worker(),worker(),worker()]);
  const sc=o=>o.c[0]?simil(o.l.title,o.c[0].title+" "+(o.c[0].subtitle||"")):0;
  $("#qtl").hidden=true;$("#qts").hidden=true;$("#qtr").innerHTML=`<p class="m">Confira cada linha. “Provável” = título bem parecido; em “conferir”, escolha o livro certo na lista.</p>
  ${out.map((o,k)=>{const s=sc(o),def=!o.c.length||s<.34?"t":"0";return `<div class="qrow"><div><b>${esc(o.l.raw)}</b> ${!o.c.length?'<span class="chip">não achei</span>':s>=.6?'<span class="chip on">provável</span>':'<span class="chip">conferir</span>'}</div><select data-qk="${k}">${o.c.map((x,j)=>`<option value="${j}" ${def==="0"&&j===0?"selected":""}>${esc(x.title)} — ${esc(x.authors)} (${esc(yr(x))}) ${esc(x.publisher)}</option>`).join("")}<option value="t" ${def==="t"?"selected":""}>Criar só com o título digitado</option><option value="x">Ignorar esta linha</option></select></div>`}).join("")}
  <fieldset><legend>Adicionar em</legend><label class="ck2"><input type="radio" name="qd" value="catalog" checked> Só no catálogo</label> <label class="ck2"><input type="radio" name="qd" value="owned"> Meu acervo</label> <label class="ck2"><input type="radio" name="qd" value="wish"> Lista de desejo</label></fieldset>
  <div class="ft"><span class="sp"></span><button type="button" id="qty" class="pri">Adicionar selecionados</button></div>`;
  $("#qty").onclick=async()=>{const items=out.map((o,k)=>{const v=$(`[data-qk="${k}"]`,d).value;if(v==="x")return null;if(v==="t")return {title:o.l.title,authors:o.l.author};const x={...o.c[+v]};delete x.src;return x}).filter(Boolean);
   if(!items.length)return toast("Nenhuma linha selecionada");$("#qty").disabled=true;await addItems(items,d.querySelector("input[name=qd]:checked").value)}}}

/* ---------- Mesclagem, assistente de planilha e página inicial ---------- */
const titleKey=b=>norm([b.tipo||"livro",String(b.title||"").replace(/\s+/g," ").trim()].join("|")),authSet=b=>new Set(sp(b.authors).map(akey).filter(Boolean));
function findCat(b){const d=digits(b.isbn);if(d){const x=catalog.find(c=>digits(c.isbn)===d);if(x)return x}
 if(b.tipo==="revista")return catalog.find(c=>same(c)===same(b))||null;
 const a=authSet(b),cand=catalog.filter(c=>c.tipo!=="revista"&&titleKey(c)===titleKey(b)&&!(d&&digits(c.isbn)&&digits(c.isbn)!==d)),
  ok=cand.filter(c=>{const ca=authSet(c);return !a.size||!ca.size||[...a].some(x=>ca.has(x))}),ed=ok.filter(c=>edKey(c.edition)===edKey(b.edition));return ed[0]||(b.edition?null:ok[0])||null}
const FILLK=["subtitle","authors","translators","editors","illustrators","publisher","city","language","pages","edition","pubDate","format","isbn","categories","collection","series","description","cover","buyUrl","theme"];
const LBL={title:"Título",authors:"Autores",translators:"Tradutores",editors:"Organizadores",illustrators:"Ilustradores",subtitle:"Subtítulo",publisher:"Editora",pubDate:"Data de publicação",pages:"Páginas",isbn:"ISBN",shelf:"Prateleira",tags:"Etiquetas",categories:"Categorias",language:"Idioma",format:"Formato",edition:"Edição",collection:"Coleção",series:"Volume na coleção",rating:"Nota",pagesRead:"Páginas lidas",start:"Começou em",end:"Terminou em",boughtDate:"Data da compra",boughtPrice:"Preço",coverUrl:"Capa (link)",description:"Descrição",note:"Anotação",copies:"Cópias",tipo:"Tipo",number:"Número",volume:"Volume",month:"Mês",theme:"Tema",city:"Local",wish:"Desejo",buyUrl:"Link da loja"};
const CAMPOS={...LBL,covers:"Outras capas",cover:"Capa",ctags:"Etiquetas",contents:"Sumário"};
function mergeBlank(ex,n){const ch=[];FILLK.forEach(k=>{const a=ex[k],v=n[k];if(v===undefined||v===null||String(v).trim()==="")return;
  if(a===undefined||a===null||String(a).trim()===""){ex[k]=v;ch.push(k)}else if(k==="pubDate"){const x=normDate(v);if(x.length>String(a).length&&x.startsWith(String(a).slice(0,4))){ex[k]=x;ch.push(k)}}});
 if(Array.isArray(n.ctags)&&n.ctags.length){const u=[...new Set([...(ex.ctags||[]),...n.ctags])];if(u.length!==(ex.ctags||[]).length){ex.ctags=u;ch.push("ctags")}}
 if(n.contents&&n.contents.length&&!(ex.contents||[]).length){ex.contents=n.contents;ch.push("contents")}
 if(n.cover&&ex.cover&&n.cover!==ex.cover&&!(ex.covers||[]).includes(n.cover)){ex.covers=[...(ex.covers||[]),n.cover];ch.push("covers")}
 if(ch.length){ex.sy=1;if(ex.pubDate)ex.pubYear=yr(ex)}return ch}
async function saveCatMerged(l){if(admin){await store("catalog").putMany(l);return}for(const c of l)await putStrict("catalog",c)}
const pickKeys=(o,ks)=>Object.fromEntries(ks.filter(k=>o[k]!==undefined).map(k=>[k,o[k]]));
async function importWizard(dest0){const d=$("#dlg");d.className="";
 d.innerHTML=`<h2>Importar planilha (CSV ou Excel)</h2><p class="m">Basta ter a coluna <b>Título</b>. Também reconheço Autores, Editora, Data de publicação, ISBN, <b>Capa</b> (link da imagem), <b>Link da loja</b>, Preço, Categorias, Coleção, Volume, Idioma, Edição, Páginas e outras. <button type="button" class="lk" id="iwm">Baixar modelo</button></p><input type="file" id="iwf" accept=".csv,.xlsx"><div id="iwr"></div><div class="ft"><span class="sp"></span><button type="button" id="iwx">Fechar</button></div>`;
 if(!d.open)d.showModal();$("#iwx").onclick=()=>d.close();
 $("#iwm").onclick=()=>csvDownload("modelo-importacao",["Título","Autores","Editora","Data de publicação","ISBN","Capa","Link da loja","Preço","Coleção","Volume"],[["Teologia Sistemática","Wayne Grudem","Vida Nova","2022-05-10","9788527500012","https://exemplo.com/capa.jpg","https://www.amazon.com.br/dp/8527500012","129,90","",""],["Cristianismo Puro e Simples","","","","","","","","",""]]);
 $("#iwf").onchange=async e=>{const f=e.target.files[0];if(!f)return;let rows;try{rows=/\.xlsx$/i.test(f.name)?await readXlsx(f):parseCSV(await f.text())}catch{return toast("Não consegui ler a planilha. Use .csv ou .xlsx.")}
  rows=rows.filter(r=>r&&r.some(c=>String(c??"").trim()));const hdr=Array.from(rows.shift()||[],x=>String(x??"")),h=hdr.map(x=>M[norm(x).trim()]||"");
  if(!h.includes("title"))return toast("Não encontrei a coluna “Título”. Baixe o modelo.");
  const recs=[],seen=new Set();let dupF=0;rows.forEach(r=>{const b=rowToBook(h,r);if(!b.title)return;if(b.volume&&!b.series&&b.tipo!=="revista"){b.series=b.volume;delete b.volume}capNorm(b,"");const k=same(b);if(seen.has(k)){dupF++;return}seen.add(k);recs.push(b)});
  const find=findCat,nNew=recs.filter(b=>!find(b)).length,known=[...new Set(h.filter(Boolean))].map(k=>LBL[k]||k),unk=hdr.filter((x,i)=>x.trim()&&!h[i]);
  $("#iwr").innerHTML=`<p><b>${recs.length}</b> livros na planilha: <b>${nNew}</b> novos e <b>${recs.length-nNew}</b> que já existem no catálogo${dupF?` (${dupF} repetidos na planilha foram ignorados)`:""}.</p><p class="m">Colunas reconhecidas: ${esc(known.join(", "))}.${unk.length?` Ignoradas: ${esc(unk.join(", "))}.`:""}</p>
  <div class="tbw" style="max-height:170px"><table class="tbl"><thead><tr><th>Título</th><th>Capa</th><th>Link da loja</th><th>Preço</th></tr></thead><tbody>${recs.slice(0,6).map(b=>`<tr><td>${esc(b.title)}</td><td>${b.cover?"✓":"—"}</td><td>${b.buyUrl?"✓":"—"}</td><td>${b.purchases&&b.purchases[0]&&b.purchases[0].price!==undefined?esc(b.purchases[0].price):"—"}</td></tr>`).join("")}</tbody></table></div>
  <fieldset><legend>Adicionar em</legend>${[["catalog","Só no catálogo"],["owned","Meu acervo"],["wish","Lista de desejo"]].map(([v,l])=>`<label class="ck2"><input type="radio" name="iwd" value="${v}" ${v===(dest0||"catalog")?"checked":""}> ${l}</label>`).join(" ")}</fieldset>
  <label class="ck2" style="margin-top:8px"><input type="checkbox" id="iwmg" checked> Se o livro já existir, completar os campos em branco com os dados da planilha (incluindo capa, link da loja e preço)</label><br>
  <label class="ck2" style="margin-top:6px"><input type="checkbox" id="iwnet" checked> Buscar na internet o que faltar (editora, data de publicação, páginas…) pelo ISBN ou pelo título</label>
  <div class="ft"><span class="sp"></span><button type="button" id="iwgo" class="pri">Importar ${recs.length} livros</button></div>`;
  $("#iwgo").onclick=async()=>{const dest=d.querySelector("input[name=iwd]:checked").value,merge=$("#iwmg").checked,net=$("#iwnet").checked;$("#iwgo").disabled=true;
   if(net){const need=recs.filter(b=>!(b.publisher&&b.pubDate&&b.pages&&b.authors));let i=0;const w=async()=>{while(i<need.length){const b=need[i++];toast(`Completando pela internet ${i} de ${need.length}…`);
     try{let it=null;if(b.isbn){const n=digits(b.isbn);it=await byIsbn(n.length===10?i10to13(n):n)}if(!it){const x=(await findTitle({title:b.title,author:b.authors||""}))[0];if(x&&simil(b.title,x.title+" "+(x.subtitle||""))>=.6)it=x}if(it)mergeBlank(b,it)}catch{}}};await Promise.all([w(),w(),w()])}
   const chg=new Set(),own=[];let nn=0,mm=0,skip=0,den=0;
   for(const b of recs){let ex=find(b);
    if(ex){if(merge){if(mergeBlank(ex,b).length){chg.add(ex);mm++}}else skip++}
    else{const n={added:today(),format:"Capa comum",edition:"1ª ed.",language:"Pt-Br",sy:1,...shared(b)};n.pubDate=normDate(n.pubDate||"");n.pubYear=yr(n);try{n.id=await store("catalog").add(n);catalog.push(n);ex=n;nn++}catch(er){toast("Falha ao cadastrar “"+b.title+"”");continue}}
    const pr=b.purchases&&b.purchases[0];if(pr&&+pr.price>0)await addPrice(ex.id,{price:pr.price,date:pr.date||today(),store:storeName(b.buyUrl)||"",url:b.buyUrl||"",src:"planilha"});
    if(dest!=="catalog"&&!ownedOf(ex))own.push(toBook(ex,{wish:dest==="wish",...(dest==="owned"?pickKeys(b,["shelf","tags","rating","pagesRead","start","end","purchases","copies","note"]):{})}))}
   if(chg.size){try{await saveCatMerged([...chg]);await propagate([...chg])}catch{den=chg.size;mm-=den}}
   if(own.length)await store("books").addMany(own);d.close();await load();
   toast(`${nn} novos no catálogo, ${mm} existentes completados${skip?`, ${skip} existentes mantidos`:""}${den?`, ${den} sem permissão para alterar`:""}${dest!=="catalog"?`; ${own.length} adicionados ${dest==="wish"?"à lista de desejo":"ao seu acervo"}`:""}.`)}}}
/* página inicial */
function vInicio(){const own=books.filter(b=>!b.wish&&!isGone(b)&&!isBorr(b)),wish=books.filter(b=>b.wish),bor=books.filter(b=>isBorr(b)&&!b.borrowBack),lendo=books.filter(b=>!b.wish&&!isGone(b)&&!(b.borrowFrom&&b.borrowBack)&&status(b)==="Lendo"),mk=l=>l.map(r=>({s:"b",r})),
 car=(t,l,sub)=>l.length?`<section class="colc"><h3>${t}${sub?` <span class="m">${sub}</span>`:""}</h3><div class="car"><button type="button" class="cn" data-cs="-1" aria-label="Anterior">‹</button><div class="ctrack">${l.map(e=>`<div class="ci" data-ci="${e.s}:${e.r.id}" tabindex="0" role="button"><div class="cw">${cover(e.r)}</div><div class="pprt">${esc(label(e.r))}</div></div>`).join("")}</div><button type="button" class="cn" data-cs="1" aria-label="Próximo">›</button></div></section>`:"",
 newest=catalog.slice().sort((a,b)=>b.id-a.id).slice(0,14).map(r=>({s:"c",r})),lan=catalog.filter(isLaunch).sort((a,b)=>String(b.pubDate).localeCompare(String(a.pubDate))).slice(0,14).map(r=>({s:"c",r})),
 acq=mk(own.slice().sort((a,b)=>(pd(b)||b.added||"").localeCompare(pd(a)||a.added||"")).slice(0,14)),
 sess=own.flatMap(b=>b.sessions||[]),td=sess.filter(x=>x.date===today()),days=new Set(sess.map(x=>x.date));let streak=0;{const d0=new Date();if(!days.has(today()))d0.setDate(d0.getDate()-1);while(days.has(d0.toISOString().slice(0,10))){streak++;d0.setDate(d0.getDate()-1)}}
 const kp=[["No meu acervo",own.length],["Lista de desejo",wish.length],["Lendo agora",lendo.length],["Lidos",own.filter(b=>status(b)==="Lido").length],...(sess.length?[["Hoje",`${td.reduce((a,x)=>a+Math.max(0,(+x.to||0)-(+x.from||0)),0)} pág · ${td.reduce((a,x)=>a+(+x.min||0),0)} min`],["Sequência",`${streak} dia(s)`]]:[]),...(bor.length?[["Emprestados a mim",bor.length]]:[]),...(bibCur()?[["Bíblia",`${bibCnt(bibCur()).n}/${BIBT} cap.`]]:[]),["No catálogo",catalog.length],["Investido",money(own.reduce((s,b)=>s+spent(b),0))]],
 rt=rtGet(),rb=rt&&books.find(x=>x.id===rt.id),
 rc=lendo.slice(0,6).map(b=>`<div class="rcard"><div class="rcv" data-ci="b:${b.id}">${cover(b)}</div><div class="rci"><b>${esc(label(b))}</b><div class="bar"><i style="width:${prog(b)}%"></i></div><p class="m">${b.pages?`pág. ${b.pagesRead||0} / ${b.pages}`:(b.pagesRead?`pág. ${b.pagesRead}`:"")} · ${prog(b)}%</p>${b.borrowFrom?`<p class="m">Emprestado por ${esc(b.borrowFrom)}${b.borrowDue?" · devolver até "+fmtD(b.borrowDue):""}</p>`:""}<div class="homeq"><button type="button" class="pri" data-home="read:${b.id}">⏱ Ler agora</button><button type="button" data-home="note:${b.id}">Nota</button></div></div></div>`).join("");
 $("#main").innerHTML=`${bor.filter(b=>dueSt(b).urg).map(b=>`<div class="rbanner">📚 <b>${esc(label(b))}</b> — ${dueSt(b).txt} (de ${esc(b.borrowFrom)}) <button type="button" data-home="goborrow">Ver emprestados</button></div>`).join("")}${rb?`<div class="rbanner">⏱ <b>${esc(label(rb))}</b> — cronômetro ${rt.t0?"rodando":"pausado"}: ${fmtT(rtMs(rt))} <button type="button" class="pri" data-home="read:${rb.id}">Continuar</button></div>`:""}
 <div class="hero"><h2 style="margin-top:0">${user?"Bem-vindo ao seu acervo":"Acervo Bíblico"}</h2>${user?"":`<p class="m">Catálogo de livros e revistas cristãs. Explore sem login; entre para montar o seu acervo, a lista de desejo e registrar suas leituras.</p>`}
 <form id="hsf" class="gf"><input id="hsq" type="search" placeholder="Buscar no catálogo: título, autor, ISBN…" aria-label="Buscar no catálogo"><button class="pri">Buscar</button></form>
 <div class="homeq">${user?`<button type="button" data-home="new">Novo livro</button><button type="button" data-home="quick">Adicionar vários</button><button type="button" data-home="import">Importar planilha</button><button type="button" data-home="borrow">Peguei emprestado</button>`:`<button type="button" class="pri" data-home="auth">Entrar ou criar conta</button>`}<button type="button" data-home="explore">Explorar o catálogo</button></div></div>
 ${user?`<div class="kpis">${kp.map(([l,v])=>`<div class="kpi"><b>${v}</b><span>${l}</span></div>`).join("")}</div>`:""}
 ${rc?`<h3 class="hh">Lendo agora</h3>${rc}`:""}${user?car("Últimos adquiridos",acq,"comprados ou presenteados"):""}${car("Lançamentos",lan,"no catálogo")}${car("Últimos cadastrados no catálogo",newest)}${user?car("Minha lista de desejo",mk(wish.slice(0,14))):""}
 ${!catalog.length?'<div class="empty">O catálogo está vazio. Comece com “Adicionar vários” ou importe uma planilha.</div>':""}`}
$("#main").addEventListener("submit",e=>{if(e.target.id!=="hsf")return;e.preventDefault();F.q=$("#hsq").value.trim();$("#q").value=F.q;F.hits=null;view="explorar";render()});
$("#main").addEventListener("click",e=>{const t=e.target.closest("[data-home]");if(!t)return;const a=t.dataset.home;
 if(a==="new")edit();else if(a==="quick")quick();else if(a==="import")importWizard();else if(a==="explore"){view="explorar";render()}else if(a==="auth")authBox("Entre ou crie sua conta.");else if(a==="borrow")borrowPick();else if(a==="goborrow"){view="emprestados";render()}else if(a.startsWith("read:"))readDlg(+a.slice(5));else if(a.startsWith("note:"))readDlg(+a.slice(5),true)});

/* ---------- Leitura: status, cronômetro, sessões e notas; abas ---------- */
let popTab="info";
const PERS=new Set(["borrowFrom","borrowDate","borrowDue","borrowBack","shelf","tags","rating","pagesRead","start","end","copies","added","review","readState"]);
const hm=m=>{m=Math.round(+m||0);return m>=60?`${Math.floor(m/60)}h ${m%60}min`:`${m} min`};
const rtGet=()=>{try{return JSON.parse(localStorage.getItem("rt"))||null}catch{return null}},rtSet=o=>{try{o?localStorage.setItem("rt",JSON.stringify(o)):localStorage.removeItem("rt")}catch{}};
const rtMs=t=>t?(t.acc||0)+(t.t0?Date.now()-t.t0:0):0,fmtT=ms=>{const s=Math.floor(ms/1000),p=n=>String(n).padStart(2,"0");return `${p(Math.floor(s/3600))}:${p(Math.floor(s%3600/60))}:${p(s%60)}`};
const saveBook=async b=>{try{await store("books").put(b)}catch(e){toast("Não consegui salvar: "+(e.message||e))}};
async function markRead(b,date){b.readState="Lido";if(b.pages)b.pagesRead=b.pages;if(date)b.end=date;await saveBook(b)}
function myPanel(r,mine){if(r.wish)return `<section class="ppsec"><p class="m">Este livro está na lista de desejo. Quando tiver o livro, use “Já tenho: mover para o acervo” para registrar leitura, compra e outras informações.</p></section>`;
 const cp=copiesInfo(r),st=status(r),ss=r.sessions||[],ns=(r.notes||[]).slice().sort((a,b)=>(b.id||0)-(a.id||0)),min=ss.reduce((a,x)=>a+(+x.min||0),0);
 return `${borrowBox(r)}${isGone(r)?`<section class="ppsec"><p><b>Este livro saiu do acervo</b> (${esc((r.sales||[]).map(x=>[x.kind||"Vendido",fmtD(x.date),x.to&&"para "+x.to].filter(Boolean).join(" · ")).join(" | "))}).</p><div class="homeq"><button type="button" class="pri" data-act="restore">Voltar ao acervo</button></div></section>`:""}${cp}<section class="ppsec"><h3>Leitura</h3>${isBible(r)?`<p class="m">Capítulos da Bíblia lidos: <b>${bibCnt(r).n}</b> de ${BIBT} <button type="button" class="lk" data-act="biblia">abrir leitura da Bíblia</button></p>`:""}<p><span class="chip on">${st}</span> ${r.pages?`pág. <b>${r.pagesRead||0}</b> / ${r.pages}`:(r.pagesRead?`pág. ${r.pagesRead}`:"")}</p>${r.pages||r.pagesRead||st==="Lido"?`<div class="bar"><i style="width:${prog(r)}%"></i></div>`:""}
  <div class="homeq"><button type="button" class="pri" data-act="read">⏱ Ler agora</button><button type="button" data-act="sell">Vendi ou doei</button><button type="button" data-act="readnote">Nota da leitura</button>${st==="Lido"?'<button type="button" data-act="unread">Marcar como não lido</button>':'<button type="button" data-act="markread">Marcar como lido</button>'}</div>
  ${(r.readings||[]).length?`<p class="m">Outras leituras: ${r.readings.map(x=>([fmtD(x.start),fmtD(x.end)].filter(Boolean).join(" → ")||"sem datas")+(x.note?" ("+esc(x.note)+")":"")).join(" · ")}</p>`:""}<p class="m">${ss.length} sessão(ões) · ${hm(min)} · ${ns.length} nota(s)</p>${ns.slice(0,3).map(n=>`<p class="ref"><b>${n.page?"pág. "+esc(n.page)+": ":""}</b>${esc(n.text)}</p>`).join("")}${ns.length>3?`<button type="button" class="lk" data-act="read">Ver todas as notas e sessões</button>`:""}</section>
  ${mine?`<section class="ppsec"><h3>Meu exemplar</h3><dl class="ppdl">${mine}</dl></section>`:""}${r.review?`<section class="ppsec"><h3>Minha resenha</h3><p class="desc">${esc(r.review)}</p></section>`:""}`}
function readDlg(id,focusNote,force){const b=books.find(x=>x.id===id);if(!b)return;if(isBible(b)&&!force){bibSel=id;try{localStorage.setItem("bibSel",id)}catch{}return bibleDlg(null,focusNote)}const d=$("#dlg");d.className="";
 d.innerHTML=`<h2>${esc(label(b))}</h2><p class="m" id="rdp"></p>
 <div class="rtimer"><div id="rtc" class="rtc">00:00:00</div><div class="rtb"><button type="button" id="rts" class="pri">Iniciar</button><button type="button" id="rtp" hidden>Pausar</button><button type="button" id="rtr">Zerar</button></div></div>
 <fieldset><legend>Salvar sessão de leitura</legend><div class="g"><label>Data<input type="date" id="rsd" value="${today()}"></label><label>Tempo (minutos)<input type="number" id="rsm" min="0" step="1"></label><label>Da página<input type="number" id="rsf" min="0" value="${b.pagesRead||0}"></label><label>Até a página<input type="number" id="rst" min="0" ${b.pages?`max="${b.pages}"`:""} value="${b.pagesRead||""}"></label></div>
  <div class="ft"><button type="button" id="rsl">Terminei o livro</button><span class="sp"></span><button type="button" id="rss" class="pri">Salvar sessão</button></div></fieldset>
 <fieldset><legend>Nota da leitura</legend><div class="g"><label>Página<input type="number" id="rnp" min="0" value="${b.pagesRead||""}"></label><label class="full">Nota<textarea id="rnt" rows="3" placeholder="O que chamou sua atenção nesta página?"></textarea></label></div><div class="ft"><span class="sp"></span><button type="button" id="rna">Adicionar nota</button></div></fieldset>
 <div id="rhist"></div><div class="ft"><button type="button" id="rdv">Ver o livro</button><span class="sp"></span><button type="button" id="rdx" class="pri">Fechar</button></div>`;
 if(!d.open)d.showModal();
 const upd=()=>{const t=rtGet(),m=t&&t.id===id;$("#rtc").textContent=fmtT(m?rtMs(t):0);$("#rts").textContent=m&&t.t0?"Em andamento…":(m&&t.acc?"Continuar":"Iniciar");$("#rts").disabled=!!(m&&t.t0);$("#rtp").hidden=!(m&&t.t0)};
 const iv=setInterval(()=>{if(!d.open||!$("#rtc"))return clearInterval(iv);upd()},500);d.addEventListener("close",()=>{clearInterval(iv);render()},{once:true});upd();
 $("#rts").onclick=()=>{const t=rtGet();if(t&&t.id!==id&&!confirm("Há um cronômetro de outro livro. Substituir?"))return;const m=t&&t.id===id?t:{id,acc:0,t0:0};m.t0=Date.now();rtSet(m);upd()};
 $("#rtp").onclick=()=>{const t=rtGet();if(!t||t.id!==id)return;t.acc=rtMs(t);t.t0=0;rtSet(t);$("#rsm").value=Math.max(1,Math.round(t.acc/60000));upd()};
 $("#rtr").onclick=()=>{rtSet(null);$("#rsm").value="";upd()};
 const hist=()=>{const ss=(b.sessions||[]).slice().sort((x,y)=>(y.date+(y.time||"")).localeCompare(x.date+(x.time||""))),ns=(b.notes||[]).slice().sort((x,y)=>(y.id||0)-(x.id||0)),min=ss.reduce((a,x)=>a+(+x.min||0),0),pg=ss.reduce((a,x)=>a+Math.max(0,(+x.to||0)-(+x.from||0)),0);
  $("#rdp").textContent=`${status(b)}${b.pages?` · pág. ${b.pagesRead||0} de ${b.pages} (${prog(b)}%)`:""}`;
  $("#rhist").innerHTML=`<h3>Sessões</h3>${ss.length?`<p class="m">${ss.length} sessão(ões) · ${hm(min)} · ${pg} páginas${min>0&&pg>0?` · ${(pg/(min/60)).toFixed(1)} pág/hora`:""}</p>`:'<p class="m">Nenhuma sessão registrada.</p>'}${ss.map(x=>`<div class="rh"><span>${fmtD(x.date)}${x.time?" "+x.time:""} — ${x.to?`pág. ${x.to}${x.from!==undefined&&x.to>x.from?` (+${x.to-x.from})`:""}`:""} ${x.min?" · "+hm(x.min):""}</span><button type="button" class="lk dg" data-rd="s:${x.id}">remover</button></div>`).join("")}
   <h3>Notas</h3>${ns.length?"":'<p class="m">Nenhuma nota.</p>'}${ns.map(n=>`<div class="rh"><span><b>${n.page?"pág. "+esc(n.page):""}</b> <span class="m">${fmtD(n.date)}</span><br>${esc(n.text)}</span><button type="button" class="lk dg" data-rd="n:${n.id}">remover</button></div>`).join("")}`};
 $("#rhist").onclick=async e=>{const t=e.target.closest("[data-rd]");if(!t||!confirm("Remover?"))return;const [k,i]=t.dataset.rd.split(":");if(k==="s")b.sessions=(b.sessions||[]).filter(x=>String(x.id)!==i);else b.notes=(b.notes||[]).filter(x=>String(x.id)!==i);await saveBook(b);hist()};
 $("#rss").onclick=async()=>{const to=+$("#rst").value,from=+$("#rsf").value||0;let min=+$("#rsm").value;const t=rtGet();if(!min&&t&&t.id===id)min=Math.max(1,Math.round(rtMs(t)/60000));if(!min&&!to)return toast("Informe o tempo ou até que página leu");
  const date=$("#rsd").value||today(),now=new Date(),pad=n=>String(n).padStart(2,"0");b.sessions=[...(b.sessions||[]),{id:Date.now(),date,time:pad(now.getHours())+":"+pad(now.getMinutes()),min:min||0,from,to:to||0}];
  if(to>0){b.pagesRead=b.pages?Math.min(to,b.pages):to;if(!b.start)b.start=date;if(!b.readState||["Não lido","Pausado","Desisti"].includes(b.readState))b.readState="Lendo"}
  if(t&&t.id===id)rtSet(null);const fim=b.pages&&to>=b.pages&&status(b)!=="Lido";await saveBook(b);toast("Sessão salva");
  if(fim&&confirm("Você chegou à última página. Marcar o livro como lido?"))await markRead(b,date);readDlg(id)};
 $("#rsl").onclick=async()=>{await markRead(b,$("#rsd").value||today());toast("Livro marcado como lido");readDlg(id)};
 $("#rna").onclick=async()=>{const text=$("#rnt").value.trim();if(!text)return toast("Escreva a nota");b.notes=[...(b.notes||[]),{id:Date.now(),date:today(),page:+$("#rnp").value||"",text}];await saveBook(b);$("#rnt").value="";hist();toast("Nota adicionada")};
 $("#rdx").onclick=()=>d.close();$("#rdv").onclick=()=>showItem("b",id);hist();if(focusNote)$("#rnt").focus()}
function formTabs(f){const ft=f.querySelector(":scope > .ft");if(!ft)return;const info=document.createElement("div"),mine=document.createElement("div");info.className="fp";mine.className="fp";mine.hidden=true;
 [...f.children].forEach(k=>{if(k.tagName==="H2"||k===ft)return;info.append(k)});
 const lab=n=>{const i=info.querySelector(`#gf [name="${n}"]`);return i?i.closest("label"):null},
 logs=k=>{const e=info.querySelector(`[data-k="${k}"]`);return e?(e.closest("fieldset")||e):null},
 fs=(t,names)=>{const w=document.createElement("fieldset");w.innerHTML=`<legend>${t}</legend>`;const g=document.createElement("div");g.className="g";names.forEach(n=>{const l=lab(n);if(l)g.append(l)});w.append(g);return w};
 const rd=fs("Leitura",["readState","pagesRead","start","end"]),rl=logs("readings");if(rl)rd.append(rl);
 const av=fs("Avaliação e resenha",["review"]),ri=info.querySelector('#gf [name="rating"]');
 if(ri){const lb=ri.closest("label"),w=document.createElement("div");w.className="rwid";w.innerHTML='<span class="m">Classificação (0 a 5 estrelas)</span><div class="stars5" role="radiogroup" aria-label="Classificação"></div>';const bx=w.querySelector(".stars5"),upd=()=>st.forEach((b,i)=>{b.textContent=i<(+ri.value||0)?"★":"☆"}),
  st=[1,2,3,4,5].map(n=>{const b=document.createElement("button");b.type="button";b.setAttribute("aria-label",n+" estrela(s)");b.onclick=()=>{ri.value=String(+ri.value===n?0:n);upd()};bx.append(b);return b});
  upd();ri.hidden=true;lb.hidden=true;w.append(lb);av.insertBefore(w,av.querySelector(".g"))}
 const og=fs("Organização",["shelf","tags","added"]),aq=logs("purchases"),cl=lab("copies");
 if(aq&&cl){const g=document.createElement("div");g.className="g";g.append(cl);aq.querySelector("legend").after(g)}
 const ln=logs("loans"),bw=["borrowFrom","borrowDate","borrowDue","borrowBack"].map(lab).filter(Boolean);
 if(ln&&bw.length){const h=document.createElement("p"),g=document.createElement("div");h.className="m";h.innerHTML="<b>Peguei emprestado</b> — livro que não é meu (ele vai para “Emprestados para mim” e sai do acervo):";g.className="g";bw.forEach(l=>g.append(l));ln.append(h,g)}
 $$("#gf label",info).filter(l=>{const i=l.querySelector("[name]");return i&&PERS.has(i.name)}).forEach(l=>og.querySelector(".g").append(l));
 [rd,av,og,aq,logs("sales"),ln].forEach(x=>x&&mine.append(x));
 const bar=document.createElement("div");bar.className="tabs2";bar.innerHTML='<button type="button" data-ft="info" class="on">Informações do livro</button><button type="button" data-ft="mine">Minhas informações</button>';
 bar.onclick=e=>{const t=e.target.closest("[data-ft]");if(!t)return;$$("button",bar).forEach(b=>b.classList.toggle("on",b===t));info.hidden=t.dataset.ft!=="info";mine.hidden=t.dataset.ft!=="mine"};
 f.insertBefore(bar,ft);f.insertBefore(info,ft);f.insertBefore(mine,ft)}
const covSec=r=>{const c=r.covers||[];if(!c.length)return"";return `<section class="ppsec"><h3>Outras capas <span class="m">(${c.length})</span></h3><div class="cvrow">${c.map((u,i)=>`<button type="button" class="cvt" data-act="cvset" data-i="${i}" title="Usar como capa principal"><img src="${esc(u)}" referrerpolicy="no-referrer" loading="lazy" alt="Capa alternativa ${i+1}"></button>`).join("")}</div><p class="m">Toque em uma capa para torná-la a principal.</p></section>`};
async function setCover(s,r,i){const u=(r.covers||[])[i];if(!u)return;const old=r.cover;r.cover=u;r.covers=[...(old?[old]:[]),...r.covers.filter((_,k)=>k!==i)];
 try{if(s==="b"){await saveBook(r);await pushCat(r)}else{r.sy=1;await putStrict("catalog",r);await propagate([r])}toast("Capa principal alterada")}catch(e){toast("Não consegui alterar a capa: "+(e.message||e))}await load()}

/* ---------- Vendidos e doados, duplicar, botões flutuantes ---------- */
const lastSale=b=>(b.sales||[]).slice().sort((x,y)=>String(y.date||"").localeCompare(String(x.date||"")))[0]||{};
let SQ2="";
function saidasList(){const out=[];books.filter(b=>!b.wish).forEach(b=>{const n=Math.max(1,+b.copies||1),rows=b.sales||[];rows.forEach((x,i)=>out.push({b,x,i,rem:Math.max(0,n-rows.length)}));if(!rows.length&&b.sold)out.push({b,x:{kind:"Vendido/doado",to:String(b.sold)},i:-1,rem:0})});return out}
function vSaidos(){const all=saidasList(),sv=all.filter(o=>(o.x.kind||"Vendido")==="Vendido"),dn=all.filter(o=>o.x.kind==="Doado");
 $("#main").innerHTML=`<h2 style="margin-top:0">Vendidos e doados</h2><p class="m">Cada venda ou doação aparece em uma linha. Se você tinha mais de um exemplar, só o exemplar vendido sai do acervo.</p>
 <div class="kpis"><div class="kpi"><b>${sv.length}</b><span>Vendidos</span></div><div class="kpi"><b>${dn.length}</b><span>Doados</span></div><div class="kpi"><b>${money(sv.reduce((a,o)=>a+(+o.x.price||0),0))}</b><span>Recebido nas vendas</span></div></div>
 <input id="sq2" type="search" placeholder="Buscar por título, autor ou para quem" value="${esc(SQ2)}" style="margin:12px 0"><div id="sl2"></div>`;
 const draw=()=>{const q=norm(SQ2),l=all.filter(o=>!q||norm([o.b.title,o.b.authors,o.x.to].join(" ")).includes(q)).sort((a,b)=>String(b.x.date||"").localeCompare(String(a.x.date||"")));
  $("#sl2").innerHTML=l.length?`<div class="tbw"><table class="tbl tbx dn"><thead><tr><th>Capa</th><th>Título</th><th>Tipo</th><th>Data</th><th>Para</th><th class="num">Preço</th><th>Situação</th><th></th></tr></thead><tbody>${l.map(o=>`<tr><td class="tc">${o.b.cover?`<img src="${esc(o.b.cover)}" referrerpolicy="no-referrer" loading="lazy" alt="">`:""}</td><td><button type="button" class="lk" data-ob="${o.b.id}">${esc(label(o.b))}</button></td><td>${esc(o.x.kind||"Vendido")}</td><td>${fmtD(o.x.date)||"—"}</td><td>${esc(o.x.to||"")||"—"}</td><td class="num">${o.x.price?money(+o.x.price):"—"}</td><td>${o.rem?`Restam ${o.rem} no acervo`:"Saiu do acervo"}</td><td>${o.i>=0?`<button type="button" class="lk dg" data-undo="${o.b.id}:${o.i}">desfazer</button>`:""}</td></tr>`).join("")}</tbody></table></div>`:'<div class="empty">Nenhuma venda ou doação registrada.</div>'};
 draw();$("#sq2").oninput=e=>{SQ2=e.target.value;draw()}}
$("#main").addEventListener("click",async e=>{const ob=e.target.closest("[data-ob]");if(ob)return showItem("b",+ob.dataset.ob);
 const u=e.target.closest("[data-undo]");if(!u||!confirm("Desfazer esta venda/doação? O exemplar volta ao acervo."))return;const [id,i]=u.dataset.undo.split(":").map(Number),b=books.find(x=>x.id===id);if(!b)return;b.sales=(b.sales||[]).filter((_,k)=>k!==i);await saveBook(b);await load();toast("Venda desfeita")});
/* exemplares: cópias do mesmo livro (não são edições diferentes) */
const copiesOf=r=>books.filter(b=>b!==r&&!b.wish&&!isBorr(b)&&((b.catId!=null&&b.catId===r.catId)||same(b)===same(r)));
function copiesInfo(r){if(r.wish)return"";const n=Math.max(1,+r.copies||1),sold=(r.sales||[]).length,others=copiesOf(r);if(n<2&&!sold&&!others.length)return"";
 return `<section class="ppsec"><h3>Exemplares</h3><p>${n>1||sold?`Neste registro: <b>${Math.max(0,n-sold)}</b> no acervo de ${n}${sold?` (${sold} vendido(s) ou doado(s))`:""}.`:""}</p>
 ${others.length?`<p class="m">Você tem outros registros deste mesmo livro (são exemplares, não edições diferentes):</p>${others.map(o=>`<p class="ref"><button type="button" class="lk" data-open="b:${o.id}">${esc(label(o))}</button> <span class="m">— ${isGone(o)?"vendido/doado":status(o)}${pd(o)?" · "+fmtD(pd(o)):""}</span></p>`).join("")}${others.some(o=>!isGone(o))?'<div class="homeq"><button type="button" data-act="mergecopies">Unir exemplares em um só registro</button></div>':""}`:""}</section>`}
async function mergeCopies(r){const os=copiesOf(r).filter(o=>!isGone(o));if(!os.length)return;if(!confirm(`Unir ${os.length+1} registros em um só (exemplares: ${os.reduce((a,o)=>a+Math.max(1,+o.copies||1),Math.max(1,+r.copies||1))})? Compras, vendas, empréstimos, notas e sessões serão somados e os registros duplicados removidos.`))return;
 let n=Math.max(1,+r.copies||1);for(const o of os){n+=Math.max(1,+o.copies||1);["purchases","sales","loans","notes","sessions"].forEach(k=>{if((o[k]||[]).length)r[k]=[...(r[k]||[]),...o[k]]})}
 r.copies=n;await saveBook(r);await store("books").delMany(os.map(o=>o.id));await load();toast("Exemplares unidos")}
function sellDlg(r){const d=$("#dlg");d.className="";
 d.innerHTML=`<h2>Vendi ou doei</h2><p class="m">${esc(label(r))}</p><div class="g"><label>Tipo<select id="sk"><option>Vendido</option><option>Doado</option></select></label><label>Data<input type="date" id="sd" value="${today()}"></label><label class="full">Nome (para quem)<input id="sn" list="people"></label><label>Preço (R$)<input type="number" id="sp" step="0.01" min="0"></label></div>
 <p class="m">${(()=>{const n=Math.max(1,+r.copies||1)-(r.sales||[]).length;return n>1?`Este registro tem ${n} exemplares. Só um exemplar sairá do acervo e o livro continua nele.`:"O livro sai do acervo e vai para a aba “Vendidos e doados”. Você pode trazê-lo de volta depois."})()}</p><div class="ft"><span class="sp"></span><button type="button" id="sx">Cancelar</button><button type="button" id="sv" class="pri">Confirmar</button></div>`;
 if(!d.open)d.showModal();$("#sx").onclick=()=>showItem("b",r.id);
 $("#sv").onclick=async()=>{const x={id:Date.now(),kind:$("#sk").value,date:$("#sd").value||today()};if($("#sn").value.trim())x.to=$("#sn").value.trim();if(+$("#sp").value>0)x.price=+$("#sp").value;r.sales=[...(r.sales||[]),x];r.sold="";await saveBook(r);d.close();await load();const rem=Math.max(0,Math.max(1,+r.copies||1)-r.sales.length);toast(rem?`Registrado em Vendidos e doados. Resta(m) ${rem} exemplar(es) no acervo.`:"Movido para Vendidos e doados")}}
function dupItem(s,r){if(!need())return;const b={...r};["id","catId","sy"].forEach(k=>delete b[k]);
 if(s==="b"){["work","readState","pagesRead","start","end","rating","review","rereads","sessions","notes","sales","loans","sold","signed","detach","borrowFrom","borrowDate","borrowDue","borrowBack"].forEach(k=>delete b[k]);b.purchases=[{}];b.copies=1;b.wish=false}
 b.added=today();b._dup=true;toast("Ajuste o que for diferente (título, edição, ISBN…) e salve.");edit(null,s==="b"?"books":"catalog",b)}
/* botões flutuantes: selecionar e voltar ao topo; barra de seleção fixa */
{const f=document.createElement("div");f.id="fab";f.innerHTML='<button type="button" id="fabsel" hidden>Selecionar</button><button type="button" id="fabtop" aria-label="Voltar ao topo" title="Voltar ao topo" hidden>↑</button>';document.body.append(f)}
function fabUpd(){const y=scrollY,can=!$("#selb").hidden&&!$("#tools").hidden,bar=selMode&&!$("#selact").hidden;$("#fabsel").hidden=!(can&&y>250&&!selMode);$("#fabtop").hidden=y<400;document.body.classList.toggle("selmode",bar);document.body.style.setProperty("--selh",bar?$("#selact").offsetHeight+"px":"0px")}
addEventListener("scroll",fabUpd,{passive:true});
$("#fabsel").onclick=()=>$("#selb").click();$("#selx").onclick=()=>$("#selb").click();
$("#fabtop").onclick=()=>scrollTo({top:0,behavior:matchMedia("(prefers-reduced-motion:reduce)").matches?"auto":"smooth"});

/* ---------- Leitura da Bíblia: capítulos lidos, tempo e qual Bíblia ---------- */
const BIB=[["GN","Gênesis",50],["EX","Êxodo",40],["LV","Levítico",27],["NM","Números",36],["DT","Deuteronômio",34],["JS","Josué",24],["JZ","Juízes",21],["RT","Rute",4],["1SM","1 Samuel",31],["2SM","2 Samuel",24],["1RS","1 Reis",22],["2RS","2 Reis",25],["1CR","1 Crônicas",29],["2CR","2 Crônicas",36],["ED","Esdras",10],["NE","Neemias",13],["ET","Ester",10],["JB","Jó",42],["SL","Salmos",150],["PV","Provérbios",31],["EC","Eclesiastes",12],["CT","Cantares de Salomão",8],["IS","Isaías",66],["JR","Jeremias",52],["LM","Lamentações",5],["EZ","Ezequiel",48],["DN","Daniel",12],["OS","Oseias",14],["JL","Joel",3],["AM","Amós",9],["OB","Obadias",1],["JN","Jonas",4],["MQ","Miqueias",7],["NA","Naum",3],["HC","Habacuque",3],["SF","Sofonias",3],["AG","Ageu",2],["ZC","Zacarias",14],["ML","Malaquias",4],
["MT","Mateus",28],["MC","Marcos",16],["LC","Lucas",24],["JO","João",21],["AT","Atos",28],["RM","Romanos",16],["1CO","1 Coríntios",16],["2CO","2 Coríntios",13],["GL","Gálatas",6],["EF","Efésios",6],["FP","Filipenses",4],["CL","Colossenses",4],["1TS","1 Tessalonicenses",5],["2TS","2 Tessalonicenses",3],["1TM","1 Timóteo",6],["2TM","2 Timóteo",4],["TT","Tito",3],["FM","Filemom",1],["HB","Hebreus",13],["TG","Tiago",5],["1PE","1 Pedro",5],["2PE","2 Pedro",3],["1JO","1 João",5],["2JO","2 João",1],["3JO","3 João",1],["JD","Judas",1],["AP","Apocalipse",22]];
const BIBOT=39,BIBT=BIB.reduce((a,x)=>a+x[2],0),BIBOTT=BIB.slice(0,BIBOT).reduce((a,x)=>a+x[2],0),BIBFLAT=BIB.flatMap(([c,,n])=>Array.from({length:n},(_,i)=>c+":"+(i+1)));
const isBible=b=>b.tipo==="biblia";
let bibSel=+(localStorage.getItem("bibSel")||0),bibAll=false;const bibOpen=new Set();
const bibList=()=>books.filter(b=>!b.wish&&!isGone(b)&&!(b.borrowFrom&&b.borrowBack)&&isBible(b)),bibCur=()=>{const l=bibList();return l.find(b=>b.id===bibSel)||l.find(b=>status(b)==="Lendo")||l[0]||null};
const bibCnt=b=>{const m=b.chRead||{};let n=0,ot=0;BIB.forEach(([c],i)=>{const k=Object.keys(m[c]||{}).length;n+=k;if(i<BIBOT)ot+=k});return {n,ot,nt:n-ot}};
function bibNext(b){const m=b.chRead||{},rd=k=>{const [c,n]=k.split(":");return m[c]&&m[c][n]};let s=b.bibLast?BIBFLAT.indexOf(b.bibLast)+1:0;if(s<0)s=0;for(let i=0;i<BIBFLAT.length;i++){const k=BIBFLAT[(s+i)%BIBFLAT.length];if(!rd(k))return k}return null}
const bibName=k=>{const [c,n]=k.split(":");return `${(BIB.find(x=>x[0]===c)||[])[1]} ${n}`};
function bibStats(b){const c=bibCnt(b),pct=Math.round(c.n/BIBT*100),ss=b.sessions||[],min=ss.reduce((a,x)=>a+(+x.min||0),0),sb=ss.filter(x=>x.ref),nx=bibNext(b);
 return `<div class="kpis"><div class="kpi"><b>${c.n}/${BIBT}</b><span>capítulos lidos (${pct}%)</span></div><div class="kpi"><b>${Math.round(c.ot/BIBOTT*100)}%</b><span>Antigo Testamento</span></div><div class="kpi"><b>${Math.round(c.nt/(BIBT-BIBOTT)*100)}%</b><span>Novo Testamento</span></div><div class="kpi"><b>${hm(min)}</b><span>tempo de leitura (${sb.length} registros)</span></div>${b.bibRounds?`<div class="kpi"><b>${b.bibRounds+1}ª</b><span>leitura</span></div>`:""}</div><div class="bar"><i style="width:${pct}%"></i></div>
 <div class="homeq"><button type="button" class="pri" data-bib="reg">⏱ Registrar leitura</button>${nx?`<button type="button" data-bib="next" data-ref="${nx}">Continuar: ${esc(bibName(nx))}</button>`:""}<button type="button" data-bib="round">Começar nova leitura</button></div>`}
function vBiblia(){const l=bibList(),b=bibCur();
 if(!b){$("#main").innerHTML=`<h2 style="margin-top:0">Leitura da Bíblia</h2><div class="empty">Nenhuma Bíblia no seu acervo.<br><br>A leitura por capítulos vale só para itens do tipo <b>Bíblia</b>. Cadastre uma Bíblia ou mude o tipo dos seus livros (no cadastro, ou em Selecionar → Editar em massa → Tipo).<br><br><button type="button" class="pri" data-bib="new">Cadastrar uma Bíblia</button> </div>`;return}
 const grp=(t,a,z)=>`<h3 class="hh">${t}</h3>`+BIB.slice(a,z).map(([c,n,tt])=>{const m=(b.chRead||{})[c]||{},k=Object.keys(m).length;return `<details class="bk" data-bk="${c}" ${bibOpen.has(c)?"open":""}><summary><span>${n}</span><span class="m cnt">${k}/${tt}</span><span class="bar mini"><i style="width:${Math.round(k/tt*100)}%"></i></span></summary><div class="chs">${Array.from({length:tt},(_,i)=>`<button type="button" class="chb${m[i+1]?" on":""}" data-ch="${c}:${i+1}"${m[i+1]?` title="Lido em ${fmtD(m[i+1])}"`:""}>${i+1}</button>`).join("")}</div><div class="homeq"><button type="button" class="lk" data-bkall="${c}">Marcar livro inteiro</button><button type="button" class="lk" data-bkclr="${c}">Desmarcar</button></div></details>`}).join("");
 const hist=(b.sessions||[]).filter(x=>x.ref).slice().sort((x,y)=>(y.date+(y.time||"")).localeCompare(x.date+(x.time||""))).slice(0,10);
 $("#main").innerHTML=`<h2 style="margin-top:0">Leitura da Bíblia</h2><div class="hero"><label class="fl" style="max-width:420px">Bíblia que estou lendo<select id="bsel">${l.map(x=>`<option value="${x.id}" ${x.id===b.id?"selected":""}>${esc(label(x))}${x.publisher?" — "+esc(x.publisher):""}</option>`).join("")}</select></label><div id="bst">${bibStats(b)}</div></div>
 ${hist.length?`<h3 class="hh">Últimas leituras</h3>${hist.map(x=>`<div class="rh"><span>${fmtD(x.date)}${x.time?" "+x.time:""} — <b>${esc(x.ref)}</b>${x.min?" · "+hm(x.min):""}</span></div>`).join("")}`:""}
 ${grp("Antigo Testamento",0,BIBOT)}${grp("Novo Testamento",BIBOT,BIB.length)}`}
function bibPart(c){const b=bibCur();if(!b)return;const bk=BIB.find(x=>x[0]===c),m=(b.chRead||{})[c]||{},k=Object.keys(m).length,d=document.querySelector(`[data-bk="${c}"]`);
 if(d){d.querySelector(".cnt").textContent=k+"/"+bk[2];d.querySelector(".bar i").style.width=Math.round(k/bk[2]*100)+"%"}$("#bst").innerHTML=bibStats(b)}
function bibleDlg(pre,focusNote){const b=bibCur();if(!b)return toast("Cadastre ou escolha uma Bíblia no seu acervo");const d=$("#dlg");d.className="";const nx=pre||bibNext(b)||BIBFLAT[0],[pc,pch]=nx.split(":"),bi=Math.max(0,BIB.findIndex(x=>x[0]===pc));
 d.innerHTML=`<h2>Registrar leitura da Bíblia</h2><p class="m">${esc(label(b))}</p><div class="rtimer"><div id="rtc" class="rtc">00:00:00</div><div class="rtb"><button type="button" id="rts" class="pri">Iniciar</button><button type="button" id="rtp" hidden>Pausar</button><button type="button" id="rtr">Zerar</button></div></div>
 <fieldset><legend>Capítulos lidos</legend><div class="g"><label class="full">Livro<select id="bkb">${BIB.map(([c,n],i)=>`<option value="${c}" ${i===bi?"selected":""}>${n}</option>`).join("")}</select></label><label>Do capítulo<input type="number" id="bkf" min="1" value="${pch}"></label><label>Até o capítulo<input type="number" id="bkt" min="1" value="${pch}"></label><label>Data<input type="date" id="bkd" value="${today()}"></label><label>Tempo (minutos)<input type="number" id="bkm" min="0"></label><label class="full">Nota (opcional)<textarea id="bkn" rows="2" placeholder="O que você aprendeu nesta leitura?"></textarea></label></div>
  <p class="m" id="bkp"></p><div class="ft"><button type="button" id="bkpg">Registrar por páginas</button><span class="sp"></span><button type="button" id="bkx">Cancelar</button><button type="button" id="bks" class="pri">Salvar leitura</button></div></fieldset>`;
 if(!d.open)d.showModal();const id=b.id,prev=()=>{const bk=BIB.find(x=>x[0]===$("#bkb").value),f=+$("#bkf").value,t=+$("#bkt").value;$("#bkp").textContent=f>=1&&t>=f&&t<=bk[2]?`Marcará ${bk[1]} ${f===t?f:f+"–"+t} (${t-f+1} capítulo${t>f?"s":""}).`:`${bk[1]} tem ${bk[2]} capítulos.`};["bkb","bkf","bkt"].forEach(x=>$("#"+x).addEventListener("input",prev));prev();
 const upd=()=>{const t=rtGet(),m=t&&t.id===id;$("#rtc").textContent=fmtT(m?rtMs(t):0);$("#rts").textContent=m&&t.t0?"Em andamento…":(m&&t.acc?"Continuar":"Iniciar");$("#rts").disabled=!!(m&&t.t0);$("#rtp").hidden=!(m&&t.t0)};
 const iv=setInterval(()=>{if(!d.open||!$("#rtc"))return clearInterval(iv);upd()},500);d.addEventListener("close",()=>{clearInterval(iv);render()},{once:true});upd();
 $("#rts").onclick=()=>{const t=rtGet();if(t&&t.id!==id&&!confirm("Há um cronômetro de outro livro. Substituir?"))return;const m=t&&t.id===id?t:{id,acc:0,t0:0};m.t0=Date.now();rtSet(m);upd()};
 $("#rtp").onclick=()=>{const t=rtGet();if(!t||t.id!==id)return;t.acc=rtMs(t);t.t0=0;rtSet(t);$("#bkm").value=Math.max(1,Math.round(t.acc/60000));upd()};
 $("#rtr").onclick=()=>{rtSet(null);$("#bkm").value="";upd()};
 $("#bkx").onclick=()=>d.close();$("#bkpg").onclick=()=>readDlg(id,false,true);
 $("#bks").onclick=async()=>{const code=$("#bkb").value,bk=BIB.find(x=>x[0]===code),f=+$("#bkf").value,t=+$("#bkt").value;if(!(f>=1&&t>=f&&t<=bk[2]))return toast(`Informe capítulos de 1 a ${bk[2]}`);
  const date=$("#bkd").value||today(),tm=rtGet();let min=+$("#bkm").value;if(!min&&tm&&tm.id===id)min=Math.max(1,Math.round(rtMs(tm)/60000));
  b.chRead=b.chRead||{};b.chRead[code]=b.chRead[code]||{};const chs=[];for(let i=f;i<=t;i++){if(!b.chRead[code][i])b.chRead[code][i]=date;chs.push(code+":"+i)}
  const now=new Date(),pad=n=>String(n).padStart(2,"0"),ref=`${bk[1]} ${f===t?f:f+"–"+t}`;b.sessions=[...(b.sessions||[]),{id:Date.now(),date,time:pad(now.getHours())+":"+pad(now.getMinutes()),min:min||0,ref,ch:chs}];
  b.bibLast=code+":"+t;if(!b.start)b.start=date;if(!b.readState||["Não lido","Pausado","Desisti"].includes(b.readState))b.readState="Lendo";
  const nt=$("#bkn").value.trim();if(nt)b.notes=[...(b.notes||[]),{id:Date.now()+1,date,page:ref,text:nt}];if(tm&&tm.id===id)rtSet(null);
  await saveBook(b);toast(`${ref} registrado`);if(bibCnt(b).n>=BIBT&&confirm("Você leu a Bíblia inteira! Marcar como lida?")){b.readState="Lido";b.end=date;b.bibRounds=b.bibRounds||0;await saveBook(b)}
  d.close();if(view==="biblia")vBiblia()};
 if(focusNote)$("#bkn").focus()}
$("#main").addEventListener("click",async e=>{const t=e.target;
 const c=t.closest("[data-ch]");if(c&&view==="biblia"){const b=bibCur();if(!b)return;const [code,n]=c.dataset.ch.split(":");b.chRead=b.chRead||{};b.chRead[code]=b.chRead[code]||{};if(b.chRead[code][n]){delete b.chRead[code][n];c.classList.remove("on");c.removeAttribute("title")}else{b.chRead[code][n]=today();c.classList.add("on");c.title="Lido em "+fmtD(today())}b.bibLast=code+":"+n;bibPart(code);await saveBook(b);return}
 const ba=t.closest("[data-bkall],[data-bkclr]");if(ba&&view==="biblia"){const b=bibCur();if(!b)return;const code=ba.dataset.bkall||ba.dataset.bkclr,bk=BIB.find(x=>x[0]===code);b.chRead=b.chRead||{};
  if(ba.dataset.bkall){b.chRead[code]=b.chRead[code]||{};for(let i=1;i<=bk[2];i++)if(!b.chRead[code][i])b.chRead[code][i]=today()}else{if(!confirm(`Desmarcar todos os capítulos de ${bk[1]}?`))return;delete b.chRead[code]}bibOpen.add(code);await saveBook(b);return vBiblia()}
 const bb=t.closest("[data-bib]");if(!bb||view!=="biblia")return;const a=bb.dataset.bib,b=bibCur();
 if(a==="reg")return bibleDlg();if(a==="next")return bibleDlg(bb.dataset.ref);
 if(a==="new")return edit(null,"books",{tipo:"biblia",title:"Bíblia",copies:1,added:today(),language:"Pt-Br",format:"Capa dura",edition:"1ª ed.",categories:"Bíblia",purchases:[{}]});
 if(a==="round"&&b&&confirm("Começar uma nova leitura? As marcações de capítulos serão zeradas (o histórico de sessões é mantido).")){b.bibRounds=(b.bibRounds||0)+1;b.chRead={};b.bibLast="";await saveBook(b);vBiblia()}});
$("#main").addEventListener("change",e=>{if(view!=="biblia")return;if(e.target.id==="bsel"){bibSel=+e.target.value;try{localStorage.setItem("bibSel",bibSel)}catch{}vBiblia()}else if(e.target.id==="ball"){bibAll=e.target.checked;vBiblia()}});
$("#main").addEventListener("toggle",e=>{const d=e.target;if(d.dataset&&d.dataset.bk){d.open?bibOpen.add(d.dataset.bk):bibOpen.delete(d.dataset.bk)}},true);

/* ---------- Livros emprestados a mim ---------- */
const addDays=(d,n)=>{const x=new Date(d+"T12:00:00");x.setDate(x.getDate()+n);return x.toISOString().slice(0,10)};
const dueSt=b=>{if(b.borrowBack)return {txt:"devolvido em "+fmtD(b.borrowBack),urg:false,cls:""};if(!b.borrowDue)return {txt:"sem data de devolução",urg:false,cls:""};const t=today();
 if(b.borrowDue<t){const n=Math.round((new Date(t)-new Date(b.borrowDue))/864e5);return {txt:`atrasado há ${n} dia(s) (devolver até ${fmtD(b.borrowDue)})`,urg:true,cls:"late"}}
 const n=Math.round((new Date(b.borrowDue)-new Date(t))/864e5);return {txt:n===0?"devolver hoje":n<=3?`devolver em ${n} dia(s) (${fmtD(b.borrowDue)})`:`devolver até ${fmtD(b.borrowDue)}`,urg:n<=3,cls:n<=3?"soon":""}};
function borrowBox(r){if(!r.borrowFrom)return"";const ds=dueSt(r);
 return `<section class="ppsec"><p><b>Livro emprestado a mim</b> por ${esc(r.borrowFrom)}${r.borrowDate?` em ${fmtD(r.borrowDate)}`:""} — <span class="${ds.cls}">${esc(ds.txt)}</span>.</p>${r.borrowBack?"":`<div class="homeq"><button type="button" class="pri" data-act="bret">Devolvi</button><button type="button" data-act="bext">Prorrogar</button><button type="button" data-act="bown">Comprei este livro</button></div>`}</section>`}
function borrowDlg(c){const d=$("#dlg");d.className="";
 d.innerHTML=`<h2>Peguei emprestado</h2><p class="m">${esc(label(c))}</p><div class="g"><label class="full">Quem emprestou<input id="bwf" list="people" placeholder="Nome da pessoa ou biblioteca"></label><label>Peguei em<input type="date" id="bwd" value="${today()}"></label><label>Devolver até (opcional)<input type="date" id="bwu"></label></div>
 <p class="m">O livro aparece na aba “Emprestados para mim”, não entra no seu acervo nem no valor investido, e você pode registrar leitura e notas normalmente.</p><div class="ft"><span class="sp"></span><button type="button" id="bwx">Cancelar</button><button type="button" id="bws" class="pri">Salvar</button></div>`;
 if(!d.open)d.showModal();$("#bwx").onclick=()=>d.close();
 $("#bws").onclick=async()=>{const f=$("#bwf").value.trim();if(!f)return toast("Informe quem emprestou o livro");const nb=toBook(c,{wish:false,copies:1,borrowFrom:f,borrowDate:$("#bwd").value||today(),borrowDue:$("#bwu").value||""});delete nb.purchases;await store("books").add(nb);d.close();await load();view="emprestados";render();toast("Adicionado aos emprestados para mim")}}
function borrowPick(){const d=$("#dlg");d.className="";
 d.innerHTML=`<h2>Peguei emprestado</h2><p class="m">Procure o livro no catálogo. Se ainda não estiver lá, cadastre um livro novo.</p><input id="bpq" type="search" placeholder="Título, autor ou ISBN" autofocus><div id="bpr" style="margin-top:8px"></div><div class="ft"><button type="button" id="bpn">Cadastrar livro novo</button><span class="sp"></span><button type="button" id="bpx">Fechar</button></div>`;
 if(!d.open)d.showModal();let res=[];$("#bpx").onclick=()=>d.close();
 $("#bpq").oninput=e=>{const q=norm(e.target.value.trim());res=q.length<2?[]:catalog.filter(c=>norm([c.title,c.authors,c.isbn].join(" ")).includes(q)).slice(0,12);$("#bpr").innerHTML=res.map((c,i)=>`<button type="button" data-bp="${i}" style="display:block;width:100%;text-align:left;margin-bottom:4px">${esc(label(c))} <span class="m">— ${esc(sp(c.authors).map(nice).join(", "))} ${esc(yr(c))}</span></button>`).join("")||(q.length<2?"":'<p class="m">Nada encontrado.</p>')};
 $("#bpr").onclick=e=>{const b=e.target.closest("[data-bp]");if(b)borrowDlg(res[+b.dataset.bp])};
 $("#bpn").onclick=()=>{d.close();edit(null,"books",{tipo:"livro",copies:1,added:today(),language:"Pt-Br",format:"Capa comum",edition:"1ª ed.",borrowDate:today()});toast("Preencha “Emprestado a mim por” na aba Minhas informações.")}}
function borrowAct(b,kind){const d=$("#dlg");d.className="";const t={ret:["Devolvi o livro","Data da devolução",today()],ext:["Prorrogar devolução","Nova data para devolver",b.borrowDue||addDays(today(),7)]}[kind];
 if(kind==="own"){if(confirm(`Agora “${label(b)}” é seu? Ele passa a fazer parte do seu acervo e deixa de ser emprestado.`)){["borrowFrom","borrowDate","borrowDue","borrowBack"].forEach(k=>b[k]="");b.purchases=[...(b.purchases||[]),{kind:"Comprei",date:today()}];saveBook(b).then(async()=>{await load();showItem("b",b.id);toast("Livro movido para o seu acervo")})}return}
 d.innerHTML=`<h2>${t[0]}</h2><p class="m">${esc(label(b))} — de ${esc(b.borrowFrom)}</p><label>${t[1]}<input type="date" id="bad" value="${t[2]}"></label><div class="ft"><span class="sp"></span><button type="button" id="bax">Cancelar</button><button type="button" id="bas" class="pri">Salvar</button></div>`;
 if(!d.open)d.showModal();$("#bax").onclick=()=>showItem("b",b.id);
 $("#bas").onclick=async()=>{const v=$("#bad").value;if(!v)return toast("Informe a data");if(kind==="ret")b.borrowBack=v;else b.borrowDue=v;await saveBook(b);await load();if(view==="emprestados"){d.close();render()}else showItem("b",b.id);toast(kind==="ret"?"Devolução registrada":"Nova data salva")}}
function vEmprestados(){const act=books.filter(b=>isBorr(b)&&!b.borrowBack).sort((a,b)=>String(a.borrowDue||"9999").localeCompare(String(b.borrowDue||"9999"))),done=books.filter(b=>isBorr(b)&&b.borrowBack).sort((a,b)=>String(b.borrowBack).localeCompare(String(a.borrowBack))),late=act.filter(b=>dueSt(b).cls==="late").length;
 const card=b=>{const ds=dueSt(b);return `<div class="rcard"><div class="rcv" data-bw="open:${b.id}">${cover(b)}</div><div class="rci"><b>${esc(label(b))}</b><p class="m">De <b>${esc(b.borrowFrom)}</b>${b.borrowDate?" · desde "+fmtD(b.borrowDate):""}</p><p class="${ds.cls}" style="margin:2px 0"><b>${esc(ds.txt)}</b></p>${b.pages||b.pagesRead?`<div class="bar"><i style="width:${prog(b)}%"></i></div>`:""}<p class="m">${status(b)}${b.pages?` · pág. ${b.pagesRead||0} / ${b.pages}`:""}</p>
  <div class="homeq"><button type="button" class="pri" data-bw="read:${b.id}">⏱ Ler agora</button><button type="button" data-bw="ret:${b.id}">Devolvi</button><button type="button" data-bw="ext:${b.id}">Prorrogar</button><button type="button" data-bw="own:${b.id}">Comprei este</button></div></div></div>`};
 $("#main").innerHTML=`<h2 style="margin-top:0">Emprestados para mim</h2><p class="m">Livros que você pegou emprestado para ler. Eles não entram no seu acervo nem no valor investido.</p><div class="homeq"><button type="button" class="pri" data-bw="add:0">Peguei emprestado</button></div>
 <div class="kpis" style="margin-top:12px"><div class="kpi"><b>${act.length}</b><span>Comigo agora</span></div><div class="kpi"><b>${late}</b><span>Atrasados</span></div><div class="kpi"><b>${done.length}</b><span>Já devolvidos</span></div></div>
 ${act.length?act.map(card).join(""):'<div class="empty">Nenhum livro emprestado com você no momento.</div>'}
 ${done.length?`<h3 class="hh">Devolvidos</h3>${done.map(b=>`<div class="rh"><span><button type="button" class="lk" data-bw="open:${b.id}">${esc(label(b))}</button> <span class="m">— de ${esc(b.borrowFrom)} · ${esc(dueSt(b).txt)} · ${status(b)}</span></span></div>`).join("")}`:""}`}
$("#main").addEventListener("click",e=>{const t=e.target.closest("[data-bw]");if(!t||view!=="emprestados")return;const [a,id]=t.dataset.bw.split(":"),b=books.find(x=>x.id===+id);
 if(a==="add")return borrowPick();if(!b)return;if(a==="open")return showItem("b",b.id);if(a==="read")return readDlg(b.id);borrowAct(b,a)});

/* ---------- Título original, etiquetas das fontes e menu lateral ---------- */
const setTags=(f,it)=>{const a=it.ctags||sp(it.categories);if(a&&a.length&&f.elements.ctags&&!f.elements.ctags.value)f.elements.ctags.value=a.join(", ")};
async function ensureOriginal(m){const t=String(m.originalTitle||"").trim();if(!t||norm(t)===norm(m.title||""))return;if(m.origId!=null&&catalog.some(c=>c.id===m.origId))return;
 const A=authSet(m);let c=catalog.find(x=>x.tipo!=="revista"&&norm(x.title)===norm(t)&&(!A.size||!authSet(x).size||[...A].some(a=>authSet(x).has(a))));
 if(!c){const n={tipo:"livro",title:t,authors:m.authors||"",language:m.originalLang||"Inglês",added:today(),sy:1};try{n.id=await store("catalog").add(n);catalog.push(n);c=n;toast(`Obra original “${t}” criada no catálogo e ligada a este livro`)}catch{return}}
 m.origId=c.id}
const origSec=(s,r)=>{const cid=s==="b"?r.catId:r.id,orig=r.origId!=null?catalog.find(c=>c.id===r.origId):null,tr=cid==null?[]:catalog.filter(c=>c.origId===cid&&c.id!==cid);if(!r.originalTitle&&!orig&&!tr.length)return"";
 return `<section class="ppsec"><h3>Obra original e traduções</h3>${orig?`<p>Esta obra é tradução de: <button type="button" class="lk" data-open="c:${orig.id}">${esc(label(orig))}</button> <span class="m">${esc(orig.language||"")}</span></p>`:(r.originalTitle?`<p>Título original: <b>${esc(r.originalTitle)}</b>${r.originalLang?` (${esc(r.originalLang)})`:""}</p>`:"")}${tr.length?`<p class="m">Traduções e versões em outros idiomas:</p>${tr.map(c=>`<p class="ref"><button type="button" class="lk" data-open="c:${c.id}">${esc(label(c))}</button> <span class="m">${esc(c.language||"")}</span></p>`).join("")}`:""}</section>`};
/* menu lateral com todas as seções */
const MENU=[["Biblioteca",[["inicio","Início"],["livros","Acervo"],["prateleiras","Prateleiras"],["desejos","Lista de desejo"],["emprestados","Emprestados para mim"],["saidos","Vendidos e doados"]]],["Descobrir",[["explorar","Explorar o catálogo"],["autores","Autores"],["editoras","Editoras"],["colecoes","Coleções"]]],["Minhas leituras",[["biblia","Leitura da Bíblia"],["planejamento","Planejamento de leituras"],["planos","Planos de Estudo"],["stats","Estatísticas"],["metas","Metas de leitura"]]],["Administração",[["gerenciar","Gerenciar dados"]]]];
const PUBV=["inicio","explorar","autores","colecoes","editoras"],PRIMV=["inicio","livros","explorar","desejos"];
function drawerHtml(){const ok=v=>user||PUBV.includes(v);
 return `<div class="dh"><img src="favicon.svg" alt="" width="30" height="30"><b>Acervo Bíblico</b><button type="button" id="dclose" aria-label="Fechar menu">×</button></div>${MENU.map(([t,l])=>{const it=l.filter(([v])=>ok(v));return it.length?`<h3>${t}</h3>${it.map(([v,n])=>`<button type="button" class="dm" data-v="${v}" aria-current="${v===view?"page":"false"}">${n}</button>`).join("")}`:""}).join("")}
 <h3>Ações</h3>${user?`<button type="button" class="dm" data-dact="new">Novo livro</button><button type="button" class="dm" data-dact="quick">Adicionar vários</button><button type="button" class="dm" data-dact="import">Importar planilha</button><button type="button" class="dm" data-dact="bk">Backup e dados</button><button type="button" class="dm" data-dact="out">Sair</button>`:`<button type="button" class="dm" data-dact="in">Entrar ou criar conta</button>`}`}
function menuOpen(o){const dr=$("#drawer");if(o){dr.innerHTML=drawerHtml();dr.hidden=false;$("#scrim").hidden=false;document.body.style.overflow="hidden";$("#menub").setAttribute("aria-expanded","true");const c=dr.querySelector('[aria-current="page"]')||dr.querySelector(".dm");c&&c.focus()}
 else{dr.hidden=true;$("#scrim").hidden=true;document.body.style.overflow="";$("#menub").setAttribute("aria-expanded","false")}}
$("#menub").onclick=()=>menuOpen($("#drawer").hidden);$("#scrim").onclick=()=>menuOpen(false);
$("#drawer").onclick=e=>{if(e.target.id==="dclose")return menuOpen(false);const t=e.target.closest("[data-v],[data-dact]");if(!t)return;menuOpen(false);
 if(t.dataset.v)return $("#tabs").onclick({target:t});const a=t.dataset.dact;({new:()=>$("#add").click(),quick:()=>$("#addi").click(),import:()=>importWizard(),bk:()=>$("#bk").click(),out:()=>$("#out").click(),in:()=>$("#in").click()})[a]()};
document.addEventListener("keydown",e=>{if(e.key==="Escape"&&!$("#drawer").hidden)menuOpen(false)});
function curTab(){const x=MENU.flatMap(g=>g[1]).find(([v])=>v===view);$("#curtab").textContent=x&&!PRIMV.includes(view)?"› "+x[1]:""}

/* ---------- Filtros do exemplar, mesclar livros e visão agrupada ---------- */
let CITED=null;const citedSet=()=>{if(!CITED){CITED=new Set([...books,...catalog].flatMap(x=>(x.refs||[]).map(r=>r.k)));setTimeout(()=>{CITED=null},0)}return CITED};
const isCited=b=>{const s=citedSet();return view==="explorar"?s.has("c:"+b.id):(s.has("b:"+b.id)||(b.catId!=null&&s.has("c:"+b.catId)))};
async function mergeCat(keep,drops){const k=catalog.find(c=>c.id===keep),ds=drops.map(i=>catalog.find(c=>c.id===i)).filter(Boolean);
 ds.forEach(d=>{SH.forEach(f=>{if((k[f]===undefined||k[f]===""||(Array.isArray(k[f])&&!k[f].length))&&d[f])k[f]=d[f]});k.ctags=[...new Set([...(k.ctags||[]),...(d.ctags||[])])]});k.sy=1;await putStrict("catalog",k);
 for(const d of ds)for(const p of precos.filter(x=>x.cat===d.id))await addPrice(keep,p);
 const dk=drops.map(i=>"c:"+i),fix=x=>{let ch=false;(x.refs||[]).forEach(r=>{if(dk.includes(r.k)){r.k="c:"+keep;ch=true}});return ch},bc=books.filter(b=>drops.includes(b.catId)),br=books.filter(fix),cr=catalog.filter(fix);bc.forEach(b=>b.catId=keep);
 const bs=[...new Set([...bc,...br])];if(bs.length)await store("books").putMany(bs);if(cr.length)await store("catalog").putMany(cr);await store("catalog").delMany(drops)}
async function mergeOwned(keep,drops){let n=Math.max(1,+keep.copies||1);
 for(const o of drops){n+=Math.max(1,+o.copies||1);["purchases","sales","loans","notes","sessions"].forEach(k=>{if((o[k]||[]).length)keep[k]=[...(keep[k]||[]),...o[k]]});mergeBlank(keep,o);
  keep.tags=[...new Set([...(keep.tags||[]),...(o.tags||[])])];["shelf","rating","review","start","end","readState","pagesRead"].forEach(f=>{if((keep[f]===undefined||keep[f]===""||keep[f]===0)&&o[f])keep[f]=o[f]});
  if(o.chRead){keep.chRead=keep.chRead||{};Object.entries(o.chRead).forEach(([c,m])=>{keep.chRead[c]={...m,...(keep.chRead[c]||{})}})}}
 keep.copies=n;await saveBook(keep);await store("books").delMany(drops.map(o=>o.id));await pushCat(keep)}
function mergeSel(){const ex=view==="explorar",arr=ex?catalog:books,l=[...sel].map(i=>arr.find(x=>x.id===i)).filter(Boolean);if(l.length<2)return toast("Selecione 2 ou mais livros para mesclar");const d=$("#dlg");d.className="";
 d.innerHTML=`<h2>Mesclar ${l.length} livros</h2><p class="m">Escolha o registro que será <b>mantido</b>. Os campos em branco dele são completados com os dos outros; ${ex?"preços, vínculos e referências passam para ele":"os exemplares, compras, vendas, empréstimos, notas e sessões são somados"}. Os outros registros são removidos. Vale para livros com títulos diferentes também.</p>
 ${l.map((b,i)=>`<label class="ck2 mgl"><input type="radio" name="mgk" value="${b.id}" ${i===0?"checked":""}><span>${esc(label(b))} <span class="m">— ${esc(sp(b.authors).map(nice).join(", "))} · ${esc(b.publisher||"")} · ISBN ${esc(b.isbn||"—")}</span></span></label>`).join("")}
 <div class="ft"><span class="sp"></span><button type="button" id="mgx">Cancelar</button><button type="button" id="mgo" class="pri">Mesclar</button></div>`;
 d.showModal();$("#mgx").onclick=()=>d.close();
 $("#mgo").onclick=async()=>{const keep=+d.querySelector("input[name=mgk]:checked").value,drops=l.map(b=>b.id).filter(i=>i!==keep);if(!confirm(`Mesclar ${l.length} registros em um só? Esta ação não pode ser desfeita.`))return;$("#mgo").disabled=true;
  try{if(ex)await mergeCat(keep,drops);else await mergeOwned(books.find(b=>b.id===keep),drops.map(i=>books.find(b=>b.id===i)).filter(Boolean))}catch(e){toast("Não consegui mesclar: "+(e.message||e));$("#mgo").disabled=false;return}
  d.close();sel.clear();selMode=false;await load();toast("Livros mesclados")}}
$("#selmg").onclick=mergeSel;
/* visão agrupada */
let GB="category";const GOP=new Set();
const gKeys={category:b=>sp(b.categories),tag:b=>[...new Set([...(b.tags||[]),...(b.ctags||[])])],collection:b=>[b.collection],author:b=>sp(b.authors).map(nice),publisher:b=>[b.publisher],format:b=>[b.format],language:b=>[b.language],rstatus:b=>[status(b)]},
 gNone={category:"Sem categoria",tag:"Sem etiqueta",collection:"Sem coleção",author:"Sem autor",publisher:"Sem editora",format:"Sem formato",language:"Sem idioma",rstatus:"—"};
function grpHtml(l){const f=gKeys[GB]||gKeys.category,none=gNone[GB],m=new Map();l.forEach(b=>{let ks=f(b).filter(Boolean);if(!ks.length)ks=[none];ks.forEach(k=>{if(!m.has(k))m.set(k,[]);m.get(k).push(b)})});
 const names=[...m.keys()].sort((a,b)=>(a===none)-(b===none)||((/b[ií]blia/i.test(b)?1:0)-(/b[ií]blia/i.test(a)?1:0))||norm(a).localeCompare(norm(b),"pt-BR")),
 item=b=>`<div class="ci" data-id="${b.id}" tabindex="0" role="button"><div class="cw">${cover(b)}${view==="livros"&&status(b)==="Lido"?'<span class="cb ok">Lido</span>':""}</div><div class="pprt">${esc(label(b))}</div></div>`,
 sec=(k,it)=>{const o=GOP.has(k);return `<section class="colc"><div class="pph"><h3>${esc(k)} <span class="m">(${it.length})</span></h3><button type="button" class="lk" data-gt="${esc(k)}">${o?"Mostrar menos":"Ver todos"}</button></div><div class="car">${o?"":'<button type="button" class="cn" data-cs="-1" aria-label="Anterior">‹</button>'}<div class="ctrack${o?" wrap":""}">${it.map(item).join("")}</div>${o?"":'<button type="button" class="cn" data-cs="1" aria-label="Próximo">›</button>'}</div></section>`};
 return `<p class="m" style="margin:0 0 10px">${m.size} grupo(s). Cada livro aparece em todos os grupos a que pertence; os grupos de Bíblias vêm primeiro.</p>`+names.map(k=>sec(k,m.get(k))).join("")+sec("Todos os livros",l)}
$("#main").addEventListener("click",e=>{const t=e.target.closest("[data-gt]");if(!t)return;const k=t.dataset.gt;GOP.has(k)?GOP.delete(k):GOP.add(k);render()});
$("#gby").addEventListener("change",e=>{GB=e.target.value;GOP.clear();saveUI();render()});
if(UI.gb&&gKeys[UI.gb])GB=UI.gb;$("#gby").value=GB;

/* ---------- Outro ISBN = outra edição ou formato ---------- */
function isbnEdDlg(s,r){const d=$("#dlg");d.className="";const FMT=((FIELDS.find(f=>f[0]==="format")||[])[3]||[]);
 d.innerHTML=`<h2>Adicionar edição, tradução ou obra original</h2><p class="m">Cadastra um novo item ligado a “${esc(label(r))}”, com ISBN, capa, formato e ano próprios.</p>
 <div class="g"><label class="full">Relação com este livro<select id="eirel"><option value="ed">Outra edição ou formato (mesmo idioma)</option><option value="tr">Tradução ou versão em outro idioma</option><option value="or">Obra original (este livro é a tradução)</option></select></label><label>Idioma<input id="eilang" list="dl_language" placeholder="Pt-Br, Inglês…"></label><label>Título (se for diferente)<input id="eitit"></label><label class="full">ISBN<input id="eiisbn" inputmode="numeric" placeholder="978…"></label><label>Edição<input id="eied" placeholder="2ª ed."></label><label>Formato<select id="eifm">${FMT.map(x=>`<option value="${esc(x)}">${esc(x||"—")}</option>`).join("")}</select></label><label>Data de publicação<input id="eipd" placeholder="aaaa ou dd/mm/aaaa"></label><label class="full">Capa (link da imagem)<input id="eicv" type="url" placeholder="https://…"></label></div>
 <label class="ck2"><input type="checkbox" id="eiown"> Adicionar também ao meu acervo</label>${dls()}
 <div class="ft"><button type="button" id="eilk">Buscar dados pelo ISBN</button><span class="sp"></span><button type="button" id="eix">Cancelar</button><button type="button" id="eis" class="pri">Salvar edição</button></div>`;
 if(!d.open)d.showModal();$("#eix").onclick=()=>showItem(s,r.id);
 $("#eilk").onclick=async()=>{const n=digits($("#eiisbn").value),i13=n.length===10?i10to13(n):n;if(!/^97[89]\d{10}$/.test(i13))return toast("Informe um ISBN válido");toast("Buscando…");const it=await byIsbn(i13);if(!it)return toast("ISBN não encontrado nas bases");
  if(it.cover&&!$("#eicv").value)$("#eicv").value=it.cover;if(it.pubDate&&!$("#eipd").value)$("#eipd").value=it.pubDate;toast("Dados preenchidos. Confira antes de salvar.")};
 $("#eis").onclick=async()=>{const n=digits($("#eiisbn").value),i13=n.length===10?i10to13(n):n;if(n&&!/^97[89]\d{10}$/.test(i13))return toast("ISBN inválido");
  if(i13&&catalog.some(c=>digits(c.isbn)===i13))return toast("Este ISBN já está cadastrado no catálogo");
  const base=s==="b"?catalog.find(c=>c.id===r.catId):r,nr={...shared(r)};["isbn","cover","pages","pubDate","pubYear","edition","format","buyUrl","work","origId"].forEach(k=>delete nr[k]);
  const rel=$("#eirel").value;if($("#eitit").value.trim())nr.title=$("#eitit").value.trim();if($("#eilang").value.trim())nr.language=$("#eilang").value.trim();if(rel==="tr")nr.origId=base?base.id:r.id;
  Object.assign(nr,{added:today(),sy:1,isbn:i13||"",edition:$("#eied").value.trim(),format:$("#eifm").value,pubDate:normDate($("#eipd").value),cover:$("#eicv").value.trim()});nr.pubYear=yr(nr);
  if(nr.cover&&!/^https?:\/\//i.test(nr.cover))return toast("O link da capa deve começar com http(s)");
  try{nr.id=await store("catalog").add(nr);catalog.push(nr)}catch(e){return toast("Não consegui cadastrar: "+(e.message||e))}
  try{if(rel==="ed"){if(base)await linkEditions([base,nr],true);else await ensureCat(r).then(c=>linkEditions([c,nr],true))}else if(rel==="or"){const bb=base||await ensureCat(r);bb.origId=nr.id;await putStrict("catalog",bb);if(s==="b"){r.origId=nr.id;await saveBook(r)}}}catch{}
  if($("#eiown").checked&&!ownedOf(nr))await store("books").add(toBook(nr,{wish:false}));
  await load();toast("Item adicionado e ligado ao livro");showItem("c",nr.id)}}

/* ---------- Login e inicialização ---------- */
const authBox=(msg,err)=>{$("#auth").hidden=false;$("#am").textContent=msg||"";$("#ae").textContent=err||""};
const enter=async u=>{user=u;document.body.classList.remove("lock");$("#auth").hidden=true;$("#who").textContent=u.email||"";$("#af").reset();
  await load();
  takePend();try{if(!books.length&&!catalog.length&&!goals.length){const o=await localData();
    if(o&&confirm(`Encontrei ${o.books.length} itens e ${o.catalog.length} no catálogo salvos neste navegador. Enviar para a nuvem agora?`))await migrateLocal(o)}}catch{}};
$("#af").onsubmit=async e=>{e.preventDefault();const f=e.target,b=f.querySelector("button");b.disabled=true;$("#ae").textContent="";
  const cr={email:f.email.value.trim(),password:f.pw.value},r=signup?await sb.auth.signUp(cr):await sb.auth.signInWithPassword(cr);b.disabled=false;
  if(r.error)return $("#ae").textContent=/invalid/i.test(r.error.message)?"E-mail ou senha incorretos.":"Não foi possível entrar: "+r.error.message;
  if(!r.data.session)return $("#ae").textContent="Conta criada! Confirme o e-mail enviado e depois entre.";enter(r.data.user)};
$("#out").onclick=()=>sb.auth.signOut();
$("#in").onclick=()=>authBox("Entre ou crie sua conta.");$("#acx").onclick=()=>$("#auth").hidden=true;
$("#atog").onclick=()=>{signup=!signup;$("#asub").textContent=signup?"Criar conta":"Entrar";$("#atog").textContent=signup?"Já tenho conta":"Criar conta"};
addEventListener("unhandledrejection",e=>{toast("Erro ao falar com o servidor: "+(e.reason?.message||e.reason||"tente novamente"));e.preventDefault()});
async function start(){
  if(!window.supabase||!CFG.SUPABASE_URL||!CFG.SUPABASE_ANON_KEY||/SEU-PROJETO|SUA-CHAVE/.test(CFG.SUPABASE_URL+CFG.SUPABASE_ANON_KEY))
    return authBox("Falta configurar o Supabase: preencha a URL e a chave no arquivo config.js.");
  sb=supabase.createClient(CFG.SUPABASE_URL,CFG.SUPABASE_ANON_KEY);
  sb.auth.onAuthStateChange(ev=>{if(ev==="SIGNED_OUT"){user=null;books=[];catalog=[];goals=[];$("#dlg").open&&$("#dlg").close();view="inicio";admin=false;load()}});
  const {data}=await sb.auth.getSession();
  data.session?enter(data.session.user):(view="inicio",load().then(()=>pend&&need()))}
start();
/* ---------- adicionado com gemini em 21/12/2026---------- */
/* ---------- Estatísticas: gráfico interativo estilo Power BI (Ano / Mês / Dia) ---------- */
const PBI = { gran: "month", metric: "value", year: "", month: "", day: "" };

function collectPurchases(items) {
  const rows = [];
  items.forEach(b => {
    const ps = (b.purchases && b.purchases.length)
      ? b.purchases
      : ((b.boughtDate || b.boughtPrice) ? [{ date: b.boughtDate || "", price: b.boughtPrice || 0, kind: "Comprei" }] : []);
    ps.forEach(p => {
      const isGift = p.kind === "Presenteado" || !!p.gift;
      const rawDate = String(p.date || "").trim();
      const m = rawDate.match(/^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?/);
      rows.push({
        book: b,
        price: isGift ? 0 : (Number(p.price) || 0),
        isGift,
        store: p.store || "",
        year: m ? m[1] : "",
        month: (m && m[2]) ? `${m[1]}-${m[2]}` : "",
        day: (m && m[1] && m[2] && m[3]) ? `${m[1]}-${m[2]}-${m[3]}` : ""
      });
    });
  });
  return rows;
}

const pbiMonthLabel = ym => {
  if (!ym || ym === "s/ data") return "Sem data";
  const [y, m] = ym.split("-");
  const names = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];
  return `${names[(+m || 1) - 1] || m}/${y}`;
};

function pbiSeries(rows) {
  const byYear = y => rows.filter(r => (r.year || "s/ data") === y);
  const byMonth = ym => rows.filter(r => r.month === ym);
  const byDay = d => rows.filter(r => r.day === d);

  const agg = (keys, fnFilter, labelFn) => keys.map(k => {
    const list = fnFilter(k);
    const val = list.reduce((s, r) => s + r.price, 0);
    const cnt = list.length;
    return { key: k, label: labelFn(k), value: val, count: cnt, metricVal: PBI.metric === "count" ? cnt : val };
  });

  if (PBI.gran === "day" && PBI.month) {
    const sub = rows.filter(r => r.month === PBI.month && r.day);
    const days = [...new Set(sub.map(r => r.day))].sort();
    return { level: "day", title: `Compras por dia — ${pbiMonthLabel(PBI.month)}`, items: agg(days, byDay, d => fmtD(d).slice(0, 5)) };
  }
  if (PBI.gran === "month" && PBI.year) {
    const sub = rows.filter(r => r.year === PBI.year && r.month);
    const months = [...new Set(sub.map(r => r.month))].sort();
    return { level: "month", title: `Compras por mês — ${PBI.year}`, items: agg(months, byMonth, pbiMonthLabel) };
  }
  if (PBI.gran === "month") {
    const months = [...new Set(rows.map(r => r.month).filter(Boolean))].sort();
    return { level: "month", title: "Compras mensais (todos os anos)", items: agg(months, byMonth, pbiMonthLabel) };
  }
  const years = [...new Set(rows.map(r => r.year || "s/ data"))].sort();
  return { level: "year", title: "Compras por ano", items: agg(years, byYear, y => y === "s/ data" ? "Sem data" : y) };
}

function pbiChartHtml(rows) {
  const s = pbiSeries(rows);
  const items = s.items;
  const totalVal = rows.reduce((a, r) => a + r.price, 0);
  const totalCnt = rows.length;
  const fmtM = v => PBI.metric === "count" ? `${v} compra(s)` : money(v);

  const crumb = [
    `<button type="button" class="chip ${!PBI.year && PBI.gran === "year" ? "on" : ""}" data-pbi="reset">Visão geral</button>`,
    PBI.year ? `<button type="button" class="chip ${PBI.gran === "month" && !PBI.month ? "on" : ""}" data-pbi="year:${esc(PBI.year)}">${esc(PBI.year)}</button>` : "",
    PBI.month ? `<button type="button" class="chip ${PBI.gran === "day" ? "on" : ""}" data-pbi="month:${esc(PBI.month)}">${esc(pbiMonthLabel(PBI.month))}</button>` : ""
  ].filter(Boolean).join("");

  const granBar = `
    <div class="seg" style="margin:0">
      ${[["year","Ano"],["month","Mês"],["day","Dia"]].map(([v,l]) =>
        `<button type="button" class="${PBI.gran===v?"on":""}" data-pbig="${v}">${l}</button>`
      ).join("")}
    </div>
    <div class="seg" style="margin:0">
      <button type="button" class="${PBI.metric==="value"?"on":""}" data-pbim="value">R$ Valor</button>
      <button type="button" class="${PBI.metric==="count"?"on":""}" data-pbim="count">Qtd. compras</button>
    </div>`;

  if (!items.length) {
    return `<section class="pbi-card"><div class="pbi-top"><div><h3>${esc(s.title)}</h3><div class="pbi-crumb">${crumb}</div></div><div class="pbi-ctrls">${granBar}</div></div><p class="m">Nenhuma compra com data registrada para este recorte.</p></section>`;
  }

  const W = 760, H = 260, L = 64, R = 18, T = 22, B = 42, pw = W - L - R, ph = H - T - B;
  const maxV = Math.max(1, ...items.map(x => x.metricVal));
  const step = pw / items.length;
  const bw = Math.max(10, Math.min(54, step * 0.64));
  const ticks = [0, 0.25, 0.5, 0.75, 1];
  let cum = 0;
  const linePts = items.map((x, i) => {
    cum += x.metricVal;
    const cx = L + i * step + step / 2;
    const cy = T + ph * (1 - Math.min(1, cum / Math.max(1, items.reduce((a, z) => a + z.metricVal, 0))));
    return `${cx.toFixed(1)},${cy.toFixed(1)}`;
  }).join(" ");

  const barsSvg = items.map((x, i) => {
    const h = Math.round((x.metricVal / maxV) * ph);
    const cx = L + i * step + step / 2;
    const bx = cx - bw / 2;
    const by = T + ph - h;
    const active = (s.level === "year" && PBI.year === x.key) || (s.level === "month" && PBI.month === x.key) || (s.level === "day" && PBI.day === x.key);
    const tip = `${x.label} — ${money(x.value)} (${x.count} compra(s))`;
    return `<g class="pbi-bar-g${active ? " is-sel" : ""}" data-pbik="${s.level}:${esc(x.key)}" data-tip="${esc(tip)}" tabindex="0" role="button">
      <rect x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(2, h)}" rx="4" class="pbi-bar"/>
      <text x="${cx.toFixed(1)}" y="${Math.max(T + 10, by - 5).toFixed(1)}" text-anchor="middle" class="pbi-vl">${PBI.metric === "count" ? x.count : (x.value >= 1000 ? (x.value/1000).toFixed(1)+"k" : x.value.toFixed(0))}</text>
      <text x="${cx.toFixed(1)}" y="${H - 12}" text-anchor="middle" class="pbi-xl">${esc(x.label)}</text>
    </g>`;
  }).join("");

  const gridSvg = ticks.map(t => {
    const y = T + ph * (1 - t);
    const v = maxV * t;
    return `<line x1="${L}" x2="${W - R}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}" class="pbi-gl"/>
            <text x="${L - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" class="pbi-yl">${PBI.metric === "count" ? Math.round(v) : money(v)}</text>`;
  }).join("");

  const detailRows = (s.level === "day" && PBI.day)
    ? rows.filter(r => r.day === PBI.day)
    : (s.level === "month" && PBI.month)
      ? rows.filter(r => r.month === PBI.month)
      : (s.level === "year" && PBI.year)
        ? rows.filter(r => (r.year || "s/ data") === PBI.year)
        : [];

  const detailHtml = detailRows.length
    ? `<div class="pbi-det"><b>Compras no recorte (${detailRows.length})</b>${detailRows.map(r =>
        `<div class="ri"><span><button type="button" class="lk" data-open="b:${r.book.id}">${esc(label(r.book))}</button>${r.store ? ` · ${esc(r.store)}` : ""}${r.isGift ? ` <span class="chip">Presente</span>` : ""}</span><b>${r.isGift ? "—" : money(r.price)}</b></div>`
      ).join("")}</div>`
    : `<p class="m" style="margin:8px 0 0">Clique em uma barra para fazer drill-down (Ano → Mês → Dia) e listar os livros comprados.</p>`;

  return `<section class="pbi-card">
    <div class="pbi-top">
      <div>
        <h3>${esc(s.title)}</h3>
        <div class="pbi-crumb">${crumb}</div>
      </div>
      <div class="pbi-ctrls">${granBar}</div>
    </div>
    <div class="pbi-kpis">
      <span>Total filtrado: <b>${money(totalVal)}</b></span>
      <span>Compras: <b>${totalCnt}</b></span>
      <span>Média/compra: <b>${money(totalCnt ? totalVal / totalCnt : 0)}</b></span>
    </div>
    <div class="pbi-stage">
      <svg viewBox="0 0 ${W} ${H}" class="pbi-svg" role="img" aria-label="${esc(s.title)}">
        ${gridSvg}
        <polyline fill="none" class="pbi-cum" points="${linePts}"/>
        ${barsSvg}
      </svg>
      <div id="pbi-tip" class="pbi-tip" hidden></div>
    </div>
    ${detailHtml}
  </section>`;
}

function vStats() {
  const o = own(), rd = o.filter(b => status(b) === "Lido"), ln = o.filter(b => status(b) === "Lendo"), rated = o.filter(b => b.rating > 0);
  const sum = (a, f) => a.reduce((s, b) => s + (Number(f(b)) || 0), 0), top = m => [...m].sort((a, b) => b[1] - a[1]).slice(0, 10);
  const k = [
    ["Livros", o.filter(b => b.tipo !== "revista").length],
    ["Revistas", o.filter(b => b.tipo === "revista").length],
    ["Lidos", rd.length], ["Lendo", ln.length], ["Não lidos", o.length - rd.length - ln.length],
    ["Lista de desejo", books.filter(b => b.wish).length], ["No catálogo", catalog.length],
    ["Páginas na estante", sum(o, b => b.pages)], ["Páginas lidas", sum(rd, b => b.pages) + sum(ln, b => b.pagesRead)],
    ["Investido", money(sum(o, spent))], ["Nota média", rated.length ? (sum(rated, b => b.rating) / rated.length).toFixed(2) : "–"]
  ];
  const gy = new Map();
  o.forEach(b => (b.purchases || []).forEach(p => {
    const y = (p.date || "").slice(0, 4) || "s/ data";
    gy.set(y, (gy.get(y) || 0) + (Number(p.price) || 0));
  }));
  const pRows = collectPurchases(o);

  $("#main").innerHTML = `
    <div class="kpis">${k.map(([a, v]) => `<div class="kpi"><b>${v}</b><span>${a}</span></div>`).join("")}</div>
    ${pbiChartHtml(pRows)}
    <h2>Por prateleira</h2>${bars(top(shelves()))}
    <h2>Por etiqueta</h2>${bars(top(tagsMap()))}
    <h2>Lidos por ano</h2>${bars([...tally(rd.filter(b => b.end).map(b => b.end.slice(0, 4))), ...(rd.some(b => !b.end) ? [["Sem data", rd.filter(b => !b.end).length]] : [])])}
    <h2>Investimento por ano de compra</h2>${bars([...gy].sort(), money)}`;
}

$("#main").addEventListener("click", e => {
  if (view !== "stats") return;
  const g = e.target.closest("[data-pbig]");
  if (g) { PBI.gran = g.dataset.pbig; PBI.day = ""; return vStats(); }
  const m = e.target.closest("[data-pbim]");
  if (m) { PBI.metric = m.dataset.pbim; return vStats(); }
  const r = e.target.closest("[data-pbi]");
  if (r) {
    const v = r.dataset.pbi;
    if (v === "reset") { PBI.year = ""; PBI.month = ""; PBI.day = ""; PBI.gran = "month"; }
    else if (v.startsWith("year:")) { PBI.year = v.slice(5); PBI.month = ""; PBI.day = ""; PBI.gran = "month"; }
    else if (v.startsWith("month:")) { PBI.month = v.slice(6); PBI.day = ""; PBI.gran = "day"; }
    return vStats();
  }
  const bar = e.target.closest("[data-pbik]");
  if (bar) {
    const [lvl, key] = bar.dataset.pbik.split(":");
    if (lvl === "year") { PBI.year = key; PBI.month = ""; PBI.day = ""; PBI.gran = "month"; }
    else if (lvl === "month") { PBI.month = key; PBI.year = key.slice(0, 4); PBI.day = ""; PBI.gran = "day"; }
    else if (lvl === "day") { PBI.day = (PBI.day === key ? "" : key); }
    return vStats();
  }
});

$("#main").addEventListener("pointermove", e => {
  if (view !== "stats") return;
  const tip = $("#pbi-tip", $("#main"));
  if (!tip) return;
  const bar = e.target.closest("[data-pbik]");
  if (!bar) { tip.hidden = true; return; }
  const rect = $("#main").querySelector(".pbi-stage").getBoundingClientRect();
  tip.textContent = bar.dataset.tip || "";
  tip.hidden = false;
  tip.style.left = Math.max(8, Math.min(rect.width - 180, e.clientX - rect.left + 12)) + "px";
  tip.style.top = Math.max(8, e.clientY - rect.top - 36) + "px";
});

$("#main").addEventListener("pointerleave", e => {
  if (view !== "stats") return;
  const tip = $("#pbi-tip", $("#main"));
  if (tip) tip.hidden = true;
}, true);

/* ---------- Helper de capa na proporção correta (2:3) ---------- */
function coverThumb(obj, cls = "pl-cv") {
  if (obj && obj.cover) {
    return `<div class="${cls}"><img src="${esc(obj.cover)}" referrerpolicy="no-referrer" loading="lazy" alt=""></div>`;
  }
  return `<div class="${cls} nocover">${esc(obj ? label(obj) : "—")}</div>`;
}

/* ---------- Helper seguro para localizar e abrir item ---------- */
const _refObj = it => (typeof refObj === "function" ? refObj(it) : null);
const _openRef = k => {
  if (typeof openRef === "function") return openRef(k);
  if (typeof openItem === "function") return openItem(k);
};

/* ---------- Planos de Estudo e Planejamento de Leituras ---------- */
const plans = () => goals.filter(g => g.kind === "plan");
const readPlans = () => goals.filter(g => g.kind === "readplan");
let planCurId = null;

function planNewDlg(existing) {
  const d = $("#dlg");
  const p = existing ? structuredClone(existing) : { kind: "plan", t: "", desc: "", tag: "", steps: [] };
  d.className = "";
  d.innerHTML = `
    <form id="pf">
      <h2>${existing ? "Editar plano / pasta de estudo" : "Novo plano de estudo"}</h2>
      <div class="g">
        <label class="full">Nome da pasta / estudo (ex.: Estudo de Mateus)
          <input name="t" required value="${esc(p.t || "")}" placeholder="Ex.: Estudo do Evangelho de Mateus">
        </label>
        <label>Categoria / Etiqueta (opcional)
          <input name="tag" value="${esc(p.tag || "")}" placeholder="Ex.: Novo Testamento, Pregação…">
        </label>
        <label class="full">Descrição / objetivo
          <textarea name="desc" rows="2" placeholder="Qual o foco ou método deste estudo?">${esc(p.desc || "")}</textarea>
        </label>
      </div>
      <div class="ft">
        ${existing ? '<button type="button" class="dg" id="pdel">Excluir plano</button>' : ""}
        <span class="sp"></span>
        <button type="button" id="pcx">Cancelar</button>
        <button class="pri">Salvar</button>
      </div>
    </form>`;
  d.showModal();
  $("#pcx").onclick = () => d.close();
  if (existing) {
    $("#pdel").onclick = async () => {
      if (!confirm(`Excluir o plano “${p.t}”? Os livros do seu acervo não serão apagados.`)) return;
      await rq(st("goals", "readwrite").delete(p.id));
      if (planCurId === p.id) planCurId = null;
      d.close();
      await load();
    };
  }
  $("#pf").onsubmit = async e => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const out = {
      ...p,
      kind: "plan",
      t: String(fd.get("t") || "").trim(),
      tag: String(fd.get("tag") || "").trim(),
      desc: String(fd.get("desc") || "").trim(),
      steps: p.steps || []
    };
    if (!out.t) return toast("Informe o nome do plano");
    const id = await rq(st("goals", "readwrite").put(out));
    planCurId = out.id || id;
    d.close();
    await load();
    toast("Plano salvo");
  };
}

function planAddItemDlg(plan) {
  const d = $("#dlg");
  d.className = "";
  let hits = [];
  d.innerHTML = `
    <h2>Adicionar livro ao plano: ${esc(plan.t)}</h2>
    <p class="m">Busque no seu acervo ou no catálogo compartilhado para colocar na ordem de consulta.</p>
    <div class="g">
      <label class="full">Buscar livro ou revista
        <input id="plq" type="search" placeholder="Título, autor ou ISBN" autofocus>
      </label>
      <label class="full">Etapa / Fase (ex.: 1. Panorama, 2. Comentários, 3. Aprofundamento)
        <input id="plph" placeholder="Opcional — agrupa os livros na ordem">
      </label>
      <label class="full">Nota de consulta (ex.: Ler só os caps. 5–7 primeiro)
        <input id="plnt" placeholder="Opcional">
      </label>
    </div>
    <div id="plr" style="margin-top:10px;max-height:240px;overflow:auto"></div>
    <div class="ft">
      <span class="sp"></span>
      <button type="button" id="plx">Fechar</button>
    </div>`;
  d.showModal();
  $("#plx").onclick = () => d.close();

  const draw = q => {
    q = norm(q);
    hits = [
      ...books.filter(b => !isGone(b)).map(x => ({ s: "b", x })),
      ...catalog.filter(c => !ownedOf(c)).map(x => ({ s: "c", x }))
    ].filter(({ x }) => !q || norm([x.title, x.authors, x.isbn, x.publisher].join(" ")).includes(q)).slice(0, 20);

    $("#plr").innerHTML = hits.length
      ? hits.map(({ s, x }, i) => `
          <div class="ri" style="align-items:center;gap:10px">
            ${coverThumb(x, "pl-cv-sm")}
            <span style="flex:1"><b>${esc(label(x))}</b> <span class="m">— ${esc(sp(x.authors).map(nice).join(", "))} (${s === "b" ? "Acervo" : "Catálogo"})</span></span>
            <button type="button" class="pri" data-pladd="${i}">Adicionar</button>
          </div>`).join("")
      : '<p class="m">Nenhum item encontrado.</p>';
  };
  draw("");
  $("#plq").oninput = e => draw(e.target.value);
  $("#plr").onclick = async e => {
    const btn = e.target.closest("[data-pladd]");
    if (!btn) return;
    const { s, x } = hits[+btn.dataset.pladd];
    plan.steps = [...(plan.steps || []), {
      id: Date.now() + Math.floor(Math.random() * 1000),
      k: `${s}:${x.id}`,
      phase: $("#plph").value.trim(),
      note: $("#plnt").value.trim(),
      done: false
    }];
    await rq(st("goals", "readwrite").put(plan));
    await load();
    toast(`Adicionado: ${label(x)}`);
  };
}

function vPlanos() {
  const list = plans();
  if (!list.length) {
    $("#main").innerHTML = `
      <div class="h2row"><h2 style="margin-top:0">Planos de Estudo</h2><button type="button" class="pri" data-plan="new">+ Novo plano</button></div>
      <div class="empty">
        Crie pastas de estudo para organizar a ordem de consulta dos seus livros.<br>
        <span class="m">Ex.: “Estudo de Mateus” → 1º Panorama, 2º Comentário Exegético, 3º Aplicação…</span>
      </div>`;
    return;
  }

  const curP = list.find(p => p.id === planCurId) || list[0];
  planCurId = curP.id;
  const steps = curP.steps || [];
  const doneCount = steps.filter(s => s.done).length;
  const pct = steps.length ? Math.round((doneCount / steps.length) * 100) : 0;

  const phases = new Map();
  steps.forEach((stItem, idx) => {
    const ph = stItem.phase || "Ordem de consulta";
    if (!phases.has(ph)) phases.set(ph, []);
    phases.get(ph).push({ stItem, idx });
  });

  const stepsHtml = steps.length
    ? [...phases].map(([ph, arr]) => `
        <div class="pl-phase">
          <h3>${esc(ph)} <span class="m">(${arr.length})</span></h3>
          ${arr.map(({ stItem, idx }) => {
            const obj = _refObj(stItem);
            const title = obj ? label(obj) : "(item removido)";
            const subTxt = obj ? sp(obj.authors).map(nice).join(", ") : "";
            const isOwned = stItem.k && stItem.k.startsWith("b:");
            return `
              <div class="pl-step${stItem.done ? " done" : ""}">
                <button type="button" class="pl-chk" data-plact="toggle:${idx}" aria-label="Marcar como consultado">${stItem.done ? "✓" : (idx + 1)}</button>
                ${coverThumb(obj, "pl-cv")}
                <div class="pl-info">
                  <div>
                    ${obj ? `<button type="button" class="lk" data-open-ref="${esc(stItem.k)}"><b>${esc(title)}</b></button>` : `<b>${esc(title)}</b>`}
                    <span class="chip">${isOwned ? "No acervo" : "Catálogo"}</span>
                  </div>
                  ${subTxt ? `<div class="m">${esc(subTxt)}</div>` : ""}
                  ${stItem.note ? `<div class="pl-note">${esc(stItem.note)}</div>` : ""}
                </div>
                <div class="pl-btns">
                  <button type="button" data-plact="up:${idx}" title="Subir na ordem" ${idx === 0 ? "disabled" : ""}>↑</button>
                  <button type="button" data-plact="dn:${idx}" title="Descer na ordem" ${idx === steps.length - 1 ? "disabled" : ""}>↓</button>
                  <button type="button" class="dg" data-plact="rm:${idx}" title="Remover do plano">×</button>
                </div>
              </div>`;
          }).join("")}
        </div>`).join("")
    : '<div class="empty">Nenhum livro neste plano ainda. Clique em “+ Adicionar livro”.</div>';

  $("#main").innerHTML = `
    <div class="h2row">
      <h2 style="margin-top:0">Planos de Estudo (Sub-biblioteca)</h2>
      <button type="button" class="pri" data-plan="new">+ Novo plano</button>
    </div>
    <div class="pl-tabs">
      ${list.map(p => `<button type="button" class="chip ${p.id === curP.id ? "on" : ""}" data-plsel="${p.id}">${esc(p.t)} <span>${(p.steps || []).length}</span></button>`).join("")}
    </div>
    <section class="hero" style="margin-top:12px">
      <div class="pph">
        <div>
          <h3 style="margin:0">${esc(curP.t)} ${curP.tag ? `<span class="chip">${esc(curP.tag)}</span>` : ""}</h3>
          ${curP.desc ? `<p class="m" style="margin:4px 0 0">${esc(curP.desc)}</p>` : ""}
        </div>
        <div class="homeq" style="margin:0">
          <button type="button" class="pri" data-plan="add">+ Adicionar livro</button>
          <button type="button" data-plan="edit">Editar pasta</button>
        </div>
      </div>
      <div class="bar" style="margin-top:12px"><i style="width:${pct}%"></i></div>
      <p class="m" style="margin:0">${doneCount} de ${steps.length} consultado(s) (${pct}%)</p>
    </section>
    ${stepsHtml}`;
}

/* ---------- Planejamento de Leituras ---------- */
async function ensureReadPlan() {
  let rp = readPlans()[0];
  if (!rp) {
    rp = { kind: "readplan", t: "Minha ordem de leitura", items: [] };
    rp.id = await rq(st("goals", "readwrite").put(rp));
    await load();
    rp = readPlans()[0] || rp;
  }
  return rp;
}

function readPlanAddDlg(rp) {
  const d = $("#dlg");
  const goalOpts = goals.filter(g => g.kind !== "plan" && g.kind !== "readplan");
  d.className = "";
  let hits = [];
  d.innerHTML = `
    <h2>Planejar leitura</h2>
    <p class="m">Adicione um livro na ordem em que deseja ler e, se quiser, vincule a uma meta.</p>
    <div class="g">
      <label class="full">Buscar livro ou revista
        <input id="rpq" type="search" placeholder="Título, autor ou ISBN" autofocus>
      </label>
      <label>Vincular à meta (opcional)
        <select id="rpgoal">
          <option value="">Sem vínculo</option>
          ${goalOpts.map(g => `<option value="${g.id}">${esc(g.t)} (${g.y})</option>`).join("")}
        </select>
      </label>
      <label>Nota / previsão (opcional)
        <input id="rpnt" placeholder="Ex.: Ler em março, antes da conferência…">
      </label>
    </div>
    <div id="rpr" style="margin-top:10px;max-height:240px;overflow:auto"></div>
    <div class="ft"><span class="sp"></span><button type="button" id="rpx">Fechar</button></div>`;
  d.showModal();
  $("#rpx").onclick = () => d.close();

  const draw = q => {
    q = norm(q);
    hits = [
      ...books.filter(b => !isGone(b)).map(x => ({ s: "b", x })),
      ...catalog.filter(c => !ownedOf(c)).map(x => ({ s: "c", x }))
    ].filter(({ x }) => !q || norm([x.title, x.authors, x.isbn, x.publisher].join(" ")).includes(q)).slice(0, 20);

    $("#rpr").innerHTML = hits.length
      ? hits.map(({ s, x }, i) => `
          <div class="ri" style="align-items:center;gap:10px">
            ${coverThumb(x, "pl-cv-sm")}
            <span style="flex:1"><b>${esc(label(x))}</b> <span class="m">— ${esc(sp(x.authors).map(nice).join(", "))} (${s === "b" ? "Acervo" : "Catálogo"})</span></span>
            <button type="button" class="pri" data-rpadd="${i}">Planejar</button>
          </div>`).join("")
      : '<p class="m">Nenhum item encontrado.</p>';
  };
  draw("");
  $("#rpq").oninput = e => draw(e.target.value);
  $("#rpr").onclick = async e => {
    const btn = e.target.closest("[data-rpadd]");
    if (!btn) return;
    const { s, x } = hits[+btn.dataset.rpadd];
    const goalId = $("#rpgoal").value ? +$("#rpgoal").value : null;
    rp.items = [...(rp.items || []), {
      id: Date.now() + Math.floor(Math.random() * 1000),
      k: `${s}:${x.id}`,
      goalId,
      note: $("#rpnt").value.trim(),
      done: false
    }];
    await rq(st("goals", "readwrite").put(rp));
    await load();
    toast(`Planejado: ${label(x)}`);
  };
}

function readPlanSectionHtml() {
  const rp = readPlans()[0] || { items: [] };
  const items = rp.items || [];
  const goalMap = new Map(goals.filter(g => g.kind !== "plan" && g.kind !== "readplan").map(g => [g.id, g]));
  const doneCount = items.filter(it => {
    const obj = _refObj(it);
    return it.done || (obj && obj.end);
  }).length;
  const pct = items.length ? Math.round((doneCount / items.length) * 100) : 0;

  return `
    <div class="h2row">
      <h3 style="margin:0">Planejamento de Leituras</h3>
      <button type="button" class="pri" data-rp="add">+ Adicionar livro</button>
    </div>
    <section class="hero" style="margin:8px 0 12px">
      <p class="m" style="margin:0 0 8px">Defina a ordem dos livros que você pretende ler e vincule às suas metas.</p>
      <div class="bar"><i style="width:${pct}%"></i></div>
      <p class="m" style="margin:0">${doneCount} de ${items.length} concluído(s) (${pct}%)</p>
    </section>
    ${items.length
      ? items.map((it, idx) => {
          const obj = _refObj(it);
          const title = obj ? label(obj) : "(item removido)";
          const subTxt = obj ? sp(obj.authors).map(nice).join(", ") : "";
          const g = it.goalId ? goalMap.get(it.goalId) : null;
          const isRead = it.done || (obj && status(obj) === "Lido");
          return `
            <div class="pl-step${isRead ? " done" : ""}">
              <button type="button" class="pl-chk" data-rpact="toggle:${idx}" aria-label="Marcar como lido">${isRead ? "✓" : (idx + 1)}</button>
              ${coverThumb(obj, "pl-cv")}
              <div class="pl-info">
                <div>
                  ${obj ? `<button type="button" class="lk" data-open-ref="${esc(it.k)}"><b>${esc(title)}</b></button>` : `<b>${esc(title)}</b>`}
                  ${g ? `<span class="chip on">Meta: ${esc(g.t)}</span>` : ""}
                </div>
                ${subTxt ? `<div class="m">${esc(subTxt)}</div>` : ""}
                ${it.note ? `<div class="pl-note">${esc(it.note)}</div>` : ""}
              </div>
              <div class="pl-btns">
                <button type="button" data-rpact="up:${idx}" title="Subir na ordem" ${idx === 0 ? "disabled" : ""}>↑</button>
                <button type="button" data-rpact="dn:${idx}" title="Descer na ordem" ${idx === items.length - 1 ? "disabled" : ""}>↓</button>
                <button type="button" class="dg" data-rpact="rm:${idx}" title="Remover da fila">×</button>
              </div>
            </div>`;
        }).join("")
      : '<div class="empty">Nenhum livro na sua fila de leitura ainda. Clique em “+ Adicionar livro”.</div>'}`;
}

function vPlanejamento() {
  $("#main").innerHTML = readPlanSectionHtml();
}

/* ---------- Metas de Leitura (com 3 sessões: Metas, Planejamento de leitura e Planos de estudo) ---------- */
function vMetas() {
  const y = new Date().getFullYear();
  const goalList = goals.filter(g => g.kind !== "plan" && g.kind !== "readplan");
  const rp = readPlans()[0];
  const plannedAll = rp ? (rp.items || []) : [];
  const planList = plans();

  const metasHtml = `
    <h3 class="hh" style="margin-top:0">Metas de leitura (ano ou período)</h3>
    <form id="gf" class="gf">
      <input name="t" placeholder="Nome da meta (ex.: Leituras de ${y})" required>
      <input name="n" type="number" min="1" placeholder="Nº de livros" required>
      <input name="y" type="number" value="${y}" required>
      <button class="pri">Adicionar meta</button>
    </form>` +
    (goalList.length
      ? goalList.map(g => {
          const readInYear = own().filter(b => b.end && b.end.startsWith(g.y));
          const plannedForGoal = plannedAll.filter(it => it.goalId === g.id);
          const pct = Math.min(100, Math.round((readInYear.length / g.n) * 100));
          return `
            <div class="goal">
              <b>${esc(g.t)}</b> <span class="m">${readInYear.length} de ${g.n} livros em ${g.y} (${pct}%)</span>
              <div class="bar"><i style="width:${pct}%"></i></div>
              <details style="margin-top:8px">
                <summary class="lk" style="padding:0">Ver livros (${readInYear.length} lido(s) · ${plannedForGoal.length} planejado(s))</summary>
                <div style="margin-top:8px">
                  <div class="m" style="font-weight:600;margin-bottom:4px">Lidos em ${g.y}</div>
                  ${readInYear.length
                    ? readInYear.map(b => `
                        <div class="ri" style="align-items:center;gap:8px">
                          ${coverThumb(b, "pl-cv-sm")}
                          <span style="flex:1"><button type="button" class="lk" data-open-ref="b:${b.id}"><b>${esc(label(b))}</b></button></span>
                          <span class="m">${b.end ? fmtD(b.end) : ""}</span>
                        </div>`).join("")
                    : '<p class="m" style="margin:0 0 8px">Nenhum livro concluído neste ano ainda.</p>'}
                  <div class="m" style="font-weight:600;margin:10px 0 4px">Planejados para esta meta</div>
                  ${plannedForGoal.length
                    ? plannedForGoal.map(it => {
                        const obj = _refObj(it);
                        return `
                          <div class="ri" style="align-items:center;gap:8px">
                            ${coverThumb(obj, "pl-cv-sm")}
                            <span style="flex:1">${obj ? `<button type="button" class="lk" data-open-ref="${esc(it.k)}"><b>${esc(label(obj))}</b></button>` : "<b>(item removido)</b>"}${it.note ? ` <span class="m">· ${esc(it.note)}</span>` : ""}</span>
                            <span class="chip">${(it.done || (obj && status(obj) === "Lido")) ? "Lido" : "Planejado"}</span>
                          </div>`;
                      }).join("")
                    : '<p class="m" style="margin:0">Nenhum livro planejado vinculado a esta meta.</p>'}
                </div>
              </details>
              <button class="dg" data-dg="${g.id}" style="margin-top:8px">Excluir</button>
            </div>`;
        }).join("")
      : '<div class="empty">Nenhuma meta ainda. A meta conta os itens com data de término no ano escolhido.</div>');

  const studyPlansHtml = `
    <div class="h2row" style="margin-top:26px">
      <h3 class="hh" style="margin:0">Planos de estudo</h3>
      <button type="button" data-plan="new">+ Novo plano</button>
    </div>
    <p class="m" style="margin:4px 0 10px">Progresso baseado nos livros marcados como consultados no plano.</p>` +
    (planList.length
      ? planList.map(p => {
          const steps = p.steps || [];
          const done = steps.filter(s => s.done).length;
          const pct = steps.length ? Math.round((done / steps.length) * 100) : 0;
          return `
            <div class="goal">
              <div class="pph">
                <b>${esc(p.t)} ${p.tag ? `<span class="chip">${esc(p.tag)}</span>` : ""}</b>
                <button type="button" class="lk" data-go-plan="${p.id}">Abrir plano</button>
              </div>
              <span class="m">${done} de ${steps.length} consultado(s) (${pct}%)</span>
              <div class="bar"><i style="width:${pct}%"></i></div>
              <details style="margin-top:6px">
                <summary class="lk" style="padding:0">Ver livros do plano (${steps.length})</summary>
                <div style="margin-top:6px">
                  ${steps.length
                    ? steps.map(s => {
                        const obj = _refObj(s);
                        return `<div class="ri" style="align-items:center;gap:8px">
                          ${coverThumb(obj, "pl-cv-sm")}
                          <span style="flex:1">${obj ? `<button type="button" class="lk" data-open-ref="${esc(s.k)}"><b>${esc(label(obj))}</b></button>` : "<b>(item removido)</b>"}</span>
                          <span class="chip">${s.done ? "Consultado" : "Pendente"}</span>
                        </div>`;
                      }).join("")
                    : '<p class="m" style="margin:0">Nenhum livro adicionado a este plano.</p>'}
                </div>
              </details>
            </div>`;
        }).join("")
      : '<div class="empty">Nenhum plano de estudo criado ainda.</div>');

  $("#main").innerHTML = metasHtml + `<hr style="border:0;border-top:1px solid var(--line);margin:24px 0">` + readPlanSectionHtml() + studyPlansHtml;
}

/* ---------- Eventos unificados de Planos, Planejamento e Metas ---------- */
$("#main").addEventListener("click", async e => {
  const op = e.target.closest("[data-open-ref]");
  if (op) return _openRef(op.dataset.openRef);

  const goPlan = e.target.closest("[data-go-plan]");
  if (goPlan) { planCurId = +goPlan.dataset.goPlan; view = "planos"; return render(); }

  const pb = e.target.closest("[data-plan]");
  if (pb) {
    const a = pb.dataset.plan;
    const curP = plans().find(p => p.id === planCurId);
    if (a === "new") return planNewDlg();
    if (a === "edit" && curP) return planNewDlg(curP);
    if (a === "add" && curP) return planAddItemDlg(curP);
  }

  if (view === "planos") {
    const sel = e.target.closest("[data-plsel]");
    if (sel) { planCurId = +sel.dataset.plsel; return vPlanos(); }
    const act = e.target.closest("[data-plact]");
    if (act) {
      const curP = plans().find(p => p.id === planCurId);
      if (!curP) return;
      const [opName, idxStr] = act.dataset.plact.split(":");
      const idx = +idxStr;
      const arr = curP.steps || [];
      if (opName === "toggle" && arr[idx]) arr[idx].done = !arr[idx].done;
      else if (opName === "up" && idx > 0) [arr[idx - 1], arr[idx]] = [arr[idx], arr[idx - 1]];
      else if (opName === "dn" && idx < arr.length - 1) [arr[idx], arr[idx + 1]] = [arr[idx + 1], arr[idx]];
      else if (opName === "rm") arr.splice(idx, 1);
      curP.steps = arr;
      await rq(st("goals", "readwrite").put(curP));
      vPlanos();
    }
  }

  if (view === "planejamento" || view === "metas") {
    if (e.target.closest("[data-rp='add']")) {
      const rp = await ensureReadPlan();
      return readPlanAddDlg(rp);
    }
    const act = e.target.closest("[data-rpact]");
    if (act) {
      const rp = await ensureReadPlan();
      const [opName, idxStr] = act.dataset.rpact.split(":");
      const idx = +idxStr;
      const arr = rp.items || [];
      if (opName === "toggle" && arr[idx]) arr[idx].done = !arr[idx].done;
      else if (opName === "up" && idx > 0) [arr[idx - 1], arr[idx]] = [arr[idx], arr[idx - 1]];
      else if (opName === "dn" && idx < arr.length - 1) [arr[idx], arr[idx + 1]] = [arr[idx + 1], arr[idx]];
      else if (opName === "rm") arr.splice(idx, 1);
      rp.items = arr;
      await rq(st("goals", "readwrite").put(rp));
      return view === "metas" ? vMetas() : vPlanejamento();
    }
  }
});
