// Test data for live.stack.sh: invented people, businesses, products, orders and events.
// It writes only to the private database that script starts.
import { createRequire } from 'node:module'; import { fileURLToPath } from 'node:url'; import { randomUUID } from 'node:crypto';
if (!/^\/tmp\/matjari-live\.\w+\/mysql\.sock$/.test(process.env.DB_SOCKET_PATH || '')) throw Error('Refusing: not the private live.stack.sh database');
const api = createRequire(new URL('../../api/package.json', import.meta.url)), mysql = api('mysql2/promise'), bcrypt = api('bcryptjs'), sharp = api('sharp');
const B=process.env.API_URL+'/api',C=fileURLToPath(new URL('../public/store-covers/',import.meta.url));
const db=await mysql.createPool({socketPath:process.env.DB_SOCKET_PATH,user:'root',database:process.env.DB_NAME,connectionLimit:6});
const h=await bcrypt.hash(process.env.LIVE_PASSWORD,10),ins=async(s,p=[])=>String((await db.query(s,p))[0].insertId);
const rq=async(m,p,{t,b,h:hd,raw}={})=>{const r=await fetch(B+p,{method:m,headers:{...(t&&{authorization:'Bearer '+t}),...(b&&{'content-type':'application/json'}),...hd},body:raw??(b&&JSON.stringify(b))});let j=null;try{j=await r.json()}catch{}if(r.status>=400)console.log(m,p,r.status,j);return{s:r.status,j}};
const tok=async e=>(await rq('POST','/auth/login',{b:{email:e+'@example.test',password:process.env.LIVE_PASSWORD}})).j.token;
const mk=(n,e,r='customer')=>ins('INSERT INTO users(full_name,email,password_hash,platform_role) VALUES(?,?,?,?)',[n,e+'@example.test',h,r]);
const U={admin:await mk('Rana Haddad','admin','platform_admin'),merchant:await mk('Samir Nasser','merchant'),customer:await mk('Lina Qasem','customer')};
for(let i=0;i<34;i++)await mk(['Omar Saleh','Dana Khoury','Yousef Amer','Maya Issa','Tariq Odeh'][i%5]+' '+(i+1),'user'+i);
const cats=Object.fromEntries((await db.query('SELECT id,slug FROM store_categories'))[0].map(r=>[r.slug,r.id]));
const P={accessories:['Leather day bag','Brass hoop earrings','Olive linen scarf','Slim card wallet'],beauty:['Gentle cleansing milk','Restoring night oil','Whipped body cream','Rose water perfume'],books:['The Quiet Garden','Three-volume essay set','A House by the Sea','Notes on Making'],electronics:['Over-ear wireless headphones','14-inch aluminium laptop','Compact room speaker','Mirrorless camera kit'],fashion:['Relaxed linen blazer','Silk wrap robe','Merino crew sweater','Belted trench coat'],'food-grocery':['Country sourdough loaf','Seasonal pear box','Cold-pressed olive oil','Vine tomatoes and bread set'],'home-living':['Low lounge armchair','Folded ceramic vase','Three-seat linen sofa','Oak dining chair'],other:['Speckled stoneware mug','Hardcover sketchbook','Woven storage basket','Glass carafe and tumbler'],sports:['Everyday running shoes','Cork block and yoga mat','Graphite tennis racket','Canvas trail backpack']};
const T=[];
for(const[i,n]of['North Collective','Everyday Group','Olive & Co.','Playground Trading','Harbour House','Cedar Lane'].entries())T.push(await ins('INSERT INTO tenants(name,slug,plan,status) VALUES(?,?,?,?)',[n,'t'+i,['starter','business','enterprise'][i%3],i===5?'suspended':'active']));
for(const t of T)await db.query("INSERT INTO tenant_memberships(tenant_id,user_id,role) VALUES(?,?,'owner')",[t,U.merchant]);
const names=['Atlas','Willow','Marrow','Harbour','Fig','Juniper','Slate','Olive','Tide','Ember','Cedar','Linden'],suf={accessories:'Leather Goods',beauty:'Apothecary',books:'Books',electronics:'Audio',fashion:'Studio','food-grocery':'Pantry','home-living':'Interiors',other:'Supply',sports:'Outdoor'};
const st=[];let k=0;
for(const c of Object.keys(P))for(let i=0;i<5;i++){const n=names[(k*5+i)%12]+' '+suf[c];
const slug=n.toLowerCase().replace(/[^a-z]+/g,'-')+'-'+k;
const t=T[k%5===4?0:k%6];
const id=await ins('INSERT INTO stores(tenant_id,name,slug,description,currency,status,store_category_id) VALUES(?,?,?,?,?,?,?)',[t,n,slug,k%7===3?null:`Considered ${suf[c].toLowerCase()} from a small team, chosen to be used every day.`,['USD','EUR','ILS'][k%3],k%11===10?'suspended':'active',cats[c]]);st.push({id,t,slug,c,cur:['USD','EUR','ILS'][k%3],i});k++}
const mt=await tok('merchant'),imgs={};
for(const c in P)for(let i=1;i<5;i++)imgs[c+i]=await sharp(C+c+'-'+i+'.webp').extract({left:260,top:0,width:460,height:(await sharp(C+c+'-'+i+'.webp').metadata()).height}).jpeg().toBuffer();
const pr=[];
for(const s of st){if(s.t===T[5])continue;
const base=`/tenants/${s.t}/stores/${s.id}`;
const cat=(await rq('POST',base+'/categories',{t:mt,b:{name:'Signature pieces'}})).j?.category?.id;
 const J=[];
const n=s.i===0?14:3;
for(let i=0;i<n;i++){const j=(i+s.i)%4;
const r=await rq('POST',base+'/products',{t:mt,b:{name:P[s.c][j]+(i>3?` — edition ${i-2}`:''),sku:`SKU-${s.id}-${i}`,description:'Made in small batches and checked by hand. Suitable for daily use, with care instructions included.',price:(18+((+s.id*37+i*53)%240)).toFixed(2),active:i!==9,initialQuantity:i%6===5?0:i%5===2?4:60,currency:s.cur,categoryId:i%3?cat:null}});if(!r.j?.product)continue;
const p={...s,sid:s.id,id:String(r.j.product.id)};pr.push(p);if(i%4!==3)J.push(rq('POST',`${base}/products/${p.id}/media`,{t:mt,raw:imgs[s.c+(j+1)],h:{'content-type':'image/jpeg'}}))}await Promise.all(J)}
const ct=await tok('customer');
const a=(await rq('POST','/customer/addresses',{t:ct,b:{label:'Home',recipientName:'Lina Qasem',line1:'14 Rafidia Street',city:'Nablus',country:'Palestine',postalCode:'00970'}})).j.address.id;
await rq('POST','/customer/addresses',{t:ct,b:{label:'Office',recipientName:'Lina Qasem',line1:'2 University Road',city:'Hebron',country:'Palestine'}});
// The oldest order holds one product of each kind of photo. The first is withdrawn afterwards.
{const s=st.find(x=>x.t!==T[5]&&x.i===0),base=`/tenants/${s.t}/stores/${s.id}`,ids=[];
for(const [i,name] of ['Withdrawn with a photo','Headphones / Model 60','Umbrella / Model 02','Plain without a photo'].entries())ids.push((await rq('POST',base+'/products',{t:mt,b:{name,sku:`ORDER-PHOTO-${i}`,price:'10.00',active:true,initialQuantity:9,currency:s.cur}})).j.product.id);
await rq('POST',`${base}/products/${ids[0]}/media`,{t:mt,raw:imgs[s.c+'1'],h:{'content-type':'image/jpeg'}});
for(const [i,id] of ids.entries())await rq('POST','/cart/items',{t:ct,b:{productId:id,quantity:i+1}});
await rq('POST','/checkout',{t:ct,b:{addressId:a,paymentMethod:'cash_on_delivery'},h:{'idempotency-key':randomUUID()}});
await rq('PATCH',`${base}/products/${ids[0]}`,{t:mt,b:{active:false}})}
const live=pr.filter((p,i)=>p.i===0||i%3===0);
const orders=[];
for(let o=0;o<16;o++){for(const x of[live[(o*7)%live.length],live[(o*7+3)%live.length]])await rq('POST','/cart/items',{t:ct,b:{productId:x.id,quantity:1+o%2}});
const r=await rq('POST','/checkout',{t:ct,b:{addressId:a,paymentMethod:'cash_on_delivery'},h:{'idempotency-key':randomUUID()}});if(r.j?.orders)orders.push(...r.j.orders);else await rq('DELETE','/cart',{t:ct})}
for(const[i,o]of orders.entries()){const p=`/tenants/${o.tenantId}/stores/${o.storeId}/orders/${o.orderId??o.id}/status`;
for(const s of[[],['confirmed'],['confirmed','processing'],['confirmed','processing','shipped'],['confirmed','processing','shipped','delivered'],['cancelled']][i%6])if(o.tenantId)await rq('PATCH',p,{t:mt,b:{status:s}})}
for(const x of live.slice(2,5))await rq('POST','/cart/items',{t:ct,b:{productId:x.id,quantity:2}});
await db.query('UPDATE orders SET placed_at=placed_at-INTERVAL (id%28) DAY');
const ev=[];
for(let i=0;i<4200;i++){const s=st[(i*i)%st.length];ev.push([s.t,s.id,['page_view','page_view','product_view','product_view','search','add_to_cart','checkout_started','purchase'][i%8],new Date(Date.now()-((i*7919)%2592000)*1000*(0.6+0.4*Math.sin(i))),null])}
await db.query('INSERT INTO events(tenant_id,store_id,event_type,event_time,metadata) VALUES ?',[ev]);
console.log('stores',st.length,'products',pr.length,'orders',orders.length);
await db.end();
