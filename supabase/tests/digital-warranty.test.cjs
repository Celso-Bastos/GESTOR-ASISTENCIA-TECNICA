const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const {randomUUID}=require('node:crypto');
const {PGlite}=require('@electric-sql/pglite');
const migration=name=>readFileSync(join(__dirname,'../migrations',name),'utf8');
test('0025 preserva snapshot, revoga, serializa reenvio e restringe documentos',async()=>{
 const db=new PGlite();
 const org=randomUUID(),other=randomUUID(),actor=randomUUID(),outsider=randomUUID(),order=randomUUID(),customer=randomUUID(),device=randomUUID();
 const q=(sql,args)=>db.query(sql,args);
 try {
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users(id uuid primary key,email text,raw_app_meta_data jsonb);
    create function auth.uid() returns uuid language sql as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    grant usage on schema auth to authenticated;
    grant execute on function auth.uid() to authenticated;
    create schema storage;
    create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
    create table storage.objects(name text,bucket_id text,metadata jsonb);
    alter table storage.objects enable row level security;
    grant usage on schema storage to authenticated,anon;
    grant select on storage.objects to authenticated,anon;
    create policy test_open on storage.objects for select using (true);`);
  await db.exec(migration('0001_initial_schema.sql').replace('create extension if not exists pgcrypto;',''));
  for(const file of ['0002_customers_active_phone_unique.sql','0004_add_warranty_to_maintenance_orders.sql','0009_allow_customers_without_phone.sql','0010_atomic_maintenance_intake.sql','0011_restore_archived_customer_on_intake.sql','0012_account_requests.sql','0013_account_request_password_signup.sql','0014_customer_address_birth_date.sql','0016_quick_maintenance_customer_address.sql','0024_maintenance_device_photos.sql','0025_digital_warranty.sql']) await db.exec(migration(file));
  await q("insert into auth.users(id) values($1),($2)",[actor,outsider]);
  await q("insert into organizations(id,name,slug) values($1,'Loja','loja'),($2,'Outra','outra')",[org,other]);
  await q("insert into organization_members(organization_id,user_id,role) values($1,$2,'employee'),($3,$4,'owner')",[org,actor,other,outsider]);
  await q("insert into customers(id,organization_id,name,phone,phone_normalized) values($1,$2,'Cliente','11999999999','11999999999')",[customer,org]);
  await q("insert into devices(id,organization_id,customer_id,model) values($1,$2,$3,'Modelo')",[device,org,customer]);
  await q("insert into maintenance_orders(id,organization_id,customer_id,device_id,order_number,reported_issue,warranty_enabled,status) values($1,$2,$3,$4,'OS','Relato',false,'pronto_para_entrega')",[order,org,customer,device]);
  await q("insert into digital_warranty_settings(organization_id,details) values($1,'{}')",[org]);
  await db.exec("grant select,update on organization_members,maintenance_orders,customers,devices,maintenance_events to service_role;");
  await db.exec("set role service_role");
  await q("select save_digital_warranty_settings($1,$2,$3)",[other,outsider,{trade:"Outra"}]);
  await assert.rejects(q("select save_digital_warranty_settings($1,$2,$3)",[org,outsider,{}]),/Acesso negado/);
  await db.exec("reset role");
  const source=async()=> (await q("select digital_warranty_source($1,$2) as s",[org,order])).rows[0].s;
  const prepare=async(hash,who=actor)=> (await q("select prepare_digital_warranty($1,$2,$3,$4,$5,$6) as id",[org,order,who,hash,await source(),{title:'Aceito'}])).rows[0].id;
  const strokes=JSON.stringify([[[10,10],[80,80]]]);
  const sign=async(hash,copy='e'.repeat(64),name='Cliente')=>(await q("select sign_digital_warranty($1,$2,$3,$4) as id",[hash,copy,name,strokes])).rows[0].id;
  const a='a'.repeat(64), b='b'.repeat(64), c='c'.repeat(64), d='d'.repeat(64);
  assert.equal((await source()).customer,'Cliente');
  await assert.rejects(prepare(a,outsider),/Acesso negado/);
  await prepare(a);
  await prepare(b);
  assert.equal(await sign(a),null);
  await q("update digital_warranty_settings set revision=gen_random_uuid() where organization_id=$1",[org]);
  assert.equal(await sign(b),null);
  const id=await prepare(c);
  await db.exec("set role service_role");
  assert.equal(await sign(c),id);
  assert.equal(await sign(c),id);
  await db.exec("reset role");
  assert.equal(await sign(c,'f'.repeat(64)),null);
  assert.equal(await sign(c,'e'.repeat(64),'Outro nome'),null);
  await prepare(d);
  await q("update digital_warranty_requests set revoked_at=now() where token_hash=$1",[d]);
  const expired="9".repeat(64);
  await q("insert into digital_warranty_requests(organization_id,order_id,prepared_by,token_hash,source,document,expires_at) values($1,$2,$3,$4,$5,$6,now()-interval '1 second')",[org,order,actor,expired,await source(),{}]);
  assert.equal(await sign(expired),null);
  await assert.rejects(q("select save_digital_warranty_settings($1,$2,$3)",[org,actor,{}]),/Acesso negado/);
  assert.equal((await q("select document->>'title' as title, signed_at is not null as signed from digital_warranty_requests where id=$1",[id])).rows[0].title,'Aceito');
  await assert.rejects(q("update digital_warranty_requests set document='{}' where id=$1",[id]),/imutável/);
  await assert.rejects(q("update digital_warranty_requests set signer='Outro' where id=$1",[id]),/imutável/);
  assert.equal((await q("select public from storage.buckets where id='signed-warranty'")).rows[0].public,false);
  await db.exec("grant select on maintenance_orders to authenticated;");
  await q("insert into storage.objects values('a.pdf','signed-warranty','{}')");
  for(const role of ['anon','authenticated']) {
   await db.exec('set role '+role);
   assert.equal((await q("select * from storage.objects where bucket_id='signed-warranty'")).rows.length,0);
   await assert.rejects(q("select * from digital_warranty_requests"),/permission denied/);
   await assert.rejects(sign(c),/permission denied/);
   await db.exec('reset role');
  }
  for(let i=0;i<42;i++){
   const {rows}=await q("select allow_digital_warranty_request(5) as allowed");
   assert.equal(rows[0].allowed,i<40);
  }

  const intakeDefinition=async()=> (await q("select pg_get_functiondef('public.create_maintenance_intake(uuid,uuid,uuid,text,text,jsonb,boolean)'::regprocedure) as body")).rows[0].body;
  const before=await intakeDefinition();
  await db.exec(migration('0026_additional_warranty_by_order.sql'));
  assert.equal(await intakeDefinition(),before);
  assert.equal((await source()).additionalAmount,null);
  const newTerm=async(hash,version=2)=>(await q(
    "select prepare_digital_warranty($1,$2,$3,$4,$5,$6) as id",[org,order,actor,hash,await source(),{version}]
  )).rows[0].id;
  await assert.rejects(newTerm('0'.repeat(64)),/Defina na OS/);

  const historical=(await q("select to_jsonb(r) as snapshot from digital_warranty_requests r where id=$1",[id])).rows[0].snapshot;
  await db.exec(migration('0031_optional_additional_warranty.sql'));
  const empty='1'.repeat(64), stale='2'.repeat(64);
  await assert.rejects(newTerm(empty,1),/versão atualizada/);
  const blankId=await newTerm(empty);
  assert.equal(await sign(empty,'5'.repeat(64)),blankId);
  const blank=(await q("select source, signed_at from digital_warranty_requests where id=$1",[blankId])).rows[0];
  assert.equal(blank.source.additionalAmount,null);
  assert.equal(blank.source.additionalUnit,null);
  assert.ok(blank.signed_at);
  await newTerm(stale);
  const inconsistent={...await source(),additionalAmount:3,additionalUnit:null};
  await assert.rejects(q("select prepare_digital_warranty($1,$2,$3,$4,$5,$6)",
    [org,order,actor,'3'.repeat(64),inconsistent,{version:2}]),{code:'40001'});
  await q("update maintenance_orders set additional_warranty_amount=3,additional_warranty_unit='months' where id=$1",[order]);
  assert.equal(await sign(stale),null);
  await newTerm('3'.repeat(64));
  await q("update maintenance_orders set additional_warranty_amount=30,additional_warranty_unit='days' where id=$1",[order]);
  await newTerm('4'.repeat(64));
  assert.deepEqual((await q("select to_jsonb(r) as snapshot from digital_warranty_requests r where id=$1",[id])).rows[0].snapshot,historical);
  await q("update maintenance_orders set additional_warranty_amount=0,additional_warranty_unit='months' where id=$1",[order]);
  assert.equal((await source()).additionalAmount,0);
  await assert.rejects(newTerm('0'.repeat(64),1),/versão atualizada/);
  await newTerm('0'.repeat(64));
  await q("update maintenance_orders set additional_warranty_amount=6 where id=$1",[order]);
  assert.equal(await sign('0'.repeat(64),'7'.repeat(64)),null);
  assert.equal((await q("select signer from digital_warranty_requests where id=$1",[id])).rows[0].signer,'Cliente');
  await assert.rejects(q("update maintenance_orders set additional_warranty_amount=61 where id=$1",[order]),/maintenance_additional_warranty_valid/);
  await assert.rejects(q("update maintenance_orders set additional_warranty_unit=null where id=$1",[order]),/maintenance_additional_warranty_valid/);
  await db.exec("grant select,insert,update on customers,devices,maintenance_orders,maintenance_events to authenticated;");
  await q("select set_config('request.jwt.claim.sub',$1,false)",[actor]);
  await db.exec("set role authenticated;");
  const payload={device:{model:'Modelo rápido'},reported_issue:'Reparo'};
  const open=(version,key,extra={})=>q(
    `select * from create_maintenance_intake${version===2?'_v2':''}($1,$2,null,null,null,$3,true)`,
    [org,key,{...payload,...extra}]
  );
  const fields={additional_warranty_amount:30,additional_warranty_unit:'days'};
  const v2First=randomUUID();
  const opened=await open(2,v2First,fields);
  assert.deepEqual((await open(1,v2First)).rows,opened.rows);
  assert.deepEqual((await open(2,v2First,{...fields,additional_warranty_amount:2})).rows,opened.rows);
  const legacyFirst=randomUUID();
  const legacy=await open(1,legacyFirst);
  assert.deepEqual((await open(2,legacyFirst,fields)).rows,legacy.rows);
  const zeroKey=randomUUID();
  const zero=await open(2,zeroKey,{additional_warranty_amount:0,additional_warranty_unit:'months'});
  assert.deepEqual((await open(2,zeroKey,fields)).rows,zero.rows);
  const rollbackKey=randomUUID();
  await assert.rejects(open(2,rollbackKey,{...fields,additional_warranty_amount:-1}),/maintenance_additional_warranty_valid/);
  assert.equal((await q("select id from maintenance_orders where intake_request_id=$1",[rollbackKey])).rows.length,0);
  await open(2,rollbackKey,fields);
  assert.equal((await q("select additional_warranty_amount from maintenance_orders where id=$1",[legacy.rows[0].order_id])).rows[0].additional_warranty_amount,null);
  assert.equal((await q("select additional_warranty_amount from maintenance_orders where id=$1",[zero.rows[0].order_id])).rows[0].additional_warranty_amount,0);
  const lock=(await q("select pg_get_functiondef('public.create_maintenance_intake_v2(uuid,uuid,uuid,text,text,jsonb,boolean)'::regprocedure) as body")).rows[0].body;
  assert.ok(lock.indexOf('pg_advisory_xact_lock') < lock.indexOf('mo.intake_request_id'));
  await db.exec("reset role;");
  assert.deepEqual((await q("select additional_warranty_amount,additional_warranty_unit from maintenance_orders where id=$1",[opened.rows[0].order_id])).rows[0],
    {additional_warranty_amount:30,additional_warranty_unit:'days'});
  assert.equal((await source()).additionalAmount,6);


  await db.exec(migration('0027_maintenance_cost.sql'));
  assert.equal(await intakeDefinition(),before);
  assert.equal((await q("select maintenance_cost from maintenance_orders where id=$1",[order])).rows[0].maintenance_cost,null);
  await q("select set_config('request.jwt.claim.sub',$1,false)",[actor]);
  await db.exec("set role authenticated;");
  const costKey=randomUUID();
  const openCost=(key,value)=>q("select * from create_maintenance_intake_v3($1,$2,null,null,null,$3,true)",
    [org,key,{...payload,maintenance_cost:value}]);
  const paid=await openCost(costKey,'65.50');
  assert.deepEqual((await openCost(costKey,'9.99')).rows,paid.rows);
  const free=await openCost(randomUUID(),'0.00');
  const without=await openCost(randomUUID(),null);
  for(const value of ['-1','1.001','NaN','Infinity','10000000000']){
   const key=randomUUID();
   await assert.rejects(openCost(key,value),/maintenance_orders_cost_valid/);
   assert.equal((await q("select id from maintenance_orders where intake_request_id=$1",[key])).rows.length,0);
  }
  assert.equal((await q("select maintenance_cost from maintenance_orders where id=$1",[paid.rows[0].order_id])).rows[0].maintenance_cost,'65.50');
  assert.equal((await q("select maintenance_cost from maintenance_orders where id=$1",[free.rows[0].order_id])).rows[0].maintenance_cost,'0.00');
  assert.equal((await q("select maintenance_cost from maintenance_orders where id=$1",[without.rows[0].order_id])).rows[0].maintenance_cost,null);
  await q("select set_config('request.jwt.claim.sub',$1,false)",[outsider]);
  assert.equal((await q("select maintenance_cost from maintenance_orders where id=$1",[paid.rows[0].order_id])).rows.length,0);
  assert.equal((await q("update maintenance_orders set maintenance_cost=12 where id=$1 returning id",[paid.rows[0].order_id])).rows.length,0);
  await assert.rejects(openCost(randomUUID(),'15.00'),/indisponível/);
  await db.exec("reset role;");

  await db.exec(migration('0028_dashboard_maintenance_profit.sql'));
  await q(`insert into maintenance_orders(organization_id,customer_id,device_id,order_number,reported_issue,status,delivered_at,final_price,maintenance_cost)
    select $1,$2,$3,'P-'||n,'Teste de agregado','entregue','2026-12-04T12:00Z',100.10,30.05
    from generate_series(1,5001) n`,[org,customer,device]);
  await q(`insert into maintenance_orders(organization_id,customer_id,device_id,order_number,reported_issue,status,delivered_at,final_price,maintenance_cost,deleted_at)
    values ($1,$2,$3,'P-null','Teste','entregue','2026-12-04T13:00Z',200,null,null),
    ($1,$2,$3,'P-sem-preco','Teste','entregue','2026-12-04T14:00Z',null,1,null),
    ($1,$2,$3,'P-zero','Teste','entregue','2026-12-04T15:00Z',0,0,null),
    ($1,$2,$3,'P-cancel','Teste','cancelado','2026-12-04T12:00Z',200,1,null),
    ($1,$2,$3,'P-excluida','Teste','entregue','2026-12-04T12:00Z',200,1,now()),
    ($1,$2,$3,'P-limite','Teste','entregue','2026-12-05T03:00Z',80,100,null)`,[org,customer,device]);
  await q("select set_config('request.jwt.claim.sub',$1,false)",[actor]);
  await db.exec("set role authenticated;");
  const profit=(tenant=org,start='2026-12-04T03:00Z',end='2026-12-05T03:00Z') => q(
    "select * from get_dashboard_maintenance_profit($1,$2,$3)",[tenant,start,end]);
  assert.deepEqual((await profit()).rows,[{delivered_count:5004,priced_count:5003,complete_count:5002,gross_cents:String(7005n*5001n)}]);
  assert.equal((await profit(org,'2026-12-05T03:00Z','2026-12-06T03:00Z')).rows[0].gross_cents,'-2000');
  assert.equal((await profit(org,'2026-12-06T03:00Z','2026-12-07T03:00Z')).rows[0].gross_cents,null);
  await assert.rejects(profit(other),/Organização indisponível/);
  await q("select set_config('request.jwt.claim.sub',$1,false)",[outsider]);
  assert.equal((await profit(other)).rows[0].delivered_count,0);
  await db.exec("reset role;");
  await db.exec("set role anon;");
  await assert.rejects(profit(),/permission denied/);
  await db.exec("reset role;");


  for (const file of ['0006_add_product_outflows.sql','0007_add_privacy_screen_protector_category.sql','0008_sync_product_category_constraints.sql','0017_complete_inventory.sql','0029_dashboard_financial_summary.sql']) {
    await db.exec(migration(file));
  }
  await db.exec("grant select, insert on product_outflows to authenticated; grant select on product_model_templates to authenticated;");
  await q("select set_config('request.jwt.claim.sub',$1,false)",[actor]);
  const model=randomUUID(), zeroModel=randomUUID();
  await q("insert into product_model_templates(id,organization_id,category,model_name,unit_cost) values($1,$2,'case','Custo histórico',40),($3,$2,'case','Custo zero',0)",[model,org,zeroModel]);
  const sale=async(modelId, qty, price, day) => (await q(`insert into product_outflows
    (organization_id,category,model_template_id,custom_model_name,quantity,unit_price,total_price,sold_at)
    values($1,'case',$2,case when $2::uuid is null then 'Avulsa' end,$3,$4,0,$5) returning id`,[org,modelId,qty,price,day])).rows[0].id;
  await sale(model,2,60,'2026-12-04');
  await sale(null,1,200,'2026-12-04');
  await sale(zeroModel,1,10,'2026-12-04');
  const adjusted=await sale(model,1,50,'2026-12-04');
  await q("update product_outflows set quantity=2 where id=$1",[adjusted]);
  const removed=await sale(model,1,70,'2026-12-04');
  await q("update product_outflows set deleted_at=now() where id=$1",[removed]);
  await sale(null,1,10,'2026-11-30');
  await q("update product_model_templates set unit_cost=90 where id=$1",[model]);

  const summary=(tenant=org)=>q("select get_dashboard_financial_summary($1,'2026-12-04','2026-12-05','2026-11-30','2026-12-01') as items",[tenant]);
  await q("select set_config('request.jwt.claim.sub',$1,false)",[actor]);
  await db.exec("set role authenticated;");
  const items=(await summary()).rows[0].items;
  assert.deepEqual(items.find(item=>item.period==='current'&&item.activity==='accessories'),{
    period:'current',activity:'accessories',month:'2026-12',operations:4,priced:4,costed:2,complete:2,
    revenue:'43000',cost:'8000',matchedRevenue:'13000',gross:'5000'
  });
  const maintenance=items.find(item=>item.activity==='maintenance');
  assert.equal(maintenance.operations,5005);
  assert.equal(maintenance.priced,5004);
  assert.equal(maintenance.costed,5004);
  assert.equal(maintenance.complete,5003);
  assert.equal(maintenance.gross,String(7005n*5001n-2000n));
  assert.equal(items.find(item=>item.period==='previous').month,'2026-11');
  await assert.rejects(summary(other),{code:'42501'});
  await q("select set_config('request.jwt.claim.sub',$1,false)",[outsider]);
  assert.deepEqual((await summary(other)).rows[0].items,[]);
  await db.exec("reset role; set role anon;");
  await assert.rejects(summary(),{code:'42501'});
  await db.exec("reset role;");

  for (const file of ['0019_inventory_suppliers.sql','0021_add_product_replenishment_extra.sql','0022_receive_inventory_replenishment.sql',
    '0023_limit_replenishment_receipt_to_suggestion.sql','0030_phone_sales.sql']) await db.exec(migration(file));
  await q("update organization_members set role='owner' where organization_id=$1 and user_id=$2",[org,actor]);
  await q("select set_config('request.jwt.claim.sub',$1,false)",[actor]);
  const phone=randomUUID(), untracked=randomUUID();
  await q(`insert into product_model_templates(id,organization_id,category,model_name,phone_stock_controlled,stock_quantity,unit_cost)
    values($1,$2,'cell_phone','Galaxy A15',true,1,999),($3,$2,'cell_phone','Moto G54',false,0,null)`,[phone,org,untracked]);
  const phoneSale=(key,modelId,cost='850.00',name=null)=>q(`select register_phone_sale($1,$2,$3,$4,1200,$5,'2026-12-05',null,null) as id`,[org,key,modelId,name,cost]);
  const stock=async()=>(await q("select stock_quantity from product_model_templates where id=$1",[phone])).rows[0].stock_quantity;
  const movements=async(key)=>(await q("select count(*)::int as n from inventory_movements where product_outflow_id=$1",[key])).rows[0].n;
  const first=randomUUID(), avulsa=randomUUID(), catalogue=randomUUID();
  await db.exec("set role authenticated;");
  assert.equal((await phoneSale(first,phone)).rows[0].id,first);
  assert.equal((await phoneSale(first,phone)).rows[0].id,first);
  await assert.rejects(phoneSale(first,phone,'860.00'),{code:'22023'});
  await assert.rejects(phoneSale(randomUUID(),phone),{code:'23514'});
  await assert.rejects(phoneSale(randomUUID(),null,'0','galaxy a15'),{code:'22023'});
  await assert.rejects(phoneSale(randomUUID(),null,'1.001','Outra venda'),{code:'22023'});
  assert.equal(await stock(),0);
  assert.equal(await movements(first),1);
  await phoneSale(avulsa,null,'0','Sob encomenda');
  await phoneSale(catalogue,untracked,null);
  assert.equal(await movements(avulsa),0);
  assert.equal(await movements(catalogue),0);
  const finance=(await summary()).rows[0].items.find(item=>item.activity==='phones');
  assert.deepEqual(finance,{
    period:'current',activity:'phones',month:'2026-12',operations:3,priced:3,costed:2,complete:2,
    revenue:'360000',cost:'85000',matchedRevenue:'240000',gross:'155000'
  });

  const matchingModel=randomUUID();
  await db.exec("reset role;");
  await q(`insert into product_model_templates(id,organization_id,category,model_name,phone_stock_controlled,stock_quantity)
    values($1,$2,'cell_phone','Sob encomenda',true,1)`,[matchingModel,org]);
  await db.exec("set role authenticated;");
  await assert.rejects(phoneSale(randomUUID(),null,'0','Sob encomenda'),{code:'22023'});
  await assert.rejects(q("update product_outflows set custom_model_name='Outro' where id=$1",[avulsa]),{code:'22023'});
  const changed = await q("update product_outflows set unit_price=1100,acquisition_unit_cost=10 where id=$1 returning id",[avulsa]);
  assert.equal(changed.rows[0].id,avulsa);
  const canceled = await q("update product_outflows set deleted_at=now() where id=$1 returning id",[avulsa]);
  assert.equal(canceled.rows[0].id,avulsa);
  assert.equal(await movements(avulsa),0);
  assert.equal((await q("select stock_quantity from product_model_templates where id=$1",[matchingModel])).rows[0].stock_quantity,1);
  await q("update product_outflows set unit_price=1199.50,acquisition_unit_cost=900 where id=$1",[first]);
  assert.equal(await movements(first),1);
  assert.equal(await stock(),0);
  await q("update product_outflows set deleted_at=now() where id=$1",[first]);
  assert.equal(await movements(first),2);
  assert.equal(await stock(),1);
  await assert.rejects(q("update product_model_templates set phone_stock_controlled=false where id=$1",[phone]),{code:'22023'});

  await q("update product_model_templates set minimum_stock=2 where id=$1",[phone]);
  const receivePhone=()=>q(`select receive_inventory_replenishment($1,gen_random_uuid(),'cell_phone',null,false,null,
    (select jsonb_build_array(jsonb_build_object('id',id,'quantity',1,'stock',stock_quantity,
      'minimum',minimum_stock,'extra',replenishment_extra,'category',category,'updated_at',updated_at))
      from product_model_templates where id=$2)) as result`,[org,phone]);
  await assert.rejects(receivePhone(),{code:'40001'});
  await q("update product_model_templates set phone_replenishment_enabled=true where id=$1",[phone]);
  assert.deepEqual((await receivePhone()).rows[0].result,{products:1,units:1});
  assert.equal(await stock(),2);
  await q("select set_config('request.jwt.claim.sub',$1,false)",[outsider]);
  await assert.rejects(phoneSale(randomUUID(),phone),{code:'42501'});
  await db.exec("reset role;");
 }finally{await db.close();}
});
