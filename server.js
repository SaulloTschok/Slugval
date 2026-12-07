// SLUG SURVIVAL — servidor autoritativo (Node + ws). Uso: npm install && npm start
const http=require('http'),fs=require('fs'),{WebSocketServer}=require('ws');
const W=240,H=120,PORT=process.env.PORT||3000,seed=(process.env.SEED|0)||(Math.random()*1e9|0);
const SOLID=[0,1,1,1,1,0,0,1,1,1]; // 1 grama 2 terra 3 pedra 4 areia 5 água 6 tronco 7 tábua 8 diamante 9 base
const DROP={1:'dirt',2:'dirt',3:'stone',4:'sand',6:'wood',7:'plank',8:'diamond'},BLOCK={dirt:2,stone:3,sand:4,plank:7};
const REC={plank:{n:'Tábua',out:['plank',2],cost:{wood:1}},pick:{n:'Martelo',out:['pick',1],cost:{wood:6}},spear:{n:'Lança',out:['spear',1],cost:{wood:4,stone:2}}};
const hash=(x,y)=>{let h=Math.imul(x|0,374761393)^Math.imul(y|0,668265263)^seed;h=Math.imul(h^h>>>13,1274126177);return((h^h>>>16)>>>0)/4294967296};
const sm=t=>t*t*(3-2*t);
const noise=(x,y)=>{const xi=Math.floor(x),yi=Math.floor(y),fx=sm(x-xi),fy=sm(y-yi),a=hash(xi,yi),b=hash(xi+1,yi),c=hash(xi,yi+1),d=hash(xi+1,yi+1);return a+(b-a)*fx+(c-a)*fy+(a-b-c+d)*fx*fy};

// ---- geração procedural: terreno, lagos, cavernas, minérios, árvores ----
const tiles=new Uint8Array(W*H),surf=[];
for(let x=0;x<W;x++)surf[x]=Math.floor(30+noise(x/30,0)*14+noise(x/8,5)*4);
for(let x=0;x<W;x++)for(let y=0;y<H;y++){
  const s=surf[x],d=y-s;let t=0;
  if(d>=0){t=d===0?1:d<5?2:3;if(s>40&&d<4)t=4}
  if(d>6&&noise(x/9,y/7)*.65+noise(x/3.5,y/3.5)*.35>.63)t=0;      // cavernas
  if(d>10&&Math.abs(noise(x/26,y/5+50)-.5)<.025)t=0;               // túneis
  if(t===3&&d>28&&hash(x*7,y*13)<.025)t=8;                         // diamante
  if(t===0&&(y>=96||(y>=40&&y<s)))t=5;                             // água
  if(y===H-1)t=9;
  tiles[y*W+x]=t}
let lt=-9;
for(let x=4;x<W-4;x++){const s=surf[x];if(s<=40&&x-lt>4&&hash(x,77)<.14){const h=2+(hash(x,78)*2|0);for(let k=1;k<=h;k++)tiles[(s-k)*W+x]=6;lt=x}}
const gt=(x,y)=>x<0||x>=W||y>=H?9:y<0?0:tiles[y*W+x];

// ---- rede ----
const players=new Map();let nid=1;
const send=(ws,m)=>ws.readyState===1&&ws.send(JSON.stringify(m));
const bc=m=>{const s=JSON.stringify(m);for(const p of players.values())if(p.ws.readyState===1)p.ws.send(s)};
const ci=(v,n)=>((v|0)%n+n)%n,pub=p=>({id:p.id,name:p.name,color:p.color,acc:p.acc,hair:p.hair,tail:p.tail});
const set=(x,y,v)=>{tiles[y*W+x]=v;bc({t:'tile',x,y,v})};
const add=(p,k,n)=>{p.inv[k]=(p.inv[k]||0)+n;if(p.inv[k]<=0)delete p.inv[k];send(p.ws,{t:'inv',inv:p.inv})};
const near=(p,x,y)=>Math.hypot(x+.5-p.x,y+.5-p.y)<=5;

function spawn(p){let x=(W>>1)+(Math.random()*20-10|0);while(surf[x]>40&&x<W-3)x++;p.x=x+.5;p.y=surf[x]-.5;p.vx=p.vy=0;p.hp=100}
function hurt(q,d,f){q.hp-=d;q.lh=Date.now();if(f){q.vx=f*7;q.vy=-6}if(q.hp<=0){spawn(q);bc({t:'dead',id:q.id})}}
function mine(p,x,y){
  x|=0;y|=0;const t=gt(x,y),now=Date.now();
  if(now<p.mc||!DROP[t]||y>=H-1||!near(p,x,y))return;
  if((t===3||t===8)&&!p.inv.pick)return;                           // pedra/diamante exigem picareta
  p.mc=now+(p.inv.pick?160:300);
  if(t===6){let b=y;while(gt(x,b+1)===6)b++;for(let yy=b;gt(x,yy)===6;yy--){set(x,yy,0);add(p,'wood',2)}} // derruba a árvore inteira
  else{set(x,y,0);add(p,DROP[t],1)}
}
function place(p,x,y,it){
  x|=0;y|=0;const v=BLOCK[it],t=gt(x,y);
  if(!v||!p.inv[it]||(t&&t!==5)||y<1||!near(p,x,y))return;
  for(const q of players.values())if(Math.abs(q.x-(x+.5))<.75&&Math.abs(q.y-(y+.5))<.7)return;
  add(p,it,-1);set(x,y,v)
}
function craft(p,r){const R=REC[r];if(!R)return;for(const k in R.cost)if((p.inv[k]||0)<R.cost[k])return;for(const k in R.cost)add(p,k,-R.cost[k]);add(p,R.out[0],R.out[1])}
function atk(p){
  const n=Date.now();if(n<p.ac)return;p.ac=n+450;const dmg=p.inv.spear?22:7;
  for(const q of players.values()){if(q===p)continue;const dx=q.x-p.x,dy=q.y-p.y;if(dx*p.face>0&&Math.abs(dx)<2.2&&Math.abs(dy)<1.2)hurt(q,dmg,p.face)}
  bc({t:'sw',id:p.id})
}

// ---- física (só o servidor simula; o cliente só envia teclas) ----
const hits=p=>{for(let x=Math.floor(p.x-.42);x<=Math.floor(p.x+.42);x++)for(let y=Math.floor(p.y-.32);y<=Math.floor(p.y+.32);y++)if(SOLID[gt(x,y)])return 1;return 0};
function step(p,dt){
  const i=p.i,sw=gt(Math.floor(p.x),Math.floor(p.y))===5;
  if(i.r!==i.l)p.face=i.r?1:-1;
  p.vx+=((i.r-i.l)*(sw?3.5:6)-p.vx)*Math.min(1,dt*(p.g?16:5));
  p.vy=Math.min(25,p.vy+(sw?9:42)*dt);
  if(sw){p.vy*=.97;if(i.u)p.vy-=34*dt;if(i.d)p.vy+=20*dt}else if(i.u&&p.g)p.vy=-14.5;
  const ovy=p.vy;
  p.x+=p.vx*dt;if(hits(p)){p.x=p.vx>0?Math.floor(p.x+.42)-.421:Math.floor(p.x-.42)+1.421;p.vx=0}
  p.y+=p.vy*dt;p.g=0;
  if(hits(p)){if(p.vy>0){p.y=Math.floor(p.y+.32)-.321;p.g=1;if(ovy>23)hurt(p,(ovy-23)*5,0)}else p.y=Math.floor(p.y-.32)+1.321;p.vy=0}
  p.x=Math.max(1,Math.min(W-1,p.x));
  if(p.hp<100&&Date.now()-(p.lh||0)>5000)p.hp=Math.min(100,p.hp+dt*3);
}
setInterval(()=>{const s=[];for(const p of players.values()){step(p,1/30);s.push([p.id,+p.x.toFixed(2),+p.y.toFixed(2),+p.vx.toFixed(1),+p.vy.toFixed(1),p.face,p.hp|0,p.g])}if(s.length)bc({t:'s',s})},1000/30);

const MIME={'.html':'text/html; charset=utf-8','.png':'image/png','.json':'application/json'};
const srv=http.createServer((q,r)=>{const u=q.url.split('?')[0],f=u==='/'?'/index.html':u;if(!/^\/(index\.html|assets\/[\w.]+)$/.test(f)){r.writeHead(404);return r.end()}
  fs.readFile(__dirname+f,(e,b)=>{r.writeHead(e?404:200,{'Content-Type':MIME[f.slice(f.lastIndexOf('.'))]||'text/plain'});r.end(e?'':b)})});
const wss=new WebSocketServer({server:srv});
wss.on('connection',ws=>{
  let p=null;
  ws.on('message',m=>{
    let d;try{d=JSON.parse(m)}catch(e){return}
    if(!p){
      if(d.t!=='join')return;
      p={id:nid++,ws,name:String(d.name||'').replace(/[^\p{L}\p{N} _-]/gu,'').slice(0,12)||'Slug',color:ci(d.color,6),acc:ci(d.acc,5),hair:ci(d.hair,6),tail:ci(d.tail,2),i:{l:0,r:0,u:0,d:0},face:1,inv:{},mc:0,ac:0,g:0};
      spawn(p);players.set(p.id,p);
      send(ws,{t:'init',id:p.id,w:W,h:H,tiles:Buffer.from(tiles).toString('base64'),rec:REC});
      for(const q of players.values()){send(ws,{t:'pj',p:pub(q)});if(q!==p)send(q.ws,{t:'pj',p:pub(p)})}
      return}
    if(d.t==='in')p.i={l:+!!d.l,r:+!!d.r,u:+!!d.u,d:+!!d.d};
    else if(d.t==='mine')mine(p,d.x,d.y);
    else if(d.t==='place')place(p,d.x,d.y,d.i);
    else if(d.t==='craft')craft(p,d.r);
    else if(d.t==='atk')atk(p);
  });
  ws.on('close',()=>{if(p){players.delete(p.id);bc({t:'pl',id:p.id})}});
});
srv.listen(PORT,()=>console.log('Slug Survival rodando em http://localhost:'+PORT+' (seed '+seed+')'));
